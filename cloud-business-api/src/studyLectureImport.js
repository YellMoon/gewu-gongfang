'use strict';
const { randomUUID } = require('node:crypto');
const { applyImportLabels } = require('../../shared/questionImportMetadata');
const { questionIdentity, identityKey, mergeQuestion, DEFAULT_SIMILARITY_THRESHOLD } = require('../../shared/questionDeduplication');
const { desktopCandidateRows } = require('./questionImportTaskRepository');
const { failure } = require('./studyAccounts');
const { revision } = require('./studyLectureMatch');
const { placementList } = require('./studyLecturePlacements');
const { hasExplanation, mergeLectureQuestion } = require('./studyLectureMerge');

function review(itemIndex,problem) { return {itemIndex,action:'review',problem}; }
function info(row) {
  return {questionId:row.id,hasVideo:row.has_video,revision:revision(row.id,row.content_version,row.video_revision)};
}

// Same multiset bigram Dice metric as shared/questionDeduplication, but compute
// the bank fingerprints only once for the entire lecture. Never bind on similarity.
function fingerprint(identity) {
  const value = JSON.stringify([identity.stem,identity.options,identity.subQuestions]);
  const grams = new Map();
  for (let i=1;i<value.length;i++) {
    const pair=value.slice(i-1,i+1);
    grams.set(pair,(grams.get(pair) || 0)+1);
  }
  return {grams,size:value.length-1};
}
function close(a,b) {
  const bound = DEFAULT_SIMILARITY_THRESHOLD * (a.size+b.size);
  if (200*Math.min(a.size,b.size) < bound) return false;
  let overlap = 0;
  for (const [gram,count] of a.grams) overlap+=Math.min(count,b.grams.get(gram)||0);
  return 200*overlap >= bound;
}
function describe(row) {
  const identity=questionIdentity(row);
  const text=identity.stem.replace(/<image>.*?<\/image>/gu,'').replace(/<\/?formula>/g,'');
  return {row,key:JSON.stringify(identity),stem:identity.stem,text,fingerprint:fingerprint(identity)};
}
function incoming(item) {
  const c=item.candidate;
  const value={...c,subject:c.subject?.trim() || '物理',content:c.stem,explanation:c.explanation ?? c.analysis};
  // Ignore explicit placeholders, but keep image/formula answers even when
  // their text projection has no other content. Never alter an existing row.
  const text=String(value.explanation || '').replace(/\s+/gu,'');
  if (/^(?:【解析】|解析[：:])?(?:略|解析略|解析省略|暂无解析|无解析|详见参考答案|答案略)[。.]?$/u.test(text)) {
    const rich=value.rich_content;
    if (!/"type":"(?:image|formula|formulaBlock|table)"/.test(JSON.stringify(rich?.sections?.analysis))) {
      value.explanation=value.analysis=null;
      if (rich) value.rich_content={...rich,sections:{...rich.sections,analysis:{type:'doc',content:[]}}};
    }
  }
  return value;
}
function acceptable(validation, value) {
  if (validation?.status==='accepted' && !validation.codes?.length) return true;
  // An explanation-only source can complete a known question, never create one.
  return validation?.status==='warning' && validation.codes?.length===1 &&
    validation.codes[0]==='missing_answer' && hasExplanation(value);
}
function planLecture(items,bank,solutionsOnly=false) {
  const records=bank.map(describe);
  const pending=items.map(item=>describe(incoming(item)));
  const occurrences=new Map();
  for (const [index,d] of pending.entries()) {
    if (!occurrences.has(d.key)) occurrences.set(d.key,[]);
    occurrences.get(d.key).push(index);
  }
  return items.map((item,index)=>{
    const {itemIndex,validation,status}=item;
    const d=pending[index], value=d.row;
    const check=problem=>review(itemIndex,problem);
    if (!value.rich_content && (value.sub_questions?.length || value.subQuestions?.length))
      return check('旧格式小题缺少完整结构，请核对');
    if (value.lecture_needs_review || validation?.codes?.includes('lecture_needs_review'))
      return check('手打序号可能属于知识点，已保留批注答案，请核对题目范围。');
    if (status==='rejected') return check(validation?.studyReview || '题目结构需核对');
    if (!acceptable(validation,value)) {
      if (validation?.codes?.includes('symbol_needs_review')) return check('有未识别的 Symbol 或特殊字体字符，请核对原讲义');
      if (validation?.codes?.includes('drawing_needs_review')) return check('Word 组合图未转出，请用安装了 Word 的电脑重新导入或将该图另存为图片');
      return check(validation?.codes?.includes('formula_needs_review') ? '公式转换需核对' : '题干、答案或选项需核对');
    }
    if (!value.stem?.trim() || value.subject.length>128) return check('题干或科目需核对');
    if ((solutionsOnly || !value.answer?.trim()) && !hasExplanation(value)) return check('资料中缺少可用解析');
    const hits=records.filter(other=>other.key===d.key);
    // A conflict blocks other companion books for the same question. Keep
    // this ID separate from a writable target or a verified match.
    const conflict=problem=>solutionsOnly && hits.length===1 && hits[0].row.status==='published'
      ? {...check(problem),conflictQuestionId:hits[0].row.id} : check(problem);
    const group=occurrences.get(d.key);
    if (group.length>1) {
      const first=group[0], original=pending[first].row;
      const identical=group.every(i=>{
        const row=items[i], next=pending[i].row;
        if (row.status==='rejected' || !acceptable(row.validation,next) || next.lecture_needs_review) return false;
        const diff=mergeQuestion(original,next);
        return !diff.conflicts.length && !diff.filled.length && !mergeQuestion(next,original).filled.length;
      });
      if (!identical) return conflict('讲义内有重复试题，答案或解析不一致，请核对');
      if (first!==index) return {...check('题干与答案相同，随首次出现的题目处理'),duplicateOf:items[first].itemIndex};
    }
    if (hits.length>1) return check('题库内有多道相同试题');
    if (!hits.length) {
      if (status==='submitted') return check('已提交试题发生变化');
      if (records.some(other=>other.row.subject===value.subject && (other.stem===d.stem ||
          (d.text && d.text===other.text) || close(d.fingerprint,other.fingerprint)))) return check('题库内有相似试题，请核对题干、图示及选项');
      if (solutionsOnly) return check('题库中没有完全匹配的题目，未新增');
      if (!value.answer?.trim()) return check('新题缺少答案，请核对');
      return {itemIndex,action:'create'};
    }
    const prior=hits[0].row;
    if (prior.status!=='published') return check('已有未发布试题');
    if (status==='submitted' && validation.studyQuestionId!==prior.id) return check('已提交试题发生变化');
    const merged=mergeLectureQuestion(prior,value,solutionsOnly);
    if (merged.problem) return conflict(merged.problem);
    if (!merged.filled.length) return {itemIndex,action:'keep',...info(prior)};
    if (status==='submitted') return check('原题答案或解析已更新，请核对');
    return {itemIndex,action:'fill',fillAnswer:merged.fillAnswer,fillExplanation:merged.fillExplanation,...info(prior)};
  });
}
async function readBank(query,tenantId) {
  return (await query(`SELECT q.id,q.subject,q.status,c.stem,c.options_json AS options,c.answer,c.explanation,c.rich_content_json AS rich_content,
      c.updated_at::text AS content_version,coalesce(v.video_revision,0)::text AS video_revision,v.video_key IS NOT NULL AS has_video
    FROM business.questions q JOIN business.question_contents c ON c.question_id=q.id AND c.tenant_id=q.tenant_id
    LEFT JOIN business.study_questions v ON v.tenant_id=q.tenant_id AND v.question_id=q.id
    WHERE q.tenant_id=$1 AND NOT q.deleted AND NOT c.deleted`,[tenantId])).rows;
}
// Only a final owner check needs the private references and video hashes.
async function verifyMatches(query,tenantId,matches) {
  const ids=matches.filter(m=>m.questionId).map(m=>m.questionId);
  if (!ids.length) return;
  const {rows}=await query(`SELECT q.id,c.updated_at::text AS content_version,
      coalesce(v.video_revision,0)::text AS video_revision,v.video_key AS "videoSha256",
      ${placementList} AS "lecturePlacements"
    FROM business.questions q JOIN business.question_contents c ON c.tenant_id=q.tenant_id AND c.question_id=q.id
    LEFT JOIN business.study_questions v ON v.tenant_id=q.tenant_id AND v.question_id=q.id
    WHERE q.tenant_id=$1 AND q.id=ANY($2::text[]) AND q.status='published' AND NOT q.deleted AND NOT c.deleted`,
  [tenantId,ids]);
  const current=new Map(rows.map(row=>[row.id,row]));
  for (const m of matches) {
    if (!m.questionId) continue;
    const row=current.get(m.questionId);
    if (!row || revision(row.id,row.content_version,row.video_revision)!==m.revision ||
        m.hasVideo!==(row.videoSha256!==null)) {
      matches[m.itemIndex]=review(m.itemIndex,'回查时试题或视频已变化，请重新核对');
      continue;
    }
    m.lecturePlacements=row.lecturePlacements;
    m.videoSha256=row.videoSha256;
  }
}

