'use strict';

require('./assertRetiredMiniapp')([
  'POST /api/business/miniapp-paper-export-tasks',
  'GET /api/business/miniapp-paper-export-tasks/legacy',
  'POST /api/business/miniapp-paper-export-tasks/legacy/cancel',
  'POST /api/business/miniapp-paper-export-tasks/legacy/delivery',
]).catch(error => { console.error(error); process.exitCode = 1; });
