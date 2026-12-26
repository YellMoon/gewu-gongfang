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
  return {kind:example?'example':'exercise',number,label};
}
async function parseDocx(file,root,signal) {
  try {
    const python=path.join(root,'runtime','python','python.exe');
    const script=path.join(root,'modules','question-bank','parsers','parse_study_lecture.py');
    const {stdout}=await execFile(python,['-I','-B','-X','utf8',script,file],
      {encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:8*1024**2,signal});
    const lecture=JSON.parse(stdout);
    if(!Array.isArray(lecture.questions) || !lecture.questions.length) throw Error();
    return lecture;
  } catch {check(signal);throw fail('STUDY_LAN_LECTURE_INVALID');}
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
async function previewFolder(dir,root,lookup,signal,parse=parseDocx) {
  const entries=await fs.readdir(dir,{withFileTypes:true});
  const names=entries.filter(e=>e.isFile() && !e.name.startsWith('~$')).map(e=>e.name);
  const docs=names.filter(n=>/\.docx$/i.test(n));
  const videos=names.filter(n=>/\.mp4$/i.test(n)).sort((a,b)=>a.localeCompare(b,'zh-CN',{numeric:true}));
  if(docs.length!==1 || !videos.length || videos.length>500) throw fail('STUDY_LAN_FOLDER_INVALID');
  const lecture=await parse(path.join(dir,docs[0]),root,signal);
  check(signal);
  const lookupKey=q=>q.kind+':'+q.number;
  const numbered=grouped(lecture.questions,lookupKey);
  const rows=videos.map(file=>({id:randomUUID(),file,label:'—',stem:'',...parseName(file)}));
  const files=grouped(rows,lookupKey), pending=[];
  for (const row of rows) {
    const key=lookupKey(row);
    const qs=numbered.get(key) || [];
    if (!row.number) row.problem='未识别文件末尾题号';
    else if(files.get(key).length>1) row.problem='多个视频使用同一题号';
    else if(qs.length!==1) row.problem=qs.length?'讲义中同类题号重复':'讲义中没有对应题号';
    else {
      row.stem=qs[0].stem.slice(0,240);
      pending.push({row,q:{stem:qs[0].stem,options:qs[0].options || []}});
    }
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
      const file=path.join(dir,row.file), stat=await fs.lstat(file);
      ids.set(row.id,{file,questionId:row.questionId,revision:row.revision,modified:stat.mtimeMs,bytes:stat.size});
    }
    delete row.revision;
    delete row.kind;
    delete row.number;
  }
  const warnings=lecture.warnings || [];
  const missing=[...numbered.keys()].filter(k=>!files.has(k)).length;
  if(missing) warnings.push('讲义中另有 '+missing+' 个题号未找到视频。');
  return {view:{batchId:randomUUID(),rows,warnings},ids};
}
module.exports={previewFolder,parseName,parseDocx};
