import React, { useRef, useCallback, useEffect, useState } from 'react';
import '../layout/EditorModal.css';
import { message, Modal, Dropdown } from 'antd';
import { ScheduleStatus, Course } from '../types';
import dayjs, { Dayjs } from 'dayjs';
import {
  SLOT_HEIGHT,
  timeToSlot,
  slotToTime,
  pointerYToAbsoluteSlot,
  slotToDisplayTop,
  selectionIntersectsSchedule,
  moveTimeBySlots,
  splitScheduleTime,
  applyBatchScheduleDrag,
  formatBatchConflictMessage,
  pasteBatchSchedules,
} from '../utils/batchSelectionGeometry.mjs';
import { resolveScheduleRoomDisplay } from '../utils/scheduleRoomDisplay.mjs';

interface ScheduleEvent {
  id: string; course_id: string; course_name: string; course_type: any;
  start_time: string; end_time: string; status: ScheduleStatus; room?: string; notes?: string;
  course_year?: string; course_semester?: string;
}

const SH = SLOT_HEIGHT; const MIN_H = 8; const MAX_H = 23;

const slot = timeToSlot;
const fmt = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
const getBodyMinStartSlot = (body: HTMLElement | null | undefined) => {
  const value = Number(body?.dataset.minStartSlot);
  return Number.isFinite(value) ? value : slot(MIN_H, 0);
};

// 浠庨紶鏍囦簨浠惰幏鍙?day/slot锛屽悓鏃舵鏌?X 鍜?Y 鍧愭爣浠ュ尯鍒嗕袱鍛ㄨ
function getDaySlotFromEvent(
  e: MouseEvent,
  containerEl: HTMLDivElement
): { day: number; slot: number } | null {
  const anchor = containerEl.querySelector('[data-anchor="true"]') as HTMLElement;
  if (!anchor) return null;
  const ar = anchor.getBoundingClientRect();
  const x = e.clientX - ar.left;
  const y = e.clientY;

  // 鏌ユ壘鎵€鏈?day 鍒楀拰瀹冧滑鐨?rect
  const dayEls = containerEl.querySelectorAll('[data-date]');

  for (let i = 0; i < dayEls.length; i++) {
    const el = dayEls[i] as HTMLElement;
    const dr = el.getBoundingClientRect();
    const leftInContainer = dr.left - ar.left;
    const rightInContainer = dr.right - ar.left;

    if (x >= leftInContainer && x <= rightInContainer && y >= dr.top && y <= dr.bottom) {
      const dateStr = el.getAttribute('data-date');
      if (dateStr) {
        const body = el.querySelector('[data-day-body="true"]') as HTMLElement;
        if (body) {
          const br = body.getBoundingClientRect();
          const relY = e.clientY - br.top;
          const sl = pointerYToAbsoluteSlot(relY, getBodyMinStartSlot(body));
          return { day: i, slot: sl };
        }
      }
    }
  }

  return null;
}

