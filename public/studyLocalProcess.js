'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {fail,check,sha}=require('./studyLanFiles');
const {readList,manifestItems,verifyClip,verifyDocument}=require('./studyLectureBatch');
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
  'elif sys.argv[2]=="word":',
  ' import study_codex',
  ' print(json.dumps(study_codex.recover_word(json.load(sys.stdin)),ensure_ascii=False))',
  'elif sys.argv[2]=="cut":',
  ' import study_codex',
  ' print(json.dumps(study_codex.cut_matches(json.load(sys.stdin)),ensure_ascii=False))',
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
    const timeout=setTimeout(abort,mode==='plan'||mode==='word'?7200000:21600000);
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
function describe(plan,folders,labels,auto=false){
  const books=[],visited=new Set();
  if(plan?.version!==1 || !Array.isArray(plan.folders)) throw changed();
  for(const collection of plan.folders){
    const source=folders.find(f=>f.folder===collection.folder);
    if(!source || visited.has(source.folder) || source.videoFolder!==collection.videoFolder) throw changed();
    if(collection.auto!==(auto?true:undefined))throw changed();
    visited.add(source.folder);
    const permits=v=>auto?folders.some(f=>f.folder===v.videoFolder && f.videos.includes(v.file)):
      v.videoFolder===undefined && source.videos.includes(v.file);
    const files=new Set();
    for(const book of collection.lectures){
      if(!source.documents.includes(book.file) || files.has(book.file)) throw changed();
      files.add(book.file);
      const clips=[];
      for(const v of book.videos||[]){
        if(!permits(v)) throw changed();
        clips.push(v.file+' → '+clipLabel(v));
      }
      for(const v of book.sources||[]){
        if(!permits(v)) throw changed();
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
  const auto=kind==='folders'||kind==='files';
  // A file selection authorizes exactly the chosen files. Never enumerate siblings.
  const fileLists=kind==='files'?new Map():null;
  if(fileLists){
    if(picked.length>30000)throw fail('STUDY_LOCAL_SCAN_FULL');
    for(const file of picked){
      check(signal);
      if(typeof file!=='string' || !path.isAbsolute(file))throw changed();
      const dir=path.dirname(file),name=path.basename(file),key=locationKey(dir);
      if(!fileLists.has(key))fileLists.set(key,{dir,files:new Map()});
      fileLists.get(key).files.set(locationKey(name),name);
    }
    picked=Array.from(fileLists.values(),v=>v.dir);
  }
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
  const enqueue=(dir,label,relativeParts)=>{
    const key=locationKey(dir);
    if(seen.has(key))return;
    if(queue.length>=10000) throw fail('STUDY_LOCAL_SCAN_FULL');
    seen.add(key);
    queue.push({dir,label,relativeParts});
  };
  for(const dir of new Set(picked)){
    const prior=known.get(locationKey(dir));
    const name=path.basename(dir)||'根目录';
    if(prior){enqueue(dir,prior.view.folder,prior.view.relativeParts||[name]);continue;}
    let label=name;
    for(let n=2;labels.has(label);n++)label=name+'（'+n+'）';
    labels.add(label);
    enqueue(dir,label,[name]);
  }
  async function* read(dir) {
    check(signal);
    const stat=await fs.lstat(dir);
    if(!stat.isDirectory() || stat.isSymbolicLink() || path.relative(dir,await fs.realpath(dir)))throw changed();
    if(++traversed>10000)throw fail('STUDY_LOCAL_SCAN_FULL');
    if(fileLists){
      for(const name of fileLists.get(locationKey(dir)).files.values()){
        check(signal);
        if(hidden.test(name) || !/\.(?:docx|mp4)$/i.test(name))continue;
        const file=path.join(dir,name),info=await fs.lstat(file).catch(()=>null);
        if(!info?.isFile() || info.isSymbolicLink() || path.relative(file,await fs.realpath(file).catch(()=>dir))){
          warn(name+' 无法读取或为链接，已跳过。');
          continue;
        }
        yield {name,isFile:()=>true,isDirectory:()=>false};
      }
      return;
    }
    const generated=auto && clipsDir.test(path.basename(dir)) && await fs.lstat(path.join(dir,'.gewu-video')).catch(()=>null);
    const managed=generated && generated.isDirectory() && !generated.isSymbolicLink();
    for await(const e of await fs.opendir(dir)){
      check(signal);
      if(++entries>200000)throw fail('STUDY_LOCAL_SCAN_FULL');
      if(e.isSymbolicLink() || hidden.test(e.name) || (e.isDirectory() && excludedDir.test(e.name))){
        if(e.isDirectory() || e.isSymbolicLink())ignored++;
        continue;
      }
      if(managed && e.isFile() && /\.mp4$/i.test(e.name)){
        const receipt=await fs.lstat(path.join(dir,'.gewu-video',sha(Buffer.from(e.name))+'.json')).catch(()=>null);
        if(receipt?.isFile())continue;
      }
      yield e;
    }
  }
  function handleError(error,label){
    check(signal);
    if(error.code==='STUDY_LOCAL_SCAN_FULL') throw error;
    warn(label+' 无法读取或为链接，已跳过。');
  }
  for(const {dir,label,relativeParts} of queue){
    const documents=[],videos=[],nested=[],clips=[];
    // Legacy scans append new folders. An explicit role can reselect an
    // authorized directory, including after removing it from the view.
    const existing=known.get(locationKey(dir));
    if(existing && !kind)repeated++;
    try{
      for await(const e of read(dir)){
        if(e.isDirectory()){
          if(!auto && clipsDir.test(e.name))clips.push(e.name);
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
      enqueue(path.join(dir,name),child,[...relativeParts,name]);
    }
    if(existing && !kind)continue;
    for(const name of clips){
      try{
        for await(const part of read(path.join(dir,name))){
          if(part.isFile() && /\.mp4$/i.test(part.name))videos.push(name+'/'+part.name);
        }
      }catch(error){handleError(error,label+'/'+name);}
    }
    const eligible=kind==='video'?videos.length:(auto || kind==='mixed')?documents.length+videos.length:documents.length;
    if(!eligible){
      if(!kind && videos.length)warn(label+' 中没有 DOCX，已跳过 '+videos.length+' 个视频。');
      continue;
    }
    const merged=(names,key)=>fileLists && existing?[...new Set([...existing.view[key],...names])]:names;
    const view={folder:existing?.view.folder||label,relativeParts,
      documents:merged(documents,'documents').sort(),videos:merged(videos,'videos').sort()};
    if(view.documents.length>128 || view.videos.length>2500){
      warn(label+' 超过单目录上限（128 份 DOCX、2500 个视频），已跳过，请拆分目录。');
      continue;
    }
    if(existing)totalFiles-=existing.view.documents.length+existing.view.videos.length;
    else newLocations++;
    totalFiles+=view.documents.length+view.videos.length;
    if(totalFiles>30000 || locations.size+newLocations>2048)throw fail('STUDY_LOCAL_SCAN_FULL');
    const id=existing?.id||randomUUID();
    folders.push({id,folder:view.folder,documents:documents.slice().sort(),videos:videos.slice().sort(),
      ...(auto?{relativeParts:[...relativeParts]}:{})});
    added.push([id,{dir,view,fileOnly:!!fileLists}]);
  }
  check(signal);
  const formats=kind==='video'?'MP4':(auto || kind==='mixed')?'DOCX 或 MP4':'DOCX';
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
  const cuts=(book.sources||[]).flatMap(s=>s.clips.map(c=>({...c,videoFolder:s.videoFolder})));
  if(videos.length!==direct.length+cuts.length)return false;
  // The builder emits direct clips first, then cuts under the selected book.
  const child=path.parse(book.file).name+(cuts[0]?.videoFolder?'-'+book.sha256.slice(0,12):'')+'（逐题）/';
  return videos.every((video,i)=>{
    const original=direct[i],expected=original||cuts[i-direct.length];
    if(video.videoFolder!==expected.videoFolder)return false;
    const label=(video.kind==='example'?'例':'T')+video.number;
    const intended=/^[0-9]/.test(expected.label)?'T'+expected.label:expected.label;
    if(intended!==label || (expected.group!==undefined && expected.group!==video.group))return false;
    if(original)return video.file===original.file && video.sha256===original.sha256;
    return video.file.startsWith(child) && video.file.lastIndexOf('/')===child.length-1 &&
      video.file.endsWith('-第'+video.group+'组-'+label+'.mp4');
  });
}
// A second pass may refer only to private evidence from this exact picker
// session. The renderer and model cannot supply paths, stems or cut ranges.
async function recoverWord(job,ids,evidence,run,signal){
  if(!job?.autoRoots || !job.plan?.folders.length || !Array.isArray(ids) || !ids.length ||
      ids.length>evidence.size || new Set(ids).size!==ids.length)throw changed();
  const records=ids.map(id=>{
    const item=evidence.get(id);
    if(!item || item.expires<Date.now())throw changed();
    return item.request;
  });
  await checkRoots([...job.plan.folders,...records.map(v=>({folder:v.videoFolder}))],signal);
  const result=await run({records,plan:job.plan,codex:job.tools.loggedIn?job.tools.codex:null});
  check(signal);
  if(!Array.isArray(result?.answers) || result.answers.length!==records.length ||
      !Array.isArray(result.warnings) || result.warnings.some(s=>typeof s!=='string'))throw changed();
  const plan=structuredClone(job.plan);
  const books=plan.folders.flatMap(f=>f.lectures);
  const notes=[],review=[...result.warnings];
  const key=({book,group,label})=>[book,group,label].join(':');
  const occupied=new Set(),counts=new Map();
  for(const [i,b] of books.entries()){
    for(const it of [...b.videos,...b.sources.flatMap(s=>s.clips)])
      occupied.add(key({...it,book:i}));
  }
  for(const a of result.answers){
    if(typeof a?.problem==='string' && a.problem)continue;
    if(!Number.isSafeInteger(a?.book) || !books[a.book] || !Number.isSafeInteger(a.group) || a.group<1 || a.group>500 ||
       !/^(T|例)[1-9]\d{0,4}$/.test(a.label) || typeof a.whole!=='boolean' || typeof a.ai!=='boolean')throw changed();
    const dest=key(a);
    counts.set(dest,(counts.get(dest)||0)+1);
  }
  for(const [i,a] of result.answers.entries()){
    const {file,videoFolder,sha256,segments:[part]}=records[i];
    const prefix=file+' · 第 '+part.index+' 段 · ';
    if(a.problem){review.push(prefix+a.problem);continue;}
    if(occupied.has(key(a)) || counts.get(key(a))!==1){
      review.push(prefix+'同一题有多个视频，已跳过本次追加。');continue;
    }
    const book=books[a.book],target={group:a.group,label:a.label};
    if(a.whole){
      if(part.start!==0)throw changed();
      book.videos.push({file,videoFolder,sha256,...target});
    }else{
      let source=book.sources.find(v=>v.file===file && v.videoFolder===videoFolder);
      if(!source){
        source={file,videoFolder,sourceSha256:sha256,clips:[]};
        book.sources.push(source);
      }
      if(source.sourceSha256!==sha256)throw changed();
      source.clips.push({...target,ranges:[[part.start,part.end]]});
      source.clips.sort((x,y)=>x.ranges[0][0]-y.ranges[0][0]);
    }
    notes.push((a.ai?'AI 对照画面确认':'Word 原题匹配')+' · '+prefix+book.file+' · '+clipLabel(target));
  }
  const booksView=describe(plan,job.batch,job.labels,true);
  return {plan,view:{books:booksView,review,notes}};
}
function createProcessor({appRoot,choose,detect=localTools,run=runPython}){
  const locations=new Map();
  let pending;
  const evidence=new Map();
  const ttl=8*3600000;
  const clear=()=>{pending=null;locations.clear();evidence.clear();};
  // Both review and automatic processing use only the original picker handles.
  const resolveSelection=f=>{
    const e=locations.get(f?.id);
    const media=f?.videoId===undefined?e:locations.get(f.videoId);
    if(!e || !media || e.fileOnly || media.fileOnly || e.expires<Date.now() || media.expires<Date.now() || !f.documents?.length) throw changed();
    const documents=selected(f.documents,e.view.documents);
    return {dir:e.dir,label:e.view.folder,documents,videoDir:media.dir,videos:selected(f.videos,media.view.videos)};
  };
  const resolveAuto=async(input,signal,warn)=>{
    check(signal);
    const e=locations.get(input?.id);
    if(!e || e.expires<Date.now() || input.videoId!==undefined)throw changed();
    const documents=selected(input.documents,e.view.documents),videos=selected(input.videos,e.view.videos);
    if(!documents.length && !videos.length)throw changed();
    for(const file of documents){
      check(signal);
      await verifyDocument(e.dir,file).catch(()=>{throw changed();});
    }
    const available=[];
    for(const relative of videos){
      check(signal);
      try{
        await verifyClip({dir:e.dir,relative});
        available.push(relative);
      }catch{
        if(!warn)throw changed();
        warn(relative+' 已移动或无法核实，已跳过。');
      }
    }
    check(signal);
    return {dir:e.dir,videoDir:e.dir,label:e.view.folder,relativeParts:[...e.view.relativeParts],documents,videos:available};
  };
  // The renderer receives only a token and transcript. A clip is cut on
  // demand using the private, immutable segment, never renderer-supplied data.
  const resolveEvidence=async(id,signal)=>{
    check(signal);
    const item=evidence.get(id);
    if(!item || item.expires<Date.now())throw changed();
    const {file,videoFolder:dir,sha256,segments}=item.request;
    const [part]=segments;
    await verifyClip({dir,relative:file}).catch(()=>{throw changed();});
    const result=await run(appRoot,'cut',item.request,item.tools,signal);
    check(signal);
    const clip=result?.clips?.[0];
    if(evidence.get(id)!==item || item.expires<Date.now() || result?.clips?.length!==1 ||
      clip?.index!==part.index || typeof clip.file!=='string' || !/^[a-f0-9]{64}$/.test(clip.sha256))throw changed();
    const child='题库讲解-'+sha256.slice(0,16)+'（逐题）/';
    if(clip.file===file ? (clip.sha256!==sha256 || part.start!==0) :
      !(clip.file.startsWith(child) && clip.file.lastIndexOf('/')===child.length-1 &&
        clip.file.endsWith('-T'+part.index+'.mp4')))throw changed();
    const output=await verifyClip({dir,relative:clip.file}).catch(()=>{throw changed();});
    check(signal);
    return {file:output.file,dir,relative:clip.file,digest:clip.sha256,quote:part.quote};
  };
  return {
    clear,resolveSelection,resolveAuto,resolveEvidence,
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
      if(kind!==undefined && !['mixed','word','video','files','folders'].includes(kind))throw changed();
      const picked=await choose(kind==='files'?'localFiles':'localFolders');
      if(!picked?.length)return null;
      check(signal);
      for(const [id,entry] of locations)if(entry.expires<Date.now())locations.delete(id);
      const {folders,warnings,added}=await scanFolders(picked,options?.recursive!==false,locations,signal,kind);
      const tools=await detect(appRoot,{skipFFmpeg:kind==='word' || !folders.some(f=>f.videos.length)});
      check(signal);
      if(added.length){pending=null;evidence.clear();}
      const expires=Date.now()+ttl;
      for(const [id,record] of added)locations.set(id,{...record,expires});
      return {folders,warnings,tools:{codexVersion:tools.codex?tools.codexVersion:'',loggedIn:!!tools.loggedIn,ffmpeg:!!tools.ffmpeg}};
    },
    async plan(input,signal){
      if(input?.wordLookup!==undefined){
        const job=pending;
        if(!job || job.id!==input.id || job.expires<Date.now() || Object.keys(input).length!==2)throw changed();
        const retry=await recoverWord(job,input.wordLookup,evidence,
          payload=>run(appRoot,'word',payload,job.tools,signal),signal);
        if(pending!==job || job.expires<Date.now())throw changed();
        job.plan=retry.plan;
        for(const id of input.wordLookup)evidence.delete(id);
        return retry.view;
      }
      pending=null;evidence.clear();
      const auto=input?.auto===true;
      if(input?.auto!==undefined && typeof input.auto!=='boolean')throw changed();
      if(!Array.isArray(input?.folders) || !input.folders.length || input.folders.length>64) throw changed();
      const labels=new Map(),warnings=[],folders=[];
      for(const f of input.folders){
        const row=auto?await resolveAuto(f,signal,line=>{if(warnings.length<200)warnings.push(line);}):resolveSelection(f);
        const {dir,label,documents,videos,videoDir,relativeParts}=row;
        labels.set(dir,label);
        const protectedDocuments=selected(f.protectedDocuments??[],documents);
        folders.push({folder:dir,documents,videos,
          ...(auto?{relativeParts}:{}),
          ...(videos.length && dir!==videoDir?{videoFolder:videoDir}:{}),
          ...(!auto && protectedDocuments.length?{protectedDocuments}:{})});
      }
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
      const prepared=auto?null:await preparedSelection(folders,labels,needsEncoder,signal);
      if(prepared){
        const id=randomUUID();
        pending={id,prepared,expires:Date.now()+ttl};
        const books=prepared.map(({view,book})=>({...view,clips:book.videos.map(v=>{
          const label=(v.kind==='example'?'例':'练习')+v.number;
          return v.file+' → '+clipLabel({group:v.group,label});
        })}));
        return {id,books,confirm:true,review:['已找到与所选文件对应的匹配记录。请确认讲义归属和视频后入库。']};
      }
      let batch=folders;
      const wordOnly=()=>folders.filter(f=>f.documents.length).map(f=>({...f,videos:[]}));
      if(needsEncoder){
        if(!auto)throw fail('STUDY_LOCAL_FFMPEG_MISSING');
        warnings.push('未找到 FFmpeg，已跳过视频。');
        batch=wordOnly();
      }
      const taxonomy=taxonomySnapshot(input.taxonomy);
      const analyze=()=>batch.length?run(appRoot,'plan',{folders:batch,...(auto?{auto:true}:{}),
        proofread:input.proofread===true,codex:tools.loggedIn?tools.codex:null,taxonomy},tools,signal):
        {plan:{version:1,folders:[]}};
      let result;
      try{result=await analyze();}
      catch(error){
        check(signal);
        if(!auto || !hasVideos || needsEncoder || !wordOnly().length || error.code!=='STUDY_LOCAL_PLAN_FAILED')throw error;
        warnings.push('视频分析未完成，已改为仅处理 Word。');
        batch=wordOnly();
        result=await analyze();
      }
      check(signal);
      const {plan,review,proofreading,taxonomyNotes,tagNotes}=result;
      const books=describe(plan,batch,labels,auto),id=randomUUID(),expires=Date.now()+ttl;
      const unmatchedVideos=[],staged=new Map(),seen=new Set();
      if(auto)for(const v of result.unmatchedVideos||[]){
        if(!batch.some(f=>f.folder===v.videoFolder && f.videos.includes(v.file)) || !/^[a-f0-9]{64}$/.test(v.sha256)
          || !Array.isArray(v.segments) || !v.segments.length)throw changed();
        const key=locationKey(path.join(v.videoFolder,v.file));
        if(seen.has(key))throw changed();
        seen.add(key);
        const indexes=new Set();
        for(const part of v.segments){
          if(!Number.isSafeInteger(part.index) || part.index<1 || indexes.has(part.index) || part.complete!==true ||
             !Number.isFinite(part.confidence) || part.confidence<.98 || part.confidence>1 ||
             !Number.isFinite(part.start) || !Number.isFinite(part.end) || part.start<0 || part.end<=part.start ||
             typeof part.quote!=='string' || part.quote.length<8 || part.quote.length>2400 ||
             /[a-z]:[\\/]|\\\\|file:|https?:\/\//i.test(part.quote))throw changed();
          indexes.add(part.index);
          const handle=randomUUID();
          staged.set(handle,{tools,expires,request:{file:v.file,videoFolder:v.videoFolder,sha256:v.sha256,segments:[part]}});
          unmatchedVideos.push({id:handle,name:v.file,quote:part.quote});
        }
      }
      for(const [key,item] of staged)evidence.set(key,item);
      const autoRoots=auto?new Set(batch.filter(f=>f.videos.length).map(f=>f.folder)):undefined;
      pending={id,plan,labels,tools,expires,autoRoots,batch};
      const notes=[...warnings,...(Array.isArray(review)?review.filter(r=>typeof r==='string'):[])];
      if(notes.length>500)notes.splice(500,notes.length-500,'另有 '+(notes.length-500)+' 条提示未列出，请分批核对。');
      const lines=values=>Array.isArray(values)?values.filter(line=>typeof line==='string' && line.trim()):[];
      return {id,books,...(auto?{unmatchedVideos}:{}),proofreading,review:notes,taxonomyNotes:lines(taxonomyNotes),tagNotes:lines(tagNotes)};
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
      let result,plan=job.plan,warning='';
      try{
        if(job.autoRoots)await checkRoots([...job.autoRoots].map(folder=>({folder})),signal);
        result=await run(appRoot,'apply',plan,job.tools,signal);
      }catch(error){
        check(signal);
        if(!job.autoRoots?.size || !['STUDY_LOCAL_BUILD_FAILED','STUDY_LOCAL_CHANGED'].includes(error.code))throw error;
        // A stale source, failed encoder or unwritable clip destination must
        // not prevent the independent Word items from reaching the queue.
        warning='视频未能核验或剪辑，已保留 Word 资料，未绑定本批视频。';
        plan={version:1,folders:job.plan.folders.map(f=>({...f,lectures:f.lectures.map(b=>({...b,videos:[],sources:[]}))}))};
        result=await run(appRoot,'apply',plan,job.tools,signal);
      }
      check(signal);
      if(!result?.ok || !result.applied) throw fail('STUDY_LOCAL_BUILD_FAILED');
      const items=[];
      if(warning)items.warnings=[warning];
      if(!Array.isArray(result.folders) || result.folders.length!==plan.folders.length)throw changed();
      for(const group of plan.folders){
        const built=result.folders?.find(f=>f.folder===group.folder);
        if(!built || built.auto!==group.auto || built.videoFolder!==group.videoFolder || !Array.isArray(built.targets))throw changed();
        // A Word-only or cross-folder plan must not inherit a disk manifest
        // from an unrelated run, including if the subprocess omits its result.
        const transient=!!group.auto || !!group.videoFolder || !group.lectures.some(b=>b.videos?.length || b.sources?.length);
        const loaded=transient?manifestItems(group.folder,built.manifest,group.videoFolder,job.autoRoots):await readList(group.folder,signal);
        if(loaded.length!==group.lectures.length || built.targets.length!==loaded.length) throw changed();
        for(const [i,item] of loaded.entries()){
          const expected=group.lectures[i], target=built.targets[i];
          if(!target || !matchesVideos(expected,item.book.videos) || item.book.sourceType!==expected.sourceType || item.book.file!==expected.file || item.book.sha256!==expected.sha256 || item.book.lecture!==expected.lecture ||
            target.file!==expected.file || JSON.stringify(target.videos)!==JSON.stringify(item.book.videos.map(v=>v.file))) throw changed();
          item.view.folder=job.labels.get(group.folder);
          items.push(item);
        }
      }
      if(job.autoRoots)pending=null;
      else clear();
      return items;
    }
  };
}
module.exports={createProcessor,runPython};
