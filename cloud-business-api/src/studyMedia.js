'use strict';

const crypto = require('node:crypto');
const { BLOCK, MAX_VIDEO, SHA256, sha, issue, unavailable, createStudyMediaRelay } = require('./studyMediaRelay');

// One silent 16x16 black frame generated with the FFmpeg color filter and
// libx264 baseline. A fixed probe never touches a teacher or student record.
const probe = Buffer.from(
  'AAAAHGZ0eXBpc281AAACAGlzbzVpc282bXA0MQAAAsJtb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAAAABAAABAAAAAA' +
  'AAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAAB' +
  '6XRyYWsAAABcdGtoZAAAAAMAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAA' +
  'AAAAAAAAAAAAAAAEAAAAAAEAAAABAAAAAAAYVtZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAEAAAAAAAFXEAAAAAAAtaGRscgAA' +
  'AAAAAAAAdmlkZQAAAAAAAAAAAAAAAFZpZGVvSGFuZGxlcgAAAAEwbWluZgAAABR2bWhkAAAAAQAAAAAAAAAAAAAAJGRpbmYAAA' +
  'AcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAA8HN0YmwAAACkc3RzZAAAAAAAAAABAAAAlGF2YzEAAAAAAAAAAQAAAAAAAAAA' +
  'AAAAAAAAAAAAEAAQAEgAAABIAAAAAAAAAAEMTGF2YyBsaWJ4MjY0AAAAAAAAAAAAAAAAAAAAAAAAAAAY//8AAAAuYXZjQwFCwA' +
  'r/4QAWZ0LACtkewEQAAAMABAAAAwAIPEiZIAEABWjLg8sgAAAAEHBhc3AAAAABAAAAAQAAABBzdHRzAAAAAAAAAAAAAAAQc3Rz' +
  'YwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAAAQc3RjbwAAAAAAAAAAAAAAKG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQ' +
  'AAAAAAAAAAAAAAAAAAAD11ZHRhAAAANW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAACGlsc3QA' +
  'AABobW9vZgAAABBtZmhkAAAAAAAAAAEAAABQdHJhZgAAABx0ZmhkAAIAOAAAAAEAAEAAAAAAEgEBAAAAAAAUdGZkdAEAAAAAAA' +
  'AAAAAAAAAAABh0cnVuAAAABQAAAAEAAABwAgAAAAAAABptZGF0AAAADmWIhAV///8PRQABQt+AAAAAQ21mcmEAAAArdGZyYQEA' +
  'AAAAAAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAALeAQEBAAAAEG1mcm8AAAAAAAAAQw==',
  'base64',
);

function directLoopback(req) {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
  const allowed = ['host', 'connection', 'accept', 'accept-language', 'sec-fetch-mode',
    'user-agent', 'accept-encoding', 'content-length'];
  return local.includes(req.socket.remoteAddress) && local.includes(req.socket.localAddress)
    && ['127.0.0.1', '[::1]', 'localhost'].some(host => req.get('host') === host + ':' + req.socket.localPort)
    && Object.keys(req.headers).every(header => allowed.includes(header))
    && Number(req.get('content-length') || 0) === 0;
}

function fail(res, error) {
  if (res.destroyed) return;
  if (res.headersSent) return res.destroy();
  const controlled = error?.code?.startsWith?.('STUDY_VIDEO_') && Number.isInteger(error.status);
  res.status(controlled ? error.status : 503).json({
    ok: false, code: controlled ? error.code : 'STUDY_VIDEO_UNAVAILABLE',
  });
}

// Walk only top-level boxes. No codecs or metadata are decoded by the API.
// This rejects truncated files and renamed documents before publishing a binding.
function mp4Validator(length) {
  const header = Buffer.alloc(16);
  let offset = 0, headerSize = 0, skip = 0, moov = false, mdat = false;
  function invalid() { throw issue(415, 'STUDY_VIDEO_MP4_REQUIRED'); }
  return (data, last) => {
    let pos = 0;
    while (pos < data.length) {
      if (skip) {
        const n = Math.min(skip, data.length - pos);
        skip -= n;
        pos += n;
        continue;
      }
      const required = headerSize < 8 ? 8 : 16;
      const n = Math.min(required - headerSize, data.length - pos);
      data.copy(header, headerSize, pos, pos + n);
      pos += n;
      headerSize += n;
      if (headerSize < required) continue;
      let size = header.readUInt32BE(0);
      if (size === 1 && headerSize === 8) continue;
      if (size === 1) size = Number(header.readBigUInt64BE(8));
      else if (!size) size = length - offset;
      if (size < headerSize || offset + size > length) invalid();
      const type = header.toString('latin1', 4, 8);
      if (!offset && (type !== 'ftyp' || size < headerSize + 8)) invalid();
      if (type === 'moov' && size > headerSize) moov = true;
      if (type === 'mdat' && size > headerSize) mdat = true;
      offset += size;
      skip = size - headerSize;
      headerSize = 0;
    }
    if (last && (offset !== length || skip || headerSize || !moov || !mdat)) invalid();
  };
}

