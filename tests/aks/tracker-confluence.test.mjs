import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openMemory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { addTrackerAccount, bindTrackerProject, trackerDoctor, trackerStatus } from '../../src/aks/integrations/tracker.mjs';
import { authHeaders, createDocAdapter, docProviderNames, providerNames, verifyTrackerAccount } from '../../src/aks/integrations/registry.mjs';
import { markdownToStorage } from '../../src/aks/integrations/confluence-format.mjs';
import { bindDocProject, docsPush, docsStatus } from '../../src/aks/integrations/docs.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const AKS22_REPORT = path.join(REPO_ROOT, 'tests', 'fixtures', 'aks-22-report.md');
const TOKEN = 'confluence-pat-secret-1234567890';
const BASIC_SECRET = 'confluence-basic-secret-0987654321';
const BASE = 'http://127.0.0.1:4010';
const T0 = 1_700_000_000_000;
const T1 = T0 + 60_000;
const T2 = T0 + 120_000;
const T3 = T0 + 180_000;
const T4 = T0 + 240_000;

function jsonResponse(body, status = 200, statusText) {
  return new Response(JSON.stringify(body), {
    status,
    ...(statusText !== undefined ? { statusText } : {}),
    headers: { 'content-type': 'application/json' },
  });
}

function headerValue(headers, name) {
  if (!headers) return undefined;
  if (typeof headers.get === 'function') return headers.get(name);
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return entry ? entry[1] : undefined;
}

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const rawBody = init.body;
    let body = null;
    if (rawBody) {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    }
    const entry = {
      url: String(url),
      pathname: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      method: String(init.method ?? 'GET').toUpperCase(),
      headers: init.headers ?? {},
      body,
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
  baseUrl = BASE,
  secretRef = 'CONFLUENCE_PAT',
  provider = 'confluence',
} = {}) {
  return {
    id: 'conf-main',
    provider,
    name: 'conf-main',
    base_url: baseUrl,
    auth_kind: authKind,
    secret_ref: secretRef,
    config: JSON.stringify(config),
  };
}

function makeAdapter(handler, { secret = TOKEN, account: acc = account(), ...rest } = {}) {
  const fetchImpl = fakeFetch(handler);
  const adapter = createDocAdapter({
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

function pagePayload({
  id = '1001',
  title = 'Page',
  spaceKey = 'DOCS',
  version = 1,
  storage = '<p>Hello</p>',
  labels = ['aks', 'aks-report', 'AKS-1'],
  ancestors = [],
  webui = `/display/${spaceKey}/${encodeURIComponent(title)}`,
} = {}) {
  return {
    id: String(id),
    type: 'page',
    status: 'current',
    title,
    space: { key: spaceKey, name: spaceKey },
    version: { number: version, minorEdit: false },
    body: { storage: { value: storage, representation: 'storage' } },
    metadata: { labels: { results: labels.map((name) => ({ prefix: 'global', name })) } },
    ancestors: ancestors.map((item) => ({ id: String(item) })),
    _links: webui ? { webui, base: BASE, context: '' } : {},
  };
}

function createConfluenceState({
  auth = { type: 'bearer', token: TOKEN },
  baseUrl = BASE,
  user = { username: 'confluence-agent', displayName: 'Confluence Agent', email: 'agent@example.com', userKey: 'u1' },
} = {}) {
  const state = {
    auth,
    baseUrl,
    user,
    pages: new Map(),
    nextId: 1000,
    requests: [],
    labelRequests: [],
  };

  state.seedPage = ({
    id,
    title,
    spaceKey = 'DOCS',
    version = 1,
    storage = '',
    labels = [],
    ancestors = [],
  }) => {
    const pageId = String(id ?? state.nextId++);
    const page = {
      id: pageId,
      title,
      spaceKey,
      version,
      storage,
      labels: [...labels],
      ancestors: ancestors.map((item) => String(item)),
      type: 'page',
      status: 'current',
    };
    state.pages.set(pageId, page);
    return page;
  };

  state.editPage = (id, { title, storage, labels, version } = {}) => {
    const page = state.pages.get(String(id));
    if (!page) throw new Error(`Fake page not found: ${id}`);
    if (title !== undefined) page.title = String(title);
    if (storage !== undefined) page.storage = String(storage);
    if (labels !== undefined) page.labels = [...labels];
    page.version = version === undefined ? page.version + 1 : Number(version);
    return page;
  };

  state.payload = (page) => {
    const payload = pagePayload({
      id: page.id,
      title: page.title,
      spaceKey: page.spaceKey,
      version: page.version,
      storage: page.storage,
      labels: page.labels,
      ancestors: page.ancestors,
    });
    payload._links.base = baseUrl;
    return payload;
  };

  return state;
}

function handleConfluence(state, entry) {
  state.requests.push(entry);
  const authorization = headerValue(entry.headers, 'authorization');
  const validBearer = state.auth.type === 'bearer' && authorization === `Bearer ${state.auth.token}`;
  const validBasic = state.auth.type === 'basic'
    && authorization === `Basic ${Buffer.from(`${state.auth.email}:${state.auth.secret}`).toString('base64')}`;
  if (!validBearer && !validBasic) {
    return { status: 401, statusText: 'Unauthorized', body: { message: 'Unauthorized' } };
  }
  const method = entry.method;
  const pathname = entry.pathname;
  if (method === 'GET' && pathname === '/rest/api/user/current') {
    return { status: 200, body: state.user };
  }
  if (method === 'GET' && pathname === '/rest/api/content') {
    const space = entry.query.spaceKey ?? null;
    const title = entry.query.title ?? null;
    const found = [...state.pages.values()].filter((page) => (
      (!space || page.spaceKey === space)
      && (!title || page.title === title)
    ));
    return {
      status: 200,
      body: { results: found.map(state.payload), size: found.length, start: 0, limit: 20 },
    };
  }
  if (method === 'POST' && pathname === '/rest/api/content') {
    const body = entry.body ?? {};
    const spaceKey = body.space?.key ?? null;
    const title = body.title ?? '';
    if (body.type !== 'page' || !spaceKey || !title) {
      return { status: 422, statusText: 'Unprocessable Entity', body: { message: 'Validation failed' } };
    }
    const id = String(state.nextId++);
    const page = state.seedPage({
      id,
      title,
      spaceKey,
      version: 1,
      storage: body.body?.storage?.value ?? '',
      labels: [],
      ancestors: Array.isArray(body.ancestors) && body.ancestors[0]?.id ? [String(body.ancestors[0].id)] : [],
    });
    return { status: 200, body: state.payload(page) };
  }
  let match = pathname.match(/^\/rest\/api\/content\/([^/]+)$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const page = state.pages.get(id);
    if (!page) return { status: 404, statusText: 'Not Found', body: { message: 'No content found' } };
    if (method === 'GET') return { status: 200, body: state.payload(page) };
    if (method === 'PUT') {
      const body = entry.body ?? {};
      const expected = Number(body.version?.number);
      if (body.id === undefined || String(body.id) !== id) {
        return { status: 422, statusText: 'Unprocessable Entity', body: { message: 'id mismatch' } };
      }
      if (!Number.isFinite(expected) || expected !== page.version + 1) {
        return { status: 409, statusText: 'Conflict', body: { message: 'Version conflict' } };
      }
      if (body.title !== undefined && body.title !== null) page.title = String(body.title);
      if (body.body?.storage?.value !== undefined) page.storage = String(body.body.storage.value);
      page.version = expected;
      return { status: 200, body: state.payload(page) };
    }
  }
  match = pathname.match(/^\/rest\/api\/content\/([^/]+)\/label$/);
  if (match) {
    const id = decodeURIComponent(match[1]);
    const page = state.pages.get(id);
    if (!page) return { status: 404, statusText: 'Not Found', body: { message: 'No content found' } };
    if (method === 'GET') {
      return {
        status: 200,
        body: { results: page.labels.map((name) => ({ prefix: 'global', name })), size: page.labels.length },
      };
    }
    if (method === 'POST') {
      const items = Array.isArray(entry.body) ? entry.body : (entry.body ? [entry.body] : []);
      state.labelRequests.push({ pageId: id, items });
      for (const item of items) {
        const name = typeof item === 'string' ? item : item?.name;
        if (!name) continue;
        if (!page.labels.some((label) => label.toLowerCase() === String(name).toLowerCase())) {
          page.labels.push(String(name));
        }
      }
      return {
        status: 200,
        body: { results: page.labels.map((name) => ({ prefix: 'global', name })), size: page.labels.length },
      };
    }
  }
  return { status: 404, statusText: 'Not Found', body: { message: 'Not found' } };
}

function confluenceFetch(state) {
  const fn = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const raw = init.body;
    let body = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const entry = {
      url: String(url),
      pathname: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      method: String(init.method ?? 'GET').toUpperCase(),
      headers: init.headers ?? {},
      body,
    };
    const out = handleConfluence(state, entry);
    return new Response(out.body === undefined || out.body === null ? null : JSON.stringify(out.body), {
      status: out.status,
      ...(out.statusText ? { statusText: out.statusText } : {}),
      headers: { 'content-type': 'application/json' },
    });
  };
  return fn;
}

async function startLoopbackConfluence(state) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      if (raw) {
        try { body = JSON.parse(raw); } catch { body = raw; }
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      const entry = {
        url: req.url,
        pathname: url.pathname,
        query: Object.fromEntries(url.searchParams),
        method: req.method,
        headers: req.headers,
        body,
      };
      const out = handleConfluence(state, entry);
      res.writeHead(out.status, {
        'content-type': 'application/json',
        ...(out.statusText ? { 'x-fake-status': out.statusText } : {}),
      });
      res.end(out.body === undefined || out.body === null ? '' : JSON.stringify(out.body));
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  state.baseUrl = baseUrl;
  return {
    server,
    baseUrl,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function cliSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-docs-cli-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'docs-cli-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.CONFLUENCE_PAT;
  delete env.CONFLUENCE_LOOP_PAT;
  const run = (args, { cwd = project, env: extra = {}, input } = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
      cwd,
      env: { ...env, ...extra },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { stderr += String(chunk); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve({ status: code === null ? 1 : code, signal, stdout, stderr });
    });
    child.stdin.end(input ?? '');
  });
  const json = async (args, options = {}) => {
    const result = await run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed: ${result.stderr}\n${result.stdout}`);
    return JSON.parse(result.stdout);
  };
  const init = async () => {
    await json(['init', '--yes', '--no-import', '--no-skills', '--no-timers']);
    await json(['project', 'init', '--code', 'AKS', '--skills', 'none']);
  };
  return {
    root,
    home,
    aksHome,
    project,
    env,
    run,
    json,
    init,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function makeSandbox({ accountBase = BASE, projectCode = 'AKS', taskId = 'AKS-1', report = '# Report AKS-1\n\nHello **world**\n' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-docs-unit-'));
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_test', projectDir, 'Docs Demo', projectCode, T0, T0);
  const accountRow = addTrackerAccount(db, {
    id: 'conf-main',
    provider: 'confluence',
    baseUrl: accountBase,
    authKind: 'pat',
    secretRef: 'CONFLUENCE_PAT',
  });
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get('p_test');
  const enqueueTask = (id, { reportText = report, projectId = 'p_test', number = null } = {}) => {
    const [code, numeric] = String(id).split('-');
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(
      id,
      projectId,
      number ?? Number(numeric ?? 1),
      `task ${id}`,
      'in_progress',
      '[]',
      T0,
      T0,
    );
    if (reportText !== null) {
      const reportsDir = path.join(projectDir, 'Reports');
      fs.mkdirSync(reportsDir, { recursive: true });
      fs.writeFileSync(path.join(reportsDir, `${id}.md`), reportText);
    }
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  };
  if (taskId) enqueueTask(taskId);
  return {
    root,
    aksHome,
    projectDir,
    p,
    db,
    project,
    accountRow,
    enqueueTask,
    reportPath: (id) => path.join(projectDir, 'Reports', `${id}.md`),
    cleanup() {
      try { db.close(); } catch { /* closed */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function callsOf(state, method, pathnamePattern = null) {
  return state.requests.filter((entry) => {
    if (method && entry.method !== method) return false;
    if (!pathnamePattern) return true;
    if (pathnamePattern instanceof RegExp) return pathnamePattern.test(entry.pathname);
    return entry.pathname === pathnamePattern;
  });
}

test('unit confluence converter renders safe storage xhtml for markdown fixtures', () => {
  const markdown = [
    '# Title',
    '',
    'Hello **bold** and *em* and `a < b` with [safe](https://example.com/docs) and [bad](javascript:alert(1)).',
    '',
    '```js',
    'const x = 1 < 2 && "ok";',
    '```',
    '',
    '- one',
    '- two',
    '',
    '1. first',
    '2. second',
    '',
    '> quoted **text**',
    '',
    '| Column | Value |',
    '| --- | --- |',
    '| `/rest/api/content` | <script>alert(1)</script> |',
    '',
    '---',
    '',
    '<script>alert("raw")</script>',
  ].join('\n');

  const storage = markdownToStorage(markdown);
  const again = markdownToStorage(markdown);
  assert.equal(storage, again, 'converter must be deterministic');
  assert.match(storage, /<h1>Title<\/h1>/);
  assert.match(storage, /<p>Hello <strong>bold<\/strong> and <em>em<\/em> and <code>a &lt; b<\/code>/);
  assert.match(storage, /<a href="https:\/\/example\.com\/docs">safe<\/a>/);
  assert.doesNotMatch(storage, /javascript:/i);
  assert.match(storage, /<pre><code>const x = 1 &lt; 2 &amp;&amp; &quot;ok&quot;;<\/code><\/pre>/);
  assert.match(storage, /<ul>[\s\S]*<li>one<\/li>[\s\S]*<li>two<\/li>[\s\S]*<\/ul>/);
  assert.match(storage, /<ol>[\s\S]*<li>first<\/li>[\s\S]*<li>second<\/li>[\s\S]*<\/ol>/);
  assert.match(storage, /<blockquote>[\s\S]*<strong>text<\/strong>[\s\S]*<\/blockquote>/);
  assert.match(storage, /<table>[\s\S]*<th>Column<\/th>[\s\S]*<th>Value<\/th>[\s\S]*<td><code>\/rest\/api\/content<\/code><\/td>[\s\S]*<\/table>/);
  assert.match(storage, /<hr\/>/);
  assert.doesNotMatch(storage, /<script/i);
  assert.match(storage, /&lt;script&gt;/);
});

