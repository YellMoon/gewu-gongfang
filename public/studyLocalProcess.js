'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {fail,check}=require('./studyLanFiles');
const {readList,manifestItems}=require('./studyLectureBatch');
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
  ' print(json.dumps(study_batch.build([pathlib.Path(f["folder"]) for f in p["folders"]],p,True,desktop=True),ensure_ascii=False))'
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
  if(!Array.isArray(input) || input.length>known.length)throw changed();
  const allowed=new Set(known);
  for(const file of input)if(!allowed.delete(file))throw changed();
  return [...input];
};
const clipLabel=v=>(v.group>1?'第'+v.group+'组 · ':'')+v.label;
function describe(plan,folders,labels){
  const books=[],visited=new Set();
  if(plan?.version!==1 || !Array.isArray(plan.folders)) throw changed();
  for(const collection of plan.folders){
    const source=folders.find(f=>f.folder===collection.folder);
    if(!source || visited.has(source.folder) || source.videoFolder!==collection.videoFolder) throw changed();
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
      books.push({...(book.sourceType ? {sourceType:book.sourceType} : {}),lecture:book.lecture,folder:labels.get(source.folder),sourceFileName:book.file,clips});
    }
  }
  if(books.length>512) throw changed();
  return books;
}

// Discovery may cover a much larger tree than a single 64-folder import.
// Only keep file names and opaque IDs. Do not retain partial results on cancel.
const locationKey=dir=>process.platform==='win32'?dir.toLowerCase():dir;
const clipsDir=/(?:^逐题|[（(]逐题[）)])$/u;
const excludedDir=/^(?:__pycache__|node_modules|\$RECYCLE\.BIN|System Volume Information)$/i;
const hidden=/^(?:~\$|\.)/;
async function scanFolders(picked,recursive,locations,signal,kind) {
  const folders=[],warnings=[],added=[],known=new Map(),labels=new Set();
  let totalFiles=0,traversed=0,entries=0,pdfs=0,legacy=0,ignored=0,repeated=0,omitted=0;
  let newLocations=0;
  for(const [id,{dir,view}] of locations){
    known.set(locationKey(dir),{id,view});
    labels.add(view.folder.split('/')[0]);
    totalFiles+=view.documents.length+view.videos.length;
  }
  const warn=message=>{if(warnings.length<100)warnings.push(message);else omitted++;};
  const seen=new Set(),queue=[];
  const enqueue=(dir,label)=>{
    const key=locationKey(dir);
    if(seen.has(key))return;
    if(queue.length>=10000) throw fail('STUDY_LOCAL_SCAN_FULL');
    seen.add(key);
    queue.push({dir,label});
  };
  for(const dir of new Set(picked)){
    const prior=known.get(locationKey(dir));
    if(prior){enqueue(dir,prior.view.folder);continue;}
    const name=path.basename(dir)||'根目录';
    let label=name;
    for(let n=2;labels.has(label);n++)label=name+'（'+n+'）';
    labels.add(label);
    enqueue(dir,label);
  }
  async function* read(dir) {
    check(signal);
    const stat=await fs.lstat(dir);
    if(!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir,await fs.realpath(dir)))throw changed();
    if(++traversed>10000)throw fail('STUDY_LOCAL_SCAN_FULL');
    for await(const e of await fs.opendir(dir)){
      check(signal);
      if(++entries>200000)throw fail('STUDY_LOCAL_SCAN_FULL');
      if(e.isSymbolicLink() || hidden.test(e.name) || (e.isDirectory() && excludedDir.test(e.name))){
        if(e.isDirectory() || e.isSymbolicLink())ignored++;
        continue;
      }
      yield e;
    }
  }
  function handleError(error,label){
    check(signal);
    if(error.code==='STUDY_LOCAL_SCAN_FULL') throw error;
    warn(label+' 无法读取或为链接，已跳过。');
  }
  for(const {dir,label} of queue){
    const documents=[],videos=[],nested=[],clips=[];
    // Legacy scans append new folders. An explicit role can reselect an
    // authorized directory, including after removing it from the view.
    const existing=known.get(locationKey(dir));
    if(existing && !kind)repeated++;
    try{
      for await(const e of read(dir)){
        if(e.isDirectory()){
          if(clipsDir.test(e.name))clips.push(e.name);
          else if(recursive)nested.push(e.name);
        } else if((kind || !existing) && e.isFile()){
          if(/\.docx$/i.test(e.name))documents.push(e.name);
          else if(/\.mp4$/i.test(e.name))videos.push(e.name);
          else if(/\.pdf$/i.test(e.name))pdfs++;
          else if(/\.doc$/i.test(e.name))legacy++;
        }
      }
    }catch(error){handleError(error,label);continue;}
    for(const name of nested.sort()){
      const child=label+'/'+name;
      if(child.length>1024){warn(label+' 下有路径过长的子文件夹，已跳过。');continue;}
      enqueue(path.join(dir,name),child);
    }
    if(existing && !kind)continue;
    for(const name of clips){
      try{
        for await(const part of read(path.join(dir,name))){
          if(part.isFile() && /\.mp4$/i.test(part.name))videos.push(name+'/'+part.name);
        }
      }catch(error){handleError(error,label+'/'+name);}
    }
    const eligible=kind==='video'?videos.length:kind==='mixed'?documents.length+videos.length:documents.length;
    if(!eligible){
      if(!kind && videos.length)warn(label+' 中没有 DOCX，已跳过 '+videos.length+' 个视频。');
      continue;
    }
    if(documents.length>128 || videos.length>2500){
      warn(label+' 超过单目录上限（128 份 DOCX、2500 个视频），已跳过，请拆分目录。');
      continue;
    }
    if(existing)totalFiles-=existing.view.documents.length+existing.view.videos.length;
    else newLocations++;
    totalFiles+=documents.length+videos.length;
    if(totalFiles>30000 || locations.size+newLocations>2048)throw fail('STUDY_LOCAL_SCAN_FULL');
    const id=existing?.id||randomUUID(),view={folder:existing?.view.folder||label,documents:documents.sort(),videos:videos.sort()};
    folders.push({id,folder:view.folder,documents:[...view.documents],videos:[...view.videos]});
    added.push([id,{dir,view}]);
  }
  check(signal);
  const formats=kind==='video'?'MP4':kind==='mixed'?'DOCX 或 MP4':'DOCX';
  if(!folders.length)warnings.unshift(repeated?'没有新的资料文件夹。':'未找到可选的 '+formats+' 文件。');
  if(omitted)warnings.push('另有 '+omitted+' 条目录提示未列出，请缩小范围检查。');
  if(pdfs)warnings.push('已忽略 '+pdfs+' 份 PDF，只读取 Word 文档和 MP4 视频。');
  if(legacy)warnings.push('跳过 '+legacy+' 份旧版 DOC，请另存为 DOCX 后重试。');
  if(ignored)warnings.push('已跳过 '+ignored+' 个链接、隐藏或系统目录。');
  if(repeated)warnings.push(repeated+' 个目录已添加，无需重复选择。');
  return {folders,warnings,added};
}
// Only project the physics knowledge, model and method trees, even for untrusted IPC.
// A missing or oversized local projection must not block ordinary import.
function taxonomySnapshot(value){
  const systems=value?.taxonomy_systems,nodes=value?.taxonomy_nodes;
  if(!Array.isArray(systems) || !systems.length || systems.length>3 || !Array.isArray(nodes) || nodes.length>20000)return {};
  const valid=text=>typeof text==='string' && text.length<=512 && !!text.trim();
  const ids=new Set(),names=new Set();
  const safe={taxonomy_systems:[],taxonomy_nodes:[]};
  for(const system of systems){
    if(!valid(system?.id) || system.subject!=='物理' || !['知识点','模型','解题方法'].includes(system.name) ||
      ids.has(system.id) || names.has(system.name))return {};
    ids.add(system.id);names.add(system.name);
    safe.taxonomy_systems.push({id:system.id,name:system.name,subject:system.subject});
  }
  for(const node of nodes){
    if(!valid(node?.id) || !valid(node.name) || !ids.has(node.system_id) ||
      (node.parent_id!=null && !valid(node.parent_id)))return {};
    safe.taxonomy_nodes.push({id:node.id,system_id:node.system_id,parent_id:node.parent_id??null,name:node.name});
  }
  return Buffer.byteLength(JSON.stringify(safe))<=2*1024**2?safe:{};
}
// A folder copied from another computer can have verified matches but no
// local writer state. Never rewrite it or implicitly add unselected files.
// These rows still require confirmation and openBook's content checks.
async function preparedSelection(folders, labels, needsEncoder, signal){
  if(folders.some(f=>f.videoFolder || !f.videos.length))return null;
  const items=[];
  try {
    for(const source of folders){
      check(signal);
      const state=await fs.lstat(path.join(source.folder,'.gewu-lecture-state')).catch(e=>{
        if(e.code!=='ENOENT')throw e;
        return null;
      });
      if(!needsEncoder && state)return null; // Managed batches keep the normal analysis path.
      const list=await readList(source.folder,signal);
      const remaining=new Set(source.videos);
      for(const file of source.documents){
        const item=list.find(entry=>entry.book.file===file);
        if(!item)return null;
        item.book.videos=item.book.videos.filter(clip=>remaining.delete(clip.file));
        item.view.videoCount=item.book.videos.length;
        item.view.folder=labels.get(source.folder);
        items.push(item);
      }
      if(remaining.size)return null;
    }
  } catch(e){check(signal);return null;}
  return items;
}
async function checkRoots(groups,signal){
  for(const dir of new Set(groups.flatMap(f=>[f.folder,f.videoFolder]).filter(Boolean))){
    check(signal);
    const stat=await fs.lstat(dir).catch(()=>null);
    if(!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(dir,await fs.realpath(dir)))throw changed();
  }
  check(signal);
}
function matchesVideos(book,videos){
  const direct=book.videos||[];
  const cuts=(book.sources||[]).flatMap(s=>s.clips);
  if(videos.length!==direct.length+cuts.length)return false;
  // The builder emits direct clips first, then cuts under the selected book.
  const child=path.parse(book.file).name+'（逐题）/';
  return videos.every((video,i)=>{
    const original=direct[i],expected=original||cuts[i-direct.length];
    const label=(video.kind==='example'?'例':'T')+video.number;
    const intended=/^[0-9]/.test(expected.label)?'T'+expected.label:expected.label;
    if(intended!==label || (expected.group!==undefined && expected.group!==video.group))return false;
    if(original)return video.file===original.file && video.sha256===original.sha256;
    return video.file.startsWith(child) && video.file.lastIndexOf('/')===child.length-1 &&
      video.file.endsWith('-第'+video.group+'组-'+label+'.mp4');
  });
}
function createProcessor({appRoot,choose,detect=localTools,run=runPython}){
  const locations=new Map();
  let pending;
  const ttl=8*3600000;
  const clear=()=>{pending=null;locations.clear();};
  // Both review and automatic processing use only the original picker handles.
  const resolveSelection=f=>{
    const e=locations.get(f?.id);
    const media=f?.videoId===undefined?e:locations.get(f.videoId);
    if(!e || !media || e.expires<Date.now() || media.expires<Date.now() || !f.documents?.length) throw changed();
    const documents=selected(f.documents,e.view.documents);
    return {dir:e.dir,label:e.view.folder,documents,videoDir:media.dir,videos:selected(f.videos,media.view.videos)};
  };
  return {
    clear,resolveSelection,
    async review(input,signal,parse){
      const {dir,documents,videos,videoDir}=resolveSelection(input);
      if(documents.length!==1)throw changed();
      await checkRoots([{folder:dir,videoFolder:videos.length?videoDir:undefined}],signal);
      return require('./studyLectureFolder').openLecture(dir,appRoot,signal,parse,undefined,
        {document:documents[0],videos:new Set(videos),videoDir});
    },
    async folders(signal,options={}){
      if(options?.recursive!==undefined && typeof options.recursive!=='boolean')throw changed();
      const kind=options?.kind;
      if(kind!==undefined && !['mixed','word','video'].includes(kind))throw changed();
      const picked=await choose('localFolders');
      if(!picked?.length)return null;
      check(signal);
      for(const [id,entry] of locations)if(entry.expires<Date.now())locations.delete(id);
      const {folders,warnings,added}=await scanFolders(picked,options?.recursive!==false,locations,signal,kind);
      const tools=await detect(appRoot,{skipFFmpeg:kind==='word' || !folders.some(f=>f.videos.length)});
      check(signal);
      if(added.length)pending=null;
      const expires=Date.now()+ttl;
      for(const [id,record] of added)locations.set(id,{...record,expires});
      return {folders,warnings,tools:{codexVersion:tools.codex?tools.codexVersion:'',loggedIn:!!tools.loggedIn,ffmpeg:!!tools.ffmpeg}};
    },
    async plan(input,signal){
      pending=null;
      if(!Array.isArray(input?.folders) || !input.folders.length || input.folders.length>64) throw changed();
      const labels=new Map();
      const folders=input.folders.map(f=>{
        const {dir,label,documents,videos,videoDir}=resolveSelection(f);
        labels.set(dir,label);
        const protectedDocuments=selected(f.protectedDocuments??[],documents);
        return {folder:dir,documents,videos,
          ...(videos.length && dir!==videoDir?{videoFolder:videoDir}:{}),
          ...(protectedDocuments.length?{protectedDocuments}:{})};
      });
      if(new Set(folders.map(f=>f.folder)).size!==folders.length)throw changed();
      const assigned=new Set();
      for(const f of folders)for(const name of f.videos){
        const file=locationKey(path.join(f.videoFolder||f.folder,name));
        if(assigned.has(file))throw changed();
        assigned.add(file);
      }
      if(folders.reduce((sum,f)=>sum+f.documents.length,0)>512)throw fail('STUDY_LECTURE_BATCH_FULL');
      await checkRoots(folders,signal);
      const hasVideos=folders.some(f=>f.videos.length);
      const tools=await detect(appRoot,{skipFFmpeg:!hasVideos});
      const needsEncoder=hasVideos && !tools.ffmpeg;
      const prepared=await preparedSelection(folders,labels,needsEncoder,signal);
      if(prepared){
        const id=randomUUID();
        pending={id,prepared,expires:Date.now()+ttl};
        const books=prepared.map(({view,book})=>({...view,clips:book.videos.map(v=>{
          const label=(v.kind==='example'?'例':'练习')+v.number;
          return v.file+' → '+clipLabel({group:v.group,label});
        })}));
        return {id,books,confirm:true,review:['已找到与所选文件对应的匹配记录。请确认讲义归属和视频后入库。']};
      }
      if(needsEncoder)throw fail('STUDY_LOCAL_FFMPEG_MISSING');
      const taxonomy=taxonomySnapshot(input.taxonomy);
      const {plan,review,proofreading,taxonomyNotes,tagNotes}=await run(appRoot,'plan',
        {folders,proofread:input.proofread===true,codex:tools.loggedIn?tools.codex:null,taxonomy},tools,signal);
      check(signal);
      const books=describe(plan,folders,labels),id=randomUUID();
      pending={id,plan,labels,tools,expires:Date.now()+ttl};
      const notes=Array.isArray(review)?review.filter(r=>typeof r==='string'):[];
      if(notes.length>500)notes.splice(500,notes.length-500,'另有 '+(notes.length-500)+' 条提示未列出，请分批核对。');
      const lines=values=>Array.isArray(values)?values.filter(line=>typeof line==='string' && line.trim()):[];
      return {id,books,proofreading,review:notes,taxonomyNotes:lines(taxonomyNotes),tagNotes:lines(tagNotes)};
    },
    async apply(input,signal){
      const job=pending;
      if(!job || job.id!==input?.id || job.expires<Date.now())throw changed();
      const list=job.prepared ? job.prepared.map(item=>item.book) : job.plan.folders.flatMap(f=>f.lectures);
      if(!list.length || !Array.isArray(input.titles) || input.titles.length!==list.length)throw changed();
      list.forEach((book,i)=>{
        const title=input.titles[i];
        if(typeof title!=='string' || !title.trim() || title.length>240 || /[\\/\p{Cc}\p{Cs}\u2028\u2029]/u.test(title))throw changed();
        book.lecture=title.trim();
      });
      if(job.prepared){
        check(signal);
        for(const item of job.prepared)item.view.lecture=item.book.lecture;
        clear();
        return job.prepared;
      }
      await checkRoots(job.plan.folders,signal);
      const result=await run(appRoot,'apply',job.plan,job.tools,signal);
      check(signal);
      if(!result?.ok || !result.applied) throw fail('STUDY_LOCAL_BUILD_FAILED');
      const items=[];
      for(const group of job.plan.folders){
        const built=result.folders?.find(f=>f.folder===group.folder);
        if(!built || built.videoFolder!==group.videoFolder || !Array.isArray(built.targets))throw changed();
        // A Word-only or cross-folder plan must not inherit a disk manifest
        // from an unrelated run, including if the subprocess omits its result.
        const transient=!!group.videoFolder || !group.lectures.some(b=>b.videos?.length || b.sources?.length);
        const loaded=transient?manifestItems(group.folder,built.manifest,group.videoFolder):await readList(group.folder,signal);
        if(loaded.length!==group.lectures.length || built.targets.length!==loaded.length) throw changed();
        for(const [i,item] of loaded.entries()){
          const expected=group.lectures[i], target=built.targets[i];
          if(!target || !matchesVideos(expected,item.book.videos) || item.book.sourceType!==expected.sourceType || item.book.file!==expected.file || item.book.sha256!==expected.sha256 || item.book.lecture!==expected.lecture ||
            target.file!==expected.file || JSON.stringify(target.videos)!==JSON.stringify(item.book.videos.map(v=>v.file))) throw changed();
          item.view.folder=job.labels.get(group.folder);
          items.push(item);
        }
      }
      clear();
      return items;
    }
  };
}
module.exports={createProcessor,runPython};
