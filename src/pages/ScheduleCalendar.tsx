import React, { useState, useRef, useCallback, useEffect, useMemo } from 'react';
import {
  Modal, Form, InputNumber, Select, DatePicker, TimePicker, Divider, Card, Button, message, Space, Dropdown, Popover
} from 'antd';
import { createPortal } from 'react-dom';
import './ScheduleCalendar.css';
import type { MenuProps } from 'antd';
import dayjs, { Dayjs } from 'dayjs';
import { CourseType, ScheduleStatus, Course, Teacher, Student, BillingUnit, TeacherFeeMode, StudentCoursePricing, StudentAttendanceStatus } from '../types';
import useBatchSelection from './useBatchSelection';
import AutoCloseSelect from '../components/AutoCloseSelect';
import { v4 as uuidv4 } from 'uuid';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import isoWeek from 'dayjs/plugin/isoWeek';
import { holidays2026, getUpcomingHolidays } from '../utils/helpers';
import { buildCourseColorMap, getTextColorForBackground, DEFAULT_COURSE_COLOR } from '../utils/courseColors';
import { buildScheduleFinancialSnapshot, buildCourseRefreshFinancialSnapshot } from '../utils/financialDetails';
import ScheduleStudentPricingTable from './ScheduleStudentPricingTable';
import './ScheduleEditor.css';
import WorkbenchLayout from '../layout/WorkbenchLayout';
import type { CourseCalendarContext } from '../navigation/navigationContext';
import { readSchedulesFromPrimaryStore, persistScheduleCalendarState } from '../utils/scheduleStorage.mjs';
import { appendSteppedBatchDate, normalizeDateStepDays } from '../utils/scheduleBatchDates.mjs';
import { resolveCalendarRoomDisplay } from '../utils/scheduleRoomDisplay.mjs';
import { normalizeRefreshDateRange, updateRefreshDateRangeBoundary } from '../utils/scheduleRefreshRange.mjs';

dayjs.extend(weekOfYear);
dayjs.extend(isoWeek);


const MIN_START_HOUR = 8;
const MAX_END_HOUR = 23;
const SLOT_DURATION = 5;
const SLOT_HEIGHT = 2.5;
const COLUMN_WIDTH = 140;
const DEFAULT_DURATION_HOURS = 2;
const WEEK_GRID_BODY_HEIGHT = ((MAX_END_HOUR - MIN_START_HOUR) * 60 / SLOT_DURATION) * SLOT_HEIGHT;
const WEEK_GRID_TITLE_HEIGHT = 30;
const WEEK_GRID_DEFAULT_HEIGHT = WEEK_GRID_BODY_HEIGHT + WEEK_GRID_TITLE_HEIGHT;
const GLOBAL_MAX_SLOT = ((24 - MIN_START_HOUR) * 60) / SLOT_DURATION; // 192 = 24:00
const LEGACY_COMPLETED_STATUS = 2;

function stripCourseSystemPrefix(name?: string) {
  return String(name || '').replace(/^\d{4}\s+\S+学期\s+/, '').trim();
}

function getCourseDisplayName(course?: Partial<Course>, fallback?: string) {
  const displayName = String(course?.display_name || '').trim();
  if (displayName) return displayName;
  const plainName = stripCourseSystemPrefix(course?.name);
  if (plainName) return plainName;
  return String(fallback || '').trim();
}

function applyCourseRefresh(
  schedules: ScheduleEvent[],
  ids: Iterable<string>,
  findCourse: (courseId: string) => Course | undefined
): { next: ScheduleEvent[]; count: number } {
  const targetIds = new Set(ids);
  let count = 0;
  const next = schedules.map(s => {
    if (!targetIds.has(s.id)) return s;
    const course = findCourse(s.course_id);
    if (!course) return s;
    const displayCName = getCourseDisplayName(course);
    count++;
    const refreshed: ScheduleEvent = {
      ...s,
      course_name: displayCName || s.course_name,
      room: course.room_name || s.room,
      course_type: course.type || s.course_type,
      course_year: course.year !== undefined ? String(course.year) : undefined,
      course_semester: course.semester || undefined,
      teacher_id: course.teacher_id,
      teacher_name: course.teacher_name,
    };
    return {
      ...refreshed,
      ...buildCourseRefreshFinancialSnapshot(refreshed, course),
    };
  });
  return { next, count };
}

function normalizeScheduleEvent(schedule: ScheduleEvent): ScheduleEvent {
  return {
    ...schedule,
    status: Number(schedule.status) === LEGACY_COMPLETED_STATUS ? ScheduleStatus.PLANNED : schedule.status,
    student_pricings: schedule.student_pricings?.map(pricing => {
      const status = Number(pricing.status ?? (pricing as { attendance_status?: number }).attendance_status);
      return {
        ...pricing,
        status: status === StudentAttendanceStatus.LEAVE || status === StudentAttendanceStatus.CANCELLED
          ? status
          : StudentAttendanceStatus.NORMAL,
      };
    }),
  };
}

function calculateTotalSlots() {
  return ((MAX_END_HOUR - MIN_START_HOUR) * 60) / SLOT_DURATION;
}

function timeToSlot(hour: number, minute: number) {
  const totalMins = (hour - MIN_START_HOUR) * 60 + minute;
  return Math.floor(totalMins / SLOT_DURATION);
}

function slotToTime(slot: number) {
  const totalMins = MIN_START_HOUR * 60 + slot * SLOT_DURATION;
  const hour = Math.floor(totalMins / 60);
  const minute = ((totalMins % 60) + 60) % 60;
  return { hour, minute };
}

function formatTime(hour: number, minute: number) {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export interface ScheduleEvent {
  id: string;
  course_id: string;
  course_name: string;
  course_type: CourseType;
  start_time: string;
  end_time: string;
  status: ScheduleStatus;
  room?: string;
  notes?: string;
  course_year?: string;
  course_semester?: string;
  student_ids?: string[];
  student_pricings?: StudentCoursePricing[];
  billing_unit?: BillingUnit;
  teacher_fee_mode?: TeacherFeeMode;
  teacher_id?: string;
  teacher_name?: string;
  calculated_tuition?: number;
  calculated_teacher_fee?: number;
}

function HistoryIcon({ redo = false }: { redo?: boolean }) {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path transform={redo ? 'translate(24 0) scale(-1 1)' : undefined}
        d="M9 4 3 10l6 6M3 10h9c5 0 8 3 9 9" />
    </svg>
  );
}

type SingleSelection = ReturnType<typeof useBatchSelection>['singleSelection'];

interface DailyViewProps {
  todayStr: string;
  day: Dayjs;
  dayIndex: number;
  schedules: ScheduleEvent[];
  courses: Course[];
  rooms: any[];
  minHour?: number;
  maxHour?: number;
  singleSelection?: SingleSelection;
  selectedCourseIds?: string[];
  batchPhase?: 'idle' | 'drawing' | 'selected' | 'dragging';
  batchIsCopy?: boolean;
  flashingIds?: string[];
  flashToggle?: boolean;
  courseColorMap?: Record<string, string>;
  highlightedDate?: Dayjs | null;
  onDoubleClickDate: (day: Dayjs, slot?: number) => void;
  onDoubleClickSchedule: (schedule: ScheduleEvent) => void;
  onScheduleStatusChange: (id: string, status: ScheduleStatus) => void;
  onDropCourse: (course: Course, day: Dayjs, slot: number) => void;
  onDragSchedule?: (schedule: ScheduleEvent, newDay: Dayjs, newSlot: number, ctrlKey: boolean) => void;
  onResizeSchedule?: (schedule: ScheduleEvent, newStartSlot: number | null, newEndSlot: number | null) => void;
  onDeleteSchedule?: (id: string) => void;
  onRefreshSchedules?: (ids: string[], includeFollowing?: boolean) => void;
}

