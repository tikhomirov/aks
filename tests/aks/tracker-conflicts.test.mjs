import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { addTrackerAccount, bindTrackerProject } from '../../src/aks/integrations/tracker.mjs';
import { enqueueTrackerEvent } from '../../src/aks/integrations/outbox.mjs';
import { allowRemoteClose, mergeDescriptions } from '../../src/aks/integrations/conflicts.mjs';
import { buildSnapshot as buildSyncSnapshot, parseSnapshot as parseSyncSnapshot } from '../../src/aks/integrations/snapshot.mjs';
import * as tasks from '../../src/aks/tasks.mjs';
import * as sync from '../../src/aks/integrations/sync.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const T0 = 1_700_000_000_000;
const TOKEN = 'pat-conflict-secret-abcdef123456';
const BASE = 'https://jira.example.com';

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function jiraIssue({
  id = '10001',
  key = 'EXT-1',
  summary = 'Task',
  description = 'Remote description body',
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

function sandbox({ direction = 'both', importConfig = 'backlog', config = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-conflicts-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'conflicts-demo' }));
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Conflicts Demo', 'TRK', T0, T0);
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
  let mergedConfig = JSON.parse(binding.config || '{}');
  if (config) {
    mergedConfig = {
      ...mergedConfig,
      ...config,
      ...(config.sync ? { sync: { ...(mergedConfig.sync ?? {}), ...config.sync } } : {}),
    };
    db.prepare('UPDATE tracker_projects SET config = ? WHERE id = ?').run(JSON.stringify(mergedConfig), binding.id);
  }
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.JIRA_PAT;
  return {
    root,
    home,
    aksHome,
    projectDir,
    p,
    db,
    project,
    binding: db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(bound.binding.id),
    env,
    tokenEnv: { ...env, JIRA_PAT: TOKEN },
    deps: { p, env: { ...process.env, JIRA_PAT: TOKEN } },
    cleanup() {
      try { db.close(); } catch { /* closed */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function snapshot({
  localDesc,
  remoteDesc = localDesc,
  localStatus,
  remoteStatus,
  remoteVersion = 'v1',
}) {
  return JSON.stringify({
    version: 2,
    remote_version: remoteVersion,
    base: {
      local: { description: localDesc, status: localStatus },
      remote: { description: remoteDesc, status: remoteStatus },
    },
  });
}

function seedTask(s, {
  id = 'TRK-1',
  number = 1,
  description = 'Local task',
  status = 'planned',
  tddRequired = 0,
  tags = [],
  dor = {},
} = {}) {
  s.db.prepare(`INSERT INTO tasks(
      id, project_id, number, description, status, tags, tdd_required, dor, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
    id,
    s.project.id,
    number,
    description,
    status,
    JSON.stringify(tags),
    tddRequired,
    JSON.stringify(dor),
    T0,
    T0,
  );
  return s.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

function seedLink(s, {
  taskId = 'TRK-1',
  externalId = '10001',
  externalKey = 'EXT-1',
  snapshotJson = '{}',
  remoteVersion = 'v1',
} = {}) {
  const info = s.db.prepare(`INSERT INTO task_tracker_links(
      task_id, tracker_project_id, external_id, external_key, external_url,
      remote_version, sync_snapshot, sync_state, last_synced_at, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,'linked',?,?,?)`).run(
    taskId,
    s.binding.id,
    externalId,
    externalKey,
    `${BASE}/browse/${externalKey}`,
    remoteVersion,
    snapshotJson,
    T0,
    T0,
    T0,
  );
  return s.db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(Number(info.lastInsertRowid));
}

function seedLinkedTask(s, {
  description = 'Local task',
  status = 'planned',
  tddRequired = 0,
  tags = [],
  localDesc = description,
  remoteDesc = localDesc,
  localStatus = status,
  remoteStatus = 'To Do',
  remoteVersion = 'v1',
  externalId = '10001',
  externalKey = 'EXT-1',
  snapshotJson = null,
} = {}) {
  const task = seedTask(s, { description, status, tddRequired, tags });
  const link = seedLink(s, {
    taskId: task.id,
    externalId,
    externalKey,
    remoteVersion,
    snapshotJson: snapshotJson ?? snapshot({ localDesc, remoteDesc, localStatus, remoteStatus, remoteVersion }),
  });
  return { task, link };
}

function parseSnapshot(link) {
  try {
    return JSON.parse(link.sync_snapshot || '{}');
  } catch {
    return {};
  }
}

function taskRow(s, id = 'TRK-1') {
  return s.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

function linkRow(s, id = null) {
  if (id !== null) return s.db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(id);
  return s.db.prepare('SELECT * FROM task_tracker_links ORDER BY id DESC LIMIT 1').get();
}

function conflictRows(s, { all = true } = {}) {
  return s.db.prepare(`SELECT * FROM tracker_conflicts ${all ? '' : "WHERE status = 'open'"} ORDER BY id`).all();
}

function outboxRows(s) {
  return s.db.prepare('SELECT * FROM tracker_outbox ORDER BY id').all();
}

function eventRows(s, taskId = 'TRK-1') {
  return s.db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY id').all(taskId);
}

function conflictColumns(db) {
  return new Set(db.prepare('PRAGMA table_info(tracker_conflicts)').all().map((column) => column.name));
}

function insertConflict(s, {
  linkId,
  field,
  type = 'diverged',
  baseValue = null,
  localValue = null,
  remoteValue = null,
  status = 'open',
  resolution = null,
  resolvedBy = null,
  resolvedAt = null,
  note = null,
} = {}) {
  const columns = conflictColumns(s.db);
  const names = ['link_id', 'field', 'base_value', 'local_value', 'remote_value', 'status', 'resolution', 'resolved_by', 'created_at'];
  const values = [linkId, field, baseValue, localValue, remoteValue, status, resolution, resolvedBy, T0];
  if (columns.has('type')) { names.push('type'); values.push(type); }
  if (columns.has('note')) { names.push('note'); values.push(note); }
  if (columns.has('resolved_at')) { names.push('resolved_at'); values.push(resolvedAt); }
  const info = s.db.prepare(`INSERT INTO tracker_conflicts(${names.join(', ')}) VALUES(${names.map(() => '?').join(', ')})`)
    .run(...values);
  return Number(info.lastInsertRowid);
}

async function pullIssues(s, issues, {
  now = T0,
  limit = 50,
  direction = 'pull',
} = {}) {
  const list = Array.isArray(issues) ? issues : [issues];
  const fetchImpl = fakeFetch((call) => {
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/rest/api/2/search');
    return json(searchResult(list));
  });
  const result = await sync.syncProject(s.db, {
    project: s.project,
    direction,
    limit,
    now,
    deps: { ...s.deps, fetchImpl },
  });
  return { result, fetchImpl };
}

function runCli(s, args, { extra = {} } = {}) {
  return spawnSync(process.execPath, [bin, ...args], {
    cwd: s.projectDir,
    env: { ...s.tokenEnv, ...extra },
    encoding: 'utf8',
  });
}

function cliJson(s, args, options) {
  const result = runCli(s, [...args, '--json'], options);
  return { ...result, data: result.status === 0 ? JSON.parse(result.stdout) : null };
}

test('unit conflict helpers merge deterministic and allow_remote_close config forms', () => {
  assert.equal(mergeDescriptions('Base', 'Base', 'Remote'), 'Remote');
  assert.equal(mergeDescriptions('Base', 'Local', 'Base'), 'Local');
  assert.equal(mergeDescriptions('Base', 'Same', 'Same'), 'Same');
  const merged = mergeDescriptions('Base', 'Local edit', 'Remote edit');
  assert.equal(merged, mergeDescriptions('Base', 'Local edit', 'Remote edit'));
  assert.match(merged, /Local edit/);
  assert.match(merged, /Remote edit/);
  assert.equal(mergeDescriptions('Base', 'Local includes Remote edit', 'Remote edit'), 'Local includes Remote edit');
  assert.equal(allowRemoteClose({ allow_remote_close: true }), true);
  assert.equal(allowRemoteClose({ sync: { allow_remote_close: true } }), true);
  assert.equal(allowRemoteClose({ allow_remote_close: 'false' }), false);
  assert.equal(allowRemoteClose({}), false);
  const base = {
    local: { description: 'local', status: 'in_progress' },
    remote: { description: 'remote', status: 'In Progress' },
  };
  const snapshot = parseSyncSnapshot(JSON.stringify(buildSyncSnapshot(base, 'v9', { summary: 'kept' })));
  assert.equal(snapshot.recognized, true);
  assert.equal(snapshot.remote_version, 'v9');
  assert.equal(snapshot.raw.summary, 'kept');
  assert.deepEqual(snapshot.base, base);
});

test('pull stores base local/remote snapshot and remote_version for imported links', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    const updated = '2026-01-01T10:00:00.000+0000';
    const { result } = await pullIssues(s, jiraIssue({
      id: '10001', key: 'EXT-7', summary: 'Imported issue', status: 'To Do', updated,
    }));
    assert.equal(result.imported, 1);
    const link = s.db.prepare('SELECT * FROM task_tracker_links WHERE external_id = ?').get('10001');
    assert.equal(link.remote_version, updated);
    const snap = parseSnapshot(link);
    assert.equal(snap.remote_version, updated);
    assert.equal(snap.base.local.description, 'Imported issue');
    assert.equal(snap.base.remote.description, 'Imported issue');
    assert.equal(snap.base.local.status, 'planned');
    assert.equal(snap.base.remote.status, 'To Do');
  } finally {
    s.cleanup();
  }
});

test('remote Done on gated task opens remote_closed conflict without closing', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Gated work',
      status: 'in_progress',
      tddRequired: 1,
      tags: ['code'],
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
    });
    await pullIssues(s, jiraIssue({ summary: 'Gated work', status: 'Done', category: 'Done', updated: 'v2' }));
    const task = taskRow(s);
    assert.equal(task.status, 'in_progress');
    assert.equal(task.closed_at, null);
    assert.equal(task.score, null);
    assert.equal(task.tdd_required, 1);
    const conflicts = conflictRows(s);
    assert.equal(conflicts.length, 1);
    const conflict = conflicts[0];
    assert.equal(conflict.field, 'status');
    assert.equal(conflict.status, 'open');
    assert.equal(conflict.local_value, 'in_progress');
    assert.equal(conflict.remote_value, 'Done');
    assert.equal(conflict.base_value, 'in_progress');
    assert.equal(conflict.type, 'remote_closed');
    const link = linkRow(s);
    assert.equal(link.sync_state, 'conflict');
    assert.equal(link.remote_version, 'v2');
    assert.equal(outboxRows(s).length, 0);
    assert.equal(eventRows(s).filter((row) => row.action === 'status:done').length, 0);
  } finally {
    s.cleanup();
  }
});

test('allow_remote_close is ignored for gated tasks', async () => {
  for (const config of [{ allow_remote_close: true }, { sync: { allow_remote_close: true } }]) {
    const s = sandbox({ direction: 'pull', config });
    try {
      seedLinkedTask(s, {
        description: 'Gated work',
        status: 'in_progress',
        tddRequired: 1,
        tags: ['code'],
        localStatus: 'in_progress',
        remoteStatus: 'In Progress',
      });
      await pullIssues(s, jiraIssue({ summary: 'Gated work', status: 'Done', category: 'Done', updated: 'v2' }));
      assert.equal(taskRow(s).status, 'in_progress');
      const conflicts = conflictRows(s);
      assert.equal(conflicts.length, 1);
      assert.equal(conflicts[0].type, 'remote_closed');
      assert.equal(conflicts[0].field, 'status');
      assert.equal(conflicts[0].remote_value, 'Done');
      assert.equal(outboxRows(s).length, 0);
    } finally {
      s.cleanup();
    }
  }
});

test('allow_remote_close closes non-gated tasks in flat and nested config', async () => {
  for (const config of [{ allow_remote_close: true }, { sync: { allow_remote_close: true } }]) {
    const s = sandbox({ direction: 'pull', config });
    try {
      seedLinkedTask(s, {
        description: 'Simple imported task',
        status: 'planned',
        tddRequired: 0,
        tags: [],
        localStatus: 'planned',
        remoteStatus: 'To Do',
      });
      await pullIssues(s, jiraIssue({ summary: 'Simple imported task', status: 'Done', category: 'Done', updated: 'v2' }));
      const task = taskRow(s);
      assert.equal(task.status, 'done');
      assert.ok(task.closed_at);
      assert.equal(conflictRows(s).length, 0);
      assert.equal(outboxRows(s).length, 0);
      const doneEvent = eventRows(s).find((row) => row.action === 'status:done');
      assert.ok(doneEvent);
      assert.equal(doneEvent.origin, 'remote');
      const link = linkRow(s);
      assert.equal(link.sync_state, 'linked');
      const snap = parseSnapshot(link);
      assert.equal(snap.base.local.status, 'done');
      assert.equal(snap.base.remote.status, 'Done');
    } finally {
      s.cleanup();
    }
  }
});

test('concurrent description changes create one conflict and keep local value', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Local edit',
      status: 'in_progress',
      localDesc: 'Base text',
      remoteDesc: 'Base text',
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
    });
    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'In Progress', updated: 'v2' }));
    assert.equal(taskRow(s).description, 'Local edit');
    let conflicts = conflictRows(s);
    assert.equal(conflicts.length, 1);
    const conflict = conflicts[0];
    assert.equal(conflict.field, 'description');
    assert.equal(conflict.status, 'open');
    assert.equal(conflict.type, 'diverged');
    assert.equal(conflict.base_value, 'Base text');
    assert.equal(conflict.local_value, 'Local edit');
    assert.equal(conflict.remote_value, 'Remote edit');
    assert.equal(linkRow(s).sync_state, 'conflict');
    assert.equal(outboxRows(s).length, 0);

    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'In Progress', updated: 'v2' }), { now: T0 + 1000 });
    conflicts = conflictRows(s);
    assert.equal(conflicts.length, 1, 'repeat poll must not duplicate open conflict');
    assert.equal(conflicts[0].id, conflict.id);
    assert.equal(taskRow(s).description, 'Local edit');

    await pullIssues(s, jiraIssue({ summary: 'Remote edit v3', status: 'In Progress', updated: 'v3' }), { now: T0 + 2000 });
    conflicts = conflictRows(s);
    assert.equal(conflicts.length, 1, 'updated poll reuses open conflict');
    assert.equal(conflicts[0].id, conflict.id);
    assert.equal(conflicts[0].remote_value, 'Remote edit v3');
    assert.equal(taskRow(s).description, 'Local edit');
    assert.equal(outboxRows(s).length, 0);
  } finally {
    s.cleanup();
  }
});

test('remote-only description and non-closing status apply with origin remote and no outbox', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Old text',
      status: 'planned',
      localStatus: 'planned',
      remoteStatus: 'To Do',
    });
    await pullIssues(s, jiraIssue({ summary: 'Remote text', status: 'In Progress', category: 'In Progress', updated: 'v2' }));
    let task = taskRow(s);
    assert.equal(task.description, 'Remote text');
    assert.equal(task.status, 'in_progress');
    assert.equal(conflictRows(s).length, 0);
    assert.equal(outboxRows(s).length, 0);
    const events = eventRows(s);
    assert.ok(events.some((row) => row.action === 'status:in_progress' && row.origin === 'remote'));
    assert.ok(events.some((row) => row.action === 'updated' && row.origin === 'remote'));
    let link = linkRow(s);
    let snap = parseSnapshot(link);
    assert.equal(link.remote_version, 'v2');
    assert.equal(link.sync_state, 'linked');
    assert.equal(snap.base.local.description, 'Remote text');
    assert.equal(snap.base.remote.description, 'Remote text');
    assert.equal(snap.base.local.status, 'in_progress');
    assert.equal(snap.base.remote.status, 'In Progress');

    await pullIssues(s, jiraIssue({ summary: 'Remote text', status: 'Blocked', category: 'Indeterminate', updated: 'v3' }), { now: T0 + 1000 });
    task = taskRow(s);
    assert.equal(task.status, 'blocked');
    assert.equal(conflictRows(s).length, 0);
    assert.equal(outboxRows(s).length, 0);
    link = linkRow(s);
    snap = parseSnapshot(link);
    assert.equal(snap.base.local.status, 'blocked');
    assert.equal(snap.base.remote.status, 'Blocked');
  } finally {
    s.cleanup();
  }
});

test('open conflict blocks only its field while other remote-only fields apply', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Local edit',
      status: 'planned',
      localDesc: 'Base text',
      remoteDesc: 'Base text',
      localStatus: 'planned',
      remoteStatus: 'To Do',
    });
    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'To Do', updated: 'v1' }));
    assert.equal(conflictRows(s).length, 1);
    assert.equal(taskRow(s).description, 'Local edit');

    await pullIssues(s, jiraIssue({ summary: 'Remote edit final', status: 'In Progress', updated: 'v2' }), { now: T0 + 1000 });
    const task = taskRow(s);
    assert.equal(task.description, 'Local edit');
    assert.equal(task.status, 'in_progress');
    const conflicts = conflictRows(s);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].field, 'description');
    assert.equal(conflicts[0].remote_value, 'Remote edit final');
    assert.equal(outboxRows(s).length, 0);
  } finally {
    s.cleanup();
  }
});

test('CLI tracker conflicts lists open/all conflicts with required fields and help is wired', () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Local task',
      status: 'planned',
      localDesc: 'Base',
      remoteDesc: 'Base',
      localStatus: 'planned',
      remoteStatus: 'To Do',
    });
    const link = linkRow(s);
    const openId = insertConflict(s, {
      linkId: link.id,
      field: 'description',
      baseValue: 'Base',
      localValue: 'Local task',
      remoteValue: 'Remote task',
    });
    const resolvedId = insertConflict(s, {
      linkId: link.id,
      field: 'status',
      baseValue: 'planned',
      localValue: 'planned',
      remoteValue: 'Done',
      status: 'resolved',
      resolution: 'local',
      resolvedBy: 'tester',
      resolvedAt: T0 + 5,
      note: 'kept local',
    });

    const open = cliJson(s, ['tracker', 'conflicts', '--project', 'TRK']);
    assert.equal(open.status, 0, `${open.stderr}\n${open.stdout}`);
    assert.ok(Array.isArray(open.data));
    assert.equal(open.data.length, 1);
    assert.equal(open.data[0].id, openId);
    assert.equal(open.data[0].task_id, 'TRK-1');
    assert.equal(open.data[0].link_id, link.id);
    assert.equal(open.data[0].field, 'description');
    assert.equal(open.data[0].base_value, 'Base');
    assert.equal(open.data[0].local_value, 'Local task');
    assert.equal(open.data[0].remote_value, 'Remote task');
    assert.equal(open.data[0].status, 'open');
    assert.ok('resolution' in open.data[0]);
    assert.ok(open.data[0].created_at);

    const all = cliJson(s, ['tracker', 'conflicts', '--project', 'TRK', '--all']);
    assert.equal(all.status, 0, all.stderr);
    assert.deepEqual(all.data.map((row) => row.id), [openId, resolvedId]);
    assert.equal(all.data[1].resolution, 'local');
    assert.equal(all.data[1].note, 'kept local');

    const text = runCli(s, ['tracker', 'conflicts', '--project', 'TRK']);
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, new RegExp(`#${openId}`));
    assert.match(text.stdout, /description/);

    const help = runCli(s, ['help']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /aks tracker conflicts \[--project CODE\] \[--all\] \[--json\]/);
    assert.match(help.stdout, /aks tracker resolve <id> --local\|--remote\|--merge/);
  } finally {
    s.cleanup();
  }
});

test('resolve --local keeps local value, queues push, and prevents repeat conflict', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Local edit',
      status: 'planned',
      localDesc: 'Base text',
      remoteDesc: 'Base text',
      localStatus: 'planned',
      remoteStatus: 'To Do',
    });
    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'To Do', updated: 'v2' }));
    const conflict = conflictRows(s, { all: false })[0];
    assert.ok(conflict);
    const resolved = cliJson(s, [
      'tracker', 'resolve', String(conflict.id), '--local', '--note', 'keep local',
    ]);
    assert.equal(resolved.status, 0, `${resolved.stderr}\n${resolved.stdout}`);
    const data = resolved.data;
    const conflictView = data.conflict ?? data;
    assert.equal(conflictView.status, 'resolved');
    assert.equal(conflictView.resolution, 'local');
    assert.equal(conflictView.resolved_by, 'cli');
    assert.equal(conflictView.note, 'keep local');
    assert.ok(conflictView.resolved_at);
    const task = taskRow(s);
    assert.equal(task.description, 'Local edit');
    const link = linkRow(s);
    assert.equal(link.sync_state, 'linked');
    const outbox = outboxRows(s);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].operation, 'update_fields');
    assert.equal(outbox[0].status, 'pending');
    assert.equal(JSON.parse(outbox[0].payload).summary, 'Local edit');
    const row = s.db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(conflict.id);
    assert.equal(row.status, 'resolved');
    assert.equal(row.resolution, 'local');
    assert.equal(row.resolved_by, 'cli');
    assert.equal(row.note, 'keep local');

    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'To Do', updated: 'v2' }), { now: T0 + 1000 });
    assert.equal(conflictRows(s, { all: false }).length, 0);
    assert.equal(taskRow(s).description, 'Local edit');
    assert.equal(outboxRows(s).length, 1, 'pull must not add echo operations after resolve local');
  } finally {
    s.cleanup();
  }
});

