'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {fail,check}=require('./studyLanFiles');
const {readList}=require('./studyLectureBatch');
const {localTools}=require('./studyLocalTools');
const changed=()=>fail('STUDY_LOCAL_CHANGED');
const stop=child=>{
  if(!child.pid || child.exitCode!==null) return;
  if(process.platform==='win32'){
    execFile(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/pid',String(child.pid),'/T','/F'],
      {windowsHide:true,timeout:12000},err=>{if(err && child.exitCode===null)child.kill();});
  } else child.kill();
};

// A fixed bootstrap also works with Windows embedded Python's isolated ._pth.
// The working directory never comes from a lecture, filename or renderer.
const runner=[
  'import json,sys,runpy,pathlib',
  'sys.path.insert(0,sys.argv[1])',
  'if sys.argv[2]=="plan":',
  ' sys.argv=["study_codex.py","plan"]',
  ' runpy.run_module("study_codex",run_name="__main__")',
  'else:',
  ' import study_batch',
  ' p=json.load(sys.stdin)',
  ' print(json.dumps(study_batch.build([pathlib.Path(f["folder"]) for f in p["folders"]],p,True),ensure_ascii=False))'
].join('\n');

function runPython(root,mode,input,tools,signal){
  check(signal);
  const payload=Buffer.from(JSON.stringify(input));
  if(payload.length>16*1024**2) throw changed();
  const env={};
  for(const name of ['SystemRoot','ComSpec','Path','PATHEXT','ProgramFiles','ProgramFiles(x86)','LOCALAPPDATA','APPDATA',
    'TEMP','TMP','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH','CODEX_HOME','USERNAME','USERDOMAIN','PROCESSOR_ARCHITECTURE'])
    if(process.env[name])env[name]=process.env[name];
  if(tools.ffmpeg)env.GEWU_FFMPEG=tools.ffmpeg;
  return new Promise((resolve,reject)=>{
    const child=spawn(path.join(root,'runtime','python','python.exe'),
      ['-I','-B','-X','utf8','-c',runner,path.join(root,'scripts'),mode],
      {cwd:root,windowsHide:true,env,stdio:['pipe','pipe','pipe']});
    const buffers=[];
    let size=0,aborted=false;
    const abort=()=>{ if(!aborted){aborted=true;stop(child);} };
    const timeout=setTimeout(abort,mode==='plan'?7200000:21600000);
    signal.addEventListener('abort',abort,{once:true});
    const cleanup=()=>{clearTimeout(timeout);signal.removeEventListener('abort',abort);};
    const failure=()=>fail(signal.aborted?'STUDY_LAN_CANCELLED':mode==='plan'?'STUDY_LOCAL_PLAN_FAILED':'STUDY_LOCAL_BUILD_FAILED');
    child.once('error',()=>{cleanup();reject(failure());});
    child.stderr.resume();
    child.stdout.on('data',b=>{size+=b.length;if(size<=16*1024**2)buffers.push(b);else abort();});
    child.on('close',code=>{
      cleanup();
      if(code!==0 || aborted || signal.aborted) return reject(failure());
      try{resolve(JSON.parse(Buffer.concat(buffers).toString('utf8')));}
      catch {reject(failure());}
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(payload);
  });
}

const selected=(input,known)=>{
  if(!Array.isArray(input) || input.some(s=>!known.includes(s)) || new Set(input).size!==input.length) throw changed();
  return input;
};
const clipLabel=v=>(v.group>1?'第'+v.group+'组 · ':'')+v.label;
function describe(plan,folders){
  const books=[],visited=new Set();
  if(plan?.version!==1 || !Array.isArray(plan.folders)) throw changed();
  for(const collection of plan.folders){
    const source=folders.find(f=>f.folder===collection.folder);
    if(!source || visited.has(source.folder)) throw changed();
    visited.add(source.folder);
    const files=new Set();
    for(const book of collection.lectures){
      if(!source.documents.includes(book.file) || files.has(book.file)) throw changed();
      files.add(book.file);
      const clips=[];
      for(const v of book.videos||[]){
        if(!source.videos.includes(v.file)) throw changed();
        clips.push(v.file+' → '+clipLabel(v));
      }
      for(const v of book.sources||[]){
        if(!source.videos.includes(v.file)) throw changed();
        for(const c of v.clips) clips.push(v.file+' '+c.ranges.map(r=>r.join('–')+' 秒').join('、')+' → '+clipLabel(c));
      }
      if(clips.length>500) throw changed();
      books.push({...(book.sourceType ? {sourceType:book.sourceType} : {}),lecture:book.lecture,folder:path.basename(source.folder),sourceFileName:book.file,clips});
    }
  }
  if(books.length>512) throw changed();
  return books;
}

async function entries(dir){
  const info=await fs.lstat(dir);
  if(!info.isDirectory() || info.isSymbolicLink() || path.relative(dir,await fs.realpath(dir))) throw changed();
  const list=await fs.readdir(dir,{withFileTypes:true});
  const documents=[],videos=[];
  for(const e of list){
    if(/^(?:~\$|\.)/.test(e.name) || e.isSymbolicLink())continue;
    if(e.isFile() && /\.docx$/i.test(e.name))documents.push(e.name);
    if(e.isFile() && /\.mp4$/i.test(e.name))videos.push(e.name);
    if(e.isDirectory() && /(?:^逐题|[（(]逐题[）)])$/u.test(e.name)){
      for(const part of await fs.readdir(path.join(dir,e.name),{withFileTypes:true}))
        if(part.isFile() && !part.name.startsWith('.') && /\.mp4$/i.test(part.name)) videos.push(e.name+'/'+part.name);
    }
  }
  if(documents.length>128 || videos.length>2500) throw changed();
  return {folder:path.basename(dir),documents:documents.sort(),videos:videos.sort()};
}
function createProcessor({appRoot,choose,detect=localTools,run=runPython}){
  const locations=new Map();
  let pending;
  const ttl=8*3600000;
  const clear=()=>{pending=null;locations.clear();};
  return {
    clear,
    async folders(signal){
      const picked=await choose('localFolders');
      if(!picked?.length)return null;
      const tools=await detect(appRoot);
      const warnings=[],folders=[];
      for(const dir of new Set(picked)){
        check(signal);
        try{
          if(locations.size>=64)throw changed();
          if([...locations.values()].some(l=>!path.relative(l.dir,dir)))continue;
          const view=await entries(dir);
          if(!view.documents.length){warnings.push(view.folder+' 中没有 DOCX 讲义，已跳过。');continue;}
          const id=randomUUID();
          locations.set(id,{dir,view,expires:Date.now()+ttl});
          folders.push({id,...view});
        }catch{warnings.push(path.basename(dir)+' 无法读取或超出单批容量，已跳过。');}
      }
      return {folders,warnings,tools:{codexVersion:tools.codex?tools.codexVersion:'',loggedIn:!!tools.loggedIn,ffmpeg:!!tools.ffmpeg}};
    },
    async plan(input,signal){
      pending=null;
      if(!Array.isArray(input?.folders) || !input.folders.length || input.folders.length>64) throw changed();
      const folders=input.folders.map(f=>{
        const e=locations.get(f?.id);
        if(!e || e.expires<Date.now() || !f.documents?.length) throw changed();
        return {folder:e.dir,documents:selected(f.documents,e.view.documents),videos:selected(f.videos,e.view.videos)};
      });
      if(new Set(folders.map(f=>f.folder)).size!==folders.length)throw changed();
      const tools=await detect(appRoot);
      if(folders.some(f=>f.videos.length) && !tools.ffmpeg)throw fail('STUDY_LOCAL_FFMPEG_MISSING');
      const {plan,review,proofreading}=await run(appRoot,'plan',{folders,proofread:input.proofread===true,codex:tools.loggedIn?tools.codex:null},tools,signal);
      check(signal);
      const books=describe(plan,folders),id=randomUUID();
      pending={id,plan,tools,expires:Date.now()+ttl};
      return {id,books,proofreading,review:Array.isArray(review)?review.filter(r=>typeof r==='string').slice(0,500):[]};
    },
    async apply(input,signal){
      const job=pending;
      if(!job || job.id!==input?.id || job.expires<Date.now())throw changed();
      const list=job.plan.folders.flatMap(f=>f.lectures);
      if(!list.length || !Array.isArray(input.titles) || input.titles.length!==list.length)throw changed();
      list.forEach((book,i)=>{
        const title=input.titles[i];
        if(typeof title!=='string' || !title.trim() || title.length>240 || /[\\/\p{Cc}\p{Cs}\u2028\u2029]/u.test(title))throw changed();
        book.lecture=title.trim();
      });
      const result=await run(appRoot,'apply',job.plan,job.tools,signal);
      check(signal);
      if(!result?.ok || !result.applied) throw fail('STUDY_LOCAL_BUILD_FAILED');
      const items=[];
      for(const group of job.plan.folders){
        const loaded=await readList(group.folder,signal);
        const built=result.folders.find(f=>f.folder===group.folder);
        if(!built || loaded.length!==group.lectures.length) throw changed();
        for(const [i,item] of loaded.entries()){
          const expected=group.lectures[i], target=built.targets[i];
          if(item.book.sourceType!==expected.sourceType || item.book.file!==expected.file || item.book.sha256!==expected.sha256 || item.book.lecture!==expected.lecture ||
            target.file!==expected.file || JSON.stringify(target.videos)!==JSON.stringify(item.book.videos.map(v=>v.file))) throw changed();
          items.push(item);
        }
      }
      clear();
      return items;
    }
  };
}
module.exports={createProcessor,runPython};
