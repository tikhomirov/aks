import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { currentProject } from '../../src/aks/project.mjs';
import { syncProject } from '../../src/aks/integrations/sync.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const TOKEN = 'e2e-jira-pat-7f3a9c2b5d';
const WRONG_TOKEN = 'e2e-wrong-pat-8d4b1e6f0a';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function startFakeJira({ token = TOKEN } = {}) {
  const state = {
    requests: [],
    issues: new Map(),
    nextIssueId: 10000,
    nextIssueNumber: 123,
    createModes: [],
    rejectAuth: false,
    missingProject: false,
    transitions: [
      { id: '11', name: 'To Do', to: { id: '1', name: 'To Do' } },
      { id: '21', name: 'In Progress', to: { id: '3', name: 'In Progress' } },
      { id: '31', name: 'Done', to: { id: '5', name: 'Done' } },
    ],
    statuses: [{
      id: '1',
      name: 'Task',
      statuses: [
        { id: '1', name: 'To Do', statusCategory: { name: 'To Do' } },
        { id: '3', name: 'In Progress', statusCategory: { name: 'In Progress' } },
        { id: '4', name: 'Blocked', statusCategory: { name: 'In Progress' } },
        { id: '5', name: 'Done', statusCategory: { name: 'Done' } },
      ],
    }],
  };
  const timers = new Set();
  let nextCommentId = 9000;

  const toJiraIssue = (issue) => ({
    id: issue.id,
    key: issue.key,
    fields: {
      summary: issue.fields.summary,
      description: issue.fields.description ?? '',
      status: issue.fields.status ?? {
        id: '1',
        name: 'To Do',
        statusCategory: { name: 'To Do' },
      },
      labels: [...(issue.fields.labels ?? [])],
      updated: new Date().toISOString(),
    },
  });

  const createIssue = (fields = {}) => {
    const id = String(state.nextIssueId++);
    const key = `PROJ-${state.nextIssueNumber++}`;
    const issue = {
      id,
      key,
      fields: {
        summary: fields.summary ?? 'Created issue',
        description: fields.description ?? '',
        labels: Array.isArray(fields.labels) ? [...fields.labels] : [],
        status: { id: '1', name: 'To Do', statusCategory: { name: 'To Do' } },
      },
    };
    state.issues.set(key, issue);
    return issue;
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body = null;
      if (rawBody) {
        try {
          body = JSON.parse(rawBody);
        } catch {
          body = rawBody;
        }
      }
      state.requests.push({
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: req.headers,
        body,
      });
      const send = (status, payload, headers = {}, statusMessage = null) => {
        if (res.writableEnded || res.destroyed) return;
        const outHeaders = { ...headers };
        const hasBody = payload !== undefined && payload !== null && status !== 204;
        let text = '';
        if (hasBody) {
          text = JSON.stringify(payload);
          outHeaders['content-type'] = 'application/json';
        }
        if (statusMessage) res.writeHead(status, statusMessage, outHeaders);
        else res.writeHead(status, outHeaders);
        res.end(text);
      };

      if (state.rejectAuth || req.headers.authorization !== `Bearer ${token}`) {
        send(401, { errorMessages: ['Unauthorized'] }, {}, 'Unauthorized');
        return;
      }

      const pathname = url.pathname;
      if (req.method === 'GET' && pathname === '/rest/api/2/myself') {
        send(200, { name: 'e2e-agent', displayName: 'E2E Agent', emailAddress: 'agent@example.com' });
        return;
      }

      let match = pathname.match(/^\/rest\/api\/2\/project\/([^/]+)\/statuses$/);
      if (req.method === 'GET' && match) {
        send(200, state.statuses);
        return;
      }

      match = pathname.match(/^\/rest\/api\/2\/project\/([^/]+)$/);
      if (req.method === 'GET' && match) {
        const key = decodeURIComponent(match[1]);
        if (state.missingProject) {
          send(404, { errorMessages: ['No project'] }, {}, 'Not Found');
          return;
        }
        send(200, { id: '20001', key, name: `Project ${key}` });
        return;
      }

      if (req.method === 'POST' && pathname === '/rest/api/2/issue') {
        const mode = state.createModes.shift() ?? 'ok';
        if (mode === '400') {
          send(400, { errorMessages: ['bad request fields'] }, {}, 'Bad Request');
          return;
        }
        if (mode === '429') {
          send(429, { errorMessages: ['rate limited'] }, { 'retry-after': '2' }, 'Too Many Requests');
          return;
        }
        if (mode === '500') {
          send(500, { errorMessages: ['boom'] }, {}, 'Server Error');
          return;
        }
        if (mode === '500-token') {
          send(500, { errorMessages: [`boom ${token}`] }, {}, `Server Error ${token}`);
          return;
        }
        const issue = createIssue(body?.fields ?? {});
        if (mode === 'timeout') {
          const timer = setTimeout(() => {
            timers.delete(timer);
            send(201, { id: issue.id, key: issue.key });
          }, 700);
          timers.add(timer);
          res.on('close', () => {
            clearTimeout(timer);
            timers.delete(timer);
          });
          return;
        }
        send(201, { id: issue.id, key: issue.key });
        return;
      }

      if (req.method === 'GET' && pathname === '/rest/api/2/search') {
        const jql = url.searchParams.get('jql') ?? '';
        const projectMatch = jql.match(/project\s*=\s*"([^"]+)"/);
        const labelMatch = jql.match(/labels\s*=\s*"([^"]+)"/);
        let issues = [...state.issues.values()];
        if (projectMatch) issues = issues.filter((issue) => issue.key.startsWith(`${projectMatch[1]}-`));
        if (labelMatch) issues = issues.filter((issue) => issue.fields.labels.includes(labelMatch[1]));
        send(200, {
          issues: issues.map(toJiraIssue),
          total: issues.length,
          startAt: 0,
          maxResults: 50,
        });
        return;
      }

      match = pathname.match(/^\/rest\/api\/2\/issue\/([^/]+)\/transitions$/);
      if (match && req.method === 'GET') {
        send(200, { transitions: state.transitions });
        return;
      }
      if (match && req.method === 'POST') {
        const key = decodeURIComponent(match[1]);
        const issue = state.issues.get(key);
        const selected = state.transitions.find((entry) => entry.id === String(body?.transition?.id));
        if (issue && selected?.to) {
          issue.fields.status = {
            id: selected.to.id,
            name: selected.to.name,
            statusCategory: { name: selected.to.name },
          };
        }
        send(204, null);
        return;
      }

      match = pathname.match(/^\/rest\/api\/2\/issue\/([^/]+)\/comment$/);
      if (match && req.method === 'POST') {
        send(201, {
          id: String(nextCommentId++),
          created: new Date().toISOString(),
          body: body?.body ?? '',
        });
        return;
      }

      match = pathname.match(/^\/rest\/api\/2\/issue\/([^/]+)$/);
      if (match && req.method === 'GET') {
        const issue = state.issues.get(decodeURIComponent(match[1]));
        if (!issue) {
          send(404, { errorMessages: ['not found'] }, {}, 'Not Found');
          return;
        }
        send(200, toJiraIssue(issue));
        return;
      }

      send(404, { errorMessages: ['not found'] }, {}, 'Not Found');
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    token,
    state,
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-e2e-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'e2e-demo' }));
  const env = {
    ...process.env,
    HOME: home,
    AKS_HOME: aksHome,
  };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.AKS_OFFLINE;
  delete env.JIRA_PAT;
  const run = (args, { cwd = project, env: extra = {} } = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd,
      env: { ...env, ...extra },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
  });
  const json = async (args, options) => {
    const result = await run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = async () => {
    await json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    await json(['project', 'init', '--code', 'TRK', '--skills', 'none']);
  };
  const addTracker = async (server, name = 'jira-main') => {
    const result = await run([
      'tracker', 'add',
      '--provider', 'jira',
      '--name', name,
      '--url', server.baseUrl,
      '--auth', 'pat',
      '--secret-env', 'JIRA_PAT',
    ]);
    assert.equal(result.status, 0, result.stderr);
    return result;
  };
  const bind = () => json([
    'tracker', 'bind',
    '--tracker', 'jira-main',
    '--external', 'PROJ',
    '--project', 'TRK',
    '--direction', 'push',
  ]);
  const dbFile = path.join(aksHome, 'data', 'aks.db');
  const openDb = () => new DatabaseSync(dbFile);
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
    dbFile,
    openDb,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function out(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function dbDump(s) {
  const db = s.openDb();
  try {
    return {
      accounts: db.prepare('SELECT * FROM tracker_accounts ORDER BY id').all(),
      bindings: db.prepare('SELECT * FROM tracker_projects ORDER BY id').all(),
      links: db.prepare('SELECT * FROM task_tracker_links ORDER BY id').all(),
      outbox: db.prepare('SELECT * FROM tracker_outbox ORDER BY id').all(),
      events: db.prepare('SELECT * FROM tracker_events ORDER BY id').all(),
    };
  } finally {
    db.close();
  }
}

function readOutbox(s) {
  return dbDump(s).outbox;
}

function makeOutboxDue(s) {
  const db = s.openDb();
  try {
    db.prepare("UPDATE tracker_outbox SET available_at = 0 WHERE status = 'pending'").run();
  } finally {
    db.close();
  }
}

function assertNoSecrets(label, values, secrets = [TOKEN, WRONG_TOKEN]) {
  for (const [index, value] of values.entries()) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) {
      assert.ok(!text.includes(secret), `${label}: leaked secret in output #${index}: ${text.slice(0, 400)}`);
    }
  }
}

