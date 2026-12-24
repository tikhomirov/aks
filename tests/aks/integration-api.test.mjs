import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createKnowledgeStore } from '../../src/aks/api.mjs';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { maintain } from '../../src/aks/maintain.mjs';
import { spawnSync } from 'node:child_process';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-api-'));
  const store = createKnowledgeStore({ home });
  t.after(() => { store.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const a = store.bindProject({ serverId: 'server', externalProjectId: 'a', name: 'Alpha' });
  const b = store.bindProject({ serverId: 'server', externalProjectId: 'b', name: 'Beta' });
  return { home, store, a, b, context: { projectId: a.id, agentId: 'agent-a', taskId: 'task-a' } };
}

test('binding is stable across worktrees and server namespaces, never guessed from remote', (t) => {
  const { store, a } = fixture(t);
  const again = store.bindProject({ serverId: 'server', externalProjectId: 'a', name: 'Renamed' });
  assert.equal(again.id, a.id);
  const otherServer = store.bindProject({ serverId: 'another', externalProjectId: 'a', name: 'Alpha' });
  assert.notEqual(otherServer.id, a.id);
  assert.equal(store.resolveProject({ serverId: 'server', externalProjectId: 'missing' }), null);
});

test('project context is mandatory and unknown projects never fall back to global', (t) => {
  const { store } = fixture(t);
  assert.throws(() => store.remember({}, { text: 'Do not silently promote this fact' }), /project/i);
  assert.throws(() => store.remember({ projectId: 'missing' }, { text: 'Unknown project' }), /project/i);
  const result = store.remember({}, { scope: 'global', text: 'Explicit global preference' });
  assert.equal(result.memory.scope, 'global');
});

test('project retrieval and direct record reads enforce the same isolation', (t) => {
  const { store, context, b } = fixture(t);
  const saved = store.remember(context, { text: 'Alpha secretless convention', key: 'convention' });
  const foreign = { ...context, projectId: b.id };
  assert.equal(store.recall(foreign, { query: 'Alpha' }).items.length, 0);
  assert.equal(store.get(foreign, saved.memory.id), null);
  assert.equal(store.get(context, saved.memory.id).body, saved.memory.body);
  assert.throws(() => store.recall(foreign, { project: 'all' }), /unsupported/i);
});

test('task and agent scopes do not collide on identical keys or leak between contexts', (t) => {
  const { store, context } = fixture(t);
  for (const scope of ['task', 'agent']) {
    const field = `${scope}Id`;
    const one = store.remember(context, { scope, key: 'state', text: `${scope} first context` });
    const second = { ...context, [field]: 'second' };
    const two = store.remember(second, { scope, key: 'state', text: `${scope} second context` });
    assert.equal(two.action, 'created');
    assert.notEqual(one.memory.id, two.memory.id);
    assert.deepEqual(store.recall(context, { scope }).items.map((m) => m.id), [one.memory.id]);
    assert.equal(store.get(second, one.memory.id), null);
    assert.throws(() => store.remember({ ...context, [field]: null }, { scope, text: 'No identity' }), /identity/i);
  }
});

test('maintenance does not deduplicate separate tasks or agents', (t) => {
  const { home, store, context } = fixture(t);
  for (const taskId of ['first', 'second']) {
    store.remember({ ...context, taskId }, { scope: 'task', key: 'same', text: taskId });
  }
  const db = openMemory({ p: paths({ home }) });
  try {
    assert.equal(maintain(db, db, { dryRun: true }).deduped, 0);
  } finally { db.close(); }
});

test('retries are atomic, persist after reopening, and reject reused keys with changed payload', (t) => {
  const { home, store, context } = fixture(t);
  const input = { text: 'Idempotent decision', key: 'decision', operationId: 'op-1' };
  const first = store.remember(context, input);
  const reopened = createKnowledgeStore({ home });
  try {
    assert.deepEqual(reopened.remember(context, input), first);
    assert.equal(reopened.get(context, first.memory.id).evidence_count, 1);
    assert.throws(() => reopened.remember(context, { ...input, text: 'Changed' }), /operation/i);
  } finally { reopened.close(); }
});

test('replacement refuses stale revisions across independent connections', (t) => {
  const { home, store, context } = fixture(t);
  const first = store.remember(context, { key: 'rule', text: 'First revision' });
  const other = createKnowledgeStore({ home });
  try {
    store.remember(context, { key: 'rule', text: 'Second revision', replace: true, expectedRevision: 1 });
    assert.throws(() => other.remember(context, {
      key: 'rule', text: 'Lost update', replace: true, expectedRevision: 1,
    }), /revision/i);
    assert.equal(other.get(context, first.memory.id).body, 'Second revision');
    assert.throws(() => other.remember(context, { key: 'rule', text: 'No guard', replace: true }), /revision/i);
  } finally { other.close(); }
});

test('explicit binding can adopt an existing AKS project without changing its identity', (t) => {
  const { store, a } = fixture(t);
  const alias = store.bindProject({
    serverId: 'server', externalProjectId: 'new-checkout', aksProjectId: a.id, name: 'Alpha',
  });
  assert.equal(alias.id, a.id);
  assert.throws(() => store.bindProject({
    serverId: 'server', externalProjectId: 'a', aksProjectId: 'missing', name: 'Wrong',
  }), /project|binding/i);
});

test('read-only database opening never initializes or migrates schema', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-readonly-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const p = paths({ home });
  fs.mkdirSync(p.dataDir, { recursive: true });
  const raw = new DatabaseSync(p.memoryDb);
  raw.exec('CREATE TABLE marker(value TEXT)');
  raw.close();
  const db = openMemory({ p, readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='memories'").get().n, 0);
    assert.throws(() => db.exec("INSERT INTO marker VALUES ('no')"), /readonly|read-only/i);
  } finally { db.close(); }
});

test('archiving uses version guards and is invisible to subsequent recall', (t) => {
  const { store, context, b } = fixture(t);
  const saved = store.remember(context, { text: 'Obsolete convention' }).memory;
  assert.throws(() => store.forget({ projectId: b.id }, { id: saved.id, expectedRevision: 1 }), /not found/i);
  assert.throws(() => store.forget(context, { id: saved.id, expectedRevision: 9 }), /revision/i);
  store.forget(context, { id: saved.id, expectedRevision: 1 });
  assert.equal(store.recall(context, { query: 'Obsolete' }).items.length, 0);
  assert.equal(store.get(context, saved.id).revision, 2);
});

test('CLI supports task identities and guarded idempotent writes', (t) => {
  const { home, a } = fixture(t);
  const run = (args) => spawnSync(process.execPath, ['bin/aks', ...args, '--json'], {
    env: { ...process.env, AKS_HOME: home }, encoding: 'utf8',
  });
  const args = ['remember', 'Task identity from CLI', '--scope', 'task', '--task-id', 'task-1',
    '--project', a.id, '--key', 'cli-state', '--operation-id', 'cli-op'];
  assert.equal(run(args).status, 0);
  const again = JSON.parse(run(args).stdout);
  assert.equal(again.memory.task_id, 'task-1');
  assert.equal(again.memory.evidence_count, 1);
  const other = run(['recall', '--scope', 'task', '--project', a.id, '--task-id', 'task-2']);
  assert.deepEqual(JSON.parse(other.stdout).items, []);
});

test('bounded public retrieval rejects non-finite limits and unknown scopes', (t) => {
  const { store, context } = fixture(t);
  assert.throws(() => store.recall(context, { limit: NaN }), /limit/i);
  assert.throws(() => store.recall(context, { maxTokens: NaN }), /maxTokens/i);
  assert.doesNotThrow(() => store.recall(context, { maxTokens: 0 }));
  assert.doesNotThrow(() => store.recall(context, { maxTokens: -1 }));
  assert.throws(() => store.remember(context, { scope: 'everything', text: 'Wrong' }), /scope/i);
});

test('public memory roundtrip preserves redaction and full-record versions', (t) => {
  const { store, context } = fixture(t);
  const saved = store.remember(context, {
    key: 'secret', text: 'Use sk-1234567890abcdefghijklmnopqrstuv',
  });
  assert.doesNotMatch(saved.memory.body, /sk-1234567890/);
  store.remember(context, { key: 'secret', text: 'Use environment credentials', replace: true, expectedRevision: 1 });
  assert.equal(store.get(context, saved.memory.id).versions.length, 1);
});

test('public API exposes TDD status, blocks done without green tests and deduplicates task operations', (t) => {
  const { home, store, context } = fixture(t);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-api-tdd-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  fs.writeFileSync(path.join(work, 'app.mjs'), 'export const value = 1;\n');
  const ts = Date.now();
  let db = openMemory({ p: paths({ home }) });
  try {
    db.prepare('UPDATE projects SET path = ? WHERE id = ?').run(work, context.projectId);
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TST-1', ?, 1, 'API TDD task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(context.projectId, ts, ts);
  } finally { db.close(); }

  let status = store.tddStatus(context, { taskId: 'TST-1' });
  assert.equal(status.failing_test_exists, false);
  assert.equal(status.tests_pass, false);
  assert.equal(status.mutation_score, null);
  assert.equal(status.repair_attempts, 0);
  assert.throws(() => store.taskDone(context, { taskId: 'TST-1', operationId: 'done-1' }), /tests_pass|failing_test_exists/);

  const first = store.taskRun(context, {
    taskId: 'TST-1', name: 'api.test', kind: 'test', expect: 'fail', reason: 'AssertionError',
    command: "node -e \"console.error('AssertionError: expected failure'); process.exit(1)\"", operationId: 'rec-1',
  });
  const retried = store.taskRun(context, {
    taskId: 'TST-1', name: 'api.test', kind: 'test', expect: 'fail', reason: 'AssertionError',
    command: "node -e \"console.error('AssertionError: expected failure'); process.exit(1)\"", operationId: 'rec-1',
  });
  assert.equal(retried.run.run_id, first.run.run_id);
  assert.equal(retried.run.valid, true);
  assert.equal(first.tdd.failing_test_exists, true);
  assert.equal(store.tddStatus(context, { taskId: 'TST-1' }).tests_pass, false);

  store.taskRun(context, {
    taskId: 'TST-1', name: 'api.test', kind: 'test', expect: 'pass',
    command: "node -e \"process.exit(0)\"", operationId: 'rec-2',
  });
  status = store.tddStatus(context, { taskId: 'TST-1' });
  assert.equal(status.failing_test_exists, true);
  assert.equal(status.tests_pass, true);
  db = openMemory({ p: paths({ home }) });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM task_tests WHERE task_id = 'TST-1'").get().c, 1, 'no duplicate test rows');
  } finally { db.close(); }

  const done = store.taskDone(context, { taskId: 'TST-1', operationId: 'done-1' });
  assert.equal(done.status, 'done');
  const again = store.taskDone(context, { taskId: 'TST-1', operationId: 'done-1' });
  assert.equal(again.status, 'done');
  db = openMemory({ p: paths({ home }) });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM task_events WHERE task_id = 'TST-1' AND action = 'status:done'").get().c, 1, 'done event must not be duplicated');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM task_operations WHERE id LIKE ?").get('%').c >= 1, true);
  } finally { db.close(); }
  assert.throws(() => store.taskDone(context, { taskId: 'TST-1', operationId: 'done-1', score: 5, report: true }), /operation/i);
});

