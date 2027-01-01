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
      ADD COLUMN source text,ADD COLUMN exam_type text,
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
// Use distinct verified tasks to exercise both ordinary and solution-only
// semantics through the real owner API, including the locked merge and replay.
async function testSolutions({db,post,service,qid,plainId,placements}) {
  const actor={accountId:'teacher',roles:['super_admin']};
  const query=(sql,params)=>db.query(sql,params);
  const repository=createQuestionImportTaskRepository({query});
  async function prepareSources(candidates,importFormat,studySolutionTargets) {
    const id='question_import_task_'+randomUUID();
    const metadata=importFormat?{studyLecture:true,studySolutionsOnly:true,importFormat,studySolutionTargets}:{studyLecture:true};
    await query(`INSERT INTO business.question_import_tasks(task_id,tenant_id,account_id,source_type,source_file_name,status,phase,processing_location,request_hash,metadata_json)
      VALUES ($1,'t','teacher','lecture','solutions.docx','candidates_ready','candidates_ready','desktop',$2,$3::jsonb)`,
    [id,hash,JSON.stringify(metadata)]);
    await query("INSERT INTO business.import_source_objects VALUES ($1,'verified')",[id]);
    for (const item of desktopCandidateRows(candidates.map(item=>({...item,candidate:applyImportLabels(item.candidate)})),randomUUID,true)) {
      await query(`INSERT INTO business.question_import_items VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8)`,
        [item.itemId,id,item.itemIndex,item.contentHash,JSON.stringify(item.candidate),JSON.stringify(item.validation),
          JSON.stringify(item.mediaManifest),item.validation.status]);
      for (const media of item.mediaManifest) {
        await query(`INSERT INTO business.question_import_media_objects VALUES ($1,$2,$3,'verified',$4,$5,$6,$7,$8,$9,1)`,
          [id,item.itemIndex,media.mediaId,media.storageTaskId,media.assetIndex,media.sha256,media.mimeType,media.bytes,media.objectId]);
        await query('INSERT INTO business.storage_task_receipts VALUES ($1)',[media.storageTaskId]);
      }
    }
    return repository.prepareDrafts({tenantId:'t',actor,taskId:id});
  }
  const row=async id=>(await query(`SELECT stem,answer,explanation,rich_content_json AS rich,version FROM business.question_contents
    WHERE tenant_id='t' AND question_id=$1`,[id])).rows[0];
  const preview=async (entry,only=true)=>(await post('preview',{candidates:[entry],studySolutionsOnly:only})).matches[0];
  const visual=structuredClone(diagram);
  const sections=visual.candidate.rich_content.sections;
  const analysis=doc('物体受到的合力');
  analysis.content[0].content.push({type:'formula',attrs:{id:'f-1',canonicalLatex:'F=ma',displayMode:'inline',sourceFormat:'latex'}});
  analysis.content.push({type:'image',attrs:{assetKey:'force.png',src:'question-asset://force.png',width:110,height:75}});
  sections.analysis=analysis;
  const image='b'.repeat(64);
  for (const [fileName,sha256] of [['force.png',image],['unused.png','c'.repeat(64)]]) {
    visual.candidate.assets.push({assetIndex:visual.mediaManifest.length,assetType:'image',fileName,contentHash:sha256,mimeType:'image/png',sizeBytes:8});
    visual.mediaManifest.push({sha256,bytes:8,mimeType:'image/png'});
  }
  const noAnswer=candidate(items[2].candidate.stem,'',{analysis:'弹性势能转化为机械能。'});
  const missing=candidate('由单摆的周期推得重力加速度','重力加速度',{explanation:'由周期公式变形。'});
  const conflict=candidate(items[0].candidate.stem,'保留新答案',{analysis:'另一段解析'});
  const request={candidates:[visual,noAnswer,missing,conflict],studySolutionsOnly:true};
  const before=await row(qid);
  const proposed=(await post('preview',request)).matches;
  assert.deepEqual(proposed.map(r=>r.action),['fill','fill','review','review']);
  for (const r of proposed.slice(0,2)) {
    assert.equal(r.fillAnswer,false);assert.equal(r.fillExplanation,true);
  }
  assert.match(proposed[3].problem,/已有解析/);
  assert.equal(proposed[2].conflictQuestionId,undefined);
  assert.equal(proposed[3].conflictQuestionId,'q2');
  assert.equal(proposed[3].questionId,undefined);
  assert.equal((await preview(conflict,false)).conflictQuestionId,undefined);
  const bare=await preview(items[2]);
  assert.equal(bare.action,'review','do not use a bare answer as an explanation');
  assert.equal(bare.conflictQuestionId,undefined);
  const placeholder=candidate(items[2].candidate.stem,items[2].candidate.answer,{analysis:'【解析】略。'});
  assert.equal((await preview(placeholder)).action,'review');
  assert.equal((await preview(placeholder,false)).action,'keep');
  assert.equal((await preview(candidate('无答案的新来源','',{analysis:'不能自动新建'}),false)).action,'review');
  const alternate=await preview(candidate(items[2].candidate.stem,'不同答案',{analysis:'同题异答'}));
  assert.equal(alternate.action,'review');
  assert.equal(alternate.conflictQuestionId,plainId);
  const otherOptions=structuredClone(visual);
  otherOptions.candidate.rich_content.sections.options.reverse();
  assert.equal((await preview(otherOptions)).action,'review');
  const changedImage=structuredClone(visual);
  changedImage.mediaManifest[0].sha256=changedImage.candidate.assets[0].contentHash='d'.repeat(64);
  assert.equal((await preview(changedImage)).action,'review');
  const differing=structuredClone(visual);
  differing.candidate.rich_content.sections.analysis=doc('同一批中的另一段解析');
  const duplicates=(await post('preview',{...request,candidates:[visual,differing]})).matches;
  assert.deepEqual(duplicates.map(m=>m.action),['review','review']);
  assert.deepEqual(duplicates.map(m=>m.conflictQuestionId),[qid,qid]);
  const unknown=(await post('preview',{...request,candidates:[missing,{...missing,
    candidate:{...missing.candidate,explanation:'另一种思路'}}]})).matches;
  assert.ok(unknown.every(m=>m.action==='review' && m.conflictQuestionId===undefined));

  // A preview-time ID cannot be replaced, omitted, reordered, or supplied
  // later by the apply request. Reject mismatches before modifying any row.
  for (const targets of [undefined,{},[qid],[qid,1],[qid,''],[plainId,qid],[qid,'replaced-id']]) {
    const invalid=await prepareSources([visual,noAnswer],'exam',targets);
    const refused=await post('apply',{taskId:invalid.taskId,studySolutionTargets:[qid,plainId]});
    assert.equal(refused.status,409);
    assert.deepEqual(await row(qid),before);
    assert.equal((await row(plainId)).explanation,null);
  }
  const draft=await prepareSources(request.candidates,'exam',[qid,plainId,'missing','q2']);
  const id=draft.taskId;
  const manual=draft.items[2];
  await assert.rejects(service.create({tenantId:'t',actor,question:{
    id:'manual',subject:'物理',questionType:'解答题',difficulty:3,status:'published',stem:missing.candidate.stem,
    answer:missing.candidate.answer,explanation:missing.candidate.explanation,options:[],richContent:null,taxonomy:{},hasFormula:false,
    importBinding:{taskId:id,itemId:manual.itemId,itemIndex:manual.itemIndex,contentHash:manual.contentHash},
  }}),/CLOUD_QUESTION_CONFLICT/);
  const beforeCount=(await query('SELECT count(*)::int AS n FROM business.questions')).rows[0].n;
  // A client flag cannot make an archived solution source a lecture.
  const applied=await post('apply',{taskId:id,studySolutionsOnly:false});
  assert.deepEqual(applied.matches.map(r=>r.action),['fill','fill','review','review']);
  assert.equal((await query('SELECT count(*)::int AS n FROM business.questions')).rows[0].n,beforeCount);
  assert.equal((await row('q2')).explanation,'保留解析');
  const after=await row(qid);
  assert.equal(after.answer,before.answer);
  assert.equal(after.version,before.version+1);
  assert.match(after.explanation,/合力.*F=ma/);
  assert.equal(after.rich.sections.analysis.content[1].attrs.assetKey,image);
  assert.deepEqual({...after.rich.sections,analysis:doc('')},before.rich.sections);
  assert.deepEqual((await query('SELECT content_hash FROM business.question_assets WHERE question_id=$1 ORDER BY content_hash',[qid])).rows,
    [{content_hash:hash},{content_hash:image}],'attach only media referenced by newly filled sections');
  assert.equal((await row(plainId)).answer,items[2].candidate.answer);
  assert.equal((await row(plainId)).explanation,noAnswer.candidate.analysis);
  const proof=(await post('preview',{...request,verify:true})).matches;
  assert.deepEqual(proof.map(r=>r.action),['keep','keep','review','review']);
  assert.equal(proof[0].questionId,qid);
  assert.equal(proof[0].videoSha256,hash);
  assert.deepEqual(proof[0].lecturePlacements,placements);
  assert.deepEqual((await post('apply',{taskId:id})).matches.map(r=>r.action),['keep','keep','review','review']);
  assert.deepEqual(await row(qid),after,'replay must not increment the question version');
  assert.equal((await preview(differing)).action,'review','final verification must check explanation content');

  // A supplementary source can add an image-only analysis to a legacy record,
  // without filling an absent answer, even if the source contains one.
  const legacy='旧题质量为多少';
  await db.exec(`INSERT INTO business.questions(tenant_id,id,subject) VALUES ('t','legacy','物理');
    INSERT INTO business.question_contents(tenant_id,question_id,stem) VALUES ('t','legacy','旧题质量为多少')`);
  const imageOnly=structuredClone(visual);
  imageOnly.candidate.rich_content.sections={stem:doc(legacy),options:[],subQuestions:[],
    answer:doc('三千克'),analysis:{type:'doc',content:[analysis.content[1]]}};
  const topic=await prepareSources([imageOnly],'topic',['legacy']);
  const supplement=(await post('apply',{taskId:topic.taskId})).matches[0];
  assert.equal(supplement.fillAnswer,false);
  assert.equal(supplement.fillExplanation,true);
  const saved=await row('legacy');
  assert.equal(saved.answer,null);
  assert.equal(saved.rich.sections.analysis.content[0].attrs.assetKey,image);
  assert.equal((await preview(imageOnly)).action,'keep');
  assert.equal((await preview(imageOnly,false)).fillAnswer,true);

  // Ordinary imports may fill both answer and analysis. Changes after
  // preview are rechecked atomically before any fields are applied.
  await db.exec("UPDATE business.question_contents SET answer=null,explanation=null WHERE question_id='q2'");
  const both=candidate(items[0].candidate.stem,'平衡',{analysis:'加速度为零。'});
  const double=await preview(both,false);
  assert.ok(double.fillAnswer && double.fillExplanation);
  const ordinary=await prepareSources([both]);
  const competing=createQuestionAuthorityService({query,transaction:fn=>db.transaction(tx=>fn(async(sql,args)=>{
    if (sql.includes('SELECT q.*,c.stem')) await tx.query("UPDATE business.question_contents SET updated_at=updated_at+interval '1 second' WHERE question_id='q2'");
    return tx.query(sql,args);
  }))});
  await assert.rejects(competing.applyStudyLecture({tenantId:'t',actor,taskId:ordinary.taskId}),/CLOUD_QUESTION_CONFLICT/);
  assert.equal((await row('q2')).explanation,null);
  const complete=(await post('apply',{taskId:ordinary.taskId})).matches[0];
  assert.ok(complete.fillAnswer && complete.fillExplanation);
  assert.equal((await row('q2')).answer,'平衡');
  assert.equal((await row('q2')).explanation,'加速度为零。');
  assert.equal((await preview(both,false)).action,'keep');
  // A subsequent task may use different local IDs or labels. Sub-question
  // content must match in order. Auxiliary sources do not fill sub-answers.
  const sub={id:'first',label:'（1）',content:doc('计算小车的加速度'),answer:doc('')};
  const complex={version:1,type:'question-document',sections:{
    stem:doc('光电门测量小车速度'),answer:doc('见各小题'),analysis:doc(''),options:[],subQuestions:[sub],
  }};
  await query("INSERT INTO business.questions(tenant_id,id,subject) VALUES ('t','composite','物理')");
  await query(`INSERT INTO business.question_contents(tenant_id,question_id,stem,answer,rich_content_json)
    VALUES ('t','composite','光电门测量小车速度','见各小题',$1::jsonb)`,[JSON.stringify(complex)]);
  const source=structuredClone(complex);
  source.sections.subQuestions[0]={...sub,id:'source',label:'(1)',answer:doc('加速度为零')};
  source.sections.analysis=doc('由速度变化量求加速度。');
  const composite=candidate('','',{rich_content:source});
  const mismatch=structuredClone(composite);
  mismatch.candidate.rich_content.sections.subQuestions[0].content=doc('计算小车的速度');
  assert.equal((await preview(mismatch)).action,'review');
  const subDraft=await prepareSources([composite],'exam',['composite']);
  const subApplied=(await post('apply',{taskId:subDraft.taskId})).matches[0];
  assert.equal(subApplied.fillAnswer,false);
  assert.equal(subApplied.fillExplanation,true);
  const persisted=await row('composite');
  assert.deepEqual(persisted.rich.sections.subQuestions,[sub]);
  assert.deepEqual(persisted.rich.sections.analysis,source.sections.analysis);
  assert.equal((await preview(composite)).action,'keep');
  const regularDraft=await prepareSources([composite]);
  const regular=(await post('apply',{taskId:regularDraft.taskId})).matches[0];
  assert.equal(regular.fillAnswer,true);
  assert.equal(regular.fillExplanation,false);
  assert.deepEqual((await row('composite')).rich.sections.subQuestions,[{...sub,answer:doc('加速度为零')}]);
  // Conflicting scalar and structured representations must not trigger a write.
  await query(`UPDATE business.question_contents SET rich_content_json=$1::jsonb WHERE question_id='composite'`,[JSON.stringify(complex)]);
  assert.equal((await preview(composite)).action,'review');
  if (process.argv[2]) await verifyExamPairs(process.argv[2],{post,prepareSources,row,query});
}

