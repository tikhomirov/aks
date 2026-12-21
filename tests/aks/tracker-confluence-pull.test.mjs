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
import { hashText } from '../../src/aks/util.mjs';
import { addTrackerAccount } from '../../src/aks/integrations/tracker.mjs';
import { createDocAdapter } from '../../src/aks/integrations/registry.mjs';
import { validateIntegrationsConfig } from '../../src/aks/integrations/config.mjs';
import * as confluenceFormat from '../../src/aks/integrations/confluence-format.mjs';
import * as docsModule from '../../src/aks/integrations/docs.mjs';

const { markdownToStorage } = confluenceFormat;
const { bindDocProject, docsStatus } = docsModule;

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const TOKEN = 'confluence-pull-secret-1234567890';
const BASE = 'http://127.0.0.1:4011';
const T0 = 1_700_000_000_000;
const T1 = T0 + 60_000;
const T2 = T0 + 120_000;
const T3 = T0 + 180_000;
const T4 = T0 + 240_000;
const T5 = T0 + 300_000;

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
      try { body = JSON.parse(rawBody); } catch { body = rawBody; }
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

function account({ authKind = 'pat', config = {}, baseUrl = BASE, secretRef = 'CONFLUENCE_PAT' } = {}) {
  return {
    id: 'conf-main',
    provider: 'confluence',
    name: 'conf-main',
    base_url: baseUrl,
    auth_kind: authKind,
    secret_ref: secretRef,
    config: JSON.stringify(config),
  };
}

function pagePayload(page) {
  return {
    id: page.id,
    type: 'page',
    status: 'current',
    title: page.title,
    space: { key: page.spaceKey, name: page.spaceKey },
    version: { number: page.version, minorEdit: false },
    body: { storage: { value: page.storage, representation: 'storage' } },
    metadata: { labels: { results: page.labels.map((name) => ({ prefix: 'global', name })) } },
    ancestors: page.ancestors.map((id) => ({ id: String(id) })),
    _links: {
      webui: `/display/${page.spaceKey}/${encodeURIComponent(page.title)}`,
      base: BASE,
      context: '',
    },
  };
}

function createPullState({ authToken = TOKEN, maxPerPage = null } = {}) {
  const state = {
    authToken,
    maxPerPage,
    baseUrl: BASE,
    pages: new Map(),
    nextId: 1000,
    requests: [],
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
      title: String(title ?? 'Page'),
      spaceKey: String(spaceKey),
      version: Number(version),
      storage: String(storage),
      labels: [...labels],
      ancestors: ancestors.map((item) => String(item)),
    };
    state.pages.set(pageId, page);
    return page;
  };

  state.editPage = (id, { title, storage, version, ancestors } = {}) => {
    const page = state.pages.get(String(id));
    if (!page) throw new Error(`Fake page not found: ${id}`);
    if (title !== undefined) page.title = String(title);
    if (storage !== undefined) page.storage = String(storage);
    if (ancestors !== undefined) page.ancestors = ancestors.map((item) => String(item));
    page.version = version === undefined ? page.version + 1 : Number(version);
    return page;
  };

  function paginate(list, query) {
    const start = Math.max(0, Number(query.start ?? 0) || 0);
    let limit = Math.max(1, Number(query.limit ?? 25) || 25);
    if (state.maxPerPage) limit = Math.min(limit, state.maxPerPage);
    const slice = list.slice(start, start + limit);
    const hasMore = start + slice.length < list.length;
    return {
      status: 200,
      body: {
        results: slice.map(pagePayload),
        start,
        limit,
        size: slice.length,
        ...(hasMore ? { _links: { next: `/rest/api/content?start=${start + slice.length}&limit=${limit}` } } : {}),
      },
    };
  }

  state.handle = (entry) => {
    state.requests.push(entry);
    const authorization = headerValue(entry.headers, 'authorization');
    if (authorization !== `Bearer ${state.authToken}`) {
      return { status: 401, statusText: 'Unauthorized', body: { message: 'Unauthorized' } };
    }
    const method = entry.method;
    const pathname = entry.pathname;
    const sorted = () => [...state.pages.values()].sort((a, b) => (
      String(a.id).localeCompare(String(b.id), 'en', { numeric: true })
    ));

    if (method === 'GET' && pathname === '/rest/api/content') {
      const space = entry.query.spaceKey ?? null;
      const title = entry.query.title ?? null;
      const found = sorted().filter((page) => (
        (!space || page.spaceKey === space)
        && (!title || page.title === title)
      ));
      return paginate(found, entry.query);
    }

    let match = pathname.match(/^\/rest\/api\/content\/([^/]+)\/child\/page$/);
    if (method === 'GET' && match) {
      const rootId = decodeURIComponent(match[1]);
      if (!state.pages.has(rootId)) {
        return { status: 404, statusText: 'Not Found', body: { message: 'No content found' } };
      }
      const children = sorted().filter((page) => (
        page.ancestors.length > 0 && page.ancestors[page.ancestors.length - 1] === rootId
      ));
      return paginate(children, entry.query);
    }

    match = pathname.match(/^\/rest\/api\/content\/([^/]+)$/);
    if (method === 'GET' && match) {
      const page = state.pages.get(decodeURIComponent(match[1]));
      if (!page) return { status: 404, statusText: 'Not Found', body: { message: 'No content found' } };
      return { status: 200, body: pagePayload(page) };
    }

    return { status: 404, statusText: 'Not Found', body: { message: 'Not found' } };
  };

  state.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const rawBody = init.body;
    let body = null;
    if (rawBody) {
      try { body = JSON.parse(rawBody); } catch { body = rawBody; }
    }
    const entry = {
      url: String(url),
      pathname: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      method: String(init.method ?? 'GET').toUpperCase(),
      headers: init.headers ?? {},
      body,
    };
    const out = state.handle(entry);
    return new Response(out.body === undefined || out.body === null ? null : JSON.stringify(out.body), {
      status: out.status,
      ...(out.statusText ? { statusText: out.statusText } : {}),
      headers: { 'content-type': 'application/json' },
    });
  };

  return state;
}

function makeSandbox({ accountBase = BASE } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-docs-pull-'));
  const aksHome = path.join(root, 'aks');
  const projectDir = path.join(root, 'project');
  fs.mkdirSync(projectDir, { recursive: true });
  const p = paths({ home: aksHome });
  const db = openMemory({ p });
  db.prepare('INSERT INTO projects(id, path, name, code, created_at, last_seen) VALUES(?,?,?,?,?,?)')
    .run('p_pull', projectDir, 'Pull Demo', 'PULL', T0, T0);
  const accountRow = addTrackerAccount(db, {
    id: 'conf-main',
    provider: 'confluence',
    baseUrl: accountBase,
    authKind: 'pat',
    secretRef: 'CONFLUENCE_PAT',
  });
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get('p_pull');
  return {
    root,
    aksHome,
    projectDir,
    p,
    db,
    project,
    accountRow,
    knowledgeDir: path.join(projectDir, '.ai', 'knowledge'),
    cleanup() {
      try { db.close(); } catch { /* closed */ }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function cliSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-docs-pull-cli-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'docs-pull-cli-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.CONFLUENCE_PULL_PAT;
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
      const out = state.handle(entry);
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

function fileSnapshot(dir) {
  if (!fs.existsSync(dir)) return null;
  const out = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isSymbolicLink()) out[rel] = { symlink: fs.readlinkSync(full) };
      else if (entry.isDirectory()) { out[rel] = { dir: true }; walk(full); }
      else out[rel] = { content: fs.readFileSync(full, 'utf8') };
    }
  };
  walk(dir);
  return out;
}

