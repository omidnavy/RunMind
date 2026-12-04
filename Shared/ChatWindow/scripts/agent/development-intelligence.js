'use strict';

const PROJECT_DEVELOPMENT_MEMORY_PREFIX = 'runmind.project-development-memory.v1.';
const PROJECT_DEVELOPMENT_MEMORY_LIMITS = Object.freeze({ decisions: 60, runs: 120, checkpoints: 20, ownedChanges: 100, characters: 320000 });
let projectDevelopmentIdentity = null;

async function projectDevelopmentEnsureIdentity(signal = null) {
  // Refresh the native fingerprint every time: the selected workspace can change without changing the chat context ID.
  if (!window.chrome?.webview || !workspaceContext?.id) { projectDevelopmentIdentity = null; return { available: false, reason: 'A selected native workspace is required for cross-session project memory.' }; }
  try {
    const status = await callAgentHost('process.workspace.status', { contextId: workspaceContext.id }, signal, 10000);
    if (!status?.selected || !/^[a-f0-9]{64}$/i.test(String(status.workspaceFingerprint || ''))) { projectDevelopmentIdentity = null; return { available: false, reason: 'The native workspace is not selected or did not provide a stable workspace fingerprint.' }; }
    projectDevelopmentIdentity = { available: true, contextId: String(workspaceContext.id), key: String(status.workspaceFingerprint).toLowerCase(), folder: String(status.folder || workspaceContext.folderName || 'workspace').slice(0, 120) };
    return projectDevelopmentIdentity;
  } catch (error) {
    projectDevelopmentIdentity = null;
    return { available: false, reason: String(error?.message || error).slice(0, 240) };
  }
}

function projectDevelopmentMemoryKey() {
  return projectDevelopmentIdentity?.key ? `${PROJECT_DEVELOPMENT_MEMORY_PREFIX}${projectDevelopmentIdentity.key}` : '';
}

function projectDevelopmentLoadMemory() {
  const key = projectDevelopmentMemoryKey();
  if (!key) return null;
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    if (!value || value.schemaVersion !== 1 || value.workspaceFingerprint !== projectDevelopmentIdentity.key) return null;
    return {
      schemaVersion: 1,
      workspaceFingerprint: projectDevelopmentIdentity.key,
      folder: String(value.folder || projectDevelopmentIdentity.folder || 'workspace').slice(0, 120),
      updatedAt: String(value.updatedAt || ''),
      decisions: Array.isArray(value.decisions) ? value.decisions.slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.decisions) : [],
      runs: Array.isArray(value.runs) ? value.runs.slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.runs) : [],
      checkpoints: Array.isArray(value.checkpoints) ? value.checkpoints.slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.checkpoints) : [],
      ownedChanges: Array.isArray(value.ownedChanges) ? value.ownedChanges.slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.ownedChanges) : []
    };
  } catch (_) { return null; }
}

function projectDevelopmentSaveMemory(memory) {
  const key = projectDevelopmentMemoryKey();
  if (!key || !memory) return false;
  const value = {
    schemaVersion: 1,
    workspaceFingerprint: projectDevelopmentIdentity.key,
    folder: String(memory.folder || projectDevelopmentIdentity.folder || 'workspace').slice(0, 120),
    updatedAt: new Date().toISOString(),
    decisions: (Array.isArray(memory.decisions) ? memory.decisions : []).slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.decisions),
    runs: (Array.isArray(memory.runs) ? memory.runs : []).slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.runs),
    checkpoints: (Array.isArray(memory.checkpoints) ? memory.checkpoints : []).slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.checkpoints),
    ownedChanges: (Array.isArray(memory.ownedChanges) ? memory.ownedChanges : []).slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.ownedChanges)
  };
  try {
    let serialized = JSON.stringify(value);
    while (serialized.length > PROJECT_DEVELOPMENT_MEMORY_LIMITS.characters && (value.runs.length || value.checkpoints.length || value.ownedChanges.length || value.decisions.length)) {
      if (value.runs.length) value.runs.shift();
      else if (value.checkpoints.length) value.checkpoints.shift();
      else if (value.ownedChanges.length) value.ownedChanges.shift();
      else value.decisions.shift();
      serialized = JSON.stringify(value);
    }
    localStorage.setItem(key, serialized);
    return true;
  } catch (_) { return false; }
}

function projectDevelopmentRedact(value, maximum = 1200) {
  const text = String(value || '');
  const safe = typeof globalThis.RunMindP4?.redactText === 'function' ? globalThis.RunMindP4.redactText(text, maximum) : text.slice(0, maximum);
  return safe.replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]')
    .replace(/((?:token|secret|password|passwd|api[_-]?key|authorization|client[_-]?secret)\s*[:=]\s*)[^\s,;&}]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:token|secret|password|api[_-]?key|authorization|credential|session|code)=)[^&#\s]+/gi, '$1[REDACTED]');
}

function projectDevelopmentHashText(value) {
  if (!globalThis.crypto?.subtle || typeof TextEncoder !== 'function') throw new Error('SHA-256 is unavailable in this WebView context.');
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value ?? '')))
    .then(bytes => [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, '0')).join(''));
}

async function projectDevelopmentHashBlob(file) {
  if (!globalThis.crypto?.subtle || !file || typeof file.arrayBuffer !== 'function') throw new Error('SHA-256 file hashing is unavailable.');
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map(value => value.toString(16).padStart(2, '0')).join('');
}

