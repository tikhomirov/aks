import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { paths } from '../../src/aks/paths.mjs';
import { startUi } from '../../src/aks/ui.mjs';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-uiapi-'));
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
  const ok = (args) => { const r = run(args); assert.equal(r.status, 0, `aks ${args.join(' ')} failed: ${r.stderr}\n${r.stdout}`); return r; };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, home, aksHome, project, env, run, ok, cli: (args) => JSON.parse(ok([...args, '--json']).stdout) };
}

function initSandbox(sb) {
  sb.ok(['init', '--yes', '--no-import', '--no-skills', '--no-timers', '--json']);
  sb.ok(['project', 'init', '--code', 'UIX', '--skills', 'none', '--migrate-docs', 'none', '--json']);
}

function pFor(sb) {
  const previous = process.env.AKS_HOME;
  process.env.AKS_HOME = sb.aksHome;
  try { return paths(); } finally { if (previous === undefined) delete process.env.AKS_HOME; else process.env.AKS_HOME = previous; }
}

async function listen(options = {}) { return startUi({ port: 0, ...options }); }
async function fetchJson(base, pathname, options = {}) {
  const res = await fetch(base + pathname, { method: options.method || 'GET', headers: options.headers || {}, body: options.body !== undefined ? JSON.stringify(options.body) : undefined });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

test('new ui api endpoints return tasks, strategy, skills and handle invalid ids', async (t) => {
  const sb = sandbox(t);
  initSandbox(sb);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());

  const tasks = await fetchJson(ui.url, '/api/tasks?project=UIX');
  assert.equal(tasks.status, 200);
  assert.ok(Array.isArray(tasks.json.items));
  assert.ok(Array.isArray(tasks.json.items));

  const invalidTask = await fetchJson(ui.url, '/api/tasks/NOPE?project=UIX');
  assert.equal(invalidTask.status, 404);

  const strategy = await fetchJson(ui.url, '/api/strategy?project=UIX');
  assert.equal(strategy.status, 200);
  assert.ok(Array.isArray(strategy.json.strategies));
  assert.ok(Array.isArray(strategy.json.plans));

  const skills = await fetchJson(ui.url, '/api/skills');
  assert.equal(skills.status, 200);
  assert.ok(Array.isArray(skills.json.items));

  const unknownProject = await fetchJson(ui.url, '/api/tasks?project=NOPE');
  assert.equal(unknownProject.status, 200);
  assert.deepEqual(unknownProject.json.items, []);
});
test('dashboard and explicit all-project task scope match from a registered project', async t => {
  const sb = sandbox(t);
  initSandbox(sb);
  const ui = await listen({ p: pFor(sb), cwd: sb.project });
  t.after(() => ui.close());
  const all = await fetchJson(ui.url, '/api/tasks?project=all');
  assert.equal(all.json.project, null);
  const overview = await fetchJson(ui.url, '/api/overview?days=7');
  assert.equal(overview.status, 200);
  assert.equal(overview.json.series.length, 7);
  assert.equal(overview.json.totals.tasks, all.json.items.length);
  const wrongContentType = await fetchJson(ui.url, '/api/tasks', { method: 'POST', body: {} });
  assert.equal(wrongContentType.status, 415);
});

test('memory supports pagination, detail and review of shared proposals only', async t => {
  const sb = sandbox(t);
  initSandbox(sb);
  for (const word of ['alpha', 'beta', 'gamma']) sb.ok(['remember', 'needle ' + word, '--json']);
  sb.ok(['remember', 'needle hidden', '--channel', 'private', '--agent-id', 'tester', '--json']);
  const ui = await listen({ p: pFor(sb) });
  t.after(() => ui.close());
  for (const suffix of ['', '&q=needle']) {
    const first = await fetchJson(ui.url, '/api/memory?limit=2' + suffix);
    const second = await fetchJson(ui.url, '/api/memory?limit=2&offset=2' + suffix);
    assert.equal(first.json.total, 3);
    assert.equal(second.json.items.length, 1);
    const ids = [...first.json.items, ...second.json.items].map(r => r.id);
    assert.equal(new Set(ids).size, 3);
    const detail = await fetchJson(ui.url, '/api/memory/' + ids[0]);
    assert.equal(detail.json.memory.body, first.json.items[0].body);
    assert.equal((await fetchJson(ui.url, '/api/proposed/' + ids[0] + '/reject', { method: 'POST' })).status, 409);
  }
  const timeline = await fetchJson(ui.url, '/api/projects/UIX/timeline');
  assert.equal(timeline.json.memories.length, 3);
});