test('unit storageToMarkdown converts xhtml fixture deterministically and roundtrips', () => {
  const { storageToMarkdown } = confluenceFormat;
  assert.equal(typeof storageToMarkdown, 'function');
  const storage = [
    '<h1>Title</h1>',
    '<p>Hello <strong>bold</strong> and <em>em</em> and <code>a &lt; b</code> and <a href="https://example.com/docs">link</a>.</p>',
    '<pre><code class="language-js">const x = 1 &lt; 2 &amp;&amp; &quot;ok&quot;;</code></pre>',
    '<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>',
    '<ol><li>first</li><li>second</li></ol>',
    '<blockquote><p>quoted <strong>text</strong></p></blockquote>',
    '<table><thead><tr><th>Column</th><th>Value</th></tr></thead><tbody><tr><td><code>/rest/api/content</code></td><td>&lt;script&gt;alert(1)&lt;/script&gt;</td></tr></tbody></table>',
    '<hr/>',
    '<p>Entities: &amp; &lt; &gt; &quot; &#39; &mdash;</p>',
    '<p><a href="javascript:alert(1)">bad</a> <a href="/relative/path">relative</a></p>',
  ].join('\n');

  const md = storageToMarkdown(storage);
  assert.equal(storageToMarkdown(storage), md, 'converter must be deterministic');
  assert.match(md, /^# Title$/m);
  assert.match(md, /Hello \*\*bold\*\* and \*em\* and `a < b` and \[link\]\(https:\/\/example\.com\/docs\)/);
  assert.match(md, /```js\nconst x = 1 < 2 && "ok";\n```/);
  assert.match(md, /^- one$/m);
  assert.match(md, /^  - nested$/m);
  assert.match(md, /^1\. first$/m);
  assert.match(md, /^> quoted \*\*text\*\*$/m);
  assert.match(md, /^\| Column \| Value \|$/m);
  assert.match(md, /^\| --- \| --- \|$/m);
  assert.match(md, /`\/rest\/api\/content`/);
  assert.match(md, /^---$/m);
  assert.match(md, /Entities: & < > " ' —/);
  assert.match(md, /bad/);
  assert.doesNotMatch(md, /javascript:/i);
  assert.ok(!/(^|[^\\])<script/i.test(md), 'decoded script-like text must not appear as raw html');
  assert.match(md, /\\<script>/);
  assert.match(md, /\[relative\]\(\/relative\/path\)/);

  const source = [
    '# Doc',
    '',
    'Text **bold** *em* `x < y` [site](https://example.com/a)',
    '',
    '- one',
    '- two',
    '',
    '1. first',
    '2. second',
    '',
    '> quote',
    '',
    '| A | B |',
    '| --- | --- |',
    '| x | y |',
    '',
    '---',
  ].join('\n');
  const round = storageToMarkdown(markdownToStorage(source));
  assert.match(round, /^# Doc$/m);
  assert.match(round, /\*\*bold\*\*/);
  assert.match(round, /\*em\*/);
  assert.match(round, /`x < y`/);
  assert.match(round, /\[site\]\(https:\/\/example\.com\/a\)/);
  assert.match(round, /^- one$/m);
  assert.match(round, /^1\. first$/m);
  assert.match(round, /^> quote$/m);
  assert.match(round, /^\| A \| B \|$/m);
  assert.match(round, /^---$/m);
  const storageBack = markdownToStorage(round);
  assert.match(storageBack, /<h1>Doc<\/h1>/);
  assert.match(storageBack, /<strong>bold<\/strong>/);
  assert.match(storageBack, /<em>em<\/em>/);
  assert.match(storageBack, /<code>x &lt; y<\/code>/);
  assert.match(storageBack, /<table>/);
  assert.match(storageBack, /<hr\/>/);
});

test('integration adapter listPages paginates space pages and caps limit', async () => {
  const state = createPullState({ maxPerPage: 2 });
  for (let index = 0; index < 5; index += 1) {
    state.seedPage({
      id: String(1001 + index),
      title: `Page ${index + 1}`,
      version: index + 1,
      storage: `<p>Body ${index + 1}</p>`,
      ancestors: index % 2 === 0 ? ['42'] : [],
    });
  }
  const fetchImpl = fakeFetch((entry) => {
    const out = state.handle(entry);
    return jsonResponse(out.body, out.status, out.statusText);
  });
  const adapter = createDocAdapter({
    account: account(),
    secret: TOKEN,
    fetchImpl,
    retries: 0,
    timeoutMs: 2000,
    budgetMs: 10000,
  });
  const pages = await adapter.listPages({ space: 'DOCS', limit: 3 });
  assert.equal(pages.length, 3);
  assert.deepEqual(pages.map((page) => page.id), ['1001', '1002', '1003']);
  assert.equal(pages[0].title, 'Page 1');
  assert.equal(pages[0].version, 1);
  assert.equal(pages[0].storage, '<p>Body 1</p>');
  assert.equal(pages[0].spaceKey, 'DOCS');
  assert.equal(pages[0].parentId, '42');
  assert.equal(pages[0].url, `${BASE}/display/DOCS/Page%201`);
  assert.equal(pages[1].parentId, null);
  assert.equal(fetchImpl.calls.length, 2, 'maxPerPage=2 requires a second request for limit=3');
  for (const call of fetchImpl.calls) {
    assert.equal(call.method, 'GET');
    assert.equal(call.pathname, '/rest/api/content');
    assert.equal(call.query.type, 'page');
    assert.equal(call.query.spaceKey, 'DOCS');
    assert.match(call.query.expand, /version/);
    assert.match(call.query.expand, /body\.storage/);
    assert.match(call.query.expand, /ancestors/);
  }
  assert.equal(fetchImpl.calls[0].query.start, '0');
  assert.equal(fetchImpl.calls[1].query.start, '2');

  const capState = createPullState();
  capState.seedPage({ id: '2001', title: 'Only' });
  const capFetch = fakeFetch((entry) => {
    const out = capState.handle(entry);
    return jsonResponse(out.body, out.status, out.statusText);
  });
  const capAdapter = createDocAdapter({
    account: account(),
    secret: TOKEN,
    fetchImpl: capFetch,
    retries: 0,
  });
  const capped = await capAdapter.listPages({ space: 'DOCS', limit: 500 });
  assert.equal(capped.length, 1);
  assert.equal(capFetch.calls[0].query.limit, '100');

  const defaultState = createPullState();
  defaultState.seedPage({ id: '3001', title: 'Default' });
  const defaultFetch = fakeFetch((entry) => {
    const out = defaultState.handle(entry);
    return jsonResponse(out.body, out.status, out.statusText);
  });
  const defaultAdapter = createDocAdapter({
    account: account(),
    secret: TOKEN,
    fetchImpl: defaultFetch,
    retries: 0,
  });
  await defaultAdapter.listPages({ space: 'DOCS' });
  assert.equal(defaultFetch.calls[0].query.limit, '50');

  await assert.rejects(adapter.listPages({ space: 'DOCS', limit: 0 }), /limit/i);
});

test('integration adapter listPages fetches child pages and normalizes errors', async () => {
  const state = createPullState();
  state.seedPage({ id: '42', title: 'Root' });
  state.seedPage({ id: '51', title: 'Child One', version: 2, storage: '<p>one</p>', ancestors: ['42'] });
  state.seedPage({ id: '52', title: 'Child Two', version: 5, storage: '<p>two</p>', ancestors: ['42'] });
  state.seedPage({ id: '53', title: 'Other', storage: '<p>other</p>', ancestors: ['99'] });
  const fetchImpl = fakeFetch((entry) => {
    const out = state.handle(entry);
    return jsonResponse(out.body, out.status, out.statusText);
  });
  const adapter = createDocAdapter({
    account: account(),
    secret: TOKEN,
    fetchImpl,
    retries: 0,
  });
  const children = await adapter.listPages({ space: 'DOCS', rootPage: '42', limit: 10 });
  assert.deepEqual(children.map((page) => page.id), ['51', '52']);
  assert.equal(children[0].parentId, '42');
  assert.equal(children[0].version, 2);
  assert.equal(children[0].storage, '<p>one</p>');
  assert.equal(children[0].spaceKey, 'DOCS');
  assert.equal(children[0].url, `${BASE}/display/DOCS/Child%20One`);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].pathname, '/rest/api/content/42/child/page');
  assert.equal(fetchImpl.calls[0].query.start, '0');
  assert.equal(fetchImpl.calls[0].query.limit, '10');
  assert.match(fetchImpl.calls[0].query.expand, /body\.storage/);

  await assert.rejects(
    createDocAdapter({ account: account(), secret: TOKEN, fetchImpl, retries: 0 })
      .listPages({ space: 'DOCS', rootPage: '999' }),
    (error) => {
      assert.equal(error.name, 'ConfluenceError');
      assert.equal(error.status, 404);
      assert.match(error.message, /not found/i);
      assert.ok(!error.message.includes(TOKEN));
      return true;
    },
  );
  await assert.rejects(
    adapter.listPages({ space: 'DOCS', rootPage: '../escape' }),
    /numeric|root.?page/i,
  );

  const hints = new Map([
    [401, /authentication failed/i],
    [403, /access denied/i],
    [404, /not found/i],
    [429, /rate limit/i],
    [500, /Confluence/i],
  ]);
  for (const [status, hint] of hints.entries()) {
    let attempts = 0;
    const failing = createDocAdapter({
      account: account(),
      secret: TOKEN,
      retries: 0,
      fetchImpl: async () => {
        attempts += 1;
        return new Response('', { status, statusText: `failure ${TOKEN}` });
      },
    });
    await assert.rejects(failing.listPages({ space: 'DOCS' }), (error) => {
      assert.equal(error.name, 'ConfluenceError');
      assert.equal(error.status, status);
      assert.match(error.message, hint);
      assert.match(error.message, new RegExp(`HTTP ${status}`));
      const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
      assert.ok(!serialized.includes(TOKEN), `secret leaked for ${status}`);
      return true;
    });
    assert.equal(attempts, 1, `${status} with retries=0 must not be retried`);
  }
});

test('integration docs bind knowledge policy validates and status shows it', () => {
  const s = makeSandbox();
  try {
    const initial = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      rootPage: '42',
    });
    assert.equal(initial.knowledge, 'off');
    assert.equal(initial.documents.knowledge, 'off');
    const initialConfig = JSON.parse(s.db.prepare('SELECT config FROM tracker_projects WHERE id = ?').get(initial.id).config);
    assert.deepEqual(initialConfig, { kind: 'confluence_space', space: 'DOCS', root_page: '42' });

    const manual = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'manual',
    });
    assert.equal(manual.id, initial.id);
    assert.equal(manual.knowledge, 'manual');
    assert.equal(manual.documents.knowledge, 'manual');
    const manualConfig = JSON.parse(s.db.prepare('SELECT config FROM tracker_projects WHERE id = ?').get(manual.id).config);
    assert.equal(manualConfig.documents.knowledge, 'manual');
    assert.equal(manualConfig.root_page, '42', 'rebind without rootPage preserves T-17 root page');

    const preserved = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      rootPage: '77',
    });
    assert.equal(preserved.knowledge, 'manual');
    assert.equal(preserved.revision, 3);

    const status = docsStatus(s.db, { project: s.project });
    assert.equal(status.bindings.length, 1);
    assert.equal(status.bindings[0].knowledge, 'manual');
    assert.equal(status.bindings[0].documents.knowledge, 'manual');
    assert.equal(status.counts.doc_links, 0);

    const off = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'off',
    });
    assert.equal(off.knowledge, 'off');
    assert.equal(docsStatus(s.db, { project: s.project }).bindings[0].knowledge, 'off');
    assert.throws(
      () => bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'auto' }),
      /manual|off/i,
    );

    const valid = validateIntegrationsConfig([
      'version: 1',
      'trackers:',
      '  - id: confluence-docs',
      '    provider: confluence',
      '    account: confluence-main',
      '    space: DOCS',
      '    direction: push',
      '    documents:',
      '      report: true',
      '      knowledge: manual',
    ].join('\n'));
    assert.equal(valid.ok, true, valid.errors.join('\n'));
    const validOff = validateIntegrationsConfig([
      'version: 1',
      'trackers:',
      '  - id: confluence-docs',
      '    provider: confluence',
      '    account: confluence-main',
      '    space: DOCS',
      '    direction: push',
      '    documents:',
      '      knowledge: off',
    ].join('\n'));
    assert.equal(validOff.ok, true, validOff.errors.join('\n'));
    const invalid = validateIntegrationsConfig([
      'version: 1',
      'trackers:',
      '  - id: confluence-docs',
      '    provider: confluence',
      '    account: confluence-main',
      '    space: DOCS',
      '    direction: push',
      '    documents:',
      '      knowledge: auto',
    ].join('\n'));
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some((message) => /documents\.knowledge/.test(message)));
  } finally {
    s.cleanup();
  }
});

