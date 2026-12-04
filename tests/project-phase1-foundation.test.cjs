'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('../Shared/ChatWindow/vendor/acorn/acorn.js');
const ts = require('../Shared/ChatWindow/vendor/typescript/typescript.js');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const projectSource = read('Shared/ChatWindow/scripts/agent/project-index.js');
const context = { acorn, ts, console, AbortController, DOMException, setInterval, clearInterval };
context.globalThis = context;
vm.runInNewContext(`${projectSource}
globalThis.__retrieve = projectIndexRetrieveContext; globalThis.__topology = projectIndexBuildTopology; globalThis.__understanding = projectIndexBuildUnderstanding;`, context);

test('project schema v8 indexes recognized cross-ecosystem build and workflow manifests', () => {
  assert.match(projectSource, /PROJECT_INDEX_PREFIX = 'runmind\.project-index\.v8\.0\.'/);
  assert.match(projectSource, /value\.version===8/);
  for (const extension of ['.csproj', '.fsproj', '.sln', '.props', '.targets', '.mod', '.work', '.sum']) assert.ok(projectSource.includes(`'${extension}'`));
  assert.match(projectSource, /\.github\\\/workflows/);
  assert.match(projectSource, /text:text\.slice\(0,Math\.min\(text\.length,160000\)\)\}/);
});

test('build topology discovers Node, .NET, Python, Make and CI targets without executing them', () => {
  const files = [
    { path: 'package.json', text: '{"scripts":{"build":"vite build","test:unit":"vitest run","lint":"eslint ."}}' },
    { path: 'src/RunMind.csproj', text: '<Project><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="18.0.0" /></ItemGroup><ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup></Project>' },
    { path: 'pyproject.toml', text: '[build-system]\nrequires=["setuptools"]\n[tool.pytest.ini_options]\ntestpaths=["tests"]' },
    { path: 'Makefile', text: 'build:\n\techo build\ntest:\n\techo test\nclean:\n\techo clean' },
    { path: '.github/workflows/ci.yml', text: 'name: CI\non: [push]\njobs:\n  build:\n    steps:\n      - name: Build\n        run: |\n          pnpm run build\n  test:\n    steps:\n      - name: Tests\n        run: npm run test:unit\n' },
    { path: '.gitlab-ci.yml', text: 'build:\n  script:\n    - pnpm run build\ntest:\n  script:\n    - pnpm run test:unit\n' }
  ];
  const manifests = [{ path: 'package.json', text: files[0].text }, { path: 'pyproject.toml', text: files[2].text }, { path: '.github/workflows/ci.yml', text: files[4].text }, { path: '.gitlab-ci.yml', text: files[5].text }];
  const result = context.__topology(files, manifests, { packageManager: 'pnpm' });
  assert.ok(result.buildTargets.some(item => item.ecosystem === 'node' && item.command === 'pnpm run build'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'node' && item.name === 'test:unit'));
  assert.ok(result.qualityTargets.some(item => item.ecosystem === 'node' && item.name === 'lint'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'dotnet' && item.source === 'src/RunMind.csproj'));
  assert.ok(result.buildTargets.some(item => item.ecosystem === 'dotnet'));
  assert.ok(result.buildTargets.some(item => item.ecosystem === 'python'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'python'));
  assert.ok(result.buildTargets.some(item => item.ecosystem === 'make'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'make'));
  assert.equal(result.workflows.length, 2);
  assert.equal(result.workflows[0].provider, 'GitHub Actions');
  assert.ok(result.workflows[0].jobs.some(job => job.name === 'build' && job.commands.some(command => command.includes('pnpm run build'))));
  assert.ok(result.relationships.some(item => item.kind === 'workflow-invokes-target' && item.job === 'build'));
  assert.ok(result.workflows.some(workflow => workflow.provider === 'GitLab CI' && workflow.jobs.some(job => job.name === 'build' && job.commands.some(command => command.includes('pnpm run build')))));
  assert.equal(result.executionPerformed, false);
  assert.match(result.note, /not executed/);
});


test('Node script topology does not invent npm when the package manager is ambiguous or unknown', () => {
  const files = [{ path: 'package.json', text: '{"scripts":{"build":"vite build"}}' }];
  const result = context.__topology(files, files, { packageManager: null });
  assert.equal(result.buildTargets[0].command, '<detected-package-manager> run build');
  assert.equal(result.buildTargets[0].declaredCommand, 'vite build');
});

