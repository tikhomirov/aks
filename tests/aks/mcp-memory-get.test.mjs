import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { memoryGetFixture } from '../fixtures/memory-get-fixture.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
function call(f, args, binding = f.a.id) {
  const env = { ...f.env };
  if (binding === null) delete env.AKS_PROJECT_ID;
  else env.AKS_PROJECT_ID = binding;
  const child = spawnSync(process.execPath, [bin, 'mcp'], { cwd: f.cwd, env, encoding: 'utf8', timeout: 5000,
    input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_get', arguments: args } }) + '\n' });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  const response = child.stdout.trim().split('\n').map(line => JSON.parse(line)).find(item => item.id === 1);
  assert.ok(response?.result, child.stdout);
  return response.result;
}
const notFound = { content: [{ type: 'text', text: 'Not found.' }] };

for (const kind of ['archived', 'expired']) {
  test(`bound direct memory_get preserves admitted ${kind} body without admitting foreign ${kind} detail`, t => {
    const f = memoryGetFixture(t);
    const { admitted, denied } = f.lifecycle.find(row => row.kind === kind);
    const result = call(f, { id: `m_${admitted.id}` });
    assert.equal(result.isError, undefined);
    assert.ok(result.content[0].text.includes(`${kind}-admitted fixture body`));
    assert.deepEqual(call(f, { id: `m_${denied.id}` }), notFound);
  });
}

test('bound memory_get returns admitted A body and existing versions count', t => {
  const f = memoryGetFixture(t);
  const result = call(f, { id: `m_${f.parent.id}` });
  assert.equal(result.isError, undefined);
  assert.match(result.content[0].text, /parent revised fixture body/);
  assert.match(result.content[0].text, /versions: 1/);
});

test('bound memory_get denies B with the same response as absent and invalid IDs', t => {
  const f = memoryGetFixture(t);
  assert.deepEqual(call(f, { id: 'not-an-id' }), notFound);
  assert.deepEqual(call(f, { id: 'm_99999999' }), notFound);
  assert.deepEqual(call(f, { id: `m_${f.foreign.id}` }), notFound);
});

test('bound memory_get rejects unsupported global rows as ordinary not-found', t => {
  const f = memoryGetFixture(t);
  assert.deepEqual(call(f, { id: `m_${f.unsupported.id}` }), notFound);
});

test('bound memory_get rejects unsupported handoff channel as ordinary not-found', t => {
  const f = memoryGetFixture(t);
  assert.deepEqual(call(f, { id: `m_${f.handoff.id}` }), notFound);
});

for (const [label, binding] of [['missing', null], ['blank', '   '], ['unknown', 'p_unknown'], ['name', 'Alpha']]) {
  test(`memory_get fails closed for ${label} exact-ID startup binding despite registered cwd`, t => {
    const f = memoryGetFixture(t);
    const result = call(f, { id: `m_${f.parent.id}` }, binding);
    assert.equal(result.isError, true, 'invalid binding must be a tool error, never owner/cwd fallback');
    assert.match(result.content[0].text, /^Error: .*(binding|registered project context|project ID)/i);
    assert.doesNotMatch(result.content[0].text, /parent revised fixture body/);
  });
}

test('memory_get rejects extra project before alternate-project module lookup', t => {
  const f = memoryGetFixture(t);
  // Ordinary invalid project override: evaluating this section throws the
  // configuration error instead of the required parameter error.
  fs.writeFileSync(path.join(f.home, 'config', 'config.json'), JSON.stringify({
    modules: { projects: { p_unknown: 'invalid module configuration' } },
  }));
  const result = call(f, { id: `m_${f.parent.id}`, project: 'p_unknown' });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /^Error: Unsupported parameter: project$/);
});

for (const field of ['role', 'agentId']) {
  test(`memory_get rejects independent extra ${field} instead of treating it as a credential`, t => {
    const f = memoryGetFixture(t);
    const result = call(f, { id: `m_${f.parent.id}`, [field]: 'fixture' });
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, `Error: Unsupported parameter: ${field}`);
  });
}