function projectDevelopmentParseGitStatus(snapshot) {
  const lines = String(snapshot?.status || '').split(/\r?\n/).filter(Boolean);
  const branchLine = lines.find(line => line.startsWith('## ')) || '';
  const files = [];
  for (const line of lines) {
    if (line.startsWith('## ') || line.length < 4) continue;
    const x = line[0], y = line[1];
    const rawPath = line.slice(3);
    const rename = rawPath.split(' -> ');
    const path = (rename.length > 1 ? rename.at(-1) : rawPath).replace(/^"|"$/g, '');
    files.push({ path, originalPath: rename.length > 1 ? rename[0].replace(/^"|"$/g, '') : null, indexStatus: x, worktreeStatus: y,
      staged: x !== ' ' && x !== '?', unstaged: y !== ' ' && y !== '?', untracked: x === '?' && y === '?',
      conflicted: x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D') });
  }
  const unique = new Map(files.map(item => [item.path.toLowerCase(), item]));
  for (const path of Array.isArray(snapshot?.untrackedPaths) ? snapshot.untrackedPaths : []) {
    const normalized = String(path || '').replace(/\\/g, '/');
    if (normalized && !unique.has(normalized.toLowerCase())) unique.set(normalized.toLowerCase(), { path: normalized, indexStatus: '?', worktreeStatus: '?', staged: false, unstaged: false, untracked: true, conflicted: false });
  }
  const rows = [...unique.values()];
  return {
    branch: String(snapshot?.branch || branchLine.replace(/^##\s*/, '').split('...')[0] || 'unknown'),
    branchStatus: branchLine,
    files: rows,
    changedPaths: [...new Set(rows.flatMap(item => [item.path, item.originalPath].filter(Boolean)))].slice(0, 500),
    conflictedPaths: [...new Set([...rows.filter(item => item.conflicted).map(item => item.path), ...(snapshot?.conflictPaths || [])])].slice(0, 200),
    stagedCount: rows.filter(item => item.staged).length,
    unstagedCount: rows.filter(item => item.unstaged).length,
    untrackedCount: rows.filter(item => item.untracked).length,
    conflictCount: rows.filter(item => item.conflicted).length,
    aheadBehind: (branchLine.match(/\[(.*?)\]/)?.[1] || '').slice(0, 120)
  };
}

function projectDevelopmentDiffPaths(diff) {
  const output = [];
  for (const line of String(diff || '').split(/\r?\n/)) if (line.startsWith('+++ b/')) output.push(line.slice(6));
  return [...new Set(output)].slice(0, 500);
}

function projectDevelopmentAnalyzeGitSnapshot(index, snapshot) {
  const current = snapshot?.current || snapshot || {};
  const status = projectDevelopmentParseGitStatus(current);
  const staged = projectIndexParseUnifiedDiff(current?.stagedDiff || '');
  const unstaged = projectIndexParseUnifiedDiff(current?.unstagedDiff || '');
  const branch = projectIndexParseUnifiedDiff(snapshot?.branchComparison?.diff || '');
  const parsedFiles = new Map();
  const mergeDiff = parsed => {
    for (const file of parsed?.files || []) {
      const key = String(file.path || file.oldPath || '').toLowerCase();
      if (!key) continue;
      const existing = parsedFiles.get(key) || { path: file.path, oldPath: file.oldPath, status: file.status, addedLines: [], removedLines: [], changedLineRanges: [], binary: false };
      existing.path = file.path || existing.path;
      existing.oldPath = file.oldPath || existing.oldPath;
      if (file.status && file.status !== 'modified') existing.status = file.status;
      existing.addedLines.push(...(file.addedLines || []));
      existing.removedLines.push(...(file.removedLines || []));
      existing.changedLineRanges.push(...(file.changedLineRanges || []));
      existing.binary ||= file.binary === true;
      parsedFiles.set(key, existing);
    }
  };
  mergeDiff(branch);
  mergeDiff(staged);
  mergeDiff(unstaged);
  const indexedByPath = new Map((index?.files || []).map(file => [file.path.toLowerCase(), file]));
  // Untracked files are intentionally absent from Git's unified diff. The project index has their content,
  // so treat their complete declaration ranges as new code rather than silently omitting symbol impact.
  for (const row of status.files.filter(item => item.untracked)) {
    const key = row.path.toLowerCase();
    if (parsedFiles.has(key)) continue;
    const record = indexedByPath.get(key);
    const lineCount = record?.analysisSource ? String(record.analysisSource).split(/\r?\n/).length : 0;
    parsedFiles.set(key, { path: row.path, oldPath: row.path, status: 'untracked', addedLines: [], removedLines: [], changedLineRanges: lineCount ? [{ start: 1, end: lineCount, kind: 'added' }] : [], binary: false, wholeFile: true });
  }
  const combinedDiff = {
    files: [...parsedFiles.values()],
    changedPaths: [...new Set([...status.changedPaths, ...branch.changedPaths, ...staged.changedPaths, ...unstaged.changedPaths])].slice(0, 1000),
    addedLineCount: branch.addedLineCount + staged.addedLineCount + unstaged.addedLineCount,
    removedLineCount: branch.removedLineCount + staged.removedLineCount + unstaged.removedLineCount,
    binaryFiles: [...new Set([...branch.binaryFiles, ...staged.binaryFiles, ...unstaged.binaryFiles])]
  };
  const changedPaths = combinedDiff.changedPaths.slice(0, 1000);
  const inferred = index ? projectIndexInferChangedSymbols(index, combinedDiff) : { symbols: [], removedCandidates: [] };
  let impact = null;
  if (index && changedPaths.length) {
    try {
      impact = projectIndexAnalyzeChangeImpact(index, changedPaths, inferred.symbols, {
        source: snapshot?.branchComparison ? 'git-working-tree-and-branch' : 'git-working-tree',
        diffLineRanges: combinedDiff.files.map(file => ({ path: file.path, ranges: file.changedLineRanges || [], removedLines: file.removedLines || [] })),
        git: { branch: status.branch, baseRef: snapshot?.branchComparison?.baseRef || null, branchComparisonAvailable: !!snapshot?.branchComparison, branchComparisonTruncated: snapshot?.branchComparison?.truncated === true }
      });
    } catch (error) { impact = { available: false, message: String(error?.message || error).slice(0, 300) }; }
  }
  const diffPaths = [...new Set(combinedDiff.files.map(file => file.path).filter(Boolean))].slice(0, 1000);
  const testImpact = impact?.testImpact || null;
  return {
    available: true,
    branch: status.branch,
    baseRef: snapshot?.branchComparison?.baseRef || null,
    status: status.branchStatus,
    changedFiles: status.files,
    changedPaths,
    diffPaths,
    changedSymbols: impact?.changedSymbols || inferred.symbols,
    removedSymbolCandidates: inferred.removedCandidates,
    diffSummary: { files: combinedDiff.files.length, addedLines: combinedDiff.addedLineCount, removedLines: combinedDiff.removedLineCount, binaryFiles: combinedDiff.binaryFiles },
    summary: { changed: changedPaths.length, staged: status.stagedCount, unstaged: status.unstagedCount, untracked: status.untrackedCount, conflicted: status.conflictCount,
      directDependents: impact?.summary?.directDependents || 0, transitiveDependents: impact?.summary?.transitiveDependents || 0,
      affectedTests: testImpact?.summary?.recommendedTests || 0, affectedAssets: impact?.summary?.assetConsumers || 0,
      riskScore: impact?.risk?.score ?? null, confidenceScore: impact?.confidence?.score ?? null },
    conflicts: { paths: status.conflictedPaths, count: status.conflictedPaths.length, unmergedIndexEntries: Array.isArray(current?.conflictIndexEntries) ? current.conflictIndexEntries.slice(0, 100) : [] },
    whitespace: current?.diffCheck || { exitCode: null, output: '' },
    architectureImpact: impact,
    testImpact,
    diffs: { staged: String(current?.stagedDiff || '').slice(0, 220000), unstaged: String(current?.unstagedDiff || '').slice(0, 220000), branch: String(snapshot?.branchComparison?.diff || '').slice(0, 220000) },
    branchComparison: snapshot?.branchComparison ? { baseRef: snapshot.branchComparison.baseRef, mergeBase: snapshot.branchComparison.mergeBase || null, truncated: snapshot.branchComparison.truncated === true } : null,
    limitations: [
      'Git status, staged/unstaged tracked diffs and optional base-ref comparison are repository evidence. Untracked file contents are read from the already-authorized project index; Git itself does not include them in unified diffs.',
      'Architecture and test relationships are derived from the current bounded static project index, not runtime execution.',
      'A Git status snapshot cannot attribute pre-existing changes to RunMind. Agent-owned changes are tracked separately when RunMind writes them.',
      'Merge conflict status is detected from Git index/status evidence; conflict markers in arbitrary files are not exhaustively searched.',
      'Istanbul/LCOV coverage provides line execution counts, not individual test-to-line attribution. Test recommendations therefore combine import graph, asset links and explicitly labeled filename heuristics.'
    ]
  };
}

function projectDevelopmentPackageRecords(index) {
  return (Array.isArray(index?.manifests) ? index.manifests : []).filter(item => /(^|\/)package\.json$/i.test(item.path || '')).map(item => {
    try { const data = JSON.parse(item.text); return { path: item.path, data }; }
    catch (_) { return { path: item.path, data: null, invalid: true }; }
  });
}


function projectDevelopmentDiscoverTestFiles(files = []) {
  const codeExtension = /\.(?:[cm]?[jt]sx?|py|pyi|go|rs|cs|fs|vb|java|kt|kts|php|rb|swift)$/i;
  const conventionalName = /(?:\.(?:test|spec|cy|e2e|integration)\.(?:[cm]?[jt]sx?|py|pyi|cs|fs|vb|java|kt|kts)|_test\.go|(?:^|\/)test_[^/]+\.py|(?:^|\/)[^/]+Test\.java)$/i;
  const conventionalDirectory = /(?:^|\/)(?:__tests__|tests?|specs?|e2e|integration)(?:\/|$)/i;
  const rows = [];
  for (const file of Array.isArray(files) ? files : []) {
    const path = projectDevelopmentNormalizeTargetPath(file?.path);
    if (!path || !codeExtension.test(path) || !(conventionalName.test(path) || conventionalDirectory.test(path))) continue;
    rows.push({ path, language: String(file.language || 'unknown'), detection: conventionalName.test(path) ? 'conventional-test-filename' : 'conventional-test-directory', confidence: 'heuristic' });
  }
  rows.sort((a,b) => a.path.localeCompare(b.path));
  return { files: rows.slice(0, 1000), total: rows.length, truncated: rows.length > 1000 };
}

function projectDevelopmentBuildTestAnalysis(index, memory, ciResults = []) {
  const manifests = projectDevelopmentPackageRecords(index);
  const packages = manifests.filter(item => item.data);
  const scripts = packages.flatMap(item => Object.entries(item.data.scripts || {}).map(([name, command]) => ({ packagePath: item.path, name, command: String(command).slice(0, 500), category: /test|spec|vitest|jest|mocha|playwright|tap/i.test(name + ' ' + command) ? 'test' : /build|bundle|compile|tsc|vite|webpack|rollup|esbuild/i.test(name + ' ' + command) ? 'build' : /lint|eslint|prettier|format|typecheck|check/i.test(name + ' ' + command) ? 'quality' : 'other' })));
  const files = Array.isArray(index?.files) ? index.files : [];
  const testFiles = files.filter(file => /(^|\/)(?:__tests__\/.*|.*\.(?:test|spec)\.(?:[cm]?[jt]sx?))$/i.test(file.path)).map(file => file.path).slice(0, 500);
  const discoveredTestFiles = projectDevelopmentDiscoverTestFiles(files);
  const ciFiles = files.filter(file => /(^|\/)(?:\.github\/workflows\/[^/]+\.(?:ya?ml)|\.gitlab-ci\.ya?ml|azure-pipelines\.ya?ml|\.circleci\/config\.ya?ml)$/i.test(file.path)).map(file => ({ path: file.path,
    provider: file.path.includes('.github/workflows/') ? 'GitHub Actions' : file.path.endsWith('.gitlab-ci.yml') || file.path.endsWith('.gitlab-ci.yaml') ? 'GitLab CI' : file.path.includes('.circleci/') ? 'CircleCI' : 'Azure Pipelines',
    jobNames: [...String(file.text || '').matchAll(/^\s{0,4}([A-Za-z0-9_.-]+):\s*$/gm)].map(match => match[1]).filter(name => !['name','on','permissions','env','defaults','concurrency'].includes(name)).slice(0, 40) }));
  const dependencies = packages.flatMap(item => Object.keys({ ...(item.data.dependencies || {}), ...(item.data.devDependencies || {}) }));
  const referenced = new Set(scripts.flatMap(script => [...script.command.matchAll(/\b(vitest|jest|mocha|playwright|eslint|prettier|tsc|vite|webpack|rollup|esbuild)\b/gi)].map(match => match[1].toLowerCase())));
  const dependencyNames = new Set(dependencies.map(value => value.toLowerCase()));
  const toolingSignals = [...referenced].map(name => ({ name, declared: dependencyNames.has(name) || (name === 'tsc' && dependencyNames.has('typescript')), note: dependencyNames.has(name) || (name === 'tsc' && dependencyNames.has('typescript')) ? 'Declared in package metadata.' : 'Referenced by a script but not declared as a direct dependency; it may be provided by a workspace, package manager, or global installation.' }));
  const runs = Array.isArray(memory?.runs) ? memory.runs : [];
  const recent = runs.slice(-80);
  const groups = new Map();
  for (const run of recent) {
    const key = `${run.kind}|${run.commandKey}`;
    const row = groups.get(key) || { kind: run.kind, command: run.command, runs: [], failures: new Map(), successCount: 0, failureCount: 0 };
    row.runs.push(run);
    if (run.success) row.successCount++; else { row.failureCount++; const item = row.failures.get(run.failureSignature) || { signature: run.failureSignature, count: 0, excerpt: run.excerpt }; item.count++; row.failures.set(run.failureSignature, item); }
    groups.set(key, row);
  }
  const runHistory = [...groups.values()].map(row => {
    const environmentGroups = new Map();
    for (const run of row.runs) {
      if (!run.environment) continue;
      const key = JSON.stringify(run.environment);
      const environment = environmentGroups.get(key) || { environment: run.environment, attempts: 0, successCount: 0, failureCount: 0 };
      environment.attempts++;
      if (run.success) environment.successCount++; else environment.failureCount++;
      environmentGroups.set(key, environment);
    }
    const environmentOutcomes = [...environmentGroups.values()].slice(0, 10);
    const outcomePatterns = new Set(environmentOutcomes.map(item => `${item.successCount > 0 ? 'pass' : ''}:${item.failureCount > 0 ? 'fail' : ''}`));
    const environmentOutcomeDiffers = environmentOutcomes.length > 1 && outcomePatterns.size > 1;
    return { kind: row.kind, command: row.command, attempts: row.runs.length, successCount: row.successCount, failureCount: row.failureCount,
      flaky: row.successCount > 0 && row.failureCount > 0,
      recurringFailures: [...row.failures.values()].filter(item => item.count >= 2).map(item => ({ count: item.count, excerpt: item.excerpt })).slice(0, 5),
      environmentVariants: environmentOutcomes, environmentVaried: environmentOutcomes.length > 1, environmentOutcomeDiffers,
      environmentSignal: environmentOutcomeDiffers ? 'Possible environment-sensitive outcome: success/failure patterns differ across recorded runtime or package-manager environments. Investigate; this does not prove causation.' : '',
      latest: row.runs.at(-1) ? { at: row.runs.at(-1).at, success: row.runs.at(-1).success, exitCode: row.runs.at(-1).exitCode, durationMs: row.runs.at(-1).durationMs, environment: row.runs.at(-1).environment || null } : null
    };
  }).slice(0, 50);
  const comparisons = [];
  for (const ci of (Array.isArray(ciResults) ? ciResults : []).slice(0, 100)) {
    const suite = String(ci?.suite || ci?.script || '').trim().slice(0, 120);
    const local = recent.filter(run => run.command === suite || run.scriptName === suite).at(-1);
    const status = String(ci?.status || '').toLowerCase();
    comparisons.push({ suite, ciStatus: status || 'unknown', ciRun: String(ci?.run_id || '').slice(0, 120), completedAt: String(ci?.completed_at || '').slice(0, 40),
      localStatus: local ? (local.success ? 'passed' : 'failed') : 'not-recorded', outcome: !local ? 'no-local-result' : !/^(success|passed|pass|succeeded|failure|failed|error)$/i.test(status) ? 'ci-status-unknown' : (local.success === /^(success|passed|pass|succeeded)$/i.test(status) ? 'match' : 'difference'),
      note: 'CI facts are user-supplied evidence; RunMind does not query a CI provider or infer remote job status.' });
  }
  return {
    available: true,
    packages: packages.map(item => ({ path: item.path, name: String(item.data.name || '').slice(0, 120), packageManager: item.data.packageManager || null, engines: item.data.engines || {}, scripts: Object.keys(item.data.scripts || {}) })),
    scripts: scripts.slice(0, 200),
    scriptSummary: { total: scripts.length, test: scripts.filter(item => item.category === 'test').length, build: scripts.filter(item => item.category === 'build').length, quality: scripts.filter(item => item.category === 'quality').length },
    topology: index?.buildTopology ? { ecosystems: index.buildTopology.ecosystems || [], counts: index.buildTopology.counts || {}, buildTargets: (index.buildTopology.buildTargets || []).slice(0, 80), testTargets: (index.buildTopology.testTargets || []).slice(0, 80), qualityTargets: (index.buildTopology.qualityTargets || []).slice(0, 80), workflows: (index.buildTopology.workflows || []).slice(0, 50), relationships: (index.buildTopology.relationships || []).slice(0, 150), truncated: !!index.buildTopology.truncated, executionPerformed: false, note: index.buildTopology.note || '' } : { available: false, message: 'Refresh the Project Understanding index to build static build/test/CI topology.' },
    testFiles,
    discoveredTestFiles: discoveredTestFiles.files,
    testFileDiscovery: { total: discoveredTestFiles.total, truncated: discoveredTestFiles.truncated, methods: ['conventional test filename', 'conventional test directory'], note: 'Cross-ecosystem test files are filename/directory candidates only; RunMind does not parse every language or claim that each discovered file is executed by a configured test runner.' },
    toolingSignals,
    ci: { configured: ciFiles, providerCount: new Set(ciFiles.map(item => item.provider)).size, comparisons },
    history: { recordedRuns: recent.length, commands: runHistory, flakyCommands: runHistory.filter(item => item.flaky), recurringFailures: runHistory.filter(item => item.recurringFailures.length), environmentVariantCommands: runHistory.filter(item => item.environmentVaried), environmentSensitiveCommands: runHistory.filter(item => item.environmentOutcomeDiffers) },
    verification: { buildsOrTestsExecutedByThisAnalysis: false, ciQueried: false },
    limitations: ['Local run history begins when RunMind 3.3.0 project execution is used; older runs cannot be reconstructed reliably.', 'Test flakiness is a heuristic: the same recorded command having both successful and failed outcomes across separate runs.', 'Environment snapshots are recorded by approved RunMind script runs only. Different success/failure patterns across captured Node.js, package-manager, OS or PowerShell contexts are an investigation signal, not proof of cause; other variables and installed package state may be missing.', 'CI files are statically identified. Remote CI outcomes are compared only when explicitly supplied as ci_results.', 'Script declarations are inspected; scripts are not executed by this read-only analysis.']
  };
}


function projectDevelopmentNormalizeTargetPath(value) {
  const normalized = String(value || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  if (!normalized || normalized.split('/').some(part => part === '..' || part === '.')) return '';
  return normalized;
}

function projectDevelopmentTargetDirectory(value) {
  const path = projectDevelopmentNormalizeTargetPath(value);
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function projectDevelopmentBuildTargetId(kind, target) {
  return `${String(kind || '').toLowerCase()}::${projectDevelopmentNormalizeTargetPath(target?.source)}::${String(target?.name || '').trim()}`;
}

function projectDevelopmentPackageManager(index, packagePath, packageData) {
  const directory = projectDevelopmentNormalizeTargetPath(packagePath);
  const declared = String(packageData?.packageManager || '').split('@')[0].toLowerCase();
  const supported = new Set(['npm', 'pnpm', 'yarn', 'bun']);
  const allLocks = Array.isArray(index?.toolchains?.lockfiles) ? index.toolchains.lockfiles : [];
  const scopedLocks = allLocks.filter(item => projectDevelopmentTargetDirectory(item.file) === directory);
  const locks = scopedLocks.length ? scopedLocks : (!directory ? allLocks : []);
  const managers = [...new Set(locks.map(item => String(item.manager || '').toLowerCase()).filter(Boolean))];
  const rootManager = String(index?.toolchains?.packageManager || '').toLowerCase();
  const manager = declared || (managers.length === 1 ? managers[0] : rootManager);
  const inheritsRootManager = !declared && scopedLocks.length === 0;
  const conflicts = managers.some(value => value !== manager) || (inheritsRootManager && index?.toolchains?.conflictingPackageManagerSignals === true);
  if (!manager || !supported.has(manager)) return { supported: false, manager: manager || null, reason: managers.length > 1 ? 'Multiple package-manager lockfiles are present and no unambiguous packageManager declaration selects one.' : 'No supported package manager is declared or uniquely identified by a lockfile.' };
  if (conflicts) return { supported: false, manager, reason: `The declared/detected ${manager} package manager conflicts with one or more lockfiles. Resolve the package-manager conflict before running this target.` };
  return { supported: true, manager, reason: declared ? 'Package manager is declared by this package manifest.' : 'Package manager is selected from unambiguous lockfile/project metadata.' };
}

function projectDevelopmentDescribeBuildTargetExecution(index, kind, target) {
  const source = projectDevelopmentNormalizeTargetPath(target?.source);
  if (!source) return { supported: false, strategy: 'none', reason: 'Target source is not a safe workspace-relative path.' };
  const files = Array.isArray(index?.files) ? index.files : [];
  const sourceFile = files.find(file => projectDevelopmentNormalizeTargetPath(file.path).toLowerCase() === source.toLowerCase());
  if (!sourceFile) return { supported: false, strategy: 'none', reason: 'Target source is not present in the current project index. Refresh the index before execution.' };
  const directory = projectDevelopmentTargetDirectory(source);
  const basename = source.split('/').pop().toLowerCase();
  const targetName = String(target?.name || '').trim();
  if (target.ecosystem === 'node') {
    const record = projectDevelopmentPackageRecords(index).find(item => projectDevelopmentNormalizeTargetPath(item.path).toLowerCase() === source.toLowerCase() && item.data);
    if (!record || typeof record.data.scripts?.[targetName] !== 'string') return { supported: false, strategy: 'none', reason: 'The exact package.json script is no longer declared. Refresh the project index.' };
    const manager = projectDevelopmentPackageManager(index, directory, record.data);
    if (!manager.supported) return { supported: false, strategy: 'package-script', packagePath: directory, script: targetName, packageManager: manager.manager, reason: manager.reason };
    return { supported: true, strategy: 'package-script', packagePath: directory, script: targetName, packageManager: manager.manager, commandPreview: `${manager.manager} run ${targetName}`, reason: manager.reason };
  }
  if (target.ecosystem === 'dotnet' && /\.(?:csproj|fsproj|vbproj|sln|slnx)$/i.test(source)) {
    const operation = kind === 'test' ? 'test' : 'build';
    return { supported: true, strategy: 'native-argv', executable: 'dotnet', arguments: [operation, source.split('/').pop()], workingDirectory: directory, commandPreview: `dotnet ${operation} "${source.split('/').pop()}"`, riskNote: 'MSBuild project targets and package restore may execute project-defined tasks and access configured package sources.' };
  }
  if (target.ecosystem === 'go' && basename === 'go.work') return { supported: false, strategy: 'none', reason: 'A go.work workspace may contain multiple modules; RunMind will recommend it but will not guess a workspace-wide package pattern. Use the individual go.mod targets.' };
  if (target.ecosystem === 'go' && basename === 'go.mod') {
    const operation = kind === 'test' ? 'test' : 'build';
    return { supported: true, strategy: 'native-argv', executable: 'go', arguments: [operation, './...'], workingDirectory: directory, commandPreview: `go ${operation} ./...`, riskNote: 'The Go tool may download modules and execute cgo/compiler tooling configured by the project.' };
  }
  if (target.ecosystem === 'rust' && basename === 'cargo.toml') {
    const operation = kind === 'test' ? 'test' : 'build';
    return { supported: true, strategy: 'native-argv', executable: 'cargo', arguments: [operation], workingDirectory: directory, commandPreview: `cargo ${operation}`, riskNote: 'Cargo may download dependencies and compile/run project build scripts and procedural macros.' };
  }
  if (target.ecosystem === 'python' && basename === 'pyproject.toml') {
    const operation = kind === 'test' ? ['-m', 'pytest'] : kind === 'build' ? ['-m', 'build'] : null;
    if (!operation) return { supported: false, strategy: 'none', reason: 'This Python target kind has no supported fixed invocation.' };
    return { supported: true, strategy: 'native-argv', executable: 'python', arguments: operation, workingDirectory: directory, commandPreview: `python ${operation.join(' ')}`, riskNote: kind === 'test' ? 'Pytest executes project test code, which may write files or access the network.' : 'Python packaging backends may execute project-defined build hooks.' };
  }
  if (target.ecosystem === 'java-maven' && basename === 'pom.xml') {
    const operation = kind === 'test' ? 'test' : kind === 'build' ? 'package' : null;
    if (!operation) return { supported: false, strategy: 'none', reason: 'This Maven target kind has no supported fixed invocation.' };
    return { supported: true, strategy: 'native-argv', executable: 'mvn', arguments: [operation], workingDirectory: directory, commandPreview: `mvn ${operation}`, riskNote: 'Maven may access remote repositories and execute project-configured plugins and lifecycle goals.' };
  }
  if (target.ecosystem === 'java-gradle' && /^build\.gradle(?:\.kts)?$|^settings\.gradle(?:\.kts)?$/i.test(basename)) {
    const wrapper = files.find(file => {
      const path = projectDevelopmentNormalizeTargetPath(file.path);
      return path.toLowerCase() === `${directory ? `${directory}/` : ''}gradlew.bat`.toLowerCase();
    });
    if (!wrapper) return { supported: false, strategy: 'none', reason: 'No indexed gradlew.bat wrapper exists. RunMind will not guess a global Gradle installation.' };
    const operation = kind === 'test' ? 'test' : kind === 'build' ? 'build' : null;
    if (!operation) return { supported: false, strategy: 'none', reason: 'This Gradle target kind has no supported fixed invocation.' };
    const relativeWrapper = directory ? `.${'\\'}gradlew.bat` : `.${'\\'}gradlew.bat`;
    return { supported: true, strategy: 'native-argv', executable: relativeWrapper, arguments: [operation], workingDirectory: directory, commandPreview: `${relativeWrapper} ${operation}`, riskNote: 'The Gradle wrapper may download a Gradle distribution and execute project build scripts and plugins.' };
  }
  if (target.ecosystem === 'make' && basename === 'makefile' && /^[A-Za-z0-9_.-]{1,100}$/.test(targetName) && !targetName.startsWith('.')) {
    return { supported: true, strategy: 'native-argv', executable: 'make', arguments: [targetName], workingDirectory: directory, commandPreview: `make ${targetName}`, riskNote: 'Make executes the exact recipe declared in the project Makefile and may run arbitrary commands.' };
  }
  return { supported: false, strategy: 'none', reason: target.ecosystem === 'cmake' ? 'CMake target uses a build-directory placeholder. Configure/build-directory selection is not inferred, so this target is recommendation-only.' : `No fixed, reviewed executor is registered for ecosystem '${String(target.ecosystem || 'unknown')}'.` };
}

function projectDevelopmentBuildTargetCatalog(index) {
  const topology = index?.buildTopology || (typeof projectIndexBuildTopology === 'function' ? projectIndexBuildTopology(index?.files || [], index?.manifests || [], index?.toolchains || {}) : null);
  if (!topology) return { available: false, targets: [], truncated: true, note: 'Build or refresh Project Understanding to discover targets.' };
  const targets = [], seen = new Set();
  for (const [kind, field] of [['build', 'buildTargets'], ['test', 'testTargets'], ['quality', 'qualityTargets']]) {
    for (const target of Array.isArray(topology[field]) ? topology[field] : []) {
      const id = projectDevelopmentBuildTargetId(kind, target);
      if (seen.has(id)) continue;
      seen.add(id);
      const execution = projectDevelopmentDescribeBuildTargetExecution(index, kind, target);
      targets.push({ id, kind, ecosystem: String(target.ecosystem || 'unknown'), name: String(target.name || '').slice(0, 100), command: String(target.command || '').slice(0, 300), source: projectDevelopmentNormalizeTargetPath(target.source), confidence: target.confidence || 'inferred', declaredCommand: target.declaredCommand ? String(target.declaredCommand).slice(0, 500) : null, execution });
    }
  }
  return { available: true, targets, truncated: topology.truncated === true, counts: topology.counts || {}, note: topology.note || '' };
}

function projectDevelopmentTargetEcosystemMatchesPath(ecosystem, value) {
  const path = projectDevelopmentNormalizeTargetPath(value);
  const name = path.split('/').pop().toLowerCase();
  const patterns = {
    node: /\.(?:[cm]?js|jsx|[cm]?ts|tsx|json|jsonc|html?|css|scss|less|vue|svelte)$/i,
    dotnet: /\.(?:cs|fs|vb|xaml|props|targets)$/i,
    go: /\.go$/i,
    rust: /\.rs$/i,
    python: /\.(?:py|pyi)$/i,
    'java-maven': /\.(?:java|kt|kts)$/i,
    'java-gradle': /\.(?:java|kt|kts)$/i,
    make: /\.(?:c|h|cc|hh|cpp|hpp|cxx|hxx|mk)$/i,
    cmake: /\.(?:c|h|cc|hh|cpp|hpp|cxx|hxx)$/i
  };
  if (ecosystem === 'go' && (name === 'go.mod' || name === 'go.sum' || name === 'go.work' || name === 'go.work.sum')) return true;
  if (ecosystem === 'rust' && (name === 'cargo.toml' || name === 'cargo.lock')) return true;
  if (ecosystem === 'python' && name === 'pyproject.toml') return true;
  if (ecosystem === 'java-maven' && name === 'pom.xml') return true;
  if (ecosystem === 'java-gradle' && /^settings\.gradle(?:\.kts)?$|^build\.gradle(?:\.kts)?$/i.test(name)) return true;
  if (ecosystem === 'make' && /^(?:makefile|gnumakefile|[^/]+\.mk)$/i.test(name)) return true;
  if (ecosystem === 'cmake' && (name === 'cmakelists.txt' || /\.cmake$/i.test(name))) return true;
  if (ecosystem === 'dotnet' && /\.(?:csproj|fsproj|vbproj|sln|slnx|props|targets)$/i.test(name)) return true;
  if (ecosystem === 'node' && /^(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|npm-shrinkwrap\.json|tsconfig(?:\.[^/]+)?\.json)$/i.test(name)) return true;
  if (ecosystem === 'python' && /^(?:pytest\.ini|tox\.ini|setup\.cfg|requirements(?:[-.][^/]*)?\.txt)$/i.test(name)) return true;
  if (ecosystem === 'java-maven' && /^(?:pom\.xml|mvnw|mvnw\.cmd)$/i.test(name)) return true;
  if (ecosystem === 'java-gradle' && /^(?:settings|build)\.gradle(?:\.kts)?$|^gradlew(?:\.bat)?$/i.test(name)) return true;
  if (ecosystem === 'node' && /^(?:vite|webpack|rollup|jest|vitest|playwright|eslint|prettier)\.config\.[cm]?[jt]s$/i.test(name)) return true;
  return !!patterns[ecosystem]?.test(path);
}

function projectDevelopmentRecommendBuildTestTargets(index, changedPaths = []) {
  if (!index) return { available: false, message: 'Build the project index before recommending build/test targets.' };
  const rawChanges = Array.isArray(changedPaths) ? changedPaths : [changedPaths];
  const normalizedChanges = [...new Set(rawChanges.map(projectDevelopmentNormalizeTargetPath).filter(Boolean))].slice(0, 1000);
  const catalog = projectDevelopmentBuildTargetCatalog(index);
  const files = Array.isArray(index.files) ? index.files : [];
  const indexedPaths = new Map(files.map(file => [projectDevelopmentNormalizeTargetPath(file.path).toLowerCase(), file.path]));
  const matchedChanges = normalizedChanges.map(path => indexedPaths.get(path.toLowerCase()) || null).filter(Boolean);
  const unknownChanges = normalizedChanges.filter(path => !indexedPaths.has(path.toLowerCase()));
  const sourceLike = path => /\.(?:[cm]?[jt]sx?|py|pyi|go|rs|cs|fs|vb|java|kt|kts|c|h|cc|cpp|hpp|php|rb|swift|sh|ps1|sql|graphql|gql|proto|vue|svelte|html|htm|css|scss|less|svg|json|jsonc|ya?ml|toml|xml|gradle|props|targets|csproj|fsproj|vbproj|slnx?|mod|work|lock)$/i.test(path) || /(^|\/)(?:Makefile|Dockerfile|Jenkinsfile)$/i.test(path);
  const relevantChanges = matchedChanges.filter(sourceLike);
  const packageRecords = projectDevelopmentPackageRecords(index).filter(item => item.data);
  const packageDirectories = packageRecords.map(item => ({ path: item.path, directory: projectDevelopmentTargetDirectory(item.path) }));
  const nearestPackage = changedPath => packageDirectories.filter(item => item.directory === '' || changedPath === item.directory || changedPath.startsWith(`${item.directory}/`)).sort((a,b) => b.directory.length - a.directory.length)[0] || null;
  const matching = [];
  const isWithin = (path, directory) => !directory || path === directory || path.startsWith(`${directory}/`);
  const workflowRelations = Array.isArray(index.buildTopology?.relationships) ? index.buildTopology.relationships : [];
  for (const target of catalog.targets) {
    const directory = projectDevelopmentTargetDirectory(target.source);
    const linkedWorkflowPaths = workflowRelations.filter(item => item.kind === 'workflow-invokes-target'
      && projectDevelopmentNormalizeTargetPath(item.to).toLowerCase() === target.source.toLowerCase()
      && (!item.target || String(item.target).toLowerCase() === String(target.name).toLowerCase()))
      .map(item => projectDevelopmentNormalizeTargetPath(item.workflow || item.from)).filter(Boolean);
    const changedWorkflows = relevantChanges.filter(path => linkedWorkflowPaths.some(workflow => workflow.toLowerCase() === path.toLowerCase()));
    const related = [...new Set([
      ...relevantChanges.filter(path => isWithin(path, directory) && (path.toLowerCase() === target.source.toLowerCase() || projectDevelopmentTargetEcosystemMatchesPath(target.ecosystem, path))),
      ...changedWorkflows
    ])];
    if (!related.length) continue;
    let score = 0, confidence = 'medium', reason = '';
    const sourceChanged = relevantChanges.some(path => path.toLowerCase() === target.source.toLowerCase());
    if (sourceChanged) { score = 100; confidence = 'high'; reason = `The target declaration '${target.source}' itself changed.`; }
    else if (changedWorkflows.length) { score = 90; confidence = 'medium'; reason = `A CI workflow linked to this target changed: ${changedWorkflows.join(', ')}.`; }
    else if (target.ecosystem === 'node') {
      const targetPackage = packageDirectories.find(item => item.path.toLowerCase() === target.source.toLowerCase());
      const packageMatches = related.filter(path => nearestPackage(path)?.path.toLowerCase() === targetPackage?.path.toLowerCase());
      if (!packageMatches.length) continue;
      const hasNestedPackage = packageDirectories.some(item => item.directory && item.directory !== directory && item.directory.startsWith(directory ? `${directory}/` : '') && packageMatches.some(path => isWithin(path, item.directory)));
      const command = `${target.name} ${target.declaredCommand || ''}`.toLowerCase();
      const workspaceOrchestrator = /--workspaces|--workspace|\bpnpm\s+-r\b|\bnx\b|\bturbo\b|\blerna\b|\bworkspaces\b/.test(command);
      if (hasNestedPackage && !workspaceOrchestrator && directory === '') continue;
      score = hasNestedPackage ? (workspaceOrchestrator ? 80 : 30) : 75;
      confidence = hasNestedPackage && !workspaceOrchestrator ? 'low' : 'medium';
      reason = hasNestedPackage && !workspaceOrchestrator
        ? 'Changed files are in a nested package; this root script is retained only as a low-confidence candidate because it is not clearly a workspace orchestrator.'
        : `Changed files are within package scope '${target.source}'.`;
    } else {
      score = 65 + Math.min(20, directory.length / 4);
      confidence = 'medium';
      reason = `Changed files are within the project scope declared by '${target.source}'.`;
    }
    const relatedWorkflows = workflowRelations.filter(item => item.kind === 'workflow-invokes-target' && (item.to === target.source || item.target === target.name)).slice(0, 8).map(item => ({ path: item.workflow || item.from, provider: (index.buildTopology?.workflows || []).find(workflow => workflow.path === (item.workflow || item.from))?.provider || 'CI', job: item.job || null, confidence: item.confidence || 'heuristic' }));
    if (relatedWorkflows.length) reason += ` Related CI workflow evidence: ${relatedWorkflows.map(item => `${item.provider} ${item.path}${item.job ? ` job ${item.job}` : ''}`).join('; ')}.`;
    matching.push({ ...target, score, recommendationConfidence: confidence, reason, changedPaths: related.slice(0, 30), relatedWorkflows });
  }
  matching.sort((a,b) => b.score - a.score || a.kind.localeCompare(b.kind) || a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
  const tests = matching.filter(item => item.kind === 'test');
  const quality = matching.filter(item => item.kind === 'quality');
  const builds = matching.filter(item => item.kind === 'build');
  let testImpact = null;
  if (relevantChanges.length && typeof projectIndexAnalyzeTestImpact === 'function') {
    try { testImpact = projectIndexAnalyzeTestImpact(index, relevantChanges); }
    catch (error) { testImpact = { available: false, message: String(error?.message || error).slice(0, 240), executionPerformed: false }; }
  }
  const testFiles = Array.isArray(testImpact?.tests) ? testImpact.tests.slice(0, 100) : [];
  const knownTestPaths = new Set(testFiles.map(item => String(item.path || '').toLowerCase()));
  const discoveredTests = projectDevelopmentDiscoverTestFiles(files);
  const nonJavaScriptChanges = relevantChanges.filter(path => !['javascript', 'typescript'].includes(String(files.find(file => projectDevelopmentNormalizeTargetPath(file.path).toLowerCase() === path.toLowerCase())?.language || '')));
  const relatedTargetRoots = [...new Set(tests.map(item => projectDevelopmentTargetDirectory(item.source)))];
  for (const test of discoveredTests.files) {
    if (knownTestPaths.has(test.path.toLowerCase()) || !nonJavaScriptChanges.length) continue;
    const scope = relatedTargetRoots.find(directory => isWithin(test.path, directory) && nonJavaScriptChanges.some(path => isWithin(path, directory)));
    if (scope === undefined) continue;
    testFiles.push({ path: test.path, confidence: 'low', reason: 'Filename/directory and project-scope heuristic only; no language-aware dependency or test-method relationship was established.', evidence: nonJavaScriptChanges.filter(path => isWithin(path, scope)).slice(0, 10) });
    knownTestPaths.add(test.path.toLowerCase());
    if (testFiles.length >= 100) break;
  }
  const runnableCount = matching.filter(item => item.execution?.supported).length;
  const unsupportedCount = matching.length - runnableCount;
  const truncated = normalizedChanges.length !== rawChanges.length || catalog.truncated || matching.length > 150;
  return {
    available: true,
    mode: normalizedChanges.length ? 'change-aware' : 'catalog-only',
    changedPaths: normalizedChanges,
    matchedChangedPaths: matchedChanges,
    unmatchedChangedPaths: unknownChanges,
    relevantChangedPaths: relevantChanges,
    recommendations: { tests: tests.slice(0, 50), quality: quality.slice(0, 50), builds: builds.slice(0, 50), affectedTestFiles: testFiles, discoveredTestFiles: discoveredTests.files.slice(0, 200) },
    summary: { recommendedTestTargets: tests.length, recommendedQualityTargets: quality.length, recommendedBuildTargets: builds.length, affectedTestFiles: testFiles.length, runnableTargets: runnableCount, recommendationOnlyTargets: unsupportedCount, changedPathsWithoutIndexedMatch: unknownChanges.length },
    catalog: { total: catalog.targets.length, targets: catalog.targets.slice(0, 200).map(item => ({ id: item.id, kind: item.kind, ecosystem: item.ecosystem, name: item.name, command: item.command, source: item.source, confidence: item.confidence, executable: item.execution?.supported === true, executionReason: item.execution?.reason || item.execution?.riskNote || null })), truncated: catalog.truncated, counts: catalog.counts || {} },
    testImpact,
    truncated,
    executionPerformed: false,
    note: normalizedChanges.length
      ? 'Recommendations are derived from indexed project scopes, project references, workflow-to-target heuristics and the existing JS/TS import-based test-impact analysis. Confidence is shown per target. No build, test or CI command was executed.'
      : 'This is a target catalog, not a change-aware recommendation. Supply changed_paths or inspect Git changes to receive scoped recommendations. No build, test or CI command was executed.',
    limitations: [
      'Project scope matching uses project directories and file-type compatibility to avoid recommending unrelated root-level ecosystems; custom cross-language orchestration may still require explicit user selection.',
      'Project scope matching is static and may not capture build systems with dynamic project inclusion, generated source, custom MSBuild imports, Gradle convention plugins or Makefile-generated dependencies.',
      'JavaScript/TypeScript test-file impact uses the existing import graph; other ecosystems are recommended at project-target level rather than individual test-method level.',
      'CI workflow changes recommend only targets explicitly linked by the indexed workflow relationship; workflow parsing is still heuristic and does not prove a remote job ran or succeeded.',
      'Targets requiring inferred build directories, arbitrary configuration arguments, remote CI access or an unregistered executor remain recommendation-only.'
    ]
  };
}

function projectDevelopmentResolveBuildTarget(index, targetId) {
  const id = String(targetId || '').trim();
  if (!id) throw new Error('Provide an exact target_id returned by project_build_test_intelligence.');
  if (id.length > 1200) throw new Error('target_id exceeds 1200 characters; exact target IDs are never truncated.');
  const catalog = projectDevelopmentBuildTargetCatalog(index);
  const target = catalog.targets.find(item => item.id === id);
  if (!target) throw new Error('The requested build/test target is not in the current project index. Refresh Project Understanding and request a new plan.');
  if (!target.execution?.supported) throw new Error(target.execution?.reason || 'This target is recommendation-only and cannot be executed through the fixed RunMind executor.');
  return target;
}

function projectDevelopmentPowerShellQuote(value) {
  return `'${String(value ?? '').replace(/'/g, "''")}'`;
}

function projectDevelopmentBuildTargetPowerShellScript(plan) {
  if (!plan || plan.execution?.strategy !== 'native-argv') throw new Error('A fixed native-argument execution plan is required.');
  const executable = String(plan.execution.executable || '');
  const args = Array.isArray(plan.execution.arguments) ? plan.execution.arguments.map(value => String(value)) : [];
  if (!/^(?:dotnet|go|cargo|python|mvn|make)$/i.test(executable) && executable !== '.\\gradlew.bat') throw new Error('The target executable is not in the fixed allowlist.');
  if (!args.length || args.some(value => value.length > 500 || /[\r\n\0]/.test(value))) throw new Error('The fixed target arguments are invalid.');
  const executableLiteral = projectDevelopmentPowerShellQuote(executable);
  const argumentsLiteral = args.map(projectDevelopmentPowerShellQuote).join(' ');
  const commandCheck = executable.startsWith('.\\')
    ? `if (-not (Test-Path -LiteralPath ${executableLiteral} -PathType Leaf)) { Write-Error 'The indexed project wrapper is missing.'; exit 127 }`
    : `if (-not (Get-Command ${executableLiteral} -ErrorAction SilentlyContinue)) { Write-Error 'Required build/test tool is not available on PATH.'; exit 127 }`;
  return [
    "$ErrorActionPreference = 'Continue'",
    "$ProgressPreference = 'SilentlyContinue'",
    "$runMindOs = [Environment]::OSVersion.VersionString.Replace([char]13, ' ').Replace([char]10, ' ')",
    "$runMindPowerShell = [string]$PSVersionTable.PSVersion",
    "Write-Output ('[RunMind Environment] os={0}; powershell={1}' -f $runMindOs, $runMindPowerShell)",
    commandCheck,
    `& ${executableLiteral} ${argumentsLiteral}`,
    '$runMindExitCode = $LASTEXITCODE',
    'if ($null -eq $runMindExitCode) { $runMindExitCode = 1 }',
    'exit [int]$runMindExitCode'
  ].join('\n');
}

function projectDevelopmentDependencyAnalysis(index) {
  const packages = projectDevelopmentPackageRecords(index);
  const files = new Map((Array.isArray(index?.files) ? index.files : []).map(file => [file.path.toLowerCase(), file]));
  const packageLock = files.get('package-lock.json');
  let lock = null;
  if (packageLock) { try { lock = JSON.parse(packageLock.text); } catch (_) {} }
  const findings = [], items = [];
  const managerSignals = index?.toolchains || {};
  if (managerSignals.conflictingPackageManagerSignals) findings.push({ severity: 'error', message: 'package.json packageManager declaration conflicts with detected lockfile manager(s).', evidence: managerSignals.lockfiles || [] });
  if ((managerSignals.lockfiles || []).length > 1 && new Set(managerSignals.lockfiles.map(item => item.manager)).size > 1) findings.push({ severity: 'warning', message: 'Multiple package-manager lockfiles are present; verify which package manager is authoritative.', evidence: managerSignals.lockfiles });
  for (const entry of packages) {
    if (!entry.data) { findings.push({ severity: 'error', packagePath: entry.path, message: 'package.json is not valid JSON.' }); continue; }
    const declarations = { ...(entry.data.dependencies || {}), ...(entry.data.devDependencies || {}), ...(entry.data.optionalDependencies || {}) };
    for (const [name, spec] of Object.entries(declarations)) {
      const resolved = lock?.packages?.[`node_modules/${name}`]?.version || lock?.dependencies?.[name]?.version || null;
      const exact = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(spec));
      const mismatch = exact && resolved && String(spec).replace(/^v/, '') !== String(resolved).replace(/^v/, '');
      items.push({ name, packagePath: entry.path, declared: String(spec).slice(0, 120), resolved: resolved || null, exactDeclaration: exact, mismatch: !!mismatch });
      if (mismatch) findings.push({ severity: 'warning', packagePath: entry.path, package: name, message: `Exact package.json version ${spec} differs from lockfile resolution ${resolved}.` });
      if (lock && !resolved && !['workspace:', 'file:', 'link:', 'git+', 'https:', 'http:'].some(prefix => String(spec).startsWith(prefix))) findings.push({ severity: 'warning', packagePath: entry.path, package: name, message: 'Direct dependency is not represented in the root package-lock resolution table; verify workspace and nested package lockfile layout.' });
    }
  }
  const lockfiles = [...files.keys()].filter(path => /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i.test(path));
  const npmAudit = { available: lockfiles.length > 0, lockfile: packageLock ? 'package-lock.json' : lockfiles[0] || null, auditRequired: !!packages.some(item => item.data && Object.keys({ ...(item.data.dependencies || {}), ...(item.data.devDependencies || {}) }).length), vulnerabilityAudit: 'not-run', outdatedCheck: 'not-run' };
  return { available: true, packages: packages.length, dependencies: items.slice(0, 1000), findings: findings.slice(0, 300), summary: { declared: items.length, exactLockMismatches: items.filter(item => item.mismatch).length, findings: findings.length, lockfiles }, audit: npmAudit,
    limitations: ['Static outdated/vulnerability status cannot be established from package metadata and lockfiles alone. Run the selected package manager audit with fresh approval to query configured advisory sources.', 'Exact version mismatches are checked for npm package-lock v2/v3. Other lockfile formats are inventoried but not fully resolved by this static check.', 'Workspace, alias, git, URL and protocol-specific dependency declarations need package-manager-specific interpretation.'] };
}

function projectDevelopmentRecordRun(record) {
  if (!projectDevelopmentIdentity?.key || !record || !['test', 'build', 'audit', 'quality'].includes(record.kind)) return false;
  const memory = projectDevelopmentLoadMemory() || { decisions: [], runs: [], checkpoints: [], ownedChanges: [] };
  const safeCommand = projectDevelopmentRedact(record.command || record.scriptName || record.kind, 140);
  const excerpt = projectDevelopmentRedact(record.excerpt || '', 320);
  const normalized = safeCommand.toLowerCase().replace(/\s+/g, ' ').trim();
  const item = { id: crypto.randomUUID(), at: new Date().toISOString(), kind: record.kind, command: safeCommand, commandKey: normalized,
    scriptName: String(record.scriptName || '').slice(0, 100), success: record.success === true, exitCode: Number.isFinite(Number(record.exitCode)) ? Number(record.exitCode) : null,
    durationMs: Math.max(0, Math.min(3600000, Number(record.durationMs) || 0)), excerpt, environment: record.environment && typeof record.environment === 'object' ? Object.fromEntries(Object.entries(record.environment).slice(0, 8).map(([key, value]) => [String(key).slice(0, 40), projectDevelopmentRedact(value, 100)])) : null,
    failureSignature: record.success ? '' : String(record.failureSignature || excerpt.toLowerCase().replace(/\d+/g, '#').slice(0, 200)).slice(0, 200) };
  memory.runs.push(item);
  return projectDevelopmentSaveMemory(memory);
}

function projectDevelopmentPersistCheckpoints(checkpoints, operations = []) {
  if (!projectDevelopmentIdentity?.key) return false;
  const memory = projectDevelopmentLoadMemory() || { decisions: [], runs: [], checkpoints: [], ownedChanges: [] };
  const current = Array.isArray(checkpoints) ? checkpoints.slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.checkpoints) : [];
  const rows = current.map(item => ({ id: String(item.id || '').slice(0, 80), task: projectDevelopmentRedact(item.task || '', 1800), status: String(item.status || 'unknown').slice(0, 40), stage: String(item.stage || '').slice(0, 80),
    summary: projectDevelopmentRedact(item.summary || '', 600), plan: (Array.isArray(item.plan) ? item.plan : []).slice(0, 40).map(step => ({ step: projectDevelopmentRedact(step.step || '', 300), status: String(step.status || 'pending').slice(0, 30) })),
    operationIds: (Array.isArray(item.operationIds) ? item.operationIds : []).slice(-60), resumedFrom: String(item.resumedFrom || '').slice(0, 80), executionSnapshot: typeof RunMindP4 !== 'undefined' ? RunMindP4.normalizeExecutionSnapshot(item.executionSnapshot) : null, createdAt: item.createdAt || '', updatedAt: item.updatedAt || '',
    operations: (Array.isArray(operations) ? operations : []).filter(operation => operation.checkpointId === item.id).slice(-60).map(operation => ({ id: String(operation.id || '').slice(0, 80), name: String(operation.name || '').slice(0, 100), status: String(operation.status || '').slice(0, 40), error: projectDevelopmentRedact(operation.error || '', 350), resultPreview: projectDevelopmentRedact(operation.resultPreview || '', 350), startedAt: operation.startedAt || '', finishedAt: operation.finishedAt || '' })) }));
  const map = new Map((memory.checkpoints || []).map(item => [item.id, item]));
  for (const item of rows) map.set(item.id, item);
  memory.checkpoints = [...map.values()].slice(-PROJECT_DEVELOPMENT_MEMORY_LIMITS.checkpoints);
  return projectDevelopmentSaveMemory(memory);
}

function projectDevelopmentRestoreCheckpoints(target, currentWorkspaceId) {
  if (!projectDevelopmentIdentity?.key || !Array.isArray(target)) return { restored: 0, available: false };
  const memory = projectDevelopmentLoadMemory();
  if (!memory) return { restored: 0, available: true };
  const ids = new Set(target.map(item => item.id));
  let restored = 0;
  for (const item of memory.checkpoints || []) {
    if (!['interrupted', 'needs_recovery'].includes(item.status) || !item.id || ids.has(item.id)) continue;
    const copy = { ...item, workspaceId: String(currentWorkspaceId || ''), operationIds: Array.isArray(item.operationIds) ? item.operationIds : [], recoveryOperations: Array.isArray(item.operations) ? item.operations : [],
      plan: Array.isArray(item.plan) ? item.plan : [], resumedFrom: item.resumedFrom || '', executionSnapshot: typeof RunMindP4 !== 'undefined' ? RunMindP4.normalizeExecutionSnapshot(item.executionSnapshot) : null, provider: '', model: '', completedAt: '' };
    target.push(copy); ids.add(copy.id); restored++;
  }
  return { restored, available: true };
}

function projectDevelopmentRecordDecision(title, detail) {
  if (!projectDevelopmentIdentity?.key) throw new Error('Cross-session project memory is unavailable until a native workspace is selected.');
  const heading = projectDevelopmentRedact(title, 160).trim();
  const note = projectDevelopmentRedact(detail, 900).trim();
  if (!heading || !note) throw new Error('A short decision title and detail are required.');
  const memory = projectDevelopmentLoadMemory() || { decisions: [], runs: [], checkpoints: [], ownedChanges: [] };
  memory.decisions.push({ id: crypto.randomUUID(), at: new Date().toISOString(), title: heading, detail: note });
  projectDevelopmentSaveMemory(memory);
  return { saved: true, title: heading, decisionCount: memory.decisions.length };
}

async function projectDevelopmentCaptureGitBaseline(signal = null) {
  try {
    if (typeof requireAgentApproval === 'function') {
      const approved = await requireAgentApproval({ title: 'Read Git status before recording an Agent file change?', subtitle: 'Git read-only · ownership baseline', detail: 'RunMind reads branch/status and changed paths only. This lets later reviews distinguish files already changed before the Agent write from new changes. No Git state is modified.', risky: false, permissionCategory: 'gitRead' }, signal);
      if (!approved) return null;
    }
    const result = await callAgentHost('git.run', { action: 'review_snapshot', contextId: workspaceContext.id }, signal, 45000);
    if (!result?.success) return null;
    return projectDevelopmentParseGitStatus(result);
  } catch (_) { return null; }
}

async function projectDevelopmentRecordOwnedChanges(rows, baseline = null) {
  if (!projectDevelopmentIdentity?.key || !Array.isArray(rows) || !rows.length) return false;
  const memory = projectDevelopmentLoadMemory() || { decisions: [], runs: [], checkpoints: [], ownedChanges: [] };
  const baselinePaths = Array.isArray(baseline?.changedPaths) ? baseline.changedPaths.slice(0, 500) : null;
  for (const row of rows.slice(0, 20)) {
    const path = String(row.path || '').replace(/\\/g, '/').slice(0, 500);
    if (!path || path.startsWith('/') || path.split('/').some(part => part === '..' || part === '.')) continue;
    memory.ownedChanges.push({ id: crypto.randomUUID(), at: new Date().toISOString(), operation: String(row.operation || 'edit').slice(0, 20), path,
      backupPath: String(row.backupPath || '').slice(0, 600), previousSha256: String(row.previousSha256 || '').slice(0, 64), currentSha256: String(row.currentSha256 || '').slice(0, 64), baselinePaths });
  }
  return projectDevelopmentSaveMemory(memory);
}


async function projectDevelopmentPrepareMutation(signal = null) {
  try {
    await projectDevelopmentEnsureIdentity(signal);
    return await projectDevelopmentCaptureGitBaseline(signal);
  } catch (_) { return null; }
}

async function projectDevelopmentTrackMutation({ path, operation, backupPath = '', previousText = '', currentText = '', previousFile = null, currentFile = null, baseline = null } = {}) {
  try {
    if (!projectDevelopmentIdentity?.key) await projectDevelopmentEnsureIdentity();
    if (!projectDevelopmentIdentity?.key) return false;
    const previousSha256 = operation === 'create' ? '' : previousFile ? await projectDevelopmentHashBlob(previousFile).catch(() => '') : await projectDevelopmentHashText(previousText).catch(() => '');
    const currentSha256 = operation === 'delete' ? '' : currentFile ? await projectDevelopmentHashBlob(currentFile).catch(() => '') : await projectDevelopmentHashText(currentText).catch(() => '');
    return await projectDevelopmentRecordOwnedChanges([{ path, operation, backupPath, previousSha256, currentSha256 }], baseline);
  } catch (_) { return false; }
}

function projectDevelopmentBuildOwnedChangeAudit(snapshot) {
  const memory = projectDevelopmentLoadMemory();
  if (!memory) return { available: false, message: 'No cross-session project memory is available for this workspace.' };
  const current = projectDevelopmentParseGitStatus(snapshot);
  const latest = new Map();
  for (const item of memory.ownedChanges || []) latest.set(item.path.toLowerCase(), item);
  const owned = [...latest.values()].map(item => {
    const observed = current.files.find(file => file.path.toLowerCase() === item.path.toLowerCase()) || null;
    return { path: item.path, operation: item.operation, at: item.at, backupPath: item.backupPath || null, previousSha256: item.previousSha256 || null, recordedCurrentSha256: item.currentSha256 || null,
      currentlyChangedInGit: !!observed, staged: !!observed?.staged, unstaged: !!observed?.unstaged, recovery: item.backupPath ? 'backup-available' : 'no-backup-recorded' };
  });
  const baselineReceipt = (memory.ownedChanges || []).find(item => Array.isArray(item.baselinePaths));
  const baselineAvailable = !!baselineReceipt;
  const baselinePaths = new Set((baselineReceipt?.baselinePaths || []).map(path => String(path).toLowerCase()));
  const ownedPaths = new Set(latest.keys());
  const unattributedPaths = current.files.filter(file => !ownedPaths.has(file.path.toLowerCase())).map(item => item.path);
  const additionalChanges = baselineAvailable ? unattributedPaths.filter(path => !baselinePaths.has(path.toLowerCase())) : [];
  return { available: true, attributionAvailable: baselineAvailable, ownedChanges: owned, additionalChangesSinceRecordedBaseline: additionalChanges,
    unattributedChangedPaths: baselineAvailable ? [] : unattributedPaths,
    summary: { trackedAgentPaths: owned.length, currentlyChangedAgentPaths: owned.filter(item => item.currentlyChangedInGit).length, otherNewlyChangedPaths: additionalChanges.length, unattributedPaths: unattributedPaths.length },
    limitations: ['Git status is compared with the earliest captured pre-write baseline. If gitRead permission was declined or no repository was selected, non-Agent changes remain unattributed and are not counted as new since baseline.', 'A recorded backup provides recovery material only. Restoring it still requires the normal explicit approval and current-file checks.', 'Changes made outside RunMind are never claimed as RunMind-owned.'] };
}

function projectDevelopmentReadMemory() {
  if (!projectDevelopmentIdentity?.key) return { available: false, reason: 'Select the native workspace to access project memory across chat sessions.' };
  const memory = projectDevelopmentLoadMemory() || { schemaVersion: 1, folder: projectDevelopmentIdentity.folder, decisions: [], runs: [], checkpoints: [], ownedChanges: [] };
  return { available: true, folder: memory.folder, updatedAt: memory.updatedAt || null,
    decisions: memory.decisions.slice(-40), recentRuns: memory.runs.slice(-40).map(item => ({ at: item.at, kind: item.kind, command: item.command, success: item.success, exitCode: item.exitCode, failureSignature: item.failureSignature || '', environment: item.environment || null, excerpt: item.excerpt })),
    checkpoints: memory.checkpoints.slice(-20).map(item => ({ id: item.id, task: item.task, status: item.status, stage: item.stage, summary: item.summary, operations: (item.operations || []).slice(-20), createdAt: item.createdAt, updatedAt: item.updatedAt })),
    ownedChanges: memory.ownedChanges.slice(-40).map(item => ({ path: item.path, operation: item.operation, at: item.at, backupPath: item.backupPath || null })),
    limits: PROJECT_DEVELOPMENT_MEMORY_LIMITS,
    note: 'Stored locally in the RunMind WebView profile and keyed by a SHA-256 fingerprint of the selected native workspace path. No source files, full test logs, credentials or raw command output are stored.' };
}
