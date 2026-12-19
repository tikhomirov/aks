import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { doctor } from '../../src/aks/doctor.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { currentProject } from '../../src/aks/project.mjs';
import { allocateTaskNumber, projectNumbering, setProjectNumbering } from '../../src/aks/tasks.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-numbering-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'numbering-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'NUM', '--skills', 'none']);
  };
  const openDb = () => new DatabaseSync(path.join(aksHome, 'data/aks.db'));
  return { root, home, aksHome, project, env, run, json, init, openDb, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('numbering starts at 1 and can be set above the highest task number', () => {
  const s = sandbox();
  try {
    s.init();
    const initial = s.json(['project', 'numbering']);
    assert.equal(initial.next_number, 1);
    assert.equal(initial.max_task_number, 0);
    const first = s.run(['task', 'start', 'first task', '--tag', 'docs']);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /NUM-1/);
    const set = s.json(['project', 'numbering', 'set', '--start', '5001']);
    assert.equal(set.next_number, 5001);
    const second = s.run(['task', 'start', 'second task', '--tag', 'docs']);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /NUM-5001/);
    assert.equal(s.json(['project', 'numbering']).next_number, 5002);
  } finally {
    s.cleanup();
  }
});

test('numbering set rejects a value not above the highest task number', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['task', 'start', 'first task', '--tag', 'docs']);
    for (const start of ['1', '0', '-5']) {
      const result = s.run(['project', 'numbering', 'set', '--start', start]);
      assert.equal(result.status, 1, `--start ${start} should fail: ${result.stdout}`);
      assert.match(result.stderr, /start|number/i);
    }
    const nonNumeric = s.run(['project', 'numbering', 'set', '--start', 'abc']);
    assert.equal(nonNumeric.status, 1);
  } finally {
    s.cleanup();
  }
});

test('a sequence below the highest task number does not create a collision', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['task', 'start', 'first task', '--tag', 'docs']);
    const db = s.openDb();
    try {
      db.prepare("UPDATE project_sequences SET next_number = 1 WHERE project_id = (SELECT id FROM projects WHERE code = 'NUM')").run();
    } finally {
      db.close();
    }
    const next = s.run(['task', 'start', 'second task', '--tag', 'docs']);
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /NUM-2/);
  } finally {
    s.cleanup();
  }
});

test('numbering helpers allocate, report and set numbers', () => {
  const s = sandbox();
  try {
    s.init();
    const db = openMemory({ p: paths({ home: s.aksHome }) });
    try {
      const project = currentProject(db, { cwd: s.project });
      assert.equal(projectNumbering(db, project).next_number, 1);
      assert.equal(allocateTaskNumber(db, project), 1);
      assert.equal(allocateTaskNumber(db, project), 2);
      assert.equal(projectNumbering(db, project).next_number, 3);
      assert.equal(setProjectNumbering(db, project, 10).next_number, 10);
      assert.equal(allocateTaskNumber(db, project), 10);
      assert.equal(projectNumbering(db, project).next_number, 11);
      assert.throws(() => setProjectNumbering(db, project, 0), /positive integer/);
    } finally {
      db.close();
    }
  } finally {
    s.cleanup();
  }
});

test('doctor warns when the project sequence is missing or behind the highest task number', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['task', 'start', 'first task', '--tag', 'docs']);
    const numberingCheck = (checks) => checks.find((c) => c.name === 'project-numbering');
    assert.equal(numberingCheck(s.json(['doctor', '--project']).checks).status, 'ok', 'fresh sequence must be consistent');

    const db = s.openDb();
    try {
      db.prepare("UPDATE project_sequences SET next_number = 1 WHERE project_id = (SELECT id FROM projects WHERE code = 'NUM')").run();
    } finally {
      db.close();
    }
    const behind = numberingCheck(s.json(['doctor', '--project']).checks);
    assert.equal(behind.status, 'warn');
    assert.match(behind.detail, /NUM-1|next_number|sequence/i);

    const db2 = s.openDb();
    try {
      db2.prepare("DELETE FROM project_sequences WHERE project_id = (SELECT id FROM projects WHERE code = 'NUM')").run();
    } finally {
      db2.close();
    }
    const missing = numberingCheck(s.json(['doctor', '--project']).checks);
    assert.equal(missing.status, 'warn');

    s.json(['project', 'numbering', 'set', '--start', '10']);
    const restored = numberingCheck(s.json(['doctor', '--project']).checks);
    assert.equal(restored.status, 'ok');
  } finally {
    s.cleanup();
  }
});

test('doctor numbering check reports warn only for an inconsistent sequence', () => {
  const s = sandbox();
  try {
    s.init();
    s.run(['task', 'start', 'first task', '--tag', 'docs']);
    const p = paths({ home: s.aksHome });
    const numbering = (result) => result.checks.find((c) => c.name === 'project-numbering');
    assert.equal(numbering(doctor(p, { project: true, cwd: s.project })).status, 'ok');
    const db = s.openDb();
    try {
      db.prepare("UPDATE project_sequences SET next_number = 1 WHERE project_id = (SELECT id FROM projects WHERE code = 'NUM')").run();
    } finally {
      db.close();
    }
    const warned = numbering(doctor(p, { project: true, cwd: s.project }));
    assert.equal(warned.status, 'warn');
    assert.match(warned.detail, /set --start/);
  } finally {
    s.cleanup();
  }
});

test('an operation replay does not consume a task number', () => {
  const s = sandbox();
  try {
    s.init();
    const args = ['task', 'start', 'idempotent task', '--tag', 'docs', '--operation-id', 'num-op-1'];
    const first = s.run(args);
    assert.equal(first.status, 0, first.stderr);
    const afterFirst = s.json(['project', 'numbering']);
    const replay = s.run(args);
    assert.equal(replay.status, 0, replay.stderr);
    const afterReplay = s.json(['project', 'numbering']);
    assert.equal(afterReplay.next_number, afterFirst.next_number, 'replay consumed a number');
    assert.equal(afterReplay.max_task_number, afterFirst.max_task_number);
  } finally {
    s.cleanup();
  }
});
