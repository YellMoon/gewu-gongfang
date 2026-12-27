const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const VAULT_VERSION = 3;
const LEGACY_PASSWORD_VAULT_VERSION = 2;
const PRIVATE_PAYLOAD_VERSION = 1;
const LEGACY_SCRYPT_N = 16384;
const LEGACY_SCRYPT_R = 8;
const LEGACY_SCRYPT_P = 1;
const LEGACY_SCRYPT_KEY_LENGTH = 32;
const RECENT_UNLOCK_MS = 2 * 60 * 1000;
const OFFLINE_LOGIN_KDF = Object.freeze({ N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const OFFLINE_LEASE_MAX_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_ENVELOPE_BYTES = 256 * 1024;
const ROLE_SET = new Set(['visitor', 'super_admin', 'teacher', 'student']);
const DEVICE_KIND_SET = new Set(['desktop-client']);
const LEGACY_PRIMARY_HOST_DEVICE_KIND_SET = new Set(['primary-host']);
const CLOUD_OFFLINE_LEASE_PUBLIC_KEYS_B64 = Object.freeze([
  'MCowBQYDK2VwAyEAdHtPZNmNeiLxZgrr7u5TlhUQPY32IRFZm2jhRABGthY=',
  'MCowBQYDK2VwAyEAGY4DlhDvEsOwR7mXM23i+P+lT2n0ZVXKVQXbSZfFR/c=',
]);
const FORBIDDEN_PERSISTED_KEYS = new Set([
  'password',
  'privatekey',
  'private_key',
  'token',
  'accesstoken',
  'access_token',
  'refreshtoken',
  'refresh_token',
  'challengesecret',
  'challenge_secret',
  'phonecode',
  'phone_code',
  'wechatcode',
  'wechat_code',
  'recoveryfactor',
  'recovery_factor',
]);

function vaultError(code, cause) {
  const error = new Error(code);
  error.code = code;
  if (cause) error.cause = cause;
  return error;
}

function recoveryBackupPath(filePath, now, fsImpl) {
  const stamp = currentDate(now).toISOString().replace(/[^0-9A-Za-z]/g, '');
  const extension = path.extname(filePath);
  const stem = extension ? filePath.slice(0, -extension.length) : filePath;
  for (let index = 0; index < 100; index += 1) {
    const suffix = index === 0 ? '' : `-${index}`;
    const candidate = `${stem}.unreadable-${stamp}${suffix}${extension}`;
    if (!fsImpl.existsSync(candidate)) return candidate;
  }
  throw vaultError('DESKTOP_IDENTITY_VAULT_RECOVERY_BACKUP_CONFLICT');
}

function recoverUnreadableDesktopIdentityVault({
  filePath,
  fsImpl = fs,
  now = () => new Date(),
} = {}) {
  if (!filePath || !fsImpl.existsSync(filePath)) return null;
  const backupPath = recoveryBackupPath(filePath, now, fsImpl);
  try {
    // Move, rather than delete or decrypt, the unreadable encrypted envelope.
    // It remains available for forensic recovery while the active path becomes
    // available for the next cloud login.
    fsImpl.renameSync(filePath, backupPath);
    return backupPath;
  } catch (error) {
    throw vaultError('DESKTOP_IDENTITY_VAULT_RECOVERY_FAILED', error);
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function stringField(value, code, maxLength = 256) {
  const normalized = String(value || '').trim();
  if (!normalized || normalized.length > maxLength) throw vaultError(code);
  return normalized;
}

function optionalString(value, maxLength = 256) {
  if (value == null || value === '') return null;
  const normalized = String(value).trim();
  if (!normalized || normalized.length > maxLength) throw vaultError('DESKTOP_IDENTITY_VAULT_DATA_INVALID');
  return normalized;
}

function safeInteger(value, code) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw vaultError(code);
  return number;
}

function isoTimestamp(value, code) {
  const normalized = String(value || '').trim();
  if (!normalized || !Number.isFinite(Date.parse(normalized))) throw vaultError(code);
  return normalized;
}

function currentDate(now) {
  const value = now();
  const date = value instanceof Date ? new Date(value) : new Date(value);
  if (!Number.isFinite(date.getTime())) throw vaultError('DESKTOP_IDENTITY_VAULT_CLOCK_INVALID');
  return date;
}

function cloneJson(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function assertNoForbiddenSecrets(value, seen = new Set()) {
  if (value == null || typeof value !== 'object') return;
  if (seen.has(value)) throw vaultError('DESKTOP_IDENTITY_VAULT_DATA_INVALID');
  seen.add(value);
  for (const [key, nested] of Object.entries(value)) {
    if (FORBIDDEN_PERSISTED_KEYS.has(String(key).toLowerCase())) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_FORBIDDEN_SECRET');
    }
    assertNoForbiddenSecrets(nested, seen);
  }
  seen.delete(value);
}

function fingerprintPublicKey(publicKey) {
  let key;
  try {
    key = crypto.createPublicKey(publicKey);
  } catch (error) {
    throw vaultError('DESKTOP_IDENTITY_PUBLIC_KEY_INVALID', error);
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw vaultError('DESKTOP_IDENTITY_PUBLIC_KEY_INVALID');
  }
  return sha256(key.export({ type: 'spki', format: 'der' }));
}

function normalizePublicIdentity(value = {}, allowedDeviceKinds = DEVICE_KIND_SET) {
  const deviceId = stringField(value.deviceId, 'DESKTOP_IDENTITY_DEVICE_ID_INVALID', 128);
  if (!/^[A-Za-z0-9._:-]+$/.test(deviceId)) {
    throw vaultError('DESKTOP_IDENTITY_DEVICE_ID_INVALID');
  }
  const deviceName = String(value.deviceName || 'This device').trim().slice(0, 128);
  if (!deviceName) throw vaultError('DESKTOP_IDENTITY_DEVICE_NAME_INVALID');
  const deviceKind = String(value.deviceKind || 'desktop-client').trim();
  if (!allowedDeviceKinds.has(deviceKind)) throw vaultError('DESKTOP_IDENTITY_DEVICE_KIND_INVALID');
  const publicKey = stringField(value.publicKey, 'DESKTOP_IDENTITY_PUBLIC_KEY_INVALID', 4096);
  const keyFingerprint = stringField(
    value.keyFingerprint,
    'DESKTOP_IDENTITY_KEY_FINGERPRINT_INVALID',
    64
  ).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(keyFingerprint)
    || fingerprintPublicKey(publicKey) !== keyFingerprint) {
    throw vaultError('DESKTOP_IDENTITY_KEY_FINGERPRINT_INVALID');
  }
  return Object.freeze({ deviceId, deviceName, deviceKind, publicKey, keyFingerprint });
}

function normalizeLegacyPasswordPublicIdentity(value) {
  try {
    return normalizePublicIdentity(value);
  } catch (error) {
    if (error?.code !== 'DESKTOP_IDENTITY_DEVICE_KIND_INVALID'
      || String(value?.deviceKind || '').trim() !== 'primary-host') {
      throw error;
    }
    return normalizePublicIdentity(value, LEGACY_PRIMARY_HOST_DEVICE_KIND_SET);
  }
}

function normalizeLegacyPasswordKdf(value = {}) {
  if (value.algorithm !== 'scrypt'
    || Number(value.N) !== LEGACY_SCRYPT_N
    || Number(value.r) !== LEGACY_SCRYPT_R
    || Number(value.p) !== LEGACY_SCRYPT_P
    || Number(value.keyLength) !== LEGACY_SCRYPT_KEY_LENGTH) {
    throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
  }
  const salt = String(value.salt || '');
  const decoded = Buffer.from(salt, 'base64');
  if (decoded.length !== 16 || decoded.toString('base64') !== salt) {
    throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
  }
  return Object.freeze({
    algorithm: 'scrypt',
    salt,
    N: LEGACY_SCRYPT_N,
    r: LEGACY_SCRYPT_R,
    p: LEGACY_SCRYPT_P,
    keyLength: LEGACY_SCRYPT_KEY_LENGTH,
  });
}

function normalizeLegacyPasswordCipher(value = {}) {
  if (value.algorithm !== 'aes-256-gcm') {
    throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
  }
  const iv = Buffer.from(String(value.iv || ''), 'base64');
  const tag = Buffer.from(String(value.tag || ''), 'base64');
  const ciphertext = Buffer.from(String(value.ciphertext || ''), 'base64');
  if (iv.length !== 12 || tag.length !== 16 || !ciphertext.length
    || ciphertext.length > MAX_ENVELOPE_BYTES) {
    throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
  }
  return Object.freeze({
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  });
}

function publicIdentityFromKeyPair(input, keyPair) {
  const publicKey = keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  return normalizePublicIdentity({
    deviceId: input.deviceId,
    deviceName: input.deviceName,
    deviceKind: input.deviceKind,
    publicKey,
    keyFingerprint: fingerprintPublicKey(publicKey),
  });
}

function normalizeAuthorization(value, publicIdentity) {
  if (!value || typeof value !== 'object') throw vaultError('DESKTOP_IDENTITY_AUTHORIZATION_INVALID');
  assertNoForbiddenSecrets(value);
  const authorization = {
    id: stringField(value.id, 'DESKTOP_IDENTITY_AUTHORIZATION_INVALID', 128),
    deviceId: stringField(value.deviceId, 'DESKTOP_IDENTITY_AUTHORIZATION_INVALID', 128),
    deviceName: optionalString(value.deviceName, 128) || publicIdentity.deviceName,
    deviceKind: optionalString(value.deviceKind, 64) || publicIdentity.deviceKind,
    userId: stringField(value.userId, 'DESKTOP_IDENTITY_AUTHORIZATION_INVALID', 128),
    keyFingerprint: stringField(
      value.keyFingerprint,
      'DESKTOP_IDENTITY_AUTHORIZATION_INVALID',
      64
    ).toLowerCase(),
    status: stringField(value.status, 'DESKTOP_IDENTITY_AUTHORIZATION_INVALID', 32),
    authorizationSource: optionalString(value.authorizationSource, 64) || 'wechat_phone',
    credentialVersion: safeInteger(
      value.credentialVersion,
      'DESKTOP_IDENTITY_AUTHORIZATION_INVALID'
    ),
    lastPhoneVerifiedAt: isoTimestamp(
      value.lastPhoneVerifiedAt,
      'DESKTOP_IDENTITY_AUTHORIZATION_INVALID'
    ),
    phoneReverifyDueAt: isoTimestamp(
      value.phoneReverifyDueAt,
      'DESKTOP_IDENTITY_AUTHORIZATION_INVALID'
    ),
  };
  if (authorization.status !== 'active'
    || !['desktop_password', 'wechat_phone', 'single_user_local_bootstrap', 'single_user_pairing']
      .includes(authorization.authorizationSource)
    || authorization.deviceId !== publicIdentity.deviceId
    || authorization.deviceKind !== publicIdentity.deviceKind
    || authorization.keyFingerprint !== publicIdentity.keyFingerprint
    || Date.parse(authorization.phoneReverifyDueAt) <= Date.parse(authorization.lastPhoneVerifiedAt)) {
    throw vaultError('DESKTOP_IDENTITY_AUTHORIZATION_MISMATCH');
  }
  return Object.freeze(authorization);
}

function normalizeProfile(value, authorization) {
  if (!value || typeof value !== 'object') throw vaultError('DESKTOP_IDENTITY_PROFILE_INVALID');
  assertNoForbiddenSecrets(value);
  const userId = stringField(
    value.userId || value.user?.id,
    'DESKTOP_IDENTITY_PROFILE_INVALID',
    128
  );
  if (userId !== authorization.userId) throw vaultError('DESKTOP_IDENTITY_PROFILE_MISMATCH');
  const eligibleRoles = Array.isArray(value.eligibleRoles)
    ? [...new Set(value.eligibleRoles.map(role => String(role || '').trim()))]
    : [];
  if (!eligibleRoles.length || eligibleRoles.some(role => !ROLE_SET.has(role))) {
    throw vaultError('DESKTOP_IDENTITY_PROFILE_INVALID');
  }
  const activeRole = stringField(value.activeRole, 'DESKTOP_IDENTITY_PROFILE_INVALID', 32);
  if (!eligibleRoles.includes(activeRole)) throw vaultError('DESKTOP_IDENTITY_PROFILE_MISMATCH');
  const teacherId = optionalString(value.teacherId, 128);
  const studentId = optionalString(value.studentId, 128);
  if ((activeRole === 'teacher' && !teacherId) || (activeRole === 'student' && !studentId)) {
    throw vaultError('DESKTOP_IDENTITY_PROFILE_MISMATCH');
  }
  return Object.freeze({
    userId,
    user: Object.freeze({
      id: userId,
      name: String(value.user?.name || '').trim().slice(0, 128),
    }),
    eligibleRoles: Object.freeze(eligibleRoles),
    activeRole,
    teacherId: activeRole === 'teacher' ? teacherId : null,
    studentId: activeRole === 'student' ? studentId : null,
  });
}

function offlineLeaseSignaturePayload(lease) {
  return JSON.stringify({
    v: lease.v,
    id: lease.id,
    userId: lease.userId,
    deviceId: lease.deviceId,
    authorizationId: lease.authorizationId,
    credentialVersion: lease.credentialVersion,
    eligibleRoles: lease.eligibleRoles,
    activeRole: lease.activeRole,
    teacherId: lease.teacherId,
    studentId: lease.studentId,
    issuedAt: lease.issuedAt,
    expiresAt: lease.expiresAt,
    scope: lease.scope,
  });
}

const OFFLINE_LEASE_FIELDS = new Set([
  'v',
  'id',
  'userId',
  'deviceId',
  'authorizationId',
  'credentialVersion',
  'eligibleRoles',
  'activeRole',
  'teacherId',
  'studentId',
  'issuedAt',
  'expiresAt',
  'scope',
  'signature',
]);

function resolveOfflineLeasePublicKeys(value) {
  try {
    const configured = value == null
      ? CLOUD_OFFLINE_LEASE_PUBLIC_KEYS_B64.map(key => ({
        key: Buffer.from(key, 'base64'),
        format: 'der',
        type: 'spki',
      }))
      : (Array.isArray(value) ? value : [value]);
    if (configured.length < 1 || configured.length > 4) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_CONFIG_REQUIRED');
    }
    const keys = configured.map(candidate => (
      candidate && candidate.type === 'public' && candidate.asymmetricKeyType === 'ed25519'
        ? candidate
        : crypto.createPublicKey(candidate)
    ));
    if (keys.some(key => key.type !== 'public' || key.asymmetricKeyType !== 'ed25519')) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_CONFIG_REQUIRED');
    }
    return Object.freeze(keys);
  } catch (error) {
    if (error?.code === 'DESKTOP_IDENTITY_VAULT_CONFIG_REQUIRED') throw error;
    throw vaultError('DESKTOP_IDENTITY_VAULT_CONFIG_REQUIRED', error);
  }
}