const QUALITY_TEMPLATE = fs.readFileSync(new URL('../../src/aks/templates/project-quality.yml', import.meta.url), 'utf8');

test('canonical binding resolves normalized path and unique remote without duplicates', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-bind-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-bind-work-'));
  const store = createKnowledgeStore({ home });
  t.after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });
  const dirA = path.join(work, 'alpha');
  const dirB = path.join(work, 'beta');
  const dirC = path.join(work, 'beta-worktree');
  const dirD = path.join(work, 'delta');
  for (const dir of [dirA, dirB, dirC, dirD]) fs.mkdirSync(dir, { recursive: true });

  const first = store.bindProject({
    serverId: 's1', externalProjectId: 'e1', name: 'Alpha',
    path: dirA, remote: 'git@example.com:org/alpha.git', code: 'alp', domains: ['php', 'laravel'],
  });
  assert.equal(first.path, fs.realpathSync(dirA));
  assert.equal(first.code, 'ALP');
  assert.deepEqual(JSON.parse(first.domains), ['laravel', 'php']);

  const second = store.bindProject({
    serverId: 's2', externalProjectId: 'e2', name: 'Alpha copy',
    path: path.join(dirA, '.'), code: 'ZZZ',
  });
  assert.equal(second.id, first.id, 'same normalized path must reuse the canonical project');
  assert.equal(second.code, 'ALP', 'existing code must not be overwritten');
  assert.equal(store.resolveProjectContext({ path: dirA }).id, first.id);

  const beta = store.bindProject({
    serverId: 's1', externalProjectId: 'e3', name: 'Beta',
    path: dirB, remote: 'git@example.com:org/beta.git', code: 'BET',
  });
  const viaRemote = store.bindProject({
    serverId: 's1', externalProjectId: 'e4', name: 'Beta worktree',
    path: dirC, remote: 'git@example.com:org/beta.git',
  });
  assert.equal(viaRemote.id, beta.id, 'unique remote must resolve to the existing project');
  assert.equal(store.resolveProjectContext({ remote: 'git@example.com:org/beta.git' }).id, beta.id);

  assert.throws(() => store.bindProject({
    serverId: 's1', externalProjectId: 'e1', name: 'Alpha', aksProjectId: beta.id,
  }), /rebind/i);

  const pathless = store.bindProject({ serverId: 's1', externalProjectId: 'e5', name: 'No path' });
  assert.match(pathless.id, /^bb_/);
  assert.equal(pathless.path, null);
  const enriched = store.bindProject({
    serverId: 's1', externalProjectId: 'e5', name: 'No path', path: dirD, code: 'NPA',
  });
  assert.equal(enriched.id, pathless.id);
  assert.equal(enriched.path, fs.realpathSync(dirD));
  assert.equal(enriched.code, 'NPA');

  const canonicalName = store.resolveProjectContext({ path: dirA }).name;
  const duplicateName = store.bindProject({ serverId: 's9', externalProjectId: 'e9', name: canonicalName });
  const status = store.projectStatus({ projectId: first.id });
  assert.equal(status.path, fs.realpathSync(dirA));
  assert.equal(status.code, 'ALP');
  assert.ok(status.quality);
  assert.equal(status.counts.tasks.total, 0);
  assert.equal(status.bindings.length, 2);
  assert.ok(status.duplicates.some((item) => item.id === duplicateName.id && item.match.includes('name')));
  assert.equal(store.resolveProjectContext({ path: path.join(work, 'missing') }), null);
});