test('unit confluence converter converts AKS-22 report fixture deterministically', () => {
  const markdown = fs.readFileSync(AKS22_REPORT, 'utf8');
  const first = markdownToStorage(markdown);
  const second = markdownToStorage(markdown);
  assert.equal(first, second);
  assert.match(first, /<h1>AKS-22\. Анализ и дизайн интеграции AKS с Jira, Confluence и другими трекерами<\/h1>/);
  assert.ok(first.includes('<h2>'), 'report headings must be converted to h2');
  assert.ok(first.includes('<table>'), 'report tables must be converted');
  assert.ok(first.includes('<th>Механизм</th>'), 'table headers must be converted');
  assert.ok(first.includes('<pre><code>'), 'fenced code blocks must be converted to pre/code');
  assert.ok(first.includes('&lt;?xml') || first.includes('&lt;') || first.includes('&amp;'), 'special chars must be escaped');
  assert.ok(!first.includes('<script'), 'raw html must not pass through');
});

test('unit confluence doc adapter is registered with documents capability and auth headers', () => {
  assert.ok(docProviderNames().includes('confluence'));
  assert.ok(providerNames().includes('jira'));
  assert.ok(providerNames().includes('github'));

  const pat = authHeaders(account(), TOKEN);
  assert.deepEqual(pat, { authorization: `Bearer ${TOKEN}` });

  const bearer = authHeaders(account({ authKind: 'bearer' }), TOKEN);
  assert.deepEqual(bearer, { authorization: `Bearer ${TOKEN}` });

  const basic = authHeaders(account({ authKind: 'basic', config: { email: 'agent@example.com' } }), BASIC_SECRET);
  assert.deepEqual(basic, {
    authorization: `Basic ${Buffer.from(`agent@example.com:${BASIC_SECRET}`).toString('base64')}`,
  });
  assert.throws(
    () => authHeaders(account({ authKind: 'basic' }), BASIC_SECRET),
    /email/i,
  );
  assert.throws(
    () => authHeaders(account({ authKind: 'oauth' }), TOKEN),
    /unsupported/i,
  );

  const { adapter } = makeAdapter(() => jsonResponse({}));
  assert.deepEqual([...adapter.capabilities], ['documents']);
  assert.throws(
    () => createDocAdapter({
      account: account({ provider: 'jira' }),
      secret: TOKEN,
      fetchImpl: async () => jsonResponse({}),
    }),
    /Unknown doc provider/i,
  );
});

