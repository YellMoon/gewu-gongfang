'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const { promisify }=require('node:util');
const { randomUUID }=require('node:crypto');
const execFile=promisify(require('node:child_process').execFile);
const { fail, check }=require('./studyLanFiles');

function parseName(file) {
  if (!/\.mp4$/i.test(file)) return null;
  const tail=file.slice(0,-4).normalize('NFKC').trim();
  const example=tail.match(/例(?:题)?[\s._:+、-]*(\d+)\s*[)】\]]?$/u);
  const plain=example || tail.match(/(\d+)\s*[)】\]]?$/u);
  if(!plain || plain[1].length>5 || !Number(plain[1])) return null;
  const number=Number(plain[1]);
  const label=(example ? '例' : '')+number;
  const groups=[...tail.slice(0,plain.index).matchAll(/第\s*(\d+)\s*组/gu)];
  if (groups.length>1 || (groups.length && !(Number(groups[0][1])>0 && Number(groups[0][1])<=500))) return null;
  return {kind:example?'example':'exercise',number,label,...(groups.length?{group:Number(groups[0][1])}:{})};
}
async function parseDocx(file,root,signal) {
  let lecture;
  try {
    const python=path.join(root,'runtime','python','python.exe');
    const script=path.join(root,'modules','question-bank','parsers','parse_study_lecture.py');
    const {stdout}=await execFile(python,['-I','-B','-X','utf8',script,file],
      {encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:8*1024**2,signal});
    lecture=JSON.parse(stdout);
    if(lecture.error || !Array.isArray(lecture.questions)) throw Error();
  } catch {check(signal);throw fail('STUDY_LAN_LECTURE_INVALID');}
  check(signal);
  if(!lecture.questions.length) throw fail('STUDY_LECTURE_NO_QUESTIONS');
  // Numbering can restart in a later chapter, separately for examples and
  // exercises. A longer second chapter also has unique numbers in group 2.
  const previous=new Map();
  for (const q of lecture.questions) {
    const last=previous.get(q.kind);
    q.group=last ? last.group+Number(q.number<=last.number) : 1;
    previous.set(q.kind,q);
  }
  return lecture;
}
function grouped(values,key) {
  const map=new Map();
  for(const value of values) {
    const k=key(value);
    if (!map.has(k)) map.set(k,[]);
    map.get(k).push(value);
  }
  return map;
}
async function readFolder(dir) {
  const entries=await fs.readdir(dir,{withFileTypes:true});
  const names=entries.filter(e=>e.isFile() && !e.name.startsWith('~$')).map(e=>e.name);
  return {dir,documents:names.filter(n=>/\.docx$/i.test(n)),videos:names.filter(n=>/\.mp4$/i.test(n))};
}
async function previewFolder(source,root,lookup,signal,parse=parseDocx) {
  // Only the old standalone picker enumerates the whole directory. The unified
  // workflow supplies names already resolved against native picker handles.
  const legacy=typeof source==='string';
  const {dir,documents,videos,videoDir=dir}=legacy ? await readFolder(source) : source;
  if(documents.length!==1 || !videos.length || videos.length>500) throw fail('STUDY_LAN_FOLDER_INVALID');
  let word=path.join(dir,documents[0]);
  const clips=new Map();
  if(!legacy) {
    const {verifyDocument,verifyClip}=require('./studyLectureBatch');
    try {
      for(const relative of videos){
        check(signal);
        const {file,stat}=await verifyClip({dir:videoDir,relative});
        clips.set(relative,{file,dir:videoDir,relative,modified:stat.mtimeMs,bytes:stat.size});
      }
      word=(await verifyDocument(dir,documents[0])).file;
    } catch {check(signal);throw fail('STUDY_LAN_FILE_CHANGED');}
  }
  check(signal);
  const lecture=await parse(word,root,signal);
  check(signal);
  const lookupKey=q=>q.kind+':'+q.number;
  const numbered=grouped(lecture.questions,lookupKey);
  const rows=[...videos].sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}))
    .map(file=>({id:randomUUID(),file,label:'—',stem:'',...parseName(path.basename(file))}));
  const pending=[], assigned=new Map();
  for (const row of rows) {
    const key=lookupKey(row);
    const qs=(numbered.get(key)||[]).filter(q=>!row.group || row.group===q.group);
    if (row.group) row.label+='（第'+row.group+'组）';
    if (!row.number) row.problem='未识别文件末尾题号';
    else if(qs.length!==1) row.problem=qs.length?'讲义中同类题号重复':'讲义中没有对应题号';
    else {
      row.stem=qs[0].stem.slice(0,240);
      const q=qs[0];
      assigned.set(q,[...(assigned.get(q)||[]),row]);
    }
  }
  for (const [q,clips] of assigned) {
    if (clips.length>1) for (const row of clips) row.problem='多个视频使用同一题号';
    else pending.push({row:clips[0],q:{stem:q.stem,options:q.options || []}});
  }
  // Only text needed for matching leaves this computer, never paths or media.
  for(let offset=0;offset<pending.length;){
    check(signal);
    let bytes=32;
    const batch=[];
    while(offset<pending.length) {
      const next=pending[offset];
      const length=Buffer.byteLength(JSON.stringify(next.q))+1;
      if(length>800000 || next.q.stem.length>32000) {
        next.row.problem='题干过长，请手动绑定';
        offset++;
        continue;
      }
      if(bytes+length>850000) break;
      bytes+=length;
      batch.push(next);offset++;
    }
    if(!batch.length) continue;
    const {matches}=await lookup(batch.map(v=>v.q));
    if(!Array.isArray(matches) || matches.length!==batch.length) throw fail('STUDY_LAN_LECTURE_INVALID');
    matches.forEach((match,i)=>{
      const row=batch[i].row;
      if (!match.questionId || !/^[a-f0-9]{64}$/.test(match.revision)) row.problem=match.problem || '未匹配到试题';
      else Object.assign(row,{questionId:match.questionId,hasVideo:match.hasVideo,review:!!match.review,revision:match.revision});
    });
  }
  for (const list of grouped(rows.filter(r=>r.questionId),r=>r.questionId).values()) {
    if(list.length>1) for(const row of list) row.problem='多个文件对应同一道试题';
  }
  const ids=new Map();
  for(const row of rows) {
    if (!row.problem && row.questionId) {
      let clip=clips.get(row.file);
      if(legacy) {
        const file=path.join(dir,row.file), stat=await fs.lstat(file);
        clip={file,modified:stat.mtimeMs,bytes:stat.size};
      }
      ids.set(row.id,{...clip,questionId:row.questionId,revision:row.revision});
    }
    delete row.revision;
    delete row.kind;
    delete row.number;
  }
  const warnings=lecture.warnings || [];
  const missing=lecture.questions.filter(q=>!assigned.has(q)).length;
  if(missing) warnings.push('讲义中另有 '+missing+' 个题号未找到视频。');
  return {view:{batchId:randomUUID(),rows,warnings},ids};
}
module.exports={previewFolder,parseName,parseDocx};
