import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openHistory } from '../../src/aks/db.mjs';
import { paths } from '../../src/aks/paths.mjs';
import { startUi } from '../../src/aks/ui.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-ui-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'ui-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_PROJECT_ID;
  delete env.AKS_MCP_DISABLE;
  const run = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: project, env, encoding: 'utf8' });
  const ok = (args) => {
    const r = run(args);
    assert.equal(r.status, 0, `aks ${args.join(' ')} failed: ${r.stderr}\n${r.stdout}`);
    return r;
  };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, home, aksHome, project, env, run, ok, cli: (args) => JSON.parse(ok([...args, '--json']).stdout) };
}

function initSandbox(sb) {
  sb.ok(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--json']);
  sb.ok(['project', 'init', '--code', 'UIX', '--skills', 'none', '--migrate-docs', 'none', '--json']);
  return paths().memoryDb;
}

function pFor(sb) {
  const previous = process.env.AKS_HOME;
  process.env.AKS_HOME = sb.aksHome;
  try {
    return paths();
  } finally {
    if (previous === undefined) delete process.env.AKS_HOME;
    else process.env.AKS_HOME = previous;
  }
}

async function listen(options = {}) {
  const ui = await startUi({ port: 0, ...options });
  return ui;
}

async function fetchJson(base, pathname, options = {}) {
  const res = await fetch(base + pathname, {
    method: options.method || 'GET',
    headers: options.headers || {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* html or empty */ }
  return { status: res.status, json, text, headers: res.headers };
}

async function seedHistoryTurn(p, { text, agent = 'opencode' } = {}) {
  const db = openHistory({ p });
  try {
    const ts = Date.now();
    db.prepare("INSERT INTO sessions(id, agent, started_at, created_at) VALUES(?,?,?,?)")
      .run('ui-seed-1', agent, ts, ts);
    db.prepare('INSERT INTO turns(session_id, agent, role, text, ts, hash) VALUES(?,?,?,?,?,?)')
      .run('ui-seed-1', agent, 'user', text, ts, `ui-seed-${text}`);
  } finally {
    db.close();
  }
}

test('aks ui serves a self-contained HTML shell on loopback for BB embedding', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());
  assert.match(ui.url, /^http:\/\/127\.0\.0\.1:/);

  const res = await fetch(ui.url + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  const html = await res.text();
  assert.match(html, /data-aks-ui/);
  // self-contained: no external scripts, styles or fonts
  assert.doesNotMatch(html, /(src|href)="https?:\/\//);
  // embeddable in BB: no X-Frame-Options deny, frame-ancestors allows localhost
  const csp = res.headers.get('content-security-policy') || '';
  assert.match(csp, /frame-ancestors/);
  assert.match(csp, /127\.0\.0\.1/);
  const xfo = (res.headers.get('x-frame-options') || '').toLowerCase();
  assert.ok(!['deny', 'sameorigin'].includes(xfo), `x-frame-options must not block BB iframe: ${xfo}`);
});

test('ui health overview reports doctor checks and import health', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());
  const res = await fetchJson(ui.url, '/api/health');
  assert.equal(res.status, 200);
  assert.equal(typeof res.json.ok, 'boolean');
  assert.ok(Array.isArray(res.json.checks), 'doctor checks array expected');
  assert.ok(Array.isArray(res.json.import), 'per-agent import health expected');
  assert.ok(res.json.checks.some((c) => /^ingest-/.test(c.name)), 'ingest health must be part of the overview');
  assert.equal(typeof res.json.queue.proposed, 'number');
});

test('proposed queue lists proposed memories and resolves accept/reject through the core', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  sb.ok(['remember', 'ui queue accept fact', '--status', 'proposed', '--json']);
  sb.ok(['remember', 'ui queue reject fact', '--status', 'proposed', '--json']);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());

  const queue = await fetchJson(ui.url, '/api/proposed');
  assert.equal(queue.status, 200);
  assert.equal(queue.json.items.length, 2);
  const titles = queue.json.items.map((item) => item.title);
  assert.ok(titles.some((title) => /accept fact/.test(title)));
  const acceptTarget = queue.json.items.find((item) => /accept fact/.test(item.title));
  const rejectTarget = queue.json.items.find((item) => /reject fact/.test(item.title));
  assert.equal(acceptTarget.status, 'proposed');

  const accepted = await fetchJson(ui.url, `/api/proposed/${acceptTarget.id}/accept`, { method: 'POST' });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.json.memory.status, 'active');

  const rejected = await fetchJson(ui.url, `/api/proposed/${rejectTarget.id}/reject`, { method: 'POST' });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.json.memory.status, 'archived');

  const after = await fetchJson(ui.url, '/api/proposed');
  assert.equal(after.json.items.length, 0);

  const missing = await fetchJson(ui.url, '/api/proposed/999999/accept', { method: 'POST' });
  assert.equal(missing.status, 404);
});