test('unit confluence base url accepts https and loopback and rejects remote http', () => {
  const fetch = async () => jsonResponse({});
  assert.ok(createDocAdapter({
    account: account({ baseUrl: 'https://confluence.example.com' }),
    secret: TOKEN,
    fetchImpl: fetch,
  }));
  assert.ok(createDocAdapter({
    account: account({ baseUrl: 'http://127.0.0.1:4010' }),
    secret: TOKEN,
    fetchImpl: fetch,
  }));
  assert.ok(createDocAdapter({
    account: account({ baseUrl: 'http://localhost:4010' }),
    secret: TOKEN,
    fetchImpl: fetch,
  }));
  assert.throws(
    () => createDocAdapter({
      account: account({ baseUrl: 'http://confluence.example.com' }),
      secret: TOKEN,
      fetchImpl: fetch,
    }),
    /https/i,
  );
});

test('unit docs bind stores off direction binding and validates account space and root page', () => {
  const s = makeSandbox();
  try {
    const binding = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      rootPage: '42',
    });
    assert.equal(binding.direction, 'off');
    assert.equal(binding.provider, 'confluence');
    assert.equal(binding.tracker_id, 'conf-main');
    assert.equal(binding.external_project_key, 'DOCS');
    assert.equal(binding.space, 'DOCS');
    assert.equal(binding.root_page, '42');
    assert.equal(binding.kind, 'confluence_space');
    assert.equal(binding.config.kind, 'confluence_space');
    assert.equal(binding.config.space, 'DOCS');
    assert.equal(binding.config.root_page, '42');

    const row = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(binding.id);
    assert.equal(row.direction, 'off');
    const storedConfig = JSON.parse(row.config);
    assert.deepEqual(storedConfig, { kind: 'confluence_space', space: 'DOCS', root_page: '42' });
    assert.equal(row.external_project_id, 'DOCS');
    assert.equal(row.external_project_key, 'DOCS');
    assert.equal(row.project_id, s.project.id);

    const updated = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project.id,
      space: 'DOCS',
      rootPage: '77',
    });
    assert.equal(updated.id, binding.id);
    assert.equal(updated.revision, 2);
    assert.equal(updated.root_page, '77');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM tracker_projects').get().count, 1);

    assert.throws(
      () => bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: '' }),
      /space/i,
    );
    assert.throws(
      () => bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', rootPage: 'not-a-number' }),
      /numeric/i,
    );
    assert.throws(
      () => bindDocProject(s.db, { trackerId: 'missing', project: s.project, space: 'DOCS' }),
      /not found/i,
    );

    addTrackerAccount(s.db, {
      id: 'jira-main',
      provider: 'jira',
      baseUrl: 'https://jira.example.com',
      authKind: 'pat',
      secretRef: 'JIRA_PAT',
    });
    assert.throws(
      () => bindDocProject(s.db, { trackerId: 'jira-main', project: s.project, space: 'DOCS' }),
      /not a Confluence account/i,
    );
  } finally {
    s.cleanup();
  }
});

test('integration confluence adapter verify returns current user', async () => {
  const { adapter, calls } = makeAdapter((entry) => {
    assert.equal(entry.method, 'GET');
    assert.equal(entry.pathname, '/rest/api/user/current');
    assert.equal(headerValue(entry.headers, 'authorization'), `Bearer ${TOKEN}`);
    return jsonResponse({ username: 'jdoe', displayName: 'Jane Doe', email: 'jane@example.com', userKey: 'u1' });
  });

  const result = await adapter.verify();
  assert.equal(calls.length, 1);
  assert.equal(result.deployment, 'server');
  assert.equal(result.apiVersion, '1');
  assert.equal(result.user.name, 'jdoe');
  assert.equal(result.user.username, 'jdoe');
  assert.equal(result.user.displayName, 'Jane Doe');
  assert.equal(result.user.email, 'jane@example.com');
  assert.equal(result.user.emailAddress, 'jane@example.com');
  assert.ok(!JSON.stringify(result).includes(TOKEN));
});

test('integration confluence adapter findPage filters by space title and parent', async () => {
  const page = pagePayload({
    id: '1001',
    title: 'Report AKS-22',
    spaceKey: 'DOCS',
    version: 3,
    storage: '<h1>Report</h1>',
    labels: ['aks', 'aks-report'],
    ancestors: ['42', '77'],
  });
  const { adapter, calls } = makeAdapter((entry) => {
    assert.equal(entry.method, 'GET');
    assert.equal(entry.pathname, '/rest/api/content');
    assert.equal(entry.query.type, 'page');
    assert.equal(entry.query.spaceKey, 'DOCS');
    assert.equal(entry.query.title, 'Report AKS-22');
    assert.match(entry.query.expand, /version/);
    assert.match(entry.query.expand, /body\.storage/);
    assert.match(entry.query.expand, /metadata\.labels/);
    assert.match(entry.query.expand, /ancestors/);
    return jsonResponse({ results: [page] });
  });

  const found = await adapter.findPage({ space: 'DOCS', title: 'Report AKS-22', parentId: '77' });
  assert.equal(calls.length, 1);
  assert.equal(found.id, '1001');
  assert.equal(found.externalId, '1001');
  assert.equal(found.title, 'Report AKS-22');
  assert.equal(found.spaceKey, 'DOCS');
  assert.equal(found.version, 3);
  assert.equal(found.body, '<h1>Report</h1>');
  assert.equal(found.storage, '<h1>Report</h1>');
  assert.deepEqual(found.labels, ['aks', 'aks-report']);
  assert.equal(found.parentId, '77');
  assert.equal(found.url, `${BASE}/display/DOCS/Report%20AKS-22`);

  const wrongParent = await adapter.findPage({ space: 'DOCS', title: 'Report AKS-22', parentId: '999' });
  assert.equal(wrongParent, null);

  const missing = makeAdapter(() => jsonResponse({ results: [] }));
  assert.equal(await missing.adapter.findPage({ space: 'DOCS', title: 'Missing' }), null);
});