const DailyView: React.FC<DailyViewProps> = ({
  todayStr,
  day,
  dayIndex,
  schedules,
  courses,
  rooms,
  minHour = 8,
  maxHour = 23,
  singleSelection,
  selectedCourseIds = [],
  batchPhase = 'idle',
  batchIsCopy = false,
  flashingIds = [],
  flashToggle = false,
  courseColorMap = {},
  highlightedDate,
  onDoubleClickDate,
  onDoubleClickSchedule,
  onScheduleStatusChange,
  onDropCourse,
  onDragSchedule,
  onResizeSchedule,
  onDeleteSchedule,
  onRefreshSchedules
}) => {
  const dateStr = day.format('YYYY-MM-DD');
  // Use the same local date as week filtering, card clocks and editing; UTC text
  // before 08:00 in China still carries the previous calendar date.
  const daySchedules = schedules.filter(s => dayjs(s.start_time).format('YYYY-MM-DD') === dateStr)
    .sort((a,b)=>dayjs(a.start_time).valueOf()-dayjs(b.start_time).valueOf());
  const isToday = dateStr === todayStr;
  const isHighlighted = !!highlightedDate && day.isSame(highlightedDate, 'day');

  const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);
  const [dragState, setDragState] = useState<{
    type: 'move' | 'resize-top' | 'resize-bottom';
    schedule: ScheduleEvent;
    startSlot: number;
    endSlot: number;
    startY: number;
    currentY: number;
    currentX: number;
    ctrlKey: boolean;
    ghostVisible: boolean;
  } | null>(null);
  const dayBodyRef = useRef<HTMLDivElement>(null);
  const pendingDragRef = useRef<typeof dragState>(null);
  const dragStartPosRef = useRef<{ x: number, y: number } | null>(null);
  const hasDraggedRef = useRef(false);

  const holiday = holidays2026.find(h => 
    dateStr >= h.start && dateStr <= h.end
  );
  const isHoliday = !!holiday;
  const holidayName = holiday?.name || '';

  const minStartSlot = timeToSlot(minHour, 0);
  const effectiveMaxEndSlot = timeToSlot(maxHour, 0);
  let maxEndSlot = effectiveMaxEndSlot;
  daySchedules.forEach(s => {
    const endTime = dayjs(s.end_time);
    const endSlot = timeToSlot(endTime.hour(), endTime.minute()) + 1;
    const startTime = dayjs(s.start_time);
    const cardEnd = timeToSlot(startTime.hour(), startTime.minute()) + Math.ceil(24 / SLOT_HEIGHT);
    maxEndSlot = Math.max(maxEndSlot, endSlot, cardEnd);
  });
  const bodyHeight = Math.max(SLOT_HEIGHT, (maxEndSlot - minStartSlot) * SLOT_HEIGHT);

  const getBodyMinStartSlot = (body: HTMLElement | null | undefined) => {
    const value = Number(body?.dataset.minStartSlot);
    return Number.isFinite(value) ? value : minStartSlot;
  };

  const slotToDisplayTop = (slot: number, bodyMinStartSlot = minStartSlot) => {
    return (slot - bodyMinStartSlot) * SLOT_HEIGHT;
  };

  const pointerYToSlot = (y: number, mode: 'floor' | 'round' = 'floor', bodyMinStartSlot = minStartSlot) => {
    const offsetSlots = mode === 'round'
      ? Math.round(y / SLOT_HEIGHT)
      : Math.floor(y / SLOT_HEIGHT);
    return bodyMinStartSlot + offsetSlots;
  };

  const clampStartSlot = (slot: number, durationSlots = 0, bodyMinStartSlot = minStartSlot) => {
    return Math.max(bodyMinStartSlot, Math.min(slot, GLOBAL_MAX_SLOT - durationSlots));
  };

  function getStatusStyle(status: ScheduleStatus, courseColor?: string) {
    const bg = courseColor || DEFAULT_COURSE_COLOR;
    switch (status) {
      case ScheduleStatus.PLANNED:
        return { background: bg, border: '2px solid #1890ff', opacity: 1 };
      case ScheduleStatus.LEAVE:
        return { background: bg, border: '2px solid #faad14', opacity: 1 };
      case ScheduleStatus.CANCELLED:
        return { background: bg, border: '2px solid #f5222d', opacity: 0.55 };
      default:
        return { background: bg, border: '2px solid #1890ff', opacity: 1 };
    }
  }

  function getCoursePosition(schedule: ScheduleEvent) {
    const startTime = dayjs(schedule.start_time);
    const endTime = dayjs(schedule.end_time);
    const startSlot = timeToSlot(startTime.hour(), startTime.minute());
    const endSlot = timeToSlot(endTime.hour(), endTime.minute());
    return { top: slotToDisplayTop(startSlot), height: (endSlot - startSlot) * SLOT_HEIGHT, startSlot, endSlot };
  }

  // Only real time intersections share the column. Extra height for a short
  // lesson must fit before the next lesson, even when a cluster ends.
  type CardLayout = { index: number; count: number; end: number; top: number; height: number };
  const lanes = new Map<string, CardLayout>();
  const tails: CardLayout[] = [];
  let cluster: CardLayout[] = [];
  for (const row of daySchedules) {
    const start = dayjs(row.start_time).valueOf();
    const { top, height } = getCoursePosition(row);
    for (const previous of tails) {
      if (previous.end <= start) {
        const gap = previous.end < start ? 1 : 0;
        previous.height = Math.min(previous.height, Math.max(1, top - previous.top - gap));
      }
    }
    if (tails.every(card => card.end <= start)) {
      tails.length = 0;
      cluster = [];
    }
    const free = tails.findIndex(card => card.end <= start);
    const index = free < 0 ? tails.length : free;
    const lane = { index, count: tails.length, end: dayjs(row.end_time).valueOf(), top, height: Math.max(24, height) };
    tails[index] = lane;
    cluster.push(lane);
    if (free < 0) cluster.forEach(other => { other.count = tails.length; });
    lanes.set(row.id, lane);
  }

  const needsDayList = daySchedules.some(row => lanes.get(row.id)!.count > 1 || getCoursePosition(row).height < 42);
  function getCurrentDragPosition(schedule: ScheduleEvent) {
    const startTime = dayjs(schedule.start_time);
    const endTime = dayjs(schedule.end_time);
    let startSlot = timeToSlot(startTime.hour(), startTime.minute());
    let endSlot = timeToSlot(endTime.hour(), endTime.minute());
    
    if (dragState && dragState.schedule.id === schedule.id) {
      // Ctrl+鎷栨嫿锛堝鍒讹級锛氬師课程妗嗕綅缃浐瀹氫笉鍔紝鍙湁铏氬奖璺熼殢榧犳爣
      if (dragState.type === 'move' && dragState.ctrlKey) {
        return { top: slotToDisplayTop(startSlot), height: (endSlot - startSlot) * SLOT_HEIGHT, startSlot, endSlot };
      }
      // 缁熶竴锛氳櫄褰变笂杈规部瀵瑰簲slot = (mouseY - ghostHeight/2 - bodyRect.top) / SLOT_HEIGHT
      if (dragState.type === 'move' && dayBodyRef.current) {
        const durationSlots = endSlot - startSlot;
        const dragGhostHeight = Math.max(24, durationSlots * SLOT_HEIGHT);
        const bodyRect = dayBodyRef.current.getBoundingClientRect();
        const ghostTopY = dragState.currentY - dragGhostHeight / 2;
        startSlot = clampStartSlot(pointerYToSlot(ghostTopY - bodyRect.top, 'round'), durationSlots);
        endSlot = startSlot + durationSlots;
        // 缁撴潫鏃堕棿涓嶈秴杩?4:00
        if (endSlot > GLOBAL_MAX_SLOT) {
          startSlot = clampStartSlot(GLOBAL_MAX_SLOT - durationSlots, durationSlots);
          endSlot = startSlot + durationSlots;
        }
        return { top: slotToDisplayTop(startSlot), height: (endSlot - startSlot) * SLOT_HEIGHT, startSlot, endSlot };
      }
      const slotDiff = Math.round((dragState.currentY - dragState.startY) / SLOT_HEIGHT);
        
      if (dragState.type === 'move') {
        startSlot += slotDiff;
        endSlot += slotDiff;
      } else if (dragState.type === 'resize-top') {
        startSlot += slotDiff;
      } else if (dragState.type === 'resize-bottom') {
        endSlot += slotDiff;
      }
      
      startSlot = Math.max(minStartSlot, startSlot);
      endSlot = Math.max(startSlot + 1, Math.min(endSlot, GLOBAL_MAX_SLOT));
    }
    
    return { top: slotToDisplayTop(startSlot), height: (endSlot - startSlot) * SLOT_HEIGHT, startSlot, endSlot };
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOverSlot(null);
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const slot = pointerYToSlot(y);
    const course = (window as any).courseDragData;
    if (course) {
      onDropCourse(course, day, slot);
    }
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault();
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const slot = pointerYToSlot(y);
    setDragOverSlot(slot);
  }

  function handleDragLeave() {
    setDragOverSlot(null);
  }

  const handleScheduleMouseDown = useCallback((e: React.MouseEvent, schedule: ScheduleEvent, hitZone: 'body' | 'top' | 'bottom') => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    // The second press belongs to a double click, even with small pointer jitter.
    if (e.detail > 1) return;

    dragStartPosRef.current = { x: e.clientX, y: e.clientY };
    hasDraggedRef.current = false;
    
    const startTime = dayjs(schedule.start_time);
    const endTime = dayjs(schedule.end_time);
    const startSlot = timeToSlot(startTime.hour(), startTime.minute());
    const endSlot = timeToSlot(endTime.hour(), endTime.minute());
    
    // 鈶?鍗曞嚮鏃朵笉鏄剧ず铏氬奖锛実hostVisible=false锛岀瓑榧犳爣绉诲姩瓒呰繃闃堝€兼墠鏄剧ず
    if (hitZone === 'top') {
      pendingDragRef.current = { type: 'resize-top', schedule, startSlot, endSlot, startY: e.clientY, currentY: e.clientY, currentX: e.clientX, ctrlKey: e.ctrlKey, ghostVisible: false };
    } else if (hitZone === 'bottom') {
      pendingDragRef.current = { type: 'resize-bottom', schedule, startSlot: endSlot, endSlot, startY: e.clientY, currentY: e.clientY, currentX: e.clientX, ctrlKey: e.ctrlKey, ghostVisible: false };
    } else {
      pendingDragRef.current = { type: 'move', schedule, startSlot, endSlot, startY: e.clientY, currentY: e.clientY, currentX: e.clientX, ctrlKey: e.ctrlKey, ghostVisible: false };
    }
  }, []);

  React.useEffect(() => {
    const handleMouseMove = (moveEvent: MouseEvent) => {
      const pending = pendingDragRef.current;
      if (!pending) return;
      if (dragStartPosRef.current && !hasDraggedRef.current) {
        const dx = Math.abs(moveEvent.clientX - dragStartPosRef.current.x);
        const dy = Math.abs(moveEvent.clientY - dragStartPosRef.current.y);
        if (Math.hypot(dx, dy) >= 6) {
          hasDraggedRef.current = true;
        }
      }
      
      if (!hasDraggedRef.current) return;
      const active = { ...pending, currentY: moveEvent.clientY, currentX: moveEvent.clientX, ctrlKey: moveEvent.ctrlKey, ghostVisible: true };
      pendingDragRef.current = active;
      setDragState(active);
    };
    
    const handleMouseUp = (upEvent: MouseEvent) => {
      const dragState = pendingDragRef.current;
      if (!dragState) return;
      if (hasDraggedRef.current && dragState && dayBodyRef.current) {
        
        // 鈶?妫€娴嬮紶鏍囨墍鍦ㄦ棩鏈熷垪锛堟敮鎸佽法鏃ユ湡銆佽法鍛ㄦ嫋鎷斤級
        let targetDay = day;
        const elem = document.elementFromPoint(upEvent.clientX, upEvent.clientY);
        let targetDayCol: HTMLElement | null = null;
        if (elem) {
          targetDayCol = elem.closest('[data-date]') as HTMLElement;
          if (targetDayCol && targetDayCol.dataset.date) {
            const foundDate = dayjs(targetDayCol.dataset.date);
            if (foundDate.isValid()) {
              targetDay = foundDate;
            }
          }
        }
        
        // 鈶?缁熶竴slot璁＄畻锛氳櫄褰变笂杈规部瀵瑰簲鏃堕棿 = (mouseY - ghostHeight/2 - bodyRect.top) / SLOT_HEIGHT
        const durationSlots = dragState.endSlot - dragState.startSlot;
        const dragGhostHeight = Math.max(24, durationSlots * SLOT_HEIGHT);
        let targetSlot = minStartSlot;
        let targetMinStartSlot = minStartSlot;
        if (dragState.type === 'move' && targetDayCol) {
          const targetBody = targetDayCol.querySelector('[data-day-body="true"]') as HTMLElement;
          if (targetBody) {
            const bodyRect = targetBody.getBoundingClientRect();
            const bodyMinStartSlot = getBodyMinStartSlot(targetBody);
            targetMinStartSlot = bodyMinStartSlot;
            const ghostTopY = upEvent.clientY - dragGhostHeight / 2;
            targetSlot = clampStartSlot(
              pointerYToSlot(ghostTopY - bodyRect.top, 'round', bodyMinStartSlot),
              durationSlots,
              bodyMinStartSlot
            );
          }
        } else {
          // resize: 浣跨敤鍘熸湁鍋忕Щ璁＄畻
          const slotDiff = Math.round((upEvent.clientY - dragState.startY) / SLOT_HEIGHT);
          targetSlot = dragState.startSlot + slotDiff;
        }
        
        // 鈶?鏀惧slot杈圭晫妫€鏌ワ紝鐢ㄥ叏灞€鑼冨洿
        // const globalMaxSlot = ((24 - MIN_START_HOUR) * 60) / SLOT_DURATION;
        
        if (dragState.type === 'move') {
          if (targetSlot >= targetMinStartSlot) {
            // 缁撴潫鏃堕棿涓嶈秴杩?4:00锛歴tartSlot + duration <= GLOBAL_MAX_SLOT
            const durationSlots = dragState.endSlot - dragState.startSlot;
            const maxStartSlot = GLOBAL_MAX_SLOT - durationSlots;
            const adjustedSlot = Math.max(targetMinStartSlot, Math.min(targetSlot, maxStartSlot));
            onDragSchedule?.(dragState.schedule, targetDay, adjustedSlot, upEvent.ctrlKey);
          }
        } else if (dragState.type === 'resize-top') {
          if (targetSlot >= minStartSlot && targetSlot < GLOBAL_MAX_SLOT) {
            onResizeSchedule?.(dragState.schedule, targetSlot, null);
          }
        } else if (dragState.type === 'resize-bottom') {
          if (targetSlot >= minStartSlot) {
            // 缁撴潫鏃堕棿涓嶈秴杩?4:00
            const adjustedSlot = Math.min(targetSlot, GLOBAL_MAX_SLOT);
            onResizeSchedule?.(dragState.schedule, null, adjustedSlot);
          }
        }
      }
      
      setDragState(null);
      pendingDragRef.current = null;
      dragStartPosRef.current = null;
    };
    const cancelDrag = () => {
      pendingDragRef.current = null;
      dragStartPosRef.current = null;
      setDragState(null);
    };
    
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', cancelDrag);
    
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', cancelDrag);
    };
  }, [day, minStartSlot, maxEndSlot, onDragSchedule, onResizeSchedule]);

  const handleScheduleClick = useCallback((e: React.MouseEvent<HTMLElement>, schedule: ScheduleEvent) => {
    if (hasDraggedRef.current) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    e.currentTarget.focus({ preventScroll: true });
    singleSelection?.select(schedule.id);
  }, [singleSelection]);

  const handleScheduleDoubleClick = useCallback((e: React.MouseEvent, schedule: ScheduleEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!hasDraggedRef.current) {
      onDoubleClickSchedule(schedule);
    }
  }, [onDoubleClickSchedule]);

  const paste = singleSelection?.paste;
  const pasteItems = paste ? [{
    key: 'paste', label: '粘贴课程（Ctrl+V）', onClick: () => paste(dateStr),
  }] : [];

  const getContextMenuItems = (schedule: ScheduleEvent): MenuProps['items'] => [
  {
    key: 'copy',
    label: '复制课程（Ctrl+C）',
    onClick: () => singleSelection?.copy(schedule.id),
  },
  ...pasteItems,
  { type: 'divider' },
  {
    key: 'delete',
    label: '删除课程',
    danger: true,
    onClick: () => { onDeleteSchedule?.(schedule.id); }
  },
  { type: 'divider' },
  {
    key: 'normal',
    label: '设为正常',
    disabled: schedule.status === ScheduleStatus.PLANNED,
    onClick: () => onScheduleStatusChange(schedule.id, ScheduleStatus.PLANNED)
  },
  {
    key: 'leave',
    label: '设为请假',
    disabled: schedule.status === ScheduleStatus.LEAVE,
    onClick: () => onScheduleStatusChange(schedule.id, ScheduleStatus.LEAVE)
  },
  {
    key: 'cancelled',
    label: '设为取消',
    disabled: schedule.status === ScheduleStatus.CANCELLED,
    onClick: () => onScheduleStatusChange(schedule.id, ScheduleStatus.CANCELLED)
  },
  { type: 'divider' },
  {
    key: 'refresh-course-info',
    label: '刷新课程信息',
    onClick: () => onRefreshSchedules?.([schedule.id])
  },
  {
    key: 'refresh-course-info-from-here',
    label: '刷新此课程从本节起的排课',
    onClick: () => onRefreshSchedules?.([schedule.id], true)
  },
  {
    key: 'open-schedule',
    label: '查看排课明细',
    onClick: () => onDoubleClickSchedule(schedule)
  }
];

  const weekDayLabels = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

  return (
    <div style={{
      minWidth: 0,
      border: '1px solid #d9d9d9',
      borderRadius: 8,
      overflow: 'hidden',
      background: 'transparent',
      borderColor: isHighlighted ? '#faad14' : (isToday ? '#1890ff' : '#d9d9d9'),
      boxShadow: isHighlighted ? '0 0 0 3px rgba(250, 173, 20, 0.22)' : undefined,
      transition: 'border-color 0.18s ease, box-shadow 0.18s ease'
    }} data-date={dateStr}>
      <div
        onDoubleClick={() => onDoubleClickDate(day)}
        style={{
          padding: '8px 4px',
          background: isToday ? '#1766b3' : isHoliday ? '#fff3f0' : '#f0f5fa',
          color: isToday ? '#fff' : isHoliday ? '#ab3427' : '#31465f',
          textAlign: 'center',
          fontWeight: 'bold',
          cursor: 'pointer',
          userSelect: 'none'
        }}
      >
        <div>{isToday ? '今天 · ' : ''}{weekDayLabels[dayIndex]}{isHoliday ? ` (${holidayName})` : ''}</div>
        <div style={{ fontSize: 12, fontWeight: 'normal', marginTop: 2 }}>
          {needsDayList ? (
            <Dropdown trigger={['contextMenu']} menu={{ items: [
              ...pasteItems,
              ...daySchedules.map(row => {
                const room = resolveCalendarRoomDisplay(row, courses.find(item => item.id === row.course_id) || {}, rooms);
                const time = dayjs(row.start_time).format('HH:mm') + '–' + dayjs(row.end_time).format('HH:mm');
                return { key: row.id, label: [time, row.course_name, room].filter(Boolean).join(' · '),
                  onClick: () => onDoubleClickSchedule(row) };
              }),
            ] }}>
              <button type="button" data-day-menu="true" title="右键查看当天课程清单"
                aria-label={dateStr + ' 当天课程清单'} aria-haspopup="menu"
                onClick={event => {
                  if (event.detail !== 0) return;
                  const { left, bottom } = event.currentTarget.getBoundingClientRect();
                  event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', {
                    bubbles: true, cancelable: true, clientX: left, clientY: bottom,
                  }));
                }}>{day.format('M月D日')}</button>
            </Dropdown>
          ) : day.format('M月D日')}
        </div>
      </div>

      <div
        ref={dayBodyRef}
        data-day-body="true"
        data-min-start-slot={minStartSlot}
        style={{ position: 'relative', height: bodyHeight }}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('[data-course-card]')) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const slot = Math.max(minStartSlot, Math.min(pointerYToSlot(e.clientY - rect.top), GLOBAL_MAX_SLOT - 1));
          onDoubleClickDate(day, slot);
        }}
      >
        {/* 时间格子线：动态最早时间作为表格起点，避免早于 8 点的课程压进日期表头 */}
        {Array.from({ length: Math.ceil((maxEndSlot - minStartSlot) / 12) + 1 }).map((_, slotIdx) => {
          const lineSlot = minStartSlot + slotIdx * 12;
          const lineTop = slotToDisplayTop(lineSlot);
          if (lineTop > bodyHeight) return null;
          return (
            <div
              key={slotIdx}
              style={{
                position: 'absolute',
                top: lineTop,
                left: 0,
                right: 0,
                height: 1,
                borderBottom: '1px solid rgba(0,0,0,0.08)'
              }}
            />
          );
        })}
        {/* 缁撴潫鏃堕棿搴曠嚎锛氱‘淇濊秴鍑烘渶鍚庝竴鏍兼椂浠嶆湁搴曡竟绾?*/}
        <div style={{
          position: 'absolute',
          top: bodyHeight - 1,
          left: 0, right: 0,
          height: 1,
          borderBottom: '1px solid rgba(0,0,0,0.08)'
        }} />

        {/* 鎷栧叆课程棰勮 */}
        {dragOverSlot !== null && (() => {
          const { hour, minute } = slotToTime(dragOverSlot);
          const dragCourse = (window as any).courseDragData as Course | undefined;
          const startStr = formatTime(hour, minute);
          const durMin = dragCourse?.default_duration_minutes || 120;
          const endSlot = dragOverSlot + Math.floor(durMin / 5);
          const { hour: endH, minute: endM } = slotToTime(endSlot);
          const endStr = formatTime(endH, endM);
          const roomInfo = resolveCalendarRoomDisplay({}, dragCourse || {}, rooms);
          return (
            <div style={{
              position: 'absolute',
              top: slotToDisplayTop(dragOverSlot),
              left: 4,
              right: 4,
              height: Math.max(24, Math.floor(durMin / 5) * SLOT_HEIGHT),
              background: 'rgba(24,144,255,0.25)',
              border: '2px dashed #1890ff',
              borderRadius: 6,
              zIndex: 50,
              pointerEvents: 'none',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              alignItems: 'center',
              boxShadow: '0 4px 20px rgba(24,144,255,0.3)'
            }}>
              <div style={{ fontSize: 12, fontWeight: 'bold', color: '#1890ff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}>
                {dragCourse ? getCourseDisplayName(dragCourse, '课程') : '课程'}
              </div>
              <div style={{ fontSize: 10, color: '#666', marginTop: 2 }}>
                {roomInfo && <span>{roomInfo} </span>}
                <span style={{ color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(255,77,79,0.15)', padding: '0 2px', borderRadius: 2 }}>{startStr}</span>
                <span> - </span>
                <span style={{ color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(255,77,79,0.15)', padding: '0 2px', borderRadius: 2 }}>{endStr}</span>
              </div>
            </div>
          );
        })()}

        {daySchedules.map(schedule => {
          if (batchPhase === 'dragging' && !batchIsCopy && selectedCourseIds.includes(schedule.id)) return null;
          const pos = dragState && dragState.schedule.id === schedule.id 
            ? getCurrentDragPosition(schedule) 
            : getCoursePosition(schedule);
          const isDragging = dragState && dragState.schedule.id === schedule.id;
          const isFlashing = flashingIds.includes(schedule.id);
          const lane = lanes.get(schedule.id)!;
          const cardHeight = isDragging && dragState.type !== 'move' ? Math.max(24, pos.height) : lane.height;

          const courseColor = courseColorMap[schedule.course_id] || DEFAULT_COURSE_COLOR;
          const textColor = getTextColorForBackground(courseColor);
          const course = courses.find(item => item.id === schedule.course_id);
          const roomDisplay = resolveCalendarRoomDisplay(schedule, course || {}, rooms);
          const label = [schedule.course_name, roomDisplay, dayjs(schedule.start_time).format('HH:mm') + '–' + dayjs(schedule.end_time).format('HH:mm')].filter(Boolean).join(' · ');

          return (
            <React.Fragment key={schedule.id}>
              <Dropdown
                menu={{ items: getContextMenuItems(schedule) }}
                trigger={['contextMenu']}
              >
                <div
                  data-course-card="true"
                  aria-pressed={singleSelection?.id === schedule.id}
                  onContextMenu={() => singleSelection?.select(schedule.id)}
                  role="button" tabIndex={0} title={label} aria-label={label}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.stopPropagation();
                      onDoubleClickSchedule(schedule);
                    }
                  }}
                  data-overlap={lane.count>1?'true':undefined}
                  data-short={pos.height<36?'true':undefined}
                  data-compact={cardHeight < 24 ? 'true' : undefined}
                  data-course-id={schedule.id}
                  data-schedule-id={schedule.id}
                  style={{
                    position: 'absolute',
                    top: pos.top,
                    left: lane.count === 1 ? 4 : `calc(${lane.index * 100 / lane.count}% + 1px)`,
                    right: lane.count === 1 ? 4 : `calc(${(lane.count - lane.index - 1) * 100 / lane.count}% + 1px)`,
                    height: cardHeight,
                    boxSizing: 'border-box',
                    overflow: 'hidden',
                    borderRadius: 6,
                    padding: lane.count > 1 ? '1px' : '2px 4px',
                    cursor: isDragging ? 'grabbing' : 'move',
                    ...getStatusStyle(schedule.status, courseColor),
                    zIndex: isDragging ? 100 : 10,
                    opacity: isDragging && dragState.ghostVisible && dragState.type === 'move' && !dragState.ctrlKey ? 0 : 1,
                    boxShadow: isDragging && dragState.ghostVisible && dragState.type === 'move' && !dragState.ctrlKey ? 'none' : (isDragging && dragState.ghostVisible ? '0 4px 16px rgba(24,144,255,0.4)' : 'none'),
                    transition: (isDragging && dragState.ghostVisible) ? 'none' : 'all 0.1s',
                    // 鈶?Ctrl+鎷栨嫿鏃跺師妗嗕繚鎸佸畬鏁翠笉閫忔槑锛屼粎缁胯壊铏氱嚎杈规楂樹寒
                    border: isDragging && dragState.ghostVisible && dragState.ctrlKey ? '3px dashed #52c41a' : undefined,
                    // 鎵归噺鍒犻櫎闂儊鍔ㄧ敾
                    animation: isFlashing ? 'batchFlash 0.6s ease-in-out infinite' : undefined,
                  }}
                  onClick={(e) => handleScheduleClick(e, schedule)}
                  onDoubleClick={(e) => handleScheduleDoubleClick(e, schedule)}
                  onMouseDown={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const relY = e.clientY - rect.top;
                    const edge = Math.min(6, rect.height / 4);
                    if (relY <= edge) {
                      handleScheduleMouseDown(e, schedule, 'top');
                    } else if (relY >= rect.height - edge) {
                      handleScheduleMouseDown(e, schedule, 'bottom');
                    } else {
                      handleScheduleMouseDown(e, schedule, 'body');
                    }
                  }}
                >
                  {/* 课程妗嗗唴瀹硅嚜閫傚簲灞呬腑 */}
                  <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    height: '100%',
                    overflow: 'hidden',
                    justifyContent: 'center',
                    alignItems: 'center'
                  }}>
                    <div style={{
                      fontSize: 14,
                      fontWeight: 'bold',
                      color: textColor,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      lineHeight: 1.2,
                      textAlign: 'center',
                      maxWidth: '100%',
                      flexShrink: 0
                    }}>
                      {schedule.course_name}
                    </div>

                    <div style={{
                      fontSize: 12,
                      color: textColor,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      lineHeight: 1.2,
                      textAlign: 'center',
                      maxWidth: '100%',
                      flexShrink: 0,
                      marginTop: 1
                    }}>
                      {lane.count===1&&isDragging&&roomDisplay&&`${roomDisplay} `}
                      {isDragging ? (() => {
                        const cs = pos.startSlot;
                        const ce = pos.endSlot;
                        const { hour: sh, minute: sm } = slotToTime(cs);
                        const { hour: eh, minute: em } = slotToTime(ce);
                        const st = `${String(sh).padStart(2,'0')}:${String(sm).padStart(2,'0')}`;
                        const et = `${String(eh).padStart(2,'0')}:${String(em).padStart(2,'0')}`;
                        const isCtrlDrag = dragState.ctrlKey;
                        const highlightStart = (dragState.type === 'move' && !isCtrlDrag) || dragState.type === 'resize-top';
                        const highlightEnd = (dragState.type === 'move' && !isCtrlDrag) || dragState.type === 'resize-bottom';
                        return <>
                          <span style={{ color: highlightStart ? '#ff4d4f' : textColor, fontWeight: highlightStart ? 'bold' : 'normal', background: highlightStart ? 'rgba(255,77,79,0.15)' : 'none', padding: '0 2px', borderRadius: 2 }}>{st}</span>
                          <span style={{ color: textColor }}>-</span>
                          <span style={{ color: highlightEnd ? '#ff4d4f' : textColor, fontWeight: highlightEnd ? 'bold' : 'normal', background: highlightEnd ? 'rgba(255,77,79,0.15)' : 'none', padding: '0 2px', borderRadius: 2 }}>{et}</span>
                        </>;
                      })() : (
                        <>
                          {dayjs(schedule.start_time).format('HH:mm')}{lane.count>1&&pos.height>=42?<br/>:'-'}{dayjs(schedule.end_time).format('HH:mm')}
                          {lane.count === 1 && (lane.height < 24 ? null : roomDisplay && ' · ' + roomDisplay)}
                        </>
                      )}
                    </div>
                  </div>
                  {/* 杈规部resize鍖哄煙 */}
                  <div style={{
                    position: 'absolute',
                    top: -2,
                    left: 0,
                    right: 0,
                    height: 6,
                    cursor: 'n-resize',
                    zIndex: 20
                  }} />
                  <div style={{
                    position: 'absolute',
                    bottom: -2,
                    left: 0,
                    right: 0,
                    height: 6,
                    cursor: 's-resize',
                    zIndex: 20
                  }} />
                </div>
              </Dropdown>
            </React.Fragment>
          );
        })}
      </div>
      {/* 鈶犫憽 璺ㄦ棩鏈?璺ㄥ懆鎷栨嫿娴姩铏氬奖 - 灏哄涓庣湡瀹炶绋嬫涓€鑷达紝鈶や粎绉诲姩瓒呰繃闃堝€兼樉绀?*/}
      {dragState && dragState.type === 'move' && dragState.ghostVisible && (() => {
        const durationSlots = dragState.endSlot - dragState.startSlot;
        const ghostHeight = Math.max(24, durationSlots * SLOT_HEIGHT);
        const ghostWidth = (dayBodyRef.current?.clientWidth ?? COLUMN_WIDTH) - 8;
        
        // 鈶?铏氬奖鏃堕棿鍩轰簬涓婅竟娌?ghostY=currentY-ghostHeight/2)璁＄畻锛岃€岄潪榧犳爣涓績
        let ghostStartSlot = 0;
        let ghostMinStartSlot = minStartSlot;
        if (dayBodyRef.current) {
          const bodyRect = dayBodyRef.current.getBoundingClientRect();
          const ghostTopY = dragState.currentY - ghostHeight / 2;
          ghostStartSlot = clampStartSlot(
            pointerYToSlot(ghostTopY - bodyRect.top, 'round', ghostMinStartSlot),
            durationSlots,
            ghostMinStartSlot
          );
        }
        // 鈶?妫€娴嬫槸鍚﹁法鏃?璺ㄥ懆锛岀敤鐩爣day body閲嶇畻
        try {
          const elem = document.elementFromPoint(dragState.currentX, dragState.currentY);
          if (elem) {
            const dayCol = elem.closest('[data-date]') as HTMLElement;
            if (dayCol && dayCol.dataset.date && dayCol.dataset.date !== dateStr) {
              const targetBody = dayCol.querySelector('[data-day-body="true"]') as HTMLElement;
              if (targetBody) {
                const bodyRect = targetBody.getBoundingClientRect();
                ghostMinStartSlot = getBodyMinStartSlot(targetBody);
                const ghostTopY = dragState.currentY - ghostHeight / 2;
                ghostStartSlot = clampStartSlot(
                  pointerYToSlot(ghostTopY - bodyRect.top, 'round', ghostMinStartSlot),
                  durationSlots,
                  ghostMinStartSlot
                );
              }
            }
          }
        } catch(e) {}
        
        const ghostEndSlot = ghostStartSlot + durationSlots;
        // 缁撴潫鏃堕棿涓嶈秴杩?4:00
        if (ghostEndSlot > GLOBAL_MAX_SLOT) {
          ghostStartSlot = clampStartSlot(GLOBAL_MAX_SLOT - durationSlots, durationSlots, ghostMinStartSlot);
        }
        const ghostEndSlotClamped = Math.min(ghostStartSlot + durationSlots, GLOBAL_MAX_SLOT);
        const { hour: sh, minute: sm } = slotToTime(ghostStartSlot);
        const { hour: eh, minute: em } = slotToTime(ghostEndSlotClamped);
        const startTimeStr = String(sh).padStart(2,'0') + ':' + String(sm).padStart(2,'0');
        const endTimeStr = String(eh).padStart(2,'0') + ':' + String(em).padStart(2,'0');
        let ghostX = (dragState.currentX || 0) - ghostWidth / 2;
        let ghostY = (dragState.currentY || 0) - ghostHeight / 2;
        const isCopy = dragState.ctrlKey;
        const ghostCourse = courses.find(item => item.id === dragState.schedule.course_id);
        const ghostRoomDisplay = resolveCalendarRoomDisplay(dragState.schedule, ghostCourse || {}, rooms);
        return (
        <div style={{
          position: 'fixed',
          left: ghostX,
          top: ghostY,
          width: ghostWidth,
          height: ghostHeight,
          borderRadius: 6,
          background: isCopy ? 'rgba(82,196,26,0.25)' : 'rgba(24,144,255,0.25)',
          border: isCopy ? '2px dashed #52c41a' : '2px dashed #1890ff',
          zIndex: 9999,
          pointerEvents: 'none',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: 'center',
          boxShadow: isCopy ? '0 4px 20px rgba(82,196,26,0.3)' : '0 4px 20px rgba(24,144,255,0.3)'
        }}>
          {/* 鈶?涓よ甯冨眬锛屽拰鐪熷疄课程妗嗗畬鍏ㄤ竴鑷达細课程鍚?+ 涓婅鍦板潃&璧锋鏃堕棿 */}
          <div style={{ fontSize: 12, fontWeight: 'bold', color: isCopy ? '#52c41a' : '#1890ff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.2, textAlign: 'center', maxWidth: ghostWidth - 8, flexShrink: 0 }}>
            {isCopy ? '复制 ' : ''}{dragState.schedule.course_name}
          </div>
          <div style={{ fontSize: 10, color: '#666', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: 1.2, textAlign: 'center', maxWidth: ghostWidth - 8, flexShrink: 0, marginTop: 2 }}>
            {ghostRoomDisplay && `${ghostRoomDisplay} `}
            <span style={{ color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(255,77,79,0.15)', padding: '0 2px', borderRadius: 2 }}>{startTimeStr}</span>
            <span style={{ color: '#666' }}>-</span>
            <span style={{ color: '#ff4d4f', fontWeight: 'bold', background: 'rgba(255,77,79,0.15)', padding: '0 2px', borderRadius: 2 }}>{endTimeStr}</span>
          </div>
        </div>
        );
      })()}
    </div>
  );
};

interface TwoWeeksViewProps {
  todayStr: string;
  schedules: ScheduleEvent[];
  currentMonday: Dayjs;
  selectedTeacherId: string | undefined;
  courses: Course[];
  rooms: any[];
  singleSelection?: SingleSelection;
  selectedCourseIds?: string[];
  batchPhase?: 'idle' | 'drawing' | 'selected' | 'dragging';
  batchIsCopy?: boolean;
  flashingIds?: string[];
  flashToggle?: boolean;
  highlightedDate?: Dayjs | null;
  onDoubleClickDate: (day: Dayjs, slot?: number) => void;
  onDoubleClickSchedule: (schedule: ScheduleEvent) => void;
  onScheduleStatusChange: (id: string, status: ScheduleStatus) => void;
  onDropCourse: (course: Course, day: Dayjs, slot: number) => void;
  onDragSchedule?: (schedule: ScheduleEvent, newDay: Dayjs, newSlot: number, ctrlKey: boolean) => void;
  onResizeSchedule?: (schedule: ScheduleEvent, newStartSlot: number | null, newEndSlot: number | null) => void;
  onDeleteSchedule?: (id: string) => void;
  onRefreshSchedules?: (ids: string[], includeFollowing?: boolean) => void;
  courseColorMap?: Record<string, string>;
}

const OneWeekRow: React.FC<{
  todayStr: string;
  startMonday: Dayjs;
  schedules: ScheduleEvent[];
  courses: Course[];
  rooms: any[];
  singleSelection?: SingleSelection;
  selectedCourseIds?: string[];
  batchPhase?: 'idle' | 'drawing' | 'selected' | 'dragging';
  batchIsCopy?: boolean;
  flashingIds?: string[];
  flashToggle?: boolean;
  highlightedDate?: Dayjs | null;
  onDoubleClickDate: (day: Dayjs, slot?: number) => void;
  onDoubleClickSchedule: (schedule: ScheduleEvent) => void;
  onScheduleStatusChange: (id: string, status: ScheduleStatus) => void;
  onDropCourse: (course: Course, day: Dayjs, slot: number) => void;
  onDragSchedule?: (schedule: ScheduleEvent, newDay: Dayjs, newSlot: number, ctrlKey: boolean) => void;
  onResizeSchedule?: (schedule: ScheduleEvent, newStartSlot: number | null, newEndSlot: number | null) => void;
  onDeleteSchedule?: (id: string) => void;
  onRefreshSchedules?: (ids: string[], includeFollowing?: boolean) => void;
  courseColorMap?: Record<string, string>;
}> = ({
  todayStr,
  startMonday,
  schedules,
  courses,
  rooms,
  singleSelection,
  selectedCourseIds = [],
  batchPhase = 'idle',
  batchIsCopy = false,
  flashingIds = [],
  flashToggle = false,
  highlightedDate,
  courseColorMap = {},
  onDoubleClickDate,
  onDoubleClickSchedule,
  onScheduleStatusChange,
  onDropCourse,
  onDragSchedule,
  onResizeSchedule,
  onDeleteSchedule,
  onRefreshSchedules
}) => {
  const weekDays: Dayjs[] = [];
  for (let i = 0; i < 7; i++) {
    weekDays.push(startMonday.add(i, 'day'));
  }

  const weekDateStr = startMonday.format('YYYY-MM-DD');
  const nextMondayStr = startMonday.add(7, 'day').format('YYYY-MM-DD');
  const visibleSchedules = schedules.filter(s => {
    if (s.status === ScheduleStatus.CANCELLED || s.status === ScheduleStatus.LEAVE) return false;
    const sDate = dayjs(s.start_time).format('YYYY-MM-DD');
    return sDate >= weekDateStr && sDate < nextMondayStr;
  });
  
  let dynMinHour = 8, dynMaxHour = 23;
  visibleSchedules.forEach(s => {
    const startT = dayjs(s.start_time);
    const endT = dayjs(s.end_time);
    const startHour = startT.hour() + startT.minute() / 60;
    const endHour = endT.hour() + endT.minute() / 60;
    if (startHour < dynMinHour) dynMinHour = Math.floor(startHour);
    if (endHour > dynMaxHour) dynMaxHour = Math.ceil(endHour);
  });

  return (
    <section aria-label={startMonday.format('YYYY年M月D日') + '起的一周'}>
      <div className="calendar-week-days">
        {weekDays.map((day, idx) => (
          <DailyView
            key={idx}
            day={day}
            dayIndex={idx}
            schedules={schedules}
            courses={courses}
            rooms={rooms}
            minHour={dynMinHour}
            maxHour={dynMaxHour}
            singleSelection={singleSelection}
            selectedCourseIds={selectedCourseIds}
            batchPhase={batchPhase}
            batchIsCopy={batchIsCopy}
            flashingIds={flashingIds}
            flashToggle={flashToggle}
            todayStr={todayStr}
            highlightedDate={highlightedDate}
            onDoubleClickDate={onDoubleClickDate}
            onDoubleClickSchedule={onDoubleClickSchedule}
            onScheduleStatusChange={onScheduleStatusChange}
            onDropCourse={onDropCourse}
            onDragSchedule={onDragSchedule}
            onResizeSchedule={onResizeSchedule}
            onDeleteSchedule={onDeleteSchedule}
            onRefreshSchedules={onRefreshSchedules}
            courseColorMap={courseColorMap}
          />
        ))}
      </div>
    </section>
  );
};

const TwoWeeksView: React.FC<TwoWeeksViewProps> = ({
  schedules,
  currentMonday,
  todayStr,
  selectedTeacherId,
  courses,
  rooms,
  singleSelection,
  selectedCourseIds = [],
  batchPhase = 'idle',
  batchIsCopy = false,
  flashingIds = [],
  flashToggle = false,
  highlightedDate,
  courseColorMap = {},
  onDoubleClickDate,
  onDoubleClickSchedule,
  onScheduleStatusChange,
  onDropCourse,
  onDragSchedule,
  onResizeSchedule,
  onDeleteSchedule,
  onRefreshSchedules
}) => {
  const containerRef = React.useRef<HTMLDivElement>(null);

  const filteredSchedules = schedules.filter(schedule => {
    if (!selectedTeacherId) return false; // 鈶?娌℃湁閫変腑鑰佸笀鏃朵笉鏄剧ず浠讳綍课程
    const course = courses.find(c => c.id === schedule.course_id);
    const owner = schedule.teacher_id || course?.teacher_id;
    return !owner || owner === selectedTeacherId;
  });

  return (
    <div className="calendar-weeks">
      <OneWeekRow
        todayStr={todayStr}
        startMonday={currentMonday}
        schedules={filteredSchedules}
        courses={courses}
        rooms={rooms}
        singleSelection={singleSelection}
        selectedCourseIds={selectedCourseIds}
        batchPhase={batchPhase}
        batchIsCopy={batchIsCopy}
        flashingIds={flashingIds}
        flashToggle={flashToggle}
        highlightedDate={highlightedDate}
        courseColorMap={courseColorMap}
        onDoubleClickDate={onDoubleClickDate}
        onDoubleClickSchedule={onDoubleClickSchedule}
        onScheduleStatusChange={onScheduleStatusChange}
        onDropCourse={onDropCourse}
        onDragSchedule={onDragSchedule}
        onResizeSchedule={onResizeSchedule}
        onDeleteSchedule={onDeleteSchedule}
        onRefreshSchedules={onRefreshSchedules}
      />
      <OneWeekRow
        todayStr={todayStr}
        startMonday={currentMonday.add(1, 'week')}
        schedules={filteredSchedules}
        courses={courses}
        rooms={rooms}
        singleSelection={singleSelection}
        selectedCourseIds={selectedCourseIds}
        batchPhase={batchPhase}
        batchIsCopy={batchIsCopy}
        flashingIds={flashingIds}
        flashToggle={flashToggle}
        highlightedDate={highlightedDate}
        courseColorMap={courseColorMap}
        onDoubleClickDate={onDoubleClickDate}
        onDoubleClickSchedule={onDoubleClickSchedule}
        onScheduleStatusChange={onScheduleStatusChange}
        onDropCourse={onDropCourse}
        onDragSchedule={onDragSchedule}
        onResizeSchedule={onResizeSchedule}
        onDeleteSchedule={onDeleteSchedule}
        onRefreshSchedules={onRefreshSchedules}
      />
    </div>
  );
};

interface SidebarProps {
  teachers: Teacher[];
  selectedTeacherId: string | undefined;
  courses: Course[];
}

const Sidebar: React.FC<SidebarProps> = ({
  teachers,
  selectedTeacherId,
  courses
}) => {
  const filteredCourses = (courses || []).filter(c =>
    c.active === true && (!selectedTeacherId || c.teacher_id === selectedTeacherId)
  );

  function handleDragStart(e: React.DragEvent, course: Course) {
    e.dataTransfer.setData('courseId', course.id);
    (window as any).courseDragData = course;
    e.dataTransfer.effectAllowed = 'copy';
    const img = new Image();
    img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    e.dataTransfer.setDragImage(img, 0, 0);
  }

  return (
    <div className="calendar-course-list">
      {selectedTeacherId && (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden', minHeight: 0 }}>
          <h4 style={{ margin: '0 0 8px 0', flexShrink: 0 }}>
            未结课程 ({filteredCourses.length})
          </h4>
          <div style={{ overflowY: 'auto', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 4 }}>
        {filteredCourses.map((course, index) => (
          <div
            key={course.id}
            draggable={course.active}
            onDragStart={e => handleDragStart(e, course)}
            style={{
              padding: '6px 10px',
              background: course.active ? 'white' : '#f5f5f5',
              border: '1px solid ' + (course.active ? '#d9d9d9' : '#ccc'),
              borderRadius: 6,
              cursor: course.active ? 'grab' : 'not-allowed',
              transition: 'all 0.3s',
              opacity: course.active ? 1 : 0.6,
              flexShrink: 0
            }}
            onMouseEnter={e => {
              if (!course.active) return;
              e.currentTarget.style.borderColor = '#1890ff';
              e.currentTarget.style.boxShadow = '0 2px 8px rgba(0,0,0,0.1)';
            }}
            onMouseLeave={e => {
              if (!course.active) return;
              e.currentTarget.style.borderColor = '#d9d9d9';
              e.currentTarget.style.boxShadow = 'none';
            }}
          >
            <div style={{ fontWeight: 'bold', fontSize: 14, color: '#1677bb' }}>
              {index + 1}. {getCourseDisplayName(course)}
            </div>
            <div style={{ fontSize: 12, color: '#555', marginTop: 1 }}>
              {course.year || course.name?.match(/^(\d{4})/)?.[1] || '-'} 年{' '}
              {course.semester || course.name?.match(/^\d{4}\s+(\S+学期)/)?.[1] || '-'}
            </div>
            {course.type !== undefined && (
              <div style={{ fontSize: 12, color: '#555', marginTop: 1 }}>
                {course.room_name && `${course.room_name} `}{course.type === CourseType.ONE_ON_ONE ? '一对一' : course.type === CourseType.ONE_ON_TWO ? '一对二' : '班课'}
              </div>
            )}
          </div>
        ))}
        {filteredCourses.length === 0 && (
          <div style={{ textAlign: 'center', color: '#999', padding: '20px 0', fontSize: 14 }}>
            暂无未结课程
          </div>
        )}
          </div>
        </div>
      )}
      {!selectedTeacherId && teachers.length > 0 && (
        <div style={{ textAlign: 'center', color: '#999', padding: '40px 0', fontSize: 14 }}>
          请先选择老师
        </div>
      )}
    </div>
  );
};

interface ScheduleCalendarProps {
  context?: CourseCalendarContext;
  titleHost?: HTMLSpanElement | null;
}

const ScheduleCalendar: React.FC<ScheduleCalendarProps> = ({ context, titleHost }) => {
  const [schedules, setSchedules] = useState<ScheduleEvent[]>([]);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const schedulesHydratedRef = useRef(false);
  const schedulesDirtyRef = useRef(false);
  const pendingSaveNoticeRef = useRef<string | null>(null);
  const loadingSchedulesRef = useRef(false);
  const [todayStr, setTodayStr] = useState(() => dayjs().format('YYYY-MM-DD'));
  const weekStart = dayjs(todayStr).startOf('isoWeek').format('YYYY-MM-DD');
  const [manualMonday, setManualMonday] = useState<Dayjs | null>(null);
  const currentMonday = useMemo(() => manualMonday ?? dayjs(weekStart), [manualMonday, weekStart]);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleEvent | null>(null);
  const [selection, setSelection] = useState<Dayjs | 'today' | null>(null);
  const highlightedDate = selection === 'today' ? dayjs(todayStr) : selection;
  const [form] = Form.useForm();
  const [courses, setCourses] = useState<Course[]>([]);
  const [rooms, setRooms] = useState<any[]>([]);

  // 课程颜色映射（course_id → 背景色），严格根据上课地址分配：同地址同色，不同地址尽量不同色
  const courseColorMap = useMemo(() => {
    return buildCourseColorMap(courses, rooms);
  }, [courses, rooms]);

  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [allStudents, setAllStudents] = useState<Student[]>([]);
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | undefined>(undefined);
  const [teacherInitialized, setTeacherInitialized] = useState(false);

  const [batchDates, setBatchDates] = useState<Dayjs[]>([dayjs()]);
  const [batchDateStepDays, setBatchDateStepDays] = useState(1);
  const [refreshDateRange, setRefreshDateRange] = useState<[Dayjs, Dayjs] | null>([currentMonday, currentMonday.add(13, 'day')]);
  const [refreshRangeOpen, setRefreshRangeOpen] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!refreshNotice) return;
    const timer = window.setTimeout(() => setRefreshNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [refreshNotice]);
  const [modalTeacherId, setModalTeacherId] = useState<string | undefined>(undefined);
  const editorCourseId: string | undefined = Form.useWatch('courseId', form);
  const editorDuration: number | undefined = Form.useWatch('duration', form);
  const editorDurationOptions = [30, 40, 60, 80, 90, 120, 150, 180].map(minutes => ({
    value: minutes / 60, label: `${minutes} 分钟`,
  }));
  if (editorDuration && !editorDurationOptions.some(option => option.value === editorDuration)) {
    editorDurationOptions.push({ value: editorDuration, label: `${Math.round(editorDuration * 60)} 分钟` });
  }
  const editorCourse = courses.find(course => course.id === editorCourseId);
  const editorLesson = editingSchedule?.course_id === editorCourseId ? editingSchedule : null;
  const editorPricings = editorLesson?.student_pricings ?? editorCourse?.student_pricings ?? [];
  const editorBillingUnit = editorLesson?.billing_unit || editorCourse?.billing_unit || BillingUnit.PER_HOUR;
  const editorTeacherOptions = teachers.map(teacher => ({ label: teacher.name, value: teacher.id }));
  if (modalTeacherId && !editorTeacherOptions.some(option => option.value === modalTeacherId)) {
    editorTeacherOptions.push({ label: editingSchedule?.teacher_name || '原任课老师', value: modalTeacherId });
  }
  const editorCourseOptions = courses
    .filter(course => (course.active || course.id === editingSchedule?.course_id) && !!modalTeacherId && String(course.teacher_id) === String(modalTeacherId))
    .map(course => ({ label: getCourseDisplayName(course), value: course.id }));
  if (editingSchedule && !editorCourseOptions.some(option => option.value === editingSchedule.course_id)) {
    editorCourseOptions.push({ label: getCourseDisplayName(undefined, editingSchedule.course_name), value: editingSchedule.course_id });
  }
  const editorRoomOptions = rooms.map(room => ({ label: room.address ? `${room.name} (${room.address})` : room.name, value: room.id }));
  if (editingSchedule?.room && !rooms.some(room => room.id === editingSchedule.room || room.name === editingSchedule.room)) {
    editorRoomOptions.push({ label: editingSchedule.room, value: editingSchedule.room });
  }

  const MAX_HISTORY = 10;
  const [history, setHistory] = useState<{ past: ScheduleEvent[][]; future: ScheduleEvent[][] }>({ past: [], future: [] });
  const pastRef = useRef(history.past);
  const futureRef = useRef(history.future);
  useEffect(() => { pastRef.current = history.past; }, [history.past]);
  useEffect(() => { futureRef.current = history.future; }, [history.future]);

  // 鈶?甯﹀巻鍙茶褰曠殑 setSchedules 鍖呰
  const setSchedulesWithHistory = useCallback((
    newSchedulesOrUpdater: ScheduleEvent[] | ((prev: ScheduleEvent[]) => ScheduleEvent[]), persist = true,
  ) => {
    if (persist) schedulesDirtyRef.current = true;
    setSchedules(prev => {
      const newSchedules = typeof newSchedulesOrUpdater === 'function'
        ? newSchedulesOrUpdater(prev)
        : newSchedulesOrUpdater;
      const isChanged = JSON.stringify(newSchedules) !== JSON.stringify(prev);
      if (isChanged) {
        setHistory(h => ({
          past: [...h.past.slice(-(MAX_HISTORY - 1)), [...prev]],
          future: [],
        }));
      }
      return newSchedules;
    });
  }, []);

  // 鎵归噺閫夋嫨鎷栨嫿锛堜娇鐢ㄥ巻鍙插寘瑁呭洖璋冿級
  const { batchVisuals, singleSelection, phase: batchPhase, selectedCourseIds, isCopy: batchIsCopy, flashingIds, flashToggle, setSchedules: setBatchSchedules, setCourses: setBatchCourses, setRooms: setBatchRooms } = useBatchSelection(containerRef, currentMonday, setSchedulesWithHistory, (ids: string[]) => {
    const db = (window as any).dbService;
    const stateVisibleIds = new Set(schedules.map(s => s.id));
    const dbMissingIds: string[] = [];
    const staleLocalIds: string[] = [];
    const failedDeletes: string[] = [];
    const deletedIds = ids.filter(id => {
      if (db?.deleteSchedule) {
        const deleted = db.deleteSchedule(id);
        if (!deleted) {
          dbMissingIds.push(id);
          if (stateVisibleIds.has(id)) {
            staleLocalIds.push(id);
            return true;
          }
          failedDeletes.push(id);
          return false;
        }
        return deleted;
      }
      if (stateVisibleIds.has(id)) {
        return true;
      }
      failedDeletes.push(id);
      return false;
    });

    if (deletedIds.length > 0) {
      setSchedulesWithHistory(prev => prev.filter(s => !deletedIds.includes(s.id)));
      (window as any).operateLogger?.log('删除', `批量删除排课：${deletedIds.length} 节`, '课程表');
    }

    if (failedDeletes.length > 0) {
      message.warning(`已删除 ${deletedIds.length} 节课程，${failedDeletes.length} 节未找到或删除失败`);
    } else if (staleLocalIds.length > 0) {
      message.success(`已删除 ${deletedIds.length} 节课程（含 ${staleLocalIds.length} 节本地残留记录）`);
    } else {
      message.success(`已删除 ${deletedIds.length} 节课程`);
    }
  }, (ids: string[]) => handleRefreshSelectedSchedules(ids), selectedTeacherId);

  // 鈶?鎾ら攢 Ctrl+Z
  const undo = useCallback(() => {
    const past = pastRef.current;
    if (past.length === 0) return;
    const prevState = past[past.length - 1];
    // UTF-8: history changes must persist through the same explicit-confirmation draft path.
    schedulesDirtyRef.current = true;
    setSchedules(cur => {
      setHistory(h => ({
        past: h.past.slice(0, -1),
        future: [...h.future, [...cur]],
      }));
      return prevState;
    });
    setBatchSchedules(prevState);
  }, [setBatchSchedules]);

  // 鈶?閲嶅仛 Ctrl+Y
  const redo = useCallback(() => {
    const future = futureRef.current;
    if (future.length === 0) return;
    const nextState = future[future.length - 1];
    schedulesDirtyRef.current = true;
    setSchedules(cur => {
      setHistory(h => ({
        past: [...h.past, [...cur]],
        future: h.future.slice(0, -1),
      }));
      return nextState;
    });
    setBatchSchedules(nextState);
  }, [setBatchSchedules]);

  // Ctrl+Z / Ctrl+Y 快捷键
  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        undo();
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [undo, redo]);

  React.useEffect(() => {
    let midnightTimer: number;
    const syncDate = () => {
      const now = dayjs();
      setTodayStr(now.format('YYYY-MM-DD'));
      window.clearTimeout(midnightTimer);
      // A sleeping PC may resume without a focus event or advancing Chromium timers.
      const untilMidnight = now.add(1, 'day').startOf('day').diff(now);
      midnightTimer = window.setTimeout(syncDate, Math.min(untilMidnight, 60_000));
    };
    syncDate();
    window.addEventListener('focus', syncDate);
    window.addEventListener('pageshow', syncDate);
    document.addEventListener('visibilitychange', syncDate);
    window.addEventListener('authority-projection-refreshed', syncDate);
    return () => {
      window.clearTimeout(midnightTimer);
      window.removeEventListener('focus', syncDate);
      window.removeEventListener('pageshow', syncDate);
      document.removeEventListener('visibilitychange', syncDate);
      window.removeEventListener('authority-projection-refreshed', syncDate);
    };
  }, []);

  React.useEffect(() => {
    const loadData = () => {
      try {
        const db = (window as any).dbService;
        if (!db) {
          setTimeout(loadData, 1000);
          return;
        }
        loadingSchedulesRef.current = true;
        const dbSchedules = readSchedulesFromPrimaryStore(db, localStorage).map(normalizeScheduleEvent);
        schedulesHydratedRef.current = true;
        setSchedules(prev => {
          if (JSON.stringify(prev) === JSON.stringify(dbSchedules)) return prev;
          return dbSchedules;
        });
        setBatchSchedules(dbSchedules);
        if (db.getAllCourses) {
          const coursesData = db.getAllCourses();
          setCourses([...coursesData]);
          setBatchCourses([...coursesData]);
          // 鑷姩鍚屾鏃堕棿琛ㄧ殑 room 涓庤绋嬫渶鏂?room_name锛屼互鍙?course_name锛堝寘鍚勾浠藉鏈燂級
          setSchedules(prev => prev.map(s => {
            const course = coursesData.find((c: Course) => c.id === s.course_id);
            if (course) {
              const updated: Partial<ScheduleEvent> = {};
              // 鍚屾课程鍚嶇О锛堝彧鏄剧ず绾绋嬪悕锛屼笉鍚勾浠藉鏈燂級
              const displayCourseName = getCourseDisplayName(course);
              if (displayCourseName && s.course_name !== displayCourseName) {
                updated.course_name = displayCourseName;
              }
              const courseYear = course.year !== undefined ? String(course.year) : undefined;
              const courseSemester = course.semester || undefined;
              if (s.course_year !== courseYear) {
                updated.course_year = courseYear;
              }
              if (s.course_semester !== courseSemester) {
                updated.course_semester = courseSemester;
              }
              if (Object.keys(updated).length > 0) {
                return { ...s, ...updated };
              }
            }
            return s;
          }));
        }
        window.setTimeout(() => {
          loadingSchedulesRef.current = false;
        }, 0);
        if (db.getAllTeachers) {
          const teachersData = db.getAllTeachers();
          setTeachers([...teachersData]);
        }
        if (db.getAllStudents) {
          setAllStudents([...db.getAllStudents()]);
        }
        if (db.getAllRooms) {
          const roomsData = db.getAllRooms();
          setRooms(roomsData);
          setBatchRooms(roomsData);
        }
      } catch (e) {
        loadingSchedulesRef.current = false;
        console.error('鍔犺浇鏁版嵁澶辫触', e);
      }
    };
    loadData();
    const interval = setInterval(loadData, 30000);
    // UTF-8: acknowledged cloud data updates the existing page, preserving original undo/redo.
    window.addEventListener('authority-projection-refreshed', loadData);
    return () => {
      clearInterval(interval);
      window.removeEventListener('authority-projection-refreshed', loadData);
    };
  }, []);

  // 鈶?鑷姩閫夋嫨绗竴浣嶈€佸笀
  React.useEffect(() => {
    if (!teacherInitialized && teachers.length > 0) {
      setSelectedTeacherId(teachers[0].id);
      setTeacherInitialized(true);
    }
  }, [teachers, teacherInitialized]);

  React.useEffect(() => {
    setRefreshDateRange([currentMonday, currentMonday.add(13, 'day')]);
  }, [currentMonday]);

  React.useEffect(() => {
    if (!context?.date && !context?.highlightToday) return;
    const target = dayjs(context.date);
    if (!target.isValid()) return;
    const followToday = context.highlightToday && (!context.scheduleId || target.isSame(dayjs(), 'day'));
    setSelection(followToday ? 'today' : target);
    setManualMonday(followToday ? null : target.startOf('isoWeek'));
  }, [context?.date, context?.highlightToday, context?.scheduleId]);

  React.useEffect(() => {
    if (!context?.scheduleId) return;
    const timer = window.setTimeout(() => {
      const card = containerRef.current?.querySelector(`[data-schedule-id="${context.scheduleId}"]`) as HTMLElement | null;
      if (!card) return;
      card.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      card.classList.add('schedule-card--context-highlight');
      window.setTimeout(() => card.classList.remove('schedule-card--context-highlight'), 2400);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [context?.scheduleId, schedules.length, currentMonday]);

  React.useEffect(() => {
    try {
      if (schedulesHydratedRef.current && schedulesDirtyRef.current && !loadingSchedulesRef.current) {
        schedulesDirtyRef.current = false;
        const saved = persistScheduleCalendarState((window as any).dbService, schedules, localStorage, {
          onSaved: () => {
            if (pendingSaveNoticeRef.current) message.success(pendingSaveNoticeRef.current);
            pendingSaveNoticeRef.current = null;
          },
          onFailed: (_error: unknown, restored: unknown[]) => {
            setSchedules(restored as ScheduleEvent[]);
            setHistory({ past: [], future: [] });
            if (pendingSaveNoticeRef.current) setModalVisible(true);
            pendingSaveNoticeRef.current = null;
            message.error('\u6392\u8bfe\u672a\u4fdd\u5b58\uff0c\u8bf7\u91cd\u8bd5\u3002');
          },
        });
        if (!saved) return;
      }
      setBatchSchedules(schedules);
      setBatchRooms(rooms);
    } catch (e) {
      console.error('淇濆瓨鏁版嵁澶辫触', e);
    }
  }, [schedules, rooms, setBatchSchedules, setBatchRooms]);

  function handleDoubleClickDate(day: Dayjs, slot?: number) {
    setEditingSchedule(null);
    form.resetFields();
    setModalTeacherId(undefined);
    form.setFieldValue('date', day);
    if (slot !== undefined) {
      const { hour, minute } = slotToTime(slot);
      const startTime = day.hour(hour).minute(minute).second(0).millisecond(0);
      form.setFieldsValue({
        startTime,
        endTime: startTime.add(DEFAULT_DURATION_HOURS, 'hour'),
        duration: DEFAULT_DURATION_HOURS,
      });
    }
    setBatchDates([day]);
    setModalVisible(true);
  }

  function handleDoubleClickSchedule(schedule: ScheduleEvent) {
    setEditingSchedule(schedule);
    const scheduleStart = dayjs(schedule.start_time);
    const scheduleEnd = dayjs(schedule.end_time);
    const startTimeDayjs = dayjs().hour(scheduleStart.hour()).minute(scheduleStart.minute()).second(0).millisecond(0);
    const endTimeDayjs = dayjs().hour(scheduleEnd.hour()).minute(scheduleEnd.minute()).second(0).millisecond(0);
    const diffMinutes = scheduleEnd.diff(scheduleStart, 'minute');
    const durationHours = diffMinutes / 60;
    const course = courses.find(c => c.id === schedule.course_id);
    
    form.resetFields();
    const teacherId = schedule.teacher_id || course?.teacher_id;
    setModalTeacherId(teacherId);
    form.setFieldsValue({
      date: scheduleStart.startOf('day'),
      startTime: startTimeDayjs,
      endTime: endTimeDayjs,
      duration: durationHours,
      courseId: schedule.course_id,
      teacherId,
      status: schedule.status,
      room: rooms.find(r => r.name === schedule.room)?.id || schedule.room,
    });
    setBatchDates([scheduleStart.startOf('day')]);
    setModalVisible(true);
  }

  function buildFinancialFieldsForSchedule(
    schedule: ScheduleEvent,
    course?: Course,
    overridePricings?: StudentCoursePricing[]
  ) {
    const teacherId = schedule.teacher_id || course?.teacher_id;
    const teacher = teachers.find(t => t.id === teacherId);
    return buildScheduleFinancialSnapshot({
      ...schedule,
      teacher_id: teacherId,
      teacher_name: schedule.teacher_name || teacher?.name || course?.teacher_name,
    }, course, overridePricings);
  }

  function handleScheduleStatusChange(id: string, status: ScheduleStatus) {
    const changedSchedule = schedules.find(s => s.id === id);
    if (!changedSchedule || changedSchedule.status === status) return;
    if (status === ScheduleStatus.PLANNED) {
      const overlap = checkOverlap(id, changedSchedule.start_time, changedSchedule.end_time, changedSchedule);
      if (overlap) {
        message.warning('与「' + overlap.course_name + '」时间冲突，无法恢复为正常');
        return;
      }
    }
    setSchedulesWithHistory(prev => prev.map(s => s.id === id ? { ...s, status } : s));
    message.success('状态已更新');
    if (changedSchedule) {
      const statusLabels: Record<string, string> = {
        [ScheduleStatus.PLANNED]: '正常',
        [ScheduleStatus.LEAVE]: '请假',
        [ScheduleStatus.CANCELLED]: '取消',
      };
      (window as any).operateLogger?.log('修改', `修改排课「${changedSchedule.course_name}」状态为「${statusLabels[status] || status}」`, '课程表');
    }
  }

  function handleDropCourse(course: Course, day: Dayjs, slot: number) {
    // 课程琛ㄥ彧鏄剧ず绾绋嬪悕
    const displayCourseName = getCourseDisplayName(course);
    const { hour: startH, minute: startM } = slotToTime(slot);
    const startTime = dayjs(day).hour(startH).minute(startM).second(0);
    // 有默认时长：直接创建课程框，不弹窗
    if (course.default_duration_minutes) {
      const endTime = startTime.add(course.default_duration_minutes, 'minute');
      const overlap = checkOverlap('', startTime.toISOString(), endTime.toISOString(), { course_id: course.id, teacher_id: course.teacher_id });
      if (overlap) {
        message.warning(`与「${overlap.course_name}」时间冲突，请调整位置`);
        return;
      }
      const baseSchedule: ScheduleEvent = {
        id: uuidv4(),
        course_id: course.id,
        course_name: displayCourseName,
        course_type: course.type,
        start_time: startTime.toISOString(),
        end_time: endTime.toISOString(),
        status: ScheduleStatus.PLANNED,
        room: course.room_id || course.room_name || '',
        course_year: course.year !== undefined ? String(course.year) : undefined,
        course_semester: course.semester || undefined,
      };
      const newSchedule: ScheduleEvent = {
        ...baseSchedule,
        ...buildFinancialFieldsForSchedule(baseSchedule, course),
      };
      const newSchedules = [...schedules, newSchedule];
      setSchedulesWithHistory(newSchedules);
      setBatchSchedules(newSchedules);
      message.success(`已添加「${displayCourseName}」(${startTime.format('HH:mm')}-${endTime.format('HH:mm')})`);
      (window as any).operateLogger?.log('创建', `创建排课「${displayCourseName}」(${startTime.format('YYYY-MM-DD HH:mm')}-${endTime.format('YYYY-MM-DD HH:mm')})`, '课程表');
      return;
    }
    // 鏃犻粯璁ゆ椂闀匡細寮圭獥鎵嬪姩璁剧疆
    const endTime = startTime.add(DEFAULT_DURATION_HOURS, 'hour');
    setEditingSchedule(null);
    form.resetFields();
    setModalTeacherId(course.teacher_id);
    form.setFieldsValue({
      date: day,
      startTime: startTime,
      endTime: endTime,
      courseId: course.id,
      teacherId: course.teacher_id,
      room: course.room_id || course.room_name,
      status: ScheduleStatus.PLANNED,
    });
    setBatchDates([day]);
    setModalVisible(true);
  }

  function checkOverlap(
    scheduleId: string, newStart: string, newEnd: string,
    target: Pick<ScheduleEvent, 'teacher_id' | 'course_id'>,
    rows: ScheduleEvent[] = schedules,
  ): ScheduleEvent | null {
    const teacher = (row: typeof target) => row.teacher_id || courses.find(c => c.id === row.course_id)?.teacher_id;
    const targetTeacher = teacher(target);
    const start = dayjs(newStart).valueOf();
    const end = dayjs(newEnd).valueOf();
    return rows.find(s => {
      if (s.id === scheduleId || s.status === ScheduleStatus.CANCELLED || s.status === ScheduleStatus.LEAVE) return false;
      return dayjs(s.start_time).valueOf() < end && dayjs(s.end_time).valueOf() > start && teacher(s) === targetTeacher;
    }) || null;
  }

  function handleDragSchedule(schedule: ScheduleEvent, newDay: Dayjs, newSlot: number, ctrlKey: boolean) {
    const { hour: startH, minute: startM } = slotToTime(newSlot);
    const oldStartDayjs = dayjs(schedule.start_time);
    const oldEndDayjs = dayjs(schedule.end_time);
    const durationMinutes = oldEndDayjs.diff(oldStartDayjs, 'minute');
    
    const newStartTime = dayjs(newDay).hour(startH).minute(startM).second(0);
    let newEndTime = newStartTime.add(durationMinutes, 'minute');
    // 缁撴潫鏃堕棿涓嶈秴杩?4:00锛氳法鍗堝鏃堕檺鍒跺埌23:55
    if (newEndTime.format('YYYY-MM-DD') !== newStartTime.format('YYYY-MM-DD')) {
      newEndTime = newStartTime.hour(23).minute(55);
    }
    const newStartTimeStr = newStartTime.toISOString();
    const newEndTimeStr = newEndTime.toISOString();
    
    // Copies must also check the source lesson, which remains in the calendar.
    const overlap = schedule.status === ScheduleStatus.PLANNED
      && checkOverlap(ctrlKey ? '' : schedule.id, newStartTimeStr, newEndTimeStr, schedule);
    if (overlap) {
      message.warning(`时间重叠：与「${overlap.course_name}」(${dayjs(overlap.start_time).format('HH:mm')}-${dayjs(overlap.end_time).format('HH:mm')})冲突，已恢复`);
      return;
    }
    
    if (ctrlKey) {
      const course = courses.find(c => c.id === schedule.course_id);
      const baseSchedule = {
        ...schedule,
        id: uuidv4(),
        room: resolveCalendarRoomDisplay(schedule, course, rooms) || schedule.room,
        start_time: newStartTimeStr,
        end_time: newEndTimeStr
      };
      const newSchedule = {
        ...baseSchedule,
        ...buildFinancialFieldsForSchedule(baseSchedule, course, schedule.student_pricings),
      };
      setSchedulesWithHistory(prev => [...prev, newSchedule]);
      message.success('课程已复制');
      (window as any).operateLogger?.log('复制', `复制排课「${schedule.course_name}」到 ${newStartTime.format('YYYY-MM-DD HH:mm')}-${newEndTime.format('HH:mm')}`, '课程表');
    } else {
      setSchedulesWithHistory(prev => prev.map(s => 
        s.id === schedule.id 
          ? (() => {
              const updated = { ...s, start_time: newStartTimeStr, end_time: newEndTimeStr };
              const course = courses.find(c => c.id === updated.course_id);
              return { ...updated, ...buildFinancialFieldsForSchedule(updated, course, updated.student_pricings) };
            })()
          : s
      ));
      message.success('课程已移动');
      (window as any).operateLogger?.log('移动', `移动排课「${schedule.course_name}」到 ${newStartTime.format('YYYY-MM-DD HH:mm')}-${newEndTime.format('HH:mm')}`, '课程表');
    }
  }

  function handleResizeSchedule(schedule: ScheduleEvent, newStartSlot: number | null, newEndSlot: number | null) {
    const oldStartTime = dayjs(schedule.start_time);
    const oldEndTime = dayjs(schedule.end_time);
    let startH = oldStartTime.hour();
    let startM = oldStartTime.minute();
    let endH = oldEndTime.hour();
    let endM = oldEndTime.minute();
    
    if (newStartSlot !== null) {
      const { hour, minute } = slotToTime(newStartSlot);
      startH = hour;
      startM = minute;
    }
    if (newEndSlot !== null) {
      const adjustedSlot = Math.min(newEndSlot, GLOBAL_MAX_SLOT);
      const { hour, minute } = slotToTime(adjustedSlot);
      endH = hour;
      endM = minute;
    }
    
    const newStartTime = oldStartTime.hour(startH).minute(startM).second(0).millisecond(0).toISOString();
    const newEndTime = oldStartTime.hour(endH).minute(endM).second(0).millisecond(0).toISOString();

    // Reject crossed resize handles before creating any local draft or history.
    if (!dayjs(newEndTime).isAfter(dayjs(newStartTime))) {
      message.warning('结束时间必须晚于开始时间，已恢复');
      return;
    }
    
    const overlap = schedule.status === ScheduleStatus.PLANNED
      && checkOverlap(schedule.id, newStartTime, newEndTime, schedule);
    if (overlap) {
      message.warning(`时间重叠：与「${overlap.course_name}」(${dayjs(overlap.start_time).format('HH:mm')}-${dayjs(overlap.end_time).format('HH:mm')})冲突，已恢复`);
      return;
    }
    
    setSchedulesWithHistory(prev => prev.map(s => 
      s.id === schedule.id 
        ? (() => {
            const updated = { ...s, start_time: newStartTime, end_time: newEndTime };
            const course = courses.find(c => c.id === updated.course_id);
            return { ...updated, ...buildFinancialFieldsForSchedule(updated, course, updated.student_pricings) };
          })()
        : s
    ));
    message.success('课程时间已调整');
  }

  function handleDeleteSchedule(id: string) {
    if (window.confirm('确定要删除这节课程吗？')) {
      const deletedSchedule = schedules.find(s => s.id === id);
      setSchedulesWithHistory(prev => prev.filter(s => s.id !== id));
      message.success('课程已删除');
      if (deletedSchedule) {
        (window as any).operateLogger?.log('删除', `删除排课「${deletedSchedule.course_name}」`, '课程表');
      }
    }
  }

  function handleSave() {
    const values = form.getFieldsValue();
    if (!values.startTime) { message.warning('请选择开始时间'); return; }
    if (!values.duration) { message.warning('请选择课程时长'); return; }
    if (!values.teacherId && !(editingSchedule && editingSchedule.course_id === values.courseId)) { message.warning('请选择老师'); return; }
    if (!values.courseId) { message.warning('请选择课程'); return; }
    form.validateFields().then(values => {
      const startDayjs = values.startTime;
      const durationHours = values.duration || DEFAULT_DURATION_HOURS;
      
      const course = courses.find(c => c.id === values.courseId);
      const courseName = getCourseDisplayName(course, editingSchedule?.course_name);
      
      const datesToSave = batchDates.length > 0 ? batchDates : [values.date];
      const newSchedules: ScheduleEvent[] = [];
      const newLessonPricings = editingSchedule ? undefined : course?.student_pricings?.map(pricing => ({
        ...pricing,
        status: values.studentPricings?.[pricing.student_id]?.status ?? pricing.status,
      }));
      let editLesson: ((schedule: ScheduleEvent) => ScheduleEvent) | undefined;
      const room = rooms.find(r => r.id === values.room)?.name || values.room;
      pendingSaveNoticeRef.current = '\u6392\u8bfe\u5df2\u4fdd\u5b58\u4e3a\u8349\u7a3f\uff0c\u786e\u8ba4\u540e\u63d0\u4ea4\u3002';
      
      const pending: ScheduleEvent[] = [];
      datesToSave.forEach((dateDayjs, index) => {
        const dateStr = dateDayjs.format('YYYY-MM-DD');
        const localStart = dayjs(dateDayjs).hour(startDayjs.hour()).minute(startDayjs.minute()).second(0).millisecond(0);
        const localEnd = localStart.add(durationHours * 60, 'minute');
        const startTimeStr = localStart.toISOString();
        const endTimeStr = localEnd.toISOString();
        
        const eId = index === 0 || editLesson ? editingSchedule?.id || '' : '';
        const target = {
          course_id: values.courseId,
          teacher_id: index === 0 && editingSchedule?.course_id === values.courseId
            ? editingSchedule?.teacher_id || course?.teacher_id : course?.teacher_id,
        };
        const active = (values.status || ScheduleStatus.PLANNED) === ScheduleStatus.PLANNED;
        const unchangedSlot = index === 0 && editingSchedule?.status === ScheduleStatus.PLANNED
          && editingSchedule.course_id === values.courseId
          && dayjs(editingSchedule.start_time).isSame(localStart) && dayjs(editingSchedule.end_time).isSame(localEnd);
        const overlap = active && !unchangedSlot && (checkOverlap(eId, startTimeStr, endTimeStr, target)
          || checkOverlap('', startTimeStr, endTimeStr, target, pending));
        if (overlap) {
          // UTF-8: cloud instants must display the same local time as calendar cards.
          message.warning(`时间重叠：${dateStr} 与「${overlap.course_name}」(${dayjs(overlap.start_time).format('HH:mm')}-${dayjs(overlap.end_time).format('HH:mm')})冲突，已恢复`);
          return;
        }
        
        if (active) pending.push({
          ...target, id: 'pending-' + index, course_name: courseName, course_type: course?.type || CourseType.ONE_ON_ONE,
          start_time: startTimeStr, end_time: endTimeStr, status: ScheduleStatus.PLANNED,
        });
        if (editingSchedule && index === 0) {
          editLesson = schedule => {
            const sameCourse = schedule.course_id === values.courseId;
            const basePricings = (sameCourse ? schedule.student_pricings : undefined) ?? course?.student_pricings ?? [];
            const updatedPricings = basePricings.map(pricing => {
              const changes = values.studentPricings?.[pricing.student_id];
              return {
                ...pricing,
                status: changes?.status ?? pricing.status,
                tuition: changes?.tuition === null ? 0 : changes?.tuition ?? pricing.tuition,
                teacher_fee: changes?.teacher_fee === null ? 0 : changes?.teacher_fee ?? pricing.teacher_fee,
              };
            });
            const updated: ScheduleEvent = {
              ...schedule,
              start_time: startTimeStr,
              end_time: endTimeStr,
              course_id: values.courseId,
              course_name: courseName,
              course_type: course?.type || schedule.course_type,
              status: values.status || ScheduleStatus.PLANNED,
              room,
              course_year: sameCourse ? schedule.course_year : course?.year !== undefined ? String(course.year) : undefined,
              course_semester: sameCourse ? schedule.course_semester : course?.semester,
              teacher_id: sameCourse ? schedule.teacher_id : course?.teacher_id,
              teacher_name: sameCourse ? schedule.teacher_name : course?.teacher_name,
              billing_unit: sameCourse ? schedule.billing_unit : course?.billing_unit,
              teacher_fee_mode: sameCourse ? schedule.teacher_fee_mode : course?.teacher_fee_mode,
            };
            return {
              ...updated,
              ...buildFinancialFieldsForSchedule(updated, course, updatedPricings),
            };
          };
          (window as any).operateLogger?.log('修改', `修改排课「${courseName}」时间 ${dayjs(startTimeStr).format('HH:mm')}-${dayjs(endTimeStr).format('HH:mm')}`, '课程表');
        } else {
          const baseSchedule: ScheduleEvent = {
            id: uuidv4(),
            course_id: values.courseId,
            course_name: courseName,
            course_type: course?.type || CourseType.ONE_ON_ONE,
            start_time: startTimeStr,
            end_time: endTimeStr,
            status: values.status || ScheduleStatus.PLANNED,
            room,
            course_year: course?.year !== undefined ? String(course.year) : undefined,
            course_semester: course?.semester || undefined,
          };
          const newSchedule: ScheduleEvent = {
            ...baseSchedule,
            ...buildFinancialFieldsForSchedule(baseSchedule, course, newLessonPricings),
          };
          newSchedules.push(newSchedule);
        }
      });
      
      if (newSchedules.length > 0) {
        const logDetail = `批量创建排课：${newSchedules.length} 节 - ${newSchedules.map(s => s.course_name.split(' ')[0]).filter(Boolean).join(', ')}`;
        (window as any).operateLogger?.log('创建', logDetail, '课程表');
      }
      
      if (!editLesson && newSchedules.length === 0) {
        pendingSaveNoticeRef.current = null;
        return;
      }
      setSchedulesWithHistory(prev => [
        ...prev.map(schedule => editLesson && editingSchedule?.id === schedule.id ? editLesson(schedule) : schedule),
        ...newSchedules,
      ]);
      setModalVisible(false);
    }).catch(err => {
      console.error(err);
    });
  }

  function goPrevWeek() {
    setManualMonday(currentMonday.subtract(1, 'week'));
  }

  function goNextWeek() {
    setManualMonday(currentMonday.add(1, 'week'));
  }

  function goToday() {
    setTodayStr(dayjs().format('YYYY-MM-DD'));
    setSelection('today');
    setManualMonday(null);
  }

  function handleAddSchedule() {
    setEditingSchedule(null);
    form.resetFields();
    setModalTeacherId(undefined);
    form.setFieldValue('date', dayjs());
    setBatchDates([dayjs()]);
    setModalVisible(true);
  }

  function refreshHasConflict(before: ScheduleEvent[], after: ScheduleEvent[]) {
    for (let i = 0; i < after.length; i++) {
      const row = after[i];
      if (row === before[i] || row.status !== ScheduleStatus.PLANNED || !before[i].teacher_id
          || row.teacher_id === before[i].teacher_id) continue;
      const conflict = checkOverlap(row.id, row.start_time, row.end_time, row, after);
      if (conflict) {
        message.warning('更新老师后与「' + conflict.course_name + '」时间冲突，未更新排课');
        return true;
      }
    }
    return false;
  }

  function handleRefreshCourseInfo() {
    if (!refreshDateRange) {
      message.warning('请选择日期范围');
      return;
    }
    const normalizedRange = normalizeRefreshDateRange(refreshDateRange);
    if (!normalizedRange) {
      message.warning('请选择完整日期范围');
      return;
    }
    const [startDate, endDate] = normalizedRange;
    const db = (window as any).dbService;
    const targetIds = schedules
      .filter(s => {
        const sDate = dayjs(s.start_time).startOf('day');
        return !sDate.isBefore(startDate) && !sDate.isAfter(endDate);
      })
      .map(s => s.id);
    const { next, count } = applyCourseRefresh(schedules, targetIds, (courseId: string) => db?.getAllCourses?.()?.find((c: any) => c.id === courseId));
    if (!count) {
      setRefreshNotice({ text: '所选日期内没有可更新的排课' });
      return;
    }
    if (refreshHasConflict(schedules, next)) return;
    if (!window.confirm(
      `批量更新所有老师 ${startDate.format('YYYY-MM-DD')} 至 ${endDate.format('YYYY-MM-DD')} 的 ${count} 节排课？\n\n学生学费、老师课时费、出勤状态和课程明细可能被覆盖。`
    )) return;
    setSchedulesWithHistory(next);
    setRefreshNotice({ text: `已更新 ${count} 条课程信息` });
  }

  function handleRefreshSelectedSchedules(ids: string[], includeFollowing = false) {
    let targetIds = Array.from(new Set((ids || []).map(String).filter(Boolean)));
    if (targetIds.length === 0) {
      message.warning('请先选择要刷新的课程');
      return;
    }
    const db = (window as any).dbService;
    const source: ScheduleEvent[] = includeFollowing ? db?.getAllSchedules?.() : schedules;
    let scope = '';
    if (includeFollowing) {
      if (!Array.isArray(source) || typeof db?.replaceSchedules !== 'function') {
        message.error('暂时无法读取排课，请稍后重试');
        return;
      }
      const anchor = source.find(schedule => schedule.id === targetIds[0]);
      const start = dayjs(anchor?.start_time);
      if (!anchor?.start_time || !start.isValid()) {
        message.warning('无法读取这节排课的上课时间');
        return;
      }
      targetIds = source
        .filter(schedule => schedule.course_id === anchor.course_id && schedule.start_time
          && dayjs(schedule.start_time).valueOf() >= start.valueOf())
        .map(schedule => schedule.id);
      scope = `「${anchor.course_name}」从 ${start.format('YYYY-MM-DD HH:mm')} 起（含本节），`;
    }
    const { next, count } = applyCourseRefresh(source, targetIds, (courseId: string) => db?.getAllCourses?.()?.find((c: any) => c.id === courseId));
    if (count === 0) {
      message.warning('所选课程未找到可刷新的课程信息');
      return;
    }
    if (refreshHasConflict(source, next)) return;
    if (!window.confirm(
      `${scope}更新所选 ${count} 节排课？\n\n学生学费、老师课时费、出勤状态和课程明细可能被覆盖。`
    )) return;
    if (includeFollowing) {
      try {
        // Preserve untouched rows from the primary store, including rows outside the calendar view.
        const targets = new Set(targetIds);
        const saved: ScheduleEvent[] = db.replaceSchedules(next);
        const refreshed = new Map(saved.filter(row => targets.has(row.id)).map(row => [row.id, normalizeScheduleEvent(row)]));
        setSchedulesWithHistory(prev => prev.map(row => refreshed.get(row.id) || row), false);
      } catch (_error) {
        message.error('未能保存排课刷新结果，请重试');
        return;
      }
    } else {
      setSchedulesWithHistory(next);
    }
    setRefreshNotice({ text: `已更新 ${count} 条课程信息` });
  }

  const upcomingHolidays = getUpcomingHolidays();

  const teacherTitle = (
    <span className="calendar-title">
      <Select
        aria-label="切换课程表老师"
        className="calendar-title__teacher"
        variant="borderless" suffixIcon={null} showSearch allowClear
        placeholder="选择老师" value={selectedTeacherId}
        popupMatchSelectWidth={false} optionFilterProp="label"
        options={teachers.map(t => ({ value: t.id, label: t.name }))}
        onChange={setSelectedTeacherId}
      />
      {selectedTeacherId ? '的课程表' : '课程表'}
    </span>
  );

  return (
    <div className="course-calendar-page">
      {titleHost ? createPortal(teacherTitle, titleHost) : <h1>{teacherTitle}</h1>}
      <WorkbenchLayout
        sidebar={
          <Sidebar
            teachers={teachers}
            selectedTeacherId={selectedTeacherId}
            courses={courses}
          />
        }
        canvas={
          <div className="schedule-workspace">
            <Card size="small" className="schedule-workspace__toolbar">
              <Space className="schedule-toolbar" size={6}>
                <Button onClick={goPrevWeek}>上一周</Button>
                <Button onClick={goToday}>本周</Button>
                <Button onClick={goNextWeek}>下一周</Button>
                <DatePicker
                  className="schedule-toolbar__jump-date"
                  aria-label="选择日期"
                  placeholder=""
                  inputReadOnly
                  value={highlightedDate || undefined}
                  onChange={(date) => {
                    if (!date) return;
                    if (date.isSame(dayjs(), 'day')) return goToday();
                    setSelection(date);
                    setManualMonday(date.startOf('isoWeek'));
                  }}
                  format="YYYY-MM-DD"
                  allowClear={false}
                  title={highlightedDate ? "选择日期（" + highlightedDate.format("YYYY-MM-DD") + "）" : "选择日期"}
                />
                <Divider type="vertical" />
                <Button
                  onClick={undo}
                  disabled={history.past.length === 0}
                  icon={<HistoryIcon />}
                  aria-label="撤销"
                  title="撤销 (Ctrl+Z)"
                />
                <Button
                  onClick={redo}
                  disabled={history.future.length === 0}
                  icon={<HistoryIcon redo />}
                  aria-label="重做"
                  title="重做 (Ctrl+Y)"
                />
                <Button type="primary" onClick={handleAddSchedule}>排课</Button>
                <Divider type="vertical" />
                <Popover
                  trigger="click"
                  placement="bottomRight"
                  open={refreshRangeOpen}
                  onOpenChange={setRefreshRangeOpen}
                  title="更新所有老师的排课"
                  content={
                    <Space direction="vertical" size={12}>
                      <Space>
                        <DatePicker
                          aria-label="开始日期"
                          placeholder="开始日期"
                          value={refreshDateRange?.[0] || undefined}
                          onChange={(date) => setRefreshDateRange(prev => updateRefreshDateRangeBoundary(prev, 'start', date) as [Dayjs, Dayjs])}
                          format="YYYY-MM-DD"
                          allowClear={false}
                          getPopupContainer={trigger => trigger.parentElement!}
                        />
                        <span>至</span>
                        <DatePicker
                          aria-label="截止日期"
                          placeholder="截止日期"
                          value={refreshDateRange?.[1] || undefined}
                          onChange={(date) => setRefreshDateRange(prev => updateRefreshDateRangeBoundary(prev, 'end', date) as [Dayjs, Dayjs])}
                          format="YYYY-MM-DD"
                          allowClear={false}
                          getPopupContainer={trigger => trigger.parentElement!}
                        />
                      </Space>
                      <Button onClick={() => {
                        setRefreshRangeOpen(false);
                        handleRefreshCourseInfo();
                      }}>确认日期范围</Button>
                    </Space>
                  }
                >
                  <Button aria-expanded={refreshRangeOpen}>批量更新排课</Button>
                </Popover>
              </Space>
              <span className="schedule-toolbar__notice" role="status">{refreshNotice?.text}</span>
            </Card>
            <div className="schedule-workspace__board" ref={containerRef}>
              <div data-anchor="true" style={{ position: 'relative' }}>
                <TwoWeeksView
                  schedules={schedules}
                  currentMonday={currentMonday}
                  todayStr={todayStr}
                  selectedTeacherId={selectedTeacherId}
                  courses={courses}
                  rooms={rooms}
                  singleSelection={singleSelection}
                  selectedCourseIds={selectedCourseIds}
                  batchPhase={batchPhase}
                  batchIsCopy={batchIsCopy}
                  flashingIds={flashingIds}
                  flashToggle={flashToggle}
                  highlightedDate={highlightedDate}
                  courseColorMap={courseColorMap}
                  onDoubleClickDate={handleDoubleClickDate}
                  onDoubleClickSchedule={handleDoubleClickSchedule}
                  onScheduleStatusChange={handleScheduleStatusChange}
                  onDropCourse={handleDropCourse}
                  onDragSchedule={handleDragSchedule}
                  onResizeSchedule={handleResizeSchedule}
                  onDeleteSchedule={handleDeleteSchedule}
                  onRefreshSchedules={handleRefreshSelectedSchedules}
                />
                {batchVisuals}
              </div>
            </div>
          </div>
        }
      />

      <Modal
        title={editingSchedule ? '排课明细' : '新建排课'}
        open={modalVisible}
        onCancel={() => setModalVisible(false)}
        onOk={handleSave}
        okText={editingSchedule ? '保存修改' : '保存排课'}
        cancelText="取消"
        width={560}
        centered
        forceRender
        className="schedule-editor"
      >
        <Form form={form} layout="vertical" className="schedule-editor__form">
          <section className="schedule-editor__details" aria-label="排课信息">
            <div className="schedule-editor__field-groups">
              <div className="schedule-editor__course-fields">
                <Form.Item name="teacherId" label="老师" className="schedule-editor__label-end">
                  <AutoCloseSelect
                    placeholder="选择老师"
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    options={editorTeacherOptions}
                    onChange={(teacherId: string | undefined) => {
                      setModalTeacherId(teacherId);
                      form.setFieldsValue({ courseId: undefined, room: undefined, studentPricings: undefined });
                    }}
                  />
                </Form.Item>
                <Form.Item name="courseId" label="课程" className="schedule-editor__label-end">
                  <AutoCloseSelect
                    placeholder={modalTeacherId ? '选择课程' : '请先选择老师'}
                    disabled={!modalTeacherId && !editingSchedule}
                    showSearch
                    optionFilterProp="label"
                    options={editorCourseOptions}
                    popupMatchSelectWidth={false}
                    onChange={(courseId: string) => {
                      form.setFieldValue('studentPricings', undefined);
                      const course = courses.find(c => c.id === courseId);
                      if (course) {
                        const roomId = course.room_id?.split(',')[0].trim() || rooms.find(r => r.name === course.room_name)?.id || course.room_name;
                        form.setFieldValue('room', roomId);
                        if (course.default_duration_minutes) {
                          form.setFieldValue('duration', course.default_duration_minutes / 60);
                          const startTime = form.getFieldValue('startTime');
                          if (startTime) form.setFieldValue('endTime', startTime.add(course.default_duration_minutes, 'minute'));
                        }
                      }
                    }}
                  />
                </Form.Item>
                <Form.Item name="room" label="上课地址">
                  <AutoCloseSelect
                    placeholder="选择地点"
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    options={editorRoomOptions}
                    popupMatchSelectWidth={false}
                  />
                </Form.Item>
                <Form.Item name="status" label="课程状态" initialValue={ScheduleStatus.PLANNED}>
                  <AutoCloseSelect options={[
                    { value: ScheduleStatus.PLANNED, label: '正常' },
                    { value: ScheduleStatus.LEAVE, label: '请假' },
                    { value: ScheduleStatus.CANCELLED, label: '取消' },
                  ]} />
                </Form.Item>
              </div>
              <div className="schedule-editor__time-fields">
                <Form.Item label="上课日期" htmlFor="schedule-first-date">
                  <div className="schedule-editor__date-entry">
                    <DatePicker
                      id="schedule-first-date"
                      allowClear={false}
                      value={batchDates[0]}
                      onChange={date => date && setBatchDates(previous => [date, ...previous.slice(1)])}
                    />
                    {batchDates.length > 1 && (
                      <Button type="text" danger title="删除日期" aria-label="删除首个日期"
                        onClick={() => setBatchDates(previous => previous.slice(1))}
                      >
                        ×
                      </Button>
                    )}
                  </div>
                </Form.Item>
                <Form.Item name="startTime" label="开始时间">
                  <TimePicker
                    format="HH:mm"
                    placeholder="选择时间"
                    minuteStep={5}
                    onChange={(time) => {
                      const duration = form.getFieldValue('duration') || DEFAULT_DURATION_HOURS;
                      form.setFieldValue('endTime', time?.add(duration * 60, 'minute'));
                    }}
                  />
                </Form.Item>
                <Form.Item name="duration" label="课程时长">
                  <AutoCloseSelect
                    onChange={(hours: number) => {
                      const startTime = form.getFieldValue('startTime');
                      if (startTime) form.setFieldValue('endTime', startTime.add(hours * 60, 'minute'));
                    }}
                    options={editorDurationOptions}
                  />
                </Form.Item>
                <Form.Item name="endTime" label="结束时间">
                  <TimePicker format="HH:mm" placeholder="—" disabled />
                </Form.Item>
              </div>
            </div>
            <div className="schedule-editor__batch">
              <div className="schedule-editor__batch-actions">
                <label htmlFor="schedule-date-step">间隔天数</label>
                <Space.Compact className="schedule-editor__stepper">
                  <Button
                    aria-label="减少间隔天数"
                    disabled={batchDateStepDays <= 1}
                    onClick={() => setBatchDateStepDays(days => normalizeDateStepDays(days - 1))}
                  >
                    −
                  </Button>
                  <InputNumber
                    id="schedule-date-step"
                    min={1}
                    precision={0}
                    controls={false}
                    value={batchDateStepDays}
                    onChange={value => setBatchDateStepDays(normalizeDateStepDays(value))}
                  />
                  <Button
                    aria-label="增加间隔天数"
                    onClick={() => setBatchDateStepDays(days => normalizeDateStepDays(days + 1))}
                  >
                    +
                  </Button>
                </Space.Compact>
                <Button onClick={() => setBatchDates(appendSteppedBatchDate(batchDates, batchDateStepDays, dayjs()))}>
                  添加日期
                </Button>
                <span className="schedule-editor__count" aria-live="polite">共 {batchDates.length} 节课程</span>
              </div>
              {batchDates.length > 1 && (
                <div className="schedule-editor__date-list">
                  {batchDates.slice(1).map((date, index) => (
                    <div className="schedule-editor__date-entry" key={index}>
                      <DatePicker
                        aria-label={`第 ${index + 2} 个上课日期`}
                        allowClear={false}
                        value={date}
                        onChange={value => value && setBatchDates(previous =>
                          previous.map((entry, entryIndex) => entryIndex === index + 1 ? value : entry)
                        )}
                      />
                      <Button type="text" danger title="删除日期" aria-label={`删除第 ${index + 2} 个日期`}
                        onClick={() => setBatchDates(previous => previous.filter((_, entryIndex) => entryIndex !== index + 1))}
                      >
                        ×
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
          <ScheduleStudentPricingTable
            pricings={editorPricings}
            students={allStudents}
            billingUnit={editorBillingUnit}
            hasCourse={!!editorCourseId}
            feesEditable={!!editingSchedule}
          />
        </Form>
      </Modal>

    </div>
  );
};

export default ScheduleCalendar;
