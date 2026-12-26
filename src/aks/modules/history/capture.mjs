import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { metaGet, metaSet, openCapture } from '../../db.mjs';
import { agentDefinitions } from '../agent-adapters/index.mjs';
import { now, sha1 } from '../../util.mjs';

// AKS-62: inventory of the З1 agents by presence of their own session logs.
// Agents whose own storage AKS can ingest (opencode, claude, codex, pi) are
// left untouched — their logs must not be duplicated. Agents without own logs
// (hermes, bb) get their history collected by AKS itself into a separate
// capture database, and only when a readable source proves the need; if no
// such agent exists the conclusion is documented without creating a DB.

const OWN_LOG_SOURCES = {
  opencode: (home) => [path.join(home, '.local/share/opencode/opencode.db')],
  claude: (home) => [path.join(home, '.claude/projects')],
  codex: (home) => [path.join(home, '.codex/sessions'), path.join(home, '.codex/archived_sessions')],
  pi: (home) => [path.join(home, '.pi/agent/sessions')],
  // Hermes writes no session logs at all; there is no readable source.
  hermes: () => [],
  // BB keeps threads in its own database; AKS only sees exported chat
  // directories (.bb/chats) pushed into a home or workspace.
  bb: () => [],
};

function bbChatsRoot({ home, cwd }) {
  const roots = [path.join(home, '.bb', 'chats')];
  if (cwd) roots.push(path.join(cwd, '.bb', 'chats'));
  return roots.find((root) => fs.existsSync(root)) ?? null;
}

export function agentLogInventory({ home = os.homedir(), cwd = process.cwd() } = {}) {
  return Object.values(agentDefinitions(home)).map((def) => {
    const candidates = (OWN_LOG_SOURCES[def.name] ?? (() => []))(home);
    const ownLogsPath = candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
    return {
      agent: def.name,
      label: def.label,
      installed: def.detect.some((dir) => fs.existsSync(dir)),
      ownLogs: Boolean(ownLogsPath),
      ownLogsPath,
      capturePath: def.name === 'bb' ? bbChatsRoot({ home, cwd }) : null,
    };
  });
}

