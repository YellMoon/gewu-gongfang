'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const express=require('express');
const {studyFixture}=require('./studyFixture.testHelper');
const {registerStudyPortal}=require('./studyPortal');
const {createQuestionAuthorityService}=require('./questionAuthorityService');
const {desktopCandidateRows,createQuestionImportTaskRepository}=require('./questionImportTaskRepository');
const {applyImportLabels}=require('../../shared/questionImportMetadata');
const {randomUUID}=require('node:crypto');

const candidate=(stem,answer,extra={})=>({candidate:{stem,answer,...extra},validation:{status:'accepted',codes:[]},
  mediaManifest:[],contentHash:'a'.repeat(64)});
const doc=text=>({type:'doc',content:text?[{type:'paragraph',content:[{type:'text',text}]}]:[]});
const rich={version:1,type:'question-document',sections:{stem:doc('小车的加速度如何变化'),options:[],subQuestions:[],
  answer:doc('A'),analysis:doc('')}};
rich.sections.options=[{id:'o1',label:'A',isCorrect:true,content:doc('先增大后减小')},
  {id:'o2',label:'B',isCorrect:false,content:doc('先减小后增大')}];
rich.sections.stem.content.push({type:'image',attrs:{assetKey:'plot.png',src:'question-asset://plot.png',alt:'图'}});
const hash='a'.repeat(64);
const diagram=candidate('ignored','ignored',{rich_content:rich,assets:[{assetIndex:0,assetType:'image',fileName:'plot.png',
  mimeType:'image/png',sizeBytes:5,contentHash:hash}]});
