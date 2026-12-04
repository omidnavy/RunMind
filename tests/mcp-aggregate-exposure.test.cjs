'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

function extract(source, startText, endText) {
  const start = source.indexOf(startText);
  const end = source.indexOf(endText, start);
  assert.ok(start >= 0 && end > start, `Could not extract ${startText}`);
  return source.slice(start, end);
}

function makeExposurePlanner(limits = {}) {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const hash = extract(source, '    function stableToolNameHash(', '    function getMcpToolDefinitionName(');
  const name = extract(source, '    function getMcpToolDefinitionName(', '    function planMcpDirectToolExposure(');
  const planner = extract(source, '    function planMcpDirectToolExposure(', '    function getMcpToolExposureReport(');
  const context = vm.createContext({ TextEncoder, BigInt, limits });
  vm.runInContext(`
    const MAX_MCP_DIRECT_TOOL_DEFINITIONS = 32;
    const MAX_MCP_DIRECT_SCHEMA_CHARACTERS = 8192;
    const MAX_MCP_DIRECT_SCHEMA_BUDGET = 65536;
    ${hash}
    ${name}
    ${planner}
    globalThis.plan = (runtimes) => planMcpDirectToolExposure(runtimes, limits);
  `, context);
  return context;
}

test('aggregate MCP exposure is bounded while every discovered tool remains available on demand', () => {
  const context = makeExposurePlanner();
  const runtimes = Array.from({ length: 10 }, (_, serverIndex) => [
    `server-${String(serverIndex).padStart(2, '0')}`,
    { tools: Array.from({ length: 2000 }, (_, toolIndex) => ({
      name: `tool_${String(toolIndex).padStart(4, '0')}`,
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } }
    })) }
  ]);
  const result = context.plan(runtimes);
  assert.equal(result.report.totalDiscovered, 20000);
  assert.equal(result.report.directlyExposed, 32);
  assert.equal(result.report.availableOnDemand, 19968);
  assert.ok(result.report.directSchemaCharacters <= 65536);
  assert.ok(result.selected.every(item => item.schemaCharacters <= 8192));
  assert.ok(result.report.perServer.every(item => item.discovered === 2000));
  assert.equal(result.report.perServer.filter(item => item.directlyExposed > 0).length, 10, 'round-robin allocation should include every enabled server before any server gets a second direct slot');
});

test('large individual MCP schemas are not directly exposed but remain discoverable for generic execution', () => {
  const context = makeExposurePlanner();
  const runtimes = [['server-large', { tools: [
    { name: 'small_tool', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
    { name: 'large_tool', inputSchema: { type: 'object', properties: { description: { type: 'string', description: 'x'.repeat(9000) } } } }
  ] }]];
  const result = context.plan(runtimes);
  assert.deepEqual(Array.from(result.selected, item => item.tool.name), ['small_tool']);
  assert.equal(result.report.totalDiscovered, 2);
  assert.equal(result.report.availableOnDemand, 1);
  assert.equal(result.report.skippedOversizedSchemas, 1);
});

test('MCP tool definitions expose bounded direct tools plus generic discovery/schema/execution wrappers', () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const functions = [
    extract(source, '    function stableToolNameHash(', '    function getMcpToolDefinitionName('),
    extract(source, '    function getMcpToolDefinitionName(', '    function planMcpDirectToolExposure('),
    extract(source, '    function planMcpDirectToolExposure(', '    function getMcpToolExposureReport('),
    extract(source, '    function getMcpToolDefinitions(', '    function requestAgentApproval(')
  ].join('\n');
  const context = vm.createContext({ TextEncoder, BigInt });
  vm.runInContext(`
    const MAX_MCP_DIRECT_TOOL_DEFINITIONS = 32;
    const MAX_MCP_DIRECT_SCHEMA_CHARACTERS = 8192;
    const MAX_MCP_DIRECT_SCHEMA_BUDGET = 65536;
    const mcpRuntime = new Map([['server-a', { tools: Array.from({ length: 500 }, (_, i) => ({ name: 'tool_' + i, description: 'A tool', inputSchema: { type: 'object', properties: {} } })) , resources: [], resourceTemplates: [], prompts: [] }]]);
    const mcpServers = new Map([['server-a', { enabled: true, name: 'Server A' }]]);
    const mcpToolRoutes = new Map();
    let mcpToolExposureReport = {};
    ${functions}
    globalThis.build = () => getMcpToolDefinitions();
    globalThis.routes = mcpToolRoutes;
    globalThis.exposure = () => mcpToolExposureReport;
  `, context);
  const definitions = context.build();
  const names = Array.from(definitions, item => item.function.name);
  assert.equal(names.filter(name => name.startsWith('mcp_') && !['mcp_list_knowledge','mcp_search_knowledge','mcp_get_tool_schema','mcp_execute_tool'].includes(name)).length, 32);
  for (const required of ['mcp_list_knowledge', 'mcp_search_knowledge', 'mcp_get_tool_schema', 'mcp_execute_tool']) assert.ok(names.includes(required), `missing ${required}`);
  assert.equal(context.routes.size, 32);
  assert.equal(context.exposure().totalDiscovered, 500);
  assert.equal(context.exposure().availableOnDemand, 468);
});

