import assert from 'node:assert/strict';
import { createDesktopIdentityClient } from './desktopIdentityClient.mjs';

const calls = [];
const placement = { lecture: '2025年秋季高二同步讲义 · 动量专题', kind: 'exercise', number: 5, group: 1 };
const account = { login: 'alice', nickname: 'Ada', enabled: true, mustChange: true };
const lanCalls = [];
let scenario = 'success';
const controller = new AbortController();
const selection = { id: 'docs', documents: ['专题.docx'], videoId: 'clips', videos: ['专题（逐题）/例2.mp4'] };
const studyLan = {
  async folder(input) {
    assert.deepEqual(input, { token: currentSession.token, ...(scenario === 'selected-folder' ? { selection } : {}) });
    lanCalls.push('folder');
    return { batchId: 'opaque-batch', rows: [], warnings: [] };
  },
  async selectAndHash(batch) {
    if (scenario === 'batch') assert.deepEqual(batch, { batchId: 'opaque-batch', id: 'opaque-row' });
    else assert.equal(batch, undefined);
    lanCalls.push('select');
    assert.equal(calls.at(-1).url, baseUrl + '/api/business/study/questions/a%3Ab');
    assert.equal(calls.at(-1).options.method, 'GET');
    if (scenario === 'cancel-file') return null;
    return { id: 'opaque-selection', bytes: 6 * 1024 ** 3 };
  },
  async write(id, input) {
    lanCalls.push('write');
    assert.equal(id, 'opaque-selection');
    assert.deepEqual(input, { questionId: 'a:b', token: currentSession.token });
    if (scenario === 'low-space') throw Error('Electron IPC: STUDY_LAN_LOW_SPACE');
    if (scenario === 'cancel-write') controller.abort();
    return { ticket: scenario === 'invalid-ticket' ? '' : 'test-ticket' };
  },
  async discard(id) {
    assert.equal(id, scenario === 'stale-folder' ? 'opaque-batch' : 'opaque-selection');
    lanCalls.push('discard');
  },
};
const client = createDesktopIdentityClient({
  desktopIdentity: { status() {} },
  studyLan,
  fetchImpl: async (url, options) => {
    calls.push({ url, options });
    if (scenario === 'denied' || (scenario === 'complete-failed' && url.endsWith('/video/complete'))) {
      return { ok: false, status: 403, json: async () => ({ ok: false, code: 'STUDY_ADMIN_REQUIRED' }) };
    }
    return {
      ok: true, status: 200,
      json: async () => ({ ok: true, account, initialPassword: 'test-only', shared: false, hasVideo: true,
        ...(scenario === 'placements' ? { lecturePlacements: [{ ...placement, ignored: 'private' }] } : {}) }),
    };
  },
});
const baseUrl = 'https://school.example.test';
const currentSession = { session: { activeRole: 'super_admin' }, token: 'test-session' };
const invoke = (input = {}) => client.manageStudy({ baseUrl, currentSession, resource: 'students', id: 'a:b', action: 'get', ...input });

await assert.rejects(invoke({ currentSession: null }), /ONLINE_DESKTOP_SESSION_REQUIRED/);
await assert.rejects(invoke({ currentSession: { ...currentSession, offline: true } }), /ONLINE_DESKTOP_SESSION_REQUIRED/);
await assert.rejects(invoke({ currentSession: { ...currentSession, session: { activeRole: 'teacher' } } }), /STUDY_ADMIN_REQUIRED/);
await assert.rejects(invoke({ baseUrl: 'http://school.example.test' }), /INSECURE_BASE_URL/);
await assert.rejects(invoke({ id: '..' }), /STUDY_INPUT_INVALID/);
await assert.rejects(invoke({ action: 'upload' }), /STUDY_INPUT_INVALID/);
await assert.rejects(invoke({ resource: 'questions', action: 'share', shared: 'true' }), /STUDY_INPUT_INVALID/);
await assert.rejects(invoke({ resource: 'questions', action: 'upload', currentSession: null }), /ONLINE_DESKTOP_SESSION_REQUIRED/);
assert.equal(calls.length, 0);
assert.equal(lanCalls.length, 0);