diagram.mediaManifest=[{sha256:hash,bytes:5,mimeType:'image/png'}];
const items=[candidate('斜面上的小球匀速运动','平衡'),diagram,candidate('计算弹簧储存的能量','动能与重力势能之和')];
const taskId='question_import_task_study01';
async function prepare(db){
  await db.exec(`RESET ROLE;
    ALTER TABLE business.questions ADD COLUMN question_type text, ADD COLUMN difficulty integer, ADD COLUMN created_by_account_id text,
      ADD COLUMN taxonomy_json jsonb DEFAULT '{}',ADD COLUMN has_formula boolean DEFAULT false,
      ADD COLUMN source text,ADD COLUMN exam_year text,ADD COLUMN grade text,ADD COLUMN semester text,ADD COLUMN exam_type text,
      ADD COLUMN region text,ADD COLUMN school text,ADD COLUMN subject_id text,ADD COLUMN chapter_id text,ADD COLUMN edit_status text,
      ADD COLUMN has_image boolean DEFAULT false,ADD COLUMN difficulty_coefficient numeric,
      ADD COLUMN metadata_labels jsonb DEFAULT '{}',ADD COLUMN school_ids jsonb DEFAULT '[]',ADD COLUMN organization_type text,ADD COLUMN updated_at timestamptz;
    ALTER TABLE business.question_contents ADD COLUMN version integer DEFAULT 1,ADD COLUMN content_hash text;
    UPDATE business.questions SET source='旧题',difficulty=5,taxonomy_json='{"knowledgePointIds":["p"]}' WHERE id='q2';
    UPDATE business.question_contents SET answer=null,explanation='保留解析' WHERE question_id='q2';
    CREATE TABLE business.question_assets(id text,tenant_id text,question_id text,asset_type text,file_name text,mime_type text,size_bytes bigint,
      storage_object_id text,storage_object_version integer,content_hash text,state text,deleted boolean DEFAULT false);
    CREATE TABLE business.question_import_tasks(task_id text,tenant_id text,account_id text,source_type text,source_file_name text,
      status text,phase text,processing_location text,request_hash text,metadata_json jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
    CREATE TABLE business.import_source_objects(import_task_id text,storage_state text);
    CREATE TABLE business.question_import_items(item_id text,import_task_id text,item_index int,content_hash text,candidate_json jsonb,
      validation_json jsonb,media_manifest_json jsonb,status text,updated_at timestamptz DEFAULT now());
    CREATE TABLE business.question_import_media_objects(import_task_id text,item_index int,media_id text,storage_state text,storage_task_id text,
      asset_index int,expected_sha256 text,mime_type text,expected_bytes bigint,object_id text,object_version integer);
    CREATE TABLE business.storage_task_receipts(task_id text);
    INSERT INTO business.question_import_tasks(task_id,tenant_id,account_id,source_type,source_file_name,status,phase,processing_location,request_hash,metadata_json)
      VALUES ('${taskId}','t','teacher','lecture','test.docx','candidates_ready','candidates_ready','desktop','${hash}','{"studyLecture":true}');
    INSERT INTO business.import_source_objects VALUES ('${taskId}','verified');
    INSERT INTO business.question_import_media_objects VALUES ('${taskId}',1,'m','verified','st',0,'${hash}','image/png',5,'obj_img',1);
    GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA business TO gewu_cloud_schedule_reader;
    SET ROLE gewu_cloud_schedule_reader;`);
  const normalized=desktopCandidateRows(items.map(item=>({...item,candidate:applyImportLabels(item.candidate)})),randomUUID);
  for(const item of normalized) {
    await db.query(`INSERT INTO business.question_import_items VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,'accepted')`,
      [item.itemId,taskId,item.itemIndex,item.contentHash,JSON.stringify(item.candidate),JSON.stringify(item.validation),JSON.stringify(item.mediaManifest)]);
  }
  const repo=createQuestionImportTaskRepository({query:(sql,values)=>db.query(sql,values)});
  const prepared=await repo.prepareDrafts({tenantId:'t',actor:{accountId:'teacher',roles:['super_admin']},taskId});
  assert.deepEqual(prepared.items.map(row=>row.itemIndex),[0,1,2]);
}
async function test(){
  const {db,options}=await studyFixture();
  const app=express(); app.use(express.json());
  const service=createQuestionAuthorityService({query:options.query,transaction:fn=>db.transaction(tx=>fn((sql,args)=>tx.query(sql,args)))});
  let checks=0, changeBeforeRead=false;
  registerStudyPortal({...options,app,questionAuthority:service,desktopContext:async req=>({accountId:'teacher',roles:[req.get('authorization')]}),
    query:async(sql,params)=>{
      if (sql.includes('AS "videoSha256"')) {
        checks++;
        if (changeBeforeRead) {
          await db.query("UPDATE business.study_questions SET video_revision=video_revision+1 WHERE tenant_id='t'");
          changeBeforeRead=false;
        }
      }
      return options.query(sql,params);
    }
  });
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  const post=async(path,body,role='super_admin')=>{
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/business/study/lecture/'+path,{
      method:'POST',headers:{authorization:role,'content-type':'application/json'},body:JSON.stringify(body)});
    return {status:res.status,...await res.json()};
  };
  try{
    await prepare(db);
    assert.equal((await post('preview',{candidates:items},'teacher')).status,403);
    assert.equal((await post('apply',{taskId},'student')).status,403);
    assert.equal((await post('status',{taskId},'student')).status,403);
    for (const field of ['account_id','tenant_id']) {
      await db.exec(`UPDATE business.question_import_tasks SET ${field}='other'`);
      assert.equal((await post('status',{taskId})).status,404);
      assert.equal((await post('apply',{taskId})).status,409);
      await db.exec(`UPDATE business.question_import_tasks SET ${field}='${field==='account_id'?'teacher':'t'}'`);
    }
    const state=(await post('status',{taskId})).task;
    assert.deepEqual(state,{taskId,status:'drafts_prepared',sourceStorageState:'verified',
      mediaCount:1,verifiedCount:1,mediaStorageState:'verified'});
    await db.exec("UPDATE business.question_import_tasks SET status='awaiting_source_storage';UPDATE business.question_import_media_objects SET storage_state='queued'");
    assert.equal((await post('status',{taskId})).task.verifiedCount,0);
    await db.exec("UPDATE business.question_import_media_objects SET storage_state='verified'");
    assert.equal((await post('status',{taskId})).task.status,'candidates_ready');
    await db.exec("UPDATE business.question_import_tasks SET status='drafts_prepared'");
    const initial=await post('preview',{candidates:items});
    assert.deepEqual(initial.matches.map(row=>row.action),['fill','create','create']);
    const formula=structuredClone(diagram);
    const missingGroup=structuredClone(diagram);
    missingGroup.candidate.drawing_needs_review=true;
    const reviewGroup=await post('preview',{candidates:[missingGroup]});
    assert.equal(reviewGroup.matches[0].action,'review');
    assert.match(JSON.stringify(reviewGroup.matches[0]),/Word/);
    const badGlyph=candidate('q\uF071','A');
    const glyphPreview=await post('preview',{candidates:[badGlyph]});
    assert.equal(glyphPreview.matches[0].action,'review');
    assert.match(glyphPreview.matches[0].problem,/Symbol/);
    const attrs={id:'formula-1',canonicalLatex:'m v',sourceFormat:'mathtype',conversionStatus:'complete',
      displayMode:'inline',previewRef:'word/media/image203.wmf'};
    formula.candidate.rich_content.sections.stem.content[0].content.push({type:'formula',attrs});
    const thumbnail=await post('preview',{candidates:[formula]});
    assert.equal(thumbnail.matches[0].action,'create');
    attrs.conversionStatus='failed';
    const invalid=await post('preview',{candidates:[formula,items[2]]});
    assert.deepEqual(invalid.matches.map(row=>row.action),['review','create']);
    await db.exec("UPDATE business.question_import_tasks SET metadata_json='{}'");
    assert.equal((await post('apply',{taskId})).status,409,'ordinary manual drafts must never be auto-submitted');
    assert.equal((await post('status',{taskId})).status,404);
    await db.exec(`UPDATE business.question_import_tasks SET metadata_json='{"studyLecture":true}'`);
    assert.equal((await post('apply',{taskId:'question_import_task_other'})).status,409);
    const apply=()=>service.applyStudyLecture({tenantId:'t',actor:{accountId:'teacher',roles:['super_admin']},taskId});
    await assert.rejects(apply(),/CLOUD_QUESTION_UNAVAILABLE/);
    assert.equal((await db.query("SELECT answer FROM business.question_contents WHERE question_id='q2'")).rows[0].answer,null);
    await db.exec("INSERT INTO business.storage_task_receipts VALUES ('st')");
    const result=await apply();
    assert.deepEqual(result.map(row=>row.action),['fill','create','create']);
    assert.ok(result.every(row=>row.questionId && row.revision && !row.hasVideo));
    const found=(await db.query("SELECT q.source,q.difficulty,q.taxonomy_json,c.answer,c.explanation,c.version FROM business.questions q JOIN business.question_contents c ON q.id=c.question_id WHERE q.id='q2'")).rows[0];
    assert.deepEqual(found,{source:'旧题',difficulty:5,taxonomy_json:{knowledgePointIds:['p']},answer:'平衡',explanation:'保留解析',version:2});
    assert.equal((await db.query('SELECT count(*)::int n FROM business.question_assets')).rows[0].n,1);
    assert.equal((await db.query('SELECT count(*)::int n FROM business.study_questions')).rows[0].n,0);
    assert.equal((await db.query('SELECT status FROM business.question_import_tasks')).rows[0].status,'submitted');
    const replay=await post('apply',{taskId});
    assert.deepEqual(replay.matches.map(row=>row.action),['keep','keep','keep']);
    assert.deepEqual(replay.matches.map(row=>row.revision),result.map(row=>row.revision));
    const conflict=await post('preview',{candidates:[candidate('斜面上的小球匀速运动','失衡'),candidate('另一道题','答案',{formulas:[{conversion_status:'failed'}]}),diagram]});
    assert.deepEqual(conflict.matches.map(row=>row.action),['review','review','keep']);
    const dup=await post('preview',{candidates:[items[0],items[0]]});
    assert.deepEqual(dup.matches.map(row=>row.action),['keep','review']);
    assert.equal(dup.matches[1].duplicateOf,0);
    const differing=await post('preview',{candidates:[items[0],candidate(items[0].candidate.stem,'另一个答案')]});
    assert.deepEqual(differing.matches.map(row=>row.action),['review','review']);
    assert.ok(differing.matches.every(row=>row.duplicateOf===undefined));
    const ambiguous=await post('preview',{candidates:[candidate('手工输入的序号','甲',{lecture_needs_review:true})]});
    assert.match(ambiguous.matches[0].problem,/知识点/);
    const {validateChoiceQuestionStructure:validate}=require('./questionChoiceStructure');
    const graph=doc('选择下列关系图像（　）');
    const figure={type:'image',attrs:{assetKey:hash,src:'question-asset://'+hash}};
    graph.content.push({type:'paragraph',content:[figure]});
    const graphic={type:'多选题',options:[],answer:'BD',richContent:{sections:{stem:graph}}};
    assert.ok(validate(graphic).valid);
    assert.ok(!validate({...graphic,answer:'E'}).valid);
    assert.ok(!validate({...graphic,options:['A']}).valid);
    assert.ok(!validate({...graphic,richContent:{sections:{stem:doc('看图（ ）')}}}).valid);
    graph.content[0]=doc('解答下列问题').content[0];
    assert.ok(!validate(graphic).valid);
    const parts={answer:'D B E',options:[],sub_questions:[{}, {}, {}]};
    assert.equal(applyImportLabels(parts,{},'lecture').type,'解答题');
    const similar=await post('preview',{candidates:[candidate('斜面上的小球匀速运动','平衡',{options:['不同选项']})]});
    assert.equal(similar.matches[0].action,'review');
    // The same lecture was prepared twice before the other transaction committed.
    await db.exec(`UPDATE business.question_import_tasks SET status='drafts_prepared';
      UPDATE business.question_import_items SET status='draft_prepared',validation_json=validation_json-'studyQuestionId';
      UPDATE business.question_contents SET answer='保留新答案' WHERE question_id='q2'`);
    const late=await apply();
    assert.deepEqual(late.map(row=>row.action),['review','keep','keep']);
    assert.equal((await db.query("SELECT count(*)::int n FROM business.question_import_items WHERE status='draft_prepared'")).rows[0].n,0);
    assert.deepEqual((await apply()).map(row=>row.action),['review','keep','keep']);
    const qid=result[1].questionId;
    const before=(await db.query('SELECT rich_content_json,options_json FROM business.question_contents WHERE question_id=$1',[qid])).rows[0];
    // Existing question with a missing answer, an approved version and a video.
    await db.query(`UPDATE business.question_contents SET answer=null,rich_content_json=jsonb_set(rich_content_json,'{sections,answer}',$2::jsonb)
      WHERE question_id=$1`,[qid,JSON.stringify(doc(''))]);
    await db.query(`INSERT INTO business.study_questions(tenant_id,question_id,shared,shared_version,video_key,video_bytes,video_chunks)
      SELECT tenant_id,question_id,true,updated_at,$2,1024,'[{}]' FROM business.question_contents WHERE question_id=$1`,[qid,hash]);
    await db.exec(`UPDATE business.question_import_tasks SET status='drafts_prepared';
      UPDATE business.question_import_items SET status='draft_prepared',validation_json=validation_json-'studyQuestionId' WHERE item_index=1;
      UPDATE business.question_import_media_objects SET media_id='different',object_id='obj_new'`);
    const again=await apply();
    assert.equal(again[1].action,'fill');
    assert.equal(again[1].hasVideo,true);
    const after=(await db.query(`SELECT c.answer,c.rich_content_json,c.options_json,v.shared AND v.shared_version=c.updated_at AS visible,v.video_key
      FROM business.question_contents c JOIN business.study_questions v USING (tenant_id,question_id) WHERE question_id=$1`,[qid])).rows[0];
    assert.equal(after.visible,false,'new answers require fresh owner approval before student access');
    assert.equal(after.video_key,hash);
    assert.equal(after.answer,'A');
    assert.deepEqual(after.options_json,before.options_json);
    assert.deepEqual(after.rich_content_json,before.rich_content_json);
    assert.deepEqual((await db.query('SELECT storage_object_id FROM business.question_assets')).rows,[{storage_object_id:'obj_img'}]);
    const placements=[
      {lecture:'2025年秋季高二同步讲义 · 动量专题',kind:'exercise',number:5,group:1},
      {lecture:'2026届选考复习讲义 · 动量专题',kind:'example',number:3,group:1},
    ];
    const attached=await post('placements',{rows:[{questionId:qid,revision:again[1].revision,placements}]});
    assert.equal(attached.verified,2);
    const plain=await post('preview',{candidates:items});
    assert.equal(checks,0);
    assert.ok(plain.matches.every(m=>!('videoSha256' in m || 'lecturePlacements' in m)));
    const request={candidates:items,verify:true};
    for (const role of ['teacher','student']) assert.equal((await post('preview',request,role)).status,403);
    assert.equal(checks,0);
    const read=await post('preview',request);
    assert.equal(checks,1);
    assert.deepEqual(read.matches[0],plain.matches[0]); // conflicting answer has no verified target
    assert.deepEqual(read.matches[1],{...plain.matches[1],lecturePlacements:placements,videoSha256:hash});
    assert.deepEqual(read.matches[2],{...plain.matches[2],lecturePlacements:[],videoSha256:null});
    changeBeforeRead=true;
    const changed=await post('preview',request);
    assert.equal(checks,2);
    assert.equal(changed.matches[1].action,'review');
    assert.equal(changed.matches[1].videoSha256,undefined);
    assert.deepEqual(changed.matches[2],read.matches[2]);
    console.log('Study lecture preview, verified intake, rollback, answer-only merge, replay, access and final owner readback passed');
  }finally{server.close(); await db.close();}
}
test().catch(err=>{console.error(err.message,err.stack?.slice(0,1500),err.detail);process.exitCode=1});