test('integration confluence adapter createPage converts markdown and labels once', async () => {
  let createdBody = null;
  const { adapter, calls } = makeAdapter((entry) => {
    if (entry.method === 'POST' && entry.pathname === '/rest/api/content') {
      createdBody = entry.body;
      return jsonResponse(pagePayload({
        id: '1001',
        title: entry.body.title,
        spaceKey: entry.body.space.key,
        version: 1,
        storage: entry.body.body.storage.value,
        labels: [],
        ancestors: entry.body.ancestors?.map((item) => item.id) ?? [],
        webui: '/display/DOCS/Hello',
      }));
    }
    if (entry.method === 'POST' && entry.pathname === '/rest/api/content/1001/label') {
      return jsonResponse({ results: entry.body.map((item) => ({ prefix: 'global', name: item.name })) });
    }
    throw new Error(`Unexpected request ${entry.method} ${entry.pathname}`);
  });

  const created = await adapter.createPage({
    space: 'DOCS',
    parentId: '42',
    title: 'Hello',
    body: '# Hello\n\nBody **bold**',
    labels: ['aks', 'aks-report', 'aks', 'AKS-1'],
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(createdBody, {
    type: 'page',
    title: 'Hello',
    space: { key: 'DOCS' },
    ancestors: [{ id: '42' }],
    body: {
      storage: {
        value: '<h1>Hello</h1>\n<p>Body <strong>bold</strong></p>',
        representation: 'storage',
      },
    },
  });
  assert.deepEqual(calls[1].body, [
    { prefix: 'global', name: 'aks' },
    { prefix: 'global', name: 'aks-report' },
    { prefix: 'global', name: 'AKS-1' },
  ]);
  assert.equal(created.externalId, '1001');
  assert.equal(created.version, 1);
  assert.equal(created.url, `${BASE}/display/DOCS/Hello`);
  assert.equal(created.title, 'Hello');
  assert.deepEqual(created.labels, ['aks', 'aks-report', 'AKS-1']);

  const storageOnly = makeAdapter((entry) => {
    if (entry.method === 'POST' && entry.pathname === '/rest/api/content') {
      return jsonResponse(pagePayload({
        id: '1002',
        title: 'Raw',
        storage: entry.body.body.storage.value,
        labels: [],
        webui: null,
      }));
    }
    throw new Error(`Unexpected request ${entry.method} ${entry.pathname}`);
  });
  const raw = await storageOnly.adapter.createPage({
    space: 'DOCS',
    title: 'Raw',
    body: '<p>Already storage</p>',
    bodyFormat: 'storage',
    labels: [],
  });
  assert.equal(raw.url, `${BASE}/pages/viewpage.action?pageId=1002`);
  assert.equal(storageOnly.calls.length, 1, 'empty labels must not call label endpoint');
  assert.equal(storageOnly.calls[0].body.body.storage.value, '<p>Already storage</p>');
});

test('integration confluence adapter updatePage increments expected version and avoids duplicate labels', async () => {
  const { adapter, calls } = makeAdapter((entry) => {
    if (entry.method === 'PUT' && entry.pathname === '/rest/api/content/1001') {
      return jsonResponse(pagePayload({
        id: '1001',
        title: entry.body.title,
        version: entry.body.version.number,
        storage: entry.body.body.storage.value,
        labels: [],
        webui: '/display/DOCS/Report',
      }));
    }
    if (entry.method === 'POST' && entry.pathname === '/rest/api/content/1001/label') {
      return jsonResponse({ results: entry.body.map((item) => ({ prefix: 'global', name: item.name })) });
    }
    throw new Error(`Unexpected request ${entry.method} ${entry.pathname}`);
  });

  const updated = await adapter.updatePage({
    pageId: '1001',
    title: 'Report',
    body: '# Report\n\nChanged',
    expectedVersion: 2,
    labels: ['aks', 'aks-report', 'AKS-1'],
    existingLabels: ['aks', 'aks-report'],
  });
  assert.equal(calls.length, 2, 'PUT + one label POST only');
  assert.equal(calls[0].method, 'PUT');
  assert.deepEqual(calls[0].body, {
    id: '1001',
    type: 'page',
    title: 'Report',
    version: { number: 3 },
    body: {
      storage: {
        value: '<h1>Report</h1>\n<p>Changed</p>',
        representation: 'storage',
      },
    },
  });
  assert.deepEqual(calls[1].body, [{ prefix: 'global', name: 'AKS-1' }]);
  assert.equal(updated.externalId, '1001');
  assert.equal(updated.version, 3);
  assert.equal(updated.url, `${BASE}/display/DOCS/Report`);
  assert.deepEqual(updated.labels, ['aks', 'aks-report', 'AKS-1']);

  const fetched = makeAdapter((entry) => {
    if (entry.method === 'GET' && entry.pathname === '/rest/api/content/2002') {
      assert.match(entry.query.expand, /version/);
      return jsonResponse(pagePayload({
        id: '2002',
        title: 'Current',
        version: 5,
        storage: '<p>old</p>',
        labels: ['aks'],
      }));
    }
    if (entry.method === 'PUT' && entry.pathname === '/rest/api/content/2002') {
      return jsonResponse(pagePayload({
        id: '2002',
        title: entry.body.title,
        version: entry.body.version.number,
        storage: entry.body.body.storage.value,
        labels: ['aks'],
      }));
    }
    throw new Error(`Unexpected request ${entry.method} ${entry.pathname}`);
  });
  const noExpected = await fetched.adapter.updatePage({
    pageId: '2002',
    title: 'Current',
    body: '<p>new</p>',
    bodyFormat: 'storage',
  });
  assert.equal(fetched.calls.length, 2);
  assert.equal(fetched.calls[0].method, 'GET');
  assert.equal(fetched.calls[1].method, 'PUT');
  assert.equal(fetched.calls[1].body.version.number, 6);
  assert.equal(noExpected.version, 6);
});

test('integration confluence adapter getPage normalizes storage labels and url', async () => {
  const { adapter, calls } = makeAdapter((entry) => {
    assert.equal(entry.method, 'GET');
    assert.equal(entry.pathname, '/rest/api/content/1001');
    assert.equal(entry.query.expand, 'version,space,body.storage,metadata.labels,ancestors');
    return jsonResponse(pagePayload({
      id: '1001',
      title: 'Report AKS-22',
      spaceKey: 'DOCS',
      version: 4,
      storage: '<h1>Report</h1>',
      labels: ['aks', 'aks-report', 'AKS-22'],
      ancestors: ['42'],
    }));
  });

  const page = await adapter.getPage({ pageId: '1001' });
  assert.equal(calls.length, 1);
  assert.deepEqual(page, {
    id: '1001',
    externalId: '1001',
    title: 'Report AKS-22',
    spaceKey: 'DOCS',
    space: 'DOCS',
    version: 4,
    body: '<h1>Report</h1>',
    storage: '<h1>Report</h1>',
    representation: 'storage',
    labels: ['aks', 'aks-report', 'AKS-22'],
    url: `${BASE}/display/DOCS/Report%20AKS-22`,
    parentId: '42',
    status: 'current',
  });
});

test('integration confluence adapter maps errors with hints and redacts secret', async () => {
  const hints = new Map([
    [401, /authentication failed/i],
    [403, /access denied/i],
    [404, /not found/i],
    [409, /version conflict/i],
    [422, /validation failed/i],
  ]);
  for (const [status, hint] of hints) {
    let attempts = 0;
    const adapter = createDocAdapter({
      account: account(),
      secret: TOKEN,
      retries: 0,
      fetchImpl: async () => {
        attempts += 1;
        return new Response('', { status, statusText: `failure ${TOKEN}` });
      },
    });
    await assert.rejects(adapter.getPage({ pageId: '1001' }), (error) => {
      assert.equal(error.name, 'ConfluenceError');
      assert.equal(error.status, status);
      assert.match(error.message, hint);
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      assert.ok(!serialized.includes(TOKEN), `secret leaked for ${status}`);
      return true;
    });
    assert.equal(attempts, 1, `${status} must not be retried`);
  }
});

test('integration confluence adapter sends basic auth and retries 429', async () => {
  const basicAccount = account({ authKind: 'basic', config: { email: 'agent@example.com' } });
  const basicToken = Buffer.from(`agent@example.com:${BASIC_SECRET}`).toString('base64');
  let attempts = 0;
  const sleeps = [];
  const adapter = createDocAdapter({
    account: basicAccount,
    secret: BASIC_SECRET,
    retries: 1,
    retry: undefined,
    fetchImpl: async (url, init) => {
      attempts += 1;
      assert.equal(headerValue(init.headers, 'authorization'), `Basic ${basicToken}`);
      if (attempts === 1) {
        return new Response('', { status: 429, headers: { 'retry-after': '1' } });
      }
      return jsonResponse({ username: 'basic-agent', displayName: 'Basic Agent' });
    },
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0.5,
  }).verify();
  const result = await adapter;
  assert.equal(attempts, 2);
  assert.deepEqual(sleeps, [1000]);
  assert.equal(result.user.displayName, 'Basic Agent');
  assert.ok(!JSON.stringify(result).includes(BASIC_SECRET));

  const rejecting = createDocAdapter({
    account: basicAccount,
    secret: BASIC_SECRET,
    retries: 0,
    fetchImpl: async () => new Response('', { status: 401, statusText: 'Unauthorized' }),
  });
  await assert.rejects(rejecting.verify(), (error) => {
    assert.equal(error.status, 401);
    const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
    assert.ok(!serialized.includes(BASIC_SECRET));
    assert.ok(!serialized.includes(basicToken));
    return true;
  });
});

test('integration docs push report creates page once writes doc_links and repeats unchanged', async () => {
  const s = makeSandbox();
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', rootPage: '42' });
    const state = createConfluenceState({ auth: { type: 'bearer', token: TOKEN } });
    const fetchImpl = confluenceFetch(state);

    const pushed = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(pushed.ok, true);
    assert.equal(pushed.action, 'created');
    assert.equal(pushed.created, true);
    assert.equal(pushed.external_id, '1000');
    assert.equal(pushed.version, 1);
    assert.equal(pushed.title, 'Report AKS-1');
    assert.ok(pushed.url.startsWith(`${BASE}/display/DOCS/`));
    for (const label of ['aks', 'aks-report', 'AKS-1']) {
      assert.ok(pushed.labels.includes(label), `missing label ${label}`);
    }
    assert.equal(state.pages.size, 1);
    const page = state.pages.get('1000');
    assert.equal(page.storage, '<h1>Report AKS-1</h1>\n<p>Hello <strong>world</strong></p>');
    assert.deepEqual(page.ancestors, ['42']);
    assert.equal(state.labelRequests.length, 1);
    assert.deepEqual(state.labelRequests[0].items.map((item) => item.name), pushed.labels);
    assert.equal(callsOf(state, 'POST', '/rest/api/content').length, 1);
    assert.equal(callsOf(state, 'POST', /\/label$/).length, 1);

    const link = s.db.prepare('SELECT * FROM doc_links').get();
    assert.equal(link.tracker_project_id, pushed.binding.id);
    assert.equal(link.kind, 'report');
    assert.equal(link.target_id, 'AKS-1');
    assert.equal(link.source_path, 'Reports/AKS-1.md');
    assert.equal(link.external_id, '1000');
    assert.equal(link.external_version, 1);
    assert.equal(link.external_url, pushed.url);
    assert.equal(link.content_hash, pushed.content_hash);
    assert.equal(link.remote_hash, pushed.remote_hash);
    assert.equal(link.content_hash, link.remote_hash);
    assert.equal(link.direction, 'push');
    assert.equal(link.last_synced_at, T1);
    assert.equal(pushed.doc_link.external_id, '1000');

    const bindingRow = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(pushed.binding.id);
    assert.equal(bindingRow.direction, 'off');
    assert.equal(bindingRow.last_sync_at, T1);
    assert.equal(bindingRow.last_error, null);

    state.requests.length = 0;
    const repeat = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T2,
      retries: 0,
    });
    assert.equal(repeat.ok, true);
    assert.equal(repeat.action, 'unchanged');
    assert.equal(repeat.unchanged, true);
    assert.equal(state.pages.size, 1);
    assert.equal(state.pages.get('1000').version, 1);
    assert.equal(callsOf(state, 'POST').length, 0, 'repeat push must not POST');
    assert.equal(callsOf(state, 'PUT').length, 0, 'repeat push must not PUT');
    assert.equal(callsOf(state, 'GET', /^\/rest\/api\/content\/1000$/).length, 1);
    const linkAfter = s.db.prepare('SELECT * FROM doc_links').get();
    assert.deepEqual(linkAfter, link, 'repeat push must not modify doc_links');
  } finally {
    s.cleanup();
  }
});