test('resolve --local on gated remote_closed keeps status and queues transition', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Gated work',
      status: 'in_progress',
      tddRequired: 1,
      tags: ['code'],
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
    });
    await pullIssues(s, jiraIssue({ summary: 'Gated work', status: 'Done', category: 'Done', updated: 'v2' }));
    const conflict = conflictRows(s, { all: false })[0];
    assert.equal(conflict.type, 'remote_closed');
    const resolved = cliJson(s, ['tracker', 'resolve', String(conflict.id), '--local', '--note', 'stay in progress']);
    assert.equal(resolved.status, 0, `${resolved.stderr}\n${resolved.stdout}`);
    assert.equal(taskRow(s).status, 'in_progress');
    const outbox = outboxRows(s);
    assert.equal(outbox.length, 1);
    assert.equal(outbox[0].operation, 'transition');
    const payload = JSON.parse(outbox[0].payload);
    assert.equal(payload.to, 'in_progress');
    assert.equal(linkRow(s).sync_state, 'linked');
    assert.equal(conflictRows(s, { all: false }).length, 0);

    await pullIssues(s, jiraIssue({ summary: 'Gated work', status: 'Done', category: 'Done', updated: 'v2' }), { now: T0 + 1000 });
    assert.equal(conflictRows(s, { all: false }).length, 0);
    assert.equal(taskRow(s).status, 'in_progress');
    assert.equal(outboxRows(s).length, 1);
  } finally {
    s.cleanup();
  }
});

