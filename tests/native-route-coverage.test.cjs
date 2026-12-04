'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const bridge = fs.readFileSync(path.join(root, 'Shared/AgentHostBridge.cs'), 'utf8');

function listSourceFiles(directory, output = []) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'vendor' || entry.name === '.git' || entry.name === 'bin' || entry.name === 'obj') continue;
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) listSourceFiles(fullPath, output);
    else if (/\.(?:js|cjs|html|cs|xaml|json)$/i.test(entry.name) && !fullPath.includes(`${path.sep}tests${path.sep}`)) output.push(fullPath);
  }
  return output;
}

test('every native AgentHost dispatch route has a production source call site', () => {
  const dispatchStart = bridge.indexOf('private Task<object> DispatchAsync(');
  const dispatchEnd = bridge.indexOf('\n    private static bool IsTrustedSource', dispatchStart);
  assert.ok(dispatchStart >= 0 && dispatchEnd > dispatchStart, 'native dispatch switch was not located');
  const dispatch = bridge.slice(dispatchStart, dispatchEnd);
  const routes = [...dispatch.matchAll(/^\s*"([A-Za-z][A-Za-z0-9_.]+)"\s*=>/gm)].map(match => match[1]);
  assert.equal(routes.length, new Set(routes).size, 'native dispatch contains duplicate operation names');
  const production = listSourceFiles(root).map(file => fs.readFileSync(file, 'utf8')).join('\n');
  const missing = routes.filter(route => !production.includes(route));
  assert.deepEqual(missing, [], `native routes without a production call site: ${missing.join(', ')}`);
  assert.ok(routes.length >= 86, `expected the current native bridge routes, found ${routes.length}`);
  for (const route of ['workspace.fs.hash', 'review.integrations.status', 'review.integrations.saveCredential', 'review.integrations.clearCredential', 'review.integrations.fetch', 'review.integrations.publish', 'mcp.credentials.save', 'mcp.credentials.read', 'mcp.credentials.clear']) {
    assert.ok(routes.includes(route), `missing expected review/snapshot route: ${route}`);
  }
});
