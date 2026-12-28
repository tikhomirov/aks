import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-cli-gating-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'cli-gating-demo' }));
  const baseEnv = { ...process.env, HOME: home, AKS_HOME: aksHome, NODE_NO_WARNINGS: '1' };
  delete baseEnv.AKS_PROJECT_ID;
  delete baseEnv.AKS_MCP_DISABLE;
  const run = (args, { cwd = project, env = {} } = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd, env: { ...baseEnv, ...env }, encoding: 'utf8',
  });
  const ok = (args, options) => {
    const result = run(args, options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return result;
  };
  const json = (args, options) => JSON.parse(ok([...args, '--json'], options).stdout);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, home, aksHome, project, env: baseEnv, run, ok, json };
}

function failure(run, args, options) {
  const result = run(args, options);
  assert.equal(result.status, 1, `aks ${args.join(' ')} should fail; stdout=${result.stdout}`);
  return result.stderr;
}

function initProject(s) {
  const result = s.json(['project', 'init', '--code', 'DEM', '--skills', 'none', '--migrate-docs', 'none']);
  return result.project.id;
}

test('tasks disable gates task CLI, suspends quality, filters help and enable restores', t => {
  const s = sandbox(t);
  const projectId = initProject(s);
  const task = s.json(['task', 'start', 'Gating task', '--tag', 'docs', '--project', projectId]).task;
  assert.equal(task.id, 'DEM-1');

  const disabled = s.json(['modules', 'disable', 'tasks', '--project', projectId]);
  assert.equal(disabled.modules.tasks.active, false);
  assert.equal(disabled.modules.quality.enabled, true);
  assert.equal(disabled.modules.quality.active, false);

  assert.match(failure(s.run, ['task', 'list', '--project', projectId]), /Error: Module disabled: tasks/);
  assert.match(failure(s.run, ['retro', '--project', projectId]), /Error: Module disabled: tasks/);
  assert.match(
    failure(s.run, ['test', 'status', '--task', task.id, '--project', projectId]),
    /Error: Module suspended: quality/,
  );

  const env = { AKS_PROJECT_ID: projectId };
  assert.ok(s.ok(['modules', '--json'], { env }).stdout.includes('"tasks"'));
  const help = s.ok(['help'], { env }).stdout;
  assert.equal(/^\s+task\s+/m.test(help), false);
  assert.equal(/^\s+retro\s+/m.test(help), false);
  assert.match(help, /\bmaintain\b/);
  assert.match(help, /\bskills\b/);
  assert.match(help, /\bproject\b/);
  const version = JSON.parse(s.ok(['version', '--json'], { env }).stdout);
  assert.equal(typeof version.version, 'string');
  const dry = s.ok(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--dry-run'], { env });
  assert.match(dry.stdout, /dry-run/);

  const enabled = s.json(['modules', 'enable', 'tasks', '--project', projectId]);
  assert.equal(enabled.modules.tasks.active, true);
  assert.equal(enabled.modules.quality.active, true);
  const listed = JSON.parse(s.ok(['task', 'list', '--project', projectId, '--json']).stdout);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, task.id);
  s.ok(['test', 'status', '--task', task.id, '--project', projectId, '--json']);
});

