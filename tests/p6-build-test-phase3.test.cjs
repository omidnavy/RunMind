'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { TextEncoder } = require('node:util');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

function createContext() {
  const values = new Map();
  const localStorage = { getItem(key) { return values.get(key) ?? null; }, setItem(key, value) { values.set(key, String(value)); }, removeItem(key) { values.delete(key); } };
  const context = vm.createContext({ console, crypto: webcrypto, TextEncoder, Blob, localStorage,
    window: { chrome: { webview: {} } }, workspaceContext: { id: 'phase3-fixture', folderName: 'fixture' },
    callAgentHost: async route => route === 'process.workspace.status' ? { selected: true, workspaceFingerprint: 'a'.repeat(64), folder: 'fixture' } : { success: false } });
  vm.runInContext(read('Shared/ChatWindow/scripts/agent/development-intelligence.js'), context, { filename: 'development-intelligence.js' });
  return context;
}

function fixture() {
  const rootPackage = { name: 'fixture', packageManager: 'pnpm@9.0.0', scripts: { test: 'vitest run', build: 'vite build', lint: 'eslint .' }, devDependencies: { vitest: '^3', vite: '^6', eslint: '^9' } };
  const nestedPackage = { name: '@fixture/api', packageManager: 'npm@10.0.0', scripts: { test: 'node --test', build: 'tsc -b' } };
  const files = [
    { path: 'package.json', language: 'json', text: JSON.stringify(rootPackage) },
    { path: 'pnpm-lock.yaml', language: 'yaml', text: 'lockfileVersion: 9' },
    { path: 'src/auth.js', language: 'javascript', text: 'export function authenticate() {}' },
    { path: 'tests/auth.test.js', language: 'javascript', text: "import '../src/auth.js';" },
    { path: 'README.md', language: 'markdown', text: '# Fixture' },
    { path: 'packages/api/package.json', language: 'json', text: JSON.stringify(nestedPackage) },
    { path: 'packages/api/package-lock.json', language: 'json', text: '{}' },
    { path: 'packages/api/src/api.js', language: 'javascript', text: 'export const api = true;' },
    { path: 'packages/api/tests/api.test.js', language: 'javascript', text: "import '../src/api.js';" },
    { path: 'src/RunMind.csproj', language: 'text', text: '<Project />' },
    { path: 'src/RunMind.Tests.csproj', language: 'text', text: '<Project><IsTestProject>true</IsTestProject></Project>' },
    { path: 'src/Auth.cs', language: 'text', text: 'class Auth {}' },
    { path: 'src/Tests/AuthTests.cs', language: 'text', text: 'class AuthTests {}' },
    { path: 'go.mod', language: 'text', text: 'module example.test/app' },
    { path: 'go.work', language: 'text', text: 'go 1.24\nuse ./module-a' },
    { path: 'Cargo.toml', language: 'toml', text: '[package]\nname="fixture"' },
    { path: 'pyproject.toml', language: 'toml', text: '[tool.pytest.ini_options]\ntestpaths=["tests"]\n[build-system]\nrequires=[]' },
    { path: 'pom.xml', language: 'text', text: '<project />' },
    { path: 'build.gradle', language: 'text', text: '' },
    { path: 'gradlew.bat', language: 'text', text: '@echo off' },
    { path: 'Makefile', language: 'build', text: 'test:\n\techo test\nbuild:\n\techo build' },
    { path: 'CMakeLists.txt', language: 'text', text: 'enable_testing()' }
  ];
  const manifests = [
    { path: 'package.json', text: JSON.stringify(rootPackage) },
    { path: 'packages/api/package.json', text: JSON.stringify(nestedPackage) }
  ];
  const target = (ecosystem, name, source, command, declaredCommand = null, confidence = 'declared') => ({ ecosystem, name, source, command, ...(declaredCommand ? { declaredCommand } : {}), confidence });
  const buildTargets = [
    target('node', 'build', 'package.json', 'pnpm run build', 'vite build'),
    target('node', 'build', 'packages/api/package.json', 'npm run build', 'tsc -b'),
    target('dotnet', 'build src/RunMind.csproj', 'src/RunMind.csproj', 'dotnet build "src/RunMind.csproj"'),
    target('go', 'build all packages', 'go.mod', 'go build ./...', null, 'conventional'),
    target('go', 'build workspace packages', 'go.work', 'go build ./...', null, 'conventional'),
    target('rust', 'build workspace', 'Cargo.toml', 'cargo build', null, 'conventional'),
    target('python', 'build package', 'pyproject.toml', 'python -m build'),
    target('java-maven', 'Maven package', 'pom.xml', 'mvn package', null, 'conventional'),
    target('java-gradle', 'Gradle build', 'build.gradle', '.\\gradlew.bat build', null, 'conventional'),
    target('make', 'build', 'Makefile', 'make build'),
    target('cmake', 'CMake build', 'CMakeLists.txt', 'cmake --build <build-directory>', null, 'conventional')
  ];
  const testTargets = [
    target('node', 'test', 'package.json', 'pnpm run test', 'vitest run'),
    target('node', 'test', 'packages/api/package.json', 'npm run test', 'node --test'),
    target('dotnet', 'test src/RunMind.Tests.csproj', 'src/RunMind.Tests.csproj', 'dotnet test "src/RunMind.Tests.csproj"'),
    target('go', 'test all packages', 'go.mod', 'go test ./...', null, 'conventional'),
    target('go', 'test workspace packages', 'go.work', 'go test ./...', null, 'conventional'),
    target('rust', 'test workspace', 'Cargo.toml', 'cargo test', null, 'conventional'),
    target('python', 'pytest', 'pyproject.toml', 'python -m pytest'),
    target('java-maven', 'Maven tests', 'pom.xml', 'mvn test', null, 'conventional'),
    target('java-gradle', 'Gradle tests', 'build.gradle', '.\\gradlew.bat test', null, 'conventional'),
    target('make', 'test', 'Makefile', 'make test')
  ];
  const qualityTargets = [target('node', 'lint', 'package.json', 'pnpm run lint', 'eslint .')];
  return {
    rootName: 'fixture', updatedAt: '2026-11-30T12:00:00.000Z', stats: { files: files.length, truncated: false }, files, manifests,
    toolchains: { packageManager: 'pnpm', lockfiles: [{ manager: 'pnpm', file: 'pnpm-lock.yaml' }, { manager: 'npm', file: 'packages/api/package-lock.json' }], conflictingPackageManagerSignals: false },
    importGraph: { localImportEdges: [{ from: 'tests/auth.test.js', to: 'src/auth.js' }, { from: 'packages/api/tests/api.test.js', to: 'packages/api/src/api.js' }], unresolvedBindings: [], circularDependencies: [] },
    buildTopology: { available: true, ecosystems: ['node','dotnet','go','rust','python','java-maven','java-gradle','make','cmake'], buildTargets, testTargets, qualityTargets,
      workflows: [{ path: '.github/workflows/ci.yml', provider: 'GitHub Actions', jobs: [{ name: 'test', commands: ['pnpm run test'] }] }],
      relationships: [{ from: '.github/workflows/ci.yml', to: 'package.json', kind: 'workflow-invokes-target', workflow: '.github/workflows/ci.yml', job: 'test', target: 'test', confidence: 'heuristic' }],
      counts: { buildTargets: buildTargets.length, testTargets: testTargets.length, qualityTargets: qualityTargets.length, workflows: 1 }, truncated: false }
  };
}

