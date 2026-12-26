import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../../bin/aks', import.meta.url));

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aks-capture-'));
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const project = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ name: 'capture-demo' }));
  const env = { ...process.env, HOME: home, AKS_HOME: aksHome, NODE_NO_WARNINGS: '1' };
  delete env.AKS_MCP_DISABLE;
  delete env.AKS_PROJECT_ID;
  delete env.OPENCODE_DB;
  const run = (args, { cwd = project, env: extraEnv } = {}) =>
    spawnSync(process.execPath, [bin, ...args], {
      cwd,
      env: { ...env, ...extraEnv },
      encoding: 'utf8',
    });
  const json = (args, options) => {
    const result = run([...args, '--json'], options);
    assert.equal(result.status, 0, `aks ${args.join(' ')} failed:\nstatus=${result.status}\nstdout=${result.stdout}\nstderr=${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  return {
    root, home, aksHome, project, env, run, json,
    init: (extra = []) => json(['init', '--yes', '--no-import', '--no-skills', '--no-timers', ...extra]),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function seedBbChats(chatsRoot, { threadId = 'thr_e2e00001', title = 'E2E thread', workspace = null, sessionId = 'sess-e2e0001' } = {}) {
  const threadDir = path.join(chatsRoot, threadId);
  const sessionDir = path.join(threadDir, 'history', sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(threadDir, 'thread.json'), JSON.stringify({
    id: threadId, title, projectId: 'proj_e2e', workspace, exportedAt: '2026-12-25T00:00:00.000Z', canonicalStorage: 'BB database',
  }));
  fs.writeFileSync(path.join(threadDir, 'history', 'index.json'), JSON.stringify({
    snapshot: sessionId, pages: 1, order: 'newest-first', exportedAt: '2026-12-25T00:00:00.000Z',
  }));
  const rows = [
    { id: `${threadId}:u1`, threadId, kind: 'conversation', role: 'user', text: 'Capture me please', createdAt: 1798191406523, startedAt: 1798191406523 },
    { id: `${threadId}:a1`, threadId, kind: 'conversation', role: 'assistant', text: 'Captured', createdAt: 1798191407523 },
  ];
  fs.writeFileSync(path.join(sessionDir, 'page-00000.json'), JSON.stringify({ maxSeq: rows.length, rows }));
}

function doctorCheck(report, name) {
  const found = report.checks.find((item) => item.name === name);
  assert.ok(found, `doctor must report ${name}`);
  return found;
}

test('aks capture collects BB chats into a separate DB and doctor reflects the inventory', (t) => {
  const box = sandbox();
  t.after(box.cleanup);
  box.init();
  fs.mkdirSync(path.join(box.home, '.hermes'), { recursive: true });
  seedBbChats(path.join(box.home, '.bb', 'chats'));

  // Doctor before capture: BB has no own logs and its chats are not captured yet.
  const before = box.json(['doctor']);
  const beforeCheck = doctorCheck(before, 'agent-logs');
  assert.equal(beforeCheck.status, 'warn');
  assert.match(beforeCheck.detail, /aks capture/);

  // Dry-run changes nothing.
  const dry = box.json(['capture', '--dry-run']);
  assert.equal(dry.captured, false);
  assert.equal(fs.existsSync(path.join(box.aksHome, 'data', 'capture.db')), false);

  const result = box.json(['capture']);
  assert.equal(result.captured, true);
  assert.equal(result.db, path.join(box.aksHome, 'data', 'capture.db'));
  assert.ok(fs.existsSync(result.db));
  assert.equal(result.sessions, 1);
  assert.equal(result.turns, 2);

  // Doctor after capture: the BB gap is resolved, hermes stays documented.
  const after = box.json(['doctor']);
  const afterCheck = doctorCheck(after, 'agent-logs');
  assert.equal(afterCheck.status, 'ok');
  assert.match(afterCheck.detail, /hermes/);

  // Plain text output works too.
  const text = box.run(['capture']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /agent logs/);
});

test('aks capture without agents lacking logs documents the conclusion and creates no DB', (t) => {
  const box = sandbox();
  t.after(box.cleanup);
  box.init();
  const result = box.json(['capture']);
  assert.equal(result.captured, false);
  assert.ok(['no-agents-without-logs', 'no-sources'].includes(result.reason), `unexpected reason: ${result.reason}`);
  assert.equal(fs.existsSync(path.join(box.aksHome, 'data', 'capture.db')), false, 'no extra DB without proven need');
});
