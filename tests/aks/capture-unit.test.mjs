import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  agentLogInventory,
  agentLogsCheck,
  captureMissingLogs,
  captureText,
} from '../../src/aks/modules/history/capture.mjs';
import { paths } from '../../src/aks/paths.mjs';

const createdRoots = [];

function tmpRoot(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdRoots.push(root);
  return root;
}

after(() => {
  for (const root of createdRoots) fs.rmSync(root, { recursive: true, force: true });
});

function sandbox() {
  const root = tmpRoot('aks-capture-unit-');
  const home = path.join(root, 'home');
  const aksHome = path.join(root, 'aks');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(aksHome, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'capture-unit-demo' }));
  return { root, home, aksHome, cwd, p: paths({ home: aksHome }) };
}

// An agent "has own logs" when AKS can ingest the agent's own session storage.
function seedOwnLogs(home) {
  fs.mkdirSync(path.join(home, '.config', 'opencode'), { recursive: true });
  fs.mkdirSync(path.join(home, '.local', 'share', 'opencode'), { recursive: true });
  fs.writeFileSync(path.join(home, '.local', 'share', 'opencode', 'opencode.db'), '');
  fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex', 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(home, '.pi', 'agent', 'sessions'), { recursive: true });
}

// Minimal BB chat export fixture (same shape as .bb/chats in a BB workspace).
function seedBbChats(chatsRoot, { threadId = 'thr_fixture01', title = 'Fixture thread', workspace = null, sessionId = 'sess-fixture01' } = {}) {
  const threadDir = path.join(chatsRoot, threadId);
  const sessionDir = path.join(threadDir, 'history', sessionId);
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.writeFileSync(path.join(threadDir, 'thread.json'), JSON.stringify({
    id: threadId,
    title,
    projectId: 'proj_fixture',
    workspace,
    exportedAt: '2026-12-25T00:00:00.000Z',
    canonicalStorage: 'BB database',
  }));
  fs.writeFileSync(path.join(threadDir, 'history', 'index.json'), JSON.stringify({
    snapshot: sessionId,
    pages: 1,
    order: 'newest-first',
    exportedAt: '2026-12-25T00:00:00.000Z',
  }));
  const rows = [
    { id: `${threadId}:u1`, threadId, kind: 'conversation', role: 'user', text: 'Hello BB capture', createdAt: 1798191406523, startedAt: 1798191406523 },
    { id: `${threadId}:a1`, threadId, kind: 'conversation', role: 'assistant', text: 'Hello from assistant', createdAt: 1798191407523 },
    { id: `${threadId}:w1`, threadId, kind: 'work', workKind: 'command', command: 'git log --oneline', output: 'abc123 fixture commit', createdAt: 1798191408523 },
    { id: `${threadId}:u2`, threadId, kind: 'conversation', role: 'user', text: '   ', createdAt: 1798191409523 },
  ];
  fs.writeFileSync(path.join(sessionDir, 'page-00000.json'), JSON.stringify({ maxSeq: rows.length, rows }));
}

function rowFor(inventory, agent) {
  const row = inventory.find((item) => item.agent === agent);
  assert.ok(row, `inventory must include ${agent}`);
  return row;
}

test('agentLogInventory marks agents whose own session storage exists', () => {
  const { home } = sandbox();
  seedOwnLogs(home);
  const inventory = agentLogInventory({ home });
  assert.equal(inventory.length, 6, 'inventory covers the six requirement agents (Z1)');
  assert.equal(rowFor(inventory, 'opencode').ownLogs, true);
  assert.equal(rowFor(inventory, 'opencode').ownLogsPath, path.join(home, '.local/share/opencode/opencode.db'));
  assert.equal(rowFor(inventory, 'claude').ownLogs, true);
  assert.equal(rowFor(inventory, 'claude').ownLogsPath, path.join(home, '.claude/projects'));
  assert.equal(rowFor(inventory, 'codex').ownLogs, true);
  assert.equal(rowFor(inventory, 'codex').ownLogsPath, path.join(home, '.codex/sessions'));
  assert.equal(rowFor(inventory, 'pi').ownLogs, true);
  assert.equal(rowFor(inventory, 'pi').ownLogsPath, path.join(home, '.pi/agent/sessions'));
  // Hermes writes no session logs at all; BB history reaches AKS only via the plugin.
  assert.equal(rowFor(inventory, 'hermes').ownLogs, false);
  assert.equal(rowFor(inventory, 'hermes').capturePath, null);
  assert.equal(rowFor(inventory, 'bb').ownLogs, false);
  // Nothing is installed in a bare home.
  assert.equal(rowFor(inventory, 'hermes').installed, false);
  assert.equal(rowFor(inventory, 'bb').installed, false);
});

