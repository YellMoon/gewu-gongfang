import { planDesktopAutoSync, submitSequentially } from './desktopAutoSync.mjs';

const signature = items => JSON.stringify(items.map(({ id, type, payload, status }) => ({ id, type, payload, status })));
function projectionModule(items) {
  if (items.length && items.every(item => /^schedule\./.test(item?.type || ''))) return { module: 'schedules' };
  if (items.length && items.every(item => /^(course|room)\./.test(item?.type || ''))) return { module: 'courses' };
  return {};
}

// Serialize submissions and read-back for the active owner.
/** @param {{bridge:any, sessionToken:()=>string, isOnline:()=>boolean, refreshProjection:(options?:{businessOnly:boolean,module?:string})=>any,
 * describe?:(items:any[])=>Promise<any>, pendingAssets?:(item:any)=>boolean,
 * afterCommit?:(item:any,receipt:any,shouldContinue:()=>boolean)=>Promise<any>, checkAssets?:(items:any[])=>Promise<any>, pruneCancelledImports?:(items:any[],active:()=>boolean)=>Promise<any>}} options */
export function createDesktopSyncController({ bridge, sessionToken, isOnline, refreshProjection,
  describe = async () => ({}), pendingAssets = () => false, afterCommit = async () => {},
  checkAssets = async () => {}, pruneCancelledImports = async () => {} }) {
  let state = { items: [], descriptions: {}, open: false, busy: false, online: isOnline(), error: '' };
  let stopped = false, working = false, shown = '';
  const listeners = new Set();
  const emit = patch => {
    if (stopped) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener(state);
  };
  const active = () => !stopped && isOnline();
  const pending = items => items.filter(item => item.status !== 'completed' || pendingAssets(item));
  async function read() {
    const all = await bridge.list();
    if (stopped) return [];
    const items = pending(all);
    const descriptions = await describe(items);
    emit({ items, descriptions, online: isOnline() });
    return all;
  }
  async function exclusive(job) {
    if (stopped || working) return;
    working = true;
    emit({ busy: true });
    try { await job(); }
    catch (error) {
      emit({ error: error?.code || error?.message || 'SUBMIT_FAILED' });
      // Submission may have durably changed status before throwing (e.g. a
      // receipt conflict). Never leave the review showing the stale status.
      try { await read(); } catch { /* retain the original actionable error */ }
      showBlocked(state.items);
    }
    finally { working = false; emit({ busy: false }); }
  }
  async function acknowledge(items, outcomes) {
    for (const outcome of outcomes) {
      if (!active()) break;
      const item = items.find(row => row.id === outcome.id);
      if (item && outcome.result?.receipt?.status === 'committed') {
        try { await afterCommit(item, outcome.result.receipt, active); }
        catch { emit({ error: 'QUESTION_ASSET_RELAY_PENDING' }); }
      }
    }
    const failure = outcomes.find(outcome => outcome.error || outcome.rejected);
    if (failure) emit({ error: failure.error || failure.result?.receipt?.result?.error?.code || 'AUTHORITY_COMMAND_REJECTED' });
    if (active() && outcomes.some(outcome => outcome.result?.receipt?.status === 'committed')) {
      const questionCommitted = outcomes.some(outcome => outcome.result?.receipt?.status === 'committed'
        && /^question\./.test(items.find(item => item.id === outcome.id)?.type || ''));
      const committed = outcomes.filter(outcome => outcome.result?.receipt?.status === 'committed')
        .map(outcome => items.find(item => item.id === outcome.id));
      try { await refreshProjection({ businessOnly: !questionCommitted, ...projectionModule(committed) }); }
      catch { emit({ error: 'AUTHORITY_PROJECTION_REFRESH_FAILED' }); }
    }
    return !failure;
  }
  function showBlocked(items, blocked = planDesktopAutoSync(items, state.descriptions).blocked) {
    if (!blocked.length) { shown = ''; return false; }
    const ids = new Set(blocked.map(item => item.id));
    const key = signature(items.filter(item => ids.has(item.id)));
    emit({ error: blocked[0].error });
    if (key !== shown) {
      shown = key;
      emit({ open: true });
    }
    return true;
  }
  async function tick() {
    return exclusive(async () => {
      let items = await read();
      if (!active()) return;
      const removed = await pruneCancelledImports(items, active);
      if (removed && active()) await refreshProjection({ businessOnly: false });
      items = await read();
      if (!active()) return;
      const plan = planDesktopAutoSync(items, state.descriptions);
      if (showBlocked(items, plan.blocked)) return;
      emit({ error: '' });
      if (plan.submitIds.length) {
        const outcomes = await submitSequentially({
          bridge, items, ids: plan.submitIds, sessionToken: sessionToken(), shouldContinue: active,
        });
        const ok = await acknowledge(items, outcomes);
        items = await read();
        if (showBlocked(items) || !ok) return;
      }
      if (!active()) return;
      await checkAssets(items);
      items = await read();
      showBlocked(items);
    });
  }
  return {
    getState: () => state,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    tick,
    async open() { emit({ open: true }); await exclusive(async () => { await read(); }); },
    close() { if (!working) emit({ open: false }); },
    async discard(id) {
      await exclusive(async () => {
        const item = state.items.find(row => row.id === id);
        await bridge.removeDraft(id);
        emit({ error: '' });
        if (active()) { try { await refreshProjection({ businessOnly: !/^question\./.test(item?.type || ''), ...projectionModule([item]) }); } catch { /* draft removal is already durable */ } }
        await read();
      });
      await tick();
    },
    stop() { stopped = true; listeners.clear(); },
  };
}
