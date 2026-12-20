import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { generateKeyPairSync, verify as verifySignature } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createTrackerAdapter, providerNames, authHeaders } from '../../src/aks/integrations/registry.mjs';
import { KNOWN_PROVIDERS } from '../../src/aks/integrations/adapter.mjs';
import { validateAuthKind, validateIntegrationsConfig } from '../../src/aks/integrations/config.mjs';
import { resolvePullStatus } from '../../src/aks/integrations/mapping.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const REPO = 'acme/app';
const BASE = 'http://127.0.0.1:4010';
const TOKEN = 'pat-token-value-abcdef';
const GH_PAT = 'ghp_e2e_token_value_123456';
const APP_KEY_SECRET = 'gh-app-private-key-secret-abcdef';

function json(body, status = 200, statusText) {
  return new Response(JSON.stringify(body), {
    status,
    ...(statusText !== undefined ? { statusText } : {}),
    headers: { 'content-type': 'application/json' },
  });
}

function requestHeader(init, name) {
  const headers = init?.headers ?? {};
  if (typeof headers.get === 'function') return headers.get(name);
  if (headers instanceof Headers) return headers.get(name);
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry ? entry[1] : undefined;
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const entry = {
      url: String(url),
      path: parsed.pathname,
      query: parsed.searchParams,
      method: String(init.method ?? 'GET').toUpperCase(),
      headers: init.headers ?? {},
      body: init.body ? JSON.parse(init.body) : null,
    };
    calls.push(entry);
    return handler(entry, init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

function account({
  authKind = 'pat',
  config = {},
  secretRef = 'GH_PAT',
  provider = 'github',
} = {}) {
  return {
    id: 'gh-main',
    provider,
    base_url: BASE,
    auth_kind: authKind,
    secret_ref: secretRef,
    config: JSON.stringify({ repository: REPO, ...config }),
  };
}

function makeGithub(handler, { secret = TOKEN, account: acc = account(), ...rest } = {}) {
  const fetchImpl = fakeFetch(handler);
  const adapter = createTrackerAdapter({
    account: acc,
    secret,
    fetchImpl,
    retries: 0,
    timeoutMs: 2000,
    budgetMs: 10000,
    ...rest,
  });
  return { adapter, fetchImpl, calls: fetchImpl.calls };
}

function githubIssue({
  id = 9100,
  number = 42,
  title = 'Issue title',
  body = 'Issue body',
  state = 'open',
  stateReason = null,
  labels = ['aks', 'aks-TRK-1'],
  assignee = null,
  milestone = null,
  updatedAt = '2026-01-02T03:04:05Z',
  url = `https://github.com/${REPO}/issues/${number}`,
} = {}) {
  return {
    id,
    number,
    title,
    body,
    state,
    state_reason: stateReason,
    labels: labels.map((name) => (typeof name === 'string' ? { id: 1, name } : name)),
    assignee,
    assignees: assignee ? [assignee] : [],
    milestone: milestone ? { number: milestone, title: `Milestone ${milestone}` } : null,
    html_url: url,
    updated_at: updatedAt,
    created_at: '2026-01-01T00:00:00Z',
  };
}

test('unit github provider is registered and auth headers do not send private keys', async () => {
  assert.ok(KNOWN_PROVIDERS.includes('github'));
  assert.ok(providerNames().includes('github'));
  assert.equal(validateAuthKind('github-app'), 'github-app');

  const pat = authHeaders(account(), TOKEN);
  assert.deepEqual(pat, { authorization: `Bearer ${TOKEN}` });

  const pem = '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----';
  const app = authHeaders(
    account({ authKind: 'github-app', config: { app_id: '123', installation_id: '456' } }),
    pem,
  );
  assert.equal(requestHeader({ headers: app }, 'authorization'), undefined);
  assert.ok(!JSON.stringify(app).includes('PRIVATE KEY'));
  assert.throws(
    () => authHeaders(account({ authKind: 'github-app' }), pem),
    /app_id|installation_id/i,
  );

  const { adapter } = makeGithub(() => json({}));
  assert.deepEqual([...adapter.capabilities].sort(), ['assignee', 'comments', 'issues', 'labels', 'statuses']);
});

test('unit config validates github repository or owner and repo', async () => {
  const repoConfig = [
    'version: 1',
    'trackers:',
    '  - id: gh-main',
    '    provider: github',
    '    account: gh-main',
    '    repository: acme/app',
    '    direction: both',
    '    labels: [aks]',
  ].join('\n');
  const ok = validateIntegrationsConfig(repoConfig);
  assert.equal(ok.ok, true, ok.errors.join('; '));

  const ownerRepo = validateIntegrationsConfig([
    'version: 1',
    'trackers:',
    '  - id: gh-owner',
    '    provider: github',
    '    account: gh-main',
    '    owner: acme',
    '    repo: app',
    '    direction: push',
  ].join('\n'));
  assert.equal(ownerRepo.ok, true, ownerRepo.errors.join('; '));

  const missing = validateIntegrationsConfig([
    'version: 1',
    'trackers:',
    '  - id: gh-bad',
    '    provider: github',
    '    account: gh-main',
    '    direction: push',
  ].join('\n'));
  assert.equal(missing.ok, false);
  assert.match(missing.errors.join('\n'), /repository/i);

  const invalid = validateIntegrationsConfig([
    'version: 1',
    'trackers:',
    '  - id: gh-bad',
    '    provider: github',
    '    account: gh-main',
    '    repository: acme',
    '    direction: push',
  ].join('\n'));
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.join('\n'), /repository|owner\/repo/i);
});

test('unit parseIssueKey accepts issue forms and canonical external keys', async () => {
  const mod = await import('../../src/aks/integrations/providers/github.mjs');
  assert.equal(typeof mod.parseIssueKey, 'function');
  assert.deepEqual(mod.parseIssueKey('#42', { repository: REPO }), { repository: REPO, number: 42 });
  assert.deepEqual(mod.parseIssueKey('42', { repository: REPO }), { repository: REPO, number: 42 });
  assert.deepEqual(mod.parseIssueKey(`${REPO}#42`), { repository: REPO, number: 42 });
  assert.equal(mod.formatIssueKey(REPO, 42), `${REPO}#42`);
  assert.throws(() => mod.parseIssueKey('other/repo#42', { repository: REPO }), /repository/i);
  assert.throws(() => mod.parseIssueKey('#0'), /invalid|number/i);
  assert.throws(() => mod.parseIssueKey('PROJ-1'), /invalid/i);
});

test('github resolveProject and verify return user and repository identity', async () => {
  const { adapter, calls } = makeGithub((req) => {
    if (req.path === '/user') {
      return json({ login: 'octocat', id: 5, name: 'Octo Cat' });
    }
    if (req.path === `/repos/${REPO}`) {
      return json({ id: 500, name: 'app', full_name: REPO, html_url: `https://github.com/${REPO}` });
    }
    return json({ message: 'not found' }, 404);
  });

  const verified = await adapter.verify();
  assert.equal(verified.user.login, 'octocat');
  assert.equal(verified.user.name, 'Octo Cat');
  assert.equal(verified.user.displayName, 'Octo Cat');
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[0].path, '/user');
  assert.equal(requestHeader(calls[0], 'accept'), 'application/vnd.github+json');
  assert.equal(requestHeader(calls[0], 'x-github-api-version'), '2022-11-28');
  assert.equal(requestHeader(calls[0], 'authorization'), `Bearer ${TOKEN}`);

  const project = await adapter.resolveProject(REPO);
  assert.deepEqual(project, {
    id: '500',
    key: REPO,
    name: 'app',
    full_name: REPO,
    url: `https://github.com/${REPO}`,
  });
});

