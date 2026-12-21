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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-tdd-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'tdd-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  const run = (args, { cwd = project } = {}) => spawnSync(process.execPath, [bin, ...args], { cwd, env, encoding: 'utf8' });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'TDD']);
  };
  return { root, home, aksHome, project, env, run, json, init, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function taskIdFromError(stderr) {
  const match = stderr.match(/TDD-\d+/);
  assert.ok(match, `task id must be present in error: ${stderr}`);
  return match[0];
}

test('TDD start hook blocks implementation without a failing test and allows tagged workflow', () => {
  const s = sandbox();
  try {
    s.init();
    const quality = fs.readFileSync(path.join(s.project, '.ai', 'quality.yml'), 'utf8');
    assert.match(quality, /^tdd:/m, 'quality.yml must contain tdd group');
    assert.match(quality, /failing_test_exists:\s*true/);
    assert.match(quality, /tests_pass:\s*true/);
    assert.match(quality, /mutation_score_min:\s*60/);

    const plain = s.json(['task', 'start', 'Plain task without code tag', '--tag', 'docs']);
    assert.equal(plain.task.status, 'in_progress', 'explicit docs tag must not be blocked by code gates');

    const blocked = s.run(['task', 'start', 'Add feature hook', '--require-failing-test']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /TDD violation: no failing test recorded for task TDD-\d+\./);
    assert.match(blocked.stderr, /Create a test and mark it failing before starting implementation\./);
    const id = taskIdFromError(blocked.stderr);

    const shownPlanned = s.json(['task', 'show', id]);
    assert.equal(shownPlanned.status, 'blocked', 'blocked start keeps task blocked with a reason');
    assert.ok(shownPlanned.tags.includes('code'), 'untagged task in a gated project defaults to code tag');
    assert.equal(shownPlanned.tdd.failing_test_exists, false);
    assert.equal(shownPlanned.tdd.tests_pass, false);

    setDor(s, id);
    const recorded = recordRunTest(s, id, 'failing', 'feature.test');
    assert.equal(recorded.run.status, 'failed');
    assert.equal(recorded.run.valid, true);

    const started = s.json(['task', 'start', 'Add feature hook', '--require-failing-test']);
    assert.equal(started.task.id, id, 're-running start reuses the planned task');
    assert.equal(started.task.status, 'in_progress');

    let status = s.json(['task', 'show', id]);
    assert.equal(status.tdd.failing_test_exists, true);
    assert.equal(status.tdd.tests_pass, false);
    assert.ok(status.tdd.score_penalty > 0, 'unmet TDD criteria must reduce score');
    assert.ok(status.tdd.adjusted_score < 10);

    recordRunTest(s, id, 'passing', 'feature.test');
    status = s.json(['task', 'show', id]);
    assert.equal(status.tdd.failing_test_exists, true, 'red phase is preserved in history');
    assert.equal(status.tdd.tests_pass, true);
    assert.equal(status.tdd.score_penalty, 0);
  } finally {
    s.cleanup();
  }
});

test('agent cannot bypass gates via status done, gate flags or missing quality file', () => {
  const s = sandbox();
  try {
    s.init();
    const docs = s.json(['task', 'start', 'Documents only', '--kind', 'docs']);
    const directDone = s.run(['task', 'status', docs.task.id, 'done']);
    assert.equal(directDone.status, 1, 'task status done must not bypass DoD gates');
    assert.match(directDone.stderr, /task done|Definition of Done/i);
    assert.equal(s.json(['task', 'show', docs.task.id]).status, 'in_progress');

    const flags = s.run(['task', 'start', 'Disable gates', '--tag', 'code', '--require-failing-test=false', '--require-dor=false']);
    assert.equal(flags.status, 1, 'agent must not disable DoR/TDD gates with flags');
    assert.match(flags.stderr, /cannot disable|not allowed/i);

    fs.rmSync(path.join(s.project, '.ai', 'quality.yml'));
    const noQuality = s.run(['task', 'start', 'Code without quality file']);
    assert.equal(noQuality.status, 1, 'code task without quality.yml must still require TDD');
    assert.match(noQuality.stderr, /TDD violation: no failing test recorded/);
  } finally {
    s.cleanup();
  }
});

test('code tag enables TDD start hook by default', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.run(['task', 'start', 'Code task', '--tag', 'code']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /TDD violation: no failing test recorded for task TDD-\d+\./);
    const id = taskIdFromError(blocked.stderr);
    const unblock = s.run(['task', 'unblock', '--task', id]);
    assert.equal(unblock.status, 1, 'unblock without prerequisites must not bypass DoR/TDD');
    assert.match(unblock.stderr, /Cannot unblock task/);
  } finally {
    s.cleanup();
  }
});

