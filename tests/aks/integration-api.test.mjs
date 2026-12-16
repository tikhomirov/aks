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
  assert.throws(() => store.recall(context, { maxTokens: -1 }), /maxTokens/i);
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
  const ts = Date.now();
  let db = openMemory({ p: paths({ home }) });
  try {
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

  const first = store.taskRecordTest(context, { taskId: 'TST-1', name: 'api.test', status: 'failing', operationId: 'rec-1' });
  const retried = store.taskRecordTest(context, { taskId: 'TST-1', name: 'api.test', status: 'failing', operationId: 'rec-1' });
  assert.equal(retried.test.status, 'failing');
  assert.equal(first.tdd.failing_test_exists, true);
  assert.equal(store.tddStatus(context, { taskId: 'TST-1' }).tests_pass, false);

  store.taskRecordTest(context, { taskId: 'TST-1', name: 'api.test', status: 'passing', operationId: 'rec-2' });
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
