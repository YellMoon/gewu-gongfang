'use strict';

require('./assertRetiredMiniapp')([
  'GET /api/miniapp/role-applications/me',
  'POST /api/miniapp/role-applications',
  'GET /api/desktop/role-applications/pending',
  'POST /api/desktop/role-applications/legacy/review',
]).catch(error => { console.error(error); process.exitCode = 1; });