for (const action of ['get', 'create', 'reset', 'disable', 'enable']) {
  const result = await invoke({ action });
  assert.deepEqual(result.account, account);
  assert.equal(result.initialPassword, ['create', 'reset'].includes(action) ? 'test-only' : undefined);
  const { url, options } = calls.at(-1);
  assert.equal(url, baseUrl + '/api/business/study/students/a%3Ab');
  assert.equal(options.method, action === 'get' ? 'GET' : 'POST');
  assert.equal(options.body, action === 'get' ? undefined : JSON.stringify({ action }));
}
const resource = 'questions';
assert.deepEqual(await invoke({ resource }), { shared: false, hasVideo: true });
assert.equal(calls.at(-1).options.method, 'GET');
scenario = 'placements';
assert.deepEqual(await invoke({ resource }), { shared: false, hasVideo: true, lecturePlacements: [placement] });
scenario = 'success';
for (const shared of [true, false]) {
  await invoke({ resource, action: 'share', shared });
  const { url, options } = calls.at(-1);
  assert.equal(url, baseUrl + '/api/business/study/questions/a%3Ab');
  assert.equal(options.method, 'POST');
  assert.equal(options.body, JSON.stringify({ shared }));
}
const stages = [];
await invoke({ resource, action: 'upload', onStage: stage => stages.push(stage) });
assert.deepEqual(stages, ['select', 'write', 'complete']);
assert.deepEqual(lanCalls, ['select', 'write', 'discard']);
assert.equal(calls.at(-1).url, baseUrl + '/api/business/study/questions/a%3Ab/video/complete');
assert.equal(calls.at(-1).options.headers['Content-Type'], 'application/json');
assert.equal(calls.at(-1).options.method, 'POST');
assert.deepEqual(JSON.parse(calls.at(-1).options.body), { ticket: 'test-ticket' });
for (const [mode, pattern, operations, requests] of [
  ['denied', /STUDY_ADMIN_REQUIRED/, [], 1],
  ['cancel-file', /STUDY_LAN_CANCELLED/, ['select'], 1],
  ['low-space', /STUDY_LAN_LOW_SPACE/, ['select', 'write', 'discard'], 1],
  ['invalid-ticket', /STUDY_RESPONSE_INVALID/, ['select', 'write', 'discard'], 1],
  ['complete-failed', /STUDY_ADMIN_REQUIRED/, ['select', 'write', 'discard'], 2],
  ['cancel-write', /STUDY_LAN_CANCELLED/, ['select', 'write', 'discard'], 1],
]) {
  const before = calls.length;
  scenario = mode;
  lanCalls.length = 0;
  await assert.rejects(invoke({ resource, action: 'upload', signal: controller.signal }), pattern);
  assert.deepEqual(lanCalls, operations);
  assert.equal(calls.length - before, requests);
}
scenario = 'success';
let current = true;
lanCalls.length = 0;
await assert.rejects(invoke({ resource, action: 'upload', isCurrent: () => current,
  onStage: () => { current = false; } }), /ONLINE_DESKTOP_SESSION_REQUIRED/);
assert.deepEqual(lanCalls, ['select', 'discard']);
lanCalls.length = 0;
scenario = 'batch';
const startCount = calls.length;
await assert.rejects(invoke({ resource, action: 'folder', currentSession: { ...currentSession,
  session: { activeRole: 'teacher' } } }), /STUDY_ADMIN_REQUIRED/);
assert.equal(lanCalls.length, 0);
const folder = await invoke({ resource, action: 'folder' });
assert.deepEqual(lanCalls, ['folder']);
assert.equal(calls.length, startCount);
const batch = { batchId: folder.batchId, id: 'opaque-row' };
await assert.rejects(invoke({ resource, action: 'upload', batch, replace: false }), /STUDY_BINDING_CHANGED/);
assert.deepEqual(lanCalls, ['folder']);
assert.equal(calls.at(-1).options.method, 'GET');
await invoke({ resource, action: 'upload', batch, replace: true });
assert.equal(calls.at(-1).url, baseUrl + '/api/business/study/questions/a%3Ab/video/complete');
assert.deepEqual(JSON.parse(calls.at(-1).options.body), { ticket: 'test-ticket' });
assert.deepEqual(lanCalls, ['folder', 'select', 'write', 'discard']);
scenario = 'stale-folder';
lanCalls.length = 0;
await assert.rejects(invoke({ resource, action: 'folder', isCurrent: () => false }), /ONLINE_DESKTOP_SESSION_REQUIRED/);
assert.deepEqual(lanCalls, ['folder', 'discard']);
scenario = 'selected-folder';
lanCalls.length = 0;
const beforePreview = calls.length;
for (const badSession of [{ ...currentSession, offline: true }, { ...currentSession, session: { activeRole: 'teacher' } }]) {
  await assert.rejects(invoke({ resource, action: 'folder', selection, currentSession: badSession }),
    badSession.offline ? /ONLINE_DESKTOP_SESSION_REQUIRED/ : /STUDY_ADMIN_REQUIRED/);
}
assert.deepEqual(lanCalls, []);
assert.equal((await invoke({ resource, action: 'folder', selection })).batchId, 'opaque-batch');
assert.deepEqual(lanCalls, ['folder']);
assert.equal(calls.length, beforePreview);
scenario = 'success';
await invoke({ resource, action: 'unbind' });
assert.equal(calls.at(-1).url, baseUrl + '/api/business/study/questions/a%3Ab/video');
assert.equal(calls.at(-1).options.method, 'DELETE');
assert.equal(calls.at(-1).options.body, undefined);
for (const { options } of calls) {
  assert.equal(options.headers.Authorization, 'Bearer test-session');
  assert.ok(options.body === undefined || options.headers['Content-Type'] === 'application/json');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['X-Gewu-Command-Id'], undefined);
}
console.log('Desktop study permissions, accounts, LAN-only upload, interruption and cleanup passed');
