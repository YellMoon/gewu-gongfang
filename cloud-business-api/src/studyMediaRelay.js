'use strict';

const crypto = require('node:crypto');
const { sealForAgent } = require('../../shared/encryptedNasRelay');

// These constants are part of the stored manifest format. V1 is fixed-size
// blocks followed by a possibly short last block. Never infer a NAS path from a URL.
const BLOCK = 2 * 1024 * 1024;
const MAX_VIDEO = 90 * 1024 * 1024;
const TASK_PREFIX = 'task_study_video_';
const DELIVERY_PREFIX = 'question_asset_delivery_study_video_';
const SHA256 = /^[a-f0-9]{64}$/;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const issue = (status, code) => Object.assign(new Error(code), { status, code });
const unavailable = () => issue(503, 'STUDY_VIDEO_NAS_UNAVAILABLE');

// Single API process. No cloud spool, public object URLs or persistent bearer
// tickets. A restart cancels in-flight transfers. Retried writes are immutable
// and content-addressed so they cannot create duplicate NAS copies.
function createStudyMediaRelay({ storageAgent, storageAgentPublicKey, storageAgentKeyFingerprint, timeoutMs = 55000 }) {
  const ready = typeof storageAgent?.authorize === 'function';
  const writable = ready && !!storageAgentPublicKey &&
    sha(Buffer.from(storageAgentPublicKey, 'base64url')) === storageAgentKeyFingerprint;
  const queue = new Map();
  const cache = new Map();
  let lastWrite = false;

  function enqueue(hash, length, data, signal, scope = 'legacy') {
    if (signal?.aborted || !ready || (data && !writable)) throw unavailable();
    if (queue.size >= 18) throw issue(429, 'STUDY_VIDEO_BUSY');
    const id = (data ? TASK_PREFIX : DELIVERY_PREFIX) + crypto.randomBytes(16).toString('hex');
    const spec = {
      objectId: scope === 'lan' ? 'obj_study_video_lan' : 'obj_study_video_' + hash, objectVersion: 1,
      expectedSha256: hash, expectedBytes: length,
    };
    const relay = data ? sealForAgent({
      agentPublicKey: storageAgentPublicKey, binding: id + ':' + spec.objectId + ':1', plaintext: data,
    }) : null;
    const job = { id, spec, relay, scope, expiresAt: new Date(Date.now() + timeoutMs).toISOString() };
    job.promise = new Promise((resolve, reject) => {
      const stop = () => job.finish(unavailable());
      const timer = setTimeout(stop, timeoutMs);
      timer.unref();
      signal?.addEventListener('abort', stop, { once: true });
      job.finish = (error, bytes) => {
        if (!queue.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        if (error) reject(error);
        else resolve(bytes);
      };
    });
    queue.set(id, job);
    return job.promise;
  }

  // Concurrent plays and the browser's initial range probes share one read.
  // At most eight verified blocks (16 MiB) survive for up to 60 seconds.
  function remember(key, bytes) {
    if (cache.size >= 8) {
      const oldest = cache.keys().next().value;
      clearTimeout(cache.get(oldest).timer);
      cache.delete(oldest);
    }
    const timer = setTimeout(() => cache.delete(key), 60000);
    timer.unref();
    cache.set(key, { bytes, timer });
  }
  async function read(hash, length, scope = 'legacy') {
    const key = scope + ':' + hash + ':' + length;
    if (cache.has(key)) return cache.get(key).bytes;
    for (const job of queue.values()) {
      if (!job.relay && job.scope === scope && job.spec.expectedSha256 === hash && job.spec.expectedBytes === length) return job.promise;
    }
    const bytes = await enqueue(hash, length, null, null, scope);
    remember(key, bytes);
    return bytes;
  }

  // Participate only in the existing agent's authenticated v3 protocol.
  // Every unrelated task and idle poll falls through to the original routes.
  function register(app) {
    async function authorize(req, res, binary = false) {
      const agentId = binary ? req.get('x-gewu-storage-agent-id') : req.body?.agentId;
      const token = req.get('x-gewu-storage-agent-token');
      try {
        if (typeof agentId === 'string' && agentId && token && token.length <= 512 &&
          (await storageAgent.authorize({ agentId, token }))?.agentId === agentId) return true;
      } catch { /* Reject without exposing credentials or queue contents. */ }
      res.status(403).json({ ok: false, code: 'STORAGE_AGENT_REJECTED' });
      return false;
    }
    const lease = write => async (req, res, next) => {
      if (!queue.size) return next();
      if (!await authorize(req, res)) return;
      const waiting = [...queue.values()].filter(job => !job.token);
      // The worker asks for relay work first. Let playback progress even while
      // an upload is continuously producing new blocks.
      if (write && lastWrite && waiting.some(job => !job.relay)) return next();
      const job = waiting.find(job => !!job.relay === write);
      if (!job) return next();
      lastWrite = write;
      job.token = crypto.randomBytes(32).toString('base64url');
      const common = { ...job.spec, leaseToken: job.token, leaseExpiresAt: job.expiresAt };
      res.set('Cache-Control', 'no-store');
      if (write) return res.json({ ok: true, task: {
        ...common, taskId: job.id, kind: 'relay', mediaType: 'application/octet-stream',
      } });
      res.json({ ok: true, delivery: {
        ...common, deliveryId: job.id, assetId: 'asset_study_video_' + job.spec.expectedSha256,
        status: 'leased', fileName: 'lesson.mp4', mimeType: 'video/mp4', expiresAt: job.expiresAt,
      } });
    };
    const respond = (action, binary = false) => async (req, res, next) => {
      const id = binary ? req.params.deliveryId : req.params.taskId;
      if (!id.startsWith(binary ? DELIVERY_PREFIX : TASK_PREFIX)) return next();
      if (!await authorize(req, res, binary)) return;
      const job = queue.get(id);
      const token = binary ? req.get('x-gewu-storage-agent-lease-token') : req.body?.leaseToken;
      if (!job?.token || job.token !== token) return res.status(403).json({ ok: false, code: 'STORAGE_AGENT_REJECTED' });
      res.set('Cache-Control', 'no-store');
      if (action === 'download') {
        return res.json({ ok: true, relay: {
          envelope: job.relay.envelope, ciphertextBase64: job.relay.ciphertext.toString('base64url'),
        } });
      }
      const good = binary
        ? Buffer.isBuffer(req.body) && req.body.length === job.spec.expectedBytes && sha(req.body) === job.spec.expectedSha256
        : req.body?.observedSha256 === job.spec.expectedSha256 && req.body?.observedBytes === job.spec.expectedBytes;
      if (!good) {
        job.finish(issue(502, 'STUDY_VIDEO_INTEGRITY_FAILED'));
        return res.status(422).json({ ok: false, code: 'STORAGE_OBJECT_INTEGRITY_FAILED' });
      }
      job.finish(null, binary ? req.body : undefined);
      if (binary) return res.json({ ok: true, delivery: { deliveryId: id, status: 'ready' } });
      res.json({ ok: true, receipt: { taskId: id, state: 'verified', verifiedAt: new Date().toISOString() } });
    };
    app.post('/api/storage-agent/lease', lease(true));
    app.post('/api/storage-agent/question-asset-deliveries/lease', lease(false));
    app.post('/api/storage-agent/tasks/:taskId/download', respond('download'));
    app.post('/api/storage-agent/tasks/:taskId/complete', respond('complete'));
    app.post('/api/storage-agent/question-asset-deliveries/:deliveryId/upload', respond('upload', true));
  }
  return {
    register, read, ready, writable,
    verifyRead: (hash, length, scope) => enqueue(hash, length, null, null, scope),
    write: (hash, bytes, signal) => enqueue(hash, bytes.length, bytes, signal),
  };
}

module.exports = { BLOCK, MAX_VIDEO, SHA256, sha, issue, unavailable, createStudyMediaRelay };
