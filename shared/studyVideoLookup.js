// A frame transcription is an observation, never a source of question IDs.
// Require the full problem or a long, unambiguous excerpt. Preserve case,
// operators, signs, powers and numbers. Never break ties using a filename.
function content(s){
  return String(s || '').normalize('NFKC').replace(/<\/?(?:div|p|span|em|strong|i|b|sub|sup|font|br)\b[^<>]*>/g,' ')
    .replace(/&nbsp;/gi,' ').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&amp;/gi,'&')
    .replace(/[−–]/g,'-').replace(/[\s，。！？、,;；:：?!]/gu,'')
    .replace(/^(?:【?例(?:题)?\d+】?|[0-9]+\.(?!\d))/u,'');
}
function numbers(s){ return s.match(/[-+]?\d+(?:\.\d+)?/g)?.join('|') || ''; }
function choices(row){
  let options=row.options ?? row.options_json ?? [];
  if(typeof options==='string')try{options=JSON.parse(options);}catch{return null;}
  if(!Array.isArray(options) || options.length>16)return null;
  const strings=options.map(o=>typeof o==='string'?o:o?.text ?? o?.content);
  return strings.every(x=>typeof x==='string')?strings:null;
}
function matchRecordingEvidence(records,bank){
  const index=bank.map(row=>{
    const stem=row.stem || row.content;
    if(!row.id || typeof stem!=='string'||stem.length>32000)return null;
    const value=content(stem);
    return value.length>=12 ? {row,stem,value}:null;
  }).filter(Boolean);
  const counts=new Map();
  const hits=records.map(record=>{
    const text=content(record.quote);
    const skip=(problem,findWord=false)=>({record,problem,findWord});
    if((text.match(/[\u4e00-\u9fff]/g)||[]).length<8 || text.length<12)return skip('画面中的题干太短',true);
    const possible=index.filter(({value})=>text.includes(value) || value.includes(text));
    if(possible.length!==1)return skip(possible.length?'多道题目含有同一段题干':'没有找到题干一致的试题',possible.length===0);
    const {row,stem,value}=possible[0];
    const shorter=Math.min(text.length,value.length);
    if(numbers(text)!==numbers(value) || (text!==value && (shorter<24 || shorter<Math.max(text.length,value.length)*0.82)))
      return skip('题干或数字条件不完整',true);
    const options=choices(row);
    if(!options)return skip('选项需要核对');
    counts.set(row.id,(counts.get(row.id)||0)+1);
    return {record,selection:{evidenceId:record.id,questionId:row.id,stem,options}};
  });
  return hits.map(hit=>hit.selection && counts.get(hit.selection.questionId)!==1
    ? {record:hit.record,problem:'多个片段对应同一题，已保留原视频'}:hit);
}

module.exports={matchRecordingEvidence};
