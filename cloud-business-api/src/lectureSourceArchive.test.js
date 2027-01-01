'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const {createQuestionImportTaskRepository} = require('./questionImportTaskRepository');
const {createStorageTaskRepository} = require('./storageTaskRepository');
const {createQuestionAuthorityService} = require('./questionAuthorityService');
const {previewLecture, lectureStatus} = require('./studyLectureImport');
const {prepareSourceArchive, restoreSourceArchive, MANIFEST_MIME} = require('./lectureSourceArchive');
const {sealQuestionImportSource, sealQuestionAsset} = require('../../public/questionImportRelay');
const {openForAgent} = require('../../shared/encryptedNasRelay');
const {sourceByteLimit} = require('../../shared/questionImportParser');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const MiB = 1024 ** 2;

async function schema(db) {
  await db.exec([
    'CREATE SCHEMA business; CREATE ROLE gewu_cloud_schedule_reader;',
    "CREATE TABLE business.tenants(id text PRIMARY KEY); INSERT INTO business.tenants VALUES ('default');",
    'CREATE TABLE business.storage_agent_runtime_receipts(receipt_id text PRIMARY KEY,parser_sha256 text);',
    'CREATE TABLE business.encrypted_storage_relays(task_id text,envelope_json jsonb,ciphertext bytea,expires_at timestamptz);',
    'CREATE TABLE business.encrypted_paper_export_artifact_relays(storage_task_id text,envelope_json jsonb,ciphertext bytea,expires_at timestamptz);',
    'CREATE TABLE business.paper_export_artifacts(artifact_id text,storage_task_id text,storage_state text,verified_at timestamptz);',
    'CREATE TABLE business.paper_export_tasks(result_artifact_id text,status text,phase text,progress integer,updated_at timestamptz);',
    'CREATE TABLE business.questions(id text,tenant_id text,subject text,question_type text,difficulty integer,created_by_account_id text,' +
      "status text DEFAULT 'published',taxonomy_json jsonb,has_formula boolean,source text,exam_year text,grade text,semester text,exam_type text," +
      'region text,school text,subject_id text,chapter_id text,edit_status text,has_image boolean,difficulty_coefficient numeric,metadata_labels jsonb,' +
      'school_ids jsonb,organization_type text,updated_at timestamptz DEFAULT now(),deleted boolean DEFAULT false, UNIQUE(tenant_id,id));',
    'CREATE TABLE business.question_contents(tenant_id text,question_id text,stem text,options_json jsonb,rich_content_json jsonb,answer text,' +
      'explanation text,updated_at timestamptz DEFAULT now(),deleted boolean DEFAULT false,version integer DEFAULT 1,content_hash text);',
    'CREATE TABLE business.study_questions(tenant_id text,question_id text,video_revision integer,video_key text);',
    'CREATE TABLE business.question_assets(id text,tenant_id text,question_id text,asset_type text,file_name text,mime_type text,size_bytes bigint,' +
      'storage_object_id text,storage_object_version integer,content_hash text,state text,deleted boolean DEFAULT false,updated_at timestamptz);',
    'GRANT SELECT,INSERT,UPDATE ON business.questions,business.question_contents,business.study_questions,business.question_assets TO gewu_cloud_schedule_reader;',
  ].join('\n'));
  for (const file of [
    '20260822-storage-agent-tasks.sql','20260823-cloud-question-import-tasks.sql','20260823-question-import-media-objects.sql',
    '20260823-encrypted-import-source-relay.sql','20260823-storage-agent-least-privilege.sql','20260827-question-import-task-provisioning.sql',
    '20260828-question-import-receipt-returning-provisioning.sql','20260828-storage-agent-receipt-returning-provisioning.sql',
    '20260905-zz-question-import-parser-proof-binding.sql','20261006-desktop-question-intake.sql','20261228-lecture-source-archive.sql','20261230-study-lecture-placements.sql',
  ]) await db.exec(fs.readFileSync(path.join(__dirname, '../sql', file),'utf8'));
  await db.exec('GRANT USAGE ON SCHEMA business TO gewu_cloud_schedule_reader; GRANT SELECT,UPDATE,DELETE ON ' +
    'business.encrypted_storage_relays,business.encrypted_paper_export_artifact_relays,business.paper_export_artifacts,' +
    'business.paper_export_tasks,business.question_assets TO gewu_cloud_schedule_reader; SET ROLE gewu_cloud_schedule_reader;');
}