test('github createIssue sends fields labels milestone assignees and returns link', async () => {
  const { adapter, calls } = makeGithub((req) => {
    assert.equal(req.method, 'POST');
    assert.equal(req.path, `/repos/${REPO}/issues`);
    return json(githubIssue({
      id: 9100,
      number: 42,
      title: req.body.title,
      body: req.body.body,
      labels: req.body.labels ?? [],
      updatedAt: '2026-01-02T03:04:05Z',
      url: `https://github.com/${REPO}/issues/42`,
    }), 201);
  });

  const created = await adapter.createIssue({
    summary: 'GitHub issue title',
    description: 'AKS: TRK-1\nStatus: in_progress',
    labels: ['aks', 'aks-TRK-1', 'type bug', 'type  bug'],
    milestone: 7,
    assignee: { name: 'octocat' },
  });

  assert.equal(calls.length, 1);
  assert.equal(requestHeader(calls[0], 'accept'), 'application/vnd.github+json');
  assert.equal(requestHeader(calls[0], 'x-github-api-version'), '2022-11-28');
  assert.equal(requestHeader(calls[0], 'authorization'), `Bearer ${TOKEN}`);
  assert.deepEqual(calls[0].body, {
    title: 'GitHub issue title',
    body: 'AKS: TRK-1\nStatus: in_progress',
    labels: ['aks', 'aks-TRK-1', 'type-bug'],
    milestone: 7,
    assignees: ['octocat'],
  });
  assert.deepEqual(created, {
    externalId: '9100',
    key: `${REPO}#42`,
    url: `https://github.com/${REPO}/issues/42`,
    version: '2026-01-02T03:04:05Z',
  });

  const second = makeGithub((req) => json(githubIssue({ number: 43, id: 9101 }), 201), {
    account: account({ config: { milestone: 3 } }),
  });
  await second.adapter.createIssue({ summary: 'Default milestone issue', description: 'Body' });
  assert.equal(second.calls[0].body.milestone, 3);
  assert.equal(second.calls[0].body.title, 'Default milestone issue');
  assert.equal(second.calls[0].body.body, 'Body');

  await assert.rejects(
    second.adapter.createIssue({ summary: '   ' }),
    /summary/i,
  );
  assert.equal(second.calls.length, 1, 'invalid create must not reach HTTP');
});

test('github updateIssue sends only supplied fields and rejects empty update', async () => {
  const { adapter, calls } = makeGithub((req) => {
    assert.equal(req.method, 'PATCH');
    return json(githubIssue({
      number: 42,
      id: 9100,
      state: req.body.state ?? 'open',
      stateReason: req.body.state_reason ?? null,
      updatedAt: '2026-01-02T04:00:00Z',
    }));
  });

  const first = await adapter.updateIssue({ issueKey: `${REPO}#42`, summary: 'Updated title' });
  assert.deepEqual(calls[0].body, { title: 'Updated title' });
  assert.equal(calls[0].path, `/repos/${REPO}/issues/42`);
  assert.deepEqual(first, {
    key: `${REPO}#42`,
    url: `https://github.com/${REPO}/issues/42`,
    version: '2026-01-02T04:00:00Z',
  });

  await adapter.updateIssue({
    issueKey: '#42',
    description: 'New body',
    labels: ['aks', 'bug fix'],
    milestone: 4,
    assignee: { login: 'hubot' },
  });
  assert.deepEqual(calls[1].body, {
    body: 'New body',
    labels: ['aks', 'bug-fix'],
    milestone: 4,
    assignees: ['hubot'],
  });

  await adapter.updateIssue({ issueKey: '42', state: 'closed', stateReason: 'not_planned' });
  assert.deepEqual(calls[2].body, { state: 'closed', state_reason: 'not_planned' });

  await assert.rejects(adapter.updateIssue({ issueKey: `${REPO}#42` }), /at least one field/i);
  assert.equal(calls.length, 3, 'empty update must not reach HTTP');
});

test('github transitionIssue maps statuses to open or closed with state reason', async () => {
  let state = 'open';
  let stateReason = null;
  let version = '2026-01-02T05:00:00Z';
  let versionCounter = 0;
  const { adapter, calls } = makeGithub((req) => {
    if (req.path !== `/repos/${REPO}/issues/42`) return json({ message: 'not found' }, 404);
    if (req.method === 'GET') {
      return json(githubIssue({ state, stateReason, updatedAt: version }));
    }
    if (req.method === 'PATCH') {
      state = req.body.state;
      stateReason = req.body.state_reason ?? null;
      versionCounter += 1;
      version = `2026-01-02T05:00:0${versionCounter}Z`;
      return json(githubIssue({ state, stateReason, updatedAt: version }));
    }
    return json({ message: 'method not allowed' }, 405);
  });

  const done = await adapter.transitionIssue({ issueKey: `${REPO}#42`, status: 'done' });
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].method, 'PATCH');
  assert.deepEqual(calls[1].body, { state: 'closed', state_reason: 'completed' });
  assert.equal(done.id, 'closed');
  assert.equal(done.state, 'closed');
  assert.equal(done.state_reason, 'completed');
  assert.equal(done.changed, true);
  assert.equal(done.to.id, 'closed');

  const beforeNoop = calls.length;
  const noop = await adapter.transitionIssue({ issueKey: '#42', status: 'done' });
  assert.equal(calls.length, beforeNoop + 1, 'idempotent transition must only GET');
  assert.equal(calls.at(-1).method, 'GET');
  assert.equal(noop.changed, false);
  assert.equal(noop.state_reason, 'completed');

  const notDone = await adapter.transitionIssue({ issueKey: '42', status: 'not_done' });
  assert.deepEqual(calls.at(-1).body, { state: 'closed', state_reason: 'not_planned' });
  assert.equal(notDone.changed, true);
  assert.equal(notDone.state_reason, 'not_planned');

  const reopened = await adapter.transitionIssue({ issueKey: `${REPO}#42`, status: 'in_progress' });
  assert.deepEqual(calls.at(-1).body, { state: 'open' });
  assert.equal(reopened.changed, true);
  assert.equal(reopened.state, 'open');
  assert.equal(reopened.to.id, 'open');

  const beforeUnknown = calls.length;
  await assert.rejects(
    adapter.transitionIssue({ issueKey: `${REPO}#42`, status: 'mystery' }),
    /unknown aks status/i,
  );
  assert.equal(calls.length, beforeUnknown, 'unknown status must reject before HTTP');

  const mapped = await adapter.transitionIssue({
    issueKey: `${REPO}#42`,
    status: 'in_progress',
    mapping: { status: { github: { push: { in_progress: { state: 'closed', state_reason: 'not_planned' } } } } },
  });
  assert.deepEqual(calls.at(-1).body, { state: 'closed', state_reason: 'not_planned' });
  assert.equal(mapped.changed, true);
  assert.equal(mapped.state, 'closed');
});

