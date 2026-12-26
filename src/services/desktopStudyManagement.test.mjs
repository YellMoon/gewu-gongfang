import assert from 'node:assert/strict';
import { createDesktopIdentityClient } from './desktopIdentityClient.mjs';

const calls = [];
const account = { login: 'alice', nickname: 'Ada', enabled: true, mustChange: true };
const client = createDesktopIdentityClient({
  desktopIdentity: { status() {} },
  fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return {
      ok: true, status: 200,
      json: async () => ({ ok: true, account, initialPassword: 'test-only', shared: false, hasVideo: true }),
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
await assert.rejects(invoke({ resource: 'questions', action: 'upload', video: new Blob([]) }), /STUDY_VIDEO_INVALID/);
assert.equal(calls.length, 0);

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
for (const shared of [true, false]) {
  await invoke({ resource, action: 'share', shared });
  const { url, options } = calls.at(-1);
  assert.equal(url, baseUrl + '/api/business/study/questions/a%3Ab');
  assert.equal(options.method, 'POST');
  assert.equal(options.body, JSON.stringify({ shared }));
}
const video = new Blob(['test clip'], { type: 'video/mp4' });
await invoke({ resource, action: 'upload', video });
assert.equal(calls.at(-1).url, baseUrl + '/api/business/study/questions/a%3Ab/video');
assert.equal(calls.at(-1).options.headers['Content-Type'], 'video/mp4');
assert.equal(calls.at(-1).options.method, 'POST');
assert.equal(calls.at(-1).options.body, video);
await invoke({ resource, action: 'unbind' });
assert.equal(calls.at(-1).url, baseUrl + '/api/business/study/questions/a%3Ab/video');
assert.equal(calls.at(-1).options.method, 'DELETE');
assert.equal(calls.at(-1).options.body, undefined);
for (const { options } of calls) {
  assert.equal(options.headers.Authorization, 'Bearer test-session');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.credentials, 'omit');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['X-Gewu-Command-Id'], undefined);
}
console.log('Desktop study management permissions, account lifecycle and MP4 transport passed');
