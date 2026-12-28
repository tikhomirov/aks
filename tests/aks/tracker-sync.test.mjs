import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { addTrackerAccount, bindTrackerProject } from '../../src/aks/integrations/tracker.mjs';
import { enqueueTrackerEvent } from '../../src/aks/integrations/outbox.mjs';
import { claimOps, processOp, syncProject } from '../../src/aks/integrations/sync.mjs';
import { JOBS, unitFiles } from '../../src/aks/timers.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const T0 = 1_700_000_000_000;
const TOKEN = 'pat-token-value-abcdef';
const BASE = 'https://jira.example.com';

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function jiraIssue({ id = '10001', key = 'EXT-7' } = {}) {
  return {
    id,
    key,
    fields: {
      summary: 'sync task',
      description: 'AKS: TRK-1',
      status: { id: '3', name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: ['aks', 'aks-TRK-1'],
      updated: '2026-01-01T00:00:00.000+0000',
    },
  };
}

function searchResult(issues = []) {
  return { issues, total: issues.length, startAt: 0, maxResults: 50 };
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const textUrl = String(url);
    const parsed = new URL(textUrl);
    const method = String(init.method ?? 'GET').toUpperCase();
    const entry = {
      url: textUrl,
      path: parsed.pathname,
      query: parsed.searchParams,
      method,
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(entry);
    return handler(entry, init);
  };
  fn.calls = calls;
  return fn;
}

function syncSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-sync-'));
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  const dbFile = p.memoryDb;
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Sync Demo', 'TRK', T0, T0);
  db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run('TRK-1', 'p_test', 1, 'sync task', 'in_progress', '[]', T0, T0);
  addTrackerAccount(db, {
    id: 'jira-main',
    provider: 'jira',
    baseUrl: BASE,
    authKind: 'pat',
    secretRef: 'JIRA_PAT',
  });
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get('p_test');
  const bound = bindTrackerProject(db, {
    trackerId: 'jira-main',
    project,
    externalProjectKey: 'EXT',
    direction: 'push',
  });
  const binding = db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(bound.binding.id);
  const env = { ...process.env, JIRA_PAT: TOKEN };
  const deps = { p, env };
  return {
    root,
    aksHome,
    projectDir,
    p,
    db,
    dbFile,
    project,
    binding,
    env,
    deps,
    cleanup() {
      try { db.close(); } catch { /* closed by test */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function outboxRow(db, id = 1) {
  return db.prepare('SELECT * FROM tracker_outbox WHERE id = ?').get(id);
}

function enqueueCreate(s, { now = T0, availableAt = now } = {}) {
  const task = s.db.prepare("SELECT * FROM tasks WHERE id = 'TRK-1'").get();
  const inserted = enqueueTrackerEvent(s.db, task, 'created', { to: 'in_progress', now, availableAt });
  assert.equal(inserted.length, 1, 'create_issue must be enqueued');
  return inserted[0];
}

function insertOp(s, {
  operation,
  dedupeKey,
  payload = {},
  taskId = 'TRK-1',
  linkId = null,
  status = 'pending',
  attempts = 0,
  availableAt = T0,
  lockedAt = null,
} = {}) {
  const info = s.db.prepare(`INSERT INTO tracker_outbox(
      tracker_project_id, task_id, link_id, operation, dedupe_key, payload,
      status, attempts, available_at, locked_at, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    s.binding.id,
    taskId,
    linkId,
    operation,
    dedupeKey ?? `${operation}:${taskId}`,
    JSON.stringify(payload),
    status,
    attempts,
    availableAt,
    lockedAt,
    availableAt,
    availableAt,
  );
  return Number(info.lastInsertRowid);
}

function insertLink(s, { externalId = '10001', externalKey = 'EXT-7' } = {}) {
  const info = s.db.prepare(`INSERT INTO task_tracker_links(
      task_id, tracker_project_id, external_id, external_key, external_url,
      sync_state, last_synced_at, created_at, updated_at
    ) VALUES(?,?,?,?,?,'linked',?,?,?)`).run(
    'TRK-1',
    s.binding.id,
    externalId,
    externalKey,
    `${BASE}/browse/${externalKey}`,
    T0,
    T0,
    T0,
  );
  return Number(info.lastInsertRowid);
}

test('timeout then label search does not create a duplicate', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    let first = true;
    const fetchImpl = fakeFetch(async (call, init) => {
      if (first) {
        first = false;
        return await new Promise((resolve, reject) => {
          const keepAlive = setTimeout(() => reject(new Error('fake fetch did not observe abort')), 1000);
          init.signal.addEventListener('abort', () => {
            clearTimeout(keepAlive);
            reject(init.signal.reason);
          }, { once: true });
        });
      }
      assert.equal(call.method, 'GET');
      assert.equal(call.path, '/rest/api/2/search');
      assert.match(call.query.get('jql'), /labels = "aks-TRK-1"/);
      return json(searchResult([jiraIssue()]));
    });
    const deps = { ...s.deps, fetchImpl, timeoutMs: 20, retries: 0 };

    const firstRun = await syncProject(s.db, { project: s.project, now: T0, limit: 1, deps });
    assert.equal(firstRun.claimed, 1);
    assert.equal(firstRun.failed, 1);
    assert.equal(firstRun.done, 0);
    let row = outboxRow(s.db);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 1);
    assert.match(row.last_error, /timed out|timeout/i);
    assert.equal(fetchImpl.calls.filter((call) => call.method === 'POST').length, 1);

    const retryAt = row.available_at;
    const secondRun = await syncProject(s.db, { project: s.project, now: retryAt, limit: 1, deps });
    assert.equal(secondRun.claimed, 1);
    assert.equal(secondRun.done, 1);
    assert.equal(secondRun.failed, 0);

    row = outboxRow(s.db);
    assert.equal(row.status, 'done');
    assert.equal(row.attempts, 1);
    assert.equal(row.last_error, null);
    const posts = fetchImpl.calls.filter((call) => call.method === 'POST');
    assert.equal(posts.length, 1, 'second create must not be sent');
    assert.equal(fetchImpl.calls.filter((call) => call.path === '/rest/api/2/search').length, 1);

    const link = s.db.prepare("SELECT * FROM task_tracker_links WHERE task_id = 'TRK-1'").get();
    assert.equal(link.external_id, '10001');
    assert.equal(link.external_key, 'EXT-7');
    assert.equal(link.external_url, `${BASE}/browse/EXT-7`);
    assert.equal(link.sync_state, 'linked');
    assert.equal(link.last_synced_at, retryAt);
    const event = s.db.prepare("SELECT * FROM tracker_events WHERE action = 'create'").get();
    assert.ok(event, 'tracker_events must record create');
    assert.equal(event.task_id, 'TRK-1');
    assert.equal(s.db.prepare('SELECT last_sync_at FROM tracker_projects WHERE id = ?').get(s.binding.id).last_sync_at, retryAt);
  } finally {
    s.cleanup();
  }
});

test('500 retries with backoff', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const fetchImpl = fakeFetch(() => new Response('', { status: 500, statusText: 'Server Error' }));
    const deps = { ...s.deps, fetchImpl };

    const first = await syncProject(s.db, { project: s.project, now: T0, limit: 1, deps });
    assert.equal(first.claimed, 1);
    assert.equal(first.failed, 1);
    assert.equal(first.done, 0);
    let row = outboxRow(s.db);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 1);
    assert.ok(row.available_at > T0, 'available_at must move into the future');
    assert.ok(row.available_at <= T0 + 15 * 60_000, 'backoff must be capped');
    assert.equal(row.locked_at, null);
    assert.match(row.last_error, /500/);
    assert.equal(fetchImpl.calls.length, 1);

    const tooEarly = await syncProject(s.db, { project: s.project, now: T0 + 1, limit: 1, deps });
    assert.equal(tooEarly.claimed, 0);
    assert.equal(fetchImpl.calls.length, 1, 'retry must not run before available_at');
    row = outboxRow(s.db);
    assert.equal(row.attempts, 1);

    const dueAt = row.available_at;
    const second = await syncProject(s.db, { project: s.project, now: dueAt, limit: 1, deps });
    assert.equal(second.claimed, 1);
    assert.equal(fetchImpl.calls.length, 2);
    const after = outboxRow(s.db);
    assert.equal(after.status, 'pending');
    assert.equal(after.attempts, 2);
    assert.ok(after.available_at > dueAt, 'second backoff must be longer');
  } finally {
    s.cleanup();
  }
});

test('eight failures become dead', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const inserted = outboxRow(s.db);
    s.db.prepare('UPDATE tracker_outbox SET attempts = 7 WHERE id = ?').run(inserted.id);
    const fetchImpl = fakeFetch(() => new Response('', {
      status: 500,
      statusText: `${TOKEN} upstream failure`,
    }));
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.dead, 1);
    assert.equal(result.failed, 0);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'dead');
    assert.equal(row.attempts, 8);
    assert.equal(row.locked_at, null);
    assert.ok(row.last_error && row.last_error.length > 0);
    assert.ok(!row.last_error.includes(TOKEN), `token leaked: ${row.last_error}`);
    assert.match(row.last_error, /500/);
    const binding = s.db.prepare('SELECT last_error FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.ok(!String(binding.last_error ?? '').includes(TOKEN));
  } finally {
    s.cleanup();
  }
});

test('stale running is requeued', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s, { now: T0 - 11 * 60_000 });
    s.db.prepare(`UPDATE tracker_outbox
      SET status = 'running', locked_at = ?, available_at = ?, attempts = 0, updated_at = ?`).run(
      T0 - 11 * 60_000,
      T0 - 11 * 60_000,
      T0 - 11 * 60_000,
    );
    const fetchImpl = fakeFetch((call) => {
      if (call.method === 'GET' && call.path === '/rest/api/2/search') return json(searchResult([]));
      if (call.method === 'POST' && call.path === '/rest/api/2/issue') return json({ id: '10001', key: 'EXT-7' }, 201);
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.done, 1);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'done');
    assert.equal(row.locked_at, null);
    assert.equal(fetchImpl.calls.filter((call) => call.method === 'GET').length, 1, 'stale create must search before repeat');
    assert.equal(fetchImpl.calls.filter((call) => call.method === 'POST').length, 1);
    assert.ok(s.db.prepare("SELECT 1 FROM task_tracker_links WHERE task_id = 'TRK-1'").get());
  } finally {
    s.cleanup();
  }
});

test('offline sync performs no fetch calls', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    let fetchCalls = 0;
    const fetchImpl = async () => {
      fetchCalls += 1;
      throw new Error('network must not be called');
    };
    const env = { ...s.env };
    delete env.JIRA_PAT;
    const result = await syncProject(s.db, {
      project: s.project,
      offline: true,
      now: T0,
      deps: { p: s.p, env, fetchImpl },
    });
    assert.ok(result.claimed > 0, `expected claimed pending, got ${JSON.stringify(result)}`);
    assert.equal(result.done, 0);
    assert.equal(result.failed, 0);
    assert.equal(result.dead, 0);
    assert.equal(fetchCalls, 0);
    assert.match(result.human, /offline/i);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    assert.equal(row.locked_at, null);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM task_tracker_links').get().count, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM tracker_events').get().count, 0);
    assert.equal(s.db.prepare('SELECT last_sync_at FROM tracker_projects WHERE id = ?').get(s.binding.id).last_sync_at, null);
  } finally {
    s.cleanup();
  }
});

test('sync writes link and tracker_events on success', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const fetchImpl = fakeFetch((call) => {
      assert.equal(call.method, 'POST');
      assert.equal(call.path, '/rest/api/2/issue');
      assert.deepEqual(call.body.fields.project, { key: 'EXT' });
      assert.ok(call.body.fields.labels.includes('aks-TRK-1'));
      return json({ id: '10001', key: 'EXT-7' }, 201);
    });
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 5,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.done, 1);
    assert.equal(result.failed, 0);
    assert.equal(result.dead, 0);
    assert.equal(result.conflicts, 0);
    assert.equal(result.skippedNoBinding, 0);
    assert.match(result.human, /done 1/);

    const row = outboxRow(s.db);
    assert.equal(row.status, 'done');
    assert.equal(row.locked_at, null);
    assert.equal(row.last_error, null);
    const link = s.db.prepare("SELECT * FROM task_tracker_links WHERE task_id = 'TRK-1'").get();
    assert.ok(link);
    assert.equal(link.tracker_project_id, s.binding.id);
    assert.equal(link.external_id, '10001');
    assert.equal(link.external_key, 'EXT-7');
    assert.equal(link.external_url, `${BASE}/browse/EXT-7`);
    assert.equal(link.sync_state, 'linked');
    assert.equal(link.last_synced_at, T0);
    assert.equal(row.link_id, link.id);
    const events = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    assert.equal(events.length, 1);
    assert.equal(events[0].action, 'create');
    assert.equal(events[0].task_id, 'TRK-1');
    assert.equal(events[0].tracker_project_id, s.binding.id);
    assert.match(events[0].details, /EXT-7/);
    const binding = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.equal(binding.last_sync_at, T0);
    assert.equal(binding.last_error, null);
  } finally {
    s.cleanup();
  }
});

test('create conflict on multiple label matches', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const inserted = outboxRow(s.db);
    s.db.prepare('UPDATE tracker_outbox SET attempts = 1 WHERE id = ?').run(inserted.id);
    const fetchImpl = fakeFetch((call) => {
      assert.equal(call.method, 'GET');
      assert.equal(call.path, '/rest/api/2/search');
      return json(searchResult([
        jiraIssue({ id: '10001', key: 'EXT-7' }),
        jiraIssue({ id: '10002', key: 'EXT-8' }),
      ]));
    });
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.conflicts, 1);
    assert.equal(result.done, 0);
    assert.equal(result.failed, 0);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'failed');
    assert.match(row.last_error, /conflict/i);
    assert.match(row.last_error, /EXT-7/);
    assert.match(row.last_error, /EXT-8/);
    assert.equal(fetchImpl.calls.filter((call) => call.method === 'POST').length, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM task_tracker_links').get().count, 0);
  } finally {
    s.cleanup();
  }
});

test('create retried when label search finds nothing', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const inserted = outboxRow(s.db);
    s.db.prepare('UPDATE tracker_outbox SET attempts = 1 WHERE id = ?').run(inserted.id);
    const fetchImpl = fakeFetch((call) => {
      if (call.method === 'GET' && call.path === '/rest/api/2/search') return json(searchResult([]));
      if (call.method === 'POST' && call.path === '/rest/api/2/issue') return json({ id: '10001', key: 'EXT-7' }, 201);
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.done, 1);
    assert.equal(result.claimed, 1);
    assert.equal(fetchImpl.calls.filter((call) => call.method === 'GET').length, 1);
    assert.equal(fetchImpl.calls.filter((call) => call.method === 'POST').length, 1);
    assert.equal(outboxRow(s.db).status, 'done');
    assert.equal(s.db.prepare("SELECT external_key FROM task_tracker_links WHERE task_id = 'TRK-1'").get().external_key, 'EXT-7');
  } finally {
    s.cleanup();
  }
});

test('transition update and comment operations succeed', async () => {
  const s = syncSandbox();
  try {
    const linkId = insertLink(s);
    insertOp(s, {
      operation: 'transition',
      dedupeKey: 'transition:TRK-1:in_progress:blocked',
      linkId,
      payload: { taskId: 'TRK-1', from: 'in_progress', to: 'blocked', status: 'blocked' },
    });
    insertOp(s, {
      operation: 'update_fields',
      dedupeKey: 'update_fields:TRK-1:abc',
      linkId,
      payload: { taskId: 'TRK-1', summary: 'renamed', labels: ['aks', 'aks-TRK-1'] },
    });
    insertOp(s, {
      operation: 'comment',
      dedupeKey: 'comment:TRK-1:1',
      linkId,
      payload: { taskId: 'TRK-1', action: 'test:passing', note: 'tests passed' },
    });
    const fetchImpl = fakeFetch((call) => {
      if (call.path === '/rest/api/2/issue/EXT-7/transitions') {
        if (call.method === 'GET') {
          return json({ transitions: [{ id: '31', name: 'Blocked', to: { id: '4', name: 'Blocked' } }] });
        }
        return new Response(null, { status: 204 });
      }
      if (call.path === '/rest/api/2/issue/EXT-7/comment' && call.method === 'POST') {
        assert.match(call.body.body, /tests passed/);
        return json({ id: '501', created: '2026-01-01T00:00:00.000+0000', body: call.body.body });
      }
      if (call.path === '/rest/api/2/issue/EXT-7' && call.method === 'PUT') {
        assert.equal(call.body.fields.summary, 'renamed');
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 10,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.claimed, 3);
    assert.equal(result.done, 3);
    assert.equal(result.failed, 0);
    assert.equal(result.dead, 0);
    const rows = s.db.prepare('SELECT * FROM tracker_outbox ORDER BY id').all();
    assert.deepEqual(rows.map((row) => row.status), ['done', 'done', 'done']);
    const actions = s.db.prepare('SELECT action FROM tracker_events ORDER BY id').all().map((event) => event.action);
    assert.deepEqual(actions, ['transition', 'update', 'comment']);
    const link = s.db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(linkId);
    assert.equal(link.last_synced_at, T0);
  } finally {
    s.cleanup();
  }
});

test('later operation does not overtake an earlier operation waiting for retry', async () => {
  const s = syncSandbox();
  try {
    const linkId = insertLink(s);
    const earlyId = insertOp(s, {
      operation: 'transition',
      dedupeKey: 'transition:TRK-1:event:1',
      linkId,
      payload: { taskId: 'TRK-1', from: 'in_progress', to: 'blocked', status: 'blocked' },
      availableAt: T0 + 60_000,
    });
    const lateId = insertOp(s, {
      operation: 'transition',
      dedupeKey: 'transition:TRK-1:event:2',
      linkId,
      payload: { taskId: 'TRK-1', from: 'blocked', to: 'in_progress', status: 'in_progress' },
      availableAt: T0,
    });
    const applied = [];
    const fetchImpl = fakeFetch((call) => {
      if (call.path === '/rest/api/2/issue/EXT-7/transitions') {
        if (call.method === 'GET') {
          return json({
            transitions: [
              { id: '31', name: 'Blocked', to: { id: '4', name: 'Blocked' } },
              { id: '32', name: 'In Progress', to: { id: '3', name: 'In Progress' } },
            ],
          });
        }
        applied.push(call.body.transition.id === '31' ? 'blocked' : 'in_progress');
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const deps = { ...s.deps, fetchImpl };
    const first = await syncProject(s.db, { project: s.project, now: T0, limit: 10, deps });
    assert.equal(first.done, 0, 'later transition must wait behind the retrying earlier transition');
    assert.deepEqual(applied, []);
    assert.equal(outboxRow(s.db, lateId).status, 'pending');
    s.db.prepare('UPDATE tracker_outbox SET available_at = ? WHERE id = ?').run(T0, earlyId);
    const second = await syncProject(s.db, { project: s.project, now: T0, limit: 10, deps });
    assert.equal(second.done, 2);
    assert.deepEqual(applied, ['blocked', 'in_progress'], 'final Jira status must match AKS order');
  } finally {
    s.cleanup();
  }
});

test('temporary Jira failure on early transition does not let later transition overtake in same batch', async () => {
  const s = syncSandbox();
  try {
    const linkId = insertLink(s);
    insertOp(s, {
      operation: 'transition',
      dedupeKey: 'transition:TRK-1:event:1',
      linkId,
      payload: { taskId: 'TRK-1', from: 'in_progress', to: 'blocked', status: 'blocked' },
    });
    insertOp(s, {
      operation: 'transition',
      dedupeKey: 'transition:TRK-1:event:2',
      linkId,
      payload: { taskId: 'TRK-1', from: 'blocked', to: 'in_progress', status: 'in_progress' },
    });
    const applied = [];
    let failFirstPost = true;
    const fetchImpl = fakeFetch((call) => {
      if (call.path === '/rest/api/2/issue/EXT-7/transitions') {
        if (call.method === 'GET') {
          return json({
            transitions: [
              { id: '31', name: 'Blocked', to: { id: '4', name: 'Blocked' } },
              { id: '32', name: 'In Progress', to: { id: '3', name: 'In Progress' } },
            ],
          });
        }
        if (failFirstPost) {
          failFirstPost = false;
          return new Response('down', { status: 503 });
        }
        applied.push(call.body.transition.id === '31' ? 'blocked' : 'in_progress');
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const deps = { ...s.deps, fetchImpl, random: () => 0.5 };
    const first = await syncProject(s.db, { project: s.project, now: T0, limit: 10, deps });
    assert.equal(first.done, 0);
    assert.deepEqual(applied, [], 'later transition must not be delivered while earlier waits for retry');
    const rows = s.db.prepare('SELECT * FROM tracker_outbox ORDER BY id').all();
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[1].status, 'pending');
    assert.equal(rows[1].attempts, 0, 'later transition was not attempted out of order');
    const retryAt = rows[0].available_at;
    assert.ok(retryAt > T0);
    const second = await syncProject(s.db, { project: s.project, now: retryAt, limit: 10, deps });
    assert.equal(second.done, 2);
    assert.deepEqual(applied, ['blocked', 'in_progress'], 'final Jira status matches AKS after recovery');
  } finally {
    s.cleanup();
  }
});

test('missing link marks operation dead', async () => {
  const s = syncSandbox();
  try {
    insertOp(s, {
      operation: 'transition',
      dedupeKey: 'transition:TRK-1:in_progress:blocked',
      payload: { taskId: 'TRK-1', from: 'in_progress', to: 'blocked', status: 'blocked' },
    });
    let fetchCalls = 0;
    const env = { ...s.env };
    delete env.JIRA_PAT;
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: {
        p: s.p,
        env,
        fetchImpl: async () => {
          fetchCalls += 1;
          throw new Error('must not call network');
        },
      },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.dead, 1);
    assert.equal(fetchCalls, 0);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'dead');
    assert.match(row.last_error, /no tracker link/i);
    assert.match(row.last_error, /transition/);
  } finally {
    s.cleanup();
  }
});

test('non-retryable error fails without backoff', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const fetchImpl = fakeFetch(() => new Response('', { status: 401, statusText: 'Unauthorized' }));
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.failed, 1);
    assert.equal(result.dead, 0);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.equal(row.available_at, T0);
    assert.match(row.last_error, /401|authentication/i);
  } finally {
    s.cleanup();
  }
});

test('dry-run counts pending and changes nothing', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    let fetchCalls = 0;
    const result = await syncProject(s.db, {
      project: s.project,
      dryRun: true,
      now: T0,
      deps: {
        ...s.deps,
        fetchImpl: async () => {
          fetchCalls += 1;
          throw new Error('must not call network');
        },
      },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.done, 0);
    assert.equal(result.dryRun, true);
    assert.equal(result.offline, false);
    assert.match(result.human, /dry-run/i);
    assert.equal(fetchCalls, 0);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    assert.equal(row.locked_at, null);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM task_tracker_links').get().count, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM tracker_events').get().count, 0);
  } finally {
    s.cleanup();
  }
});

test('no bindings is a fast no-op', async () => {
  const s = syncSandbox();
  try {
    s.db.prepare('DELETE FROM tracker_projects').run();
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      deps: {
        ...s.deps,
        fetchImpl: async () => {
          throw new Error('must not call network');
        },
      },
    });
    assert.equal(result.claimed, 0);
    assert.equal(result.done, 0);
    assert.equal(result.failed, 0);
    assert.equal(result.dead, 0);
    assert.equal(result.conflicts, 0);
    assert.equal(result.skippedNoBinding, 1);
    assert.match(result.human, /no bindings/i);
  } finally {
    s.cleanup();
  }
});

test('cli tracker sync --offline reports pending without network', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-sync-cli-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'sync-cli-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.JIRA_PAT;
  const run = (args, extra = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd: project,
    env: { ...env, ...extra },
    encoding: 'utf8',
  });
  const jsonRun = (args, extra = {}) => {
    const result = run([...args, '--json'], extra);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  try {
    jsonRun(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    jsonRun(['project', 'init', '--code', 'TRK', '--skills', 'none']);
    const added = run(['tracker', 'add', '--provider', 'jira', '--name', 'jira-main', '--url', BASE, '--auth', 'pat', '--secret-env', 'JIRA_PAT']);
    assert.equal(added.status, 0, added.stderr);
    jsonRun(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'EXT', '--project', 'TRK', '--direction', 'push']);
    const started = run(['task', 'start', 'cli sync task', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);

    const result = jsonRun(['tracker', 'sync', '--offline']);
    assert.equal(result.offline, true);
    assert.ok(result.claimed > 0, JSON.stringify(result));
    assert.equal(result.done, 0);
    assert.match(result.human, /offline/i);

    const db = new DatabaseSync(path.join(aksHome, 'data/aks.db'));
    try {
      const row = db.prepare('SELECT * FROM tracker_outbox ORDER BY id LIMIT 1').get();
      assert.equal(row.status, 'pending');
      assert.equal(row.attempts, 0);
    } finally {
      db.close();
    }
    const help = run(['help', 'tracker']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /tracker/);
    assert.match(help.stdout, /sync/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('timer registers aks-tracker-sync every 15 minutes', () => {
  const job = JOBS.find((entry) => entry.name === 'aks-tracker-sync');
  assert.ok(job, 'aks-tracker-sync must be in JOBS');
  assert.match(job.command, /^tracker sync\b/);
  assert.match(job.cron, /^\*\/15 \* \* \* \*$/);
  assert.match(job.calendar, /\*:00\/15:00|\*:00,15,30,45:00/);
  const p = paths({ home: path.join(os.tmpdir(), 'aks-timer-sync-unit') });
  const files = unitFiles(p);
  const service = files.find((entry) => entry.job === 'aks-tracker-sync' && entry.file.endsWith('.service'));
  const timer = files.find((entry) => entry.job === 'aks-tracker-sync' && entry.file.endsWith('.timer'));
  assert.ok(service);
  assert.ok(timer);
  assert.match(service.content, /tracker sync --direction both --drain-jobs --limit/);
  assert.match(timer.content, /OnCalendar=/);
});

test('sync module does not import tasks.mjs', () => {
  const source = fs.readFileSync(new URL('../../src/aks/integrations/sync.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /from\s+['"][^'"]*tasks\.mjs['"]/);
  assert.doesNotMatch(source, /import\s*\(\s*['"][^'"]*tasks\.mjs['"]/);
});

test('claim transaction closes before HTTP', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    let wrote = false;
    const fetchImpl = fakeFetch(() => {
      const other = new DatabaseSync(s.dbFile);
      try {
        other.exec('PRAGMA busy_timeout = 150;');
        other.prepare("INSERT INTO meta(k, v) VALUES('lock-probe', 'ok')").run();
        wrote = true;
      } finally {
        other.close();
      }
      return json({ id: '10001', key: 'EXT-7' }, 201);
    });
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.done, 1);
    assert.equal(wrote, true, 'claim transaction must be committed before HTTP');
    assert.equal(s.db.prepare("SELECT v FROM meta WHERE k = 'lock-probe'").get().v, 'ok');
  } finally {
    s.cleanup();
  }
});

test('unknown operation fails permanently with clear error', async () => {
  const s = syncSandbox();
  try {
    insertOp(s, { operation: 'mystery', dedupeKey: 'mystery:TRK-1', payload: { taskId: 'TRK-1' } });
    let fetchCalls = 0;
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: {
        ...s.deps,
        fetchImpl: async () => {
          fetchCalls += 1;
          throw new Error('must not call network');
        },
      },
    });
    assert.equal(result.claimed, 1);
    assert.equal(result.failed, 1);
    assert.equal(fetchCalls, 0);
    const row = outboxRow(s.db);
    assert.equal(row.status, 'failed');
    assert.match(row.last_error, /unsupported|unknown/i);
    assert.match(row.last_error, /mystery/);
  } finally {
    s.cleanup();
  }
});

test('existing link skips create HTTP call', async () => {
  const s = syncSandbox();
  try {
    const linkId = insertLink(s, { externalId: '10001', externalKey: 'EXT-7' });
    insertOp(s, {
      operation: 'create_issue',
      dedupeKey: 'create:TRK-1',
      linkId,
      payload: {
        projectKey: 'EXT',
        summary: 'sync task',
        description: 'AKS: TRK-1',
        labels: ['aks', 'aks-TRK-1'],
        taskId: 'TRK-1',
        taskNumber: 1,
      },
    });
    let fetchCalls = 0;
    const result = await syncProject(s.db, {
      project: s.project,
      now: T0,
      limit: 1,
      deps: {
        ...s.deps,
        fetchImpl: async () => {
          fetchCalls += 1;
          throw new Error('must not call network');
        },
      },
    });
    assert.equal(result.done, 1);
    assert.equal(fetchCalls, 0);
    assert.equal(outboxRow(s.db).status, 'done');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM task_tracker_links').get().count, 1);
  } finally {
    s.cleanup();
  }
});

test('claimOps and processOp work directly', async () => {
  const s = syncSandbox();
  try {
    enqueueCreate(s);
    const claimed = claimOps(s.db, { limit: 5, now: T0 });
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].status, 'running');
    assert.equal(claimed[0].locked_at, T0);
    const fetchImpl = fakeFetch(() => json({ id: '10001', key: 'EXT-7' }, 201));
    const result = await processOp(s.db, claimed[0], { ...s.deps, fetchImpl, now: T0 });
    assert.equal(result.outcome, 'done');
    assert.equal(result.status, 'done');
    assert.equal(outboxRow(s.db).status, 'done');
  } finally {
    s.cleanup();
  }
});