async function verify(db, bytes, fixture) {
  const {createDesktopQuestionImportClient} = await import('../../src/services/desktopQuestionImportClient.mjs');
  const {lectureJob} = await import('../../src/services/studyLecture.mjs');
  const query = async (sql, args) => {
    const result = await db.query(sql, args);
    for (const row of result.rows) if (row.ciphertext instanceof Uint8Array) row.ciphertext = Buffer.from(row.ciphertext);
    return result;
  };
  const imports = createQuestionImportTaskRepository({query});
  const storage = createStorageTaskRepository({query});
  const context = {tenantId:'default', actor:{accountId:'teacher-1',roles:['super_admin']}};
  const service = createQuestionAuthorityService({query,transaction:fn => db.transaction(tx=>fn((sql,args)=>tx.query(sql,args)))});
  const pair = crypto.generateKeyPairSync('x25519');
  const agentPublicKey = pair.publicKey.export({format:'der', type:'spki'}).toString('base64url');
  const agentPrivateKey = pair.privateKey.export({format:'der', type:'pkcs8'}).toString('base64url');
  const objects = new Map();
  const agent = {agentId:'storage-agent-1'};
  async function complete(mediaId) {
    const task = await storage.leaseNext(agent);
    assert.equal(task.kind, 'relay');
    const lease = {...agent, taskId:task.taskId, leaseToken:task.leaseToken};
    const body = await storage.downloadRelay(lease);
    const data = openForAgent({...body, agentPrivateKey, binding:task.taskId + ':' + task.objectId + ':' + task.objectVersion});
    assert.equal(sha(data), task.expectedSha256);
    assert.equal(data.length, task.expectedBytes);
    assert(!objects.has(task.objectId), 'verified storage objects cannot be uploaded twice');
    if (task.objectId.endsWith('_p0')) {
      const {envelope,ciphertextBase64} = sealQuestionAsset({agentPublicKey,storageTaskId:task.taskId,objectId:task.objectId,
        objectVersion:1,bytes:data});
      const duplicate = {...context,taskId,mediaId,relay:relay({agentKeyFingerprint:sha(agentPublicKey),envelope,ciphertextBase64,
        expiresAt:new Date(Date.now()+600000).toISOString()})};
      assert.equal((await imports.stageMediaRelay(duplicate)).replayed,true);
      assert((await storage.downloadRelay(lease)).ciphertext.equals(body.ciphertext));
      await assert.rejects(imports.stageMediaRelay({...duplicate,actor:{accountId:'other',roles:['teacher']}}), /NOT_FOUND/);
      await assert.rejects(imports.stageMediaRelay({...duplicate,relay:{...duplicate.relay,agentKeyFingerprint:'0'.repeat(64)}}), /CONFLICT/);
    }
    objects.set(task.objectId, data);
    await storage.complete({...lease, observedSha256:sha(data), observedBytes:data.length});
  }
  function relay({ciphertextBase64, ...rest}) { return {...rest,ciphertext:Buffer.from(ciphertextBase64,'base64url')}; }
  const ok = value => ({ok:true,status:200,json:async () => ({ok:true,...value})});
  let original, taskId, maxPayload = 0, interrupted = false;
  const stop = {aborted:false};
  const input = {sourceType:'lecture',sourceFileName:'large.docx',bytes,metadata:{studyLecture:true},
    sourceMimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
  const image = Buffer.from('diagram');
  const parsed = fixture?.parsed || {sourceSha256:sha(bytes), parserSha256:'7'.repeat(64), mediaBytes:[[image]], candidates:[{
    contentHash:'0'.repeat(64),validation:{status:'accepted',codes:[]},
    candidate:{stem:'A question',answer:'The answer',assets:[
      {assetIndex:0,assetType:'image',fileName:'image.png',mimeType:'image/png',sizeBytes:image.length,contentHash:sha(image)}]},
    mediaManifest:[{sha256:sha(image),bytes:image.length,mimeType:'image/png'}],
  }]};
  const client = () => createDesktopQuestionImportClient({cloudBusinessIdentityBaseUrl:'https://cloud.invalid/cloud-business'}, {
    seal:sealQuestionImportSource, sealAsset:sealQuestionAsset, parse:async () => parsed,
    readSession:() => ({authorization:'Bearer test', authContext:{deviceId:'test'}}),
    fetchImpl:async (url, options) => {
      if (url.endsWith('/relay-key')) return ok({intakeProcessing:'desktop-v1',agentPublicKey,agentKeyFingerprint:sha(agentPublicKey)});
      if (url.endsWith('/prepare-drafts')) return ok({task:await imports.prepareDrafts({...context,taskId})});
      if (url.endsWith('/'+taskId)) return ok({task:await imports.read({...context,taskId})});
      maxPayload = Math.max(maxPayload, Buffer.byteLength(options.body));
      assert(maxPayload < 90 * MiB);
      const body = JSON.parse(options.body);
      if (url.endsWith('/parsed')) {
        const request = {...body, relay:relay(body.relay)};
        const task = await imports.createParsed({...context, idempotencyKey:options.headers['x-idempotency-key'], request});
        if (original) {
          assert(task.replayed);
          assert.equal(task.taskId,taskId);
        } else {
          original = request;
          taskId = task.taskId;
          await complete();
          assert.equal((await imports.read({...context,taskId})).status,'awaiting_source_storage');
        }
        return ok({task});
      }
      const mediaId = url.split('/').at(-2);
      await imports.stageMediaRelay({...context, taskId, mediaId, relay:relay(body)});
      await complete(mediaId);
      if (!interrupted && objects.size === 3) {
        interrupted = true;
        throw new Error('lost response');
      }
      if (objects.size === 4) stop.aborted = true;
      return ok({});
    },
  });
  const totalParts = Math.ceil(bytes.length / (2 * MiB));
  let checks = 0;
  const job = () => lectureJob(fixture?.folder || {...input,questions:[],videos:[],warnings:[]}, {
    client:client(), session:() => ({authorization:'Bearer test',authContext:{deviceId:'test',activeRole:'super_admin'}}),
    wait:async () => {},
    fetch:async (url, options) => {
      if (url.endsWith('/placements')) return ok(await service.addLecturePlacements({...context,...JSON.parse(options.body)}));
      if (url.endsWith('/preview')) return ok({matches:await previewLecture({query,...context,...JSON.parse(options.body)})});
      if (url.endsWith('/status')) {
        checks++;
        return ok({task:await lectureStatus({query,...context,taskId})});
      }
      assert(url.endsWith('/apply'));
      return ok({matches:await service.applyStudyLecture({...context,taskId})});
    },
  });
  const first = job();
  const preview = await first.prepare();
  console.log('preview', {questions:preview.rows.length,review:preview.rows.filter(row=>row.action==='review').length,
    aligned:preview.rows.filter(row=>!row.videoProblem).length});
  await assert.rejects(first.submit(()=>{}), /lost response/);
  await assert.rejects(imports.prepareDrafts({...context,taskId}), /NOT_CONFIRMABLE/);
  await assert.rejects(imports.read({...context,taskId,actor:{accountId:'student',roles:['student']}}), /ACCESS_DENIED/);
  await assert.rejects(imports.read({...context,taskId,actor:{accountId:'other',roles:['teacher']}}), /NOT_FOUND/);
  const resumed = job();
  await resumed.prepare();
  await assert.rejects(resumed.submit(()=>{},undefined,stop), /STUDY_LAN_CANCELLED/);
  assert.equal(objects.size,4, 'cancellation stops before the next encrypted upload');
  const checked=await resumed.submit(()=>{});
  if(fixture){
    assert.equal(checked.unverified,0);
    assert.equal(checked.verified,preview.rows.filter(r=>r.position && (r.action!=='review' || r.duplicateLabel)).length);
    console.log('placement readback',checked.checked,checked.added,checked.verified);
  }
  const task = await imports.read({...context, taskId});
  assert(checks>1);
  assert.equal(task.mediaTargets.filter(row => row.itemIndex === null).length,totalParts);
  assert.equal(task.status, 'submitted');
  assert.equal(task.mediaStorageState,'verified');
  const mediaCount = task.items.reduce((count,item)=>count+item.mediaManifest.length,0);
  assert.equal(objects.size, totalParts + 1 + mediaCount);
  assert.equal((await query('SELECT count(*)::int AS n FROM business.question_assets')).rows[0].n,mediaCount);
  assert.equal((await query("SELECT count(*)::int AS n FROM business.question_assets WHERE mime_type='application/vnd.gewu.word-part'")).rows[0].n,0);
  assert.equal(await storage.leaseNext(agent), null);
  for (const table of ['encrypted_import_media_relays','encrypted_import_source_relays']) {
    assert.equal((await query('SELECT count(*)::int AS n FROM business.' + table)).rows[0].n,0);
  }
  const row = (await query('SELECT t.source_sha256,t.source_size_bytes,s.mime_type,s.object_id,s.expected_sha256,s.expected_bytes FROM business.question_import_tasks t ' +
    'JOIN business.import_source_objects s ON s.import_task_id=t.task_id')).rows[0];
  assert.equal(row.mime_type, MANIFEST_MIME);
  assert.equal(row.source_sha256,sha(bytes));
  assert.equal(Number(row.source_size_bytes),bytes.length);
  const source = {sourceSha256:row.source_sha256,sourceBytes:bytes.length,objectId:row.object_id,sha256:row.expected_sha256,bytes:Number(row.expected_bytes)};
  assert((await restoreSourceArchive(source, ({objectId}) => objects.get(objectId))).equals(bytes));
  await assert.rejects(restoreSourceArchive(source, ({objectId}) => objectId.endsWith('_p1') ? Buffer.alloc(1) : objects.get(objectId)), /INPUT_INVALID/);
  await assert.rejects(restoreSourceArchive({...source,sourceSha256:'0'.repeat(64)}, ({objectId}) => objects.get(objectId)), /INPUT_INVALID/);
  assert.throws(() => prepareSourceArchive({...original, sourceBytes:128*MiB+1},crypto.randomUUID), /INPUT_INVALID/);
  assert.throws(() => prepareSourceArchive({...original, sourceType:'exam'},crypto.randomUUID), /INPUT_INVALID/);
  for (const importFormat of ['exam','topic']) {
    const supplementary = prepareSourceArchive({...original,metadata:{...original.metadata,studySolutionsOnly:true,studySolutionTargets:['question_prior'],importFormat}},crypto.randomUUID);
    assert.equal(supplementary.manifestHash,row.expected_sha256);
  }
  const parts = original.metadata.sourceArchive.parts;
  const maximum = Array.from({length:64},(_,i)=>({...parts[0],objectId:original.storage.objectId+'_p'+i}));
  assert.equal(prepareSourceArchive({...original,sourceBytes:128*MiB,
    metadata:{sourceArchive:{version:1,parts:maximum}}},crypto.randomUUID).parts.length,64);
  assert.throws(() => prepareSourceArchive({...original,metadata:{sourceArchive:{version:1,parts:parts.slice().reverse()}}},crypto.randomUUID), /INPUT_INVALID/);
  assert.equal(task.items.length,preview.rows.filter(row=>row.action==='create').length);
  // Simulate a second, abandoned upload under a new account. Expired relays must be
  // removed, the task quarantined and the first account's archive left untouched.
  const other = {...context,actor:{accountId:'other',roles:['teacher']}};
  const archive = original.metadata.sourceArchive;
  const storageId = {taskId:'task_second_upload',objectId:'obj_second_upload',objectVersion:1};
  const nextParts = archive.parts.map((part,i)=>({...part,objectId:storageId.objectId+'_p'+i}));
  const manifest = Buffer.from(JSON.stringify({version:1,sourceSha256:sha(bytes),sourceBytes:bytes.length,parts:nextParts}));
  const sealed = sealQuestionImportSource({agentPublicKey,storageTaskId:storageId.taskId,objectId:storageId.objectId,objectVersion:1,bytes:manifest});
  const nextRelay = ({envelope,ciphertextBase64})=>relay({agentKeyFingerprint:sha(agentPublicKey),envelope,ciphertextBase64,
    expiresAt:new Date(Date.now()+600000).toISOString()});
  const abandoned = await imports.createParsed({...other,idempotencyKey:'second-task',request:{...original,
    metadata:{...original.metadata,sourceArchive:{version:1,parts:nextParts}},storage:storageId,relay:nextRelay(sealed)}});
  assert.notEqual(abandoned.taskId,taskId);
  const part = abandoned.mediaTargets.find(row=>row.itemIndex===null && row.assetIndex===0);
  const upload = {...other,taskId:abandoned.taskId,mediaId:part.mediaId,relay:nextRelay(sealQuestionAsset({agentPublicKey,
    storageTaskId:part.storageTaskId,objectId:part.objectId,objectVersion:1,bytes:bytes.subarray(0,part.bytes)}))};
  await imports.stageMediaRelay(upload);
  await db.exec('RESET ROLE');
  for (const table of ['encrypted_import_media_relays','encrypted_import_source_relays']) {
    await db.exec("UPDATE business."+table+" SET created_at=now()-interval '20 minutes',expires_at=now()-interval '5 minutes'");
  }
  await db.exec('SET ROLE gewu_cloud_schedule_reader');
  assert.equal(await storage.cleanupExpired(),2);
  assert.equal(await storage.cleanupExpired(),0);
  assert.equal((await imports.read({...other,taskId:abandoned.taskId})).status,'quarantined');
  assert.equal((await imports.read({...context,taskId})).status,'submitted');
  await assert.rejects(imports.stageMediaRelay(upload), /CONFLICT/);
  console.log('lecture archive verified', {bytes:bytes.length,totalParts,maxPayload,checks,mediaCount,submitted:task.items.length});
}

async function parseFixture(file) {
  const root = path.resolve(__dirname,'../..');
  const temp = fs.mkdtempSync(path.join(root,'.lecture-test-'));
  try {
    const {openLecture} = require('../../public/studyLectureFolder');
    const {createDesktopQuestionIntake} = require('../../public/desktopQuestionIntake');
    const selected = path.resolve(file);
    assert(/\.docx$/i.test(selected) && fs.lstatSync(selected).isFile());
    const {view:folder} = await openLecture(path.dirname(selected),root,undefined,undefined,async () => selected);
    assert.equal(folder.sourceFileName,path.basename(selected));
    folder.videos = [];
    const intake = createDesktopQuestionIntake({appRoot:root,workRoot:temp});
    const parsed = await intake.parse({sourceType:'lecture',bytes:folder.bytes,sourceFileName:folder.sourceFileName});
    assert.equal(parsed.sourceSha256,sha(folder.bytes));
    return {folder,parsed};
  } finally {
    assert(path.dirname(temp)===root && path.basename(temp).startsWith('.lecture-test-'));
    fs.rmSync(temp,{recursive:true,force:true});
  }
}

(async () => {
  assert.equal(sourceByteLimit('lecture','large.docx'),128*MiB);
  assert.equal(sourceByteLimit('exam','large.docx'),64*MiB);
  assert.equal(sourceByteLimit('lecture','large.doc'),64*MiB);
  const db = new PGlite();
  try {
    await schema(db);
    const fixture = process.argv[2] ? await parseFixture(process.argv[2]) : null;
    await verify(db, fixture ? Buffer.from(fixture.folder.bytes) : Buffer.alloc(64*MiB+19,0x21), fixture);
  } finally { await db.close(); }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