function normalizeOfflineLease(value, profile, authorization, offlineLeasePublicKeys) {
  if (value == null) return null;
  if (!value || typeof value !== 'object') throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  assertNoForbiddenSecrets(value);
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch (error) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID', error);
  }
  if (!serialized || Buffer.byteLength(serialized, 'utf8') > 64 * 1024) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  }
  const parsed = JSON.parse(serialized);
  if (Object.keys(parsed).some(field => !OFFLINE_LEASE_FIELDS.has(field))) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  }
  const issuedAt = isoTimestamp(parsed.issuedAt, 'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  const expiresAt = isoTimestamp(parsed.expiresAt, 'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  const eligibleRoles = Array.isArray(parsed.eligibleRoles)
    ? [...new Set(parsed.eligibleRoles.map(role => String(role || '').trim()).filter(Boolean))]
    : [];
  const activeRole = stringField(
    parsed.activeRole,
    'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID',
    32
  );
  const scope = parsed.scope && typeof parsed.scope === 'object' && !Array.isArray(parsed.scope)
    ? cloneJson(parsed.scope)
    : null;
  const lease = {
    v: parsed.v,
    id: stringField(parsed.id, 'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID', 256),
    userId: stringField(parsed.userId, 'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID', 128),
    deviceId: stringField(parsed.deviceId, 'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID', 128),
    authorizationId: stringField(
      parsed.authorizationId,
      'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID',
      128
    ),
    credentialVersion: safeInteger(
      parsed.credentialVersion,
      'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID'
    ),
    eligibleRoles,
    activeRole,
    teacherId: optionalString(parsed.teacherId, 128),
    studentId: optionalString(parsed.studentId, 128),
    signature: stringField(parsed.signature, 'DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID', 512),
    issuedAt,
    expiresAt,
    scope,
  };
  if (Date.parse(expiresAt) <= Date.parse(issuedAt)
    || Date.parse(expiresAt) - Date.parse(issuedAt) > OFFLINE_LEASE_MAX_MS
    || (lease.v !== 2 && Date.parse(expiresAt) > Date.parse(authorization.phoneReverifyDueAt))
    || lease.userId !== profile.userId
    || lease.deviceId !== authorization.deviceId
    || lease.authorizationId !== authorization.id
    || lease.credentialVersion !== authorization.credentialVersion
    || eligibleRoles.length !== profile.eligibleRoles.length
    || eligibleRoles.some((role, index) => role !== profile.eligibleRoles[index])
    || !eligibleRoles.includes(activeRole)
    || activeRole !== profile.activeRole
    || !scope
    || scope.kind !== activeRole) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  }
  if (![1, 2].includes(lease.v) || !/^[A-Za-z0-9_-]{80,100}$/u.test(lease.signature)
    || !offlineLeasePublicKeys.some(publicKey => crypto.verify(
      null,
      Buffer.from(offlineLeaseSignaturePayload(lease), 'utf8'),
      publicKey,
      Buffer.from(lease.signature, 'base64url')
    ))) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  }
  if (activeRole === 'teacher'
    && (lease.teacherId !== profile.teacherId || scope.teacherId !== profile.teacherId)) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  }
  if (activeRole === 'student'
    && (lease.studentId !== profile.studentId || scope.studentId !== profile.studentId)) {
    throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_INVALID');
  }
  return Object.freeze(lease);
}

