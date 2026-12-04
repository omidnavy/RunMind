'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const verificationSource = read('Shared/ChatWindow/scripts/agent/verification.js');
const context = { console };
context.globalThis = context;
vm.runInNewContext(verificationSource, context, { filename: 'verification.js' });
const verification = context.RunMindVerification;

function fixture(overrides = {}) {
  const packageJson = JSON.stringify({
    name: 'fixture', version: '1.2.3', packageManager: 'pnpm@9.0.0',
    scripts: { build: 'vite build', test: 'node --test' },
    dependencies: { vite: '^6.0.0' }
  }, null, 2);
  return {
    rootName: 'fixture', updatedAt: '2026-11-30T12:00:00.000Z',
    stats: { files: 4, truncated: false },
    files: [
      { path: 'package.json', language: 'json', text: packageJson },
      { path: 'package-lock.json', language: 'json', text: JSON.stringify({ name: 'fixture', version: '1.2.3', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.2.3' } } }) },
      { path: 'src/auth.js', language: 'javascript', text: 'export function authenticate(token) { return token.length > 10; }', analysisSource: 'export function authenticate(token) { return token.length > 10; }' },
      { path: 'tests/auth.test.js', language: 'javascript', text: "import '../src/auth.js';\ntest('auth', () => {});" }
    ],
    manifests: [
      { path: 'package.json', text: packageJson },
      { path: 'package-lock.json', text: JSON.stringify({ name: 'fixture', version: '1.2.3', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.2.3' } } }) }
    ],
    toolchains: { packageManager: 'pnpm', lockfiles: [{ manager: 'npm', file: 'package-lock.json' }], conflictingPackageManagerSignals: false },
    importGraph: { unresolvedBindings: [], circularDependencies: [] },
    ...overrides
  };
}

test('supported diagnostics rules are independently re-evaluated from indexed project facts', () => {
  const index = fixture();
  const result = verification.assessFinding(index, {
    id: 'package-manager-conflict', title: 'Package manager conflict',
    message: 'Declared pnpm conflicts with npm lockfile.', evidence: ['package.json', 'package-lock.json']
  }, { diagnostic: true });
  assert.equal(result.status, 'verified');
  assert.equal(result.confidence, 'high');
  assert.equal(result.method, 'deterministic-index-fact-recheck');
  assert.match(result.conclusion, /conflicts with lockfiles for npm/);
});

test('deterministic results are downgraded when the verifier omits excess rule evidence', () => {
  const lockfiles = Array.from({ length: 13 }, (_, index) => ({
    manager: index % 2 ? 'pnpm' : 'npm', file: `lockfiles/file-${index}.lock`
  }));
  const index = fixture({
    stats: { truncated: false },
    toolchains: { packageManager: null, lockfiles, conflictingPackageManagerSignals: false },
    files: [
      ...fixture().files,
      ...lockfiles.map(item => ({ path: item.file, language: 'text', text: 'lock' }))
    ]
  });
  const result = verification.assessFinding(index, {
    id: 'multiple-lockfile-managers', message: 'Multiple package-manager lockfiles exist.'
  }, { diagnostic: true });
  assert.equal(result.status, 'partially-verified');
  assert.equal(result.evidence.inputCount, 13);
  assert.equal(result.evidence.omitted, 1);
  assert.equal(result.evidence.truncated, true);
  assert.equal(result.evidence.ruleEvidenceInputCount, 13);
  assert.equal(result.evidence.ruleEvidenceOmitted, 1);
});

test('finding and evidence input caps are reported instead of silently hiding omitted references', () => {
  const evidence = Array.from({ length: 15 }, (_, index) => ({ path: `src/file-${index}.js` }));
  const result = verification.verifySubmittedFindings(fixture(), [
    ...Array.from({ length: 51 }, (_, index) => ({ claim: `Finding ${index}` })),
    { claim: 'The final finding is beyond the processing cap.', evidence }
  ]);
  assert.equal(result.inputCount, 52);
  assert.equal(result.total, 50);
  assert.equal(result.truncated, true);
  assert.equal(result.omittedFindings, 2);
  const evidenceOnly = verification.verifySubmittedFindings(fixture(), [{ claim: 'Evidence cap test.', evidence }]);
  assert.equal(evidenceOnly.results[0].evidenceAssessment.inputCount, 15);
  assert.equal(evidenceOnly.results[0].evidenceAssessment.checked, 12);
  assert.equal(evidenceOnly.results[0].evidenceAssessment.omitted, 3);
  assert.equal(evidenceOnly.results[0].evidenceAssessment.truncated, true);
});

test('unsupported natural-language findings remain unverified even when their source quote matches', () => {
  const result = verification.verifySubmittedFindings(fixture(), [{
    title: 'Possible SQL injection',
    claim: 'User-controlled input is exploitable through this query.',
    evidence: [{ path: 'src/auth.js', line_start: 1, line_end: 1, quote: 'authenticate(token)' }]
  }]);
  assert.equal(result.summary.claimsVerified, 0);
  assert.equal(result.summary.claimsUnverified, 1);
  assert.equal(result.summary.evidenceOnly, 1);
  assert.equal(result.results[0].claimStatus, 'unverified');
  assert.equal(result.results[0].evidenceAssessment.results[0].status, 'exact-quote-confirmed');
  assert.match(result.results[0].note, /not independently proven/);
});

test('registered rule IDs verify only their exact semantics, not an arbitrary submitted claim', () => {
  const result = verification.verifySubmittedFindings(fixture(), [{
    rule_id: 'package-manager-conflict',
    title: 'This is a critical remote code execution flaw',
    claim: 'An attacker can execute arbitrary code.',
    evidence: [{ path: 'package.json' }]
  }]);
  assert.equal(result.results[0].ruleAssessment.status, 'verified');
  assert.equal(result.summary.ruleVerified, 1);
  assert.equal(result.summary.claimsVerified, 0);
  assert.equal(result.results[0].claimStatus, 'unverified');
  assert.match(result.results[0].note, /Only a supported rule_id is evaluated/);

  const unsupported = verification.verifySubmittedFindings(fixture(), [{ rule_id: 'invented-vulnerability', claim: 'A vulnerability exists.' }]);
  assert.equal(unsupported.summary.ruleUnverified, 1);
  assert.equal(unsupported.results[0].ruleAssessment.status, 'unverified');
  assert.equal(unsupported.results[0].claimStatus, 'unverified');
});

test('missing or unsafe evidence paths do not become verified through string matching', () => {
  const result = verification.verifySubmittedFindings(fixture(), [{
    claim: 'A problem exists.',
    evidence: [
      { path: '../outside.txt', quote: 'secret' },
      { path: 'missing.js', quote: 'anything' }
    ]
  }]);
  assert.equal(result.results[0].evidenceAssessment.validPaths, 0);
  assert.equal(result.results[0].evidenceAssessment.results[0].status, 'invalid-path');
  assert.equal(result.results[0].evidenceAssessment.results[1].status, 'not-found-in-index');
  assert.equal(result.results[0].claimStatus, 'unverified');
});

test('partial index makes absence-based findings inconclusive', () => {
  const index = fixture({
    stats: { files: 4, truncated: true, reason: 'File limit reached' },
    toolchains: { packageManager: null, lockfiles: [], conflictingPackageManagerSignals: false },
    files: [
      { path: 'package.json', language: 'json', text: JSON.stringify({ name: 'fixture' }) },
      { path: 'src/auth.js', language: 'javascript', text: 'export function authenticate() {}' }
    ],
    manifests: [{ path: 'package.json', text: JSON.stringify({ name: 'fixture' }) }]
  });
  const result = verification.assessFinding(index, { id: 'lockfile-missing', message: 'No lockfile found.', evidence: ['package.json'] }, { diagnostic: true });
  assert.equal(result.status, 'unverified');
  assert.equal(result.confidence, 'low');
  assert.ok(result.limitations.some(item => /partial/.test(item)));
});

test('rejected diagnostics are not marked as verified claims', () => {
  const result = verification.assessFinding(fixture(), {
    id: 'package-manager-ambiguous', message: 'Package manager is ambiguous.', evidence: ['package.json']
  }, { diagnostic: true });
  assert.equal(result.status, 'rejected');
  assert.equal(result.claimVerified, false);
});

test('mismatched evidence quotes downgrade an otherwise reproduced rule', () => {
  const result = verification.assessFinding(fixture(), {
    id: 'package-manager-conflict', message: 'Package manager conflict.',
    evidence: [{ path: 'package.json', quote: 'this quote is not in the file' }]
  }, { diagnostic: true });
  assert.equal(result.status, 'partially-verified');
  assert.equal(result.claimVerified, false);
  assert.ok(result.limitations.some(item => /evidence references/.test(item)));
});

test('absence-based rule results remain inconclusive when their verification scope is incomplete', () => {
  const index = fixture({
    stats: { truncated: true, reason: 'File scan cap reached' },
    files: [{ path: 'package.json', language: 'json', text: JSON.stringify({ name: 'fixture' }) }],
    manifests: [{ path: 'package.json', text: JSON.stringify({ name: 'fixture' }) }]
  });
  const result = verification.assessFinding(index, {
    id: 'script-build', message: 'A build script is missing.', evidence: ['package.json']
  }, { diagnostic: true });
  assert.equal(result.status, 'unverified');
  assert.equal(result.claimVerified, false);
});

test('truncated manifest text cannot be used to prove an invalid manifest', () => {
  const index = fixture({
    manifests: [{ path: 'package.json', text: '{ invalid', textTruncated: true, manifestTruncated: true }],
    files: [{ path: 'package.json', language: 'json', text: '{ invalid', textTruncated: true, manifestTruncated: true }]
  });
  const result = verification.assessFinding(index, { id: 'invalid-package-json', message: 'Invalid manifest.', evidence: ['package.json'] }, { diagnostic: true });
  assert.equal(result.status, 'unverified');
  assert.match(result.conclusion, /truncated/);
});

test('exact line and quote checks validate evidence integrity without proving semantics', () => {
  const index = fixture();
  const evidence = verification.auditEvidence(index, [
    { path: 'src/auth.js', lineStart: 1, lineEnd: 1, quote: 'authenticate(token)' },
    { path: 'src/auth.js', lineStart: 2, lineEnd: 2, quote: 'not present' }
  ]);
  assert.equal(evidence.results[0].status, 'exact-quote-confirmed');
  assert.equal(evidence.results[0].rangeVerified, true);
  assert.equal(evidence.results[1].status, 'quote-not-found');
});

test('diagnostics report includes per-check verification and truthful aggregate counts', () => {
  const index = fixture({
    manifests: [{ path: 'package.json', text: '{ invalid' }],
    files: [{ path: 'package.json', language: 'json', text: '{ invalid' }]
  });
  const raw = { available: true, checks: [
    { id: 'invalid-package-json', severity: 'error', message: 'Invalid JSON.', evidence: ['package.json'] },
    { id: 'made-up-vulnerability', severity: 'warning', message: 'A vulnerability exists.', evidence: ['src/auth.js'] }
  ] };
  const result = verification.verifyProjectDiagnostics(index, raw);
  assert.equal(result.verification.version, 1);
  assert.equal(result.verification.summary.total, 2);
  assert.equal(result.checks[0].verification.status, 'verified');
  assert.equal(result.checks[1].verification.status, 'unverified');
  assert.ok(result.verification.notCovered.includes('made-up-vulnerability'));
});

test('truncated indexed records are independently reproduced as index-truncated evidence', () => {
  const index = fixture({
    stats: { truncated: false },
    files: [{ path: 'src/partial.js', language: 'javascript', text: 'const x =', textTruncated: true }],
    manifests: []
  });
  const raw = { checks: [{ id: 'index-truncated', severity: 'warning', message: 'Project index is partial.', evidence: ['src/partial.js'] }] };
  const result = verification.verifyProjectDiagnostics(index, raw);
  assert.equal(result.checks[0].verification.status, 'verified');
  assert.equal(result.checks[0].verification.evidence.results[0].path, 'src/partial.js');
});

test('diagnostic descriptions are rechecked from canonical rule evidence, not prose evidence labels', () => {
  const index = fixture({
    importGraph: { unresolvedBindings: [{ from: 'src/auth.js', source: 'missing-module' }], circularDependencies: [] }
  });
  const raw = { checks: [{
    id: 'unresolved-imports', severity: 'warning', message: 'One import is unresolved.',
    evidence: ['src/auth.js: missing-module']
  }] };
  const result = verification.verifyProjectDiagnostics(index, raw);
  assert.equal(result.checks[0].verification.status, 'verified');
  assert.equal(result.checks[0].verification.evidence.results[0].path, 'src/auth.js');
});

test('partial positive evidence is marked partially verified when its source path is absent', () => {
  const index = fixture({
    manifests: [{ path: 'package.json', text: JSON.stringify({ name: 'fixture' }) }],
    files: [{ path: 'package.json', language: 'json', text: JSON.stringify({ name: 'fixture' }) }],
    stats: { truncated: false }
  });
  const result = verification.assessFinding(index, {
    id: 'package-scripts-missing', message: 'No scripts object.', evidence: ['not-in-index.json']
  }, { diagnostic: true });
  assert.equal(result.status, 'partially-verified');
  assert.equal(result.evidence.results.at(-1).pathVerified, false);
});


test('every registered Project Diagnostics rule reaches a deterministic evaluator', () => {
  const index = fixture();
  for (const id of verification.supportedRules) {
    const result = verification.assessFinding(index, { id, title: id, message: id }, { diagnostic: true });
    assert.equal(result.method, 'deterministic-index-fact-recheck', `${id} must have an evaluator`);
  }
});

test('every Project Diagnostics rule has an explicit deterministic verifier or supported-rule declaration', () => {
  const projectIndex = read('Shared/ChatWindow/scripts/agent/project-index.js');
  const block = projectIndex.slice(projectIndex.indexOf('function projectIndexBuildDiagnostics'), projectIndex.indexOf('function projectIndexParseUnifiedDiff'));
  const emitted = [...block.matchAll(/add\('([^']+)'/g)].map(match => match[1]);
  const supported = new Set(verification.supportedRules);
  assert.ok(emitted.length >= 20);
  assert.deepEqual(emitted.filter(id => !supported.has(id)), []);
});

test('invalid non-package JSON manifests are independently checked', () => {
  const index = fixture({
    manifests: [{ path: 'package.json', text: JSON.stringify({ name: 'fixture' }) }, { path: 'settings.json', text: '{ invalid' }],
    files: [{ path: 'package.json', language: 'json', text: JSON.stringify({ name: 'fixture' }) }, { path: 'settings.json', language: 'json', text: '{ invalid' }]
  });
  const result = verification.assessFinding(index, { id: 'invalid-json-manifest', message: 'Invalid JSON manifest.', evidence: ['settings.json'] }, { diagnostic: true });
  assert.equal(result.status, 'verified');
  assert.match(result.conclusion, /JSON parsing failed/);
});


test('unrecognized packageManager values are not misreported as a verified conflict', () => {
  const index = fixture({
    manifests: [{ path: 'package.json', text: JSON.stringify({ name: 'fixture', packageManager: 'mystery@1.0.0' }) }],
    files: [{ path: 'package.json', language: 'json', text: JSON.stringify({ name: 'fixture', packageManager: 'mystery@1.0.0' }) }],
    toolchains: { packageManager: 'npm', lockfiles: [{ manager: 'npm', file: 'package-lock.json' }], conflictingPackageManagerSignals: false }
  });
  const conflict = verification.assessFinding(index, { id: 'package-manager-conflict', message: 'Conflict.', evidence: ['package.json'] }, { diagnostic: true });
  const ambiguous = verification.assessFinding(index, { id: 'package-manager-ambiguous', message: 'Ambiguous.', evidence: ['package.json'] }, { diagnostic: true });
  assert.equal(conflict.status, 'unverified');
  assert.equal(ambiguous.status, 'rejected');
});

test('manifest text supplements a source-index record with no text payload', () => {
  const packageText = JSON.stringify({ name: 'fixture' }, null, 2);
  const index = fixture({
    files: [{ path: 'package.json', language: 'json', text: '' }],
    manifests: [{ path: 'package.json', text: packageText }]
  });
  const evidence = verification.auditEvidence(index, [{ path: 'package.json', lineStart: 1, lineEnd: 1, quote: '"name": "fixture"' }]);
  assert.equal(evidence.results[0].rangeVerified, true);
  assert.equal(evidence.results[0].quoteVerified, true);
});

test('manifest truncation contributes to partial-index status', () => {
  const index = fixture({
    stats: { truncated: false },
    manifests: [{ path: 'package.json', text: JSON.stringify({ name: 'fixture' }), manifestTruncated: true }]
  });
  const result = verification.assessFinding(index, {
    id: 'script-build', message: 'No build script.', evidence: ['package.json']
  }, { diagnostic: true });
  assert.equal(result.status, 'unverified');
});

test('line ranges outside indexed source are rejected as evidence references', () => {
  const evidence = verification.auditEvidence(fixture(), [{ path: 'src/auth.js', lineStart: 2, lineEnd: 3 }]);
  assert.equal(evidence.results[0].status, 'invalid-line-range');
  assert.equal(evidence.results[0].pathVerified, true);
  assert.equal(evidence.results[0].rangeVerified, false);
});

test('verification tool is exposed as read-only workspace capability with accurate limits', () => {
  const providers = read('Shared/ChatWindow/scripts/providers.js');
  const tools = read('Shared/ChatWindow/scripts/agent/tools.js');
  const workflow = read('Shared/ChatWindow/scripts/agent/workflow.js');
  const developerWorkflows = read('Shared/ChatWindow/scripts/agent/developer-workflows.js');
  const html = read('Shared/ChatWindow.html');
  const projectIndex = read('Shared/ChatWindow/scripts/agent/project-index.js');
  assert.match(providers, /name: 'verify_project_findings'/);
  assert.match(tools, /case 'verify_project_findings'/);
  assert.match(tools, /'verify_project_findings'/);
  assert.match(workflow, /'verify_project_findings'/);
  assert.match(developerWorkflows, /unsupported claim types remain unverified/);
  assert.match(html, /ChatWindow\/scripts\/agent\/verification\.js/);
  assert.match(projectIndex, /RunMindVerification\.verifyProjectDiagnostics/);
  assert.match(projectIndex, /verification: diagnostics\.verification/);
});
