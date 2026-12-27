'use strict';

const assert = require('node:assert/strict');
const { createCloudBusinessApp } = require('./app');

// Simulate an old installation with a still-valid signed session. Neither
// provider nor database may be consulted, even for the highest legacy role.
module.exports = async function assertRetiredMiniapp(paths) {
  const calls = [];
  const forbidden = async () => {
    calls.push('unexpected provider or database access');
    return { status: 'active', roles: ['super_admin'], accountId: 'legacy-admin' };
  };
  const app = createCloudBusinessApp({
    query: forbidden, businessTenantId: 'tenant',
    miniappCloudAccount: { login: forbidden, context: forbidden },
    desktopPairing: { start: forbidden, confirm: forbidden, confirmLegacy: forbidden, read: forbidden },
    desktopRegistration: { begin: forbidden, register: forbidden, sessionContext: async () => { throw new Error('invalid desktop session'); } },
    desktopPasswordAuthentication: { enroll: forbidden, enrollFromVerificationTicket: forbidden, verify: forbidden },
    paperExportTasks: { create: forbidden, read: forbidden, cancel: forbidden },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    for (const spec of paths) {
      const [method, path] = spec.split(' ');
      for (const token of ['', 'Bearer legacy.signature']) {
        const response = await fetch(base + path, {
          method, headers: { 'content-type': 'application/json', ...(token && { authorization: token }) },
          // An invalid payload would cause a 400 if the retirement guard ran too late.
          ...(method !== 'GET' && { body: '{' }),
        });
        assert.equal(response.status, 410, spec);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await response.json(), { ok: false, code: 'MINIAPP_RETIRED' });
      }
    }
    for (const path of ['/api/business/schedules', '/api/business/desktop-projection', '/api/desktop/paper-export-tasks/legacy']) {
      const response = await fetch(base + path, { headers: { authorization: 'Bearer legacy.signature' } });
      assert.equal(response.status, 403, path);
      await response.arrayBuffer();
    }
    assert.deepEqual(calls, []);
    console.log(paths.length + ' retired routes blocked, no provider and no business access');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
};