test('build topology recognizes Go, Rust, Maven, Gradle and CMake conventions conservatively', () => {
  const files = [
    { path: 'go.mod', text: 'module example.test/app\ngo 1.24' },
    { path: 'Cargo.toml', text: '[package]\nname="sample"' },
    { path: 'pom.xml', text: '<project><modelVersion>4.0.0</modelVersion></project>' },
    { path: 'build.gradle.kts', text: 'plugins { java }' },
    { path: 'CMakeLists.txt', text: 'cmake_minimum_required(VERSION 3.25)\nenable_testing()\nadd_test(NAME smoke COMMAND smoke)' }
  ];
  const result = context.__topology(files, [], {});
  for (const ecosystem of ['go', 'rust', 'java-maven', 'java-gradle', 'cmake']) assert.ok(result.ecosystems.includes(ecosystem), `missing ${ecosystem}`);
  assert.ok(result.testTargets.some(item => item.ecosystem === 'go'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'rust'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'java-maven'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'java-gradle'));
  assert.ok(result.testTargets.some(item => item.ecosystem === 'cmake'));
});

test('context retrieval ranks matching symbols above incidental text and includes related test evidence', () => {
  const index = {
    updatedAt: '2026-11-30T12:00:00.000Z',
    stats: { truncated: false },
    files: [
      { path: 'src/authentication.js', language: 'javascript', text: 'export function validateAccessToken(token) { return token.length > 10; }', analysisSource: 'export function validateAccessToken(token) {\n  return token.length > 10;\n}', symbols: ['validateAccessToken'], symbolDetails: [{ name: 'validateAccessToken' }], imports: [] },
      { path: 'tests/auth.test.js', language: 'javascript', text: "import '../src/authentication.js';\ntest('token validation', () => {});", analysisSource: "import '../src/authentication.js';\ntest('token validation', () => {});", symbols: ['token validation'], imports: ['../src/authentication.js'] },
      { path: 'docs/unrelated.md', language: 'markdown', text: 'The application has a dashboard for reporting.' },
      { path: 'src/logging.js', language: 'javascript', text: 'export function writeLog(message) { console.log(message); }', symbols: ['writeLog'] }
    ],
    importGraph: { localImportEdges: [{ from: 'tests/auth.test.js', to: 'src/authentication.js' }], resolvedBindings: [], crossFileReferences: [] },
    buildTopology: { available: true, ecosystems: ['node'], counts: { buildTargets: 1, testTargets: 1, qualityTargets: 0, workflows: 1, relationships: 1 }, buildTargets: [{ name: 'build', command: 'pnpm run build', source: 'package.json', confidence: 'declared' }], testTargets: [{ name: 'test', command: 'pnpm run test', source: 'package.json', confidence: 'declared' }], qualityTargets: [], workflows: [{ path: '.github/workflows/ci.yml', provider: 'GitHub Actions', jobs: [{ name: 'build', commands: ['pnpm run build'] }] }], relationships: [], truncated: false }
  };
  const result = context.__retrieve(index, 'validateAccessToken implementation', { maxFiles: 5, maxTokens: 1400 });
  assert.equal(result.available, true);
  assert.equal(result.selectedFiles[0].path, 'src/authentication.js');
  assert.ok(result.selectedFiles.some(item => item.path === 'tests/auth.test.js' && item.related));
  assert.match(result.selectedFiles[0].content, /validateAccessToken/);
  assert.ok(result.estimatedTokens <= result.budgetTokens);
  assert.equal(result.indexCoverage, 'bounded-index-scope');
  assert.match(result.note, /does not prove/);
  assert.match(result.topologyText, /BUILD \/ TEST \/ CI TOPOLOGY/);
  assert.match(result.topologyText, /pnpm run build/);
  assert.ok(result.estimatedTokens <= result.budgetTokens);
});

