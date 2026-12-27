'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

assert.match(source, /createCloudDesktopIdentityService/);
assert.match(source, /createCloudDesktopIdentityPgRepository/);
assert.match(source, /const desktopCloudIdentity = createCloudDesktopIdentityService\(/);
assert.match(source, /repository: createCloudDesktopIdentityPgRepository\(\{ writerPool \}\)/);
assert.match(source, /sessionContext: input => registration\.sessionContext\(input\)/);
assert.match(source, /issueSession: input => registration\.issueSession\(input\)/);
assert.match(source, /s\.row_version AS "rowVersion"/,
  'the signed desktop role-elevation proof must bind to the current cloud session version');
assert.match(source, /desktopCloudIdentity: desktopRuntime\?\.desktopCloudIdentity \|\| null/);
assert.match(source, /createDesktopAccountProfileReader/);
assert.match(source, /const desktopAccountProfile = createDesktopAccountProfileService\(/);
assert.match(source, /canonicalQuery: \(text, values\) => writerPool\.query\(text, values\)/,
  'profile contact reads must use the role with the existing verified-contact SELECT grant');
assert.match(source, /identityQuery: \(text, values\) => identityPool\.query\(text, values\)/,
  'profile login metadata must use the existing restricted credential function grant');
assert.match(source, /businessQuery: \(text, values\) => pool\.query\(text, values\)/);
assert.match(source, /desktopAccountProfile: desktopRuntime\?\.desktopAccountProfile \|\| null/);
assert.doesNotMatch(source, /WECHAT_APP|CLOUD_MINIAPP_TICKET_SECRET|createDesktopPairing|createWechat|createMiniappCloudAccountService/);
assert.match(source, /phoneVerifier: retiredPhoneVerification/);
assert.match(source, /desktopPasswordAuthentication: desktopRuntime\?\.desktopPasswordAuthentication/);
assert.match(source, /createDesktopAccountDisplayNameReader/);
assert.match(source, /displayName: await readDesktopDisplayName\(account\)/,
  'the resolved business account, including phone-merged accounts, supplies the display name');
assert.match(source, /query: \(text, values\) => writerPool\.query\(text, values\)/);
assert.doesNotMatch(source, /vnext_read_canonical_account_by_verified_contact\(\$1,\$2\)'\s*,\s*\['phone'/u,
  'desktop pairing must not pass a phone hash to the WeChat OpenID/UnionID lookup function');
assert.doesNotMatch(source, /embedded.*desktop-identity|desktop-identity.*embedded/i,
  'removed embedded identity routes must not be restored');

console.log('cloud desktop identity server wiring checks passed');
