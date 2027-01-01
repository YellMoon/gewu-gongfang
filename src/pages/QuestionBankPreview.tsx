import { HIGH_SCHOOL_SUBJECTS } from '../constants/subjects';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Card, Button, Modal, Form, Input, Select as AntSelect, Space, Tag, message,
  Popconfirm, Tooltip, Tree, Divider, Badge, Checkbox, Dropdown, Menu, Empty, Row, Col, Typography,
  Pagination, Alert, InputNumber
} from 'antd';
import {
  PlusOutlined, EditOutlined, DeleteOutlined, SearchOutlined, CopyOutlined,
  FolderOpenOutlined, TagsOutlined, AimOutlined, BranchesOutlined,
  CheckCircleOutlined, FileWordOutlined, CloseCircleOutlined, EyeOutlined,
  ReloadOutlined
} from '@ant-design/icons';
import type { Question, KnowledgeNode, QuestionVersion, TaxonomySystem } from '../types';
import AutoCloseSelect from '../components/AutoCloseSelect';
import TaxonomyManager from '../components/TaxonomyManager';
import QuestionBankFilters from '../components/QuestionBankFilters';
import QuestionTaxonomyFields from '../components/QuestionTaxonomyFields';
import QuestionDifficultyField from '../components/QuestionDifficultyField';
const { ORGANIZATION_TYPES, labelValues } = require('../../shared/questionDeduplication'); // UTF-8
const { validDifficultyCoefficient, coefficientDifficulty, difficultyLabel } = require('../../shared/questionDifficulty');
import { parseQuestionNumbers, questionTaxonomyPatch, questionTaxonomyValues, TaxonomyValues } from '../services/questionTaxonomyEditing';
const { questionDeletePresentation } = require('../services/questionDeletionPresentation');
const { normalizeDesktopQuestionDeleteContext, verifyNativeQuestionDraft } = require('../services/desktopQuestionDeleteContext');
const { createNativeQuestionDraft } = require('../services/nativeQuestionDraftCreate');
import { readDesktopAuthorizationSession } from '../services/desktopAuthorizationSession.mjs';
import { StudyQuestionButton, useStudyAdmin } from '../components/StudyManagement';
import { QUESTION_TYPES, normalizeQuestionType } from '../constants/questionTypes';
import { splitSearchTerms } from '../utils/highlightText';
import QuestionBasket, { setQuestionBasket, toggleQuestionBasket, useQuestionBasketIds } from '../components/QuestionBasket';
import QuestionPreviewCard from '../components/QuestionPreviewCard';
import QuestionRenderer, { createKaTeXPhysicsOptions } from '../components/QuestionRenderer';
import QuestionStructureEditor from '../components/question-editor/QuestionStructureEditor';
import { normalizeStructureOrder, validateQuestionStructure } from '../components/question-editor/questionStructureOperations';
import type { QuestionRichDocument } from '../types/questionRichContent';
import { createQuestionRichDocument } from '../types/questionRichContent';
import { migrateLegacyQuestion, projectQuestionRichContent } from '../services/questionRichContent';
import { createQuestionEditorSaveGate, createRichDocumentDirtyCoordinator, registerEditorSpaExitGuard, shouldProtectEditorExit } from '../components/question-editor/questionEditorSession'; // utf-8
import {
  cacheQuestionTrees,
  ensureQuestionLocalStoreSeeded,
  getCachedQuestionTree,
  queryQuestionPage,
  questionMetadataFilterOptions,
} from '../services/questionLocalStore';
import './QuestionBankPreview.css';
import '../layout/EditorModal.css';
import '../components/QuestionWindows.css';

const legacyTaxonomyUiEnabled = () => false;
const Select = AutoCloseSelect as typeof AntSelect;
const { Text } = Typography;
// utf-8
const QUESTION_PAGE_SIZE = 10;

const SUBJECTS = HIGH_SCHOOL_SUBJECTS;
const EXAM_TYPES = ['高考真题', '模拟题', '期中考试', '期末考试', '月考', '开学考', '单元测试', '竞赛', '强基计划', '其他'];
const GRADES = ['高一', '高二', '高三'];
const LIMIT_GRADES = ['全部', ...GRADES];
const LIMIT_SEMESTERS = ['全部', '上学期', '下学期'];
const LIMIT_TYPES = ['全部', ...QUESTION_TYPES];
const SEMESTERS = ['上学期', '下学期'];
const LIMIT_EXAM_TYPES = ['全部', ...EXAM_TYPES];
const LIMIT_DIFFICULTIES = [
  { label: '全部', value: '全部' },
  { label: '简单', value: '简单' },
  { label: '中等', value: '中等' },
  { label: '较难', value: '较难' },
];
const LIMIT_STATUSES = [
  { label: '全部', value: '全部' },
  { label: '草稿', value: 'draft' },
  { label: '已发布', value: 'published' },
];

const YEAR_OPTIONS = Array.from({ length: 18 }, (_, i) => {
  const start = new Date().getFullYear() - i;
  const end = start + 1;
  return { label: `${start}-${end}学年`, value: `${start}-${end}` };
});

// Build tree data for Ant Design Tree
function buildTreeData(nodes: KnowledgeNode[], parentId?: string): any[] {
  return nodes
    .filter(n => n.parent_id === parentId || (!parentId && !n.parent_id))
    .sort((a, b) => a.order - b.order)
    .map(n => ({
      key: n.id,
      title: n.name,
      children: buildTreeData(nodes, n.id),
      isLeaf: false,
    }));
}

function filterTreeDataByText(treeData: any[], keyword: string): any[] {
  const term = keyword.trim().toLowerCase();
  if (!term) return treeData;
  return treeData
    .map(node => {
      const children = filterTreeDataByText(node.children || [], term);
      const matched = String(node.title || '').toLowerCase().includes(term);
      return matched || children.length > 0 ? { ...node, children } : null;
    })
    .filter(Boolean);
}