function setDor(s, taskId, values = {}) {
  const fields = {
    acceptance_criteria: 'Given input X, returns Y and rejects empty input.',
    test_plan: 'Unit tests for X, Y and empty input.',
    dependencies: 'None outside repository.',
    constraints: 'Do not change public CLI.',
    ...values,
  };
  for (const [field, value] of Object.entries(fields)) {
    s.json(['task', 'set-dor', '--task', taskId, '--field', field, '--value', value]);
  }
}

function startCodeTask(s, description = 'Add code feature', extraTags = []) {
  const tagArgs = extraTags.length ? ['--tags', ['code', ...extraTags].join(',')] : ['--tag', 'code'];
  const blocked = s.run(['task', 'start', description, ...tagArgs]);
  assert.equal(blocked.status, 1);
  const id = taskIdFromError(blocked.stderr);
  setDor(s, id);
  recordRunTest(s, id, 'failing', 'feature.test');
  const started = s.json(['task', 'start', id]);
  assert.equal(started.task.status, 'in_progress');
  return id;
}

function writeReport(s, taskId, text = '# Report\n\n## Self-check\nRED: feature.test failed before implementation.\nGREEN: feature.test passed after implementation.\n') {
  s.json(['task', 'report', taskId]);
  fs.writeFileSync(path.join(s.project, '.ai', 'reports', `${taskId}.md`), `# ${taskId}. Report\n\n${text}`);
}

function recordRunTest(s, taskId, status, name = 'feature.test', { type = 'unit', actor = 'agent-impl', operationId = null } = {}) {
  const failing = status === 'failing';
  const args = [
    'task', 'run', '--task', taskId, '--name', name, '--kind', 'test', '--type', type, '--actor', actor,
    '--expect', failing ? 'fail' : 'pass',
    '--command', failing
      ? "node -e \"console.error('AssertionError: expected failure'); process.exit(1)\""
      : "node -e \"process.exit(0)\"",
  ];
  if (failing) args.push('--reason', 'AssertionError');
  if (operationId) args.push('--operation-id', operationId);
  return s.json(args);
}

function recordChecks(s, taskId, names = ['lint', 'typecheck', 'build']) {
  for (const name of names) {
    s.json(['task', 'run', '--task', taskId, '--name', name, '--kind', 'check', '--expect', 'pass',
      '--actor', 'agent-impl', '--command', "node -e \"process.exit(0)\""]);
  }
}

test('quality gates block done on mutation failure, missing checks and low tests_pass', () => {
  const s = sandbox();
  try {
    s.init();
    const id = startCodeTask(s);
    writeReport(s, id);
    const blocked = s.run(['task', 'done', id, '--score', '8', '--report']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /tests_pass is false/);
    assert.match(blocked.stderr, /TDD-adjusted score would be \d+\/10/);

    const status = s.json(['task', 'show', id]);
    assert.ok(status.tdd.score_penalty >= 3, 'tests_pass failure must reduce score');
    assert.ok(status.tdd.adjusted_score < 10);

    recordRunTest(s, id, 'passing', 'feature.test');
    s.json(['test', 'coverage', '--task', id, '--percent', '85']);
    s.json(['test', 'mutation', '--task', id, '--score', '40']);
    s.json(['task', 'verify', '--task', id, '--note', 'independent verification passed']);
    const lowMutation = s.run(['task', 'done', id, '--score', '8', '--report']);
    assert.equal(lowMutation.status, 1, 'mutation below threshold must block done by default');
    assert.match(lowMutation.stderr, /mutation_score 40 is below minimum 60/);
    assert.match(lowMutation.stderr, /check lint is missing/);
    assert.ok(s.json(['task', 'show', id]).tdd.score_penalty >= 1, 'mutation failure must reduce score');

    recordChecks(s, id);
    s.json(['test', 'mutation', '--task', id, '--score', '70']);
    const done = s.json(['task', 'done', id, '--score', '8', '--report']);
    assert.equal(done.task.status, 'done');
    assert.equal(done.task.score, 8, 'passing mutation score must not reduce score');
  } finally {
    s.cleanup();
  }
});

