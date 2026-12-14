import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { metaGet, metaSet, transaction } from './db.mjs';
import { detectDomains, findProjectByPath, registerProject } from './project.mjs';
import {
  approxTokens,
  compactText,
  formatDate,
  hashText,
  normalizeText,
  now,
  redact,
  slugify,
  toFtsQuery,
  truncate,
} from './util.mjs';

function openReadOnly(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    return new DatabaseSync(file, { readOnly: true });
  } catch {
    try {
      return new DatabaseSync(file);
    } catch {
      return null;
    }
  }
}

function upsertSession(historyDb, session) {
  historyDb.prepare(`
    INSERT INTO sessions(id, agent, project_id, external_id, cwd, title, model, started_at, ended_at,
      tokens_input, tokens_output, summary, source_path, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      project_id = excluded.project_id,
      cwd = excluded.cwd,
      title = COALESCE(excluded.title, sessions.title),
      model = COALESCE(excluded.model, sessions.model),
      ended_at = COALESCE(excluded.ended_at, sessions.ended_at),
      tokens_input = MAX(excluded.tokens_input, sessions.tokens_input),
      tokens_output = MAX(excluded.tokens_output, sessions.tokens_output),
      summary = COALESCE(excluded.summary, sessions.summary)
  `).run(
    session.id,
    session.agent,
    session.projectId ?? null,
    session.externalId ?? null,
    session.cwd ?? null,
    session.title ?? null,
    session.model ?? null,
    session.startedAt ?? null,
    session.endedAt ?? null,
    session.tokensInput ?? 0,
    session.tokensOutput ?? 0,
    session.summary ?? null,
    session.sourcePath ?? null,
    session.createdAt ?? now(),
  );
}

