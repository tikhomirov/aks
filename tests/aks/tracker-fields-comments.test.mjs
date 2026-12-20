import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { addTrackerAccount, bindTrackerProject } from '../../src/aks/integrations/tracker.mjs';
import { createTrackerAdapter } from '../../src/aks/integrations/registry.mjs';
import { enqueueTrackerEvent } from '../../src/aks/integrations/outbox.mjs';
import * as mapping from '../../src/aks/integrations/mapping.mjs';
import * as configModule from '../../src/aks/integrations/config.mjs';
import * as pullModule from '../../src/aks/integrations/pull.mjs';
import * as sync from '../../src/aks/integrations/sync.mjs';
import * as tasks from '../../src/aks/tasks.mjs';

const T0 = 1_700_000_000_000;
const PUSH_NOW = 5_000_000_000_000;
const TOKEN = 'pat-fields-comments-secret-abcdef123456';
const COMMENT_TOKEN = 'ghp_secretvalue1234567890abcdef';
const BASE = 'https://jira.example.com';

function json(body, status = 200, statusText = null) {
  return new Response(JSON.stringify(body), {
    status,
    statusText: statusText ?? undefined,
    headers: { 'content-type': 'application/json' },
  });
}

function jiraIssue({
  id = '10001',
  key = 'EXT-7',
  summary = 'Task',
  description = 'Remote description',
  status = 'To Do',
  statusId = null,
  category = 'To Do',
  categoryKey = null,
  priority = null,
  assignee = null,
  resolution = null,
  labels = ['backend'],
  updated = '2026-01-01T10:00:00.000+0000',
} = {}) {
  const statusCategory = category || categoryKey
    ? {
      ...(category ? { name: category } : {}),
      ...(categoryKey ? { key: categoryKey } : {}),
    }
    : undefined;
  return {
    id,
    key,
    fields: {
      summary,
      description,
      status: { id: statusId, name: status, ...(statusCategory ? { statusCategory } : {}) },
      ...(priority ? { priority } : {}),
      ...(assignee ? { assignee } : {}),
      ...(resolution ? { resolution } : {}),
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
    const parsed = new URL(String(url));
    const method = String(init.method ?? 'GET').toUpperCase();
    const entry = {
      url: String(url),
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

function sandbox({ direction = 'push', config = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-fields-comments-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ name: 'fields-comments-demo' }));
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Fields Comments Demo', 'TRK', T0, T0);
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
  });
  const binding = db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(bound.binding.id);
  if (config !== null) {
    db.prepare('UPDATE tracker_projects SET config = ? WHERE id = ?').run(JSON.stringify(config), binding.id);
  }
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome, JIRA_PAT: TOKEN };
  return {
    root,
    home,
    aksHome,
    projectDir,
    p,
    db,
    project,
    binding,
    env,
    deps: { p, env },
    cleanup() {
      try { db.close(); } catch { /* closed */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function setConfig(s, config) {
  s.db.prepare('UPDATE tracker_projects SET config = ? WHERE id = ?').run(JSON.stringify(config), s.binding.id);
}

function insertTask(s, id, {
  number = Number(String(id).split('-')[1]) || 1,
  description = 'Tracked task',
  status = 'in_progress',
  role = 'implementer',
  assignee = 'agent-1',
  kind = 'docs',
  tags = ['docs'],
} = {}) {
  s.db.prepare(`INSERT INTO tasks(
      id, project_id, number, description, role, assignee, kind, status, tags,
      tdd_required, dor, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    id,
    s.project.id,
    number,
    description,
    role,
    assignee,
    kind,
    status,
    JSON.stringify(tags),
    0,
    '{}',
    T0,
    T0,
  );
  return s.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
}

function memoryRows(s, prefix = 'jira.comment.') {
  return s.db.prepare('SELECT * FROM memories WHERE key LIKE ? ORDER BY key').all(`${prefix}%`);
}

function adapter(fetchImpl) {
  return createTrackerAdapter({
    account: {
      id: 'jira-main',
      provider: 'jira',
      base_url: BASE,
      auth_kind: 'pat',
      secret_ref: 'JIRA_PAT',
      config: '{}',
    },
    secret: TOKEN,
    fetchImpl,
    retries: 0,
  });
}

test('unit pull status ID mapping takes priority over localized names and preserves fallbacks', () => {
  assert.equal(typeof mapping.resolvePullStatus, 'function');
  const byIdConfig = { status: { pullById: { '3': 'in_progress' } } };
  assert.equal(mapping.resolvePullStatus(byIdConfig, 'В работе', 'In Progress', '3'), 'in_progress');
  assert.equal(mapping.resolvePullStatus(byIdConfig, 'Done', 'Done', '3'), 'in_progress', 'ID mapping must override names');

  const pullIdConfig = { status: { pull: { '4': 'blocked' } } };
  assert.equal(mapping.resolvePullStatus(pullIdConfig, 'В работе', 'In Progress', '4'), 'blocked');

  assert.equal(mapping.resolvePullStatus({ status: { pull: { Review: 'in_progress' } } }, 'Review'), 'in_progress');
  assert.equal(mapping.resolvePullStatus({}, 'To Do'), 'planned');
  assert.equal(mapping.resolvePullStatus({}, 'In Progress'), 'in_progress');
  assert.equal(mapping.resolvePullStatus({}, 'Blocked'), 'blocked');
  assert.equal(mapping.resolvePullStatus({}, 'Done'), 'done');
  assert.equal(mapping.resolvePullStatus({}, 'Unknown', 'new'), 'planned');
  assert.equal(mapping.resolvePullStatus({}, 'Unknown', 'indeterminate'), 'in_progress');
  assert.equal(mapping.resolvePullStatus({}, 'Unknown', 'done'), 'done');
  assert.equal(mapping.resolvePullStatus({}, 'В работе', 'In Progress'), 'in_progress');
  assert.equal(mapping.resolvePullStatus({}, 'В работе', null, '3'), null);
});

test('unit config validation accepts pullById, assignee policies, priority and comments policy', () => {
  assert.equal(typeof configModule.validateIntegrationsConfig, 'function');
  const valid = [
    'version: 1',
    'trackers:',
    '  - id: jira-main',
    '    provider: jira',
    '    account: jira-main',
    '    project: PROJ',
    '    direction: both',
    '    status:',
    '      push:',
    '        in_progress: "In Progress"',
    '      pull:',
    '        "To Do": planned',
    '      pullById:',
    '        "3": in_progress',
    '        "4": blocked',
    '      transitions:',
    '        in_progress: "21"',
    '    fields:',
    '      assignee: map',
    '      assignee_map:',
    '        agent-1: jsmith',
    '        agent-2:',
    '          id: "u-42"',
    '      owner:',
    '        name: project-owner',
    '      priority: High',
    '    sync:',
    '      comments: pull',
  ].join('\n');
  const ok = configModule.validateIntegrationsConfig(valid);
  assert.equal(ok.ok, true, ok.errors.join('; '));

  for (const policy of ['none', 'map', 'owner']) {
    const result = configModule.validateIntegrationsConfig(valid.replace('assignee: map', `assignee: ${policy}`));
    assert.equal(result.ok, true, result.errors.join('; '));
  }

  const flatComments = configModule.validateIntegrationsConfig(valid.replace('    sync:\n      comments: pull', '    comments: pull'));
  assert.equal(flatComments.ok, true, flatComments.errors.join('; '));

  const badComments = configModule.validateIntegrationsConfig(valid.replace('comments: pull', 'comments: push'));
  assert.equal(badComments.ok, false);
  assert.match(badComments.errors.join('\n'), /comments/i);

  const badAssignee = configModule.validateIntegrationsConfig(valid.replace('assignee: map', 'assignee: auto'));
  assert.equal(badAssignee.ok, false);
  assert.match(badAssignee.errors.join('\n'), /assignee/i);

  const badMap = configModule.validateIntegrationsConfig(valid.replace('      assignee_map:\n        agent-1: jsmith\n        agent-2:\n          id: "u-42"', '      assignee_map: [agent-1]'));
  assert.equal(badMap.ok, false);
  assert.match(badMap.errors.join('\n'), /assignee_map/i);

  const badStatus = configModule.validateIntegrationsConfig(valid.replace('"3": in_progress', '"3": mystery'));
  assert.equal(badStatus.ok, false);
  assert.match(badStatus.errors.join('\n'), /pullById/i);

  const badPullById = configModule.validateIntegrationsConfig(valid.replace('      pullById:\n        "3": in_progress\n        "4": blocked', '      pullById: [3]'));
  assert.equal(badPullById.ok, false);
  assert.match(badPullById.errors.join('\n'), /pullById/i);

  const badPriority = configModule.validateIntegrationsConfig(valid.replace('priority: High', 'priority: 5'));
  assert.equal(badPriority.ok, false);
  assert.match(badPriority.errors.join('\n'), /priority/i);
});

test('unit assignee and comments helpers implement policy semantics', () => {
  assert.equal(typeof mapping.resolvePushAssignee, 'function');
  assert.equal(typeof pullModule.resolveCommentsPolicy, 'function');

  assert.equal(mapping.resolvePushAssignee({}, { assignee: 'agent-1' }), null);
  assert.equal(mapping.resolvePushAssignee({ fields: { assignee: 'none', owner: 'owner-login' } }, { assignee: 'agent-1' }), null);

  const mapConfig = {
    fields: {
      assignee: 'map',
      assignee_map: {
        'agent-1': 'jsmith',
        'agent-2': { id: 'u-42' },
        verifier: 'verifier-human',
      },
    },
  };
  assert.deepEqual(mapping.resolvePushAssignee(mapConfig, { assignee: 'agent-1', role: 'implementer' }), { name: 'jsmith' });
  assert.deepEqual(mapping.resolvePushAssignee(mapConfig, { assignee: 'agent-2' }), { id: 'u-42' });
  assert.equal(mapping.resolvePushAssignee(mapConfig, { assignee: 'unmapped' }), null);
  assert.equal(mapping.resolvePushAssignee(mapConfig, { assignee: null, role: 'verifier' }), null, 'role verifier must never be auto-assigned');

  assert.deepEqual(mapping.resolvePushAssignee({ fields: { assignee: 'owner', owner: 'owner-login' } }, { assignee: 'agent-1' }), { name: 'owner-login' });
  assert.deepEqual(
    mapping.resolvePushAssignee({ fields: { assignee: 'owner', owner: { accountId: 'acc-9' } } }, { role: 'verifier' }),
    { accountId: 'acc-9' },
  );
  assert.equal(mapping.resolvePushAssignee({ fields: { assignee: 'owner' } }, { assignee: 'agent-1' }), null);

  assert.equal(pullModule.resolveCommentsPolicy({}), 'off');
  assert.equal(pullModule.resolveCommentsPolicy({ comments: 'pull' }), 'pull');
  assert.equal(pullModule.resolveCommentsPolicy({ sync: { comments: 'pull' } }), 'pull');
  assert.equal(pullModule.resolveCommentsPolicy({ config: '{"sync":{"comments":"off"}}' }), 'off');
  assert.throws(() => pullModule.resolveCommentsPolicy({ sync: { comments: 'push' } }), /comments/i);
});

test('jira issue normalization and listComments contract with redacted errors', async () => {
  assert.equal(typeof mapping.resolvePullStatus, 'function');
  const issue = jiraIssue({
    status: 'В работе',
    statusId: '3',
    category: 'In Progress',
    categoryKey: 'indeterminate',
    priority: { id: '2', name: 'High' },
    assignee: { name: 'alice', key: 'JIRAUSER1', displayName: 'Alice' },
    resolution: { id: '1', name: 'Done' },
  });
  const commentsPayload = {
    startAt: 2,
    maxResults: 10,
    total: 3,
    comments: [
      {
        id: '9001',
        author: { name: 'alice', displayName: 'Alice A', accountId: 'acc-1' },
        body: 'Looks good',
        created: '2026-01-02T03:04:05.000+0000',
        updated: '2026-01-02T03:05:05.000+0000',
      },
    ],
  };
  const { calls, fetchImpl } = (() => {
    const calls = [];
    const fn = fakeFetch((call) => {
      if (call.path === '/rest/api/2/issue/PROJ-7') return json(issue);
      if (call.path === '/rest/api/2/issue/PROJ-7/comment') return json(commentsPayload);
      return json({ errorMessages: ['unexpected'] }, 500);
    });
    const wrapped = async (url, init) => {
      calls.push({ url, init });
      return fn(url, init);
    };
    wrapped.calls = fn.calls;
    return { calls, fetchImpl: wrapped };
  })();

  const jira = adapter(fetchImpl);
  const normalized = await jira.getIssue({ issueKey: 'PROJ-7' });
  assert.deepEqual(normalized.status, {
    id: '3',
    name: 'В работе',
    category: 'In Progress',
    categoryKey: 'indeterminate',
  });
  assert.deepEqual(normalized.priority, { id: '2', name: 'High' });
  assert.equal(normalized.assignee.name, 'alice');
  assert.equal(normalized.assignee.identity, 'JIRAUSER1');
  assert.equal(normalized.assignee.accountId, 'JIRAUSER1');
  assert.deepEqual(normalized.resolution, { id: '1', name: 'Done' });

  assert.equal(typeof jira.listComments, 'function');
  const listed = await jira.listComments({ issueKey: 'PROJ-7', startAt: 2, maxResults: 10 });
  const commentCall = calls[calls.length - 1];
  const commentUrl = new URL(commentCall.url);
  assert.equal(commentCall.init.method, 'GET');
  assert.equal(commentUrl.pathname, '/rest/api/2/issue/PROJ-7/comment');
  assert.equal(commentUrl.searchParams.get('startAt'), '2');
  assert.equal(commentUrl.searchParams.get('maxResults'), '10');
  assert.equal(commentCall.init.headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(listed.total, 3);
  assert.equal(listed.startAt, 2);
  assert.equal(listed.maxResults, 10);
  assert.equal(listed.comments.length, 1);
  assert.equal(listed.comments[0].id, '9001');
  assert.equal(listed.comments[0].issueKey, 'PROJ-7');
  assert.equal(listed.comments[0].body, 'Looks good');
  assert.equal(listed.comments[0].created, '2026-01-02T03:04:05.000+0000');
  assert.equal(listed.comments[0].updated, '2026-01-02T03:05:05.000+0000');
  assert.equal(listed.comments[0].author.name, 'alice');
  assert.equal(listed.comments[0].author.accountId, 'acc-1');
  assert.match(listed.comments[0].url, /\/browse\/PROJ-7\?focusedCommentId=9001$/);

  const expected = [
    [400, /bad request/i],
    [401, /authentication failed/i],
    [403, /access denied/i],
    [404, /not found/i],
  ];
  for (const [status, pattern] of expected) {
    const failing = adapter(async () => json({ errorMessages: [`denied ${TOKEN}`] }, status, `Failure ${TOKEN}`));
    await assert.rejects(failing.listComments({ issueKey: 'PROJ-7' }), (error) => {
      assert.equal(error.status, status);
      assert.match(error.message, pattern);
      assert.ok(!error.message.includes(TOKEN), `token leaked in HTTP ${status}: ${error.message}`);
      return true;
    });
  }
});

test('pull maps localized status through status.pullById on linked task', async () => {
  const s = sandbox({ direction: 'pull', config: { import: 'backlog', status: { pullById: { '3': 'in_progress' } } } });
  try {
    const todo = jiraIssue({ id: '10001', key: 'EXT-7', status: 'To Do', statusId: '1', category: 'To Do', updated: '2026-01-01T10:00:00.000+0000' });
    const fetchFirst = fakeFetch(() => json(searchResult([todo])));
    const first = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl: fetchFirst },
    });
    assert.equal(first.imported, 1);
    assert.equal(tasks.getTask(s.db, s.project, 'TRK-1').status, 'planned');

    const localized = jiraIssue({
      id: '10001',
      key: 'EXT-7',
      status: 'В работе',
      statusId: '3',
      category: 'Done',
      categoryKey: 'done',
      updated: '2026-01-01T10:05:00.000+0000',
    });
    const fetchSecond = fakeFetch(() => json(searchResult([localized])));
    const second = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl: fetchSecond },
    });
    assert.equal(second.pull.updated, 1);
    const task = tasks.getTask(s.db, s.project, 'TRK-1');
    assert.equal(task.status, 'in_progress');
    assert.equal(task.tracker_links[0].sync_state, 'linked');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM tracker_conflicts').get().n, 0);
  } finally {
    s.cleanup();
  }
});

test('pull with localized status without mapping falls back to category or stays unchanged', async () => {
  const s = sandbox({ direction: 'pull', config: { import: 'backlog' } });
  try {
    const firstIssue = jiraIssue({ id: '10001', key: 'EXT-7', summary: 'First', status: 'To Do', statusId: '1', category: 'To Do', updated: '2026-01-01T10:00:00.000+0000' });
    const secondIssue = jiraIssue({ id: '10002', key: 'EXT-8', summary: 'Second', status: 'To Do', statusId: '1', category: 'To Do', updated: '2026-01-01T10:01:00.000+0000' });
    const firstFetch = fakeFetch(() => json(searchResult([firstIssue, secondIssue])));
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl: firstFetch },
    });
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, 2);

    const fallbackUnknown = jiraIssue({
      id: '10001',
      key: 'EXT-7',
      summary: 'First',
      status: 'В работе',
      statusId: '3',
      category: null,
      categoryKey: null,
      updated: '2026-01-01T10:05:00.000+0000',
    });
    const fallbackCategory = jiraIssue({
      id: '10002',
      key: 'EXT-8',
      summary: 'Second',
      status: 'В работе',
      statusId: '3',
      category: 'In Progress',
      categoryKey: null,
      updated: '2026-01-01T10:06:00.000+0000',
    });
    const secondFetch = fakeFetch(() => json(searchResult([fallbackUnknown, fallbackCategory])));
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl: secondFetch },
    });
    assert.equal(result.imported, 0);
    const firstTask = tasks.getTask(s.db, s.project, 'TRK-1');
    const secondTask = tasks.getTask(s.db, s.project, 'TRK-2');
    assert.equal(firstTask.status, 'planned', 'unmapped localized status without category must not crash or change status');
    assert.equal(secondTask.status, 'in_progress', 'category fallback must still map In Progress');
    assert.equal(s.db.prepare('SELECT cursor FROM tracker_projects WHERE id = ?').get(s.binding.id).cursor, '2026-01-01T10:06:00.000+0000');
  } finally {
    s.cleanup();
  }
});

test('push assignee none omits assignee and owner policy sends configured owner', async () => {
  const none = sandbox({ direction: 'push', config: { fields: { assignee: 'none', owner: 'owner-login' } } });
  const owner = sandbox({ direction: 'push', config: { fields: { assignee: 'owner', owner: { name: 'project-owner' } } } });
  try {
    for (const [s, expected] of [[none, null], [owner, { name: 'project-owner' }]]) {
      const task = insertTask(s, 'TRK-1', { assignee: 'agent-1', role: 'implementer' });
      enqueueTrackerEvent(s.db, task, 'created', { to: 'in_progress' });
      const fetchImpl = fakeFetch((call) => {
        if (call.method === 'POST' && call.path === '/rest/api/2/issue') return json({ id: '1001', key: 'EXT-1' });
        throw new Error(`unexpected ${call.method} ${call.path}`);
      });
      const result = await sync.syncProject(s.db, {
        project: s.project,
        direction: 'push',
        limit: 5,
        now: PUSH_NOW,
        deps: { ...s.deps, fetchImpl },
      });
      assert.equal(result.done, 1, JSON.stringify(result));
      const createCall = fetchImpl.calls.find((call) => call.method === 'POST' && call.path === '/rest/api/2/issue');
      assert.ok(createCall);
      if (expected) assert.deepEqual(createCall.body.fields.assignee, expected);
      else assert.equal(Object.hasOwn(createCall.body.fields, 'assignee'), false, 'none must not send Jira assignee');
      const link = s.db.prepare('SELECT * FROM task_tracker_links WHERE task_id = ?').get('TRK-1');
      assert.ok(link);
    }
  } finally {
    none.cleanup();
    owner.cleanup();
  }
});

test('push assignee map applies to create and update and drops unmapped safe', async () => {
  const s = sandbox({
    direction: 'push',
    config: {
      fields: {
        assignee: 'map',
        assignee_map: {
          'agent-1': 'jsmith',
          'agent-2': { id: 'u-42' },
        },
      },
    },
  });
  try {
    const task = insertTask(s, 'TRK-1', { assignee: 'agent-1', role: 'implementer' });
    enqueueTrackerEvent(s.db, task, 'created', { to: 'in_progress' });

    const createFetch = fakeFetch((call) => {
      if (call.method === 'POST' && call.path === '/rest/api/2/issue') return json({ id: '1001', key: 'EXT-1' });
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'push',
      limit: 5,
      now: PUSH_NOW,
      deps: { ...s.deps, fetchImpl: createFetch },
    });
    const createBody = createFetch.calls.find((call) => call.method === 'POST').body;
    assert.deepEqual(createBody.fields.assignee, { name: 'jsmith' });

    tasks.taskAssign(s.db, { project: s.project, taskId: 'TRK-1', assignee: 'agent-2' });
    const mappedUpdate = fakeFetch((call) => {
      if (call.method === 'PUT' && call.path === '/rest/api/2/issue/EXT-1') return new Response(null, { status: 204 });
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'push',
      limit: 5,
      now: PUSH_NOW + 1000,
      deps: { ...s.deps, fetchImpl: mappedUpdate },
    });
    const mappedPut = mappedUpdate.calls.find((call) => call.method === 'PUT');
    assert.deepEqual(mappedPut.body.fields.assignee, { id: 'u-42' });

    tasks.taskAssign(s.db, { project: s.project, taskId: 'TRK-1', assignee: 'unmapped-agent' });
    const unmappedUpdate = fakeFetch((call) => {
      if (call.method === 'PUT' && call.path === '/rest/api/2/issue/EXT-1') return new Response(null, { status: 204 });
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'push',
      limit: 5,
      now: PUSH_NOW + 2000,
      deps: { ...s.deps, fetchImpl: unmappedUpdate },
    });
    assert.equal(result.done, 1);
    const unmappedPut = unmappedUpdate.calls.find((call) => call.method === 'PUT');
    assert.equal(Object.hasOwn(unmappedPut.body.fields, 'assignee'), false, 'unmapped assignee must be omitted safely');
  } finally {
    s.cleanup();
  }
});

test('pull ignores remote assignee and never overwrites AKS task assignee', async () => {
  const s = sandbox({
    direction: 'pull',
    config: {
      import: 'backlog',
      fields: {
        assignee: 'map',
        assignee_map: { 'agent-1': 'jsmith' },
      },
    },
  });
  try {
    const remote = jiraIssue({
      id: '10001',
      key: 'EXT-7',
      assignee: { name: 'human-manager', displayName: 'Manager' },
      updated: '2026-01-01T10:00:00.000+0000',
    });
    const fetchFirst = fakeFetch(() => json(searchResult([remote])));
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl: fetchFirst },
    });
    assert.equal(tasks.getTask(s.db, s.project, 'TRK-1').assignee, null);

    tasks.taskAssign(s.db, { project: s.project, taskId: 'TRK-1', assignee: 'local-agent' });
    const remoteUpdated = jiraIssue({
      id: '10001',
      key: 'EXT-7',
      assignee: { name: 'other-human' },
      updated: '2026-01-01T10:05:00.000+0000',
    });
    const fetchSecond = fakeFetch(() => json(searchResult([remoteUpdated])));
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl: fetchSecond },
    });
    assert.equal(tasks.getTask(s.db, s.project, 'TRK-1').assignee, 'local-agent');
  } finally {
    s.cleanup();
  }
});

test('priority stays deferred: no tasks column, pull tolerates it, push never sends it', async () => {
  const columns = openMemory({ p: paths({ home: path.join(os.tmpdir(), `aks-priority-cols-${process.pid}-${Date.now()}`) }) });
  try {
    const names = columns.prepare('PRAGMA table_info(tasks)').all().map((row) => row.name);
    assert.equal(names.includes('priority'), false, 'tasks must not get a priority column');
  } finally {
    columns.close();
  }

  const pullS = sandbox({ direction: 'pull', config: { import: 'backlog', fields: { priority: 'High' } } });
  const pushS = sandbox({ direction: 'push', config: { fields: { priority: 'High' } } });
  try {
    const remote = jiraIssue({
      id: '10001',
      key: 'EXT-7',
      priority: { id: '2', name: 'High' },
      updated: '2026-01-01T10:00:00.000+0000',
    });
    const pullFetch = fakeFetch(() => json(searchResult([remote])));
    const pulled = await sync.syncProject(pullS.db, {
      project: pullS.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...pullS.deps, fetchImpl: pullFetch },
    });
    assert.equal(pulled.imported, 1);
    const row = pullS.db.prepare('SELECT * FROM tasks WHERE id = ?').get('TRK-1');
    assert.equal(Object.hasOwn(row, 'priority'), false);

    const task = insertTask(pushS, 'TRK-1');
    enqueueTrackerEvent(pushS.db, task, 'created', { to: 'in_progress' });
    const pushFetch = fakeFetch((call) => {
      if (call.method === 'POST' && call.path === '/rest/api/2/issue') return json({ id: '1001', key: 'EXT-1' });
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const pushed = await sync.syncProject(pushS.db, {
      project: pushS.project,
      direction: 'push',
      limit: 5,
      now: PUSH_NOW,
      deps: { ...pushS.deps, fetchImpl: pushFetch },
    });
    assert.equal(pushed.done, 1);
    const createBody = pushFetch.calls.find((call) => call.method === 'POST').body;
    assert.equal(Object.hasOwn(createBody.fields, 'priority'), false, 'priority must not be pushed');
  } finally {
    pullS.cleanup();
    pushS.cleanup();
  }
});

test('pull comments off or missing policy makes zero comments HTTP and writes no memory', async () => {
  for (const config of [{ import: 'backlog' }, { import: 'backlog', sync: { comments: 'off' } }]) {
    const s = sandbox({ direction: 'pull', config });
    try {
      const issue = jiraIssue({ id: '10001', key: 'EXT-7', updated: '2026-01-01T10:00:00.000+0000' });
      const fetchImpl = fakeFetch((call) => {
        if (call.path === '/rest/api/2/search') return json(searchResult([issue]));
        if (call.path.endsWith('/comment')) throw new Error('comments endpoint must not be called when off');
        throw new Error(`unexpected ${call.method} ${call.path}`);
      });
      const result = await sync.syncProject(s.db, {
        project: s.project,
        direction: 'pull',
        limit: 10,
        now: T0,
        deps: { ...s.deps, fetchImpl },
      });
      assert.equal(result.imported, 1);
      assert.equal(fetchImpl.calls.some((call) => call.path.endsWith('/comment')), false);
      assert.equal(fetchImpl.calls.length, 1);
      assert.equal(memoryRows(s).length, 0);
    } finally {
      s.cleanup();
    }
  }
});

test('pull comments policy saves Jira comments to task-scoped memory with redaction', async () => {
  const s = sandbox({ direction: 'pull', config: { import: 'backlog', sync: { comments: 'pull' } } });
  try {
    const issue = jiraIssue({ id: '10001', key: 'EXT-7', summary: 'Comment host', updated: '2026-01-01T10:00:00.000+0000' });
    const fetchImpl = fakeFetch((call) => {
      if (call.path === '/rest/api/2/search') return json(searchResult([issue]));
      if (call.path === '/rest/api/2/issue/EXT-7/comment') {
        return json({
          startAt: 0,
          maxResults: 50,
          total: 2,
          comments: [
            {
              id: '9001',
              author: { name: 'alice', displayName: 'Alice', accountId: 'acc-1' },
              body: `Please check ${COMMENT_TOKEN} before merge`,
              created: '2026-01-02T03:04:05.000+0000',
              updated: '2026-01-02T03:05:05.000+0000',
            },
            {
              id: '9002',
              author: { name: 'bob', displayName: 'Bob' },
              body: 'Second note',
              created: '2026-01-02T04:04:05.000+0000',
              updated: '2026-01-02T04:04:05.000+0000',
            },
          ],
        });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.imported, 1);
    assert.equal(fetchImpl.calls.every((call) => call.method === 'GET'), true, 'comments import must be read-only');
    assert.equal(fetchImpl.calls.some((call) => call.path === '/rest/api/2/issue/EXT-7/comment'), true);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM tracker_outbox').get().n, 0);

    const rows = memoryRows(s);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].key, 'jira.comment.10001.9001');
    assert.equal(rows[1].key, 'jira.comment.10001.9002');
    assert.equal(rows[0].source, 'jira');
    assert.match(rows[0].source_ref, /focusedCommentId=9001$/);
    assert.equal(rows[0].scope, 'task');
    assert.equal(rows[0].project_id, s.project.id);
    assert.equal(rows[0].task_id, 'TRK-1');
    assert.equal(rows[0].type, 'reference');
    assert.match(rows[0].body, /Please check/);
    assert.ok(!rows[0].body.includes(COMMENT_TOKEN), 'comment token must be redacted in memory body');
    assert.match(rows[0].body, /\[REDACTED\]/);
    assert.equal(rows[1].body, 'Second note');
  } finally {
    s.cleanup();
  }
});

test('repeated poll and repeated comment id keep one memory and no conflicts', async () => {
  const s = sandbox({ direction: 'pull', config: { import: 'backlog', sync: { comments: 'pull' } } });
  try {
    const makeFetch = (commentBody, extraComments = []) => {
      const issue = jiraIssue({ id: '10001', key: 'EXT-7', summary: 'Repeat host', updated: '2026-01-01T10:00:00.000+0000' });
      return fakeFetch((call) => {
        if (call.path === '/rest/api/2/search') return json(searchResult([issue]));
        if (call.path === '/rest/api/2/issue/EXT-7/comment') {
          return json({
            comments: [
              { id: '9001', author: { name: 'alice' }, body: commentBody, created: '2026-01-02T03:04:05.000+0000' },
              ...extraComments,
            ],
          });
        }
        throw new Error(`unexpected ${call.method} ${call.path}`);
      });
    };
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl: makeFetch('Original body') },
    });
    assert.equal(memoryRows(s).length, 1);

    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 1000,
      deps: { ...s.deps, fetchImpl: makeFetch('Original body') },
    });
    await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 2000,
      deps: { ...s.deps, fetchImpl: makeFetch('Edited body same id') },
    });
    assert.equal(memoryRows(s).length, 1, 'same comment id must not create a second memory');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM memory_conflicts').get().n, 0);

    const third = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0 + 3000,
      deps: {
        ...s.deps,
        fetchImpl: makeFetch('Edited body same id', [
          { id: '9002', author: { name: 'bob' }, body: 'New comment', created: '2026-01-02T05:00:00.000+0000' },
        ]),
      },
    });
    assert.equal(third.imported, 0);
    const rows = memoryRows(s);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((row) => row.key), ['jira.comment.10001.9001', 'jira.comment.10001.9002']);
    const binding = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.equal(binding.cursor, '2026-01-01T10:00:00.000+0000');
  } finally {
    s.cleanup();
  }
});

test('comment errors for one issue do not fail pull and are redacted in result and binding', async () => {
  const s = sandbox({ direction: 'pull', config: { import: 'backlog', sync: { comments: 'pull' } } });
  try {
    const issues = [
      jiraIssue({ id: '10001', key: 'EXT-7', summary: 'Broken comments', updated: '2026-01-01T10:00:00.000+0000' }),
      jiraIssue({ id: '10002', key: 'EXT-8', summary: 'Malformed comments', updated: '2026-01-01T10:01:00.000+0000' }),
      jiraIssue({ id: '10003', key: 'EXT-9', summary: 'Good comments', updated: '2026-01-01T10:02:00.000+0000' }),
    ];
    const fetchImpl = fakeFetch((call) => {
      if (call.path === '/rest/api/2/search') return json(searchResult(issues));
      if (call.path === '/rest/api/2/issue/EXT-7/comment') {
        return json({ errorMessages: [`denied ${TOKEN}`] }, 404, `Not Found ${TOKEN}`);
      }
      if (call.path === '/rest/api/2/issue/EXT-8/comment') return json({ comments: 'not-an-array' });
      if (call.path === '/rest/api/2/issue/EXT-9/comment') {
        return json({
          comments: [
            { id: '9300', author: { name: 'alice' }, body: 'Good comment', created: '2026-01-02T03:04:05.000+0000' },
          ],
        });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.imported, 3, 'comment errors must not fail the pull binding');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n, 3);
    const rows = memoryRows(s);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key, 'jira.comment.10003.9300');
    assert.equal(rows[0].task_id, 'TRK-3');

    const errors = result.errors ?? result.pull?.errors ?? [];
    assert.ok(errors.length >= 2, 'comment errors must be reported');
    assert.ok(errors.some((entry) => entry.issue_key === 'EXT-7'));
    assert.ok(errors.some((entry) => entry.issue_key === 'EXT-8'));
    assert.ok(!JSON.stringify(result).includes(TOKEN), 'pull result must redact the token');
    const binding = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(s.binding.id);
    assert.ok(binding.last_error, 'comment errors must be recorded on the binding');
    assert.match(binding.last_error, /comment|not found|invalid/i);
    assert.ok(!binding.last_error.includes(TOKEN), 'binding last_error must redact the token');
    assert.equal(binding.cursor, '2026-01-01T10:02:00.000+0000');
  } finally {
    s.cleanup();
  }
});

test('AKS marker comments are skipped while normal comments are stored', async () => {
  const s = sandbox({ direction: 'pull', config: { import: 'backlog', sync: { comments: 'pull' } } });
  try {
    const issue = jiraIssue({ id: '10001', key: 'EXT-7', updated: '2026-01-01T10:00:00.000+0000' });
    const fetchImpl = fakeFetch((call) => {
      if (call.path === '/rest/api/2/search') return json(searchResult([issue]));
      if (call.path === '/rest/api/2/issue/EXT-7/comment') {
        return json({
          comments: [
            { id: '9001', author: { name: 'aks' }, body: '[aks:outbox:42] internal echo', created: '2026-01-02T03:04:05.000+0000' },
            { id: '9002', author: { name: 'aks' }, body: 'Event [aks:event:123] note', created: '2026-01-02T03:04:06.000+0000' },
            { id: '9003', author: { name: 'alice' }, body: 'Human note', created: '2026-01-02T03:04:07.000+0000' },
          ],
        });
      }
      throw new Error(`unexpected ${call.method} ${call.path}`);
    });
    const result = await sync.syncProject(s.db, {
      project: s.project,
      direction: 'pull',
      limit: 10,
      now: T0,
      deps: { ...s.deps, fetchImpl },
    });
    assert.equal(result.imported, 1);
    const rows = memoryRows(s);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].key, 'jira.comment.10001.9003');
    assert.equal(rows[0].body, 'Human note');
  } finally {
    s.cleanup();
  }
});