test('bounded repair loop blocks after 3 attempts, writes report and unblock restores work', () => {
  const s = sandbox();
  try {
    s.init();
    const started = s.json(['task', 'start', 'Repair loop task', '--tag', 'docs']);
    const id = started.task.id;
    const first = s.run(['test', 'repair', '--task', id, '--error', 'assertion A failed']);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Repair attempt 1\/3/);
    const second = s.run(['test', 'repair', '--task', id, '--error', 'assertion B failed']);
    assert.match(second.stdout, /Repair attempt 2\/3/);
    const third = s.run(['test', 'repair', '--task', id, '--error', 'assertion C failed']);
    assert.equal(third.status, 0, third.stderr);
    assert.match(third.stdout, new RegExp(`Repair limit reached for task ${id}\\. Escalating to human\\.`));

    const blocked = s.json(['task', 'show', id]);
    assert.equal(blocked.status, 'blocked');
    assert.equal(blocked.repair_attempts, 3);
    assert.equal(blocked.tdd.repair_attempts, 3);
    const report = fs.readFileSync(path.join(s.project, '.ai', 'reports', `${id}.md`), 'utf8');
    assert.match(report, /Repair escalation/);
    assert.match(report, /Attempt 1/);
    assert.match(report, /assertion C failed/);

    const noReason = s.run(['task', 'unblock', '--task', id]);
    assert.equal(noReason.status, 1, 'unblock after repair limit requires an explicit note');
    assert.match(noReason.stderr, /explicit note/i);
    const unblocked = s.json(['task', 'unblock', '--task', id, '--note', 'reviewed by a person']);
    assert.equal(unblocked.task.status, 'in_progress');
    assert.equal(unblocked.task.repair_attempts, 0);
  } finally {
    s.cleanup();
  }
});

test('DoR filter blocks start with readable missing fields list and passes after filling', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.run(['task', 'start', 'Feature with DoR', '--tag', 'code']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /DoR incomplete for task TDD-\d+\. Missing fields: acceptance_criteria, test_plan, dependencies, constraints/);
    const id = taskIdFromError(blocked.stderr);

    s.json(['task', 'set-dor', '--task', id, '--field', 'acceptance_criteria', '--value', 'Returns 400 on empty input']);
    const partial = s.run(['task', 'start', 'Feature with DoR', '--tag', 'code']);
    assert.equal(partial.status, 1);
    assert.match(partial.stderr, /Missing fields: test_plan, dependencies, constraints/);

    setDor(s, id, { acceptance_criteria: 'Returns 400 on empty input' });
    const noRed = s.run(['task', 'start', 'Feature with DoR', '--tag', 'code']);
    assert.equal(noRed.status, 1);
    assert.match(noRed.stderr, /TDD violation/);
    recordRunTest(s, id, 'failing', 'feature.test');
    const started = s.json(['task', 'start', 'Feature with DoR', '--tag', 'code']);
    assert.equal(started.task.id, id);
    assert.equal(started.task.status, 'in_progress');
    assert.equal(started.task.dor.acceptance_criteria, 'Returns 400 on empty input');
  } finally {
    s.cleanup();
  }
});