test('write endpoints reject non-loopback origins', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  sb.ok(['remember', 'ui origin fact', '--status', 'proposed', '--json']);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());
  const res = await fetchJson(ui.url, '/api/proposed/1/accept', {
    method: 'POST',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(res.status, 403);
});

test('history endpoint searches ingested dialog turns', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  await seedHistoryTurn(pFor(sb), { text: 'we decided to test aks ui search with xylophone' });
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());
  const res = await fetchJson(ui.url, '/api/history?query=xylophone');
  assert.equal(res.status, 200);
  assert.ok(res.json.items.length >= 1, 'seeded turn must be found');
  assert.match(JSON.stringify(res.json.items), /xylophone/);
  const recent = await fetchJson(ui.url, '/api/history?days=30');
  assert.equal(recent.status, 200);
  assert.ok(Array.isArray(recent.json.items));
});

test('project memory and projects endpoints filter by project', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  sb.ok(['remember', 'ui project fact for UIX', '--json']);
  sb.ok(['remember', 'ui global rule for everyone', '--scope', 'global', '--json']);
  sb.ok(['remember', 'ui proposed fact for filter', '--status', 'proposed', '--json']);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());

  const projects = await fetchJson(ui.url, '/api/projects');
  assert.equal(projects.status, 200);
  const uix = projects.json.projects.find((project) => project.code === 'UIX');
  assert.ok(uix, 'UIX project expected');
  assert.ok(uix.memory, 'project memory counts expected');

  const scoped = await fetchJson(ui.url, '/api/memory?project=UIX');
  assert.equal(scoped.status, 200);
  const texts = scoped.json.items.map((item) => item.title + ' ' + item.body);
  assert.ok(texts.some((value) => /project fact for UIX/.test(value)));
  assert.ok(!texts.some((value) => /global rule for everyone/.test(value)), 'global memory must not leak into project filter');

  const all = await fetchJson(ui.url, '/api/memory?project=all');
  assert.equal(all.status, 200);
  const allTexts = all.json.items.map((item) => item.title + ' ' + item.body);
  assert.ok(allTexts.some((value) => /global rule for everyone/.test(value)));

  const proposed = await fetchJson(ui.url, '/api/memory?project=UIX&status=proposed');
  assert.equal(proposed.status, 200);
  assert.equal(proposed.json.items.length, 1);
  assert.match(JSON.stringify(proposed.json.items), /proposed fact for filter/);
});

test('startUi refuses non-loopback hosts', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  await assert.rejects(
    () => startUi({ p: pFor(sb), host: '0.0.0.0', port: 0 }),
    /127\.0\.0\.1|localhost|loopback/i,
  );
});

test('aks ui CLI starts the local server and prints the listening URL', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  const child = spawn(process.execPath, [bin, 'ui', '--port', '0'], {
    cwd: sb.project,
    env: sb.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  t.after(() => { try { child.kill('SIGTERM'); } catch { /* already gone */ } });
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`aks ui start timeout: ${stderr}`)), 15000);
    const onData = (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/AKS ui listening on (http:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    };
    child.stderr.on('data', onData);
    child.stdout.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`aks ui exited with ${code}: ${stderr}`));
    });
  });
  assert.match(url, /^http:\/\/127\.0\.0\.1:/);
});