async function* blocks(req, length) {
  let used = 0, received = 0, block = Buffer.allocUnsafe(Math.min(BLOCK, length));
  for await (const data of req.iterator({ destroyOnReturn: false })) {
    if (received + data.length > length) throw issue(400, 'STUDY_VIDEO_LENGTH_INVALID');
    let pos = 0;
    while (pos < data.length) {
      const count = Math.min(block.length - used, data.length - pos);
      data.copy(block, used, pos, pos + count);
      used += count;
      received += count;
      pos += count;
      if (used === block.length) {
        yield { block, last: received === length };
        block = Buffer.allocUnsafe(Math.min(BLOCK, length - received));
        used = 0;
      }
    }
  }
  if (received !== length) throw issue(400, 'STUDY_VIDEO_LENGTH_INVALID');
}

function videoRange(value, length) {
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!parts || (!parts[1] && !parts[2])) return null;
  const start = parts[1] ? Number(parts[1]) : Math.max(0, length - Number(parts[2]));
  const end = !parts[1] || !parts[2] ? length - 1 : Math.min(Number(parts[2]), length - 1);
  return Number.isSafeInteger(start) && start <= end ? { start, end } : null;
}

function sendBlock(res, bytes) {
  return new Promise((resolve, reject) => {
    function done(error) {
      res.off('close', done);
      if (error || res.destroyed) reject(unavailable());
      else resolve();
    }
    res.once('close', done);
    res.write(bytes, done);
  });
}

