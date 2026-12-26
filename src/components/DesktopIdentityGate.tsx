import DesktopBillMailbox from './DesktopBillMailbox';
import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import DesktopAccountMenu from './DesktopAccountMenu';
import { DesktopAccountContext } from './DesktopAccountContext';
import {
  Alert,
  Button,
  Card,
  Divider,
  Input,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from 'antd';
import {
  LockOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  WechatOutlined,
} from '@ant-design/icons';
import { getRuntimeConfig } from '../services/runtimeConfigClient';
import { resolveDesktopIdentityBaseUrl } from '../services/managedSyncConfig.mjs';
import { desktopIdentityErrorMessage, extractDesktopIdentityErrorCode } from '../services/desktopIdentityError.mjs';
import {
  canStartBusinessRuntime,
  createDesktopIdentityClient,
  desktopIdentityExpiryDelay,
  isDesktopIdentityNetworkFailure,
  isDesktopIdentityAuthorizationRejection,
  resolveDesktopGateState,
} from '../services/desktopIdentityClient.mjs';
import {
  clearCurrentDesktopIdentityPartition,
  setCurrentDesktopIdentityContext,
} from '../services/desktopIdentityPartition.mjs';
import {
  claimAutomaticDesktopRegistration,
  commitRoleSwitchRuntime,
  resumeOfflineAfterNetworkFailure,
} from '../services/desktopIdentityGateRuntime.mjs';
import { loadRememberedLogin, saveRememberedLogin, maskPhone } from '../services/desktopLoginMemory.mjs';
import './DesktopIdentityGate.css';
import DesktopAutoSync from './DesktopAutoSync';

const BusinessApp = React.lazy(() => import('../App'));
const { Paragraph, Text, Title } = Typography;

type GateState = {
  kind: string;
  userId?: string;
  activeRole?: string;
  eligibleRoles?: string[];
  teacherId?: string | null;
  studentId?: string | null;
  partitionKey?: string;
  expiresAt?: string | null;
};

function browserOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function roleLabel(role?: string): string {
  return ({
    super_admin: '\u8d85\u7ea7\u7ba1\u7406\u5458',
    teacher: '\u6559\u5e08',
    student: '\u5b66\u751f',
  } as Record<string, string>)[String(role || '')] || '\u5f53\u524d\u8eab\u4efd';
}

function messageForError(error: any): string {
  return desktopIdentityErrorMessage(error);
}

const DesktopIdentityGate: React.FC = () => {
  const [gateState, setGateState] = useState<GateState>({ kind: 'loading' });
  const [pending, setPending] = useState<any>(null);
  const [runtimeConfig, setRuntimeConfig] = useState<any>(null);
  const [onlineSession, setOnlineSession] = useState<any>(null);
  const [runtimeAccountName, setRuntimeAccountName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [accountLoginType, setAccountLoginType] = useState<'phone' | 'account_name'>(
    () => (loadRememberedLogin()?.type === 'account_name' ? 'account_name' : 'phone')
  );
  const [accountLogin, setAccountLogin] = useState(() => loadRememberedLogin()?.value || '');
  const [accountLoginFocused, setAccountLoginFocused] = useState(false);
  const [accountPassword, setAccountPassword] = useState('');
  const [cloudLoginName, setCloudLoginName] = useState('');
  const [cloudPassword, setCloudPassword] = useState('');
  const [cloudPasswordAgain, setCloudPasswordAgain] = useState('');
  const [teacherRegistrationName, setTeacherRegistrationName] = useState('');
  const [teacherRegistrationSubject, setTeacherRegistrationSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [polling, setPolling] = useState(false);
  const [runtimeSuspended, setRuntimeSuspended] = useState(false);
  const [error, setError] = useState('');
  const [initializationAttempt, setInitializationAttempt] = useState(0);
  const clientRef = useRef<any>(null);
  const onlineSessionRef = useRef<any>(null);
  const currentPartitionRef = useRef<string | null>(null);
  const pollingFlowRef = useRef<number | null>(null);
  const registrationFlowRef = useRef(0);
  const automaticRegistrationRef = useRef<string | null>(null);
  const roleSwitchBusyRef = useRef(false);
  const runtimeEpochRef = useRef(0);
  const roleSwitchRecoveryRef = useRef<{ userId: string; activeRole: string } | null>(null);
  const [roleSwitchRecovery, setRoleSwitchRecovery] = useState<{ userId: string; activeRole: string } | null>(null);

  const clearPendingVerificationState = useCallback(() => {
    registrationFlowRef.current += 1;
    pollingFlowRef.current = null;
    setPolling(false);
    setPending(null);
    setAccountPassword('');
    setCloudLoginName('');
    setCloudPassword('');
    setCloudPasswordAgain('');
    setTeacherRegistrationName('');
    setTeacherRegistrationSubject('');
  }, []);

  const suspendBusinessMemory = useCallback(async (_partitionKey?: string) => {
    setRuntimeSuspended(true);
    (window as any).dbService?.prepareIdentityPartitionChange?.();
  }, []);

  const secureRelock = useCallback(async (nextState: GateState, requireLogin = false) => {
    runtimeEpochRef.current += 1;
    setRuntimeSuspended(true);
    try {
      await clientRef.current?.lock(requireLogin);
    } finally {
      clearPendingVerificationState();
      (window as any).dbService?.prepareIdentityPartitionChange?.();
      clearCurrentDesktopIdentityPartition(window);
      currentPartitionRef.current = null;
      onlineSessionRef.current = null;
      setOnlineSession(null);
      setGateState(nextState);
      setRuntimeSuspended(false);
    }
  }, [clearPendingVerificationState]);

  const installIdentityContext = useCallback((next: GateState) => {
    if (!next.partitionKey || !next.userId || !next.activeRole) return;
    setCurrentDesktopIdentityContext({
      userId: next.userId,
      activeRole: next.activeRole,
      teacherId: next.teacherId || null,
      studentId: next.studentId || null,
      partitionKey: next.partitionKey,
      offline: next.kind === 'offline-unlocked',
    }, window);
    (window as any).dbService?.switchIdentityPartition?.(next.partitionKey);
    currentPartitionRef.current = next.partitionKey;
  }, []);

  const acceptRuntime = useCallback((result: any) => {
    const next = result.gateState as GateState;
    if (!canStartBusinessRuntime({ gateState: next })) {
      setGateState(next);
      return;
    }
    clearPendingVerificationState();
    installIdentityContext(next);
    const nextOnlineSession = result.token ? {
      token: result.token,
      expiresAt: result.expiresAt,
      session: result.session,
      profile: result.profile,
    } : null;
    onlineSessionRef.current = nextOnlineSession;
    setOnlineSession(nextOnlineSession);
    setRuntimeAccountName(result.profile?.user?.name || result.vaultStatus?.user?.name || '');
    setGateState(next);
    setRuntimeSuspended(false);
    setError('');
    window.dispatchEvent?.(new window.Event('desktop-identity-session-ready'));
  }, [clearPendingVerificationState, installIdentityContext]);

  const installSwitchedRuntime = useCallback(async (switched: any) => {
    await commitRoleSwitchRuntime({
      switched,
      onlineSessionRef,
      resolveNext: async () => resolveDesktopGateState({
        vaultStatus: await clientRef.current.status(),
        online: true,
        onlineSession: switched,
        now: new Date(),
      }),
      setOnlineSession,
      installIdentityContext,
      setGateState,
      setRuntimeSuspended,
    });
  }, [installIdentityContext]);

  const retryInitialization = useCallback(() => {
    setError('');
    setGateState({ kind: 'loading' });
    setInitializationAttempt(attempt => attempt + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let installedProvider: any = null;
    (async () => {
      try {
        if (!window.desktopIdentity) throw new Error('DESKTOP_IDENTITY_BRIDGE_REQUIRED');
        const config = await getRuntimeConfig();
        setRuntimeConfig(config);
        const identityBaseUrl = resolveDesktopIdentityBaseUrl(config);
        if (!identityBaseUrl) throw new Error('PAIRING_API_BASE_REQUIRED');
        const client = createDesktopIdentityClient({
          desktopIdentity: window.desktopIdentity,
          clearRoleCache: suspendBusinessMemory,
        });
        const vaultStatus = await client.status();
        setRuntimeAccountName(vaultStatus?.user?.name || '');
        if (cancelled) return;
        clientRef.current = client;
        installedProvider = {
          businessAuthority: identityBaseUrl.replace(/\/+$/, ''),
          ensureOnline: async () => {
            const epoch = runtimeEpochRef.current;
            if (roleSwitchRecoveryRef.current) throw new Error('DESKTOP_IDENTITY_RECENT_UNLOCK_REQUIRED');
            let result;
            try {
              result = await client.ensureOnlineSession({ baseUrl: identityBaseUrl });
            } catch (caught) {
              if (!cancelled && epoch === runtimeEpochRef.current && isDesktopIdentityAuthorizationRejection(caught)) {
                await secureRelock({ kind: 'online-authentication-required' });
              }
              throw caught;
            }
            if (cancelled || epoch !== runtimeEpochRef.current || roleSwitchRecoveryRef.current) {
              throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            }
            acceptRuntime(result);
            return result;
          },
          listCloudSchedules: async () => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.listCloudSchedules({
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
          listCloudBusinessProjection: async (options = {}) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.listCloudBusinessProjection({
              ...options,
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
          listCloudQuestions: async () => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.listCloudQuestions({
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
          readCloudQuestionAsset: async (assetKey: string) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.readCloudQuestionAsset({
              baseUrl: identityBaseUrl,
              currentSession,
              assetKey,
            });
          },
          updateCloudSchedule: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudSchedule({
              ...input,
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
          updateCloudStudent: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudStudent({
              ...input,
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
          createCloudTeacher: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.createCloudTeacher({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          updateCloudTeacher: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudTeacher({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          deleteCloudTeacher: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.deleteCloudTeacher({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          createCloudRoom: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.createCloudRoom({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          updateCloudRoom: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudRoom({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          deleteCloudRoom: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.deleteCloudRoom({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          createCloudCourse: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.createCloudCourse({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          updateCloudCourse: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudCourse({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          deleteCloudCourse: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.deleteCloudCourse({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          updateCloudStudentRecord: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudStudentRecord({
              ...input,
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
          manageStudy: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            const epoch = runtimeEpochRef.current;
            if (!currentSession || roleSwitchRecoveryRef.current) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            const isCurrent = () => !cancelled && epoch === runtimeEpochRef.current
              && !roleSwitchRecoveryRef.current && !!onlineSessionRef.current;
            const result = await client.manageStudy({ ...input, baseUrl: identityBaseUrl, currentSession, isCurrent });
            if (!isCurrent()) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return result;
          },
          createCloudStudentRecord: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.createCloudStudentRecord({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          deleteCloudStudent: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.deleteCloudStudent({ ...input, baseUrl: identityBaseUrl, currentSession });
          },
          updateCloudScheduleStudentOverride: async (input: any) => {
            const currentSession = onlineSessionRef.current;
            if (!currentSession) throw new Error('ONLINE_DESKTOP_SESSION_REQUIRED');
            return client.updateCloudScheduleStudentOverride({
              ...input,
              baseUrl: identityBaseUrl,
              currentSession,
            });
          },
        };
        (window as any).desktopIdentitySessionProvider = installedProvider;
        setBaseUrl(identityBaseUrl);
        if (vaultStatus.state === 'empty') {
          setGateState({ kind: 'registration-required' });
          return;
        }
        if (vaultStatus.legacyUpgradeRequired || vaultStatus.state === 'legacy_upgrade_required') {
          setGateState({ kind: 'upgrade-required' });
          return;
        }
        if (['registration_pending', 'unified_online_recovery_pending'].includes(vaultStatus.state)) {
          setGateState({ kind: vaultStatus.state === 'unified_online_recovery_pending'
            ? 'registration-interrupted'
            : 'registration-interrupted' });
          return;
        }
        // UTF-8: renderer reload loses its session even when the main-process vault is unlocked.
        if (['sealed', 'unlocked'].includes(vaultStatus.state)) {
          if (!browserOnline()) {
            try {
              const offlineResumed = await client.resume({ baseUrl: identityBaseUrl, online: false });
              if (cancelled) return;
              if (canStartBusinessRuntime({ gateState: offlineResumed.gateState })
                || offlineResumed.gateState.kind === 'locked') {
                acceptRuntime(offlineResumed);
                return;
              }
            } catch (_offlineResumeError) {
              // The offline lease is unusable; fall back to the offline password form.
            }
            await client.lock();
            if (!cancelled) setGateState({ kind: 'offline-authentication-required' });
            return;
          }
          try {
            const resumed = await client.resume({ baseUrl: identityBaseUrl, online: browserOnline() });
            if (!cancelled) acceptRuntime(resumed);
          } catch (caught) {
            if (!cancelled) {
              if (isDesktopIdentityNetworkFailure(caught) || (caught as any)?.code === 'DESKTOP_ONLINE_SESSION_EXPIRED') {
                try {
                  const offlineResumed = await client.resume({ baseUrl: identityBaseUrl, online: false });
                  if (cancelled) return;
                  if (canStartBusinessRuntime({ gateState: offlineResumed.gateState })) {
                    acceptRuntime(offlineResumed);
                    return;
                  }
                } catch (_offlineResumeError) {
                  // No usable signed lease for local work.
                }
                await client.lock();
                if (!cancelled) setGateState({
                  kind: isDesktopIdentityNetworkFailure(caught) ? 'offline-authentication-required' : 'online-authentication-required',
                });
                return;
              }
              const next = resolveDesktopGateState({ vaultStatus, online: browserOnline(), now: new Date() });
              setGateState(next.kind === 'locked' ? { kind: 'online-authentication-required' } : next);
              setError(messageForError(caught));
            }
          }
          return;
        }
        const next = resolveDesktopGateState({ vaultStatus, online: browserOnline(), onlineSession: null, now: new Date() });
        setGateState(next);
      } catch (caught) {
        console.error('[desktop-identity:initialization]', String((caught as any)?.code || 'DESKTOP_IDENTITY_INITIALIZATION_FAILED'));
        if (!cancelled) {
          setRuntimeSuspended(false);
          setGateState({ kind: 'initialization-failed' });
          setError(messageForError(caught));
        }
      }
    })();
    return () => {
      cancelled = true;
      if ((window as any).desktopIdentitySessionProvider === installedProvider) {
        delete (window as any).desktopIdentitySessionProvider;
      }
    };
  }, [acceptRuntime, initializationAttempt, suspendBusinessMemory, secureRelock]);

  const pollRegistration = useCallback(async () => {
    if (!pending || pollingFlowRef.current === registrationFlowRef.current || !clientRef.current) return;
    const flowId = registrationFlowRef.current;
    pollingFlowRef.current = flowId;
    setPolling(true);
    try {
      const next = await clientRef.current.pollUnifiedOnlineRegistration(pending);
      if (registrationFlowRef.current === flowId) {
        setPending(next);
        setError('');
      }
    } catch (caught) {
      if (registrationFlowRef.current === flowId) setError(messageForError(caught));
    } finally {
      if (pollingFlowRef.current === flowId) pollingFlowRef.current = null;
      if (registrationFlowRef.current === flowId) setPolling(false);
    }
  }, [pending]);

  useEffect(() => {
    const waitingForVerification = pending?.status === 'awaiting_online_verification';
    if (!waitingForVerification) return undefined;
    const timer = window.setInterval(() => { void pollRegistration(); }, 3000);
    return () => window.clearInterval(timer);
  }, [pending?.status, pollRegistration]);

  const renewSessionSilently = useCallback(async () => {
    if (!browserOnline() || roleSwitchRecoveryRef.current) return false;
    const epoch = runtimeEpochRef.current;
    try {
      const result = await clientRef.current?.resume({ baseUrl, online: true });
      if (!canStartBusinessRuntime({ gateState: result?.gateState })
        || epoch !== runtimeEpochRef.current || roleSwitchRecoveryRef.current) return false;
      acceptRuntime(result);
      return true;
    } catch (caught) {
      if (epoch === runtimeEpochRef.current && isDesktopIdentityAuthorizationRejection(caught)) {
        await secureRelock({ kind: 'online-authentication-required' });
      }
      return false;
    }
  }, [acceptRuntime, baseUrl, secureRelock]);

  useEffect(() => {
    const remaining = desktopIdentityExpiryDelay(gateState, new Date());
    if (remaining === null) return undefined;
    const epoch = runtimeEpochRef.current;
    let cancelled = false;
    const isCurrent = () => !cancelled && epoch === runtimeEpochRef.current;
    const onlineRuntime = gateState.kind === 'online-unlocked';
    const expiredState = gateState.kind === 'offline-unlocked'
      ? { kind: 'offline-blocked' }
      : { kind: 'online-authentication-required' };
    const lockOut = () => {
      if (!isCurrent()) return;
      void secureRelock(expiredState).catch(caught => setError(messageForError(caught)));
    };
    const expire = async () => {
      // UTF-8: renew silently while online instead of forcing the login page.
      if (await renewSessionSilently() || !isCurrent()) return;
      // UTF-8: if the online session lapsed while offline, keep running on the still-valid offline lease.
      try {
        const offlineResumed = await resumeOfflineAfterNetworkFailure({ client: clientRef.current, baseUrl });
        if (isCurrent() && canStartBusinessRuntime({ gateState: offlineResumed.gateState })) {
          acceptRuntime(offlineResumed);
          return;
        }
      } catch (_offlineFallbackError) {
        // Fall through to the login gate below.
      }
      lockOut();
    };
    const renewMarginMs = 10 * 60 * 1000;
    if (remaining <= 0) {
      void expire();
      return () => { cancelled = true; };
    }
    const delay = onlineRuntime && remaining > renewMarginMs ? remaining - renewMarginMs : remaining;
    const timer = window.setTimeout(() => { void expire(); }, Math.min(delay, 2_147_000_000));
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [gateState.expiresAt, gateState.kind, renewSessionSilently, secureRelock]);

  // UTF-8: connectivity changes must move the runtime between online and offline modes by itself.
  useEffect(() => {
    if (!canStartBusinessRuntime({ gateState })) return undefined;
    let cancelled = false;
    let retryTimer: number | undefined;
    let switchingOnline = false;
    const switchToOnline = async () => {
      if (cancelled || switchingOnline || gateState.kind !== 'offline-unlocked' || !browserOnline()) return;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      const epoch = runtimeEpochRef.current;
      switchingOnline = true;
      let renewed;
      try { renewed = await renewSessionSilently(); } finally { switchingOnline = false; }
      if (!cancelled && epoch === runtimeEpochRef.current && !renewed && browserOnline()) {
        retryTimer = window.setTimeout(() => { void switchToOnline(); }, 15000);
      }
    };
    const switchToOffline = async () => {
      if (gateState.kind !== 'online-unlocked' || browserOnline()) return;
      const epoch = runtimeEpochRef.current;
      try {
        const offlineResumed = await resumeOfflineAfterNetworkFailure({ client: clientRef.current, baseUrl });
        if (!cancelled && epoch === runtimeEpochRef.current
          && canStartBusinessRuntime({ gateState: offlineResumed.gateState })) {
          acceptRuntime(offlineResumed);
        }
      } catch (_offlineResumeError) {
        // Keep the online runtime; the expiry timer performs the secure fallback.
      }
    };
    const onNetworkChange = () => {
      if (browserOnline()) void switchToOnline(); else void switchToOffline();
    };
    window.addEventListener('online', onNetworkChange);
    window.addEventListener('offline', onNetworkChange);
    if (gateState.kind === 'offline-unlocked' && browserOnline()) void switchToOnline();
    return () => {
      cancelled = true;
      if (retryTimer !== undefined) window.clearTimeout(retryTimer);
      window.removeEventListener('online', onNetworkChange);
      window.removeEventListener('offline', onNetworkChange);
    };
  }, [acceptRuntime, baseUrl, gateState.kind, renewSessionSilently]);

  // UTF-8: connectivity restored at the login gate must retry the managed session automatically.
  useEffect(() => {
    if (!['offline-authentication-required', 'locked'].includes(gateState.kind)) return undefined;
    const onNetworkChange = () => {
      if (browserOnline()) retryInitialization();
    };
    window.addEventListener('online', onNetworkChange);
    return () => window.removeEventListener('online', onNetworkChange);
  }, [gateState.kind, retryInitialization]);

  const beginRegistration = async () => {
    registrationFlowRef.current += 1;
    setBusy(true);
    setError('');
    try {
      if (gateState.kind === 'registration-interrupted') await clientRef.current.lock();
      const randomPart = window.crypto?.randomUUID?.() || (String(Date.now()) + '-' + String(Math.random()));
      const started = await clientRef.current.beginUnifiedOnlineRegistration({
        baseUrl,
        idempotencyKey: 'desktop-registration-' + randomPart,
      });
      setPending(started);
      setGateState({ kind: 'registration-active' });
    } catch (caught) {
      try { await clientRef.current?.lock(); } catch (_cleanupError) { /* best effort */ }
      setPending(null);
      setError(messageForError(caught));
    } finally {
      setBusy(false);
    }
  };

  const beginPasswordVerification = async () => {
    registrationFlowRef.current += 1;
    setBusy(true);
    setError('');
    const credentials = { loginType: accountLoginType, login: accountLogin, password: accountPassword };
    let offlineAttempted = false;
    try {
      if (gateState.kind === 'registration-interrupted') await clientRef.current.lock();
      if (!browserOnline()) {
        if (roleSwitchRecoveryRef.current) throw new Error('DESKTOP_IDENTITY_RECENT_UNLOCK_REQUIRED');
        offlineAttempted = true;
        let offlineResult = await clientRef.current.loginOffline(credentials);
        if (!browserOnline()) {
          acceptRuntime(offlineResult);
          return;
        }
        // UTF-8: the network may have returned while the password form was open.
        try {
          offlineResult = await clientRef.current.resume({ baseUrl, online: true });
        } catch (_reconnectError) {
          // Stay on the offline lease; the connectivity watcher upgrades the mode later.
        }
        acceptRuntime(offlineResult);
        return;
      }
      const randomPart = window.crypto?.randomUUID?.() || (String(Date.now()) + '-' + String(Math.random()));
      const started = await clientRef.current.beginPasswordVerification({
        baseUrl,
        idempotencyKey: 'desktop-password-verification-' + randomPart,
        loginType: accountLoginType,
        login: accountLogin,
        password: accountPassword,
      });
      setAccountPassword('');
      saveRememberedLogin({ type: accountLoginType, value: accountLogin });
      setPending(started);
      setGateState({ kind: 'registration-active' });
    } catch (caught) {
      if (!offlineAttempted && !roleSwitchRecoveryRef.current && isDesktopIdentityNetworkFailure(caught)) {
        try {
          acceptRuntime(await clientRef.current.loginOffline(credentials));
          return;
        } catch (offlineError) {
          caught = offlineError;
          setGateState({ kind: 'offline-authentication-required' });
        }
      }
      setAccountPassword('');
      try { await clientRef.current?.lock(); } catch (_cleanupError) { /* best effort */ }
      setPending(null);
      setError(messageForError(caught));
    } finally {
      setAccountPassword('');
      setBusy(false);
    }
  };

  const completeRegistration = useCallback(async (registrationPending = pending) => {
    const passwordEnrollmentRequested = Boolean(cloudLoginName || cloudPassword || cloudPasswordAgain);
    const canEnrollCloudPassword = registrationPending?.pairingId && registrationPending?.status === 'verified' && registrationPending?.recovery !== true;
    if (passwordEnrollmentRequested && !canEnrollCloudPassword) {
      setError('\u6682\u65f6\u65e0\u6cd5\u8bbe\u7f6e\u8d26\u53f7\u5bc6\u7801\u3002');
      return;
    }
    if (passwordEnrollmentRequested && (!cloudPassword || cloudPassword !== cloudPasswordAgain)) {
      setError('\u4e24\u6b21\u8f93\u5165\u7684\u4e91\u7aef\u8d26\u53f7\u5bc6\u7801\u4e0d\u4e00\u81f4\u3002');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const verifiedPending = passwordEnrollmentRequested
        ? await clientRef.current.enrollPasswordForVerifiedRegistration({ pending: registrationPending, loginName: cloudLoginName || null, password: cloudPassword })
        : registrationPending;
      const result = await clientRef.current.completeUnifiedOnlineRegistration({ pending: verifiedPending });
      setCloudLoginName('');
      setCloudPassword('');
      setCloudPasswordAgain('');
      const recovery = roleSwitchRecoveryRef.current;
      if (recovery) {
        if (result.session?.userId !== recovery.userId || result.gateState?.userId !== recovery.userId) {
          throw new Error('DESKTOP_ROLE_SWITCH_ACCOUNT_MISMATCH');
        }
        // Only this explicit, newly verified login can finish the pending elevation.
        const switched = result.session.activeRole === recovery.activeRole ? result
          : await clientRef.current.switchRole({ baseUrl, currentSession: result, activeRole: recovery.activeRole });
        await installSwitchedRuntime(switched);
        roleSwitchRecoveryRef.current = null;
        setRoleSwitchRecovery(null);
        clearPendingVerificationState();
        return;
      }
      acceptRuntime(result);
    } catch (caught) {
      console.error('[desktop-identity:registration]', String((caught as any)?.code || 'DESKTOP_IDENTITY_REGISTRATION_FAILED'));
      if (roleSwitchRecoveryRef.current) {
        // Registration or role exchange may have replaced the previous cloud session.
        await secureRelock({ kind: 'online-authentication-required' }).catch(() => {});
      }
      setError(messageForError(caught));
    } finally {
      setCloudPassword('');
      setCloudPasswordAgain('');
      setBusy(false);
    }
  }, [pending, cloudLoginName, cloudPassword, cloudPasswordAgain, acceptRuntime, baseUrl, installSwitchedRuntime, clearPendingVerificationState, secureRelock]);

  useEffect(() => {
    if (!claimAutomaticDesktopRegistration({ pending, attemptRef: automaticRegistrationRef })) return;
    void completeRegistration(pending);
  }, [pending, completeRegistration]);

  const registerTeacherThenComplete = async () => {
    const name = teacherRegistrationName.trim();
    const subject = teacherRegistrationSubject.trim() || null;
    if (!name) {
      setError('\u8bf7\u586b\u5199\u6559\u5e08\u59d3\u540d\u3002');
      return;
    }
    setBusy(true);
    setError('');
    let registeredAccess: any = null;
    try {
      const registered = await clientRef.current.registerTeacherForVerifiedRegistration({ pending, name, subject });
      registeredAccess = registered.desktopAccess;
      setPending({ ...pending, desktopAccess: registered.desktopAccess });
      setTeacherRegistrationName('');
      setTeacherRegistrationSubject('');
    } catch (caught) {
      setError(messageForError(caught));
      setBusy(false);
      return;
    }
    setBusy(false);
    await completeRegistration({ ...pending, desktopAccess: registeredAccess });
  };

  const lock = async () => {
    setBusy(true);
    try {
      await secureRelock({ kind: 'locked' }, true);
      setError('');
    } catch (caught) {
      setError(messageForError(caught));
    } finally {
      setBusy(false);
    }
  };

  const returnToPasswordLogin = async () => {
    registrationFlowRef.current += 1;
    setPolling(false);
    setBusy(true);
    setError('');
    try {
      await secureRelock({ kind: 'registration-required' });
      setPending(null);
    } catch (caught) {
      setError(messageForError(caught));
    } finally {
      setBusy(false);
    }
  };
  const performRoleSwitch = async (activeRole: string) => {
    if (roleSwitchBusyRef.current || roleSwitchRecoveryRef.current) return;
    roleSwitchBusyRef.current = true;
    const previousPartition = currentPartitionRef.current;
    const previousOnlineSession = onlineSessionRef.current;
    setBusy(true);
    setError('');
    try {
      const switched = await clientRef.current.switchRole({
        baseUrl,
        currentSession: previousOnlineSession,
        activeRole,
      });
      await installSwitchedRuntime(switched);
    } catch (caught: any) {
      if (extractDesktopIdentityErrorCode(caught) === 'DESKTOP_IDENTITY_RECENT_UNLOCK_REQUIRED') {
        const userId = previousOnlineSession?.session?.userId;
        if (userId) {
          const recovery = { userId, activeRole };
          roleSwitchRecoveryRef.current = recovery;
          setRoleSwitchRecovery(recovery);
        }
        await secureRelock({ kind: 'online-authentication-required' }).catch(() => {});
        return;
      }
      if (caught?.cloudRoleSessionRotated || caught?.cloudRoleSessionUncertain
        || onlineSessionRef.current !== previousOnlineSession) {
        await secureRelock({ kind: 'online-authentication-required' }).catch(() => {});
        setError(messageForError(caught));
        return;
      }
      onlineSessionRef.current = previousOnlineSession;
      if (previousPartition) {
        (window as any).dbService?.switchIdentityPartition?.(previousPartition);
      }
      setRuntimeSuspended(false);
      setError(messageForError(caught));
    } finally {
      roleSwitchBusyRef.current = false;
      setBusy(false);
    }
  };

  const cancelRoleSwitch = async () => {
    roleSwitchRecoveryRef.current = null;
    setRoleSwitchRecovery(null);
    await returnToPasswordLogin();
  };

  const renderRegistration = () => {
    if (!pending) {
      return (
        <>
          <form className="desktop-identity-password-form" onSubmit={event => {
            event.preventDefault();
            void beginPasswordVerification();
          }}>
            <Space direction="vertical" size={16} className="desktop-identity-password-fields">
              <Select<'phone' | 'account_name'> value={accountLoginType} onChange={setAccountLoginType} options={[
                { value: 'phone', label: '\u624b\u673a\u53f7' },
                { value: 'account_name', label: '\u8d26\u53f7\u540d' },
              ]} />
              <Input value={accountLoginFocused || accountLoginType !== 'phone' ? accountLogin : maskPhone(accountLogin)} autoComplete="username" onFocus={() => setAccountLoginFocused(true)} onBlur={() => setAccountLoginFocused(false)} onChange={event => setAccountLogin(event.target.value)} placeholder={accountLoginType === 'phone' ? '\u8f93\u5165\u624b\u673a\u53f7' : '\u8f93\u5165\u8d26\u53f7\u540d'} />
              <Input.Password value={accountPassword} autoComplete="current-password" onChange={event => setAccountPassword(event.target.value)} placeholder={'\u8f93\u5165\u5bc6\u7801'} />
              <Button type="primary" htmlType="submit" loading={busy} block>{'\u5bc6\u7801\u767b\u5f55'}</Button>
            </Space>
          </form>
          <Divider />
          <Button icon={<WechatOutlined />} loading={busy} disabled={!browserOnline()} onClick={beginRegistration} block>{'\u5fae\u4fe1\u626b\u7801\u767b\u5f55'}</Button>
        </>
      );
    }
    if (pending?.status === 'verified' && pending?.verificationToken) {
      const desktopAccessAllowed = pending?.desktopAccess?.access === 'allowed';
      if (roleSwitchRecovery && !desktopAccessAllowed) {
        return (
          <>
            <Alert type="warning" showIcon message="当前账号无法完成身份切换，请使用切换前的同一账号登录。" />
            <Button loading={busy} onClick={returnToPasswordLogin} block>{'\u8fd4\u56de\u5bc6\u7801\u767b\u5f55'}</Button>
          </>
        );
      }
      const canEnrollCloudPassword = !desktopAccessAllowed && pending?.pairingId && pending?.recovery !== true;
      const teacherRegistrationRequired = pending?.desktopAccess?.access === 'teacher_registration_required';
      return (
        <>
          <Alert
            type={desktopAccessAllowed ? 'success' : 'info'}
            showIcon
            message={desktopAccessAllowed ? '\u767b\u5f55\u6210\u529f' : '\u586b\u5199\u6559\u5e08\u4fe1\u606f'}
            description={desktopAccessAllowed ? '\u6b63\u5728\u51c6\u5907\u5de5\u4f5c\u53f0\u3002' : '\u5b8c\u6210\u540e\u5373\u53ef\u8fdb\u5165\u683c\u7269\u5de5\u574a\u3002'}
          />
          {canEnrollCloudPassword && (
            <>
              <Input value={cloudLoginName} onChange={event => setCloudLoginName(event.target.value)} placeholder={'\u8bbe\u7f6e\u8d26\u53f7\u540d\uff08\u53ef\u9009\uff09'} maxLength={64} />
              <Input.Password prefix={<SafetyCertificateOutlined />} visibilityToggle value={cloudPassword} onChange={event => setCloudPassword(event.target.value)} placeholder={'\u8bbe\u7f6e\u767b\u5f55\u5bc6\u7801'} />
              <Input.Password prefix={<SafetyCertificateOutlined />} visibilityToggle value={cloudPasswordAgain} onChange={event => setCloudPasswordAgain(event.target.value)} placeholder={'\u518d\u6b21\u8f93\u5165\u767b\u5f55\u5bc6\u7801'} />
            </>
          )}
          {desktopAccessAllowed && error && !busy && (
            <Button type="primary" onClick={() => { void completeRegistration(); }} block>{'\u91cd\u8bd5\u767b\u5f55'}</Button>
          )}
          {teacherRegistrationRequired && (
            <>
              <Input value={teacherRegistrationName} onChange={event => setTeacherRegistrationName(event.target.value)} placeholder={'\u6559\u5e08\u59d3\u540d'} maxLength={128} />
              <Input value={teacherRegistrationSubject} onChange={event => setTeacherRegistrationSubject(event.target.value)} placeholder={'\u4efb\u6559\u5b66\u79d1\uff08\u53ef\u9009\uff09'} maxLength={128} />
              <Button type="primary" loading={busy} onClick={registerTeacherThenComplete} block>{'\u5b8c\u6210\u5e76\u8fdb\u5165'}</Button>
            </>
          )}
          <Button loading={busy} onClick={returnToPasswordLogin} block>{'\u8fd4\u56de\u5bc6\u7801\u767b\u5f55'}</Button>
        </>
      );
    }
    return (
      <>
        <Paragraph className="desktop-identity-copy">{'\u8bf7\u5728\u5fae\u4fe1\u4e2d\u786e\u8ba4\u767b\u5f55\u3002'}</Paragraph>
        {pending.qrImageDataUrl ? <div className="desktop-identity-qr"><img src={pending.qrImageDataUrl} width={196} height={196} alt={'\u5fae\u4fe1\u767b\u5f55\u4e8c\u7ef4\u7801'} /></div> : null}
        <Button icon={<ReloadOutlined />} loading={polling} onClick={pollRegistration} block>{'\u5237\u65b0\u767b\u5f55\u72b6\u6001'}</Button>
        <Button loading={busy} onClick={returnToPasswordLogin} block>{'\u8fd4\u56de\u5bc6\u7801\u767b\u5f55'}</Button>
      </>
    );
  };
  if (canStartBusinessRuntime({ gateState })) {
    const eligibleRoles = onlineSession?.session?.eligibleRoles || gateState.eligibleRoles || [];
    const canElevate = gateState.kind === 'online-unlocked'
      && eligibleRoles.includes('super_admin')
      && gateState.activeRole !== 'super_admin';
    const canReturnTeacher = gateState.kind === 'online-unlocked'
      && eligibleRoles.includes('teacher')
      && gateState.activeRole !== 'teacher';
    const offlineRuntime = gateState.kind === 'offline-unlocked';
    return (
      <DesktopAccountContext.Provider value={{ userId: gateState.userId, activeRole: gateState.activeRole, name: runtimeAccountName, controls: (
        <DesktopAccountMenu
          name={runtimeAccountName || '我的账号'}
          role={roleLabel(gateState.activeRole)} busy={busy}
          canElevate={canElevate} canReturnTeacher={canReturnTeacher}
          onSwitchRole={role => void performRoleSwitch(role)} onLock={lock}
        />
      ) }}>
      <div className={`desktop-identity-runtime${offlineRuntime ? ' desktop-identity-runtime--offline' : ''}`}>
        {offlineRuntime && (
          <Alert
            className="desktop-identity-offline-banner"
            type="warning"
            banner
            showIcon
            message={'\u79bb\u7ebf\u65f6\u53ef\u7ee7\u7eed\u7f16\u8f91\u672c\u5730\u8349\u7a3f\uff0c\u8fde\u63a5\u7f51\u7edc\u540e\u7531\u4f60\u786e\u8ba4\u63d0\u4ea4\u4e91\u7aef\u3002'}
          />
        )}
        {error && <Alert className="desktop-identity-runtime-error" type="error" showIcon message={error} closable onClose={() => setError('')} />}
        {runtimeSuspended ? (
          <Spin spinning tip="正在切换身份分区…"><div className="desktop-identity-business-loading" /></Spin>
        ) : (
          <Suspense fallback={<Spin spinning tip="正在加载工作台…"><div className="desktop-identity-business-loading" /></Spin>}>
            <BusinessApp key={gateState.partitionKey} />
          </Suspense>
        )}
        {!runtimeSuspended && <DesktopAutoSync key={gateState.partitionKey} />}
        {!runtimeSuspended && <DesktopBillMailbox key={'bill-mailbox:'+gateState.partitionKey} />}
      </div>
      </DesktopAccountContext.Provider>
    );
  }

  const showLoginMethods = ['registration-required', 'registration-active', 'registration-interrupted', 'upgrade-required',
    'password-reset-active', 'password-reset-interrupted', 'online-authentication-required',
    'offline-authentication-required', 'locked', 'offline-blocked',
  ].includes(gateState.kind);
  return (
    <main className="desktop-identity-shell">
      <Card className="desktop-identity-card" variant="borderless">
        <header className="desktop-identity-header">
          <div className="desktop-identity-mark" aria-hidden="true">
            <SafetyCertificateOutlined />
          </div>
          <Title level={2} className="desktop-identity-title">{'\u767b\u5f55\u683c\u7269\u5de5\u574a'}</Title>
        </header>
        <Divider />
        <Space direction="vertical" size={16} className="desktop-identity-form">
          {roleSwitchRecovery && (
            <>
              <Alert type="info" showIcon message={`重新验证后切换为${roleLabel(roleSwitchRecovery.activeRole)}`}
                description="请使用切换前的同一账号，通过密码或微信登录。验证成功后将自动完成身份切换。" />
              <Button disabled={busy} onClick={cancelRoleSwitch} block>取消身份切换</Button>
            </>
          )}
          {gateState.kind === 'loading' && <Spin spinning tip={'\u6b63\u5728\u51c6\u5907\u767b\u5f55\u2026'}><div className="desktop-identity-loading-placeholder" /></Spin>}
          {gateState.kind === 'initialization-failed' && (
            <>
              <Alert
                type="warning"
                showIcon
                message={'\u767b\u5f55\u9047\u5230\u95ee\u9898'}
                description={error || '\u8bf7\u91cd\u8bd5\u3002'}
              />
              <Button icon={<ReloadOutlined />} onClick={retryInitialization} block>{'\u91cd\u8bd5'}</Button>
            </>
          )}
          {gateState.kind === 'upgrade-required' && (
            <Alert type="warning" showIcon message={'\u8bf7\u91cd\u65b0\u767b\u5f55'} description={'\u6b64\u7535\u8111\u4f7f\u7528\u7684\u662f\u65e7\u7248\u767b\u5f55\u4fe1\u606f\uff0c\u8bf7\u8054\u7f51\u540e\u4f7f\u7528\u5fae\u4fe1\u6216\u5bc6\u7801\u91cd\u65b0\u767b\u5f55\u3002'} />
          )}
          {showLoginMethods && renderRegistration()}
          {gateState.kind === 'offline-blocked' && (
            <Alert type="error" showIcon message={'\u79bb\u7ebf\u767b\u5f55\u5df2\u8fc7\u671f'} description={'\u8bf7\u8fde\u63a5\u7f51\u7edc\u540e\u91cd\u65b0\u767b\u5f55\u3002'} />
          )}
          {error && gateState.kind !== 'initialization-failed' && <Alert type="error" showIcon message={error} />}
        </Space>
      </Card>
    </main>
  );
};

export default DesktopIdentityGate;