function insertTurn(historyDb, turn) {
  const text = truncate(redact(normalizeText(turn.text)), 12000);
  if (!text) return false;
  const hash = hashText(`${turn.agent}|${turn.sessionId}|${turn.role}|${turn.ts ?? 0}|${text}`);
  const result = historyDb.prepare(`
    INSERT OR IGNORE INTO turns(session_id, agent, project_id, role, text, ts, source_path, hash)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(turn.sessionId, turn.agent, turn.projectId ?? null, turn.role, text, turn.ts ?? now(), turn.sourcePath ?? null, hash);
  return result.changes > 0;
}

function memoryProjectFor(memoryDb, projectPath, projectName) {
  if (!memoryDb) return null;
  if (projectPath) {
    const found = findProjectByPath(memoryDb, projectPath);
    if (found) return found;
    if (!fs.existsSync(projectPath)) {
      const id = `p_${hashText(projectPath).slice(0, 10)}`;
      return registerProject(memoryDb, { id, path: projectPath, name: projectName || path.basename(projectPath), domains: [] });
    }
    return registerProject(memoryDb, {
      path: projectPath,
      name: projectName || path.basename(projectPath),
      domains: detectDomains(projectPath),
    });
  }
  if (projectName) {
    const id = `legacy_${slugify(projectName)}`;
    const existing = memoryDb.prepare('SELECT * FROM projects WHERE id = ?').get(id);
    if (existing) return existing;
    return registerProject(memoryDb, { id, path: null, name: projectName, domains: [] });
  }
  return null;
}

function opencodePath(explicit) {
  return explicit || process.env.OPENCODE_DB || path.join(os.homedir(), '.local/share/opencode/opencode.db');
}

export function ingestOpencode(historyDb, memoryDb, { file, session, since = 0, dryRun = false } = {}) {
  const sourcePath = opencodePath(file);
  const source = openReadOnly(sourcePath);
  if (!source) return { source: sourcePath, skipped: true, sessions: 0, turns: 0, reason: 'not found' };

  const projects = new Map();
  try {
    for (const row of source.prepare('SELECT id, worktree, name FROM project').all()) projects.set(row.id, row);
  } catch { /* older schema */ }

  const sessionRows = session
    ? source.prepare('SELECT * FROM session_v2 WHERE id = ?').all(session)
    : source.prepare('SELECT * FROM session_v2 ORDER BY time_created').all();

  let sessions = 0;
  let turns = 0;
  const work = () => {
    for (const row of sessionRows) {
      const projectInfo = projects.get(row.project_id) ?? null;
      const project = memoryProjectFor(memoryDb, row.directory || projectInfo?.worktree, projectInfo?.name);
      const projectId = project?.id ?? null;
      upsertSession(historyDb, {
        id: row.id,
        agent: 'opencode',
        projectId,
        externalId: row.id,
        cwd: row.directory,
        title: row.title,
        model: row.model,
        startedAt: row.time_created,
        endedAt: row.time_updated,
        tokensInput: row.tokens_input,
        tokensOutput: row.tokens_output,
        sourcePath,
        createdAt: now(),
      });
      sessions += 1;

      const messages = source.prepare('SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? ORDER BY seq').all(row.id);
      for (const message of messages) {
        let data = {};
        try { data = JSON.parse(message.data || '{}'); } catch { data = {}; }
        if (message.type === 'user') {
          const text = data.text ?? data.metadata?.displayText ?? '';
          if (insertTurn(historyDb, { sessionId: row.id, agent: 'opencode', projectId, role: 'user', text, ts: message.time_created, sourcePath })) turns += 1;
          continue;
        }
        if (message.type !== 'assistant') continue;
        let parts = [];
        try {
          parts = source.prepare('SELECT type, ordinal, data FROM session_part WHERE message_id = ? ORDER BY ordinal').all(message.id);
        } catch { parts = []; }
        const textParts = [];
        for (const part of parts) {
          let payload = {};
          try { payload = JSON.parse(part.data || '{}'); } catch { payload = {}; }
          if (part.type === 'text' && payload.text) {
            textParts.push(payload.text);
          } else if (part.type === 'tool') {
            const input = payload.state?.input ?? payload.input ?? {};
            const rendered = truncate(redact(JSON.stringify(input)), 2000);
            const text = `tool ${payload.name ?? 'unknown'}: ${rendered}`;
            if (insertTurn(historyDb, { sessionId: row.id, agent: 'opencode', projectId, role: 'tool', text, ts: message.time_created, sourcePath })) turns += 1;
          }
        }
        if (textParts.length) {
          if (insertTurn(historyDb, { sessionId: row.id, agent: 'opencode', projectId, role: 'assistant', text: textParts.join('\n\n'), ts: message.time_created, sourcePath })) turns += 1;
        }
      }
    }
  };

  if (dryRun) {
    // Only count what would be processed; do not write.
    for (const row of sessionRows) {
      sessions += 1;
      try {
        turns += source.prepare('SELECT COUNT(*) AS count FROM session_message WHERE session_id = ?').get(row.id).count;
      } catch { /* ignore */ }
    }
  } else {
    transaction(historyDb, work);
    if (!session) metaSet(historyDb, 'ingest.opencode.last', String(now()));
  }
  source.close();
  return { source: sourcePath, sessions, turns, dryRun };
}

export function ingestClaudeMem(historyDb, memoryDb, { file, limit = 0, dryRun = false } = {}) {
  const sourcePath = file || path.join(os.homedir(), '.claude-mem/claude-mem.db');
  const source = openReadOnly(sourcePath);
  if (!source) return { source: sourcePath, skipped: true, observations: 0, summaries: 0, reason: 'not found' };

  const observationRows = limit > 0
    ? source.prepare('SELECT * FROM observations ORDER BY id DESC LIMIT ?').all(limit)
    : source.prepare('SELECT * FROM observations ORDER BY id').all();
  const summaryRows = limit > 0
    ? source.prepare('SELECT * FROM session_summaries ORDER BY id DESC LIMIT ?').all(limit)
    : source.prepare('SELECT * FROM session_summaries ORDER BY id').all();

  let observations = 0;
  let summaries = 0;
  const work = () => {
    for (const row of observationRows) {
      const project = memoryProjectFor(memoryDb, null, row.project);
      const sessionId = `cm:${slugify(row.project || 'unknown')}`;
      upsertSession(historyDb, {
        id: sessionId,
        agent: 'claude-mem',
        projectId: project?.id ?? null,
        externalId: sessionId,
        cwd: null,
        title: `claude-mem: ${row.project}`,
        sourcePath,
        createdAt: now(),
      });
      const text = [
        row.title,
        row.subtitle,
        row.facts,
        row.narrative,
        row.text,
      ].filter(Boolean).join('\n');
      if (insertTurn(historyDb, {
        sessionId,
        agent: 'claude-mem',
        projectId: project?.id ?? null,
        role: 'observation',
        text,
        ts: row.created_at_epoch ?? now(),
        sourcePath: `${sourcePath}#observation:${row.id}`,
      })) observations += 1;
    }
    for (const row of summaryRows) {
      const project = memoryProjectFor(memoryDb, null, row.project);
      const sessionId = `cm:${slugify(row.project || 'unknown')}`;
      upsertSession(historyDb, {
        id: sessionId,
        agent: 'claude-mem',
        projectId: project?.id ?? null,
        externalId: sessionId,
        cwd: null,
        title: `claude-mem: ${row.project}`,
        sourcePath,
        createdAt: now(),
      });
      const text = [
        row.request ? `Request: ${row.request}` : null,
        row.investigated ? `Investigated: ${row.investigated}` : null,
        row.learned ? `Learned: ${row.learned}` : null,
        row.completed ? `Completed: ${row.completed}` : null,
        row.next_steps ? `Next: ${row.next_steps}` : null,
        row.notes ? `Notes: ${row.notes}` : null,
      ].filter(Boolean).join('\n');
      if (insertTurn(historyDb, {
        sessionId,
        agent: 'claude-mem',
        projectId: project?.id ?? null,
        role: 'summary',
        text,
        ts: row.created_at_epoch ?? now(),
        sourcePath: `${sourcePath}#summary:${row.id}`,
      })) summaries += 1;
    }
  };

  if (!dryRun) transaction(historyDb, work);
  source.close();
  return { source: sourcePath, observations: dryRun ? observationRows.length : observations, summaries: dryRun ? summaryRows.length : summaries, dryRun };
}