const QuestionBankPreview: React.FC<{ context?: { questionId?: string; questionIds?: string[] }; subject?: string; taggingWorkspace?: boolean }> = ({ context, subject = '物理', taggingWorkspace = false }) => {
  const studyAdmin = useStudyAdmin();
  const [questions, setQuestions] = useState<Question[]>([]);
  const [questionTotal, setQuestionTotal] = useState(0);
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(false);
  const [questionNumbers, setQuestionNumbers] = useState('');
  const [batchValues, setBatchValues] = useState<TaxonomyValues>({});
  const [batchMode, setBatchMode] = useState<'add' | 'replace' | 'remove'>('add');
  const [taggingBusy, setTaggingBusy] = useState(false);
  const taggingGate = React.useRef(false);
  const [modalApi, modalContextHolder] = Modal.useModal();
  const [localStoreReady, setLocalStoreReady] = useState(false);
  const [pageLoading, setPageLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [knowledgeNodes, setKnowledgeNodes] = useState<KnowledgeNode[]>([]);
  const [modelNodes, setModelNodes] = useState<KnowledgeNode[]>([]);
  const [taxonomySystems, setTaxonomySystems] = useState<TaxonomySystem[]>([]);
  const [taxonomyNodes, setTaxonomyNodes] = useState<Record<string, KnowledgeNode[]>>({});
  const [taxonomySelections, setTaxonomySelections] = useState<Record<string, { include: string[]; exclude: string[] }>>({});

  // Multi-select filter state
  const [filterSubjects, setFilterSubjects] = useState<string[]>([subject]);
  const [filterTypes, setFilterTypes] = useState<string[]>(['全部']); // default: 全部
  const [filterExamTypes, setFilterExamTypes] = useState<string[]>(['全部']); // default: 全部
  const [filterGrades, setFilterGrades] = useState<string[]>(['全部']); // default: 全部
  const [filterSemesters, setFilterSemesters] = useState<string[]>(['全部']); // default: 全部
  const [filterYears, setFilterYears] = useState<string[]>([]);
  const [filterDifficulties, setFilterDifficulties] = useState<string[]>(['全部']);
  const [filterStatuses, setFilterStatuses] = useState<string[]>(['全部']);
  const [basketOnly, setBasketOnly] = useState(false);
  const [filterSources, setFilterSources] = useState<string[]>([]);
  const [filterRegions, setFilterRegions] = useState<string[]>([]);
  const [filterSchools, setFilterSchools] = useState<string[]>([]);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [treeSearchText, setTreeSearchText] = useState('');

  // 排除知识点
  const [filterExcludeKnowledgeIds, setFilterExcludeKnowledgeIds] = useState<(string | undefined)[]>([undefined]);
  const [modelSelectedIds, setModelSelectedIds] = useState<(string | undefined)[]>([undefined]);

  // 获取某节点及其所有后代 ID
  const getDescendantIds = (nodes: KnowledgeNode[], parentId: string): string[] => {
    const result: string[] = [parentId];
    const children = nodes.filter(n => n.parent_id === parentId);
    for (const child of children) {
      result.push(...getDescendantIds(nodes, child.id));
    }
    return result;
  };

  const [searchText, setSearchText] = useState<string>('');
  const [appliedSearchText, setAppliedSearchText] = useState<string>('');
  const [selectedRowKeys, setSelectedRowKeys] = useState<string[]>(() => taggingWorkspace ? [...new Set(context?.questionIds || [])] : []);
  const [basketIds] = useQuestionBasketIds();
  const [previewQuestion, setPreviewQuestion] = useState<Question | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<Question | null>(null);
  const [richDocument, setRichDocument] = useState<QuestionRichDocument | null>(null);
  const [editorDirty, setEditorDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [versions, setVersions] = useState<QuestionVersion[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [editingNodeName, setEditingNodeName] = useState('');
  const [addingChildParentId, setAddingChildParentId] = useState<string | null | '__ROOT__'>(null);
  const [addingChildName, setAddingChildName] = useState('');
  const [contextMenuNode, setContextMenuNode] = useState<{ id: string; name: string; x: number; y: number } | null>(null);
  const [deleteConfirmNode, setDeleteConfirmNode] = useState<{ id: string; name: string } | null>(null);
  const [deleteContext, setDeleteContext] = useState<{ capabilities: string[]; deviceId?: string; userId?: string }>({ capabilities: [] });
  const [form] = Form.useForm();
  const saveGate = React.useRef(createQuestionEditorSaveGate()).current;
  const richDirtyCoordinator = React.useRef(createRichDocumentDirtyCoordinator(null)).current;
  const formDirtyRef = React.useRef(false);
  const editorQuestionType = Form.useWatch('type', form);
  const editorSubject = Form.useWatch('subject', form) || subject;
  const editorSystems: TaxonomySystem[] = ((window as any).dbService?.getTaxonomySystems?.(editorSubject) || []);
  const editorNodes = Object.fromEntries(editorSystems.map(system => [system.id, (window as any).dbService?.getTaxonomyNodes?.(system.id) || []]));

  const openRichDocument = (document: QuestionRichDocument) => {
    richDirtyCoordinator.reset(document);
    formDirtyRef.current = false;
    setRichDocument(document);
    setEditorDirty(false);
  };
  const updateRichDocument = (document: QuestionRichDocument) => {
    const richState = richDirtyCoordinator.update(document);
    setRichDocument(document);
    setEditorDirty(formDirtyRef.current || richState.dirty);
  };
  const markFormDirty = () => {
    formDirtyRef.current = true;
    setEditorDirty(true);
  };

  useEffect(() => {
    try {
      setDeleteContext(normalizeDesktopQuestionDeleteContext(readDesktopAuthorizationSession()));
    } catch (_error) {}
  }, []);

  // Knowledge multi-select search state
  const [knowledgeSelectedIds, setKnowledgeSelectedIds] = useState<(string | undefined)[]>([undefined]);

  const dbService = (window as any).dbService;

  useEffect(() => {
    const protectDirtyEditor = (event: BeforeUnloadEvent) => {
      if (!shouldProtectEditorExit(modalVisible, editorDirty)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protectDirtyEditor);
    return () => window.removeEventListener('beforeunload', protectDirtyEditor);
  }, [modalVisible, editorDirty]);
  useEffect(() => registerEditorSpaExitGuard(() => shouldProtectEditorExit(modalVisible, editorDirty)), [modalVisible, editorDirty]);
  const normalizeQuestion = (row: any): Question => ({
    ...row,
    subject: row.subject || '物理',
    type: normalizeQuestionType(row.type),
    content: row.content ?? row.stem ?? '',
    analysis: row.analysis ?? row.explanation ?? '',
    exam_type: row.exam_type || '',
    edit_status: row.edit_status || '未编辑',
    status: row.status || 'draft',
    has_image: !!row.has_image,
    has_formula: !!row.has_formula,
    created_by: row.created_by || '',
    assets: row.assets || [],
    formulas: row.formulas || [],
    knowledge_ids: row.knowledge_ids ?? row.knowledge_point_ids ?? [],
    model_ids: row.model_ids ?? row.model_point_ids ?? [],
    taxonomy_ids: row.taxonomy_ids || {
      knowledge: row.knowledge_ids ?? row.knowledge_point_ids ?? [],
      model: row.model_ids ?? row.model_point_ids ?? [],
    },
  } as Question);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const db = (window as any).dbService;
      try { await db?.refreshAuthorityProjection?.({ notifyConsumers: false }); }
      catch { setLoadError('暂时无法读取最新题库，显示本地已保存的试题。离线修改会在恢复联网后自动提交。'); }
      const cachedKnowledge = await getCachedQuestionTree('knowledge');
      const cachedModels = await getCachedQuestionTree('model');
      if (cachedKnowledge.length > 0) setKnowledgeNodes(cachedKnowledge);
      if (cachedModels.length > 0) setModelNodes(cachedModels);
      if (db) {
        const kn = db.getKnowledgeTree?.() || [];
        const models = db.getModelTree?.() || [];
        if (kn.length > 0) setKnowledgeNodes(kn);
        if (models.length === 0) {
          db.initDefaultModelTree?.();
          const nextModels = db.getModelTree?.() || [];
          setModelNodes(nextModels);
          cacheQuestionTrees(kn, nextModels).catch(() => undefined);
        } else {
          setModelNodes(models);
          cacheQuestionTrees(kn, models).catch(() => undefined);
        }
        await ensureQuestionLocalStoreSeeded(() => (db.getAllQuestions?.() || []).map(normalizeQuestion));
        setLocalStoreReady(true);
        setRefreshNonce(value => value + 1);
      }
    } catch (e) {
      setLoadError('题库读取失败，请刷新重试。');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => {
    loadData();
    window.addEventListener('authority-projection-refreshed', loadData);
    return () => window.removeEventListener('authority-projection-refreshed', loadData);
  }, [loadData]);

  useEffect(() => {
    if (!contextMenuNode) return;
    const close = () => setContextMenuNode(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [contextMenuNode]);

  const activeKnowledgeIds = knowledgeSelectedIds.filter((id): id is string => !!id);
  const activeModelIds = modelSelectedIds.filter((id): id is string => !!id);
  const activeExcludeKnowledgeIds = filterExcludeKnowledgeIds.filter((id): id is string => !!id);
  const searchTerms = useMemo(() => splitSearchTerms(appliedSearchText), [appliedSearchText]);
  const normalizeCheckGroup = (vals: any[]): string[] => {
    if (vals.includes('全部') && vals.length > 1) {
      return vals.filter(v => v !== '全部') as string[];
    }
    return vals.length === 0 ? ['全部'] : vals as string[];
  };
  const resetFilters = () => {
    setFilterTypes(['全部']);
    setFilterExamTypes(['全部']);
    setFilterGrades(['全部']);
    setFilterSemesters(['全部']);
    setFilterYears([]);
    setFilterDifficulties(['全部']);
    setFilterStatuses(['全部']);
    setBasketOnly(false);
    setFilterSources([]);
    setFilterRegions([]);
    setFilterSchools([]);
    setKnowledgeSelectedIds([undefined]);
    setFilterExcludeKnowledgeIds([undefined]);
    setModelSelectedIds([undefined]);
    setTaxonomySelections({});
    setSearchText('');
    setAppliedSearchText('');
  };

  // 将知识点 ID 展开为所有底层后代（用于筛选）
  const expandedIncludeGroups = useMemo(() => activeKnowledgeIds
    .filter(id => !!id)
    .map(id => getDescendantIds(knowledgeNodes, id)), [activeKnowledgeIds.join(','), knowledgeNodes]);
  const expandedExcludeIds = useMemo(() => filterExcludeKnowledgeIds
    .filter((id): id is string => !!id)
    .flatMap(id => getDescendantIds(knowledgeNodes, id)), [filterExcludeKnowledgeIds.join(','), knowledgeNodes]);
  const expandedModelGroups = useMemo(() => activeModelIds
    .filter(id => !!id)
    .map(id => getDescendantIds(modelNodes, id)), [activeModelIds.join(','), modelNodes]);
  const expandedTaxonomyFilters = useMemo(() => Object.fromEntries(taxonomySystems.map(system => {
    const selection = taxonomySelections[system.id] || { include: [], exclude: [] };
    const nodes = taxonomyNodes[system.id] || [];
    return [system.id, {
      includeGroups: selection.include.map(id => getDescendantIds(nodes, id)),
      excludeIds: selection.exclude.flatMap(id => getDescendantIds(nodes, id)),
    }];
  })), [taxonomySystems, taxonomyNodes, taxonomySelections]);

  const getNodeName = (id: string) => {
    const n = knowledgeNodes.find(x => x.id === id);
    return n ? n.name : id;
  };

  const getModelName = (id: string) => {
    const n = modelNodes.find(x => x.id === id);
    return n ? n.name : id;
  };

  const pageQuery = useCallback((page: number) => ({
    page, pageSize: QUESTION_PAGE_SIZE, subjectIds: filterSubjects, types: filterTypes,
    examTypes: filterExamTypes, statuses: filterStatuses, grades: filterGrades,
    semesters: filterSemesters, difficulties: filterDifficulties, years: filterYears,
    basketIds, basketOnly, sources: filterSources, regions: filterRegions, schools: filterSchools,
    searchTerms, searchScope: 'stem' as const, taxonomyFilters: expandedTaxonomyFilters, dedupe: true,
  }), [filterSubjects, filterTypes, filterExamTypes, filterStatuses, filterGrades, filterSemesters,
    filterDifficulties, filterYears, basketIds, basketOnly, filterSources, filterRegions, filterSchools,
    searchTerms, expandedTaxonomyFilters]);
  const refreshQuestionPage = useCallback(async () => {
    if (!localStoreReady) return;
    setPageLoading(true);
    try {
      const result = await queryQuestionPage(pageQuery(currentPage));
      setQuestionTotal(result.total);
      setQuestions(result.rows.map(normalizeQuestion));
    } finally { setPageLoading(false); }
  }, [localStoreReady, refreshNonce, currentPage, pageQuery]);

  const selectByNumbers = async () => {
    if (taggingGate.current) return;
    taggingGate.current = true; setTaggingBusy(true);
    try {
      const numbers = parseQuestionNumbers(questionNumbers, questionTotal);
      const pages = [...new Set(numbers.map(number => Math.ceil(number / QUESTION_PAGE_SIZE)))];
      const results = await Promise.all(pages.map(async page => [page, await queryQuestionPage(pageQuery(page))] as const));
      const byPage = new Map(results);
      const ids = numbers.map(number => byPage.get(Math.ceil(number / QUESTION_PAGE_SIZE))?.rows[(number - 1) % QUESTION_PAGE_SIZE]?.id);
      if (ids.some(id => !id)) throw new Error('筛选结果已变化，请刷新后重新选题');
      setSelectedRowKeys(previous => [...new Set([...previous, ...ids as string[]])]);
      setQuestionNumbers('');
    } catch (error) { message.error((error as Error).message); }
    finally { taggingGate.current = false; setTaggingBusy(false); }
  };
  const saveTaxonomy = (question: Question, next: TaxonomyValues) => {
    if (taggingGate.current) return;
    const previous = questionTaxonomyValues(question);
    const changes = Object.fromEntries(Object.entries(next).filter(([system, ids]) => JSON.stringify(ids) !== JSON.stringify(previous[system] || [])));
    if (!Object.keys(changes).length) return;
    try {
      const db = (window as any).dbService;
      const latest = db?.getAllQuestions?.().find((row: Question) => row.id === question.id);
      if (!latest || db.updateQuestion(question.id, questionTaxonomyPatch(latest, changes)) !== true) throw new Error('打标未保存，请重试');
      const updated = db.getAllQuestions().find((row: Question) => row.id === question.id);
      setQuestions(rows => rows.map(row => row.id === question.id ? normalizeQuestion(updated) : row));
    } catch (error) { message.error((error as Error).message); }
  };
  const saveDifficulty = async (coefficient: number | null, ids: string[]) => {
    if (taggingGate.current || !ids.length) return;
    taggingGate.current = true; setTaggingBusy(true);
    const failed: string[] = [];
    try {
      const db = (window as any).dbService;
      for (const id of ids) {
        const question = db?.getAllQuestions?.().find((row: Question) => row.id === id);
        try {
          if (!question || db.updateQuestion(id, { difficulty_coefficient: coefficient,
            difficulty: coefficientDifficulty(coefficient) ?? question.difficulty ?? 3 }) !== true) failed.push(id);
        } catch { failed.push(id); }
      }
      if (ids.length > 1) setSelectedRowKeys(failed);
      if (failed.length) message.warning(`有 ${failed.length} 题未保存难度，请重试`);
      else message.success('难度系数已保存');
      await loadData();
    } finally { taggingGate.current = false; setTaggingBusy(false); }
  };

  const applyTaxonomyBatch = async () => {
    if (taggingGate.current) return;
    const changes = Object.fromEntries(Object.entries(batchValues).filter(([, ids]) => ids.length));
    if (!selectedRowKeys.length || !Object.keys(changes).length) { message.warning('请先选择试题和体系节点'); return; }
    taggingGate.current = true; setTaggingBusy(true);
    const db = (window as any).dbService;
    const byId = new Map<string, Question>((db?.getAllQuestions?.() || []).map((row: Question) => [row.id, row]));
    const failed: string[] = [];
    try {
      for (const id of selectedRowKeys) {
        try {
          const question = byId.get(id);
          if (!question || db.updateQuestion(id, questionTaxonomyPatch(question, changes, batchMode)) !== true) failed.push(id);
        } catch { failed.push(id); }
      }
      message[failed.length ? 'warning' : 'success'](`已更新 ${selectedRowKeys.length - failed.length} 题的打标${failed.length ? `，${failed.length} 题未完成，已保留选中以便重试` : ''}`);
      setSelectedRowKeys(failed);
      await loadData();
    } finally { taggingGate.current = false; setTaggingBusy(false); }
  };

  useEffect(() => { refreshQuestionPage(); }, [refreshQuestionPage]);

  const dedupedFiltered = questions;
  const filtered = questions;
  const totalPages = Math.max(1, Math.ceil(questionTotal / QUESTION_PAGE_SIZE));
  const safeCurrentPage = Math.min(currentPage, totalPages);
  const visibleFiltered = questions;

  useEffect(() => {
    if (currentPage > totalPages) setCurrentPage(totalPages);
  }, [currentPage, totalPages]);

  useEffect(() => {
    setCurrentPage(1);
  }, [appliedSearchText, filterSubjects, filterTypes, filterExamTypes, filterGrades, filterSemesters, filterYears, filterDifficulties, filterStatuses, basketOnly, filterSources, filterRegions, filterSchools, activeKnowledgeIds.join(','), activeModelIds.join(','), expandedExcludeIds.join(','), taxonomySelections]);

  const jumpToQuestionPage = useCallback((page: number) => {
    setCurrentPage(page);
    requestAnimationFrame(() => {
      const viewport = document.querySelector<HTMLElement>('.app-shell__content') ?? window;
      viewport.scrollTo({ top: 0, behavior: 'auto' });
    });
  }, []);

  const handleCreateKnowledgeNode = useCallback((name: string, parentId?: string | null) => {
    const db = (window as any).dbService;
    if (!db) return;
    db.createKnowledgeNode({ name, parent_id: parentId || null });
    const kn = db.getKnowledgeTree?.() || [];
    setKnowledgeNodes([...kn]);
  }, []);

  const handleRenameKnowledgeNode = useCallback((id: string, name: string) => {
    const db = (window as any).dbService;
    if (!db) return;
    db.updateKnowledgeNode(id, { name });
    const kn = db.getKnowledgeTree?.() || [];
    setKnowledgeNodes([...kn]);
  }, []);

  const handleDeleteKnowledgeNode = useCallback((id: string) => {
    const db = (window as any).dbService;
    if (!db) return;
    db.deleteKnowledgeNode(id);
    const kn = db.getKnowledgeTree?.() || [];
    setKnowledgeNodes([...kn]);
  }, []);

  const handleTreeDrop = (info: any) => {
    const dragKey = info.dragNode.key as string;
    const dropKey = info.node.key as string;
    const dropToGap = info.dropToGap as boolean;
    const dropPosition = info.dropPosition as number;
    if (dragKey === dropKey) return;
    let newParentId: string | null;
    if (dropToGap) {
      const dropNode = knowledgeNodes.find(n => n.id === dropKey);
      newParentId = dropNode?.parent_id || null;
    } else { newParentId = dropKey; }
    const isDescendant = (nodeId: string, ancestorId: string): boolean => {
      const node = knowledgeNodes.find(n => n.id === nodeId);
      if (!node || !node.parent_id) return false;
      if (node.parent_id === ancestorId) return true;
      return isDescendant(node.parent_id, ancestorId);
    };
    if (isDescendant(dropKey, dragKey)) { message.warning('不能将知识点移动到其子节点下'); return; }
    const draggedNode = knowledgeNodes.find(n => n.id === dragKey);
    if (!draggedNode) return;
    const prevParentId = draggedNode.parent_id || null;
    const prevOrder = draggedNode.order;
    const db = (window as any).dbService;
    if (!db) return;
    const isSameLevel = dropToGap && draggedNode.parent_id === newParentId;
    if (isSameLevel) {
      const allNodes = db.getKnowledgeTree?.() || knowledgeNodes;
      const siblings = allNodes
        .filter((n: KnowledgeNode) => n.parent_id === newParentId || (!newParentId && !n.parent_id))
        .sort((a: KnowledgeNode, b: KnowledgeNode) => a.order - b.order);
      const dragIdx = siblings.findIndex((n: KnowledgeNode) => n.id === dragKey);
      let dropIdx = siblings.findIndex((n: KnowledgeNode) => n.id === dropKey);
      if (dragIdx >= 0 && dropIdx >= 0 && dragIdx !== dropIdx) {
        siblings.splice(dragIdx, 1);
        dropIdx = siblings.findIndex((n: KnowledgeNode) => n.id === dropKey);
        siblings.splice(dropPosition > 0 ? dropIdx + 1 : dropIdx, 0, draggedNode);
        siblings.forEach((n: KnowledgeNode, i: number) => db.updateKnowledgeNode(n.id, { order: i }));
      }
    } else { db.updateKnowledgeNode(dragKey, { parent_id: newParentId }); }
    setKnowledgeNodes((db.getKnowledgeTree?.() || []).map((n: any) => ({...n})));
    Modal.confirm({
      className: 'editor-modal editor-modal--confirm', centered: true, width: 440,
      title: '确认移动', content: isSameLevel ? '确定调整该知识点的排序位置？' : '确定将选中知识点及其所有子节点移动到此位置？',
      okText: '移动', cancelText: '取消',
      onOk: () => { message.success(isSameLevel ? '顺序已调整' : '知识点已移动'); },
      onCancel: () => {
        if (isSameLevel) {
          const allNodes = db.getKnowledgeTree?.() || knowledgeNodes;
          const siblings = allNodes
            .filter((n: KnowledgeNode) => n.parent_id === prevParentId || (!prevParentId && !n.parent_id))
            .sort((a: KnowledgeNode, b: KnowledgeNode) => a.order - b.order);
          const dragIdx = siblings.findIndex((n: KnowledgeNode) => n.id === dragKey);
          if (dragIdx >= 0) {
            siblings.splice(dragIdx, 1);
            siblings.splice(Math.min(prevOrder, siblings.length), 0, draggedNode);
            siblings.forEach((n: KnowledgeNode, i: number) => db.updateKnowledgeNode(n.id, { order: i }));
          }
        } else { db.updateKnowledgeNode(dragKey, { parent_id: prevParentId }); }
        setKnowledgeNodes((db.getKnowledgeTree?.() || []).map((n: any) => ({...n})));
        message.info('已取消移动');
      },
    });
  };

  const currentSubject = filterSubjects[0] || '物理';
  const handleTaxonomiesChanged = useCallback((systems: TaxonomySystem[], nodes: Record<string, KnowledgeNode[]>) => {
    setTaxonomySystems(systems);
    setTaxonomyNodes(nodes);
    setKnowledgeNodes(nodes.knowledge || []);
    setModelNodes(nodes.model || []);
    setTaxonomySelections(previous => Object.fromEntries(systems.map(system => [
      system.id,
      { include: (previous[system.id]?.include || []).filter(id => (nodes[system.id] || []).some(node => node.id === id)), exclude: (previous[system.id]?.exclude || []).filter(id => (nodes[system.id] || []).some(node => node.id === id)) },
    ])));
  }, []);
  const metadataOptions = useMemo(() => questionMetadataFilterOptions((dbService?.getAllQuestions?.() || []).map(normalizeQuestion), [currentSubject]), [dbService, refreshNonce, currentSubject]);
  const yearOptions = useMemo(() => {
    const values = new Set<string>(YEAR_OPTIONS.map(option => option.value));
    (dbService?.getAllQuestions?.() || []).forEach((question: any) => { for (const year of [...(question.metadata_labels?.year || []), question.year].filter(Boolean)) values.add(String(year)); });
    return [...values].sort((a, b) => b.localeCompare(a)).map(value => ({ value, label: value.endsWith('学年') ? value : value + '学年' }));
  }, [dbService, refreshNonce]);
  const updateTaxonomySelection = useCallback((systemId: string, mode: 'include' | 'exclude', values: string[]) => {
    setTaxonomySelections(previous => {
      const current = previous[systemId] || { include: [], exclude: [] };
      const other = mode === 'include' ? 'exclude' : 'include';
      return { ...previous, [systemId]: { ...current, [mode]: [...new Set(values)], [other]: current[other].filter(id => !values.includes(id)) } };
    });
  }, []);
  const handleTreeFilterChange = useCallback((systemId: string, nodeId: string, mode: 'include' | 'exclude' | 'clear') => {
    setTaxonomySelections(previous => {
      const current = previous[systemId] || { include: [], exclude: [] };
      return { ...previous, [systemId]: {
        include: [...current.include.filter(id => id !== nodeId), ...(mode === 'include' ? [nodeId] : [])],
        exclude: [...current.exclude.filter(id => id !== nodeId), ...(mode === 'exclude' ? [nodeId] : [])],
      } };
    });
  }, []);
  const subjectKnowledgeNodes = knowledgeNodes.filter((node: any) => !node.subject || filterSubjects.includes(node.subject));
  const changeSubject = (value: string) => {
    resetFilters();
    setSelectedRowKeys([]);
    setBatchValues({});
    setQuestionNumbers('');
    setFilterSubjects([value]);
    setKnowledgeSelectedIds([undefined]);
    setFilterExcludeKnowledgeIds([undefined]);
    setModelSelectedIds([undefined]);
    setTaxonomySelections({});
  };
  useEffect(() => {
    if (subject !== filterSubjects[0]) changeSubject(subject);
  }, [subject, filterSubjects]);
  const subjectModelNodes = modelNodes.filter((node: any) => !node.subject || filterSubjects.includes(node.subject));
  const treeData = buildTreeData(subjectKnowledgeNodes);
  const modelTreeData = buildTreeData(subjectModelNodes);
  const visibleTreeData = filterTreeDataByText(treeData, treeSearchText);
  const visibleModelTreeData = filterTreeDataByText(modelTreeData, treeSearchText);

  const handleSave = async () => {
    if (!richDocument) return;
    const structureErrors = validateQuestionStructure(richDocument, form.getFieldValue('type'));
    if (structureErrors.length > 0) { message.error(structureErrors[0]); return; }
    const values = await form.validateFields();
    const db = (window as any).dbService;
    const projection = projectQuestionRichContent(richDocument);

    const taxonomyPatch = questionTaxonomyPatch(editing || {}, values.taxonomy_ids || {});
    const { model_ids } = taxonomyPatch;

    const data: any = {
      subject: values.subject,
      type: normalizeQuestionType(values.type),
      difficulty: coefficientDifficulty(values.difficulty_coefficient) ?? editing?.difficulty ?? 3,
      difficulty_coefficient: values.difficulty_coefficient ?? null,
      content: projection.stem,
      options: projection.options.map(option => ({ label: option.label, content: option.content, is_correct: option.isCorrect })),
      answer: projection.answer,
      analysis: projection.explanation,
      sub_questions: projection.subQuestions,
      rich_content: richDocument,
      ...taxonomyPatch,
      knowledge_point: values.knowledge_point || '',
      model_point: model_ids.length > 0 ? modelNodes.find(n => n.id === model_ids[0])?.name || '' : '',
      formulas: projection.formulas,
      tags: editing?.tags || [],
      source: values.source || '',
      year: values.year || '',
      grade: values.grade || '',
      semester: values.semester || '',
      exam_type: values.exam_type || '',
      region: (values.regions || []).join('、'), organization_type: values.organization_type || '',
      metadata_labels: { ...(editing?.metadata_labels || {}), region: values.regions || [] },
      school_ids: values.school_ids || [], school: ((window as any).dbService?.getAllSchools?.() || []).filter((resource: any) => (values.school_ids || []).includes(resource.id)).map((resource: any) => resource.name).join('、'),
      edit_status: '已编辑',
      status: editing?.status || 'draft',
      has_image: projection.hasImage,
      has_formula: projection.hasFormula,
      created_by: editing?.created_by || '',
    };

    if (editing) {
      if (!db?.updateQuestion) throw new Error('LOCAL_QUESTION_STORE_UNAVAILABLE');
      if (db.updateQuestion(editing.id, data) !== true) throw new Error('LOCAL_QUESTION_UPDATE_FAILED');
    } else {
      try { await createNativeQuestionDraft(db, data); } catch (_error) { message.error('DRAFT_PROVENANCE_UNAVAILABLE'); return; }
    }
    richDirtyCoordinator.markSaved(richDocument);
    formDirtyRef.current = false;
    setModalVisible(false);
    setEditing(null);
    setRichDocument(null);
    setEditorDirty(false);
    setVersions([]);
    form.resetFields();
    loadData();
  };

  const handleDelete = async (id: string) => {
    const question = questions.find(item => item.id === id);
    const presentation = questionDeletePresentation(question, deleteContext);
    if (!presentation.enabled) { message.warning(presentation.reason); return; }
    let ok = false;
    if (question?.storage_state === 'cloud_cached') {
      ok = Boolean((window as any).dbService.deleteCloudCachedQuestion(id));
    } else { const session = readDesktopAuthorizationSession(); ok = Boolean((window as any).dbService.deleteQuestion(id, await verifyNativeQuestionDraft(id, session))); }
    if (!ok) { message.error('Delete failed'); return; }
    setQuestions(previous => previous.filter(item => item.id !== id));
    setQuestionTotal(previous => Math.max(0, previous - 1));
  };

  const handleCopy = async (id: string) => {
    const q = questions.find(x => x.id === id);
    if (!q) return;
    const db = (window as any).dbService;
    const { id: oid, created_at, updated_at, ...rest } = q;
    try { await createNativeQuestionDraft(db, { ...rest }); } catch (_error) { message.error('DRAFT_PROVENANCE_UNAVAILABLE'); return; }
    loadData();
    message.success('已创建变式题副本');
  };

  const handleBatchDelete = async () => {
    const db = (window as any).dbService;
    const allowed = selectedRowKeys.filter(id => questionDeletePresentation(questions.find(item => item.id === id), deleteContext).enabled);
    const settled = await Promise.allSettled(allowed.map(async id => {
      const question = questions.find(item => item.id === id);
      const ok = question?.storage_state === 'cloud_cached'
        ? Boolean(db.deleteCloudCachedQuestion(id))
        : Boolean(db.deleteQuestion(id, await verifyNativeQuestionDraft(id, readDesktopAuthorizationSession())));
      if (!ok) throw new Error('DELETE_FAILED'); return id;
    }));
    const succeeded = settled.filter((item): item is PromiseFulfilledResult<string> => item.status === 'fulfilled').map(item => item.value);
    setQuestions(previous => previous.filter(item => !succeeded.includes(item.id)));
    setQuestionTotal(previous => Math.max(0, previous - succeeded.length));
    setSelectedRowKeys(previous => previous.filter(id => !succeeded.includes(id)));
    message.info(`Deleted ${succeeded.length}; failed ${selectedRowKeys.length - succeeded.length}`);
  };

  const handleBatchTaxonomy = (systemId: string, nodeId: string) => {
    const db = (window as any).dbService;
    const byId = new Map<string, Question>((db?.getAllQuestions?.() || questions).map((q: Question) => [q.id, q]));
    const failed: string[] = [];
    for (const id of selectedRowKeys) {
      try {
        const q = byId.get(id);
        const previous = q?.taxonomy_ids?.[systemId] || (systemId === 'knowledge' ? q?.knowledge_ids : systemId === 'model' ? q?.model_ids : []) || [];
        if (!q || !db.setQuestionTaxonomyNodes(id, systemId, [...new Set([...previous, nodeId])])) failed.push(id);
      } catch { failed.push(id); }
    }
    message[failed.length ? 'warning' : 'success'](`已关联 ${selectedRowKeys.length - failed.length} 题${failed.length ? `，${failed.length} 题未完成，请重试` : ''}`);
    setSelectedRowKeys(failed); loadData();
  };

  const handleSearch = () => {
    setAppliedSearchText(searchText);
  };

  useEffect(() => {
    const focusQuestion = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id) return;
      const target = document.getElementById(`question-card-${id}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('qb-question-card-focus');
        window.setTimeout(() => target.classList.remove('qb-question-card-focus'), 1600);
        return;
      }
      const exists = questions.some(question => question.id === id);
      if (exists) {
        message.info('该试题不在当前筛选结果中，可重置筛选后查看');
      }
    };
    window.addEventListener('question-basket-focus', focusQuestion as EventListener);
    return () => window.removeEventListener('question-basket-focus', focusQuestion as EventListener);
  }, [questions]);

  const handleBatchKnowledge = (knowledgeId: string) => {
    const db = (window as any).dbService;
    selectedRowKeys.forEach(id => {
      const q = questions.find(x => x.id === id);
      if (q) {
        if (db.addQuestionKnowledgePoints) {
          db.addQuestionKnowledgePoints(id, [knowledgeId]);
        } else {
          const ids = [...new Set([...(q.knowledge_ids || []), knowledgeId])];
          db.updateQuestion(id, { knowledge_ids: ids });
        }
      }
    });
    loadData();
  };

  const handleBatchModel = (modelId: string) => {
    const db = (window as any).dbService;
    selectedRowKeys.forEach(id => {
      const q = questions.find(x => x.id === id);
      if (q) {
        if (db.addQuestionModelPoints) {
          db.addQuestionModelPoints(id, [modelId]);
        } else {
          const ids = [...new Set([...(q.model_ids || []), modelId])];
          db.updateQuestion(id, { model_ids: ids, model_point: modelNodes.find(n => n.id === modelId)?.name || q.model_point || '' });
        }
      }
    });
    loadData();
  };

  // Move the chosen questions into the shared basket. The editor owns cloud export.
  const handleBatchGroupExam = () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先勾选需要组卷的题目');
      return;
    }
    const selected = Array.from(new Set(selectedRowKeys));
    setQuestionBasket(selected);
    localStorage.setItem('question_basket_selected', JSON.stringify(selected));
    window.dispatchEvent(new CustomEvent('navigate-page', { detail: 'question-bank-paper' }));
  };

  const difficultyColor = (coefficient?: number | null) => {
    const level = coefficientDifficulty(coefficient);
    return level === 2 ? 'green' : level === 3 ? 'orange' : level === 4 ? 'red' : 'default';
  };

  const openEditModal = (r: Question) => {
    const db = (window as any).dbService;
    setEditing(r);
    openRichDocument(normalizeStructureOrder(r.rich_content?.type === 'question-document' ? createQuestionRichDocument(r.rich_content) : migrateLegacyQuestion(r as any)));
    setVersions(db?.getLatestQuestionVersions?.(r.id, 5) || []);

    form.setFieldsValue({
      subject: r.subject || '物理', type: normalizeQuestionType(r.type), difficulty: r.difficulty, difficulty_coefficient: r.difficulty_coefficient ?? null,
      knowledge_point: r.knowledge_point,
      model_point: r.model_point,
      taxonomy_ids: questionTaxonomyValues(r),
      tags: (r.tags || []).join(','),
      source: r.source, year: r.year, grade: r.grade,
              semester: r.semester, exam_type: r.exam_type || '',
              regions: labelValues(r,'region'), organization_type: r.organization_type || '', school: r.school, school_ids: r.school_ids || [],
    });
    setModalVisible(true);
  };

  const openedIssue = React.useRef<string>();
  useEffect(() => {
    if (!context?.questionId || openedIssue.current === context.questionId) return;
    const question = (window as any).dbService?.getAllQuestions?.().find((item: Question) => item.id === context.questionId);
    if (question) { openedIssue.current = context.questionId; openEditModal(question); }
  }, [context?.questionId, questions]);

  // utf-8 restore confirmation
  const restoreVersion = (version: QuestionVersion) => {
    if (!editing) return;
    const restore = () => {
      const db = (window as any).dbService;
      const restored = db?.restoreQuestionVersion?.(editing.id, version.id);
      if (!restored) { message.error('\u7248\u672c\u6062\u590d\u5931\u8d25'); return; }
      message.success(`\u5df2\u6062\u590d\u5230\u7248\u672c ${version.version_no}`);
      setModalVisible(false); setEditing(null); setRichDocument(null); setEditorDirty(false); setVersions([]); form.resetFields(); loadData();
    };
    if (!editorDirty) restore();
    else modalApi.confirm({ className:'editor-modal editor-modal--confirm', centered:true, width:440, title: '\u5f53\u524d\u4fee\u6539\u5c1a\u672a\u4fdd\u5b58', content: '\u6062\u590d\u5386\u53f2\u7248\u672c\u5c06\u4e22\u5f03\u5f53\u524d\u4fee\u6539\uff0c\u662f\u5426\u7ee7\u7eed\uff1f', onOk: restore });
  };

  const columns: any[] = [
    {
      title: '题干', dataIndex: 'content', key: 'content', ellipsis: true,
      render: (t: string, r: Question) => (
        <div>
          <QuestionRenderer content={t} inline />
          {r.tags && r.tags.length > 0 && (
            <div style={{ marginTop: 4 }}>
              {r.tags.map(tag => <Tag key={tag} color="blue" style={{ fontSize: 10 }}>{tag}</Tag>)}
            </div>
          )}
        </div>
      )
    },
    { title: '科目', dataIndex: 'subject', key: 'subject', width: 65, render: (s: string) => <Tag>{s}</Tag> },
    { title: '题型', dataIndex: 'type', key: 'type', width: 75 },
    {
      title: '难度', dataIndex: 'difficulty_coefficient', key: 'difficulty', width: 60,
      render: (d: number) => <Tag color={difficultyColor(d)}>{difficultyLabel(d)}</Tag>
    },
    {
      title: '知识点', key: 'knowledge', width: 120, ellipsis: true,
      render: (_: any, r: Question) => (
        <span style={{ fontSize: 12, color: '#666' }}>
          {(r.knowledge_ids || []).map(id => getNodeName(id)).join('、') || r.knowledge_point || '-'}
        </span>
      )
    },
    {
      title: '模型', key: 'model', width: 120, ellipsis: true,
      render: (_: any, r: Question) => (
        <span style={{ fontSize: 12, color: '#666' }}>
          {(r.model_ids || []).map(id => getModelName(id)).join('、') || r.model_point || '-'}
        </span>
      )
    },
    {
      title: '来源', key: 'source', width: 80,
      render: (_: any, r: Question) => r.exam_type ? <Tag>{r.exam_type}</Tag> : '-'
    },
    { title: '年级', dataIndex: 'grade', key: 'grade', width: 70, render: (g: string) => g || '-' },
    { title: '学年', dataIndex: 'year', key: 'year', width: 70, render: (y: string) => y || '-' },
    { title: '学期', dataIndex: 'semester', key: 'semester', width: 70, render: (s: string) => s || '-' },
    {
      title: '操作', key: 'action', width: 130,
      render: (_: any, r: Question) => (
        <Space size={0} className={questionDeletePresentation(r, deleteContext).visible ? '' : 'question-delete-hidden'}>
          <Tooltip title="编辑"><Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEditModal(r)} /></Tooltip>
          <Tooltip title="创建变式"><Button type="link" size="small" icon={<CopyOutlined />} onClick={() => handleCopy(r.id)} /></Tooltip>
          <Popconfirm title="确定删除？" onConfirm={() => handleDelete(r.id)}>
            <Tooltip title="删除"><Button type="link" size="small" danger icon={<DeleteOutlined />} /></Tooltip>
          </Popconfirm>
        </Space>
      )
    },
  ];

  const menu = (
    <Menu onClick={({ key }) => handleBatchKnowledge(key)}>
      {knowledgeNodes.map(n => (
        <Menu.Item key={n.id}>{n.name}</Menu.Item>
      ))}
    </Menu>
  );

  const modelMenu = (
    <Menu onClick={({ key }) => handleBatchModel(key)}>
      {modelNodes.map(n => (
        <Menu.Item key={n.id}>{n.name}</Menu.Item>
      ))}
    </Menu>
  );

  const nodeTitleRender = useCallback((nodeData: any) => {
    const nodeId = nodeData.key as string;
    const nodeName = nodeData.title as string;
    const isIncluded = knowledgeSelectedIds.filter(id => !!id).includes(nodeId);
    const isExcluded = filterExcludeKnowledgeIds.includes(nodeId);
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 2, padding: '1px 0' }}>
        <span style={{ flex: 1, userSelect: 'none', fontSize: 13 }}>{nodeName}</span>
        <Button type="link" size="small"
          style={{ color: isIncluded ? '#1890ff' : '#999', fontSize: 11, padding: '0 2px', minWidth: 'auto', height: 18 }}
          onClick={e => {
            e.stopPropagation();
            if (isIncluded) {
              setKnowledgeSelectedIds(prev => prev.filter(id => id !== nodeId));
            } else {
              setKnowledgeSelectedIds(prev => [...prev.filter(id => !!id), nodeId]);
              setFilterExcludeKnowledgeIds(prev => prev.filter(id => id !== nodeId));
            }
          }}
        >{isIncluded ? '✓已选' : '包含'}</Button>
        <Button type="link" size="small" danger={isExcluded}
          style={{ color: isExcluded ? '#ff4d4f' : '#999', fontSize: 11, padding: '0 2px', minWidth: 'auto', height: 18 }}
          onClick={e => {
            e.stopPropagation();
            if (isExcluded) {
              setFilterExcludeKnowledgeIds(prev => prev.filter(id => id !== nodeId));
            } else {
              setFilterExcludeKnowledgeIds(prev => [...prev, nodeId]);
              setKnowledgeSelectedIds(prev => prev.filter(id => id !== nodeId));
            }
          }}
        >{isExcluded ? '✗已排' : '不含'}</Button>
      </div>
    );
  }, [knowledgeSelectedIds, filterExcludeKnowledgeIds]);

  return (
    <Row gutter={16} className="qb-preview-page">
      {modalContextHolder}
      {loadError && <Col span={24}><Alert type="warning" showIcon message={loadError} /></Col>}
      {/* Knowledge Tree Sidebar */}
        <Col span={24} className="qb-directory-toggle">
          <Button aria-expanded={directoryOpen} aria-controls="qb-directory" onClick={() => setDirectoryOpen(open => !open)}>
            {directoryOpen ? '收起知识目录' : '知识目录'}
          </Button>
        </Col>
        <Col span={5} id="qb-directory" className={'qb-preview-sidebar' + (directoryOpen ? ' is-open' : '')}>
          <Card
            size="small"
            className="qb-preview-tree-card"
          >
            <TaxonomyManager subject={currentSubject} compact readOnly={taggingWorkspace} database={dbService} onChanged={handleTaxonomiesChanged} filterSelections={taxonomySelections} onFilterChange={handleTreeFilterChange} />
            {legacyTaxonomyUiEnabled() && <>
            <Input
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索知识点/模型"
              value={treeSearchText}
              onChange={event => setTreeSearchText(event.target.value)}
              className="qb-tree-search"
            />
            <div className="knowledge-tree">
            <Tree
              treeData={visibleTreeData} titleRender={nodeTitleRender}
              showIcon={false}
              showLine={{ showLeafIcon: false }}
              blockNode allowDrop={() => false}
              onSelect={(keys) => {
                if (keys.length > 0) {
                  setKnowledgeSelectedIds(keys as string[]);
                }
              }}
              style={{ fontSize: 13 }} />
            </div>
            <Divider className="qb-tree-divider" />
            <div className="qb-tree-section-title qb-model-tree-title"><AimOutlined /> 模型树</div>
            <div className="knowledge-tree">
              <Tree
                treeData={visibleModelTreeData}
                showIcon={false}
                showLine={{ showLeafIcon: false }}
                blockNode
                allowDrop={() => false}
                onSelect={(keys) => {
                  if (keys.length > 0) {
                    setModelSelectedIds(keys as string[]);
                  }
                }}
                style={{ fontSize: 13 }}
              />
            </div>
            </>}
          </Card>
        </Col>

      {/* Main Content */}
      <Col span={19} className="qb-preview-main">
        <Card className="qb-preview-main-card">
          {/* Filters */}
          {!taggingWorkspace && <div className="qb-filter-panel">
            <QuestionBankFilters key={currentSubject} subject={currentSubject}
              rows={[
                { id: 'exam', label: '考试类型', options: LIMIT_EXAM_TYPES.map(value => ({ value, label: value })), values: filterExamTypes, onChange: setFilterExamTypes },
                { id: 'type', label: '题型', options: LIMIT_TYPES.map(value => ({ value, label: value })), values: filterTypes, onChange: setFilterTypes },
                { id: 'difficulty', label: '难度', options: LIMIT_DIFFICULTIES, values: filterDifficulties, onChange: setFilterDifficulties },
                { id: 'grade', label: '年级', options: LIMIT_GRADES.map(value => ({ value, label: value })), values: filterGrades, onChange: setFilterGrades },
                { id: 'semester', label: '学期', options: LIMIT_SEMESTERS.map(value => ({ value, label: value })), values: filterSemesters, onChange: setFilterSemesters },
                { id: 'status', label: '发布状态', options: LIMIT_STATUSES, values: filterStatuses, onChange: setFilterStatuses },
              ]}
              years={yearOptions} selectedYears={filterYears} onYearsChange={setFilterYears}
              metadataRows={[
                { id: 'sources', label: '导入卷名', options: metadataOptions.sources.map(value => ({ value, label: value })), values: filterSources, onChange: setFilterSources },
                { id: 'regions', label: '地区', options: metadataOptions.regions.map(value => ({ value, label: value })), values: filterRegions, onChange: setFilterRegions },
                { id: 'schools', label: '学校或联盟', options: metadataOptions.schools.map(value => ({ value, label: value })), values: filterSchools, onChange: setFilterSchools },
              ]}
              systems={taxonomySystems} nodes={taxonomyNodes} selections={taxonomySelections}
              actions={<>
                <Checkbox checked={basketOnly} onChange={event => setBasketOnly(event.target.checked)}>只看已加入试题篮</Checkbox>
                <Button size="small" aria-label="重置" type="link" icon={<ReloadOutlined />} onClick={resetFilters}>重置</Button>
                <div className="qb-result-search">
                  <Input size="small" placeholder="在结果中搜索" aria-label="在结果中搜索" allowClear
                    prefix={<SearchOutlined />} value={searchText}
                    onChange={event => setSearchText(event.target.value)} onPressEnter={handleSearch} />
                  <Button size="small" type="primary" icon={<SearchOutlined />} onClick={handleSearch}>搜索</Button>
                </div>
                <Text className="qb-result-count" type="secondary" aria-live="polite">共 {questionTotal} 题</Text>
              </>}
              onSelectionChange={updateTaxonomySelection}
            />
            <QuestionBasket besideFilters />
          </div>}

          {taggingWorkspace && <div className="qb-tagging-toolbar">
            <Text strong>批量打标</Text>
            <QuestionDifficultyField batch disabled={taggingBusy || !selectedRowKeys.length} onSave={value => saveDifficulty(value, selectedRowKeys)} />
            <Text type="secondary">系数越大越容易；简单 0.70–1.00，中等 0.40–不足 0.70，较难 0–不足 0.40。</Text>
            <Text type="secondary">每题下方按当前学科显示全部体系，可搜索任意层级节点并多选。联网后会自动同步更改。</Text>
            <Space wrap>
              <Checkbox disabled={taggingBusy || pageLoading || loading} checked={!!visibleFiltered.length && visibleFiltered.every(q => selectedRowKeys.includes(q.id))}
                indeterminate={visibleFiltered.some(q => selectedRowKeys.includes(q.id)) && !visibleFiltered.every(q => selectedRowKeys.includes(q.id))}
                onChange={event => setSelectedRowKeys(previous => event.target.checked ? [...new Set([...previous, ...visibleFiltered.map(q => q.id)])] : previous.filter(id => !visibleFiltered.some(q => q.id === id)))}>全选本页</Checkbox>
              <Input aria-label="批量选择题号" placeholder="题号：1, 3, 8-12（支持跨页）" value={questionNumbers} disabled={taggingBusy || pageLoading || loading}
                onChange={event => setQuestionNumbers(event.target.value)} onPressEnter={selectByNumbers} />
              <Button aria-label="按题号加入选择" disabled={pageLoading || loading} loading={taggingBusy} onClick={selectByNumbers}>按题号加入选择</Button>
              <Text className="qb-tagging-selection">已选 {selectedRowKeys.length} 题（跨页保留）</Text>
              <Button disabled={taggingBusy || !selectedRowKeys.length} onClick={() => setSelectedRowKeys([])}>清空选择</Button>
            </Space>
            <Text type="secondary">题号以当前学科题目左侧的编号为准；批量操作只作用于下方已选节点的体系，其余体系保持原值。</Text>
            <QuestionTaxonomyFields systems={taxonomySystems} nodes={taxonomyNodes} value={batchValues} onChange={setBatchValues} disabled={taggingBusy} />
            <Space wrap>
              <AntSelect aria-label="批量打标方式" value={batchMode} disabled={taggingBusy} style={{ width: 150 }} onChange={setBatchMode}
                options={[{ value: 'add', label: '追加节点' }, { value: 'replace', label: '替换所选体系' }, { value: 'remove', label: '移除节点' }]} />
              <Button aria-label="应用到所选试题" type="primary" onClick={applyTaxonomyBatch} loading={taggingBusy} disabled={!selectedRowKeys.length}>应用到所选试题</Button>
            </Space>
          </div>}
          {/* Table */}
          <div className="qb-question-display-viewport">
            <div className="qb-question-display-stage">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {questionTotal === 0 && !pageLoading ? <Empty description="暂无试题" /> : visibleFiltered.map((q, idx) => {
              const inBasket = !taggingWorkspace && basketIds.includes(q.id);
              return (
                <div key={q.id} data-question-id={q.id} className={taggingWorkspace ? 'qb-tagging-question' : undefined}>
                <QuestionPreviewCard
                  selectable={taggingWorkspace}
                  checked={selectedRowKeys.includes(q.id)}
                  onCheckChange={checked => { if (!taggingGate.current) setSelectedRowKeys(previous => checked ? [...new Set([...previous, q.id])] : previous.filter(id => id !== q.id)); }}
                  question={q}
                  index={(safeCurrentPage - 1) * QUESTION_PAGE_SIZE + idx}
                  terms={searchTerms}
                  knowledgeNames={(q.knowledge_ids || []).map(getNodeName)}
                  modelNames={(q.model_ids || []).map(getModelName)}
                  taxonomyLabels={taggingWorkspace ? [] : taxonomySystems.map(system => ({ id: system.id, name: system.name,
                    values: (questionTaxonomyValues(q)[system.id] || []).map(id => taxonomyNodes[system.id]?.find(node => node.id === id)?.name || id) }))}
                  inBasket={inBasket}
                  onEdit={() => openEditModal(q)}
                  studyAction={studyAdmin && !taggingWorkspace && q.storage_state !== 'local_draft'
                    ? <StudyQuestionButton id={q.id} /> : undefined}
                    onDelete={questionDeletePresentation(q, deleteContext).enabled ? () => { void handleDelete(q.id); } : undefined}
                  onToggleBasket={taggingWorkspace ? undefined : () => toggleQuestionBasket(q.id)}
                />
                {taggingWorkspace && <QuestionDifficultyField value={q.difficulty_coefficient} disabled={taggingBusy} onSave={value => saveDifficulty(value, [q.id])} />}
                {taggingWorkspace && <QuestionTaxonomyFields systems={taxonomySystems} nodes={taxonomyNodes}
                  value={questionTaxonomyValues(q)} onChange={next => saveTaxonomy(q, next)} disabled={taggingBusy} />}
                </div>
              );
            })}
              </div>
            </div>
          </div>
          {questionTotal > 0 && (
            <div className="qb-question-pagination">
              <Pagination
                current={safeCurrentPage}
                total={questionTotal}
                pageSize={QUESTION_PAGE_SIZE}
                showSizeChanger={false}
                showQuickJumper
                showTotal={total => `共 ${total} 题`}
                onChange={jumpToQuestionPage}
              />
            </div>
          )}
        </Card>
      </Col>

      {/* Preview Modal */}
      <Modal
        title={<span><EyeOutlined /> 查看题目</span>}
        className="editor-modal question-preview-modal"
        centered
        open={!!previewQuestion}
        onCancel={() => setPreviewQuestion(null)}
        footer={<Button onClick={() => setPreviewQuestion(null)}>关闭</Button>}
        width={700}
        destroyOnClose
      >
        {previewQuestion && (
          <div className="question-preview-modal__content">
            <div style={{ marginBottom: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Tag color="blue">{previewQuestion.subject}</Tag>
              <Tag color="purple">{previewQuestion.type}</Tag>
              <Tag color={difficultyColor(previewQuestion.difficulty_coefficient)}>{difficultyLabel(previewQuestion.difficulty_coefficient)}</Tag>
              {previewQuestion.exam_type && <Tag>{previewQuestion.exam_type}</Tag>}
              {previewQuestion.grade && <Tag>{previewQuestion.grade}</Tag>}
              {previewQuestion.year && <Tag>{previewQuestion.year}</Tag>}
            </div>
            <QuestionRenderer
              content={previewQuestion.content}
              options={previewQuestion.options}
              questionType={previewQuestion.type}
              answer={previewQuestion.answer}
              analysis={previewQuestion.analysis}
            />
          </div>
        )}
      </Modal>

      {/* Add/Edit Modal */}
      <Modal
        title={editing ? '编辑题目' : '添加题目'}
        open={modalVisible}
        className="editor-modal question-editor-modal"
        centered
        okText="保存"
        cancelText="取消"
        wrapClassName="taxonomy-edit-modal"
        onOk={async () => { setSaving(true); const result = await saveGate(handleSave); if (!result.ok && result.owned) message.error(`\u4fdd\u5b58\u5931\u8d25\uff1a${(result.error as any)?.message || '\u8bf7\u91cd\u8bd5'}`); if (result.owned) setSaving(false); }}
        onCancel={() => {
          const close = () => { setModalVisible(false); setEditing(null); setRichDocument(null); setEditorDirty(false); setVersions([]); form.resetFields(); };
          if (!editorDirty) close();
          else modalApi.confirm({ className:'editor-modal editor-modal--confirm', centered:true, width:440, title: '\u5c1a\u6709\u672a\u4fdd\u5b58\u7684\u4fee\u6539', content: '\u786e\u5b9a\u79bb\u5f00\u5417\uff1f', onOk: close });
        }}
        confirmLoading={saving}
        maskClosable={!editorDirty}
        keyboard={!editorDirty}
        width={720}
        destroyOnClose
      >
        <Form form={form} className="question-editor-modal__form" layout="vertical" onValuesChange={markFormDirty}>
          <Row gutter={[12, 0]} className="question-editor-modal__metadata">
            <Col xs={12} sm={8}>
              <Form.Item name="subject" label="科目" rules={[{ required: true }]}>
                <Select>{SUBJECTS.map(s => <Select.Option key={s} value={s}>{s}</Select.Option>)}</Select>
              </Form.Item>
            </Col>
            <Col xs={12} sm={8}>
              <Form.Item name="type" label="题型" rules={[{ required: true }]}>
                <Select>{QUESTION_TYPES.map(t => <Select.Option key={t} value={t}>{t}</Select.Option>)}</Select>
              </Form.Item>
            </Col>
            <Col xs={12} sm={6}>
              <Form.Item name="difficulty_coefficient" label="难度系数" rules={[{ validator: (_rule, value) => validDifficultyCoefficient(value ?? null) ? Promise.resolve() : Promise.reject(new Error('系数必须在 0 到 1 之间')) }]}>
                <InputNumber min={0} max={1} step={0.01} placeholder="0 ~ 1" style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>

          {/* utf-8 rich structure */}
          {richDocument && <QuestionStructureEditor value={richDocument} disabled={saving} questionType={editorQuestionType} imageAssets={editing?.assets || []} onChange={updateRichDocument} />}

          <Divider orientation="left" style={{ fontSize: 12 }}>扩展信息</Divider>

          <Row gutter={[12, 0]} className="question-editor-modal__metadata">
            <Col xs={12} sm={8}>
              <Form.Item name="exam_type" label="考试类型">
                <Select allowClear>{EXAM_TYPES.map(t => <Select.Option key={t} value={t}>{t}</Select.Option>)}</Select>
              </Form.Item>
            </Col>
            <Col xs={12} sm={8}>
              <Form.Item name="organization_type" label="考试组织方式"><Select allowClear options={ORGANIZATION_TYPES.map((value: string) => ({value,label:value}))} /></Form.Item>
              <Form.Item name="regions" label="覆盖地区" extra="可填写多个市，也可留空；不从联盟成员推定范围。"><AntSelect mode="tags" options={metadataOptions.regions.map(value => ({value,label:value}))} /></Form.Item>
            </Col>
            <Col xs={24} sm={8}>
              <Form.Item name="school_ids" label="学校或联盟"><AntSelect mode="multiple" showSearch optionFilterProp="label" options={((window as any).dbService?.getAllSchools?.() || []).map((resource: any) => ({value: resource.id, label: resource.name}))} /></Form.Item>
            </Col>
          </Row>

          <Row gutter={[12, 0]} className="question-editor-modal__metadata">
            <Col xs={12} sm={7}>
              <Form.Item name="grade" label="年级">
                <Select allowClear>{['高一', '高二', '高三', '复习'].map(g => <Select.Option key={g} value={g}>{g}</Select.Option>)}</Select>
              </Form.Item>
            </Col>
            <Col xs={12} sm={5}>
              <Form.Item name="year" label="年份"><Input placeholder="2026" /></Form.Item>
            </Col>
            <Col xs={12} sm={5}>
              <Form.Item name="semester" label="学期">
                <Select allowClear>{['上学期', '下学期'].map(s => <Select.Option key={s} value={s}>{s}</Select.Option>)}</Select>
              </Form.Item>
            </Col>
          </Row>

          <Form.Item name="taxonomy_ids" label="体系标签">
            <QuestionTaxonomyFields systems={editorSystems} nodes={editorNodes} disabled={saving} />
          </Form.Item>
          {editing && (
            <>
              <Divider orientation="left" style={{ fontSize: 12 }}>版本记录</Divider>
              {versions.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无历史版本" />
              ) : (
                <Space direction="vertical" style={{ width: '100%' }}>
                  {versions.map((version, index) => (
                    <Card key={version.id} size="small" bodyStyle={{ padding: 10 }}>
                      <Row align="middle" gutter={12}>
                        <Col>{index + 1}.</Col>
                        <Col flex="80px"><Tag color="blue">版本 {version.version_no}</Tag></Col>
                        <Col flex="auto">
                          <div style={{ fontSize: 12, color: '#666' }}>{new Date(version.created_at).toLocaleString()}</div>
                          <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {version.snapshot.content || '空题干'}
                          </div>
                        </Col>
                        <Col><Button size="small" onClick={() => restoreVersion(version)}>恢复</Button></Col>
                      </Row>
                    </Card>
                  ))}
                </Space>
              )}
            </>
          )}
        </Form>
      </Modal>
    </Row>
  );
};

export default QuestionBankPreview;