test('agentLogInventory detects installed agents without own logs', () => {
  const { home, cwd } = sandbox();
  fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
  const chats = path.join(home, '.bb', 'chats');
  seedBbChats(chats);
  const inventory = agentLogInventory({ home, cwd });
  const hermes = rowFor(inventory, 'hermes');
  assert.equal(hermes.installed, true);
  assert.equal(hermes.ownLogs, false);
  assert.equal(hermes.capturePath, null, 'hermes has no capture source');
  const bb = rowFor(inventory, 'bb');
  assert.equal(bb.installed, true);
  assert.equal(bb.ownLogs, false);
  assert.equal(bb.capturePath, chats);
  // A workspace-local BB export counts as a capture source too.
  const other = sandbox();
  seedBbChats(path.join(other.cwd, '.bb', 'chats'));
  const bb2 = rowFor(agentLogInventory({ home: other.home, cwd: other.cwd }), 'bb');
  assert.equal(bb2.capturePath, path.join(other.cwd, '.bb', 'chats'));
});

test('capture creates a separate DB only for agents without own logs', () => {
  const { home, aksHome, cwd, p } = sandbox();
  seedOwnLogs(home); // other agents keep their own logs; capture must not duplicate them
  const chats = path.join(home, '.bb', 'chats');
  seedBbChats(chats);
  fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
  const result = captureMissingLogs({ p, home, cwd });
  assert.equal(result.captured, true);
  assert.equal(result.reason, null);
  assert.equal(result.db, p.captureDb);
  assert.ok(fs.existsSync(p.captureDb), 'separate capture DB is created only when needed');
  assert.equal(result.sessions, 1);
  assert.equal(result.turns, 2);
  assert.equal(fs.existsSync(p.historyDb), false, 'main history DB is not touched');
  const db = new DatabaseSync(p.captureDb, { readOnly: true });
  try {
    const sessions = db.prepare('SELECT id, agent, title FROM sessions').all();
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].id, 'bb:thr_fixture01:sess-fixture01');
    assert.equal(sessions[0].agent, 'bb');
    assert.equal(sessions[0].title, 'Fixture thread');
    const agents = db.prepare('SELECT DISTINCT agent FROM sessions').all().map((item) => item.agent);
    assert.deepEqual(agents, ['bb'], 'agents with own logs are not duplicated into the capture DB');
    const turns = db.prepare('SELECT role, text FROM turns ORDER BY ts').all();
    assert.equal(turns.length, 2);
    assert.deepEqual(turns.map((item) => item.role), ['user', 'assistant']);
    assert.equal(turns[0].text, 'Hello BB capture');
    assert.equal(turns[1].text, 'Hello from assistant');
    assert.equal(turns.some((item) => item.text.includes('fixture commit')), false, 'work rows are not captured');
    const last = db.prepare("SELECT v FROM meta WHERE k = 'capture.bb.last'").get();
    assert.ok(last && Number(last.v) > 0, 'capture success time is recorded in the capture DB meta');
  } finally {
    db.close();
  }
  const bbResult = result.results.find((item) => item.agent === 'bb');
  assert.equal(bbResult.captured, true);
  assert.equal(bbResult.source, chats);
  const hermesResult = result.results.find((item) => item.agent === 'hermes');
  assert.equal(hermesResult.captured, false);
  assert.equal(hermesResult.reason, 'no-source');
});