function normalizeAuthorityContext(value, profile, authorization) {
  if (value == null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw vaultError('DESKTOP_AUTHORITY_CONTEXT_INVALID');
  }
  assertNoForbiddenSecrets(value);
  const issuedAt = isoTimestamp(value.lease?.issuedAt, 'DESKTOP_AUTHORITY_CONTEXT_INVALID');
  const expiresAt = isoTimestamp(value.lease?.expiresAt, 'DESKTOP_AUTHORITY_CONTEXT_INVALID');
  const context = {
    userId: stringField(value.userId, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 128),
    deviceId: stringField(value.deviceId, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 128),
    authorityId: stringField(value.authorityId, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 128),
    hostEpochId: stringField(value.hostEpochId, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 128),
    hostGeneration: safeInteger(value.hostGeneration, 'DESKTOP_AUTHORITY_CONTEXT_INVALID'),
    hostPublicKey: stringField(value.hostPublicKey, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 8192),
    grant: Object.freeze({
      id: stringField(value.grant?.id, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 128),
      version: safeInteger(value.grant?.version, 'DESKTOP_AUTHORITY_CONTEXT_INVALID'),
    }),
    lease: Object.freeze({
      id: stringField(value.lease?.id, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 128),
      activeRole: stringField(value.lease?.activeRole, 'DESKTOP_AUTHORITY_CONTEXT_INVALID', 32),
      issuedAt,
      expiresAt,
    }),
  };
  if (context.userId !== authorization.userId
    || context.deviceId !== authorization.deviceId
    || context.lease.activeRole !== profile.activeRole
    || Date.parse(expiresAt) <= Date.parse(issuedAt)
    || Date.parse(expiresAt) - Date.parse(issuedAt) > OFFLINE_LEASE_MAX_MS) {
    throw vaultError('DESKTOP_AUTHORITY_CONTEXT_INVALID');
  }
  return Object.freeze(context);
}

