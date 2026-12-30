'use strict';

const { failure } = require('./studyAccounts');
const { revision } = require('./studyLectureMatch');

const placementList = `COALESCE((
  SELECT jsonb_agg(jsonb_build_object(
    'lecture',p.lecture,'kind',p.kind,'number',p.question_number,'group',p.group_number
  ) ORDER BY p.lecture,p.group_number,p.kind,p.question_number)
  FROM business.study_lecture_placements p
  WHERE p.tenant_id=q.tenant_id AND p.question_id=q.id
),'[]'::jsonb)`;

function exact(value, fields) {
  return value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===fields.length && fields.every(k=>Object.hasOwn(value,k));
}

function normalizeRows(rows) {
  const invalid=()=>failure(400,'请核对讲义名称、题型、分组及题号，每批最多 500 条归属');
  if (!Array.isArray(rows) || !rows.length || rows.length>500) throw invalid();
  const revisions=new Map(), entries=new Map();
  let count=0;
  for (const row of rows) {
    if (!exact(row,['questionId','revision','placements']) || typeof row.questionId!=='string' ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(row.questionId) ||
        typeof row.revision!=='string' || !/^[0-9a-f]{64}$/.test(row.revision) ||
        !Array.isArray(row.placements) || !row.placements.length) throw invalid();
    count+=row.placements.length;
    if (count>500 || (revisions.has(row.questionId) && revisions.get(row.questionId)!==row.revision)) throw invalid();
    revisions.set(row.questionId,row.revision);
    for (const p of row.placements) {
      if (!exact(p,['lecture','kind','number','group']) || typeof p.lecture!=='string' ||
          !Number.isInteger(p.group) || p.group<1 || p.group>500 ||
          !['example','exercise','unindexed'].includes(p.kind) ||
          (p.kind==='unindexed' ? p.number!==null : !Number.isInteger(p.number) || p.number<1 || p.number>99999)) throw invalid();
      const lecture=p.lecture.normalize('NFC').trim();
      if (!lecture || [...lecture].length>240 || /[\/\\\p{Cc}\p{Cs}\u2028\u2029]/u.test(p.lecture) ||
          /^(?:\.{1,2}|[a-z]:.*)$/iu.test(lecture)) throw invalid();
      const entry={question_id:row.questionId,lecture,kind:p.kind,question_number:p.number,group_number:p.group};
      entries.set(JSON.stringify(entry),entry);
    }
  }
  return {revisions,entries:[...entries.values()]};
}

const requested = `jsonb_to_recordset($2::jsonb) AS r(
  question_id text,lecture text,kind text,question_number integer,group_number integer
)`;

// Lock, insert, and read back the whole batch in one authority transaction.
// Exact matches with no new question or video still get their own references.
async function addPlacements({query,tenantId,actor,rows}) {
  const {revisions,entries}=normalizeRows(rows);
  const ids=[...revisions.keys()];
  const current=await query(
    `SELECT q.id,c.updated_at::text AS content_version
     FROM business.questions q JOIN business.question_contents c
       ON c.tenant_id=q.tenant_id AND c.question_id=q.id
     WHERE q.tenant_id=$1 AND q.id=ANY($2::text[]) AND q.status='published' AND NOT q.deleted AND NOT c.deleted
     ORDER BY q.id FOR UPDATE OF q,c`, [tenantId,ids]);
  const videos=await query(
    `SELECT question_id,video_revision::text AS video_revision FROM business.study_questions
     WHERE tenant_id=$1 AND question_id=ANY($2::text[]) ORDER BY question_id FOR SHARE`, [tenantId,ids]);
  const video=new Map(videos.rows.map(v=>[v.question_id,v.video_revision]));
  if (current.rows.length!==ids.length || current.rows.some(q=>
    revision(q.id,q.content_version,video.get(q.id) || '0')!==revisions.get(q.id)))
    throw failure(409,'试题或视频已变更，请重新预览讲义');

  const args=[tenantId,JSON.stringify(entries)];
  const added=await query(
    `INSERT INTO business.study_lecture_placements
       (tenant_id,question_id,lecture,kind,question_number,group_number,recorded_by,content_version)
     SELECT c.tenant_id,r.question_id,r.lecture,r.kind,r.question_number,r.group_number,$3,c.updated_at
     FROM ${requested} JOIN business.question_contents c
       ON c.tenant_id=$1 AND c.question_id=r.question_id
     ON CONFLICT DO NOTHING RETURNING question_id`, [...args,actor.accountId]);
  const readback=await query(
    `SELECT count(*)::int AS verified FROM ${requested}
     JOIN business.study_lecture_placements p ON p.tenant_id=$1 AND p.question_id=r.question_id
       AND p.lecture=r.lecture AND p.kind=r.kind AND p.group_number=r.group_number
       AND p.question_number IS NOT DISTINCT FROM r.question_number`, args);
  if (readback.rows[0]?.verified!==entries.length) throw failure(503,'讲义归属未能核验，请重试');
  return {added:added.rows.length,verified:entries.length};
}

module.exports={placementList,addPlacements};