test('late test and metric writes are rejected after done and duplicate status writes do not add events', () => {
  const s = sandbox();
  try {
    s.init();
    const id = startCodeTask(s, 'Late writes task');
    const first = recordRunTest(s, id, 'passing', 'feature.test', { operationId: 'late-run-1' });
    const eventsBefore = s.json(['task', 'show', id]).events.filter((event) => event.action === 'run:test:green').length;
    const replay = recordRunTest(s, id, 'passing', 'feature.test', { operationId: 'late-run-1' });
    const eventsAfter = s.json(['task', 'show', id]).events.filter((event) => event.action === 'run:test:green').length;
    assert.equal(eventsAfter, eventsBefore, 'replaying the same run operation must not create another event');
    assert.equal(replay.run.run_id, first.run.run_id);
    assert.equal(first.run.valid, true);
    s.json(['test', 'coverage', '--task', id, '--percent', '85']);
    s.json(['test', 'mutation', '--task', id, '--score', '70']);
    recordChecks(s, id);
    writeReport(s, id);
    s.json(['task', 'verify', '--task', id, '--note', 'independent checks passed']);
    const done = s.json(['task', 'done', id]);
    assert.equal(done.task.status, 'done');

    const lateTest = s.run(['test', 'record', '--task', id, '--status', 'passing', '--name', 'feature.test']);
    assert.equal(lateTest.status, 1);
    assert.match(lateTest.stderr, /closed|cannot|done/i);
    const lateCoverage = s.run(['test', 'coverage', '--task', id, '--percent', '90']);
    assert.equal(lateCoverage.status, 1);
  } finally {
    s.cleanup();
  }
});

test('DoD blocks done for missing report, coverage, verifier and RED/GREEN confirmation', () => {
  const s = sandbox();
  try {
    s.init();
    const id = startCodeTask(s, 'DoD gated feature');
    recordRunTest(s, id, 'passing', 'feature.test');

    const noReport = s.run(['task', 'done', id]);
    assert.equal(noReport.status, 1);
    assert.match(noReport.stderr, /Definition of Done not met/);
    assert.match(noReport.stderr, /report missing/);

    s.json(['task', 'report', id]);
    const unfilledReport = s.run(['task', 'done', id]);
    assert.equal(unfilledReport.status, 1);
    assert.match(unfilledReport.stderr, /report is not filled/);
    writeReport(s, id);
    const noCoverage = s.run(['task', 'done', id]);
    assert.equal(noCoverage.status, 1);
    assert.match(noCoverage.stderr, /coverage is not recorded/);

    s.json(['test', 'coverage', '--task', id, '--percent', '60']);
    const lowCoverage = s.run(['task', 'done', id]);
    assert.equal(lowCoverage.status, 1);
    assert.match(lowCoverage.stderr, /coverage 60% is below minimum 80%/);

    s.json(['test', 'coverage', '--task', id, '--percent', '85']);
    s.json(['test', 'mutation', '--task', id, '--score', '70']);
    recordChecks(s, id);
    const noVerifier = s.run(['task', 'done', id]);
    assert.equal(noVerifier.status, 1);
    assert.match(noVerifier.stderr, /verifier approval is missing/);

    s.json(['task', 'verify', '--task', id, '--note', 'checked independently']);
    const done = s.json(['task', 'done', id]);
    assert.equal(done.task.status, 'done');

    const s2 = sandbox();
    try {
      s2.init();
      const id2 = startCodeTask(s2, 'Report without RED/GREEN');
      recordRunTest(s2, id2, 'passing', 'feature.test');
      s2.json(['test', 'coverage', '--task', id2, '--percent', '90']);
      s2.json(['test', 'mutation', '--task', id2, '--score', '75']);
      recordChecks(s2, id2);
      s2.json(['task', 'verify', '--task', id2]);
      writeReport(s2, id2, 'Implemented and checked manually.');
      const rejected = s2.run(['task', 'done', id2]);
      assert.equal(rejected.status, 1);
      assert.match(rejected.stderr, /RED and GREEN/);
    } finally {
      s2.cleanup();
    }
  } finally {
    s.cleanup();
  }
});


