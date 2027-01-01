const assert = require('assert');
const fs = require('fs');

const source = fs.readFileSync('src/components/AuthorityRoleApplicationsPanel.tsx', 'utf8');
const page = fs.readFileSync('src/pages/IdentityDeviceCenter.tsx', 'utf8');
const app = fs.readFileSync('src/App.tsx', 'utf8');
const shell = fs.readFileSync('src/layout/AppShell.tsx', 'utf8');
// UTF-8: Read TS string literals so escaped CJK and literal CJK are equivalent.
const ts = require('typescript');
function literals(content) {
  const values = [];
  const visit = node => { if (ts.isStringLiteral(node)) values.push(node.text); ts.forEachChild(node, visit); };
  visit(ts.createSourceFile('component.tsx', content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return values;
}
const copy = literals(source);
assert(copy.includes('申请审核'), 'use the user task as the review heading');
assert(!source.includes('<div>{item.applicationId}</div>'), 'internal IDs remain row keys, never primary user-facing columns');
assert(!copy.some(value => /云端|裁决|离线草稿/.test(value)), 'review copy must not explain backend architecture');
assert(!source.includes("error?.message ||"), 'unknown transport errors must not leak developer text');
assert(source.includes('reviewConfirmationText(item)'), 'confirmation must identify the applicant and role');
const navigation = fs.readFileSync('src/navigation/appNavigation.tsx', 'utf8');
assert(navigation.includes("description: '管理登录设备与账号申请'"), 'device navigation must not describe manual device approval');
assert(!literals(page).some(value => /云端|裁决|离线草稿|人工设备审批|主机放行/.test(value)), 'device page uses user-oriented copy');
assert(!/>\\u[0-9a-f]/i.test(page), 'UTF-8: JSX text must render Chinese, not literal Unicode escape sequences');

assert.ok(!source.includes('readProjection()'), 'role review must not read the retired authority projection');
assert.ok(source.includes("authContext.activeRole !== 'super_admin'"), 'ordinary users must fail closed against the online cloud session role');
assert.ok(source.includes("authContext.eligibleRoles.includes('super_admin')"), 'the active cloud role must remain eligible before review data is requested');
assert.ok(source.includes('readDesktopAuthorizationSession'), 'desktop review must use its ephemeral cloud session');
assert.ok(source.includes('listRoleApplications(sessionInput)'), 'review rows must come from the cloud desktop endpoint after session-role validation');
assert.ok(source.includes('reviewRoleApplication(application.applicationId'), 'review must submit through the cloud desktop endpoint');
assert.ok(source.includes('Modal.confirm'), 'approval requires an explicit confirmation');
assert.ok(source.includes('profileName') && source.includes('profilePhone'), 'review rows must show the applicant name and verified phone');
assert.ok(source.includes('const profileId = null'), 'all approvals must let the cloud resolve or create the profile from verified applicant data');
assert.ok(!source.includes('profileIds') && !source.includes('<Input'), 'reviewers must never type an internal profile id');
assert.ok(!source.includes('\u5148\u65b0\u5efa\u6863\u6848\uff0c\u518d\u586b\u5165\u7f16\u53f7'), 'reviewers must not manually create a profile before approving a new-profile application');
assert.ok(!source.includes('buildAdminGrantDraft'), 'retired ordinary-admin grants must not be offered');
assert.ok(!source.includes('existingUserId'), 'retired ordinary-admin grant inputs must not be rendered');
assert.ok(!source.includes('buildRoleReviewDraft'), 'role approval must not create a legacy relay draft');
assert.ok(!source.includes('appendDraft('), 'role approval must not enter the offline command outbox');
assert.ok(!source.includes('AuthorityOutboxPanel'), 'role approval must not be coupled to the legacy relay queue');
assert.ok(app.includes("case 'account-review': return <AuthorityRoleApplicationsPanel embedded />"),
  'role review uses its own account management route');
assert.match(shell, /item\.key\s*!==\s*'account-review'\s*\|\|\s*account\.activeRole\s*===\s*'super_admin'/,
  'role review navigation is visible only to the active super admin');

console.log('authority role applications panel checks passed');
