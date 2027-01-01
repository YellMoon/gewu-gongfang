const { contextBridge, ipcRenderer } = require('electron');
const { preloadLoginFixtureEnabled } = require('./electronDevelopmentFixture');
const desktopBuildFlavor = 'unified-desktop';

const invokeAllowList = new Set([
  'get-app-version',
  'get-user-data-path',
  'runtime-config:get',
  'open-external',
  'check-for-updates',
  'download-update',
  'install-update',
]);

const eventAllowList = new Set([
  'update-available',
  'update-not-available',
  'update-downloaded',
  'update-error',
  'download-progress',
]);

const desktopLoginFixtureEnabled = preloadLoginFixtureEnabled(process.argv);

if (!desktopLoginFixtureEnabled) {
contextBridge.exposeInMainWorld('api', {
  invoke(channel, ...args) {
    if (!invokeAllowList.has(channel)) {
      return Promise.reject(new Error(`IPC channel not allowed: ${channel}`));
    }
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, listener) {
    if (!eventAllowList.has(channel)) return () => {};
    const wrapped = (_event, ...args) => listener(...args);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});

contextBridge.exposeInMainWorld('desktopIdentity', Object.freeze({
  status: () => ipcRenderer.invoke('desktop-identity:status'),
  beginUnifiedOnlineRegistration: input => ipcRenderer.invoke('desktop-identity:begin-unified-online-registration', input),
  completeRegistration: input => ipcRenderer.invoke('desktop-identity:complete-registration', input),
  resume: () => ipcRenderer.invoke('desktop-identity:resume'),
  unlockOffline: input => ipcRenderer.invoke('desktop-identity:unlock-offline', input),
  lock: (requireLogin = false) => ipcRenderer.invoke('desktop-identity:lock', requireLogin === true),
  acceptIssuedSession: input => ipcRenderer.invoke('desktop-identity:accept-issued-session', input),
  invalidateOfflineLease: () => ipcRenderer.invoke('desktop-identity:invalidate-offline-lease'),
  signChallenge: input => ipcRenderer.invoke('desktop-identity:sign-challenge', input),
}));

contextBridge.exposeInMainWorld('desktopAuthority', Object.freeze({
  appendDraft: input => ipcRenderer.invoke('desktop-authority:append-draft', input),
  appendDraftSync: input => {
    const result = ipcRenderer.sendSync('desktop-authority:append-draft-sync', input);
    if (!result?.ok) {
      const error = new Error(result?.error?.code || 'AUTHORITY_DRAFT_APPEND_FAILED');
      error.code = result?.error?.code || 'AUTHORITY_DRAFT_APPEND_FAILED';
      throw error;
    }
    return result.item;
  },
  appendDraftBatchSync: inputs => {
    const result = ipcRenderer.sendSync('desktop-authority:append-draft-batch-sync', inputs);
    if (!result?.ok) {
      const error = new Error(result?.error?.code || 'AUTHORITY_DRAFT_BATCH_APPEND_FAILED');
      error.code = result?.error?.code || 'AUTHORITY_DRAFT_BATCH_APPEND_FAILED';
      throw error;
    }
    return result.items;
  },
  get: id => ipcRenderer.invoke('desktop-authority:get', id),
  list: () => ipcRenderer.invoke('desktop-authority:list'),
  removeDraft: id => ipcRenderer.invoke('desktop-authority:remove-draft', id),
  resetDraft: id => ipcRenderer.invoke('desktop-authority:reset-draft', id),
  listRoleApplications: input => ipcRenderer.invoke('desktop-authority:list-role-applications', input),
  reviewRoleApplication: (applicationId, review, input) => ipcRenderer.invoke('desktop-authority:review-role-application', applicationId, review, input),
  submit: (id, input) => ipcRenderer.invoke('desktop-authority:submit', id, input),
  confirmBatch: (snapshots, input) => ipcRenderer.invoke('desktop-authority:confirm-batch', snapshots, input),
  confirmAndSubmit: (id, input, confirmation) => ipcRenderer.invoke('desktop-authority:confirm-and-submit', id, input, confirmation),
}));

contextBridge.exposeInMainWorld('desktopBuild', Object.freeze({
  flavor: desktopBuildFlavor,
}));

contextBridge.exposeInMainWorld('env', {
  isProd: process.env.NODE_ENV === 'production',
});
contextBridge.exposeInMainWorld('questionDraftProvenance', {
  issueDraft: authorization => ipcRenderer.invoke('issue-question-draft', { authorization }),
  verifyDraft: (questionId, authorization) => ipcRenderer.invoke('verify-question-draft-provenance', { questionId, authorization }),
});
contextBridge.exposeInMainWorld('studyLan', Object.freeze({
  localFolders: options => ipcRenderer.invoke('study-lan:localFolders',options),
  localPlan: input => ipcRenderer.invoke('study-lan:localPlan',input),
  localApply: input => ipcRenderer.invoke('study-lan:localApply',input),
  localClear: () => ipcRenderer.invoke('study-lan:localClear'),
  lecture: id => ipcRenderer.invoke('study-lan:lecture',id),
  lectureFolders: () => ipcRenderer.invoke('study-lan:lectureFolders'),
  folder: input => ipcRenderer.invoke('study-lan:folder', input),
  selectAndHash: batch => ipcRenderer.invoke('study-lan:selectAndHash', batch),
  write: (id, input) => ipcRenderer.invoke('study-lan:write', id, input),
  discard: id => ipcRenderer.invoke('study-lan:discard', id),
  cancel: () => ipcRenderer.invoke('study-lan:cancel'),
  onProgress: callback => {
    const handler=(_event, progress) => callback(progress);
    ipcRenderer.on('study-lan:progress', handler);
    return () => ipcRenderer.removeListener('study-lan:progress',handler);
  },
}));
contextBridge.exposeInMainWorld('questionImportRelay', Object.freeze({
  parseSource: input => ipcRenderer.invoke('parse-question-intake', input),
  sealSource: input => ipcRenderer.invoke('seal-question-import-source', input),
  sealAsset: input => ipcRenderer.invoke('seal-question-asset', input),
}));
}