test('github addComment appends the marker once', async () => {
  const bodies = [];
  const { adapter, calls } = makeGithub((req) => {
    bodies.push(req.body.body);
    return json({
      id: 7001,
      created_at: '2026-01-02T06:00:00Z',
      body: req.body.body,
    }, 201);
  });

  const created = await adapter.addComment({
    issueKey: `${REPO}#42`,
    body: 'Report ready',
    marker: '[aks:outbox:9]',
  });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].path, `/repos/${REPO}/issues/42/comments`);
  assert.equal(bodies[0], 'Report ready\n\n[aks:outbox:9]');
  assert.deepEqual(created, {
    id: '7001',
    created: '2026-01-02T06:00:00Z',
    body: 'Report ready\n\n[aks:outbox:9]',
  });

  await adapter.addComment({
    issueKey: '#42',
    body: 'Report ready\n\n[aks:outbox:9]',
    marker: '[aks:outbox:9]',
  });
  assert.equal(bodies[1], 'Report ready\n\n[aks:outbox:9]', 'marker must not be duplicated');

  await assert.rejects(adapter.addComment({ issueKey: '#42', body: '   ' }), /body/i);
  assert.equal(calls.length, 2, 'empty comment must not reach HTTP');
});

test('github getIssue normalizes open and closed statuses for pull mapping', async () => {
  const { adapter } = makeGithub((req) => {
    if (req.path === `/repos/${REPO}/issues/42`) {
      return json(githubIssue({
        number: 42,
        id: 9100,
        title: 'Issue title',
        body: 'Issue body',
        state: 'open',
        labels: ['aks', 'aks-TRK-1'],
        assignee: { login: 'octocat', id: 5, name: 'Octo Cat' },
        updatedAt: '2026-01-02T03:04:05Z',
      }));
    }
    if (req.path === `/repos/${REPO}/issues/43`) {
      return json(githubIssue({
        number: 43,
        id: 9101,
        title: 'Closed title',
        body: 'Closed body',
        state: 'closed',
        stateReason: 'completed',
        labels: [],
        updatedAt: '2026-01-03T03:04:05Z',
      }));
    }
    return json({ message: 'not found' }, 404);
  });

  const open = await adapter.getIssue({ issueKey: `${REPO}#42` });
  assert.deepEqual(open, {
    id: '9100',
    key: `${REPO}#42`,
    summary: 'Issue title',
    description: 'Issue body',
    status: { id: 'open', name: 'Open', category: 'To Do', categoryKey: 'new' },
    priority: null,
    assignee: { identity: 'octocat', name: 'octocat', accountId: '5', displayName: 'Octo Cat' },
    resolution: null,
    labels: ['aks', 'aks-TRK-1'],
    updated: '2026-01-02T03:04:05Z',
    url: `https://github.com/${REPO}/issues/42`,
  });
  assert.equal(
    resolvePullStatus({}, open.status.name, open.status.categoryKey, open.status.id),
    'planned',
  );
  assert.equal(
    resolvePullStatus({ status: { pullById: { open: 'in_progress' } } }, open.status.name, open.status.categoryKey, open.status.id),
    'in_progress',
  );
  assert.equal(
    resolvePullStatus({ status: { pull: { Open: 'in_progress' } } }, open.status.name, open.status.categoryKey, open.status.id),
    'in_progress',
  );

  const closed = await adapter.getIssue({ issueKey: '#43' });
  assert.equal(closed.key, `${REPO}#43`);
  assert.deepEqual(closed.status, { id: 'closed', name: 'Closed', category: 'Done', categoryKey: 'done' });
  assert.deepEqual(closed.resolution, { id: 'completed', name: 'completed' });
  assert.equal(
    resolvePullStatus({}, closed.status.name, closed.status.categoryKey, closed.status.id),
    'done',
  );
  assert.equal(
    resolvePullStatus({ status: { pull: { Closed: 'not_done' } } }, closed.status.name, closed.status.categoryKey, closed.status.id),
    'not_done',
  );
});

test('github listComments normalizes comments and paginates', async () => {
  const { adapter, calls } = makeGithub((req) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.path, `/repos/${REPO}/issues/42/comments`);
    return json([{
      id: 7001,
      body: 'Hello from GitHub',
      user: { login: 'reviewer', id: 77, name: 'Review User' },
      created_at: '2026-01-02T07:00:00Z',
      updated_at: '2026-01-02T07:01:00Z',
      html_url: `https://github.com/${REPO}/issues/42#issuecomment-7001`,
    }]);
  });

  const result = await adapter.listComments({ issueKey: `${REPO}#42`, startAt: 50, maxResults: 25 });
  assert.equal(calls[0].query.get('per_page'), '25');
  assert.equal(calls[0].query.get('page'), '3');
  assert.deepEqual(result, {
    comments: [{
      id: '7001',
      issueKey: `${REPO}#42`,
      author: {
        identity: 'reviewer',
        name: 'reviewer',
        accountId: '77',
        displayName: 'Review User',
      },
      body: 'Hello from GitHub',
      created: '2026-01-02T07:00:00Z',
      updated: '2026-01-02T07:01:00Z',
      url: `https://github.com/${REPO}/issues/42#issuecomment-7001`,
    }],
    total: 1,
    startAt: 50,
    maxResults: 25,
  });

  await adapter.listComments({ issueKey: '#42' });
  assert.equal(calls[1].query.get('per_page'), '50');
  assert.equal(calls[1].query.get('page'), '1');
});