// Optional local run: node src/studyLectureImport.test.js <exam DOCX directory>
// Use unmodified native exam candidates as the donor. The lecture is a clone
// without analysis, with different numbering and no solution-only attachments.
async function verifyExamPairs(directory,{post,prepareSources,row,query}) {
  const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
  const {createDesktopQuestionIntake}=require('../../public/desktopQuestionIntake');
  const {planLecture}=require('./studyLectureImport');
  const appRoot=path.resolve(__dirname,'../..');
  const workRoot=fs.mkdtempSync(path.join(appRoot,'.exam-pair-test-'));
  const names=fs.readdirSync(directory).filter(name=>!name.startsWith('~$') && /\.docx$/iu.test(name));
  assert(names.length>0);
  let total=0,applied=0,imageCount=0;
  try {
    const intake=createDesktopQuestionIntake({appRoot,workRoot,pythonBin:process.env.GEWU_PYTHON});
    for (const name of names) {
      const parsed=await intake.parse({sourceFileName:name,sourceType:'exam',bytes:fs.readFileSync(path.join(directory,name))});
      const sources=parsed.candidates;
      const lecture=sources.map((source,index)=>{
        const item=structuredClone(source);
        const c=item.candidate;
        c.number=101+index;
        c.analysis=c.explanation='';
        c.rich_content.sections.analysis=doc('');
        const retained=JSON.stringify(c.rich_content);
        c.assets=c.assets.filter(asset=>retained.includes(asset.contentHash)).map((asset,assetIndex)=>({...asset,assetIndex}));
        item.mediaManifest=c.assets.map(asset=>({sha256:asset.contentHash,bytes:asset.sizeBytes,mimeType:asset.mimeType}));
        c.formulas=c.formulas.filter(f=>retained.includes(f.id));
        return item;
      });
      const normalize=rows=>desktopCandidateRows(rows.map(item=>({...item,candidate:applyImportLabels(item.candidate)})),randomUUID,true);
      const prior=normalize(lecture).map(({candidate:c},index)=>({...c,subject:c.subject || '物理',status:'published',id:'q'+index}));
      const plan=planLecture(normalize(sources),prior,true);
      assert(plan.length && plan.every((r,i)=>r.questionId==='q'+i && r.fillExplanation && !r.fillAnswer));
      total+=plan.length;
      const index=sources.findIndex(r=>{
        const section=JSON.stringify(r.candidate.rich_content.sections.analysis);
        return section.includes('"image"') && section.includes('"formula"');
      });
      if (index<0) continue;
      const source=sources[index], book=lecture[index];
      assert.notEqual(book.candidate.number,source.candidate.number);
      const original=JSON.stringify(source.candidate.rich_content.sections.analysis);
      const media=source.candidate.assets.filter(asset=>original.includes(asset.contentHash));
      assert(media.length);
      for (const asset of media) {
        const bytes=parsed.mediaBytes[index][asset.assetIndex];
        assert.equal(bytes.byteLength,asset.sizeBytes);
        assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),asset.contentHash);
      }
      const primary=await prepareSources([book]);
      const created=(await post('apply',{taskId:primary.taskId})).matches[0];
      assert.equal(created.action,'create');
      const questionId=created.questionId;
      const before=await row(questionId);
      assert.equal(before.explanation,null);
      const placement={lecture:'自动验收讲义'+applied,kind:'exercise',number:book.candidate.number,group:1};
      const placed=await post('placements',{rows:[{questionId,revision:created.revision,placements:[placement]}]});
      assert.equal(placed.verified,1);
      const request={studySolutionsOnly:true,candidates:[source]};
      const preview=await post('preview',request);
      assert.equal(preview.matches[0].questionId,questionId);
      assert.equal(preview.matches[0].fillExplanation,true);
      const donor=await prepareSources([source],'exam',[preview.matches[0].questionId]);
      const done=(await post('apply',{taskId:donor.taskId})).matches[0];
      assert.equal(done.questionId,questionId);
      assert.ok(done.fillExplanation && !done.fillAnswer);
      const saved=await row(questionId);
      assert.equal(saved.answer,before.answer);
      assert.deepEqual({...saved.rich.sections,analysis:doc('')},before.rich.sections);
      const [normalized]=normalize([source]);
      assert.deepEqual(saved.rich.sections.analysis,normalized.candidate.rich_content.sections.analysis);
      const assets=(await query("SELECT content_hash FROM business.question_assets WHERE question_id=$1 AND state='verified' AND NOT deleted",[questionId])).rows;
      assert(media.every(asset=>assets.some(row=>row.content_hash===asset.contentHash)));
      const proof=(await post('preview',{...request,verify:true})).matches[0];
      assert.equal(proof.action,'keep');
      assert.equal(proof.questionId,questionId);
      assert.deepEqual(proof.lecturePlacements,[placement]);
      assert.equal((await post('apply',{taskId:donor.taskId})).matches[0].action,'keep');
      imageCount+=media.length;
      applied++;
    }
    assert(applied>0,'expected a native exam question with an image and formula in the explanation');
    console.log('Native exam to simulated lecture pairing passed',{papers:names.length,matched:total,verifiedWrites:applied,solutionMedia:imageCount});
  } finally {
    assert(path.dirname(workRoot)===appRoot && path.basename(workRoot).startsWith('.exam-pair-test-'));
    fs.rmSync(workRoot,{recursive:true,force:true});
  }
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
    await testSolutions({db,post,service,qid,plainId:result[2].questionId,placements});
    console.log('Study lecture preview, verified intake, rollback, answer and solution merge, replay, access and final owner readback passed');
  }finally{server.close(); await db.close();}
}
test().catch(err=>{console.error(err.message,err.stack?.slice(0,1500),err.detail);process.exitCode=1});