test('resolve --remote applies remote without echo and refuses gated remote_closed', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Local edit',
      status: 'planned',
      localDesc: 'Base text',
      remoteDesc: 'Base text',
      localStatus: 'planned',
      remoteStatus: 'To Do',
    });
    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'To Do', updated: 'v2' }));
    const descConflict = conflictRows(s, { all: false })[0];
    const resolvedDesc = cliJson(s, ['tracker', 'resolve', String(descConflict.id), '--remote']);
    assert.equal(resolvedDesc.status, 0, `${resolvedDesc.stderr}\n${resolvedDesc.stdout}`);
    assert.equal(taskRow(s).description, 'Remote edit');
    assert.equal(outboxRows(s).length, 0, 'remote resolve must not create echo outbox');
    assert.equal(linkRow(s).sync_state, 'linked');
    const snap = parseSnapshot(linkRow(s, descConflict.link_id));
    assert.equal(snap.base.local.description, 'Remote edit');
    assert.equal(snap.base.remote.description, 'Remote edit');
    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'To Do', updated: 'v2' }), { now: T0 + 500 });
    assert.equal(conflictRows(s, { all: false }).length, 0);
    assert.equal(outboxRows(s).length, 0);
  } finally {
    s.cleanup();
  }

  const gated = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(gated, {
      description: 'Gated work',
      status: 'in_progress',
      tddRequired: 1,
      tags: ['code'],
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
    });
    await pullIssues(gated, jiraIssue({ summary: 'Gated work', status: 'Done', category: 'Done', updated: 'v2' }));
    const conflict = conflictRows(gated, { all: false })[0];
    const refused = cliJson(gated, ['tracker', 'resolve', String(conflict.id), '--remote']);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /aks task done/i);
    assert.match(refused.stderr, /gated|remote_closed/i);
    assert.equal(taskRow(gated).status, 'in_progress');
    assert.equal(conflictRows(gated, { all: false }).length, 1);
    assert.equal(outboxRows(gated).length, 0);
  } finally {
    gated.cleanup();
  }

  const simple = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(simple, {
      description: 'Simple task',
      status: 'planned',
      tddRequired: 0,
      tags: [],
      localStatus: 'planned',
      remoteStatus: 'To Do',
    });
    await pullIssues(simple, jiraIssue({ summary: 'Simple task', status: 'Done', category: 'Done', updated: 'v2' }));
    const conflict = conflictRows(simple, { all: false })[0];
    assert.equal(conflict.type, 'remote_closed');
    const resolved = cliJson(simple, ['tracker', 'resolve', String(conflict.id), '--remote']);
    assert.equal(resolved.status, 0, `${resolved.stderr}\n${resolved.stdout}`);
    assert.equal(taskRow(simple).status, 'done');
    assert.equal(outboxRows(simple).length, 0);
    assert.equal(linkRow(simple).sync_state, 'linked');
  } finally {
    simple.cleanup();
  }
});