test('github searchIssues translates query and caps pagination', async () => {
  const { adapter, calls } = makeGithub((req) => {
    assert.equal(req.path, '/search/issues');
    const q = req.query.get('q') ?? '';
    if (q.includes('other/repo')) {
      return json({ total_count: 0, incomplete_results: false, items: [] });
    }
    return json({
      total_count: 2,
      incomplete_results: false,
      items: [
        githubIssue({ number: 42, id: 9100, state: 'open' }),
        githubIssue({ number: 43, id: 9101, state: 'closed', stateReason: 'completed' }),
      ],
    });
  });

  const result = await adapter.searchIssues({
    jql: `project = "${REPO}" AND labels = "aks-TRK-1" AND updated >= "2026-01-01 10:00" ORDER BY updated ASC`,
    limit: 150,
    startAt: 200,
  });

  const first = calls[0];
  assert.equal(first.query.get('per_page'), '100');
  assert.equal(first.query.get('page'), '3');
  const q = first.query.get('q');
  assert.match(q, new RegExp(`repo:${REPO.replace('/', '\\/')}`));
  assert.match(q, /is:issue/);
  assert.match(q, /label:"aks-TRK-1"/);
  assert.match(q, /updated:>=2026-01-01T10:00:00Z/);
  assert.equal(result.total, 2);
  assert.equal(result.startAt, 200);
  assert.equal(result.maxResults, 100);
  assert.equal(result.issues.length, 2);
  assert.equal(result.issues[0].key, `${REPO}#42`);
  assert.equal(result.issues[0].status.name, 'Open');
  assert.equal(result.issues[1].status.name, 'Closed');

  const explicit = await adapter.searchIssues({
    query: 'repo:other/repo is:issue assignee:@me',
    limit: 5,
  });
  const second = calls[1];
  assert.equal(second.query.get('q'), 'repo:other/repo is:issue assignee:@me');
  assert.equal(second.query.get('per_page'), '5');
  assert.equal(second.query.get('page'), '1');
  assert.deepEqual(explicit, {
    issues: [],
    total: 0,
    startAt: 0,
    maxResults: 5,
  });

  await adapter.searchIssues({});
  const third = calls[2].query.get('q');
  assert.match(third, new RegExp(`repo:${REPO.replace('/', '\\/')}`));
  assert.match(third, /is:issue/);
});

test('github errors 401 403 404 422 normalize with hints and redact token', async () => {
  const expected = [
    [401, /authentication failed/i],
    [403, /access denied/i],
    [404, /not found/i],
    [422, /validation failed/i],
  ];

  for (const [status, pattern] of expected) {
    const { adapter } = makeGithub(() => new Response(
      JSON.stringify({ message: `denied ${TOKEN}` }),
      {
        status,
        statusText: `Failure ${TOKEN}`,
        headers: { 'content-type': 'application/json' },
      },
    ));

    await assert.rejects(adapter.getIssue({ issueKey: `${REPO}#42` }), (error) => {
      assert.equal(error.name, 'GitHubError');
      assert.equal(error.status, status);
      assert.match(error.message, pattern);
      assert.match(error.message, /\[REDACTED\]/);
      const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      assert.ok(!serialized.includes(TOKEN), `token leaked for HTTP ${status}: ${serialized}`);
      return true;
    });
  }

  for (const retryStatus of [429, 403]) {
    const sleeps = [];
    let calls = 0;
    const { adapter } = makeGithub(() => {
      calls += 1;
      if (calls === 1) {
        return new Response('', { status: retryStatus, headers: { 'retry-after': '1' } });
      }
      return json({ login: 'octocat', id: 5, name: 'Octo Cat' });
    }, { retries: 1, sleep: async (ms) => { sleeps.push(ms); } });

    const verified = await adapter.verify();
    assert.equal(verified.user.login, 'octocat');
    assert.equal(calls, 2, `${retryStatus} with Retry-After must retry through the HTTP layer`);
    assert.deepEqual(sleeps, [1000]);
  }
});

function decodeJwt(jwt, publicKey) {
  const parts = String(jwt).split('.');
  assert.equal(parts.length, 3, 'JWT must have three segments');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const signatureOk = verifySignature(
    'RSA-SHA256',
    Buffer.from(`${parts[0]}.${parts[1]}`),
    publicKey,
    Buffer.from(parts[2], 'base64url'),
  );
  return { header, payload, signatureOk };
}