test('Minimal profile gates every module-owned CLI command and reset restores all', t => {
  const s = sandbox(t);
  const projectId = 'minimal-project';
  s.ok(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  s.json(['modules', 'profile', 'Minimal', '--project', projectId]);
  const cases = [
    ['tasks', ['task', 'list', '--project', projectId]],
    ['tasks', ['retro', '--project', projectId]],
    ['quality', ['test', 'status', '--task', 'ABC-1', '--project', projectId]],
    ['quality', ['check', 'status', '--task', 'ABC-1', '--project', projectId]],
    ['integrations', ['tracker', 'status', '--project', projectId]],
    ['integrations', ['tracker', 'list']],
    ['integrations', ['docs', 'status']],
    ['history', ['history', 'test']],
    ['history', ['session', 'abc']],
    ['history', ['ingest', '--dry-run']],
    ['strategy', ['strategy', 'list', '--project', projectId]],
    ['strategy', ['plan', 'list', '--project', projectId]],
    ['strategy', ['decision', 'list', '--project', projectId]],
    ['strategy', ['drift', 'list', '--project', projectId]],
    ['cycles', ['cycle', 'list', '--project', projectId]],
    ['models', ['semantic', 'status']],
    ['analytics', ['graph', '--project', projectId]],
    ['analytics', ['stats']],
    ['context', ['policy', 'print']],
    ['skills', ['skills', 'list']],
    ['skills', ['project', 'skills', 'list', '--project', projectId]],
  ];
  for (const [owner, args] of cases) {
    assert.match(
      failure(s.run, args, { env: { AKS_PROJECT_ID: projectId } }),
      new RegExp(`Error: Module disabled: ${owner}`),
    );
  }

  assert.equal(s.json(['remember', 'Minimal keeps memory', '--scope', 'global']).action, 'created');
  assert.equal(s.json(['recall', 'Minimal', '--scope', 'global']).items.length, 1);

  const help = s.ok(['help', '--all'], { env: { AKS_PROJECT_ID: projectId } }).stdout;
  const helpDefault = s.ok(['help'], { env: { AKS_PROJECT_ID: projectId } }).stdout;
  assert.match(helpDefault, /^\s+remember\s+/m);
  assert.match(help, /^\s+remember\s+/m);
  assert.match(help, /\bmaintain\b/);
  assert.match(help, /\bbackup\b/);
  for (const hidden of [/^\s+task\s+/m, /^\s+test\s+/m, /^\s+tracker\s+/m, /^\s+policy\s+/m, /^\s+graph\s+/m, /^\s+skills\s+/m, /^\s+stats\s+/m]) {
    assert.equal(hidden.test(help), false, `help should hide ${hidden}`);
  }
  assert.match(help, /\breflect\b/);
  assert.equal(/^\s+retro\s+/m.test(help), false);
  assert.equal(/^\s+stats\s+/m.test(help), false);

  const reset = s.json(['modules', 'reset', '--project', projectId]);
  assert.equal(reset.modules.skills.active, true);
  s.ok(['skills', 'list', '--json']);
  s.ok(['tracker', 'status', '--json']);
  s.ok(['history', 'test', '--json']);
  s.ok(['semantic', 'status', '--json']);
  s.ok(['graph', '--json']);
  s.ok(['stats', '--json']);
  s.ok(['policy', 'print']);
});

test('memory disable gates memory CLI, filters mixed help lines, and restores on enable', t => {
  const s = sandbox(t);
  const projectId = 'memory-project';
  s.json(['modules', 'disable', 'memory', '--project', projectId]);
  assert.match(
    failure(s.run, ['remember', 'Should be blocked', '--scope', 'global', '--project', projectId]),
    /Error: Module disabled: memory/,
  );
  assert.match(
    failure(s.run, ['recall', 'anything', '--project', projectId]),
    /Error: Module disabled: memory/,
  );
  const help = s.ok(['help', '--all'], { env: { AKS_PROJECT_ID: projectId } }).stdout;
  const helpDefault = s.ok(['help'], { env: { AKS_PROJECT_ID: projectId } }).stdout;
  assert.equal(/^\s+remember\s+/m.test(help), false);
  assert.equal(/^\s+import\s+/m.test(help), false);
  assert.equal(/^\s+reflect\s+/m.test(help), false);
  assert.match(help, /\bmaintain\b/);
  assert.equal(/^\s+task\s+/m.test(help), false, 'tasks are suspended by disabled memory dependency');

  s.json(['modules', 'enable', 'memory', '--project', projectId]);
  assert.equal(
    s.json(['remember', 'Memory is back', '--scope', 'global'], { env: { AKS_PROJECT_ID: projectId } }).action,
    'created',
  );
  assert.equal(/^\s+remember\s+/m.test(s.ok(['help'], { env: { AKS_PROJECT_ID: projectId } }).stdout), true);
});

test('project flag and AKS_PROJECT_ID select module scope, global disable blocks all projects', t => {
  const s = sandbox(t);
  s.ok(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  s.json(['modules', 'disable', 'models', '--project', 'demo']);
  assert.match(failure(s.run, ['semantic', 'status', '--project', 'demo']), /Error: Module disabled: models/);
  assert.match(
    failure(s.run, ['semantic', 'status'], { env: { AKS_PROJECT_ID: 'demo' } }),
    /Error: Module disabled: models/,
  );
  // Explicit --project overrides AKS_PROJECT_ID.
  const override = s.run(['semantic', 'status', '--project', 'other', '--json'], { env: { AKS_PROJECT_ID: 'demo' } });
  assert.equal(override.status, 0, override.stderr);

  s.json(['modules', 'disable', 'history', '--global']);
  assert.match(failure(s.run, ['history', 'test', '--project', 'p1']), /Error: Module disabled: history/);
  assert.match(
    failure(s.run, ['history', 'test'], { env: { AKS_PROJECT_ID: 'p2' } }),
    /Error: Module disabled: history/,
  );
  s.json(['modules', 'enable', 'history', '--global']);
  s.ok(['history', 'test', '--json']);
});

test('modules --dry-run previews do not change CLI gating', t => {
  const s = sandbox(t);
  const preview = s.json(['modules', 'disable', 'integrations', '--project', 'demo', '--dry-run']);
  assert.equal(preview.modules.integrations.active, false);
  s.ok(['tracker', 'list', '--project', 'demo', '--json']);
  s.json(['modules', 'disable', 'integrations', '--project', 'demo']);
  assert.match(failure(s.run, ['tracker', 'list', '--project', 'demo']), /Error: Module disabled: integrations/);
  s.json(['modules', 'enable', 'integrations', '--project', 'demo']);
  s.ok(['tracker', 'list', '--project', 'demo', '--json']);
});
