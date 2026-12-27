'use strict';

require('./assertRetiredMiniapp')([
  'POST /api/business/miniapp-personal-assets/import',
  'GET /api/business/miniapp-personal-finance/ledger',
  'POST /api/business/miniapp-personal-finance/imports',
  'POST /api/business/miniapp-personal-finance/imports/preview',
  'POST /api/business/miniapp-personal-finance/projection',
]).catch(error => { console.error(error); process.exitCode = 1; });
