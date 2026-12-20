import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { addTrackerAccount, bindTrackerProject } from '../../src/aks/integrations/tracker.mjs';
import * as tasks from '../../src/aks/tasks.mjs';
import * as sync from '../../src/aks/integrations/sync.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const T0 = 1_700_000_000_000;
const TOKEN = 'pat-import-token-abcdef123456';
const BASE = 'https://jira.example.com';

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function jiraIssue({
  id = '10001',
  key = 'EXT-7',
  summary = 'Pulled Jira issue',
  description = 'Remote description',
  status = 'To Do',
  category = 'To Do',
  labels = ['backend'],
  updated = '2026-01-01T10:00:00.000+0000',
} = {}) {
  return {
    id,
    key,
    fields: {
      summary,
      description,
      status: {
        id: null,
        name: status,
        statusCategory: category ? { name: category } : undefined,
      },
      labels,
      updated,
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

function sandbox({ direction = 'pull', importConfig = null, extraConfig = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-import-'));
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'import-demo' }));
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Import Demo', 'TRK', T0, T0);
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
    direction,
    importPolicy: importConfig ?? undefined,
  });
  const binding = db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(bound.binding.id);
  if (importConfig === null && Object.keys(extraConfig).length) {
    db.prepare('UPDATE tracker_projects SET config = ? WHERE id = ?').run(JSON.stringify(extraConfig), binding.id);
  }
  const env = { ...process.env, JIRA_PAT: TOKEN };
  const deps = { p, env };
  return {
    root,
    aksHome,
    projectDir,
    p,
    db,
    project,
    binding,
    env,
    deps,
    cleanup() {
      try { db.close(); } catch { /* closed */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function insertExistingTask(s, id, number = Number(String(id).split('-')[1])) {
  s.db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?)`).run(id, s.project.id, number, 'existing task', 'planned', '[]', T0, T0);
}

function counts(s) {
  return {
    tasks: Number(s.db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n),
    links: Number(s.db.prepare('SELECT COUNT(*) AS n FROM task_tracker_links').get().n),
    events: Number(s.db.prepare('SELECT COUNT(*) AS n FROM task_events').get().n),
    outbox: Number(s.db.prepare('SELECT COUNT(*) AS n FROM tracker_outbox').get().n),
  };
}

function setConfig(s, config) {
  s.db.prepare('UPDATE tracker_projects SET config = ? WHERE id = ?').run(JSON.stringify(config), s.binding.id);
}

test('resolveImportPolicy supports flat and nested config forms', () => {
  assert.equal(typeof sync.resolveImportPolicy, 'function');
  assert.equal(sync.resolveImportPolicy({ config: '{}' }), 'off');
  assert.equal(sync.resolveImportPolicy('{}'), 'off');
  assert.equal(sync.resolveImportPolicy({ import: 'backlog' }), 'backlog');
  assert.equal(sync.resolveImportPolicy({ sync: { import: 'active' } }), 'active');
  assert.equal(sync.resolveImportPolicy({ config: '{"sync":{"import":"backlog"}}' }), 'backlog');
  assert.throws(() => sync.resolveImportPolicy({ import: 'everything' }), /import policy|invalid/i);
});

test('importTask inserts planned without DoR/TDD gates and advances sequence', () => {
  const s = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    assert.equal(typeof tasks.importTask, 'function');
    const result = tasks.importTask(s.db, s.project, {
      description: 'Imported backlog task',
      externalId: '10001',
      externalKey: 'EXT-7',
      externalUrl: `${BASE}/browse/EXT-7`,
      remoteVersion: '2026-01-01T10:00:00.000+0000',
      syncSnapshot: { summary: 'Imported backlog task', status: 'To Do' },
      trackerProjectId: s.binding.id,
    });
    assert.equal(result.task.id, 'TRK-1');
    assert.equal(result.task.status, 'planned');
    assert.equal(result.task.tdd_required, 0);
    assert.deepEqual(JSON.parse(result.task.dor), {});
    assert.equal(result.created, true);

    const event = s.db.prepare("SELECT * FROM task_events WHERE task_id = 'TRK-1' AND action = 'imported'").get();
    assert.ok(event, 'imported event must be recorded');
    assert.equal(event.to_status, 'planned');

    const link = s.db.prepare("SELECT * FROM task_tracker_links WHERE task_id = 'TRK-1'").get();
    assert.ok(link, 'task_tracker_links row must exist');
    assert.equal(link.tracker_project_id, s.binding.id);
    assert.equal(link.external_id, '10001');
    assert.equal(link.external_key, 'EXT-7');
    assert.equal(link.external_url, `${BASE}/browse/EXT-7`);
    assert.equal(link.remote_version, '2026-01-01T10:00:00.000+0000');
    assert.equal(link.sync_state, 'linked');
    assert.match(link.sync_snapshot, /Imported backlog task/);

    const seq = s.db.prepare('SELECT * FROM project_sequences WHERE project_id = ?').get(s.project.id);
    assert.equal(seq.next_number, 2);
    assert.equal(seq.last_issued, 1);

    assert.equal(counts(s).outbox, 0, 'import must not enqueue outbox operations');
    const record = tasks.getTask(s.db, s.project, 'TRK-1');
    assert.equal(record.tracker_links.length, 1);
    const formatted = tasks.formatTask(record);
    assert.match(formatted, /Tracker: EXT-7/);
  } finally {
    s.cleanup();
  }
});

test('importTask rolls back task, event and sequence on link failure', () => {
  const s = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    assert.equal(typeof tasks.importTask, 'function');
    s.db.exec(`CREATE TRIGGER fail_link BEFORE INSERT ON task_tracker_links
      BEGIN SELECT RAISE(ABORT, 'link boom'); END;`);
    assert.throws(() => tasks.importTask(s.db, s.project, {
      description: 'Should roll back',
      externalId: '10001',
      externalKey: 'EXT-7',
      trackerProjectId: s.binding.id,
    }), /link boom/i);
    const c = counts(s);
    assert.equal(c.tasks, 0);
    assert.equal(c.links, 0);
    assert.equal(c.events, 0);
    assert.equal(c.outbox, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM project_sequences').get().n, 0);
  } finally {
    s.cleanup();
  }
});

test('pull imports issue once when cursor overlaps', async () => {
  const s = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    const issue = jiraIssue({ id: '10001', key: 'EXT-7', summary: 'First pulled issue', updated: '2026-01-01T10:00:00.000+0000' });
    const fetchImpl = fakeFetch((call) => {
      assert.equal(call.method, 'GET');
      assert.equal(call.path, '/rest/api/2/search');
      return json(searchResult([issue]));
    });
    const first = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 5,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(fetchImpl.calls.length, 1);
    assert.match(fetchImpl.calls[0].query.get('jql'), /project = "EXT"/);
    assert.equal(first.imported, 1);
    assert.equal(counts(s).tasks, 1);
    assert.equal(counts(s).links, 1);
    assert.equal(counts(s).outbox, 0, 'pull must not enqueue outbox');
    const task = tasks.getTask(s.db, s.project, 'TRK-1');
    assert.equal(task.status, 'planned');
    assert.equal(task.tdd_required, 0);
    assert.equal(task.description, 'First pulled issue');
    assert.equal(task.tracker_links[0].external_key, 'EXT-7');
    assert.equal(task.tracker_links[0].sync_state, 'linked');
    assert.ok(s.db.prepare("SELECT * FROM task_events WHERE task_id = 'TRK-1' AND action = 'imported'").get());
    const bindingAfterFirst = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.equal(bindingAfterFirst.cursor, '2026-01-01T10:00:00.000+0000');

    const second = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 5,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(second.imported, 0);
    assert.equal(counts(s).tasks, 1);
    assert.equal(counts(s).links, 1);
    const overlapJql = fetchImpl.calls[1].query.get('jql');
    assert.match(overlapJql, /updated >= "2026-01-01 09:58"/);
    assert.match(overlapJql, /ORDER BY updated ASC/);
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, '2026-01-01T10:00:00.000+0000');

    const newer = jiraIssue({ id: '10002', key: 'EXT-8', summary: 'Second pulled issue', updated: '2026-01-01T10:05:00.000+0000' });
    const fetchImpl2 = fakeFetch(() => json(searchResult([issue, newer])));
    const third = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 5,
      now: T0 + 2000,
      deps: { ...s.deps, fetchImpl: fetchImpl2 },
    });
    assert.equal(third.imported, 1);
    assert.equal(counts(s).tasks, 2);
    assert.equal(counts(s).links, 2);
    assert.equal(counts(s).outbox, 0);
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, '2026-01-01T10:05:00.000+0000');
  } finally {
    s.cleanup();
  }
});

test('pull direction does not enqueue outbox and leaves push ops untouched', async () => {
  const s = sandbox({ direction: 'both', importConfig: 'backlog' });
  try {
    insertExistingTask(s, 'TRK-1', 1);
    s.db.prepare(`INSERT INTO tracker_outbox(
      tracker_project_id, task_id, operation, dedupe_key, payload, status, attempts, available_at, created_at, updated_at
    ) VALUES(?,?,?,?,?,'pending',0,?,?,?)`).run(
      s.binding.id,
      'TRK-1',
      'create_issue',
      'create:TRK-1',
      JSON.stringify({ summary: 'existing', projectKey: 'EXT', labels: ['aks', 'aks-TRK-1'], taskId: 'TRK-1', taskNumber: 1 }),
      T0,
      T0,
      T0,
    );
    const fetchImpl = fakeFetch((call) => {
      assert.equal(call.path, '/rest/api/2/search');
      return json(searchResult([jiraIssue({ id: '10002', key: 'EXT-2', summary: 'Pulled issue', updated: '2026-01-01T10:00:00.000+0000' })]));
    });
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 5,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.imported, 1);
    assert.equal(result.claimed, 0);
    assert.equal(result.done, 0);
    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(fetchImpl.calls.every((call) => call.method === 'GET'), true);
    const outbox = s.db.prepare('SELECT * FROM tracker_outbox ORDER BY id').all();
    assert.equal(outbox.length, 1, 'pull must not add or process push operations');
    assert.equal(outbox[0].task_id, 'TRK-1');
    assert.equal(outbox[0].status, 'pending');
    assert.equal(outbox[0].attempts, 0);
    const importedLinks = s.db.prepare(`SELECT l.* FROM task_tracker_links l
      JOIN tasks t ON t.id = l.task_id WHERE t.description = 'Pulled issue'`).all();
    assert.equal(importedLinks.length, 1);
  } finally {
    s.cleanup();
  }
});

test('import off policy does nothing and makes no HTTP', async () => {
  const s = sandbox({ direction: 'pull', importConfig: null });
  try {
    let calls = 0;
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 5,
      now: T0,
      deps: {
        ...s.deps,
        fetchImpl: async () => {
          calls += 1;
          throw new Error('network must not be called for import off');
        },
      },
    });
    assert.equal(calls, 0);
    assert.equal(result.imported, 0);
    assert.equal(counts(s).tasks, 0);
    assert.equal(counts(s).links, 0);
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, null);
  } finally {
    s.cleanup();
  }
});

test('policy backlog imports planned while active imports only In Progress', async () => {
  const backlog = sandbox({ direction: 'pull', importConfig: 'backlog' });
  const active = sandbox({ direction: 'pull', extraConfig: { sync: { import: 'active' } } });
  try {
    const todo = jiraIssue({ id: '1', key: 'EXT-1', summary: 'Todo issue', status: 'To Do', category: 'To Do', updated: '2026-01-01T10:00:00.000+0000' });
    const doing = jiraIssue({ id: '2', key: 'EXT-2', summary: 'Doing issue', status: 'In Progress', category: 'In Progress', updated: '2026-01-01T10:01:00.000+0000' });

    const backlogFetch = fakeFetch(() => json(searchResult([todo, doing])));
    const backlogResult = await sync.syncProject(backlog.db, {
      project: backlog.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...backlog.deps, fetchImpl: backlogFetch },
    });
    assert.equal(backlogResult.imported, 2);
    const backlogRows = backlog.db.prepare('SELECT id, status, tdd_required FROM tasks ORDER BY number').all();
    assert.deepEqual(backlogRows.map((row) => row.status), ['planned', 'planned']);
    assert.deepEqual(backlogRows.map((row) => row.tdd_required), [0, 0]);

    const activeFetch = fakeFetch(() => json(searchResult([todo, doing])));
    const activeResult = await sync.syncProject(active.db, {
      project: active.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...active.deps, fetchImpl: activeFetch },
    });
    assert.equal(activeResult.imported, 1);
    const activeTasks = tasks.getTask(active.db, active.project, 'TRK-1');
    assert.equal(activeTasks.description, 'Doing issue');
    assert.equal(activeTasks.status, 'planned');
    assert.equal(activeTasks.tdd_required, 0);
    assert.equal(activeTasks.tracker_links[0].external_key, 'EXT-2');
    assert.equal(counts(active).tasks, 1);
    assert.equal(active.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(active.binding.id).cursor, '2026-01-01T10:01:00.000+0000');

    setConfig(active, { import: 'active', status: { pull: { Review: 'in_progress' } } });
    const review = jiraIssue({ id: '3', key: 'EXT-3', summary: 'Review issue', status: 'Review', category: 'To Do', updated: '2026-01-01T10:02:00.000+0000' });
    const mappedFetch = fakeFetch(() => json(searchResult([review])));
    const mappedResult = await sync.syncProject(active.db, {
      project: active.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 5000,
      deps: { ...active.deps, fetchImpl: mappedFetch },
    });
    assert.equal(mappedResult.imported, 1);
    assert.equal(tasks.getTask(active.db, active.project, 'TRK-2').description, 'Review issue');
  } finally {
    backlog.cleanup();
    active.cleanup();
  }
});

test('preserve-number uses external number and advances sequence monotonically', async () => {
  const s = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    assert.equal(typeof sync.importFromTracker, 'function');
    let issues = [jiraIssue({ id: '123', key: 'EXT-123', summary: 'Preserved 123', updated: '2026-01-01T10:00:00.000+0000' })];
    const fetchImpl = fakeFetch(() => json(searchResult(issues)));
    const first = await sync.importFromTracker(s.db, {
      project: s.project,
      preserveNumber: true,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(first.imported, 1);
    assert.equal(first.tasks[0].task_id, 'TRK-123');
    const seqFirst = s.db.prepare('SELECT * FROM project_sequences WHERE project_id = ?').get(s.project.id);
    assert.ok(seqFirst.next_number >= 124);

    issues = [jiraIssue({ id: '5', key: 'EXT-5', summary: 'Preserved 5', updated: '2026-01-01T10:05:00.000+0000' })];
    const second = await sync.importFromTracker(s.db, {
      project: s.project,
      preserveNumber: true,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(second.imported, 1);
    assert.equal(second.tasks[0].task_id, 'TRK-5');
    const seqSecond = s.db.prepare('SELECT * FROM project_sequences WHERE project_id = ?').get(s.project.id);
    assert.ok(seqSecond.next_number >= 124, 'sequence must not decrease');
    assert.ok(seqSecond.next_number >= 6);

    issues = [jiraIssue({ id: '124', key: 'EXT-124', summary: 'Sequence number next', updated: '2026-01-01T10:10:00.000+0000' })];
    const third = await sync.importFromTracker(s.db, {
      project: s.project,
      now: T0 + 2000,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(third.imported, 1);
    assert.equal(third.tasks[0].task_id, `TRK-${seqFirst.next_number}`);
  } finally {
    s.cleanup();
  }
});

test('preserve-number conflict rolls back entire batch', async () => {
  const existing = sandbox({ direction: 'pull', importConfig: 'backlog' });
  const duplicate = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    insertExistingTask(existing, 'TRK-1', 1);
    const fetchExisting = fakeFetch(() => json(searchResult([
      jiraIssue({ id: '10', key: 'EXT-10', summary: 'Would be new', updated: '2026-01-01T10:00:00.000+0000' }),
      jiraIssue({ id: '1', key: 'EXT-1', summary: 'Conflicts with existing', updated: '2026-01-01T10:01:00.000+0000' }),
    ])));
    await assert.rejects(
      sync.importFromTracker(existing.db, {
        project: existing.project,
        preserveNumber: true,
        now: T0,
        deps: { ...existing.deps, fetchImpl: fetchExisting },
      }),
      (error) => {
        assert.match(error.message, /conflict/i);
        assert.match(error.message, /TRK-1/);
        assert.ok(Array.isArray(error.conflicts) && error.conflicts.length >= 1);
        return true;
      },
    );
    assert.equal(counts(existing).tasks, 1, 'no partial task may remain');
    assert.equal(counts(existing).links, 0, 'no partial link may remain');
    assert.equal(counts(existing).events, 0, 'no partial events may remain');
    assert.equal(counts(existing).outbox, 0);
    assert.equal(existing.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(existing.binding.id).cursor, null);

    const fetchDuplicate = fakeFetch(() => json(searchResult([
      jiraIssue({ id: '20', key: 'EXT-20', summary: 'Duplicate A', updated: '2026-01-01T10:00:00.000+0000' }),
      jiraIssue({ id: '21', key: 'OTHER-20', summary: 'Duplicate B', updated: '2026-01-01T10:01:00.000+0000' }),
    ])));
    await assert.rejects(
      sync.importFromTracker(duplicate.db, {
        project: duplicate.project,
        preserveNumber: true,
        now: T0,
        deps: { ...duplicate.deps, fetchImpl: fetchDuplicate },
      }),
      (error) => {
        assert.match(error.message, /conflict/i);
        assert.match(error.message, /EXT-20/);
        assert.match(error.message, /OTHER-20/);
        assert.ok(Array.isArray(error.conflicts) && error.conflicts.length >= 2);
        return true;
      },
    );
    assert.equal(counts(duplicate).tasks, 0);
    assert.equal(counts(duplicate).links, 0);
    assert.equal(counts(duplicate).events, 0);
  } finally {
    existing.cleanup();
    duplicate.cleanup();
  }
});

test('push direction does not call search and does not import', async () => {
  const s = sandbox({ direction: 'push', importConfig: 'backlog' });
  try {
    let httpCalls = 0;
    const fetchImpl = fakeFetch((call) => {
      httpCalls += 1;
      throw new Error(`unexpected HTTP ${call.method} ${call.path}`);
    });
    const result = await sync.syncProject(s.db, {
      project: s.project,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.imported ?? 0, 0);
    assert.equal(httpCalls, 0);
    assert.equal(counts(s).tasks, 0);
    assert.equal(counts(s).links, 0);
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, null);

    const explicitPush = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'push',
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(explicitPush.imported ?? 0, 0);
    assert.equal(httpCalls, 0);
    assert.equal(counts(s).links, 0);
  } finally {
    s.cleanup();
  }
});

test('dry-run makes no database writes and reports plan and conflicts', async () => {
  const s = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    insertExistingTask(s, 'TRK-10', 10);
    const beforeSeq = s.db.prepare('SELECT * FROM project_sequences').all();
    const fetchImpl = fakeFetch(() => json(searchResult([
      jiraIssue({ id: '10', key: 'EXT-10', summary: 'Conflict plan', updated: '2026-01-01T10:00:00.000+0000' }),
      jiraIssue({ id: '11', key: 'EXT-11', summary: 'New plan', updated: '2026-01-01T10:01:00.000+0000' }),
    ])));
    const result = await sync.importFromTracker(s.db, {
      project: s.project,
      preserveNumber: true,
      dryRun: true,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.dry_run, true);
    assert.equal(result.planned, 1);
    assert.equal(result.conflicts.length, 1);
    assert.match(JSON.stringify(result.conflicts), /TRK-10/);
    assert.ok(Array.isArray(result.tasks));
    assert.ok(result.tasks.some((entry) => entry.task_id === 'TRK-11' && /import|create/.test(entry.action)));
    assert.equal(counts(s).tasks, 1);
    assert.equal(counts(s).links, 0);
    assert.equal(counts(s).events, 0);
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, null);
    assert.deepEqual(s.db.prepare('SELECT * FROM project_sequences').all(), beforeSeq);
  } finally {
    s.cleanup();
  }
});

test('secrets stay out of import output and errors', async () => {
  const s = sandbox({ direction: 'pull', importConfig: 'backlog' });
  try {
    const fetchImpl = fakeFetch(() => new Response('', {
      status: 401,
      statusText: `Unauthorized ${TOKEN}`,
    }));
    await assert.rejects(
      sync.importFromTracker(s.db, {
        project: s.project,
        now: T0,
        deps: { ...s.deps, fetchImpl },
      }),
      (error) => {
        assert.ok(!error.message.includes(TOKEN), `token leaked: ${error.message}`);
        assert.match(error.message, /\[REDACTED\]|401|authentication/i);
        return true;
      },
    );
    assert.equal(counts(s).tasks, 0);
    assert.equal(counts(s).links, 0);
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, null);
    const binding = s.db.prepare('SELECT last_error FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.ok(!String(binding.last_error ?? '').includes(TOKEN), 'stored last_error must be redacted');

    const syncResult = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.ok(!JSON.stringify(syncResult).includes(TOKEN), 'sync result must not contain the token');
    const bindingAfter = s.db.prepare('SELECT last_error FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.ok(!String(bindingAfter.last_error ?? '').includes(TOKEN), 'sync must redact binding last_error');
  } finally {
    s.cleanup();
  }
});

function cliSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-import-cli-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'import-cli-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.JIRA_PAT;
  const run = (args, { extra = {} } = {}) => spawnSync(process.execPath, [bin, ...args], {
    cwd: project,
    env: { ...env, ...extra },
    encoding: 'utf8',
  });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  return { root, home, aksHome, project, env, run, json, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test('CLI tracker bind --import, import errors and help are wired', () => {
  const s = cliSandbox();
  try {
    s.json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    s.json(['project', 'init', '--code', 'TRK', '--skills', 'none']);
    const added = s.run(['tracker', 'add', '--provider', 'jira', '--name', 'jira-main', '--url', BASE, '--auth', 'pat', '--secret-env', 'JIRA_PAT']);
    assert.equal(added.status, 0, added.stderr);

    const bound = s.json(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'EXT', '--project', 'TRK', '--direction', 'pull', '--import', 'backlog']);
    assert.equal(bound.binding.import, 'backlog');
    const dbPath = path.join(s.aksHome, 'data', 'aks.db');
    let db = new DatabaseSync(dbPath);
    try {
      const row = db.prepare('SELECT config FROM tracker_projects WHERE id = ?').get(bound.binding.id);
      assert.equal(JSON.parse(row.config).import, 'backlog');
      db.prepare('UPDATE tracker_projects SET config = ? WHERE id = ?').run(JSON.stringify({ status: { pull: { Review: 'in_progress' } } }), bound.binding.id);
    } finally {
      db.close();
    }
    const rebound = s.json(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'EXT', '--project', 'TRK', '--direction', 'pull', '--import', 'active']);
    assert.equal(rebound.binding.id, bound.binding.id);
    db = new DatabaseSync(dbPath);
    try {
      const config = JSON.parse(db.prepare('SELECT config FROM tracker_projects WHERE id = ?').get(bound.binding.id).config);
      assert.equal(config.import, 'active');
      assert.equal(config.status.pull.Review, 'in_progress');
    } finally {
      db.close();
    }

    const missing = s.run(['tracker', 'import', '--binding', '999', '--json']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /binding.*not found/i);

    const pushBound = s.json(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'EXT2', '--project', 'TRK', '--direction', 'push']);
    const noPull = s.run(['tracker', 'import', '--binding', String(pushBound.binding.id), '--json']);
    assert.equal(noPull.status, 1);
    assert.match(noPull.stderr, /pull/i);

    const offBound = s.json(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'EXT3', '--project', 'TRK', '--direction', 'pull']);
    const off = s.run(['tracker', 'import', '--binding', String(offBound.binding.id), '--json']);
    assert.equal(off.status, 1);
    assert.match(off.stderr, /policy|off/i);

    const help = s.run(['help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /aks tracker import/);
    assert.match(help.stdout, /--direction push\|pull\|both/);
    assert.match(help.stdout, /--import off\|backlog\|active/);
    assert.match(help.stdout, /aks tracker sync \[--project CODE\] \[--limit N\] \[--offline\] \[--wait\] \[--dry-run\]/);
  } finally {
    s.cleanup();
  }
});

async function startFakePullJira() {
  const state = { requests: [], issues: [jiraIssue({ id: '700', key: 'PROJ-7', summary: 'CLI pulled issue', updated: '2026-01-01T10:00:00.000+0000' })] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
    const send = (status, payload) => {
      const text = payload === null || payload === undefined ? '' : JSON.stringify(payload);
      res.writeHead(status, payload === null ? {} : { 'content-type': 'application/json' });
      res.end(text);
    };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      send(401, { errorMessages: ['Unauthorized'] });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/rest/api/2/search') {
      send(200, searchResult(state.issues));
      return;
    }
    send(404, { errorMessages: ['not found'] });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    state,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    }),
  };
}

test('CLI tracker import and sync --direction pull work against loopback Jira', async () => {
  const server = await startFakePullJira();
  const s = cliSandbox();
  try {
    const asyncRun = (args, { extra = {} } = {}) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bin, ...args], {
        cwd: s.project,
        env: { ...s.env, ...extra },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    const asyncJson = async (args, options) => {
      const result = await asyncRun([...args, '--json'], options);
      assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
      return JSON.parse(result.stdout);
    };
    await asyncJson(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    await asyncJson(['project', 'init', '--code', 'TRK', '--skills', 'none']);
    const added = await asyncRun(['tracker', 'add', '--provider', 'jira', '--name', 'jira-main', '--url', server.baseUrl, '--auth', 'pat', '--secret-env', 'JIRA_PAT']);
    assert.equal(added.status, 0, added.stderr);
    const bound = await asyncJson(['tracker', 'bind', '--tracker', 'jira-main', '--external', 'PROJ', '--project', 'TRK', '--direction', 'pull', '--import', 'backlog']);
    assert.equal(bound.binding.import, 'backlog');

    const imported = await asyncJson([
      'tracker', 'import', '--binding', String(bound.binding.id),
      '--jql', 'project = PROJ', '--limit', '5',
    ], { extra: { JIRA_PAT: TOKEN } });
    assert.equal(imported.imported, 1);
    assert.equal(imported.tasks[0].external_key, 'PROJ-7');
    const searchCalls = server.state.requests.filter((call) => call.path === '/rest/api/2/search');
    assert.equal(searchCalls.length, 1);
    assert.equal(searchCalls[0].query.jql, 'project = PROJ');
    assert.equal(searchCalls[0].query.maxResults, '5');

    const shown = await asyncJson(['task', 'show', 'TRK-1']);
    assert.equal(shown.status, 'planned');
    assert.equal(shown.tracker_links[0].external_key, 'PROJ-7');
    assert.match(shown.tracker_links[0].external_url, /\/browse\/PROJ-7$/);

    const beforePush = server.state.requests.length;
    const pushed = await asyncJson(['tracker', 'sync', '--direction', 'push'], { extra: { JIRA_PAT: TOKEN } });
    assert.equal(pushed.claimed, 0);
    assert.equal(server.state.requests.length, beforePush, 'push direction must not call search');

    const pulled = await asyncJson(['tracker', 'sync', '--direction', 'pull', '--limit', '5'], { extra: { JIRA_PAT: TOKEN } });
    assert.equal(pulled.imported, 0, 'overlapping pull must not duplicate');
    const db = new DatabaseSync(path.join(s.aksHome, 'data', 'aks.db'));
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_tracker_links').get().n, 1);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tracker_outbox').get().n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tracker_events WHERE action = ?').get('import').n, 1);
    } finally {
      db.close();
    }
  } finally {
    await server.close();
    s.cleanup();
  }
});