async function previewLecture({query,tenantId,candidates,verify=false,studySolutionsOnly=false}) {
  if (!Array.isArray(candidates) || !candidates.length || candidates.length>500) throw failure(400,'每批可预览 1 至 500 道题');
  const items=[],matches=[];
  for (const [itemIndex,item] of candidates.entries()) {
    try {
      if (item.candidate.subject!=null && typeof item.candidate.subject!=='string') throw new Error();
      const [row]=desktopCandidateRows([{...item,candidate:applyImportLabels(item.candidate,{},'lecture')}],randomUUID,true);
      items.push({...row,itemIndex});
    } catch { matches[itemIndex]=review(itemIndex,'题目结构或媒体引用需核对'); }
  }
  for (const match of planLecture(items,await readBank(query,tenantId),studySolutionsOnly)) matches[match.itemIndex]=match;
  if (verify===true) await verifyMatches(query,tenantId,matches);
  return matches;
}
function validateTask(taskId) {
  if (typeof taskId!=='string' || !/^question_import_task_[A-Za-z0-9_-]{1,128}$/.test(taskId)) throw failure(400,'导入任务编号无效');
}
async function lectureStatus({query,tenantId,actor,taskId}) {
  validateTask(taskId);
  // The full read includes every question, rich document and media manifest.
  // Poll only the verification state until the task can be prepared.
  const row=(await query(`SELECT t.task_id AS "taskId",t.status,s.storage_state AS "sourceStorageState",
      count(m.media_id)::int AS "mediaCount",count(m.media_id) FILTER (WHERE m.storage_state='verified')::int AS "verifiedCount",
      bool_or(m.storage_state='quarantined') AS blocked
    FROM business.question_import_tasks t JOIN business.import_source_objects s ON s.import_task_id=t.task_id
    LEFT JOIN business.question_import_media_objects m ON m.import_task_id=t.task_id
    WHERE t.tenant_id=$1 AND t.account_id=$2 AND t.task_id=$3 AND t.source_type='lecture'
      AND t.processing_location='desktop' AND t.metadata_json @> '{"studyLecture":true}'::jsonb
    GROUP BY t.task_id,t.status,s.storage_state`,[tenantId,actor.accountId,taskId])).rows[0];
  if (!row) throw failure(404,'未找到讲义导入任务');
  const {blocked,...task}=row;
  task.mediaStorageState=blocked?'quarantined':task.mediaCount===task.verifiedCount?'verified':'queued';
  if (task.status==='awaiting_source_storage') {
    if (task.sourceStorageState==='quarantined' || blocked) task.status='quarantined';
    else if (task.sourceStorageState==='verified' && task.mediaStorageState==='verified') task.status='candidates_ready';
  }
  return task;
}
function questionFor(item,taskId) {
  const c=incoming(item);
  // The locked merge, not the client, decides which fields can change.
  const richContent=c.rich_content || null;
  return {id:'question_'+randomUUID(),subject:c.subject,questionType:c.type,difficulty:3,status:'published',
    stem:c.stem.trim(),answer:c.answer?.trim()||null,explanation:c.explanation?.trim()||null,
    options:c.options||[],richContent,taxonomy:{knowledgePointIds:[],modelPointIds:[],taxonomyIds:{}},
    hasFormula:Boolean(c.has_formula),metadata:{has_image:Boolean(c.has_image)},
    importBinding:{taskId,itemId:item.itemId,itemIndex:item.itemIndex,contentHash:item.contentHash}};
}
async function applyLecture({query,tenantId,actor,taskId,create}) {
  validateTask(taskId);
  // Always recompute under the ordinary question-import lock, using only the
  // authenticated owner's verified originals and media, never a client decision.
  await query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [tenantId+':question-import']);
  const items=(await query(`SELECT i.item_id AS "itemId",i.item_index AS "itemIndex",i.content_hash AS "contentHash",
      i.candidate_json AS candidate,i.validation_json AS validation,i.status,
      t.metadata_json->'studySolutionsOnly' AS "solutionsOnly",t.metadata_json->>'importFormat' AS "importFormat",
      t.metadata_json ? 'studySolutionTargets' AS "hasTargets",
      CASE WHEN jsonb_typeof(t.metadata_json->'studySolutionTargets')='array'
        THEN jsonb_array_length(t.metadata_json->'studySolutionTargets') END AS "targetCount",
      t.metadata_json->'studySolutionTargets'->i.item_index AS "solutionTarget"
    FROM business.question_import_tasks t JOIN business.question_import_items i ON i.import_task_id=t.task_id
    JOIN business.import_source_objects s ON s.import_task_id=t.task_id AND s.storage_state='verified'
    WHERE t.tenant_id=$1 AND t.account_id=$2 AND t.task_id=$3 AND t.source_type='lecture'
      AND t.processing_location='desktop' AND t.status IN ('drafts_prepared','submitted')
      AND t.metadata_json @> '{"studyLecture":true}'::jsonb
      AND NOT EXISTS (SELECT 1 FROM business.question_import_media_objects m WHERE m.import_task_id=t.task_id AND m.storage_state<>'verified')
    ORDER BY i.item_index FOR UPDATE OF i,t`,[tenantId,actor.accountId,taskId])).rows;
  if (!items.length || items.length>500) throw failure(409,'请先完成讲义和图片归档并准备导入');
  const bank=await readBank(query,tenantId);
  // Only trusted metadata on the archived task can select the apply mode.
  const {solutionsOnly,importFormat,hasTargets,targetCount}=items[0];
  if ((solutionsOnly!=null && typeof solutionsOnly!=='boolean') ||
      ((hasTargets || ['exam','topic'].includes(importFormat)) && solutionsOnly!==true)) throw failure(409,'解析来源标记无效，请重新预览');
  const matches=planLecture(items,bank,solutionsOnly===true);
  // Check the entire archived subset before the first write. A newly
  // inserted question can have the same content but a different ID.
  if (solutionsOnly && (targetCount!==items.length || matches.some((match,index)=>{
    const {itemIndex,solutionTarget}=items[index];
    const id=match.questionId ?? match.conflictQuestionId;
    return itemIndex!==index || typeof solutionTarget!=='string' || !solutionTarget.trim() ||
      (id!=null && id!==solutionTarget);
  }))) throw failure(409,'待补解析的试题已变化，请重新预览');
  const changed=[];
  for (const [index,match] of matches.entries()) {
    if (match.action!=='create' && match.action!=='fill') continue;
    const item=items[index];
    if (item.status!=='draft_prepared') throw failure(409,'导入任务已更新，请重新预览');
    const prior=bank.find(row=>row.id===match.questionId);
    if (solutionsOnly && (!prior || !match.fillExplanation || match.fillAnswer)) throw failure(409,'解析来源只能补充已有题目的解析');
    const result=await create(questionFor(item,taskId),{
      id:prior?.id,key:identityKey(incoming(item)),version:prior?.content_version,
      solutionsOnly:solutionsOnly===true,fillAnswer:match.fillAnswer,fillExplanation:match.fillExplanation
    });
    changed.push({item:item.itemId,id:result.id});
    match.questionId=result.id;
  }
  if (changed.length) {
    await query(`UPDATE business.question_import_items i SET validation_json=i.validation_json || jsonb_build_object('studyQuestionId',v->>'id')
      FROM jsonb_array_elements($2::jsonb) v WHERE i.import_task_id=$1 AND i.item_id=v->>'item' AND i.status='submitted'`,[taskId,JSON.stringify(changed)]);
    const versions=(await query(`SELECT c.question_id AS id,c.updated_at::text AS content_version,
        coalesce(v.video_revision,0)::text AS video_revision,v.video_key IS NOT NULL AS has_video
      FROM business.question_contents c LEFT JOIN business.study_questions v ON c.tenant_id=v.tenant_id AND c.question_id=v.question_id
      WHERE c.tenant_id=$1 AND c.question_id=ANY($2::text[])`,[tenantId,changed.map(row=>row.id)])).rows;
    const byId=new Map(versions.map(row=>[row.id,info(row)]));
    for (const match of matches) if (byId.has(match.questionId)) Object.assign(match,byId.get(match.questionId));
  }
  // Conditions may change after preview. Finish only this dedicated batch,
  // leaving no skipped items in the manual desktop submission queue.
  const skipped=matches.flatMap((match,index)=>items[index].status==='draft_prepared' && ['keep','review'].includes(match.action)
    ? [{item:items[index].itemId,id:match.questionId||null,problem:match.problem||null}] : []);
  if (skipped.length) {
    await query(`UPDATE business.question_import_items i SET updated_at=transaction_timestamp(),
        status=CASE WHEN v->>'id' IS NULL THEN 'rejected' ELSE 'submitted' END,
        validation_json=i.validation_json || jsonb_build_object('studyQuestionId',v->>'id','studyReview',v->>'problem')
      FROM jsonb_array_elements($2::jsonb) v WHERE i.import_task_id=$1 AND i.item_id=v->>'item' AND i.status='draft_prepared'`,[taskId,JSON.stringify(skipped)]);
    await query(`UPDATE business.question_import_tasks SET status='submitted',phase='submitted',updated_at=transaction_timestamp()
      WHERE task_id=$1 AND status='drafts_prepared' AND NOT EXISTS (SELECT 1 FROM business.question_import_items i
      WHERE i.import_task_id=$1 AND i.status IN ('draft_prepared','accepted','warning'))`,[taskId]);
  }
  return matches;
}
module.exports={previewLecture,lectureStatus,applyLecture,planLecture};
