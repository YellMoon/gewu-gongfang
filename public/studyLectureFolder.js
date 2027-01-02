'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {sha, check, fail} = require('./studyLanFiles');
const {parseDocx, parseName} = require('./studyLanFolder');
const {sourceByteLimit} = require('../shared/questionImportParser');

const docStem = doc => doc.name.slice(0,-5).normalize('NFC').toLowerCase();
const splitSuffix = /(?:（逐题）|\(逐题\))$/u;
const separator = /^[\s._＋+、，,：:－—–-]/u;

async function chooseDocument(dir, docs, signal, pick) {
  if (docs.length === 1) return docs[0];
  if (!docs.length || typeof pick !== 'function') throw fail('STUDY_LAN_FOLDER_INVALID');
  const selected = await pick('lectureDocument',dir);
  check(signal);
  if (!selected) return null;
  const doc = typeof selected === 'string' && path.isAbsolute(selected)
    && docs.find(d => !path.relative(path.join(dir,d.name),selected));
  if (!doc) throw fail('STUDY_LAN_FOLDER_INVALID');
  return doc;
}

// Multiple books can each contain "例1". A shared number or a partial
// document name cannot identify an owner, even if the question exists.
function ownedClips(files, docs, doc, dedicated) {
  const stems = docs.map(docStem);
  const selected = docStem(doc);
  if (stems.filter(stem => stem === selected).length !== 1) return [];
  const matches = [];
  for (const {name} of files) {
    const title = name.slice(0,-4).normalize('NFC').toLowerCase();
    if (stems.includes(title)) continue;
    const owners = stems.filter(stem => title.startsWith(stem) && separator.test(title.slice(stem.length)));
    if (!owners.length && dedicated) matches.push({name});
    if (owners.length === 1 && owners[0] === selected) {
      // A title like "专题1-例2" contains a separator, not the range "1-例2".
      matches.push({name,matchName:title.slice(selected.length+1)+'.mp4'});
    }
  }
  return matches;
}

// Only files under the folder picked by the owner receive opaque handles.
// When clips are present, never infer a topic from the final digits of a source recording.
async function openLecture(dir, root, signal, parse = parseDocx, pick, selection) {
  const invalid = () => fail('STUDY_LAN_FOLDER_INVALID');
  const entries = await fs.readdir(dir, {withFileTypes:true});
  const docs = entries.filter(e => e.isFile() && !e.name.startsWith('~$') && /\.docx$/i.test(e.name));
  check(signal);
  const selected = selection ? docs.find(d => d.name === selection.document) : await chooseDocument(dir,docs,signal,pick);
  if (selection && !selected) throw fail('STUDY_LOCAL_CHANGED');
  if (!selected) return null;
  const {verifyDocument,verifyClip} = require('./studyLectureBatch');
  const {file:doc,stat} = await verifyDocument(dir,selected.name).catch(() => { throw invalid(); });
  if (stat.size > sourceByteLimit('lecture', doc)) throw fail('STUDY_LECTURE_TOO_LARGE');
  const bytes = await fs.readFile(doc);
  check(signal);
  const lecture = await parse(doc, root, signal);
  check(signal);
  if (!lecture.questions.length) throw fail('STUDY_LECTURE_NO_QUESTIONS');
  if (lecture.questions.length > 500) throw invalid();
  if (sha(bytes) !== sha(await fs.readFile(doc))) throw fail('STUDY_LAN_FILE_CHANGED');
  const ids = new Map(), videos = [], warnings = [...(lecture.warnings || [])];
  const result = {ids,view:{batchId:randomUUID(),sourceFileName:selected.name,bytes:new Uint8Array(bytes),
    questions:lecture.questions,videos,warnings}};
  if (selection && !selection.videos.size) return result;
  const videoDir = selection?.videoDir || dir;
  // A selected file or an intermediate directory could have been replaced
  // with a link while the user was reviewing the list.
  if (selection) {
    for (const relative of selection.videos) {
      check(signal);
      await verifyClip({dir:videoDir,relative}).catch(() => { throw fail('STUDY_LOCAL_CHANGED'); });
    }
  }
  const videoEntries = videoDir === dir ? entries : await fs.readdir(videoDir,{withFileTypes:true});
  const multi = docs.length > 1;
  const selectedDirs = selection && new Set([...selection.videos].map(file => file.split('/').slice(0,-1).join('/')));
  const sub = videoEntries.filter(e => e.isDirectory() && (!selectedDirs || selectedDirs.has(e.name)) && (multi
    ? splitSuffix.test(e.name) && e.name.replace(splitSuffix,'').normalize('NFC').toLowerCase() === docStem(selected)
    : /(?:^逐题|[（(]逐题[）)])$/u.test(e.name)));
  if (!multi && sub.length > 1) throw invalid();
  if (multi) warnings.push('已选择「'+selected.name+'」。多份讲义共用文件夹时，只匹配同名「（逐题）」目录或以完整讲义名加分隔符开头的视频。');
  const dedicated = sub.length === 1;
  if (dedicated) warnings.push('只匹配「'+sub[0].name+'」中的成片。');
  if (sub.length > 1) warnings.push('发现多个同名逐题目录，无法确定视频归属。本次只导入讲义。');
  const base = dedicated ? path.join(videoDir,sub[0].name) : videoDir;
  if (dedicated && !(await fs.lstat(base)).isDirectory()) throw invalid();
  const list = dedicated ? await fs.readdir(base,{withFileTypes:true}) : sub.length ? [] : videoEntries;
  const managed = list.some(e => e.name === '.gewu-video' && e.isDirectory());
  const candidates = list.filter(e => e.isFile() && /\.mp4$/i.test(e.name) &&
    (!selection || selection.videos.has(dedicated ? sub[0].name+'/'+e.name : e.name)));
  const files = multi ? ownedClips(candidates,docs,selected,dedicated) : candidates;
  const skipped = candidates.length - files.length;
  if (skipped) warnings.push('已跳过 '+skipped+' 个属于其他讲义或归属不明确的视频。');
  if (files.length > 500) throw invalid();
  for (const {name,matchName:ownedName} of files) {
    check(signal);
    const title=name.slice(0,-4).normalize('NFC').toLowerCase(), stem=docStem(selected);
    // A recording named exactly like a numbered lecture is not its final exercise.
    const suffix=title.startsWith(stem) ? title.slice(stem.length) : '';
    const matchName=ownedName || (separator.test(suffix) ? suffix.slice(1)+'.mp4' : name);
    const key = title===stem ? null : parseName(matchName);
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
    if (!key || /(?:T|第|例(?:题)?)?\d+\s*(?:-|~|至|—)\s*(?:T|第|例(?:题)?)\d+$/iu.test(matchName.slice(0,-4))) {
      warnings.push('未识别为单题视频，已跳过「'+name+'」。');
      continue;
    }
    const file = path.join(base,name);
    const info = await fs.lstat(file);
    if (!info.isFile() || !info.size) throw invalid();
    const id = randomUUID();
    ids.set(id,{file,modified:info.mtimeMs,bytes:info.size,digest,lecture:true,dir:videoDir,
      relative:dedicated ? sub[0].name+'/'+name : name});
    videos.push({id,file:name,...key});
  }
  return result;
}

module.exports={openLecture};