test('integration docs pull rejects off policy and non knowledge kind with no http', async () => {
  const s = makeSandbox();
  try {
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS' });
    let httpCalls = 0;
    const fetchImpl = async () => {
      httpCalls += 1;
      throw new Error('pull off must not perform HTTP');
    };
    const { docsPull } = docsModule;
    assert.equal(typeof docsPull, 'function');
    await assert.rejects(
      docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        fetchImpl,
        env: { CONFLUENCE_PAT: TOKEN },
        now: T1,
      }),
      /knowledge|off|manual/i,
    );
    await assert.rejects(
      docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        dryRun: true,
        fetchImpl,
        env: {},
        now: T1,
      }),
      /knowledge|off|manual/i,
    );
    assert.equal(httpCalls, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM tracker_events').get().count, 0);
    assert.equal(fs.existsSync(s.knowledgeDir), false);

    bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'manual',
    });
    for (const kind of ['report', 'handoff']) {
      await assert.rejects(
        docsPull(s.db, { project: s.project, tracker: 'conf-main', kind, fetchImpl, env: {}, now: T1 }),
        /knowledge|kind/i,
      );
    }
    await assert.rejects(
      docsPull(s.db, { project: s.project, tracker: 'conf-main', kind: 'bogus', fetchImpl, env: {}, now: T1 }),
      /Unknown docs kind/i,
    );
    assert.equal(httpCalls, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 0);
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM tracker_events').get().count, 0);
    assert.equal(fs.existsSync(s.knowledgeDir), false);
  } finally {
    s.cleanup();
  }
});

