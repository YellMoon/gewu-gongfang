'use strict';

const express = require('express');
const { registerPersonalFinanceRoutes } = require('./personalFinanceRoutes');
const { registerBillMailboxRoutes } = require('./billMailboxRoutes');
const { registerBillNasArchiveRoutes } = require('./billNasArchiveRoutes');
const { createBusinessCommandMiddleware } = require('./businessCommandTransaction');
const { createOperationAuditMiddleware, parseFilters: operationAuditFilters } = require('./operationAudit');
const { STUDENT_SCHEDULE_TUITION_SQL } = require('./studentScheduleTuitionSql');
const { withDesktopStudentLedgerProjection } = require('./desktopStudentLedgerProjection');
const { MODULE_COLLECTIONS, scopeProjectionSql } = require('./desktopProjectionScope');
const { withScheduleCourseContextSql, applyScheduleCourseContext } = require('./scheduleCoursePresentation');
const DESKTOP_RENDERER_ORIGINS = new Set([
  'http://localhost:3000',
  'http://127.0.0.1:3000',
]);
const DESKTOP_RENDERER_CORS_METHODS = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
const DESKTOP_RENDERER_CORS_HEADERS = [
  'Accept',
  'Authorization',
  'Content-Type',
  'X-Device-Id',
  'X-Idempotency-Key',
  'X-Gewu-Command-Id',
  'X-Gewu-Command-Hash',
  'X-Gewu-Artifact-Token',
].join(', ');

function desktopRendererCors(request, response, next) {
  const origin = typeof request.headers.origin === 'string' ? request.headers.origin : '';
  if (!DESKTOP_RENDERER_ORIGINS.has(origin)) return next();
  response.setHeader('Access-Control-Allow-Origin', origin);
  response.setHeader('Access-Control-Allow-Methods', DESKTOP_RENDERER_CORS_METHODS);
  response.setHeader('Access-Control-Allow-Headers', DESKTOP_RENDERER_CORS_HEADERS);
  response.setHeader('Access-Control-Max-Age', '600');
  response.vary('Origin');
  if (request.method === 'OPTIONS') return response.status(204).end();
  return next();
}

