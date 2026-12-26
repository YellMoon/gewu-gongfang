'use strict';

const crypto = require('node:crypto');
const { BLOCK, SHA256, sha, issue, unavailable } = require('./studyMediaRelay');

const MAX_BYTES = 50 * 1024 ** 3;
const MAX_TICKETS = 4;
const LIFETIME = 8 * 60 * 60 * 1000;
const conflict = () => issue(409, 'STUDY_VIDEO_CONFLICT');
const expired = () => issue(410, 'STUDY_VIDEO_TICKET_EXPIRED');
const busy = () => issue(429, 'STUDY_VIDEO_BUSY');
const invalid = () => issue(400, 'STUDY_VIDEO_MANIFEST_INVALID');
const hashString = value => typeof value === 'string' && SHA256.test(value);

function manifest(body) {
  const { bytes, sha256, chunks } = body || {};
  if (!Number.isSafeInteger(bytes) || bytes < 16 || !hashString(sha256) ||
      !Array.isArray(chunks) || chunks.length !== Math.ceil(bytes / BLOCK) || Object.keys(body).length !== 3) {
    throw invalid();
  }
  if (bytes > MAX_BYTES) throw issue(507, 'STUDY_VIDEO_QUOTA_EXCEEDED');
  const items = Object.create(null);
  for (let i = 0; i < chunks.length; ++i) {
    const size = Math.min(BLOCK, bytes - i * BLOCK);
    const digest = chunks[i];
    if (!hashString(digest) || (items[digest] && items[digest] !== size)) throw invalid();
    items[digest] = size;
  }
  if (chunks.length === 1 && chunks[0] !== sha256) throw invalid();
  // The desktop writes this marker last, after reading back every local
  // block. Only the marker crosses the NAS -> API connection on completion.
  const proof = 'GEWU-STUDY-LAN-V1 ' + sha(JSON.stringify([bytes, sha256, chunks]));
  const marker = sha(proof);
  if (items[marker]) throw invalid();
  items[marker] = Buffer.byteLength(proof);
  return { bytes, sha256, chunks, proof, items };
}

function createStudyMediaLan({ relay, reserve, bind, fail }) {
  // A ticket is scoped to this tenant, owner-only route, published question
  // revision and video binding. Re-preparing after an API restart is safe.
  const tickets = new Map();
  let preparing = false;
  function drop(id) {
    clearTimeout(tickets.get(id)?.timer);
    tickets.delete(id);
  }
  function guard(req) {
    if (req.studyAdmin !== true || !req.studyVersion) throw issue(403, 'STUDY_VIDEO_FORBIDDEN');
    if (!relay.ready) throw unavailable();
  }
  async function prepare(req, res, id) {
    try {
      guard(req);
      const old = tickets.get(id);
      if (preparing || old?.verifying) throw busy();
      const data = manifest(req.body);
      if (!old && tickets.size >= MAX_TICKETS) {
        const finished = [...tickets].find(([, value]) => value.done);
        if (!finished) throw busy();
        drop(finished[0]);
      }
      preparing = true;
      try {
        await reserve('lan', data.items);
      } finally {
        preparing = false;
      }
      if (res.destroyed) return;
      drop(id);
      const ticket = crypto.randomBytes(32).toString('base64url');
      const timer = setTimeout(() => drop(id), LIFETIME);
      timer.unref();
      const { bytes, chunks, sha256, proof } = data;
      tickets.set(id, { ticket, timer, expires: Date.now() + LIFETIME, ...req.studyVersion,
        bytes, chunks, sha256, proof });
      res.json({ ok: true, ticket, proof });
    } catch (error) { fail(res, error); }
  }
  async function complete(req, res, id) {
    try {
      guard(req);
      const slot = tickets.get(id);
      if (!slot || slot.expires <= Date.now() || req.body?.ticket !== slot.ticket ||
          Object.keys(req.body).length !== 1) throw expired();
      if (slot.content !== req.studyVersion.content || slot.video !== req.studyVersion.video) throw conflict();
      if (slot.done) return res.json({ ok: true, shared: req.question.shared, hasVideo: true });
      if (slot.verifying || preparing) throw busy();
      slot.verifying = true;
      try {
        const proof = Buffer.from(slot.proof, 'utf8');
        const returned = await relay.verifyRead(sha(proof), proof.length, 'lan');
        if (!proof.equals(returned)) throw issue(502, 'STUDY_VIDEO_INTEGRITY_FAILED');
        if (tickets.get(id) !== slot || slot.expires <= Date.now()) throw expired();
        const binding = await bind(id, slot, 'lan', slot.sha256, slot.bytes, slot.chunks);
        slot.video = binding.revision;
        slot.done = true;
        slot.chunks = null;
        res.json({ ok: true, shared: binding.shared, hasVideo: true });
      } finally {
        slot.verifying = false;
      }
    } catch (error) { fail(res, error); }
  }
  return { prepare, complete };
}

module.exports = { createStudyMediaLan, MAX_BYTES };