test('integration docs pull creates knowledge file link hashes and event', async () => {
  const s = makeSandbox();
  try {
    const { docsPull } = docsModule;
    const binding = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'manual',
    });
    const state = createPullState();
    const storage = '<h1>Knowledge Page</h1>\n<p>Hello <strong>world</strong></p>';
    state.seedPage({
      id: '1001',
      title: 'Knowledge Page',
      spaceKey: 'DOCS',
      version: 3,
      storage,
    });
    const result = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(result.ok, true);
    assert.equal(result.dry_run, false);
    assert.equal(result.policy, 'manual');
    assert.equal(result.kind, 'knowledge');
    assert.equal(result.binding.id, binding.id);
    assert.deepEqual(result.counts, {
      fetched: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      conflicts: 0,
      errors: 0,
    });
    assert.equal(result.created.length, 1);
    const item = result.results[0];
    const relPath = '.ai/knowledge/knowledge-page.md';
    assert.equal(item.action, 'created');
    assert.equal(item.status, 'created');
    assert.equal(item.pageId, '1001');
    assert.equal(item.title, 'Knowledge Page');
    assert.equal(item.localPath, relPath);
    assert.equal(item.source_path, relPath);
    assert.equal(item.version, 3);
    assert.equal(item.url, `${BASE}/display/DOCS/Knowledge%20Page`);
    assert.equal(item.remote_hash, hashText(storage));

    const file = path.join(s.projectDir, relPath);
    assert.equal(fs.existsSync(file), true);
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, /^# Knowledge Page$/m);
    assert.match(content, /\*\*world\*\*/);
    assert.equal(hashText(content), item.content_hash, 'content hash must match written markdown');

    const links = s.db.prepare('SELECT * FROM doc_links ORDER BY id').all();
    assert.equal(links.length, 1);
    const link = links[0];
    assert.equal(link.tracker_project_id, binding.id);
    assert.equal(link.kind, 'knowledge');
    assert.equal(link.target_id, relPath);
    assert.equal(link.source_path, relPath);
    assert.equal(link.external_id, '1001');
    assert.equal(link.external_version, 3);
    assert.equal(link.external_url, item.url);
    assert.equal(link.content_hash, hashText(content));
    assert.equal(link.remote_hash, hashText(storage));
    assert.equal(link.direction, 'pull');
    assert.equal(link.last_synced_at, T1);

    const events = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    assert.equal(events.length, 1);
    assert.equal(events[0].action, 'knowledge_pull');
    assert.equal(events[0].tracker_project_id, binding.id);
    assert.equal(events[0].task_id, null);
    assert.equal(events[0].actor, 'cli');
    assert.equal(events[0].created_at, T1);
    const details = JSON.parse(events[0].details);
    assert.equal(details.pageId, '1001');
    assert.equal(details.localPath, relPath);
    assert.equal(details.version, 3);
    assert.equal(details.status, 'created');

    const bindingRow = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(binding.id);
    assert.equal(bindingRow.last_sync_at, T1);
    assert.equal(bindingRow.last_error, null);
    assert.equal(state.requests.length, 1);
    assert.equal(state.requests[0].method, 'GET');
    assert.equal(state.requests[0].pathname, '/rest/api/content');
    assert.equal(state.requests[0].query.type, 'page');
    assert.equal(state.requests[0].query.spaceKey, 'DOCS');
    assert.equal(state.requests[0].query.start, '0');
    assert.equal(state.requests[0].query.limit, '50');
    assert.ok(!JSON.stringify(result).includes(TOKEN));
    assert.ok(!JSON.stringify(events).includes(TOKEN));
  } finally {
    s.cleanup();
  }
});

test('integration docs pull repeat unchanged noop and remote change updates file and link', async () => {
  const s = makeSandbox();
  try {
    const { docsPull } = docsModule;
    const binding = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'manual',
    });
    const state = createPullState();
    state.seedPage({
      id: '1001',
      title: 'Sync Page',
      version: 2,
      storage: '<h1>Sync Page</h1>\n<p>Original <em>text</em></p>',
    });
    const first = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(first.counts.created, 1);
    const relPath = '.ai/knowledge/sync-page.md';
    const file = path.join(s.projectDir, relPath);
    const linkBefore = s.db.prepare('SELECT * FROM doc_links ORDER BY id').get();
    const bindingBefore = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(binding.id);
    const eventsBefore = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    const fileBefore = fs.readFileSync(file, 'utf8');
    assert.equal(eventsBefore.length, 1);
    assert.equal(eventsBefore[0].action, 'knowledge_pull');

    state.requests.length = 0;
    const repeat = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T2,
      retries: 0,
    });
    assert.equal(repeat.ok, true);
    assert.deepEqual(repeat.counts, {
      fetched: 1,
      created: 0,
      updated: 0,
      unchanged: 1,
      skipped: 0,
      conflicts: 0,
      errors: 0,
    });
    assert.equal(repeat.results[0].action, 'unchanged');
    assert.equal(repeat.results[0].unchanged, true);
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').get(), linkBefore);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(binding.id), bindingBefore);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all(), eventsBefore);
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
    assert.equal(state.requests.length, 1);

    const changedStorage = '<h1>Sync Page</h1>\n<p>Changed <em>remote</em></p>';
    state.editPage('1001', { storage: changedStorage });
    state.requests.length = 0;
    const updated = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T3,
      retries: 0,
    });
    assert.equal(updated.ok, true);
    assert.deepEqual(updated.counts, {
      fetched: 1,
      created: 0,
      updated: 1,
      unchanged: 0,
      skipped: 0,
      conflicts: 0,
      errors: 0,
    });
    const item = updated.results[0];
    assert.equal(item.action, 'updated');
    assert.equal(item.updated, true);
    assert.equal(item.version, 3);
    const fileAfter = fs.readFileSync(file, 'utf8');
    assert.match(fileAfter, /\*remote\*/);
    assert.equal(item.content_hash, hashText(fileAfter));
    assert.equal(item.remote_hash, hashText(changedStorage));
    const links = s.db.prepare('SELECT * FROM doc_links ORDER BY id').all();
    assert.equal(links.length, 1, 'repeat pull must update the same doc_link row');
    assert.equal(links[0].id, linkBefore.id);
    assert.equal(links[0].external_id, '1001');
    assert.equal(links[0].external_version, 3);
    assert.equal(links[0].content_hash, hashText(fileAfter));
    assert.equal(links[0].remote_hash, hashText(changedStorage));
    assert.equal(links[0].direction, 'pull');
    assert.equal(links[0].last_synced_at, T3);
    const eventsAfter = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    assert.equal(eventsAfter.length, 2);
    assert.equal(eventsAfter[1].action, 'knowledge_pull');
    assert.equal(JSON.parse(eventsAfter[1].details).status, 'updated');
    const bindingAfter = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(binding.id);
    assert.equal(bindingAfter.last_sync_at, T3);
    assert.equal(bindingAfter.last_error, null);
  } finally {
    s.cleanup();
  }
});