test('integration docs push changed report updates version and doc_links', async () => {
  const s = makeSandbox();
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS' });
    const state = createConfluenceState();
    const fetchImpl = confluenceFetch(state);
    const first = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(first.action, 'created');
    const oldLink = s.db.prepare('SELECT * FROM doc_links').get();
    fs.writeFileSync(s.reportPath('AKS-1'), '# Report AKS-1\n\nChanged **body**\n');
    state.requests.length = 0;
    state.labelRequests.length = 0;

    const second = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T2,
      retries: 0,
    });
    assert.equal(second.ok, true);
    assert.equal(second.action, 'updated');
    assert.equal(second.updated, true);
    assert.equal(second.version, 2);
    assert.equal(state.pages.get('1000').version, 2);
    assert.equal(state.pages.get('1000').storage, '<h1>Report AKS-1</h1>\n<p>Changed <strong>body</strong></p>');
    assert.equal(callsOf(state, 'PUT', '/rest/api/content/1000').length, 1);
    assert.equal(callsOf(state, 'PUT')[0].body.version.number, 2);
    assert.equal(callsOf(state, 'POST').length, 0, 'labels already present must not be posted again');
    assert.equal(state.labelRequests.length, 0);

    const newLink = s.db.prepare('SELECT * FROM doc_links').get();
    assert.equal(newLink.id, oldLink.id);
    assert.equal(newLink.external_id, oldLink.external_id);
    assert.equal(newLink.external_version, 2);
    assert.equal(newLink.external_url, oldLink.external_url);
    assert.equal(newLink.content_hash, second.content_hash);
    assert.equal(newLink.remote_hash, second.remote_hash);
    assert.notEqual(newLink.content_hash, oldLink.content_hash);
    assert.equal(newLink.last_synced_at, T2);
    assert.equal(newLink.direction, 'push');
  } finally {
    s.cleanup();
  }
});

test('integration docs push remote edit returns conflict records event and keeps doc_links', async () => {
  const s = makeSandbox();
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS' });
    const state = createConfluenceState();
    const fetchImpl = confluenceFetch(state);
    const first = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(first.action, 'created');
    const pageId = state.pages.keys().next().value;
    const savedLink = s.db.prepare('SELECT * FROM doc_links').get();

    state.editPage(pageId, { storage: '<p>Changed directly in Confluence</p>' });
    assert.equal(state.pages.get(pageId).version, 2);
    fs.writeFileSync(s.reportPath('AKS-1'), '# Report AKS-1\n\nLocal edit\n');
    state.requests.length = 0;

    const conflictResult = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T2,
      retries: 0,
    });
    assert.equal(conflictResult.ok, false);
    assert.equal(conflictResult.action, 'conflict');
    assert.equal(conflictResult.conflict.pageId, pageId);
    assert.equal(conflictResult.conflict.localVersion, 1);
    assert.equal(conflictResult.conflict.remoteVersion, 2);
    assert.equal(conflictResult.conflict.url, savedLink.external_url);
    assert.equal(conflictResult.pageId, pageId);
    assert.equal(conflictResult.localVersion, 1);
    assert.equal(conflictResult.remoteVersion, 2);
    assert.equal(conflictResult.url, savedLink.external_url);
    assert.equal(callsOf(state, 'PUT').length, 0, 'conflict must not overwrite remote');
    assert.equal(callsOf(state, 'POST').length, 0);
    assert.equal(state.pages.get(pageId).version, 2);
    assert.equal(state.pages.get(pageId).storage, '<p>Changed directly in Confluence</p>');

    const linkAfter = s.db.prepare('SELECT * FROM doc_links').get();
    assert.deepEqual(linkAfter, savedLink, 'conflict must not change doc_links');
    const event = s.db.prepare("SELECT * FROM tracker_events WHERE action = 'docs_conflict' ORDER BY id DESC LIMIT 1").get();
    assert.ok(event, 'tracker_events docs_conflict expected');
    assert.equal(event.tracker_project_id, conflictResult.binding.id);
    assert.equal(event.task_id, 'AKS-1');
    assert.equal(event.actor, 'cli');
    assert.equal(event.created_at, T2);
    const details = JSON.parse(event.details);
    assert.equal(details.pageId, pageId);
    assert.equal(details.localVersion, 1);
    assert.equal(details.remoteVersion, 2);
    assert.equal(details.url, savedLink.external_url);
    const bindingRow = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(conflictResult.binding.id);
    assert.match(bindingRow.last_error, /docs conflict/i);
  } finally {
    s.cleanup();
  }
});

test('integration docs push dry run returns plan without http or db writes', async () => {
  const s = makeSandbox();
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', rootPage: '42' });
    const beforeLinks = s.db.prepare('SELECT * FROM doc_links ORDER BY id').all();
    const beforeEvents = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    const beforeBinding = s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').all();
    let httpCalls = 0;
    const fetchImpl = async () => { httpCalls += 1; throw new Error('dry run must not perform HTTP'); };

    const plan = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      dryRun: true,
      fetchImpl,
      env: {},
      now: T1,
    });
    assert.equal(plan.ok, true);
    assert.equal(plan.dry_run, true);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.action, 'create');
    assert.equal(plan.plan.title, 'Report AKS-1');
    assert.equal(plan.plan.space, 'DOCS');
    assert.equal(plan.plan.root_page, '42');
    assert.equal(plan.plan.source_path, 'Reports/AKS-1.md');
    assert.match(plan.plan.content_hash, /^[0-9a-f]{64}$/);
    assert.ok(plan.plan.labels.includes('aks'));
    assert.ok(plan.plan.labels.includes('aks-report'));
    assert.ok(plan.plan.labels.includes('AKS-1'));
    assert.equal(plan.doc_link, null);
    assert.equal(httpCalls, 0);
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').all(), beforeLinks);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all(), beforeEvents);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').all(), beforeBinding);

    const state = createConfluenceState();
    const fetch = confluenceFetch(state);
    await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl: fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    const link = s.db.prepare('SELECT * FROM doc_links ORDER BY id').get();
    fs.writeFileSync(s.reportPath('AKS-1'), '# Report AKS-1\n\nChanged\n');
    state.requests.length = 0;
    const updatePlan = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      dryRun: true,
      fetchImpl: async () => { throw new Error('dry run must not perform HTTP'); },
      env: {},
      now: T2,
    });
    assert.equal(updatePlan.action, 'update');
    assert.equal(updatePlan.plan.page_id, link.external_id);
    assert.equal(updatePlan.plan.expected_version, 1);
    assert.equal(updatePlan.plan.url, link.external_url);
    assert.equal(state.requests.length, 0);
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').get(), link);
  } finally {
    s.cleanup();
  }
});

