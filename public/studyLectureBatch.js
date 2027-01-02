'use strict';
// A folder is selected with a native dialog. The renderer gets opaque handles,
// never paths or an IPC primitive which reads an arbitrary filename.
const fs=require('node:fs/promises');
const path=require('node:path');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
const {randomUUID}=require('node:crypto');
const {sha,check,fail}=require('./studyLanFiles');
const {parseDocx}=require('./studyLanFolder');
const {sourceByteLimit}=require('../shared/questionImportParser');

const invalid=()=>fail('STUDY_LECTURE_MANIFEST_INVALID');
const digest=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
function parts(file,doc=false){
  if(typeof file!=='string' || file.length>1024 || !(doc?/\.docx$/i:/\.mp4$/i).test(file)) throw invalid();
  const names=file.split('/');
  if(names.length>16 || (doc && (names.length!==1 || file.startsWith('~$'))) ||
     names.some(s=>!s || /[\\:<>|?*"\x00-\x1f]|[. ]$/.test(s) ||
       /^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(s))) throw invalid();
  return names;
}
function validate(list){
  if(list?.version!==1 || !Array.isArray(list.lectures) || !list.lectures.length || list.lectures.length>128) throw invalid();
  const paths=new Set();
  const unique=(file,doc)=>{
    parts(file,doc);
    const id=file.normalize('NFC').toLowerCase();
    if(paths.has(id)) throw invalid();
    paths.add(id);
  };
  for(const book of list.lectures){
    if(!book || !digest(book.sha256) || typeof book.lecture!=='string' || !book.lecture.trim() ||
      book.lecture.length>240 || /[\\/\x00-\x1f]/.test(book.lecture) ||
      !Array.isArray(book.videos) || book.videos.length>500) throw invalid();
    if (book.sourceType !== undefined && (!['exam','topic'].includes(book.sourceType) || book.videos.length)) throw invalid();
    unique(book.file,true);
    const targets=new Set();
    for(const v of book.videos){
      if(!v || !digest(v.sha256) || !['exercise','example'].includes(v.kind) ||
        !Number.isInteger(v.number) || v.number<1 || v.number>99999 ||
        !Number.isInteger(v.group) || v.group<1 || v.group>500) throw invalid();
      unique(v.file,false);
      const key=[v.kind,v.group,v.number].join(':');
      if(targets.has(key)) throw invalid();
      targets.add(key);
    }
  }
  return list.lectures;
}

async function regular(dir,names) {
  let file=dir, stat=await fs.lstat(dir);
  if(!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir,await fs.realpath(dir))) throw invalid();
  for(const [i,name] of names.entries()){
    file=path.join(file,name);
    stat=await fs.lstat(file);
    if(stat.isSymbolicLink() || (i===names.length-1 ? !stat.isFile() : !stat.isDirectory())) throw invalid();
  }
  if(!stat.size || path.relative(file,await fs.realpath(file))) throw invalid();
  return {file,stat};
}
async function readList(dir,signal) {
  check(signal);
  const {file,stat}=await regular(dir,['.gewu-lecture.json']);
  if(stat.size>16*1024**2) throw invalid();
  const bytes=await fs.readFile(file);
  if(bytes.length!==stat.size) throw invalid();
  return manifestItems(dir,JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')));
}
// Directory authority always comes from the native picker, never the manifest.
function manifestItems(dir,list,videoDir=dir){
  return validate(list).map(b=>({dir,videoDir,book:b,view:{id:randomUUID(),folder:path.basename(dir),sourceFileName:b.file,
    ...(b.sourceType ? {sourceType:b.sourceType} : {}),lecture:b.lecture.trim(),videoCount:b.videos.length}}));
}
async function openBook({dir,book,videoDir=dir},root,signal,parse=parseDocx){
  check(signal);
  const {file,stat}=await regular(dir,parts(book.file,true));
  if(stat.size>sourceByteLimit('lecture',file)) throw fail('STUDY_LECTURE_TOO_LARGE');
  const bytes=await fs.readFile(file);
  if(sha(bytes)!==book.sha256) throw fail('STUDY_LAN_FILE_CHANGED');
  // Companion documents use the full desktop exam/topic parser after handoff.
  // They have no lecture positions, video rights or independent create path.
  if (book.sourceType) {
    if (!['topic','exam'].includes(book.sourceType) || book.videos.length) throw invalid();
    // A portable manifest can be hand-edited. Recheck answer numbering and
    // source role against the exact Word original before the full parser runs.
    try {
      await execFile(path.join(root,'runtime','python','python.exe'),
        ['-I','-B','-X','utf8','-c',
         'import sys;sys.path.insert(0,sys.argv[1]);from study_solution_source import validate_source;validate_source(sys.argv[2],sys.argv[3])',
         path.join(root,'scripts'),file,book.sourceType],{signal,timeout:180000,maxBuffer:256*1024,windowsHide:true});
    } catch {check(signal);throw invalid();}
    if (sha(await fs.readFile(file))!==book.sha256) throw fail('STUDY_LAN_FILE_CHANGED');
    return {ids:new Map(),view:{batchId:randomUUID(),sourceType:book.sourceType,
      sourceFileName:book.file,lecture:book.lecture.trim(),bytes:new Uint8Array(bytes),questions:[],videos:[],warnings:[]}};
  }
  const parsed=await parse(file,root,signal);
  if(!parsed.questions.length || parsed.questions.length>500) throw invalid();
  if(sha(await fs.readFile(file))!==book.sha256) throw fail('STUDY_LAN_FILE_CHANGED');
  const ids=new Map(),videos=[],warnings=[...(parsed.warnings||[])];
  for(const v of book.videos){
    check(signal);
    const hits=parsed.questions.filter(q=>q.kind===v.kind && q.number===v.number && q.group===v.group);
    if(hits.length!==1) throw invalid();
    const clip=await regular(videoDir,parts(v.file));
    const id=randomUUID();
    ids.set(id,{file:clip.file,modified:clip.stat.mtimeMs,bytes:clip.stat.size,digest:v.sha256,
      lecture:true,dir:videoDir,relative:v.file});
    videos.push({id,file:v.file,kind:v.kind,number:v.number,group:v.group,sha256:v.sha256});
  }
  check(signal);
  return {ids,view:{batchId:randomUUID(),sourceFileName:book.file,lecture:book.lecture.trim(),
    bytes:new Uint8Array(bytes),questions:parsed.questions,videos,warnings}};
}
module.exports={readList,manifestItems,openBook,validate,
  verifyClip:entry=>regular(entry.dir,parts(entry.relative)),
  verifyDocument:(dir,name)=>regular(dir,parts(name,true))};
