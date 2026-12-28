'use strict';

const crypto = require('node:crypto');
const PART_MIME = 'application/vnd.gewu.word-part';
const MANIFEST_MIME = 'application/vnd.gewu.word-archive+json';
// Keep a relay response below three MiB (base64 included) for the NAS 30-second deadline.
const PART_BYTES = 2 * 1024 ** 2;
const OBJECT_ID = /^obj_[\w-]{8,120}$/;
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function invalid() {
  const code = 'CLOUD_QUESTION_IMPORT_INPUT_INVALID';
  return Object.assign(new Error(code), {code});
}

// Use a fixed serialization order, even when a manifest is read back from JSONB.
function archiveManifest({version, sourceBytes, sourceSha256, parts}, objectId) {
  if (version !== 1 || !Number.isSafeInteger(sourceBytes) || sourceBytes <= PART_BYTES || sourceBytes > 128 * 1024 ** 2
    || typeof sourceSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sourceSha256) || !OBJECT_ID.test(objectId)
    || !Array.isArray(parts) || parts.length !== Math.ceil(sourceBytes / PART_BYTES)) throw invalid();
  const ordered = parts.map((part, index) => {
    if (!part || Object.keys(part).length !== 3 || part.objectId !== objectId + '_p' + index
      || typeof part.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(part.sha256)
      || part.bytes !== Math.min(PART_BYTES, sourceBytes - index * PART_BYTES)) throw invalid();
    return {objectId:part.objectId, sha256:part.sha256, bytes:part.bytes};
  });
  return Buffer.from(JSON.stringify({version, sourceSha256, sourceBytes, parts:ordered}), 'utf8');
}

function prepareSourceArchive(request, randomId) {
  const {sourceSha256, sourceBytes, storage, metadata} = request;
  const archive = metadata.sourceArchive;
  if (request.sourceType !== 'lecture' || !/\.docx$/iu.test(request.sourceFileName) || storage?.objectVersion !== 1
    || !archive || Object.keys(archive).length !== 2) throw invalid();
  const manifest = archiveManifest({version:archive.version, sourceSha256, sourceBytes, parts:archive.parts}, storage.objectId);
  const parts = archive.parts.map((part, assetIndex) => {
    const id = String(randomId()).replace(/[^A-Za-z0-9_-]/g, '') + '_p' + assetIndex;
    return {...part, assetIndex, mimeType:PART_MIME, objectVersion:1,
      storageTaskId:'task_' + id, mediaId:'question_import_media_' + id};
  });
  return {parts, manifestHash:sha(manifest), manifestBytes:manifest.length};
}

// Use the original identity from question_import_tasks, the manifest descriptor from
// import_source_objects and an authorized NAS objectStore.readVerified. No user-supplied path.
async function restoreSourceArchive(source, readVerified) {
  const {objectId, sourceSha256, sourceBytes, sha256, bytes} = source;
  if (!OBJECT_ID.test(objectId) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > 16 * 1024
    || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw invalid();
  const manifest = await readVerified({objectId, version:1, sha256, bytes});
  if (!Buffer.isBuffer(manifest) || manifest.length !== bytes || sha(manifest) !== sha256) throw invalid();
  let parsed;
  try { parsed = JSON.parse(manifest.toString('utf8')); } catch { throw invalid(); }
  if (!parsed || parsed.sourceSha256 !== sourceSha256 || parsed.sourceBytes !== sourceBytes
    || !archiveManifest(parsed, objectId).equals(manifest)) throw invalid();
  const original = Buffer.allocUnsafe(sourceBytes);
  for (const [index, part] of parsed.parts.entries()) {
    const bytes = await readVerified({...part, version:1});
    if (!Buffer.isBuffer(bytes) || bytes.length !== part.bytes || sha(bytes) !== part.sha256) throw invalid();
    bytes.copy(original, index * PART_BYTES);
  }
  if (sha(original) !== sourceSha256) throw invalid();
  return original;
}

module.exports = {prepareSourceArchive, restoreSourceArchive, MANIFEST_MIME};