test('start enqueues exactly one create op and sync links key and URL to the task', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    const added = await s.addTracker(server);
    const bound = await s.bind();
    assert.equal(bound.binding.external_project_key, 'PROJ');

    const started = await s.json(['task', 'start', 'e2e issue creation', '--tag', 'docs']);
    assert.equal(started.task.id, 'TRK-1');
    assert.equal(started.task.status, 'in_progress');
    assert.equal(server.state.requests.length, 0, 'task start must not perform HTTP');

    const outbox = readOutbox(s);
    assert.equal(outbox.length, 1, 'task start must enqueue exactly one outbox operation');
    assert.equal(outbox[0].operation, 'create_issue');
    assert.equal(outbox[0].status, 'pending');
    assert.equal(outbox[0].attempts, 0);

    const synced = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(synced.claimed, 1);
    assert.equal(synced.done, 1);
    assert.equal(synced.failed, 0);
    assert.equal(synced.dead, 0);

    const creates = server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue');
    assert.equal(creates.length, 1);
    assert.equal(server.state.issues.size, 1);
    const [issue] = [...server.state.issues.values()];
    assert.match(issue.key, /^PROJ-\d+$/);
    assert.ok(issue.fields.labels.includes('aks-TRK-1'), JSON.stringify(issue.fields.labels));
    assert.match(issue.fields.description, /AKS: TRK-1/);

    const expectedUrl = `${server.baseUrl}/browse/${issue.key}`;
    const shown = await s.json(['task', 'show', 'TRK-1']);
    assert.equal(shown.tracker_links.length, 1);
    assert.equal(shown.tracker_links[0].external_key, issue.key);
    assert.equal(shown.tracker_links[0].external_url, expectedUrl);
    assert.equal(shown.tracker_links[0].url, expectedUrl);
    assert.equal(shown.tracker_links[0].sync_state, 'linked');

    const shownText = await s.run(['task', 'show', 'TRK-1']);
    assert.equal(shownText.status, 0, shownText.stderr);
    assert.match(
      shownText.stdout,
      new RegExp(`Tracker: ${escapeRegExp(issue.key)} ${escapeRegExp(expectedUrl)}`),
    );

    const status = await s.json(['tracker', 'status', '--task', 'TRK-1'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(status.scope, 'task');
    assert.equal(status.counts.links, 1);
    assert.equal(status.counts.outbox.done, 1);
    assert.equal(status.counts.outbox.pending, 0);
    assert.equal(status.links[0].external_key, issue.key);

    const events = dbDump(s).events;
    assert.equal(events.length, 1, 'sync must write one tracker event');
    assert.equal(events[0].action, 'create');
    assert.equal(events[0].task_id, 'TRK-1');
    assert.equal(events[0].actor, 'aks');
    const details = JSON.parse(events[0].details);
    assert.equal(details.externalKey, issue.key);
    assert.equal(details.url, expectedUrl);

    const again = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(again.claimed, 0);
    assert.equal(server.state.issues.size, 1, 'second sync must not create another issue');

    assertNoSecrets('start/sync', [
      out(added),
      JSON.stringify(bound),
      out(shownText),
      JSON.stringify(shown),
      JSON.stringify(status),
      JSON.stringify(dbDump(s)),
    ]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('timeout after create retries by label search without creating a duplicate', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'timeout recovery task', '--tag', 'docs']);

    const p = paths({ home: s.aksHome });
    const db = openMemory({ p });
    try {
      const project = currentProject(db, { cwd: s.project });
      const env = { ...s.env, JIRA_PAT: TOKEN };
      const T0 = Date.now() + 5_000;
      server.state.createModes.push('timeout');

      const first = await syncProject(db, {
        project,
        limit: 5,
        now: T0,
        deps: { p, env, timeoutMs: 150 },
      });
      assert.equal(first.claimed, 1);
      assert.equal(first.done, 0);
      assert.equal(first.failed, 1);
      let row = db.prepare('SELECT * FROM tracker_outbox WHERE id = 1').get();
      assert.equal(row.status, 'pending');
      assert.equal(row.attempts, 1);
      assert.ok(row.available_at > row.updated_at, 'timeout must schedule retry with backoff');
      assert.equal(server.state.issues.size, 1, 'server created the issue before the client timed out');
      const firstIssue = [...server.state.issues.values()][0];

      const second = await syncProject(db, {
        project,
        limit: 5,
        now: row.available_at,
        deps: { p, env },
      });
      assert.equal(second.claimed, 1);
      assert.equal(second.done, 1);
      assert.equal(second.failed, 0);
      row = db.prepare('SELECT * FROM tracker_outbox WHERE id = 1').get();
      assert.equal(row.status, 'done');
      assert.equal(server.state.issues.size, 1, 'recovery must not create a second issue');
      assert.equal(
        server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
        1,
        'only the original create POST is allowed',
      );
      assert.ok(
        server.state.requests.some((call) => call.method === 'GET' && call.path === '/rest/api/2/search'),
        'recovery must search by label before retrying create',
      );
      const link = db.prepare("SELECT * FROM task_tracker_links WHERE task_id = 'TRK-1'").get();
      assert.ok(link);
      assert.equal(link.external_key, firstIssue.key);
      assert.equal(link.external_url, `${server.baseUrl}/browse/${firstIssue.key}`);
    } finally {
      db.close();
    }

    const shown = await s.json(['task', 'show', 'TRK-1']);
    assert.equal(shown.tracker_links.length, 1);
    assert.match(shown.tracker_links[0].external_key, /^PROJ-\d+$/);
    assertNoSecrets('timeout recovery', [JSON.stringify(shown), JSON.stringify(dbDump(s))]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('offline mode creates only an outbox operation and sync creates the issue once', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();

    const started = await s.json(['task', 'start', 'offline first task', '--tag', 'docs']);
    assert.equal(started.task.id, 'TRK-1');
    assert.equal(server.state.requests.length, 0);

    const offline = await s.json(['tracker', 'sync', '--offline', '--limit', '5']);
    assert.equal(offline.offline, true);
    assert.ok(offline.claimed >= 1);
    assert.equal(offline.done, 0);
    assert.equal(server.state.requests.length, 0, 'offline sync must not send HTTP');
    let rows = readOutbox(s);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'pending');
    assert.equal(rows[0].attempts, 0);
    assert.equal(dbDump(s).links.length, 0);

    const online = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(online.claimed, 1);
    assert.equal(online.done, 1);
    assert.equal(server.state.issues.size, 1);
    assert.equal(
      server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
      1,
    );
    rows = readOutbox(s);
    assert.equal(rows[0].status, 'done');
    assert.equal(dbDump(s).links.length, 1);

    const again = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(again.claimed, 0);
    assert.equal(server.state.issues.size, 1, 'repeat sync must not create a duplicate');
    assertNoSecrets('offline', [out(started), JSON.stringify(offline), JSON.stringify(online), JSON.stringify(dbDump(s))]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('429 and 500 responses retry with backoff and succeed after recovery', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'rate limit task', '--tag', 'docs']);
    server.state.createModes.push('429', '500', 'ok');

    const first = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(first.claimed, 1);
    assert.equal(first.done, 0);
    assert.equal(first.failed, 1);
    assert.equal(first.dead, 0);
    let row = readOutbox(s)[0];
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 1);
    assert.equal(row.available_at - row.updated_at, 2000, '429 Retry-After must schedule the next attempt');
    assert.equal(server.state.requests.length, 1);
    assert.equal(server.state.issues.size, 0);

    makeOutboxDue(s);
    const second = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(second.claimed, 1);
    assert.equal(second.failed, 1);
    assert.equal(second.dead, 0);
    row = readOutbox(s)[0];
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 2);
    assert.ok(row.available_at > 0);
    assert.match(row.last_error, /500/);
    assert.equal(
      server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
      2,
    );
    assert.ok(server.state.requests.some((call) => call.method === 'GET' && call.path === '/rest/api/2/search'));
    assert.equal(server.state.issues.size, 0);

    makeOutboxDue(s);
    const third = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(third.claimed, 1);
    assert.equal(third.done, 1);
    assert.equal(third.failed, 0);
    row = readOutbox(s)[0];
    assert.equal(row.status, 'done');
    assert.equal(
      server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
      3,
    );
    assert.equal(server.state.issues.size, 1);
    assert.equal(dbDump(s).links.length, 1);
    assertNoSecrets('429/500', [JSON.stringify(first), JSON.stringify(second), JSON.stringify(third), JSON.stringify(dbDump(s))]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('401 fails immediately without retries and keeps the token out of all outputs', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'unauthorized task', '--tag', 'docs']);
    const wrongEnv = { JIRA_PAT: WRONG_TOKEN };

    const failed = await s.json(['tracker', 'sync', '--limit', '5'], { env: wrongEnv });
    assert.equal(failed.claimed, 1);
    assert.equal(failed.done, 0);
    assert.equal(failed.failed, 1);
    assert.equal(failed.dead, 0);
    let row = readOutbox(s)[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.match(row.last_error, /authentication failed|401/i);
    assert.equal(
      server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
      1,
      '401 must not be retried',
    );

    const again = await s.run(['tracker', 'sync', '--limit', '5', '--json'], { env: wrongEnv });
    assert.equal(again.status, 0, again.stderr);
    row = readOutbox(s)[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.equal(
      server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
      1,
      'failed operation must not be retried by the next sync',
    );

    const status = await s.json(['tracker', 'status', '--task', 'TRK-1'], { env: wrongEnv });
    assert.equal(status.counts.outbox.failed, 1);
    assert.match(status.outbox[0].last_error, /authentication failed|401/i);

    assertNoSecrets('401', [
      out(failed),
      out(again),
      JSON.stringify(status),
      JSON.stringify(dbDump(s)),
    ]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('400 fails immediately with a clear field error and no retries', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'bad request task', '--tag', 'docs']);
    server.state.createModes.push('400');

    const failed = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(failed.claimed, 1);
    assert.equal(failed.failed, 1);
    assert.equal(failed.dead, 0);
    let row = readOutbox(s)[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.match(row.last_error, /bad request|400|fields/i);
    assert.equal(
      server.state.requests.filter((call) => call.method === 'POST' && call.path === '/rest/api/2/issue').length,
      1,
    );

    const again = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(again.claimed, 0);
    row = readOutbox(s)[0];
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.equal(server.state.requests.length, 1);
    assertNoSecrets('400', [JSON.stringify(failed), JSON.stringify(dbDump(s))]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('done enqueues a Done transition and comment with score and report path', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'completion task', '--tag', 'docs']);
    const synced = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(synced.done, 1);
    const [issue] = [...server.state.issues.values()];

    const reportsDir = path.join(s.project, 'Reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(
      path.join(reportsDir, 'TRK-1.md'),
      '# TRK-1. Completion\n\n## Why\nShip the tracker acceptance.\n\n## What we did and how\nRED and GREEN evidence.\n\n## Result\nDone.\n',
    );
    const done = await s.json(['task', 'done', 'TRK-1', '--score', '8', '--report']);
    assert.equal(done.task.status, 'done');
    assert.equal(done.task.score, 8);
    assert.equal(done.task.report_path, 'Reports/TRK-1.md');

    const pending = readOutbox(s).filter((row) => row.status === 'pending');
    const transitionOp = pending.find((row) => row.operation === 'transition');
    const commentOp = pending.find((row) => row.operation === 'comment');
    assert.ok(transitionOp, 'done must enqueue a transition');
    assert.ok(commentOp, 'done must enqueue a comment');
    const transitionPayload = JSON.parse(transitionOp.payload);
    assert.equal(transitionPayload.to, 'done');
    assert.equal(transitionPayload.score, 8);
    const commentPayload = JSON.parse(commentOp.payload);
    assert.match(commentPayload.note, /8\/10/);
    assert.equal(commentPayload.reportPath, 'Reports/TRK-1.md');

    const flushed = await s.json(['tracker', 'sync', '--limit', '10'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(flushed.done, 2);
    assert.equal(flushed.failed, 0);
    const transitionPosts = server.state.requests.filter(
      (call) => call.method === 'POST' && call.path === `/rest/api/2/issue/${issue.key}/transitions`,
    );
    assert.equal(transitionPosts.length, 1);
    assert.equal(transitionPosts[0].body.transition.id, '31');
    assert.equal(transitionPosts[0].body.fields.resolution.name, 'Done');
    const comments = server.state.requests.filter(
      (call) => call.method === 'POST' && call.path === `/rest/api/2/issue/${issue.key}/comment`,
    );
    assert.equal(comments.length, 1);
    assert.match(comments[0].body.body, /8\/10/);
    assert.match(comments[0].body.body, /Reports\/TRK-1\.md/);
    assertNoSecrets('done', [out(done), JSON.stringify(flushed), JSON.stringify(dbDump(s))]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('tracker test and tracker doctor verify connection, project, statuses and transitions', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'doctor task', '--tag', 'docs']);
    await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });

    const tested = await s.json(['tracker', 'test', 'jira-main'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(tested.ok, true);
    assert.equal(tested.provider, 'jira');
    assert.equal(tested.user.displayName, 'E2E Agent');

    const doctor = await s.json(['tracker', 'doctor', '--project', 'TRK'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(doctor.ok, true);
    assert.equal(doctor.errors, 0);
    assert.ok(doctor.checks.some((check) => check.name.endsWith(':connection') && check.status === 'ok'));
    assert.ok(doctor.checks.some((check) => check.name.endsWith(':project') && check.status === 'ok'));
    const statuses = doctor.checks.find((check) => check.name.endsWith(':statuses'));
    assert.ok(statuses && statuses.status === 'ok', JSON.stringify(doctor.checks));
    assert.match(statuses.detail, /To Do/);
    assert.match(statuses.detail, /Done/);
    const transitions = doctor.checks.find((check) => check.name.endsWith(':transitions'));
    assert.ok(transitions && transitions.status === 'ok', JSON.stringify(doctor.checks));
    assert.match(transitions.detail, /31/);
    assert.match(transitions.detail, /Done/);

    const allDoctor = await s.json(['tracker', 'doctor'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(allDoctor.ok, true);
    assert.ok(allDoctor.bindings.length >= 1);

    const text = await s.run(['tracker', 'doctor', '--project', 'TRK'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(text.status, 0, text.stderr);
    assert.match(text.stdout, /Tracker doctor/);
    assert.match(text.stdout, /jira-main\/PROJ:project/);
    assert.match(text.stdout, /statuses/);
    assert.match(text.stdout, /transitions/);
    assert.match(text.stdout, /✔/);

    const help = await s.run(['help', 'tracker']);
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /tracker/);
    assert.match(help.stdout, /doctor|status|sync|bind/);

    const noSecret = await s.run(['tracker', 'doctor', '--project', 'TRK', '--json'], { env: { JIRA_PAT: '' } });
    assert.notEqual(noSecret.status, 0, 'missing secret must fail doctor');
    const noSecretResult = JSON.parse(noSecret.stdout);
    assert.equal(noSecretResult.ok, false);
    assert.ok(noSecretResult.checks.some(
      (check) => check.status === 'error' && /JIRA_PAT|secret/i.test(check.detail),
    ));

    server.state.missingProject = true;
    const missing = await s.run(['tracker', 'doctor', '--project', 'TRK', '--json'], { env: { JIRA_PAT: TOKEN } });
    assert.notEqual(missing.status, 0, 'inaccessible project must fail doctor');
    const missingResult = JSON.parse(missing.stdout);
    assert.equal(missingResult.ok, false);
    assert.ok(missingResult.checks.some(
      (check) => check.name.endsWith(':project') && check.status === 'error' && /404|not found/i.test(check.detail),
    ));

    assertNoSecrets('doctor', [
      out(tested),
      JSON.stringify(doctor),
      JSON.stringify(allDoctor),
      out(text),
      out(help),
      out(noSecret),
      out(missing),
      JSON.stringify(dbDump(s)),
    ]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('tracker doctor reports missing bindings as an error without network', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-doctor-unit-'));
  const p = paths({ home: path.join(root, 'aks') });
  const db = openMemory({ p });
  try {
    const { trackerDoctor } = await import('../../src/aks/integrations/tracker.mjs');
    const result = await trackerDoctor(db, {});
    assert.equal(result.ok, false);
    assert.equal(result.errors, 1);
    assert.deepEqual(result.bindings, []);
    assert.ok(result.checks.some(
      (check) => check.name === 'binding' && check.status === 'error' && /no tracker bindings/i.test(check.detail),
    ));
  } finally {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('secrets stay out of status, logs, JSON and stored errors when upstream echoes them', async () => {
  const server = await startFakeJira();
  const s = sandbox();
  try {
    await s.init();
    await s.addTracker(server);
    await s.bind();
    await s.json(['task', 'start', 'secret redaction task', '--tag', 'docs']);
    server.state.createModes.push('500-token');

    const failed = await s.json(['tracker', 'sync', '--limit', '5'], { env: { JIRA_PAT: TOKEN } });
    assert.equal(failed.failed, 1);
    const row = readOutbox(s)[0];
    assert.equal(row.status, 'pending');
    assert.match(row.last_error, /500/);
    assert.match(row.last_error, /\[REDACTED\]/);

    const outputs = [
      out(await s.run(['tracker', 'list', '--json'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'test', 'jira-main', '--json'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'status', '--project', 'TRK', '--json'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'status', '--project', 'TRK'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'status', '--task', 'TRK-1', '--json'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'log', '--json'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'log'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['tracker', 'doctor', '--project', 'TRK', '--json'], { env: { JIRA_PAT: TOKEN } })),
      out(await s.run(['task', 'show', 'TRK-1', '--json'], { env: { JIRA_PAT: TOKEN } })),
    ];
    assertNoSecrets('redaction outputs', outputs);
    assertNoSecrets('redaction database', [JSON.stringify(dbDump(s))]);
  } finally {
    await server.close();
    s.cleanup();
  }
});