test('integration docs push rejects unsupported kind missing task and missing report', async () => {
  const s = makeSandbox({ report: 'Just text without heading' });
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS' });
    const baseOpts = {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: async () => { throw new Error('no HTTP expected'); },
      env: {},
    };
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'knowledge', taskId: 'AKS-1' }),
      /only kind "report"|not implemented|T-18/i,
    );
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'handoff', taskId: 'AKS-1' }),
      /only kind "report"|not implemented|T-18/i,
    );
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'unknown', taskId: 'AKS-1' }),
      /unknown docs kind/i,
    );
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'report' }),
      /taskId/i,
    );
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'report', taskId: 'AKS-99' }),
      /Task not found/i,
    );
    s.enqueueTask('AKS-2', { reportText: null });
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'report', taskId: 'AKS-2' }),
      /Report not found/i,
    );
    const otherDir = path.join(s.root, 'other-project');
    fs.mkdirSync(otherDir, { recursive: true });
    s.db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
      .run('p_other', otherDir, 'Other', 'OTH', T0, T0);
    s.db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run('OTH-1', 'p_other', 1, 'other task', 'in_progress', '[]', T0, T0);
    await assert.rejects(
      docsPush(s.db, { ...baseOpts, kind: 'report', taskId: 'OTH-1' }),
      /does not belong/i,
    );

    const plan = await docsPush(s.db, { ...baseOpts, kind: 'report', taskId: 'AKS-1', dryRun: true });
    assert.equal(plan.plan.title, 'Report AKS-1');
    assert.ok(plan.plan.labels.includes('AKS-1'));
  } finally {
    s.cleanup();
  }
});

test('integration docs status shows bindings doc links conflicts and errors', async () => {
  const s = makeSandbox();
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS' });
    const state = createConfluenceState();
    const fetchImpl = confluenceFetch(state);
    const first = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(first.action, 'created');
    const statusBefore = docsStatus(s.db, { project: s.project });
    assert.equal(statusBefore.bindings.length, 1);
    assert.equal(statusBefore.bindings[0].direction, 'off');
    assert.equal(statusBefore.bindings[0].space, 'DOCS');
    assert.equal(statusBefore.doc_links.length, 1);
    assert.equal(statusBefore.links.length, 1);
    assert.equal(statusBefore.conflicts.length, 0);
    assert.equal(statusBefore.errors.length, 0);
    assert.deepEqual(statusBefore.counts, { bindings: 1, doc_links: 1, conflicts: 0, errors: 0 });

    const pageId = state.pages.keys().next().value;
    state.editPage(pageId, { storage: '<p>remote</p>' });
    const conflict = await docsPush(s.db, {
      project: s.project,
      tracker: 'conf-main',
      taskId: 'AKS-1',
      fetchImpl,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T2,
      retries: 0,
    });
    assert.equal(conflict.action, 'conflict');
    const statusAfter = docsStatus(s.db, { project: s.project.id });
    assert.equal(statusAfter.bindings.length, 1);
    assert.equal(statusAfter.doc_links.length, 1);
    assert.equal(statusAfter.doc_links[0].external_version, 1);
    assert.equal(statusAfter.conflicts.length, 1);
    assert.equal(statusAfter.errors.length, 1);
    const entry = statusAfter.conflicts[0];
    assert.equal(entry.action, 'docs_conflict');
    assert.equal(entry.task_id, 'AKS-1');
    assert.equal(entry.pageId, pageId);
    assert.equal(entry.localVersion, 1);
    assert.equal(entry.remoteVersion, 2);
    assert.equal(entry.url, statusAfter.doc_links[0].external_url);
    assert.match(statusAfter.errors[0].error, /docs conflict/i);
    assert.deepEqual(statusAfter.counts, { bindings: 1, doc_links: 1, conflicts: 1, errors: 1 });

    const filtered = docsStatus(s.db, { bindingId: statusAfter.bindings[0].id });
    assert.equal(filtered.bindings.length, 1);
    assert.equal(filtered.conflicts.length, 1);
    assert.throws(() => docsStatus(s.db, { bindingId: 9999 }), /not found/i);
  } finally {
    s.cleanup();
  }
});