test('resolve --merge merges description deterministically and rejects status merge', async () => {
  const mergeValues = [];
  for (const extraNote of [[], ['--note', 'combined']]) {
    const s = sandbox({ direction: 'pull' });
    try {
      seedLinkedTask(s, {
        description: 'Local change',
        status: 'in_progress',
        localDesc: 'Base text',
        remoteDesc: 'Base text',
        localStatus: 'in_progress',
        remoteStatus: 'In Progress',
      });
      await pullIssues(s, jiraIssue({ summary: 'Remote change', status: 'In Progress', updated: 'v2' }));
      const conflict = conflictRows(s, { all: false })[0];
      const resolved = cliJson(s, ['tracker', 'resolve', String(conflict.id), '--merge', ...extraNote]);
      assert.equal(resolved.status, 0, `${resolved.stderr}\n${resolved.stdout}`);
      const task = taskRow(s);
      assert.match(task.description, /Local change/);
      assert.match(task.description, /Remote change/);
      mergeValues.push(task.description);
      const conflictRow = s.db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(conflict.id);
      assert.equal(conflictRow.status, 'resolved');
      assert.equal(conflictRow.resolution, 'merged');
      if (extraNote.length) assert.equal(conflictRow.note, 'combined');
      const outbox = outboxRows(s);
      assert.equal(outbox.length, 1);
      assert.equal(outbox[0].operation, 'update_fields');
      assert.equal(JSON.parse(outbox[0].payload).summary, task.description);
      assert.equal(linkRow(s).sync_state, 'linked');

      await pullIssues(s, jiraIssue({ summary: 'Remote change', status: 'In Progress', updated: 'v2' }), { now: T0 + 1000 });
      assert.equal(taskRow(s).description, task.description);
      assert.equal(conflictRows(s, { all: false }).length, 0);
      assert.equal(outboxRows(s).length, 1);
    } finally {
      s.cleanup();
    }
  }
  assert.equal(mergeValues[0], mergeValues[1], 'merge must be deterministic');

  const status = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(status, {
      description: 'Gated work',
      status: 'in_progress',
      tddRequired: 1,
      tags: ['code'],
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
    });
    await pullIssues(status, jiraIssue({ summary: 'Gated work', status: 'Done', category: 'Done', updated: 'v2' }));
    const conflict = conflictRows(status, { all: false })[0];
    const failed = cliJson(status, ['tracker', 'resolve', String(conflict.id), '--merge']);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /merge.*description|status.*merge|not mergeable/i);
    assert.equal(taskRow(status).status, 'in_progress');
    assert.equal(conflictRows(status, { all: false }).length, 1);
    assert.equal(outboxRows(status).length, 0);
  } finally {
    status.cleanup();
  }
});

