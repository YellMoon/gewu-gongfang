declare module '*.json' {
  const value: any;
  export default value;
}

declare module './services/desktopAuthorizationSession.mjs' {
  export const readDesktopAuthorizationSession: any;
  export const hydrateDesktopAuthorizationSession: any;
}
declare module './services/pairingApiBase.mjs' {
  export const resolveOnlineSyncActor: any;
  export const resolveRenewableOnlineSyncActor: any;
  export const resolvePairingApiBase: any;
}
declare module './services/identityDeviceCenterPolicy.mjs' {
  export const approveDesktopChallenge: any;
  export const buildApprovalBody: any;
  export const buildRejectionBody: any;
  export const buildRevocationBody: any;
  export const identityDeviceCenterAccess: any;
  export const identityDeviceCenterErrorMessage: any;
  export const loadIdentityDeviceCenter: any;
  export const loadIdentityDevicePendingCount: any;
  export const projectIdentityDeviceCenterSnapshot: any;
  export const rejectDesktopChallenge: any;
  export const revokeDesktopDevice: any;
}
declare module './services/desktopIdentityPartition.mjs' {
  export const partitionedStorageKey: any;
  export const migrateLegacyStorageValue: any;
  export const readCurrentDesktopIdentityContext: any;
  export const readCurrentDesktopIdentityPartition: any;
  export const setCurrentDesktopIdentityContext: any;
  export const setCurrentDesktopIdentityPartition: any;
  export const clearCurrentDesktopIdentityPartition: any;
}
declare module './services/desktopIdentityClient.mjs' {
  export const OFFLINE_LEASE_MAX_MS: number;
  export const canStartBusinessRuntime: any;
  export const createDesktopIdentityClient: any;
  export const isDesktopIdentityNetworkFailure: any;
  export const partitionKeyForIdentity: any;
  export const preferredActiveRole: any;
  export const resolveDesktopGateState: any;
}
declare module './services/desktopCacheProjection.mjs' {
  export const projectDesktopCacheForIdentity: any;
}
declare module './services/managedSyncConfig.mjs' {
  export const DEFAULT_MANAGED_CLOUD_BASE_URL: string;
  export const resolveManagedSyncConfig: any;
  export const syncFailureMessage: any;
}
declare module './services/systemSettingsRolePolicy.mjs' { export const systemSettingsRolePolicy: any; }

interface StudyFolderRow {
  id: string;
  file: string;
  label: string;
  stem: string;
  questionId?: string;
  hasVideo?: boolean;
  review?: boolean;
  problem?: string;
}
interface StudyFolder {
  batchId: string;
  rows: StudyFolderRow[];
  warnings: string[];
}

