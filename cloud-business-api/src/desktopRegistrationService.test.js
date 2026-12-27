'use strict';

const assert = require('assert');
const crypto = require('crypto');
const {
  createCloudDesktopRegistrationService,
  createOperatorPhoneLookup,
  hmacPhone,
} = require('./desktopRegistrationService');

const now = new Date('2026-08-21T08:00:00.000Z');
const pepper = 'test-phone-lookup-pepper';
const ticketSecret = 'test-ticket-secret-material-32-bytes';
const leaseKeyPair = crypto.generateKeyPairSync('ed25519');
const records = [{ phoneHmac: hmacPhone(pepper, '13700000000'), authorityId: 'tenant-1', accountId: 'account-1' }];
const calls = { issued: [], registered: [], sessionContexts: [], phoneLookups: [] };
const privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
const publicKey = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'pem' });
let displayName;

const service = createCloudDesktopRegistrationService({
  now: () => new Date(now),
  randomId: prefix => `${prefix}-fixed`,
  phoneVerifier: async code => code === 'verified-phone-code' ? '+86 137-0000-0000' : (() => { throw Object.assign(new Error('invalid'), { code: 'PHONE_VERIFICATION_REJECTED' }); })(),
  lookupAccount: async phone => {
    calls.phoneLookups.push(phone);
    return createOperatorPhoneLookup({ pepper, records })(phone);
  },
  ticketSecret,
  leasePrivateKey: leaseKeyPair.privateKey,
  issueAssertion: async input => { calls.issued.push(input); },
  register: async input => { calls.registered.push(input); return { receiptId: input.receiptId, sessionId: input.sessionId, replayed: false }; },
  readSessionContext: async input => {
    calls.sessionContexts.push(input);
    return {
      authorityId: input.authorityId,
      accountId: input.accountId,
      deviceId: input.deviceId,
      installationId: input.installationId,
      sessionId: input.sessionId,
      expiresAt: input.expiresAt,
      rowVersion: 1,
      roles: ['super_admin'],
      teacherId: null,
      studentId: null,
      ...(displayName !== undefined ? { displayName } : {}),
    };
  },
});