function plain(value) { return JSON.parse(JSON.stringify(value)); }

test('Phase 3 target catalog assigns stable IDs and exposes only fixed, reviewed executors', () => {
  const context = createContext();
  const index = fixture();
  const catalog = plain(context.projectDevelopmentBuildTargetCatalog(index));
  assert.equal(catalog.available, true);
  assert.ok(catalog.targets.some(item => item.id === 'test::package.json::test' && item.execution.supported && item.execution.strategy === 'package-script'));
  assert.ok(catalog.targets.some(item => item.id === 'test::src/RunMind.Tests.csproj::test src/RunMind.Tests.csproj' && item.execution.commandPreview === 'dotnet test "RunMind.Tests.csproj"' && item.execution.workingDirectory === 'src'));
  assert.ok(catalog.targets.some(item => item.ecosystem === 'java-gradle' && item.execution.supported));
  assert.ok(catalog.targets.some(item => item.ecosystem === 'cmake' && !item.execution.supported));
});

test('Phase 3 recommends tests, quality and build targets scoped to changed files with reasons', () => {
  const context = createContext();
  context.projectIndexAnalyzeTestImpact = (_index, paths) => ({ executionPerformed: false, tests: [{ path: 'tests/auth.test.js', reason: `Imports a changed module: ${paths[0]}`, confidence: 'high', evidence: [paths[0]] }] });
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(fixture(), ['src/auth.js']));
  assert.equal(result.mode, 'change-aware');
  assert.equal(result.summary.recommendedTestTargets, 1);
  assert.equal(result.recommendations.tests[0].name, 'test');
  assert.equal(result.recommendations.tests[0].recommendationConfidence, 'medium');
  assert.equal(result.recommendations.tests[0].relatedWorkflows[0].provider, 'GitHub Actions');
  assert.equal(result.recommendations.affectedTestFiles[0].path, 'tests/auth.test.js');
  assert.equal(result.executionPerformed, false);
  assert.match(result.note, /No build, test or CI command was executed/);
});

