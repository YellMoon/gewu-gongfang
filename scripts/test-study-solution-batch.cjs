'use strict';

// The desktop job uses the cloud's real matching and merging functions.
// Simulate only the Word parser, NAS archive and database, entirely in memory.
const assert = require('node:assert/strict');
const {previewLecture} = require('../cloud-business-api/src/studyLectureImport');
const {mergeLectureQuestion} = require('../cloud-business-api/src/studyLectureMerge');

const stem = '光滑斜面上的小车由静止释放，加速度的方向如何？';
const answer = '沿斜面向下';
const explanation = '重力沿斜面向下的分力产生加速度。';
const session = () => ({authorization:'fixture',authContext:{activeRole:'super_admin',deviceId:'test'}});
const submit = job => job.submit(()=>{}, async()=>assert.fail('A solution source cannot bind videos'));
const incoming = (number, solution=explanation, extra={}) => ({
  candidate:{number,stem,answer,explanation:solution,...extra},
  contentHash:'a'.repeat(64), mediaManifest:[], validation:{status:'accepted',codes:[]},
});

function fixture(lectureJob, initial={}) {
  const original={id:'stable',subject:'物理',status:'published',stem,answer,explanation:null,
    has_video:true,video_revision:'7',videoSha256:'7'.repeat(64),content_version:'1',
    lecturePlacements:[{lecture:'平面运动',kind:'example',number:5,group:1}],...initial};
  const state={bank:structuredClone(original),archives:[],writes:0,checks:0,original};
  const query=async()=>({rows:[state.bank]});
  state.job=(sourceType,candidates,options={})=>{
    const folder={sourceType,sourceFileName:sourceType+'.docx',bytes:new Uint8Array([1,2,3]),
      warnings:[],questions:[],videos:[]};
    const mediaBytes=candidates.map((_,i)=>[i]);
    let archive;
    const parseFromWord=async input=>{
      assert.equal(input.sourceType,sourceType);
      assert.equal(input.bytes,folder.bytes);
      return {candidates,mediaBytes};
    };
    const createFromParsed=async input=>{
      assert.equal(input.sourceType,'lecture');
      assert.deepEqual(input.metadata,{studyLecture:true,studySolutionsOnly:true,importFormat:sourceType,studySolutionTargets:[original.id]});
      assert.equal(input.sourceFileName,folder.sourceFileName);
      assert.equal(input.bytes,folder.bytes);
      archive=input.parsed;
      assert.deepEqual(archive.mediaBytes,archive.candidates.map(c=>mediaBytes[candidates.indexOf(c)]));
      state.archives.push(archive);
      return {taskId:'question_import_task_solutions',status:'candidates_ready',
        sourceStorageState:'verified',mediaStorageState:'verified'};
    };
    async function fetch(url, request) {
      assert.equal(request.headers.Authorization,session().authorization);
      const body=JSON.parse(request.body);
      const action=url.split('/').at(-1);
      let matches;
      if(action==='preview'){
        assert.equal(body.studySolutionsOnly,true);
        matches=await previewLecture({...body,tenantId:'t',query});
        if(body.verify) {
          state.checks++;
          state.checkedNumbers=body.candidates.map(c=>c.candidate.number);
          if(state.stale) matches[0]={itemIndex:0,action:'review',problem:'回读时解析缺失'};
        } else if (state.badPreview) matches[0]={...matches[0],...state.badPreview};
      } else {
        assert.equal(action,'apply','solution sources must not write placements');
        assert.equal(body.taskId,'question_import_task_solutions');
        matches=await previewLecture({tenantId:'t',query,candidates:archive.candidates,studySolutionsOnly:true});
        for (const match of matches) {
          assert.equal(match.action,'fill');
          assert.equal(match.questionId,original.id);
          assert.equal(match.fillAnswer,false);
          assert.equal(match.fillExplanation,true);
          const merged=mergeLectureQuestion(state.bank,archive.candidates[match.itemIndex].candidate,true);
          assert.deepEqual(merged.filled,['explanation']);
          state.bank={...merged.question,content_version:String(++state.writes+1)};
        }
        if(state.badApply) Object.assign(matches[0],state.badApply);
      }
      return {ok:true,json:async()=>({ok:true,matches})};
    }
    return lectureJob(folder,{session,client:{parseFromWord,createFromParsed,
      prepareDrafts:async taskId=>({taskId,status:'drafts_prepared'})},fetch,...options});
  };
  return state;
}