export default function useBatchSelection(
  containerRef: React.RefObject<HTMLDivElement>,
  currentMonday: Dayjs,
  onSchedulesUpdated: (s: any[]) => void,
  onBatchDelete: (ids: string[]) => void,
  onBatchRefresh: (ids: string[]) => void,
  teacherId?: string
) {
  const [phase, setPhase] = useState<'idle' | 'drawing' | 'selected' | 'dragging'>('idle');
  const [sel, setSel] = useState<{ ds: number; de: number; ss: number; se: number; ids: string[] } | null>(null);
  const [dragOff, setDragOff] = useState({ d: 0, s: 0 });
  const [isCopy, setIsCopy] = useState(false);
  const [oob, setOob] = useState(false);
  const [rb, setRb] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const [ghost, setGhost] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const [previews, setPreviews] = useState<any[]>([]);
  // 鍍忕礌绮剧‘缁樺埗鐭╁舰锛堥紶鏍囪窡闅忥級
  const [drawRect, setDrawRect] = useState<{ l: number; t: number; w: number; h: number } | null>(null);
  const [deleteConfirmVisible, setDeleteConfirmVisible] = useState(false);
  const [flashingIds, setFlashingIds] = useState<string[]>([]);
  const [flashToggle, setFlashToggle] = useState(false);
  const [scrollTick, setScrollTick] = useState(0);

  // refs 閬垮厤闂寘杩囨湡
  const phaseRef = useRef(phase);
  const selRef = useRef(sel);
  const oobRef = useRef(oob);
  const isCopyRef = useRef(isCopy);
  const dragStartRef = useRef<{ d: number; s: number } | null>(null);
  const drawPixelStartRef = useRef<{ x: number; y: number } | null>(null);
  const rbRef = useRef<{ l: number; t: number; w: number; h: number } | null>(null);
  const schedRef = useRef<any[]>([]);
  const coursesRef = useRef<Course[]>([]);
  const roomsRef = useRef<any[]>([]);
  const twoWeeksRef = useRef<Dayjs[]>([]);
  const onUpdateRef = useRef(onSchedulesUpdated);
  // UTF-8: retain a snapshot so copying survives selection and calendar changes.
  const clipboardRef = useRef<{ schedules: ScheduleEvent[] } | null>(null);
  const pointerRef = useRef<{ day: number } | null>(null);
  const [pasteMenu, setPasteMenu] = useState<{ x: number; y: number; day: number } | null>(null);

  const [singleId, setSingleId] = useState<string | null>(null);
  const [hasClipboard, setHasClipboard] = useState(false);

  const selectSingle = useCallback((id: string) => {
    setPhase('idle');
    setSel(null);
    setDrawRect(null);
    setSingleId(id);
  }, []);

  const copySchedules = useCallback((ids: string[]) => {
    const schedules = schedRef.current.filter(s => ids.includes(s.id)).map(s => structuredClone(s));
    if (!schedules.length) return;
    setHasClipboard(true);
    clipboardRef.current = { schedules };
    setPasteMenu(null);
    message.success(`已复制 ${schedules.length} 节课程，请在目标日期的空白处右键粘贴或按 Ctrl+V，保留原上课时间`);
  }, []);

  const copySelection = useCallback(() => {
    if (phaseRef.current === 'selected' && selRef.current) copySchedules(selRef.current.ids);
  }, [copySchedules]);

  const pasteSelection = useCallback((target: { day: number }) => {
    setPasteMenu(null);
    if (!clipboardRef.current) return;
    const result = pasteBatchSchedules({ schedules: schedRef.current, courses: coursesRef.current, clipboard: clipboardRef.current,
      weekDates: twoWeeksRef.current.map(d => d.format('YYYY-MM-DD')), targetDay: target.day });
    if (!result.success) {
      message.warning(result.conflictName
        ? `与「${result.conflictName}」时间冲突，${clipboardRef.current.schedules.length === 1 ? '未粘贴' : '整批课程均未粘贴'}`
        : '无法粘贴，请确认所有课程的日期都在当前课表范围内');
      return;
    }
    onUpdateRef.current(result.nextSchedules);
    schedRef.current = result.nextSchedules;
    setPhase('idle');
    setSel(null);
    setDrawRect(null);
    setSingleId(null);
    message.success(`已粘贴 ${result.changedIds.length} 节课程`);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.defaultPrevented || event.repeat || event.altKey || !(event.ctrlKey || event.metaKey)
        || target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')
        || document.querySelector('.ant-modal-wrap:not([style*="display: none"])')) return;
      if (event.key.toLowerCase() === 'c') {
        const ids = phaseRef.current === 'selected' ? selRef.current?.ids : singleId ? [singleId] : [];
        if (!ids?.length) return;
        event.preventDefault();
        copySchedules(ids);
      }
      if (event.key.toLowerCase() === 'v' && clipboardRef.current && pointerRef.current) {
        event.preventDefault();
        pasteSelection(pointerRef.current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [copySchedules, pasteSelection, singleId]);

  // 鍚屾 refs
  useEffect(() => { phaseRef.current = phase; }, [phase]);
  useEffect(() => { selRef.current = sel; }, [sel]);
  useEffect(() => { oobRef.current = oob; }, [oob]);
  useEffect(() => { isCopyRef.current = isCopy; }, [isCopy]);
  useEffect(() => { rbRef.current = rb; }, [rb]);
  useEffect(() => { onUpdateRef.current = onSchedulesUpdated; }, [onSchedulesUpdated]);

  // 婊氬姩鐩戝惉锛氬鍣ㄦ粴鍔ㄦ椂閲嶇畻鐭╁舰浣嶇疆
  useEffect(() => {
    const c = containerRef.current;
    if (!c || phase === 'idle') return;
    const onScroll = () => setScrollTick(t => t + 1);
    c.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(onScroll);
    observer.observe(c);
    return () => {
      observer.disconnect();
      c.removeEventListener('scroll', onScroll);
    };
  }, [containerRef, phase]);

  useEffect(() => {
    if (phase !== 'drawing' && phase !== 'selected') {
      setDrawRect(null);
      drawPixelStartRef.current = null;
    }
  }, [phase]);

  useEffect(() => {
    if (flashingIds.length === 0) { setFlashToggle(false); return; }
    const timer = setInterval(() => setFlashToggle(t => !t), 300);
    return () => clearInterval(timer);
  }, [flashingIds]);

  // 鏆撮湶鏇存柊鍑芥暟+鏁版嵁娓呯悊
  const setSchedules = useCallback((s: any[]) => {
    setSingleId(id => id && s.some(row => row?.id === id) ? id : null);
    schedRef.current = s.map((sc: any) => {
      if (!sc) return sc;
      let fixed = false;
      const fixTime = (t: string) => {
        const [datePart, timePart] = t.split(' ');
        const parts = timePart.split(':');
        let h = parseInt(parts[0]);
        if (h >= 24) {
          h = 23; fixed = true;
        } else if (h < 0) {
          h = 0; fixed = true;
        }
        return `${datePart} ${String(h).padStart(2, '0')}:${parts[1]}`;
      };
      if (sc.start_time) {
        const [, tp] = sc.start_time.split(' ');
        if (tp && parseInt(tp) > 24) { sc.start_time = fixTime(sc.start_time); }
      }
      if (sc.end_time) {
        const [, tp] = sc.end_time.split(' ');
        if (tp && parseInt(tp) > 24) { sc.end_time = fixTime(sc.end_time); }
      }
      return sc;
    });
  }, []);
  const setCourses = useCallback((c: Course[]) => { coursesRef.current = c; }, []);
  const setRooms = useCallback((r: any[]) => { roomsRef.current = r; }, []);

  // 鑾峰彇鐩爣day鍒楀湪container涓殑瀹為檯浣嶇疆锛堣法鍛ㄦ崲琛屾纭級
  function getTargetDayPosition(targetDayIdx: number, container: HTMLElement): { left: number; width: number; bodyTop: number; minStartSlot: number } | null {
    if (!twoWeeksRef.current[targetDayIdx]) return null;
    const targetDate = twoWeeksRef.current[targetDayIdx];
    const dateStr = targetDate.format('YYYY-MM-DD');
    const dayEl = container.querySelector(`[data-date="${dateStr}"]`) as HTMLElement;
    if (!dayEl) return null;
    const anchor = container.querySelector('[data-anchor="true"]') as HTMLElement;
    if (!anchor) return null;
    const ar = anchor.getBoundingClientRect();
    const body = dayEl.querySelector('[data-day-body="true"]') as HTMLElement;
    if (!body) return null;
    const rect = body.getBoundingClientRect();
    return { left: rect.left - ar.left, width: rect.width, bodyTop: rect.top - ar.top, minStartSlot: getBodyMinStartSlot(body) };
  }

  // 璁＄畻涓ゅ懆鏃ユ湡
  useEffect(() => {
    const days: Dayjs[] = [];
    for (let i = 0; i < 14; i++) days.push(currentMonday.add(i, 'day'));
    twoWeeksRef.current = days;
    // Keep copies across week navigation. A different teacher must never receive hidden edits.
    setSingleId(null);
    setSel(null);
    setPhase('idle');
    setDrawRect(null);
    setPasteMenu(null);
    pointerRef.current = null;
  }, [currentMonday, teacherId]);

  useEffect(() => {
    clipboardRef.current = null;
    setHasClipboard(false);
  }, [teacherId]);

  useEffect(() => {
    if (!sel || !containerRef.current) { setRb(null); return; }
    const c = containerRef.current;
    const anchor = c.querySelector('[data-anchor="true"]') as HTMLElement;
    if (!anchor) { setRb(null); return; }
    const ar = anchor.getBoundingClientRect();
    const dayEls = c.querySelectorAll('[data-date]');
    let l = 0, r = 0;

    // 鎵惧埌 dayStart 鍒楃殑 body top
    let bodyTopOff = 0;
    let bodyMinStartSlot = slot(MIN_H, 0);
    for (let i = 0; i < dayEls.length; i++) {
      const el = dayEls[i] as HTMLElement;
      const dateStr = el.getAttribute('data-date');
      if (!dateStr) continue;
      const idx = twoWeeksRef.current.findIndex(d => d.format('YYYY-MM-DD') === dateStr);
      if (idx === sel.ds) {
        const dr = el.getBoundingClientRect();
        l = dr.left - ar.left;
        const body = el.querySelector('[data-day-body="true"]') as HTMLElement;
        if (body) {
          bodyTopOff = body.getBoundingClientRect().top - ar.top;
          bodyMinStartSlot = getBodyMinStartSlot(body);
        }
      }
      if (idx === sel.de) {
        const dr = el.getBoundingClientRect();
        r = dr.right - ar.left;
      }
    }

    setRb({
      l,
      t: bodyTopOff + slotToDisplayTop(sel.ss, bodyMinStartSlot),
      w: r - l,
      h: (sel.se - sel.ss) * SH,
    });
  }, [sel, containerRef, scrollTick]);

  // 鎼炲奖浣嶇疆锛堣法鍛ㄦ崲琛屼慨姝ｏ級
  useEffect(() => {
    if (!rb || phase !== 'dragging' || !sel) { setGhost(null); return; }
    const container = containerRef.current;
    if (!container) { setGhost(null); return; }
    // 鑾峰彇鐩爣璧峰鏃ユ湡鐨勫疄闄匘OM浣嶇疆
    const targetDayIdx = sel.ds + dragOff.d;
    const targetPos = getTargetDayPosition(targetDayIdx, container);
    if (targetPos) {
      setGhost({
        l: targetPos.left,
        t: targetPos.bodyTop + slotToDisplayTop(sel.ss + dragOff.s, targetPos.minStartSlot),
        w: rb.w,
        h: rb.h,
      });
    } else {
      setGhost(null);
    }
  }, [rb, phase, dragOff, sel, containerRef, scrollTick]);

  // 鏇存柊棰勮锛堣法鍛ㄦ崲琛屼慨姝ｄ綅缃級
  useEffect(() => {
    if (phase !== 'dragging' || !sel) { setPreviews([]); return; }
    const ds = dragOff.s;
    const dd = dragOff.d;
    const container = containerRef.current;
    console.log('[BatchDrag] 棰勮璁＄畻: dd=', dd, 'ds=', ds, 'sel=', JSON.stringify({ds:sel.ds,de:sel.de,ss:sel.ss,se:sel.se,ids:sel.ids.length}));
    const pv = sel.ids.map(cid => {
      const s = schedRef.current.find((x: any) => x.id === cid);
      if (!s) return null;
      // UTF-8: cloud UTC timestamps follow the calendar's local date and time.
      const { date, time: st } = splitScheduleTime(s.start_time);
      const { time: et } = splitScheduleTime(s.end_time, date);
      if (!date || !st || !et) return null;
      const [sh, sm] = st.split(':').map(Number);
      const [eh, em] = et.split(':').map(Number);
      const od = twoWeeksRef.current.findIndex(d => d.format('YYYY-MM-DD') === date);
      const origStartSlot = slot(sh, sm);
      const origEndSlot = slot(eh, em);
      const newStartSlot = origStartSlot + ds;
      const newEndSlot = origEndSlot + ds;
      const { hour: nsh, minute: nsm } = slotToTime(newStartSlot);
      const { hour: neh, minute: nem } = slotToTime(newEndSlot);

      // 璁＄畻鐩爣day鐨勫疄闄匘OM浣嶇疆锛堟敮鎸佽法鍛ㄦ崲琛岋級
      if (!container) return null;
      const target = getTargetDayPosition(od + dd, container);
      const anchor = getTargetDayPosition(sel.ds + dd, container);
      if (!target || !anchor) return null;
      const ghostTop = anchor.bodyTop + slotToDisplayTop(sel.ss + ds, anchor.minStartSlot);
      const courseTop = target.bodyTop + slotToDisplayTop(newStartSlot, target.minStartSlot);
      console.log('[BatchDrag] 璇剧▼:', s.course_name||cid, '鍘熸椂闂?',fmt(sh,sm)+'-'+fmt(eh,em),
        'origSlot=',origStartSlot, 'ds=',ds, 'newSlot=',newStartSlot, '鏂版椂闂?',fmt(nsh,nsm)+'-'+fmt(neh,nem));
      return {
        id: cid,
        width: target.width - 8,
        rt: courseTop - ghostTop,
        rh: Math.max(20, (origEndSlot - origStartSlot) * SH),
        left: target.left - anchor.left + 4,
        name: s.course_name || coursesRef.current.find(c => c.id === s.course_id)?.name || '课程',
        room: resolveScheduleRoomDisplay(s, coursesRef.current.find(c => c.id === s.course_id) || {}, roomsRef.current),
        sh: nsh, sm: nsm, eh: neh, em: nem,
      };
    }).filter(Boolean);
    setPreviews(pv);
  }, [phase, sel, dragOff, ghost, containerRef]);

  const getCoursesInRect = useCallback((ds: number, de: number, ss: number, se: number): string[] => {
    const ids: string[] = [];
    schedRef.current.forEach((s: any) => {
      if (s.status !== ScheduleStatus.PLANNED) return;
      const owner = s.teacher_id || coursesRef.current.find(course => course.id === s.course_id)?.teacher_id;
      if (teacherId && owner && owner !== teacherId) return;
      const { date, time: st } = splitScheduleTime(s.start_time);
      const { time: et } = splitScheduleTime(s.end_time, date);
      if (!date || !st || !et) return;
      const [sh, sm] = st.split(':').map(Number);
      const [eh, em] = et.split(':').map(Number);
      const cd = twoWeeksRef.current.findIndex(d => d.format('YYYY-MM-DD') === date);
      if (cd >= ds && cd <= de && selectionIntersectsSchedule({
        selectionStartSlot: ss,
        selectionEndSlotExclusive: se,
        scheduleStartSlot: slot(sh, sm),
        scheduleEndSlot: slot(eh, em),
      })) {
        ids.push(s.id);
      }
    });
    return ids;
  }, [teacherId]);

  // 鍒ゆ柇榧犳爣鏄惁鍦ㄨ绋嬪崱鐗囦笂
  const isOnCard = useCallback((e: MouseEvent): boolean => {
    const t = e.target as HTMLElement;
    // 妫€娴嬭绋嬪崱鐗囷紙data-course-card锛夋垨鎷栨嫿璇剧▼鍗＄墖
    return !!(t.closest('[data-course-card="true"]') || t.closest('[draggable="true"]'));
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const onDown = (e: MouseEvent) => {
      pointerRef.current = getDaySlotFromEvent(e, el);
      setPasteMenu(null);
      if (e.button === 2) {
        if (phaseRef.current === 'selected' && rbRef.current) {
          const anchor = el.querySelector('[data-anchor="true"]') as HTMLElement;
          if (anchor) {
            const ar = anchor.getBoundingClientRect();
            const mx = e.clientX - ar.left;
            const my = e.clientY - ar.top;
            const r = rbRef.current;
            if (mx >= r.l && mx <= r.l + r.w && my >= r.t && my <= r.t + r.h) {
              return;
            }
          }
        }
        return;
      }
      if (e.button !== 0) return;

      const pos = getDaySlotFromEvent(e, el);
      if (!pos) return;

      const currentPhase = phaseRef.current;
      const currentSel = selRef.current;

      // 浼樺厛澶勭悊鐭╁舰鍖哄煙鍐呯殑鐐瑰嚮锛氱偣鍑诲湪宸查€変腑鐨勭煩褰㈠唴锛屼笉绠℃槸涓嶆槸鍦ㄨ绋嬪崱鐗囦笂锛岄兘杩涘叆鎵归噺鎷栨嫿
      if (currentPhase === 'selected' && currentSel) {
        const inR = pos.day >= currentSel.ds && pos.day <= currentSel.de &&
                    pos.slot >= currentSel.ss && pos.slot < currentSel.se;
        if (inR) {
          const nextIsCopy = e.ctrlKey || e.metaKey;
          setPhase('dragging');
          setIsCopy(nextIsCopy);
          isCopyRef.current = nextIsCopy;
          dragStartRef.current = { d: pos.day, s: pos.slot };
          setDragOff({ d: 0, s: 0 });
          console.log('[BatchDrag] 寮€濮嬫嫋鎷? clickDay=', pos.day, 'clickSlot=', pos.slot, 'sel=', JSON.stringify({ds:currentSel.ds,de:currentSel.de,ss:currentSel.ss,se:currentSel.se}));
          e.preventDefault();
          e.stopPropagation();
          return;
        }
      }

      // 涓嶅湪鐭╁舰鍐咃紝涓旂偣鍑诲湪璇剧▼鍗＄墖涓婏紵浜ょ粰 DailyView 澶勭悊鍗曚釜璇剧▼鎷栨嫿
      if (isOnCard(e)) return;
      setSingleId(null);

      // 閫変腑鐘舵€佷笅鐐瑰嚮鐭╁舰澶栵細鍏堣В閿侊紝涓嶇珛鍗冲紑濮嬫柊鐭╁舰锛堜笅娆＄偣鍑诲啀鐢伙級
      if (currentPhase === 'selected') {
        setPhase('idle');
        setSel(null);
        setDrawRect(null);
        drawPixelStartRef.current = null;
        e.preventDefault();
        return;
      }

      // 寮€濮嬫柊鐭╁舰锛堣褰曢紶鏍囩簿纭儚绱犱綅缃級
      setSel(null);
      setPhase('drawing');
      setDrawRect(null);
      dragStartRef.current = { d: pos.day, s: pos.slot };
      const anchorEl = el.querySelector('[data-anchor="true"]') as HTMLElement;
      if (!anchorEl) return;
      const ar = anchorEl.getBoundingClientRect();
      drawPixelStartRef.current = { x: e.clientX - ar.left, y: e.clientY - ar.top };
      e.preventDefault();
    };

    const onMove = (e: MouseEvent) => {
      const pos = getDaySlotFromEvent(e, el);
      pointerRef.current = pos;
      if (!pos) return;

      const currentPhase = phaseRef.current;

      if (currentPhase === 'drawing') {
        const ds = Math.min(dragStartRef.current!.d, pos.day);
        const de = Math.max(dragStartRef.current!.d, pos.day);
        const ss = Math.min(dragStartRef.current!.s, pos.slot);
        const se = Math.max(dragStartRef.current!.s, pos.slot) + 1;
        const ids = getCoursesInRect(ds, de, ss, se);
        setSel({ ds, de, ss, se, ids });

        const sp = drawPixelStartRef.current;
        if (sp) {
          const c = containerRef.current;
          if (c) {
            const anchorEl = c.querySelector('[data-anchor="true"]') as HTMLElement;
            if (!anchorEl) return;
            const ar = anchorEl.getBoundingClientRect();
            const mx = e.clientX - ar.left;
            const my = e.clientY - ar.top;
            const l = Math.min(sp.x, mx);
            const t = Math.min(sp.y, my);
            const r = Math.max(sp.x, mx);
            const b = Math.max(sp.y, my);
            setDrawRect({ l, t, w: r - l, h: b - t });
          }
        }
      } else if (currentPhase === 'dragging') {
        const dd = pos.day - dragStartRef.current!.d;
        const dss = pos.slot - dragStartRef.current!.s;
        console.log('[BatchDrag] onMove: pos.day=', pos.day, 'pos.slot=', pos.slot, 'startDay=', dragStartRef.current!.d, 'startSlot=', dragStartRef.current!.s, 'dd=', dd, 'dss=', dss);
        setDragOff({ d: dd, s: dss });

        const currentSel = selRef.current;
        if (currentSel) {
          // 鈶?閫愯绋嬫鏌OB锛屼笁鏉¤鍒欙細
          //   1. 寮€濮嬫椂闂?0:00 鎴?缁撴潫鏃堕棿>24:00 鈫?瓒呴檺
          //   2. 璇剧▼绉诲姩鍚庢í璺ㄤ袱鍛?鈫?瓒呴檺
          //   3. 鐭╁舰妗嗗乏鍙宠竟鐣岃秴鍑鸿绋嬭〃 鈫?瓒呴檺
          const minSlot = slot(0, 0);   // 0:00 瀵瑰簲鐨?slot = -96
          const maxSlot = slot(24, 0);  // 24:00 瀵瑰簲鐨?slot = 192
          let anyOob = false;
          let weekSet = new Set<number>(); // 璁板綍璇剧▼绉诲姩鍚庢墍鍦ㄧ殑鍛?          // 瑙勫垯3锛氱煩褰㈡宸﹀彸杈圭晫
          const nds = currentSel.ds + dd;
          const nde = currentSel.de + dd;
          if (nds < 0 || nde > 13) anyOob = true;

          currentSel.ids.forEach(cid => {
            if (anyOob) return; // 宸茶秴闄愬垯璺宠繃
            const s = schedRef.current.find((x: any) => x.id === cid);
            if (!s) return;
            const { date, time: st } = splitScheduleTime(s.start_time);
            const { time: et } = splitScheduleTime(s.end_time, date);
            if (!date || !st || !et) { anyOob = true; return; }
            const [sh, sm] = st.split(':').map(Number);
            const [eh, em] = et.split(':').map(Number);
            const od = twoWeeksRef.current.findIndex(d => d.format('YYYY-MM-DD') === date);
            if (od < 0) return;
            const nd = od + dd;
            const os = slot(sh, sm);
            const oe = slot(eh, em);
            const ns = os + dss;
            const ne = oe + dss;
            if (ns < minSlot || ne > maxSlot) anyOob = true;
            // 瑙勫垯2锛氳褰曡绋嬫墍鍦ㄥ懆锛坉ay0-6鈫掔1鍛紝day7-13鈫掔2鍛級
            if (nd >= 0 && nd <= 13) {
              weekSet.add(nd < 7 ? 1 : 2);
            }
          });
          // 瑙勫垯2锛氳绋嬫í璺ㄤ袱鍛ㄥ垯瓒呴檺
          if (weekSet.size > 1) anyOob = true;

          setOob(anyOob);
        }
      }
    };

    const onUp = (e: MouseEvent) => {
      const pos = getDaySlotFromEvent(e, el);
      const currentPhase = phaseRef.current;

      if (currentPhase === 'drawing') {
        const currentSel = selRef.current;
        if (currentSel && currentSel.ids.length > 0) {
          setPhase('selected');
          // Step 1: 鍏堝皢rb璁句负鍍忕礌绮剧‘鐨刣rawRect浣嶇疆
          const sp = drawPixelStartRef.current;
          if (sp && containerRef.current) {
            const anchorEl = containerRef.current.querySelector('[data-anchor="true"]') as HTMLElement;
            if (!anchorEl) return;
            const ar = anchorEl.getBoundingClientRect();
            const cx = e.clientX - ar.left;
            const cy = e.clientY - ar.top;
            const l = Math.min(sp.x, cx);
            const t = Math.min(sp.y, cy);
            const r = Math.max(sp.x, cx);
            const b = Math.max(sp.y, cy);
            setRb({ l, t, w: r - l, h: b - t });
            requestAnimationFrame(() => {
              if (!containerRef.current || !selRef.current) return;
              const c = containerRef.current;
              const anchorEl = c.querySelector('[data-anchor="true"]') as HTMLElement;
              if (!anchorEl) return;
              const ar = anchorEl.getBoundingClientRect();
              const dayEls = c.querySelectorAll('[data-date]');
              let nl = 0, nr = 0;
              let bodyTopOff2 = 0;
              let bodyMinStartSlot2 = slot(MIN_H, 0);
              for (let i = 0; i < dayEls.length; i++) {
                const dayEl = dayEls[i] as HTMLElement;
                const ds = dayEl.getAttribute('data-date');
                if (!ds) continue;
                const idx = twoWeeksRef.current.findIndex(d => d.format('YYYY-MM-DD') === ds);
                if (idx === selRef.current.ds) {
                  const dr = dayEl.getBoundingClientRect();
                  nl = dr.left - ar.left;
                  const body = dayEl.querySelector('[data-day-body="true"]') as HTMLElement;
                  if (body) {
                    bodyTopOff2 = body.getBoundingClientRect().top - ar.top;
                    bodyMinStartSlot2 = getBodyMinStartSlot(body);
                  }
                }
                if (idx === selRef.current.de) {
                  const dr = dayEl.getBoundingClientRect();
                  nr = dr.right - ar.left;
                }
              }
              setRb({ l: nl, t: bodyTopOff2 + slotToDisplayTop(selRef.current.ss, bodyMinStartSlot2), w: nr - nl, h: (selRef.current.se - selRef.current.ss) * SH });
            });
          }
        } else {
          setPhase('idle');
          setSel(null);
        }
      } else if (currentPhase === 'dragging') {
        const currentSel = selRef.current;
        if (currentSel && dragStartRef.current && pos) {
          const dd = pos.day - dragStartRef.current.d;
          const dss = pos.slot - dragStartRef.current.s;

          if ((dd === 0 && dss === 0) || oobRef.current) {
            setPhase('selected');
            setDragOff({ d: 0, s: 0 });
            return;
          }

          const minSlot = slot(0, 0);
          const maxSlot = slot(24, 0);  // 24:00 瀵瑰簲鐨?slot = 192
          let hasOobOnUp = false;

          currentSel.ids.forEach(cid => {
            if (hasOobOnUp) return;
            const s = schedRef.current.find((x: any) => x.id === cid);
            if (!s) return;
            const { date, time: ost } = splitScheduleTime(s.start_time);
            const { time: oet } = splitScheduleTime(s.end_time, date);
            if (!ost || !oet) { hasOobOnUp = true; return; }
            const [sh_, sm_] = ost.split(':').map(Number);
            const [eh_, em_] = oet.split(':').map(Number);
            const os = slot(sh_, sm_);
            const oe = slot(eh_, em_);
            const ns = os + dss;
            const ne = oe + dss;
            if (ns < minSlot || ne > maxSlot) {
              hasOobOnUp = true;
            }
          });
          if (hasOobOnUp) {
            setPhase('selected');
            setDragOff({ d: 0, s: 0 });
            return;
          }

          const copyMode = isCopyRef.current;
          const result = applyBatchScheduleDrag({
            schedules: schedRef.current,
            courses: coursesRef.current,
            selectedIds: currentSel.ids,
            weekDates: twoWeeksRef.current.map(d => d.format('YYYY-MM-DD')),
            dayDelta: dd,
            slotDelta: dss,
            isCopy: copyMode,
          });

          if (!result.success) {
            message.warning(formatBatchConflictMessage(result.conflictName));
            setPhase('idle');
            setSel(null);
            setDragOff({ d: 0, s: 0 });
            return;
          }

          onUpdateRef.current(result.nextSchedules);
          schedRef.current = result.nextSchedules;
          message.success(`已批量${copyMode ? '复制' : '移动'} ${result.changedIds.length} 节课程`);
        }
        setPhase('idle');
        setSel(null);
        setDragOff({ d: 0, s: 0 });
      }
    };

    const onCtx = (e: MouseEvent) => {
      const isInRb = phaseRef.current === 'selected' && rbRef.current && (() => {
        const anchor = el.querySelector('[data-anchor="true"]') as HTMLElement;
        if (!anchor) return false;
        const ar = anchor.getBoundingClientRect();
        const mx = e.clientX - ar.left;
        const my = e.clientY - ar.top;
        const r = rbRef.current!;
        return mx >= r.l && mx <= r.l + r.w && my >= r.t && my <= r.t + r.h;
      })();
      if (isInRb) {
        // 鐭╁舰妗嗗唴鍙抽敭 鈫?闃绘娴忚鍣ㄨ彍鍗曪紝璁?Dropdown 鎺ョ
        e.preventDefault();
        return;
      }
    };

    const onPasteContext = (e: MouseEvent) => {
      const pos = getDaySlotFromEvent(e, el);
      if (!pos || !clipboardRef.current || isOnCard(e)
        || (e.target as HTMLElement).closest('[data-day-menu]')) return;
      const selection = selRef.current;
      if (phaseRef.current === 'selected' && selection && pos.day >= selection.ds && pos.day <= selection.de
        && pos.slot >= selection.ss && pos.slot < selection.se) return;
      e.preventDefault();
      e.stopPropagation();
      pointerRef.current = pos;
      setPasteMenu({ x: e.clientX, y: e.clientY, ...pos });
    };
    const onLeave = () => { pointerRef.current = null; };
    el.addEventListener('contextmenu', onPasteContext);
    el.addEventListener('mouseleave', onLeave);
    el.addEventListener('mousedown', onDown);
    el.addEventListener('mousemove', onMove);
    el.addEventListener('mouseup', onUp);
    el.addEventListener('contextmenu', onCtx);

    return () => {
      el.removeEventListener('mousedown', onDown);
      el.removeEventListener('contextmenu', onPasteContext);
      el.removeEventListener('mouseleave', onLeave);
      el.removeEventListener('mousemove', onMove);
      el.removeEventListener('mouseup', onUp);
      el.removeEventListener('contextmenu', onCtx);
    };
  }, [containerRef, isOnCard, getCoursesInRect, isCopy, oob]);

  return {
    phase,
    selectedCourseIds: sel?.ids || [],
    singleSelection: {
      id: singleId,
      select: selectSingle,
      copy: (id: string) => { selectSingle(id); copySchedules([id]); },
      paste: hasClipboard ? (date: string) => pasteSelection({
        day: twoWeeksRef.current.findIndex(day => day.format('YYYY-MM-DD') === date),
      }) : undefined,
    },
    isCopy,
    batchVisuals: (
      <>
        {pasteMenu && (
          <Dropdown open trigger={[]} onOpenChange={open => { if (!open) setPasteMenu(null); }}
            menu={{ items: [{ key: 'batch-paste', label: '粘贴课程（Ctrl+V）', onClick: () => pasteSelection(pasteMenu) }] }}>
            <span style={{ position: 'fixed', left: pasteMenu.x, top: pasteMenu.y, width: 1, height: 1, pointerEvents: 'none' }} />
          </Dropdown>
        )}
        {/* 缁樺埗涓細鍍忕礌绮剧‘鐭╁舰璺熼殢榧犳爣锛堝鍣ㄧ浉瀵瑰潗鏍囷紝position:absolute锛?*/}
        {phase === 'drawing' && drawRect && (
          <div style={{ position: 'absolute', left: drawRect.l, top: drawRect.t, width: drawRect.w, height: Math.max(20, drawRect.h), border: '2px dashed #1890ff', background: 'rgba(24,144,255,0.06)', borderRadius: 4, zIndex: 101, pointerEvents: 'none' }} />
        )}
        {/* 閫変腑鍚庯細鏌辩姸瀵归綈鐭╁舰甯﹁繃娓″姩鐢?+ 鍙抽敭鑿滃崟锛堜綅缃?absolute 鐩稿瀹瑰櫒锛岄殢婊氬姩绉诲姩锛?*/}
        {phase === 'selected' && rb && (
          <Dropdown
            trigger={['contextMenu']}
            menu={{
              items: [
                { key: 'batch-copy', label: '复制课程（Ctrl+C）', onClick: copySelection },
                {
                  key: 'batch-refresh',
                  label: '刷新课程信息',
                  onClick: () => {
                    if (!sel || sel.ids.length === 0) return;
                    onBatchRefresh(sel.ids);
                  }
                },
                {
                  key: 'batch-delete',
                  label: '全部删除',
                  danger: true,
                  onClick: () => {
                    if (!sel || sel.ids.length === 0) return;
                    setFlashingIds(sel.ids);
                    setDeleteConfirmVisible(true);
                  }
                }
              ]
            }}
          >
            <div style={{ position: 'absolute', left: rb.l, top: rb.t, width: rb.w, height: Math.max(20, rb.h), border: '2px dashed #1890ff', background: 'rgba(24,144,255,0.10)', borderRadius: 4, zIndex: 101, cursor: 'default' }}>
              {sel && (
                <div style={{ position: 'absolute', top: -24, left: 4, background: '#1890ff', color: '#fff', padding: '1px 8px', borderRadius: 10, fontSize: 11, whiteSpace: 'nowrap' }}>
                  已选 {sel.ids.length} 节 · 拖拽移动 · Ctrl 拖拽复制 · 右键更多
                </div>
              )}
            </div>
          </Dropdown>
        )}
        {phase === 'dragging' && ghost && (
          <div style={{ position: 'absolute', left: ghost.l, top: ghost.t, width: ghost.w, height: ghost.h, outline: '2px dashed #faad14', background: 'rgba(250,173,20,0.12)', borderRadius: 4, zIndex: 102, pointerEvents: 'none' }}>
            <div style={{ position: 'absolute', top: oob ? -28 : -24, left: 4, background: oob ? '#ff4d4f' : '#faad14', color: '#fff', padding: '1px 8px', borderRadius: 10, fontSize: 11, whiteSpace: 'nowrap', fontWeight: oob ? 'bold' : 'normal' }}>
              {oob ? '超出范围' : `${isCopy ? '复制中' : '移动中'} · 松开确认`}
            </div>
            {previews.map((p: any) => (
              <div key={p.id} style={{ position: 'absolute', boxSizing: 'border-box', left: p.left, top: p.rt, width: p.width, height: p.rh, background: isCopy ? 'rgba(82,196,26,0.25)' : 'rgba(24,144,255,0.25)', border: isCopy ? '2px dashed #52c41a' : '2px dashed #1890ff', borderRadius: 6, padding: 2, fontSize: 12, overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', boxShadow: isCopy ? '0 4px 20px rgba(82,196,26,0.3)' : '0 4px 20px rgba(24,144,255,0.3)' }}>
                <div style={{ fontWeight: 'bold', lineHeight: 1.2, color: isCopy ? '#52c41a' : '#1890ff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%', textAlign: 'center' }}>{isCopy ? '复制 ' : ''}{p.name}</div>
                <div style={{ fontSize: 10, color: '#666', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%', textAlign: 'center', marginTop: 2 }}>
                  {p.room && <span>{p.room} </span>}
                  <span style={{ color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(255,77,79,0.15)', padding: '0 2px', borderRadius: 2 }}>{fmt(p.sh, p.sm)}</span>
                  <span style={{ color: '#666' }}>-</span>
                  <span style={{ color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(255,77,79,0.15)', padding: '0 2px', borderRadius: 2 }}>{fmt(p.eh, p.em)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
        {/* 批量删除确认弹窗 */}
        <Modal
          open={deleteConfirmVisible}
          className="editor-modal"
          centered
          width={406}
          title="确认批量删除"
          okText="确认删除"
          cancelText="取消"
          okButtonProps={{ danger: true }}
          onCancel={() => { setDeleteConfirmVisible(false); setFlashingIds([]); }}
          onOk={() => {
            if (flashingIds.length > 0) {
              if (onBatchDelete) {
                onBatchDelete(flashingIds);
              } else {
                const newS = schedRef.current.filter((s: any) => !flashingIds.includes(s.id));
                schedRef.current = newS;
                onUpdateRef.current(newS);
              }
            }
            setDeleteConfirmVisible(false);
            setFlashingIds([]);
            setPhase('idle');
            setSel(null);
          }}
        >
          <p>确定要删除选中的 <b style={{ color: '#ff4d4f' }}>{flashingIds.length}</b> 节课程吗？</p>
        </Modal>
        {/* 闂儊楂樹寒鍔ㄧ敾鏍峰紡 - 浠呭畾涔塳eyframes锛岀敱inline animation灞炴€цЕ鍙?*/}
        {flashingIds.length > 0 && (
          <style>{`
            @keyframes batchFlash {
              0%, 100% { border-color: #ff4d4f; box-shadow: 0 0 8px rgba(255,77,79,0.6); }
              50% { border-color: #faad14; box-shadow: 0 0 8px rgba(250,173,20,0.6); }
            }
          `}</style>
        )}
      </>
    ),
    flashingIds,
    flashToggle,
    setSchedules,
    setCourses,
    setRooms
  };
}

