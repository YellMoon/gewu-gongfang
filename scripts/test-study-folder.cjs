'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const express=require('express');
const {execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {createStudyLan,registerStudyLan}=require('../public/studyLan');
const {openLecture}=require('../public/studyLectureFolder');
const {validShare,proofFor,hashFile,writeVerified}=require('../public/studyLanFiles');
const {parseName}=require('../public/studyLanFolder');
const {studyFixture}=require('../cloud-business-api/src/studyFixture.testHelper');
const {registerStudyPortal}=require('../cloud-business-api/src/studyPortal');

async function checkLectureSelection(root,temp,movie) {
  const dir=path.join(temp,'多份讲义');
  await fs.mkdir(dir);
  const file=name=>path.join(dir,name);
  const doc=file('专题1.docx');
  await fs.copyFile(path.join(temp,'高一 第3讲.docx'),doc);
  await fs.writeFile(file('~$副本.docx'),'lock');
  await fs.writeFile(file('例1.mp4'),movie);
  const single=await openLecture(dir,root,undefined,undefined,()=>assert.fail('single book must not prompt'));
  assert.equal(single.view.videos[0].file,'例1.mp4');
  await fs.writeFile(file('专题1-例1.mp4'),movie);
  await fs.writeFile(file('专题1.mp4'),movie);
  const prefixed=await openLecture(dir,root);
  assert.deepEqual(prefixed.view.videos.map(v=>v.file).sort(),['例1.mp4','专题1-例1.mp4'].sort());
  for(const name of ['专题1-拓展.DOCX','专题2.docx','专题1-2.docx']) await fs.copyFile(doc,file(name));
  for(const name of ['专题1-例1.mp4','专题1_1.mp4','专题1_第2组_1.MP4','专题1-2.mp4',
    '专题1-拓展-例1.mp4','专题2-1.mp4','专题10.mp4']) await fs.writeFile(file(name),movie);
  const sourceFiles=videos=>videos.map(v=>v.file).sort();
  const expected=['专题1-例1.mp4','专题1_1.mp4','专题1_第2组_1.MP4'].sort();
  const parse=async name=>{
    assert.equal(name,doc);
    return {questions:[{kind:'example',number:1}]};
  };
  const choose=async (kind,base)=>{
    assert.equal(kind,'lectureDocument');
    assert.equal(base,dir);
    return doc;
  };
  const selected=await openLecture(dir,root,undefined,parse,choose);
  assert.equal(selected.view.sourceFileName,'专题1.docx');
  assert.deepEqual(sourceFiles(selected.view.videos),expected);
  assert.equal(selected.ids.size,3);
  assert.equal(selected.view.videos.find(v=>v.file.includes('第2组')).group,2);
  assert.ok(selected.view.warnings.some(w=>w.includes('归属不明确')));
  assert.equal(await openLecture(dir,root,undefined,parse,()=>null),null);
  const invalid=[path.join(temp,'高一 第3讲.docx'),file('~$副本.docx'),file('例1.mp4'),file('不存在.docx'),'专题1.docx'];
  for(const name of invalid) await assert.rejects(openLecture(dir,root,undefined,parse,()=>name),/FOLDER_INVALID/);
  const controller=new AbortController();
  await assert.rejects(openLecture(dir,root,controller.signal,parse,()=>{
    controller.abort();return doc;
  }),/LAN_CANCELLED/);

  // Native picker starts in the chosen directory. Cancelling clears the
  // previous batch and cannot leave an old file handle usable.
  const dialogs=[];
  let cancelled=false;
  const service=registerStudyLan({appRoot:root,localData:dir,ipcMain:{handle(){}},
    getWindow:()=>null,dialog:{showOpenDialog:async (_,options)=>{
      dialogs.push(options);
      if(options.properties.includes('openDirectory')) return {filePaths:[dir]};
      return cancelled?{canceled:true,filePaths:[]}:{filePaths:[doc]};
    }}});
  const view=await service.lecture();
  assert.equal(dialogs[1].defaultPath,dir);
  assert.deepEqual(dialogs[1].properties,['openFile']);
  assert.deepEqual(dialogs[1].filters[0].extensions,['docx']);
  assert.deepEqual(sourceFiles(view.videos),expected);
  assert.ok(!JSON.stringify({...view,bytes:undefined}).includes(temp));
  cancelled=true;
  assert.equal(await service.lecture(),null);
  await assert.rejects(service.selectAndHash({id:view.videos[0].id,batchId:view.batchId}),/FOLDER_INVALID/);

  // Never infer a target from a shared or another book's clips directory.
  for(const folder of ['逐题','专题2（逐题）','专题1（逐题）']) {
    await fs.mkdir(file(folder));
    await fs.writeFile(path.join(file(folder),'例4.mp4'),movie);
  }
  await fs.writeFile(path.join(file('专题1（逐题）'),'专题2-1.mp4'),movie);
  const clips=await openLecture(dir,root,undefined,parse,choose);
  assert.deepEqual(sourceFiles(clips.view.videos),['例4.mp4']);
  assert.equal(clips.ids.get(clips.view.videos[0].id).file,path.join(file('专题1（逐题）'),'例4.mp4'));
  await fs.mkdir(file('专题1(逐题)'));
  const ambiguous=await openLecture(dir,root,undefined,parse,choose);
  assert.equal(ambiguous.ids.size,0);
  assert.ok(ambiguous.view.warnings.some(w=>w.includes('多个同名')));

  await fs.writeFile(file('损坏.docx'),'invalid');
  const answer=file('参考答案.docx');
  execFileSync(path.join(root,'runtime/python/python.exe'),['-B','-I','-X','utf8','-c',
    'import sys; sys.path.insert(0,sys.argv[1]); from test_parse_study_lecture import StudyLectureTest,p,Path; t=StudyLectureTest(); t.path=Path(sys.argv[2]); t.doc(p("练习题参考答案")+p("1. B"))',
    path.join(root,'modules/question-bank/parsers/tests'),answer],{windowsHide:true});
  await assert.rejects(openLecture(dir,root,undefined,undefined,()=>file('损坏.docx')),/LAN_LECTURE_INVALID/);
  await assert.rejects(openLecture(dir,root,undefined,undefined,()=>answer),/LECTURE_NO_QUESTIONS/);
}

async function checkBindingSelection(root,temp,movie,request) {
  const docs=path.join(temp,'已选资料'), clips=path.join(temp,'分开的讲解');
  const chapter='第2组（逐题）', book='讲义.docx', single='前缀-例01.mp4', nested=chapter+'/物理-1.mp4';
  await fs.mkdir(docs);
  await fs.mkdir(path.join(clips,chapter),{recursive:true});
  await fs.copyFile(path.join(temp,'高一 第3讲.docx'),path.join(docs,book));
  await fs.writeFile(path.join(docs,'无关.docx'),'invalid');
  for(const file of [path.join(docs,single),path.join(docs,'另一个-例1.mp4'),
    path.join(clips,nested),path.join(clips,'未选-1.mp4')]) await fs.writeFile(file,movie);
  const dialogs=[],routes=[];
  const service=createStudyLan({appRoot:root,choose:async kind=>{
    dialogs.push(kind);
    assert.equal(kind,'localFolders');
    return [docs,clips];
  },request:async (route,token,body,...args)=>{
    routes.push(route);
    assert.equal(route,'match');
    assert.equal(token,'mock');
    assert.equal(body.questions.length,1);
    assert.ok(!JSON.stringify(body).includes('.mp4'));
    return request(route,token,body,...args);
  }});
  const {folders}=await service.localFolders({kind:'mixed',recursive:false});
  const id=folders.find(f=>f.documents.includes(book)).id;
  const videoId=folders.find(f=>f.videos.includes(nested)).id;
  const same={id,documents:[book],videos:[single]};
  const split={...same,videoId,videos:[nested]};
  const preview=selection=>service.folder({token:'mock',selection});
  for(const invalid of [null,{...same,documents:[book,'无关.docx']},{...same,videos:[]},
    {...same,id:docs},{...same,documents:[path.join(docs,book)]},{...split,videoId:clips},
    {...split,videos:['../'+single]},{...same,videos:[nested]},{...split,videos:[single]}]){
    await assert.rejects(preview(invalid),/STUDY_(?:LOCAL_CHANGED|LAN_FOLDER_INVALID)/);
  }
  assert.deepEqual(routes,[]);
  const first=await preview(same);
  assert.deepEqual(first.rows.map(r=>[r.file,r.questionId]),[[single,'q1']]);
  const second=await preview(split);
  assert.deepEqual(second.rows.map(r=>[r.file,r.questionId]),[[nested,'q2']]);
  assert.ok(!JSON.stringify(second).includes(temp));
  const select=(view,id=view.rows[0].id)=>service.selectAndHash({batchId:view.batchId,id},()=>{});
  await assert.rejects(select(first),/FOLDER_INVALID/);
  await assert.rejects(select(second,'未选-1.mp4'),/FOLDER_INVALID/);
  const hash=await select(second);
  assert.equal(hash.bytes,movie.length);
  await assert.rejects(service.write(hash.id,{questionId:'q1'},()=>{}),/ADMIN_REQUIRED/);
  service.discard(hash.id);
  // Substituting a junction keeps the file size and mtime intact but is unsafe.
  const dir=path.join(clips,chapter), original=path.join(clips,'original');
  await fs.rename(dir,original);
  await fs.symlink(original,dir,'junction');
  await assert.rejects(select(second),/MANIFEST_INVALID|FILE_CHANGED/);
  await assert.rejects(preview(split),/FILE_CHANGED/);
  service.localClear();
  await assert.rejects(preview(same),/LOCAL_CHANGED/);
  assert.deepEqual(dialogs,['localFolders']);
  assert.deepEqual(routes,['match','match']);
}

async function checkSourceMatching() {
  const {planRows,lectureJob}=await import('../src/services/studyLecture.mjs');
  const question=(paragraph,group,number=1)=>({kind:'exercise',number,group,stem:'plain',
    lecture_source:{kind:'exercise',number,paragraph,hash:String(paragraph).padStart(64,'0')}});
  const questions=[question(3,1),question(7,2),question(9,2,2)];
  const candidates=[questions[2],questions[1],questions[0]].map(q=>({
    candidate:{source_type:'practice',stem:'rich with formula',lecture_source:q.lecture_source}}));
  const matches=candidates.map((_,itemIndex)=>({itemIndex,action:'create'}));
  const files=names=>names.map((file,i)=>({...parseName(file),file,id:'f'+i}));
  const folder={questions,warnings:[],videos:files(['带前缀_第１组-1.mp4','第2组-T1.mp4','第2组-2.mp4'])};
  assert.deepEqual(planRows(folder,candidates,matches).rows.map(r=>r.video.id),['f2','f1','f0']);
  assert.equal(parseName('甲-第２组-例1.mp4').group,2);
  const bad=structuredClone(candidates);
  bad[0].candidate.lecture_source.hash='a'.repeat(64);
  assert.deepEqual(planRows(folder,bad,matches).rows.map(r=>r.action),['review','create','create']);
  bad[0]=bad[1];
  assert.deepEqual(planRows(folder,bad,matches).rows.map(r=>r.action),['review','review','create']);
  folder.videos=files(['前缀-1.mp4','另一节-1.mp4']);
  const job=lectureJob(folder,{
    session:()=>({authContext:{activeRole:'super_admin',deviceId:'fixture'},authorization:'fixture'}),
    client:{parseFromWord:async()=>({candidates,mediaBytes:[[],[],[]]})},
    fetch:async()=>({ok:true,json:async()=>({ok:true,matches})})
  });
  const plan=await job.prepare();
  assert.ok(plan.rows.every(r=>!r.video));
  assert.throws(()=>job.selectVideo(0,'f0'));
  assert.equal(job.selectVideo(2,'f0')[2].video.id,'f0');
  assert.throws(()=>job.selectVideo(1,'f0'));
  assert.equal(job.selectVideo(1,'f1')[1].video.id,'f1');
  assert.equal(job.selectVideo(2,'')[2].video,null);
}
async function checkLectureReadback() {
  const {lectureJob}=await import('../src/services/studyLecture.mjs');
  const questions=[1,2].map(number=>({kind:'exercise',number,stem:'重复题'}));
  const candidates=questions.map(()=>({candidate:{source_type:'practice',stem:'重复题'}}));
  const folder={questions,lecture:'动量专题',warnings:[],videos:[
    {...parseName('前缀-2.mp4'),id:'clip',file:'前缀-2.mp4',sha256:'b'.repeat(64)}
  ]};
  const kept={action:'keep',itemIndex:0,questionId:'one',revision:'a'.repeat(64),hasVideo:false};
  let saved,proof=0,uploads=0;
  const job=lectureJob(folder,{
    session:()=>({authContext:{activeRole:'super_admin',deviceId:'fixture'},authorization:'fixture'}),
    client:{parseFromWord:async()=>({candidates,mediaBytes:[[],[]]})},
    fetch:async(url,options)=>{
      const body=JSON.parse(options.body);
      let result;
      if(url.endsWith('/placements')){
        assert.equal(saved,undefined);
        assert.equal(body.rows.length,1);
        saved=body.rows[0].placements;
        assert.deepEqual(saved.map(p=>[p.lecture,p.number]),[['动量专题',1],['动量专题',2]]);
        result={added:2,verified:2};
      } else if(body.verify){
        assert.equal(body.candidates.length,1);
        proof++;
        result={matches:[{...kept,hasVideo:true,lecturePlacements:proof===1?saved.slice(0,1):saved,
          videoSha256:(proof===2?'c':'b').repeat(64)}]};
      } else result={matches:[kept,{itemIndex:1,action:'review',duplicateOf:0}]};
      return {ok:true,json:async()=>({ok:true,...result})};
    }
  });
  await job.prepare();
  const submit=()=>job.submit(()=>{},async()=>{uploads++});
  for(let attempt=1;attempt<=2;attempt++){
    const result=await submit();
    assert.deepEqual([result.unverified,result.bound,result.verified],[1,0,0]);
  }
  const result=await submit();
  assert.deepEqual([result.unverified,result.checked,result.verified,result.bound,uploads],[0,1,2,1,1]);
}

async function test(){
  await checkSourceMatching();
  await checkLectureReadback();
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
    await checkLectureSelection(root,temp,movie);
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
    await checkBindingSelection(root,temp,movie,request);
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