test('rebindProject dry-run plans and transfers memories and tasks without deleting source', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-rebind-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-rebind-work-'));
  const targetDir = path.join(work, 'target');
  fs.mkdirSync(targetDir, { recursive: true });
  const store = createKnowledgeStore({ home });
  t.after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });
  const old = store.bindProject({ serverId: 'srv', externalProjectId: 'old', name: 'Old', code: 'OLD' });
  const target = store.bindProject({ serverId: 'srv', externalProjectId: 'new', name: 'New', path: targetDir, code: 'NEW' });
  assert.match(old.id, /^bb_/);
  const oldContext = { projectId: old.id, agentId: 'agent-a' };
  const targetContext = { projectId: target.id, agentId: 'agent-a' };
  const saved = store.remember(oldContext, { text: 'Old project canonical fact', key: 'fact.old' });

  let db = openMemory({ p: paths({ home }) });
  try {
    const ts = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('OLD-1', ?, 1, 'Moved task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(old.id, ts, ts);
  } finally { db.close(); }

  const plan = store.rebindProject({
    serverId: 'srv', externalProjectId: 'old', aksProjectId: target.id, dryRun: true,
  });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.applied, false);
  assert.deepEqual(plan.counts, { memories: 1, tasks: 1 });
  assert.deepEqual(plan.conflicts, []);
  assert.equal(store.recall(oldContext, { query: 'Old project canonical' }).items.length, 1);
  assert.equal(store.taskGet(oldContext, { taskId: 'OLD-1' }).project_id, old.id);
  assert.equal(store.resolveProject({ serverId: 'srv', externalProjectId: 'old' }).id, old.id);

  const applied = store.rebindProject({
    serverId: 'srv', externalProjectId: 'old', aksProjectId: target.id,
  });
  assert.equal(applied.dryRun, false);
  assert.equal(applied.applied, true);
  assert.deepEqual(applied.counts, { memories: 1, tasks: 1 });
  assert.equal(store.resolveProject({ serverId: 'srv', externalProjectId: 'old' }).id, target.id);
  assert.equal(store.recall(oldContext, { query: 'Old project canonical' }).items.length, 0);
  assert.equal(store.recall(targetContext, { query: 'Old project canonical' }).items.length, 1);
  assert.equal(store.get(targetContext, saved.memory.id).body, saved.memory.body);
  const moved = store.taskGet(targetContext, { taskId: 'OLD-1' });
  assert.equal(moved.id, 'OLD-1', 'task ID must stay stable');
  assert.equal(moved.project_id, target.id);
  assert.ok(store.resolveProjectContext({ aksProjectId: old.id }), 'old project is kept, not deleted');

  db = openMemory({ p: paths({ home }) });
  try {
    assert.ok(db.prepare("SELECT COUNT(*) AS c FROM integration_events WHERE action = 'rebind'").get().c >= 1);
  } finally { db.close(); }

  const old2 = store.bindProject({ serverId: 'srv', externalProjectId: 'old2', name: 'Old2', code: 'TWO' });
  db = openMemory({ p: paths({ home }) });
  try {
    const ts = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('TWO-1', ?, 1, 'Conflicting number', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(old2.id, ts, ts);
  } finally { db.close(); }
  const conflictPlan = store.rebindProject({
    serverId: 'srv', externalProjectId: 'old2', aksProjectId: target.id, dryRun: true,
  });
  assert.equal(conflictPlan.applied, false);
  assert.equal(conflictPlan.conflicts.length, 1);
  assert.equal(conflictPlan.conflicts[0].type, 'task_number');
  assert.throws(() => store.rebindProject({
    serverId: 'srv', externalProjectId: 'old2', aksProjectId: target.id,
  }), /conflict/i);
  assert.equal(store.resolveProject({ serverId: 'srv', externalProjectId: 'old2' }).id, old2.id);
});

