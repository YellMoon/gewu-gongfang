'use strict';

require('./assertRetiredMiniapp')([
  'POST /api/miniapp/cloud-login',
  'GET /api/miniapp/cloud-context',
  'GET /api/business/miniapp-projection',
  'GET /api/business/miniapp-question-previews?limit=20',
  'GET /API/Business/Miniapp-Question-Previews/',
  'POST /api/desktop/pairing/start',
  'GET /api/desktop/pairing/old?secret=old',
  'POST /api/desktop/pairing/confirm',
  'POST /api/desktop/online-verification',
  'POST /api/desktop/password-enrollment',
  'POST /api/desktop/password-enrollment-from-verification',
]).catch(error => { console.error(error); process.exitCode = 1; });
