const { labelValues } = require('../../shared/questionDeduplication'); // UTF-8
import React from 'react';
import { useEffect, useState } from 'react';
import { Button, Checkbox, Popconfirm, Space } from 'antd';
import { DeleteOutlined, EditOutlined, ShoppingCartOutlined } from '@ant-design/icons';
import type { Question } from '../types';
import QuestionRichText from './QuestionRichText';
import QuestionRenderer from './QuestionRenderer';
import QuestionRichContent from './QuestionRichContent';
import StructuredQuestionViewer from './StructuredQuestionViewer';
import { assetRef, getQuestionAssetDataUrl, isAssetRef } from '../services/questionAssetStore';
import './QuestionPreviewCard.css';

// Immutable question identity prevents edited sections from reusing old content.
const resolvedQuestionCache = new WeakMap<Question, Question>();

function contentWithInlineAssets(question: Question): string {
  let content = question.content || question.stem || '未填写题干';
  const assets = Array.isArray((question as any).assets) ? (question as any).assets : [];
  assets
    .filter((asset: any) => asset?.asset_type === 'image')
    .forEach((asset: any) => {
      const src = asset.resolved_url || asset.oss_url || asset.data_url || asset.url;
      const fileName = asset.file_name || '';
      if (!src || !fileName || content.includes(src)) return;
      const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const width = Number(asset.display_width || asset.width || 0);
      const height = Number(asset.display_height || asset.height || 0);
      const sizeAttrs = width > 0 && height > 0
        ? ` width="${width}" height="${height}" style="width:${width}px;height:auto;aspect-ratio:${width}/${height};"`
        : '';
      content = content.replace(new RegExp(`(?:^|\\s)${escaped}(?=\\s|$)`, 'g'), match => {
        const prefix = match.startsWith(fileName) ? '' : match.slice(0, match.indexOf(fileName));
        return `${prefix}<img src="${src}" alt="${fileName}"${sizeAttrs} />`;
      });
    });
  return content;
}

function richDocHasContent(value: any, includeImages = true): boolean {
  if (!value || typeof value !== 'object') return false;
  if (value.type === 'text') return Boolean(String(value.text || '').trim());
  if (value.type === 'image') return includeImages;
  if (value.type === 'formula' || value.type === 'formulaBlock') return true;
  return (Array.isArray(value.content) ? value.content : []).some((child: any) => richDocHasContent(child, includeImages));
}

function questionHasAnswerContent(question: Question): boolean {
  const richContent = (question as any).rich_content;
  if (richContent?.type === 'question-document') {
    const sections = richContent.sections || {};
    return richDocHasContent(sections.answer)
      || richDocHasContent(sections.analysis)
      || (Array.isArray(sections.subQuestions) && sections.subQuestions.some((sub: any) => richDocHasContent(sub?.answer)));
  }
  return Boolean(String(question.answer || '').trim() || String(question.analysis || question.explanation || '').trim());
}

const AnswerDrawer: React.FC<{ open: boolean; children: React.ReactNode }> = ({ open, children }) => {
  const [visited, setVisited] = useState(open);
  useEffect(() => { if (open) setVisited(true); }, [open]);
  return <div className={`qb-answer-drawer${open ? ' is-open' : ''}`} aria-hidden={!open}>
    <div className="qb-answer-drawer__content">{visited && children}</div>
  </div>;
};