interface Window {
  api?: {
    invoke(channel: string, ...args: any[]): Promise<any>;
    on?(channel: string, listener: (...args: any[]) => void): () => void;
  };
  desktopIdentity?: {
    status(): Promise<any>;
    beginUnifiedOnlineRegistration(input?: { deviceName?: string }): Promise<any>;
    completeRegistration(input: {
      authorization: Record<string, any>;
      profile: Record<string, any>;
      offlineLease?: Record<string, any> | null;
    }): Promise<any>;
    resume(): Promise<any>;
    lock(requireLogin?: boolean): Promise<any>;
    acceptIssuedSession(input: {
      session: Record<string, any>;
      profile: Record<string, any>;
      offlineLease: Record<string, any>;
    }): Promise<any>;
    signChallenge(input: Record<string, any>): Promise<any>;
    invalidateOfflineLease(): Promise<any>;
    unlockOffline(input: { loginType: 'phone' | 'account_name'; login: string; password: string }): Promise<any>;
  };
  studyLan?: {
    localClear(): Promise<void>;
    lecture(id?:string | {id:string;documents:string[];videos:string[];videoId?:string}): Promise<{sourceType?:'exam'|'topic';batchId:string;sourceFileName:string;lecture?:string;videos?:unknown[];bytes:Uint8Array} | null>;
    lectureFolders(): Promise<{books:{id:string;folder:string;sourceFileName:string;lecture:string;videoCount:number}[];warnings:string[]} | null>;
    folder(input: { token: string; selection?:{id:string;documents:string[];videos:string[];videoId?:string}|{evidenceId:string;questionId:string;stem:string;options:string[]} }): Promise<StudyFolder | null>;
    selectAndHash(batch?: { batchId: string; id: string }): Promise<{ id: string; bytes: number } | null>;
    write(id: string, input: { questionId: string; token: string }): Promise<{ ticket: string }>;
    discard(id: string): Promise<unknown>;
    cancel(): Promise<unknown>;
    onProgress(callback: (event: { phase: 'hash' | 'write'; done: number; total: number }) => void): () => void;
  };
  desktopIdentitySessionProvider?: {
    businessAuthority: string;
    manageStudy(input: {
      resource: 'students'; id: string; action: 'get' | 'create' | 'reset' | 'enable' | 'disable';
    }): Promise<{
      account: { login: string; nickname: string; enabled: boolean; mustChange: boolean } | null;
      initialPassword?: string;
    }>;
    manageStudy(input: { resource: 'questions'; action: 'folder'; selection?:{id:string;documents:string[];videos:string[];videoId?:string}|{evidenceId:string;questionId:string;stem:string;options:string[]} }): Promise<StudyFolder | null>;
    manageStudy(input: { resource: 'questions'; id: string } & (
      { action: 'get' | 'unbind' } | { action: 'share'; shared: boolean }
      | { action: 'upload'; signal?: AbortSignal; batch?: { batchId: string; id: string; revision?: string }; replace: boolean;
        onStage?: (stage: 'select' | 'write' | 'complete') => void }
    )): Promise<{
      shared: boolean;
      hasVideo: boolean;
      lecturePlacements?: { lecture: string; kind: 'example' | 'exercise' | 'unindexed'; number: number | null; group: number }[];
    }>;
    listCloudBusinessProjection(options?: { module?: 'courses' | 'schedules' }): Promise<{
      students: any[];
      student_contacts: any[];
      teachers: any[];
      courses: any[];
      schedules: any[];
      institutions: any[];
      schools: any[];
      rooms: any[];
    }>;
    listCloudQuestions(): Promise<any[]>;
    updateCloudStudent(input: {
      studentId: string;
      expectedUpdatedAt: string;
      name: string;
      school: string | null;
      gradeYear: number | null;
      gradeCurrent: string | null;
      institutionId: string | null;
      parentName: string | null;
      notes: string | null;
      sourceType: 1 | 2 | null;
      studentSource: string | null;
    }): Promise<{ id: string; updatedAt: string }>;
    createCloudTeacher(input: { teacherId: string; name: string; phone: string | null; subject: string | null; hourlyRate: number | null; notes: string | null }): Promise<{ id: string; updatedAt: string }>;
    updateCloudTeacher(input: { teacherId: string; expectedUpdatedAt: string; name: string; phone: string | null; subject: string | null; hourlyRate: number | null; notes: string | null }): Promise<{ id: string; updatedAt: string }>;
    deleteCloudTeacher(input: { teacherId: string; expectedUpdatedAt: string }): Promise<{ id: string; updatedAt: string }>;
    createCloudRoom(input: { roomId: string; name: string; address: string | null }): Promise<{ id: string; updatedAt: string }>;
    updateCloudRoom(input: { roomId: string; expectedUpdatedAt: string; name: string; address: string | null }): Promise<{ id: string; updatedAt: string }>;
    deleteCloudRoom(input: { roomId: string; expectedUpdatedAt: string }): Promise<{ id: string; updatedAt: string }>;
    createCloudCourse(input: any): Promise<{ id: string; updatedAt: string }>;
    updateCloudCourse(input: any): Promise<{ id: string; updatedAt: string }>;
    deleteCloudCourse(input: { courseId: string; expectedUpdatedAt: string }): Promise<{ id: string; updatedAt: string }>;
    updateCloudStudentRecord(input: {
      studentId: string;
      expectedUpdatedAt: string;
      name: string;
      school: string | null;
      gradeYear: number | null;
      gradeCurrent: string | null;
      institutionId: string | null;
      parentName: string | null;
      notes: string | null;
      sourceType: 1 | 2 | null;
      studentSource: string | null;
      contacts: Array<{ slot: 1 | 2 | 3; relationship: 'student' | 'guardian'; phone: string | null; wechat: string | null; expectedUpdatedAt: string | null }>;
    }): Promise<{ id: string; updatedAt: string }>;
    createCloudStudentRecord(input: {
      studentId: string;
      name: string;
      school: string | null;
      gradeYear: number | null;
      gradeCurrent: string | null;
      institutionId: string | null;
      parentName: string | null;
      notes: string | null;
      sourceType: 1 | 2 | null;
      studentSource: string | null;
      contacts: Array<{ slot: 1 | 2 | 3; relationship: 'student' | 'guardian'; phone: string | null; wechat: string | null }>;
    }): Promise<{ id: string; updatedAt: string }>;
    deleteCloudStudent(input: { studentId: string; expectedUpdatedAt: string }): Promise<{ id: string; updatedAt: string }>;
  };
  desktopAuthority?: {
    appendDraft(input: {
      type: string;
      payload: Record<string, unknown>;
      preview?: Record<string, unknown>;
    }): Promise<any>;
    appendDraftSync(input: {
      type: string;
      payload: Record<string, unknown>;
      preview?: Record<string, unknown>;
    }): any;
    appendDraftBatchSync(inputs: Array<{
      type: string;
      payload: Record<string, unknown>;
      preview?: Record<string, unknown>;
    }>): any[];
    list(): Promise<Array<{
      id: string;
      type: string;
      status: 'awaiting_confirmation' | 'confirmed' | 'submitted' | 'completed' | 'conflict';
      updatedAt?: string;
      preview?: Record<string, unknown>;
      submission?: { transportUsed?: string } | null;
      receipt?: { projectionVersion?: number } | null;
      conflict?: { code?: string } | null;
      [key: string]: any;
    }>>;
    listRoleApplications(input: { sessionToken: string }): Promise<Array<{
      applicationId: string;
      requestedIdentity: 'teacher' | 'student' | 'family_member';
      profileMode: 'existing' | 'new';
      bindingHint: string;
      profileName: string | null;
      profilePhone: string | null;
      status: 'submitted';
      submittedAt: string;
    }>>;
    submit(id: string, input?: { sessionToken: string }): Promise<any>;
    removeDraft(id: string): Promise<boolean>;
    resetDraft(id: string): Promise<any>;
    confirmBatch(items: Array<{ id: string; type: string; payload: any }>, input?: { sessionToken: string }): Promise<any>;
    confirmAndSubmit(id: string, input?: { sessionToken: string }, confirmation?: { items: Array<{ id: string; type: string; payload: any }> }): Promise<any>;
    reviewRoleApplication(applicationId: string, review: { decision: 'approved' | 'rejected'; profileId: string | null }, input: { sessionToken: string }): Promise<any>;
  };
}
