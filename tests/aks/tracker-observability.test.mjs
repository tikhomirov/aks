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
import * as tracker from '../../src/aks/integrations/tracker.mjs';
import * as sync from '../../src/aks/integrations/sync.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const T0 = 1_700_000_000_000;
const T1 = T0 + 60_000;
const TOKEN = 'pat-token-value-abcdef';
const BASE = 'https://jira.example.com';

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-obs-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'observability-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.JIRA_PAT;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd,
    env: { ...env, ...extra },
    encoding: 'utf8',
  });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'TRK', '--skills', 'none']);
  };
  const addTracker = (name = 'jira-main') => {
    const result = run([
      'tracker', 'add',
      '--provider', 'jira',
      '--name', name,
      '--url', BASE,
      '--auth', 'pat',
      '--secret-env', 'JIRA_PAT',
    ]);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const bind = ({ tracker = 'jira-main', external = 'EXT', projectCode = 'TRK', direction = 'push' } = {}) => (
    json(['tracker', 'bind', '--tracker', tracker, '--external', external, '--project', projectCode, '--direction', direction])
  );
  const dbPath = path.join(aksHome, 'data', 'aks.db');
  const openDb = () => new DatabaseSync(dbPath);
  return {
    root,
    home,
    aksHome,
    project,
    env,
    run,
    json,
    init,
    addTracker,
    bind,
    dbPath,
    openDb,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function unitDb() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-obs-unit-'));
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Observability Demo', 'TRK', T0, T0);
  db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .run('TRK-1', 'p_test', 1, 'observability task', 'in_progress', '[]', T0, T0);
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
  return {
    root,
    p,
    db,
    project,
    binding,
    env: { ...process.env, JIRA_PAT: TOKEN },
    cleanup() {
      try { db.close(); } catch { /* closed */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function insertLink(db, {
  taskId = 'TRK-1',
  trackerProjectId,
  externalId = '10001',
  externalKey = 'EXT-7',
  externalUrl = `${BASE}/browse/${externalKey}`,
  syncState = 'linked',
  lastSyncedAt = T0,
  lastError = null,
} = {}) {
  const info = db.prepare(`INSERT INTO task_tracker_links(
      task_id, tracker_project_id, external_id, external_key, external_url,
      sync_state, last_synced_at, last_error, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    taskId,
    trackerProjectId,
    externalId,
    externalKey,
    externalUrl,
    syncState,
    lastSyncedAt,
    lastError,
    T0,
    T0,
  );
  return Number(info.lastInsertRowid);
}

function insertOutbox(db, {
  trackerProjectId,
  taskId = 'TRK-1',
  operation = 'comment',
  dedupeKey,
  payload = { note: 'hello' },
  status = 'pending',
  attempts = 0,
  availableAt = T0,
  lockedAt = null,
  lastError = null,
} = {}) {
  const info = db.prepare(`INSERT INTO tracker_outbox(
      tracker_project_id, task_id, link_id, operation, dedupe_key, payload,
      status, attempts, available_at, locked_at, last_error, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    trackerProjectId,
    taskId,
    null,
    operation,
    dedupeKey,
    JSON.stringify(payload),
    status,
    attempts,
    availableAt,
    lockedAt,
    lastError,
    T0,
    T0,
  );
  return Number(info.lastInsertRowid);
}

function outboxRow(db, id) {
  return db.prepare('SELECT * FROM tracker_outbox WHERE id = ?').get(id);
}

test('tracker status joins links and outbox counts', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    const started = s.run(['task', 'start', 'status task', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);

    const db = s.openDb();
    let bindingId;
    try {
      bindingId = db.prepare('SELECT id FROM tracker_projects ORDER BY id LIMIT 1').get().id;
      db.prepare('UPDATE tracker_projects SET last_sync_at = ?, last_error = ? WHERE id = ?')
        .run(T0, 'last sync warning', bindingId);
      insertLink(db, { trackerProjectId: bindingId, externalKey: 'EXT-7' });
      insertOutbox(db, { trackerProjectId: bindingId, dedupeKey: 'comment:running', status: 'running', lockedAt: T0 });
      insertOutbox(db, { trackerProjectId: bindingId, dedupeKey: 'comment:done', status: 'done' });
      insertOutbox(db, { trackerProjectId: bindingId, dedupeKey: 'comment:failed', status: 'failed', attempts: 2, lastError: 'boom' });
      insertOutbox(db, { trackerProjectId: bindingId, dedupeKey: 'comment:dead', status: 'dead', attempts: 8, lastError: 'dead boom' });
    } finally {
      db.close();
    }

    const status = s.json(['tracker', 'status', '--project', 'TRK'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(status.scope, 'project');
    assert.equal(status.bindings.length, 1);
    const binding = status.bindings[0];
    assert.equal(binding.tracker_id, 'jira-main');
    assert.equal(binding.account, 'jira-main');
    assert.equal(binding.provider, 'jira');
    assert.equal(binding.external_project_key, 'EXT');
    assert.equal(binding.external_key, 'EXT');
    assert.equal(binding.direction, 'push');
    assert.equal(binding.last_sync_at, T0);
    assert.equal(binding.last_error, 'last sync warning');

    assert.equal(status.counts.links, 1);
    assert.deepEqual(status.counts.outbox, {
      pending: 1,
      running: 1,
      done: 1,
      failed: 1,
      dead: 1,
    });
    assert.equal(status.links.length, 1);
    assert.equal(status.links[0].external_key, 'EXT-7');
    assert.equal(status.links[0].external_url, `${BASE}/browse/EXT-7`);
    assert.equal(status.links[0].url, `${BASE}/browse/EXT-7`);
    assert.equal(status.links[0].sync_state, 'linked');
    assert.ok(status.outbox.some((row) => row.operation === 'create_issue'));
    assert.ok(!JSON.stringify(status).includes(TOKEN), 'status output must not leak tokens');

    const text = s.run(['tracker', 'status', '--project', 'TRK'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /EXT-7/);
    assert.match(text.stdout, /pending 1, running 1, done 1, failed 1, dead 1/);
    assert.ok(!text.stdout.includes(TOKEN));
  } finally {
    s.cleanup();
  }
});

test('retry moves a dead operation back to pending', () => {
  const s = unitDb();
  try {
    const id = insertOutbox(s.db, {
      trackerProjectId: s.binding.id,
      dedupeKey: 'comment:dead-retry',
      status: 'dead',
      attempts: 8,
      lastError: 'upstream failure token=secret-value-123',
    });
    const result = tracker.retryTrackerOutbox(s.db, id, { now: T1, actor: 'cli' });
    assert.equal(result.retried, true);
    assert.equal(result.previous_status, 'dead');
    assert.equal(result.status, 'pending');
    assert.equal(result.attempts, 0);
    assert.equal(result.previous_error, 'upstream failure token=[REDACTED]');
    assert.ok(!JSON.stringify(result).includes('secret-value-123'), 'previous_error must be redacted');

    const row = outboxRow(s.db, id);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    assert.equal(row.available_at, T1);
    assert.equal(row.updated_at, T1);
    assert.equal(row.locked_at, null);
    assert.equal(row.last_error, null);

    const events = s.db.prepare("SELECT * FROM tracker_events WHERE action = 'retry'").all();
    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.task_id, 'TRK-1');
    assert.equal(event.tracker_project_id, s.binding.id);
    assert.equal(event.actor, 'cli');
    assert.equal(event.created_at, T1);
    const details = JSON.parse(event.details);
    assert.equal(details.outboxId, id);
    assert.equal(details.previousStatus, 'dead');
    assert.equal(details.operation, 'comment');
    assert.equal(details.lastError, 'upstream failure token=[REDACTED]');
    assert.ok(!JSON.stringify(event).includes('secret-value-123'), 'retry event must be redacted');
  } finally {
    s.cleanup();
  }
});

test('task show includes external key and url', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    const started = s.run(['task', 'start', 'linked task', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);

    const db = s.openDb();
    try {
      const bindingId = db.prepare('SELECT id FROM tracker_projects ORDER BY id LIMIT 1').get().id;
      insertLink(db, { trackerProjectId: bindingId, externalKey: 'EXT-7' });
    } finally {
      db.close();
    }

    const text = s.run(['task', 'show', 'TRK-1']);
    assert.equal(text.status, 0, text.stderr);
    const lines = text.stdout.split('\n');
    assert.match(lines[0], /^TRK-1\s+in progress\s+linked task/);
    const trackerLine = lines.find((line) => line.startsWith('Tracker:'));
    assert.ok(trackerLine, `expected a Tracker line in:\n${text.stdout}`);
    assert.match(trackerLine, new RegExp(`^Tracker: EXT-7 ${BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/browse/EXT-7`));

    const shown = s.json(['task', 'show', 'TRK-1']);
    assert.equal(shown.id, 'TRK-1');
    assert.equal(shown.status, 'in_progress');
    assert.ok(Array.isArray(shown.tracker_links), 'tracker_links must be an array');
    assert.equal(shown.tracker_links.length, 1);
    assert.equal(shown.tracker_links[0].external_key, 'EXT-7');
    assert.equal(shown.tracker_links[0].external_url, `${BASE}/browse/EXT-7`);
    assert.equal(shown.tracker_links[0].url, `${BASE}/browse/EXT-7`);
    assert.equal(shown.tracker_links[0].sync_state, 'linked');
    assert.ok(Array.isArray(shown.tags));
    assert.ok(shown.dor && typeof shown.dor === 'object');
    assert.ok(shown.tdd && typeof shown.tdd === 'object');
    assert.ok(Array.isArray(shown.events));

    const plain = s.run(['task', 'start', 'plain task', '--tag', 'docs']);
    assert.equal(plain.status, 0, plain.stderr);
    const plainShown = s.json(['task', 'show', 'TRK-2']);
    assert.deepEqual(plainShown.tracker_links, []);
    const plainText = s.run(['task', 'show', 'TRK-2']);
    assert.equal(plainText.status, 0, plainText.stderr);
    assert.doesNotMatch(plainText.stdout, /^Tracker:/m);
  } finally {
    s.cleanup();
  }
});

test('backoff honours Retry-After', async () => {
  const s = unitDb();
  try {
    insertLink(s.db, { trackerProjectId: s.binding.id, externalKey: 'EXT-7' });
    // Two different tasks: per-task ordering must not serialize unrelated
    // operations behind each other's retries.
    s.db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
      VALUES('TRK-2','p_test',2,'second task','in_progress','[]',?,?)`).run(T0, T0);
    insertLink(s.db, { taskId: 'TRK-2', trackerProjectId: s.binding.id, externalId: '10002', externalKey: 'EXT-9' });
    const first = insertOutbox(s.db, {
      trackerProjectId: s.binding.id,
      taskId: 'TRK-1',
      dedupeKey: 'comment:retry-after-seconds',
      payload: { note: 'first' },
    });
    const second = insertOutbox(s.db, {
      trackerProjectId: s.binding.id,
      taskId: 'TRK-2',
      dedupeKey: 'comment:retry-after-date',
      payload: { note: 'second' },
    });
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('slow down', { status: 429, headers: { 'retry-after': '2' } });
      }
      return new Response('maintenance', {
        status: 503,
        headers: { 'retry-after': new Date(T0 + 5000).toUTCString() },
      });
    };
    const result = await sync.syncProject(s.db, {
      project: s.project,
      limit: 2,
      now: T0,
      deps: { p: s.p, env: s.env, fetchImpl, random: () => 0.5 },
    });
    assert.equal(calls, 2);
    assert.equal(result.claimed, 2);
    assert.equal(result.failed, 2);
    assert.equal(result.done, 0);

    const firstRow = outboxRow(s.db, first);
    assert.equal(firstRow.status, 'pending');
    assert.equal(firstRow.attempts, 1);
    assert.equal(firstRow.available_at, T0 + 2000, 'Retry-After seconds must be honoured exactly');

    const secondRow = outboxRow(s.db, second);
    assert.equal(secondRow.status, 'pending');
    assert.equal(secondRow.attempts, 1);
    assert.equal(secondRow.available_at, T0 + 5000, 'Retry-After HTTP-date must be honoured exactly');
  } finally {
    s.cleanup();
  }
});

test('backoff jitter stays within bounds', () => {
  assert.equal(typeof sync.backoffMs, 'function');
  const exponential = sync.BASE_BACKOFF_MS * 2 ** 1;
  const low = sync.backoffMs(1, () => 0);
  const mid = sync.backoffMs(1, () => 0.5);
  const high = sync.backoffMs(1, () => 1);
  assert.equal(mid, exponential, 'mid jitter must equal the pure exponential delay');
  assert.ok(low >= Math.round(exponential * 0.5) && low <= exponential, `low out of bounds: ${low}`);
  assert.ok(high >= exponential && high <= Math.round(exponential * 1.5), `high out of bounds: ${high}`);
  assert.ok(low < high, 'jitter must vary delay');
  assert.equal(sync.backoffMs(1, () => 0.5), mid, 'jitter must be deterministic for injected random');

  const capped = [0, 0.5, 1].map((value) => sync.backoffMs(20, () => value));
  for (const delay of capped) {
    assert.ok(delay > 0, `delay must be positive: ${delay}`);
    assert.ok(delay <= sync.MAX_BACKOFF_MS, `backoff must be capped at ${sync.MAX_BACKOFF_MS}: ${delay}`);
  }
  assert.equal(sync.backoffMs(0, () => 0.5), sync.BASE_BACKOFF_MS);
  assert.ok(sync.backoffMs(2, () => 0.5) > sync.backoffMs(1, () => 0.5));
});

test('tracker status by task shows links and outbox operations', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    const started = s.run(['task', 'start', 'task scope', '--tag', 'docs']);
    assert.equal(started.status, 0, started.stderr);

    const db = s.openDb();
    try {
      const bindingId = db.prepare('SELECT id FROM tracker_projects ORDER BY id LIMIT 1').get().id;
      insertLink(db, {
        trackerProjectId: bindingId,
        externalKey: 'EXT-9',
        syncState: 'diverged',
        lastError: 'remote changed',
      });
      insertOutbox(db, {
        trackerProjectId: bindingId,
        dedupeKey: 'comment:failed-task-scope',
        status: 'failed',
        attempts: 3,
        lastError: 'comment boom',
      });
    } finally {
      db.close();
    }

    const status = s.json(['tracker', 'status', '--task', 'TRK-1'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(status.scope, 'task');
    assert.equal(status.task.id, 'TRK-1');
    assert.equal(status.bindings.length, 1);
    assert.equal(status.bindings[0].external_project_key, 'EXT');
    assert.equal(status.counts.links, 1);
    assert.deepEqual(status.counts.outbox, {
      pending: 1,
      running: 0,
      done: 0,
      failed: 1,
      dead: 0,
    });
    assert.equal(status.links.length, 1);
    assert.equal(status.links[0].external_key, 'EXT-9');
    assert.equal(status.links[0].external_url, `${BASE}/browse/EXT-9`);
    assert.equal(status.links[0].sync_state, 'diverged');
    assert.equal(status.links[0].last_synced_at, T0);
    assert.equal(status.links[0].last_error, 'remote changed');
    const failed = status.outbox.find((row) => row.dedupe_key === 'comment:failed-task-scope');
    assert.ok(failed, 'related outbox operation expected');
    assert.equal(failed.operation, 'comment');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.attempts, 3);
    assert.equal(failed.last_error, 'comment boom');
    assert.ok(!JSON.stringify(status).includes(TOKEN));

    const text = s.run(['tracker', 'status', '--task', 'TRK-1']);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /EXT-9/);
    assert.match(text.stdout, /comment failed/);

    const missing = s.run(['tracker', 'status', '--task', 'TRK-999']);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Task not found/i);
  } finally {
    s.cleanup();
  }
});

test('tracker log limits newest events', () => {
  const s = sandbox();
  try {
    s.init();
    const db = s.openDb();
    try {
      const insert = db.prepare(`INSERT INTO tracker_events(
          tracker_project_id, task_id, action, details, actor, created_at
        ) VALUES(?,?,?,?,?,?)`);
      insert.run(1, 'TRK-1', 'create', '{"outboxId":1}', 'aks', T0);
      insert.run(1, 'TRK-1', 'transition', '{"outboxId":2}', 'aks', T0 + 1);
      insert.run(1, 'TRK-2', 'update', '{"outboxId":3}', 'cli', T0 + 2);
      insert.run(1, 'TRK-2', 'comment', '{"outboxId":4,"token":"secret-value-123"}', 'cli', T0 + 3);
    } finally {
      db.close();
    }

    const events = s.json(['tracker', 'log', '--limit', '2']);
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((event) => event.action), ['comment', 'update']);
    assert.equal(events[0].task_id, 'TRK-2');
    assert.equal(events[0].actor, 'cli');
    assert.equal(events[0].created_at, T0 + 3);
    assert.equal(typeof events[0].details, 'string');
    assert.ok(events[0].details.length <= 200);
    assert.ok(!events[0].details.includes('secret-value-123'));
    assert.match(events[0].details, /REDACTED/);

    const text = s.run(['tracker', 'log', '--limit', '2']);
    assert.equal(text.status, 0, text.stderr);
    const lines = text.stdout.trim().split('\n');
    assert.equal(lines.length, 2);
    assert.match(lines[0], /comment/);
    assert.match(lines[1], /update/);
    assert.doesNotMatch(text.stdout, /create/);

    for (const bad of ['0', 'abc']) {
      const invalid = s.run(['tracker', 'log', '--limit', bad]);
      assert.notEqual(invalid.status, 0, `--limit ${bad} must fail`);
      assert.match(invalid.stderr, /positive integer/);
    }
  } finally {
    s.cleanup();
  }
});

test('retry rejects non-failed statuses and unknown ids', () => {
  const s = sandbox();
  try {
    s.init();
    s.addTracker();
    s.bind();
    const db = s.openDb();
    let bindingId;
    let pendingId;
    let doneId;
    let failedId;
    try {
      bindingId = db.prepare('SELECT id FROM tracker_projects ORDER BY id LIMIT 1').get().id;
      pendingId = insertOutbox(db, { trackerProjectId: bindingId, dedupeKey: 'comment:pending', status: 'pending' });
      doneId = insertOutbox(db, { trackerProjectId: bindingId, dedupeKey: 'comment:done', status: 'done' });
      failedId = insertOutbox(db, {
        trackerProjectId: bindingId,
        dedupeKey: 'comment:failed',
        status: 'failed',
        attempts: 2,
        lastError: 'boom',
      });
    } finally {
      db.close();
    }

    const missing = s.run(['tracker', 'retry', '999999']);
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /not found/i);

    for (const id of [pendingId, doneId]) {
      const refused = s.run(['tracker', 'retry', String(id)]);
      assert.notEqual(refused.status, 0, `retry of outbox ${id} must fail`);
      assert.match(refused.stderr, /only dead or failed/i);
    }

    const noId = s.run(['tracker', 'retry']);
    assert.notEqual(noId.status, 0);
    assert.match(noId.stderr, /Need tracker outbox id/i);

    const retried = s.json(['tracker', 'retry', String(failedId)]);
    assert.equal(retried.status, 'pending');
    assert.equal(retried.previous_status, 'failed');
    assert.equal(retried.attempts, 0);
    assert.equal(retried.last_error, null);

    const db2 = s.openDb();
    try {
      const row = outboxRow(db2, failedId);
      assert.equal(row.status, 'pending');
      assert.equal(row.attempts, 0);
      assert.equal(row.last_error, null);
      assert.ok(row.updated_at >= row.created_at);
      const untouched = outboxRow(db2, pendingId);
      assert.equal(untouched.status, 'pending');
      assert.equal(outboxRow(db2, doneId).status, 'done');
      const retries = db2.prepare("SELECT * FROM tracker_events WHERE action = 'retry' ORDER BY id").all();
      assert.equal(retries.length, 1);
      assert.equal(JSON.parse(retries[0].details).previousStatus, 'failed');
      assert.equal(JSON.parse(retries[0].details).outboxId, failedId);
    } finally {
      db2.close();
    }
  } finally {
    s.cleanup();
  }
});

test('sync respects limit and processes one project sequentially', async () => {
  const s = unitDb();
  try {
    const second = bindTrackerProject(s.db, {
      trackerId: 'jira-main',
      project: s.project,
      externalProjectKey: 'EXT2',
      direction: 'push',
    });
    const bindingTwo = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(second.binding.id);
    insertLink(s.db, { trackerProjectId: s.binding.id, externalId: '10001', externalKey: 'EXT-7' });
    insertLink(s.db, { trackerProjectId: bindingTwo.id, externalId: '10002', externalKey: 'EXT-8' });

    const ids = [
      insertOutbox(s.db, { trackerProjectId: s.binding.id, dedupeKey: 'comment:1', payload: { note: 'one' } }),
      insertOutbox(s.db, { trackerProjectId: bindingTwo.id, dedupeKey: 'comment:2', payload: { note: 'two' } }),
      insertOutbox(s.db, { trackerProjectId: s.binding.id, dedupeKey: 'comment:3', payload: { note: 'three' } }),
      insertOutbox(s.db, { trackerProjectId: bindingTwo.id, dedupeKey: 'comment:4', payload: { note: 'four' } }),
      insertOutbox(s.db, { trackerProjectId: s.binding.id, dedupeKey: 'comment:5', payload: { note: 'five' } }),
      insertOutbox(s.db, { trackerProjectId: bindingTwo.id, dedupeKey: 'comment:6', payload: { note: 'six' } }),
    ];
    assert.equal(ids.length, 6);

    const calls = [];
    let active = 0;
    let maxActive = 0;
    const fetchImpl = async (url) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const parsed = new URL(String(url));
      const key = decodeURIComponent(parsed.pathname.split('/').at(-2));
      calls.push(key);
      await new Promise((resolve) => { setImmediate(resolve); });
      active -= 1;
      return new Response(JSON.stringify({ id: `c${calls.length}`, body: 'ok' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    };
    const deps = { p: s.p, env: s.env, fetchImpl };

    const first = await sync.syncProject(s.db, { project: s.project, limit: 3, now: T0, deps });
    assert.equal(first.claimed, 3);
    assert.equal(first.done, 3);
    assert.equal(first.failed, 0);
    assert.equal(calls.length, 3, 'one pass must not make more calls than limit');
    assert.equal(maxActive, 1, 'operations must run sequentially, never in parallel');
    assert.deepEqual(calls, ['EXT-7', 'EXT-7', 'EXT-8'], 'operations of one tracker project must stay together');
    assert.equal(first.pending, 3);

    const secondRun = await sync.syncProject(s.db, { project: s.project, limit: 10, now: T1, deps });
    assert.equal(secondRun.claimed, 3);
    assert.equal(secondRun.done, 3);
    assert.equal(calls.length, 6);
    assert.equal(maxActive, 1);
    assert.deepEqual(calls.slice(3), ['EXT-8', 'EXT-8', 'EXT-7']);
    const remaining = s.db.prepare("SELECT COUNT(*) AS count FROM tracker_outbox WHERE status = 'done'").get().count;
    assert.equal(remaining, 6);
  } finally {
    s.cleanup();
  }
});
