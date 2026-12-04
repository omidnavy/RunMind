'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
require(path.join(root, 'Shared/ChatWindow/scripts/agent/code-review.js'));
const review = globalThis.RunMindCodeReview;

function finding(overrides = {}) {
  return {
    severity: 'medium', category: 'correctness', title: 'Unexpected null access',
    claim: 'The changed function dereferences a possibly null result.',
    path: 'src/feature.js', line_start: 18, line_end: 20,
    impact: 'The operation may fail for empty input.', recommendation: 'Handle the empty result.',
    confidence: 'medium', evidence: [{ path: 'src/feature.js', line_start: 18, line_end: 20, quote: 'result.value' }],
    ...overrides
  };
}

test('Code Review module exposes the expected stable API', () => {
  assert.equal(review.version, 2);
  for (const name of ['normalizePath', 'normalizeFinding', 'deduplicateFindings', 'hashSnapshot', 'buildReviewRecord', 'toMarkdown']) {
    assert.equal(typeof review[name], 'function', `${name} should be exported`);
  }
});

test('workspace evidence paths reject traversal, absolute and drive-qualified paths', () => {
  assert.equal(review.normalizePath('../outside.txt'), '');
  assert.equal(review.normalizePath('src/../../outside.txt'), '');
  assert.equal(review.normalizePath('/etc/passwd'), '');
  assert.equal(review.normalizePath('C:\\Windows\\win.ini'), '');
  assert.equal(review.normalizePath('\\\\server\\share\\file.txt'), '');
  assert.equal(review.normalizePath('./src\\feature.js'), 'src/feature.js');
});

test('finding normalization bounds fields and falls back from unknown severity', () => {
  const row = review.normalizeFinding({
    severity: 'catastrophic', title: 'x'.repeat(500), claim: 'y'.repeat(1800),
    path: '../secrets.txt', evidence: [{ path: 'src/good.js', line_start: 4, line_end: 2, quote: 'z'.repeat(1500) }]
  });
  assert.equal(row.severity, 'medium');
  assert.equal(row.title.length, 240);
  assert.equal(row.claim.length, 1200);
  assert.equal(row.path, 'src/good.js');
  assert.equal(row.evidence[0].lineEnd, 4);
  assert.equal(row.evidence[0].quote.length, 1000);
  assert.equal(row.verification.claimStatus, 'unverified');
});

test('finding normalization discards unsafe evidence paths', () => {
  const row = review.normalizeFinding({ ...finding(), evidence: [{ path: '../outside.js', quote: 'unsafe' }] });
  assert.deepEqual(row.evidence, []);
  assert.equal(row.path, 'src/feature.js');
  assert.equal(row.evidence.length, 0);
});

test('duplicate findings merge evidence and retain the strongest severity', () => {
  const rows = review.deduplicateFindings([
    review.normalizeFinding(finding({ severity: 'low', evidence: [{ path: 'src/feature.js', line_start: 18, quote: 'result.value' }] })),
    review.normalizeFinding(finding({ severity: 'critical', evidence: [{ path: 'src/guard.js', line_start: 7, quote: 'if (!result)' }] }))
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].severity, 'critical');
  assert.equal(rows[0].duplicateCount, 2);
  assert.equal(rows[0].evidence.length, 2);
});

test('different source locations remain distinct findings', () => {
  const rows = review.deduplicateFindings([
    review.normalizeFinding(finding()),
    review.normalizeFinding(finding({ path: 'src/other.js', line_start: 18 }))
  ]);
  assert.equal(rows.length, 2);
});

test('review records never promote natural-language claims to verified', () => {
  const record = review.buildReviewRecord({
    session: { reviewId: 'cr-unit-1', workspace: 'sample', branch: 'main', changedFiles: [{ path: 'src/feature.js' }] },
    findings: [finding()],
    verification: { verificationVersion: 1, total: 1, results: [{
      claimStatus: 'verified', ruleAssessment: { status: 'verified', ruleId: 'example-rule' },
      evidenceAssessment: { results: [{ pathVerified: true, rangeVerified: true, quoteVerified: true }] }
    }] }
  });
  assert.equal(record.findings[0].verification.claimStatus, 'unverified');
  assert.equal(record.findings[0].verification.ruleStatus, 'verified');
  assert.equal(record.findings[0].verification.evidenceStatus, 'matched');
  assert.equal(record.verificationCounts.claimsVerified, 0);
});

test('partial evidence and omitted evidence remain visible in review records', () => {
  const record = review.buildReviewRecord({
    session: { reviewId: 'cr-unit-2', indexPartial: true, diffTruncated: true },
    findings: [finding()], omittedFindings: 2,
    verification: { verificationVersion: 1, results: [{ evidenceAssessment: { truncated: true, omitted: 1, results: [{ pathVerified: true }] } }] }
  });
  assert.equal(record.findings[0].verification.evidenceStatus, 'partial');
  assert.equal(record.verification.omitted, 2);
  assert.equal(record.verification.truncated, true);
  assert.ok(record.limitations.some(item => item.includes('index is partial')));
  assert.ok(record.limitations.some(item => item.includes('exceeded the accepted review limit')));
});

