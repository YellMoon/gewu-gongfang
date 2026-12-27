'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const project = path.resolve(__dirname, '..');
const scripts = require('../package.json').scripts;
const archived = require('../miniapp/package.json').scripts;
assert.ok(scripts['test:retired-client']);
for (const [name, command] of Object.entries(scripts)) {
  assert.doesNotMatch(name, /(?:^|:)miniapp(?:$|:|-)/);
  assert.doesNotMatch(command, /npm --prefix miniapp\b|node miniapp\/|desktopLoginChromeFixture|scripts\/(?:build-miniapp|miniapp-review|upload-miniapp|miniapp_fixed_egress)/);
}
for (const name of Object.keys(archived)) assert.doesNotMatch(name, /^(build|dev|ci|upload|publish)(:|$)/);

function retired(command, args) {
  const result = spawnSync(command, args, {
    cwd: project, encoding: 'utf8', windowsHide: true, timeout: 10000,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PYTHONDONTWRITEBYTECODE: '1' },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'MINIAPP_RETIRED');
  assert.equal(result.stdout, '');
}

(async () => {
  assert.throws(() => require('./build-miniapp-with-proof').buildMiniapp(), /MINIAPP_RETIRED/);
  await assert.rejects(require('./upload-miniapp').uploadWithMiniprogramCi(), /MINIAPP_RETIRED/);
  assert.throws(() => require('./miniapp-review').recordProductionReleaseReceipt(), /MINIAPP_RETIRED/);
  retired(process.execPath, ['scripts/build-miniapp-with-proof.js']);
  retired(process.execPath, ['scripts/upload-miniapp.js']);
  retired(process.execPath, ['scripts/miniapp-review.js', 'release']);
  retired(process.platform === 'win32' ? 'python' : 'python3', ['-B', 'scripts/miniapp_fixed_egress.py']);
  console.log('Archived miniapp build, upload, review and fixed egress entrypoints rejected');
})().catch(error => { console.error(error); process.exitCode = 1; });