async function standalone(lectureJob, sourceType, options={}) {
  const {applyImportLabels}=require('../shared/questionImportMetadata');
  const video={kind:'exercise',number:12,group:1,id:'video-12',file:'第12题.mp4',sha256:'d'.repeat(64)};
  const folder={sourceType,sourceFileName:'2026年杭州高二上学期期末试卷.docx',bytes:Uint8Array.of(1,2),batchId:'local',
    warnings:[],questions:[],videos:options.video?[video]:[]};
  const parsed={sourceSha256:'b'.repeat(64),candidates:[
    incoming(1,'这不是题目',{stem:'知识点一 牛顿第二定律',lecture_needs_review:true}),
    incoming(12)],mediaBytes:[[],[Uint8Array.of(1)]]};
  const state={bank:[],creates:0,archives:0,preparations:0,uploaded:0,checks:0,drafts:[],defer:options.defer};
  if(options.mixed){
    parsed.candidates.push(incoming(16,'磁通量发生变化。',{stem:'问闭合线圈中何时产生感应电流？',answer:'磁通量变化时'}));
    parsed.mediaBytes.push([Uint8Array.of(2)]);
    if(options.duplicateNumber)parsed.candidates[2].candidate.number=12;
    if(options.duplicateVideo)folder.videos.push({...video,id:'duplicate-12'});
    if(options.known){
      const item=options.known==='same'?1:2;
      state.bank.push({id:'existing',...parsed.candidates[item].candidate,explanation:null,subject:'物理',
        status:'published',content_version:'1',video_revision:'0',has_video:false,videoSha256:null});
    }
  }
  state.fills=0;
  const query=async()=>({rows:state.bank});
  const fetch=async(url,request)=>{
    const body=JSON.parse(request.body);
    if(options.mixed && url.endsWith('/apply')){
      assert.equal(body.taskId,'question_import_task_companion');
      const matches=await previewLecture({query,tenantId:'t',candidates:state.solutions,studySolutionsOnly:true});
      assert.equal(matches.length,1);assert.equal(matches[0].action,'fill');
      state.bank[0]={...mergeLectureQuestion(state.bank[0],state.solutions[0].candidate,true).question,content_version:'2'};
      state.fills++;
      return {ok:true,json:async()=>({ok:true,matches})};
    }
    assert.ok(url.endsWith('/preview'),'ordinary exams cannot call lecture apply or placements');
    if(!options.mixed)assert.equal(body.studySolutionsOnly,undefined);
    if(body.verify)state.checks++;
    return {ok:true,json:async()=>({ok:true,matches:await previewLecture({...body,query,tenantId:'t'})})};
  };
  const client={
    parseFromWord:async input=>{assert.equal(input.sourceType,sourceType);return parsed;},
    list:async()=>state.task?[structuredClone(state.task)]:[],
    createFromParsed:async (input,controls)=>{
      if(input.metadata.studySolutionsOnly){
        assert.ok(options.mixed && options.known);
        assert.equal(input.metadata.studyLecture,true);
        assert.deepEqual(input.metadata.studySolutionTargets,['existing']);
        state.solutions=input.parsed.candidates;
        assert.deepEqual(state.solutions,[parsed.candidates[options.known==='same'?1:2]]);
        return {taskId:'question_import_task_companion',status:'candidates_ready',
          sourceStorageState:'verified',mediaStorageState:'verified'};
      }
      state.archives++;
      assert.equal(input.metadata.studyPaperVideoScope,options.mixed?'1':undefined);
      assert.equal(typeof controls.awaitArchive,'function');
      assert.equal(input.metadata.sourceArchive,undefined);
      assert.equal(input.sourceType,sourceType==='exam'?'exam':'lecture');
      assert.equal(input.metadata.importFormat,sourceType);
      assert.equal(input.metadata.studyLecture,undefined);
      assert.equal(input.metadata.studySolutionsOnly,undefined);
      assert.deepEqual(input.metadata.studyPaperIndices,[1]);
      assert.deepEqual(input.parsed.candidates,[parsed.candidates[1]]);
      assert.deepEqual(input.parsed.mediaBytes,[parsed.mediaBytes[1]]);
      if(sourceType==='exam'){
        assert.equal(input.metadata.grade,'高二');
        assert.equal(input.metadata.year,'2026-2027');
        assert.equal(input.metadata.semester,'上学期');
        assert.equal(input.metadata.region,'杭州');
        assert.equal(input.metadata.exam_type,'期末考试');
      }else assert.equal(input.metadata.exam_type,undefined);
      state.task={taskId:'question_import_task_paper',sourceFileName:input.sourceFileName,sourceType:input.sourceType,
        metadata:input.metadata,status:'candidates_ready',sourceStorageState:'verified',mediaStorageState:options.badMedia?'queued':'verified',
        items:[{itemId:'item-12',itemIndex:0,contentHash:'c'.repeat(64),status:'accepted',
          candidate:applyImportLabels(input.parsed.candidates[0].candidate,input.metadata,input.sourceType)}]};
      if(options.multipart && state.archives===1){
        state.task.metadata={...input.metadata,sourceArchive:{version:1,parts:[]}};
        state.task.status='awaiting_source_storage';
        state.task.mediaStorageState='queued';
        throw Error('part-interrupted');
      }
      if(options.multipart){
        state.task.mediaTargets=[{storageState:'verified'}];
        await controls.awaitArchive(state.task.taskId,1);
      }
      return structuredClone(state.task);
    },
    read:async taskId=>{assert.equal(taskId,state.task.taskId);return structuredClone(state.task);},
    prepareDrafts:async taskId=>{
      if(taskId==='question_import_task_companion')return {taskId,status:'drafts_prepared'};
      assert.equal(taskId,state.task.taskId);state.preparations++;
      state.task.status='drafts_prepared';state.task.items[0].status='draft_prepared';
      if(options.loseResponse)throw Error('lost-response');
      return structuredClone(state.task);
    },
  };
  state.sync=()=>{
    const q=state.drafts[0];
    state.bank.push({...q,id:'stable-12',stem:q.content,has_video:false,status:'published',content_version:'1',video_revision:'0',videoSha256:null});
    state.task.items[0].status='submitted';state.task.status='submitted';
  };
  const createDraft=async(db,question)=>{
    assert.equal(question.import_task_id,state.task.taskId);assert.equal(question.import_item_id,'item-12');
    assert.equal(question.import_content_hash,'c'.repeat(64));assert.equal(question.import_item_index,0);
    assert.equal(question.answer,answer);assert.equal(question.analysis,explanation);
    if(sourceType==='exam')assert.equal(question.source,'2026年杭州高二上学期期末试卷');
    state.creates++;state.drafts.push(question);
    if(!state.defer)state.sync();
  };
  const upload=async(id,clip)=>{
    assert.equal(id,options.known==='same'?'existing':'stable-12');assert.equal(clip.batchId,'local');assert.equal(clip.id,video.id);
    if(options.known==='same')assert.equal(state.fills,1);
    else assert.equal(state.task.status,'submitted');
    state.uploaded++;
    Object.assign(state.bank.find(q=>q.id===id),{has_video:true,video_revision:'1',videoSha256:options.badVideo?'8'.repeat(64):video.sha256});
  };
  state.run=async(extra={})=>{
    const job=lectureJob(folder,{session,client,fetch,db:{getAllQuestions:()=>state.drafts},createDraft,
      importPaper:!options.mixed,wait:async()=>{},...extra});
    const plan=await job.prepare();
    assert.equal(plan.rows[0].action,'review');
    return job.submit(()=>{},upload);
  };
  return state;
}

