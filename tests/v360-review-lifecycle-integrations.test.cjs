'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
require(path.join(root, 'Shared/ChatWindow/scripts/agent/code-review.js'));
require(path.join(root, 'Shared/ChatWindow/scripts/agent/review-integrations.js'));
const review = globalThis.RunMindCodeReview;
const integrations = globalThis.RunMindReviewIntegrations;

function fileHash(pathName, sha256) {
  return { path: pathName, complete: true, hashStatus: 'hashed', sha256, size: 12, lastModifiedMs: 100 };
}

test('remote review URL parser accepts GitHub pull requests and nested GitLab merge requests', () => {
  const github = integrations.parseReference('https://github.com/acme/widget/pull/42');
  assert.equal(github.valid, true);
  assert.equal(github.provider, 'github');
  assert.equal(github.repository, 'acme/widget');
  assert.equal(github.number, 42);

  const gitlab = integrations.parseReference('https://gitlab.com/platform/edge/services/agent/-/merge_requests/81');
  assert.equal(gitlab.valid, true);
  assert.equal(gitlab.provider, 'gitlab');
  assert.equal(gitlab.repository, 'platform/edge/services/agent');
  assert.equal(gitlab.number, 81);
});

test('remote review URL parser rejects non-HTTPS, userinfo, query, fragments, ports and unapproved hosts', () => {
  for (const url of [
    'http://github.com/acme/widget/pull/42',
    'https://user:token@github.com/acme/widget/pull/42',
    'https://github.com/acme/widget/pull/42?token=secret',
    'https://github.com/acme/widget/pull/42#diff',
    'https://github.com:8443/acme/widget/pull/42',
    'https://github-enterprise.example/acme/widget/pull/42',
    'https://gitlab.com/group/project/-/merge_requests/0',
    'https://gitlab.com/group/%2fetc/-/merge_requests/2'
  ]) assert.equal(integrations.parseReference(url).valid, false, url);
});

test('remote source normalization retains revision identity without accepting arbitrary hosts', () => {
  const source = integrations.normalizeRemoteSource({
    url: 'https://github.com/acme/widget/pull/42', title: 'Review', author: 'maintainer',
    headSha: 'a'.repeat(40), baseSha: 'b'.repeat(40), headRef: 'feature', baseRef: 'main'
  });
  assert.equal(source.provider, 'github');
  assert.equal(source.headSha, 'a'.repeat(40));
  assert.equal(source.baseSha, 'b'.repeat(40));
  assert.equal(integrations.normalizeRemoteSource({ url: 'https://example.com/acme/widget/pull/42' }), null);
});

test('remote execution snapshots require a head SHA and change when remote head or project index changes', async () => {
  const source = { provider: 'github', host: 'github.com', repository: 'acme/widget', number: 42, url: 'https://github.com/acme/widget/pull/42', headSha: 'a'.repeat(40) };
  const first = await review.hashSnapshot({ remoteSource: source, index: { version: 8, updatedAt: '2026-12-01T10:00:00.000Z' } });
  const same = await review.hashSnapshot({ remoteSource: { ...source }, index: { version: 8, updatedAt: '2026-12-01T10:00:00.000Z' } });
  const newHead = await review.hashSnapshot({ remoteSource: { ...source, headSha: 'c'.repeat(40) }, index: { version: 8, updatedAt: '2026-12-01T10:00:00.000Z' } });
  const newIndex = await review.hashSnapshot({ remoteSource: source, index: { version: 8, updatedAt: '2026-12-01T11:00:00.000Z' } });
  const unavailable = await review.hashSnapshot({ remoteSource: { ...source, headSha: '' }, index: { version: 8, updatedAt: '2026-12-01T10:00:00.000Z' } });
  assert.equal(first.complete, true);
  assert.equal(first.fingerprint, same.fingerprint);
  assert.notEqual(first.fingerprint, newHead.fingerprint);
  assert.notEqual(first.fingerprint, newIndex.fingerprint);
  assert.equal(unavailable.complete, false);
});

test('local execution snapshots require complete hashes for every changed path', async () => {
  const gitSnapshot = { branch: 'feature', stagedDiff: '+const a=1', unstagedDiff: '', changedFiles: [{ path: 'src/a.js', staged: true }] };
  const index = { version: 8, updatedAt: '2026-12-01T10:00:00.000Z' };
  const hashes = { complete: true, files: [fileHash('src/a.js', 'a'.repeat(64))] };
  const complete = await review.hashSnapshot({ gitSnapshot, index, changedFileHashes: hashes, changedPaths: ['src/a.js'] });
  const changedBytes = await review.hashSnapshot({ gitSnapshot, index, changedFileHashes: { complete: true, files: [fileHash('src/a.js', 'c'.repeat(64))] }, changedPaths: ['src/a.js'] });
  const missingHash = await review.hashSnapshot({ gitSnapshot, index, changedFileHashes: { complete: false, files: [] }, changedPaths: ['src/a.js'] });
  assert.equal(complete.complete, true);
  assert.notEqual(complete.fingerprint, changedBytes.fingerprint);
  assert.equal(missingHash.complete, false);
  assert.equal(missingHash.status, 'partial');
});