test('full task lifecycle over integration API with gates, operation ids and revisions', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-life-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-life-work-'));
  const projectDir = path.join(work, 'project');
  fs.mkdirSync(path.join(projectDir, '.ai'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, '.ai', 'quality.yml'), QUALITY_TEMPLATE);
  const store = createKnowledgeStore({ home });
  t.after(() => {
    store.close();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });
  const project = store.bindProject({
    serverId: 'srv', externalProjectId: 'life', name: 'Lifecycle', path: projectDir, code: 'LIF',
  });
  const context = { projectId: project.id, agentId: 'agent-life', taskId: 'external-life', source: 'test' };

  let blocked;
  try {
    store.taskStart(context, { description: 'API lifecycle task', operationId: 'start-1' });
  } catch (error) { blocked = error; }
  assert.ok(blocked, 'untagged task in a gated project must be blocked');
  assert.match(blocked.message, /LIF-\d+/);
  assert.match(blocked.message, /Missing fields: acceptance_criteria/);
  assert.match(blocked.message, /TDD violation/);
  const taskId = blocked.message.match(/LIF-\d+/)[0];

  let task = store.taskGet(context, { taskId });
  assert.equal(task.status, 'blocked');
  assert.ok(task.tags.includes('code'));
  const rev = task.revision;
  assert.throws(() => store.taskSetDor(context, {
    taskId, field: 'acceptance_criteria', value: 'Returns 200', operationId: 'dor-bad', expectedRevision: rev + 99,
  }), /Revision conflict/);
  const dor = {
    acceptance_criteria: 'Returns 200 with expected payload',
    test_plan: 'Unit test for lifecycle endpoint',
    dependencies: 'None',
    constraints: 'Do not change public API',
  };
  for (const [field, value] of Object.entries(dor)) {
    const updated = store.taskSetDor(context, { taskId, field, value, operationId: `dor-${field}` });
    assert.equal(updated.dor[field], value);
  }
  const dorReplay = store.taskSetDor(context, {
    taskId, field: 'acceptance_criteria', value: dor.acceptance_criteria, operationId: 'dor-acceptance_criteria',
  });
  assert.equal(dorReplay.dor.acceptance_criteria, dor.acceptance_criteria);
  assert.throws(() => store.taskSetDor(context, {
    taskId, field: 'acceptance_criteria', value: 'Different', operationId: 'dor-acceptance_criteria',
  }), /Operation ID/);

  const red = store.taskRun(context, {
    taskId, name: 'life.test', kind: 'test', expect: 'fail', reason: 'AssertionError',
    command: "node -e \"console.error('AssertionError: expected failure'); process.exit(1)\"", operationId: 'red-1',
  });
  assert.equal(red.tdd.failing_test_exists, true);
  assert.equal(red.tdd.tests_pass, false);
  assert.equal(red.run.valid, true);
  const redReplay = store.taskRun(context, {
    taskId, name: 'life.test', kind: 'test', expect: 'fail', reason: 'AssertionError',
    command: "node -e \"console.error('AssertionError: expected failure'); process.exit(1)\"", operationId: 'red-1',
  });
  assert.equal(redReplay.run.run_id, red.run.run_id);

  const started = store.taskStart(context, { description: 'API lifecycle task', operationId: 'start-1' });
  assert.equal(started.id, taskId, 'blocked start is not stored as a completed operation');
  assert.equal(started.status, 'in_progress');
  const alreadyStarted = store.taskStart(context, { taskId, operationId: 'start-2' });
  assert.equal(alreadyStarted.status, 'in_progress');

  store.taskRun(context, {
    taskId, name: 'life.test', kind: 'test', expect: 'pass',
    command: "node -e \"process.exit(0)\"", operationId: 'green-1',
  });
  store.taskCoverage(context, { taskId, percent: 90, operationId: 'cov-1' });
  store.taskMutation(context, { taskId, score: 70, operationId: 'mut-1' });
  for (const check of ['lint', 'typecheck', 'build']) {
    const recorded = store.taskRun(context, {
      taskId, name: check, kind: 'check', expect: 'pass',
      command: "node -e \"process.exit(0)\"", operationId: `check-${check}`,
    });
    assert.equal(recorded.run.valid, true);
  }
  const dry = store.taskReport(context, { taskId, dryRun: true, operationId: 'report-dry' });
  assert.equal(dry.dryRun, true);
  assert.equal(fs.existsSync(path.join(projectDir, '.ai', 'reports', `${taskId}.md`)), false);
  assert.equal(fs.existsSync(path.join(projectDir, 'Reports', `${taskId}.md`)), false);
  const report = store.taskReport(context, { taskId, operationId: 'report-1' });
  assert.equal(report.action, 'created');
  const reportReplay = store.taskReport(context, { taskId, operationId: 'report-1' });
  assert.deepEqual(reportReplay, report);
  fs.writeFileSync(report.file, `# ${taskId}. API lifecycle\n\nRED: life.test failed before implementation.\nGREEN: life.test passed after implementation.\n`);

  const verifierContext = { ...context, agentId: 'agent-verifier' };
  assert.throws(() => store.taskVerify(verifierContext, { taskId, role: 'human', note: 'not allowed' }), /human|verifier/i);
  assert.throws(() => store.taskVerify(verifierContext, { taskId, note: 'unassigned check' }), /no assignee|assigned implementer/i);
  store.taskAssign(context, { taskId, role: 'implementer', assignee: 'agent-implementer' });
  assert.throws(() => store.taskVerify(context, { taskId, note: 'self check' }), /self|different agent/i);
  const verified = store.taskVerify(verifierContext, { taskId, note: 'independent checks passed', operationId: 'verify-1' });
  assert.equal(verified.verification.role, 'verifier');
  const afterVerify = store.taskGet(context, { taskId });
  assert.equal(afterVerify.tdd.verifier.actor, 'agent-verifier');

  const revBeforeDone = afterVerify.revision;
  assert.throws(() => store.taskDone(context, {
    taskId, score: 8, report: true, expectedRevision: revBeforeDone + 5, operationId: 'done-bad-rev',
  }), /Revision conflict/);
  const done = store.taskDone(context, {
    taskId, score: 8, report: true, expectedRevision: revBeforeDone, operationId: 'done-1',
  });
  assert.equal(done.status, 'done');
  assert.equal(done.score, 8);
  const doneAgain = store.taskDone(context, {
    taskId, score: 8, report: true, expectedRevision: revBeforeDone, operationId: 'done-1',
  });
  assert.equal(doneAgain.status, 'done');
  assert.throws(() => store.taskDone(context, { taskId, score: 5, report: true, operationId: 'done-1' }), /Operation ID/);
  assert.equal(store.taskList(context, { status: 'done' }).length, 1);
  assert.equal(store.taskList(context, { status: 'in_progress' }).length, 0);

  const stats = store.retro(context);
  assert.equal(stats.gatedTasks, 1);
  assert.equal(stats.ungatedTasks, 0);
  assert.equal(stats.warning, null);
  assert.equal(stats.average_score, 8);
  const status = store.projectStatus(context);
  assert.equal(status.code, 'LIF');
  assert.equal(status.path, fs.realpathSync(projectDir));
  assert.equal(status.quality.exists, true);
  assert.equal(status.counts.tasks.total, 1);
  assert.equal(status.bindings.length, 1);
  assert.deepEqual(status.duplicates, []);

  const current = store.taskGet(context, { taskId });
  assert.throws(() => store.taskReopen(context, {
    taskId, note: 'again', operationId: 'reopen-1', expectedRevision: current.revision + 1,
  }), /Revision conflict/);
  const reopened = store.taskReopen(context, {
    taskId, note: 'again', operationId: 'reopen-1', expectedRevision: current.revision,
  });
  assert.equal(reopened.status, 'in_progress');
  assert.equal(reopened.score, null);
  const reopenedReplay = store.taskReopen(context, {
    taskId, note: 'again', operationId: 'reopen-1', expectedRevision: current.revision,
  });
  assert.equal(reopenedReplay.status, 'in_progress');
});