function createCloudBusinessApp({ query, businessCommandWriter = null, operationAudits = null, operationAuditsRequired = false, businessScheduleUpdate = null, businessScheduleStudentOverride = null, businessScheduleLifecycleMutations = null, businessFoundationLifecycleMutations = null, businessSupplementalLifecycleMutations = null, businessStudentUpdate = null, businessStudentRecordUpdate = null, businessStudentLifecycleMutations = null, businessTeacherLifecycleMutations = null, businessRoomLifecycleMutations = null, businessCourseLifecycleMutations = null, desktopRegistration = null, desktopCloudIdentity = null, desktopAccountProfile = null, desktopVerifiedAccess = null, desktopTeacherSelfRegistration = null, desktopPasswordAuthentication = null, storageAgent = null, questionAuthority = null, paperExportTasks = null, questionImportTasks = null, encryptedStorageRelay = null, storageAgentKeyFingerprint = null, storageAgentPublicKey = null, businessTenantId = null, releaseVersion = 'unknown', questionAssetDeliveries = null, personalFinance = null, financeMaterializations = null, financeWorkAllowed = () => true, billMailbox = null, billArchiveTransfers = null, studyOwner = null }) {
  if (typeof query !== 'function') throw new TypeError('query is required');
  if (businessScheduleUpdate !== null && typeof businessScheduleUpdate !== 'function') throw new TypeError('businessScheduleUpdate is invalid');
  if (businessScheduleStudentOverride !== null && typeof businessScheduleStudentOverride !== 'function') throw new TypeError('businessScheduleStudentOverride is invalid');
  if (businessScheduleLifecycleMutations !== null && (typeof businessScheduleLifecycleMutations.create !== 'function' || typeof businessScheduleLifecycleMutations.remove !== 'function')) throw new TypeError('businessScheduleLifecycleMutations is invalid');
  if (businessFoundationLifecycleMutations !== null && (typeof businessFoundationLifecycleMutations.institutions?.create !== 'function' || typeof businessFoundationLifecycleMutations.institutions?.update !== 'function' || typeof businessFoundationLifecycleMutations.institutions?.remove !== 'function' || typeof businessFoundationLifecycleMutations.schools?.create !== 'function' || typeof businessFoundationLifecycleMutations.schools?.update !== 'function' || typeof businessFoundationLifecycleMutations.schools?.remove !== 'function')) throw new TypeError('businessFoundationLifecycleMutations is invalid');
  if (businessSupplementalLifecycleMutations !== null && (typeof businessSupplementalLifecycleMutations.payments?.create !== 'function' || typeof businessSupplementalLifecycleMutations.payments?.update !== 'function' || typeof businessSupplementalLifecycleMutations.payments?.remove !== 'function' || typeof businessSupplementalLifecycleMutations.consumptions?.create !== 'function' || typeof businessSupplementalLifecycleMutations.consumptions?.update !== 'function' || typeof businessSupplementalLifecycleMutations.consumptions?.remove !== 'function' || typeof businessSupplementalLifecycleMutations.grades?.create !== 'function' || typeof businessSupplementalLifecycleMutations.grades?.remove !== 'function' || typeof businessSupplementalLifecycleMutations.assetCategories?.create !== 'function' || typeof businessSupplementalLifecycleMutations.assetCategories?.remove !== 'function' || typeof businessSupplementalLifecycleMutations.assetRecords?.create !== 'function' || typeof businessSupplementalLifecycleMutations.assetRecords?.update !== 'function' || typeof businessSupplementalLifecycleMutations.assetRecords?.remove !== 'function')) throw new TypeError('businessSupplementalLifecycleMutations is invalid');
  if (businessStudentUpdate !== null && typeof businessStudentUpdate !== 'function') throw new TypeError('businessStudentUpdate is invalid');
  if (businessStudentRecordUpdate !== null && typeof businessStudentRecordUpdate !== 'function') throw new TypeError('businessStudentRecordUpdate is invalid');
  if (businessStudentLifecycleMutations !== null && (typeof businessStudentLifecycleMutations.create !== 'function' || typeof businessStudentLifecycleMutations.remove !== 'function')) throw new TypeError('businessStudentLifecycleMutations is invalid');
  if (businessTeacherLifecycleMutations !== null && (typeof businessTeacherLifecycleMutations.create !== 'function' || typeof businessTeacherLifecycleMutations.update !== 'function' || typeof businessTeacherLifecycleMutations.remove !== 'function')) throw new TypeError('businessTeacherLifecycleMutations is invalid');
  if (businessRoomLifecycleMutations !== null && (typeof businessRoomLifecycleMutations.create !== 'function' || typeof businessRoomLifecycleMutations.update !== 'function' || typeof businessRoomLifecycleMutations.remove !== 'function')) throw new TypeError('businessRoomLifecycleMutations is invalid');
  if (businessCourseLifecycleMutations !== null && (typeof businessCourseLifecycleMutations.create !== 'function' || typeof businessCourseLifecycleMutations.update !== 'function' || typeof businessCourseLifecycleMutations.remove !== 'function')) throw new TypeError('businessCourseLifecycleMutations is invalid');
  if (desktopRegistration && (typeof desktopRegistration.begin !== 'function' || typeof desktopRegistration.register !== 'function')) throw new TypeError('desktopRegistration is invalid');
  if (desktopCloudIdentity && ['startChallenge', 'exchangeChallenge', 'switchRole', 'listDevices', 'revokeDevice'].some(method => typeof desktopCloudIdentity[method] !== 'function')) throw new TypeError('desktopCloudIdentity is invalid');
  if (desktopAccountProfile && typeof desktopAccountProfile.read !== 'function') throw new TypeError('desktopAccountProfile is invalid');
  if (desktopVerifiedAccess && typeof desktopVerifiedAccess.read !== 'function') throw new TypeError('desktopVerifiedAccess is invalid');
  if (desktopTeacherSelfRegistration && typeof desktopTeacherSelfRegistration.register !== 'function') throw new TypeError('desktopTeacherSelfRegistration is invalid');
  if (desktopPasswordAuthentication && typeof desktopPasswordAuthentication.verify !== 'function') throw new TypeError('desktopPasswordAuthentication is invalid');
  if (storageAgent && (typeof storageAgent.lease !== 'function' || typeof storageAgent.download !== 'function' || typeof storageAgent.complete !== 'function')) throw new TypeError('storageAgent is invalid');
  if (questionAuthority && (typeof questionAuthority.list !== 'function' || typeof questionAuthority.create !== 'function')) throw new TypeError('questionAuthority is invalid');
  if (paperExportTasks && (typeof paperExportTasks.create !== 'function' || typeof paperExportTasks.read !== 'function' || typeof paperExportTasks.cancel !== 'function')) throw new TypeError('paperExportTasks is invalid');
  if (questionAssetDeliveries && (typeof questionAssetDeliveries.request !== 'function' || typeof questionAssetDeliveries.status !== 'function' || typeof questionAssetDeliveries.download !== 'function')) throw new TypeError('questionAssetDeliveries is invalid');
  if (questionImportTasks && (typeof questionImportTasks.create !== 'function' || typeof questionImportTasks.read !== 'function' || typeof questionImportTasks.prepareDrafts !== 'function' || typeof questionImportTasks.completeSourceAndStoreCandidates !== 'function')) throw new TypeError('questionImportTasks is invalid');
  if (encryptedStorageRelay && typeof encryptedStorageRelay.create !== 'function') throw new TypeError('encryptedStorageRelay is invalid');
  if (storageAgentKeyFingerprint !== null && (typeof storageAgentKeyFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(storageAgentKeyFingerprint))) throw new TypeError('storageAgentKeyFingerprint is invalid');
  if (storageAgentPublicKey !== null && (typeof storageAgentPublicKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(storageAgentPublicKey) || storageAgentPublicKey.length > 4096)) throw new TypeError('storageAgentPublicKey is invalid');
  if (businessTenantId !== null && (typeof businessTenantId !== 'string' || !businessTenantId.trim())) throw new TypeError('businessTenantId is invalid');
  const app = express();
  app.disable('x-powered-by');
  app.use('/study/api', express.json({limit:'8kb'}));
  app.use(desktopRendererCors);
  // Retire these paths ahead of body parsing, billing, audit and business writes.
  // An installed legacy client must never acquire a new ticket or exchange an old one.
  app.use(/^\/api\/(?:miniapp(?:\/|$)|business\/miniapp(?:-|\/|$)|desktop\/(?:pairing|role-applications|online-verification|password-enrollment(?:-from-verification)?)(?:\/|$)).*$/i,
    (_request, response) => response.status(410).set('Cache-Control', 'no-store').json({ ok: false, code: 'MINIAPP_RETIRED' }));
  app.post('/api/business/study/questions/:id/video/prepare', express.json({ limit: '3mb' }));
  app.post('/api/business/study/lecture/preview', express.json({ limit: '32mb' }));
  app.use('/api/desktop/question-bank/assets/relay', express.json({ limit: '90mb' }));
  app.use('/api/desktop/question-imports', express.json({ limit: '90mb' }));
  app.use('/api/storage-agent/question-imports', express.json({ limit: '90mb' }));
  app.use('/api/storage-agent/artifact-deliveries', express.raw({ type: 'application/octet-stream', limit: '64mb' }));
  app.use('/api/storage-agent/question-asset-deliveries', express.raw({ type: 'application/octet-stream', limit: '64mb' }));
  app.use('/api/business/personal-finance', express.json({ limit: '30mb' }));
  app.use(express.json({ limit: '1mb' }));
  if (studyOwner && businessTenantId) require('./studyPortal').registerStudyPortal({
    app, query, tenantId: businessTenantId, owner: studyOwner, desktopContext: desktopQuestionContext, questionAuthority,
    questionAssetDeliveries, storageAgent, storageAgentPublicKey, storageAgentKeyFingerprint,
  });
  app.use(createOperationAuditMiddleware({ repository: operationAudits, required: operationAuditsRequired, tenantId: businessTenantId, desktopContext: desktopQuestionContext, businessContext: desktopQuestionContext }));
  app.use(createBusinessCommandMiddleware({ writer: businessCommandWriter, tenantId: businessTenantId, desktopContext: desktopQuestionContext }));
  app.get('/api/desktop/operation-audits', async (request, response) => {
    if (!operationAudits || !businessTenantId) return response.status(503).json({ success:false,code:'CLOUD_OPERATION_AUDIT_UNAVAILABLE' });
    try {
      const actor = await desktopQuestionContext(request);
      if (!actor.roles?.some(role => ['super_admin','teacher'].includes(role))) throw businessAccessDenied();
      const data = await operationAudits.list({ tenantId:businessTenantId, actor, filters:operationAuditFilters(request.query) });
      response.json({ success:true,data });
    } catch (error) {
      const status = error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' ? 403 : error.code === 'CLOUD_OPERATION_AUDIT_INPUT_INVALID' ? 400 : 503;
      response.status(status).json({ success:false,code:status === 503 ? 'CLOUD_OPERATION_AUDIT_UNAVAILABLE' : error.code });
    }
  });
  app.get('/api/health', async (_request, response) => {
    try {
      await query('SELECT 1 AS ok');
      response.json({
        ok: true,
        database: 'postgresql',
        businessAuthority: 'cloud',
        version: String(releaseVersion),
        time: new Date().toISOString(),
      });
    } catch (_) {
      response.status(503).json({ ok: false, database: 'unavailable' });
    }
  });
  function desktopUnavailable(response) {
    response.status(503).json({ ok: false, code: 'CLOUD_ONLINE_IDENTITY_UNAVAILABLE' });
  }
  function identityFailure(response, error) {
    if (error && error.code === 'CLOUD_ONLINE_IDENTITY_INVALID') {
      response.status(400).json({ ok: false, code: 'CLOUD_ONLINE_IDENTITY_INPUT_INVALID' });
      return;
    }
    if (error && error.code === 'CLOUD_ONLINE_IDENTITY_REJECTED') {
      response.status(403).json({ ok: false, code: 'CLOUD_ONLINE_IDENTITY_REJECTED' });
      return;
    }
    if (error && error.code === 'CLOUD_DESKTOP_TEACHER_REGISTRATION_REQUIRED') {
      response.status(409).json({ ok: false, code: 'CLOUD_DESKTOP_TEACHER_REGISTRATION_REQUIRED' });
      return;
    }
    desktopUnavailable(response);
  }
  function desktopCloudIdentityFailure(response, error) {
    const databaseCode = String(error?.code || '');
    const databaseMessage = String(error?.message || '');
    const code = databaseCode === 'P0001' && /^VNEXT_DESKTOP_[A-Z0-9_]+$/u.test(databaseMessage)
      ? databaseMessage
      : String(databaseCode || 'CLOUD_ONLINE_IDENTITY_UNAVAILABLE');
    if (code === 'DESKTOP_SESSION_CHALLENGE_NOT_FOUND' || code === 'DESKTOP_DEVICE_NOT_FOUND') {
      return response.status(404).json({ success: false, code });
    }
    if (code === 'DESKTOP_SESSION_REQUIRED' || code === 'DESKTOP_SESSION_CHALLENGE_SIGNATURE_INVALID' || code === 'DESKTOP_ONLINE_SESSION_EXPIRED'
      || code === 'VNEXT_DESKTOP_AUTHORIZATION_INVALID' || code === 'VNEXT_DESKTOP_SESSION_PARENT_REVOKED') {
      return response.status(401).json({ success: false, code });
    }
    if (code === 'ACTIVE_ROLE_NOT_GRANTED' || code === 'DESKTOP_SUPER_ADMIN_ROLE_REQUIRED'
      || code === 'DESKTOP_DEVICE_SELF_REVOCATION_FORBIDDEN' || code.startsWith('DESKTOP_ROLE_ELEVATION_')) {
      return response.status(403).json({ success: false, code });
    }
    if (code.includes('REPLAYED') || code.includes('EXPIRED') || code.includes('STALE')
      || code.includes('VERSION_MISMATCH') || code === 'DESKTOP_ACTIVE_ROLE_UNCHANGED') {
      return response.status(409).json({ success: false, code });
    }
    if (code.includes('INPUT_INVALID') || code.includes('ROW_VERSION_INVALID')
      || code === 'DESKTOP_IDENTITY_INPUT_FORBIDDEN') {
      return response.status(400).json({ success: false, code });
    }
    return response.status(503).json({ success: false, code: 'CLOUD_ONLINE_IDENTITY_UNAVAILABLE' });
  }
  function businessUnavailable(response) {
    response.status(503).json({ ok: false, code: 'CLOUD_BUSINESS_UNAVAILABLE' });
  }
  function businessInputInvalid(response) {
    response.status(400).json({ ok: false, code: 'CLOUD_BUSINESS_INPUT_INVALID' });
  }
  function businessAccessDenied() {
    return Object.assign(new Error('cloud business access denied'), { code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
  }
  function questionImportFailure(response, error) {
    if (error && (error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || error.code === 'CLOUD_QUESTION_IMPORT_ACCESS_DENIED')) {
      return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
    }
    if (error && error.code === 'CLOUD_QUESTION_IMPORT_NOT_FOUND') return response.status(404).json({ ok: false, code: error.code });
    if (error && ['CLOUD_QUESTION_IMPORT_NOT_CONFIRMABLE', 'CLOUD_QUESTION_IMPORT_SOURCE_UNVERIFIED', 'CLOUD_QUESTION_IMPORT_CONFLICT'].includes(error.code)) {
      return response.status(409).json({ ok: false, code: error.code });
    }
    if (error && error.code === 'CLOUD_QUESTION_IMPORT_INPUT_INVALID') return businessInputInvalid(response);
    if (error && error.code === 'CLOUD_QUESTION_IMPORT_PARSER_UNAVAILABLE') return response.status(503).json({ ok: false, code: error.code });
    process.stderr.write(`question-import runtime failure: ${String(error?.code || 'UNKNOWN')}:${String(error?.message || 'NO_MESSAGE').slice(0, 512)}\n`);
    return businessUnavailable(response);
  }
  function storageAgentFailure(response, error) {
    if (error && error.code === 'STORAGE_AGENT_REJECTED') return response.status(403).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_REJECTED' });
    if (error && ['STORAGE_TASK_INPUT_INVALID', 'STORAGE_AGENT_RUNTIME_RECEIPT_INVALID'].includes(error.code)) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    if (error && error.code === 'STORAGE_TASK_RECEIPT_MISMATCH') return response.status(409).json({ ok: false, code: 'CLOUD_STORAGE_TASK_RECEIPT_MISMATCH' });
    process.stderr.write(`storage-agent runtime failure: ${String(error?.code || 'UNKNOWN')}:${String(error?.message || 'NO_MESSAGE').slice(0, 512)}\n`);
    return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
  }
  function exactBody(value, keys, optionalKeys = []) {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.getPrototypeOf(value) !== Object.prototype
      || Reflect.ownKeys(value).some(key => !keys.includes(key) && !optionalKeys.includes(key))
      || keys.some(key => !Object.hasOwn(value, key))) return null;
    return value;
  }
  function instant(value) {
    if (typeof value !== 'string' || value.length > 64) return null;
    const parsed = new Date(value);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value ? value : null;
  }
  function optionalText(value) {
    return value === null || (typeof value === 'string' && value === value.trim() && value.length <= 4096) ? value : undefined;
  }
  // UTF-8: concurrency tokens preserve database microseconds; event times still use instant.
  function versionInstant(value) {
    if (typeof value !== 'string') return null;
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3,6})Z$/.exec(value);
    if (!match || !instant(`${match[1]}.${match[2].slice(0, 3)}Z`)) return null;
    return value;
  }
  function boundedText(value, maximumLength = 4096) {
    return value === null || (typeof value === 'string' && value === value.trim() && value.length > 0 && value.length <= maximumLength)
      ? value
      : undefined;
  }
  function studentContacts(value, { allowUnbind = false, requireExpectedUpdatedAt = true } = {}) {
    if (!Array.isArray(value) || value.length > 3) return null;
    const slots = new Set();
    const contacts = [];
    for (const candidate of value) {
      const contact = exactBody(candidate, requireExpectedUpdatedAt
        ? ['slot', 'relationship', 'phone', 'wechat', 'expectedUpdatedAt']
        : ['slot', 'relationship', 'phone', 'wechat']);
      const expectedUpdatedAt = requireExpectedUpdatedAt
        ? (contact?.expectedUpdatedAt === null ? null : versionInstant(contact?.expectedUpdatedAt))
        : null;
      const phone = contact?.phone;
      const wechat = contact?.wechat;
      const validPhone = phone === null || (typeof phone === 'string' && /^1[3-9][0-9]{9}$/u.test(phone));
      const validWechat = wechat === null || (typeof wechat === 'string' && wechat === wechat.trim() && wechat.length > 0 && wechat.length <= 128);
      if (!contact || !Number.isInteger(contact.slot) || contact.slot < 1 || contact.slot > 3 || slots.has(contact.slot)
        || !['student', 'guardian'].includes(contact.relationship)
        || (contact.slot === 1 && contact.relationship !== 'student') || (contact.slot > 1 && contact.relationship !== 'guardian')
        || (requireExpectedUpdatedAt && contact.expectedUpdatedAt !== null && expectedUpdatedAt === null) || !validPhone || !validWechat
        || (phone === null && !(allowUnbind && wechat === null && expectedUpdatedAt !== null))) return null;
      slots.add(contact.slot);
      contacts.push(requireExpectedUpdatedAt
        ? { slot: contact.slot, relationship: contact.relationship, phone, wechat, expectedUpdatedAt }
        : { slot: contact.slot, relationship: contact.relationship, phone, wechat });
    }
    return contacts;
  }
  function coursePricings(value) {
    if (!Array.isArray(value) || value.length > 1000) return null;
    const studentIds = new Set(); const pricings = [];
    for (const candidate of value) {
      const pricing = exactBody(candidate, ['studentId', 'tuition', 'teacherFee']);
      const studentId = boundedText(pricing?.studentId, 256);
      const tuition = nonNegativeNumber(pricing?.tuition); const teacherFee = nonNegativeNumber(pricing?.teacherFee);
      if (!studentId || studentIds.has(studentId) || tuition === null || teacherFee === null) return null;
      studentIds.add(studentId); pricings.push({ studentId, tuition, teacherFee });
    }
    return pricings;
  }
  function nonNegativeNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100000000 ? value : null;
  }
  function courseRecord(value, expectedUpdatedAtRequired = false) {
    const keys = expectedUpdatedAtRequired
      ? ['expectedUpdatedAt', 'name', 'year', 'semester', 'displayName', 'type', 'sourceType', 'institutionId', 'priceTuition', 'priceTeacher', 'billingUnit', 'teacherFeeMode', 'roomId', 'roomName', 'teacherId', 'teacherName', 'active', 'defaultDurationMinutes', 'notes', 'pricings']
      : ['name', 'year', 'semester', 'displayName', 'type', 'sourceType', 'institutionId', 'priceTuition', 'priceTeacher', 'billingUnit', 'teacherFeeMode', 'roomId', 'roomName', 'teacherId', 'teacherName', 'active', 'defaultDurationMinutes', 'notes', 'pricings'];
    const input = exactBody(value, keys);
    const name = boundedText(input?.name, 256); const semester = boundedText(input?.semester, 128); const displayName = boundedText(input?.displayName, 256);
    const institutionId = boundedText(input?.institutionId, 256); const roomId = boundedText(input?.roomId, 256); const teacherId = boundedText(input?.teacherId, 256);
    const roomName = optionalText(input?.roomName); const teacherName = optionalText(input?.teacherName); const notes = optionalText(input?.notes);
    const pricings = coursePricings(input?.pricings); const expectedUpdatedAt = expectedUpdatedAtRequired ? versionInstant(input?.expectedUpdatedAt) : undefined;
    if (!input || !name || !semester || !displayName || institutionId === undefined || !roomId || !teacherId || roomName === undefined || teacherName === undefined || notes === undefined || pricings === null
      || !Number.isInteger(input.year) || input.year < 1900 || input.year > 2200 || ![1, 2, 3, 4].includes(input.type) || ![1, 2, 3].includes(input.sourceType)
      || !(input.sourceType === 1 || institutionId) || ![1, 2].includes(input.billingUnit) || ![1, 2].includes(input.teacherFeeMode)
      || nonNegativeNumber(input.priceTuition) === null || nonNegativeNumber(input.priceTeacher) === null || typeof input.active !== 'boolean'
      || !(input.defaultDurationMinutes === null || (Number.isInteger(input.defaultDurationMinutes) && input.defaultDurationMinutes > 0 && input.defaultDurationMinutes <= 1440))
      || (expectedUpdatedAtRequired && !expectedUpdatedAt)) return null;
    return { expectedUpdatedAt, name, year: input.year, semester, displayName, type: input.type, sourceType: input.sourceType, institutionId, priceTuition: input.priceTuition, priceTeacher: input.priceTeacher, billingUnit: input.billingUnit, teacherFeeMode: input.teacherFeeMode, roomId, roomName, teacherId, teacherName, active: input.active, defaultDurationMinutes: input.defaultDurationMinutes, notes, pricings };
  }
  function schedulePricings(value) {
    if (!Array.isArray(value) || value.length > 1000) return null;
    const studentIds = new Set(); const pricings = [];
    for (const candidate of value) {
      const pricing = exactBody(candidate, ['studentId', 'attendanceStatus', 'tuition', 'teacherFee']);
      const studentId = boundedText(pricing?.studentId, 256);
      const tuition = nonNegativeNumber(pricing?.tuition); const teacherFee = nonNegativeNumber(pricing?.teacherFee);
      if (!studentId || studentIds.has(studentId) || ![1, 3, 4].includes(pricing?.attendanceStatus) || tuition === null || teacherFee === null) return null;
      studentIds.add(studentId); pricings.push({ studentId, attendanceStatus: pricing.attendanceStatus, tuition, teacherFee });
    }
    return pricings;
  }
  const scheduleSnapshotKeys = ['billingUnit', 'teacherFeeMode', 'teacherId', 'teacherName'];
  function scheduleSnapshot(value) {
    const count = scheduleSnapshotKeys.filter(key => value && Object.hasOwn(value, key)).length;
    if (count === 0) return null; // Old clients preserve missing historical snapshots; never backfill from today's course.
    if (count !== scheduleSnapshotKeys.length || ![null, 1, 2].includes(value.billingUnit)
      || ![null, 1, 2].includes(value.teacherFeeMode) || boundedText(value.teacherId, 256) === undefined
      || optionalText(value.teacherName) === undefined) return undefined;
    return Object.fromEntries(scheduleSnapshotKeys.map(key => [key, value[key]]));
  }
  function scheduleRecord(value) {
    const financialSnapshot = scheduleSnapshot(value);
    if (financialSnapshot === undefined) return null;
    const input = exactBody(value, ['courseId', 'startAt', 'endAt', 'recurringRule', 'status', 'roomDisplay', 'serviceType', 'tuition', 'teacherFee', 'notes', 'pricings', ...(financialSnapshot ? scheduleSnapshotKeys : [])]);
    const courseId = boundedText(input?.courseId, 256); const startAt = instant(input?.startAt); const endAt = instant(input?.endAt);
    const recurringRule = optionalText(input?.recurringRule); const roomDisplay = optionalText(input?.roomDisplay); const notes = optionalText(input?.notes);
    const tuition = nonNegativeNumber(input?.tuition); const teacherFee = nonNegativeNumber(input?.teacherFee); const pricings = schedulePricings(input?.pricings);
    if (!input || !courseId || !startAt || !endAt || new Date(endAt).getTime() <= new Date(startAt).getTime()
      || recurringRule === undefined || roomDisplay === undefined || notes === undefined || ![1, 2, 3, 4].includes(input.status)
      || !(input.serviceType === null || [1, 2].includes(input.serviceType)) || tuition === null || teacherFee === null || pricings === null) return null;
    return { courseId, startAt, endAt, recurringRule, status: input.status, roomDisplay, serviceType: input.serviceType, tuition, teacherFee, notes, pricings, ...(financialSnapshot ? { financialSnapshot } : {}) };
  }
  function institutionRecord(value, expectedUpdatedAtRequired = false) {
    const keys = expectedUpdatedAtRequired ? ['expectedUpdatedAt', 'name', 'contactPerson', 'contactPhone', 'revenueShare', 'notes'] : ['name', 'contactPerson', 'contactPhone', 'revenueShare', 'notes'];
    const input = exactBody(value, keys); const name = boundedText(input?.name, 256);
    const contactPerson = optionalText(input?.contactPerson); const contactPhone = optionalText(input?.contactPhone); const notes = optionalText(input?.notes);
    const expectedUpdatedAt = expectedUpdatedAtRequired ? versionInstant(input?.expectedUpdatedAt) : undefined;
    if (!input || !name || contactPerson === undefined || contactPhone === undefined || notes === undefined
      || !(input.revenueShare === null || (typeof input.revenueShare === 'number' && Number.isFinite(input.revenueShare) && input.revenueShare >= 0 && input.revenueShare <= 100))
      || (expectedUpdatedAtRequired && !expectedUpdatedAt)) return null;
    return { expectedUpdatedAt, name, contactPerson, contactPhone, revenueShare: input.revenueShare, notes };
  }
  function schoolRecord(value, expectedUpdatedAtRequired = false) {
    const keys = expectedUpdatedAtRequired ? ['expectedUpdatedAt', 'name', 'count'] : ['name', 'count'];
    const input = exactBody(value, [...keys, ...['kind','memberSchoolIds'].filter(key => Object.hasOwn(value || {}, key))]); const name = boundedText(input?.name, 256);
    const expectedUpdatedAt = expectedUpdatedAtRequired ? versionInstant(input?.expectedUpdatedAt) : undefined;
    if (!input || !name || !Number.isInteger(input.count) || input.count < 0 || input.count > 100000000 || (expectedUpdatedAtRequired && !expectedUpdatedAt)) return null;
    if (input.kind !== undefined && !['school','alliance'].includes(input.kind)) return null;
    if (input.memberSchoolIds !== undefined && (!input.kind || !Array.isArray(input.memberSchoolIds) || input.memberSchoolIds.length > 500 || input.memberSchoolIds.some(id => !boundedText(id,128)) || (input.kind === 'school' && input.memberSchoolIds.length))) return null;
    return { expectedUpdatedAt, name, count: input.count, ...(input.kind ? { kind: input.kind } : {}), ...(input.memberSchoolIds !== undefined ? { memberSchoolIds: [...new Set(input.memberSchoolIds)] } : {}) };
  }
  function dateOnly(value, nullable = false) {
    if (nullable && value === null) return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : undefined;
  }
  function positiveNumber(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 100000000 ? value : null;
  }
  function supplementalRecord(kind, value, expectedUpdatedAtRequired = false) {
    const fields = {
      payment: ['studentId', 'amount', 'paymentType', 'paymentDate', 'paymentMethod', 'notes'],
      consumption: ['scheduleId', 'studentId', 'hours', 'amount', 'consumptionDate', 'notes'],
      grade: ['studentId', 'subject', 'score', 'examDate', 'notes'],
      assetCategory: ['name', 'type', 'color'],
      assetRecord: ['date', 'type', 'categoryId', 'categoryName', 'amount', 'studentId', 'studentName', 'note'],
    }[kind];
    const input = exactBody(value, expectedUpdatedAtRequired ? ['expectedUpdatedAt', ...fields] : fields);
    if (!input) return null;
    const expectedUpdatedAt = expectedUpdatedAtRequired ? versionInstant(input.expectedUpdatedAt) : undefined;
    if (expectedUpdatedAtRequired && !expectedUpdatedAt) return null;
    if (kind === 'payment') {
      const studentId = boundedText(input.studentId, 256); const paymentDate = dateOnly(input.paymentDate);
      const paymentMethod = optionalText(input.paymentMethod); const notes = optionalText(input.notes);
      if (!studentId || positiveNumber(input.amount) === null || ![1, 2].includes(input.paymentType) || !paymentDate || paymentMethod === undefined || notes === undefined) return null;
      return { expectedUpdatedAt, studentId, amount: input.amount, paymentType: input.paymentType, paymentDate, paymentMethod, notes };
    }
    if (kind === 'consumption') {
      const scheduleId = boundedText(input.scheduleId, 256); const studentId = boundedText(input.studentId, 256); const consumptionDate = dateOnly(input.consumptionDate); const notes = optionalText(input.notes);
      if (!scheduleId || !studentId || positiveNumber(input.hours) === null || nonNegativeNumber(input.amount) === null || !consumptionDate || notes === undefined) return null;
      return { expectedUpdatedAt, scheduleId, studentId, hours: input.hours, amount: input.amount, consumptionDate, notes };
    }
    if (kind === 'grade') {
      const studentId = boundedText(input.studentId, 256); const subject = boundedText(input.subject, 128); const examDate = dateOnly(input.examDate, true); const notes = optionalText(input.notes);
      if (!studentId || !subject || nonNegativeNumber(input.score) === null || input.score > 10000 || examDate === undefined || notes === undefined) return null;
      return { expectedUpdatedAt, studentId, subject, score: input.score, examDate, notes };
    }
    if (kind === 'assetCategory') {
      const name = boundedText(input.name, 128); const color = input.color === null || (typeof input.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(input.color)) ? input.color : undefined;
      if (!name || !['income', 'expense'].includes(input.type) || color === undefined) return null;
      return { expectedUpdatedAt, name, type: input.type, color };
    }
    const categoryId = boundedText(input.categoryId, 128); const categoryName = boundedText(input.categoryName, 128);
    const studentId = boundedText(input.studentId, 256); const studentName = boundedText(input.studentName, 256); const note = optionalText(input.note); const date = dateOnly(input.date);
    if (!date || !['income', 'expense'].includes(input.type) || !categoryId || !categoryName || positiveNumber(input.amount) === null || studentId === undefined || studentName === undefined || note === undefined) return null;
    return { expectedUpdatedAt, date, type: input.type, categoryId, categoryName, amount: input.amount, studentId, studentName, note: note ?? '' };
  }
  function sessionToken(request) {
    const authorization = String(request.get('authorization') || '');
    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization);
    if (!match || match[1].length > 4096) {
      return null;
    }
    return match[1];
  }
  function storageAgentToken(request) {
    const token = String(request.get('x-gewu-storage-agent-token') || '');
    return token && token.length <= 512 ? token : null;
  }
  function encryptedCiphertext(value) {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > (90 * 1024 * 1024)) return null;
    const bytes = Buffer.from(value, 'base64url');
    if (!bytes.length || bytes.length > (64 * 1024 * 1024) || bytes.toString('base64url') !== value) return null;
    return bytes;
  }
  function desktopEffectiveContext(context) {
    if (!context || !Array.isArray(context.roles)) throw businessAccessDenied();
    if (context.activeRole === undefined) return context;
    if (typeof context.activeRole !== 'string' || !context.roles.includes(context.activeRole)) throw businessAccessDenied();
    return { ...context, roles: [context.activeRole] };
  }
  async function desktopQuestionContext(request) {
    const token = sessionToken(request);
    if (!token || !desktopRegistration || typeof desktopRegistration.sessionContext !== 'function') throw businessAccessDenied();
    try {
      return desktopEffectiveContext(await desktopRegistration.sessionContext({ sessionToken: token }));
    } catch (_) {
      throw businessAccessDenied();
    }
  }
  async function desktopBusinessContext(request) {
    return desktopQuestionContext(request);
  }
  function scheduleScope(context) {
    if (!context || !Array.isArray(context.roles)) throw businessAccessDenied();
    if (context.roles.includes('super_admin')) return { role: 'super_admin', profileId: null };
    const profile = context.profile && typeof context.profile === 'object' ? context.profile : null;
    if (context.roles.includes('teacher')) {
      const profileId = profile?.type === 'teacher' ? profile.id : context.teacherId;
      if (typeof profileId === 'string' && profileId === profileId.trim() && profileId) return { role: 'teacher', profileId };
    }
    if (context.roles.includes('student') || context.roles.includes('family_member')) {
      const profileId = profile?.type === 'student' ? profile.id : context.studentId;
      if (typeof profileId === 'string' && profileId === profileId.trim() && profileId) return { role: 'student', profileId };
    }
    throw businessAccessDenied();
  }
  function scheduleWriteScope(context) {
    const scope = scheduleScope(context);
    if (!['super_admin', 'teacher'].includes(scope.role)) throw businessAccessDenied();
    return { role: scope.role, teacherId: scope.profileId };
  }
  function scheduleWriteDenied(error) {
    return error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED'
      || (error?.code === '42501' && ['VNEXT_TEACHER_SCHEDULE_SCOPE_DENIED', 'VNEXT_TEACHER_PROFILE_SCOPE_DENIED'].includes(error.message));
  }
  function studentWriteDenied(error) {
    return error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED'
      || (error?.code === '42501' && error.message === 'VNEXT_TEACHER_STUDENT_SCOPE_DENIED');
  }
  function courseWriteDenied(error) {
    return error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED'
      || (error?.code === '42501' && ['VNEXT_TEACHER_COURSE_SCOPE_DENIED', 'VNEXT_TEACHER_PROFILE_SCOPE_DENIED'].includes(error.message));
  }
  function desktopTeacherProjectionScope(context) {
    if (!context || !Array.isArray(context.roles)) throw businessAccessDenied();
    if (context.roles.includes('super_admin')) return { role: 'manager', profileId: null, accountId: context.accountId };
    const profile = context.profile && typeof context.profile === 'object' ? context.profile : null;
    if (context.roles.includes('teacher')) {
      const profileId = profile?.type === 'teacher' ? profile.id : context.teacherId;
      if (typeof profileId === 'string' && profileId === profileId.trim() && profileId) return { role: 'teacher', profileId, accountId: context.accountId };
    }
    if (context.roles.includes('student') || context.roles.includes('family_member')) {
      const profileId = profile?.type === 'student' ? profile.id : context.studentId;
      if (typeof profileId === 'string' && profileId === profileId.trim() && profileId) return { role: 'student', profileId, accountId: context.accountId };
    }
    throw businessAccessDenied();
  }
  // Retained teaching-only profiles still scope history; the teachers list itself remains live-only.
  const managedTeacherScopeSql = "managed_teachers AS (SELECT t.id FROM business.teachers t JOIN business.teachers owner ON owner.tenant_id=t.tenant_id AND owner.id=t.created_by_teacher_id AND owner.legacy_deleted=false WHERE t.tenant_id=$1 AND t.created_by_teacher_id=$3 AND t.account_claimed=false)";
  const scopedProjectionSql = [
    // UTF-8: creator-managed profiles are visible before any course, but never after an account claim.
    `WITH request_identity AS (SELECT $4::text AS account_id), ${managedTeacherScopeSql}, scoped_schedules AS (`,
    'SELECT s.* FROM business.schedules s JOIN business.courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id WHERE s.tenant_id=$1 AND s.legacy_deleted=false AND (',
    "$2='manager' OR ($2='teacher' AND (c.teacher_id=$3 OR c.teacher_id IN (SELECT id FROM managed_teachers))) OR ($2='student' AND (EXISTS (SELECT 1 FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id AND o.student_id=$3) OR (NOT EXISTS (SELECT 1 FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id) AND EXISTS (SELECT 1 FROM business.course_student_pricings p WHERE p.tenant_id=s.tenant_id AND p.course_id=s.course_id AND p.student_id=$3))))",
    ')),',
    'scoped_courses AS (',
    'SELECT c.* FROM business.courses c WHERE c.tenant_id=$1 AND c.legacy_deleted=false AND (',
    "$2='manager' OR ($2='teacher' AND (c.teacher_id=$3 OR c.teacher_id IN (SELECT id FROM managed_teachers))) OR ($2='student' AND (EXISTS (SELECT 1 FROM business.course_student_pricings p WHERE p.tenant_id=c.tenant_id AND p.course_id=c.id AND p.student_id=$3) OR EXISTS (SELECT 1 FROM scoped_schedules x WHERE x.tenant_id=c.tenant_id AND x.course_id=c.id)))",
    ')),',
    'scoped_students AS (',
    'SELECT s.* FROM business.students s WHERE s.tenant_id=$1 AND s.legacy_deleted=false AND (',
    "$2='manager' OR ($2='student' AND s.id=$3) OR ($2='teacher' AND (s.created_by_teacher_id=$3 OR EXISTS (SELECT 1 FROM business.course_student_pricings p JOIN scoped_courses c ON c.tenant_id=p.tenant_id AND c.id=p.course_id WHERE p.tenant_id=s.tenant_id AND p.student_id=s.id) OR EXISTS (SELECT 1 FROM business.schedule_student_overrides o JOIN scoped_schedules x ON x.tenant_id=o.tenant_id AND x.id=o.schedule_id WHERE o.tenant_id=s.tenant_id AND o.student_id=s.id) OR (s.legacy_is_institution_student AND EXISTS (SELECT 1 FROM business.institution_billing_students b JOIN business.institutions i ON i.tenant_id=b.tenant_id AND i.id=b.institution_id WHERE b.tenant_id=s.tenant_id AND b.student_id=s.id AND b.institution_id=s.institution_id AND i.legacy_deleted=false AND EXISTS (SELECT 1 FROM business.teachers actor WHERE actor.tenant_id=s.tenant_id AND actor.id=$3 AND actor.legacy_deleted=false) AND (i.created_by_teacher_id=$3 OR EXISTS (SELECT 1 FROM scoped_courses ic WHERE ic.tenant_id=i.tenant_id AND ic.institution_id=i.id))))))",
    '))',
    'SELECT jsonb_build_object(',
    "'students',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'phone',s.phone_legacy,'school',s.school_legacy,'grade_year',s.grade_year,'grade_current',s.grade_current,'source_type',s.legacy_source_type,'is_institution_student',s.legacy_is_institution_student,'student_source',s.student_source_legacy,'institution_id',s.institution_id,'parent_name',s.parent_name_legacy,'parent_wechat',s.parent_wechat_legacy,'balance_hours',s.legacy_balance_hours,'balance_money',s.legacy_balance_money,'notes',s.notes,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at) ORDER BY s.id) FROM scoped_students s),'[]'::jsonb),",
    "'studentContacts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.contact_id,'student_id',d.student_id,'slot',d.contact_slot,'relationship',d.relationship,'phone',d.phone_value,'wechat',d.wechat_handle,'status',d.status,'created_at',d.created_at,'updated_at',d.updated_at) ORDER BY d.student_id,d.contact_slot) FROM business.student_contact_directory d JOIN scoped_students s ON s.id=d.student_id),'[]'::jsonb),",
    // UTF-8: a newly registered teacher has a self profile before the first course exists.
    "'teachers',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'phone',t.phone_legacy,'subject',t.subject,'hourly_rate',CASE WHEN $2 IN ('manager','teacher') THEN t.hourly_rate ELSE NULL END,'notes',CASE WHEN $2 IN ('manager','teacher') THEN t.notes ELSE NULL END,'deleted',false,'created_at',t.created_at,'updated_at',t.updated_at) ORDER BY t.id) FROM business.teachers t WHERE t.tenant_id=$1 AND t.legacy_deleted=false AND ($2='manager' OR ($2='teacher' AND (t.id=$3 OR t.id IN (SELECT id FROM managed_teachers))) OR EXISTS (SELECT 1 FROM scoped_courses c WHERE c.teacher_id=t.id))),'[]'::jsonb),",
    "'courses',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'year',c.year,'semester',c.semester,'display_name',c.display_name,'type',c.course_type,'source_type',c.legacy_source_type,'institution_id',c.institution_id,'price_tuition',c.price_tuition,'price_teacher',CASE WHEN $2 IN ('manager','teacher') THEN c.price_teacher ELSE NULL END,'billing_unit',c.billing_unit,'teacher_fee_mode',CASE WHEN $2 IN ('manager','teacher') THEN c.teacher_fee_mode ELSE NULL END,'room_id',c.legacy_room_id,'room_name',c.room_name_snapshot,'teacher_id',c.teacher_id,'teacher_name',c.teacher_name_snapshot,'active',c.legacy_active,'default_duration_minutes',c.default_duration_minutes,'notes',c.notes,'deleted',false,'created_at',c.created_at,'updated_at',c.updated_at,'student_pricings',COALESCE((SELECT jsonb_agg(jsonb_build_object('student_id',p.student_id,'tuition',p.tuition,'teacher_fee',CASE WHEN $2 IN ('manager','teacher') THEN p.teacher_fee ELSE NULL END) ORDER BY p.student_id) FROM business.course_student_pricings p WHERE p.tenant_id=c.tenant_id AND p.course_id=c.id AND ($2<>'student' OR p.student_id=$3)),'[]'::jsonb)) ORDER BY c.id) FROM scoped_courses c),'[]'::jsonb),",
    "'schedules',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'course_id',s.course_id,'start_time',s.start_at,'end_time',s.end_at,'recurring_rule',s.recurring_rule_json,'status',s.status,'room',s.room_display_snapshot,'service_type',s.service_type,'billing_unit',s.billing_unit,'teacher_fee_mode',CASE WHEN $2 IN ('manager','teacher') THEN s.teacher_fee_mode ELSE NULL END,'teacher_id',s.teacher_id,'teacher_name',s.teacher_name,'calculated_tuition',CASE WHEN $2='student' THEN " + STUDENT_SCHEDULE_TUITION_SQL + " ELSE s.calculated_tuition END,'calculated_teacher_fee',CASE WHEN $2 IN ('manager','teacher') THEN s.calculated_teacher_fee ELSE NULL END,'notes',s.notes,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at,'student_ids',COALESCE((SELECT jsonb_agg(o.student_id ORDER BY o.student_id) FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id AND ($2<>'student' OR o.student_id=$3)),(SELECT jsonb_agg(p.student_id ORDER BY p.student_id) FROM business.course_student_pricings p WHERE p.tenant_id=s.tenant_id AND p.course_id=s.course_id AND ($2<>'student' OR p.student_id=$3)),'[]'::jsonb),'student_pricings',COALESCE((SELECT jsonb_agg(jsonb_build_object('student_id',o.student_id,'tuition',o.tuition,'teacher_fee',CASE WHEN $2 IN ('manager','teacher') THEN o.teacher_fee ELSE NULL END,'attendance_status',o.attendance_status) ORDER BY o.student_id) FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id AND ($2<>'student' OR o.student_id=$3)),(SELECT jsonb_agg(jsonb_build_object('student_id',p.student_id,'tuition',p.tuition,'teacher_fee',CASE WHEN $2 IN ('manager','teacher') THEN p.teacher_fee ELSE NULL END) ORDER BY p.student_id) FROM business.course_student_pricings p WHERE p.tenant_id=s.tenant_id AND p.course_id=s.course_id AND ($2<>'student' OR p.student_id=$3)),'[]'::jsonb)) ORDER BY s.start_at,s.id) FROM scoped_schedules s),'[]'::jsonb),",
    "'institutions',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'tenant_id',i.tenant_id,'name',i.name,'billing_student_id',(SELECT b.student_id FROM business.institution_billing_students b WHERE b.tenant_id=i.tenant_id AND b.institution_id=i.id),'contact_person',i.contact_person_legacy,'contact_phone',i.contact_phone_legacy,'revenue_share',i.revenue_share,'notes',i.notes,'deleted',false,'created_at',i.created_at,'updated_at',i.updated_at) ORDER BY i.id) FROM business.institutions i WHERE i.tenant_id=$1 AND i.legacy_deleted=false AND ($2='manager' OR ($2='teacher' AND i.created_by_teacher_id=$3 AND EXISTS (SELECT 1 FROM business.teachers actor WHERE actor.tenant_id=$1 AND actor.id=$3 AND actor.legacy_deleted=false)) OR EXISTS (SELECT 1 FROM scoped_courses c WHERE c.institution_id=i.id))),'[]'::jsonb),",
    "'schools',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'tenant_id',s.tenant_id,'name',s.name,'kind',COALESCE(to_jsonb(s)->>'kind','school'),'member_school_ids',COALESCE(to_jsonb(s)->'member_school_ids','[]'::jsonb),'count',s.legacy_count,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at) ORDER BY s.id) FROM business.schools s WHERE s.tenant_id=$1 AND s.legacy_deleted=false AND ($2='manager' OR EXISTS (SELECT 1 FROM scoped_students x WHERE x.school_legacy=s.name))),'[]'::jsonb),",
    "'rooms',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'tenant_id',r.tenant_id,'name',r.name,'address',r.address_legacy,'count',r.legacy_count,'deleted',false,'created_at',r.created_at,'updated_at',r.updated_at) ORDER BY r.id) FROM business.rooms r WHERE r.tenant_id=$1 AND r.legacy_deleted=false AND ($2='manager' OR ($2='teacher' AND (r.created_by_teacher_id=$3 OR EXISTS (SELECT 1 FROM business.teacher_room_history h WHERE h.tenant_id=r.tenant_id AND (h.teacher_id=$3 OR h.teacher_id IN (SELECT id FROM managed_teachers)) AND h.room_id=r.id) OR EXISTS (SELECT 1 FROM business.courses hc WHERE hc.tenant_id=r.tenant_id AND (hc.teacher_id=$3 OR hc.teacher_id IN (SELECT id FROM managed_teachers)) AND (hc.legacy_room_id=r.id OR (NOT EXISTS (SELECT 1 FROM business.rooms duplicate WHERE duplicate.tenant_id=r.tenant_id AND duplicate.name=r.name AND duplicate.id<>r.id AND duplicate.legacy_deleted=false) AND ((hc.legacy_room_id=r.name AND NOT EXISTS (SELECT 1 FROM business.rooms exact_room WHERE exact_room.tenant_id=hc.tenant_id AND exact_room.id=hc.legacy_room_id)) OR EXISTS (SELECT 1 FROM business.schedules hs WHERE hs.tenant_id=hc.tenant_id AND hs.course_id=hc.id AND hs.room_display_snapshot=r.name))))))) OR EXISTS (SELECT 1 FROM scoped_courses c WHERE c.legacy_room_id=r.id))),'[]'::jsonb),",
    "'assetRecords','[]'::jsonb,",
    "'assetCategories','[]'::jsonb",
    ') AS projection',
  ].join(' ');
  function isScopedProjection(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
      && ['students', 'studentContacts', 'teachers', 'courses', 'schedules', 'institutions', 'schools', 'rooms', 'assetRecords', 'assetCategories'].every(key => Array.isArray(value[key]));
  }
  const desktopProjectionSql = [
    'SELECT jsonb_build_object(',
    "'students',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'name',s.name,'phone',s.phone_legacy,'school',s.school_legacy,'grade_year',s.grade_year,'grade_current',s.grade_current,'source_type',s.legacy_source_type,'is_institution_student',s.legacy_is_institution_student,'student_source',s.student_source_legacy,'institution_id',s.institution_id,'parent_name',s.parent_name_legacy,'parent_wechat',s.parent_wechat_legacy,'balance_hours',s.legacy_balance_hours,'balance_money',s.legacy_balance_money,'notes',s.notes,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at) ORDER BY s.id) FROM business.students s WHERE s.tenant_id=$1 AND s.legacy_deleted=false),'[]'::jsonb),",
    "'student_contacts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',d.contact_id,'student_id',d.student_id,'slot',d.contact_slot,'relationship',d.relationship,'phone',d.phone_value,'wechat',d.wechat_handle,'status',d.status,'created_at',d.created_at,'updated_at',d.updated_at) ORDER BY d.student_id,d.contact_slot) FROM business.student_contact_directory d JOIN business.students s ON s.id=d.student_id WHERE s.tenant_id=$1 AND s.legacy_deleted=false),'[]'::jsonb),",
    "'teachers',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'phone',t.phone_legacy,'subject',t.subject,'hourly_rate',t.hourly_rate,'notes',t.notes,'deleted',false,'created_at',t.created_at,'updated_at',t.updated_at) ORDER BY t.id) FROM business.teachers t WHERE t.tenant_id=$1 AND t.legacy_deleted=false),'[]'::jsonb),",
    "'courses',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'year',c.year,'semester',c.semester,'display_name',c.display_name,'type',c.course_type,'source_type',c.legacy_source_type,'institution_id',c.institution_id,'price_tuition',c.price_tuition,'price_teacher',c.price_teacher,'billing_unit',c.billing_unit,'teacher_fee_mode',c.teacher_fee_mode,'room_id',c.legacy_room_id,'room_name',c.room_name_snapshot,'teacher_id',c.teacher_id,'teacher_name',c.teacher_name_snapshot,'active',c.legacy_active,'default_duration_minutes',c.default_duration_minutes,'notes',c.notes,'deleted',false,'created_at',c.created_at,'updated_at',c.updated_at,'student_pricings',COALESCE((SELECT jsonb_agg(jsonb_build_object('student_id',p.student_id,'tuition',p.tuition,'teacher_fee',p.teacher_fee) ORDER BY p.student_id) FROM business.course_student_pricings p WHERE p.tenant_id=c.tenant_id AND p.course_id=c.id),'[]'::jsonb)) ORDER BY c.id) FROM business.courses c WHERE c.tenant_id=$1 AND c.legacy_deleted=false),'[]'::jsonb),",
    "'schedules',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'course_id',s.course_id,'start_time',s.start_at,'end_time',s.end_at,'recurring_rule',s.recurring_rule_json,'status',s.status,'room',s.room_display_snapshot,'service_type',s.service_type,'billing_unit',s.billing_unit,'teacher_fee_mode',s.teacher_fee_mode,'teacher_id',s.teacher_id,'teacher_name',s.teacher_name,'calculated_tuition',s.calculated_tuition,'calculated_teacher_fee',s.calculated_teacher_fee,'notes',s.notes,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at,'student_ids',COALESCE((SELECT jsonb_agg(o.student_id ORDER BY o.student_id) FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id),(SELECT jsonb_agg(p.student_id ORDER BY p.student_id) FROM business.course_student_pricings p WHERE p.tenant_id=s.tenant_id AND p.course_id=s.course_id),'[]'::jsonb),'student_pricings',COALESCE((SELECT jsonb_agg(jsonb_build_object('student_id',o.student_id,'tuition',o.tuition,'teacher_fee',o.teacher_fee,'status',o.attendance_status) ORDER BY o.student_id) FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id),(SELECT jsonb_agg(jsonb_build_object('student_id',p.student_id,'tuition',p.tuition,'teacher_fee',p.teacher_fee) ORDER BY p.student_id) FROM business.course_student_pricings p WHERE p.tenant_id=s.tenant_id AND p.course_id=s.course_id),'[]'::jsonb)) ORDER BY s.start_at,s.id) FROM business.schedules s WHERE s.tenant_id=$1 AND s.legacy_deleted=false),'[]'::jsonb),",
    "'institutions',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',i.id,'tenant_id',i.tenant_id,'name',i.name,'billing_student_id',(SELECT b.student_id FROM business.institution_billing_students b WHERE b.tenant_id=i.tenant_id AND b.institution_id=i.id),'contact_person',i.contact_person_legacy,'contact_phone',i.contact_phone_legacy,'revenue_share',i.revenue_share,'notes',i.notes,'deleted',false,'created_at',i.created_at,'updated_at',i.updated_at) ORDER BY i.id) FROM business.institutions i WHERE i.tenant_id=$1 AND i.legacy_deleted=false),'[]'::jsonb),",
    "'schools',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'tenant_id',s.tenant_id,'name',s.name,'count',s.legacy_count,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at) ORDER BY s.id) FROM business.schools s WHERE s.tenant_id=$1 AND s.legacy_deleted=false),'[]'::jsonb),",
    "'rooms',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'tenant_id',r.tenant_id,'name',r.name,'address',r.address_legacy,'count',r.legacy_count,'deleted',false,'created_at',r.created_at,'updated_at',r.updated_at) ORDER BY r.id) FROM business.rooms r WHERE r.tenant_id=$1 AND r.legacy_deleted=false),'[]'::jsonb),",
    "'grades',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',g.id,'student_id',g.student_id,'subject',g.subject,'score',g.score,'exam_date',g.exam_date,'notes',g.notes,'created_at',g.created_at,'updated_at',g.updated_at) ORDER BY g.exam_date DESC NULLS LAST,g.id) FROM business.grades g WHERE g.tenant_id=$1 AND g.deleted=false),'[]'::jsonb),",
    "'payments',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',p.id,'student_id',p.student_id,'amount',p.amount,'payment_type',p.payment_type,'payment_date',p.payment_date,'payment_method',p.payment_method,'notes',p.notes,'created_at',p.created_at,'updated_at',p.updated_at) ORDER BY p.payment_date DESC,p.id) FROM business.payments p WHERE p.tenant_id=$1 AND p.deleted=false),'[]'::jsonb),",
    "'consumptions',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'schedule_id',c.schedule_id,'student_id',c.student_id,'hours',c.hours,'amount',c.amount,'consumption_date',c.consumption_date,'notes',c.notes,'created_at',c.created_at,'updated_at',c.updated_at) ORDER BY c.consumption_date DESC,c.id) FROM business.consumptions c WHERE c.tenant_id=$1 AND c.deleted=false),'[]'::jsonb),",
    "'assetRecords',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',asset.id,'category_id',asset.category_id,'category_name',asset.category_name,'amount',asset.amount,'type',asset.record_type,'date',asset.record_date,'student_id',asset.student_id,'student_name',asset.student_name,'note',asset.note,'created_at',asset.created_at,'updated_at',asset.updated_at) ORDER BY asset.record_date DESC,asset.id) FROM (SELECT record_id AS id,category_id,category_name,amount,record_type,record_date,NULL::text AS student_id,NULL::text AS student_name,note,created_at,updated_at FROM business.personal_asset_records WHERE tenant_id=$1 AND account_id=$2 UNION ALL SELECT record_id,category_id,category_name,amount,record_type,record_date,student_id,student_name,note,created_at,updated_at FROM business.personal_asset_manual_records WHERE tenant_id=$1 AND account_id=$2 AND deleted=false) asset),'[]'::jsonb),",
    "'assetCategories',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',category.id,'name',category.name,'type',category.category_type,'color',category.color,'created_at',category.created_at,'updated_at',category.updated_at) ORDER BY category.category_type,category.name) FROM (SELECT category_id AS id,name,category_type,'#999'::text AS color,created_at,updated_at FROM business.personal_asset_categories WHERE tenant_id=$1 AND account_id=$2 UNION ALL SELECT category_id,name,category_type,COALESCE(color,'#999'),created_at,updated_at FROM business.personal_asset_manual_categories WHERE tenant_id=$1 AND account_id=$2 AND deleted=false) category),'[]'::jsonb),",
    "'taxonomy_systems',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',s.id,'subject',s.subject,'name',s.name,'sort_order',s.sort_order,'deleted',false,'created_at',s.created_at,'updated_at',s.updated_at) ORDER BY s.subject,s.sort_order,s.id) FROM business.question_taxonomy_systems s WHERE s.tenant_id=$1 AND s.deleted=false),'[]'::jsonb),",
    "'taxonomy_nodes',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',n.id,'system_id',n.system_id,'parent_id',n.parent_id,'name',n.name,'sort_order',n.sort_order,'deleted',false,'created_at',n.created_at,'updated_at',n.updated_at) ORDER BY n.system_id,n.sort_order,n.id) FROM business.question_taxonomy_nodes n WHERE n.tenant_id=$1 AND n.deleted=false),'[]'::jsonb)",
    ') AS projection',
  ].join(' ');
  function isDesktopProjection(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
      && ['students', 'student_contacts', 'teachers', 'courses', 'schedules', 'institutions', 'schools', 'rooms', 'grades', 'payments', 'consumptions', 'assetRecords', 'assetCategories', 'taxonomy_systems', 'taxonomy_nodes'].every(key => Array.isArray(value[key]));
  }
  function scopedDesktopProjection(value) {
    if (!isScopedProjection(value) || !Array.isArray(value.payments) || !Array.isArray(value.consumptions)) return null;
    return {
      students: value.students,
      student_contacts: value.studentContacts,
      teachers: value.teachers,
      courses: value.courses,
      schedules: value.schedules,
      institutions: value.institutions,
      schools: value.schools,
      rooms: value.rooms,
      grades: [],
      payments: value.payments,
      consumptions: value.consumptions,
      assetRecords: value.assetRecords,
      assetCategories: value.assetCategories,
      taxonomy_systems: value.taxonomy_systems || [],
      taxonomy_nodes: value.taxonomy_nodes || [],
    };
  }
  app.post('/api/desktop/password-verification', async (request, response) => {
    if (!desktopPasswordAuthentication) return desktopUnavailable(response);
    try {
      const result = await desktopPasswordAuthentication.verify(request.body);
      response.json({ ok: true, verificationToken: result.verificationToken, deviceChallenge: result.deviceChallenge });
    } catch (error) {
      identityFailure(response, error);
    }
  });
  app.post('/api/desktop/online-registration', async (request, response) => {
    if (!desktopRegistration) return desktopUnavailable(response);
    try {
      const result = await desktopRegistration.register(request.body);
      response.json({ ok: true, receiptId: result.receiptId, sessionId: result.sessionId, replayed: result.replayed, sessionToken: result.sessionToken, offlineLease: result.offlineLease });
    } catch (error) {
      identityFailure(response, error);
    }
  });
  app.post('/api/desktop/teacher-self-registration', async (request, response) => {
    if (!desktopTeacherSelfRegistration) return desktopUnavailable(response);
    const body = exactBody(request.body, ['verificationToken', 'name', 'subject']);
    if (!body) return response.status(400).json({ ok: false, code: 'CLOUD_DESKTOP_TEACHER_REGISTRATION_INVALID' });
    try {
      const result = await desktopTeacherSelfRegistration.register(body);
      response.status(201).json({ ok: true, ...result });
    } catch (error) {
      if (error && error.code === 'CLOUD_DESKTOP_TEACHER_REGISTRATION_INVALID') return response.status(400).json({ ok: false, code: error.code });
      response.status(403).json({ ok: false, code: 'CLOUD_DESKTOP_TEACHER_REGISTRATION_REJECTED' });
    }
  });
  app.post('/api/desktop/verified-access', async (request, response) => {
    if (!desktopVerifiedAccess) return desktopUnavailable(response);
    const body = exactBody(request.body, ['verificationToken']);
    if (!body) return response.status(400).json({ ok: false, code: 'CLOUD_DESKTOP_VERIFIED_ACCESS_INVALID' });
    try {
      const result = await desktopVerifiedAccess.read(body);
      response.json({ ok: true, ...result });
    } catch (error) {
      if (error && error.code === 'CLOUD_DESKTOP_VERIFIED_ACCESS_INVALID') return response.status(400).json({ ok: false, code: error.code });
      response.status(403).json({ ok: false, code: 'CLOUD_DESKTOP_VERIFIED_ACCESS_REJECTED' });
    }
  });
  app.get('/api/desktop/question-bank/questions', async (request, response) => {
    if (!questionAuthority || businessTenantId === null) return businessUnavailable(response);
    if (Object.keys(request.query).some(key => !['limit', 'afterId'].includes(key))) return businessInputInvalid(response);
    const limit = request.query.limit === undefined ? 200 : Number(request.query.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) return businessInputInvalid(response);
    const afterId = request.query.afterId;
    if (afterId !== undefined && (typeof afterId !== 'string' || !afterId.trim() || afterId.length > 128)) return businessInputInvalid(response);
    try {
      const actor = await desktopQuestionContext(request);
      const page = await questionAuthority.list({ tenantId: businessTenantId, actor, limit, ...(afterId === undefined ? {} : { afterId }) });
      response.json({ ok: true, questions: page.questions, nextCursor: page.nextCursor });
    } catch (error) {
      if (error && (error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || error.code === 'CLOUD_QUESTION_ACCESS_DENIED')) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error && error.code === 'CLOUD_QUESTION_INPUT_INVALID') return businessInputInvalid(response);
      businessUnavailable(response);
    }
  });
  app.post('/api/desktop/question-bank/commands', async (request, response) => {
    if (!questionAuthority || typeof questionAuthority.submitDesktopDraft !== 'function' || businessTenantId === null) return businessUnavailable(response);
    const command = exactBody(request.body, ['commandId', 'payloadHash', 'type', 'payload']);
    if (!command) return businessInputInvalid(response);
    try {
      const actor = await desktopQuestionContext(request);
      const receipt = await questionAuthority.submitDesktopDraft({ tenantId: businessTenantId, actor, command });
      response.json({ ok: true, receipt });
    } catch (error) {
      if (error && (error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || error.code === 'CLOUD_QUESTION_ACCESS_DENIED')) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error && (error.code === 'CLOUD_QUESTION_INPUT_INVALID' || error.code === 'CLOUD_QUESTION_COMMAND_UNSUPPORTED')) return businessInputInvalid(response);
      businessUnavailable(response);
    }
  });
  app.post('/api/desktop/paper-export-tasks', async (request, response) => {
    if (!paperExportTasks || businessTenantId === null) return businessUnavailable(response);
    const body = exactBody(request.body, ['taskType', 'request']);
    const idempotencyKey = String(request.get('x-idempotency-key') || '');
    if (!body || !idempotencyKey || idempotencyKey.length > 256) return businessInputInvalid(response);
    try {
      const currentActor = await desktopQuestionContext(request);
      const task = await paperExportTasks.create({
        tenantId: businessTenantId, actor: currentActor, idempotencyKey, taskType: body.taskType, request: body.request,
      });
      response.status(task.replayed ? 200 : 202).json({ ok: true, task });
    } catch (error) {
      if (error && ['CLOUD_BUSINESS_ACCESS_DENIED', 'CLOUD_PAPER_EXPORT_ACCESS_DENIED'].includes(error.code)) return response.status(403).json({ ok: false, code: error.code });
      if (error && ['CLOUD_PAPER_EXPORT_INPUT_INVALID', 'CLOUD_PAPER_EXPORT_SELECTION_INVALID', 'CLOUD_PAPER_EXPORT_CONFLICT'].includes(error.code)) {
        return response.status(400).json({ ok: false, code: error.code });
      }
      businessUnavailable(response);
    }
  });
  app.get('/api/desktop/paper-export-tasks/:taskId', async (request, response) => {
    if (!paperExportTasks || businessTenantId === null) return businessUnavailable(response);
    try {
      const task = await paperExportTasks.read({ tenantId: businessTenantId, actor: await desktopQuestionContext(request), taskId: request.params.taskId });
      response.json({ ok: true, task });
    } catch (error) {
      if (error && ['CLOUD_BUSINESS_ACCESS_DENIED', 'CLOUD_PAPER_EXPORT_ACCESS_DENIED'].includes(error.code)) return response.status(403).json({ ok: false, code: error.code });
      if (error && error.code === 'CLOUD_PAPER_EXPORT_NOT_FOUND') return response.status(404).json({ ok: false, code: error.code });
      businessUnavailable(response);
    }
  });
  app.post('/api/desktop/paper-export-tasks/:taskId/cancel', async (request, response) => {
    if (!paperExportTasks || businessTenantId === null || !exactBody(request.body, [])) return businessUnavailable(response);
    try {
      const task = await paperExportTasks.cancel({ tenantId: businessTenantId, actor: await desktopQuestionContext(request), taskId: request.params.taskId });
      response.json({ ok: true, task });
    } catch (error) {
      if (error && ['CLOUD_BUSINESS_ACCESS_DENIED', 'CLOUD_PAPER_EXPORT_ACCESS_DENIED'].includes(error.code)) return response.status(403).json({ ok: false, code: error.code });
      if (error && error.code === 'CLOUD_PAPER_EXPORT_NOT_CANCELLABLE') return response.status(409).json({ ok: false, code: error.code });
      businessUnavailable(response);
    }
  });
  app.get('/api/desktop/question-imports/relay-key', async (request, response) => {
    if (!questionImportTasks || !storageAgentKeyFingerprint || !storageAgentPublicKey || businessTenantId === null) return businessUnavailable(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      response.json({ ok: true, intakeProcessing: 'desktop-v1', agentPublicKey: storageAgentPublicKey, agentKeyFingerprint: storageAgentKeyFingerprint });
    } catch (error) {
      questionImportFailure(response, error);
    }
  });
  app.post('/api/desktop/question-imports', async (request, response) => {
    if (!questionImportTasks || !storageAgentKeyFingerprint || businessTenantId === null) return businessUnavailable(response);
    const body = exactBody(request.body, ['sourceType', 'sourceFileName', 'sourceMimeType', 'sourceSha256', 'sourceBytes', 'metadata', 'storage', 'relay']);
    const relay = body ? exactBody(body.relay, ['agentKeyFingerprint', 'envelope', 'ciphertextBase64', 'expiresAt']) : null;
    const ciphertext = relay ? encryptedCiphertext(relay.ciphertextBase64) : null;
    const idempotencyKey = String(request.get('x-idempotency-key') || '');
    if (!body || !relay || !ciphertext || relay.agentKeyFingerprint !== storageAgentKeyFingerprint || !idempotencyKey || idempotencyKey.length > 256) return businessInputInvalid(response);
    try {
      const actor = await desktopQuestionContext(request);
      const task = await questionImportTasks.create({
        tenantId: businessTenantId, actor, idempotencyKey,
        request: {
          ...body,
          relay: {
            agentKeyFingerprint: relay.agentKeyFingerprint,
            envelope: relay.envelope,
            ciphertext,
            expiresAt: relay.expiresAt,
          },
        },
      });
      response.status(task.replayed ? 200 : 202).json({ ok: true, task });
    } catch (error) {
      questionImportFailure(response, error);
    }
  });
  app.post('/api/desktop/question-imports/parsed', async (request, response) => {
    if (!questionImportTasks || typeof questionImportTasks.createParsed !== 'function' || !storageAgentKeyFingerprint || businessTenantId === null) return businessUnavailable(response);
    const body = exactBody(request.body, ['sourceType', 'sourceFileName', 'sourceMimeType', 'sourceSha256', 'sourceBytes', 'metadata', 'storage', 'relay', 'parsed']);
    const relay = body ? exactBody(body.relay, ['agentKeyFingerprint', 'envelope', 'ciphertextBase64', 'expiresAt']) : null;
    const ciphertext = relay ? encryptedCiphertext(relay.ciphertextBase64) : null;
    const idempotencyKey = String(request.get('x-idempotency-key') || '');
    if (!body || !relay || !ciphertext || relay.agentKeyFingerprint !== storageAgentKeyFingerprint || !idempotencyKey || idempotencyKey.length > 256) return businessInputInvalid(response);
    try {
      const task = await questionImportTasks.createParsed({ tenantId: businessTenantId, actor: await desktopQuestionContext(request), idempotencyKey,
        request: { ...body, relay: { agentKeyFingerprint: relay.agentKeyFingerprint, envelope: relay.envelope, ciphertext, expiresAt: relay.expiresAt } } });
      response.status(task.replayed ? 200 : 202).json({ ok: true, task });
    } catch (error) { questionImportFailure(response, error); }
  });
  app.post('/api/desktop/question-imports/:taskId/media/:mediaId/relay', async (request, response) => {
    if (!questionImportTasks || typeof questionImportTasks.stageMediaRelay !== 'function' || !storageAgentKeyFingerprint || businessTenantId === null) return businessUnavailable(response);
    const body = exactBody(request.body, ['agentKeyFingerprint', 'envelope', 'ciphertextBase64', 'expiresAt']);
    const ciphertext = body ? encryptedCiphertext(body.ciphertextBase64) : null;
    if (!body || !ciphertext || body.agentKeyFingerprint !== storageAgentKeyFingerprint) return businessInputInvalid(response);
    try {
      const relay = await questionImportTasks.stageMediaRelay({ tenantId: businessTenantId, actor: await desktopQuestionContext(request),
        taskId: String(request.params.taskId || ''), mediaId: String(request.params.mediaId || ''),
        relay: { agentKeyFingerprint: body.agentKeyFingerprint, envelope: body.envelope, ciphertext, expiresAt: body.expiresAt } });
      response.status(relay.replayed ? 200 : 202).json({ ok: true, relay });
    } catch (error) { questionImportFailure(response, error); }
  });
  app.get('/api/desktop/question-imports', async (request, response) => {
    if (!questionImportTasks || businessTenantId === null) return businessUnavailable(response);
    try {
      const limit = request.query.limit === undefined ? 50 : Number(request.query.limit);
      const tasks = await questionImportTasks.list({ tenantId: businessTenantId, actor: await desktopQuestionContext(request), limit });
      response.json({ ok: true, tasks });
    } catch (error) { questionImportFailure(response, error); }
  });
  app.get('/api/desktop/question-imports/:taskId', async (request, response) => {
    if (!questionImportTasks || businessTenantId === null) return businessUnavailable(response);
    try {
      const task = await questionImportTasks.read({ tenantId: businessTenantId, actor: await desktopQuestionContext(request), taskId: String(request.params.taskId || '') });
      response.json({ ok: true, task });
    } catch (error) {
      questionImportFailure(response, error);
    }
  });
  app.post('/api/desktop/question-imports/:taskId/prepare-drafts', async (request, response) => {
    if (!questionImportTasks || businessTenantId === null || !exactBody(request.body, [])) return businessUnavailable(response);
    try {
      const task = await questionImportTasks.prepareDrafts({ tenantId: businessTenantId, actor: await desktopQuestionContext(request), taskId: String(request.params.taskId || '') });
      response.json({ ok: true, task });
    } catch (error) {
      questionImportFailure(response, error);
    }
  });
  app.post('/api/storage-agent/question-imports/:taskId/candidates', async (request, response) => {
    if (!questionImportTasks || !storageAgent || typeof storageAgent.authorize !== 'function' || businessTenantId === null) return businessUnavailable(response);
    const body = exactBody(request.body, ['agentId', 'leaseToken', 'observedSha256', 'observedBytes', 'parserSha256', 'candidates'])
      || exactBody(request.body, ['agentId', 'leaseToken', 'observedSha256', 'observedBytes', 'candidates']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const agent = await storageAgent.authorize({ agentId: body.agentId, token });
      const task = await questionImportTasks.completeSourceAndStoreCandidates({
        taskId: String(request.params.taskId || ''), agentId: agent.agentId, leaseToken: body.leaseToken,
        observedSha256: body.observedSha256, observedBytes: body.observedBytes,
        ...(typeof body.parserSha256 === 'string' ? { parserSha256: body.parserSha256 } : {}), candidates: body.candidates,
      });
      response.json({ ok: true, task });
    } catch (error) {
      if (error && error.code === 'STORAGE_AGENT_REJECTED') return storageAgentFailure(response, error);
      questionImportFailure(response, error);
    }
  });
  app.get('/api/desktop/question-bank/assets/relay-key', async (request, response) => {
    if (!encryptedStorageRelay || !storageAgentKeyFingerprint || !storageAgentPublicKey || businessTenantId === null) return businessUnavailable(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      response.json({ ok: true, agentPublicKey: storageAgentPublicKey, agentKeyFingerprint: storageAgentKeyFingerprint });
    } catch (error) {
      if (error && (error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || error.code === 'CLOUD_QUESTION_ACCESS_DENIED')) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.post('/api/desktop/question-bank/assets/relay', async (request, response) => {
    if (!encryptedStorageRelay || !storageAgentKeyFingerprint || businessTenantId === null) return businessUnavailable(response);
    const body = exactBody(request.body, [
      'questionId', 'assetId', 'taskId', 'objectId', 'objectVersion', 'assetType', 'fileName', 'mimeType',
      'agentKeyFingerprint', 'envelope', 'ciphertextBase64', 'expiresAt',
    ]);
    const ciphertext = body ? encryptedCiphertext(body.ciphertextBase64) : null;
    if (!body || !ciphertext || body.agentKeyFingerprint !== storageAgentKeyFingerprint) return businessInputInvalid(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      const relay = await encryptedStorageRelay.create({
        tenantId: businessTenantId, actorAccountId: actor.accountId, questionId: body.questionId,
        assetId: body.assetId, taskId: body.taskId, objectId: body.objectId, objectVersion: body.objectVersion,
        assetType: body.assetType, fileName: body.fileName, mimeType: body.mimeType,
        agentKeyFingerprint: body.agentKeyFingerprint, envelope: body.envelope, ciphertext, expiresAt: body.expiresAt,
      });
      response.json({ ok: true, relay });
    } catch (error) {
      if (error && (error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || error.code === 'CLOUD_QUESTION_ACCESS_DENIED')) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error && (error.code === 'ENCRYPTED_RELAY_INPUT_INVALID' || error.code === 'CLOUD_QUESTION_INPUT_INVALID')) return businessInputInvalid(response);
      businessUnavailable(response);
    }
  });
  app.get('/api/desktop/question-bank/assets/relay/:taskId', async (request, response) => {
    if (!encryptedStorageRelay || businessTenantId === null) return businessUnavailable(response);
    const taskId = String(request.params.taskId || '').trim();
    if (!/^task_[A-Za-z0-9_-]{8,128}$/.test(taskId)) return businessInputInvalid(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      const result = await query(
        `SELECT task.task_id AS "taskId",asset.id AS "assetId",task.state AS "taskState",asset.state AS "assetState",receipt.verified_at AS "verifiedAt"
           FROM business.storage_object_tasks task
           JOIN business.question_assets asset ON asset.storage_object_id=task.object_id AND asset.storage_object_version=task.object_version
           LEFT JOIN business.storage_task_receipts receipt ON receipt.task_id=task.task_id
          WHERE asset.tenant_id=$1 AND task.task_id=$2 AND asset.deleted=false`,
        [businessTenantId, taskId],
      );
      const row = result?.rows?.[0];
      if (!row || result.rows.length !== 1 || row.taskId !== taskId || typeof row.assetId !== 'string') return response.status(404).json({ ok: false, code: 'CLOUD_QUESTION_ASSET_RELAY_NOT_FOUND' });
      const verified = row.taskState === 'verified' && row.assetState === 'verified' && row.verifiedAt instanceof Date;
      const state = verified ? 'verified' : ['queued', 'leased', 'failed_retryable', 'quarantined'].includes(row.taskState) ? row.taskState : null;
      if (!state) return businessUnavailable(response);
      response.json({ ok: true, relay: { taskId, assetId: row.assetId, state, verifiedAt: verified ? row.verifiedAt.toISOString() : null } });
    } catch (error) {
      if (error && (error.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || error.code === 'CLOUD_QUESTION_ACCESS_DENIED')) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.post('/api/desktop/question-bank/assets/:assetKey/delivery', async (request, response) => {
    if (!questionAssetDeliveries || businessTenantId === null || !exactBody(request.body, [])) return businessUnavailable(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      const delivery = await questionAssetDeliveries.request({ tenantId: businessTenantId, accountId: actor.accountId, assetKey: String(request.params.assetKey || '') }, { includeDrafts: true });
      response.status(delivery.status === 'ready' ? 200 : 202).json({ ok: true, delivery });
    } catch (error) {
      if (error && ['CLOUD_BUSINESS_ACCESS_DENIED', 'QUESTION_ASSET_DELIVERY_NOT_FOUND'].includes(error.code)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error && error.code === 'QUESTION_ASSET_DELIVERY_INPUT_INVALID') return businessInputInvalid(response);
      businessUnavailable(response);
    }
  });
  app.get('/api/desktop/question-bank/asset-deliveries/:deliveryId', async (request, response) => {
    if (!questionAssetDeliveries || businessTenantId === null) return businessUnavailable(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      const delivery = await questionAssetDeliveries.status({ tenantId: businessTenantId, accountId: actor.accountId, deliveryId: String(request.params.deliveryId || '') });
      response.json({ ok: true, delivery });
    } catch (error) {
      if (error && ['CLOUD_BUSINESS_ACCESS_DENIED', 'QUESTION_ASSET_DELIVERY_NOT_FOUND'].includes(error.code)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error && error.code === 'QUESTION_ASSET_DELIVERY_INPUT_INVALID') return businessInputInvalid(response);
      businessUnavailable(response);
    }
  });
  app.get('/api/desktop/question-bank/asset-deliveries/:deliveryId/download', async (request, response) => {
    if (!questionAssetDeliveries || businessTenantId === null) return businessUnavailable(response);
    try {
      const actor = await desktopQuestionContext(request);
      if (!Array.isArray(actor.roles) || !actor.roles.some(role => ['super_admin', 'teacher'].includes(role))) throw businessAccessDenied();
      const asset = await questionAssetDeliveries.download({ tenantId: businessTenantId, accountId: actor.accountId, deliveryId: String(request.params.deliveryId || '') });
      response.set('Cache-Control', 'no-store');
      response.set('Content-Type', asset.mimeType);
      response.set('Content-Length', String(asset.bytes.length));
      response.send(asset.bytes);
    } catch (error) {
      if (error && ['CLOUD_BUSINESS_ACCESS_DENIED', 'QUESTION_ASSET_DELIVERY_NOT_READY'].includes(error.code)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error && error.code === 'QUESTION_ASSET_DELIVERY_INPUT_INVALID') return businessInputInvalid(response);
      businessUnavailable(response);
    }
  });
  app.get('/api/desktop/session-context', async (request, response) => {
    if (!desktopRegistration || typeof desktopRegistration.sessionContext !== 'function') return desktopUnavailable(response);
    const token = sessionToken(request);
    if (!token) return response.status(403).json({ ok: false, code: 'CLOUD_ONLINE_IDENTITY_REJECTED' });
    try {
      const context = await desktopRegistration.sessionContext({ sessionToken: token });
      response.json({ ok: true, ...context });
    } catch (error) {
      identityFailure(response, error);
    }
  });
  app.post('/api/desktop-identity/session/challenges/start', async (request, response) => {
    if (!desktopCloudIdentity) return desktopUnavailable(response);
    const body = exactBody(request.body, ['authorizationId', 'deviceId']);
    if (!body) return response.status(400).json({ success: false, code: 'DESKTOP_SESSION_CHALLENGE_INPUT_INVALID' });
    try {
      const challenge = await desktopCloudIdentity.startChallenge(body);
      response.json({ success: true, data: { challenge } });
    } catch (error) {
      desktopCloudIdentityFailure(response, error);
    }
  });
  app.post('/api/desktop-identity/session/challenges/:challengeId/exchange', async (request, response) => {
    if (!desktopCloudIdentity) return desktopUnavailable(response);
    const body = exactBody(request.body, ['signature', 'expectedRowVersion'], ['offlineLeaseVersion']);
    if (!body) return response.status(400).json({ success: false, code: 'DESKTOP_SESSION_CHALLENGE_INPUT_INVALID' });
    try {
      const issued = await desktopCloudIdentity.exchangeChallenge({ challengeId: request.params.challengeId, ...body });
      response.json({ success: true, data: issued });
    } catch (error) {
      desktopCloudIdentityFailure(response, error);
    }
  });
  app.post('/api/desktop-identity/session/role', async (request, response) => {
    if (!desktopCloudIdentity) return desktopUnavailable(response);
    const token = sessionToken(request);
    if (!token) return response.status(401).json({ success: false, code: 'DESKTOP_SESSION_REQUIRED' });
    const body = exactBody(request.body, ['activeRole'], ['offlineLeaseVersion'])
      || exactBody(request.body, ['activeRole', 'elevationIssuedAt', 'elevationSignature'], ['offlineLeaseVersion']);
    if (!body) return response.status(400).json({ success: false, code: 'DESKTOP_ROLE_SWITCH_INPUT_INVALID' });
    try {
      const issued = await desktopCloudIdentity.switchRole({ sessionToken: token, ...body });
      response.json({ success: true, data: issued });
    } catch (error) {
      desktopCloudIdentityFailure(response, error);
    }
  });
  app.get('/api/desktop-identity/profile', async (request, response) => {
    if (!desktopAccountProfile) return desktopUnavailable(response);
    const token = sessionToken(request);
    if (!token) return response.status(401).json({ success: false, code: 'DESKTOP_SESSION_REQUIRED' });
    if (Object.keys(request.query).length !== 0 || (request.body && Object.keys(request.body).length !== 0)) {
      return response.status(400).json({ success: false, code: 'DESKTOP_IDENTITY_INPUT_FORBIDDEN' });
    }
    try {
      const profile = await desktopAccountProfile.read({ sessionToken: token });
      response.set('Cache-Control', 'no-store');
      response.json({ success: true, data: profile });
    } catch (error) {
      if (['CLOUD_ONLINE_IDENTITY_REJECTED', 'CLOUD_ONLINE_IDENTITY_INVALID', 'CLOUD_DESKTOP_TEACHER_REGISTRATION_REQUIRED'].includes(error?.code)) {
        return response.status(401).json({ success: false, code: 'DESKTOP_SESSION_REQUIRED' });
      }
      desktopCloudIdentityFailure(response, error);
    }
  });
  app.get('/api/desktop-identity/devices', async (request, response) => {
    if (!desktopCloudIdentity) return desktopUnavailable(response);
    const token = sessionToken(request);
    if (!token) return response.status(401).json({ success: false, code: 'DESKTOP_SESSION_REQUIRED' });
    try {
      const items = await desktopCloudIdentity.listDevices({ sessionToken: token });
      response.json({ success: true, data: { items } });
    } catch (error) {
      desktopCloudIdentityFailure(response, error);
    }
  });
  app.post('/api/desktop-identity/devices/:deviceId/revoke', async (request, response) => {
    if (!desktopCloudIdentity) return desktopUnavailable(response);
    const token = sessionToken(request);
    if (!token) return response.status(401).json({ success: false, code: 'DESKTOP_SESSION_REQUIRED' });
    const body = exactBody(request.body, ['expectedRowVersion', 'reason']);
    if (!body) return response.status(400).json({ success: false, code: 'DESKTOP_DEVICE_REVOCATION_INPUT_INVALID' });
    try {
      const authorization = await desktopCloudIdentity.revokeDevice({ sessionToken: token, deviceId: request.params.deviceId, ...body });
      response.json({ success: true, data: { authorization } });
    } catch (error) {
      desktopCloudIdentityFailure(response, error);
    }
  });
  app.get('/api/business/schedules', async (request, response) => {
    if (!desktopRegistration || !businessTenantId) return businessUnavailable(response);
    try {
      const context = await desktopQuestionContext(request);
      const scope = scheduleScope(context);
      const result = await query(
        `WITH ${managedTeacherScopeSql} SELECT s.id AS "id", s.course_id AS "courseId", c.display_name AS "courseName", s.start_at AS "startAt", s.end_at AS "endAt", s.updated_at AS "updatedAt", s.status AS "status", s.room_display_snapshot AS "roomDisplay",
           CASE WHEN $2='super_admin' THEN s.calculated_tuition WHEN $2='student' THEN ${STUDENT_SCHEDULE_TUITION_SQL} ELSE NULL END AS "tuition",
           CASE WHEN $2 IN ('super_admin','teacher') THEN s.calculated_teacher_fee ELSE NULL END AS "teacherFee"
         FROM business.schedules s
         JOIN business.courses c ON c.tenant_id=s.tenant_id AND c.id=s.course_id
         WHERE s.tenant_id=$1 AND s.legacy_deleted=false
           AND ($2='super_admin'
             OR ($2='teacher' AND (c.teacher_id=$3 OR c.teacher_id IN (SELECT id FROM managed_teachers)))
             OR ($2='student' AND (
               EXISTS (SELECT 1 FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id AND o.student_id=$3)
               OR (NOT EXISTS (SELECT 1 FROM business.schedule_student_overrides o WHERE o.tenant_id=s.tenant_id AND o.schedule_id=s.id)
                   AND EXISTS (SELECT 1 FROM business.course_student_pricings p WHERE p.tenant_id=s.tenant_id AND p.course_id=s.course_id AND p.student_id=$3))
             )))
         ORDER BY s.start_at ASC, s.id ASC`,
        [businessTenantId, scope.role, scope.profileId],
      );
      response.json({ ok: true, schedules: result.rows });
    } catch (error) {
      if (error && error.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
     businessUnavailable(response);
   }
 });
  app.get('/api/business/desktop-projection', async (request, response) => {
    if (!desktopRegistration || !businessTenantId) return businessUnavailable(response);
    const module = request.query.module;
    if (module !== undefined && (typeof module !== 'string' || !Object.hasOwn(MODULE_COLLECTIONS, module))) return businessInputInvalid(response);
    try {
      const context = await desktopQuestionContext(request);
      let result;
      let projection;
      if (Array.isArray(context.roles) && context.roles.includes('super_admin')) {
        const sql = withScheduleCourseContextSql(module ? scopeProjectionSql(desktopProjectionSql, module) : desktopProjectionSql);
        result = await query(sql, module ? [businessTenantId] : [businessTenantId, context.accountId]);
        projection = applyScheduleCourseContext(result?.rows?.[0]?.projection);
      } else {
        const scope = desktopTeacherProjectionScope(context);
        if (scope.role !== 'teacher') throw businessAccessDenied();
        const sql = module ? scopeProjectionSql(scopedProjectionSql, module) : withDesktopStudentLedgerProjection(scopedProjectionSql);
        result = await query(withScheduleCourseContextSql(sql), [businessTenantId, scope.role, scope.profileId, scope.accountId]);
        const raw = applyScheduleCourseContext(result?.rows?.[0]?.projection);
        projection = scopedDesktopProjection(module && raw ? { ...raw, payments: [], consumptions: [] } : raw);
      }
      if (!isDesktopProjection(projection)) return businessUnavailable(response);
      response.json({ ok: true, projection, ...(module ? { module, collections: MODULE_COLLECTIONS[module] } : {}) });
    } catch (error) {
      if (error && error.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  const supplementalRoutes = [
    { resource: 'payments', service: 'payments', kind: 'payment', idKey: 'paymentId', responseKey: 'payment', allowUpdate: true, accountScoped: false },
    { resource: 'consumptions', service: 'consumptions', kind: 'consumption', idKey: 'consumptionId', responseKey: 'consumption', allowUpdate: true, accountScoped: false },
    { resource: 'grades', service: 'grades', kind: 'grade', idKey: 'gradeId', responseKey: 'grade', allowUpdate: true, accountScoped: false },
    { resource: 'personal-asset-categories', service: 'assetCategories', kind: 'assetCategory', idKey: 'categoryId', responseKey: 'category', allowUpdate: true, accountScoped: true },
    { resource: 'personal-asset-records', service: 'assetRecords', kind: 'assetRecord', idKey: 'recordId', responseKey: 'record', allowUpdate: true, accountScoped: true },
  ];
  for (const config of supplementalRoutes) {
    const conflictCode = `CLOUD_BUSINESS_${config.kind.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}_CONFLICT`;
    const relationCode = `CLOUD_BUSINESS_${config.kind.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}_RELATION_INVALID`;
    app.post(`/api/business/${config.resource}`, async (request, response) => {
      if (!businessTenantId || !businessSupplementalLifecycleMutations) return businessUnavailable(response);
      const id = boundedText(request.body?.[config.idKey], 128);
      const data = supplementalRecord(config.kind, request.body?.data, false);
      if (!id || !data || !exactBody(request.body, [config.idKey, 'data'])) return businessInputInvalid(response);
      try {
        const context = await desktopBusinessContext(request);
        if (!context?.roles?.includes('super_admin')) throw businessAccessDenied();
        const record = await businessSupplementalLifecycleMutations[config.service].create({ tenantId: businessTenantId, ...(config.accountScoped ? { accountId: context.accountId } : {}), [config.idKey]: id, ...data });
        if (!record) return response.status(400).json({ ok: false, code: relationCode });
        response.status(201).json({ ok: true, [config.responseKey]: record });
      } catch (error) {
        if (error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
        if (error?.code === '23505') return response.status(409).json({ ok: false, code: conflictCode });
        if (['23503', '23514', '22003', '22007'].includes(error?.code)) return response.status(400).json({ ok: false, code: relationCode });
        businessUnavailable(response);
      }
    });
    if (config.allowUpdate) app.put(`/api/business/${config.resource}/:${config.idKey}`, async (request, response) => {
      if (!businessTenantId || !businessSupplementalLifecycleMutations) return businessUnavailable(response);
      const id = boundedText(request.params[config.idKey], 128);
      const data = supplementalRecord(config.kind, request.body, true);
      if (!id || !data) return businessInputInvalid(response);
      try {
        const context = await desktopBusinessContext(request);
        if (!context?.roles?.includes('super_admin')) throw businessAccessDenied();
        const record = await businessSupplementalLifecycleMutations[config.service].update({ tenantId: businessTenantId, ...(config.accountScoped ? { accountId: context.accountId } : {}), [config.idKey]: id, ...data });
        if (!record) return response.status(409).json({ ok: false, code: conflictCode });
        response.json({ ok: true, [config.responseKey]: record });
      } catch (error) {
        if (error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
        if (['23503', '23514', '22003', '22007'].includes(error?.code)) return response.status(400).json({ ok: false, code: relationCode });
        businessUnavailable(response);
      }
    });
    app.delete(`/api/business/${config.resource}/:${config.idKey}`, async (request, response) => {
      if (!businessTenantId || !businessSupplementalLifecycleMutations) return businessUnavailable(response);
      const id = boundedText(request.params[config.idKey], 128); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
      if (!id || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
      try {
        const context = await desktopBusinessContext(request);
        if (!context?.roles?.includes('super_admin')) throw businessAccessDenied();
        const record = await businessSupplementalLifecycleMutations[config.service].remove({ tenantId: businessTenantId, ...(config.accountScoped ? { accountId: context.accountId } : {}), [config.idKey]: id, expectedUpdatedAt });
        if (!record) return response.status(409).json({ ok: false, code: conflictCode });
        response.json({ ok: true, [config.responseKey]: record });
      } catch (error) {
        if (error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
        businessUnavailable(response);
      }
    });
  }
  app.post('/api/business/schedules', async (request, response) => {
    if (!businessTenantId || !businessScheduleLifecycleMutations) return businessUnavailable(response);
    const scheduleId = String(request.body?.scheduleId || '').trim();
    const data = scheduleRecord(request.body?.data);
    if (!scheduleId || !data || !exactBody(request.body, ['scheduleId', 'data'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const schedule = await businessScheduleLifecycleMutations.create({ tenantId: businessTenantId, scheduleId, ...data, actorScope: scheduleWriteScope(context) });
      if (!schedule) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      response.status(201).json({ ok: true, schedule });
    } catch (error) {
      if (error?.code === '23503' || error?.code === '22023') return response.status(400).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_RELATION_INVALID' });
      if (error?.code === '23505' || error?.code === '23P01') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      if (scheduleWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/schedules/:scheduleId', async (request, response) => {
    if (!businessTenantId || !businessScheduleUpdate) return businessUnavailable(response);
    const scheduleId = String(request.params.scheduleId || '').trim();
    const hasPricings = Boolean(request.body && Object.prototype.hasOwnProperty.call(request.body, 'pricings'));
    const lifecycleKeys = ['courseId', 'recurringRule', 'serviceType'];
    const lifecycleKeyCount = lifecycleKeys.filter(key => request.body && Object.prototype.hasOwnProperty.call(request.body, key)).length;
    const hasLifecycle = lifecycleKeyCount === lifecycleKeys.length;
    const hasRestore = Boolean(request.body && Object.prototype.hasOwnProperty.call(request.body, 'restoreDeleted'));
    if (hasRestore && (request.body.restoreDeleted !== true || !hasLifecycle || !hasPricings)) return businessInputInvalid(response);
    const baseKeys = ['expectedUpdatedAt', 'startAt', 'endAt', 'status', 'roomDisplay', 'tuition', 'teacherFee', 'notes'];
    const financialSnapshot = scheduleSnapshot(request.body);
    if (financialSnapshot === undefined) return businessInputInvalid(response);
    const update = lifecycleKeyCount !== 0 && !hasLifecycle ? null : exactBody(request.body, [
      ...baseKeys,
      ...(hasRestore ? ['restoreDeleted'] : []),
      ...(financialSnapshot ? scheduleSnapshotKeys : []),
      ...(hasLifecycle ? lifecycleKeys : []),
      ...(hasPricings ? ['pricings'] : []),
    ]);
    if (!scheduleId || !update) return businessInputInvalid(response);
    const expectedUpdatedAt = versionInstant(update.expectedUpdatedAt);
    const courseId = hasLifecycle ? boundedText(update.courseId, 256) : null;
    const startAt = instant(update.startAt);
    const endAt = instant(update.endAt);
    const recurringRule = hasLifecycle ? optionalText(update.recurringRule) : null;
    const roomDisplay = optionalText(update.roomDisplay);
    const serviceType = hasLifecycle ? update.serviceType : null;
    const notes = optionalText(update.notes);
    const tuition = nonNegativeNumber(update.tuition);
    const teacherFee = nonNegativeNumber(update.teacherFee);
    const pricings = hasPricings ? schedulePricings(update.pricings) : null;
    if (!expectedUpdatedAt || (hasLifecycle && (!courseId || recurringRule === undefined
      || !(serviceType === null || [1, 2].includes(serviceType))))
      || !startAt || !endAt || new Date(endAt).getTime() <= new Date(startAt).getTime()
      || !Number.isInteger(update.status) || ![1, 2, 3, 4].includes(update.status)
      || roomDisplay === undefined || notes === undefined || tuition === null || teacherFee === null
      || (hasPricings && pricings === null)) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const result = await businessScheduleUpdate({
        ...(hasRestore ? { restoreDeleted: true } : {}),
        ...(financialSnapshot ? { financialSnapshot } : {}),
        actorScope: scheduleWriteScope(context),
        tenantId: businessTenantId,
        scheduleId,
        expectedUpdatedAt,
        courseId,
        startAt,
        endAt,
        recurringRule,
        status: update.status,
        roomDisplay,
        serviceType,
        tuition,
        teacherFee,
        notes,
        pricings,
      });
      if (!result || typeof result !== 'object' || !result.id || !result.updatedAt) {
        return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      }
      response.json({ ok: true, schedule: result });
    } catch (error) {
      if (error?.code === '23P01') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      if (error && (error.code === '23503' || error.code === '22023')) {
        return response.status(400).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_RELATION_INVALID' });
      }
      if (scheduleWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.delete('/api/business/schedules/:scheduleId', async (request, response) => {
    if (!businessTenantId || !businessScheduleLifecycleMutations) return businessUnavailable(response);
    const scheduleId = String(request.params.scheduleId || '').trim(); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
    if (!scheduleId || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const schedule = await businessScheduleLifecycleMutations.remove({ tenantId: businessTenantId, scheduleId, expectedUpdatedAt, actorScope: scheduleWriteScope(context) });
      if (!schedule) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      response.json({ ok: true, schedule });
    } catch (error) {
      if (scheduleWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/schedules/:scheduleId/students/:studentId', async (request, response) => {
    if (!businessTenantId || !businessScheduleStudentOverride) return businessUnavailable(response);
    const scheduleId = String(request.params.scheduleId || '').trim();
    const studentId = String(request.params.studentId || '').trim();
    const update = exactBody(request.body, ['expectedUpdatedAt', 'attendanceStatus', 'tuition', 'teacherFee']);
    if (!scheduleId || !studentId || !update) return businessInputInvalid(response);
    const expectedUpdatedAt = versionInstant(update.expectedUpdatedAt);
    const tuition = nonNegativeNumber(update.tuition);
    const teacherFee = nonNegativeNumber(update.teacherFee);
    if (!expectedUpdatedAt || !Number.isInteger(update.attendanceStatus) || ![1, 3, 4].includes(update.attendanceStatus)
      || tuition === null || teacherFee === null) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const result = await businessScheduleStudentOverride({
        actorScope: scheduleWriteScope(context),
        tenantId: businessTenantId,
        scheduleId,
        studentId,
        expectedUpdatedAt,
        attendanceStatus: update.attendanceStatus,
        tuition,
        teacherFee,
      });
      if (!result || typeof result !== 'object' || !result.id || !result.updatedAt) {
        return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      }
      response.json({ ok: true, schedule: result });
    } catch (error) {
      if (scheduleWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/students/:studentId', async (request, response) => {
    if (!businessTenantId || !businessStudentUpdate) return businessUnavailable(response);
    const studentId = String(request.params.studentId || '').trim();
    const update = exactBody(request.body, ['expectedUpdatedAt', 'name', 'school', 'gradeYear', 'gradeCurrent', 'institutionId', 'parentName', 'notes', 'sourceType', 'studentSource']);
    if (!studentId || !update) return businessInputInvalid(response);
    const expectedUpdatedAt = versionInstant(update.expectedUpdatedAt);
    const name = boundedText(update.name, 256);
    const school = boundedText(update.school, 256);
    const gradeCurrent = boundedText(update.gradeCurrent, 128);
    const institutionId = boundedText(update.institutionId, 256);
    const parentName = boundedText(update.parentName, 256);
    const notes = optionalText(update.notes);
    const studentSource = boundedText(update.studentSource, 512);
    const gradeYear = update.gradeYear;
    const sourceType = update.sourceType;
    if (!expectedUpdatedAt || !name || school === undefined || gradeCurrent === undefined || institutionId === undefined
      || parentName === undefined || notes === undefined || studentSource === undefined
      || !(gradeYear === null || (Number.isInteger(gradeYear) && gradeYear >= 1900 && gradeYear <= 2200))
      || !(sourceType === null || (Number.isInteger(sourceType) && [1, 2].includes(sourceType)))) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const actorScope = scheduleWriteScope(context);
      const result = await businessStudentUpdate({
        actorScope,
        tenantId: businessTenantId,
        studentId,
        expectedUpdatedAt,
        name,
        school,
        gradeYear,
        gradeCurrent,
        institutionId,
        parentName,
        notes,
        sourceType,
        studentSource,
      });
      if (!result || typeof result !== 'object' || !result.id || !result.updatedAt) {
        return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_STUDENT_CONFLICT' });
      }
      response.json({ ok: true, student: result });
    } catch (error) {
      if (studentWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.post('/api/business/courses', async (request, response) => {
    if (!businessTenantId || !businessCourseLifecycleMutations) return businessUnavailable(response);
    const courseId = String(request.body?.courseId || '').trim();
    const update = courseRecord(request.body?.data, false);
    if (!courseId || !update || !exactBody(request.body, ['courseId', 'data'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const course = await businessCourseLifecycleMutations.create({ actorScope: scheduleWriteScope(context), tenantId: businessTenantId, courseId, ...update });
      if (!course) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_COURSE_CONFLICT' });
      response.status(201).json({ ok: true, course });
    } catch (error) {
      if (courseWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error?.code === '23503' || error?.code === '22023') return response.status(400).json({ ok: false, code: 'CLOUD_BUSINESS_COURSE_RELATION_INVALID' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/courses/:courseId', async (request, response) => {
    if (!businessTenantId || !businessCourseLifecycleMutations) return businessUnavailable(response);
    // UTF-8: finish/reopen uses the same endpoint without replacing unrelated historical fields.
    const stateBody = exactBody(request.body, ['expectedUpdatedAt', 'active']);
    const stateVersion = versionInstant(stateBody?.expectedUpdatedAt);
    const courseId = String(request.params.courseId || '').trim();
    const update = stateBody && stateVersion && typeof stateBody.active === 'boolean'
      ? { expectedUpdatedAt: stateVersion, active: stateBody.active } : courseRecord(request.body, true);
    if (!courseId || !update) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const course = await businessCourseLifecycleMutations.update({ actorScope: scheduleWriteScope(context), tenantId: businessTenantId, courseId, ...update });
      if (!course) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_COURSE_CONFLICT' });
      response.json({ ok: true, course });
    } catch (error) {
      if (error?.code === '23P01') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHEDULE_CONFLICT' });
      if (courseWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error?.code === '23503' || error?.code === '22023') return response.status(400).json({ ok: false, code: 'CLOUD_BUSINESS_COURSE_RELATION_INVALID' });
      businessUnavailable(response);
    }
  });
  app.delete('/api/business/courses/:courseId', async (request, response) => {
    if (!businessTenantId || !businessCourseLifecycleMutations) return businessUnavailable(response);
    const courseId = String(request.params.courseId || '').trim(); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
    if (!courseId || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const course = await businessCourseLifecycleMutations.remove({ actorScope: scheduleWriteScope(context), tenantId: businessTenantId, courseId, expectedUpdatedAt });
      if (!course) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_COURSE_CONFLICT' });
      response.json({ ok: true, course });
    } catch (error) {
      if (courseWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error?.code === 'P0001' || error?.message === 'VNEXT_BUSINESS_COURSE_REFERENCED') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_COURSE_REFERENCED' });
      businessUnavailable(response);
    }
  });

  function foundationWriteScope(context, serviceName) {
    if (serviceName === 'institutions') return { actorScope: scheduleWriteScope(context) };
    if (!context?.roles?.includes('super_admin')) throw Object.assign(new Error('CLOUD_BUSINESS_ACCESS_DENIED'), { code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
    return {};
  }
  function foundationWriteDenied(error) {
    return error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || (error?.code === '42501'
      && ['VNEXT_TEACHER_INSTITUTION_SCOPE_DENIED', 'VNEXT_TEACHER_PROFILE_SCOPE_DENIED'].includes(error.message));
  }
  const foundationRoutes = [
    ['institutions', 'institutionId', institutionRecord, 'institutions', 'INSTITUTION'],
    ['schools', 'schoolId', schoolRecord, 'schools', 'SCHOOL'],
  ];
  for (const [pathName, idName, parser, serviceName, codeName] of foundationRoutes) {
    app.post(`/api/business/${pathName}`, async (request, response) => {
      if (!businessTenantId || !businessFoundationLifecycleMutations) return businessUnavailable(response);
      const recordId = String(request.body?.[idName] || '').trim(); const data = parser(request.body?.data, false);
      if (!recordId || !data || !exactBody(request.body, [idName, 'data'])) return businessInputInvalid(response);
      try {
        const context = await desktopBusinessContext(request);
        const record = await businessFoundationLifecycleMutations[serviceName].create({ tenantId: businessTenantId, [idName]: recordId, ...data, ...foundationWriteScope(context, serviceName) });
        if (!record) return response.status(409).json({ ok: false, code: `CLOUD_BUSINESS_${codeName}_CONFLICT` });
        response.status(201).json({ ok: true, [pathName.slice(0, -1)]: record });
      } catch (error) {
        if (codeName === 'SCHOOL' && error?.code === 'P0001' && /^VNEXT_BUSINESS_(SCHOOL|ALLIANCE)_/.test(error.message || '')) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHOOL_CONFLICT' });
        if (codeName === 'INSTITUTION' && error?.code === 'P0001' && ['VNEXT_INSTITUTION_BILLING_AMBIGUOUS', 'VNEXT_INSTITUTION_BILLING_LINK_INVALID'].includes(error?.message)) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_INSTITUTION_CONFLICT' });
        if (error?.code === '23505') return response.status(409).json({ ok: false, code: `CLOUD_BUSINESS_${codeName}_NAME_EXISTS` });
        if (foundationWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
        businessUnavailable(response);
      }
    });
    app.put(`/api/business/${pathName}/:${idName}`, async (request, response) => {
      if (!businessTenantId || !businessFoundationLifecycleMutations) return businessUnavailable(response);
      const recordId = String(request.params[idName] || '').trim(); const data = parser(request.body, true);
      if (!recordId || !data) return businessInputInvalid(response);
      try {
        const context = await desktopBusinessContext(request);
        const record = await businessFoundationLifecycleMutations[serviceName].update({ tenantId: businessTenantId, [idName]: recordId, ...data, ...foundationWriteScope(context, serviceName) });
        if (!record) return response.status(409).json({ ok: false, code: `CLOUD_BUSINESS_${codeName}_CONFLICT` });
        response.json({ ok: true, [pathName.slice(0, -1)]: record });
      } catch (error) {
        if (codeName === 'SCHOOL' && error?.code === 'P0001' && /^VNEXT_BUSINESS_(SCHOOL|ALLIANCE)_/.test(error.message || '')) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_SCHOOL_CONFLICT' });
        if (codeName === 'INSTITUTION' && error?.code === 'P0001' && ['VNEXT_INSTITUTION_BILLING_AMBIGUOUS', 'VNEXT_INSTITUTION_BILLING_LINK_INVALID'].includes(error?.message)) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_INSTITUTION_CONFLICT' });
        if (error?.code === '23505') return response.status(409).json({ ok: false, code: `CLOUD_BUSINESS_${codeName}_NAME_EXISTS` });
        if (foundationWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
        businessUnavailable(response);
      }
    });
    app.delete(`/api/business/${pathName}/:${idName}`, async (request, response) => {
      if (!businessTenantId || !businessFoundationLifecycleMutations) return businessUnavailable(response);
      const recordId = String(request.params[idName] || '').trim(); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
      if (!recordId || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
      try {
        const context = await desktopBusinessContext(request);
        const record = await businessFoundationLifecycleMutations[serviceName].remove({ tenantId: businessTenantId, [idName]: recordId, expectedUpdatedAt, ...foundationWriteScope(context, serviceName) });
        if (!record) return response.status(409).json({ ok: false, code: `CLOUD_BUSINESS_${codeName}_CONFLICT` });
        response.json({ ok: true, [pathName.slice(0, -1)]: record });
      } catch (error) {
        if (error?.code === 'P0001') return response.status(409).json({ ok: false, code: `CLOUD_BUSINESS_${codeName}_REFERENCED` });
        if (foundationWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
        businessUnavailable(response);
      }
    });
  }

  function roomWriteDenied(error) {
    return error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED' || (error?.code === '42501'
      && ['VNEXT_TEACHER_ROOM_SCOPE_DENIED', 'VNEXT_TEACHER_PROFILE_SCOPE_DENIED'].includes(error.message));
  }
  app.post('/api/business/rooms', async (request, response) => {
    if (!businessTenantId || !businessRoomLifecycleMutations) return businessUnavailable(response);
    const update = exactBody(request.body, ['roomId', 'name', 'address']);
    const roomId = String(update?.roomId || '').trim(); const name = boundedText(update?.name, 256); const address = optionalText(update?.address);
    if (!roomId || !name || address === undefined) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const room = await businessRoomLifecycleMutations.create({ actorScope: scheduleWriteScope(context), tenantId: businessTenantId, roomId, name, address });
      if (!room) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_ROOM_CONFLICT' });
      response.status(201).json({ ok: true, room });
    } catch (error) {
      if (roomWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error?.code === '23505' || error?.message === 'VNEXT_BUSINESS_ROOM_NAME_EXISTS') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_ROOM_NAME_EXISTS' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/rooms/:roomId', async (request, response) => {
    if (!businessTenantId || !businessRoomLifecycleMutations) return businessUnavailable(response);
    const roomId = String(request.params.roomId || '').trim(); const update = exactBody(request.body, ['expectedUpdatedAt', 'name', 'address']);
    const expectedUpdatedAt = versionInstant(update?.expectedUpdatedAt); const name = boundedText(update?.name, 256); const address = optionalText(update?.address);
    if (!roomId || !expectedUpdatedAt || !name || address === undefined) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const room = await businessRoomLifecycleMutations.update({ tenantId: businessTenantId, roomId, expectedUpdatedAt, name, address, actorScope: scheduleWriteScope(context) });
      if (!room) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_ROOM_CONFLICT' });
      response.json({ ok: true, room });
    } catch (error) {
      if (error?.code === '23505' || error?.message === 'VNEXT_BUSINESS_ROOM_NAME_EXISTS') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_ROOM_NAME_EXISTS' });
      if (roomWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.delete('/api/business/rooms/:roomId', async (request, response) => {
    if (!businessTenantId || !businessRoomLifecycleMutations) return businessUnavailable(response);
    const roomId = String(request.params.roomId || '').trim(); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
    if (!roomId || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const room = await businessRoomLifecycleMutations.remove({ tenantId: businessTenantId, roomId, expectedUpdatedAt, actorScope: scheduleWriteScope(context) });
      if (!room) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_ROOM_CONFLICT' });
      response.json({ ok: true, room });
    } catch (error) {
      if (roomWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });

  app.post('/api/business/teachers', async (request, response) => {
    if (!businessTenantId || !businessTeacherLifecycleMutations) return businessUnavailable(response);
    const update = exactBody(request.body, ['teacherId', 'name', 'phone', 'subject', 'hourlyRate', 'notes']);
    const teacherId = String(update?.teacherId || '').trim(); const name = boundedText(update?.name, 256);
    const phone = boundedText(update?.phone, 64); const subject = boundedText(update?.subject, 128); const notes = optionalText(update?.notes);
    if (!teacherId || !name || phone === undefined || subject === undefined || notes === undefined
      || !(update?.hourlyRate === null || (typeof update?.hourlyRate === 'number' && Number.isFinite(update.hourlyRate) && update.hourlyRate >= 0 && update.hourlyRate <= 100000))) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const teacher = await businessTeacherLifecycleMutations.create({ tenantId: businessTenantId, teacherId, name, phone, subject, hourlyRate: update.hourlyRate, notes, actorScope: scheduleWriteScope(context) });
      if (!teacher) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_TEACHER_CONFLICT' });
      response.status(201).json({ ok: true, teacher });
    } catch (error) {
      if (error?.code === '42501' || error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/teachers/:teacherId', async (request, response) => {
    if (!businessTenantId || !businessTeacherLifecycleMutations) return businessUnavailable(response);
    const teacherId = String(request.params.teacherId || '').trim();
    const update = exactBody(request.body, ['expectedUpdatedAt', 'name', 'phone', 'subject', 'hourlyRate', 'notes']);
    const expectedUpdatedAt = versionInstant(update?.expectedUpdatedAt); const name = boundedText(update?.name, 256);
    const phone = boundedText(update?.phone, 64); const subject = boundedText(update?.subject, 128); const notes = optionalText(update?.notes);
    if (!teacherId || !expectedUpdatedAt || !name || phone === undefined || subject === undefined || notes === undefined
      || !(update?.hourlyRate === null || (typeof update?.hourlyRate === 'number' && Number.isFinite(update.hourlyRate) && update.hourlyRate >= 0 && update.hourlyRate <= 100000))) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      // UTF-8: creator/claim boundaries are checked and locked by the scoped database function.
      const actorScope = scheduleWriteScope(context);
      const teacher = await businessTeacherLifecycleMutations.update({ tenantId: businessTenantId, teacherId, expectedUpdatedAt, name, phone, subject, hourlyRate: update.hourlyRate, notes, actorScope });
      if (!teacher) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_TEACHER_CONFLICT' });
      response.json({ ok: true, teacher });
    } catch (error) {
      if (error?.code === '42501' || error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.delete('/api/business/teachers/:teacherId', async (request, response) => {
    if (!businessTenantId || !businessTeacherLifecycleMutations) return businessUnavailable(response);
    const teacherId = String(request.params.teacherId || '').trim(); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
    if (!teacherId || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const teacher = await businessTeacherLifecycleMutations.remove({ tenantId: businessTenantId, teacherId, expectedUpdatedAt, actorScope: scheduleWriteScope(context) });
      if (!teacher) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_TEACHER_CONFLICT' });
      response.json({ ok: true, teacher });
    } catch (error) {
      if (error?.code === 'P0001' || error?.message === 'VNEXT_BUSINESS_TEACHER_REFERENCED') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_TEACHER_REFERENCED' });
      if (error?.code === '42501' || error?.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });

  app.put('/api/business/students/:studentId/record', async (request, response) => {
    if (!businessTenantId || !businessStudentRecordUpdate) return businessUnavailable(response);
    const studentId = String(request.params.studentId || '').trim();
    const update = exactBody(request.body, ['expectedUpdatedAt', 'name', 'school', 'gradeYear', 'gradeCurrent', 'institutionId', 'parentName', 'notes', 'sourceType', 'studentSource', 'contacts']);
    if (!studentId || !update) return businessInputInvalid(response);
    const expectedUpdatedAt = versionInstant(update.expectedUpdatedAt);
    const name = boundedText(update.name, 256);
    const school = boundedText(update.school, 256);
    const gradeCurrent = boundedText(update.gradeCurrent, 128);
    const institutionId = boundedText(update.institutionId, 256);
    const parentName = boundedText(update.parentName, 256);
    const notes = optionalText(update.notes);
    const studentSource = boundedText(update.studentSource, 512);
    const contacts = studentContacts(update.contacts, { allowUnbind: true });
    const gradeYear = update.gradeYear;
    const sourceType = update.sourceType;
    if (!expectedUpdatedAt || !name || school === undefined || gradeCurrent === undefined || institutionId === undefined
      || parentName === undefined || notes === undefined || studentSource === undefined || contacts === null
      || !(gradeYear === null || (Number.isInteger(gradeYear) && gradeYear >= 1900 && gradeYear <= 2200))
      || !(sourceType === null || (Number.isInteger(sourceType) && [1, 2].includes(sourceType)))) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const actorScope = scheduleWriteScope(context);
      const result = await businessStudentRecordUpdate({
        actorScope,
        tenantId: businessTenantId, studentId, expectedUpdatedAt, name, school, gradeYear, gradeCurrent,
        institutionId, parentName, notes, sourceType, studentSource, contacts,
      });
      if (!result || typeof result !== 'object' || !result.id || !result.updatedAt) {
        return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_STUDENT_CONFLICT' });
      }
      response.json({ ok: true, student: result });
    } catch (error) {
      if (studentWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.post('/api/business/students', async (request, response) => {
    if (!businessTenantId || !businessStudentLifecycleMutations) return businessUnavailable(response);
    const update = exactBody(request.body, ['studentId', 'name', 'school', 'gradeYear', 'gradeCurrent', 'institutionId', 'parentName', 'notes', 'sourceType', 'studentSource', 'contacts']);
    const studentId = String(update?.studentId || '').trim();
    const name = boundedText(update?.name, 256); const school = boundedText(update?.school, 256); const gradeCurrent = boundedText(update?.gradeCurrent, 128);
    const institutionId = boundedText(update?.institutionId, 256); const parentName = boundedText(update?.parentName, 256); const notes = optionalText(update?.notes); const studentSource = boundedText(update?.studentSource, 512);
    const contacts = studentContacts(update?.contacts, { requireExpectedUpdatedAt: false });
    if (!studentId || !name || school === undefined || gradeCurrent === undefined || institutionId === undefined || parentName === undefined || notes === undefined || studentSource === undefined || contacts === null
      || !(update.gradeYear === null || (Number.isInteger(update.gradeYear) && update.gradeYear >= 1900 && update.gradeYear <= 2200))
      || !(update.sourceType === null || (Number.isInteger(update.sourceType) && [1, 2].includes(update.sourceType)))) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const actorScope = scheduleWriteScope(context);
      const student = await businessStudentLifecycleMutations.create({ actorScope, tenantId: businessTenantId, studentId, name, school, gradeYear: update.gradeYear, gradeCurrent, institutionId, parentName, notes, sourceType: update.sourceType, studentSource, contacts });
      if (!student) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_STUDENT_CONFLICT' });
      response.status(201).json({ ok: true, student });
    } catch (error) {
      if (studentWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.delete('/api/business/students/:studentId', async (request, response) => {
    if (!businessTenantId || !businessStudentLifecycleMutations) return businessUnavailable(response);
    const studentId = String(request.params.studentId || '').trim(); const expectedUpdatedAt = versionInstant(request.body?.expectedUpdatedAt);
    if (!studentId || !expectedUpdatedAt || !exactBody(request.body, ['expectedUpdatedAt'])) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      const actorScope = scheduleWriteScope(context);
      const student = await businessStudentLifecycleMutations.remove({ actorScope, tenantId: businessTenantId, studentId, expectedUpdatedAt });
      if (!student) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_STUDENT_CONFLICT' });
      response.json({ ok: true, student });
    } catch (error) {
      if (studentWriteDenied(error)) return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      if (error?.code === 'P0001' || error?.message === 'VNEXT_BUSINESS_STUDENT_REFERENCED') return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_STUDENT_REFERENCED' });
      businessUnavailable(response);
    }
  });
  app.put('/api/business/students/:studentId/contacts/:contactSlot', async (request, response) => {
    if (!businessTenantId) return businessUnavailable(response);
    const studentId = String(request.params.studentId || '').trim();
    const contactSlot = Number(request.params.contactSlot);
    const update = exactBody(request.body, ['expectedUpdatedAt', 'relationship', 'phone', 'wechat']);
    const expectedUpdatedAt = update?.expectedUpdatedAt === null ? null : versionInstant(update?.expectedUpdatedAt);
    const relationship = update?.relationship;
    const phone = update?.phone;
    const wechat = update?.wechat;
    const validPhone = typeof phone === 'string' && /^1[3-9][0-9]{9}$/u.test(phone);
    const validWechat = wechat === null || (typeof wechat === 'string' && wechat === wechat.trim() && wechat.length > 0 && wechat.length <= 128);
    if (!studentId || !Number.isInteger(contactSlot) || contactSlot < 1 || contactSlot > 3 || !update
      || (update.expectedUpdatedAt !== null && expectedUpdatedAt === null) || !['student', 'guardian'].includes(relationship)
      || (contactSlot === 1 && relationship !== 'student') || (contactSlot > 1 && relationship !== 'guardian')
      || !validPhone || !validWechat) return businessInputInvalid(response);
    try {
      const context = await desktopBusinessContext(request);
      if (!context || !Array.isArray(context.roles) || !context.roles.includes('super_admin')) throw businessAccessDenied();
      const result = await query(
        `WITH target AS (
           SELECT id FROM business.students WHERE id=$1 AND tenant_id=$2 AND legacy_deleted=false
         ), written AS (
           INSERT INTO business.student_contact_directory (contact_id,student_id,contact_slot,relationship,phone_value,phone_hmac,wechat_handle,status)
           SELECT 'student-contact-' || $1 || '-' || $3::text,$1,$3,$4,$5,NULL,$6,'active' FROM target
           ON CONFLICT (student_id,contact_slot) DO UPDATE
             SET relationship=EXCLUDED.relationship,phone_value=EXCLUDED.phone_value,phone_hmac=NULL,wechat_handle=EXCLUDED.wechat_handle,status='active',revoked_at=NULL,updated_at=transaction_timestamp()
             WHERE business.student_contact_directory.updated_at=$7::timestamptz
           RETURNING contact_id AS "id",student_id AS "studentId",contact_slot AS "slot",relationship,phone_value AS "phone",wechat_handle AS "wechat",status,updated_at AS "updatedAt"
         ) SELECT * FROM written`,
        [studentId, businessTenantId, contactSlot, relationship, phone, wechat, expectedUpdatedAt],
      );
      const contact = result?.rows?.[0];
      if (!contact) return response.status(409).json({ ok: false, code: 'CLOUD_BUSINESS_STUDENT_CONTACT_CONFLICT' });
      response.json({ ok: true, contact });
    } catch (error) {
      if (error && error.code === 'CLOUD_BUSINESS_ACCESS_DENIED') return response.status(403).json({ ok: false, code: 'CLOUD_BUSINESS_ACCESS_DENIED' });
      businessUnavailable(response);
    }
  });
  app.post('/api/storage-agent/lease', async (request, response) => {
    if (!storageAgent) return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const body = exactBody(request.body, ['agentId']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const task = await storageAgent.lease({ agentId: body.agentId, token });
      response.json({ ok: true, task });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/runtime-receipts', async (request, response) => {
    if (!storageAgent || typeof storageAgent.reportRuntime !== 'function') return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const body = exactBody(request.body, ['agentId', 'agentVersion', 'contracts', 'parserSha256'])
      || exactBody(request.body, ['agentId', 'agentVersion', 'contracts']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const receipt = await storageAgent.reportRuntime({ ...body, token });
      response.json({ ok: true, receipt });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/artifact-deliveries/lease', async (request, response) => {
    if (!storageAgent || typeof storageAgent.leaseArtifactDelivery !== 'function') return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const body = exactBody(request.body, ['agentId']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const delivery = await storageAgent.leaseArtifactDelivery({ agentId: body.agentId, token });
      response.json({ ok: true, delivery });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/artifact-deliveries/:deliveryId/upload', async (request, response) => {
    if (!storageAgent || typeof storageAgent.uploadArtifactDelivery !== 'function') return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const token = storageAgentToken(request);
    const agentId = String(request.get('x-gewu-storage-agent-id') || '');
    const leaseToken = String(request.get('x-gewu-storage-agent-lease-token') || '');
    if (!token || !agentId || !leaseToken || !Buffer.isBuffer(request.body) || request.body.length < 1 || request.body.length > (64 * 1024 * 1024)) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const delivery = await storageAgent.uploadArtifactDelivery({ agentId, token, deliveryId: String(request.params.deliveryId || ''), leaseToken, bytes: request.body });
      response.json({ ok: true, delivery });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/question-asset-deliveries/lease', async (request, response) => {
    if (!storageAgent || typeof storageAgent.leaseQuestionAssetDelivery !== 'function') return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const body = exactBody(request.body, ['agentId']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const delivery = await storageAgent.leaseQuestionAssetDelivery({ agentId: body.agentId, token });
      response.json({ ok: true, delivery });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/question-asset-deliveries/:deliveryId/upload', async (request, response) => {
    if (!storageAgent || typeof storageAgent.uploadQuestionAssetDelivery !== 'function') return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const token = storageAgentToken(request);
    const agentId = String(request.get('x-gewu-storage-agent-id') || '');
    const leaseToken = String(request.get('x-gewu-storage-agent-lease-token') || '');
    if (!token || !agentId || !leaseToken || !Buffer.isBuffer(request.body) || request.body.length < 1 || request.body.length > (64 * 1024 * 1024)) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const delivery = await storageAgent.uploadQuestionAssetDelivery({ agentId, token, deliveryId: String(request.params.deliveryId || ''), leaseToken, bytes: request.body });
      response.json({ ok: true, delivery });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/tasks/:taskId/download', async (request, response) => {
    if (!storageAgent) return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const body = exactBody(request.body, ['agentId', 'leaseToken']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const relay = await storageAgent.download({ ...body, token, taskId: String(request.params.taskId || '') });
      if (!relay || typeof relay !== 'object' || !relay.envelope || !Buffer.isBuffer(relay.ciphertext)
        || relay.ciphertext.length < 1 || relay.ciphertext.length > (64 * 1024 * 1024)) {
        return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
      }
      response.json({ ok: true, relay: { envelope: relay.envelope, ciphertextBase64: relay.ciphertext.toString('base64url') } });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  app.post('/api/storage-agent/tasks/:taskId/complete', async (request, response) => {
    if (!storageAgent) return response.status(503).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_UNAVAILABLE' });
    const body = exactBody(request.body, ['agentId', 'leaseToken', 'observedSha256', 'observedBytes']);
    const token = storageAgentToken(request);
    if (!body || !token) return response.status(400).json({ ok: false, code: 'CLOUD_STORAGE_AGENT_INPUT_INVALID' });
    try {
      const receipt = await storageAgent.complete({ ...body, token, taskId: String(request.params.taskId || '') });
      response.json({ ok: true, receipt });
    } catch (error) {
      storageAgentFailure(response, error);
    }
  });
  const financeProjectionService = financeMaterializations
    ? require('./financeMaterializationService').createFinanceMaterializationService({ finance: personalFinance, store: financeMaterializations, marketData: require('./securityMarketDataService').createSecurityMarketDataService({query}), canRun: financeWorkAllowed })
    : personalFinance && typeof personalFinance.getRevision === 'function'
      ? require('./financeProjectionService').createFinanceProjectionService({ finance: personalFinance, loadInWorker: true }) : null;
  app.locals.financeProjectionService = financeProjectionService;
  registerPersonalFinanceRoutes({ app, finance: personalFinance, projectionService: financeProjectionService, tenantId: businessTenantId, desktopContext: desktopQuestionContext,
    tuitionReview: require('./tuitionBillReview').createTuitionBillReview({ writer: businessCommandWriter }) });
  registerBillMailboxRoutes({ app, mailbox: billMailbox, finance: personalFinance, projectionService: financeProjectionService, tenantId: businessTenantId, desktopContext: desktopQuestionContext });
  registerBillNasArchiveRoutes({ app, transfers: billArchiveTransfers, storageAgent });
  return app;
}

module.exports = Object.freeze({ createCloudBusinessApp });
