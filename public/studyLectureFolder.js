'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {sha, check, fail} = require('./studyLanFiles');
const {parseDocx, parseName} = require('./studyLanFolder');

// Only files under the folder picked by the owner receive opaque handles.
// When clips are present, never infer a topic from the final digits of a source recording.
async function openLecture(dir, root, signal, parse = parseDocx) {
  const invalid = () => fail('STUDY_LAN_FOLDER_INVALID');
  const entries = await fs.readdir(dir, {withFileTypes:true});
  const docs = entries.filter(e => e.isFile() && !e.name.startsWith('~$') && /\.docx$/i.test(e.name));
  if (docs.length !== 1) throw invalid();
  const doc = path.join(dir, docs[0].name);
  const stat = await fs.lstat(doc);
  if (!stat.isFile() || stat.size > 64*1024**2 || !stat.size) throw invalid();
  const bytes = await fs.readFile(doc);
  check(signal);
  const lecture = await parse(doc, root, signal);
  check(signal);
  if (lecture.questions.length > 500) throw invalid();
  if (sha(bytes) !== sha(await fs.readFile(doc))) throw fail('STUDY_LAN_FILE_CHANGED');
  const sub = entries.filter(e => e.isDirectory() && /(?:^逐题|[（(]逐题[）)])$/u.test(e.name));
  if (sub.length > 1) throw invalid();
  const base = sub.length ? path.join(dir,sub[0].name) : dir;
  const list = sub.length ? await fs.readdir(base,{withFileTypes:true}) : entries;
  const managed = list.some(e => e.name === '.gewu-video' && e.isDirectory());
  const files = list.filter(e => e.isFile() && /\.mp4$/i.test(e.name));
  if (files.length > 500) throw invalid();
  const ids = new Map(), videos = [], warnings = [...(lecture.warnings || [])];
  if (sub.length) warnings.push('只匹配「'+sub[0].name+'」中的成片。');
  for (const {name} of files) {
    check(signal);
    const key = parseName(name);
    let digest;
    if (managed) {
      const receipt = path.join(base,'.gewu-video',sha(Buffer.from(name))+'.json');
      try {
        const info = await fs.lstat(receipt);
        if (!info.isFile() || info.size > 4096) throw invalid();
        digest = JSON.parse(await fs.readFile(receipt,'utf8')).sha256;
        if (!/^[a-f0-9]{64}$/.test(digest)) throw invalid();
      } catch {
        warnings.push('未找到有效的剪辑记录，已跳过「'+name+'」。');
        continue;
      }
    }
    if (!key || /(?:T|第|例(?:题)?)?\d+\s*(?:-|~|至|—)\s*(?:T|第|例(?:题)?)\d+$/iu.test(name.slice(0,-4))) {
      warnings.push('未识别为单题视频，已跳过「'+name+'」。');
      continue;
    }
    const file = path.join(base,name);
    const info = await fs.lstat(file);
    if (!info.isFile() || !info.size) throw invalid();
    const id = randomUUID();
    ids.set(id,{file,modified:info.mtimeMs,bytes:info.size,digest,lecture:true});
    videos.push({id,file:name,...key});
  }
  return {ids,view:{batchId:randomUUID(),sourceFileName:docs[0].name,bytes:new Uint8Array(bytes),
    questions:lecture.questions,videos,warnings}};
}

module.exports={openLecture};