test('Phase 3 does not cross-recommend unrelated root ecosystems for JavaScript changes', () => {
  const context = createContext();
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(fixture(), ['src/auth.js']));
  const ecosystems = new Set([...result.recommendations.tests, ...result.recommendations.builds, ...result.recommendations.quality].map(item => item.ecosystem));
  assert.deepEqual([...ecosystems], ['node']);
});

test('Phase 3 recommends the matching native ecosystem for .NET changes', () => {
  const context = createContext();
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(fixture(), ['src/Auth.cs']));
  assert.ok(result.recommendations.tests.some(item => item.ecosystem === 'dotnet'));
  assert.ok(!result.recommendations.tests.some(item => item.ecosystem === 'node'));
});

test('Phase 3 scopes monorepo recommendations to the deepest package and avoids unrelated root scripts', () => {
  const context = createContext();
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(fixture(), ['packages/api/src/api.js']));
  assert.ok(result.recommendations.tests.some(item => item.source === 'packages/api/package.json'));
  assert.ok(!result.recommendations.tests.some(item => item.source === 'package.json'));
  assert.ok(result.recommendations.builds.some(item => item.source === 'packages/api/package.json'));
});

test('Phase 3 links changed CI workflow files to the exact indexed target', () => {
  const context = createContext();
  const index = fixture();
  index.files.push({ path: '.github/workflows/ci.yml', language: 'yaml', text: 'jobs:\n  test:\n    steps: []' });
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(index, ['.github/workflows/ci.yml']));
  assert.ok(result.recommendations.tests.some(item => item.source === 'package.json' && item.name === 'test'));
  assert.equal(result.recommendations.tests[0].recommendationConfidence, 'medium');
  assert.match(result.recommendations.tests[0].reason, /CI workflow linked to this target changed/);
});

test('Phase 3 does not recommend build/test commands for documentation-only changes', () => {
  const context = createContext();
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(fixture(), ['README.md']));
  assert.equal(result.relevantChangedPaths.length, 0);
  assert.equal(result.summary.recommendedTestTargets, 0);
  assert.equal(result.summary.recommendedBuildTargets, 0);
});

test('Phase 3 reports unknown and unmatched paths without claiming complete coverage', () => {
  const context = createContext();
  const index = fixture();
  index.buildTopology.truncated = true;
  const result = plain(context.projectDevelopmentRecommendBuildTestTargets(index, ['src/auth.js', 'src/not-indexed.cs']));
  assert.deepEqual(result.unmatchedChangedPaths, ['src/not-indexed.cs']);
  assert.equal(result.truncated, true);
});

test('Phase 3 discovers cross-ecosystem test files as heuristic candidates', () => {
  const context = createContext();
  const result = plain(context.projectDevelopmentDiscoverTestFiles([
    { path: 'tests/auth.test.js', language: 'javascript' },
    { path: 'src/Tests/AuthTests.cs', language: 'text' },
    { path: 'pkg/auth_test.go', language: 'text' },
    { path: 'python/tests/test_auth.py', language: 'text' },
    { path: 'README.md', language: 'markdown' },
    { path: 'src/helper.cs', language: 'text' }
  ]));
  assert.equal(result.total, 4);
  assert.ok(result.files.some(item => item.path === 'src/Tests/AuthTests.cs' && item.confidence === 'heuristic'));
  assert.ok(result.files.some(item => item.path === 'pkg/auth_test.go'));
  assert.ok(!result.files.some(item => item.path === 'README.md'));
});

test('Phase 3 blocks package-script execution when package manager and lockfiles conflict', () => {
  const context = createContext();
  const index = fixture();
  index.files.push({ path: 'package-lock.json', language: 'json', text: '{}' });
  index.toolchains.lockfiles.push({ manager: 'npm', file: 'package-lock.json' });
  index.toolchains.conflictingPackageManagerSignals = true;
  const catalog = plain(context.projectDevelopmentBuildTargetCatalog(index));
  const target = catalog.targets.find(item => item.id === 'test::package.json::test');
  assert.equal(target.execution.supported, false);
  assert.match(target.execution.reason, /conflicts/);
  assert.throws(() => context.projectDevelopmentResolveBuildTarget(index, target.id), /conflicts/);
});

test('Phase 3 rejects oversized target IDs instead of silently truncating them', () => {
  const context = createContext();
  assert.throws(() => context.projectDevelopmentResolveBuildTarget(fixture(), 'x'.repeat(1201)), /never truncated/);
});

