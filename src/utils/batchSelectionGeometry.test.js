const assert = require('assert');

(async () => {
  const {
    SLOT_HEIGHT,
    timeToSlot,
    slotToTime,
    pointerYToAbsoluteSlot,
    selectionIntersectsSchedule,
    moveTimeBySlots,
    applyBatchScheduleDrag,
    formatBatchConflictMessage,
    pasteBatchSchedules,
  } = await import('./batchSelectionGeometry.mjs');

// UTF-8: UTC projections must be selected and copied by their local calendar day.
process.env.TZ = 'Asia/Shanghai';
const dayjs = require('dayjs');
const sourceDates = Array.from({ length: 14 }, (_, index) => dayjs('2026-11-02').add(index, 'day').format('YYYY-MM-DD'));
const targetDates = sourceDates.map(date => dayjs(date).add(14, 'day').format('YYYY-MM-DD'));
const clipboard = {
  schedules: [
    { id: 'a', status: 1, course_id: 'course', start_time: sourceDates[0] + ' 10:00', end_time: sourceDates[0] + ' 11:00', notes: 'snapshot' },
    { id: 'b', status: 1, course_id: 'course', start_time: sourceDates[1] + ' 11:00', end_time: sourceDates[1] + ' 12:00' },
  ],
  weekDates: sourceDates,
  bounds: { ds: 0, de: 1, ss: timeToSlot(10, 0), se: timeToSlot(12, 0) },
};
const paste = options => pasteBatchSchedules({ schedules: [], clipboard, weekDates: targetDates, targetDay: 3, ...options });
const snapshot = JSON.stringify(clipboard);
const times = result => result.nextSchedules.map(s => [s.start_time, s.end_time].map(t => dayjs(t).format('YYYY-MM-DD HH:mm')));
const placed = paste({});
assert.equal(placed.success, true);
assert.deepEqual(times(placed), [
  [targetDates[3] + ' 10:00', targetDates[3] + ' 11:00'],
  [targetDates[4] + ' 11:00', targetDates[4] + ' 12:00'],
]);
const monday = { ...clipboard.schedules[0], start_time: '2026-11-02T00:00:00Z', end_time: '2026-11-02T02:00:00Z' };
for (const targetDay of [0, 1]) {
  for (const targetSlot of [timeToSlot(0, 0), timeToSlot(14, 0), timeToSlot(23, 55)]) {
    const result = paste({ clipboard: { schedules: [monday] }, targetDay, targetSlot });
    assert.deepEqual(times(result), [[targetDates[targetDay] + ' 08:00', targetDates[targetDay] + ' 10:00']]);
  }
}
const late = { ...monday, start_time: '2026-11-02 22:03', end_time: '2026-11-02 24:00' };
assert.deepEqual(times(paste({ clipboard: { schedules: [late] } })), [['2026-11-19 22:03', '2026-11-20 00:00']]);
const occupied = { id: 'occupied', course_name: 'Math', status: 1, start_time: targetDates[4] + ' 11:30', end_time: targetDates[4] + ' 12:30' };
const existing = [occupied];
const courses = [{ id: 'course', teacher_id: 't1' }, { id: 'parallel', teacher_id: 't2' }];
const concurrent = { ...occupied, course_id: 'parallel', start_time: targetDates[4] + ' 11:59' };
for (const schedules of [clipboard.schedules, [clipboard.schedules[1]]]) {
  const check = row => paste({ courses, schedules: [row], clipboard: { schedules }, targetDay: schedules.length === 1 ? 4 : 3 });
  assert.equal(check(concurrent).success, true);
  assert.equal(check({ ...concurrent, teacher_id: 't1' }).success, false);
  assert.equal(check({ ...concurrent, teacher_id: 't1', start_time: targetDates[4] + ' 12:00' }).success, true);
  for (const status of [3, 4]) assert.equal(check({ ...concurrent, status, teacher_id: 't1' }).success, true);
}
const blocked = paste({ schedules: existing });
assert.equal(blocked.success, false);
assert.equal(blocked.conflictName, 'Math');
assert.strictEqual(blocked.nextSchedules, existing);
assert.deepEqual(blocked.changedIds, []);
assert.equal(existing.length, 1);
assert.equal(paste({ schedules: [{ ...occupied, status: 3 }] }).success, true);
assert.equal(paste({ schedules: [{ ...occupied, start_time: targetDates[4] + ' 12:00' }] }).success, true);
assert.equal(paste({ schedules: placed.nextSchedules }).success, false);
const edge = paste({ targetDay: 13 });
assert.equal(edge.success, false);
assert.deepEqual(edge.nextSchedules, []);
assert.equal(JSON.stringify(clipboard), snapshot);
const cloudLesson={id:'cloud',course_name:'物理',start_time:'2026-09-07T16:30:00Z',end_time:'2026-09-07T17:30:00Z',status:1,
  calculated_tuition:180,calculated_teacher_fee:120,billing_unit:1,teacher_fee_mode:1,student_pricings:[{student_id:'student',tuition:180,teacher_fee:120}]};
const cloudBefore=JSON.stringify(cloudLesson);
const cloudCopy=applyBatchScheduleDrag({schedules:[cloudLesson],selectedIds:['cloud'],weekDates:['2026-09-07','2026-09-08','2026-09-09'],dayDelta:1,slotDelta:12,isCopy:true,generateId:()=> 'cloud-copy'});
assert.deepStrictEqual(cloudCopy.changedIds,['cloud-copy'],'ISO projections must not silently skip selected lessons');
const copiedCloud=cloudCopy.nextSchedules.find(s=>s.id==='cloud-copy');
assert.strictEqual(copiedCloud.start_time,'2026-09-08T17:30:00.000Z');
assert.strictEqual(copiedCloud.end_time,'2026-09-08T18:30:00.000Z');
assert.strictEqual(copiedCloud.calculated_tuition,180);
assert.strictEqual(copiedCloud.calculated_teacher_fee,120);
assert.deepStrictEqual(copiedCloud.student_pricings,cloudLesson.student_pricings);
assert.strictEqual(JSON.stringify(cloudLesson),cloudBefore,'copy must not rewrite its source');
const mixedConflict=applyBatchScheduleDrag({schedules:[cloudLesson,{id:'occupied',course_name:'已有课程',status:1,start_time:'2026-09-09 01:45',end_time:'2026-09-09 02:00'}],selectedIds:['cloud'],weekDates:['2026-09-08','2026-09-09'],dayDelta:1,slotDelta:12,isCopy:false});
assert.strictEqual(mixedConflict.success,false,'mixed legacy/cloud timestamps must retain overlap rejection');
const pair=[cloudLesson,{...cloudLesson,id:'second',start_time:'2026-09-08T16:30:00Z',end_time:'2026-09-08T17:30:00Z'}];
const pairBefore=JSON.stringify(pair);
const pairMove=applyBatchScheduleDrag({schedules:pair,selectedIds:['cloud','second'],
  weekDates:['2026-09-08','2026-09-09','2026-09-10','2026-09-11'],dayDelta:2,slotDelta:0,isCopy:false});
assert.deepStrictEqual(pairMove.changedIds,['cloud','second']);
assert.deepStrictEqual(pairMove.nextSchedules.map(s=>s.start_time),['2026-09-09T16:30:00.000Z','2026-09-10T16:30:00.000Z']);
assert.strictEqual(JSON.stringify(pair),pairBefore,'batch moves must not mutate input projections');
// UTF-8: the original 24:00 endpoint belongs to the end of the selected day.
for(const end of ['2026-09-08 24:00','2026-09-08T16:00:00.000Z']) {
  const midnight=applyBatchScheduleDrag({schedules:[{id:'midnight',status:1,start_time:'2026-09-08 23:00',end_time:end}],
    selectedIds:['midnight'],weekDates:['2026-09-08','2026-09-09'],dayDelta:1,slotDelta:-12,isCopy:false});
  assert.equal(midnight.nextSchedules[0].start_time,'2026-09-09T14:00:00.000Z');
  assert.equal(midnight.nextSchedules[0].end_time,'2026-09-09T15:00:00.000Z','24:00 moved earlier must remain a one-hour lesson');
}

assert.strictEqual(timeToSlot(8, 0), 0);
assert.deepStrictEqual(slotToTime(0), { hour: 8, minute: 0 });

// The day body may start before/after 8:00. Pointer coordinates are relative to
// the visible body, so they must be shifted by data-min-start-slot before being
// compared with absolute schedule slots.
assert.strictEqual(pointerYToAbsoluteSlot(0, -12), -12);
assert.strictEqual(pointerYToAbsoluteSlot(2 * SLOT_HEIGHT + 0.1, -12), -10);

// A schedule that starts exactly at the selection's lower edge is visually
// outside the rectangle and must not be selected as an extra row.
assert.strictEqual(
  selectionIntersectsSchedule({ selectionStartSlot: 0, selectionEndSlotExclusive: 24, scheduleStartSlot: 24, scheduleEndSlot: 36 }),
  false
);
assert.strictEqual(
  selectionIntersectsSchedule({ selectionStartSlot: 0, selectionEndSlotExclusive: 24, scheduleStartSlot: 23, scheduleEndSlot: 36 }),
  true
);

// Drag preview and final persisted time must apply the same slot delta to both
// start and end, preserving duration and matching the visible ghost position.
assert.deepStrictEqual(moveTimeBySlots('10:00', '12:00', -12), {
  start: { hour: 9, minute: 0 },
  end: { hour: 11, minute: 0 },
});

const schedules = [
  {
    id: 'lesson-a',
    course_name: '数学',
    start_time: '2026-06-29 10:00',
    end_time: '2026-06-29 11:00',
    status: 1,
  },
  {
    id: 'lesson-a_cpy_old',
    course_name: '旧复制课',
    start_time: '2026-06-30 14:00',
    end_time: '2026-06-30 15:00',
    status: 1,
  },
];

const copied = applyBatchScheduleDrag({
  schedules,
  selectedIds: ['lesson-a'],
  weekDates: ['2026-06-29', '2026-06-30'],
  dayDelta: 1,
  slotDelta: 0,
  isCopy: true,
  generateId: () => 'lesson-a-copy',
});

assert.strictEqual(copied.success, true);
assert.strictEqual(copied.nextSchedules.length, 3);
assert.ok(copied.nextSchedules.some(item => item.id === 'lesson-a-copy'));
assert.strictEqual(copied.nextSchedules.find(item => item.id === 'lesson-a').start_time, '2026-06-29 10:00');
assert.deepStrictEqual(copied.changedIds, ['lesson-a-copy']);

const moved = applyBatchScheduleDrag({
  schedules,
  selectedIds: ['lesson-a'],
  weekDates: ['2026-06-29', '2026-06-30'],
  dayDelta: 1,
  slotDelta: 12,
  isCopy: false,
});

assert.strictEqual(moved.success, true);
assert.strictEqual(moved.nextSchedules.find(item => item.id === 'lesson-a').start_time, '2026-06-30T03:00:00.000Z');
assert.strictEqual(moved.nextSchedules.find(item => item.id === 'lesson-a').end_time, '2026-06-30T04:00:00.000Z');
assert.deepStrictEqual(moved.changedIds, ['lesson-a']);

const conflict = applyBatchScheduleDrag({
  schedules,
  selectedIds: ['lesson-a'],
  weekDates: ['2026-06-29', '2026-06-30'],
  dayDelta: 1,
  slotDelta: 48,
  isCopy: false,
});

assert.strictEqual(conflict.success, false);
assert.strictEqual(conflict.conflictName, '旧复制课');
assert.strictEqual(formatBatchConflictMessage('旧复制课'), '时间冲突：与「旧复制课」时间段重叠，批量操作已取消');

// UTF-8: repeated copies must not grow the id past the draft adapter limit.
const longBaseId = 'lesson-base' + '_copy_1781285984032_7z8r'.repeat(6);
const longCopy = applyBatchScheduleDrag({
  schedules: [{ id: longBaseId, course_name: '长ID课', start_time: '2026-06-29T01:00:00Z', end_time: '2026-06-29T02:00:00Z', status: 1,
    calculated_tuition: 0, calculated_teacher_fee: 0, billing_unit: 1, teacher_fee_mode: 1, student_pricings: [] }],
  selectedIds: [longBaseId],
  weekDates: ['2026-06-29', '2026-06-30'],
  dayDelta: 1, slotDelta: 12, isCopy: true,
});
const copiedId = longCopy.nextSchedules.find(item => item.id !== longBaseId).id;
assert.ok(copiedId.length <= 128, 'copied schedule id must stay within the draft id limit');
assert.strictEqual((copiedId.match(/_copy_/g) || []).length, 1, 'copied schedule id must not chain copy suffixes');

  console.log('batchSelectionGeometry tests passed');
})().catch(error => {
  console.error(error);
  process.exit(1);
});
