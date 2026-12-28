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
    reset(){cancel();file=null;folder=null;},
    discard(id) {
      if(file?.id===id) file=null;
      if(folder?.view.batchId===id) folder=null;
    },
    lecture() {
      return exclusive(async (_,signal)=>{
        folder=null;
        const dir=await choose('folder');
        if(!dir) return null;
        check(signal);
        const result=await require('./studyLectureFolder').openLecture(dir,appRoot,signal,undefined,choose);
        check(signal);
        if(!result) return null;
        folder={ids:result.ids,view:{batchId:result.view.batchId},expires:Date.now()+ttl};
        return result.view;
      });
    },
    folder(input) {
      return exclusive(async (op,signal)=>{
        folder=null;
        const dir=await choose('folder');
        if(!dir) return null;
        check(signal);
        const result=await previewFolder(dir,appRoot,questions=>request('match',input?.token,{questions},op),signal);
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
        await write(objects,selected.file,selected.manifest,proof,progress,signal);
        return {ticket};
      });
    }
  };
}
function registerStudyLan({ipcMain,dialog,getWindow,localData,appRoot,devURL}) {
  const configFile=path.join(localData,'GewuStudyLAN','nas.json');
  const service=createStudyLan({appRoot,configFile,choose:async (kind,dir)=>{
    const {canceled,filePaths}=await dialog.showOpenDialog(getWindow(),kind==='video'
      ? {title:'选择讲解视频',properties:['openFile'],filters:[{name:'MP4 视频',extensions:['mp4']}]}
      : kind==='lectureDocument'
        ? {title:'文件夹中有多份 Word，请选择本次导入的讲义',defaultPath:dir,
          properties:['openFile'],filters:[{name:'Word 讲义',extensions:['docx']}]}
        : {title:kind==='folder'?'选择 Word 讲义所在的文件夹':'选择家庭 NAS 共享中的 GewuStorageAgent 文件夹',properties:['openDirectory']});
    return canceled?null:filePaths[0];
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
  for (const name of ['lecture','folder','selectAndHash','write','discard','cancel']) {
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