test('local execution snapshot marks more than twelve changed files non-resumable', async () => {
  const paths = Array.from({ length: 13 }, (_, index) => `src/file-${index}.js`);
  const changedFileHashes = { complete: false, files: paths.slice(0, 12).map((name, index) => fileHash(name, String(index).padStart(64, '0'))) };
  const result = await review.hashSnapshot({ gitSnapshot: { changedFiles: [] }, index: { version: 8, updatedAt: 'now' }, changedFileHashes, changedPaths: paths });
  assert.equal(result.complete, false);
  assert.equal(result.reason, 'changed-file-hash-limit');
  assert.equal(result.requestedFiles, 13);
});

test('remote review records preserve provider revision and do not assess remote evidence against a different local checkout', () => {
  const session = {
    reviewId: 'cr-remote-42', sourceType: 'remote', workspace: 'widget', branch: 'feature', createdAt: '2026-12-01T10:00:00.000Z',
    remoteSource: { provider: 'github', host: 'github.com', repository: 'acme/widget', number: 42, url: 'https://github.com/acme/widget/pull/42', headSha: 'a'.repeat(40) },
    changedFiles: [{ path: 'src/a.js', status: 'modified' }], limitations: ['Remote checkout differs from local.']
  };
  const item = review.normalizeFinding({ severity: 'high', title: 'Possible defect', claim: 'Potential issue', path: 'src/a.js', evidence: [{ path: 'src/a.js', line_start: 2, quote: 'const x = 1;' }] });
  const record = review.buildReviewRecord({ session, summary: 'Remote review', findings: [item], verification: { results: [{ note: 'Remote evidence not assessed locally.' }] } });
  assert.equal(record.sourceType, 'remote');
  assert.equal(record.remoteSource.headSha, 'a'.repeat(40));
  assert.equal(record.findings[0].verification.evidenceStatus, 'not-assessed');
  assert.equal(record.findings[0].verification.claimStatus, 'unverified');
  assert.match(review.toMarkdown(record), /https:\/\/github\.com\/acme\/widget\/pull\/42/);
});

