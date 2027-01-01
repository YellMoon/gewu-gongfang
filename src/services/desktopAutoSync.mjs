import { readDesktopAuthorizationSession } from './desktopAuthorizationSession.mjs';
import { courseRoomDraftDependencies, draftConfirmationSnapshot } from './authorityDraftDependencies.mjs';

export function planDesktopAutoSync(drafts, descriptions = {}) {
  const list = Array.isArray(drafts) ? drafts : [];
  const awaiting = list.filter(draft => draft?.status === 'awaiting_confirmation');
  // Replay already-started submissions before sending fresh commands.
  const retry = list.filter(draft => draft?.status === 'confirmed' || draft?.status === 'submitted');
  const blocked = list.filter(draft => draft?.status === 'conflict').map(draft => ({
    id: draft.id, error: draft.conflict?.code || 'AUTHORITY_DRAFT_CONFLICT_PENDING',
  }));
  for (const draft of [...retry, ...awaiting]) {
    if (draft.status === 'awaiting_confirmation' && descriptions[draft.id]?.blocked) {
      blocked.push({ id: draft.id, error: 'AUTHORITY_DRAFT_TARGET_UNAVAILABLE' });
      continue;
    }
    try {
      courseRoomDraftDependencies(draft, list);
    } catch (error) {
      blocked.push({ id: draft.id, error: error.code || 'AUTHORITY_DRAFT_DEPENDENCY_BLOCKED' });
    }
  }
  return { blocked, submitIds: [...retry, ...awaiting].map(draft => draft.id) };
}

export function sessionTokenFromStore() {
  const session = readDesktopAuthorizationSession();
  const match = /^Bearer (.+)$/.exec(session?.authorization || '');
  if (!match) throw Object.assign(new Error('DESKTOP_CLOUD_SESSION_REQUIRED'), { code: 'DESKTOP_CLOUD_SESSION_REQUIRED' });
  return match[1];
}

export function confirmationForDraft(id, items) {
  const item = (items || []).find(candidate => candidate.id === id);
  if (!item) return null;
  return { items: draftConfirmationSnapshot([...courseRoomDraftDependencies(item, items), item]) };
}

export async function submitDraftById({ bridge, items, id, sessionToken, plannedIds, shouldContinue = () => true }) {
  const current = await bridge.list();
  if (!shouldContinue()) throw new Error('AUTHORITY_DRAFT_SUBMISSION_STOPPED');
  if (current.some(item => item.status === 'conflict')) throw new Error('AUTHORITY_DRAFT_CONFLICT_PENDING');
  const draft = current.find(item => item.id === id);
  if (!draft) throw new Error('AUTHORITY_DRAFT_CONFIRMATION_CHANGED');
  if (draft.status === 'completed') return { id, skipped: true };
  const confirmation = confirmationForDraft(id, current);
  // A later edit or dependency must be picked up by a fresh pass.
  let needsConfirmation = false;
  for (const snapshot of confirmation.items) {
    const reviewed = items.find(item => item.id === snapshot.id);
    const fresh = current.find(item => item.id === snapshot.id);
    if (!reviewed || JSON.stringify(draftConfirmationSnapshot([reviewed])[0]) !== JSON.stringify(snapshot)
      || (fresh.status === 'awaiting_confirmation' && !plannedIds.includes(snapshot.id))) {
      throw new Error('AUTHORITY_DRAFT_CONFIRMATION_CHANGED');
    }
    if (fresh.status === 'awaiting_confirmation') needsConfirmation = true;
  }
  const result = needsConfirmation
    ? await bridge.confirmAndSubmit(id, { sessionToken }, confirmation)
    : await bridge.submit(id, { sessionToken });
  return { id, result, rejected: result?.receipt?.status === 'rejected' };
}

export async function submitSequentially({ bridge, items, ids, sessionToken, shouldContinue = () => true }) {
  const outcomes = [];
  for (const id of ids) {
    try {
      if (!shouldContinue()) throw new Error('AUTHORITY_DRAFT_SUBMISSION_STOPPED');
      const outcome = await submitDraftById({ bridge, items, id, sessionToken, plannedIds: ids, shouldContinue });
      outcomes.push(outcome);
      if (outcome.rejected) break;
    } catch (error) {
      outcomes.push({ id, error: error?.code || error?.message || 'SUBMIT_FAILED' });
      break;
    }
  }
  return outcomes;
}