test('push updates snapshot and next pull has no false conflict or echo outbox', async () => {
  const s = sandbox({ direction: 'both' });
  try {
    seedLinkedTask(s, {
      description: 'Old desc',
      status: 'in_progress',
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
      remoteVersion: 'v1',
    });

    s.db.prepare("UPDATE tasks SET description = ?, updated_at = ?, revision = revision + 1 WHERE id = 'TRK-1'")
      .run('New desc', T0);
    const changedTask = taskRow(s);
    const enqueued = enqueueTrackerEvent(s.db, changedTask, 'updated', { now: T0 });
    assert.equal(enqueued.length, 1);
    assert.equal(outboxRows(s).length, 1);

    const pushDescFetch = fakeFetch((call) => {
      if (call.method === 'PUT' && call.path === '/rest/api/2/issue/EXT-1') {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const pushDesc = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'push',
      limit: 10,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl: pushDescFetch },
    });
    assert.equal(pushDesc.done, 1);
    assert.equal(pushDesc.failed, 0);
    let link = linkRow(s);
    let snap = parseSnapshot(link);
    assert.equal(snap.base.local.description, 'New desc');
    assert.equal(snap.base.remote.description, 'New desc');
    assert.equal(snap.base.local.status, 'in_progress');
    assert.equal(snap.base.remote.status, 'In Progress');
    assert.ok(link.remote_version);
    assert.notEqual(link.remote_version, 'v1');
    assert.equal(outboxRows(s).length, 1);

    await pullIssues(s, jiraIssue({
      summary: 'New desc', status: 'In Progress', category: 'In Progress', updated: 'v2',
    }), { now: T0 + 2000 });
    assert.equal(conflictRows(s).length, 0, 'pull after push must not create false conflict');
    assert.equal(taskRow(s).description, 'New desc');
    assert.equal(outboxRows(s).length, 1, 'pull after push must not add echo outbox');

    tasks.setTaskStatus(s.db, { project: s.project, taskId: 'TRK-1', status: 'blocked' });
    assert.equal(taskRow(s).status, 'blocked');
    const opsBeforeStatusPush = outboxRows(s);
    assert.equal(opsBeforeStatusPush.length, 2);
    assert.equal(opsBeforeStatusPush[1].operation, 'transition');

    const pushStatusFetch = fakeFetch((call) => {
      if (call.method === 'GET' && call.path === '/rest/api/2/issue/EXT-1/transitions') {
        return json({ transitions: [{ id: '4', name: 'Blocked', to: { id: '4', name: 'Blocked' } }] });
      }
      if (call.method === 'POST' && call.path === '/rest/api/2/issue/EXT-1/transitions') {
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const pushNow = Date.now() + 60_000;
    const pushStatus = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'push',
      limit: 10,
      now: pushNow,
      deps: { ...s.deps, fetchImpl: pushStatusFetch },
    });
    assert.equal(pushStatus.done, 1);
    assert.equal(pushStatus.failed, 0);
    link = linkRow(s);
    snap = parseSnapshot(link);
    assert.equal(snap.base.local.status, 'blocked');
    assert.equal(snap.base.remote.status, 'Blocked');

    await pullIssues(s, jiraIssue({
      summary: 'New desc', status: 'Blocked', category: 'Indeterminate', updated: 'v3',
    }), { now: pushNow + 1000 });
    assert.equal(taskRow(s).status, 'blocked');
    assert.equal(conflictRows(s).length, 0, 'status push follow-up pull must not conflict');
    const rows = outboxRows(s);
    assert.equal(rows.length, 2, 'follow-up pull must not add echo operations');
    assert.equal(rows.every((row) => row.status === 'done'), true);
  } finally {
    s.cleanup();
  }
});

test('secrets are redacted in conflicts output and resolve errors', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Local edit',
      status: 'in_progress',
      localDesc: 'Base text',
      remoteDesc: 'Base text',
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
    });
    await pullIssues(s, jiraIssue({
      summary: `Remote ${TOKEN} edit`, status: 'In Progress', category: 'In Progress', updated: 'v2',
    }));
    const conflict = conflictRows(s, { all: false })[0];
    assert.ok(conflict.remote_value.includes(TOKEN));

    const jsonOut = cliJson(s, ['tracker', 'conflicts', '--project', 'TRK']);
    assert.equal(jsonOut.status, 0, jsonOut.stderr);
    assert.ok(!jsonOut.stdout.includes(TOKEN), 'conflicts JSON leaked secret');
    assert.ok(!jsonOut.stderr.includes(TOKEN), 'conflicts JSON stderr leaked secret');
    assert.match(jsonOut.stdout, /\[REDACTED\]/);

    const textOut = runCli(s, ['tracker', 'conflicts', '--project', 'TRK']);
    assert.equal(textOut.status, 0, textOut.stderr);
    assert.ok(!textOut.stdout.includes(TOKEN), 'conflicts text leaked secret');
    assert.ok(!textOut.stderr.includes(TOKEN), 'conflicts text stderr leaked secret');

    const resolved = cliJson(s, ['tracker', 'resolve', String(conflict.id), '--merge']);
    assert.equal(resolved.status, 0, resolved.stderr);
    assert.ok(!resolved.stdout.includes(TOKEN), 'resolve output leaked secret');
    assert.ok(!resolved.stderr.includes(TOKEN), 'resolve stderr leaked secret');

    const failed = cliJson(s, ['tracker', 'resolve', String(conflict.id), '--remote']);
    assert.notEqual(failed.status, 0);
    assert.ok(!failed.stdout.includes(TOKEN), 'resolve error stdout leaked secret');
    assert.ok(!failed.stderr.includes(TOKEN), 'resolve error stderr leaked secret');
  } finally {
    s.cleanup();
  }
});

