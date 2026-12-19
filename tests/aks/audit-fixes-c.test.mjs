import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openHistory, openMemory, transaction } from '../../src/aks/db.mjs';
import { createDecision } from '../../src/aks/governance.mjs';
import { curateSkills, maintain } from '../../src/aks/maintain.mjs';
import { remember } from '../../src/aks/memory.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { currentProject } from '../../src/aks/project.mjs';
import { setTaskStatus, startTask, syncTasksFile } from '../../src/aks/tasks.mjs';
import { writeFileAtomic } from '../../src/aks/util.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-audit-fix-c-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'audit-fix-c-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
  const register = (code = 'ATM', dir = project) => json(['project', 'init', '--code', code, '--skills', 'none'], { cwd: dir });
  const p = () => paths({ home: aksHome });
  const projectRow = (db, dir = project) => currentProject(db, { cwd: dir });
  return { root, home, aksHome, project, env, run, json, init, register, p, projectRow, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('task status and its event are atomic', () => {
  const s = sandbox();
  try {
    s.init();
    s.register();
    const p = s.p();
    const db = openMemory({ p });
    try {
      const project = s.projectRow(db);
      startTask(db, { project, description: 'atomic status', tags: ['docs'] });
      db.exec("CREATE TRIGGER fail_task_events BEFORE INSERT ON task_events BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
      assert.throws(() => setTaskStatus(db, { project, taskId: 'ATM-1', status: 'blocked' }), /injected failure/);
      assert.equal(db.prepare('SELECT status FROM tasks WHERE id = ?').get('ATM-1').status, 'in_progress', 'status was not rolled back');
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('governance decision creation is atomic with its memory', () => {
  const s = sandbox();
  try {
    s.init();
    s.register();
    const p = s.p();
    const db = openMemory({ p });
    try {
      const project = s.projectRow(db);
      db.exec("CREATE TRIGGER fail_decisions BEFORE INSERT ON decisions BEGIN SELECT RAISE(ABORT, 'injected decision failure'); END");
      assert.throws(() => createDecision(db, { project, key: 'atomic', title: 'Atomic decision', options: ['A', 'B'] }), /injected decision failure/);
      const left = db.prepare("SELECT COUNT(*) AS count FROM memories WHERE key = 'decision.atomic'").get().count;
      assert.equal(left, 0, 'decision memory was left behind');
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('maintain and curate roll back a failed batch', () => {
  const s = sandbox();
  try {
    s.init();
    s.register();
    const p = s.p();
    const db = openMemory({ p });
    const historyDb = openHistory({ p });
    try {
      const project = s.projectRow(db);
      remember(db, { scope: 'project', project: project.id, type: 'fact', text: 'auto proposed value', status: 'proposed', source: 'reflect:test', confidence: 0.4 });
      db.exec("CREATE TRIGGER fail_maintain_events BEFORE INSERT ON memory_events BEGIN SELECT RAISE(ABORT, 'injected maintain failure'); END");
      assert.throws(() => maintain(db, historyDb, { archiveAutoProposed: true }), /injected maintain failure/);
      assert.equal(db.prepare("SELECT status FROM memories WHERE source = 'reflect:test'").get().status, 'proposed', 'maintain left a partial archive');
      db.exec('DROP TRIGGER fail_maintain_events');

      const learned = s.run(['skills', 'learn', '--name', 'curate-me', '--description', 'Use when testing curate.', '--body', '1. Do the first step.\n2. Check the result and record it.', '--active']);
      assert.equal(learned.status, 0, learned.stderr);
      db.prepare("UPDATE skills SET last_used = 0 WHERE name = 'curate-me'").run();
      db.exec("CREATE TRIGGER fail_skill_events BEFORE INSERT ON skill_events BEGIN SELECT RAISE(ABORT, 'injected curate failure'); END");
      assert.throws(() => curateSkills(db), /injected curate failure/);
      assert.equal(db.prepare("SELECT status FROM skills WHERE name = 'curate-me'").get().status, 'active', 'curate left a partial archive');
    } finally {
      historyDb.close();
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('nested transactions use savepoints and roll back together', () => {
  const s = sandbox();
  try {
    s.init();
    const p = s.p();
    const db = openMemory({ p });
    try {
      db.exec('CREATE TABLE sp_test(x INTEGER)');
      assert.throws(() => transaction(db, () => {
        transaction(db, () => db.exec('INSERT INTO sp_test VALUES (1)'));
        throw new Error('outer failure');
      }), /outer failure/);
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sp_test').get().count, 0, 'inner savepoint was not rolled back');
      transaction(db, () => {
        transaction(db, () => db.exec('INSERT INTO sp_test VALUES (2)'));
      });
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sp_test').get().count, 1, 'committed savepoint lost data');
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('writeFileAtomic leaves no temporary file when the rename fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-atomic-'));
  try {
    const target = path.join(root, 'target');
    fs.mkdirSync(target);
    assert.throws(() => writeFileAtomic(target, 'content'));
    assert.deepEqual(fs.readdirSync(root).filter((name) => name.endsWith('.tmp')), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TASKS.md mirror is written under a lock', () => {
  const s = sandbox();
  try {
    s.init();
    s.register();
    const p = s.p();
    const db = openMemory({ p });
    try {
      const project = s.projectRow(db);
      const file = path.join(s.project, '.ai', 'TASKS.md');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const lock = `${file}.lock`;
      fs.writeFileSync(lock, 'held');
      assert.throws(() => syncTasksFile(db, project, { lockTimeoutMs: 100 }), /lock/i);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('task IDs stay unique after a project merge', () => {
  const s = sandbox();
  try {
    s.init();
    const dirA = path.join(s.root, 'project-a');
    const dirB = path.join(s.root, 'project-b');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });
    s.register('AAA', dirA);
    s.register('BBB', dirB);
    const first = s.run(['task', 'start', 'first task', '--tag', 'docs'], { cwd: dirA });
    assert.equal(first.status, 0, first.stderr);
    const merged = s.run(['project', 'merge', '--from', 'AAA', '--to', 'BBB', '--apply']);
    assert.equal(merged.status, 0, merged.stderr);
    const second = s.run(['task', 'start', 'second task', '--tag', 'docs', '--project', 'AAA'], { cwd: dirA });
    assert.equal(second.status, 0, `task start failed after merge: ${second.stderr}`);
    assert.match(second.stdout, /AAA-2/);
  } finally {
    s.cleanup();
  }
});