test('context retrieval discloses budget omissions and partial index coverage', () => {
  const files = Array.from({ length: 10 }, (_, index) => ({ path: `src/auth-${index}.js`, language: 'javascript', text: `export function auth${index}() { return 'authentication token validation'; }`, symbols: [`auth${index}`] }));
  const result = context.__retrieve({ files, stats: { truncated: true }, updatedAt: 'now', importGraph: {} }, 'authentication token validation', { maxFiles: 4, maxTokens: 256, includeNeighbors: false });
  assert.equal(result.available, true);
  assert.ok(result.selectedFiles.length > 0);
  assert.ok(result.estimatedTokens <= 256);
  assert.equal(result.indexCoverage, 'partial-index');
  assert.equal(result.truncated, true);
  assert.ok(result.omittedCandidateCount > 0 || result.selectedFiles.some(item => item.truncated));
});

test('ranked project evidence is injected into Agent context and retrieved under the selected model budget', () => {
  const workspace = read('Shared/ChatWindow/scripts/agent/workspace.js');
  const runtime = read('Shared/ChatWindow/scripts/agent/runtime.js');
  const providers = read('Shared/ChatWindow/scripts/providers.js');
  assert.match(workspace, /projectIndexRetrieveContext\(index, userRequest, \{ maxFiles: 8, maxTokens: retrievalBudget, includeNeighbors: true \}\)/);
  assert.match(workspace, /result\.retrievedContext = retrievedContext/);
  assert.match(workspace, /retrievalBudget >= 256/);
  assert.match(workspace, /Configure a model context length or a manual history-token budget/);
  assert.match(runtime, /buildAgentProjectContext\(signal, originalPrompt, selection\)/);
  assert.match(runtime, /PROJECT CONTEXT \(bounded\):/);
  assert.match(runtime, /Project build-topology policy/);
  assert.match(read('Shared/ChatWindow/scripts/agent/project-index.js'), /The retrieval set is a relevance-ranked sample/);
  assert.match(runtime, /Ranked project evidence policy:.*relevance-ranked sample/s);
  assert.match(providers, /function getContextLimitInfo\(selection = selectedModel\(\)\)/);
  assert.match(providers, /function getManagedContextPlan\(sourceMessages = messages, selection = selectedModel\(\), options = \{\}\)/);
  assert.match(providers, /function getAgentProjectContextBudgetTokens\(selection = selectedModel\(\)\)/);
  assert.match(providers, /adaptiveLimit - outputReserve - safetyReserve - reservedTokens/);
  assert.match(providers, /const reserveValue = options\.reservedTokens \?\? getAgentProjectContextBudgetTokens\(selection\)/);
  assert.match(providers, /manualHistoryBudget = readBoundedNumber\(settingHistoryTokenBudget/);
  assert.match(providers, /budget >= 256 \? budget : 0/);
  assert.match(providers, /manualTokenBudget - reservedTokens/);
  assert.match(read('Shared/ChatWindow.html'), /id="projectContextEvidenceList"/);
  assert.match(read('Shared/ChatWindow/scripts/core.js'), /const projectContextUsage =/);
  assert.match(providers, /function updateProjectContextUsage\(retrieval, index = null\)/);
  assert.match(providers, /Build \/ test \/ CI topology/);
  assert.match(runtime, /updateProjectContextUsage\(retrieval, projectContext\.index\)/);
  assert.match(runtime, /assistantMessage\?\.generationSettings \|\| generationSettings\(\)/);
  assert.match(read('Shared/ChatWindow/scripts/agent/tools.js'), /current\.analysisSource \|\| current\.text/);
});

test('manual history-token budgets cap project evidence instead of using a larger adaptive model window', () => {
  const providers = read('Shared/ChatWindow/scripts/providers.js');
  const start = providers.indexOf('function getAgentProjectContextBudgetTokens(');
  const end = providers.indexOf('\n    function contextCutoffIndex', start);
  assert.ok(start >= 0 && end > start);
  const fn = providers.slice(start, end);
  const sandbox = {
    agentModeEnabled: true, mcpModeEnabled: false, agentDirectoryHandle: {},
    settingHistoryTokenBudget: {}, settingMaxTokens: {},
    selectedModel: () => ({ provider: 'ollama', model: 'test-model' }),
    getContextLimitInfo: () => ({ adaptiveLimit: 128000 }),
    readBoundedNumber: (setting, min, max) => setting === sandbox.settingHistoryTokenBudget ? 4096 : 2048
  };
  vm.runInNewContext(`${fn}\nglobalThis.result = getAgentProjectContextBudgetTokens({ provider: 'ollama', model: 'test-model' });`, sandbox);
  assert.equal(sandbox.result, 327);
});

test('immutable execution snapshot is credential-free, origin-only and retained in task checkpoints', () => {
  const logicContext = vm.createContext({ URL, Date });
  vm.runInContext(read('Shared/ChatWindow/scripts/agent/p4-logic.js'), logicContext);
  const logic = logicContext.RunMindP4;
  const snapshot = logic.createExecutionSnapshot({
    selection: { provider: 'ollama', model: 'qwen-local', connection: { id: 'local-profile', baseUrl: 'https://user:password@ai.example.test/v1?api_key=top-secret' } },
    generation: { temperature: 0.3, numCtx: 32768, apiKey: 'must-not-persist', seed: 42 },
    context: { limit: 32768, source: 'active context', estimatedHistoryTokens: 4200, historyBudgetTokens: 28000, projectContextBudgetTokens: 1800 },
    workspace: { id: 'workspace-hash', name: 'RunMind' },
    project: { indexVersion: 8, updatedAt: '2026-11-30T12:00:00.000Z', fileCount: 400, scanned: 420, truncated: false, indexCoverage: 'bounded-index-scope', retrieval: { strategy: 'ranked-lexical-plus-relationship-expansion', selectedPaths: ['src/auth.js'], evidenceFiles: [{ path: 'src/auth.js', size: 4200, lastModified: 1796030000000, truncated: false }], candidates: 18, estimatedTokens: 900, budgetTokens: 1800, truncated: false } }
  });
  assert.equal(snapshot.provider, 'ollama');
  assert.equal(snapshot.model, 'qwen-local');
  assert.equal(snapshot.endpoint, 'https://ai.example.test');
  assert.equal(snapshot.project.indexVersion, 8);
  assert.deepEqual(Array.from(snapshot.project.retrieval.selectedPaths), ['src/auth.js']);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(Object.isFrozen(snapshot.project.retrieval.selectedPaths), true);
  assert.equal(Object.isFrozen(snapshot.project.retrieval.evidenceFiles), true);
  assert.equal(Object.isFrozen(snapshot.project.retrieval.evidenceFiles[0]), true);
  assert.equal(snapshot.project.retrieval.evidenceFiles[0].size, 4200);
  const serialized = JSON.stringify(snapshot);
  assert.doesNotMatch(serialized, /password|top-secret|apiKey|must-not-persist|\/v1/);
  const id = '123e4567-e89b-12d3-a456-426614174000';
  const checkpoint = logic.normalizeCheckpoint({ id, status: 'running', task: 'Review project', executionSnapshot: snapshot });
  assert.equal(checkpoint.executionSnapshot.model, 'qwen-local');
  assert.doesNotMatch(JSON.stringify(checkpoint), /top-secret|password|must-not-persist/);
});

test('Agent task requests reject provider/model drift against the frozen execution snapshot', () => {
  const runtime = read('Shared/ChatWindow/scripts/agent/runtime.js');
  const workflow = read('Shared/ChatWindow/scripts/agent/workflow.js');
  const development = read('Shared/ChatWindow/scripts/agent/development-intelligence.js');
  assert.match(runtime, /function assertAgentExecutionSnapshot\(selection, taskContext\)/);
  assert.match(runtime, /assertAgentExecutionSnapshot\(selection, taskContext\)/);
  assert.match(runtime, /active project workspace changed after this task started/);
  assert.match(runtime, /active provider endpoint changed after this task started/);
  assert.match(runtime, /generation: Object\.freeze\(/);
  assert.match(runtime, /connection: selection\.connection/);
  assert.match(runtime, /evidenceFiles: evidenceSnapshot\.files/);
  assert.match(runtime, /captureProjectEvidenceSnapshot\(retrieval, signal\)/);
  assert.match(runtime, /snapshotDigest/);
  assert.match(runtime, /contentSha256/);
  assert.match(runtime, /RunMindP4\.createExecutionSnapshot/);
  assert.match(runtime, /updateAgentTaskCheckpoint\(taskCheckpoint\.id, \{ stage: 'context-ready'.*executionSnapshot \}\)/);
  assert.match(workflow, /if \(patch\.executionSnapshot\) \{\s*const nextSnapshot = RunMindP4\.normalizeExecutionSnapshot/);
  assert.match(development, /executionSnapshot: typeof RunMindP4 !== 'undefined' \? RunMindP4\.normalizeExecutionSnapshot/);
});