test('integration docs pull preserves local edit and reports conflict when both changed', async () => {
  const s = makeSandbox();
  try {
    const { docsPull } = docsModule;
    bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'manual',
    });
    const state = createPullState();
    state.seedPage({
      id: '1001',
      title: 'Conflict Page',
      version: 1,
      storage: '<h1>Conflict Page</h1>\n<p>Base</p>',
    });
    const first = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(first.counts.created, 1);
    const relPath = '.ai/knowledge/conflict-page.md';
    const file = path.join(s.projectDir, relPath);
    const linkBefore = s.db.prepare('SELECT * FROM doc_links ORDER BY id').get();
    const localContent = `${fs.readFileSync(file, 'utf8')}\n\nLocal edit.\n`;
    fs.writeFileSync(file, localContent);
    const localHash = hashText(localContent);

    const localOnly = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T2,
      retries: 0,
    });
    assert.equal(localOnly.ok, true);
    assert.deepEqual(localOnly.counts, {
      fetched: 1,
      created: 0,
      updated: 0,
      unchanged: 0,
      skipped: 1,
      conflicts: 0,
      errors: 0,
    });
    const skippedItem = localOnly.results[0];
    assert.equal(skippedItem.status, 'local_modified');
    assert.equal(skippedItem.local_modified, true);
    assert.equal(skippedItem.skipped, true);
    assert.equal(skippedItem.action, 'skipped');
    assert.equal(skippedItem.localHash, localHash);
    assert.equal(skippedItem.storedHash, linkBefore.content_hash);
    assert.equal(fs.readFileSync(file, 'utf8'), localContent, 'local edit must be preserved');
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').get(), linkBefore);
    const conflictEvents = () => s.db.prepare("SELECT * FROM tracker_events WHERE action = 'docs_conflict'").all();
    assert.equal(conflictEvents().length, 0);
    const localEvent = s.db.prepare("SELECT * FROM tracker_events WHERE action = 'knowledge_pull' ORDER BY id DESC LIMIT 1").get();
    assert.equal(JSON.parse(localEvent.details).status, 'local_modified');
    assert.equal(JSON.parse(localEvent.details).localHash, localHash);

    const remoteStorage = '<h1>Conflict Page</h1>\n<p>Remote changed</p>';
    state.editPage('1001', { storage: remoteStorage });
    const conflict = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T3,
      retries: 0,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.action, 'conflict');
    assert.equal(conflict.counts.conflicts, 1);
    assert.equal(conflict.conflicts.length, 1);
    const item = conflict.results[0];
    assert.equal(item.action, 'conflict');
    assert.equal(item.status, 'conflict');
    assert.equal(item.ok, false);
    assert.equal(item.pageId, '1001');
    assert.equal(item.localPath, relPath);
    assert.equal(item.localHash, localHash);
    assert.equal(item.storedHash, linkBefore.content_hash);
    assert.equal(item.localVersion, 1);
    assert.equal(item.remoteVersion, 2);
    assert.equal(item.remoteHash, hashText(remoteStorage));
    assert.equal(item.url, linkBefore.external_url);
    assert.equal(item.conflict.pageId, '1001');
    assert.equal(fs.readFileSync(file, 'utf8'), localContent, 'conflict must not overwrite local file');
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').get(), linkBefore, 'conflict must not move doc_link');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 1);

    const events = conflictEvents();
    assert.equal(events.length, 1);
    const event = events[0];
    assert.equal(event.tracker_project_id, linkBefore.tracker_project_id);
    assert.equal(event.task_id, null);
    assert.equal(event.actor, 'cli');
    assert.equal(event.created_at, T3);
    const details = JSON.parse(event.details);
    assert.equal(details.pageId, '1001');
    assert.equal(details.localPath, relPath);
    assert.equal(details.localHash, localHash);
    assert.equal(details.storedHash, linkBefore.content_hash);
    assert.equal(details.localVersion, 1);
    assert.equal(details.remoteVersion, 2);
    assert.equal(details.remoteHash, hashText(remoteStorage));
    const status = docsStatus(s.db, { project: s.project });
    assert.equal(status.bindings[0].knowledge, 'manual');
    assert.equal(status.conflicts.length, 1);
    assert.equal(status.conflicts[0].action, 'docs_conflict');
    assert.equal(status.conflicts[0].pageId, '1001');
    assert.equal(status.conflicts[0].localVersion, 1);
    assert.equal(status.conflicts[0].remoteVersion, 2);
    assert.equal(status.conflicts[0].localPath, relPath);
    assert.equal(status.errors.length, 1);
    assert.ok(!JSON.stringify(conflict).includes(TOKEN));
    assert.ok(!JSON.stringify(status).includes(TOKEN));
  } finally {
    s.cleanup();
  }
});

test('integration docs pull dry run performs no http db or file writes', async () => {
  const s = makeSandbox();
  try {
    const { docsPull } = docsModule;
    const binding = bindDocProject(s.db, {
      trackerId: 'conf-main',
      project: s.project,
      space: 'DOCS',
      knowledge: 'manual',
    });
    const state = createPullState();
    state.seedPage({ id: '1001', title: 'Dry Page', version: 1, storage: '<p>Dry</p>' });
    let httpCalls = 0;
    const failingFetch = async () => {
      httpCalls += 1;
      throw new Error('dry run must not perform HTTP');
    };
    const beforeLinks = s.db.prepare('SELECT * FROM doc_links ORDER BY id').all();
    const beforeEvents = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    const beforeBindings = s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').all();
    const dryEmpty = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      dryRun: true,
      fetchImpl: failingFetch,
      env: {},
      now: T1,
    });
    assert.equal(dryEmpty.ok, true);
    assert.equal(dryEmpty.dry_run, true);
    assert.equal(dryEmpty.dryRun, true);
    assert.equal(dryEmpty.policy, 'manual');
    assert.equal(dryEmpty.kind, 'knowledge');
    assert.equal(dryEmpty.binding.id, binding.id);
    assert.equal(dryEmpty.limit, 50);
    assert.equal(dryEmpty.doc_links.length, 0);
    assert.equal(dryEmpty.conflicts.length, 0);
    assert.equal(httpCalls, 0);
    assert.equal(fs.existsSync(s.knowledgeDir), false);
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').all(), beforeLinks);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all(), beforeEvents);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').all(), beforeBindings);

    const real = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(real.counts.created, 1);
    const snapshotFiles = fileSnapshot(s.projectDir);
    const snapshotLinks = s.db.prepare('SELECT * FROM doc_links ORDER BY id').all();
    const snapshotEvents = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    const snapshotBindings = s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').all();
    const dryWithLink = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      dryRun: true,
      fetchImpl: failingFetch,
      env: {},
      now: T5,
    });
    assert.equal(dryWithLink.ok, true);
    assert.equal(dryWithLink.dry_run, true);
    assert.equal(dryWithLink.doc_links.length, 1);
    assert.equal(dryWithLink.doc_links[0].external_id, '1001');
    assert.equal(dryWithLink.plan.policy, 'manual');
    assert.equal(httpCalls, 0);
    assert.deepEqual(fileSnapshot(s.projectDir), snapshotFiles);
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').all(), snapshotLinks);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all(), snapshotEvents);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').all(), snapshotBindings);
  } finally {
    s.cleanup();
  }
});