function historyCard(row, { brief = false } = {}) {
  const head = `[${formatDate(row.ts)}] ${row.agent} ${row.role} ${row.project_id ?? '—'}`;
  if (brief) return `${head} — ${compactText(row.text, 160)}`;
  return `${head}\n  ${compactText(row.text, 360)}`;
}

export function historySearch(historyDb, input = {}) {
  const filters = [];
  const args = [];
  if (input.agent) { filters.push('t.agent = ?'); args.push(input.agent); }
  if (input.project) { filters.push('t.project_id = ?'); args.push(input.project); }
  if (input.role) { filters.push('t.role = ?'); args.push(input.role); }
  if (input.days) { filters.push('t.ts >= ?'); args.push(now() - Number(input.days) * 86400000); }
  const fts = toFtsQuery(input.query);
  const limit = Math.max(1, Math.min(50, Number(input.limit ?? 5)));
  let rows;
  if (fts) {
    rows = historyDb.prepare(`
      SELECT t.*, bm25(history_fts) AS rank
      FROM history_fts JOIN turns t ON t.id = history_fts.rowid
      WHERE history_fts MATCH ?
        ${filters.length ? `AND ${filters.join(' AND ')}` : ''}
      LIMIT 100
    `).all(fts, ...args);
  } else {
    rows = historyDb.prepare(`
      SELECT t.*, 0 AS rank FROM turns t
      ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
      ORDER BY t.ts DESC LIMIT 100
    `).all(...args);
  }
  rows.sort((a, b) => (Number(a.rank) - Number(b.rank)) || (b.ts - a.ts));
  const maxTokens = Number(input.maxTokens ?? 800);
  const items = [];
  let tokens = 0;
  for (const row of rows) {
    if (items.length >= limit) break;
    const rendered = historyCard(row, { brief: input.brief });
    const cost = approxTokens(rendered) + 1;
    if (items.length > 0 && tokens + cost > maxTokens) break;
    items.push(row);
    tokens += cost;
  }
  return {
    items,
    text: items.length ? items.map((row) => historyCard(row, { brief: input.brief })).join('\n') : 'Ничего не найдено.',
    tokens,
  };
}

export function showSession(historyDb, sessionId, { limit = 50 } = {}) {
  const session = historyDb.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!session) return null;
  const turns = historyDb.prepare('SELECT * FROM turns WHERE session_id = ? ORDER BY ts, id LIMIT ?').all(sessionId, limit);
  return { session, turns };
}

export function historyStats(historyDb) {
  const sessions = historyDb.prepare('SELECT COUNT(*) AS count FROM sessions').get().count;
  const turns = historyDb.prepare('SELECT COUNT(*) AS count FROM turns').get().count;
  const agents = historyDb.prepare('SELECT agent, COUNT(*) AS count FROM sessions GROUP BY agent ORDER BY count DESC').all();
  const last = historyDb.prepare('SELECT MAX(ts) AS last FROM turns').get().last;
  return { sessions, turns, agents, last };
}

export function historyCursor(historyDb) {
  return Number(metaGet(historyDb, 'ingest.opencode.last', '0')) || 0;
}
