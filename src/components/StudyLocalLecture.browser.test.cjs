'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const ts=require('typescript');
const {matchRecordingEvidence}=require('../../shared/studyVideoLookup');
const {test}=require('node:test');
const source=fs.readFileSync(path.join(__dirname,'StudyLocalLecture.tsx'),'utf8');
const lib={};
new Function('exports','require',ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020,jsx:ts.JsxEmit.React}}).outputText)(lib,require);
const first={id:'one',folder:'讲义',documents:['动量.docx','期中试卷.docx'],videos:[]};
const second={id:'two',folder:'课堂',documents:[],videos:['录屏001.mp4']};
const opts=[];
global.window={dbService:{
  getTaxonomySystems:subject=>['模型','解题方法','知识点','其他'].map((name,i)=>({name,id:'s'+i,subject})),
  getTaxonomyNodes:id=>[{id:id+'a',name:'力学'}],
}};
function prepare(kind='folders',signal=new AbortController().signal){
  return lib.prepareStudyImport(kind,signal,()=>{},()=>{},(...counts)=>opts.push(counts),()=>{});
}
test('passes all selected material together and applies even a remembered match',async()=>{
  const api=window.studyLan={
    localFolders:async input=>{assert.deepEqual(input,{kind:'folders',recursive:true});return {folders:[first,second],warnings:[]};},
    localPlan:async input=>{
      assert.equal(input.auto,true);assert.equal(input.proofread,true);
      assert.equal(input.taxonomy.taxonomy_nodes.length,3);
      assert.deepEqual(input.folders,[first,second].map(({id,documents,videos})=>({id,documents,videos})));
      return {id:'p',confirm:true,books:[{lecture:'秋季 · 动量',clips:['录屏001']}],review:[]};
    },
    localApply:async input=>{assert.deepEqual(input,{id:'p',titles:['秋季 · 动量']});return {books:[{id:'safe'}],warnings:[]};},
  };
  assert.equal((await prepare()).books[0].id,'safe');
  assert.deepEqual(opts,[[2,1]]);
  api.localFolders=async()=>null;
  assert.equal(await prepare('files'),null);
  const c=new AbortController();c.abort();
  await assert.rejects(prepare('files',c.signal),/CANCELLED/);
  api.localFolders=async()=>({folders:[second],warnings:[]});
  api.localPlan=async()=>({books:[],review:[],unmatchedVideos:[{id:'video'}]});
  window.desktopIdentitySessionProvider={listCloudQuestions:async()=>[]};
  assert.equal((await prepare('files')).hits[0].record.id,'video');
  api.localFolders=async()=>({folders:[],warnings:[]});
  await assert.rejects(prepare('files'),/NO_MATERIAL/);
});
test('query the bank once before Word fallback, send only missed evidence ids, never retry a hit or duplicate',async()=>{
  const a='小车从静止开始做匀加速直线运动，前3秒内位移为18米，求末速度大小。';
  const record=(id,quote)=>({id,name:'录屏.mp4',quote});
  const missed=record('miss',a.replace('18','12'));
  const accepted=record('found',a);
  const order=[];
  window.desktopIdentitySessionProvider={listCloudQuestions:async()=>{
    order.push('cloud');return [{id:'inBank',stem:a}];
  }};
  const book={lecture:'力学',clips:[]};
  window.studyLan={
    localFolders:async()=>({folders:[first,second],warnings:[]}),
    localPlan:async input=>{
      if(input.auto){
        order.push('plan');
        return {id:'secure',books:[book],review:[],unmatchedVideos:[missed,accepted]};
      }
      order.push('word');
      assert.deepEqual(input,{id:'secure',wordLookup:['miss']});
      return {books:[{...book,clips:['录屏.mp4 → T12']}],review:[],notes:['AI 对照画面确认']};
    },
    localApply:async input=>{
      order.push('apply');assert.equal(input.id,'secure');
      return {books:[{id:'book1',videoCount:1}],warnings:[]};
    },
  };
  const outcome=await prepare();
  assert.deepEqual(order,['plan','cloud','word','apply']);
  assert.equal(outcome.books[0].videoCount,1);
  assert.match(outcome.clips[0],/T12/);
  assert.match(outcome.wordNotes[0],/AI/);
  assert.deepEqual(outcome.hits.map(h=>h.record.id),['found']);
  window.desktopIdentitySessionProvider.listCloudQuestions=async()=>{throw Error('offline')};
  order.length=0;
  await prepare();
  assert.deepEqual(order,['plan','apply']);
});
test('visual lookup preserves numerical conditions, rejects ambiguities, duplicates and short evidence',()=>{
  const a='小车从静止开始做匀加速直线运动，前3秒内位移为18米，求末速度大小。';
  const bank=[{id:'a',stem:a},{id:'b',stem:a.replace('18','12')}];
  const query=(quote,rows=bank)=>matchRecordingEvidence([{quote}],rows)[0];
  assert.equal(query(a).selection.questionId,'a');
  assert.equal(query(a.replace('18','12')).selection.questionId,'b');
  assert.ok(query(a.replace('18','16')).problem);
  assert.ok(query('小车从静止开始做匀加速直线运动').problem);
  assert.ok(query(a,[...bank,{id:'c',stem:a}]).problem);
  assert.ok(query('匀加速').problem);
  assert.ok(matchRecordingEvidence([{quote:a},{quote:a}],bank).every(x=>x.problem));
});