const QuestionPreviewCard: React.FC<{
  question: Question;
  index?: number;
  terms?: string[];
  knowledgeNames?: string[];
  modelNames?: string[];
  taxonomyLabels?: Array<{ id: string; name: string; values: string[] }>;
  inBasket?: boolean;
  selectable?: boolean;
  checked?: boolean;
  showAnswer?: boolean;
  onCheckChange?: (checked: boolean) => void;
  onEdit?: () => void;
  studyAction?: React.ReactNode;
  editLabel?: string;
  onToggleBasket?: () => void;
  onDelete?: () => void;
}> = ({
  question,
  index,
  terms = [],
  knowledgeNames = [],
  modelNames = [],
  taxonomyLabels,
  inBasket = false,
  selectable = false,
  checked = false,
  showAnswer = false,
  onCheckChange,
  onEdit,
  studyAction,
  editLabel = '编辑',
  onToggleBasket,
  onDelete,
}) => {
  const sourceText = ['source','region','school','exam_type','year','grade','semester','organization_type'].flatMap(field => labelValues(question,field))
    .filter((value, index, values) => Boolean(value) && values.indexOf(value) === index)
    .join(' / ') || '来源未标注';
  const knowledgeText = knowledgeNames.join('、') || question.knowledge_point || '知识点未标注';
  const modelText = modelNames.join('、') || question.model_point || '';
  const [resolvedQuestion, setResolvedQuestion] = useState<Question>(question);
  const [answerExpanded, setAnswerExpanded] = useState(showAnswer);

  useEffect(() => {
    setAnswerExpanded(showAnswer);
  }, [question.id, showAnswer]);

  useEffect(() => {
    let cancelled = false;
    async function resolveAssets() {
      const assets = Array.isArray((question as any).assets) ? (question as any).assets : [];
      const cached = resolvedQuestionCache.get(question);
      if (cached) {
        if (!cancelled) setResolvedQuestion(cached);
        return;
      }
      setResolvedQuestion(question);
      if (!assets.some((asset: any) => isAssetRef(asset?.oss_url || asset?.data_url || asset?.url))) return;
      const copy: any = { ...question };
      copy.assets = await Promise.all(assets.map(async (asset: any) => {
        const src = asset?.oss_url || asset?.data_url || asset?.url;
        if (typeof src === 'string' && src.startsWith('data:')) {
          return { ...asset, resolved_url: src };
        }
        if (isAssetRef(src)) {
          const resolved = await getQuestionAssetDataUrl(src);
          return { ...asset, resolved_url: resolved || src };
        }
        return asset;
      }));
      for (const asset of copy.assets) {
        const src = asset?.oss_url || asset?.data_url || asset?.url;
        const key = asset?.content_hash || asset?.id || asset?.file_name;
        const ref = key ? assetRef(String(key)) : '';
        const resolved = asset?.resolved_url || src;
        if (!resolved) continue;
        for (const field of ['content', 'stem', 'answer', 'analysis']) {
          if (typeof copy[field] === 'string') {
            if (src) copy[field] = copy[field].split(src).join(resolved);
            if (ref) copy[field] = copy[field].split(ref).join(resolved);
          }
        }
        if (Array.isArray(copy.options)) {
          copy.options = copy.options.map((option: any) => {
            if (typeof option === 'string') {
              let nextOption = src ? option.split(src).join(resolved) : option;
              if (ref) nextOption = nextOption.split(ref).join(resolved);
              return nextOption;
            }
            if (option && typeof option === 'object') {
              const next = { ...option };
              if (typeof next.content === 'string') {
                if (src) next.content = next.content.split(src).join(resolved);
                if (ref) next.content = next.content.split(ref).join(resolved);
              }
              if (typeof next.text === 'string') {
                if (src) next.text = next.text.split(src).join(resolved);
                if (ref) next.text = next.text.split(ref).join(resolved);
              }
              return next;
            }
            return option;
          });
        }
      }
      resolvedQuestionCache.set(question, copy);
      if (!cancelled) setResolvedQuestion(copy);
    }
    resolveAssets().catch(() => { if (!cancelled) setResolvedQuestion(question); });
    return () => { cancelled = true; };
  }, [question]);

  const displayContent = contentWithInlineAssets(resolvedQuestion);
  const hasAnswerContent = questionHasAnswerContent(resolvedQuestion);
  const richStem = resolvedQuestion.rich_content?.type === 'question-document' ? resolvedQuestion.rich_content.sections.stem : null;
  const imageOnly = richStem ? richDocHasContent(richStem) && !richDocHasContent(richStem, false)
    : /<img\b/i.test(displayContent) && !displayContent.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/g, ' ').trim();

  return (
    <article id={`question-card-${question.id}`} className={`qb-question-card${inBasket ? ' qb-question-card--in-basket' : ''}`}
      tabIndex={hasAnswerContent ? 0 : undefined}
      aria-expanded={hasAnswerContent ? answerExpanded : undefined}
      onClick={event => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (!hasAnswerContent || (event.target as HTMLElement).closest('button, a, input, label, [role="button"]')) return;
        if (window.getSelection()?.toString()) return;
        setAnswerExpanded(expanded => !expanded);
      }}
      onKeyDown={event => {
        if (event.target === event.currentTarget && hasAnswerContent && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault(); setAnswerExpanded(expanded => !expanded);
        }
      }}>
      <div className={`qb-card-main${imageOnly ? ' qb-card-main--image-only' : ''}`}>
        <div className="qb-card-leading">
        {index !== undefined && <span className="qb-card-index">{index + 1}.</span>}
        {selectable && (
          <Checkbox
            aria-label={`选择第${index !== undefined ? index + 1 : question.id}题`}
            className="qb-card-checkbox"
            checked={checked}
            onChange={event => onCheckChange?.(event.target.checked)}
            onClick={event => event.stopPropagation()}
          />
        )}
        </div>
        <div className="qb-card-body">
          {resolvedQuestion.rich_content?.type === 'question-document' ? <StructuredQuestionViewer value={resolvedQuestion.rich_content} /> : <><QuestionRenderer
            content={displayContent}
            options={resolvedQuestion.options as any[]}
            questionType={resolvedQuestion.type}
            terms={terms}
          /><QuestionRichContent question={resolvedQuestion} terms={terms} /></>}
          {hasAnswerContent && <AnswerDrawer key={question.id} open={answerExpanded}>
            {resolvedQuestion.rich_content?.type === 'question-document' ? <StructuredQuestionViewer value={resolvedQuestion.rich_content} showAnswer answerOnly />
              : <QuestionRenderer content="" answer={resolvedQuestion.answer} analysis={resolvedQuestion.analysis || resolvedQuestion.explanation} showAnalysis terms={terms} />}
          </AnswerDrawer>}
        </div>
      </div>

      <div className="qb-card-footer">
        <div className="qb-card-source-line">
          <span>来源：<QuestionRichText terms={terms}>{sourceText}</QuestionRichText></span>
          {taxonomyLabels ? taxonomyLabels.filter(system => system.values.length).map(system => <span key={system.id}>{system.name}：<QuestionRichText terms={terms}>{system.values.join('、')}</QuestionRichText></span>) : <>
            <span>知识点：<QuestionRichText terms={terms}>{knowledgeText}</QuestionRichText></span>
            {modelText && <span>模型：<QuestionRichText terms={terms}>{modelText}</QuestionRichText></span>}
          </>}
        </div>
        <Space className="qb-card-footer-actions" size={8} wrap>
          {onDelete && (
            <Popconfirm
              title="确定删除这道题？"
              description="删除后会进入回收站，7天内可撤回。"
              okText="删除"
              cancelText="取消"
              onConfirm={onDelete}
            >
              <Button className="qb-delete-button" danger icon={<DeleteOutlined />}>删除</Button>
            </Popconfirm>
          )}
          {onEdit && <Button className="qb-edit-button" aria-label={editLabel} icon={<EditOutlined />} onClick={onEdit}>{editLabel}</Button>}
          {studyAction}
          {onToggleBasket && (
            <Button
              className={inBasket ? 'qb-basket-button active' : 'qb-basket-button'}
              type={inBasket ? 'default' : 'primary'}
              icon={<ShoppingCartOutlined />}
              onClick={onToggleBasket}
            >
              {inBasket ? '\u79fb\u51fa\u8bd5\u9898\u7bee' : '加入试题篮'}
            </Button>
          )}
        </Space>
      </div>
    </article>
  );
};

export default React.memo(QuestionPreviewCard);