async function run() {
  const {lectureJob,solutionIndex}=await import('../src/services/studyLecture.mjs');
  {
    // The unrelated item shares the lecture's question number. Only the
    // second candidate matches the original. Its media index must survive.
    const state=fixture(lectureJob);
    const exam=[incoming(5,'由欧姆定律可得。',{stem:'求电阻两端的电压',answer:'零'}),incoming(12)];
    const job=state.job('exam',exam);
    const {rows}=await job.prepare();
    assert.deepEqual(rows.map(r=>r.action),['review','fill']);
    assert.equal(rows[1].label,'第12题');
    assert.equal(rows[1].fillExplanation,true);
    assert.equal(rows[1].fillAnswer,false);
    const result=await submit(job);
    assert.equal(result.rows[1].itemIndex,1);
    assert.deepEqual([result.checked,result.unverified,result.added,result.verified,result.bound],[1,0,0,0,0]);
    assert.deepEqual(state.checkedNumbers,[12]);
    assert.deepEqual(state.archives[0].candidates,[exam[1]]);
    assert.deepEqual(state.bank,{...state.original,content_version:'2',explanation});
    assert.equal((await submit(job)).checked,1);
    const retry=state.job('exam',exam);
    assert.equal((await retry.prepare()).rows[1].action,'keep');
    assert.equal((await submit(retry)).checked,1);
    assert.equal(state.checks,3);
    assert.equal(state.archives.length,1);
    assert.equal(state.writes,1);
  }
  {
    const state=fixture(lectureJob,{answer:null});
    const job=state.job('topic',[incoming(8)]);
    assert.equal((await job.prepare()).rows[0].action,'fill');
    state.stale=true;
    const failed=await submit(job);
    assert.equal(failed.checked,0);
    assert.equal(failed.unverified,1);
    assert.equal(failed.rows[0].outcome,'完工核验未通过');
    assert.equal(state.bank.answer,null);
    assert.equal(state.bank.explanation,explanation);
    state.stale=false;
    assert.equal((await submit(job)).checked,1);
    assert.equal(state.writes,1);
  }
  {
    const state=fixture(lectureJob,{explanation:'保留教师的历史解析'});
    const job=state.job('topic',[incoming(1)]);
    assert.equal((await job.prepare()).rows[0].action,'review');
    assert.equal((await submit(job)).checked,0);
    assert.equal(state.archives.length,0);
    assert.deepEqual(state.bank,state.original);
  }
  for (const conflict of [true,false]) {
    const state=fixture(lectureJob), index=solutionIndex();
    const documents=[['topic',[incoming(3)]],['exam',[incoming(7,conflict?'由受力图可以判断。':explanation)]]];
    for (const [format,items] of documents) {
      const scan=state.job(format,items,{solutionIndex:index,collectOnly:true});
      assert.equal((await scan.prepare()).rows[0].action,'fill');
      await assert.rejects(submit(scan),/STUDY_LAN_LECTURE_INVALID/);
    }
    assert.equal(state.archives.length,0);
    const actions=[];
    for (const [format,items] of documents) {
      const job=state.job(format,items,{solutionIndex:index});
      actions.push((await job.prepare()).rows[0].action);
      await submit(job);
    }
    assert.deepEqual(actions,conflict?['review','review']:['fill','keep']);
    assert.equal(state.writes,conflict?0:1);
    assert.equal(state.archives.length,state.writes);
    if (conflict) assert.deepEqual(state.bank,state.original);
  }
  for (const bad of [{action:'create'},{fillAnswer:true},{fillExplanation:false}]) {
    const state=fixture(lectureJob);
    state.badPreview=bad;
    const job=state.job('exam',[incoming(1)]);
    assert.equal((await job.prepare()).rows[0].action,'review');
    await submit(job);
    assert.equal(state.archives.length,0);
  }
  for (const bad of [{questionId:'wrong'},{action:'create'},{fillAnswer:true},{fillExplanation:false}]) {
    const state=fixture(lectureJob);
    state.badApply=bad;
    const job=state.job('topic',[incoming(3)]);
    await job.prepare();
    await assert.rejects(submit(job),/STUDY_LAN_LECTURE_INVALID/);
  }
  console.log('Solution-only jobs passed: different numbering, selective intake, conflicts, replay and readback.');
  for (const type of ['topic','exam']) {
    const state=await standalone(lectureJob,type,{video:true});
    const result=await state.run();
    assert.equal(result.checked,1);
    assert.equal(result.queued,0);
    assert.equal(result.bound,1);
    assert.equal(result.failed,0);
    assert.equal(state.checks,2);
    assert.equal((await state.run()).checked,1);
    assert.deepEqual([state.archives,state.preparations,state.creates,state.uploaded],[1,1,1,1]);
  }
  {
    const state=await standalone(lectureJob,'exam',{badMedia:true});
    await assert.rejects(state.run(),/STUDY_LECTURE_ARCHIVE/);
    assert.deepEqual([state.preparations,state.creates],[0,0]);
  }
  {
    const state=await standalone(lectureJob,'topic',{multipart:true});
    await assert.rejects(state.run(),/part-interrupted/);
    assert.equal((await state.run()).checked,1);
    assert.deepEqual([state.archives,state.preparations,state.creates],[2,1,1]);
  }
  {
    const state=await standalone(lectureJob,'topic',{badVideo:true,video:true});
    const result=await state.run();
    assert.deepEqual([result.checked,result.failed,result.bound],[1,1,0]);
  }
  {
    const state=await standalone(lectureJob,'exam',{video:true,loseResponse:true,defer:true});
    await assert.rejects(state.run(),/lost-response/);
    assert.equal((await state.run()).queued,1);
    assert.equal((await state.run()).queued,1);
    assert.deepEqual([state.archives,state.preparations,state.creates,state.uploaded],[1,1,1,0]);
    state.sync();
    assert.equal((await state.run()).bound,1);
    assert.deepEqual([state.archives,state.preparations,state.creates,state.uploaded],[1,1,1,1]);
  }
  for(const type of ['exam','topic']){
    const state=await standalone(lectureJob,type,{mixed:true,known:'other',video:true});
    const index=solutionIndex();
    await assert.rejects(state.run({solutionIndex:index,collectOnly:true}),/STUDY_LAN_LECTURE_INVALID/);
    assert.deepEqual([state.fills,state.archives,state.uploaded],[0,0,0]);
    const result=await state.run({solutionIndex:index});
    assert.deepEqual(result.rows.map(row=>row.action),['review','create','fill']);
    assert.deepEqual([result.checked,result.bound,result.queued,result.failed],[2,1,0,0]);
    assert.deepEqual([state.fills,state.archives,state.creates,state.uploaded],[1,1,1,1]);
    assert.equal(state.bank[0].explanation,'磁通量发生变化。');
    await state.run();
    assert.deepEqual([state.fills,state.archives,state.creates,state.uploaded],[1,1,1,1]);
  }
  {
    const state=await standalone(lectureJob,'exam',{mixed:true,known:'same',video:true});
    const result=await state.run();
    assert.deepEqual(result.rows.map(row=>row.action),['review','fill','review']);
    assert.equal(result.rows[1].fillExplanation,true);
    assert.deepEqual([result.checked,result.bound,state.archives,state.creates],[1,1,0,0]);
  }
  for(const settings of [{duplicateNumber:true},{duplicateVideo:true}]){
    const state=await standalone(lectureJob,'topic',{mixed:true,video:true,...settings});
    const result=await state.run();
    assert.deepEqual([result.checked,state.archives,state.creates,state.uploaded],[0,0,0,0]);
  }
  {
    const state=await standalone(lectureJob,'exam',{mixed:true,known:'same',video:true});
    const index=solutionIndex();
    index.reject('existing');
    await state.run({solutionIndex:index});
    assert.deepEqual([state.fills,state.archives,state.uploaded],[0,0,0]);
  }
  {
    const state=await standalone(lectureJob,'exam',{mixed:true,video:true,defer:true,loseResponse:true});
    await assert.rejects(state.run(),/lost-response/);
    state.task.metadata.studyPaperIndices=[2]; // not approved by the clip scope
    await assert.rejects(state.run(),/STUDY_LAN_LECTURE_INVALID/);
    state.task.metadata.studyPaperIndices=[1];
    delete state.task.metadata.studyPaperVideoScope;
    assert.equal((await state.run()).queued,1);
    assert.deepEqual([state.archives,state.creates,state.uploaded],[1,0,0]);
    state.task.metadata.studyPaperVideoScope='1';
    assert.equal((await state.run()).queued,1);
    assert.equal((await state.run()).queued,1);
    assert.deepEqual([state.archives,state.creates,state.uploaded],[1,1,0]);
    state.sync();
    const result=await state.run();
    assert.deepEqual([result.checked,result.bound,state.archives,state.creates],[1,1,1,1]);
    assert.deepEqual(result.rows.map(row=>row.action),['review','keep','review']);
  }
  console.log('Companion videos passed: existing explanation fills, scoped missing questions, collection only, duplicates, conflicts and retry.');
  console.log('Standalone exams and topic collections passed: media alignment, native draft replay, source labels, skipped notes and verified video mapping.');
}

run().catch(err=>{console.error(err);process.exitCode=1;});