test('role skills define the TDD order and verifier or human approval gates done', () => {
  const s = sandbox();
  try {
    s.init();
    for (const name of ['tdd-protocol', 'tdd-test-writer', 'tdd-implementer', 'verifier', 'quality-gate']) {
      assert.ok(fs.existsSync(new URL(`../../skills/internal/${name}/SKILL.md`, import.meta.url)), `missing skill ${name}`);
      const content = fs.readFileSync(new URL(`../../skills/internal/${name}/SKILL.md`, import.meta.url), 'utf8');
      assert.match(content, /Use when/);
    }
    const protocol = fs.readFileSync(new URL('../../skills/internal/task-protocol/SKILL.md', import.meta.url), 'utf8');
    assert.match(protocol, /tdd-test-writer.*→.*tdd-implementer.*→.*verifier/s);

    const id = startCodeTask(s, 'Role separated code task', ['security']);
    recordRunTest(s, id, 'passing', 'feature.test');
    s.json(['test', 'coverage', '--task', id, '--percent', '85']);
    s.json(['test', 'mutation', '--task', id, '--score', '70']);
    recordChecks(s, id);
    writeReport(s, id);

    const implementerDone = s.run(['task', 'done', id]);
    assert.equal(implementerDone.status, 1);
    assert.match(implementerDone.stderr, /verifier approval is missing/);

    s.json(['task', 'verify', '--task', id, '--note', 'independent checks passed']);
    const humanRequired = s.run(['task', 'done', id]);
    assert.equal(humanRequired.status, 1);
    assert.match(humanRequired.stderr, /human review is required for: security/);
    assert.match(humanRequired.stderr, /security check dependency_audit is missing/);

    recordChecks(s, id, ['dependency_audit', 'secret_scan']);
    s.json(['task', 'verify', '--task', id, '--role', 'human', '--confirm-human', '--note', 'approved by a person']);
    const done = s.json(['task', 'done', id]);
    assert.equal(done.task.status, 'done');
  } finally {
    s.cleanup();
  }
});

test('verifier cannot approve a task whose TDD tests have not passed', () => {
  const s = sandbox();
  try {
    s.init();
    const id = startCodeTask(s);
    const rejected = s.run(['task', 'verify', '--task', id]);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Verifier rejected/);
    assert.match(rejected.stderr, /tests_pass is false/);
  } finally {
    s.cleanup();
  }
});

test('reflect --suggest-rules writes rules with source task for failed tasks and is idempotent', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.json(['task', 'start', 'Blocked task for lessons', '--tag', 'docs']);
    const id = blocked.task.id;
    s.json(['task', 'status', id, 'blocked', '--note', 'waiting for external API credentials']);
    const suggested = s.json(['reflect', '--suggest-rules']);
    assert.equal(suggested.created, 1);
    const file = path.join(s.project, 'skills', 'lessons.md');
    assert.ok(fs.existsSync(file));
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, new RegExp(`Source task: ${id}`));
    assert.match(content, /Rule: .*blocked/i);

    const again = s.json(['reflect', '--suggest-rules']);
    assert.equal(again.created, 0, 'lessons must be idempotent');
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  } finally {
    s.cleanup();
  }
});

