'use strict';
const { createHash } = require('node:crypto');

function revision(id, content, video) {
  return createHash('sha256').update(JSON.stringify([id,content,video])).digest('hex');
}
// Keep signs, units, letter case and digits intact. A similar stem is not
// sufficient to replace a lesson. Only explicitly numbered leads are trimmed.
function canonical(input) {
  return String(input ?? '').replace(/−/g,'-').replace(/<\/?(?:span|font|p|b|em|i|br|strong|div)\b[^>]*>/gi,'')
    .replace(/&nbsp;/gi,' ').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&')
    .replace(/[！-～]/g,c=>String.fromCharCode(c.charCodeAt(0)-0xfee0))
    .replace(/\s+/gu,'').replace(/[，]/gu,',').replace(/[。]+$/u,'');
}
function withoutNumber(text) {
  return text.replace(/^(?:【例(?:题)?\d{1,5}】|例(?:题)?\d{1,5}(?:[.:、])?|\d{1,5}(?:[、:]|\.(?!\d)))/u,'');
}
function choice(value) {
  return canonical(typeof value === 'string' ? value : value?.text ?? value?.content).replace(/^[A-H][.:、)]/,'');
}
function matchQuestions(questions, bank) {
  const index = new Map();
  for (const q of bank) {
    const stem = canonical(q.stem);
    for (const key of new Set([stem,withoutNumber(stem)])) {
      if (!key) continue;
      if (!index.has(key)) index.set(key,[]);
      index.get(key).push(q);
    }
  }
  return questions.map(item=>{
    const stem = canonical(item.stem);
    if (!stem || stem.length < 4) return {problem:'题干过短，请手动绑定'};
    const options = (item.options || []).map(choice);
    let candidates = [...new Set([...(index.get(stem) || []),...(index.get(withoutNumber(stem)) || [])])];
    if (options.length && candidates.length) {
      candidates=candidates.filter(q => Array.isArray(q.options) && q.options.length===options.length &&
        q.options.every((v,i)=>choice(v)===options[i]));
      if (!candidates.length) return {problem:'选项不一致，请手动核对'};
    }
    if (candidates.length!==1) return {problem:candidates.length ? '多道题干相同，请手动核对' : '未匹配到已发布试题'};
    const hit = candidates[0];
    return { questionId:hit.id,hasVideo:hit.has_video,
      review:!!hit.media || /<(?:img|math)\b|data-latex/i.test(hit.stem) || (hit.options?.length>0 && !options.length),
      revision:revision(hit.id,hit.content_version,hit.video_revision) };
  });
}

function createMatchHandler({query,tenantId,published}) {
  return async (req,res) => {
    if (req.studyAdmin!==true) return res.status(403).json({ok:false,code:'STUDY_ADMIN_REQUIRED'});
    const items=req.body?.questions;
    if (!Array.isArray(items) || !items.length || items.length>500 || items.some(item=>
      typeof item?.stem!=='string' || item.stem.length>32000 ||
      (item.options!==undefined && (!Array.isArray(item.options) || item.options.length>16 ||
        item.options.some(v=>typeof v!=='string'))))) {
      return res.status(400).json({ok:false,code:'STUDY_LAN_LECTURE_INVALID'});
    }
    const result=await query(
      "SELECT q.id,c.stem,c.options_json AS options,c.updated_at::text AS content_version,"+
      "coalesce(jsonb_path_exists((c.rich_content_json->'sections') - 'answer' - 'analysis','$.**.type ? (@ == \"image\" || @ == \"formula\" || @ == \"formulaBlock\")'),false) AS media,"+
      'coalesce(v.video_revision,0)::text AS video_revision,v.video_key IS NOT NULL AS has_video'+published,[tenantId]);
    res.json({ok:true,matches:matchQuestions(items,result.rows)});
  };
}
module.exports={matchQuestions,createMatchHandler,revision};