test('integration docs pull handles path safety collisions symlink and unmanaged files', async () => {
  const { docsPull } = docsModule;

  {
    const s = makeSandbox();
    try {
      bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'manual' });
      const state = createPullState();
      state.seedPage({ id: '1001', title: 'Shared Title', storage: '<p>One</p>' });
      state.seedPage({ id: '1002', title: 'Shared Title', storage: '<p>Two</p>' });
      const result = await docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        fetchImpl: state.fetch,
        env: { CONFLUENCE_PAT: TOKEN },
        now: T1,
        retries: 0,
      });
      assert.equal(result.counts.created, 2);
      const links = s.db.prepare('SELECT * FROM doc_links ORDER BY id').all();
      assert.equal(links.length, 2);
      assert.notEqual(links[0].source_path, links[1].source_path);
      assert.equal(links[0].source_path, '.ai/knowledge/shared-title.md');
      assert.equal(links[1].source_path, '.ai/knowledge/shared-title-1002.md');
      assert.match(fs.readFileSync(path.join(s.projectDir, links[0].source_path), 'utf8'), /One/);
      assert.match(fs.readFileSync(path.join(s.projectDir, links[1].source_path), 'utf8'), /Two/);
    } finally {
      s.cleanup();
    }
  }

  {
    const s = makeSandbox();
    try {
      bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'manual' });
      fs.mkdirSync(s.knowledgeDir, { recursive: true });
      const unmanaged = path.join(s.knowledgeDir, 'manual-page.md');
      fs.writeFileSync(unmanaged, 'keep me');
      const state = createPullState();
      state.seedPage({ id: '2001', title: 'Manual Page', storage: '<p>Remote</p>' });
      const result = await docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        fetchImpl: state.fetch,
        env: { CONFLUENCE_PAT: TOKEN },
        now: T1,
        retries: 0,
      });
      assert.equal(result.ok, true);
      assert.equal(result.counts.created, 1);
      assert.equal(fs.readFileSync(unmanaged, 'utf8'), 'keep me', 'unmanaged file must not be overwritten');
      const link = s.db.prepare('SELECT * FROM doc_links ORDER BY id').get();
      assert.equal(link.source_path, '.ai/knowledge/manual-page-2001.md');
      assert.match(fs.readFileSync(path.join(s.projectDir, link.source_path), 'utf8'), /Remote/);
    } finally {
      s.cleanup();
    }
  }

  {
    const s = makeSandbox();
    try {
      bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'manual' });
      const outside = path.join(s.root, 'outside');
      fs.mkdirSync(outside, { recursive: true });
      fs.mkdirSync(path.join(s.projectDir, '.ai'), { recursive: true });
      fs.symlinkSync(outside, s.knowledgeDir, 'dir');
      const state = createPullState();
      state.seedPage({ id: '3001', title: 'Escape', storage: '<p>No escape</p>' });
      const result = await docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        fetchImpl: state.fetch,
        env: { CONFLUENCE_PAT: TOKEN },
        now: T1,
        retries: 0,
      });
      assert.equal(result.ok, false);
      assert.equal(result.counts.errors, 1);
      assert.match(result.errors[0].error, /symlink|unsafe|knowledge/i);
      assert.equal(fs.readdirSync(outside).length, 0, 'symlink escape must not write outside project');
      assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 0);
      assert.equal(fs.existsSync(path.join(outside, 'escape.md')), false);
    } finally {
      s.cleanup();
    }
  }

  {
    const s = makeSandbox();
    try {
      const binding = bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'manual' });
      s.db.prepare(`INSERT INTO doc_links(
          tracker_project_id, kind, target_id, source_path, external_id, external_version,
          external_url, content_hash, remote_hash, direction, last_synced_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
        binding.id,
        'knowledge',
        '../outside.md',
        '../outside.md',
        '4001',
        1,
        `${BASE}/display/DOCS/Escape`,
        'stored-hash',
        'remote-hash',
        'pull',
        T0,
      );
      const state = createPullState();
      state.seedPage({ id: '4001', title: 'Escape', version: 2, storage: '<p>Changed</p>' });
      state.seedPage({ id: '4002', title: 'Normal Page', version: 1, storage: '<p>Normal</p>' });
      const result = await docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        fetchImpl: state.fetch,
        env: { CONFLUENCE_PAT: TOKEN },
        now: T1,
        retries: 0,
      });
      assert.equal(result.ok, false);
      assert.equal(result.counts.errors, 1);
      assert.equal(result.counts.created, 1);
      assert.match(result.results.find((item) => item.pageId === '4001').error, /unsafe|knowledge|path/i);
      assert.equal(fs.existsSync(path.join(s.root, 'outside.md')), false);
      const malicious = s.db.prepare('SELECT * FROM doc_links WHERE external_id = ?').get('4001');
      assert.equal(malicious.source_path, '../outside.md');
      assert.equal(malicious.external_version, 1);
      const created = s.db.prepare('SELECT * FROM doc_links WHERE external_id = ?').get('4002');
      assert.equal(created.source_path, '.ai/knowledge/normal-page.md');
      assert.equal(fs.existsSync(path.join(s.projectDir, created.source_path)), true);
    } finally {
      s.cleanup();
    }
  }
});

test('integration docs pull paginates limit and isolates page errors', async () => {
  const s = makeSandbox();
  try {
    const { docsPull } = docsModule;
    let httpCalls = 0;
    const fetchImpl = async () => {
      httpCalls += 1;
      throw new Error('invalid limit must not perform HTTP');
    };
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'manual' });
    await assert.rejects(
      docsPull(s.db, { project: s.project, tracker: 'conf-main', limit: 0, fetchImpl, env: {} }),
      /limit/i,
    );
    assert.equal(httpCalls, 0);

    const binding = s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').get();
    s.db.prepare(`INSERT INTO doc_links(
        tracker_project_id, kind, target_id, source_path, external_id, external_version,
        external_url, content_hash, remote_hash, direction, last_synced_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(
      binding.id,
      'knowledge',
      '../bad.md',
      '../bad.md',
      '1002',
      1,
      `${BASE}/display/DOCS/Page%202`,
      'old-hash',
      'old-remote',
      'pull',
      T0,
    );
    const state = createPullState({ maxPerPage: 2 });
    for (let index = 1; index <= 5; index += 1) {
      state.seedPage({
        id: String(1000 + index),
        title: `Page ${index}`,
        version: 1,
        storage: `<p>Content ${index}</p>`,
      });
    }
    const result = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      limit: 3,
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.counts, {
      fetched: 3,
      created: 2,
      updated: 0,
      unchanged: 0,
      skipped: 0,
      conflicts: 0,
      errors: 1,
    });
    assert.deepEqual(result.results.map((item) => item.pageId), ['1001', '1002', '1003']);
    assert.equal(result.results[0].action, 'created');
    assert.equal(result.results[1].action, 'error');
    assert.equal(result.results[2].action, 'created');
    assert.equal(state.requests.length, 2, 'maxPerPage=2 and limit=3 must use start/limit pagination');
    assert.equal(state.requests[0].query.start, '0');
    assert.equal(state.requests[1].query.start, '2');
    assert.equal(state.requests[0].query.limit, '3');
    assert.equal(fs.existsSync(path.join(s.projectDir, '.ai/knowledge/page-1.md')), true);
    assert.equal(fs.existsSync(path.join(s.projectDir, '.ai/knowledge/page-3.md')), true);
    assert.equal(fs.existsSync(path.join(s.projectDir, '.ai/knowledge/page-4.md')), false);
    assert.equal(fs.existsSync(path.join(s.projectDir, '.ai/knowledge/page-5.md')), false);
    const bad = s.db.prepare('SELECT * FROM doc_links WHERE external_id = ?').get('1002');
    assert.equal(bad.source_path, '../bad.md');
    assert.equal(bad.content_hash, 'old-hash');
    assert.equal(s.db.prepare('SELECT COUNT(*) AS count FROM doc_links').get().count, 3);
    const bindingRow = s.db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(binding.id);
    assert.ok(bindingRow.last_error);
    assert.match(bindingRow.last_error, /knowledge|path|unsafe/i);
  } finally {
    s.cleanup();
  }
});

