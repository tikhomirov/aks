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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-evidence-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'evidence-demo' }));
  fs.writeFileSync(path.join(project, 'app.mjs'), 'export const value = 1;\n');
  fs.mkdirSync(path.join(project, 'tests'), { recursive: true });
  fs.writeFileSync(path.join(project, 'tests', 'app.test.mjs'), "import assert from 'node:assert/strict'; assert.equal(1, 1);\n");
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  const run = (args, { cwd = project, env: extraEnv = null } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env: extraEnv ? { ...env, ...extraEnv } : env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'EVD']);
  };
  return { root, home, aksHome, project, env, run, json, init, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function setDor(s, taskId) {
  for (const [field, value] of Object.entries({
    acceptance_criteria: 'Feature works and is tested.',
    test_plan: 'Run RED then GREEN fixture.',
    dependencies: 'None.',
    constraints: 'Do not weaken gates.',
  })) {
    s.json(['task', 'set-dor', '--task', taskId, '--field', field, '--value', value]);
  }
}

function fillReport(s, taskId) {
  fs.mkdirSync(path.join(s.project, 'Reports'), { recursive: true });
  fs.writeFileSync(path.join(s.project, 'Reports', `${taskId}.md`), `# ${taskId}\n\n## RED\nRan fixture, failed with AssertionError.\n\n## GREEN\nRan fixture, passed.\n`);
}

function runEvidence(s, taskId, { name = 'feature.test', expect = 'pass', command, reason = null, type = 'unit', actor = 'agent-impl', operationId = null }) {
  const args = ['task', 'run', '--task', taskId, '--name', name, '--kind', 'test', '--type', type,
    '--command', command, '--expect', expect, '--actor', actor];
  if (reason) args.push('--reason', reason);
  if (operationId) args.push('--operation-id', operationId);
  return s.json(args);
}

test('RED and GREEN are backed by real runs and close only the current artifact', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.run(['task', 'start', 'Evidence task']);
    assert.equal(blocked.status, 1);
    const id = blocked.stderr.match(/EVD-\d+/)[0];
    setDor(s, id);
    s.json(['task', 'assign', id, '--role', 'implementer', '--assignee', 'agent-impl']);

    // A bare claim does not satisfy TDD.
    s.json(['test', 'record', '--task', id, '--status', 'passing', '--name', 'feature.test']);
    assert.equal(s.json(['task', 'show', id]).tdd.tests_pass, false, 'claimed passing without a run is not evidence');

    const red = runEvidence(s, id, {
      expect: 'fail',
      command: "node -e \"console.error('AssertionError: expected 2 got 1'); process.exit(1)\"",
      reason: 'AssertionError',
    });
    assert.equal(red.run.status, 'failed');
    assert.equal(red.run.valid, true);
    assert.match(red.run.output_path, /\.ai\/runs\//);

    const started = s.json(['task', 'start', 'Evidence task']);
    assert.equal(started.task.status, 'in_progress');

    const green = runEvidence(s, id, {
      command: "node -e \"process.exit(0)\"",
    });
    assert.equal(green.run.status, 'passed');
    assert.equal(green.run.valid, true);
    let shown = s.json(['task', 'show', id]);
    assert.equal(shown.tdd.failing_test_exists, true);
    assert.equal(shown.tdd.tests_pass, true);

    // Self-verification is rejected even after the mutable assignee changes.
    s.json(['task', 'assign', id, '--assignee', 'someone-else']);
    const self = s.run(['task', 'verify', '--task', id, '--agent-id', 'agent-impl', '--note', 'self']);
    assert.equal(self.status, 1);
    assert.match(self.stderr, /different agent|self/i);

    for (const check of ['lint', 'typecheck', 'build']) {
      const recorded = s.json(['task', 'run', '--task', id, '--name', check, '--kind', 'check', '--command', "node -e \"process.exit(0)\"", '--expect', 'pass', '--actor', 'agent-impl']);
      assert.equal(recorded.run.valid, true);
    }
    s.json(['test', 'coverage', '--task', id, '--percent', '90']);
    s.json(['test', 'mutation', '--task', id, '--score', '80']);
    const verified = s.json(['task', 'verify', '--task', id, '--agent-id', 'agent-verifier', '--note', 'independent']);
    assert.equal(verified.verification.status, 'pass');
    fillReport(s, id);
    const done = s.json(['task', 'done', id, '--score', '9', '--report', '--operation-id', 'close-1']);
    assert.equal(done.task.status, 'done');

    // Repeating close with the same key and payload returns the same result without new side effects.
    const again = s.json(['task', 'done', id, '--score', '9', '--report', '--operation-id', 'close-1']);
    assert.equal(again.task.status, 'done');
    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'), { readOnly: true });
    const closes = db.prepare("SELECT COUNT(*) AS n FROM task_events WHERE task_id = ? AND action = 'status:done'").get(id).n;
    db.close();
    assert.equal(Number(closes), 1);

    // Reopen invalidates old GREEN/verdict; artifact change requires a new GREEN and verdict.
    s.json(['task', 'reopen', id, '--note', 'rework']);
    fs.writeFileSync(path.join(s.project, 'app.mjs'), 'export const value = 2;\n');
    shown = s.json(['task', 'show', id]);
    assert.equal(shown.tdd.tests_pass, false, 'old GREEN is stale after reopen and artifact change');
    assert.equal(shown.tdd.verifier, null, 'old verdict is stale after reopen and artifact change');
    const closeAgain = s.run(['task', 'done', id, '--score', '9', '--report']);
    assert.equal(closeAgain.status, 1);
  } finally {
    s.cleanup();
  }
});

test('RED must fail for the expected reason and broken environments do not count', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.run(['task', 'start', 'Red reason task']);
    const id = blocked.stderr.match(/EVD-\d+/)[0];
    setDor(s, id);

    const broken = runEvidence(s, id, { expect: 'fail', command: 'definitely-not-a-real-command-xyz', reason: 'AssertionError' });
    assert.equal(broken.run.valid, false, 'missing command is an environment failure');
    assert.equal(s.json(['task', 'show', id]).tdd.failing_test_exists, false);

    const wrongReason = runEvidence(s, id, { expect: 'fail', command: "node -e \"console.error('TypeError: nope'); process.exit(1)\"", reason: 'AssertionError' });
    assert.equal(wrongReason.run.valid, false);
    assert.equal(s.json(['task', 'show', id]).tdd.failing_test_exists, false);

    const missingReason = s.run(['task', 'run', '--task', id, '--name', 'x.test', '--kind', 'test', '--command', "node -e \"process.exit(1)\"", '--expect', 'fail']);
    assert.equal(missingReason.status, 1);
    assert.match(missingReason.stderr, /reason/i);
  } finally {
    s.cleanup();
  }
});

test('run operation is idempotent and does not execute the command twice', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.run(['task', 'start', 'Idempotent run task']);
    const id = blocked.stderr.match(/EVD-\d+/)[0];
    setDor(s, id);
    const marker = path.join(s.root, 'marker.txt');
    const command = `node -e "require('fs').appendFileSync(process.env.MARKER, 'x'); process.exit(0)"`;
    const args = ['task', 'run', '--task', id, '--name', 'idem.test', '--kind', 'test', '--command', command, '--expect', 'pass', '--operation-id', 'run-op-1'];
    const first = s.json(args, { env: { ...s.env, MARKER: marker } });
    const second = s.json(args, { env: { ...s.env, MARKER: marker } });
    assert.equal(first.run.run_id, second.run.run_id);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'x', 'command must run exactly once for the same operation key');
  } finally {
    s.cleanup();
  }
});