test('review provider native routes use Credential Manager, bounded public APIs and revision-checked publication', () => {
  const native = read('Shared/ReviewIntegrationBridge.cs');
  const bridge = read('Shared/AgentHostBridge.cs');
  assert.match(native, /CredWriteW/);
  assert.match(native, /CredReadW/);
  assert.match(native, /CredDeleteW/);
  assert.match(native, /Windows Credential Manager/);
  assert.match(native, /api\.github\.com/);
  assert.match(native, /gitlab\.com\/api\/v4/);
  assert.match(native, /merge_requests\/\{reference\.Number\}\/diffs\?page=/);
  assert.doesNotMatch(native, /merge_requests\/\{reference\.Number\}\/changes/);
  assert.match(native, /ReadJsonCount/);
  assert.match(native, /EndsWith\('\+'\)/);
  assert.match(native, /changedFileCountIsLowerBound/);
  assert.match(native, /collapsed/);
  assert.match(native, /tooLarge/);
  assert.match(native, /X-GitHub-Api-Version.*2026-03-10/);
  assert.match(native, /EnumerateArray\(\)\.Select\(item => item\.Clone\(\)\)\.ToArray\(\)/);
  assert.match(native, /DownloadClient\.SendAsync/);
  assert.match(read('Shared/AgentHostBridge.cs'), /AllowAutoRedirect = false/);
  assert.match(native, /MaximumReviewApiResponseBytes = 2 \* 1024 \* 1024/);
  assert.match(native, /MaximumReviewDiffCharacters = 40000/);
  assert.match(native, /expected_head_sha/);
  assert.match(native, /actualHeadSha\.Equals\(expectedHeadSha/);
  assert.match(bridge, /"review\.integrations\.fetch"/);
  assert.match(bridge, /"review\.integrations\.publish"/);
});

test('remote review reads and publishing require explicit fresh approval and publishing checks the reviewed SHA', () => {
  const tools = read('Shared/ChatWindow/scripts/agent/tools.js');
  const schemas = read('Shared/ChatWindow/scripts/providers.js');
  const workflow = read('Shared/ChatWindow/scripts/agent/developer-workflows.js');
  assert.match(schemas, /project_remote_code_review_context/);
  assert.match(schemas, /update_project_code_review_progress/);
  assert.match(schemas, /publish_project_code_review/);
  assert.match(tools, /title: `Fetch \$\{parsed\.provider/);
  assert.match(tools, /alwaysAsk: true, permissionCategory: 'gitRemote'/);
  assert.match(tools, /title: `Publish this Code Review/);
  assert.match(tools, /risky: true, alwaysAsk: true, permissionCategory: 'gitRemote'/);
  assert.match(tools, /expected_head_sha: expectedHeadSha/);
  assert.match(workflow, /resume_review_id/);
  assert.match(workflow, /update_project_code_review_progress/);
  assert.match(workflow, /Never publish a comment automatically/);
});

test('review tokens are not copied into browser storage or project review records', () => {
  const app = read('Shared/ChatWindow/scripts/application.js');
  const bridge = read('Shared/ReviewIntegrationBridge.cs');
  const native = read('Shared/ChatWindow/scripts/agent/tools.js');
  const save = app.slice(app.indexOf('async function saveReviewCredential'), app.indexOf('async function clearReviewCredential'));
  assert.match(save, /review\.integrations\.saveCredential/);
  assert.match(save, /finally \{ input\.value = ''; \}/);
  assert.doesNotMatch(save, /localStorage|workspaceDbAction|IndexedDB|runmind\.project-code-review/);
  assert.match(bridge, /tokenReturned = false/);
  assert.match(native, /The saved provider token is read from Windows Credential Manager and is never returned to ChatWindow or the model/);
});

test('Code Review stage lifecycle records progress, cancellation, bounded events, expiry and snapshot-safe resume', () => {
  const tools = read('Shared/ChatWindow/scripts/agent/tools.js');
  const app = read('Shared/ChatWindow/scripts/application.js');
  const workflow = read('Shared/ChatWindow/scripts/agent/developer-workflows.js');
  assert.match(tools, /runmind\.project-code-review-sessions\.v1/);
  assert.match(tools, /slice\(-30\)/);
  assert.match(tools, /snapshotFingerprint\.complete !== true/);
  assert.match(tools, /snapshotFingerprint\.fingerprint !== snapshotFingerprint\.fingerprint/);
  assert.match(tools, /3 \* 60 \* 60 \* 1000/);
  assert.match(tools, /stage === 'interrupted' \? 'interrupted' : 'running'/);
  assert.match(app, /markCodeReviewInterrupted/);
  assert.match(app, /activeController\.abort\(\)/);
  assert.match(app, /data-resume-review-id/);
  assert.match(app, /Resume the interrupted local Code Review/);
  assert.match(workflow, /stage=analysis and progress=45/);
  assert.match(workflow, /stage=verification and progress=80/);
});

test('all four host versions and current release metadata are aligned at 3.6.0', () => {
  for (const project of [
    'RunMind.Standalone/RunMind.Standalone.csproj',
    'RunMind.Runner/RunMind.Runner.csproj',
    'RunMind.CommandPalette/RunMind.CommandPalette.csproj',
    'Community.PowerToys.Run.Plugin.RunMind/Community.PowerToys.Run.Plugin.RunMind.csproj'
  ]) assert.match(read(project), /<Version>3\.6\.0<\/Version>/, project);
  assert.match(read('RunMind.CommandPalette/RunMind.CommandPalette.csproj'), /<AppxPackageVersion>3\.6\.0\.0<\/AppxPackageVersion>/);
  assert.match(read('RunMind.CommandPalette/Package.appxmanifest'), /Version="3\.6\.0\.0"/);
  assert.match(read('Community.PowerToys.Run.Plugin.RunMind/plugin.json'), /"Version":\s*"3\.6\.0"/);
  assert.match(read('Community.PowerToys.Run.Plugin.RunMind/plugin.json'), /"Website":\s*"https:\/\/omid\.navy\/runmind"/);
  assert.match(read('RunMind.CommandPalette/InlineModelSettingsPage.cs'), /Website: https:\/\/omid\.navy\/runmind/);
  assert.equal((read('Shared/ChatWindow/scripts/agent/mcp.js').match(/clientInfo: \{ name: 'RunMind', version: '3\.6\.0' \}/g) || []).length, 2);
  assert.match(read('Install-RunMind-Runner.ps1'), /-Name DisplayVersion -Value '3\.6\.0'/);
  assert.match(read('README.md'), /Current source version: `3\.6\.0`/);
  assert.match(read('ROADMAP.md'), /Current release line: 3\.6\.0/);
  assert.match(read('CHANGELOG.md'), /^## 3\.6\.0/m);
  assert.ok(read('Package-RunMind-GitHub-Releases.ps1').includes("Get-ProjectVersion 'RunMind.Standalone\\RunMind.Standalone.csproj'"));
});
