'use strict';

const { Pool } = require('pg');
const { createCloudBusinessApp } = require('./src/app');
const { createOperationAuditRepository } = require('./src/operationAudit');
const { createBusinessCommandWriter } = require('./src/businessCommandTransaction');
const { createCloudDesktopRegistrationService, hmacPhone } = require('./src/desktopRegistrationService');
const { createDesktopAccountDisplayNameReader } = require('./src/desktopAccountDisplayName');
const { createDesktopAccountProfileReader, createDesktopAccountProfileService } = require('./src/desktopAccountProfileService');
const { createBusinessScheduleUpdate } = require('./src/businessScheduleMutationService');
const { createBusinessScheduleStudentOverride } = require('./src/businessScheduleStudentOverrideService');
const { createBusinessScheduleLifecycleMutations } = require('./src/businessScheduleLifecycleMutationService');
const { createBusinessFoundationLifecycleMutations } = require('./src/businessFoundationLifecycleMutationService');
const { createBusinessSupplementalLifecycleMutations } = require('./src/businessSupplementalLifecycleMutationService');
const { createBusinessStudentUpdate } = require('./src/businessStudentMutationService');
const { createBusinessStudentRecordUpdate } = require('./src/businessStudentRecordMutationService');
const { createBusinessStudentLifecycleMutations } = require('./src/businessStudentLifecycleMutationService');
const { createBusinessTeacherLifecycleMutations } = require('./src/businessTeacherLifecycleMutationService');
const { createBusinessRoomLifecycleMutations } = require('./src/businessRoomLifecycleMutationService');
const { createBusinessCourseLifecycleMutations } = require('./src/businessCourseLifecycleMutationService');
const { createDesktopPairingService } = require('./src/desktopPairingService');
const { createDesktopPairingIdentityResolver } = require('./src/desktopPairingIdentityResolver');
const { createDesktopPairingCanonicalPhoneReader } = require('./src/desktopPairingCanonicalPhoneReader');
const { createMiniappCloudAccountService } = require('./src/miniappCloudAccountService');
const { createMiniappRoleApplicationService } = require('./src/miniappRoleApplicationService');
const { selectDesktopBusinessAccount, desktopSessionRoles } = require('./src/desktopBusinessAccountResolver');
const { createMiniappCloudAccountRepository } = require('./src/miniappCloudAccountRepository');
const { createMiniappRoleApplicationRepository } = require('./src/miniappRoleApplicationRepository');
const { createWechatPhoneVerifier } = require('./src/wechatPhoneVerifier');
const { createWechatIdentityVerifier } = require('./src/wechatIdentityVerifier');
const { createWechatMiniappCodeService } = require('./src/wechatMiniappCodeService');
const { createCanonicalAccountProvisioningService } = require('./src/canonicalAccountProvisioningService');
const { createCanonicalWechatIdentityService } = require('./src/canonicalWechatIdentityService');
const { createDesktopPasswordIdentityService } = require('./src/desktopPasswordIdentityService');
const { createDesktopPasswordAuthenticationService } = require('./src/desktopPasswordAuthenticationService');
const { createDesktopTeacherSelfRegistrationService } = require('./src/desktopTeacherSelfRegistrationService');
const { createDesktopTeacherSelfRegistrationRepository } = require('./src/desktopTeacherSelfRegistrationRepository');
const { createDesktopVerifiedAccessService } = require('./src/desktopVerifiedAccessService');
const { createDesktopRegistrationPgAdapter } = require('./src/desktopRegistrationPgAdapter');
const { createCloudDesktopIdentityService } = require('./src/cloudDesktopIdentityService');
const { createCloudDesktopIdentityPgRepository } = require('./src/cloudDesktopIdentityPgRepository');
const { resolveRuntimeDatabaseUser } = require('./src/runtimeDatabaseRole');
const { assertFixedSuperAdminVerified } = require('./src/startupVerificationState');
const { createStorageAgentRuntimeFromEnvironment } = require('./src/storageAgentRuntime');
const { createQuestionAuthorityRuntime } = require('./src/questionAuthorityRuntime');
const { createQuestionImportTaskRepository } = require('./src/questionImportTaskRepository');
const { createPaperExportTaskRepository } = require('./src/paperExportTaskRepository');
const { createPaperExportArtifactRepository } = require('./src/paperExportArtifactRepository');
const { createPaperExportTaskProcessor } = require('./src/paperExportTaskProcessor');
const { createPaperExportMediaResolver } = require('./src/paperExportMediaResolver');
const { createPaperExportWorkerRuntime } = require('./src/paperExportWorkerRuntime');
const { renderPaperExport } = require('./src/paperExportRenderer');
const { createEncryptedStorageRelayRepository } = require('./src/encryptedStorageRelayRepository');
const { createMiniappArtifactDeliveryRepository } = require('./src/miniappArtifactDeliveryRepository');
const { createQuestionAssetDeliveryRepository } = require('./src/questionAssetDeliveryRepository');
const { createPersonalAssetImportRepository } = require('./src/personalAssetImportRepository');
const { createPersonalFinanceRepository } = require('./src/personalFinanceRepository');
const { parseBillFile } = require('./src/billFileDecoder');
const { createBillSourceArchive } = require('./src/billSourceArchive');
const { createBillNasArchive } = require('./src/billNasArchive');
const { createBillNasMetadataRepository } = require('./src/billNasMetadataRepository');
const { createBillMailbox } = require('./src/billMailbox');
const { createImapBillMailbox } = require('./src/billImapMailbox');
const { BOOTSTRAP_SUPER_ADMIN_PHONE, resolveBootstrapAdminAccountId } = require('./src/bootstrapAdminIdentity');
const { version } = require('./package.json');

