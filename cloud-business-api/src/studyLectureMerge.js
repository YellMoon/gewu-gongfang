'use strict';

const { identityKey, mergeQuestion } = require('../../shared/questionDeduplication');
const { migrateLegacyQuestion, projectQuestionRichContent } = require('../../shared/questionRichContentContract');

// An image with no alt text has no scalar projection but is a real solution.
function hasExplanation(question) {
  return mergeQuestion({},question).filled.includes('explanation');
}

function safeLegacyText(value) {
  return !/<\/?[a-z][^>]*>|&(?:#\w+|[a-z]+);|question-asset:|\\[a-z]+|\$/iu.test(value || '');
}

function richBase(prior) {
  if (prior.rich_content) return prior.rich_content;
  // A rich solution for a legacy question needs a full document. Do not
  // flatten historical markup or change its mathematical identity.
  const fields=[prior.stem,prior.answer,prior.explanation,...(prior.options || []).map(o=>
    typeof o==='string'?o:o.content??o.text)];
  if (!fields.every(safeLegacyText)) return null;
  const rich=migrateLegacyQuestion(prior);
  return identityKey({...prior,rich_content:rich})===identityKey(prior)?rich:null;
}

function plainDoc(text) {
  return {type:'doc',content:text.split(/\r?\n/u).map(line=>({
    type:'paragraph',content:line?[{type:'text',text:line}]:[],
  }))};
}

// Preview and the locked write must agree on which empty fields may change.
// A solution source can never write answers, even when they are empty.
function mergeLectureQuestion(prior, incoming, solutionsOnly) {
  const diff=mergeQuestion(prior,incoming);
  if (diff.conflicts.some(field=>field.endsWith('answer'))) return {problem:'已有答案与资料不一致'};
  if (diff.conflicts.includes('explanation')) return {problem:'已有解析与资料不一致，保留原解析'};
  const filled=solutionsOnly?diff.filled.filter(field=>field==='explanation'):diff.filled;
  const fillAnswer=filled.some(field=>field.endsWith('answer'));
  const fillExplanation=filled.includes('explanation');
  if (!filled.length) return {filled,fillAnswer,fillExplanation};
  // Historical rows may have text in the scalar column but an empty rich
  // section. Never treat this as permission to overwrite the teacher's text.
  if (diff.filled.includes('answer') && prior.answer?.trim()) return {problem:'原题答案已更新，请核对'};
  if (fillExplanation && prior.explanation?.trim()) return {problem:'原题解析已更新，请核对'};

  const question={...prior};
  if (filled.includes('answer')) question.answer=incoming.answer?.trim() || null;
  if (fillExplanation) question.explanation=incoming.explanation?.trim() || null;
  const media=new Set();
  function collect(node) {
    const ref=node.type==='image'?node.attrs?.assetKey:node.attrs?.previewRef;
    if (ref) media.add(ref.replace(/^question-asset:\/\//,''));
    node.content?.forEach(collect);
  }
  const next=incoming.rich_content?.sections;
  if (prior.rich_content || next) {
    try {
      const rich=richBase(prior);
      if (!rich) return {problem:'原题包含旧格式，请核对后再补充'};
      const sections={...rich.sections};
      for (const field of filled) {
        const sub=/^subQuestions\.(\d+)\.answer$/.exec(field);
        if (sub) {
          const index=Number(sub[1]), answer=next.subQuestions[index].answer;
          sections.subQuestions=sections.subQuestions.map((row,i)=>i===index?{...row,answer}:row);
          collect(answer);
          continue;
        }
        const section=field==='explanation'?'analysis':'answer';
        if (!next && !safeLegacyText(question[field])) return {problem:'资料含旧格式，请核对后再补充'};
        sections[section]=next?.[section] || plainDoc(question[field]);
        collect(sections[section]);
      }
      question.rich_content={...rich,sections};
      // Validate combined structure and size as well as both source documents.
      const projection=projectQuestionRichContent(question.rich_content);
      question.has_image=prior.has_image || projection.hasImage;
      question.has_formula=prior.has_formula || projection.hasFormula;
    } catch {
      return {problem:'补充后的富文本结构或大小需核对'};
    }
  }
  return {question,filled,fillAnswer,fillExplanation,media:[...media],conflicts:[]};
}

module.exports={hasExplanation,mergeLectureQuestion};
