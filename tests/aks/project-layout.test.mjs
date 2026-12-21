import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-layout-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'demo', dependencies: {} }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return {
    root, home, aksHome, project, env, run, json,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('project init creates the canonical lowercase .ai layout', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const init = s.json(['project', 'init', '--code', 'ABC']);
    assert.equal(init.code, 'ABC');
    for (const dir of ['handoff', 'knowledge', 'reports']) {
      assert.ok(fs.existsSync(path.join(s.project, '.ai', dir)), `missing .ai/${dir}`);
      assert.ok(fs.statSync(path.join(s.project, '.ai', dir)).isDirectory(), `.ai/${dir} must be a directory`);
    }
    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'knowledge', 'stack.md')), 'missing .ai/knowledge/stack.md');
    // Legacy locations must not be created.
    assert.equal(fs.existsSync(path.join(s.project, '.ai', 'HANDOFF')), false, '.ai/HANDOFF must not be created');
    assert.equal(fs.existsSync(path.join(s.project, '.ai', 'Knowledge')), false, '.ai/Knowledge must not be created');
    assert.equal(fs.existsSync(path.join(s.project, 'Reports')), false, 'root Reports/ must not be created');
  } finally {
    s.cleanup();
  }
});

test('task report writes .ai/reports/<ID>.md and done accepts the canonical name', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'ABC']);
    s.json(['task', 'start', 'Ship export', '--tag', 'docs']);

    const report = s.json(['task', 'report', 'ABC-1']);
    assert.equal(report.action, 'created');
    assert.equal(report.relative, '.ai/reports/ABC-1.md');
    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'reports', 'ABC-1.md')), 'report must be at .ai/reports/ABC-1.md');
    assert.equal(fs.existsSync(path.join(s.project, 'Reports')), false, 'root Reports/ must not appear');

    const wrong = s.run(['task', 'done', 'ABC-1', '--score', '8', '--report', '.ai/reports/other.md']);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /Report name is fixed: \.ai\/reports\/ABC-1\.md/);

    const done = s.json(['task', 'done', 'ABC-1', '--score', '8', '--report', '.ai/reports/ABC-1.md']);
    assert.equal(done.task.status, 'done');
  } finally {
    s.cleanup();
  }
});

test('legacy root Reports/<ID>.md is accepted as a fallback', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'ABC']);
    s.json(['task', 'start', 'Legacy report task', '--tag', 'docs']);
    fs.mkdirSync(path.join(s.project, 'Reports'), { recursive: true });
    fs.writeFileSync(path.join(s.project, 'Reports', 'ABC-1.md'), '# ABC-1. Legacy\n\nFilled report.\n');

    const byName = s.json(['task', 'done', 'ABC-1', '--score', '8', '--report', 'Reports/ABC-1.md']);
    assert.equal(byName.task.status, 'done');

    s.json(['task', 'start', 'Implicit legacy report', '--tag', 'docs']);
    fs.writeFileSync(path.join(s.project, 'Reports', 'ABC-2.md'), '# ABC-2. Legacy\n\nFilled report.\n');
    const implicit = s.json(['task', 'done', 'ABC-2', '--score', '8', '--report']);
    assert.equal(implicit.task.status, 'done');
  } finally {
    s.cleanup();
  }
});

test('project init --upgrade migrates legacy layout and report_path', () => {
  const s = sandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'ABC']);
    s.json(['task', 'start', 'Migrate me', '--tag', 'docs']);

    // Simulate a pre-change project: legacy directories and a legacy report path in DB.
    for (const dir of ['.ai/handoff', '.ai/knowledge', '.ai/reports']) {
      fs.rmSync(path.join(s.project, dir), { recursive: true, force: true });
    }
    fs.mkdirSync(path.join(s.project, '.ai', 'HANDOFF'), { recursive: true });
    fs.writeFileSync(path.join(s.project, '.ai', 'HANDOFF', 'NOW.md'), '# Now\n');
    fs.mkdirSync(path.join(s.project, '.ai', 'Knowledge'), { recursive: true });
    fs.writeFileSync(path.join(s.project, '.ai', 'Knowledge', 'stack.md'), '# Stack\n');
    fs.mkdirSync(path.join(s.project, 'Reports'), { recursive: true });
    fs.writeFileSync(path.join(s.project, 'Reports', 'ABC-1.md'), '# ABC-1. Migrate me\n');

    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    db.prepare('UPDATE tasks SET report_path = ? WHERE id = ?').run('Reports/ABC-1.md', 'ABC-1');
    db.close();

    const upgrade = s.json(['project', 'init', '--code', 'ABC', '--upgrade']);
    assert.equal(upgrade.ok, true);

    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'handoff', 'NOW.md')), 'HANDOFF must migrate to handoff');
    assert.equal(fs.existsSync(path.join(s.project, '.ai', 'HANDOFF')), false, 'legacy HANDOFF must be gone');
    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'knowledge', 'stack.md')), 'Knowledge must migrate to knowledge');
    assert.equal(fs.existsSync(path.join(s.project, '.ai', 'Knowledge')), false, 'legacy Knowledge must be gone');
    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'reports', 'ABC-1.md')), 'root Reports must migrate into .ai/reports');
    assert.equal(fs.existsSync(path.join(s.project, 'Reports')), false, 'root Reports/ must be removed after migration');

    const db2 = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    const row = db2.prepare('SELECT report_path FROM tasks WHERE id = ?').get('ABC-1');
    db2.close();
    assert.equal(row.report_path, '.ai/reports/ABC-1.md');

    // Idempotent: a second upgrade must not fail or duplicate anything.
    const again = s.json(['project', 'init', '--code', 'ABC', '--upgrade']);
    assert.equal(again.ok, true);
    assert.ok(fs.existsSync(path.join(s.project, '.ai', 'reports', 'ABC-1.md')));
  } finally {
    s.cleanup();
  }
});
