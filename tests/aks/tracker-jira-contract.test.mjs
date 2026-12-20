import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTrackerAdapter } from '../../src/aks/integrations/registry.mjs';

const TOKEN = 'pat-token-value-abcdef';
const BASE = 'https://jira.example.com';

function json(body, init = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

function account(config = {}) {
  return {
    id: 'jira-main',
    provider: 'jira',
    base_url: BASE,
    auth_kind: 'pat',
    secret_ref: 'JIRA_PAT',
    config: JSON.stringify({ deployment: 'server', ...config }),
  };
}

function adapter(fetchImpl, config = {}) {
  return createTrackerAdapter({ account: account(config), secret: TOKEN, fetchImpl, retries: 0 });
}

function recorded(fetchImpl) {
  const calls = [];
  const wrapped = async (url, init = {}) => {
    calls.push({ url, init });
    return fetchImpl(url, init, calls.length);
  };
  return { calls, fetchImpl: wrapped };
}

test('jira createIssue builds the v2 payload and returns external id and key', async () => {
  const { calls, fetchImpl } = recorded(async () => json({ id: '10001', key: 'PROJ-7' }));
  const jira = adapter(fetchImpl);

  const created = await jira.createIssue({
    projectKey: 'PROJ',
    summary: 'T-07: Jira adapter REST v2',
    description: 'AKS: AKS-29\nStatus: in_progress',
    issueType: 'Task',
    labels: ['aks', 'aks-AKS-29'],
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/rest/api/2/issue`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    fields: {
      project: { key: 'PROJ' },
      summary: 'T-07: Jira adapter REST v2',
      issuetype: { name: 'Task' },
      description: 'AKS: AKS-29\nStatus: in_progress',
      labels: ['aks', 'aks-AKS-29'],
    },
  });
  assert.deepEqual(created, {
    externalId: '10001',
    key: 'PROJ-7',
    url: `${BASE}/browse/PROJ-7`,
    version: null,
  });
});

test('jira updateIssue sends only changed fields', async () => {
  const { calls, fetchImpl } = recorded(async () => new Response(null, { status: 204 }));
  const jira = adapter(fetchImpl);

  await jira.updateIssue({ issueKey: 'PROJ-7', summary: 'New summary' });
  assert.deepEqual(JSON.parse(calls[0].init.body), { fields: { summary: 'New summary' } });

  await jira.updateIssue({ issueKey: 'PROJ-7', labels: ['aks', 'aks-AKS-29'] });
  assert.deepEqual(JSON.parse(calls[1].init.body), { fields: { labels: ['aks', 'aks-AKS-29'] } });

  assert.equal(calls[0].url, `${BASE}/rest/api/2/issue/PROJ-7`);
  assert.equal(calls[0].init.method, 'PUT');
  await assert.rejects(jira.updateIssue({ issueKey: 'PROJ-7' }), /at least one field/i);
  assert.equal(calls.length, 2, 'an empty update must not reach Jira');
});

test('jira transitionIssue uses mapping id and rejects ambiguous names', async () => {
  const transitions = {
    transitions: [
      { id: '11', name: 'To Do', to: { id: '1', name: 'To Do' } },
      { id: '21', name: 'Start Progress', to: { id: '3', name: 'In Progress' } },
    ],
  };
  const { calls, fetchImpl } = recorded(async (url, init) => (
    init.method === 'GET' ? json(transitions) : new Response(null, { status: 204 })
  ));
  const jira = adapter(fetchImpl);

  const byId = await jira.transitionIssue({
    issueKey: 'PROJ-7',
    status: 'in_progress',
    mapping: { transitions: { in_progress: '21' } },
  });

  assert.equal(calls[0].url, `${BASE}/rest/api/2/issue/PROJ-7/transitions`);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[1].url, `${BASE}/rest/api/2/issue/PROJ-7/transitions`);
  assert.equal(calls[1].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[1].init.body), { transition: { id: '21' } });
  assert.deepEqual(byId, { id: '21', name: 'Start Progress', to: { id: '3', name: 'In Progress' } });

  const byName = await jira.transitionIssue({ issueKey: 'PROJ-7', status: 'In Progress' });
  assert.deepEqual(JSON.parse(calls[3].init.body), { transition: { id: '21' } });
  assert.equal(byName.id, '21');

  const ambiguous = {
    transitions: [
      { id: '21', name: 'Start Progress', to: { id: '3', name: 'In Progress' } },
      { id: '22', name: 'Reopen progress', to: { id: '3', name: 'In Progress' } },
    ],
  };
  const second = recorded(async (url, init) => (
    init.method === 'GET' ? json(ambiguous) : new Response(null, { status: 204 })
  ));
  const ambiguousJira = adapter(second.fetchImpl);
  await assert.rejects(
    ambiguousJira.transitionIssue({ issueKey: 'PROJ-7', status: 'In Progress' }),
    (error) => {
      assert.match(error.message, /ambiguous/i);
      assert.match(error.message, /21/);
      assert.match(error.message, /22/);
      return true;
    },
  );
  assert.equal(second.calls.filter((call) => call.init.method === 'POST').length, 0);
});

test('jira transitionIssue applies the mapped resolution', async () => {
  const transitions = {
    transitions: [{ id: '31', name: 'Close', to: { id: '6', name: 'Done' } }],
  };
  const { calls, fetchImpl } = recorded(async (url, init) => (
    init.method === 'GET' ? json(transitions) : new Response(null, { status: 204 })
  ));
  const jira = adapter(fetchImpl);

  await jira.transitionIssue({ issueKey: 'PROJ-7', status: 'not_done' });

  assert.deepEqual(JSON.parse(calls[1].init.body), {
    transition: { id: '31' },
    fields: { resolution: { name: "Won't Do" } },
  });
});

test('jira addComment attaches the marker', async () => {
  const bodies = [];
  const { calls, fetchImpl } = recorded(async (url, init) => {
    const body = JSON.parse(init.body).body;
    bodies.push(body);
    return json({ id: String(500 + bodies.length), created: '2026-01-02T03:04:05.000+0000', body });
  });
  const jira = adapter(fetchImpl);

  const comment = await jira.addComment({
    issueKey: 'PROJ-7',
    body: 'Report ready',
    marker: '[aks:AKS-29]',
  });

  assert.equal(calls[0].url, `${BASE}/rest/api/2/issue/PROJ-7/comment`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(bodies[0], 'Report ready\n\n[aks:AKS-29]');
  assert.deepEqual(comment, {
    id: '501',
    created: '2026-01-02T03:04:05.000+0000',
    body: 'Report ready\n\n[aks:AKS-29]',
  });

  await jira.addComment({ issueKey: 'PROJ-7', body: 'Report ready\n\n[aks:AKS-29]', marker: '[aks:AKS-29]' });
  assert.equal(bodies[1], 'Report ready\n\n[aks:AKS-29]', 'the marker must not be duplicated');
});

test('jira getIssue normalizes status and description', async () => {
  const issue = {
    id: '10001',
    key: 'PROJ-7',
    fields: {
      summary: 'T-07: Jira adapter REST v2',
      description: 'Plain wiki text\n\nAKS: AKS-29',
      status: { id: '3', name: 'In Progress', statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' } },
      labels: ['aks', 'aks-AKS-29'],
      updated: '2026-01-02T03:04:05.000+0000',
    },
  };
  const { calls, fetchImpl } = recorded(async () => json(issue));
  const jira = adapter(fetchImpl);

  const result = await jira.getIssue({ issueKey: 'PROJ-7' });

  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/rest/api/2/issue/PROJ-7');
  for (const field of ['summary', 'description', 'status', 'labels', 'updated']) {
    assert.ok(url.searchParams.get('fields').split(',').includes(field), `missing field ${field}`);
  }
  assert.equal(typeof result.description, 'string');
  assert.deepEqual(result, {
    id: '10001',
    key: 'PROJ-7',
    summary: 'T-07: Jira adapter REST v2',
    description: 'Plain wiki text\n\nAKS: AKS-29',
    status: { id: '3', name: 'In Progress', category: 'In Progress', categoryKey: 'indeterminate' },
    priority: null,
    assignee: null,
    resolution: null,
    labels: ['aks', 'aks-AKS-29'],
    updated: '2026-01-02T03:04:05.000+0000',
    url: `${BASE}/browse/PROJ-7`,
  });

  await jira.getIssue({ issueKey: 'PROJ-7', fields: ['summary', 'status'] });
  assert.equal(new URL(calls[1].url).searchParams.get('fields'), 'summary,status');
});

test('jira searchIssues sends JQL and paginates', async () => {
  const issue = {
    id: '10001',
    key: 'PROJ-7',
    fields: {
      summary: 'T-07: Jira adapter REST v2',
      status: { id: '3', name: 'In Progress', statusCategory: { name: 'In Progress' } },
      labels: ['aks-AKS-29'],
    },
  };
  const { calls, fetchImpl } = recorded(async () => json({
    startAt: 1,
    maxResults: 1,
    total: 2,
    issues: [issue],
  }));
  const jira = adapter(fetchImpl);

  const result = await jira.searchIssues({
    jql: 'project = PROJ AND labels = aks-AKS-29 ORDER BY updated DESC',
    limit: 1,
    startAt: 1,
    fields: ['summary', 'status'],
  });

  const url = new URL(calls[0].url);
  assert.equal(url.pathname, '/rest/api/2/search');
  assert.equal(url.searchParams.get('jql'), 'project = PROJ AND labels = aks-AKS-29 ORDER BY updated DESC');
  assert.equal(url.searchParams.get('startAt'), '1');
  assert.equal(url.searchParams.get('maxResults'), '1');
  assert.equal(url.searchParams.get('fields'), 'summary,status');
  assert.equal(result.total, 2);
  assert.equal(result.startAt, 1);
  assert.equal(result.maxResults, 1);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0].key, 'PROJ-7');
  assert.equal(result.issues[0].status.name, 'In Progress');
  assert.equal(result.issues[0].url, `${BASE}/browse/PROJ-7`);
});

test('jira errors map 400, 401, 403 and 404 to readable messages without the token', async () => {
  const expected = [
    [400, /bad request/i],
    [401, /authentication failed/i],
    [403, /access denied/i],
    [404, /not found/i],
  ];

  for (const [status, pattern] of expected) {
    const { fetchImpl } = recorded(async () => new Response(
      JSON.stringify({ errorMessages: [`denied ${TOKEN}`], errors: {} }),
      { status, statusText: 'Failure', headers: { 'content-type': 'application/json' } },
    ));
    const jira = adapter(fetchImpl);

    await assert.rejects(jira.getIssue({ issueKey: 'PROJ-7' }), (error) => {
      assert.equal(error.status, status);
      assert.match(error.message, pattern);
      const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      assert.ok(!serialized.includes(TOKEN), `the token leaked for HTTP ${status}`);
      return true;
    });
  }
});
