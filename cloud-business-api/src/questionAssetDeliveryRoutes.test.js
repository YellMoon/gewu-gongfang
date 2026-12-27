'use strict';

require('./assertRetiredMiniapp')([
  'POST /api/business/miniapp-question-assets/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/delivery',
  'GET /api/business/miniapp-question-asset-deliveries/question_asset_delivery_12345678',
  'GET /api/business/miniapp-question-asset-deliveries/question_asset_delivery_12345678/download',
]).catch(error => { console.error(error); process.exitCode = 1; });