test('pathless API project returns clear errors instead of TypeError', (t) => {
  const { store, home } = (() => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-pathless-'));
    const store = createKnowledgeStore({ home });
    t.after(() => { store.close(); fs.rmSync(home, { recursive: true, force: true }); });
    return { store, home };
  })();
  const project = store.bindProject({ serverId: 'srv', externalProjectId: 'nop', name: 'No path', code: 'NOP' });
  assert.equal(project.path, null);
  assert.match(project.id, /^bb_/);
  const context = { projectId: project.id, agentId: 'agent-nop' };
  const pathless = /AKS project \S+ has no path\. Bind BB project source path or run aks project init --code NOP/;
  assert.throws(() => store.taskStart(context, { description: 'No path task' }), (error) => {
    assert.ok(error instanceof Error);
    assert.doesNotMatch(error.message, /TypeError/);
    assert.match(error.message, pathless);
    return true;
  });
  let db = openMemory({ p: paths({ home }) });
  try {
    const ts = Date.now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at, revision)
      VALUES('NOP-1', ?, 1, 'Pathless task', 'in_progress', '["code"]', 1, '{}', ?, ?, 1)`)
      .run(project.id, ts, ts);
  } finally { db.close(); }
  const operations = [
    () => store.taskRecordTest(context, { taskId: 'NOP-1', name: 'x.test', status: 'failing' }),
    () => store.taskSetDor(context, { taskId: 'NOP-1', field: 'acceptance_criteria', value: 'X' }),
    () => store.taskVerify(context, { taskId: 'NOP-1', note: 'checked' }),
    () => store.taskReport(context, { taskId: 'NOP-1' }),
    () => store.taskRepair(context, { taskId: 'NOP-1', error: 'fail' }),
    () => store.taskCoverage(context, { taskId: 'NOP-1', percent: 80 }),
    () => store.taskMutation(context, { taskId: 'NOP-1', score: 70 }),
    () => store.taskDone(context, { taskId: 'NOP-1', score: 8, report: true }),
    () => store.taskDone(context, { taskId: 'NOP-1' }),
  ];
  for (const operation of operations) {
    assert.throws(operation, (error) => {
      assert.equal(error instanceof TypeError, false, `must not be TypeError: ${error.message}`);
      assert.match(error.message, pathless);
      return true;
    });
  }
  db = openMemory({ p: paths({ home }) });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE id = 'NOP-1'").get().c, 1);
  } finally { db.close(); }
});

test('workspace path is only a file root: reports go to the thread environment, identity stays bound', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-workspace-'));
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-checkout-'));
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-worktree-'));
  const store = createKnowledgeStore({ home });
  t.after(() => {
    store.close();
    for (const dir of [home, checkout, workspace]) fs.rmSync(dir, { recursive: true, force: true });
  });
  const project = store.bindProject({
    serverId: 'srv', externalProjectId: 'ws', name: 'Workspace', path: checkout, code: 'WSP',
  });
  assert.equal(project.path, checkout);

  const context = { projectId: project.id, agentId: 'agent-ws', workspacePath: workspace };
  const task = store.taskStart(context, { description: 'Workspace task', tags: ['docs'] });
  store.taskReport(context, { taskId: task.id });

  assert.ok(fs.existsSync(path.join(workspace, '.ai', 'reports', `${task.id}.md`)));
  assert.equal(fs.existsSync(path.join(checkout, '.ai', 'reports', `${task.id}.md`)), false);
  assert.equal(fs.existsSync(path.join(checkout, 'Reports', `${task.id}.md`)), false);
  const identity = store.resolveProject({ serverId: 'srv', externalProjectId: 'ws' });
  assert.equal(identity.id, project.id);
  assert.equal(identity.path, checkout);
});
