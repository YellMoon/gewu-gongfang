'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { createStudyMedia } = require('./studyMedia');
const { BLOCK, sha } = require('./studyMediaRelay');
const { createStorageAgentService } = require('./storageAgentService');
const { createStorageCloudClient } = require('../../storage-agent/src/cloudClient');
const { createObjectStore } = require('../../storage-agent/src/objectStore');
const { createStorageWorker } = require('../../storage-agent/src/worker');

async function exercise(t, database) {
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
    assert.equal(args[0], 'tenant');
    if (sql.startsWith('WITH added')) {
      if (full) args[3] = 0;
      reservations.add(args[1]);
    }
    return database.query(sql, args);
  };
  const media = createStudyMedia({
    query, tenantId: 'tenant', storageAgent, timeoutMs: 1400,
    storageAgentPublicKey: key.toString('base64url'), storageAgentKeyFingerprint: sha(key),
  });
  const app = express();
  app.use(express.json());
  app.use('/api/storage-agent/question-asset-deliveries', express.raw({ type: 'application/octet-stream', limit: '64mb' }));
  media.register(app);
  app.post('/api/storage-agent/lease', (_, res) => res.json({ ok: true, task: null }));
  app.post('/api/storage-agent/artifact-deliveries/lease', (_, res) => res.json({ ok: true, delivery: null }));
  app.post('/api/storage-agent/question-asset-deliveries/lease', (_, res) => res.json({ ok: true, delivery: null }));
  app.post('/api/storage-agent/tasks/:taskId/download', (_, res) => res.status(409).end());
  app.post('/video', (req, res) => media.upload(req, res, 'q'));
  app.get('/video', (req, res) => media.stream(req, res, 'q'));
  app.delete('/video', (req, res) => media.remove(req, res, 'q'));
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const video = base + '/video';
  const verify = base + '/internal/study/nas-verify';
  let sabotage = false, checkedLease = false;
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
      if (sabotage && target.endsWith('/upload')) request.body = Buffer.alloc(request.body.length);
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
  const upload = data => fetch(video, { method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: data });
  const range = value => fetch(video, { headers: { range: value } });
  const bytes = async res => Buffer.from(await res.arrayBuffer());
  const read = 'question_asset_delivery_uploaded';
  for (const header of ['forwarded', 'x-forwarded-for', 'x-real-ip', 'origin']) {
    assert.equal((await fetch(verify, { method: 'POST', headers: { [header]: '127.0.0.1' } })).status, 404);
  }
  assert.equal((await fetch(base + '/api/storage-agent/tasks/task_ordinary/download', { method: 'POST' })).status, 409);
  assert.equal((await upload(Buffer.alloc(100))).status, 415);
  assert.equal((await fetch(video)).status, 404);
  assert.equal(reservations.size, 0);
  for (let i = 0; i < 2; i++) {
    const check = fetch(verify, { method: 'POST' });
    await step('verified');
    await step(read);
    assert.deepEqual(await (await check).json(), { ok: true, verified: true, bytes: 931 });
  }
  assert.ok(checkedLease);
  assert.equal(reservations.size, 1);
  assert.equal((await fetch(video)).status, 404);
  const free = Buffer.alloc(BLOCK + 37, 128);
  free.writeUInt32BE(free.length);
  free.write('free', 4);
  const movie = Buffer.concat([fixture, free]);
  full = true;
  assert.equal((await upload(movie)).status, 507);
  full = false;
  const pending = upload(movie);
  await step('verified');
  assert.equal((await fetch(video)).status, 404);
  assert.equal((await upload(fixture)).status, 429);
  await step('verified');
  assert.deepEqual(await (await pending).json(), { ok: true, shared: false, hasVideo: true });
  assert.equal(reservations.size, 3);
  const head = await fetch(video, { method: 'HEAD' });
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
  assert.deepEqual(await bytes(await fetch(video)), movie);
  assert.equal((await worker.runOnce()).state, 'idle');
  assert.equal((await upload(fixture)).status, 503); // Offline, preserve previous binding.
  assert.equal((await worker.runOnce()).state, 'idle');
  assert.deepEqual(await bytes(await fetch(video)), movie);
  assert.deepEqual(await (await fetch(video, { method: 'DELETE' })).json(), { ok: true, shared: false, hasVideo: false });
  assert.equal((await fetch(video)).status, 404);
  assert.equal(fs.readdirSync(path.join(temp, 'objects')).length, 3);
  assert.deepEqual(fs.readdirSync(path.join(temp, '.gewu-storage-agent', 'staging')), []);
}

test('NAS video relay, one-time agent leases, integrity, quota, Range, offline rollback and unbind', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('CREATE SCHEMA IF NOT EXISTS business; CREATE ROLE gewu_cloud_schedule_reader NOLOGIN;');
  await db.exec(fs.readFileSync(path.join(__dirname, '../sql/20261226-study-portal.sql'), 'utf8'));
  await db.exec('GRANT USAGE ON SCHEMA business TO gewu_cloud_schedule_reader; SET ROLE gewu_cloud_schedule_reader;');
  await exercise(t, db);
  assert.equal(Number((await db.query('SELECT count(*) FROM business.study_video_chunks')).rows[0].count), 3);
});