test('review evidence with no assessor response is not represented as matched', () => {
  const record = review.buildReviewRecord({ session: { reviewId: 'cr-unit-3' }, findings: [finding()], verification: { results: [{}] } });
  assert.equal(record.findings[0].verification.evidenceStatus, 'not-assessed');
});

test('review markdown export includes findings and validation boundaries', () => {
  const record = review.buildReviewRecord({ session: { reviewId: 'cr-unit-4', branch: 'feature/test' }, summary: 'One actionable issue.', findings: [finding()] });
  const markdown = review.toMarkdown(record);
  assert.match(markdown, /# RunMind Code Review/);
  assert.match(markdown, /Unexpected null access/);
  assert.match(markdown, /AI claim status: unverified/);
  assert.match(markdown, /not a security certification/);
});

test('Code Review tools are registered with bounded structured schemas', () => {
  const providers = fs.readFileSync(path.join(root, 'Shared/ChatWindow/scripts/providers.js'), 'utf8');
  assert.match(providers, /name: 'project_code_review_context'/);
  assert.match(providers, /name: 'submit_project_code_review'/);
  assert.match(providers, /maxItems: 50/);
  assert.match(providers, /Natural-language claims remain unverified/);
  assert.match(providers, /minimum: 5000, maximum: 10000/);
});

test('Code Review tools use the captured review session and persist project-local history', () => {
  const tools = fs.readFileSync(path.join(root, 'Shared/ChatWindow/scripts/agent/tools.js'), 'utf8');
  assert.match(tools, /case 'project_code_review_context'/);
  assert.match(tools, /case 'submit_project_code_review'/);
  assert.match(tools, /session\.indexUpdatedAt/);
  assert.match(tools, /runmind\.project-code-reviews\.v1/);
  assert.match(tools, /runmind:code-review-updated/);
  assert.match(tools, /recommendations\?\.tests/);
  assert.match(tools, /Math\.min\(10000/);
  assert.match(tools, /requireAgentApproval\([\s\S]*permissionCategory: 'gitRead'/);
});

test('built-in Code Review workflow requires a saved review and remains read-only', () => {
  const workflows = fs.readFileSync(path.join(root, 'Shared/ChatWindow/scripts/agent/developer-workflows.js'), 'utf8');
  const start = workflows.indexOf("{id:'review-changes'");
  const end = workflows.indexOf('builtIn:true}', start);
  const block = start >= 0 && end > start ? workflows.slice(start, end + 'builtIn:true}'.length) : '';
  assert.ok(block, 'built-in review workflow should exist');
  assert.match(block, /project_code_review_context/);
  assert.match(block, /submit_project_code_review/);
  assert.match(block, /read-only/);
  assert.match(block, /do not edit\/create\/delete files/i);
});

test('Code Review workspace is shared ChatWindow UI and is loaded after verifier', () => {
  const html = fs.readFileSync(path.join(root, 'Shared/ChatWindow.html'), 'utf8');
  assert.match(html, /id="codeReviewOpenButton"/);
  assert.match(html, /id="codeReviewWorkspace"/);
  assert.match(html, /id="codeReviewFindingList"/);
  assert.match(html, /option value="missing">No evidence supplied/);
  assert.match(html, /ChatWindow\/styles\/code-review\.css/);
  assert.ok(html.indexOf('scripts/agent/verification.js') < html.indexOf('scripts/agent/code-review.js'));
  assert.ok(html.indexOf('scripts/agent/code-review.js') < html.indexOf('scripts/application.js'));
});

test('Code Review UI renders data with text nodes and does not inject HTML', () => {
  const app = fs.readFileSync(path.join(root, 'Shared/ChatWindow/scripts/application.js'), 'utf8');
  assert.match(app, /function renderCodeReviewRecord/);
  assert.match(app, /function renderCodeReviewFindingDetail/);
  assert.match(app, /node\.textContent = String\(text\)/);
  assert.match(app, /downloadFile\(`RunMind-Code-Review-/);
  assert.match(app, /event\.key !== 'Tab'/);
  assert.ok([...app.matchAll(/closeCodeReviewWorkspace\(\);\s*sendButton\.click\(\)/g)].length >= 2, 'starting a review and asking the Agent both close the modal before sending');
  assert.doesNotMatch(app.slice(app.indexOf('const codeReviewWorkspace ='), app.indexOf('void refreshProjectIndexStatus();')), /\.innerHTML\s*=/);
});

test('Code Review workflow remains a read-only review and does not execute build/test actions', () => {
  const workflows = fs.readFileSync(path.join(root, 'Shared/ChatWindow/scripts/agent/developer-workflows.js'), 'utf8');
  const start = workflows.indexOf("{id:'review-changes'");
  const end = workflows.indexOf('builtIn:true}', start);
  const block = start >= 0 && end > start ? workflows.slice(start, end + 'builtIn:true}'.length) : '';
  assert.ok(block);
  assert.match(block, /do not edit\/create\/delete files/i);
  assert.match(block, /Test execution is a separate user-approved action/);
  assert.doesNotMatch(block, /project_run_build_test_target/);
});