test('integration docs binding does not break tracker status and doctor', async () => {
  const s = makeSandbox();
  try {
    const binding = bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS' });
    const status = trackerStatus(s.db, { project: s.project });
    assert.equal(status.bindings.length, 1);
    assert.equal(status.bindings[0].id, binding.id);
    assert.equal(status.bindings[0].direction, 'off');
    assert.equal(status.bindings[0].provider, 'confluence');
    assert.equal(status.bindings[0].kind, 'confluence_space');
    assert.equal(status.bindings[0].space, 'DOCS');
    assert.equal(status.bindings[0].external_project_key, 'DOCS');
    assert.equal(status.counts.links, 0);

    const fetchImpl = fakeFetch((entry) => {
      assert.equal(entry.method, 'GET');
      assert.equal(entry.pathname, '/rest/api/user/current');
      return jsonResponse({ username: 'doctor-agent', displayName: 'Doctor Agent' });
    });
    const doctor = await trackerDoctor(s.db, {
      project: s.project,
      p: s.p,
      env: { CONFLUENCE_PAT: TOKEN },
      fetchImpl,
      retries: 0,
    });
    assert.equal(doctor.ok, true);
    assert.equal(doctor.errors, 0);
    const prefix = `${binding.tracker_id}/${binding.external_project_key}`;
    assert.ok(doctor.checks.some((check) => check.name === `${prefix}:connection` && check.status === 'ok'));
    assert.ok(doctor.checks.some((check) => check.name === `${prefix}:documents` && check.status === 'ok'));
    assert.ok(!fetchImpl.calls.some((call) => call.pathname.startsWith('/rest/api/2/')));
    assert.ok(!JSON.stringify(doctor).includes(TOKEN));

    const verified = await verifyTrackerAccount(s.accountRow, {
      secret: TOKEN,
      fetchImpl: fakeFetch((entry) => {
        assert.equal(entry.pathname, '/rest/api/user/current');
        return jsonResponse({ username: 'doctor-agent', displayName: 'Doctor Agent' });
      }),
      retries: 0,
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.provider, 'confluence');
    assert.equal(verified.user.displayName, 'Doctor Agent');
    assert.ok(!JSON.stringify(verified).includes(TOKEN));
  } finally {
    s.cleanup();
  }
});

test('integration loopback confluence pushes AKS-22 report fixture updates and detects conflict', async () => {
  const s = makeSandbox({ accountBase: 'http://127.0.0.1:4010', taskId: null });
  const loopbackSecret = 'confluence-loopback-secret-abcdef123456';
  let server = null;
  try {
    const state = createConfluenceState({ auth: { type: 'bearer', token: loopbackSecret } });
    server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let body = null;
        if (raw) {
          try { body = JSON.parse(raw); } catch { body = raw; }
        }
        const url = new URL(req.url, 'http://127.0.0.1');
        const entry = {
          url: req.url,
          pathname: url.pathname,
          query: Object.fromEntries(url.searchParams),
          method: req.method,
          headers: req.headers,
          body,
        };
        const out = handleConfluence(state, entry);
        res.writeHead(out.status, {
          'content-type': 'application/json',
          ...(out.statusText ? { 'x-fake-status': out.statusText } : {}),
        });
        res.end(out.body === undefined || out.body === null ? '' : JSON.stringify(out.body));
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;
    state.baseUrl = baseUrl;

    const db = s.db;
    const accountRow = addTrackerAccount(db, {
      id: 'conf-loop',
      provider: 'confluence',
      baseUrl,
      authKind: 'pat',
      secretRef: 'CONFLUENCE_LOOP_PAT',
    });
    const binding = bindDocProject(db, {
      trackerId: 'conf-loop',
      project: s.project,
      space: 'DOCS',
      rootPage: '4242',
    });
    assert.equal(binding.direction, 'off');

    const reportsDir = path.join(s.projectDir, 'Reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    fs.copyFileSync(AKS22_REPORT, path.join(reportsDir, 'AKS-22.md'));
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run('AKS-22', s.project.id, 22, 'T-17 Confluence push', 'in_progress', '[]', T0, T0);

    const env = { CONFLUENCE_LOOP_PAT: loopbackSecret };
    const first = await docsPush(db, {
      project: s.project,
      tracker: 'conf-loop',
      taskId: 'AKS-22',
      env,
      now: T1,
      retries: 0,
      timeoutMs: 5000,
      budgetMs: 15000,
    });
    assert.equal(first.ok, true);
    assert.equal(first.action, 'created');
    assert.equal(first.version, 1);
    assert.match(first.title, /^AKS-22\. /);
    assert.equal(state.pages.size, 1);
    const page = state.pages.get('1000');
    assert.ok(page.storage.startsWith('<h1>AKS-22. Анализ и дизайн интеграции AKS с Jira, Confluence и другими трекерами</h1>'));
    assert.ok(page.storage.includes('<table>'), 'real report table must be converted');
    assert.ok(page.storage.includes('<pre><code>'), 'real report code blocks must be converted');
    assert.ok(!page.storage.includes('<script'));
    assert.deepEqual(page.ancestors, ['4242']);
    for (const label of ['aks', 'aks-report', 'AKS-22']) {
      assert.ok(page.labels.includes(label), `missing page label ${label}`);
    }
    assert.ok(first.url.startsWith(`${baseUrl}/display/DOCS/`));
    assert.equal(callsOf(state, 'POST', '/rest/api/content').length, 1);
    assert.equal(callsOf(state, 'POST', /\/label$/).length, 1);
    const labelItems = state.labelRequests[0].items.map((item) => item.name);
    assert.ok(labelItems.includes('aks'));
    assert.ok(labelItems.includes('aks-report'));
    assert.ok(labelItems.includes('AKS-22'));
    assert.equal(state.requests[0].headers.authorization, `Bearer ${loopbackSecret}`);
    assert.ok(!JSON.stringify(first).includes(loopbackSecret));

    const link = db.prepare('SELECT * FROM doc_links').get();
    assert.equal(link.tracker_project_id, binding.id);
    assert.equal(link.external_id, '1000');
    assert.equal(link.external_version, 1);
    assert.equal(link.content_hash, link.remote_hash);
    assert.equal(link.last_synced_at, T1);
    const createCountBefore = callsOf(state, 'POST', '/rest/api/content').length;
    const putCountBefore = callsOf(state, 'PUT').length;

    const second = await docsPush(db, {
      project: s.project,
      tracker: 'conf-loop',
      taskId: 'AKS-22',
      env,
      now: T2,
      retries: 0,
    });
    assert.equal(second.action, 'unchanged');
    assert.equal(state.pages.size, 1);
    assert.equal(state.pages.get('1000').version, 1);
    assert.equal(callsOf(state, 'POST', '/rest/api/content').length, createCountBefore);
    assert.equal(callsOf(state, 'PUT').length, putCountBefore);
    assert.deepEqual(db.prepare('SELECT * FROM doc_links').get(), link);

    fs.appendFileSync(path.join(reportsDir, 'AKS-22.md'), '\n\n## Update\n\nChanged paragraph.\n');
    const updated = await docsPush(db, {
      project: s.project,
      tracker: 'conf-loop',
      taskId: 'AKS-22',
      env,
      now: T3,
      retries: 0,
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.action, 'updated');
    assert.equal(updated.version, 2);
    assert.equal(state.pages.get('1000').version, 2);
    assert.ok(state.pages.get('1000').storage.includes('<h2>Update</h2>'));
    assert.ok(state.pages.get('1000').storage.includes('<p>Changed paragraph.</p>'));
    assert.equal(callsOf(state, 'PUT', '/rest/api/content/1000').length, 1);
    assert.equal(callsOf(state, 'PUT', '/rest/api/content/1000')[0].body.version.number, 2);
    const linkV2 = db.prepare('SELECT * FROM doc_links').get();
    assert.equal(linkV2.external_version, 2);
    assert.equal(linkV2.last_synced_at, T3);
    assert.notEqual(linkV2.content_hash, link.content_hash);
    assert.equal(linkV2.content_hash, updated.content_hash);

    state.editPage('1000', { storage: '<p>Edited in Confluence UI</p>' });
    assert.equal(state.pages.get('1000').version, 3);
    fs.appendFileSync(path.join(reportsDir, 'AKS-22.md'), '\nAnother local change.\n');
    state.requests.length = 0;
    const conflict = await docsPush(db, {
      project: s.project,
      tracker: 'conf-loop',
      taskId: 'AKS-22',
      env,
      now: T4,
      retries: 0,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.action, 'conflict');
    assert.equal(conflict.conflict.pageId, '1000');
    assert.equal(conflict.conflict.localVersion, 2);
    assert.equal(conflict.conflict.remoteVersion, 3);
    assert.equal(conflict.conflict.url, linkV2.external_url);
    assert.equal(callsOf(state, 'PUT').length, 0);
    assert.equal(callsOf(state, 'POST').length, 0);
    assert.equal(state.pages.get('1000').version, 3);
    assert.equal(state.pages.get('1000').storage, '<p>Edited in Confluence UI</p>');
    const linkAfterConflict = db.prepare('SELECT * FROM doc_links').get();
    assert.deepEqual(linkAfterConflict, linkV2);

    const event = db.prepare("SELECT * FROM tracker_events WHERE action = 'docs_conflict' ORDER BY id DESC LIMIT 1").get();
    assert.ok(event);
    assert.ok(!event.details.includes(loopbackSecret));
    const eventDetails = JSON.parse(event.details);
    assert.equal(eventDetails.pageId, '1000');
    assert.equal(eventDetails.localVersion, 2);
    assert.equal(eventDetails.remoteVersion, 3);

    const status = docsStatus(db, { project: s.project });
    assert.equal(status.bindings.length, 1);
    assert.equal(status.doc_links.length, 1);
    assert.equal(status.conflicts.length, 1);
    assert.equal(status.conflicts[0].pageId, '1000');
    assert.equal(status.conflicts[0].remoteVersion, 3);
    assert.equal(status.errors.length, 1);
    assert.ok(!JSON.stringify(status).includes(loopbackSecret));
    assert.ok(!JSON.stringify(conflict).includes(loopbackSecret));
    assert.equal(state.requests.every((entry) => entry.method === 'GET'), true);

    const badAdapter = createDocAdapter({
      account: accountRow,
      secret: 'wrong-loopback-secret-123456',
      retries: 0,
      timeoutMs: 5000,
    });
    await assert.rejects(badAdapter.verify(), (error) => {
      assert.equal(error.name, 'ConfluenceError');
      assert.equal(error.status, 401);
      assert.match(error.message, /authentication failed/i);
      const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      assert.ok(!serialized.includes('wrong-loopback-secret-123456'));
      assert.ok(!serialized.includes(loopbackSecret));
      return true;
    });
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    s.cleanup();
  }
});

test('integration cli help lists docs commands and validation errors exit nonzero', async () => {
  const s = cliSandbox();
  try {
    const help = await s.run(['--help']);
    assert.equal(help.status, 0, help.stderr);
    for (const text of [
      'aks docs bind',
      'aks docs push',
      'aks docs status',
      '--root-page',
      '--dry-run',
      '--kind report|knowledge|handoff',
    ]) {
      assert.ok(help.stdout.includes(text), `HELP must include ${text}`);
    }

    await s.init();
    const missingTracker = await s.run(['docs', 'bind', '--project', 'AKS', '--space', 'DOCS']);
    assert.notEqual(missingTracker.status, 0);
    assert.match(missingTracker.stderr, /tracker/i);

    const missingAccount = await s.run(['docs', 'bind', '--tracker', 'missing', '--space', 'DOCS', '--project', 'AKS']);
    assert.notEqual(missingAccount.status, 0);
    assert.match(missingAccount.stderr, /not found/i);

    const noBinding = await s.run(['docs', 'push', '--project', 'AKS', '--task', 'AKS-22']);
    assert.notEqual(noBinding.status, 0);
    assert.match(noBinding.stderr, /No docs bindings/i);

    const unknown = await s.run(['docs', 'unknown']);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /Unknown docs command/i);

    const missingProject = await s.run(['docs', 'status', '--project', 'NOPE']);
    assert.notEqual(missingProject.status, 0);
    assert.match(missingProject.stderr, /Project not found/i);
  } finally {
    s.cleanup();
  }
});

test('integration cli loopback docs bind push update conflict and status end to end', async () => {
  const s = cliSandbox();
  const loopbackSecret = 'confluence-cli-loopback-secret-abcdef123456';
  let loopback = null;
  try {
    await s.init();
    const p = paths({ home: s.aksHome });
    const db = openMemory({ p });
    try {
      const project = db.prepare('SELECT * FROM projects WHERE code = ?').get('AKS');
      assert.ok(project, 'AKS project must be registered by project init');
      db.prepare(`INSERT INTO tasks(id, project_id, number, description, status, tags, created_at, updated_at)
        VALUES(?,?,?,?,?,?,?,?)`).run('AKS-22', project.id, 22, 'T-17 CLI Confluence push', 'in_progress', '[]', T0, T0);
    } finally {
      db.close();
    }
    fs.mkdirSync(path.join(s.project, 'Reports'), { recursive: true });
    fs.copyFileSync(AKS22_REPORT, path.join(s.project, 'Reports', 'AKS-22.md'));

    const state = createConfluenceState({ auth: { type: 'bearer', token: loopbackSecret } });
    loopback = await startLoopbackConfluence(state);
    const secretEnv = { CONFLUENCE_LOOP_PAT: loopbackSecret };
    const added = await s.json([
      'tracker', 'add',
      '--provider', 'confluence',
      '--name', 'conf-loop',
      '--url', loopback.baseUrl,
      '--auth', 'pat',
      '--secret-env', 'CONFLUENCE_LOOP_PAT',
    ]);
    assert.equal(added.provider, 'confluence');
    assert.equal(added.secret_ref, 'CONFLUENCE_LOOP_PAT');
    assert.ok(!JSON.stringify(added).includes(loopbackSecret));

    const binding = await s.json(['docs', 'bind', '--tracker', 'conf-loop', '--space', 'DOCS', '--project', 'AKS', '--root-page', '4242']);
    assert.equal(binding.direction, 'off');
    assert.equal(binding.kind, 'confluence_space');
    assert.equal(binding.space, 'DOCS');
    assert.equal(binding.root_page, '4242');

    const dryCreate = await s.json(['docs', 'push', '--task', 'AKS-22', '--project', 'AKS', '--tracker', 'conf-loop', '--dry-run']);
    assert.equal(dryCreate.dry_run, true);
    assert.equal(dryCreate.action, 'create');
    assert.equal(dryCreate.plan.space, 'DOCS');
    assert.equal(dryCreate.plan.root_page, '4242');
    assert.match(dryCreate.plan.title, /^AKS-22\. /);
    assert.equal(state.requests.length, 0, 'CLI dry-run must not perform HTTP');
    const dbBefore = openMemory({ p });
    try {
      assert.equal(dbBefore.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 0);
      assert.equal(dbBefore.prepare('SELECT COUNT(*) AS count FROM tracker_events').get().count, 0);
    } finally {
      dbBefore.close();
    }

    const created = await s.json(['docs', 'push', '--task', 'AKS-22', '--project', 'AKS', '--tracker', 'conf-loop'], { env: secretEnv });
    assert.equal(created.action, 'created');
    assert.equal(created.version, 1);
    assert.equal(created.external_id, '1000');
    assert.match(created.title, /^AKS-22\. /);
    assert.ok(created.url.startsWith(`${loopback.baseUrl}/display/DOCS/`));
    for (const label of ['aks', 'aks-report', 'AKS-22']) {
      assert.ok(created.labels.includes(label), `missing CLI label ${label}`);
    }
    assert.equal(state.pages.size, 1);
    const page = state.pages.get('1000');
    assert.ok(page.storage.startsWith('<h1>AKS-22. Анализ и дизайн интеграции AKS с Jira, Confluence и другими трекерами</h1>'));
    assert.ok(page.storage.includes('<table>'));
    assert.ok(page.storage.includes('<pre><code>'));
    assert.ok(!page.storage.includes('<script'));
    assert.deepEqual(page.ancestors, ['4242']);
    for (const label of ['aks', 'aks-report', 'AKS-22']) {
      assert.ok(page.labels.includes(label), `missing page label ${label}`);
    }
    assert.equal(callsOf(state, 'POST', '/rest/api/content').length, 1);
    assert.equal(callsOf(state, 'POST', /\/label$/).length, 1);
    assert.ok(!created.url.includes(loopbackSecret));

    const repeat = await s.json(['docs', 'push', '--task', 'AKS-22', '--project', 'AKS', '--tracker', 'conf-loop'], { env: secretEnv });
    assert.equal(repeat.action, 'unchanged');
    assert.equal(state.pages.size, 1);
    assert.equal(state.pages.get('1000').version, 1);
    assert.equal(callsOf(state, 'POST', '/rest/api/content').length, 1);
    assert.equal(callsOf(state, 'PUT').length, 0);

    fs.appendFileSync(path.join(s.project, 'Reports', 'AKS-22.md'), '\n\n## CLI Update\n\nChanged via CLI.\n');
    const requestsBeforeDryRun = state.requests.length;
    const dryUpdate = await s.json(['docs', 'push', '--task', 'AKS-22', '--project', 'AKS', '--tracker', 'conf-loop', '--dry-run']);
    assert.equal(dryUpdate.dry_run, true);
    assert.equal(dryUpdate.action, 'update');
    assert.equal(dryUpdate.plan.page_id, '1000');
    assert.equal(dryUpdate.plan.expected_version, 1);
    assert.equal(state.requests.length, requestsBeforeDryRun, 'CLI dry-run update must not perform HTTP');
    const dbAfterDry = openMemory({ p });
    try {
      assert.equal(dbAfterDry.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 1);
      assert.equal(dbAfterDry.prepare('SELECT external_version FROM doc_links').get().external_version, 1);
      assert.equal(dbAfterDry.prepare('SELECT COUNT(*) AS count FROM tracker_events').get().count, 0);
    } finally {
      dbAfterDry.close();
    }

    const updated = await s.json(['docs', 'push', '--task', 'AKS-22', '--project', 'AKS', '--tracker', 'conf-loop'], { env: secretEnv });
    assert.equal(updated.action, 'updated');
    assert.equal(updated.version, 2);
    assert.equal(state.pages.get('1000').version, 2);
    assert.ok(state.pages.get('1000').storage.includes('<h2>CLI Update</h2>'));
    assert.ok(state.pages.get('1000').storage.includes('<p>Changed via CLI.</p>'));
    assert.equal(callsOf(state, 'PUT', '/rest/api/content/1000').length, 1);
    assert.equal(callsOf(state, 'PUT', '/rest/api/content/1000')[0].body.version.number, 2);

    const statusV2 = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(statusV2.bindings.length, 1);
    assert.equal(statusV2.doc_links.length, 1);
    assert.equal(statusV2.doc_links[0].external_version, 2);
    assert.equal(statusV2.conflicts.length, 0);

    state.editPage('1000', { storage: '<p>Edited remotely via fake Confluence</p>' });
    assert.equal(state.pages.get('1000').version, 3);
    fs.appendFileSync(path.join(s.project, 'Reports', 'AKS-22.md'), '\nAnother CLI local change.\n');
    const requestsBeforeConflict = state.requests.length;
    const conflictRun = await s.run(['docs', 'push', '--task', 'AKS-22', '--project', 'AKS', '--tracker', 'conf-loop', '--json'], { env: secretEnv });
    assert.notEqual(conflictRun.status, 0, 'conflict must exit nonzero');
    const conflict = JSON.parse(conflictRun.stdout);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.action, 'conflict');
    assert.equal(conflict.conflict.pageId, '1000');
    assert.equal(conflict.conflict.localVersion, 2);
    assert.equal(conflict.conflict.remoteVersion, 3);
    assert.equal(conflict.url, updated.url);
    const conflictRequests = state.requests.slice(requestsBeforeConflict);
    assert.ok(conflictRequests.length > 0);
    assert.ok(conflictRequests.every((entry) => entry.method === 'GET'), 'conflict must not PUT/POST');
    assert.equal(state.pages.get('1000').version, 3);
    assert.equal(state.pages.get('1000').storage, '<p>Edited remotely via fake Confluence</p>');

    const statusConflict = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(statusConflict.bindings.length, 1);
    assert.equal(statusConflict.bindings[0].direction, 'off');
    assert.equal(statusConflict.doc_links.length, 1);
    assert.equal(statusConflict.doc_links[0].external_version, 2);
    assert.equal(statusConflict.conflicts.length, 1);
    assert.equal(statusConflict.conflicts[0].action, 'docs_conflict');
    assert.equal(statusConflict.conflicts[0].task_id, 'AKS-22');
    assert.equal(statusConflict.conflicts[0].pageId, '1000');
    assert.equal(statusConflict.conflicts[0].localVersion, 2);
    assert.equal(statusConflict.conflicts[0].remoteVersion, 3);
    assert.equal(statusConflict.conflicts[0].url, updated.url);
    assert.equal(statusConflict.errors.length, 1);
    assert.ok(!JSON.stringify(statusConflict).includes(loopbackSecret));
    assert.ok(!JSON.stringify(conflict).includes(loopbackSecret));

    const textStatus = await s.run(['docs', 'status', '--project', 'AKS']);
    assert.equal(textStatus.status, 0, textStatus.stderr);
    assert.match(textStatus.stdout, /Docs bindings: 1/i);
    assert.match(textStatus.stdout, /Conflicts: 1/i);
    assert.ok(!textStatus.stdout.includes(loopbackSecret));

    const dbCheck = openMemory({ p });
    try {
      const link = dbCheck.prepare('SELECT * FROM doc_links ORDER BY id').get();
      assert.equal(link.external_version, 2);
      const event = dbCheck.prepare("SELECT * FROM tracker_events WHERE action = 'docs_conflict' ORDER BY id DESC LIMIT 1").get();
      assert.ok(event);
      assert.ok(!event.details.includes(loopbackSecret));
    } finally {
      dbCheck.close();
    }
  } finally {
    if (loopback) await loopback.close();
    s.cleanup();
  }
});
