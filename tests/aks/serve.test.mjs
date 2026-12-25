import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));
const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-serve-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'serve-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.OPENCODE_DB;
  const run = (args, options = {}) =>
    spawnSyncLike(process.execPath, [bin, ...args], { cwd: project, env: { ...env, ...(options.env || {}) }, encoding: 'utf8', ...options });
  return { root, home, aksHome, project, env, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

// spawnSync helper
import { spawnSync } from 'node:child_process';
function spawnSyncLike(cmd, args, opts) {
  return spawnSync(cmd, args, opts);
}

function initSandbox(sb) {
  const r = spawnSync(process.execPath, [bin, 'init', '--yes', '--no-import', '--no-skills', '--no-timers', '--json'], {
    cwd: sb.project,
    env: { ...sb.env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  spawnSync(process.execPath, [bin, 'project', 'init', '--code', 'SRV', '--json'], {
    cwd: sb.project,
    env: { ...sb.env },
    encoding: 'utf8',
  });
}

async function startServer(sb, token = 'serve-test-token') {
  const child = spawn(process.execPath, [bin, 'serve', '--port', '0', '--token', token], {
    cwd: sb.project,
    env: { ...sb.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  // wait for listening line
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('server start timeout: ' + stderr)), 10000);
    const check = () => {
      const m = stderr.match(/AKS serve listening on (http:\/\/[^\s]+)/);
      if (m) { clearTimeout(timeout); resolve(m[1]); }
    };
    child.stderr.on('data', check);
    child.on('exit', (code) => { clearTimeout(timeout); reject(new Error('server exited ' + code + ': ' + stderr)); });
  });
  const urlMatch = stderr.match(/AKS serve listening on (http:\/\/[^\s]+)/);
  const url = urlMatch[1];
  return { child, url, token, stderr };
}

function stopServer(srv) {
  try { srv.child.kill('SIGTERM'); } catch {}
}

async function fetchJson(url, token, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token) headers.authorization = `Bearer ${token}`;
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
}

test('serve requires token (401 without)', async (t) => {
  const sb = sandbox();
  t.after(() => sb.cleanup());
  initSandbox(sb);
  const srv = await startServer(sb);
  t.after(() => stopServer(srv));
  const r = await fetchJson(srv.url + '/health', null);
  assert.equal(r.status, 401);
});

test('serve health with token', async (t) => {
  const sb = sandbox();
  t.after(() => sb.cleanup());
  initSandbox(sb);
  const srv = await startServer(sb);
  t.after(() => stopServer(srv));
  const r = await fetchJson(srv.url + '/health', srv.token);
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
});

test('serve recall/remember/search/tasks/doctor', async (t) => {
  const sb = sandbox();
  t.after(() => sb.cleanup());
  initSandbox(sb);
  // seed memory via CLI
  spawnSync(process.execPath, [bin, 'remember', 'hello memory', '--scope', 'project', '--json'], { cwd: sb.project, env: sb.env, encoding: 'utf8' });
  const srv = await startServer(sb);
  t.after(() => stopServer(srv));

  const recall = await fetchJson(srv.url + '/recall?query=hello', srv.token);
  assert.equal(recall.status, 200);
  assert.ok(Array.isArray(recall.json.items));

  const remember = await fetchJson(srv.url + '/remember', srv.token, { method: 'POST', body: { text: 'from api', scope: 'project' } });
  assert.equal(remember.status, 200);
  assert.equal(remember.json.action, 'created');

  const search = await fetchJson(srv.url + '/search?query=hello', srv.token);
  assert.equal(search.status, 200);

  const tasks = await fetchJson(srv.url + '/tasks', srv.token);
  assert.equal(tasks.status, 200);
  assert.ok(Array.isArray(tasks.json));

  const doctor = await fetchJson(srv.url + '/doctor', srv.token);
  assert.equal(doctor.status, 200);
  assert.equal(typeof doctor.json.ok, 'boolean');

  // task get if any
  // create task via CLI (may be blocked but listed)
  spawnSync(process.execPath, [bin, 'task', 'start', 'serve task', '--json'], { cwd: sb.project, env: sb.env, encoding: 'utf8' });
  spawnSync(process.execPath, [bin, 'task', 'set-dor', '--task', 'SRV-1', '--field', 'acceptance_criteria', '--value', 'x'], { cwd: sb.project, env: sb.env, encoding: 'utf8' });
  spawnSync(process.execPath, [bin, 'task', 'set-dor', '--task', 'SRV-1', '--field', 'test_plan', '--value', 'x'], { cwd: sb.project, env: sb.env, encoding: 'utf8' });
  spawnSync(process.execPath, [bin, 'task', 'set-dor', '--task', 'SRV-1', '--field', 'dependencies', '--value', 'x'], { cwd: sb.project, env: sb.env, encoding: 'utf8' });
  spawnSync(process.execPath, [bin, 'task', 'set-dor', '--task', 'SRV-1', '--field', 'constraints', '--value', 'x'], { cwd: sb.project, env: sb.env, encoding: 'utf8' });
  const taskGet = await fetchJson(srv.url + '/tasks/SRV-1', srv.token);
  assert.equal(taskGet.status, 200);
  assert.equal(taskGet.json.id, 'SRV-1');
});

test('serve binds loopback by default', async (t) => {
  const sb = sandbox();
  t.after(() => sb.cleanup());
  initSandbox(sb);
  const srv = await startServer(sb);
  t.after(() => stopServer(srv));
  assert.match(srv.url, /127\.0\.0\.1/);
});