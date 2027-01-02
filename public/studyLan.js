'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {fileURLToPath}=require('node:url');
const {preflight,hashFile,writeVerified,locateShare,check,fail}=require('./studyLanFiles');
const {previewFolder}=require('./studyLanFolder');
const {MANAGED_CLOUD_BUSINESS_BASE_URL}=require('./runtimeConfig');

async function cloud(route,token,body,signal,revision) {
  if(typeof token!=='string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw fail('STUDY_ADMIN_REQUIRED');
  const timeout=setTimeout(()=>signal.controller.abort(),60000);
  try {
    const response=await fetch(MANAGED_CLOUD_BUSINESS_BASE_URL+'/api/business/study/'+route,{
      method:'POST',signal:signal.controller.signal,redirect:'error',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,
        ...(revision?{'X-Study-Expected':revision}:{})},body:JSON.stringify(body)
    });
    if (response.status===401 || response.status===403) throw fail('STUDY_ADMIN_REQUIRED');
    const result=await response.json();
    if(!response.ok || !result.ok) throw fail(/^STUDY_[A-Z_]+$/.test(result.code)?result.code:'STUDY_LAN_UNAVAILABLE');
    return result;
  } finally {clearTimeout(timeout);}
}

function createStudyLan({appRoot,configFile,choose,request=cloud,share=locateShare,write=writeVerified}) {
  let file=null,folder=null,active=null;
  const ttl=8*3600000;
  const library=new Map();
  const local=require('./studyLocalProcess').createProcessor({appRoot,choose});
  const batch=require('./studyLectureBatch');
  async function exclusive(job) {
    if(active) throw fail('STUDY_VIDEO_BUSY');
    const current={controller:new AbortController(),cancelled:false};
    active=current;
    try {
      const value=await job(current,current.controller.signal);
      check(current.controller.signal);
      return value;
    } catch(error) {
      const code=current.cancelled?'STUDY_LAN_CANCELLED':
        ['ENOSPC','EDQUOT'].includes(error.code)?'STUDY_LAN_LOW_SPACE':
        /^STUDY_[A-Z_]+$/.test(error.code)?error.code:'STUDY_LAN_UNAVAILABLE';
      throw fail(code);
    } finally {active=null;}
  }
  function cancel() {if(active) {active.cancelled=true;active.controller.abort();}}
  return {
    cancel,
    reset(){cancel();file=null;folder=null;library.clear();local.clear();},
    discard(id) {
      library.delete(id);
      if(file?.id===id) file=null;
      if(folder?.view.batchId===id) folder=null;
    },
    localFolders(options){return exclusive((_,signal)=>local.folders(signal,options));},
    localPlan(input){return exclusive((_,signal)=>local.plan(input,signal));},
    localClear(){local.clear();},
    localApply(input){
      return exclusive(async (_,signal)=>{
        const items=await local.apply(input,signal);
        check(signal);
        for(const [id,record] of library) if(record.expires<Date.now()) library.delete(id);
        if(library.size+items.length>512) throw fail('STUDY_LECTURE_BATCH_FULL');
        for(const item of items) library.set(item.view.id,{...item,expires:Date.now()+ttl});
        return {books:items.map(item=>item.view),warnings:items.warnings||[]};
      });
    },
    lectureFolders() {
      return exclusive(async (_,signal)=>{
        const dirs=await choose('lectureFolders');
        if(!dirs?.length) return null;
        for(const [id,item] of library) if(item.expires<Date.now()) library.delete(id);
        const books=[],warnings=[];
        for(const dir of new Set(dirs)){
          check(signal);
          try {
            const items=await batch.readList(dir,signal);
            if(library.size+items.length>512) throw fail('STUDY_LECTURE_BATCH_FULL');
            for(const item of items){
              const prior=[...library.values()].find(e=>!path.relative(e.dir,item.dir) && e.book.file===item.book.file);
              if(prior){ warnings.push(item.book.file+' 已在清单中，请勿重复添加。');continue; }
              library.set(item.view.id,{...item,expires:Date.now()+ttl});
              books.push(item.view);
            }
          } catch(e) {
            check(signal);
            warnings.push(path.basename(dir)+(e.code==='STUDY_LECTURE_BATCH_FULL'?' 超过每批 512 份上限，请分批导入。':' 未找到有效的 .gewu-lecture.json 清单。'));
          }
        }
        return {books,warnings};
      });
    },
    lecture(id) {
      return exclusive(async (_,signal)=>{
        folder=null;
        let result;
        if(id && typeof id==='object'){
          result=await local.review(id,signal);
        } else if(id!==undefined){
          const item=library.get(id);
          if(!item || item.expires<Date.now()) throw fail('STUDY_LECTURE_MANIFEST_INVALID');
          result=await batch.openBook(item,appRoot,signal);
        } else {
          const dir=await choose('folder');
          if(!dir) return null;
          check(signal);
          result=await require('./studyLectureFolder').openLecture(dir,appRoot,signal,undefined,choose);
        }
        check(signal);
        if(!result) return null;
        folder={ids:result.ids,view:{batchId:result.view.batchId},expires:Date.now()+ttl};
        return result.view;
      });
    },
    folder(input) {
      return exclusive(async (op,signal)=>{
        folder=null;
        if(input?.selection?.evidenceId){
          const {evidenceId,questionId,stem,options}=input.selection;
          if(typeof stem!=='string'||!stem||typeof questionId!=='string'||!Array.isArray(options))throw fail('STUDY_LAN_LECTURE_INVALID');
          const {matches}=await request('match',input.token,{questions:[{stem,options}]},op);
          const hit=matches?.[0];
          const skipped=problem=>({batchId:randomUUID(),rows:[],warnings:[problem]});
          if(!hit || hit.questionId!==questionId || !/^[a-f0-9]{64}$/.test(hit.revision))
            return skipped('云端未确认唯一试题');
          if(hit.hasVideo!==false)return skipped('已有视频，保留原绑定');
          if(hit.review)return skipped('云端要求复核图片、公式或选项');
          check(signal);
          const clip=await local.resolveEvidence(evidenceId,signal);
          const {matchRecordingEvidence}=require('../shared/studyVideoLookup');
          const [confirmed]=matchRecordingEvidence([{quote:clip.quote}],[{id:questionId,stem,options}]);
          if(!confirmed.selection)return skipped('画面与题干未能交叉核验');
          await batch.verifyClip(clip);
          const stat=await fs.lstat(clip.file);
          if(!stat.isFile() || stat.isSymbolicLink())throw fail('STUDY_LAN_FILE_CHANGED');
          const id=randomUUID(),batchId=randomUUID();
          const entry={...clip,questionId,revision:hit.revision,modified:stat.mtimeMs,bytes:stat.size};
          folder={view:{batchId},ids:new Map([[id,entry]]),expires:Date.now()+ttl};
          return {batchId,rows:[{id,questionId,hasVideo:false,review:false}],warnings:[]};
        }
        const source=input?.selection===undefined ? await choose('folder') : local.resolveSelection(input.selection);
        if(!source) return null;
        check(signal);
        const result=await previewFolder(source,appRoot,questions=>request('match',input?.token,{questions},op),signal);
        check(signal);
        folder={...result,expires:Date.now()+ttl};
        return result.view;
      });
    },
    selectAndHash(batch,progress) {
      return exclusive(async (_,signal)=>{
        file=null;
        let selected;
        if(batch!==undefined && batch!==null) {
          if(!folder || folder.expires<Date.now() || batch.batchId!==folder.view.batchId ||
              !folder.ids.has(batch.id)) throw fail('STUDY_LAN_FOLDER_INVALID');
          selected=folder.ids.get(batch.id);
          if (selected.lecture) {
            if (!/^[a-f0-9]{64}$/.test(batch.revision) || typeof batch.questionId!=='string' || !batch.questionId)
              throw fail('STUDY_LAN_LECTURE_INVALID');
            selected={...selected,revision:batch.revision,questionId:batch.questionId};
          }
          const stat=await fs.lstat(selected.file);
          if(stat.size!==selected.bytes || stat.mtimeMs!==selected.modified) throw fail('STUDY_LAN_FILE_CHANGED');
        } else {
          const picked=await choose('video');
          if(!picked) return null;
          selected={file:picked};
        }
        check(signal);
        if(selected.relative) await require('./studyLectureBatch').verifyClip(selected);
        const manifest=await hashFile(selected.file,progress,signal);
        if(selected.digest && selected.digest!==manifest.sha256) throw fail('STUDY_LAN_FILE_CHANGED');
        file={...selected,manifest,id:randomUUID(),expires:Date.now()+ttl};
        return {id:file.id,bytes:manifest.bytes};
      });
    },
    write(id,input,progress) {
      return exclusive(async (op,signal)=>{
        const selected=file;
        const questionId=input?.questionId;
        if(!selected || selected.id!==id || selected.expires<Date.now() ||
           typeof questionId!=='string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(questionId) ||
           (selected.questionId && selected.questionId!==questionId)) throw fail('STUDY_ADMIN_REQUIRED');
        file=null;
        const objects=await share(configFile,()=>choose('share'));
        check(signal);
        await preflight(objects);
        check(signal);
        const {ticket,proof}=await request('questions/'+encodeURIComponent(questionId)+'/video/prepare',
          input.token,selected.manifest,op,selected.revision);
        if(typeof ticket!=='string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) throw fail('STUDY_ADMIN_REQUIRED');
        if(selected.relative) await batch.verifyClip(selected);
        await write(objects,selected.file,selected.manifest,proof,progress,signal);
        return {ticket};
      });
    }
  };
}
function registerStudyLan({ipcMain,dialog,getWindow,localData,appRoot,devURL}) {
  const configFile=path.join(localData,'GewuStudyLAN','nas.json');
  const service=createStudyLan({appRoot,configFile,choose:async (kind,dir)=>{
    const {canceled,filePaths}=await dialog.showOpenDialog(getWindow(),kind==='localFiles'
      ? {title:'选择 Word 资料或讲解视频（可多选）',properties:['openFile','multiSelections'],
          filters:[{name:'Word 资料和讲解视频',extensions:['docx','mp4']}]}
      : kind==='localFolders'
      ? {title:'选择资料文件夹（可多选）',properties:['openDirectory','multiSelections']}
      : kind==='lectureFolders'
      ? {title:'选择含批量导入清单的文件夹',properties:['openDirectory','multiSelections']}
      : kind==='video'
      ? {title:'选择讲解视频',properties:['openFile'],filters:[{name:'MP4 视频',extensions:['mp4']}]}
      : kind==='lectureDocument'
        ? {title:'文件夹中有多份 Word，请选择本次导入的讲义',defaultPath:dir,
          properties:['openFile'],filters:[{name:'Word 讲义',extensions:['docx']}]}
        : {title:kind==='folder'?'选择 Word 讲义所在的文件夹':'选择家庭 NAS 共享中的 GewuStorageAgent 文件夹',properties:['openDirectory']});
    return canceled?null:['lectureFolders','localFolders','localFiles'].includes(kind)?filePaths:filePaths[0];
  }});
  function trusted(event) {
    try {
      const sender=getWindow()?.webContents;
      if (!sender || sender.isDestroyed() || event.sender!==sender || event.senderFrame!==sender.mainFrame) return false;
      const url=new URL(sender.getURL());
      if(url.protocol==='file:') return path.resolve(fileURLToPath(url))===path.resolve(appRoot,'build','index.html');
      return !!devURL && url.origin===new URL(devURL).origin;
    } catch {return false;}
  }
  for (const name of ['localFolders','localPlan','localApply','localClear','lecture','lectureFolders','folder','selectAndHash','write','discard','cancel']) {
    ipcMain.handle('study-lan:'+name,async (event,...args)=>{
      if (!trusted(event)) throw fail('STUDY_ADMIN_REQUIRED');
      const progress=value=>{
        if (!trusted(event)) {service.cancel();return;}
        event.sender.send('study-lan:progress',value);
      };
      if(name==='selectAndHash') return service.selectAndHash(args[0],progress);
      if(name==='write') return service.write(args[0],args[1],progress);
      return service[name](args[0]);
    });
  }
  return service;
}
module.exports={createStudyLan,registerStudyLan};