function agentsWithoutOwnLogs(inventory) {
  return inventory.filter((row) => !row.ownLogs && (row.installed || row.capturePath));
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function pageRows(file) {
  const data = readJsonSafe(file);
  return Array.isArray(data?.rows) ? data.rows : [];
}

// Scans one BB chat export directory (thread.json + history/<snapshot>/page-*.json)
// and returns the conversation turns worth capturing. Work/system rows and
// empty messages are skipped: they duplicate agent-side logs or add no dialog.
function scanBbThread(threadDir) {
  const threadFile = path.join(threadDir, 'thread.json');
  const thread = readJsonSafe(threadFile) ?? {};
  const historyDir = path.join(threadDir, 'history');
  if (!fs.existsSync(historyDir)) return [];
  const threadId = typeof thread.id === 'string' && thread.id ? thread.id : path.basename(threadDir);
  const sessions = [];
  for (const entry of fs.readdirSync(historyDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const snapshotDir = path.join(historyDir, entry.name);
    const turns = [];
    for (const name of fs.readdirSync(snapshotDir).filter((file) => file.endsWith('.json')).sort()) {
      for (const row of pageRows(path.join(snapshotDir, name))) {
        if (row?.kind !== 'conversation') continue;
        const role = row.role === 'user' || row.role === 'assistant' ? row.role : null;
        const text = typeof row.text === 'string' ? row.text.trim() : '';
        if (!role || !text) continue;
        turns.push({ role, text, ts: Number(row.createdAt ?? row.startedAt) || 0 });
      }
    }
    if (!turns.length) continue;
    sessions.push({
      id: `bb:${threadId}:${entry.name}`,
      agent: 'bb',
      projectId: typeof thread.projectId === 'string' ? thread.projectId : null,
      externalId: threadId,
      cwd: typeof thread.workspace === 'string' ? thread.workspace : null,
      title: typeof thread.title === 'string' ? thread.title : null,
      sourcePath: threadFile,
      turns,
    });
  }
  return sessions;
}

function scanBbChats(chatsRoot) {
  const sessions = [];
  for (const entry of fs.readdirSync(chatsRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const threadDir = path.join(chatsRoot, entry.name);
    if (!fs.existsSync(path.join(threadDir, 'thread.json'))) continue;
    sessions.push(...scanBbThread(threadDir));
  }
  return sessions;
}

function captureState(p) {
  if (!fs.existsSync(p.captureDb)) return null;
  let db;
  try {
    db = openCapture({ readOnly: true, p });
  } catch {
    return null;
  }
  try {
    const state = new Map();
    for (const row of db.prepare('SELECT agent, COUNT(*) AS sessions FROM sessions GROUP BY agent').all()) {
      state.set(row.agent, {
        sessions: Number(row.sessions) || 0,
        last: Number(metaGet(db, `capture.${row.agent}.last`, 0)) || 0,
      });
    }
    return state;
  } finally {
    db.close();
  }
}

export function agentLogsCheck(p, { home = os.homedir(), cwd = process.cwd() } = {}) {
  const inventory = agentLogInventory({ home, cwd });
  const gaps = agentsWithoutOwnLogs(inventory);
  if (!gaps.length) {
    const withLogs = inventory.filter((row) => row.ownLogs).map((row) => row.agent);
    return {
      name: 'agent-logs',
      status: 'ok',
      detail: withLogs.length ? `own logs kept by: ${withLogs.join(', ')}` : 'no installed agent lacks its own logs',
    };
  }
  const state = captureState(p);
  const uncaptured = [];
  const captured = [];
  const documented = [];
  for (const row of gaps) {
    if (!row.capturePath) {
      documented.push(`${row.agent}: no own logs and no readable source (documented, nothing to collect)`);
      continue;
    }
    const info = state?.get(row.agent);
    if (info && info.sessions > 0) captured.push(`${row.agent}: captured in capture.db (${info.sessions} session(s))`);
    else uncaptured.push(`${row.agent}: no own logs, source ${row.capturePath} not captured — run \`aks capture\``);
  }
  if (uncaptured.length) {
    return { name: 'agent-logs', status: 'warn', detail: [...uncaptured, ...captured, ...documented].join('; ') };
  }
  return { name: 'agent-logs', status: 'ok', detail: [...captured, ...documented].join('; ') };
}

export function captureMissingLogs({ p, home = os.homedir(), cwd = process.cwd(), dryRun = false, inventory: given = null } = {}) {
  const inventory = given ?? agentLogInventory({ home, cwd });
  const gaps = agentsWithoutOwnLogs(inventory);
  const capturable = gaps.filter((row) => row.capturePath);
  const results = inventory.map((row) => {
    if (row.ownLogs) return { agent: row.agent, captured: false, reason: 'own-logs', source: null, sessions: 0, turns: 0 };
    if (!row.installed && !row.capturePath) return { agent: row.agent, captured: false, reason: 'not-installed', source: null, sessions: 0, turns: 0 };
    if (!row.capturePath) return { agent: row.agent, captured: false, reason: 'no-source', source: null, sessions: 0, turns: 0 };
    return { agent: row.agent, captured: false, reason: null, source: row.capturePath, sessions: 0, turns: 0 };
  });
  const base = { dryRun, db: null, plannedDb: p.captureDb, sessions: 0, turns: 0, inventory, results };
  if (!gaps.length) return { ...base, captured: false, reason: 'no-agents-without-logs' };
  if (!capturable.length) return { ...base, captured: false, reason: 'no-sources' };
  const resultFor = (agent) => results.find((item) => item.agent === agent);
  if (dryRun) {
    let sessions = 0;
    let turns = 0;
    for (const row of capturable) {
      const planned = row.agent === 'bb' ? scanBbChats(row.capturePath) : [];
      const item = resultFor(row.agent);
      item.sessions = planned.length;
      item.turns = planned.reduce((sum, session) => sum + session.turns.length, 0);
      sessions += item.sessions;
      turns += item.turns;
    }
    return { ...base, captured: false, reason: null, sessions, turns };
  }
  const db = openCapture({ p });
  const errors = [];
  try {
    for (const row of capturable) {
      const item = resultFor(row.agent);
      try {
        if (row.agent !== 'bb') {
          item.reason = 'unsupported-source';
          continue;
        }
        const upsertSession = db.prepare(`INSERT INTO sessions(id, agent, project_id, external_id, cwd, title, source_path, created_at)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET title = excluded.title, source_path = excluded.source_path`);
        const insertTurn = db.prepare(`INSERT OR IGNORE INTO turns(session_id, agent, role, text, ts, source_path, hash)
          VALUES(?, ?, ?, ?, ?, ?, ?)`);
        for (const session of scanBbChats(row.capturePath)) {
          upsertSession.run(session.id, session.agent, session.projectId, session.externalId, session.cwd, session.title, session.sourcePath, now());
          item.sessions += 1;
          for (const turn of session.turns) {
            const hash = sha1(`${session.id}|${turn.role}|${turn.ts}|${turn.text}`);
            insertTurn.run(session.id, session.agent, turn.role, turn.text, turn.ts, session.sourcePath, hash);
            item.turns += 1;
          }
        }
        item.captured = true;
        metaSet(db, `capture.${row.agent}.last`, now());
      } catch (error) {
        item.reason = 'error';
        item.error = String(error?.message ?? error);
        errors.push(`${row.agent}: ${item.error}`);
      }
    }
    const captured = results.some((item) => item.captured);
    return {
      ...base,
      db: p.captureDb,
      captured,
      reason: captured ? null : (errors.length ? 'errors' : 'no-data'),
      sessions: results.reduce((sum, item) => sum + item.sessions, 0),
      turns: results.reduce((sum, item) => sum + item.turns, 0),
    };
  } finally {
    db.close();
  }
}

export function captureText(result) {
  const lines = ['Agent logs inventory:'];
  for (const row of result.inventory ?? []) {
    if (row.ownLogs) lines.push(`  ${row.agent}: own logs (${row.ownLogsPath})`);
    else if (!row.installed && !row.capturePath) lines.push(`  ${row.agent}: not installed`);
    else if (!row.capturePath) lines.push(`  ${row.agent}: no own logs, no readable source — documented`);
    else lines.push(`  ${row.agent}: no own logs; source ${row.capturePath}`);
  }
  if (result.captured) {
    lines.push(`agent logs collected: ${result.sessions} session(s), ${result.turns} turn(s) into ${result.db}`);
    for (const item of (result.results ?? []).filter((entry) => entry.error)) lines.push(`  ${item.agent}: ${item.error}`);
  } else if (result.dryRun) {
    lines.push(`dry-run: agent logs would be collected into ${result.plannedDb}`);
  } else if (result.reason === 'no-agents-without-logs') {
    lines.push('Conclusion: every installed agent keeps its own logs; no agent logs collection needed and no extra DB created.');
  } else if (result.reason === 'no-sources') {
    lines.push('Conclusion: agents without own logs have no readable source; documented, no extra DB created.');
  } else {
    lines.push(`Conclusion: agent logs not collected (${result.reason ?? 'unknown'}).`);
  }
  return lines.join('\n');
}