test('on-demand MCP schema retrieval paginates large object schemas without pretending partial pages are complete', () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const fn = extract(source, '    function getMcpToolSchema(', '    function getMcpToolDefinitions(');
  const context = vm.createContext({
    MAX_MCP_ON_DEMAND_SCHEMA_PAGE_CHARACTERS: 16000,
    MAX_MCP_ON_DEMAND_PROPERTY_CHARACTERS: 8000,
    getMcpToolDefinitionName: () => 'direct-name',
    mcpToolRoutes: new Map(),
    mcpRuntime: new Map([['server-a', { tools: [{ name: 'large', inputSchema: { type: 'object', properties: Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`field_${i}`, { type: 'string', description: 'd'.repeat(450) }])), required: ['field_0', 'field_40'] } }] }]]),
    mcpServers: new Map([['server-a', { enabled: true, name: 'Server A' }]])
  });
  vm.runInContext(`${fn}\nglobalThis.getSchema = getMcpToolSchema;`, context);
  const first = context.getSchema('server-a', 'large', 0, 20);
  assert.equal(first.schemaComplete, false);
  assert.equal(first.hasMore, true);
  assert.equal(first.nextOffset, 20);
  assert.equal(first.schemaPage.totalProperties, 45);
  const second = context.getSchema('server-a', 'large', first.nextOffset, 20);
  assert.equal(second.hasMore, true);
  assert.equal(second.nextOffset, 40);
  const third = context.getSchema('server-a', 'large', second.nextOffset, 20);
  assert.equal(third.hasMore, false);
  assert.equal(third.schemaComplete, true);
  assert.deepEqual(Array.from(first.schemaPage.requiredOnPage), ['field_0']);
});

test('generic MCP execution requires an advertised tool, bounded object arguments and fresh approval', async () => {
  const source = read('Shared/ChatWindow/scripts/agent/mcp.js');
  const fn = extract(source, '    async function executeMcpTool(', '    async function restoreMcpConfigs(');
  const calls = [];
  let approval = true;
  const runtime = { tools: [{ name: 'deferred_tool' }] };
  const context = vm.createContext({
    MAX_MCP_EXECUTION_ARGUMENT_CHARACTERS: 128000,
    mcpRuntime: new Map([['server-a', runtime]]),
    mcpServers: new Map([['server-a', { enabled: true, name: 'Server A' }]]),
    requireAgentApproval: async options => { calls.push(['approval', options]); return approval; },
    mcpRpc: async (_runtime, method, params) => { calls.push(['rpc', method, params]); return { ok: true }; }
  });
  vm.runInContext(`${fn}\nglobalThis.execute = executeMcpTool;`, context);
  const result = await context.execute('mcp_execute_tool', { server_id: 'server-a', tool_name: 'deferred_tool', arguments: { id: 7 } }, null);
  assert.equal(result.ok, true);
  assert.equal(calls.filter(item => item[0] === 'approval').length, 1);
  assert.equal(calls.find(item => item[0] === 'rpc')[2].name, 'deferred_tool');
  await assert.rejects(() => context.execute('mcp_execute_tool', { server_id: 'server-a', tool_name: 'not_advertised', arguments: {} }, null), /was not advertised/);
  await assert.rejects(() => context.execute('mcp_execute_tool', { server_id: 'server-a', tool_name: 'deferred_tool', arguments: 'not-object' }, null), /must be a JSON object/);
  approval = false;
  await assert.rejects(() => context.execute('mcp_execute_tool', { server_id: 'server-a', tool_name: 'deferred_tool', arguments: {} }, null), /declined/);
});

test('provider tool compatibility preflight distinguishes endpoint protocol from model-level capability', () => {
  const source = read('Shared/ChatWindow/scripts/providers.js');
  const fn = extract(source, '    function getAgentToolCompatibilityReport(', '    function getAgentToolDefinitions(');
  const context = vm.createContext({ settingLmStudioApiMode: { value: 'openai' } });
  vm.runInContext(`${fn}\nglobalThis.inspect = getAgentToolCompatibilityReport;`, context);
  const definition = { type: 'function', function: { name: 'safe_tool', description: 'safe', parameters: { type: 'object', properties: {} } } };
  const ollama = context.inspect({ provider: 'ollama', model: 'test-model' }, [definition]);
  assert.equal(ollama.compatible, true);
  assert.equal(ollama.endpointToolProtocolSupported, true);
  assert.equal(ollama.modelToolCallingVerified, false);
  const nativeLmStudio = context.inspect({ provider: 'lmstudio', model: 'test-model', lmStudioApiMode: 'native' }, [definition]);
  assert.equal(nativeLmStudio.compatible, false);
  assert.equal(nativeLmStudio.endpointToolProtocolSupported, false);
  const duplicate = context.inspect({ provider: 'ollama', model: 'test-model' }, [definition, definition]);
  assert.equal(duplicate.compatible, false);
  assert.deepEqual(Array.from(duplicate.duplicateNames), ['safe_tool']);
});