test('legacy link without snapshot is handled safely and gated close is still blocked', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(s, {
      description: 'Legacy local',
      status: 'in_progress',
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
      snapshotJson: '{}',
    });
    await pullIssues(s, jiraIssue({ summary: 'Legacy remote', status: 'In Progress', category: 'In Progress', updated: 'v2' }));
    const task = taskRow(s);
    assert.equal(task.description, 'Legacy local');
    assert.equal(task.status, 'in_progress');
    assert.equal(conflictRows(s).length, 0);
    assert.equal(outboxRows(s).length, 0);
    const link = linkRow(s);
    const snap = parseSnapshot(link);
    assert.equal(link.remote_version, 'v2');
    assert.equal(snap.base.local.description, 'Legacy local');
    assert.equal(snap.base.remote.description, 'Legacy remote');
    assert.equal(snap.base.local.status, 'in_progress');
    assert.equal(snap.base.remote.status, 'In Progress');
  } finally {
    s.cleanup();
  }

  const gated = sandbox({ direction: 'pull' });
  try {
    seedLinkedTask(gated, {
      description: 'Legacy gated',
      status: 'in_progress',
      tddRequired: 1,
      tags: ['code'],
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
      snapshotJson: '{}',
    });
    await pullIssues(gated, jiraIssue({ summary: 'Legacy gated', status: 'Done', category: 'Done', updated: 'v2' }));
    assert.equal(taskRow(gated).status, 'in_progress');
    const conflicts = conflictRows(gated, { all: false });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].type, 'remote_closed');
    assert.equal(conflicts[0].field, 'status');
    assert.equal(conflicts[0].remote_value, 'Done');
    assert.equal(outboxRows(gated).length, 0);
  } finally {
    gated.cleanup();
  }
});

test('T-12 legacy import snapshot is migrated and detects concurrent description edits', async () => {
  const s = sandbox({ direction: 'pull' });
  try {
    const oldSnapshot = JSON.stringify({
      external_id: '10001',
      external_key: 'EXT-1',
      summary: 'Base text',
      description: 'Jira description',
      status: { id: '3', name: 'In Progress', category: 'In Progress' },
      labels: ['backend'],
      updated: 'v1',
    });
    seedLinkedTask(s, {
      description: 'Local edit',
      status: 'in_progress',
      localStatus: 'in_progress',
      remoteStatus: 'In Progress',
      snapshotJson: oldSnapshot,
    });
    await pullIssues(s, jiraIssue({ summary: 'Remote edit', status: 'In Progress', category: 'In Progress', updated: 'v2' }));
    assert.equal(taskRow(s).description, 'Local edit');
    const conflicts = conflictRows(s, { all: false });
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].field, 'description');
    assert.equal(conflicts[0].local_value, 'Local edit');
    assert.equal(conflicts[0].remote_value, 'Remote edit');
    assert.equal(outboxRows(s).length, 0);
  } finally {
    s.cleanup();
  }
});
