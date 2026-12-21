import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createKnowledgeStore, API_VERSION } from '../../src/aks/api.mjs';
import { paths } from '../../src/aks/paths.mjs';

function session(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-profile-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cli = (args, input = '') => execFileSync(process.execPath, ['bin/aks', ...args], {
    input, encoding: 'utf8', env: { ...process.env, AKS_HOME: home, AKS_PROJECT_ID: 'demo', AKS_MCP_DISABLE: '0', NODE_NO_WARNINGS: '1' },
  });
  const mcp = (...requests) => cli(['mcp'], requests.map((r, id) => JSON.stringify({ jsonrpc: '2.0', id, ...r })).join('\n') + '\n')
    .trim().split('\n').map(line => JSON.parse(line).result);
  return { home, cli, mcp };
}

const list = { method: 'tools/list' };
test('legacy Core contracts', t => {
  const { home, cli, mcp } = session(t);
  const store = createKnowledgeStore({ home });
  const contracts = {
    version: API_VERSION, api: Object.keys(store).sort(), tools: mcp(list)[0].tools,
    help: cli(['help']).trim().split('\n').filter(line => line.startsWith('  aks ')),
    schemas: ['schema.sql', 'history-schema.sql'].map(file =>
      createHash('sha256').update(fs.readFileSync('src/aks/' + file)).digest('hex')),
  };
  store.close();
  const file = new URL('./contracts-v1.json', import.meta.url);
  if (process.env.WRITE_AKS_GOLDEN === '1') fs.writeFileSync(file, JSON.stringify(contracts, null, 2) + '\n');
  assert.deepEqual(contracts, JSON.parse(fs.readFileSync(file)));
});

test('Minimal restricts discovery and direct dispatch', t => {
  const { home, mcp } = session(t);
  const file = paths({ home }).configFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ modules: { profile: 'Minimal' } }));
  const [catalog, call] = mcp(list, { method: 'tools/call', params: { name: 'skills_categories' } });
  assert.deepEqual(catalog.tools.map(tool => tool.name), ['memory_recall', 'memory_get', 'memory_remember']);
  assert.equal(call.isError, true);
  assert.match(call.content[0].text, /disabled/);
});

test('project settings inherit, suspend dependencies and reset without losing other config', t => {
  const { home, cli, mcp } = session(t);
  const file = paths({ home }).configFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"other":42}');
  const run = (...args) => JSON.parse(cli(['modules', ...args]));
  assert.equal(run('profile', 'Developer', '--global').profile, 'Developer');
  assert.equal(run('disable', 'tasks', '--project', 'demo').modules.quality.active, false);
  assert.equal(run().modules.skills.source, 'global');
  assert.equal(run('reset', 'tasks', '--project', 'demo').modules.quality.active, true);
  assert.equal(run('profile', 'Minimal', '--project', 'demo').tools.length, 3);
  assert.equal(mcp(list)[0].tools.length, 3);
  assert.equal(run('reset', '--project', 'demo').profile, 'Developer');
  assert.equal(JSON.parse(fs.readFileSync(file)).other, 42);
});

test('profile previews and invalid changes leave the stored config intact', t => {
  const { home, cli, mcp } = session(t);
  const run = (...args) => JSON.parse(cli(['modules', ...args]));
  run('profile', 'Minimal', '--project', 'other');
  const read = () => fs.readFileSync(paths({ home }).configFile, 'utf8');
  const original = read();
  assert.equal(run('profile', 'Assistant', '--global', '--dry-run').tools.length, 8);
  assert.throws(() => run('profile', 'Typo', '--global'));
  assert.equal(read(), original);
  const [call] = mcp({ method: 'tools/call', params: { name: 'skills_list', arguments: { project: 'other' } } });
  assert.equal(call.isError, true);
  assert.match(call.content[0].text, /disabled/);
});