test('integration docs pull network error keeps files links and redacts secret', async () => {
  const s = makeSandbox();
  try {
    const { docsPull } = docsModule;
    bindDocProject(s.db, { trackerId: 'conf-main', project: s.project, space: 'DOCS', knowledge: 'manual' });
    const state = createPullState();
    state.seedPage({ id: '1001', title: 'Stable Page', version: 1, storage: '<p>Stable</p>' });
    const first = await docsPull(s.db, {
      project: s.project,
      tracker: 'conf-main',
      fetchImpl: state.fetch,
      env: { CONFLUENCE_PAT: TOKEN },
      now: T1,
      retries: 0,
    });
    assert.equal(first.counts.created, 1);
    const linkBefore = s.db.prepare('SELECT * FROM doc_links ORDER BY id').get();
    const eventsBefore = s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all();
    const file = path.join(s.projectDir, linkBefore.source_path);
    const fileBefore = fs.readFileSync(file, 'utf8');
    const failingFetch = async () => new Response('', {
      status: 500,
      statusText: `failure ${TOKEN}`,
    });
    await assert.rejects(
      docsPull(s.db, {
        project: s.project,
        tracker: 'conf-main',
        fetchImpl: failingFetch,
        env: { CONFLUENCE_PAT: TOKEN },
        now: T2,
        retries: 0,
      }),
      (error) => {
        assert.equal(error.name, 'ConfluenceError');
        assert.equal(error.status, 500);
        const serialized = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;
        assert.ok(!serialized.includes(TOKEN), 'network error must redact secret');
        return true;
      },
    );
    assert.equal(fs.readFileSync(file, 'utf8'), fileBefore);
    assert.deepEqual(s.db.prepare('SELECT * FROM doc_links ORDER BY id').get(), linkBefore);
    assert.deepEqual(s.db.prepare('SELECT * FROM tracker_events ORDER BY id').all(), eventsBefore);
    const binding = s.db.prepare('SELECT * FROM tracker_projects ORDER BY id').get();
    assert.ok(binding.last_error);
    assert.ok(!binding.last_error.includes(TOKEN));
  } finally {
    s.cleanup();
  }
});

