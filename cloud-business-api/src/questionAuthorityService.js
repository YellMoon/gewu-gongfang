'use strict';

const crypto = require('crypto');
const { types } = require('util');
const { validateChoiceQuestionStructure } = require('./questionChoiceStructure');
const { normalizeQuestionRichContent, projectQuestionRichContent } = require('../../shared/questionRichContentContract');
const { validDifficultyCoefficient } = require('../../shared/questionDifficulty');
const { mergeExactImportedQuestion } = require('./questionImportDeduplication');

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function plainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !types.isProxy(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function exact(value, keys) {
  if (!plainObject(value) || Reflect.ownKeys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return value;
}

function text(value, { nullable = false, max = 1048576 } = {}) {
  if (value === null && nullable) return null;
  if (typeof value !== 'string' || value !== value.trim() || !value || value.length > max) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return value;
}

function json(value, { array = false, nullable = false } = {}) {
  if (value === null && nullable) return null;
  if (array ? !Array.isArray(value) : !plainObject(value)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  try {
    const serialized = stableJson(value);
    if (serialized.length > 1048576) throw failure('CLOUD_QUESTION_INPUT_INVALID');
    return serialized;
  } catch (error) {
    if (error?.code === 'CLOUD_QUESTION_INPUT_INVALID') throw error;
    throw failure('CLOUD_QUESTION_INPUT_INVALID');
  }
}

function stableJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(',')}]`;
  if (!plainObject(value)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const keys = Object.keys(value).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
}

function canonicalContentHash({ stem, answer, explanation, options, richContent }) {
  return crypto.createHash('sha256').update(stableJson({ stem, answer, explanation, options, richContent }), 'utf8').digest('hex');
}

function canonicalHash(value) {
  return crypto.createHash('sha256').update(stableJson(value), 'utf8').digest('hex');
}

const LEGACY_QUESTION_FIELDS = new Set([
  'id', 'subject', 'subject_id', 'chapter_id', 'type', 'difficulty', 'difficulty_coefficient', 'status',
  'content', 'stem', 'options', 'answer', 'analysis', 'explanation', 'rich_content',
  'knowledge_point_ids', 'model_point_ids', 'taxonomy_ids', 'source', 'year', 'grade',
  'semester', 'exam_type', 'region', 'school', 'edit_status', 'has_image', 'has_formula',
  'import_task_id', 'import_item_id', 'import_item_index', 'import_content_hash', 'metadata_labels', 'school_ids', 'organization_type',
]);

function importBinding(value) {
  const binding = exact(value, ['taskId', 'itemId', 'itemIndex', 'contentHash']);
  const taskId = text(binding.taskId, { max: 160 });
  const itemId = text(binding.itemId, { max: 160 });
  if (!/^question_import_task_[A-Za-z0-9_-]{1,128}$/.test(taskId)
    || !/^question_import_item_[A-Za-z0-9_-]{1,128}$/.test(itemId)
    || !Number.isSafeInteger(binding.itemIndex) || binding.itemIndex < 0
    || typeof binding.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(binding.contentHash)) {
    throw failure('CLOUD_QUESTION_INPUT_INVALID');
  }
  return { taskId, itemId, itemIndex: binding.itemIndex, contentHash: binding.contentHash };
}

function legacyImportBinding(record) {
  const fields = ['import_task_id', 'import_item_id', 'import_item_index', 'import_content_hash'];
  const present = fields.some(field => Object.hasOwn(record, field) && record[field] !== undefined);
  if (!present) return null;
  if (!fields.every(field => Object.hasOwn(record, field))) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return importBinding({
    taskId: record.import_task_id,
    itemId: record.import_item_id,
    itemIndex: record.import_item_index,
    contentHash: record.import_content_hash,
  });
}

function optionalLegacyText(value, max = 1048576) {
  if (value === undefined || value === null || value === '') return null;
  return text(value, { max });
}

// Existing desktop fields and existing database columns, not a new protocol.
const QUESTION_METADATA_COLUMNS = Object.freeze({
  source: 'source', year: 'exam_year', grade: 'grade', semester: 'semester',
  exam_type: 'exam_type', region: 'region', school: 'school', subject_id: 'subject_id',
  chapter_id: 'chapter_id', edit_status: 'edit_status', has_image: 'has_image',
  difficulty_coefficient: 'difficulty_coefficient',
  metadata_labels: 'metadata_labels', school_ids: 'school_ids', organization_type: 'organization_type',
});
const linkedSchoolNames = `COALESCE((SELECT jsonb_agg(s.name ORDER BY s.name) FROM business.schools s WHERE s.tenant_id=q.tenant_id AND NOT s.legacy_deleted AND q.school_ids ? s.id),'[]'::jsonb)`;
const allSchoolNames = `COALESCE((SELECT jsonb_agg(DISTINCT name ORDER BY name) FROM jsonb_array_elements_text(COALESCE(q.metadata_labels->'school','[]'::jsonb) || ${linkedSchoolNames} || CASE WHEN jsonb_array_length(q.school_ids)=0 AND NULLIF(q.school,'') IS NOT NULL THEN jsonb_build_array(q.school) ELSE '[]'::jsonb END) names(name)),'[]'::jsonb)`;
function metadataReadColumn(key, column) {
  if (key === 'school') return `COALESCE((SELECT string_agg(name,'、' ORDER BY name) FROM jsonb_array_elements_text(${allSchoolNames}) names(name)),q.school) AS school`; // UTF-8
  if (key === 'metadata_labels') return `q.metadata_labels || jsonb_build_object('school',${allSchoolNames}) AS metadata_labels`;
  return `q.${column} AS "${key}"`;
}
function questionMetadata(value, strict = false) {
  if (!plainObject(value) || (strict && Reflect.ownKeys(value).some(key => !Object.hasOwn(QUESTION_METADATA_COLUMNS, key)))) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const result = {};
  for (const key of Object.keys(QUESTION_METADATA_COLUMNS)) {
    if (!Object.hasOwn(value, key) || value[key] === undefined) continue;
    if (key === 'school_ids') {
      result[key] = [...new Set(idList(value[key]))];
    } else if (key === 'metadata_labels') {
      if (!plainObject(value[key]) || Object.keys(value[key]).some(field => !['source','year','grade','semester','exam_type','region','school','organization_type'].includes(field))) throw failure('CLOUD_QUESTION_INPUT_INVALID');
      result[key] = Object.fromEntries(Object.entries(value[key]).map(([field, labels]) => {
        if (!Array.isArray(labels) || labels.length > 500) throw failure('CLOUD_QUESTION_INPUT_INVALID');
        return [field, [...new Set(labels.map(label => text(label, {max:4096})))]];
      }));
    } else if (key === 'difficulty_coefficient') {
      if (!validDifficultyCoefficient(value[key])) throw failure('CLOUD_QUESTION_INPUT_INVALID');
      result[key] = value[key];
    } else if (key === 'has_image') {
      if (typeof value[key] !== 'boolean') throw failure('CLOUD_QUESTION_INPUT_INVALID');
      result[key] = value[key];
    } else if (key === 'edit_status') {
      // Already sealed desktop drafts used the display labels. Normalize only
      // this legacy boundary; never rewrite their signed payload or command ID.
      const status = !strict && value[key] === '\u672a\u7f16\u8f91' ? 'unreviewed'
        : !strict && value[key] === '\u5df2\u7f16\u8f91' ? 'reviewed' : value[key];
      if (!['unreviewed', 'reviewed'].includes(status)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
      result[key] = status;
    } else {
      result[key] = optionalLegacyText(value[key], 4096);
    }
  }
  return result;
}
function metadataInsertValues(parameter, sourceFallback = 'NULL') {
  return Object.keys(QUESTION_METADATA_COLUMNS).map(key => {
    const value = `${parameter}::jsonb->>'${key}'`;
    if (key === 'metadata_labels' || key === 'school_ids') return `COALESCE(${parameter}::jsonb->'${key}','${key === 'school_ids' ? '[]' : '{}'}'::jsonb)`;
    if (key === 'difficulty_coefficient') return `(${value})::numeric`;
    if (key === 'source') return `CASE WHEN ${parameter}::jsonb ? 'source' THEN ${value} ELSE ${sourceFallback} END`;
    if (key === 'has_image') return `COALESCE((${value})::boolean,false)`;
    if (key === 'edit_status') return `COALESCE(${value},'unreviewed')`;
    return value;
  }).join(',');
}
function metadataUpdateAssignments(parameter) {
  return Object.entries(QUESTION_METADATA_COLUMNS).map(([key, column]) => {
    const value = `${parameter}::jsonb->>'${key}'`;
    const typed = key === 'metadata_labels' || key === 'school_ids' ? `${parameter}::jsonb->'${key}'` : key === 'has_image' ? `(${value})::boolean` : key === 'difficulty_coefficient' ? `(${value})::numeric` : value;
    return `${column}=CASE WHEN ${parameter}::jsonb ? '${key}' THEN ${typed} ELSE q.${column} END`;
  }).join(',');
}

function idList(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return value.map(item => text(item, { max: 128 }));
}

function taxonomyMap(value) {
  if (value === undefined || value === null) return {};
  if (Array.isArray(value)) return Object.fromEntries(value.map(id => [text(id, { max: 128 }), []]));
  if (!plainObject(value)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const result = {};
  for (const [systemId, nodeIds] of Object.entries(value)) {
    const id = text(systemId, { max: 128 });
    result[id] = idList(nodeIds);
  }
  return result;
}

function sortOrder(value) {
  if (!Number.isSafeInteger(value) || value < -1000000 || value > 1000000) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return value;
}

function expectedVersion(value) {
  const version = text(value, { max: 64 });
  if (!Number.isFinite(Date.parse(version))) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return version;
}

function questionExpectedVersion(value) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return value;
}

function assertChoiceQuestionStructure(type, options, answer, richContent) {
  if (!validateChoiceQuestionStructure({ type, options, answer, richContent }).valid) throw failure('CLOUD_QUESTION_INPUT_INVALID');
}

function deletionConfirmation(value) {
  const confirmation = exact(value, ['confirmed', 'expectedAffectedQuestionCount']);
  if (confirmation.confirmed !== true || !Number.isSafeInteger(confirmation.expectedAffectedQuestionCount) || confirmation.expectedAffectedQuestionCount < 0) {
    throw failure('CLOUD_QUESTION_INPUT_INVALID');
  }
  return confirmation.expectedAffectedQuestionCount;
}

function taxonomySystem(value, idOverride = null) {
  const record = exact(value, idOverride === null ? ['id', 'subject', 'name', 'sort_order'] : ['subject', 'name', 'sort_order']);
  return {
    id: idOverride === null ? text(record.id, { max: 128 }) : text(idOverride, { max: 128 }),
    subject: text(record.subject, { max: 128 }), name: text(record.name, { max: 256 }), sortOrder: sortOrder(record.sort_order),
  };
}

function taxonomyNode(value, idOverride = null) {
  const record = exact(value, idOverride === null ? ['id', 'system_id', 'parent_id', 'name', 'sort_order'] : ['system_id', 'parent_id', 'name', 'sort_order']);
  return {
    id: idOverride === null ? text(record.id, { max: 128 }) : text(idOverride, { max: 128 }),
    systemId: text(record.system_id, { max: 128 }),
    parentId: record.parent_id === null ? null : text(record.parent_id, { max: 128 }),
    name: text(record.name, { max: 256 }), sortOrder: sortOrder(record.sort_order),
  };
}

function legacyQuestion(record) {
  if (!plainObject(record) || Reflect.ownKeys(record).some(key => !LEGACY_QUESTION_FIELDS.has(key))) {
    throw failure('CLOUD_QUESTION_INPUT_INVALID');
  }
  const stem = typeof record.content === 'string' && record.content.trim()
    ? text(record.content) : text(record.stem);
  const questionType = text(record.type, { max: 128 });
  const difficulty = record.difficulty === undefined ? 3 : record.difficulty;
  if (!Number.isSafeInteger(difficulty) || difficulty < 1 || difficulty > 5) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const options = record.options === undefined ? [] : record.options;
  if (!Array.isArray(options)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const status = record.status === undefined ? null : text(record.status, { max: 32 });
  if (status !== null && !['draft', 'published', 'archived'].includes(status)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const richContent = record.rich_content === undefined || record.rich_content === null ? null : record.rich_content;
  if (richContent !== null && !plainObject(richContent)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  const question = {
    id: text(record.id, { max: 128 }), subject: text(record.subject, { max: 128 }), questionType,
    difficulty, stem, answer: optionalLegacyText(record.answer),
    explanation: optionalLegacyText(record.explanation === undefined ? record.analysis : record.explanation),
    options, richContent,
    taxonomy: {
      knowledgePointIds: idList(record.knowledge_point_ids), modelPointIds: idList(record.model_point_ids),
      taxonomyIds: taxonomyMap(record.taxonomy_ids),
    },
    hasFormula: Boolean(record.has_formula),
    metadata: questionMetadata(record),
    importBinding: legacyImportBinding(record),
  };
  if (status !== null) question.status = status;
  return question;
}

function desktopCommand(value) {
  const command = exact(value, ['commandId', 'payloadHash', 'type', 'payload']);
  const commandId = text(command.commandId, { max: 128 });
  const type = text(command.type, { max: 128 });
  if (!/^(question|taxonomy-system|taxonomy-node)\.(create|update|delete)\.v1$/.test(type)
    || typeof command.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(command.payloadHash)) {
    throw failure('CLOUD_QUESTION_INPUT_INVALID');
  }
  const payload = plainObject(command.payload) ? command.payload : null;
  if (!payload || canonicalHash({ type, payload }) !== command.payloadHash) throw failure('CLOUD_QUESTION_INPUT_INVALID');
  if (type === 'question.create.v1') {
    const draft = exact(payload, ['record']);
    return { commandId, payloadHash: command.payloadHash, type, question: legacyQuestion(draft.record) };
  }
  if (type === 'taxonomy-system.create.v1') {
    const draft = exact(payload, ['record']);
    return { commandId, payloadHash: command.payloadHash, type, taxonomy: taxonomySystem(draft.record) };
  }
  if (type === 'taxonomy-node.create.v1') {
    const draft = exact(payload, ['record']);
    return { commandId, payloadHash: command.payloadHash, type, taxonomy: taxonomyNode(draft.record) };
  }
  if (type === 'taxonomy-system.update.v1' || type === 'taxonomy-node.update.v1') {
    const draft = exact(payload, ['id', 'changes', 'expectedVersion']);
    return {
      commandId, payloadHash: command.payloadHash, type, expectedVersion: expectedVersion(draft.expectedVersion),
      taxonomy: type.startsWith('taxonomy-system.') ? taxonomySystem(draft.changes, draft.id) : taxonomyNode(draft.changes, draft.id),
    };
  }
  if (type === 'taxonomy-system.delete.v1') {
    const draft = exact(payload, ['id', 'expectedVersion', 'confirmation']);
    return {
      commandId, payloadHash: command.payloadHash, type, id: text(draft.id, { max: 128 }),
      expectedVersion: expectedVersion(draft.expectedVersion), expectedAffectedQuestionCount: deletionConfirmation(draft.confirmation),
    };
  }
  if (type === 'taxonomy-node.delete.v1') {
    const draft = exact(payload, ['id', 'systemId', 'expectedVersion', 'confirmation']);
    return {
      commandId, payloadHash: command.payloadHash, type, id: text(draft.id, { max: 128 }), systemId: text(draft.systemId, { max: 128 }),
      expectedVersion: expectedVersion(draft.expectedVersion), expectedAffectedQuestionCount: deletionConfirmation(draft.confirmation),
    };
  }
  if (type === 'question.update.v1') {
    const draft = exact(payload, ['id', 'changes', 'expectedVersion']);
    if (typeof draft.id !== 'string' || !plainObject(draft.changes)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
    return {
      commandId, payloadHash: command.payloadHash, type,
      question: legacyQuestion({ id: draft.id, ...draft.changes }), expectedVersion: questionExpectedVersion(draft.expectedVersion),
    };
  }
  const draft = exact(payload, ['id', 'expectedVersion']);
  return {
    commandId, payloadHash: command.payloadHash, type, id: text(draft.id, { max: 128 }),
    expectedVersion: questionExpectedVersion(draft.expectedVersion),
  };
}

function actor(value) {
  if (!plainObject(value) || !Array.isArray(value.roles) || typeof value.accountId !== 'string' || !value.accountId.trim()) throw failure('CLOUD_QUESTION_ACCESS_DENIED');
  if (!value.roles.includes('super_admin') && !value.roles.includes('teacher')) throw failure('CLOUD_QUESTION_ACCESS_DENIED');
  return { accountId: value.accountId, roles: value.roles };
}

function questionRow(row) {
  if (!plainObject(row) || typeof row.id !== 'string' || !row.id || !['draft', 'published', 'archived'].includes(row.status) || !Number.isSafeInteger(Number(row.version)) || Number(row.version) < 1
    || typeof row.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(row.contentHash)) throw failure('CLOUD_QUESTION_UNAVAILABLE');
  return { id: row.id, status: row.status, version: Number(row.version), contentHash: row.contentHash };
}

function questionListRow(row) {
  if (!plainObject(row) || typeof row.id !== 'string' || !row.id || typeof row.subject !== 'string' || !row.subject
    || typeof row.type !== 'string' || !row.type || !Number.isSafeInteger(Number(row.difficulty))
    || !['draft', 'published', 'archived'].includes(row.status) || typeof row.content !== 'string'
    || !Array.isArray(row.options) || !Number.isSafeInteger(Number(row.version)) || Number(row.version) < 1) {
    throw failure('CLOUD_QUESTION_UNAVAILABLE');
  }
  const taxonomy = plainObject(row.taxonomy) ? row.taxonomy : {};
  const knowledgePointIds = idList(taxonomy.knowledgePointIds);
  const modelPointIds = idList(taxonomy.modelPointIds);
  const taxonomyIds = taxonomyMap(taxonomy.taxonomyIds);
  if (row.answer !== null && row.answer !== undefined && typeof row.answer !== 'string') throw failure('CLOUD_QUESTION_UNAVAILABLE');
  if (row.analysis !== null && row.analysis !== undefined && typeof row.analysis !== 'string') throw failure('CLOUD_QUESTION_UNAVAILABLE');
  if (row.rich_content !== null && row.rich_content !== undefined && !plainObject(row.rich_content)) throw failure('CLOUD_QUESTION_UNAVAILABLE');
  if (typeof row.has_formula !== 'boolean') throw failure('CLOUD_QUESTION_UNAVAILABLE');
  if (row.source !== null && row.source !== undefined && typeof row.source !== 'string') throw failure('CLOUD_QUESTION_UNAVAILABLE');
  if (row.knowledgeLabels !== null && row.knowledgeLabels !== undefined && !Array.isArray(row.knowledgeLabels)) throw failure('CLOUD_QUESTION_UNAVAILABLE');
  const knowledgeLabels = Array.isArray(row.knowledgeLabels)
    ? row.knowledgeLabels.filter(label => typeof label === 'string' && label.trim()) : [];
  return {
    id: row.id, subject: row.subject, type: row.type, difficulty: Number(row.difficulty), status: row.status,
    content: row.content, options: row.options, answer: row.answer ?? null, analysis: row.analysis ?? null,
    rich_content: row.rich_content ?? null, knowledge_point_ids: knowledgePointIds, model_point_ids: modelPointIds,
    taxonomy_ids: taxonomyIds, has_formula: row.has_formula, version: Number(row.version),
    ...questionMetadata({ ...row, difficulty_coefficient: row.difficulty_coefficient == null ? null : Number(row.difficulty_coefficient) }), source: row.source ?? '', knowledgeLabels,
  };
}

function taxonomyMutationRow(result, entity) {
  if (!result || !Array.isArray(result.rows) || result.rows.length !== 1) throw failure('CLOUD_QUESTION_UNAVAILABLE');
  const row = result.rows[0];
  if (!plainObject(row) || !['committed', 'conflict', 'impact_changed'].includes(row.outcome)
    || typeof row.id !== 'string' || row.id.length === 0 || !Number.isSafeInteger(Number(row.affectedQuestionCount)) || Number(row.affectedQuestionCount) < 0) {
    throw failure('CLOUD_QUESTION_UNAVAILABLE');
  }
  if (row.outcome !== 'committed') {
    return {
      status: 'rejected',
      result: {
        error: { code: row.outcome === 'impact_changed' ? 'CLOUD_QUESTION_TAXONOMY_DELETE_IMPACT_CHANGED' : 'CLOUD_QUESTION_TAXONOMY_CONFLICT' },
        id: row.id, affectedQuestionCount: Number(row.affectedQuestionCount),
      },
    };
  }
  const updatedAt = row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt || '');
  if (!Number.isFinite(Date.parse(updatedAt))) throw failure('CLOUD_QUESTION_UNAVAILABLE');
  return { status: 'committed', result: { id: row.id, entity, updatedAt, affectedQuestionCount: Number(row.affectedQuestionCount) } };
}

async function executeTaxonomyCommand(command, tenantId, currentQuery) {
  const value = command.taxonomy;
  switch (command.type) {
    case 'taxonomy-system.create.v1':
      return taxonomyMutationRow(await currentQuery(
        'SELECT outcome,id,updated_at AS "updatedAt",affected_question_count AS "affectedQuestionCount" FROM business.vnext_create_question_taxonomy_system_v1($1,$2,$3,$4,$5)',
        [tenantId, value.id, value.subject, value.name, value.sortOrder],
      ), 'taxonomy-system');
    case 'taxonomy-system.update.v1':
      return taxonomyMutationRow(await currentQuery(
        'SELECT outcome,id,updated_at AS "updatedAt",affected_question_count AS "affectedQuestionCount" FROM business.vnext_update_question_taxonomy_system_v1($1,$2,$3::timestamptz,$4,$5,$6)',
        [tenantId, value.id, command.expectedVersion, value.subject, value.name, value.sortOrder],
      ), 'taxonomy-system');
    case 'taxonomy-system.delete.v1':
      return taxonomyMutationRow(await currentQuery(
        'SELECT outcome,id,updated_at AS "updatedAt",affected_question_count AS "affectedQuestionCount" FROM business.vnext_delete_question_taxonomy_system_v1($1,$2,$3::timestamptz,$4)',
        [tenantId, command.id, command.expectedVersion, command.expectedAffectedQuestionCount],
      ), 'taxonomy-system');
    case 'taxonomy-node.create.v1':
      return taxonomyMutationRow(await currentQuery(
        'SELECT outcome,id,updated_at AS "updatedAt",affected_question_count AS "affectedQuestionCount" FROM business.vnext_create_question_taxonomy_node_v1($1,$2,$3,$4,$5,$6)',
        [tenantId, value.id, value.systemId, value.parentId, value.name, value.sortOrder],
      ), 'taxonomy-node');
    case 'taxonomy-node.update.v1':
      return taxonomyMutationRow(await currentQuery(
        'SELECT outcome,id,updated_at AS "updatedAt",affected_question_count AS "affectedQuestionCount" FROM business.vnext_update_question_taxonomy_node_v1($1,$2,$3::timestamptz,$4,$5,$6,$7)',
        [tenantId, value.id, command.expectedVersion, value.systemId, value.parentId, value.name, value.sortOrder],
      ), 'taxonomy-node');
    case 'taxonomy-node.delete.v1':
      return taxonomyMutationRow(await currentQuery(
        'SELECT outcome,id,updated_at AS "updatedAt",affected_question_count AS "affectedQuestionCount" FROM business.vnext_delete_question_taxonomy_node_v1($1,$2,$3::timestamptz,$4,$5)',
        [tenantId, command.id, command.expectedVersion, command.systemId, command.expectedAffectedQuestionCount],
      ), 'taxonomy-node');
    default:
      throw failure('CLOUD_QUESTION_COMMAND_UNSUPPORTED');
  }
}

function createQuestionAuthorityService({ query, transaction } = {}) {
  if (typeof query !== 'function' || typeof transaction !== 'function') throw failure('CLOUD_QUESTION_INPUT_INVALID');
  return Object.freeze({
    async list(input) {
      const request = exact(input, ['tenantId', 'actor', 'limit',
        ...(plainObject(input) && Object.hasOwn(input, 'afterId') ? ['afterId'] : [])]);
      const tenantId = text(request.tenantId, { max: 128 });
      const afterId = request.afterId === undefined ? null : text(request.afterId, { max: 128 });
      actor(request.actor);
      if (!Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 1000) throw failure('CLOUD_QUESTION_INPUT_INVALID');
      const result = await query(
        `SELECT q.id,q.subject,q.question_type AS type,q.difficulty,q.source,q.status,c.stem AS content,c.options_json AS options,
                c.answer,c.explanation AS analysis,c.rich_content_json AS rich_content,q.taxonomy_json AS taxonomy,q.has_formula,c.version,
                ${Object.entries(QUESTION_METADATA_COLUMNS).filter(([key]) => key !== 'source').map(([key, column]) => metadataReadColumn(key, column)).join(',')},
                COALESCE((
                  SELECT jsonb_agg(DISTINCT n.name ORDER BY n.name)
                  FROM business.question_taxonomy_nodes n
                  JOIN jsonb_array_elements_text(CASE WHEN jsonb_typeof(q.taxonomy_json->'taxonomyIds'->'knowledge')='array' THEN q.taxonomy_json->'taxonomyIds'->'knowledge' ELSE '[]'::jsonb END) selected(node_id) ON true
                  WHERE n.tenant_id=q.tenant_id AND n.deleted=false AND n.system_id='knowledge' AND n.id=selected.node_id
                ), '[]'::jsonb) AS "knowledgeLabels"
           FROM business.questions q
           JOIN business.question_contents c ON c.question_id=q.id AND c.tenant_id=q.tenant_id
          WHERE q.tenant_id=$1 AND q.deleted=false AND c.deleted=false
            AND ($3::text IS NULL OR q.id COLLATE "C" > $3::text COLLATE "C")
          ORDER BY q.id COLLATE "C" ASC LIMIT $2`,
        [tenantId, request.limit + 1, afterId],
      );
      if (!result || !Array.isArray(result.rows)) throw failure('CLOUD_QUESTION_UNAVAILABLE');
      if (result.rows.length > request.limit + 1) throw failure('CLOUD_QUESTION_UNAVAILABLE');
      const questions = result.rows.slice(0, request.limit).map(questionListRow);
      return { questions, nextCursor: result.rows.length > request.limit ? questions.at(-1).id : null };
    },
    async addLecturePlacements(input) {
      const currentActor = actor(input?.actor);
      if (!currentActor.roles.includes('super_admin')) throw failure('CLOUD_QUESTION_ACCESS_DENIED');
      const tenantId = text(input.tenantId, { max: 128 });
      return transaction(tx => require('./studyLecturePlacements').addPlacements({
        query: tx, tenantId, actor: currentActor, rows: input.rows,
      }));
    },
    async applyStudyLecture(input) {
      const currentActor = actor(input?.actor);
      if (!currentActor.roles.includes('super_admin')) throw failure('CLOUD_QUESTION_ACCESS_DENIED');
      const tenantId = text(input.tenantId, { max: 128 });
      return transaction(tx => require('./studyLectureImport').applyLecture({
        query: tx, tenantId, actor: currentActor, taskId: input.taskId,
        create: (question, match) => this.create({tenantId,actor:currentActor,question}, tx, match),
      }));
    },
    async create(input, currentQuery, lectureMatch) {
      if (!currentQuery && input?.question?.importBinding) return transaction(transactionQuery => this.create(input, transactionQuery));
      currentQuery ||= query;
      const request = exact(input, ['tenantId', 'actor', 'question']);
      const tenantId = text(request.tenantId, { max: 128 });
      const currentActor = actor(request.actor);
      if (!plainObject(request.question)
        || Reflect.ownKeys(request.question).some(key => !['id', 'subject', 'questionType', 'difficulty', 'status', 'stem', 'answer', 'explanation', 'options', 'richContent', 'taxonomy', 'hasFormula', 'importBinding', 'metadata'].includes(key))) {
        throw failure('CLOUD_QUESTION_INPUT_INVALID');
      }
      const question = request.question;
      if (question.status !== undefined && !['draft', 'published'].includes(question.status)) throw failure('CLOUD_QUESTION_INPUT_INVALID');
      const id = text(question.id, { max: 128 });
      const subject = text(question.subject, { max: 128 });
      const questionType = text(question.questionType, { max: 128 });
      if (!Number.isSafeInteger(question.difficulty) || question.difficulty < 1 || question.difficulty > 5 || typeof question.hasFormula !== 'boolean') throw failure('CLOUD_QUESTION_INPUT_INVALID');
      let stem = text(question.stem);
      let answer = question.answer === null ? null : text(question.answer, { max: 1048576 });
      let explanation = question.explanation === null ? null : text(question.explanation, { max: 1048576 });
      let options = json(question.options, { array: true });
      let richContent = json(question.richContent, { nullable: true });
      const taxonomy = json(question.taxonomy);
      const binding = question.importBinding === undefined || question.importBinding === null ? null : importBinding(question.importBinding);
      let hasFormula = question.hasFormula;
      let metadataValue = questionMetadata(question.metadata === undefined ? {} : question.metadata, true);
      if (metadataValue.school_ids?.length) {
        metadataValue.school = null;
        metadataValue.metadata_labels = { ...metadataValue.metadata_labels, school: [] };
      }
      if (binding !== null && richContent !== null) {
        try {
          const normalized = normalizeQuestionRichContent(question.richContent);
          const projection = projectQuestionRichContent(normalized);
          richContent = json(normalized);
          stem = text(projection.stem);
          answer = projection.answer ? text(projection.answer) : null;
          explanation = projection.explanation ? text(projection.explanation) : null;
          options = json(projection.options.map(option => ({ label: option.label, content: option.content, is_correct: option.isCorrect })), { array: true });
          hasFormula = projection.hasFormula;
          metadataValue = { ...metadataValue, has_image: projection.hasImage };
        } catch (_) { throw failure('CLOUD_QUESTION_INPUT_INVALID'); }
      }
      const contentHash = canonicalContentHash({ stem, answer, explanation, options: JSON.parse(options), richContent: richContent === null ? null : JSON.parse(richContent) });
      const metadata = json(metadataValue);
      if (binding !== null) assertChoiceQuestionStructure(questionType, JSON.parse(options), answer, richContent ? JSON.parse(richContent) : null);
      if (binding !== null) {
        const merged = await mergeExactImportedQuestion({ query: currentQuery, tenantId, accountId: currentActor.accountId, binding, lectureMatch,
          incoming: { subject, stem, answer, explanation, options: JSON.parse(options), rich_content: richContent ? JSON.parse(richContent) : null,
            taxonomy: question.taxonomy, has_formula: hasFormula, ...metadataValue }, canonicalContentHash });
        if (merged) return { ...questionRow(merged), merged: true, filled: merged.filled, conflicts: merged.conflicts };
      }
      const result = await currentQuery(binding ?
        `WITH import_item AS (
           SELECT item.import_task_id,item.item_index,item.candidate_json
             FROM business.question_import_tasks task
             JOIN business.question_import_items item ON item.import_task_id=task.task_id
            WHERE task.task_id=$16 AND task.tenant_id=$2 AND task.account_id=$6 AND task.status='drafts_prepared'
              AND item.item_id=$17 AND item.item_index=$18 AND item.content_hash=$19 AND item.status='draft_prepared'
         ), all_media AS (
           SELECT media.media_id
             FROM import_item item
             JOIN business.question_import_media_objects media
               ON media.import_task_id=item.import_task_id AND media.item_index=item.item_index
         ), verified_media AS (
           SELECT DISTINCT ON (media.media_id)
             media.media_id,media.asset_index,media.object_id,media.object_version,media.expected_sha256,media.expected_bytes,media.mime_type,asset.value AS asset
             FROM import_item item
             JOIN business.question_import_media_objects media
               ON media.import_task_id=item.import_task_id AND media.item_index=item.item_index
             JOIN business.storage_task_receipts receipt ON receipt.task_id=media.storage_task_id
             JOIN LATERAL jsonb_array_elements(COALESCE(item.candidate_json->'assets','[]'::jsonb)) asset(value)
               ON (asset.value->>'assetIndex') ~ '^[0-9]+$' AND (asset.value->>'assetIndex')::integer=media.asset_index
            WHERE media.storage_state='verified'
              AND asset.value->>'contentHash'=media.expected_sha256
              AND asset.value->>'mimeType'=media.mime_type
              AND (asset.value->>'sizeBytes') ~ '^[0-9]+$'
              AND (asset.value->>'sizeBytes')::bigint=media.expected_bytes
         ), binding_complete AS (
           SELECT item.import_task_id,item.item_index
             FROM import_item item
            WHERE (SELECT count(*) FROM all_media)=(SELECT count(*) FROM verified_media)
         ), inserted_question AS (
           INSERT INTO business.questions (id,tenant_id,subject,question_type,difficulty,created_by_account_id,taxonomy_json,has_formula,status,${Object.values(QUESTION_METADATA_COLUMNS).join(',')})
           SELECT $1,$2,$3,$4,$5,$6,$7::jsonb,$8,'published',${metadataInsertValues('$15', 'task.source_file_name')}
             FROM binding_complete
             JOIN business.question_import_tasks task ON task.task_id=binding_complete.import_task_id
           RETURNING id,status
         ), inserted_content AS (
           INSERT INTO business.question_contents (question_id,tenant_id,stem,answer,explanation,options_json,rich_content_json,content_hash)
           SELECT $1,$2,$9,$10,$11,$12::jsonb,$13::jsonb,$14 FROM inserted_question
           RETURNING version,content_hash AS "contentHash"
         ), inserted_assets AS (
           INSERT INTO business.question_assets (id,tenant_id,question_id,asset_type,file_name,mime_type,size_bytes,storage_object_id,storage_object_version,content_hash,state)
           SELECT concat('question_asset_import_',$1,'_',media.asset_index),$2,$1,
             COALESCE(NULLIF(media.asset->>'assetType',''),'image'),NULLIF(media.asset->>'fileName',''),media.mime_type,media.expected_bytes,
             media.object_id,media.object_version,media.expected_sha256,'verified'
             FROM inserted_question question CROSS JOIN verified_media media
           RETURNING id
         ), submitted_item AS (
           UPDATE business.question_import_items item SET status='submitted',updated_at=transaction_timestamp()
             FROM inserted_question question
            WHERE item.import_task_id=$16 AND item.item_id=$17 AND item.item_index=$18 AND item.content_hash=$19 AND item.status='draft_prepared'
           RETURNING item.item_id
         ), submitted_task AS (
           UPDATE business.question_import_tasks task SET status='submitted',phase='submitted',updated_at=transaction_timestamp()
            WHERE task.task_id=$16 AND EXISTS (SELECT 1 FROM submitted_item)
              AND NOT EXISTS (
                SELECT 1 FROM business.question_import_items pending
                 WHERE pending.import_task_id=task.task_id AND pending.item_id<>$17
                   AND pending.status IN ('accepted','warning','draft_prepared')
              )
           RETURNING task.task_id
         ) SELECT q.id,q.status,c.version,c."contentHash" FROM inserted_question q CROSS JOIN inserted_content c CROSS JOIN submitted_item`
        :
        `WITH inserted_question AS (
           INSERT INTO business.questions (id,tenant_id,subject,question_type,difficulty,created_by_account_id,taxonomy_json,has_formula,${Object.values(QUESTION_METADATA_COLUMNS).join(',')})
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,${metadataInsertValues('$15')})
           RETURNING id,status
         ), inserted_content AS (
           INSERT INTO business.question_contents (question_id,tenant_id,stem,answer,explanation,options_json,rich_content_json,content_hash)
           SELECT $1,$2,$9,$10,$11,$12::jsonb,$13::jsonb,$14 FROM inserted_question
           RETURNING version,content_hash AS "contentHash"
         ) SELECT q.id,q.status,c.version,c."contentHash" FROM inserted_question q CROSS JOIN inserted_content c`,
        [id, tenantId, subject, questionType, question.difficulty, currentActor.accountId, taxonomy, hasFormula, stem, answer, explanation, options, richContent, contentHash, metadata,
          ...(binding ? [binding.taskId, binding.itemId, binding.itemIndex, binding.contentHash] : [])],
      );
      if (!result || !Array.isArray(result.rows) || result.rows.length !== 1) throw failure('CLOUD_QUESTION_UNAVAILABLE');
      return questionRow(result.rows[0]);
    },
    async submitDesktopDraft(input) {
      const request = exact(input, ['tenantId', 'actor', 'command']);
      const tenantId = text(request.tenantId, { max: 128 });
      const currentActor = actor(request.actor);
      const command = desktopCommand(request.command);
      return transaction(async transactionQuery => {
      if (typeof transactionQuery !== 'function') throw failure('CLOUD_QUESTION_UNAVAILABLE');
      if (command.question?.importBinding) await transactionQuery('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [`${tenantId}:question-import`]);
      const previous = await transactionQuery(
        `SELECT payload_hash AS "payloadHash",status,result_json AS result,result_hash AS "resultHash"
         FROM business.desktop_question_command_receipts WHERE tenant_id=$1 AND command_id=$2`,
        [tenantId, command.commandId],
      );
      if (!previous || !Array.isArray(previous.rows)) throw failure('CLOUD_QUESTION_UNAVAILABLE');
      if (previous.rows.length > 1) throw failure('CLOUD_QUESTION_RECEIPT_CONFLICT');
      if (previous.rows.length === 1) {
        const stored = previous.rows[0];
        if (!plainObject(stored) || stored.payloadHash !== command.payloadHash || !['committed', 'rejected'].includes(stored.status)
          || !plainObject(stored.result) || typeof stored.resultHash !== 'string'
          || canonicalHash(stored.result) !== stored.resultHash) {
          throw failure('CLOUD_QUESTION_RECEIPT_CONFLICT');
        }
        return { commandId: command.commandId, payloadHash: command.payloadHash, status: stored.status, result: stored.result, resultHash: stored.resultHash };
      }
      let result;
      let receiptStatus = 'committed';
      if (command.type === 'question.create.v1') {
        result = await this.create({ tenantId, actor: currentActor, question: command.question }, transactionQuery);
      } else if (command.type === 'question.update.v1') {
        const question = command.question;
        assertChoiceQuestionStructure(question.questionType, question.options, question.answer, question.richContent);
        const options = json(question.options, { array: true });
        const richContent = json(question.richContent, { nullable: true });
        const taxonomy = json(question.taxonomy);
        const contentHash = canonicalContentHash({ stem: question.stem, answer: question.answer, explanation: question.explanation, options: JSON.parse(options), richContent: richContent === null ? null : JSON.parse(richContent) });
        const updated = await transactionQuery(
          `WITH target AS MATERIALIZED (
             SELECT q.id
               FROM business.questions q
               JOIN business.question_contents c ON c.question_id=q.id AND c.tenant_id=q.tenant_id
              WHERE q.id=$1 AND q.tenant_id=$2 AND q.deleted=false AND c.deleted=false AND c.version=$15::integer
              FOR UPDATE OF q,c
           ), updated_content AS (
             UPDATE business.question_contents AS c
                SET stem=$9,answer=$10,explanation=$11,options_json=$12::jsonb,rich_content_json=$13::jsonb,content_hash=$14,version=c.version+1,updated_at=transaction_timestamp()
               FROM target
              WHERE c.question_id=target.id AND c.tenant_id=$2 AND c.deleted=false AND c.version=$15::integer
             RETURNING c.question_id,c.version,c.content_hash AS "contentHash"
           ), updated_question AS (
             UPDATE business.questions AS q
                SET subject=$3,question_type=$4,difficulty=$5,taxonomy_json=$6::jsonb,has_formula=$7,status=COALESCE($8,q.status),${metadataUpdateAssignments('$16')},updated_at=transaction_timestamp()
               FROM updated_content c
              WHERE q.id=c.question_id AND q.tenant_id=$2 AND q.deleted=false
             RETURNING q.id,q.status
           ) SELECT q.id,q.status,c.version,c."contentHash" FROM updated_question q CROSS JOIN updated_content c`,
          [question.id, tenantId, question.subject, question.questionType, question.difficulty, taxonomy, question.hasFormula, question.status, question.stem, question.answer, question.explanation, options, richContent, contentHash, command.expectedVersion, json(question.metadata)],
        );
        if (!updated || !Array.isArray(updated.rows) || updated.rows.length > 1) throw failure('CLOUD_QUESTION_UNAVAILABLE');
        if (updated.rows.length === 0) {
          receiptStatus = 'rejected';
          result = { error: { code: 'CLOUD_QUESTION_CONFLICT' }, id: question.id };
        } else {
          result = questionRow(updated.rows[0]);
        }
      } else if (command.type === 'question.delete.v1') {
        const deleted = await transactionQuery(
          `WITH target AS MATERIALIZED (
             SELECT q.id
               FROM business.questions q
               JOIN business.question_contents c ON c.question_id=q.id AND c.tenant_id=q.tenant_id
              WHERE q.id=$1 AND q.tenant_id=$2 AND q.deleted=false AND c.deleted=false AND c.version=$3::integer
              FOR UPDATE OF q,c
           ), deleted_content AS (
             UPDATE business.question_contents AS c
                SET deleted=true,version=c.version+1,updated_at=transaction_timestamp()
               FROM target
              WHERE c.question_id=target.id AND c.tenant_id=$2 AND c.deleted=false AND c.version=$3::integer
             RETURNING c.question_id,c.version,c.content_hash AS "contentHash"
           ), deleted_question AS (
             UPDATE business.questions AS q
                SET deleted=true,deleted_at=transaction_timestamp(),updated_at=transaction_timestamp()
               FROM deleted_content c
              WHERE q.id=c.question_id AND q.tenant_id=$2 AND q.deleted=false
             RETURNING q.id,q.status
           ) SELECT q.id,q.status,c.version,c."contentHash" FROM deleted_question q CROSS JOIN deleted_content c`,
          [command.id, tenantId, command.expectedVersion],
        );
        if (!deleted || !Array.isArray(deleted.rows) || deleted.rows.length > 1) throw failure('CLOUD_QUESTION_UNAVAILABLE');
        if (deleted.rows.length === 0) {
          receiptStatus = 'rejected';
          result = { error: { code: 'CLOUD_QUESTION_CONFLICT' }, id: command.id };
        } else {
          result = questionRow(deleted.rows[0]);
        }
      } else {
        const taxonomyResult = await executeTaxonomyCommand(command, tenantId, transactionQuery);
        receiptStatus = taxonomyResult.status;
        result = taxonomyResult.result;
      }
      const receipt = {
        commandId: command.commandId, payloadHash: command.payloadHash, status: receiptStatus, result,
        resultHash: canonicalHash(result),
      };
      await transactionQuery(
        `INSERT INTO business.desktop_question_command_receipts
           (tenant_id,command_id,payload_hash,status,result_json,result_hash,actor_account_id)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)`,
        [tenantId, receipt.commandId, receipt.payloadHash, receipt.status, stableJson(receipt.result), receipt.resultHash, currentActor.accountId],
      );
      return receipt;
      });
    },
  });
}

module.exports = Object.freeze({ createQuestionAuthorityService, metadataReadColumn });
