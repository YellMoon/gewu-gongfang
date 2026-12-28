'use strict';

module.exports = () => require('./assertRetiredMiniapp')([
  'GET /api/miniapp/role-applications/me',
  'POST /api/miniapp/role-applications',
  'GET /api/desktop/role-applications/pending',
  'POST /api/desktop/role-applications/legacy/review',
]);

if (require.main === module) module.exports().catch(error => { console.error(error); process.exitCode = 1; });