assertFixedSuperAdminVerified();

const port = Number(process.env.PORT || 3002);
const pool = new Pool({
  host: process.env.POSTGRES_HOST || 'gewu-postgres17',
  port: Number(process.env.POSTGRES_PORT || 5432),
  database: process.env.POSTGRES_DB || 'gewu_cloud',
  user: resolveRuntimeDatabaseUser(process.env.POSTGRES_USER),
  password: process.env.POSTGRES_PASSWORD,
  max: 5,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 5000,
});
async function questionCommandTransaction(work) {
  if (typeof work !== 'function') throw new TypeError('transaction work is required');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work((text, values) => client.query(text, values));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch (_) { /* Preserve the original command failure. */ }
    throw error;
  } finally {
    client.release();
  }
}
const databaseConfig = {
  host: process.env.POSTGRES_HOST || 'gewu-postgres17',
  port: Number(process.env.POSTGRES_PORT || 5432),
  database: process.env.POSTGRES_DB || 'gewu_cloud',
  max: 3,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 5000,
};

function parseOperatorRecords(value) {
  try {
    const parsed = JSON.parse(String(value || ''));
    return Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

function createCanonicalAccountProvisioning({ records, identityPool, randomId, phonePepper, evidenceSecret }) {
  if (!Array.isArray(records) || records.length === 0 || typeof randomId !== 'function'
    || typeof phonePepper !== 'string' || phonePepper.length < 24
    || typeof evidenceSecret !== 'string' || evidenceSecret.length < 24) return null;
  const byPhoneHash = new Map();
  let authorityId = null;
  for (const record of records) {
    if (!record || typeof record !== 'object' || Array.isArray(record)
      || Object.keys(record).length !== 3 || typeof record.phoneHmac !== 'string'
      || !/^[0-9a-f]{64}$/u.test(record.phoneHmac)
      || typeof record.authorityId !== 'string' || !record.authorityId.trim()
      || typeof record.accountId !== 'string' || !record.accountId.trim()
      || byPhoneHash.has(record.phoneHmac)) return null;
    if (authorityId !== null && authorityId !== record.authorityId) return null;
    authorityId = record.authorityId;
    byPhoneHash.set(record.phoneHmac, Object.freeze({ accountId: record.accountId }));
  }
  return createCanonicalAccountProvisioningService({
    phoneHash: phone => hmacPhone(phonePepper, phone),
    randomId,
    legacyAccountForPhoneHash: ({ phoneHash }) => byPhoneHash.get(phoneHash) || null,
    provisionPhoneAccount: async input => {
      const result = await identityPool.query(
        'SELECT authority_id AS "authorityId", account_id AS "accountId" FROM vnext_control_plane.vnext_provision_canonical_phone_account($1,$2,$3,$4)',
        [input.accountId, input.contactId, input.phoneHash, input.verificationEvidenceHash],
      );
      return result.rows[0] || null;
    },
  });
}

function verificationEvidenceHash(secret, surface, value) {
  return require('crypto').createHmac('sha256', secret)
    .update(`${surface}:${value}`, 'utf8').digest('hex');
}

function createDesktopRegistrationFromEnvironment() {
  const records = parseOperatorRecords(process.env.CLOUD_OPERATOR_PHONE_HMACS);
  const secrets = [process.env.CLOUD_IDENTITY_PHONE_PEPPER, process.env.CLOUD_IDENTITY_TICKET_SECRET, process.env.CLOUD_MINIAPP_TICKET_SECRET, process.env.CLOUD_IDENTITY_LEASE_PRIVATE_KEY_B64, process.env.WECHAT_APPSECRET, process.env.IDENTITY_VERIFIER_POSTGRES_PASSWORD, process.env.COMMAND_WRITER_POSTGRES_PASSWORD];
  if (!records || typeof process.env.WECHAT_APPID !== 'string' || !process.env.WECHAT_APPID.trim() || secrets.some(value => typeof value !== 'string' || value.length < 24)) return null;
  let leasePrivateKey;
  try {
    leasePrivateKey = require('crypto').createPrivateKey({
      key: Buffer.from(process.env.CLOUD_IDENTITY_LEASE_PRIVATE_KEY_B64, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
  } catch (_) {
    return null;
  }
  const identityPool = new Pool({ ...databaseConfig, user: 'vnext_pg17_identity_verifier', password: process.env.IDENTITY_VERIFIER_POSTGRES_PASSWORD });
  const writerPool = new Pool({ ...databaseConfig, user: 'vnext_pg17_writer', password: process.env.COMMAND_WRITER_POSTGRES_PASSWORD });
  const accountRepository = createMiniappCloudAccountRepository({
    query: (text, values) => pool.query(text, values),
    canonicalQuery: (text, values) => identityPool.query(text, values),
    tenantId: process.env.CLOUD_BUSINESS_TENANT_ID || 'default',
  });
  const readDesktopDisplayName = createDesktopAccountDisplayNameReader({
    query: (text, values) => pool.query(text, values),
    tenantId: process.env.CLOUD_BUSINESS_TENANT_ID || 'default',
  });
  const randomId = prefix => `${prefix}-${require('crypto').randomUUID()}`;
  const canonicalAccount = createCanonicalAccountProvisioning({
    records, identityPool, randomId,
    phonePepper: process.env.CLOUD_IDENTITY_PHONE_PEPPER,
    evidenceSecret: process.env.CLOUD_IDENTITY_TICKET_SECRET,
  });
  if (!canonicalAccount) {
    identityPool.end().catch(() => {});
    writerPool.end().catch(() => {});
    return null;
  }
  let bootstrapAdminAccountId;
  try {
    bootstrapAdminAccountId = resolveBootstrapAdminAccountId({
      records,
      phoneHmac: hmacPhone(process.env.CLOUD_IDENTITY_PHONE_PEPPER, BOOTSTRAP_SUPER_ADMIN_PHONE),
    });
  } catch (_) {
    identityPool.end().catch(() => {});
    writerPool.end().catch(() => {});
    return null;
  }
  if (!bootstrapAdminAccountId) {
    identityPool.end().catch(() => {});
    writerPool.end().catch(() => {});
    return null;
  }
  const registration = createCloudDesktopRegistrationService({
    randomId,
    now: () => new Date(),
    phoneVerifier: createWechatPhoneVerifier({ appId: process.env.WECHAT_APPID, appSecret: process.env.WECHAT_APPSECRET }),
    lookupAccount: async phone => {
      const canonical = await canonicalAccount.resolveOrProvision({
        verifiedPhone: phone,
        verificationEvidenceHash: verificationEvidenceHash(process.env.CLOUD_IDENTITY_TICKET_SECRET, 'wechat-desktop-phone', phone),
      });
      return { authorityId: canonical.authorityId, accountId: canonical.accountId, phoneHmac: canonical.phoneHmac };
    },
    ticketSecret: process.env.CLOUD_IDENTITY_TICKET_SECRET,
    leasePrivateKey,
    issueAssertion: input => identityPool.query(
      'SELECT vnext_control_plane.vnext_issue_online_identity_assertion($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [input.assertionId, input.authorityId, input.accountId, input.deviceId, input.installationId, input.installationPublicKey, input.keyFingerprint, input.audience, input.nonceSha256, input.canonicalRequestSha256, input.identityProofSha256, input.hardwareEvidenceSha256, input.issuedAt, input.expiresAt],
    ),
    register: createDesktopRegistrationPgAdapter({ writerPool }),
    readSessionContext: async input => {
      const result = await writerPool.query(
        `SELECT s.authority_id AS "authorityId", s.account_id AS "accountId", s.device_id AS "deviceId", s.installation_id AS "installationId", s.session_id AS "sessionId", s.expires_at AS "expiresAt", s.row_version AS "rowVersion", vc.normalized_value_hash AS "phoneHmac", NULL::text AS "teacherId", NULL::text AS "studentId",
          COALESCE(array_agg(DISTINCT g.role ORDER BY g.role) FILTER (WHERE g.status='active' AND g.starts_at <= transaction_timestamp() AND (g.ends_at IS NULL OR g.ends_at > transaction_timestamp())), ARRAY[]::text[]) AS roles
         FROM vnext_control_plane.vnext_sessions s
         JOIN vnext_control_plane.vnext_authorities au ON au.authority_id=s.authority_id AND au.status='active'
         JOIN vnext_control_plane.vnext_accounts ac ON ac.authority_id=s.authority_id AND ac.account_id=s.account_id AND ac.status='active'
         JOIN vnext_control_plane.vnext_trusted_devices d ON d.authority_id=s.authority_id AND d.device_id=s.device_id AND d.status='active'
         JOIN vnext_control_plane.vnext_device_installations i ON i.authority_id=s.authority_id AND i.device_id=s.device_id AND i.installation_id=s.installation_id AND i.status='active'
         JOIN vnext_control_plane.vnext_account_device_links l ON l.authority_id=s.authority_id AND l.account_id=s.account_id AND l.device_id=s.device_id AND l.installation_id=s.installation_id AND l.link_id=s.link_id AND l.status='active'
         LEFT JOIN vnext_control_plane.vnext_role_grants g ON g.authority_id=s.authority_id AND g.account_id=s.account_id
         JOIN vnext_control_plane.vnext_verified_contacts vc ON vc.authority_id=s.authority_id AND vc.account_id=s.account_id AND vc.contact_type='phone' AND vc.verification_state='verified' AND vc.revoked_at IS NULL
         WHERE s.authority_id=$1 AND s.account_id=$2 AND s.device_id=$3 AND s.installation_id=$4 AND s.session_id=$5 AND s.expires_at=$6::timestamptz
           AND s.status='active' AND s.session_kind='online' AND s.expires_at > transaction_timestamp()
           AND ROW(s.account_auth_version,s.account_access_version,s.account_revocation_version,s.device_credential_version,s.device_risk_version,s.installation_credential_version,s.link_auth_version,s.link_access_version,s.link_row_version)=ROW(ac.auth_version,ac.access_version,ac.revocation_version,d.credential_version,d.risk_version,i.credential_version,l.auth_version,l.access_version,l.row_version)
         GROUP BY s.authority_id,s.account_id,s.device_id,s.installation_id,s.session_id,s.expires_at,s.row_version,vc.normalized_value_hash`,
        [input.authorityId, input.accountId, input.deviceId, input.installationId, input.sessionId, input.expiresAt],
      );
      const row = result.rows[0];
      if (!row || !(row.expiresAt instanceof Date)) return null;
      const directAccount = await accountRepository.readContext({ accountId: input.accountId });
      const phoneAccount = await accountRepository.readContextByPhoneHmac({ phoneHmac: row.phoneHmac });
      const account = selectDesktopBusinessAccount({ directAccount, phoneAccount });
      if (!account || account.status !== 'active') return null;
      return {
        authorityId: row.authorityId,
        accountId: row.accountId,
        deviceId: row.deviceId,
        installationId: row.installationId,
        sessionId: row.sessionId,
        expiresAt: row.expiresAt.toISOString(),
        rowVersion: Number(row.rowVersion),
        roles: desktopSessionRoles(account.roles),
        displayName: await readDesktopDisplayName(account),
        teacherId: account.profile?.type === 'teacher' ? account.profile.id : null,
        studentId: account.profile?.type === 'student' ? account.profile.id : null,
      };
    },
  });
  const desktopProfileReader = createDesktopAccountProfileReader({
    canonicalQuery: (text, values) => writerPool.query(text, values),
    identityQuery: (text, values) => identityPool.query(text, values),
    businessQuery: (text, values) => pool.query(text, values),
    tenantId: process.env.CLOUD_BUSINESS_TENANT_ID || 'default',
  });
  const desktopAccountProfile = createDesktopAccountProfileService({
    sessionContext: input => registration.sessionContext(input),
    readAccountName: desktopProfileReader.readAccountName,
    readTeacher: desktopProfileReader.readTeacher,
  });
  const desktopCloudIdentity = createCloudDesktopIdentityService({
    repository: createCloudDesktopIdentityPgRepository({ writerPool }),
    sessionContext: input => registration.sessionContext(input),
    issueSession: input => registration.issueSession(input),
    now: () => new Date(),
    randomBytes: size => require('crypto').randomBytes(size),
    randomId,
  });
  const desktopPasswordIdentity = createDesktopPasswordIdentityService({
    phoneHash: phone => hmacPhone(process.env.CLOUD_IDENTITY_PHONE_PEPPER, phone),
    randomBytes: size => require('crypto').randomBytes(size),
    saveCredential: async input => {
      await identityPool.query(
        'SELECT authority_id AS "authorityId", account_id AS "accountId" FROM vnext_control_plane.vnext_set_desktop_password_credential($1,$2,$3,$4,$5,$6)',
        [input.authorityId, input.accountId, input.loginName, input.algorithm, input.saltB64, input.passwordHashB64],
      );
    },
    lookupByPhoneHash: async phoneHash => {
      const result = await identityPool.query(
        'SELECT authority_id AS "authorityId", account_id AS "accountId", login_name AS "loginName", password_algorithm AS "algorithm", password_salt_base64 AS "saltB64", password_hash_base64 AS "passwordHashB64" FROM vnext_control_plane.vnext_read_desktop_password_by_phone_hash($1)',
        [phoneHash],
      );
      return result.rows[0] ? { ...result.rows[0], phoneHash: null } : null;
    },
    lookupByLoginName: async loginName => {
      const result = await identityPool.query(
        'SELECT authority_id AS "authorityId", account_id AS "accountId", login_name AS "loginName", password_algorithm AS "algorithm", password_salt_base64 AS "saltB64", password_hash_base64 AS "passwordHashB64" FROM vnext_control_plane.vnext_read_desktop_password_by_login_name($1)',
        [loginName],
      );
      return result.rows[0] || null;
    },
  });
  const desktopPasswordAuthentication = createDesktopPasswordAuthenticationService({
    phoneVerifier: createWechatPhoneVerifier({ appId: process.env.WECHAT_APPID, appSecret: process.env.WECHAT_APPSECRET }),
    resolveCanonicalAccount: input => canonicalAccount.resolveOrProvision(input),
    verificationEvidenceHash: phoneCode => verificationEvidenceHash(process.env.CLOUD_IDENTITY_TICKET_SECRET, 'wechat-desktop-password-enrollment', phoneCode),
    inspectVerificationToken: token => registration.inspectVerificationToken(token),
    resolveActiveVerifiedPhone: async input => {
      const result = await writerPool.query(
        `SELECT a.authority_id AS "authorityId", a.account_id AS "accountId", vc.normalized_value_hash AS "phoneHmac"
           FROM vnext_control_plane.vnext_accounts a
           JOIN vnext_control_plane.vnext_authorities au ON au.authority_id=a.authority_id AND au.status='active'
           JOIN vnext_control_plane.vnext_verified_contacts vc ON vc.authority_id=a.authority_id AND vc.account_id=a.account_id
          WHERE a.authority_id=$1 AND a.account_id=$2 AND a.status='active'
            AND vc.contact_type='phone' AND vc.verification_state='verified' AND vc.revoked_at IS NULL
          ORDER BY vc.contact_id
          LIMIT 2`,
        [input.authorityId, input.accountId],
      );
      return result.rows.length === 1 ? result.rows[0] : null;
    },
    passwordIdentity: desktopPasswordIdentity,
    issueRegistrationTicket: input => registration.issueVerificationForVerifiedAccount(input),
  });
  const desktopTeacherSelfRegistration = createDesktopTeacherSelfRegistrationService({
    tenantId: process.env.CLOUD_BUSINESS_TENANT_ID || 'default',
    inspectVerificationToken: token => registration.inspectVerificationToken(token),
    registerTeacher: createDesktopTeacherSelfRegistrationRepository({
      query: (text, values) => writerPool.query(text, values),
    }).registerTeacher,
  });
  const desktopVerifiedAccess = createDesktopVerifiedAccessService({
    inspectVerificationToken: token => registration.inspectVerificationToken(token),
    readAccountContext: input => accountRepository.readContext(input),
    readAccountContextByPhoneHmac: input => accountRepository.readContextByPhoneHmac(input),
  });
  const canonicalWechatIdentity = createCanonicalWechatIdentityService({
    wechatVerifier: createWechatIdentityVerifier({ appId: process.env.WECHAT_APPID, appSecret: process.env.WECHAT_APPSECRET }),
    contactHash: (type, value) => verificationEvidenceHash(process.env.CLOUD_IDENTITY_PHONE_PEPPER, `canonical-${type}`, value),
    verificationEvidenceHash: loginCode => verificationEvidenceHash(process.env.CLOUD_MINIAPP_TICKET_SECRET, 'wechat-miniapp-login-code', loginCode),
    resolveByContact: async input => {
      const result = await identityPool.query(
        'SELECT authority_id AS "authorityId", account_id AS "accountId", phone_hash AS "phoneHmac" FROM vnext_control_plane.vnext_read_canonical_account_by_verified_contact($1,$2)',
        [input.contactType, input.contactHash],
      );
      return result.rows[0] || null;
    },
    resolveCanonicalPhone: async phoneCode => {
      const phone = await createWechatPhoneVerifier({ appId: process.env.WECHAT_APPID, appSecret: process.env.WECHAT_APPSECRET })(phoneCode);
      const canonical = await canonicalAccount.resolveOrProvision({
        verifiedPhone: phone,
        verificationEvidenceHash: verificationEvidenceHash(process.env.CLOUD_MINIAPP_TICKET_SECRET, 'wechat-miniapp-phone-code', phoneCode),
      });
      return canonical;
    },
    bind: async input => {
      const result = await identityPool.query(
        'SELECT authority_id AS "authorityId", account_id AS "accountId" FROM vnext_control_plane.vnext_bind_canonical_wechat_identity($1,$2,$3,$4,$5,$6,$7)',
        [input.authorityId, input.accountId, input.openidContactId, input.openidHash, input.unionidContactId, input.unionidHash, input.verificationEvidenceHash],
      );
      return result.rows[0] || null;
    },
    randomId,
  });
  const businessCommandWriter = createBusinessCommandWriter(writerPool);
  const businessScheduleUpdate = createBusinessScheduleUpdate({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessScheduleStudentOverride = createBusinessScheduleStudentOverride({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessScheduleLifecycleMutations = createBusinessScheduleLifecycleMutations({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessFoundationLifecycleMutations = createBusinessFoundationLifecycleMutations({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessSupplementalLifecycleMutations = createBusinessSupplementalLifecycleMutations({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessStudentUpdate = createBusinessStudentUpdate({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessStudentRecordUpdate = createBusinessStudentRecordUpdate({
    query: (text, values) => businessCommandWriter.query(text, values),
  });
  const businessStudentLifecycleMutations = createBusinessStudentLifecycleMutations({ query: (text, values) => businessCommandWriter.query(text, values) });
  const businessTeacherLifecycleMutations = createBusinessTeacherLifecycleMutations({ query: (text, values) => businessCommandWriter.query(text, values) });
  const businessRoomLifecycleMutations = createBusinessRoomLifecycleMutations({ query: (text, values) => businessCommandWriter.query(text, values) });
  const businessCourseLifecycleMutations = createBusinessCourseLifecycleMutations({ query: (text, values) => businessCommandWriter.query(text, values) });
  const readCanonicalByPhoneHmac = createDesktopPairingCanonicalPhoneReader({
    query: (text, values) => writerPool.query(text, values),
  });
  const resolveVerifiedAccount = createDesktopPairingIdentityResolver({
    accountRepository,
    readCanonicalByPhoneHmac,
  });
  return {
    registration,
    desktopCloudIdentity,
    desktopAccountProfile,
    desktopVerifiedAccess,
    desktopPasswordAuthentication,
    studyOwner: {
      accountId: bootstrapAdminAccountId,
      login: BOOTSTRAP_SUPER_ADMIN_PHONE,
      async verify(password) {
        const identity = await desktopPasswordIdentity.verify({ loginType: 'phone', login: BOOTSTRAP_SUPER_ADMIN_PHONE, password }).catch(() => null);
        return identity?.accountId === bootstrapAdminAccountId;
      },
      async active() {
        const result = await writerPool.query(
          `SELECT 1 FROM vnext_control_plane.vnext_accounts a
             JOIN vnext_control_plane.vnext_authorities au ON au.authority_id=a.authority_id AND au.status='active'
             JOIN vnext_control_plane.vnext_role_grants g ON g.authority_id=a.authority_id AND g.account_id=a.account_id
             JOIN vnext_control_plane.vnext_verified_contacts vc ON vc.account_id=a.account_id AND vc.authority_id=a.authority_id
            WHERE a.account_id=$1 AND a.status='active' AND g.role='super_admin' AND g.status='active'
              AND g.starts_at<=now() AND (g.ends_at IS NULL OR g.ends_at>now())
              AND vc.contact_type='phone' AND vc.verification_state='verified' AND vc.revoked_at IS NULL
              AND vc.normalized_value_hash=$2 LIMIT 1`,
          [bootstrapAdminAccountId, hmacPhone(process.env.CLOUD_IDENTITY_PHONE_PEPPER, BOOTSTRAP_SUPER_ADMIN_PHONE)]);
        return result.rows.length === 1;
      },
    },
    desktopTeacherSelfRegistration,
    canonicalAccount,
    canonicalWechatIdentity,
    accountRepository,
    resolveVerifiedAccount,
    roleApplicationQuery: (text, values) => identityPool.query(text, values),
    operationAudits: createOperationAuditRepository({ query: (text, values) => writerPool.query(text, values) }),
    bootstrapAdminAccountId,
    businessCommandWriter,
    businessScheduleUpdate,
    businessScheduleStudentOverride,
    businessScheduleLifecycleMutations,
    businessFoundationLifecycleMutations,
    businessSupplementalLifecycleMutations,
    businessStudentUpdate,
    businessStudentRecordUpdate,
    businessStudentLifecycleMutations,
    businessTeacherLifecycleMutations,
    businessRoomLifecycleMutations,
    businessCourseLifecycleMutations,
    async close() { await Promise.all([identityPool.end(), writerPool.end()]); },
  };
}

function createMiniappCloudAccountFromEnvironment(desktopRuntime) {
  const secrets = [process.env.CLOUD_IDENTITY_PHONE_PEPPER, process.env.CLOUD_MINIAPP_TICKET_SECRET, process.env.WECHAT_APPSECRET];
  if (typeof process.env.WECHAT_APPID !== 'string' || !process.env.WECHAT_APPID.trim()
    || !desktopRuntime || !desktopRuntime.canonicalWechatIdentity || typeof desktopRuntime.bootstrapAdminAccountId !== 'string' || !desktopRuntime.bootstrapAdminAccountId.trim()
    || secrets.some(value => typeof value !== 'string' || value.length < 24)) return null;
  return createMiniappCloudAccountService({
    now: () => new Date(),
    bootstrapAdminAccountId: desktopRuntime.bootstrapAdminAccountId,
    canonicalWechatIdentity: desktopRuntime.canonicalWechatIdentity,
    accountRepository: desktopRuntime.accountRepository,
    ticketSecret: process.env.CLOUD_MINIAPP_TICKET_SECRET,
  });
}

const desktopRuntime = createDesktopRegistrationFromEnvironment();
const miniappCloudAccount = createMiniappCloudAccountFromEnvironment(desktopRuntime);
const miniappRoleApplications = miniappCloudAccount
  ? createMiniappRoleApplicationService({
    now: () => new Date(),
    randomId: prefix => `${prefix}-${require('crypto').randomUUID()}`,
    phoneHash: phone => hmacPhone(process.env.CLOUD_IDENTITY_PHONE_PEPPER, phone),
    cloudAccount: miniappCloudAccount,
    repository: createMiniappRoleApplicationRepository({
      query: desktopRuntime.roleApplicationQuery,
      tenantId: process.env.CLOUD_BUSINESS_TENANT_ID || 'default',
    }),
  })
  : null;
const miniappArtifactDeliveries = createMiniappArtifactDeliveryRepository({
  query: (text, values) => pool.query(text, values),
});
const questionAssetDeliveries = createQuestionAssetDeliveryRepository({
  query: (text, values) => pool.query(text, values),
});
const paperExportMediaResolver = createPaperExportMediaResolver({ questionAssetDeliveries });
const storageAgent = createStorageAgentRuntimeFromEnvironment({
  env: process.env,
  query: (text, values) => pool.query(text, values),
  artifactDeliveries: miniappArtifactDeliveries,
  questionAssetDeliveries,
});
const questionAuthority = createQuestionAuthorityRuntime({
  query: (text, values) => pool.query(text, values),
  transaction: questionCommandTransaction,
});
const questionImportTasks = createQuestionImportTaskRepository({
  query: (text, values) => pool.query(text, values),
  storageAgentId: process.env.CLOUD_STORAGE_AGENT_ID,
});
const paperExportTasks = createPaperExportTaskRepository({
  query: (text, values) => pool.query(text, values),
});
const personalAssetImports = createPersonalAssetImportRepository({ transaction: questionCommandTransaction });
const billArchiveKey = process.env.CLOUD_BILL_ARCHIVE_KEY ? Buffer.from(process.env.CLOUD_BILL_ARCHIVE_KEY, 'base64') : null;
const billArchiveTransfers = billArchiveKey && storageAgent ? createBillNasArchive({
  metadata: createBillNasMetadataRepository({ query: (text, values) => pool.query(text, values) }),
}) : null;
const billSourceArchive = billArchiveTransfers ? createBillSourceArchive({ key: billArchiveKey, storage: billArchiveTransfers }) : undefined;
const fundNavService = require('./src/fundNavService').createFundNavService();
const personalFinance = createPersonalFinanceRepository({ query: (text, values) => pool.query(text, values), transaction: questionCommandTransaction, parseBillFile, archiveSource: billSourceArchive, fundNavService });
const billMailbox = process.env.CLOUD_BILL_MAIL_API_KEY && process.env.CLOUD_BILL_MAIL_INBOX_ID && process.env.CLOUD_BILL_MAIL_OWNER_ACCOUNT_ID
  ? (process.env.CLOUD_BILL_MAIL_TRANSPORT === 'imap' ? createImapBillMailbox : createBillMailbox)({ ownerAccountId: process.env.CLOUD_BILL_MAIL_OWNER_ACCOUNT_ID, inboxId: process.env.CLOUD_BILL_MAIL_INBOX_ID, apiKey: process.env.CLOUD_BILL_MAIL_API_KEY, parseBillFile, downloadHosts: (process.env.CLOUD_BILL_MAIL_DOWNLOAD_HOSTS || '').split(',').map(value => value.trim()).filter(Boolean) }) : null;
function configuredStorageAgentKeyFingerprint(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 4096) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (!bytes.length || bytes.toString('base64url') !== value) return null;
  return require('crypto').createHash('sha256').update(bytes).digest('hex');
}
const storageAgentKeyFingerprint = configuredStorageAgentKeyFingerprint(process.env.CLOUD_STORAGE_AGENT_PUBLIC_KEY);
const encryptedStorageRelay = storageAgentKeyFingerprint
  ? createEncryptedStorageRelayRepository({ query: (text, values) => pool.query(text, values) })
  : null;
const paperExportArtifactRepository = storageAgentKeyFingerprint
  ? createPaperExportArtifactRepository({ query: (text, values) => pool.query(text, values), agentPublicKey: process.env.CLOUD_STORAGE_AGENT_PUBLIC_KEY })
  : null;
const paperExportWorker = process.env.CLOUD_PAPER_EXPORT_WORKER_ENABLED === '1' && paperExportArtifactRepository
  ? createPaperExportWorkerRuntime({
    processor: createPaperExportTaskProcessor({
      tasks: paperExportTasks,
      render: async input => { await app.locals.financeProjectionService?.releaseIdle?.(); return renderPaperExport(input); },
      mediaResolver: paperExportMediaResolver,
      archiveArtifact: input => paperExportArtifactRepository.archive(input),
    }),
    log: message => console.error(message),
    canRun: () => !app.locals.financeProjectionService?.isBusy?.(),
  })
  : null;
const desktopLoginCode = desktopRuntime?.registration
  ? createWechatMiniappCodeService({
    appId: process.env.WECHAT_APPID,
    appSecret: process.env.WECHAT_APPSECRET,
    envVersion: process.env.WECHAT_MINIAPP_LOGIN_ENV_VERSION || 'release',
    fetchImpl: fetch,
    now: () => new Date(),
  })
  : null;
const desktopPairing = desktopRuntime?.registration && desktopRuntime?.canonicalWechatIdentity && desktopLoginCode
  ? createDesktopPairingService({
    now: () => new Date(),
    randomId: prefix => `${prefix}-${require('crypto').randomUUID()}`,
    resolveWechatIdentity: async input => {
      const identity = await desktopRuntime.canonicalWechatIdentity.resolveOrBind(input);
      return { authorityId: identity.authorityId, accountId: identity.accountId, phoneHmac: identity.phoneHmac };
    },
    resolveVerifiedAccount: input => desktopRuntime.resolveVerifiedAccount(input),
    issueVerificationForVerifiedAccount: input => desktopRuntime.registration.issueVerificationForVerifiedAccount(input),
    inspectVerificationToken: token => desktopRuntime.registration.inspectVerificationToken(token),
    generateLoginCode: input => desktopLoginCode.generateDesktopLoginCode(input),
  })
  : null;
const app = createCloudBusinessApp({
  operationAudits: desktopRuntime?.operationAudits || null,
  operationAuditsRequired: true,
  query: (text, values) => pool.query(text, values),
  releaseVersion: version,
  businessCommandWriter: desktopRuntime?.businessCommandWriter || null,
  businessScheduleUpdate: desktopRuntime?.businessScheduleUpdate || null,
  businessScheduleStudentOverride: desktopRuntime?.businessScheduleStudentOverride || null,
  businessScheduleLifecycleMutations: desktopRuntime?.businessScheduleLifecycleMutations || null,
  businessFoundationLifecycleMutations: desktopRuntime?.businessFoundationLifecycleMutations || null,
  businessSupplementalLifecycleMutations: desktopRuntime?.businessSupplementalLifecycleMutations || null,
  businessStudentUpdate: desktopRuntime?.businessStudentUpdate || null,
  businessStudentRecordUpdate: desktopRuntime?.businessStudentRecordUpdate || null,
  businessStudentLifecycleMutations: desktopRuntime?.businessStudentLifecycleMutations || null,
  businessTeacherLifecycleMutations: desktopRuntime?.businessTeacherLifecycleMutations || null,
  businessRoomLifecycleMutations: desktopRuntime?.businessRoomLifecycleMutations || null,
  businessCourseLifecycleMutations: desktopRuntime?.businessCourseLifecycleMutations || null,
  desktopRegistration: desktopRuntime?.registration || null,
  desktopAccountProfile: desktopRuntime?.desktopAccountProfile || null,
  desktopVerifiedAccess: desktopRuntime?.desktopVerifiedAccess || null,
  desktopTeacherSelfRegistration: desktopRuntime?.desktopTeacherSelfRegistration || null,
  desktopPasswordAuthentication: desktopRuntime?.desktopPasswordAuthentication || null,
  studyOwner: desktopRuntime?.studyOwner || null,
  desktopCloudIdentity: desktopRuntime?.desktopCloudIdentity || null,
  miniappCloudAccount,
  miniappRoleApplications,
  miniappArtifactDeliveries,
  questionAssetDeliveries,
  personalAssetImports,
  personalFinance,
  financeMaterializations: require('./src/financeMaterializationRepository').createFinanceMaterializationRepository({ query: (text, values) => pool.query(text, values), rulesVersion: require('./src/financeMaterializationService').financeRulesVersion() }),
  financeWorkAllowed: () => !paperExportWorker?.isRunning(),
  billArchiveTransfers,
  billMailbox,
  storageAgent,
  questionAuthority,
  questionImportTasks,
  paperExportTasks,
  encryptedStorageRelay,
  storageAgentKeyFingerprint,
  storageAgentPublicKey: storageAgentKeyFingerprint ? process.env.CLOUD_STORAGE_AGENT_PUBLIC_KEY : null,
  desktopPairing,
  businessTenantId: process.env.CLOUD_BUSINESS_TENANT_ID || 'default',
});
const server = app.listen(port, '0.0.0.0', () => console.log(`cloud business API listening on ${port}`));
paperExportWorker?.start();

async function shutdown() {
  app.locals.financeProjectionService?.dispose();
  paperExportWorker?.stop();
  server.close(async () => {
    await pool.end();
    if (desktopRuntime) await desktopRuntime.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
