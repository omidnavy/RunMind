'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

function coreToolNames() {
  const source = read('Shared/ChatWindow/scripts/providers.js');
  const start = source.indexOf('function getAgentToolDefinitions()');
  const end = source.indexOf('return tools;', start);
  assert.ok(start >= 0 && end > start, 'getAgentToolDefinitions() was not located');
  const body = source.slice(start, end);
  const names = [];
  for (const match of body.matchAll(/function:\s*\{\s*name:\s*'([^']+)'/g)) names.push(match[1]);
  for (const match of body.matchAll(/addSystemTool\('([^']+)'/g)) names.push(match[1]);
  for (const match of body.matchAll(/gitTool\('([^']+)'/g)) names.push(match[1]);
  for (const match of body.matchAll(/for\s*\(const\s+name\s+of\s+\[([^\]]+)\]\)\s*gitTool\(name\s*,/g)) {
    for (const item of match[1].matchAll(/'([^']+)'/g)) names.push(item[1]);
  }
  return names;
}

test('all built-in Agent tool definitions are unique and have dispatch paths', () => {
  const names = coreToolNames();
  assert.ok(names.length >= 173, `expected at least 173 built-in definitions, found ${names.length}`);
  assert.equal(names.length, new Set(names).size, 'duplicate built-in Agent tool definitions found');

  const dispatch = read('Shared/ChatWindow/scripts/agent/tools.js');
  const gitRoutesStart = dispatch.indexOf('const gitRoutes = {');
  const gitRoutesEnd = dispatch.indexOf('\n      };', gitRoutesStart);
  assert.ok(gitRoutesStart >= 0 && gitRoutesEnd > gitRoutesStart, 'Git route table was not located');
  const gitRoutes = dispatch.slice(gitRoutesStart, gitRoutesEnd);

  const missing = names.filter(name => {
    if (name.startsWith('system_manager_')) return !dispatch.includes("name.startsWith('system_manager_')");
    if (name.startsWith('git_')) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return !new RegExp(`(?:case\\s+['\"]${escaped}['\"]|name\\s*===\\s*['\"]${escaped}['\"]|${escaped}\\s*:)`).test(dispatch)
        && !gitRoutes.includes(`${name}:`);
    }
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return !new RegExp(`(?:case\\s+['\"]${escaped}['\"]|name\\s*===\\s*['\"]${escaped}['\"])`).test(dispatch);
  });
  assert.deepEqual(missing, [], `built-in tools without a dispatch path: ${missing.join(', ')}`);
});

test('Deep Research tools have dedicated handlers and are not mistaken for deterministic verification', () => {
  const source = read('Shared/ChatWindow/scripts/research.js');
  const names = ['research_update_plan', 'research_record_evidence', 'research_assess_claim', 'research_assess_source'];
  for (const name of names) {
    assert.ok(source.includes(`name: '${name}'`), `missing Deep Research schema ${name}`);
    assert.ok(source.includes(`call.name === '${name}'`), `missing Deep Research handler ${name}`);
  }
  assert.match(source, /quote presence only|exact quote presence only/i);
  assert.match(source, /model verdict into a deterministic 'verified' label/i);
});

test('MCP wrappers are dynamically exposed and each wrapper has an execution handler', () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const names = ['mcp_list_knowledge', 'mcp_search_knowledge', 'mcp_get_tool_schema', 'mcp_execute_tool', 'mcp_read_resource', 'mcp_read_resource_template', 'mcp_get_prompt'];
  for (const name of names) {
    assert.ok(source.includes(`name: '${name}'`), `missing MCP wrapper ${name}`);
    assert.ok(source.includes(`name === '${name}'`), `missing MCP wrapper handler ${name}`);
  }
  assert.match(source, /2000 - all\.length/);
  assert.match(source, /page === 19/);
  assert.match(source, /Response exceeded the .* size limit/);
});

test('aggregate MCP schemas are bounded and deferred tools have generic discovery, schema and execution paths', () => {
  const mcp = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const runtime = read('Shared/ChatWindow/scripts/agent/runtime.js');
  const tools = read('Shared/ChatWindow/scripts/agent/tools.js');
  const toolsets = read('Shared/ChatWindow/scripts/agent/toolsets.js');
  assert.match(mcp, /MAX_MCP_DIRECT_TOOL_DEFINITIONS = 32/);
  assert.match(mcp, /MAX_MCP_DIRECT_SCHEMA_BUDGET = 65536/);
  assert.match(mcp, /planMcpDirectToolExposure/);
  assert.match(mcp, /mcp_get_tool_schema/);
  assert.match(mcp, /mcp_execute_tool/);
  assert.match(mcp, /availableOnDemand/);
  assert.match(mcp, /generic-on-demand/);
  assert.match(runtime, /MCP catalogue and bounded exposure policy/);
  assert.match(tools, /mcpExposure: typeof getMcpToolExposureReport/);
  assert.match(toolsets, /function isMcpIntegrationToolAvailable/);
  assert.match(toolsets, /mcp_execute_tool/);
});

test('visible tool-result preview uses redaction-aware truncation', () => {
  const runtime = read('Shared/ChatWindow/scripts/agent/runtime.js');
  assert.match(runtime, /RunMindP4\.redactText\(summary,\s*5000\)/);
  assert.doesNotMatch(runtime, /summary\.slice\(0,\s*5000\)/);
});

test('project language policy distinguishes source analysis from indexed build/test targets', () => {
  const runtime = read('Shared/ChatWindow/scripts/agent/runtime.js');
  assert.match(runtime, /language-aware source analysis and code transformation/i);
  assert.match(runtime, /cross-ecosystem build\/test topology discovery/i);
  assert.match(runtime, /exact target_id values returned by project_build_test_intelligence/i);
  assert.match(runtime, /fresh execution approval/i);
  assert.doesNotMatch(runtime, /Do not propose or invoke language-specific project tooling for Python, C#, Rust, Go/);
});


test('MCP bearer tokens are stored in Credential Manager rather than WebView localStorage', () => {
  const mcp = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const bridge = read('Shared/AgentHostBridge.cs');
  const credentials = read('Shared/ReviewIntegrationBridge.cs');
  const saveStart = mcp.indexOf('function saveMcpServerConfigs()');
  const saveEnd = mcp.indexOf('async function forgetMcpServerConfig', saveStart);
  assert.ok(saveStart >= 0 && saveEnd > saveStart);
  const persistence = mcp.slice(saveStart, saveEnd);
  assert.match(persistence, /tokenSaved:\s*row\.tokenSaved === true/);
  assert.doesNotMatch(persistence, /token:\s*row\.token|token:\s*token/);
  for (const route of ['mcp.credentials.save', 'mcp.credentials.read', 'mcp.credentials.clear']) {
    assert.ok(bridge.includes(`"${route}"`), `missing native route ${route}`);
    assert.ok(mcp.includes(`'${route}'`), `missing MCP credential operation ${route}`);
  }
  assert.match(credentials, /CredWrite\(ref credential, 0\)/);
  assert.match(credentials, /TryReadReviewCredential\(target, out var token\)/);
  assert.match(credentials, /CredDelete\(target, 1, 0\)/);
  assert.match(credentials, /SHA256\.HashData\(binding\)/);
  assert.match(credentials, /endpoint\.AbsolutePath \+ endpoint\.Query/);
  assert.match(credentials, /UriSchemeHttp[\s\S]*!endpoint\.IsLoopback/);
  assert.match(credentials, /may only be stored for HTTPS endpoints or loopback HTTP endpoints/);
  assert.match(credentials, /endpoint\.Query\.TrimStart/);
  assert.match(credentials, /credential-like query parameters/);
});

test('MCP bearer tokens are not sent over non-loopback HTTP', () => {
  const mcp = read('Shared/ChatWindow/scripts/agent/mcp.js');
  assert.match(mcp, /const loopback = \['localhost', '127\.0\.0\.1', '::1', '\[::1\]'\]/);
  assert.match(mcp, /endpoint\.protocol === 'http:' && !loopback/);
  assert.match(mcp, /Remote MCP endpoints must use HTTPS/);
  assert.ok(mcp.indexOf("Remote MCP endpoints must use HTTPS") < mcp.indexOf("mcp.credentials.read"), 'reject non-loopback HTTP before reading a saved credential');
});

test('System Manager page success is distinct from complete inventory status', () => {
  const source = read('Shared/ChatWindow/scripts/agent/tools.js');
  const start = source.indexOf('function normalizeSystemManagerOperationResult');
  const end = source.indexOf('async function executeAgentTool', start);
  assert.ok(start >= 0 && end > start, 'result normalizer was not located');
  const normalize = new Function(`${source.slice(start, end)}; return normalizeSystemManagerOperationResult;`)();
  const firstPage = normalize({ services: [{ name: 'A' }], totalCount: 20, offset: 0, limit: 10, hasMore: true, nextOffset: 10, verified: true, completed: true }, 'system_manager_service_action', { action: 'list' });
  assert.equal(firstPage.completed, true, 'the page request itself completed');
  assert.equal(firstPage.resultSetComplete, false, 'the entire inventory is not complete');
  assert.match(firstPage.message, /additional results remain/i);
  const finalPage = normalize({ services: [{ name: 'B' }], totalCount: 20, offset: 10, limit: 10, hasMore: false, verified: true, completed: true }, 'system_manager_service_action', { action: 'list' });
  assert.equal(finalPage.resultSetComplete, true);
  const truncated = normalize({ services: [{ name: 'A' }], sourceTruncated: true, hasMore: false, verified: true }, 'system_manager_service_action', { action: 'list' });
  assert.equal(truncated.resultSetComplete, false);
  assert.match(truncated.message, /partial result/i);
});

test('available-tools pagination has no arbitrary 10000-offset dead end', () => {
  const definitions = read('Shared/ChatWindow/scripts/providers.js');
  const runtime = read('Shared/ChatWindow/scripts/agent/tools.js');
  const schemaStart = definitions.indexOf("name: 'list_available_tools'");
  const schemaEnd = definitions.indexOf("} } },", schemaStart);
  assert.ok(schemaStart >= 0 && schemaEnd > schemaStart);
  assert.doesNotMatch(definitions.slice(schemaStart, schemaEnd), /maximum:\s*10000/);
  assert.match(runtime, /Math\.min\(allTools\.length,\s*Number\.isFinite\(requestedOffset\)/);
  assert.doesNotMatch(runtime, /Math\.min\(10000,\s*Math\.floor\(Number\(args\.offset\)/);
});

test('MCP server persistence limit is enforced and overflow configurations remain visible', () => {
  const mcp = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const application = read('Shared/ChatWindow/scripts/application.js');
  assert.match(mcp, /const MAX_MCP_SERVERS = 50/);
  assert.match(mcp, /slice\(0, MAX_MCP_SERVERS\)/);
  assert.match(mcp, /requestedRows\.length - rows\.length/);
  assert.match(mcp, /additional MCP server configuration\(s\) were preserved but not restored/);
  const saveStart = mcp.indexOf('function saveMcpServerConfigs()');
  const saveEnd = mcp.indexOf('async function forgetMcpServerConfig', saveStart);
  const saveBody = mcp.slice(saveStart, saveEnd);
  assert.match(saveBody, /const registry = \[\.\.\.active\.map[\s\S]*\.\.\.retained\]/, 'active configurations must stay ahead of overflow rows across restarts');
  assert.match(application, /mcpServers\.size >= MAX_MCP_SERVERS/);
  assert.match(application, /Remove an existing server before adding another/);
});

test('MCP knowledge listing is paginated and reports incomplete server discovery separately', () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const start = source.indexOf('function listMcpKnowledge');
  const end = source.indexOf('function searchMcpKnowledge', start);
  assert.ok(start >= 0 && end > start);
  const list = new Function('mcpRuntime', 'mcpServers', 'mcpDiscoveryIsComplete', 'mcpToolRoutes', 'getMcpToolDefinitionName', `${source.slice(start, end)}; return listMcpKnowledge;`) (
    new Map([['mcp-one', { tools: [{ name: 'one' }, { name: 'two' }], resources: [{ name: 'resource', uri: 'res://one' }], resourceTemplates: [], prompts: [], discovery: { toolsTruncated: false } }]]),
    new Map([['mcp-one', { name: 'Server One', enabled: true }]]),
    discovery => !Object.entries(discovery || {}).some(([key, value]) => (key.endsWith('Error') && !!value) || (key.endsWith('Truncated') && value === true)),
    new Map(),
    (serverId, toolName) => `${serverId}__${toolName}`
  );
  const first = list(0, 2);
  assert.equal(first.total, 3);
  assert.equal(first.count, 2);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextOffset, 2);
  const second = list(first.nextOffset, 2);
  assert.equal(second.count, 1);
  assert.equal(second.hasMore, false);
  assert.equal(second.nextOffset, null);
  assert.equal(second.discoveryComplete, true);
  const truncatedList = new Function('mcpRuntime', 'mcpServers', 'mcpDiscoveryIsComplete', 'mcpToolRoutes', 'getMcpToolDefinitionName', `${source.slice(start, end)}; return listMcpKnowledge;`) (
    new Map([['mcp-one', { tools: [{ name: 'one' }], resources: [], resourceTemplates: [], prompts: [], discovery: { toolsTruncated: true } }]]),
    new Map([['mcp-one', { name: 'Server One', enabled: true }]]),
    discovery => !Object.entries(discovery || {}).some(([key, value]) => (key.endsWith('Error') && !!value) || (key.endsWith('Truncated') && value === true)),
    new Map(),
    (serverId, toolName) => `${serverId}__${toolName}`
  )(0, 10);
  assert.equal(truncatedList.discoveryComplete, false);
  assert.equal(truncatedList.discoveryIncompleteServers.length, 1);
  assert.match(source, /offset:\s*\{ type: 'integer', minimum: 0 \}.*limit:\s*\{ type: 'integer', minimum: 1, maximum: 100 \}/s);
});


test('legacy MCP tokens are migrated before being removed from persisted configuration', () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const start = source.indexOf('async function restoreMcpConfigs(');
  const end = source.indexOf('saveMcpServerConfigs();', start);
  assert.ok(start >= 0 && end > start, 'MCP configuration restore flow was not located');
  const restore = source.slice(start, end);
  assert.match(restore, /await callAgentHost\('mcp\.credentials\.save'/);
  assert.match(restore, /legacySessionTokens\.set\(`\$\{row\.id\}\\n\$\{legacyEndpoint\}`/);
  assert.match(restore, /legacyEndpoint = normalizeMcpEndpoint\(legacyEndpoint\)/);
  assert.ok(restore.indexOf('normalizeMcpEndpoint(legacyEndpoint)') < restore.indexOf('legacySessionTokens.set'), 'browser-only token key must use the normalized endpoint');
  assert.ok(restore.indexOf("mcp.credentials.save") < restore.indexOf('delete row.token'), 'native credential migration must complete before removing the legacy token');
  assert.match(restore, /if \(hadLegacyTokens\)[\s\S]*localStorage\.setItem\(MCP_STORAGE_KEY/);
  assert.match(restore, /credentialMigrationFailures/);
});

test('MCP endpoint credential policy rejects remote HTTP before credential access', () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const start = source.indexOf('async function mcpConnect(');
  const end = source.indexOf('async function mcpListAll(', start);
  assert.ok(start >= 0 && end > start);
  const connect = source.slice(start, end);
  assert.ok(connect.indexOf("endpoint.protocol === 'http:' && !loopback") < connect.indexOf("mcp.credentials.read"));
  assert.ok(connect.indexOf("endpoint.protocol === 'http:' && !loopback") < connect.indexOf("mcp.credentials.save"));
});


test('provider and Windows acceptance harnesses are wired, read-only and use current provider API contracts', () => {
  const providerProbe = read('Test-RunMind-ProviderCapabilities.ps1');
  const remoteProbe = read('Test-RunMind-RemoteReviewProviders.ps1');
  const credentialProbe = read('Test-RunMind-CredentialManager.ps1');
  const validator = read('Validate-RunMind-Windows.ps1');
  const nativeReview = read('Shared/ReviewIntegrationBridge.cs');

  assert.match(providerProbe, /\/api\/chat/);
  assert.match(providerProbe, /\/chat\/completions/);
  assert.match(providerProbe, /runmind_probe_/);
  assert.match(providerProbe, /ToolDefinitionCounts = @\(1, 32, 64, 128, 216\)/);
  assert.match(providerProbe, /Non-loopback provider endpoints must use HTTPS/);
  assert.match(providerProbe, /uri\.IsLoopback/);
  assert.match(providerProbe, /ToolDefinitionCounts values must be unique/);
  assert.match(providerProbe, /choices\[0\]\.message\.tool_calls/);
  assert.match(providerProbe, /message\.tool_calls/);
  assert.match(remoteProbe, /X-GitHub-Api-Version'\s*=\s*'2026-03-10'/);
  assert.match(nativeReview, /X-GitHub-Api-Version", "2026-03-10"/);
  assert.match(remoteProbe, /\/diffs\?per_page=100&page=/);
  assert.match(remoteProbe, /https:\/\/gitlab\.com/);
  assert.doesNotMatch(remoteProbe, /RUNMIND_GITLAB_BASE_URL/);
  assert.doesNotMatch(remoteProbe, /Method\s*=\s*['"](?:POST|PUT|PATCH|DELETE)['"]/i, 'remote provider probe must remain read-only');
  assert.match(credentialProbe, /CredWriteW/);
  assert.match(credentialProbe, /CredReadW/);
  assert.match(credentialProbe, /CredDeleteW/);
  assert.match(credentialProbe, /finally\s*\{[\s\S]*CredDelete/);
  for (const flag of ['RunCredentialManagerSmokeTest', 'RunProviderToolSmokeTests', 'RunRemoteReviewReadSmokeTests']) assert.match(validator, new RegExp(flag));
  assert.match(validator, /\[regex\]::Match/);
  assert.doesNotMatch(validator, /LASTEXITCODE -ne 0\) \{ throw '(?:Credential Manager|One or more provider|One or more remote review)/);
});

test('certification inventory and report close the aggregate MCP finding without claiming Windows certification', () => {
  const inventory = read('docs/audits/3.6.0/TOOL-INVENTORY.csv').trim().split(/\r?\n/);
  const findings = read('docs/audits/3.6.0/FINDINGS.csv');
  const report = read('docs/audits/3.6.0/CERTIFICATION-AUDIT.md');
  assert.equal(inventory.length - 1, 185, 'inventory includes 173 built-in, 4 research, 7 MCP wrappers and one dynamic pattern row');
  for (const name of ['mcp_get_tool_schema', 'mcp_execute_tool']) assert.ok(inventory.some(line => line.startsWith(`${name},`)));
  assert.match(findings, /F-09,Medium,Fixed in source/);
  assert.doesNotMatch(findings, /O-01,Medium,Open/);
  assert.match(report, /454 passed, 0 failed/);
  assert.match(report, /NOT WINDOWS CERTIFIED/);
  assert.match(report, /provider\/model acceptance pending/i);
});
