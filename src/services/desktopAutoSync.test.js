'use strict';
// Sync both online and offline drafts when connected. Conflicts pause the queue.
const assert = require('node:assert/strict');

(async () => {
  const { planDesktopAutoSync, submitSequentially } = await import('./desktopAutoSync.mjs');

  assert.deepEqual(planDesktopAutoSync([
    { id: 'a', status: 'awaiting_confirmation', createdOffline: false },
    { id: 'b', status: 'awaiting_confirmation', createdOffline: true },
    { id: 'c', status: 'completed' },
    { id: 'd', status: 'submitted' },
  ]), { blocked: [], submitIds: ['d', 'a', 'b'] });
  assert.deepEqual(planDesktopAutoSync([{ id: 'x', status: 'conflict' }]).blocked,
    [{ id: 'x', error: 'AUTHORITY_DRAFT_CONFLICT_PENDING' }]);
  assert.deepEqual(planDesktopAutoSync(undefined), { blocked: [], submitIds: [] });
  const offlineRoom = { id: 'room-draft', type: 'room.create.v1', status: 'awaiting_confirmation', createdOffline: true, payload: { record: { id: 'room' } } };
  const onlineCourse = { id: 'course-draft', type: 'course.create.v1', status: 'awaiting_confirmation', createdOffline: false, payload: { record: { id: 'course', room_id: 'room' } } };
  assert.deepEqual(planDesktopAutoSync([offlineRoom, onlineCourse]).submitIds, ['room-draft', 'course-draft']);
  assert.deepEqual(planDesktopAutoSync([{ id: 'legacy', status: 'awaiting_confirmation' }]).submitIds,
    ['legacy'], 'persisted drafts without a connectivity classification sync after reconnect too');
  assert.deepEqual(planDesktopAutoSync([offlineRoom,{...offlineRoom,id:'duplicate-room'},onlineCourse]).blocked,
    [{id:'course-draft',error:'AUTHORITY_DRAFT_DEPENDENCY_BLOCKED'}]);

  const items = [
    { id: 'a', type: 'schedule.update.v1', status: 'awaiting_confirmation', payload: { id: 'a', changes: { notes: 'x' } } },
    { id: 'b', type: 'schedule.update.v1', status: 'awaiting_confirmation', payload: { id: 'b', changes: { notes: 'y' } } },
  ];
  const calls = [];
  const bridge = { list: async () => items, confirmAndSubmit: async (id) => { calls.push(id); return { receipt: { status: id === 'a' ? 'rejected' : 'committed' } }; } };
  const outcomes = await submitSequentially({ bridge, items, ids: ['a', 'b'], sessionToken: 'token' });
  assert.deepEqual(calls, ['a'], 'submission stops after a rejected draft');
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].rejected, true);

  const okCalls = [];
  const okBridge = { list: async () => items, confirmAndSubmit: async (id) => { okCalls.push(id); return { receipt: { status: 'committed' } }; } };
  const okOutcomes = await submitSequentially({ bridge: okBridge, items, ids: ['a', 'b'], sessionToken: 'token' });
  assert.deepEqual(okCalls, ['a', 'b']);
  assert.equal(okOutcomes.length, 2);

  const errorBridge = { list: async () => items, confirmAndSubmit: async () => { throw Object.assign(new Error('conflict'), { code: 'CLOUD_BUSINESS_VERSION_CONFLICT' }); } };
  const errorOutcomes = await submitSequentially({ bridge: errorBridge, items, ids: ['a'], sessionToken: 'token' });
  assert.equal(errorOutcomes[0].error, 'CLOUD_BUSINESS_VERSION_CONFLICT');

  const changed = structuredClone(items);
  changed[0].payload.changes.name = 'changed after confirmation opened';
  let unexpectedSends = 0;
  const changedBridge = { list: async () => changed, confirmAndSubmit: async () => { unexpectedSends++; } };
  const changedResult = await submitSequentially({ bridge: changedBridge, items, ids: ['a', 'b'], sessionToken: 'token' });
  assert.equal(changedResult[0].error, 'AUTHORITY_DRAFT_CONFIRMATION_CHANGED');
  assert.equal(unexpectedSends, 0, 'a newer payload is not covered by an earlier decision');
  const dependencyBridge = { list: async () => [offlineRoom, onlineCourse], confirmAndSubmit: async () => { unexpectedSends++; } };
  const dependencyResult = await submitSequentially({ bridge: dependencyBridge, items: [offlineRoom, onlineCourse], ids: ['course-draft'], sessionToken: 'token' });
  assert.equal(dependencyResult[0].error, 'AUTHORITY_DRAFT_CONFIRMATION_CHANGED');
  assert.equal(unexpectedSends, 0, 'a dependency outside the current automatic pass cannot be included implicitly');
  const waitingCourse = {...onlineCourse,status:'confirmed'};
  const linked = [waitingCourse,offlineRoom];
  let sentDependencyIds;
  const linkedBridge = {
    list: async () => linked,
    confirmAndSubmit: async (_, _input, snapshot) => {
      sentDependencyIds = snapshot.items.map(item => item.id);
      for(const item of linked)item.status='completed';
      return {receipt:{status:'committed'}};
    },
  };
  const linkedOutcomes = await submitSequentially({bridge:linkedBridge,items:structuredClone(linked),
    ids:planDesktopAutoSync(linked).submitIds,sessionToken:'token'});
  assert.deepEqual(sentDependencyIds,['room-draft','course-draft']);
  assert.equal(linkedOutcomes[1].skipped,true,'a dependency already sent through its course is not replayed again');
  let active = true;
  const stoppingBridge = { list: async () => items, confirmAndSubmit: async () => { active = false; return { receipt: { status: 'committed' } }; } };
  const stoppedResults = await submitSequentially({ bridge: stoppingBridge, items, ids: ['a', 'b'], sessionToken: 'token', shouldContinue: () => active });
  assert.equal(stoppedResults[1].error, 'AUTHORITY_DRAFT_SUBMISSION_STOPPED');

  console.log('desktop auto sync tests passed');
})().catch(error => { console.error(error); process.exit(1); });