test('aks retro aggregates TDD adherence, score, rework and blocked reasons', () => {
  const s = sandbox();
  try {
    s.init();
    const quality = fs.readFileSync(path.join(s.project, '.ai', 'quality.yml'), 'utf8');
    assert.match(quality, /min_adherence:\s*0\.8/);
    assert.match(quality, /quality_gates:/);
    assert.match(quality, /human_review_required_for:/);
    assert.match(quality, /required:\s*true/);

    const doneId = startCodeTask(s, 'TDD done task');
    recordRunTest(s, doneId, 'passing', 'feature.test');
    s.json(['test', 'coverage', '--task', doneId, '--percent', '90']);
    s.json(['test', 'mutation', '--task', doneId, '--score', '75']);
    recordChecks(s, doneId);
    writeReport(s, doneId);
    s.json(['task', 'verify', '--task', doneId]);
    s.json(['task', 'done', doneId, '--score', '8', '--report']);

    const plain = s.json(['task', 'start', 'Blocked plain task', '--tag', 'docs']);
    s.json(['task', 'status', plain.task.id, 'blocked', '--note', 'waiting for external API credentials']);

    s.json(['task', 'reopen', doneId]);
    // Re-close TDD task after reopen: previous evidence belongs to the old epoch.
    recordRunTest(s, doneId, 'failing', 'feature.test');
    recordRunTest(s, doneId, 'passing', 'feature.test');
    recordChecks(s, doneId);
    s.json(['task', 'verify', '--task', doneId]);
    s.json(['task', 'done', doneId, '--score', '8', '--report']);

    const retro = s.json(['retro']);
    assert.equal(retro.project, 'TDD');
    assert.ok(retro.tdd.required >= 1);
    assert.ok(retro.tdd.adherence >= 0 && retro.tdd.adherence <= 1);
    assert.equal(retro.tdd.min_adherence, 0.8);
    assert.equal(retro.average_score, 8);
    assert.ok(retro.rework.count >= 1);
    assert.ok(retro.blockedReasons.some((item) => /external API credentials/.test(item.reason)));
    assert.ok(Array.isArray(retro.improvements));
    assert.ok(retro.improvements.length >= 1 && retro.improvements.length <= 2);
  } finally {
    s.cleanup();
  }
});

test('aks retro warns when there are no gated tasks instead of claiming the process is stable', () => {
  const s = sandbox();
  try {
    s.init();
    s.json(['task', 'start', 'Documentation only task', '--tag', 'docs']);
    const retro = s.json(['retro']);
    assert.equal(retro.gatedTasks, 0);
    assert.equal(retro.ungatedTasks, 1);
    assert.match(retro.warning, /No gated tasks/);
    assert.ok(!retro.improvements.some((item) => /Process is stable/.test(item)));
    const text = s.run(['retro']);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Gated tasks: 0, ungated\/legacy: 1/);
    assert.match(text.stdout, /Warning: No gated tasks/);
  } finally {
    s.cleanup();
  }
});

test('default gating tags untagged tasks as code and explicit non-code tag disables it', () => {
  const s = sandbox();
  try {
    s.init();
    const blocked = s.run(['task', 'start', 'Untagged default gate']);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /DoR incomplete for task TDD-\d+/);
    assert.match(blocked.stderr, /TDD violation: no failing test recorded/);
    const id = taskIdFromError(blocked.stderr);
    const task = s.json(['task', 'show', id]);
    assert.equal(task.status, 'blocked');
    assert.ok(task.tags.includes('code'));
    const nonCode = s.json(['task', 'start', 'Explicit non code task', '--tag', 'non-code']);
    assert.equal(nonCode.task.status, 'in_progress');
    assert.ok(!nonCode.task.tags.includes('code'));
  } finally {
    s.cleanup();
  }
});

