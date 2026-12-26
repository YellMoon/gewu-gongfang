'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const express = require('express');
const { studyFixture } = require('./studyFixture.testHelper');
const { registerStudyPortal } = require('./studyPortal');
const { BLOCK, sha } = require('./studyMediaRelay');
const { createStorageAgentService } = require('./storageAgentService');
const { createStorageCloudClient } = require('../../storage-agent/src/cloudClient');
const { createObjectStore } = require('../../storage-agent/src/objectStore');
const { createStorageWorker } = require('../../storage-agent/src/worker');

async function exercise(t, database, options) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gewu-study-media-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const key = publicKey.export({ type: 'spki', format: 'der' });
  const agentId = 'test-nas';
  const token = crypto.randomBytes(24).toString('hex');
  const storageAgent = createStorageAgentService({
    agentId, token, repository: { leaseNext() {}, downloadRelay() {}, complete() {} },
  });
  let full = false;
  const reservations = new Set();
  const query = async (sql, args) => {
    if (sql.startsWith('SELECT business.reserve_study_video')) {
      assert.equal(args[0], 't');
      if (full) args[3] = 0;
      for (const hash of Object.keys(JSON.parse(args[2]))) reservations.add(hash);
    }
    return database.query(sql, args);
  };
  const app = express();
  app.post('/api/business/study/questions/:id/video/prepare', express.json({ limit: '3mb' }));
  app.use(express.json());
  app.use('/api/storage-agent/question-asset-deliveries', express.raw({ type: 'application/octet-stream', limit: '64mb' }));
  registerStudyPortal({
    ...options, app, query, storageAgent, timeoutMs: 1400,
    storageAgentPublicKey: key.toString('base64url'), storageAgentKeyFingerprint: sha(key),
    desktopContext: async req => req.get('authorization') === 'test-owner'
      ? { accountId: 'teacher', roles: ['super_admin'] }
      : { accountId: 'other', roles: ['super_admin'] },
  });
  app.post('/api/storage-agent/lease', (_, res) => res.json({ ok: true, task: null }));
  app.post('/api/storage-agent/artifact-deliveries/lease', (_, res) => res.json({ ok: true, delivery: null }));
  app.post('/api/storage-agent/question-asset-deliveries/lease', (_, res) => res.json({ ok: true, delivery: null }));
  app.post('/api/storage-agent/tasks/:taskId/download', (_, res) => res.status(409).end());
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = await fetch(base + '/study/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Study-Request': '1' },
    body: JSON.stringify({ login: options.owner.login, password: 'demo-only-owner' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const video = (opts = {}) => {
    const admin = opts.method === 'POST' || opts.method === 'DELETE';
    const prefix = admin ? '/api/business/study' : '/study/api';
    const identity = admin ? { authorization: 'test-owner' } : { cookie };
    return fetch(base + prefix + '/questions/q2/video', { ...opts, headers: { ...opts.headers, ...identity } });
  };
  const verify = base + '/internal/study/nas-verify';
  let sabotage = false, checkedLease = false;
  const transfers = [];
  const client = createStorageCloudClient({
    cloudBaseUrl: 'https://test.invalid', agentId, token,
    async fetch(url, request) {
      const target = base + new URL(url).pathname;
      if (!checkedLease && target.endsWith('/download')) {
        const body = JSON.stringify({ agentId, leaseToken: 'this-is-the-wrong-lease' });
        assert.equal((await fetch(target, { ...request, body })).status, 403);
        const headers = { ...request.headers, 'x-gewu-storage-agent-token': 'not-the-agent-token' };
        assert.equal((await fetch(target, { ...request, headers })).status, 403);
        checkedLease = true;
      }
      if (target.endsWith('/upload')) {
        transfers.push(request.body.length);
        if (sabotage) request.body = Buffer.alloc(request.body.length);
      }
      return fetch(target, request);
    },
  });
  let fixture;
  const store = createObjectStore({ nasRoot: temp });
  const worker = createStorageWorker({
    client, agentPrivateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'),
    questionImportParser: { parse() { assert.fail(); } },
    objectStore: {
      ...store, putVerified(spec, bytes) {
        assert.match(spec.objectId, /^obj_study_video_[0-9a-f]{64}$/);
        fixture ??= bytes;
        return store.putVerified(spec, bytes);
      },
    },
  });
  const step = async expected => {
    for (let i = 0; i < 120; i++) {
      const { state } = await worker.runOnce();
      if (state === expected) return;
      assert.equal(state, 'idle');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail('No NAS job: ' + expected);
  };
  const upload = data => video({ method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: data });
  const range = value => video({ headers: { range: value } });
  const bytes = async res => Buffer.from(await res.arrayBuffer());
  const read = 'question_asset_delivery_uploaded';
  for (const header of ['forwarded', 'x-forwarded-for', 'x-real-ip', 'origin']) {
    assert.equal((await fetch(verify, { method: 'POST', headers: { [header]: '127.0.0.1' } })).status, 404);
  }
  assert.equal((await fetch(base + '/api/storage-agent/tasks/task_ordinary/download', { method: 'POST' })).status, 409);
  assert.equal((await upload(Buffer.alloc(100))).status, 415);
  assert.equal((await video()).status, 404);
  assert.equal(reservations.size, 0);
  for (let i = 0; i < 2; i++) {
    const check = fetch(verify, { method: 'POST' });
    await step('verified');
    await step(read);
    assert.deepEqual(await (await check).json(), { ok: true, verified: true, bytes: 931 });
  }
  assert.ok(checkedLease);
  assert.equal(reservations.size, 1);
  assert.equal((await video()).status, 404);
  const free = Buffer.alloc(BLOCK + 37, 128);
  free.writeUInt32BE(free.length);
  free.write('free', 4);
  const movie = Buffer.concat([fixture, free]);
  full = true;
  assert.equal((await upload(movie)).status, 507);
  full = false;
  const pending = upload(movie);
  await step('verified');
  assert.equal((await video()).status, 404);
  assert.equal((await upload(fixture)).status, 429);
  await step('verified');
  assert.deepEqual(await (await pending).json(), { ok: true, shared: false, hasVideo: true });
  assert.equal(reservations.size, 3);
  const head = await video({ method: 'HEAD' });
  assert.equal(head.headers.get('content-length'), String(movie.length));
  for (const value of ['bytes=0-1,5-9', 'bytes=8-4', 'bytes=-0', 'bytes=99999999-']) {
    const bad = await range(value);
    assert.equal(bad.status, 416);
    assert.equal(bad.headers.get('content-range'), 'bytes */' + movie.length);
  }
  sabotage = true;
  const bad = range('bytes=0-1');
  await assert.rejects(step(read), /STORAGE_CLOUD_HTTP_422/);
  assert.equal((await bad).status, 502);
  sabotage = false;
  const from = BLOCK - 12, to = BLOCK + 2;
  const first = range('bytes=' + from + '-' + to);
  const second = range('bytes=0-1');
  await step(read);
  await step(read);
  const reply = await first;
  assert.equal(reply.status, 206);
  assert.equal(reply.headers.get('content-range'), 'bytes ' + from + '-' + to + '/' + movie.length);
  assert.equal(reply.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await bytes(reply), movie.subarray(from, to + 1));
  assert.deepEqual(await bytes(await second), movie.subarray(0, 2));
  assert.deepEqual(await bytes(await range('bytes=-24')), movie.subarray(-24));
  assert.deepEqual(await bytes(await range('bytes=15-')), movie.subarray(15));
  assert.deepEqual(await bytes(await video()), movie);
  assert.equal((await worker.runOnce()).state, 'idle');
  assert.equal((await upload(fixture)).status, 503); // Offline, preserve previous binding.
  assert.equal((await worker.runOnce()).state, 'idle');
  assert.deepEqual(await bytes(await video()), movie);
  assert.deepEqual(await (await video({ method: 'DELETE' })).json(), { ok: true, shared: false, hasVideo: false });
  assert.equal((await video()).status, 404);
  assert.equal(fs.readdirSync(path.join(temp, 'objects')).length, 3);
  assert.deepEqual(fs.readdirSync(path.join(temp, '.gewu-storage-agent', 'staging')), []);

  // A valid large MP4 with a repeated padding box payload exercises >90 blocks
  // without persisting a large test file. The agent only sees the scoped share.
  const bytesTotal = 91 * BLOCK + 37;
  const opening = Buffer.alloc(BLOCK);
  fixture.copy(opening);
  opening.writeUInt32BE(bytesTotal - fixture.length, fixture.length);
  opening.write('free', fixture.length + 4);
  const middle = Buffer.alloc(BLOCK, 37);
  const ending = Buffer.alloc(37, 51);
  const chunks = [sha(opening), ...Array(90).fill(sha(middle)), sha(ending)];
  const digest = crypto.createHash('sha256').update(opening);
  for (let i = 0; i < 90; i++) digest.update(middle);
  const manifest = { bytes: bytesTotal, sha256: digest.update(ending).digest('hex'), chunks };
  const owner = { 'Content-Type': 'application/json', Authorization: 'test-owner' };
  const admin = (suffix, body, headers = owner, question = 'q1') => fetch(
    base + '/api/business/study/questions/' + question + '/video' + suffix,
    { method: body ? 'POST' : 'DELETE', headers, body: body && JSON.stringify(body) },
  );
  const prepare = async () => {
    const response = await admin('/prepare', manifest);
    const json = await response.json();
    assert.equal(response.status, 200, JSON.stringify(json));
    assert.match(json.ticket, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(json.proof, 'GEWU-STUDY-LAN-V1 ' + sha(JSON.stringify([bytesTotal, manifest.sha256, chunks])));
    return json;
  };
  assert.equal((await admin('/prepare', manifest, { 'content-type': 'application/json' })).status, 403);
  assert.equal((await admin('/prepare', { ...manifest, bytes: 37 })).status, 400);
  assert.equal((await admin('/prepare', { ...manifest, chunks: chunks.map(() => sha(middle)) })).status, 400);
  assert.equal((await admin('/prepare', { ...manifest, scope: 'legacy' })).status, 400);
  const over = { bytes: 50 * 1024 ** 3, sha256: sha('large'), chunks: Array.from({ length: 25600 }, (_, i) => sha('part' + i)) };
  assert.ok(JSON.stringify(over).length > 1024 ** 2);
  assert.equal((await admin('/prepare', over)).status, 507);
  const count = async () => Number((await database.query('SELECT count(*) FROM business.study_video_lan_chunks')).rows[0].count);
  assert.equal(await count(), 0);
  const stale = await prepare();
  assert.equal(await count(), 4);
  assert.equal((await admin('/complete', { ticket: stale.ticket }, owner, 'q2')).status, 410);
  assert.equal((await admin('')).status, 200);
  assert.equal((await admin('/complete', { ticket: stale.ticket })).status, 409);
  const previous = await prepare();
  const { ticket, proof } = await prepare();
  assert.equal(previous.proof, proof);
  assert.equal((await admin('/complete', { ticket: previous.ticket })).status, 410);
  assert.equal(await count(), 4);
  const share = path.join(temp, 'objects', 'obj_study_video_lan', '1');
  fs.mkdirSync(share, { recursive: true });
  for (const data of [opening, middle, ending, Buffer.from(proof)]) {
    const file = path.join(share, sha(data));
    fs.writeFileSync(file, data, { flag: 'wx' });
    assert.equal(sha(fs.readFileSync(file)), sha(data));
  }
  transfers.length = 0;
  sabotage = true;
  const incorrect = admin('/complete', { ticket });
  await assert.rejects(step(read), /STORAGE_CLOUD_HTTP_422/);
  assert.equal((await incorrect).status, 502);
  sabotage = false;
  const finish = admin('/complete', { ticket });
  await step(read);
  const completed = { ok: true, shared: false, hasVideo: true };
  assert.deepEqual(await (await finish).json(), completed);
  assert.deepEqual(await (await admin('/complete', { ticket })).json(), completed);
  assert.deepEqual(transfers, [82, 82]);
  const view = base + '/study/api/questions/q1/video';
  assert.equal((await fetch(view)).status, 401);
  const largeRange = fetch(view, { headers: { cookie, range: 'bytes=' + (bytesTotal - 42) + '-' } });
  await step(read);
  await step(read);
  const tail = await largeRange;
  assert.equal(tail.status, 206);
  assert.deepEqual(await bytes(tail), Buffer.concat([middle.subarray(-5), ending]));
  const play = fetch(view, { headers: { cookie } });
  await step(read);
  const movieReply = await play;
  assert.equal(movieReply.status, 200);
  const observed = crypto.createHash('sha256');
  let size = 0;
  for await (const data of movieReply.body) {
    observed.update(data);
    size += data.length;
  }
  assert.equal(size, bytesTotal);
  assert.equal(observed.digest('hex'), manifest.sha256);
  assert.deepEqual(transfers, [82, 82, BLOCK, ending.length, BLOCK]);
  const staleContent = await prepare();
  await database.exec("RESET ROLE; UPDATE business.question_contents SET updated_at=now() WHERE question_id='q1'; SET ROLE gewu_cloud_schedule_reader");
  assert.equal((await admin('/complete', { ticket: staleContent.ticket })).status, 409);
  assert.equal((await admin('')).status, 200);
  assert.equal((await fetch(view, { headers: { cookie } })).status, 404);
  console.log('LAN video verified: 182 MiB + 37 bytes, 92 chunks, 82-byte completion marker, complete SHA-256 and suffix Range');
}

test('NAS video relay, one-time agent leases, integrity, quota, Range, offline rollback and unbind', async t => {
  const { db, options } = await studyFixture();
  t.after(() => db.close());
  await exercise(t, db, options);
  assert.equal(Number((await db.query('SELECT count(*) FROM business.study_video_chunks')).rows[0].count), 3);
});
