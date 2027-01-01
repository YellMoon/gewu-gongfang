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
}

run().catch(err=>{console.error(err);process.exitCode=1;});