test('old task database migrates to new TDD columns and planned/blocked statuses preserve events', () => {
  const s = sandbox();
  try {
    const dataDir = path.join(s.aksHome, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    const dbPath = path.join(dataDir, 'aks.db');
    const old = new DatabaseSync(dbPath);
    old.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, path TEXT UNIQUE, name TEXT NOT NULL, remote TEXT,
        domains TEXT NOT NULL DEFAULT '[]', private INTEGER NOT NULL DEFAULT 0,
        code TEXT, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
      );
      CREATE TABLE tasks (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL, number INTEGER NOT NULL, description TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'blocked', 'done', 'not_done', 'cancelled')),
        score INTEGER, quality_level INTEGER, score_breakdown TEXT, report_path TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER,
        UNIQUE (project_id, number), FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );
      CREATE TABLE task_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, action TEXT NOT NULL,
        from_status TEXT, to_status TEXT, score INTEGER, note TEXT, created_at INTEGER NOT NULL,
        FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );
      INSERT INTO projects(id, path, name, domains, code, created_at, last_seen)
        VALUES('p_old', NULL, 'Old', '[]', 'OLD', 1, 1);
      INSERT INTO tasks(id, project_id, number, description, status, created_at, updated_at)
        VALUES('OLD-1', 'p_old', 1, 'Legacy task', 'in_progress', 1, 1);
      INSERT INTO task_events(task_id, action, from_status, to_status, created_at)
        VALUES('OLD-1', 'created', NULL, 'in_progress', 1);
    `);
    old.close();

    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    const checked = new DatabaseSync(dbPath);
    const task = checked.prepare("SELECT * FROM tasks WHERE id = 'OLD-1'").get();
    const events = checked.prepare("SELECT COUNT(*) AS c FROM task_events WHERE task_id = 'OLD-1'").get();
    checked.close();
    assert.equal(task.description, 'Legacy task');
    assert.equal(task.tags, '[]');
    assert.equal(task.repair_attempts, 0);
    assert.equal(task.revision, 1);
    assert.equal(events.c, 1, 'task events must survive table migration');
  } finally {
    s.cleanup();
  }
});

test('quality_level raises thresholds, requires integration tests and records checks', () => {
  const s = sandbox();
  try {
    s.init();
    const qualityFile = path.join(s.project, '.ai', 'quality.yml');
    fs.writeFileSync(qualityFile, fs.readFileSync(qualityFile, 'utf8').replace('quality_level: 1', 'quality_level: 2'));
    const id = startCodeTask(s, 'Level 2 task');
    const status = s.json(['task', 'show', id]);
    assert.equal(status.tdd.mutation_score_min, 70);
    assert.ok(status.tdd.required_test_types.includes('integration'));
    recordRunTest(s, id, 'passing', 'feature.test');
    s.json(['test', 'coverage', '--task', id, '--percent', '86']);
    s.json(['test', 'mutation', '--task', id, '--score', '75']);
    recordChecks(s, id);
    writeReport(s, id);
    s.json(['task', 'verify', '--task', id]);
    const missingIntegration = s.run(['task', 'done', id]);
    assert.equal(missingIntegration.status, 1);
    assert.match(missingIntegration.stderr, /no passing tests of type integration/);

    recordRunTest(s, id, 'passing', 'api.test', { type: 'integration' });
    const done = s.json(['task', 'done', id]);
    assert.equal(done.task.status, 'done');
    const shown = s.json(['task', 'show', id]);
    assert.ok(shown.tdd.tests.some((entry) => entry.name === 'api.test' && entry.type === 'integration'));
  } finally {
    s.cleanup();
  }
});

test('quality_level 3 requires coverage 90, mutation 80 and contract tests', () => {
  const s = sandbox();
  try {
    s.init();
    const qualityFile = path.join(s.project, '.ai', 'quality.yml');
    fs.writeFileSync(qualityFile, fs.readFileSync(qualityFile, 'utf8').replace('quality_level: 1', 'quality_level: 3'));
    const id = startCodeTask(s, 'Level 3 task');
    recordRunTest(s, id, 'passing', 'feature.test');
    recordRunTest(s, id, 'passing', 'api.test', { type: 'integration' });
    s.json(['test', 'coverage', '--task', id, '--percent', '89']);
    s.json(['test', 'mutation', '--task', id, '--score', '79']);
    recordChecks(s, id);
    writeReport(s, id);
    s.json(['task', 'verify', '--task', id]);
    const blocked = s.run(['task', 'done', id]);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /coverage 89% is below minimum 90%/);
    assert.match(blocked.stderr, /mutation_score 79 is below minimum 80/);
    assert.match(blocked.stderr, /no passing tests of type contract/);

    s.json(['test', 'coverage', '--task', id, '--percent', '90']);
    s.json(['test', 'mutation', '--task', id, '--score', '80']);
    recordRunTest(s, id, 'passing', 'contract.test', { type: 'contract' });
    const done = s.json(['task', 'done', id]);
    assert.equal(done.task.status, 'done');
  } finally {
    s.cleanup();
  }
});

test('failed static check blocks done and check status is exposed in tdd status', () => {
  const s = sandbox();
  try {
    s.init();
    const id = startCodeTask(s, 'Checks gated task');
    recordRunTest(s, id, 'passing', 'feature.test');
    s.json(['test', 'coverage', '--task', id, '--percent', '85']);
    s.json(['test', 'mutation', '--task', id, '--score', '70']);
    recordChecks(s, id);
    s.json(['task', 'run', '--task', id, '--name', 'lint', '--kind', 'check', '--expect', 'pass', '--actor', 'agent-impl',
      '--command', "node -e \"console.error('3 errors'); process.exit(1)\""]);
    writeReport(s, id);
    s.json(['task', 'verify', '--task', id]);
    const blocked = s.run(['task', 'done', id]);
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /check lint failed/);
    const status = s.json(['check', 'status', '--task', id]);
    assert.equal(status.checks_passed, false);
    assert.ok(status.checks.some((entry) => entry.name === 'lint' && entry.status === 'failed'));

    s.json(['task', 'run', '--task', id, '--name', 'lint', '--kind', 'check', '--expect', 'pass', '--actor', 'agent-impl',
      '--command', "node -e \"process.exit(0)\""]);
    const done = s.json(['task', 'done', id]);
    assert.equal(done.task.status, 'done');
  } finally {
    s.cleanup();
  }
});

test('repair_limit from quality.yml controls escalation threshold', () => {
  const s = sandbox();
  try {
    s.init();
    const qualityFile = path.join(s.project, '.ai', 'quality.yml');
    fs.writeFileSync(qualityFile, fs.readFileSync(qualityFile, 'utf8').replace('repair_limit: 3', 'repair_limit: 2'));
    const started = s.json(['task', 'start', 'Repair config task', '--tag', 'docs']);
    const id = started.task.id;
    const first = s.run(['test', 'repair', '--task', id, '--error', 'first failure']);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /Repair attempt 1\/2/);
    const second = s.run(['test', 'repair', '--task', id, '--error', 'second failure']);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, new RegExp(`Repair limit reached for task ${id}\\. Escalating to human\\.`));
    assert.equal(s.json(['task', 'show', id]).status, 'blocked');
  } finally {
    s.cleanup();
  }
});

test('quality upgrade appends new gate sections and merges missing default quality_gates', () => {
  const s = sandbox();
  try {
    s.init();
    const qualityFile = path.join(s.project, '.ai', 'quality.yml');
    fs.writeFileSync(qualityFile, [
      'quality_level: 1',
      'max: 10',
      'pass: 5',
      'tdd:',
      '  required: true',
      '  applies_to: [code]',
      '  failing_test_exists: true',
      '  tests_pass: true',
      '  mutation_score_min: 60',
      'test:',
      '  coverage: 80',
      'dor:',
      '  applies_to: [code]',
      '  required: [acceptance_criteria, test_plan, dependencies, constraints]',
      'dod:',
      '  applies_to: [code]',
      '  require_tests: true',
      '  coverage_min: 80',
      '  require_report: true',
      '  require_verifier: true',
      'quality_gates:',
      '  - failing_test_exists',
      '  - tests_pass',
      '  - coverage',
      '  - report_filled',
      '  - verifier',
      '  - tdd_cycle',
      'human_review_required_for:',
      '  - security',
      '',
    ].join('\n'));
    const upgraded = s.json(['project', 'quality', '--upgrade']);
    assert.equal(upgraded.action, 'updated');
    assert.ok(upgraded.added.includes('checks'));
    assert.ok(upgraded.added.includes('security_checks_required_for'));
    assert.ok(upgraded.gatesAdded.includes('mutation_score'));
    assert.ok(upgraded.gatesAdded.includes('checks_passed'));
    assert.ok(upgraded.gatesAdded.includes('test_types'));
    const content = fs.readFileSync(qualityFile, 'utf8');
    assert.match(content, /^checks:/m);
    assert.match(content, /  - mutation_score/);
    assert.match(content, /  - checks_passed/);
    const again = s.json(['project', 'quality', '--upgrade']);
    assert.equal(again.action, 'kept');
  } finally {
    s.cleanup();
  }
});
