'use strict';

function mp4Validator(length) {
  const header = Buffer.alloc(16);
  let offset = 0, headerSize = 0, skip = 0, moov = false, mdat = false;
  function invalid() { throw Object.assign(new Error('STUDY_VIDEO_MP4_REQUIRED'), {status:415,code:'STUDY_VIDEO_MP4_REQUIRED'}); }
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

module.exports = { mp4Validator };
