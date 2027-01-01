import assert from 'node:assert/strict';
import { createDesktopSyncController } from './desktopSyncController.mjs';
const draft = (id, offline = true) => ({ id, type: 'student.update.v1', createdOffline: offline,
  status: 'awaiting_confirmation', payload: { id, changes: { name: id } } });
function fixture(initial, describe) {
  let items = structuredClone(initial), online = true, refreshes = 0;
  const calls = [], assets = [];
  const bridge = {
    list: async () => structuredClone(items),
    confirmAndSubmit: async (id, input, confirmation) => {
      calls.push({ id, input, confirmation });
      const item = items.find(row => row.id === id);
      item.status = 'completed'; item.receipt = { status: 'committed' };
      return { receipt: item.receipt };
    },
    submit: async id => bridge.confirmAndSubmit(id),
    removeDraft: async id => { items = items.filter(row => row.id !== id); },
  };
  const controller = createDesktopSyncController({ bridge, sessionToken: () => 'ephemeral-token', isOnline: () => online,
    refreshProjection: async () => { refreshes++; }, afterCommit: async item => assets.push(item.id),
    pendingAssets: item => item.needsAsset === true, describe });
  return { controller, bridge, calls, assets, get items() { return items; }, set items(value) { items = value; },
    set online(value) { online = value; }, get refreshes() { return refreshes; } };
}
{
  const f = fixture([draft('online', false), draft('offline'), { ...draft('history'), status: 'completed' }]);
  await f.controller.tick();
  assert.deepEqual(f.calls.map(x => x.id), ['online', 'offline']);
  assert.deepEqual(f.assets, ['online','offline'], 'silent commits must also start attachment handling');
  assert.deepEqual(f.controller.getState().items, [], 'completed history is excluded');
  assert.equal(f.controller.getState().open, false);
}
{
  const f = fixture([draft('one'), draft('two')]);
  f.online = false; await f.controller.tick(); assert.equal(f.controller.getState().open, false);
  assert.equal(f.calls.length,0);
  let release; const submit = f.bridge.confirmAndSubmit;
  f.bridge.confirmAndSubmit = async (...args) => { if (args[0] === 'one') await new Promise(resolve => { release = resolve; }); return submit(...args); };
  f.online = true;
  const pending = f.controller.tick();
  await new Promise(resolve => setImmediate(resolve));
  f.items.push(draft('later'));
  await f.controller.tick();
  release(); await pending;
  assert.deepEqual(f.calls.map(x => x.id), ['one', 'two'], 'parallel ticks do not replay or extend an in-flight pass');
  await f.controller.tick();
  assert.deepEqual(f.calls.map(x => x.id), ['one', 'two','later']);
  assert.equal(f.controller.getState().open, false);
}
{
  const f = fixture([draft('one'), draft('two')]);
  let reads=0;const list=f.bridge.list;
  f.bridge.list=()=>{
    if(++reads===3)f.items[0].payload.changes.name='changed during dispatch';
    return list();
  };
  await f.controller.tick();
  assert.equal(f.calls.length, 0, 'a changed payload must wait for a fresh automatic pass');
  assert.equal(f.controller.getState().error, 'AUTHORITY_DRAFT_CONFIRMATION_CHANGED');
  await f.controller.tick();
  assert.deepEqual(f.calls.map(x => x.id),['one','two']);
  assert.equal(f.calls[0].confirmation.items[0].payload.changes.name,'changed during dispatch');
}
{
  const f = fixture([{ ...draft('conflict'), status: 'conflict' }, draft('offline')]);
  await f.controller.tick(); assert.equal(f.calls.length, 0);
  assert.equal(f.controller.getState().open,true);
  f.controller.close();await f.controller.tick();
  assert.equal(f.controller.getState().open,false,'an unchanged conflict does not interrupt repeatedly');
  await f.controller.discard('conflict');
  assert.deepEqual(f.calls.map(x => x.id), ['offline'], 'resolving a conflict must resume automatically');
}
{
  const f=fixture([draft('unidentified'),draft('later')],async()=>({unidentified:{blocked:true}}));
  await f.controller.tick();
  assert.equal(f.calls.length,0);
  assert.equal(f.controller.getState().open,true);
  assert.equal(f.controller.getState().error,'AUTHORITY_DRAFT_TARGET_UNAVAILABLE');
}
{
  const f = fixture(['one', 'two'].map(id => ({ ...draft(id), status: 'submitted' })));
  const attempts = [];
  f.bridge.submit = async id => { attempts.push(id); f.items.find(x => x.id === id).status = 'conflict'; return { receipt: { status: 'rejected' } }; };
  await f.controller.tick(); await f.controller.tick();
  assert.deepEqual(attempts, ['one'], 'a rejected retry stops the remainder and future automatic passes');
}
{
  const f = fixture([draft('online', false)]); let release;
  f.bridge.list = () => new Promise(resolve => { release = resolve; });
  const pending = f.controller.tick(); f.controller.stop(); release(f.items); await pending;
  assert.equal(f.calls.length, 0, 'a late read from a previous identity cannot submit');
}
{
  const f = fixture([{ ...draft('question', false), type: 'question.update.v1' }]);
  const refreshes = [];
  const controller = createDesktopSyncController({ bridge: f.bridge, sessionToken: () => 'token', isOnline: () => true,
    refreshProjection: async options => refreshes.push(options) });
  await controller.tick();
  assert.deepEqual(refreshes, [{ businessOnly: false }], 'question commits must read back their new content version');
}
console.log('unified desktop sync batch, reconnect, conflict, race and history checks passed');
{
  const f = fixture([draft('online-failed', false), draft('online-later', false)]);
  const normal = f.bridge.confirmAndSubmit;
  f.bridge.confirmAndSubmit = async (...args) => {
    if (args[0] === 'online-failed') {
      f.items[0].status = 'confirmed';
      throw new Error('CLOUD_BUSINESS_INPUT_INVALID');
    }
    return normal(...args);
  };
  await f.controller.tick();
  assert.equal(f.controller.getState().open, false, 'online failure must not open the offline confirmation dialog');
  assert.equal(f.controller.getState().error, 'CLOUD_BUSINESS_INPUT_INVALID');
  assert.equal(f.items.length, 2, 'both confirmed and not-yet-sent online drafts survive the failure');
  f.bridge.confirmAndSubmit = normal;
  await f.controller.tick();
  assert.deepEqual(f.items.map(item => item.status), ['completed', 'completed']);
  assert.equal(f.controller.getState().open, false, 'automatic recovery needs no confirmation');
}
{
  const f = fixture([{ ...draft('bad-receipt'), status: 'submitted' }]);
  let attempts = 0;
  f.bridge.submit = async () => {
    attempts++;
    f.items[0].status = 'conflict';
    f.items[0].conflict = { code: 'AUTHORITY_RECEIPT_CONFLICT' };
    throw new Error('AUTHORITY_RECEIPT_CONFLICT');
  };
  await f.controller.tick();
  assert.equal(f.controller.getState().items[0].status, 'conflict', 'thrown failure reads back durable state immediately');
  assert.equal(f.controller.getState().open, true);
  await f.controller.tick(); assert.equal(attempts, 1);
}

{
  const f = fixture([draft('one'), draft('two')]);
  let first = true;
  const normal = f.bridge.confirmAndSubmit;
  f.bridge.confirmAndSubmit = async (...args) => {
    if (first) { first = false; f.items[0].status = 'submitted'; throw new Error('ECONNRESET'); }
    return normal(...args);
  };
  await f.controller.tick();
  assert.deepEqual(f.items.map(item => item.status), ['submitted', 'awaiting_confirmation'], 'failed send and unsent work stay queued');
  await f.controller.tick();
  assert.deepEqual(f.calls.map(item=>item.id),['one','two'],'retry the in-flight command before the unsent work');
  assert.deepEqual(f.items.map(item => item.status), ['completed', 'completed'], 'recovery is automatic');
}
