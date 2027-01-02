'use strict';
// Native picker, private handles, automatic matching and deferred clips.
// No external model, cloud, or NAS calls.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const {execFile}=require('node:child_process');
const {sha}=require('../public/studyLanFiles');
const batch=require('../public/studyLectureBatch');
const appRoot=path.resolve(__dirname,'..');
const signal=new AbortController().signal;
const put=async (dir,name,text=name)=>{
  await fs.mkdir(dir,{recursive:true});
  const file=path.join(dir,name);
  await fs.writeFile(file,text,'utf8');
  return file;
};
async function workspace(t){
  const parent=await fs.realpath(__dirname);
  const root=await fs.mkdtemp(path.join(parent,'tmp-study-picker-'));
  t.after(async()=>{
    assert.equal(path.dirname(await fs.realpath(root)),parent);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  return root;
}
test('native multi-file picker never enumerates neighbors and recursive folder picker preserves independent roots',async t=>{
  const root=await workspace(t);
  const a=path.join(root,'甲','同名'),b=path.join(root,'乙','同名');
  const d=await put(a,'教学.DOCX'),v=await put(a,'一.mp4'),next=await put(a,'二.mp4');
  await put(a,'邻居.docx');await put(a,'~$临时.docx');await put(a,'试卷.pdf');
  const other=await put(b,'一.mp4');
  const split=path.join(b,'题库讲解-1234567890123456（逐题）');
  const auto=await put(split,'自动.mp4');
  await put(split,'人工.mp4');
  await put(path.join(split,'.gewu-video'),sha(Buffer.from('自动.mp4'))+'.json');
  let picked=[d,v,v,other],dialogOptions;
  const handlers=new Map(),sender={mainFrame:{},getURL:()=>'https://desktop.invalid/',isDestroyed:()=>false};
  t.mock.method(require('../public/studyLocalTools'),'localTools',async()=>({loggedIn:false}));
  const bridge=require('../public/studyLan').registerStudyLan({appRoot,localData:root,devURL:sender.getURL(),
    getWindow:()=>({webContents:sender}),ipcMain:{handle:(key,fn)=>handlers.set(key,fn)},
    dialog:{showOpenDialog:async(_,options)=>{dialogOptions=options;return {canceled:!picked,filePaths:picked};}}});
  t.after(()=>bridge.reset());
  const select=kind=>handlers.get('study-lan:localFolders')({sender,senderFrame:sender.mainFrame},{kind,recursive:true});
  const listing=t.mock.method(fs,'opendir',async()=>assert.fail('must not enumerate neighbors'));
  const {folders}=await select('files');
  assert.equal(listing.mock.callCount(),0);
  assert.deepEqual(dialogOptions.properties,['openFile','multiSelections']);
  assert.deepEqual(dialogOptions.filters[0].extensions,['docx','mp4']);
  assert.equal(folders.length,2);assert.notEqual(folders[0].id,folders[1].id);
  assert.deepEqual(folders[0].documents,['教学.DOCX']);
  assert.deepEqual(folders[0].videos,['一.mp4']);
  assert.deepEqual(folders[1].relativeParts,['同名']);
  assert.notEqual(folders[0].folder,folders[1].folder);
  assert(!JSON.stringify(folders).includes(path.basename(root)));
  await assert.rejects(bridge.lecture(folders[0]),/CHANGED/);
  await assert.rejects(bridge.localPlan({auto:true,folders:[{...folders[0],documents:['邻居.docx']}]}),/CHANGED/);
  await assert.rejects(bridge.localPlan({auto:true,folders:[{...folders[0],videoId:folders[1].id}]}),/CHANGED/);
  picked=[next];
  const [extra]=(await select('files')).folders;
  assert.equal(extra.id,folders[0].id);
  assert.deepEqual(extra.videos,['二.mp4']);
  picked=null;
  assert.equal(await select('files'),null);
  listing.mock.restore();
  bridge.localClear();
  picked=[path.dirname(a),path.dirname(b)];
  const deep=await select('folders');
  assert.deepEqual(dialogOptions.properties,['openDirectory','multiSelections']);
  assert.deepEqual(deep.folders.map(f=>f.relativeParts),[['甲','同名'],['乙','同名'],['乙','同名',path.basename(split)]]);
  assert.deepEqual(deep.folders[2].videos,['人工.mp4']);
  assert(!deep.folders[0].documents.some(f=>f.startsWith('~')));
  picked=[auto];
  assert.deepEqual((await select('files')).folders[0].videos,['自动.mp4']);
});
test('automatic plan binds identical basenames from separate locations and rejects changed roots',async t=>{
  const root=await workspace(t);
  const word=path.join(root,'讲义'),left=path.join(root,'甲'),right=path.join(root,'乙'),name='第一讲.docx';
  const clip='同名.mp4';
  const files=[await put(word,name),await put(left,clip,'1'),await put(right,clip,'2')];
  const roots=[left,right],digest=n=>sha(Buffer.from(n));
  let bad='',ffmpeg=true,observed,cut=0;
  const segment={index:1,start:0,end:6,quote:'这是一道题干内容完整的物理试题',confidence:1,complete:true,firstFrame:0,lastFrame:5.9};
  const runner=async(_,mode,request)=>{
    if(mode==='cut'){
      cut++;
      assert.equal(request.segments.length,1);
      return {clips:[{file:bad==='cut'?'../同名.mp4':request.file,sha256:request.sha256,index:1}]};
    }
    if(mode==='plan'){
      observed=request;
      const videos=request.folders.filter(f=>f.videos.length).map((f,i)=>({
        file:clip,label:'T'+(i+1),group:1,sha256:digest(String(i+1)),videoFolder:bad==='plan'?root:f.folder,
      }));
      const groups=request.folders.some(f=>f.documents.length)?[{folder:word,auto:true,
        lectures:[{file:name,lecture:'力学',sha256:digest(name),videos}]}]:[];
      return {plan:{version:1,folders:groups},unmatchedVideos:groups.length?[]:videos.map(v=>({
        videoFolder:bad==='unmatched'?root:v.videoFolder,file:clip,sha256:v.sha256,segments:[segment]}))};
    }
    assert.equal(mode,'apply');
    const group=request.folders[0],book=group.lectures[0];
    if(bad==='failed' && book.videos.length)throw Object.assign(new Error(),{code:'STUDY_LOCAL_BUILD_FAILED'});
    const videos=book.videos.map((v,i)=>({...v,kind:'exercise',number:i+1,videoFolder:bad==='apply'?roots[1-i]:v.videoFolder}));
    return {ok:true,applied:true,folders:[{folder:word,auto:true,targets:[{file:name,videos:videos.map(v=>v.file)}],
      manifest:{version:1,lectures:[{...book,videos}]}}]};
  };
  const p=require('../public/studyLocalProcess').createProcessor({appRoot,choose:async()=>files,detect:async()=>({ffmpeg}),run:runner});
  const {folders}=await p.folders(signal,{kind:'files'});
  const plan=()=>p.plan({auto:true,folders},signal);
  const apply=async()=>p.apply({id:(await plan()).id,titles:['力学']},signal);
  const [item]=await apply();
  assert.equal(item.view.videoCount,2);
  assert.throws(()=>batch.validate({version:1,lectures:[item.book]}),/INVALID/);
  const opened=await batch.openBook(item,appRoot,signal,async()=>({questions:[1,2].map(number=>({kind:'exercise',group:1,number}))}));
  assert.deepEqual([...opened.ids.values()].map(v=>v.dir),roots);
  assert(!JSON.stringify(opened.view).includes(path.basename(root)));
  const moved=path.join(left,'移走.mp4');
  await fs.rename(files[1],moved);
  const stale=await batch.openBook(item,appRoot,signal,async()=>({questions:[1,2].map(number=>({kind:'exercise',group:1,number}))}));
  assert.equal(stale.view.videos.length,1);
  assert(stale.view.warnings.some(s=>s.includes('移走') || s.includes('已移动')));
  await fs.rename(moved,files[1]);
  bad='plan';await assert.rejects(plan(),/CHANGED/);
  bad='apply';await assert.rejects(apply(),/CHANGED/);
  bad='failed';const fallback=await apply();assert.equal(fallback[0].view.videoCount,0);assert(fallback.warnings.length);
  bad='';ffmpeg=false;const wordOnly=await plan();
  assert.deepEqual(observed.folders.map(f=>f.videos),[[]]);assert(wordOnly.review[0].includes('FFmpeg'));
  ffmpeg=true;
  const onlyVideos=()=>p.plan({auto:true,folders:folders.slice(1)},signal);
  bad='unmatched';await assert.rejects(onlyVideos(),/CHANGED/);
  bad='';const orphan=await onlyVideos();
  assert.equal(orphan.unmatchedVideos.length,2);assert.equal(cut,0);
  const [{id}]=orphan.unmatchedVideos;
  assert.deepEqual(Object.keys(orphan.unmatchedVideos[0]).sort(),['id','name','quote']);
  assert.equal((await p.resolveEvidence(id,signal)).dir,left);assert.equal(cut,1);
  bad='cut';await assert.rejects(p.resolveEvidence(id,signal),/CHANGED/);
  p.clear();await assert.rejects(p.resolveEvidence(id,signal),/CHANGED/);
});

test('real Python auto imports and delayed cut use only the approved cross-folder files',async t=>{
  const root=await workspace(t);
  const word=path.join(root,'讲义'),dir=path.join(root,'视频');
  await fs.mkdir(word);await fs.mkdir(dir);
  const doc=path.join(word,'privateB.docx'),exam=path.join(word,'试卷.docx'),mp4=path.join(dir,'privateB-T1.mp4');
  const fixture=[
    'import sys,runpy,pathlib,zipfile',
    'sys.path.insert(0,str(pathlib.Path("scripts").resolve()))',
    'h=runpy.run_path("scripts/study_codex.test.py")',
    'h["lecture"](pathlib.Path(sys.argv[1]),h["A"])',
    'h["movie"](pathlib.Path(sys.argv[2]),False)',
    'lines=["一、单选题","12．"+h["B"],"A.不变","B.变大","《测试卷》参考答案","12．A","【详解】电流保持不变。"]',
    'with zipfile.ZipFile(sys.argv[3],"w") as archive:',
    ' content="".join(h["p"](line) for line in lines)',
    ' archive.writestr("word/document.xml","<w:document "+h["NS"]+"><w:body>"+content+"</w:body></w:document>")',
    'print(h["video"].engine())',
  ].join('\n');
  const {stdout}=await promisify(execFile)(path.join(appRoot,'runtime','python','python.exe'),
    ['-I','-B','-X','utf8','-c',fixture,doc,mp4,exam],{cwd:appRoot,timeout:30000,windowsHide:true});
  const {createProcessor,runPython}=require('../public/studyLocalProcess');
  const fingerprint=sha(await fs.readFile(mp4));
  let picked=[doc,mp4],injectTranscript=false;
  const p=createProcessor({appRoot,choose:async()=>picked,detect:async()=>({ffmpeg:stdout.trim(),loggedIn:false}),
    run:async (...args)=>{
      const result=await runPython(...args);
      if(args[1]==='plan' && injectTranscript==='companion'){
        result.unmatchedVideos=[{file:'未命名.mp4',videoFolder:dir,sha256:fingerprint,
          segments:[{index:1,quote:'测量通过小灯泡的电流大小',confidence:1,complete:true,start:0,end:8,firstFrame:0,lastFrame:7.7}]}];
      }else if(args[1]==='plan' && injectTranscript){
        if(result.plan.folders.length){
          const book=result.plan.folders[0].lectures[0];
          book.sources=[{file:path.basename(mp4),videoFolder:dir,sourceSha256:fingerprint,
            clips:[{group:1,label:'T12',ranges:[[0,4]]}]}];
        }
        result.unmatchedVideos=[{file:path.basename(mp4),videoFolder:dir,sha256:fingerprint,
          segments:[{index:2,quote:'求光滑斜面上木块的加速度',confidence:1,complete:true,start:4,end:8,firstFrame:4,lastFrame:7.7}]}];
      }
      return result;
    }});
  async function plan(){
    const {folders}=await p.folders(signal,{kind:'files'});
    return p.plan({auto:true,folders},signal);
  }
  const apply=async draft=>p.apply({id:draft.id,titles:draft.books.map(b=>b.lecture)},signal);
  const normal=await plan();
  assert.equal(normal.books.length,1);
  const [plain]=await apply(normal);
  assert.equal(plain.view.videoCount,1,normal.review.join());
  assert.equal((await batch.openBook(plain,appRoot,signal)).view.videos[0].sha256,fingerprint);
  picked=[mp4];injectTranscript=true;
  const videoOnly=await plan();
  assert.deepEqual(videoOnly.books,[]);
  const [which]=videoOnly.unmatchedVideos;
  assert.deepEqual(await fs.readdir(dir),[path.basename(mp4)]);
  const clip=await p.resolveEvidence(which.id,signal);
  assert.equal(sha(await fs.readFile(clip.file)),clip.digest);
  assert.equal(clip.dir,dir);
  picked=[exam,mp4];
  const papers=await plan();
  assert.equal(papers.books[0].sourceType,'exam');
  const [result]=await apply(papers);
  assert.equal(result.view.videoCount,1);
  const {view}=await batch.openBook(result,appRoot,signal);
  assert.deepEqual(view.questions,[]);
  assert.equal(view.videos[0].number,12);
  assert.equal((await p.resolveEvidence(papers.unmatchedVideos[0].id,signal)).digest,clip.digest);
  assert.equal(sha(await fs.readFile(mp4)),fingerprint);
  await testEvidenceBridge(t,dir,mp4,fingerprint,stdout.trim());
  // A lecture is present, so the ordinary lecture pass did not consider
  // question 12 of the companion exam. Only its video may be added here.
  picked=[doc,exam,path.join(dir,'未命名.mp4')];
  injectTranscript='companion';
  const both=await plan();
  const ref=both.unmatchedVideos[0].id;
  const lookup=wordLookup=>p.plan({id:both.id,wordLookup},signal);
  await assert.rejects(lookup([ref,ref]),/CHANGED/);
  await assert.rejects(lookup(['unknown']),/CHANGED/);
  await assert.rejects(p.plan({id:both.id,wordLookup:[ref],quote:'伪造的试题'},signal),/CHANGED/);
  const revised=await lookup([ref]);
  assert.equal(revised.review.length,0,revised.review.join());
  assert.match(revised.notes[0],/Word 原题匹配.*试卷.*T12/);
  assert.equal(revised.books.find(b=>b.sourceType==='exam').clips.length,1);
  assert.equal(revised.books.find(b=>!b.sourceType).clips.length,0);
  await assert.rejects(lookup([ref]),/CHANGED/);
  await assert.rejects(p.resolveEvidence(ref,signal),/CHANGED/);
  const final=await apply(both);
  const checked=await batch.openBook(final.find(item=>item.book.sourceType==='exam'),appRoot,signal);
  assert.equal(checked.view.videos[0].number,12);
  assert.equal(checked.view.videos[0].sha256,fingerprint);

  assert.deepEqual((await fs.readdir(word)).sort(),[path.basename(doc),path.basename(exam)].sort());
});

// Simulate only the transcript and cloud lookup. Native file selection,
// evidence handles, Python trimming, pre-upload file checks and hashing run
// through the same code paths as an actual desktop import.
async function testEvidenceBridge(t,dir,original,sha256,ffmpeg){
  const {createStudyLan}=require('../public/studyLan');
  const {matchRecordingEvidence}=await import('../shared/studyVideoLookup.js');
  const worker=require('../public/studyLocalProcess');
  const {createProcessor,runPython}=worker;
  const mp4=path.join(dir,'未命名.mp4');
  await fs.rename(original,mp4);
  const quote='如图所示一物体从光滑斜面顶部由静止开始运动，求物体到达底端时的速度大小。';
  const segment={start:0,end:4,firstFrame:0,lastFrame:3.7,complete:true,confidence:.995,quote,index:1};
  let cuts=0,hasVideo=true,requests=0;
  t.mock.method(worker,'createProcessor',settings=>createProcessor({...settings,
    detect:async()=>({ffmpeg,loggedIn:false}),run:async(...args)=>{
      const result=await runPython(...args);
      if(args[1]==='plan')result.unmatchedVideos=[{videoFolder:dir,file:path.basename(mp4),sha256,segments:[segment]}];
      if(args[1]==='cut')cuts++;
      return result;
    }}));
  const id='q-01';
  const bank=[{id,stem:quote,options:['A','B']},{id:'q-02',stem:'另一个选项与题干都完全不同的物理问题'}];
  const bridge=createStudyLan({appRoot,choose:async kind=>{
    assert.equal(kind,'localFiles');
    return [mp4];
  },request:async (endpoint,token,{questions})=>{
    requests++;
    assert.equal(endpoint,'match');
    assert.equal(token,'mock');
    assert.equal(questions.length,1);
    return {matches:[{questionId:id,revision:'a'.repeat(64),review:false,hasVideo}]};
  },share:async()=>assert.fail('no real NAS permitted'),write:async()=>assert.fail('no upload permitted')});
  t.after(()=>bridge.reset());
  const {folders}=await bridge.localFolders({kind:'files'});
  const plan=await bridge.localPlan({auto:true,folders});
  const [{selection}]=matchRecordingEvidence(plan.unmatchedVideos,bank);
  assert.equal(selection.questionId,id);
  const risky=[{quote:'另有其他约束条件并且需要考虑其他情况。'+quote},{quote:'速度为12时'+quote}];
  assert.ok(matchRecordingEvidence(risky,bank).every(r=>!r.selection && r.problem.includes('条件')));
  assert.equal(plan.unmatchedVideos[0].name,'未命名.mp4');
  assert.equal(cuts,0);
  const match=(changes={})=>bridge.folder({token:'mock',selection:{...selection,...changes}});
  const existing=await match();
  assert.equal(existing.rows.length,0);
  assert.match(existing.warnings[0],/已有视频/);
  assert.equal(cuts,0);
  hasVideo=false;
  assert.equal((await match({questionId:'incorrect'})).rows.length,0);
  await assert.rejects(match({evidenceId:'forged'}),/CHANGED/);
  await assert.rejects(bridge.selectAndHash({batchId:existing.batchId,id:'forged'},()=>{}),/FOLDER_INVALID/);
  assert.equal(cuts,0);
  const unrelated=await match({stem:bank[1].stem});
  assert.equal(unrelated.rows.length,0);
  const proof=await match();
  assert.equal(proof.rows[0].questionId,id);
  assert.equal(proof.rows.length,1);
  assert(!JSON.stringify(proof).includes(path.basename(dir)));
  assert.equal(requests,5);
  const hash=await bridge.selectAndHash({batchId:proof.batchId,id:proof.rows[0].id},()=>{});
  assert(hash.bytes>0 && hash.bytes<(await fs.stat(mp4)).size);
  await assert.rejects(bridge.write(hash.id,{questionId:'incorrect'},()=>{}),/ADMIN_REQUIRED/);
  bridge.localClear();
  await assert.rejects(match(),/CHANGED/);
}