// Called only after desktop authority / website session and per-question
// authorization checks. The only client-supplied selector is the question ID.
function createStudyMedia(options) {
  const { query, tenantId } = options;
  const relay = createStudyMediaRelay(options);
  const limitMiB = Number(process.env.STUDY_VIDEO_LIMIT_MIB ?? 51200);
  const quota = Number.isSafeInteger(limitMiB) && limitMiB >= 0 ? limitMiB * 1048576 : 0;
  let uploading = null;
  let playing = 0;

  // The quota covers all unique NAS blocks, including superseded videos and
  // interrupted writes. A retry of the same block costs no additional quota.
  // Never overwrite/delete an immutable NAS original on an unbind.
  async function reserve(hash, bytes) {
    const result = await query(
      'WITH added AS (' +
      ' INSERT INTO business.study_video_chunks (tenant_id,sha256,bytes)' +
      ' SELECT $1,$2,$3::integer FROM business.study_video_chunks WHERE tenant_id=$1' +
      ' HAVING count(*) < 100000 AND coalesce(sum(bytes),0) + $3::integer <= $4::bigint' +
      ' ON CONFLICT (tenant_id,sha256) DO NOTHING RETURNING bytes)' +
      ' SELECT bytes FROM added UNION ALL SELECT bytes FROM business.study_video_chunks WHERE tenant_id=$1 AND sha256=$2',
      [tenantId, hash, bytes, quota],
    );
    if (Number(result.rows[0]?.bytes) !== bytes) throw issue(507, 'STUDY_VIDEO_QUOTA_EXCEEDED');
  }

  async function upload(req, res, questionId) {
    const length = Number(req.get('content-length'));
    if (!req.is('video/mp4') || !['identity', undefined].includes(req.get('content-encoding'))) {
      return fail(res, issue(415, 'STUDY_VIDEO_MP4_REQUIRED'));
    }
    if (!Number.isSafeInteger(length) || length < 16) return fail(res, issue(400, 'STUDY_VIDEO_LENGTH_INVALID'));
    if (length > MAX_VIDEO) return fail(res, issue(413, 'STUDY_VIDEO_TOO_LARGE'));
    if (!relay.writable) return fail(res, unavailable());
    if (uploading !== null) return fail(res, issue(429, 'STUDY_VIDEO_BUSY'));
    uploading = questionId;
    const pending = [];
    const controller = new AbortController();
    const cancel = () => controller.abort();
    res.once('close', cancel);
    try {
      const hash = crypto.createHash('sha256');
      const validate = mp4Validator(length);
      const chunks = [];
      // One block in transit and one being received. This avoids buffering
      // an entire movie when the NAS is slower than the desktop.
      for await (const { block, last } of blocks(req, length)) {
        if (res.destroyed) throw unavailable();
        validate(block, last);
        hash.update(block);
        const digest = sha(block);
        chunks.push(digest);
        await reserve(digest, block.length);
        const transfer = relay.write(digest, block, controller.signal);
        transfer.catch(() => {}); // The uploader awaits each transfer below.
        pending.push(transfer);
        if (pending.length === 2) await pending.shift();
      }
      await Promise.all(pending);
      if (res.destroyed) throw unavailable();
      const result = await query(
        'INSERT INTO business.study_questions (tenant_id,question_id,shared,video_key,video_bytes,video_chunks)' +
        ' VALUES ($1,$2,false,$3,$4,$5::jsonb) ON CONFLICT (tenant_id,question_id) DO UPDATE' +
        ' SET video_key=EXCLUDED.video_key,video_bytes=EXCLUDED.video_bytes,video_chunks=EXCLUDED.video_chunks RETURNING shared',
        [tenantId, questionId, hash.digest('hex'), length, JSON.stringify(chunks)],
      );
      // A newer question revision can suspend sharing even if the old
      // publication row still has its shared flag set.
      res.json({ ok: true, shared: result.rows[0].shared && req.question?.shared !== false, hasVideo: true });
    } catch (error) {
      req.resume();
      fail(res, error);
    } finally {
      res.off('close', cancel);
      cancel();
      uploading = null;
    }
  }

  async function remove(req, res, questionId) {
    if (uploading === questionId) return fail(res, issue(409, 'STUDY_VIDEO_BUSY'));
    try {
      const result = await query(
        'UPDATE business.study_questions SET video_key=NULL,video_bytes=NULL,video_chunks=NULL' +
        ' WHERE tenant_id=$1 AND question_id=$2 RETURNING shared', [tenantId, questionId],
      );
      res.json({ ok: true, shared: !!result.rows[0]?.shared && req.question?.shared !== false, hasVideo: false });
    } catch (error) { fail(res, error); }
  }

  async function stream(req, res, questionId) {
    if (playing >= 8) return fail(res, issue(429, 'STUDY_VIDEO_BUSY'));
    playing++;
    try {
      const result = await query(
        'SELECT video_key,video_bytes,video_chunks FROM business.study_questions WHERE tenant_id=$1 AND question_id=$2',
        [tenantId, questionId],
      );
      const row = result.rows[0];
      if (!row?.video_key) throw issue(404, 'STUDY_VIDEO_NOT_FOUND');
      const length = Number(row.video_bytes);
      const chunks = row.video_chunks;
      if (!Number.isSafeInteger(length) || length < 16 || length > MAX_VIDEO || !SHA256.test(row.video_key) ||
        !Array.isArray(chunks) || chunks.length !== Math.ceil(length / BLOCK) ||
        chunks.some(key => typeof key !== 'string' || !SHA256.test(key))) throw unavailable();
      const etag = '"' + row.video_key + '"';
      const partial = !!req.get('range') && (!req.get('if-range') || req.get('if-range') === etag);
      const range = partial ? videoRange(req.get('range'), length) : { start: 0, end: length - 1 };
      res.set({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin', 'X-Accel-Buffering': 'no' });
      if (!range) return res.status(416).set('Content-Range', 'bytes */' + length).end();
      const { start, end } = range;
      const first = Math.floor(start / BLOCK), last = Math.floor(end / BLOCK);
      const fetchBlock = i => relay.read(chunks[i], Math.min(BLOCK, length - i * BLOCK));
      let block = req.method === 'HEAD' ? null : await fetchBlock(first);
      if (res.destroyed) return;
      res.status(partial ? 206 : 200).set({
        'Content-Type': 'video/mp4', 'Content-Length': String(end - start + 1),
        'Content-Disposition': 'inline; filename="lesson.mp4"', ETag: etag,
      });
      if (partial) res.set('Content-Range', 'bytes ' + start + '-' + end + '/' + length);
      if (!block) return res.end();
      res.setTimeout(65000, () => res.destroy());
      for (let i = first; i <= last && !res.destroyed; i++) {
        const slice = block.subarray(i === first ? start % BLOCK : 0, i === last ? end % BLOCK + 1 : undefined);
        // At most one block of read-ahead per active viewer, respecting socket
        // backpressure and immediately stopping on navigation or seek.
        const [, next] = await Promise.all([sendBlock(res, slice), i < last ? fetchBlock(i + 1) : null]);
        block = next;
      }
      if (!res.destroyed) res.end();
    } catch (error) { fail(res, error); }
    finally { playing--; }
  }

  function register(app) {
    relay.register(app);
    app.post('/internal/study/nas-verify', async (req, res) => {
      if (!directLoopback(req)) return res.status(404).end();
      if (uploading !== null) return fail(res, issue(429, 'STUDY_VIDEO_BUSY'));
      if (!relay.writable) return fail(res, unavailable());
      uploading = Symbol('probe');
      try {
        mp4Validator(probe.length)(probe, true);
        const hash = sha(probe);
        await reserve(hash, probe.length);
        await relay.write(hash, probe);
        const returned = await relay.verifyRead(hash, probe.length);
        if (!returned.equals(probe)) throw issue(502, 'STUDY_VIDEO_INTEGRITY_FAILED');
        res.json({ ok: true, bytes: probe.length, verified: true });
      } catch (error) {
        fail(res, error);
      } finally {
        uploading = null;
      }
    });
  }
  return { upload, remove, stream, register };
}

module.exports = { createStudyMedia };