function desktopDeviceSessionSigningPayload({
  challengeId,
  authorizationId,
  deviceId,
  credentialVersion,
  nonce,
  nonceIssuedAt,
} = {}) {
  const normalizedChallengeId = stringField(
    challengeId,
    'DESKTOP_SESSION_NONCE_PAYLOAD_INVALID',
    128
  );
  const normalizedAuthorizationId = stringField(
    authorizationId,
    'DESKTOP_SESSION_NONCE_PAYLOAD_INVALID',
    128
  );
  const normalizedDeviceId = stringField(deviceId, 'DESKTOP_SESSION_NONCE_PAYLOAD_INVALID', 128);
  const normalizedNonce = stringField(nonce, 'DESKTOP_SESSION_NONCE_PAYLOAD_INVALID', 1024);
  const version = safeInteger(credentialVersion, 'DESKTOP_SESSION_NONCE_PAYLOAD_INVALID');
  const normalizedIssuedAt = isoTimestamp(
    nonceIssuedAt,
    'DESKTOP_SESSION_NONCE_PAYLOAD_INVALID'
  );
  return [
    'gewu-desktop-session-v2',
    normalizedChallengeId,
    normalizedAuthorizationId,
    normalizedDeviceId,
    String(version),
    normalizedIssuedAt,
    sha256(normalizedNonce),
  ].join('\n');
}

function desktopRoleElevationSigningPayload({
  sessionId,
  deviceId,
  activeRole,
  sessionVersion,
  elevationIssuedAt,
} = {}) {
  const normalizedSessionId = stringField(
    sessionId,
    'DESKTOP_ROLE_ELEVATION_PAYLOAD_INVALID',
    128
  );
  const normalizedDeviceId = stringField(
    deviceId,
    'DESKTOP_ROLE_ELEVATION_PAYLOAD_INVALID',
    128
  );
  const normalizedRole = stringField(
    activeRole,
    'DESKTOP_ROLE_ELEVATION_PAYLOAD_INVALID',
    32
  );
  if (!ROLE_SET.has(normalizedRole)) throw vaultError('DESKTOP_ROLE_ELEVATION_PAYLOAD_INVALID');
  const version = safeInteger(sessionVersion, 'DESKTOP_ROLE_ELEVATION_PAYLOAD_INVALID');
  const issuedAt = isoTimestamp(
    elevationIssuedAt,
    'DESKTOP_ROLE_ELEVATION_PAYLOAD_INVALID'
  );
  return [
    'gewu-desktop-role-elevation-v1',
    normalizedSessionId,
    normalizedDeviceId,
    normalizedRole,
    String(version),
    issuedAt,
  ].join('\n');
}

function normalizeOfflineLoginCredentials(value) {
  const login = typeof value?.login === 'string' ? value.login.trim() : '';
  if (!['phone', 'account_name'].includes(value?.loginType) || !login || login.length > 256
    || typeof value?.password !== 'string' || !value.password || value.password.length > 1024) {
    throw vaultError('DESKTOP_PASSWORD_VERIFICATION_INPUT_INVALID');
  }
  return { loginType: value.loginType, login, password: value.password };
}

function normalizeOfflineLoginVerifier(value, userId) {
  if (value == null) return null;
  if (value.v !== 1 || value.userId !== userId || !['phone', 'account_name'].includes(value.loginType)
    || typeof value.login !== 'string' || !value.login || value.login !== value.login.trim() || value.login.length > 256
    || typeof value.salt !== 'string' || !/^[0-9a-f]{64}$/u.test(value.salt)
    || typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/u.test(value.digest)) {
    throw vaultError('DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED');
  }
  return Object.freeze({ v: 1, userId, loginType: value.loginType, login: value.login, salt: value.salt, digest: value.digest });
}

function createOfflineLoginVerifier(input, userId) {
  const credentials = normalizeOfflineLoginCredentials(input);
  const salt = crypto.randomBytes(32);
  const derived = crypto.scryptSync(credentials.password, salt, 32, OFFLINE_LOGIN_KDF);
  const verifier = { v: 1, userId, loginType: credentials.loginType, login: credentials.login, salt: salt.toString('hex'), digest: derived.toString('hex') };
  derived.fill(0);
  return normalizeOfflineLoginVerifier(verifier, userId);
}