(async () => {
  const started = await service.begin({ phoneCode: 'verified-phone-code' });
  assert.ok(typeof started.verificationToken === 'string' && started.verificationToken.length > 40);
  assert.strictEqual(JSON.stringify(started).includes('13700000000'), false);
  assert.deepStrictEqual(calls.phoneLookups, ['13700000000'], 'desktop registration must pass only the canonical 11-digit phone to account lookup');

  const phoneHmac = hmacPhone(pepper, '13700000000');
  assert.strictEqual(hmacPhone(pepper, '+86 137-0000-0000'), phoneHmac);
  assert.strictEqual(hmacPhone(pepper, '86 (137) 0000 0000'), phoneHmac);
  assert.throws(() => hmacPhone(pepper, '12700000000'), error => error.code === 'CLOUD_ONLINE_IDENTITY_INVALID');
  assert.throws(() => hmacPhone(pepper, '137abc00000000'), error => error.code === 'CLOUD_ONLINE_IDENTITY_INVALID');
  const passwordVerified = service.issueVerificationForVerifiedAccount({ authorityId: 'tenant-1', accountId: 'account-1', phoneHmac });
  assert.ok(typeof passwordVerified.verificationToken === 'string' && passwordVerified.verificationToken.length > 40);
  assert.ok(typeof passwordVerified.deviceChallenge === 'string' && passwordVerified.deviceChallenge.length > 0);
  assert.deepStrictEqual(
    ((token => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')))(passwordVerified.verificationToken)).authorityId,
    'tenant-1',
    'an already verified password identity may only obtain the same short-lived registration ticket format',
  );
  assert.strictEqual(service.inspectVerificationToken(passwordVerified.verificationToken).phoneHmac, phoneHmac);
  assert.throws(
    () => service.issueVerificationForVerifiedAccount({ authorityId: 'tenant-1', accountId: '', phoneHmac }),
    error => error.code === 'CLOUD_ONLINE_IDENTITY_REJECTED',
  );

  const ticket = service.inspectVerificationToken(started.verificationToken);
  // A fresh pre-retirement proof signed under the old shared key cannot be
  // exchanged through a password-only server, even within its five-minute TTL.
  const oldBody = started.verificationToken.split('.')[0];
  const oldProof = oldBody + '.' + crypto.createHmac('sha256', ticketSecret).update(oldBody).digest('base64url');
  assert.throws(() => service.inspectVerificationToken(oldProof), { code: 'CLOUD_ONLINE_IDENTITY_REJECTED' });
  const proof = crypto.sign(null, Buffer.from(ticket.challenge, 'utf8'), privateKey).toString('base64url');
  const registered = await service.register({
    verificationToken: started.verificationToken,
    installationId: 'installation-1',
    installationPublicKey: publicKey,
    deviceProof: proof,
    idempotencyKey: 'registration-1',
  });
  assert.deepStrictEqual({ receiptId: registered.receiptId, sessionId: registered.sessionId, replayed: registered.replayed }, { receiptId: calls.registered[0].receiptId, sessionId: calls.registered[0].sessionId, replayed: false });
  assert.ok(typeof registered.sessionToken === 'string' && registered.sessionToken.length > 40);
  // UTF-8: metadata is optional, but when present is bound to the verified request.
  const namedInput = { verificationToken: started.verificationToken, installationId: 'installation-1', installationPublicKey: publicKey, deviceProof: proof, idempotencyKey: 'registration-named', deviceName: '教室电脑' };
  for (const bad of ['', ' padded ', 'line\nbreak', 'x'.repeat(129), null, {}, 'bad\u202Ename']) {
    await assert.rejects(() => service.register({ ...namedInput, deviceName: bad }));
  }
  const beforeNamed = calls.registered.length;
  await service.register(namedInput);
  assert.strictEqual(calls.registered.length, beforeNamed + 1);
  const namedRequest = calls.registered.at(-1);
  assert.strictEqual(namedRequest.deviceName, '教室电脑');
  assert.strictEqual(JSON.parse(namedRequest.canonicalRequestJson).deviceName, '教室电脑');
  assert.strictEqual(crypto.createHash('sha256').update(namedRequest.canonicalRequestJson).digest('hex'), calls.issued.at(-1).canonicalRequestSha256);
  const unsignedLease = { ...registered.offlineLease };
  delete unsignedLease.signature;
  assert.deepStrictEqual(unsignedLease, {
    v: 1,
    id: `offline-lease-${registered.sessionId}`,
    userId: 'account-1',
    deviceId: calls.issued[0].deviceId,
    authorizationId: registered.sessionId,
    credentialVersion: 1,
    eligibleRoles: ['super_admin'],
    activeRole: 'super_admin',
    teacherId: null,
    studentId: null,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    scope: { kind: 'super_admin' },
  }, 'the cloud registration result must issue a short-lived lease bound to this session and device');
  assert.strictEqual(crypto.verify(
    null,
    Buffer.from(JSON.stringify(unsignedLease), 'utf8'),
    leaseKeyPair.publicKey,
    Buffer.from(registered.offlineLease.signature, 'base64url'),
  ), true,
    'the lease is signed by the cloud service over every locally persisted binding');
  assert.strictEqual(calls.issued.length, 2);
  assert.strictEqual(calls.registered.length, 2);
  assert.strictEqual(calls.issued[0].authorityId, 'tenant-1');
  assert.strictEqual(calls.issued[0].accountId, 'account-1');
  assert.strictEqual(calls.issued[0].deviceId, `desktop-device-${crypto.createHash('sha256').update(crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 32)}`);
  assert.strictEqual(calls.issued[0].canonicalRequestSha256, calls.registered[0].canonicalRequestSha256);
  assert.strictEqual(calls.registered[0].canonicalResultJson, JSON.stringify({ sessionId: calls.registered[0].sessionId }));
  assert.deepStrictEqual(
    await service.sessionContext({ sessionToken: registered.sessionToken }),
    {
      authorityId: 'tenant-1',
      accountId: 'account-1',
      deviceId: calls.issued[0].deviceId,
      installationId: 'installation-1',
      sessionId: registered.sessionId,
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
      rowVersion: 1,
      activeRole: 'super_admin',
      roles: ['super_admin'],
      teacherId: null,
      studentId: null,
    },
    'a desktop session context must be derived from the signed current cloud session',
  );
  assert.strictEqual(calls.sessionContexts.length, 3, 'each registration re-reads the cloud session before issuing its lease');
  const resumed = await service.issueSession({
    authorityId: 'tenant-1', accountId: 'account-1', deviceId: calls.issued[0].deviceId,
    installationId: 'installation-1', sessionId: 'resumed-session-1',
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(), rowVersion: 1,
    activeRole: 'super_admin',
  });
  assert.strictEqual(resumed.session.activeRole, 'super_admin');
  assert.strictEqual(resumed.session.rowVersion, 1);
  assert.strictEqual(resumed.profile.user.name, '我的账号', 'unnamed accounts must not show internal English placeholders');
  // UTF-8: cold recovery preserves the cloud-resolved name without altering identity.
  for (const [name, expected] of [[' 测试教师 ', '测试教师'], [null, '我的账号'], ['bad\nname', '我的账号']]) {
    displayName = name;
    const named = await service.issueSession({
      authorityId: 'tenant-1', accountId: 'account-1', deviceId: calls.issued[0].deviceId,
      installationId: 'installation-1', sessionId: 'resumed-session-1',
      expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(), rowVersion: 1, activeRole: 'super_admin',
    });
    assert.strictEqual(named.profile.user.name, expected);
    assert.strictEqual(named.profile.user.id, 'account-1');
    assert.deepStrictEqual(named.profile.eligibleRoles, ['super_admin']);
  }
  displayName = undefined;
  assert.strictEqual((await service.sessionContext({ sessionToken: resumed.token })).activeRole, 'super_admin');
  await assert.rejects(
    () => service.sessionContext({ sessionToken: `${registered.sessionToken}x` }),
    error => error.code === 'CLOUD_ONLINE_IDENTITY_REJECTED',
  );

  await assert.rejects(() => service.begin({ phoneCode: 'not-verified' }), error => error.code === 'CLOUD_ONLINE_IDENTITY_REJECTED');
  await assert.rejects(() => service.register({ verificationToken: started.verificationToken, installationId: 'installation-1', installationPublicKey: publicKey, deviceProof: 'bad', idempotencyKey: 'registration-1' }), error => error.code === 'CLOUD_ONLINE_IDENTITY_REJECTED');
  await assert.rejects(() => service.register({ verificationToken: `${started.verificationToken}x`, installationId: 'installation-1', installationPublicKey: publicKey, deviceProof: proof, idempotencyKey: 'registration-1' }), error => error.code === 'CLOUD_ONLINE_IDENTITY_REJECTED');
  assert.throws(() => createOperatorPhoneLookup({ pepper, records: [{ ...records[0], authorityId: 'tenant-2' }, { ...records[0], accountId: 'account-2' }] }), error => error.code === 'CLOUD_ONLINE_IDENTITY_INVALID');

  const pendingService = createCloudDesktopRegistrationService({
    now: () => new Date(now), randomId: prefix => `${prefix}-pending`, phoneVerifier: async () => '13700000000',
    lookupAccount: async () => ({ authorityId: 'tenant-1', accountId: 'account-pending', phoneHmac }), ticketSecret, leasePrivateKey: leaseKeyPair.privateKey,
    issueAssertion: async () => {}, register: async input => ({ receiptId: input.receiptId, sessionId: input.sessionId, replayed: false }),
    readSessionContext: async input => ({
      authorityId: input.authorityId, accountId: input.accountId, deviceId: input.deviceId, installationId: input.installationId,
      sessionId: input.sessionId, expiresAt: input.expiresAt, rowVersion: 1, roles: [], teacherId: null, studentId: null,
    }),
  });
  const pendingStarted = await pendingService.begin({ phoneCode: 'verified-phone-code' });
  const pendingTicket = pendingService.inspectVerificationToken(pendingStarted.verificationToken);
  const pendingProof = crypto.sign(null, Buffer.from(pendingTicket.challenge, 'utf8'), privateKey).toString('base64url');
  await assert.rejects(() => pendingService.register({
    verificationToken: pendingStarted.verificationToken, installationId: 'installation-pending', installationPublicKey: publicKey, deviceProof: pendingProof, idempotencyKey: 'registration-pending',
  }), error => error && error.code === 'CLOUD_DESKTOP_TEACHER_REGISTRATION_REQUIRED',
  'a no-role account must receive an explicit teacher-registration-required result instead of a generic identity failure');

  console.log('cloud desktop registration service checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