test('github app exchanges rs256 jwt caches installation token and refreshes', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  let clockMs = 1_700_000_000_000;
  const issued = [];
  const jwts = [];
  let exchanges = 0;
  const appAccount = account({
    authKind: 'github-app',
    config: { app_id: '12345', installation_id: '67890' },
  });

  const { adapter, calls } = makeGithub((req) => {
    if (req.path === '/app/installations/67890/access_tokens') {
      assert.equal(req.method, 'POST');
      const auth = requestHeader(req, 'authorization');
      assert.match(auth, /^Bearer /);
      const jwt = auth.slice('Bearer '.length);
      assert.ok(!auth.includes('PRIVATE KEY'));
      jwts.push(jwt);
      exchanges += 1;
      const token = `ghs_installation_${exchanges}_secret`;
      issued.push(token);
      return json({
        token,
        expires_at: new Date(clockMs + 3_600_000).toISOString(),
      }, 201);
    }
    if (req.path === '/user') {
      assert.equal(requestHeader(req, 'authorization'), `Bearer ${issued.at(-1)}`);
      return json({ login: 'app-bot', id: 42, name: 'App Bot' });
    }
    if (req.path === `/repos/${REPO}/issues/42`) {
      assert.equal(requestHeader(req, 'authorization'), `Bearer ${issued.at(-1)}`);
      return json(githubIssue({ number: 42, id: 9100 }));
    }
    return json({ message: 'not found' }, 404);
  }, {
    account: appAccount,
    secret: privateKey,
    now: () => clockMs,
  });

  const verified = await adapter.verify();
  assert.equal(verified.user.login, 'app-bot');
  assert.equal(verified.user.name, 'App Bot');
  assert.equal(verified.user.displayName, 'App Bot');
  assert.equal(exchanges, 1);
  assert.equal(calls[0].path, '/app/installations/67890/access_tokens');
  assert.equal(requestHeader(calls[0], 'accept'), 'application/vnd.github+json');
  assert.equal(requestHeader(calls[0], 'x-github-api-version'), '2022-11-28');
  const nowSeconds = Math.floor(clockMs / 1000);
  const first = decodeJwt(jwts[0], publicKey);
  assert.equal(first.signatureOk, true);
  assert.deepEqual(first.header, { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(first.payload, { iss: '12345', iat: nowSeconds - 60, exp: nowSeconds + 600 });

  await adapter.getIssue({ issueKey: `${REPO}#42` });
  assert.equal(exchanges, 1, 'cached installation token must be reused');
  assert.equal(calls.filter((call) => call.path === `/repos/${REPO}/issues/42`).length, 1);

  clockMs += 3_600_000 - 30_000;
  await adapter.getIssue({ issueKey: `${REPO}#42` });
  assert.equal(exchanges, 2, 'expiring token must be refreshed before expiry');
  const second = decodeJwt(jwts[1], publicKey);
  assert.equal(second.signatureOk, true);
  assert.equal(second.payload.iss, '12345');
  assert.equal(second.payload.iat, Math.floor(clockMs / 1000) - 60);
  assert.equal(second.payload.exp, Math.floor(clockMs / 1000) + 600);
  assert.notEqual(jwts[0], jwts[1]);
  assert.equal(requestHeader(calls.at(-1), 'authorization'), 'Bearer ghs_installation_2_secret');
  for (const call of calls) {
    assert.ok(!String(requestHeader(call, 'authorization') ?? '').includes('PRIVATE KEY'));
  }
});

test('github app errors redact private key jwt and installation token', async () => {
  const { privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const appAccount = account({
    authKind: 'github-app',
    config: { app_id: '12345', installation_id: '67890' },
  });

  const exchangeFail = makeGithub((req) => {
    const jwt = String(requestHeader(req, 'authorization') ?? '').replace(/^Bearer /, '');
    return new Response(JSON.stringify({ message: `bad ${jwt}` }), {
      status: 401,
      statusText: `Failure ${jwt}`,
      headers: { 'content-type': 'application/json' },
    });
  }, { account: appAccount, secret: privateKey });

  await assert.rejects(exchangeFail.adapter.verify(), (error) => {
    const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.match(error.message, /authentication failed/i);
    assert.ok(!serialized.includes('BEGIN PRIVATE KEY'));
    assert.ok(!serialized.includes(privateKey.split('\n')[1] ?? APP_KEY_SECRET));
    assert.ok(!serialized.includes('eyJ'), 'JWT must be redacted');
    return true;
  });

  let issuedToken = null;
  const apiFail = makeGithub((req) => {
    if (req.path === '/app/installations/67890/access_tokens') {
      issuedToken = 'ghs_installation_secret_token_987654321';
      return json({ token: issuedToken, expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
    }
    return new Response(JSON.stringify({ message: 'no' }), {
      status: 401,
      statusText: `Failure ${issuedToken}`,
      headers: { 'content-type': 'application/json' },
    });
  }, { account: appAccount, secret: privateKey });

  await assert.rejects(apiFail.adapter.verify(), (error) => {
    const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.match(error.message, /\[REDACTED\]/);
    assert.ok(issuedToken && !serialized.includes(issuedToken), 'installation token must be redacted');
    assert.ok(!serialized.includes('BEGIN PRIVATE KEY'));
    assert.ok(!serialized.includes('eyJ'));
    return true;
  });

  const badPem = '-----BEGIN PRIVATE KEY-----\nnot-a-real-key-SECRETDATA\n-----END PRIVATE KEY-----';
  const invalidKey = makeGithub(() => json({}), { account: appAccount, secret: badPem });
  await assert.rejects(invalidKey.adapter.verify(), (error) => {
    const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.ok(!serialized.includes('SECRETDATA'));
    assert.ok(!serialized.includes('BEGIN PRIVATE KEY'));
    return true;
  });
});

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-github-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'github-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  const run = (args, { cwd = project, env: extra = {} } = {}) => spawnSync(
    process.execPath,
    [bin, ...args],
    { cwd, env: { ...env, ...extra }, encoding: 'utf8' },
  );
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const asyncRun = (args, { cwd = project, env: extra = {} } = {}) => new Promise((resolve, reject) => {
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
  const asyncJson = async (args, options) => {
    const result = await asyncRun([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = () => {
    json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    json(['project', 'init', '--code', 'TRK', '--skills', 'none']);
  };
  const asyncInit = async () => {
    await asyncJson(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    await asyncJson(['project', 'init', '--code', 'TRK', '--skills', 'none']);
  };
  const openDb = () => new DatabaseSync(path.join(aksHome, 'data', 'aks.db'));
  return {
    root,
    home,
    aksHome,
    project,
    env,
    run,
    json,
    asyncRun,
    asyncJson,
    init,
    asyncInit,
    openDb,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function out(result) {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function assertNoSecrets(label, values, secrets = [GH_PAT, TOKEN]) {
  for (const [index, value] of values.entries()) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const secret of secrets) {
      assert.ok(!text.includes(secret), `${label}: leaked secret in output #${index}: ${text.slice(0, 400)}`);
    }
  }
}

test('cli tracker add github stores repository defaults url and rejects invalid repository', async () => {
  const s = sandbox();
  try {
    s.init();

    const added = s.run([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-main',
      '--repository', REPO,
      '--auth', 'pat',
      '--secret-env', 'GH_PAT',
    ]);
    assert.equal(added.status, 0, added.stderr);
    assert.ok(!added.stdout.includes(GH_PAT));

    const db = s.openDb();
    try {
      const row = db.prepare('SELECT * FROM tracker_accounts WHERE id = ?').get('gh-main');
      assert.equal(row.provider, 'github');
      assert.equal(row.base_url, 'https://api.github.com');
      assert.equal(row.auth_kind, 'pat');
      assert.equal(row.secret_ref, 'GH_PAT');
      const config = JSON.parse(row.config);
      assert.equal(config.repository, REPO);
    } finally {
      db.close();
    }

    const ownerRepo = s.run([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-owner',
      '--url', 'https://ghe.example.com/api/v3',
      '--owner', 'acme',
      '--repo', 'docs',
      '--secret-env', 'GH_PAT',
    ]);
    assert.equal(ownerRepo.status, 0, ownerRepo.stderr);
    const db2 = s.openDb();
    try {
      const row = db2.prepare('SELECT * FROM tracker_accounts WHERE id = ?').get('gh-owner');
      assert.equal(row.base_url, 'https://ghe.example.com/api/v3');
      assert.equal(JSON.parse(row.config).repository, 'acme/docs');
    } finally {
      db2.close();
    }

    const missing = s.run([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-missing',
      '--secret-env', 'GH_PAT',
    ]);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /repository/i);

    const invalid = s.run([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-invalid',
      '--repository', 'acme',
      '--secret-env', 'GH_PAT',
    ]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /repository|owner\/repo/i);

    const app = s.run([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-app',
      '--repository', REPO,
      '--auth', 'github-app',
      '--secret-env', 'GH_APP_KEY',
      '--app-id', '12345',
      '--installation-id', '67890',
    ]);
    assert.equal(app.status, 0, app.stderr);
    const db3 = s.openDb();
    try {
      const row = db3.prepare('SELECT * FROM tracker_accounts WHERE id = ?').get('gh-app');
      assert.equal(row.auth_kind, 'github-app');
      const config = JSON.parse(row.config);
      assert.equal(config.repository, REPO);
      assert.equal(config.app_id, '12345');
      assert.equal(config.installation_id, '67890');
    } finally {
      db3.close();
    }

    const appMissing = s.run([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-app-bad',
      '--repository', REPO,
      '--auth', 'github-app',
      '--secret-env', 'GH_APP_KEY',
    ]);
    assert.equal(appMissing.status, 1);
    assert.match(appMissing.stderr, /app-id|app_id|installation-id|installation_id/i);

    const list = s.json(['tracker', 'list']);
    assertNoSecrets('cli add', [out(added), out(ownerRepo), out(app), JSON.stringify(list)]);
  } finally {
    s.cleanup();
  }
});

async function startFakeGithub({ token = GH_PAT } = {}) {
  let nextTimestamp = Date.parse('2026-01-02T03:04:05Z');
  const state = {
    requests: [],
    issues: new Map(),
    comments: new Map(),
    nextNumber: 1,
    nextId: 9000,
    nextCommentId: 7000,
  };
  let baseUrl = '';
  const timestamp = () => {
    nextTimestamp += 1000;
    return new Date(nextTimestamp).toISOString();
  };
  const issuePayload = (issue) => ({
    id: issue.id,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    state_reason: issue.state_reason,
    labels: issue.labels.map((name) => ({ id: 1, name })),
    milestone: issue.milestone ? { number: issue.milestone, title: `Milestone ${issue.milestone}` } : null,
    assignee: issue.assignees[0] ? { login: issue.assignees[0], id: 5, name: issue.assignees[0] } : null,
    assignees: issue.assignees.map((login) => ({ login, id: 5, name: login })),
    html_url: `${baseUrl}/${REPO}/issues/${issue.number}`,
    updated_at: issue.updated_at,
    created_at: issue.created_at,
  });
  const addIssue = ({
    title = 'Issue title',
    body = 'Issue body',
    state: issueState = 'open',
    stateReason = null,
    labels = [],
    milestone = null,
    assignees = [],
  } = {}) => {
    const issue = {
      id: state.nextId++,
      number: state.nextNumber++,
      title,
      body,
      state: issueState,
      state_reason: stateReason,
      labels: [...labels],
      milestone,
      assignees: [...assignees],
      updated_at: timestamp(),
      created_at: timestamp(),
    };
    state.issues.set(issue.number, issue);
    return issue;
  };
  const commentPayload = (issueNumber, comment) => ({
    id: comment.id,
    body: comment.body,
    user: comment.user,
    created_at: comment.created_at,
    updated_at: comment.updated_at,
    html_url: `${baseUrl}/${REPO}/issues/${issueNumber}#issuecomment-${comment.id}`,
  });
  const addComment = (issueNumber, { body, user = { login: 'reviewer', id: 77, name: 'Review User' } } = {}) => {
    const issue = state.issues.get(Number(issueNumber));
    if (!issue) throw new Error(`No fake issue ${issueNumber}`);
    const at = timestamp();
    const comment = {
      id: state.nextCommentId++,
      body,
      user,
      created_at: at,
      updated_at: at,
    };
    if (!state.comments.has(issue.number)) state.comments.set(issue.number, []);
    state.comments.get(issue.number).push(comment);
    return comment;
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, baseUrl || 'http://127.0.0.1');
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

      if (req.headers.authorization !== `Bearer ${token}`) {
        send(401, { message: 'Bad credentials' }, {}, 'Unauthorized');
        return;
      }

      if (req.method === 'GET' && url.pathname === '/user') {
        send(200, { login: 'gh-e2e', id: 100, name: 'GitHub E2E' });
        return;
      }

      if (req.method === 'GET' && url.pathname === `/repos/${REPO}`) {
        send(200, { id: 500, name: 'app', full_name: REPO, html_url: `${baseUrl}/${REPO}` });
        return;
      }

      if (req.method === 'POST' && url.pathname === `/repos/${REPO}/issues`) {
        const issue = addIssue({
          title: body?.title ?? '',
          body: body?.body ?? '',
          labels: Array.isArray(body?.labels) ? body.labels : [],
          milestone: body?.milestone ?? null,
          assignees: Array.isArray(body?.assignees) ? body.assignees : [],
        });
        send(201, issuePayload(issue));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/search/issues') {
        const q = url.searchParams.get('q') ?? '';
        const labelMatches = [...q.matchAll(/label:"([^"]+)"/g)].map((match) => match[1]);
        let issues = [...state.issues.values()];
        if (labelMatches.length) {
          issues = issues.filter((issue) => labelMatches.every((label) => issue.labels.includes(label)));
        }
        send(200, {
          total_count: issues.length,
          incomplete_results: false,
          items: issues.map(issuePayload),
        });
        return;
      }

      let match = url.pathname.match(new RegExp(`^/repos/${REPO}/issues/(\\d+)/comments$`));
      if (match && req.method === 'GET') {
        const comments = state.comments.get(Number(match[1])) ?? [];
        send(200, comments.map((comment) => commentPayload(Number(match[1]), comment)));
        return;
      }
      if (match && req.method === 'POST') {
        const comment = addComment(Number(match[1]), { body: body?.body ?? '' });
        send(201, commentPayload(Number(match[1]), comment));
        return;
      }

      match = url.pathname.match(new RegExp(`^/repos/${REPO}/issues/(\\d+)$`));
      if (match) {
        const number = Number(match[1]);
        const issue = state.issues.get(number);
        if (!issue) {
          send(404, { message: 'Not Found' }, {}, 'Not Found');
          return;
        }
        if (req.method === 'GET') {
          send(200, issuePayload(issue));
          return;
        }
        if (req.method === 'PATCH') {
          if (body && Object.hasOwn(body, 'title')) issue.title = body.title;
          if (body && Object.hasOwn(body, 'body')) issue.body = body.body;
          if (body && Object.hasOwn(body, 'labels')) issue.labels = [...body.labels];
          if (body && Object.hasOwn(body, 'milestone')) issue.milestone = body.milestone;
          if (body && Object.hasOwn(body, 'assignees')) issue.assignees = [...body.assignees];
          if (body && Object.hasOwn(body, 'state')) {
            issue.state = body.state;
            if (body.state === 'closed') issue.state_reason = body.state_reason ?? 'completed';
            else issue.state_reason = null;
          } else if (body && Object.hasOwn(body, 'state_reason')) {
            issue.state_reason = body.state_reason;
          }
          issue.updated_at = timestamp();
          send(200, issuePayload(issue));
          return;
        }
      }

      send(404, { message: 'Not Found' }, {}, 'Not Found');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    state,
    get baseUrl() { return baseUrl; },
    addIssue,
    addComment,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('loopback github task start sync links issue and doctor test pass', async () => {
  const server = await startFakeGithub();
  const s = sandbox();
  try {
    await s.asyncInit();
    const added = await s.asyncJson([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-main',
      '--url', server.baseUrl,
      '--repository', REPO,
      '--auth', 'pat',
      '--secret-env', 'GH_PAT',
    ], { env: { GH_PAT } });
    assert.equal(added.provider, 'github');
    assert.equal(added.repository, REPO);

    const bound = await s.asyncJson([
      'tracker', 'bind',
      '--tracker', 'gh-main',
      '--external', REPO,
      '--project', 'TRK',
      '--direction', 'both',
      '--import', 'backlog',
    ], { env: { GH_PAT } });
    assert.equal(bound.binding.external_project_key, REPO);

    const started = await s.asyncJson(['task', 'start', 'Loopback github task', '--tag', 'docs'], { env: { GH_PAT } });
    assert.equal(started.task.id, 'TRK-1');
    assert.equal(started.task.status, 'in_progress');
    assert.equal(server.state.requests.length, 0, 'task start must not call GitHub');

    const synced = await s.asyncJson(['tracker', 'sync', '--limit', '5'], { env: { GH_PAT } });
    assert.equal(synced.claimed, 1);
    assert.equal(synced.done, 1);
    assert.equal(synced.failed, 0);

    const [issue] = [...server.state.issues.values()];
    assert.ok(issue, 'GitHub issue must be created');
    assert.ok(issue.labels.includes('aks'), JSON.stringify(issue.labels));
    assert.ok(issue.labels.includes('aks-TRK-1'), JSON.stringify(issue.labels));
    assert.match(issue.body, /AKS: TRK-1/);
    const externalKey = `${REPO}#${issue.number}`;
    const externalUrl = `${server.baseUrl}/${REPO}/issues/${issue.number}`;
    const createRequest = server.state.requests.find((call) => call.method === 'POST' && call.path === `/repos/${REPO}/issues`);
    assert.equal(createRequest.headers.accept, 'application/vnd.github+json');
    assert.equal(createRequest.headers['x-github-api-version'], '2022-11-28');
    assert.equal(createRequest.headers.authorization, `Bearer ${GH_PAT}`);

    const shown = await s.asyncJson(['task', 'show', 'TRK-1']);
    assert.equal(shown.tracker_links.length, 1);
    assert.equal(shown.tracker_links[0].provider, 'github');
    assert.equal(shown.tracker_links[0].external_key, externalKey);
    assert.equal(shown.tracker_links[0].external_url, externalUrl);
    assert.equal(shown.tracker_links[0].sync_state, 'linked');
    const shownText = await s.asyncRun(['task', 'show', 'TRK-1']);
    assert.equal(shownText.status, 0, shownText.stderr);
    assert.match(shownText.stdout, new RegExp(`Tracker: ${externalKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

    const tested = await s.asyncJson(['tracker', 'test', 'gh-main'], { env: { GH_PAT } });
    assert.equal(tested.ok, true);
    assert.equal(tested.provider, 'github');
    assert.equal(tested.user.login, 'gh-e2e');
    assert.equal(tested.user.displayName, 'GitHub E2E');

    const doctor = await s.asyncJson(['tracker', 'doctor', '--project', 'TRK'], { env: { GH_PAT } });
    assert.equal(doctor.ok, true);
    assert.equal(doctor.errors, 0);
    assert.ok(doctor.checks.some((check) => check.name.endsWith(':connection') && check.status === 'ok'));
    assert.ok(doctor.checks.some((check) => check.name.endsWith(':project') && check.status === 'ok'));

    const status = await s.asyncJson(['tracker', 'status', '--task', 'TRK-1'], { env: { GH_PAT } });
    assert.equal(status.counts.links, 1);
    assert.equal(status.counts.outbox.done, 1);
    assert.equal(status.links[0].external_key, externalKey);

    const db = s.openDb();
    let dump;
    try {
      dump = {
        accounts: db.prepare('SELECT * FROM tracker_accounts').all(),
        bindings: db.prepare('SELECT * FROM tracker_projects').all(),
        links: db.prepare('SELECT * FROM task_tracker_links').all(),
      };
      assert.equal(JSON.parse(dump.accounts[0].config).repository, REPO);
    } finally {
      db.close();
    }

    assertNoSecrets('github e2e', [
      out(added),
      JSON.stringify(bound),
      out(started),
      JSON.stringify(synced),
      JSON.stringify(shown),
      out(shownText),
      JSON.stringify(tested),
      JSON.stringify(doctor),
      JSON.stringify(status),
      JSON.stringify(dump),
    ]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('loopback github task updates transitions comments through sync', async () => {
  const server = await startFakeGithub();
  const s = sandbox();
  try {
    await s.asyncInit();
    await s.asyncJson([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-main',
      '--url', server.baseUrl,
      '--repository', REPO,
      '--secret-env', 'GH_PAT',
    ], { env: { GH_PAT } });
    await s.asyncJson([
      'tracker', 'bind',
      '--tracker', 'gh-main',
      '--external', REPO,
      '--project', 'TRK',
      '--direction', 'push',
    ], { env: { GH_PAT } });
    await s.asyncJson(['task', 'start', 'Loopback update task', '--tag', 'docs'], { env: { GH_PAT } });
    await s.asyncJson(['tracker', 'sync', '--limit', '5'], { env: { GH_PAT } });
    const [issue] = [...server.state.issues.values()];
    assert.ok(issue);

    const assigned = await s.asyncJson(['task', 'assign', 'TRK-1', '--assignee', 'thr_agent_1'], { env: { GH_PAT } });
    assert.equal(assigned.task.assignee, 'thr_agent_1');
    const updated = await s.asyncJson(['tracker', 'sync', '--limit', '5'], { env: { GH_PAT } });
    assert.equal(updated.claimed, 1);
    assert.equal(updated.done, 1);
    const patch = server.state.requests.find((call) => call.method === 'PATCH' && call.path === `/repos/${REPO}/issues/${issue.number}`);
    assert.ok(patch, 'update_fields must PATCH the GitHub issue');
    assert.equal(patch.body.title, 'Loopback update task');
    assert.ok(Array.isArray(patch.body.labels) && patch.body.labels.includes('aks-TRK-1'));

    const reportsDir = path.join(s.project, 'Reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.writeFileSync(
      path.join(reportsDir, 'TRK-1.md'),
      '# TRK-1. Loopback update task\n\n## Why\nShip GitHub integration.\n\n## Result\nDone.\n',
    );
    const done = await s.asyncJson(['task', 'done', 'TRK-1', '--score', '8', '--report'], { env: { GH_PAT } });
    assert.equal(done.task.status, 'done');

    const flushed = await s.asyncJson(['tracker', 'sync', '--limit', '10'], { env: { GH_PAT } });
    assert.equal(flushed.done, 2);
    assert.equal(flushed.failed, 0);
    const current = server.state.issues.get(issue.number);
    assert.equal(current.state, 'closed');
    assert.equal(current.state_reason, 'completed');
    const comments = server.state.comments.get(issue.number) ?? [];
    assert.equal(comments.length, 1);
    assert.match(comments[0].body, /8\/10/);
    assert.match(comments[0].body, /Reports\/TRK-1\.md/);
    assert.match(comments[0].body, /\[aks:outbox:/);

    const status = await s.asyncJson(['tracker', 'status', '--task', 'TRK-1'], { env: { GH_PAT } });
    assert.equal(status.counts.outbox.pending, 0);
    assert.equal(status.counts.outbox.done, 4);
    assert.equal(status.links[0].sync_state, 'linked');

    assertNoSecrets('github update/transition/comment', [
      out(assigned),
      JSON.stringify(updated),
      JSON.stringify(done),
      JSON.stringify(flushed),
      JSON.stringify(status),
    ]);
  } finally {
    await server.close();
    s.cleanup();
  }
});

test('loopback github pull imports issues and saves comments memory', async () => {
  const server = await startFakeGithub();
  const s = sandbox();
  try {
    await s.asyncInit();
    await s.asyncJson([
      'tracker', 'add',
      '--provider', 'github',
      '--name', 'gh-main',
      '--url', server.baseUrl,
      '--repository', REPO,
      '--secret-env', 'GH_PAT',
    ], { env: { GH_PAT } });
    await s.asyncJson([
      'tracker', 'bind',
      '--tracker', 'gh-main',
      '--external', REPO,
      '--project', 'TRK',
      '--direction', 'both',
      '--import', 'backlog',
    ], { env: { GH_PAT } });
    await s.asyncJson(['task', 'start', 'Loopback pull task', '--tag', 'docs'], { env: { GH_PAT } });
    await s.asyncJson(['tracker', 'sync', '--limit', '5'], { env: { GH_PAT } });

    const externalIssue = server.addIssue({
      title: 'External GitHub issue',
      body: 'Body from GitHub',
      state: 'open',
      labels: ['external'],
    });
    const externalComment = server.addComment(externalIssue.number, { body: 'External comment from reviewer' });
    server.addComment(1, { body: 'Synced report [aks:outbox:1]' });

    const db = s.openDb();
    let memoryBefore;
    try {
      const row = db.prepare('SELECT config FROM tracker_projects WHERE id = 1').get();
      const config = JSON.parse(row.config || '{}');
      config.comments = 'pull';
      db.prepare('UPDATE tracker_projects SET config = ? WHERE id = 1').run(JSON.stringify(config));
      memoryBefore = db.prepare('SELECT COUNT(*) AS count FROM memories').get().count;
    } finally {
      db.close();
    }

    const pulled = await s.asyncJson(['tracker', 'sync', '--direction', 'pull', '--limit', '10'], { env: { GH_PAT } });
    assert.equal(pulled.imported, 1);
    assert.equal(pulled.comments_saved, 1);
    assert.ok(pulled.comments_skipped >= 1);
    assert.deepEqual(pulled.errors, []);
    assert.equal(pulled.pull.tasks[0].external_key, `${REPO}#${externalIssue.number}`);
    const searchRequest = server.state.requests.find((call) => call.path === '/search/issues');
    assert.ok(searchRequest, 'pull must call GitHub search');
    assert.match(searchRequest.query.q, new RegExp(`repo:${REPO.replace('/', '\\/')}`));

    const imported = await s.asyncJson(['task', 'show', 'TRK-2']);
    assert.equal(imported.status, 'planned');
    assert.equal(imported.description, 'External GitHub issue');
    assert.equal(imported.tracker_links.length, 1);
    assert.equal(imported.tracker_links[0].external_key, `${REPO}#${externalIssue.number}`);
    assert.equal(imported.tracker_links[0].external_url, `${server.baseUrl}/${REPO}/issues/${externalIssue.number}`);

    const db2 = s.openDb();
    try {
      const memoryRows = db2.prepare("SELECT * FROM memories WHERE key LIKE 'github.comment.%'").all();
      assert.equal(memoryRows.length, 1);
      const memory = memoryRows[0];
      assert.equal(memory.key, `github.comment.${externalIssue.id}.${externalComment.id}`);
      assert.equal(memory.source, 'github');
      assert.equal(memory.body, 'External comment from reviewer');
      assert.equal(memory.task_id, 'TRK-2');
      assert.equal(memory.scope, 'task');
      const metadata = JSON.parse(memory.metadata);
      assert.equal(metadata.provider, 'github');
      assert.equal(metadata.issue_key, `${REPO}#${externalIssue.number}`);
      assert.equal(db2.prepare("SELECT COUNT(*) AS count FROM memories WHERE key LIKE 'jira.comment.%'").get().count, 0);
    } finally {
      db2.close();
    }

    const again = await s.asyncJson(['tracker', 'sync', '--direction', 'pull', '--limit', '10'], { env: { GH_PAT } });
    assert.equal(again.imported, 0);
    assert.equal(again.comments_saved, 0);
    const db3 = s.openDb();
    try {
      assert.equal(db3.prepare("SELECT COUNT(*) AS count FROM tasks WHERE project_id = (SELECT id FROM projects WHERE code = 'TRK')").get().count, 2);
      assert.equal(db3.prepare("SELECT COUNT(*) AS count FROM memories WHERE key LIKE 'github.comment.%'").get().count, 1);
      assert.ok(db3.prepare('SELECT COUNT(*) AS count FROM memories').get().count > memoryBefore);
    } finally {
      db3.close();
    }

    assertNoSecrets('github pull/comments', [
      JSON.stringify(pulled),
      JSON.stringify(imported),
      JSON.stringify(again),
    ]);
  } finally {
    await server.close();
    s.cleanup();
  }
});