test('capture is idempotent across reruns', () => {
  const { home, cwd, p } = sandbox();
  seedBbChats(path.join(home, '.bb', 'chats'));
  const first = captureMissingLogs({ p, home, cwd });
  assert.equal(first.captured, true);
  const second = captureMissingLogs({ p, home, cwd });
  assert.equal(second.captured, true);
  const db = new DatabaseSync(p.captureDb, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM turns').get().count, 2, 'rerun does not duplicate turns');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 1);
  } finally {
    db.close();
  }
});

test('capture dry-run plans without creating the DB', () => {
  const { home, cwd, p } = sandbox();
  seedBbChats(path.join(home, '.bb', 'chats'));
  const result = captureMissingLogs({ p, home, cwd, dryRun: true });
  assert.equal(result.captured, false);
  assert.equal(result.dryRun, true);
  assert.equal(result.db, null);
  assert.equal(fs.existsSync(p.captureDb), false);
  const bbResult = result.results.find((item) => item.agent === 'bb');
  assert.equal(bbResult.sessions, 1);
  assert.equal(bbResult.turns, 2);
});

test('capture documents the conclusion without a DB when no agent lacks logs', () => {
  const { home, cwd, p } = sandbox();
  seedOwnLogs(home);
  const inventory = agentLogInventory({ home }).map((row) => ({ ...row, ownLogs: true, installed: true }));
  const result = captureMissingLogs({ p, home, cwd, inventory });
  assert.equal(result.captured, false);
  assert.equal(result.reason, 'no-agents-without-logs');
  assert.equal(result.db, null);
  assert.equal(fs.existsSync(p.captureDb), false, 'no extra DB without proven need');
  assert.ok(captureText(result).length > 0);
});

test('capture documents agents without logs when no source exists', () => {
  const { home, cwd, p } = sandbox();
  fs.mkdirSync(path.join(home, '.hermes'), { recursive: true }); // installed, no logs, no source
  const result = captureMissingLogs({ p, home, cwd });
  assert.equal(result.captured, false);
  assert.equal(result.reason, 'no-sources');
  assert.equal(result.db, null);
  assert.equal(fs.existsSync(p.captureDb), false);
  const hermesResult = result.results.find((item) => item.agent === 'hermes');
  assert.equal(hermesResult.reason, 'no-source');
});

test('agentLogsCheck warns until agents without logs are captured', () => {
  const { home, aksHome, cwd, p } = sandbox();
  fs.mkdirSync(path.join(home, '.hermes'), { recursive: true });
  seedBbChats(path.join(home, '.bb', 'chats'));
  const before = agentLogsCheck(p, { home, cwd });
  assert.equal(before.name, 'agent-logs');
  assert.equal(before.status, 'warn', 'uncaptured BB chats are actionable');
  assert.match(before.detail, /bb/);
  assert.match(before.detail, /aks capture/);
  assert.match(before.detail, /hermes/, 'hermes gap stays documented');
  captureMissingLogs({ p, home, cwd });
  const after = agentLogsCheck(p, { home, cwd });
  assert.equal(after.status, 'ok');
  assert.match(after.detail, /capture\.db/);
});

test('agentLogsCheck is ok when no installed agent lacks logs', () => {
  const { home, cwd, p } = sandbox();
  seedOwnLogs(home);
  const check = agentLogsCheck(p, { home, cwd });
  assert.equal(check.status, 'ok');
  assert.match(check.detail, /opencode/);
});

test('captureText renders the inventory and the capture conclusion', () => {
  const { home, cwd, p } = sandbox();
  seedBbChats(path.join(home, '.bb', 'chats'));
  const text = captureText(captureMissingLogs({ p, home, cwd }));
  assert.match(text, /opencode/);
  assert.match(text, /hermes/);
  assert.match(text, /bb/);
  assert.match(text, /capture\.db/);
});
