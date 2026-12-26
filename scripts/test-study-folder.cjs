'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const express=require('express');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {createStudyLan}=require('../public/studyLan');
const {validShare,proofFor,hashFile,writeVerified}=require('../public/studyLanFiles');
const {parseName}=require('../public/studyLanFolder');
const {studyFixture}=require('../cloud-business-api/src/studyFixture.testHelper');
const {registerStudyPortal}=require('../cloud-business-api/src/studyPortal');

async function test(){
  const root=path.resolve(__dirname,'..');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'gewu-study-folder-'));
  const {db,options}=await studyFixture();
  const app=express();
  app.use(express.json());
  registerStudyPortal({...options,app,storageAgent:{authorize:async()=>true}});
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const python=path.join(root,'runtime','python','python.exe');
    const tests=path.join(root,'modules/question-bank/parsers/tests');
    execFileSync(python,['-B','-I','-X','utf8','-c',
      'import sys; sys.path.insert(0,sys.argv[1]); from test_parse_study_lecture import StudyLectureTest,p,Path; t=StudyLectureTest(); t.path=Path(sys.argv[2]); t.doc(p("小球在斜面上下滑",10)+p("A.摩擦力   B.支持力")+p("斜面上的小球匀速运动",20))',
      tests,path.join(temp,'高一 第3讲.docx')],{windowsHide:true});
    const box=name=>{const value=Buffer.alloc(20);value.writeUInt32BE(20);value.write(name,4);return value;};
    const movie=Buffer.concat(['ftyp','moov','mdat'].map(box));
    const files=['高一第3讲-例01.mp4','2026物理_1.mp4','录制.mp4','物理 2.mp4','重复02.MP4'];
    for(const name of files) await fs.writeFile(path.join(temp,name),movie);
    assert.equal(parseName('物理 例+３.MP4').label,'例3');
    assert.equal(parseName('2026年-物理-005.mp4').label,'5');
    assert.equal(parseName('第9节 例4.mp4').label,'例4');
    assert.equal(parseName('4备份.mp4'),null);
    assert.ok(!validShare('\\\\8.8.8.8\\share\\GewuStorageAgent'));
    const request=async(route,_,body,_op,revision)=>{
      assert.ok(!JSON.stringify(body).includes(temp));
      const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/business/study/'+route,{
        method:'POST',headers:{'content-type':'application/json',...(revision?{'x-study-expected':revision}:{})},body:JSON.stringify(body)
      });
      const result=await response.json();
      if(!response.ok) throw Object.assign(Error(result.code),{code:result.code});
      return result;
    };
    const service=createStudyLan({appRoot:root,choose:async ()=>temp,request,share:async()=>temp});
    const preview=await service.folder({token:'mock'});
    assert.equal(preview.rows.length,5);
    const row=i=>preview.rows.find(r=>r.file===files[i]);
    assert.equal(row(0).questionId,'q1',JSON.stringify(preview));
    assert.equal(row(1).questionId,'q2');
    assert.ok(row(2).problem && row(3).problem && row(4).problem);
    assert.ok(!JSON.stringify(preview).includes(temp));
    const select=i=>service.selectAndHash({batchId:preview.batchId,id:row(i).id},()=>{});
    await assert.rejects(select(3),/FOLDER_INVALID/);
    const a=await select(0);
    await assert.rejects(service.write(a.id,{questionId:'q2'},()=>{}),/ADMIN_REQUIRED/);
    const result=await service.write(a.id,{questionId:'q1'},()=>{});
    assert.equal(result.ticket.length,43);
    const manifest=await hashFile(path.join(temp,files[0]),()=>{});
    assert.deepEqual(await fs.readFile(path.join(temp,'obj_study_video_lan','1',manifest.sha256)),movie);
    await db.exec("RESET ROLE; UPDATE business.question_contents SET updated_at=now() WHERE question_id='q2'; SET ROLE gewu_cloud_schedule_reader");
    const b=await select(1);
    await assert.rejects(service.write(b.id,{questionId:'q2'},()=>{}),/STUDY_VIDEO_CONFLICT/);
    service.discard(preview.batchId);
    await assert.rejects(select(0),/FOLDER_INVALID/);
    const updated=Buffer.from(movie);updated[19]=1;
    await fs.writeFile(path.join(temp,files[0]),updated);
    await assert.rejects(writeVerified(temp,path.join(temp,files[0]),manifest,proofFor(manifest),()=>{}),/FILE_CHANGED/);
    console.log('Word automatic numbering, prefixes, batch mapping, NAS checksum and stale revision protection passed');
  } finally {
    server.close();await db.close();await fs.rm(temp,{recursive:true,force:true});
  }
}
test().catch(e=>{console.error(e);process.exitCode=1});
