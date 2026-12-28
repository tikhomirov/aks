import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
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

test('concurrent adapter and CLI writes both survive', async t => {
  const { home, cli } = session(t);
  const file = paths({ home }).configFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"other":42}');
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const worker = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { paths } from './src/aks/paths.mjs';
    import { configureModules } from './src/aks/modules.mjs';
    const p = paths();
    const read = fs.readFileSync;
    fs.readFileSync = function(file, ...args) {
      const result = read(file, ...args);
      if (file === p.configFile) {
        process.stdout.write('read');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
      }
      return result;
    };
    configureModules(p, ['disable', 'history'], { global: true });
  `], { env: { ...process.env, AKS_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  const done = once(worker, 'exit');
  await Promise.race([once(worker.stdout, 'data'), done.then(() => { throw Error('worker exited before read'); })]);
  cli(['modules', 'disable', 'skills', '--project', 'demo']);
  assert.equal((await done)[0], 0);
  const config = JSON.parse(fs.readFileSync(file));
  assert.equal(config.other, 42);
  assert.equal(config.modules.overrides.history, false);
  assert.equal(config.modules.projects.demo.overrides.skills, false);
});

test('module registry validates ownership and orders dependencies', async () => {
  const { createRegistry, registry } = await import('../../src/aks/registry.mjs');
  assert.equal(registry.owner('operations', 'project_skill_get'), 'skills');
  assert.equal(registry.owner('operations', 'task_verify'), 'quality');
  assert.equal(registry.owner('tools', 'cycle'), 'cycles');
  const a = { id: 'a', version: '1.0.0', coreApi: 1, name: 'A', description: 'First', tools: ['one'] };
  const b = { ...a, id: 'b', dependencies: ['a'], tools: [] };
  assert.deepEqual(createRegistry([b, a]).order, ['a', 'b']);
  assert.throws(() => createRegistry([a, a]), /Duplicate/);
  assert.throws(() => createRegistry([a, { ...b, tools: ['one'] }]), /Duplicate/);
  assert.throws(() => createRegistry([b, { ...a, dependencies: ['b'] }]), /Circular/);
  assert.throws(() => createRegistry([b]), /Missing/);
  assert.throws(() => createRegistry([{ ...a, coreApi: 2 }]), /Incompatible/);
});

test('enabling cycles previews transitive dependencies without pinning inherited modules', async t => {
  const { configureModules } = await import('../../src/aks/modules.mjs');
  const p = paths({ home: session(t).home });
  configureModules(p, ['profile', 'Minimal'], { global: true });
  const enable = preview => configureModules(p, ['enable', 'cycles'], { project: 'demo', 'dry-run': preview });
  const plan = enable(true);
  assert.equal(plan.modules.cycles.active, true);
  assert.equal(plan.modules.memory.source, 'global');
  assert.equal(plan.modules.tasks.source, 'project');
  assert.equal(plan.modules.skills.active, false);
  assert.equal(configureModules(p, [], { project: 'demo' }).modules.cycles.active, false);
  assert.deepEqual(enable(false), plan);
});

function failure(cli, args) {
  try {
    cli(args);
  } catch (error) {
    return { status: error.status, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
  }
  assert.fail(`Expected aks ${args.join(' ')} to fail`);
}

test('skills module disable hides CLI and MCP surfaces, re-enable restores them and data survives', t => {
  const { home, cli, mcp } = session(t);
  const learned = JSON.parse(cli([
    'skills', 'learn', '--name', 'pilot-skill',
    '--description', 'Use when verifying the skills module lifecycle',
    '--body', 'Inspect the module state, keep the skill file and SQLite row intact, then re-enable the module.',
    '--active', '--json',
  ]));
  assert.equal(learned.status, 'active');
  assert.equal(fs.existsSync(learned.path), true);
  const dbFile = paths({ home }).memoryDb;
  const skillCount = () => {
    const db = new DatabaseSync(dbFile);
    try {
      return db.prepare('SELECT COUNT(*) AS count FROM skills').get().count;
    } finally {
      db.close();
    }
  };
  assert.equal(skillCount(), 1);

  const disabled = JSON.parse(cli(['modules', 'disable', 'skills', '--project', 'demo', '--json']));
  assert.equal(disabled.modules.skills.enabled, false);
  assert.equal(disabled.modules.skills.active, false);
  for (const args of [['skills', 'list'], ['project', 'skills', 'list', '--project', 'demo']]) {
    const result = failure(cli, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Error: Module disabled: skills/);
  }
  const [catalog, direct] = mcp(list, { method: 'tools/call', params: { name: 'skills_list' } });
  assert.equal(catalog.tools.some(tool => tool.name.startsWith('skills_')), false);
  assert.equal(direct.isError, true);
  assert.match(direct.content[0].text, /disabled/);
  const help = cli(['help', '--all']);
  assert.equal(/^\s+skills\s+/m.test(help), false);
  assert.match(help, /\bselftest\b/);
  assert.match(help, /\buninstall\b/);
  assert.equal(skillCount(), 1);
  assert.equal(fs.existsSync(learned.path), true);

  const enabled = JSON.parse(cli(['modules', 'enable', 'skills', '--project', 'demo', '--json']));
  assert.equal(enabled.modules.skills.active, true);
  const listed = JSON.parse(cli(['skills', 'list', '--json']));
  assert.equal(listed.some(skill => skill.name === 'pilot-skill'), true);
  const [restored, call] = mcp(list, { method: 'tools/call', params: { name: 'skills_list' } });
  assert.deepEqual(
    restored.tools.filter(tool => tool.name.startsWith('skills_')).map(tool => tool.name),
    ['skills_categories', 'skills_list', 'skills_search', 'skills_get', 'skills_learn'],
  );
  assert.equal(call.isError, undefined);
  assert.match(call.content[0].text, /pilot-skill/);
  assert.equal(/^\s+skills\s+/m.test(cli(['help', '--all'])), true);
  assert.equal(skillCount(), 1);
  assert.equal(fs.existsSync(learned.path), true);
});

test('skills profile and dry-run preview do not change behavior until committed', t => {
  const { home, cli, mcp } = session(t);
  const preview = JSON.parse(cli(['modules', 'profile', 'Minimal', '--project', 'demo', '--dry-run', '--json']));
  assert.equal(preview.modules.skills.active, false);
  assert.equal(cli(['skills', 'list', '--project', 'demo', '--json']).trim(), '[]');
  assert.equal(mcp(list)[0].tools.some(tool => tool.name === 'skills_list'), true);

  const applied = JSON.parse(cli(['modules', 'profile', 'Minimal', '--project', 'demo', '--json']));
  assert.equal(applied.modules.skills.active, false);
  assert.equal(failure(cli, ['skills', 'list', '--project', 'demo']).stderr.includes('Module disabled: skills'), true);
  assert.equal(mcp(list)[0].tools.some(tool => tool.name.startsWith('skills_')), false);

  const reset = JSON.parse(cli(['modules', 'reset', '--project', 'demo', '--json']));
  assert.equal(reset.modules.skills.active, true);
  assert.equal(cli(['skills', 'list', '--project', 'demo', '--json']).trim(), '[]');
  assert.equal(mcp(list)[0].tools.some(tool => tool.name === 'skills_list'), true);
});

test('init skips skills sync and linking when the Skills module is globally disabled', t => {
  const { home, cli } = session(t);
  cli(['modules', 'disable', 'skills', '--global', '--json']);
  const result = JSON.parse(cli(['init', '--yes', '--no-import', '--no-timers', '--json']));
  assert.equal(result.skillsSync?.skipped, true);
  assert.match(result.skillsSync?.reason ?? '', /module disabled: skills/);
  assert.deepEqual(result.skills, []);
  const linkDir = path.join(home, '.config', 'opencode', 'skills');
  assert.equal(fs.existsSync(linkDir) && fs.readdirSync(linkDir).length > 0, false);
});

test('module availability reports suspended modules and registry owns skills commands', async t => {
  const { home } = session(t);
  const p = paths({ home });
  const file = p.configFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ modules: { profile: 'Minimal', overrides: { tasks: false, quality: true } } }));
  const { assertModuleAvailable } = await import('../../src/aks/modules.mjs');
  const { registry } = await import('../../src/aks/registry.mjs');
  assert.throws(() => assertModuleAvailable(p, 'quality'), /Module suspended: quality/);
  assert.throws(() => assertModuleAvailable(p, 'tasks'), /Module disabled: tasks/);
  assert.equal(registry.owner('commands', 'skills'), 'skills');
  assert.equal(registry.owner('commands', 'project skills'), 'skills');
  assert.equal(registry.owner('commands', 'task'), 'tasks');
  assert.equal(registry.owner('commands', 'test'), 'quality');
  assert.equal(registry.owner('commands', 'tracker'), 'integrations');
  assert.equal(registry.owner('commands', 'history'), 'history');
  assert.equal(registry.owner('commands', 'policy'), 'context');
  assert.equal(registry.owner('commands', 'import'), 'memory');
  assert.equal(registry.owner('commands', 'stats'), 'analytics');
  assert.equal(registry.owner('commands', 'semantic'), 'models');
  assert.equal(registry.owner('commands', 'cycle'), 'cycles');
  assert.equal(registry.owner('commands', 'strategy'), 'strategy');
  assert.equal(registry.owner('commands', 'project'), undefined);
});