function createDesktopIdentityVault({
  filePath,
  legacyFilePath = null,
  safeStorage,
  offlineLeasePublicKey = null,
  fsImpl = fs,
  now = () => new Date(),
  delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
} = {}) {
  if (!filePath || !safeStorage || typeof safeStorage.isEncryptionAvailable !== 'function') {
    throw vaultError('DESKTOP_IDENTITY_VAULT_CONFIG_REQUIRED');
  }
  const verifiedOfflineLeasePublicKeys = resolveOfflineLeasePublicKeys(offlineLeasePublicKey);

  let pendingRegistration = null;
  let unlockedSecret = null;
  let lastUnlockedAt = null;
  let unlockFailures = 0;
  let offlineLoginAuthenticated = false;

  function assertEncryptionAvailable() {
    if (!safeStorage.isEncryptionAvailable()) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_ENCRYPTION_UNAVAILABLE');
    }
  }

  function readEnvelope() {
    if (!fsImpl.existsSync(filePath)) throw vaultError('DESKTOP_IDENTITY_VAULT_NOT_FOUND');
    assertEncryptionAvailable();
    let raw;
    let parsed;
    try {
      raw = fsImpl.readFileSync(filePath);
      if (!raw.length || raw.length > MAX_ENVELOPE_BYTES) {
        throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
      }
      const decrypted = safeStorage.decryptString(raw);
      if (Buffer.byteLength(decrypted, 'utf8') > MAX_ENVELOPE_BYTES) {
        throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
      }
      parsed = JSON.parse(decrypted);
    } catch (error) {
      if (error?.code === 'DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID') throw error;
      throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID', error);
    }
    if (!parsed || typeof parsed !== 'object') {
      throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
    }
    if (Number(parsed.version) === LEGACY_PASSWORD_VAULT_VERSION) {
      return Object.freeze({
        version: LEGACY_PASSWORD_VAULT_VERSION,
        legacyPasswordVault: true,
        publicIdentity: normalizeLegacyPasswordPublicIdentity(parsed.publicIdentity),
        kdf: normalizeLegacyPasswordKdf(parsed.kdf),
        cipher: normalizeLegacyPasswordCipher(parsed.cipher),
      });
    }
    if (Number(parsed.version) !== VAULT_VERSION) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_ENVELOPE_INVALID');
    }
    const publicIdentity = normalizePublicIdentity(parsed.publicIdentity);
    return Object.freeze({
      version: VAULT_VERSION,
      publicIdentity,
      secret: normalizePrivatePayload(parsed.payload, { publicIdentity }),
    });
  }

  function writeEnvelope(envelope) {
    assertEncryptionAvailable();
    const temporary = `${filePath}.tmp`;
    try {
      const protectedBytes = safeStorage.encryptString(JSON.stringify(envelope));
      fsImpl.mkdirSync(path.dirname(filePath), { recursive: true });
      fsImpl.writeFileSync(temporary, protectedBytes, { mode: 0o600 });
      fsImpl.renameSync(temporary, filePath);
    } catch (error) {
      try {
        if (fsImpl.existsSync(temporary)) fsImpl.unlinkSync(temporary);
      } catch (_cleanupError) {
        // Best effort only; never remove or replace the prior committed envelope.
      }
      throw vaultError('DESKTOP_IDENTITY_VAULT_WRITE_FAILED', error);
    }
  }

  function privateKeyForSecret(secret) {
    let privateKey;
    try {
      privateKey = crypto.createPrivateKey(secret.privateKey);
    } catch (error) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED', error);
    }
    if (privateKey.asymmetricKeyType !== 'ed25519') {
      throw vaultError('DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED');
    }
    const derivedPublicKey = crypto.createPublicKey(privateKey);
    const derivedFingerprint = sha256(derivedPublicKey.export({ type: 'spki', format: 'der' }));
    if (derivedFingerprint !== secret.publicIdentity.keyFingerprint) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED');
    }
    return privateKey;
  }

  function normalizePrivatePayload(value, envelope) {
    if (!value || Number(value.version) !== PRIVATE_PAYLOAD_VERSION) {
      throw vaultError('DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED');
    }
    const publicIdentity = normalizePublicIdentity(value.publicIdentity);
    for (const field of ['deviceId', 'deviceName', 'deviceKind', 'publicKey', 'keyFingerprint']) {
      if (publicIdentity[field] !== envelope.publicIdentity[field]) {
        throw vaultError('DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED');
      }
    }
    const privateKey = stringField(
      value.privateKey,
      'DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED',
      8192
    );
    const authorization = normalizeAuthorization(value.authorization, publicIdentity);
    const profile = normalizeProfile(value.profile, authorization);
    const offlineLease = normalizeOfflineLease(value.offlineLease, profile, authorization, verifiedOfflineLeasePublicKeys);
    const authorityContext = normalizeAuthorityContext(
      value.authorityContext,
      profile,
      authorization
    );
    const secret = Object.freeze({
      version: PRIVATE_PAYLOAD_VERSION,
      publicIdentity,
      privateKey,
      authorization,
      profile,
      offlineLease,
      authorityContext,
      offlineLoginVerifier: normalizeOfflineLoginVerifier(value.offlineLoginVerifier, profile.userId),
      manualLoginRequired: value.manualLoginRequired === true,
      sealedAt: isoTimestamp(value.sealedAt, 'DESKTOP_IDENTITY_VAULT_UNLOCK_FAILED'),
    });
    privateKeyForSecret(secret);
    return secret;
  }

  function buildEnvelope({
    publicIdentity,
    privateKey,
    authorization,
    profile,
    offlineLease,
    authorityContext,
    offlineLoginVerifier = null,
    manualLoginRequired = false,
  }) {
    const sealedAt = currentDate(now).toISOString();
    const payload = {
      version: PRIVATE_PAYLOAD_VERSION,
      publicIdentity,
      privateKey,
      authorization,
      profile,
      offlineLease,
      authorityContext,
      offlineLoginVerifier,
      manualLoginRequired,
      sealedAt,
    };
    const envelope = Object.freeze({
      version: VAULT_VERSION,
      publicIdentity,
      payload,
    });
    return {
      envelope,
      secret: normalizePrivatePayload(payload, envelope),
      sealedAt,
    };
  }

  function presentPublicState(state, publicIdentity, extra = {}) {
    return Object.freeze({
      state,
      sealed: state === 'sealed' || state === 'unlocked',
      unlocked: state === 'unlocked',
      legacyUpgradeRequired: false,
      deviceId: publicIdentity.deviceId,
      deviceName: publicIdentity.deviceName,
      deviceKind: publicIdentity.deviceKind,
      keyFingerprint: publicIdentity.keyFingerprint,
      ...extra,
    });
  }

  function presentLegacyUpgradeRequired(extra = {}) {
    return Object.freeze({
      state: 'legacy_upgrade_required',
      sealed: false,
      unlocked: false,
      legacyUpgradeRequired: true,
      ...extra,
    });
  }

  function presentUnlocked() {
    if (!unlockedSecret) throw vaultError('DESKTOP_IDENTITY_VAULT_LOCKED');
    const profile = unlockedSecret.profile;
    const authorization = unlockedSecret.authorization;
    const current = currentDate(now).getTime();
    const recentUnlockEligible = Number.isFinite(lastUnlockedAt)
      && current >= lastUnlockedAt
      && current - lastUnlockedAt <= RECENT_UNLOCK_MS;
    return presentPublicState('unlocked', unlockedSecret.publicIdentity, {
      authorizationId: authorization.id,
      credentialVersion: authorization.credentialVersion,
      phoneReverifyDueAt: authorization.phoneReverifyDueAt,
      authorizationSource: authorization.authorizationSource,
      user: cloneJson(profile.user),
      eligibleRoles: profile.eligibleRoles.slice(),
      activeRole: profile.activeRole,
      teacherId: profile.teacherId,
      studentId: profile.studentId,
      offlineLease: cloneJson(unlockedSecret.offlineLease),
      offlineLoginAuthenticated,
      recentUnlockEligible,
    });
  }

  function beginUnifiedOnlineRegistration(input = {}) {
    let purpose = 'register';
    if (fsImpl.existsSync(filePath)) {
      purpose = readEnvelope().legacyPasswordVault
        ? 'legacy_password_migration'
        : 'unified_online_recovery';
    }
    if (pendingRegistration) throw vaultError('DESKTOP_IDENTITY_REGISTRATION_ALREADY_PENDING');
    const keyPair = crypto.generateKeyPairSync('ed25519');
    const publicKey = keyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const keyFingerprint = fingerprintPublicKey(publicKey);
    const publicIdentity = normalizePublicIdentity({
      deviceId: `desktop-device-${keyFingerprint.slice(0, 32)}`,
      deviceName: input.deviceName,
      deviceKind: 'desktop-client',
      publicKey,
      keyFingerprint,
    });
    const privateKey = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    pendingRegistration = Object.freeze({
      purpose,
      publicIdentity,
      privateKey,
    });
    unlockedSecret = null;
    offlineLoginAuthenticated = false;
    lastUnlockedAt = null;
    return Object.freeze({ ...publicIdentity });
  }

  function seal(input = {}) {
    const source = pendingRegistration || unlockedSecret;
    if (!source) throw vaultError('DESKTOP_IDENTITY_PRIVATE_KEY_UNAVAILABLE');
    const publicIdentity = source.publicIdentity;
    const authorization = normalizeAuthorization(input.authorization, publicIdentity);
    const profile = normalizeProfile(input.profile, authorization);
    const offlineLease = normalizeOfflineLease(input.offlineLease, profile, authorization, verifiedOfflineLeasePublicKeys);
    const authorityContext = normalizeAuthorityContext(
      input.authorityContext === undefined ? source.authorityContext : input.authorityContext,
      profile,
      authorization
    );
    const previousVerifier = source.offlineLoginVerifier
      || (fsImpl.existsSync(filePath) ? readEnvelope().secret?.offlineLoginVerifier : null);
    const built = buildEnvelope({
      publicIdentity,
      privateKey: source.privateKey,
      authorization,
      profile,
      offlineLease,
      authorityContext,
      offlineLoginVerifier: input.offlineLoginCredentials
        ? createOfflineLoginVerifier(input.offlineLoginCredentials, profile.userId)
        : (previousVerifier?.userId === profile.userId ? previousVerifier : null),
    });
    writeEnvelope(built.envelope);
    unlockedSecret = built.secret;
    offlineLoginAuthenticated = true;
    pendingRegistration = null;
    unlockFailures = 0;
    lastUnlockedAt = Date.parse(built.sealedAt);
    return presentUnlocked();
  }

  function completeRegistration(input = {}) {
    if (!pendingRegistration || ![
      'register',
      'legacy_password_migration',
      'unified_online_recovery',
    ].includes(pendingRegistration.purpose)) {
      throw vaultError('DESKTOP_IDENTITY_REGISTRATION_NOT_PENDING');
    }
    if (!input.offlineLease) {
      throw vaultError('DESKTOP_IDENTITY_OFFLINE_LEASE_REQUIRED');
    }
    return seal(input);
  }

  async function resume() {
    const envelope = readEnvelope();
    if (envelope.legacyPasswordVault) throw vaultError('DESKTOP_IDENTITY_LEGACY_MIGRATION_REQUIRED');
    if (envelope.secret.manualLoginRequired) return status();
    const nowMs = currentDate(now).getTime();
    const lease = envelope.secret.offlineLease;
    offlineLoginAuthenticated = Boolean(lease?.v === 2
      && nowMs >= Date.parse(lease.issuedAt) - 60_000 && nowMs < Date.parse(lease.expiresAt))
      || offlineLoginAuthenticated && unlockedSecret?.profile.userId === envelope.secret.profile.userId
        && unlockedSecret?.offlineLoginVerifier?.digest === envelope.secret.offlineLoginVerifier?.digest;
    unlockedSecret = envelope.secret;
    pendingRegistration = null;
    unlockFailures = 0;
    return presentUnlocked();
  }

  async function unlockOffline(input = {}) {
    unlockedSecret = null;
    offlineLoginAuthenticated = false;
    lastUnlockedAt = null;
    if (!fsImpl.existsSync(filePath)) throw vaultError('DESKTOP_OFFLINE_LOGIN_SETUP_REQUIRED');
    const envelope = readEnvelope();
    let secret = envelope.secret;
    const verifier = secret?.offlineLoginVerifier;
    if (!verifier) throw vaultError('DESKTOP_OFFLINE_LOGIN_SETUP_REQUIRED');
    const credentials = normalizeOfflineLoginCredentials(input);
    const actual = crypto.scryptSync(credentials.password, Buffer.from(verifier.salt, 'hex'), 32, OFFLINE_LOGIN_KDF);
    const matches = crypto.timingSafeEqual(actual, Buffer.from(verifier.digest, 'hex'));
    actual.fill(0);
    if (!matches || credentials.loginType !== verifier.loginType || credentials.login !== verifier.login) {
      unlockFailures += 1;
      await delay(Math.min(unlockFailures * 250, 2000));
      throw vaultError('DESKTOP_IDENTITY_LOCAL_PASSWORD_INVALID');
    }
    const current = currentDate(now).getTime();
    if (!secret.offlineLease || current >= Date.parse(secret.offlineLease.expiresAt)) {
      throw vaultError('DESKTOP_OFFLINE_LOGIN_LEASE_EXPIRED');
    }
    if (current < Date.parse(secret.offlineLease.issuedAt) - 60000) {
      throw vaultError('DESKTOP_IDENTITY_CLOCK_INVALID');
    }
    if (secret.manualLoginRequired) {
      const built = buildEnvelope({ ...secret, manualLoginRequired: false });
      writeEnvelope(built.envelope);
      secret = built.secret;
    }
    unlockedSecret = secret;
    pendingRegistration = null;
    unlockFailures = 0;
    offlineLoginAuthenticated = true;
    // Offline password verification grants local access, not cloud role elevation.
    return presentUnlocked();
  }

  async function acceptIssuedSession(input = {}) {
    if (!unlockedSecret) throw vaultError('DESKTOP_IDENTITY_VAULT_LOCKED');
    const verified = unlockedSecret;
    if (!input.session || typeof input.session !== 'object' || Array.isArray(input.session)
      || !input.profile || typeof input.profile !== 'object' || Array.isArray(input.profile)) {
      throw vaultError('DESKTOP_IDENTITY_ISSUED_SESSION_INVALID');
    }
    assertNoForbiddenSecrets(input.session);
    assertNoForbiddenSecrets(input.profile);
    const session = cloneJson(input.session);
    const issuedProfile = cloneJson(input.profile);
    const sessionId = stringField(session.id, 'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID', 128);
    const sessionUserId = stringField(session.userId, 'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID', 128);
    const sessionDeviceId = stringField(session.deviceId, 'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID', 128);
    const sessionExpiresAt = isoTimestamp(
      session.expiresAt,
      'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID'
    );
    const sessionEligibleRoles = Array.isArray(session.eligibleRoles)
      ? session.eligibleRoles.map(role => String(role || '').trim())
      : [];
    const activeRole = stringField(
      session.activeRole,
      'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID',
      32
    );
    const sessionTeacherId = optionalString(session.teacherId, 128);
    const sessionStudentId = optionalString(session.studentId, 128);
    const profileUserId = stringField(
      issuedProfile.userId || issuedProfile.user?.id,
      'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID',
      128
    );
    const profileEligibleRoles = Array.isArray(issuedProfile.eligibleRoles)
      ? issuedProfile.eligibleRoles.map(role => String(role || '').trim())
      : [];
    const profileActiveRole = stringField(
      issuedProfile.activeRole,
      'DESKTOP_IDENTITY_ISSUED_SESSION_INVALID',
      32
    );
    const profileTeacherId = optionalString(issuedProfile.teacherId, 128);
    const profileStudentId = optionalString(issuedProfile.studentId, 128);
    if (sessionUserId !== verified.authorization.userId
      || sessionDeviceId !== verified.publicIdentity.deviceId
      || profileUserId !== sessionUserId
      || sessionEligibleRoles.length === 0
      || sessionEligibleRoles.length !== new Set(sessionEligibleRoles).size
      || sessionEligibleRoles.some(role => !ROLE_SET.has(role))
      || sessionEligibleRoles.length !== profileEligibleRoles.length
      || sessionEligibleRoles.some((role, index) => role !== profileEligibleRoles[index])
      || !sessionEligibleRoles.includes(activeRole)
      || profileActiveRole !== activeRole
      || profileTeacherId !== sessionTeacherId
      || profileStudentId !== sessionStudentId
      || (activeRole === 'teacher' && !sessionTeacherId)
      || (activeRole === 'student' && !sessionStudentId)) {
      throw vaultError('DESKTOP_IDENTITY_ISSUED_SESSION_INVALID');
    }
    const authorization = normalizeAuthorization({
      ...verified.authorization,
      id: sessionId,
      phoneReverifyDueAt: sessionExpiresAt,
    }, verified.publicIdentity);
    const profile = normalizeProfile({
      userId: sessionUserId,
      user: verified.profile.user,
      eligibleRoles: sessionEligibleRoles,
      activeRole,
      teacherId: sessionTeacherId,
      studentId: sessionStudentId,
    }, authorization);
    const offlineLease = normalizeOfflineLease(
      input.offlineLease,
      profile,
      authorization,
      verifiedOfflineLeasePublicKeys
    );
    if (!offlineLease
      || offlineLease.authorizationId !== sessionId
      || offlineLease.userId !== sessionUserId
      || offlineLease.deviceId !== sessionDeviceId
      || (offlineLease.v === 1 && Date.parse(offlineLease.expiresAt) !== Date.parse(sessionExpiresAt))
      || (offlineLease.v === 2 && Date.parse(offlineLease.expiresAt) < Date.parse(sessionExpiresAt))) {
      throw vaultError('DESKTOP_IDENTITY_ISSUED_SESSION_INVALID');
    }
    const previousLeaseIssuedAt = Date.parse(String(verified.offlineLease?.issuedAt || ''));
    const nextLeaseIssuedAt = Date.parse(offlineLease.issuedAt);
    if (Number.isFinite(previousLeaseIssuedAt)
      && (nextLeaseIssuedAt < previousLeaseIssuedAt
        || (nextLeaseIssuedAt === previousLeaseIssuedAt && offlineLease.id !== verified.offlineLease.id))) {
      throw vaultError('DESKTOP_IDENTITY_ISSUED_SESSION_STALE');
    }
    const built = buildEnvelope({
      publicIdentity: verified.publicIdentity,
      privateKey: verified.privateKey,
      authorization,
      profile,
      offlineLease,
      authorityContext: null,
      offlineLoginVerifier: verified.offlineLoginVerifier,
    });
    writeEnvelope(built.envelope);
    unlockedSecret = built.secret;
    // Replaying a cached signed lease cannot authenticate a cold offline start.
    offlineLoginAuthenticated = offlineLoginAuthenticated || nextLeaseIssuedAt > previousLeaseIssuedAt;
    pendingRegistration = null;
    unlockFailures = 0;
    return presentUnlocked();
  }

  function lock(requireLogin = false) {
    const previouslyUnlocked = unlockedSecret;
    pendingRegistration = null;
    unlockedSecret = null;
    offlineLoginAuthenticated = false;
    lastUnlockedAt = null;
    if (requireLogin === true && previouslyUnlocked) {
      writeEnvelope(buildEnvelope({ ...previouslyUnlocked, manualLoginRequired: true }).envelope);
    }
    return status();
  }

  function invalidateOfflineLease() {
    if (!unlockedSecret) throw vaultError('DESKTOP_IDENTITY_VAULT_LOCKED');
    const built = buildEnvelope({ ...unlockedSecret, offlineLease: null });
    writeEnvelope(built.envelope);
    unlockedSecret = built.secret;
    offlineLoginAuthenticated = false;
    lastUnlockedAt = null;
    return presentUnlocked();
  }

  function status() {
    if (unlockedSecret) return presentUnlocked();
    if (pendingRegistration) {
      const state = pendingRegistration.purpose === 'unified_online_recovery'
          ? 'unified_online_recovery_pending'
        : 'registration_pending';
      return presentPublicState(state, pendingRegistration.publicIdentity);
    }
    if (fsImpl.existsSync(filePath)) {
      const envelope = readEnvelope();
      if (envelope.legacyPasswordVault) {
        return presentLegacyUpgradeRequired({
          deviceName: envelope.publicIdentity.deviceName,
        });
      }
      return presentPublicState('sealed', envelope.publicIdentity);
    }
    if (legacyFilePath && fsImpl.existsSync(legacyFilePath)) {
      return presentLegacyUpgradeRequired();
    }
    return Object.freeze({
      state: 'empty',
      sealed: false,
      unlocked: false,
      legacyUpgradeRequired: false,
    });
  }

  function signingSource(purpose) {
    if (purpose === 'unified-online-registration') {
      if (!pendingRegistration) throw vaultError('DESKTOP_IDENTITY_REGISTRATION_NOT_PENDING');
      return pendingRegistration;
    }
    if (!unlockedSecret) throw vaultError('DESKTOP_IDENTITY_VAULT_LOCKED');
    return unlockedSecret;
  }

  function signChallenge(input = {}) {
    const purpose = String(input.purpose || '').trim();
    if (!['unified-online-registration', 'session', 'role-elevation'].includes(purpose)) {
      throw vaultError('DESKTOP_IDENTITY_SIGNING_PURPOSE_INVALID');
    }
    const source = signingSource(purpose);
    const publicIdentity = source.publicIdentity;
    let payload;
    let responseExtra = {};
    if (purpose === 'unified-online-registration') {
      payload = stringField(input.challenge, 'DESKTOP_UNIFIED_ONLINE_REGISTRATION_CHALLENGE_INVALID', 4096);
    } else if (purpose === 'session') {
      const authorizationId = unlockedSecret.authorization.id;
      if (input.authorizationId && input.authorizationId !== authorizationId) {
        throw vaultError('DESKTOP_SESSION_NONCE_PAYLOAD_INVALID');
      }
      const credentialVersion = unlockedSecret.authorization.credentialVersion;
      if (input.credentialVersion && Number(input.credentialVersion) !== credentialVersion) {
        throw vaultError('DESKTOP_SESSION_NONCE_PAYLOAD_INVALID');
      }
      payload = desktopDeviceSessionSigningPayload({
        challengeId: input.challengeId,
        authorizationId,
        deviceId: publicIdentity.deviceId,
        credentialVersion,
        nonce: input.nonce,
        nonceIssuedAt: input.nonceIssuedAt,
      });
      responseExtra = { authorizationId, credentialVersion };
    } else {
      const current = currentDate(now);
      if (!Number.isFinite(lastUnlockedAt)
        || current.getTime() < lastUnlockedAt
        || current.getTime() - lastUnlockedAt > RECENT_UNLOCK_MS) {
        throw vaultError('DESKTOP_IDENTITY_RECENT_UNLOCK_REQUIRED');
      }
      const elevationIssuedAt = current.toISOString();
      payload = desktopRoleElevationSigningPayload({
        sessionId: input.sessionId,
        deviceId: publicIdentity.deviceId,
        activeRole: input.activeRole,
        sessionVersion: input.sessionVersion,
        elevationIssuedAt,
      });
      responseExtra = { elevationIssuedAt };
    }
    const privateKey = privateKeyForSecret(source);
    const signature = crypto.sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
    return Object.freeze({
      purpose,
      deviceId: publicIdentity.deviceId,
      keyFingerprint: publicIdentity.keyFingerprint,
      signature,
      ...responseExtra,
    });
  }

  function clear() {
    pendingRegistration = null;
    unlockedSecret = null;
    offlineLoginAuthenticated = false;
    lastUnlockedAt = null;
    unlockFailures = 0;
    for (const candidate of [filePath, `${filePath}.tmp`, legacyFilePath].filter(Boolean)) {
      try {
        if (fsImpl.existsSync(candidate)) fsImpl.unlinkSync(candidate);
      } catch (error) {
        throw vaultError('DESKTOP_IDENTITY_VAULT_CLEAR_FAILED', error);
      }
    }
    return true;
  }

  return Object.freeze({
    beginUnifiedOnlineRegistration,
    clear,
    completeRegistration,
    lock,
    acceptIssuedSession,
    invalidateOfflineLease,
    seal,
    signChallenge,
    status,
    resume,
    unlockOffline,
  });
}

module.exports = {
  RECENT_UNLOCK_MS,
  createDesktopIdentityVault,
  desktopDeviceSessionSigningPayload,
  fingerprintPublicKey,
  recoverUnreadableDesktopIdentityVault,
};