test('Phase 3 requires exact current target IDs and refuses unsupported CMake placeholders', () => {
  const context = createContext();
  const index = fixture();
  assert.throws(() => context.projectDevelopmentResolveBuildTarget(index, 'dotnet build src/anything.csproj'), /not in the current project index/);
  const cmake = plain(context.projectDevelopmentBuildTargetCatalog(index)).targets.find(item => item.ecosystem === 'cmake');
  assert.equal(cmake.execution.supported, false);
  assert.throws(() => context.projectDevelopmentResolveBuildTarget(index, cmake.id), /placeholder/);
});

test('Phase 3 uses fixed native argument lists and quotes apostrophes safely for PowerShell', () => {
  const context = createContext();
  const plan = { execution: { strategy: 'native-argv', executable: 'dotnet', arguments: ['test', "O'Brien.Tests.csproj"], workingDirectory: 'A project' } };
  const script = context.projectDevelopmentBuildTargetPowerShellScript(plan);
  assert.match(script, /& 'dotnet' 'test' 'O''Brien\.Tests\.csproj'/);
  assert.match(script, /Get-Command 'dotnet'/);
  assert.match(script, /\[RunMind Environment\]/);
  assert.throws(() => context.projectDevelopmentBuildTargetPowerShellScript({ execution: { strategy: 'native-argv', executable: 'powershell', arguments: ['-Command', 'evil'] } }), /allowlist/);
  assert.throws(() => context.projectDevelopmentBuildTargetPowerShellScript({ execution: { strategy: 'native-argv', executable: 'dotnet', arguments: ['test\nWrite-Host bad'] } }), /arguments are invalid/);
});

test('Phase 3 requires a Windows Gradle wrapper and does not guess an ambient global Gradle install', () => {
  const context = createContext();
  const index = fixture();
  index.files = index.files.filter(file => file.path !== 'gradlew.bat');
  const gradle = plain(context.projectDevelopmentBuildTargetCatalog(index)).targets.find(item => item.ecosystem === 'java-gradle');
  assert.equal(gradle.execution.supported, false);
  assert.match(gradle.execution.reason, /No indexed gradlew\.bat/);
});

test('Phase 3 refuses to run a go.work workspace using an incorrect ./... guess', () => {
  const context = createContext();
  const index = fixture();
  const goWork = plain(context.projectDevelopmentBuildTargetCatalog(index)).targets.find(item => item.ecosystem === 'go' && item.source === 'go.work');
  assert.equal(goWork.execution.supported, false);
  assert.match(goWork.execution.reason, /multiple modules/);
});

test('Phase 3 tool contracts expose recommendations and exact target IDs, never free-form commands', () => {
  const providers = read('Shared/ChatWindow/scripts/providers.js');
  const tools = read('Shared/ChatWindow/scripts/agent/tools.js');
  const runtime = read('Shared/ChatWindow/scripts/agent/runtime.js');
  const workflows = read('Shared/ChatWindow/scripts/agent/developer-workflows.js');
  assert.match(providers, /name: 'project_run_build_test_target'/);
  assert.match(providers, /target_id: \{ type: 'string'/);
  assert.match(providers, /name: 'project_build_test_intelligence'.*changed_paths/s);
  assert.doesNotMatch(providers.match(/name: 'project_run_build_test_target'[\s\S]{0,1800}/)?.[0] || '', /command: \{ type: 'string'/);
  assert.match(tools, /case 'project_run_build_test_target'/);
  assert.match(tools, /projectDevelopmentResolveBuildTarget/);
  assert.match(tools, /alwaysAsk: true/);
  assert.match(tools, /await buildProjectIndex\(\{ force: false, signal \}\)/);
  assert.match(tools, /stdoutOmittedCharacters: Math\.max\(0, rawStdout\.length - stdout\.length\)/);
  assert.match(tools, /if \(signal\?\.aborted \|\| error\?\.name === 'AbortError'\) throw error/);
  assert.match(tools, /stderrOmittedCharacters: Math\.max\(0, rawStderr\.length - stderr\.length\)/);
  assert.match(runtime, /project_run_build_test_target/);
  assert.match(workflows, /build-test-intelligence[\s\S]*project_run_build_test_target/);
  const readOnlySet = tools.match(/const readOnlyTools = new Set\(\[([\s\S]*?)\]\);/)?.[1] || '';
  assert.doesNotMatch(readOnlySet, /project_run_build_test_target/);
  const parallelSet = read('Shared/ChatWindow/scripts/agent/workflow.js').match(/const WORKFLOW_PARALLEL_SAFE_TOOLS = new Set\(\[([\s\S]*?)\]\);/)?.[1] || '';
  assert.doesNotMatch(parallelSet, /project_run_build_test_target/);
});