test('integration cli loopback docs bind knowledge pull conflict status end to end', async () => {
  const s = cliSandbox();
  const loopbackSecret = 'confluence-cli-pull-secret-abcdef123456';
  let loopback = null;
  try {
    const help = await s.run(['--help']);
    assert.equal(help.status, 0, help.stderr);
    for (const text of [
      'aks docs pull',
      '--knowledge manual|off',
      '--limit N',
      '--kind knowledge',
    ]) {
      assert.ok(help.stdout.includes(text), `HELP must include ${text}`);
    }

    await s.init();
    const state = createPullState({ authToken: loopbackSecret });
    state.seedPage({
      id: '5001',
      title: 'CLI Knowledge Page',
      version: 1,
      storage: '<h1>CLI Knowledge Page</h1>\n<p>Initial <strong>body</strong></p>',
      labels: ['aks'],
    });
    loopback = await startLoopbackConfluence(state);
    const secretEnv = { CONFLUENCE_PULL_PAT: loopbackSecret };
    const added = await s.json([
      'tracker', 'add',
      '--provider', 'confluence',
      '--name', 'conf-loop',
      '--url', loopback.baseUrl,
      '--auth', 'pat',
      '--secret-env', 'CONFLUENCE_PULL_PAT',
    ]);
    assert.equal(added.provider, 'confluence');
    assert.ok(!JSON.stringify(added).includes(loopbackSecret));

    const knowledgeDir = path.join(s.project, '.ai', 'knowledge');
    const knowledgeSnapshot = () => (fs.existsSync(knowledgeDir)
      ? fs.readdirSync(knowledgeDir).sort().map((name) => [name, fs.readFileSync(path.join(knowledgeDir, name), 'utf8')])
      : []);
    const knowledgeBefore = knowledgeSnapshot();

    const defaultBind = await s.json([
      'docs', 'bind',
      '--tracker', 'conf-loop',
      '--space', 'DOCS',
      '--project', 'AKS',
    ]);
    assert.equal(defaultBind.knowledge, 'off');
    const offPull = await s.run(['docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop', '--json'], { env: secretEnv });
    assert.notEqual(offPull.status, 0);
    assert.match(offPull.stderr, /knowledge|off|manual/i);
    assert.equal(state.requests.length, 0, 'off policy must perform zero HTTP');
    assert.deepEqual(knowledgeSnapshot(), knowledgeBefore, 'off policy must not write knowledge files');
    assert.ok(!offPull.stderr.includes(loopbackSecret));
    assert.ok(!offPull.stdout.includes(loopbackSecret));

    const manualBind = await s.json([
      'docs', 'bind',
      '--tracker', 'conf-loop',
      '--space', 'DOCS',
      '--project', 'AKS',
      '--knowledge', 'manual',
    ]);
    assert.equal(manualBind.knowledge, 'manual');
    assert.equal(manualBind.documents.knowledge, 'manual');
    const badKnowledge = await s.run([
      'docs', 'bind', '--tracker', 'conf-loop', '--space', 'DOCS', '--project', 'AKS', '--knowledge', 'auto',
    ]);
    assert.notEqual(badKnowledge.status, 0);
    assert.match(badKnowledge.stderr, /knowledge|manual|off/i);

    const dry = await s.json([
      'docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop', '--dry-run',
    ], { env: secretEnv });
    assert.equal(dry.dry_run, true);
    assert.equal(dry.policy, 'manual');
    assert.equal(dry.limit, 50);
    assert.equal(state.requests.length, 0, 'CLI dry-run must perform zero HTTP');
    assert.deepEqual(knowledgeSnapshot(), knowledgeBefore, 'CLI dry-run must not write knowledge files');
    assert.ok(!JSON.stringify(dry).includes(loopbackSecret));

    const created = await s.json([
      'docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop',
    ], { env: secretEnv });
    assert.equal(created.ok, true);
    assert.equal(created.policy, 'manual');
    assert.equal(created.counts.created, 1);
    const item = created.results[0];
    assert.equal(item.action, 'created');
    assert.equal(item.pageId, '5001');
    assert.equal(item.version, 1);
    const relPath = '.ai/knowledge/cli-knowledge-page.md';
    assert.equal(item.localPath, relPath);
    const file = path.join(s.project, relPath);
    assert.equal(fs.existsSync(file), true);
    const content = fs.readFileSync(file, 'utf8');
    assert.match(content, /^# CLI Knowledge Page$/m);
    assert.match(content, /\*\*body\*\*/);
    assert.equal(hashText(content), item.content_hash);
    const status1 = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(status1.bindings.length, 1);
    assert.equal(status1.bindings[0].knowledge, 'manual');
    assert.equal(status1.doc_links.length, 1);
    assert.equal(status1.doc_links[0].kind, 'knowledge');
    assert.equal(status1.doc_links[0].source_path, relPath);
    assert.equal(status1.doc_links[0].external_id, '5001');
    assert.equal(status1.doc_links[0].external_version, 1);
    assert.equal(status1.doc_links[0].direction, 'pull');

    const repeat = await s.json([
      'docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop',
    ], { env: secretEnv });
    assert.equal(repeat.counts.unchanged, 1);
    assert.equal(repeat.counts.created, 0);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    const statusRepeat = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(statusRepeat.doc_links.length, 1);
    assert.equal(statusRepeat.doc_links[0].external_version, 1);

    state.editPage('5001', { storage: '<h1>CLI Knowledge Page</h1>\n<p>Remote <strong>v2</strong></p>' });
    const updated = await s.json([
      'docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop',
    ], { env: secretEnv });
    assert.equal(updated.counts.updated, 1);
    const contentV2 = fs.readFileSync(file, 'utf8');
    assert.match(contentV2, /\*\*v2\*\*/);
    const statusV2 = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(statusV2.doc_links[0].external_version, 2);
    assert.equal(statusV2.doc_links[0].content_hash, hashText(contentV2));

    const localV2 = `${contentV2}\n\nLocal CLI edit.\n`;
    fs.writeFileSync(file, localV2);
    const localOnly = await s.json([
      'docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop',
    ], { env: secretEnv });
    assert.equal(localOnly.ok, true);
    assert.equal(localOnly.counts.skipped, 1);
    assert.equal(localOnly.results[0].status, 'local_modified');
    assert.equal(fs.readFileSync(file, 'utf8'), localV2);
    const statusAfterLocal = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(statusAfterLocal.doc_links[0].external_version, 2);

    state.editPage('5001', { storage: '<h1>CLI Knowledge Page</h1>\n<p>Remote <strong>v3</strong></p>' });
    const conflictRun = await s.run([
      'docs', 'pull', '--project', 'AKS', '--tracker', 'conf-loop', '--json',
    ], { env: secretEnv });
    assert.notEqual(conflictRun.status, 0, 'CLI conflict must exit nonzero');
    const conflict = JSON.parse(conflictRun.stdout);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.action, 'conflict');
    assert.equal(conflict.counts.conflicts, 1);
    assert.equal(conflict.results[0].pageId, '5001');
    assert.equal(conflict.results[0].localPath, relPath);
    assert.equal(conflict.results[0].localHash, hashText(localV2));
    assert.equal(conflict.results[0].remoteVersion, 3);
    assert.equal(fs.readFileSync(file, 'utf8'), localV2, 'CLI conflict must preserve local file');
    const statusConflict = await s.json(['docs', 'status', '--project', 'AKS']);
    assert.equal(statusConflict.bindings[0].knowledge, 'manual');
    assert.equal(statusConflict.doc_links.length, 1);
    assert.equal(statusConflict.doc_links[0].external_version, 2);
    assert.equal(statusConflict.conflicts.length, 1);
    assert.equal(statusConflict.conflicts[0].action, 'docs_conflict');
    assert.equal(statusConflict.conflicts[0].pageId, '5001');
    assert.equal(statusConflict.conflicts[0].localVersion, 2);
    assert.equal(statusConflict.conflicts[0].remoteVersion, 3);
    const textStatus = await s.run(['docs', 'status', '--project', 'AKS']);
    assert.equal(textStatus.status, 0, textStatus.stderr);
    assert.match(textStatus.stdout, /knowledge=manual|policy=manual|manual/i);
    assert.match(textStatus.stdout, /Conflicts: 1/i);
    for (const output of [created, statusConflict, conflict, textStatus]) {
      const serialized = typeof output === 'string' ? output : JSON.stringify(output);
      assert.ok(!serialized.includes(loopbackSecret), 'CLI output must not leak secret');
    }
    assert.ok(!conflictRun.stderr.includes(loopbackSecret));
    const dbCheck = openMemory({ p: paths({ home: s.aksHome }) });
    try {
      const links = dbCheck.prepare('SELECT * FROM doc_links ORDER BY id').all();
      assert.equal(links.length, 1);
      assert.equal(links[0].external_version, 2);
      assert.equal(links[0].direction, 'pull');
      const events = dbCheck.prepare('SELECT * FROM tracker_events ORDER BY id').all();
      assert.ok(events.some((event) => event.action === 'knowledge_pull'));
      assert.ok(events.some((event) => event.action === 'docs_conflict'));
      assert.ok(!JSON.stringify(events).includes(loopbackSecret));
      const accountRow = dbCheck.prepare('SELECT * FROM tracker_accounts WHERE id = ?').get('conf-loop');
      assert.equal(accountRow.secret_ref, 'CONFLUENCE_PULL_PAT');
      assert.ok(!JSON.stringify(accountRow).includes(loopbackSecret));
    } finally {
      dbCheck.close();
    }
    assert.ok(state.requests.every((entry) => entry.headers.host?.startsWith('127.0.0.1:')));
  } finally {
    if (loopback) await loopback.close();
    s.cleanup();
  }
});
