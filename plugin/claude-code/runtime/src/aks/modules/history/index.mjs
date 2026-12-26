import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { configuredPrivatePatterns, metaGet, metaSet, transaction } from '../../db.mjs';
import { detectDomains, findProjectByPath, normalizePath, registerProject } from '../projects/index.mjs';
import {
  approxTokens,
  compactText,
  formatDate,
  hashText,
  normalizeText,
  now,
  redact,
  sha1,
  slugify,
  toFtsQuery,
  truncate,
} from '../../util.mjs';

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

function ingestErrorSummary(error) {
  const first = Array.isArray(error) ? error[0] : error;
  if (!first) return 'import failed';
  if (typeof first === 'string') return first;
  const message = first.error ?? first.message ?? first.reason ?? JSON.stringify(first);
  const location = first.file ?? first.session ?? first.source;
  return location ? `${location}: ${message}` : String(message);
}

export function recordIngestSuccess(historyDb, agent, at = now()) {
  metaSet(historyDb, `ingest.${agent}.last`, String(at));
  historyDb.prepare('DELETE FROM meta WHERE k = ?').run(`ingest.${agent}.error`);
}

export function recordIngestFailure(historyDb, agent, error, { at = now(), privatePatterns } = {}) {
  let message;
  try {
    const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
    message = truncate(redact(ingestErrorSummary(error), patterns), 500);
  } catch {
    message = 'import failed';
  }
  try {
    metaSet(historyDb, `ingest.${agent}.error`, JSON.stringify({ at, message }));
  } catch {
    // Recording diagnostics must not hide the original import failure.
  }
}

function upsertSession(historyDb, session, privatePatterns = []) {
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
    session.title == null ? null : redact(session.title, privatePatterns),
    session.model ?? null,
    session.startedAt ?? null,
    session.endedAt ?? null,
    session.tokensInput ?? 0,
    session.tokensOutput ?? 0,
    session.summary == null ? null : redact(session.summary, privatePatterns),
    session.sourcePath ?? null,
    session.createdAt ?? now(),
  );
}

function normalizeTurnText(text, privatePatterns = []) {
  return truncate(redact(normalizeText(text), privatePatterns), 12000);
}

function turnHash(agent, sessionId, role, ts, text) {
  return hashText(`${agent}|${sessionId}|${role}|${ts ?? 0}|${text}`);
}

function insertTurn(historyDb, turn, privatePatterns = []) {
  const text = normalizeTurnText(turn.text, privatePatterns);
  if (!text) return false;
  const ts = turn.ts ?? now();
  const hash = turnHash(turn.agent, turn.sessionId, turn.role, ts, text);
  const result = historyDb.prepare(`
    INSERT OR IGNORE INTO turns(session_id, agent, project_id, role, text, ts, source_path, hash)
    VALUES(?,?,?,?,?,?,?,?)
  `).run(turn.sessionId, turn.agent, turn.projectId ?? null, turn.role, text, ts, turn.sourcePath ?? null, hash);
  return result.changes > 0;
}

function memoryProjectFor(memoryDb, projectPath, projectName) {
  if (!memoryDb) return null;
  if (projectPath) {
    const found = findProjectByPath(memoryDb, projectPath);
    if (found) return found;
    const normalized = normalizePath(projectPath);
    const existingByPath = memoryDb.prepare('SELECT * FROM projects WHERE path = ?').get(normalized);
    if (existingByPath) return existingByPath;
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

export function ingestOpencode(historyDb, memoryDb, { file, session, since = 0, dryRun = false, privatePatterns } = {}) {
  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const sourcePath = opencodePath(file);
  const source = openReadOnly(sourcePath);
  if (!source) return { source: sourcePath, skipped: true, sessions: 0, turns: 0, reason: 'not found' };

  try {
    const projects = new Map();
    try {
      for (const row of source.prepare('SELECT id, worktree, name FROM project').all()) projects.set(row.id, row);
    } catch { /* older schema */ }

    const sessionRows = session
      ? source.prepare('SELECT * FROM session_v2 WHERE id = ?').all(session)
      : source.prepare('SELECT * FROM session_v2 ORDER BY time_created').all();

    let sessions = 0;
    let turns = 0;
    const errors = [];
    const processSession = (row) => {
      let localTurns = 0;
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
      }, patterns);

      const messages = source.prepare('SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? ORDER BY seq').all(row.id);
      for (const message of messages) {
        let data = {};
        try { data = JSON.parse(message.data || '{}'); } catch { data = {}; }
        if (message.type === 'user') {
          const text = data.text ?? data.metadata?.displayText ?? '';
          if (insertTurn(historyDb, { sessionId: row.id, agent: 'opencode', projectId, role: 'user', text, ts: message.time_created, sourcePath }, patterns)) localTurns += 1;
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
            const rendered = truncate(redact(JSON.stringify(input), patterns), 2000);
            const text = `tool ${payload.name ?? 'unknown'}: ${rendered}`;
            if (insertTurn(historyDb, { sessionId: row.id, agent: 'opencode', projectId, role: 'tool', text, ts: message.time_created, sourcePath }, patterns)) localTurns += 1;
          }
        }
        if (textParts.length) {
          if (insertTurn(historyDb, { sessionId: row.id, agent: 'opencode', projectId, role: 'assistant', text: textParts.join('\n\n'), ts: message.time_created, sourcePath }, patterns)) localTurns += 1;
        }
      }
      return localTurns;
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
      for (const row of sessionRows) {
        try {
          const added = transaction(historyDb, () => processSession(row));
          sessions += 1;
          turns += added;
        } catch (error) {
          errors.push({ session: row.id, error: error.message });
        }
      }
      if (!session) {
        if (errors.length) recordIngestFailure(historyDb, 'opencode', errors, { privatePatterns: patterns });
        else recordIngestSuccess(historyDb, 'opencode');
      }
    }
    const result = { source: sourcePath, sessions, turns, dryRun };
    if (errors.length) result.errors = errors;
    return result;
  } catch (error) {
    if (!dryRun) recordIngestFailure(historyDb, 'opencode', error, { privatePatterns: patterns });
    throw error;
  } finally {
    source.close();
  }
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function parseClaudeTimestamp(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const text = String(value).trim();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const num = Number(text);
    if (Number.isFinite(num)) return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : null;
}

const SYNTHETIC_USER_PATTERNS = [
  /^<wake(?:\s|>)/i,
  /^\[Request interrupted\b/i,
  /^<local-command-/i,
  /^<system-reminder>/i,
  /^<relay\b/i,
];
const TOOL_RESULT_LINE = /^tool\s+(?:[^\s]+\s+)?result\s*:/i;

export function isSyntheticUserText(text) {
  const value = normalizeText(text);
  return Boolean(value) && SYNTHETIC_USER_PATTERNS.some((pattern) => pattern.test(value));
}

export function humanTurnText(text) {
  const value = normalizeText(text);
  if (!value || isSyntheticUserText(value)) return '';
  const lines = value.split('\n');
  const marker = lines.findIndex((line) => TOOL_RESULT_LINE.test(line.trim()));
  if (marker === 0) return '';
  if (marker > 0) return lines.slice(0, marker).join('\n').trim();
  return value;
}

function claudeContentSegments(content) {
  const segments = [];
  if (typeof content === 'string') {
    if (content) segments.push({ role: 'text', text: content });
    return segments;
  }
  if (!Array.isArray(content)) return segments;
  for (const block of content) {
    if (typeof block === 'string') {
      if (block) segments.push({ role: 'text', text: block });
      continue;
    }
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'tool_use') {
      segments.push({ role: 'tool', text: `tool ${block.name ?? 'unknown'}: ${JSON.stringify(block.input ?? {})}` });
    } else if (block.type === 'tool_result') {
      const value = typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '');
      segments.push({ role: 'tool', text: `tool ${block.tool_use_id ? `${block.tool_use_id} ` : ''}result: ${value}` });
    } else if (typeof block.text === 'string' && block.text) {
      segments.push({ role: 'text', text: block.text });
    }
  }
  return segments;
}

function extractClaudeContent(content) {
  return claudeContentSegments(content).map((segment) => segment.text).filter(Boolean).join('\n');
}

function claudeUserEntries(content, base) {
  const segments = claudeContentSegments(content);
  const entries = [];
  const human = segments
    .filter((segment) => segment.role === 'text')
    .map((segment) => segment.text)
    .filter((part) => !isSyntheticUserText(part))
    .join('\n');
  if (human && normalizeText(human)) entries.push({ ...base, role: 'user', text: human });
  const tool = segments
    .filter((segment) => segment.role === 'tool')
    .map((segment) => segment.text)
    .join('\n');
  if (tool && normalizeText(tool)) entries.push({ ...base, role: 'tool', text: tool });
  return entries;
}

const CLAUDE_METADATA_TYPES = new Set(['last-prompt', 'mode', 'permission-mode', 'attachment', 'cost-state']);

export function isClaudeMetadataRecord(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (CLAUDE_METADATA_TYPES.has(row.type)) return true;
  if (row.type !== 'system') return false;
  return row.isMeta === true || row.message?.isMeta === true;
}

function claudeTranscriptEntries(text) {
  const entries = [];
  let recognized = false;
  let format = null;
  let codexSessionId = null;
  let codexCwd = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    if (isClaudeMetadataRecord(row)) {
      recognized = true;
      format = format ?? 'claude';
      continue;
    }
    if (row.isMeta === true || row.message?.isMeta === true) {
      if (row.type === 'user' || row.type === 'assistant') {
        recognized = true;
        format = format ?? 'claude';
      }
      continue;
    }
    if (row.type === 'session_meta' && row.payload && typeof row.payload === 'object') {
      recognized = true;
      format = format ?? 'codex';
      codexSessionId = row.payload.session_id ?? row.payload.id ?? row.session_id ?? codexSessionId;
      codexCwd = row.payload.cwd ?? row.cwd ?? codexCwd;
      continue;
    }
    if (row.type === 'response_item' && row.payload && typeof row.payload === 'object') {
      recognized = true;
      format = format ?? 'codex';
      const payload = row.payload;
      let codexRole = null;
      let codexBody = '';
      if (payload.type === 'message' && (payload.role === 'user' || payload.role === 'assistant')) {
        const timestamp = parseClaudeTimestamp(row.timestamp ?? row.ts ?? row.time ?? row.created_at);
        if (payload.role === 'user') {
          entries.push(...claudeUserEntries(payload.content, { sessionId: codexSessionId, cwd: codexCwd, timestamp }));
          continue;
        }
        codexRole = 'assistant';
        codexBody = extractClaudeContent(payload.content);
      } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        codexRole = 'tool';
        const input = payload.arguments ?? payload.input ?? {};
        codexBody = `tool ${payload.name ?? 'unknown'}: ${typeof input === 'string' ? input : JSON.stringify(input)}`;
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        codexRole = 'tool';
        const output = payload.output ?? payload.content ?? '';
        codexBody = `tool result: ${typeof output === 'string' ? output : JSON.stringify(output)}`;
      } else {
        continue;
      }
      if (!codexBody || !normalizeText(codexBody)) continue;
      entries.push({
        sessionId: codexSessionId,
        cwd: codexCwd,
        timestamp: parseClaudeTimestamp(row.timestamp ?? row.ts ?? row.time ?? row.created_at),
        role: codexRole,
        text: codexBody,
      });
      continue;
    }
    const type = row.type ?? row.message?.role ?? null;
    const sessionId = row.sessionId ?? row.session_id ?? row.session?.id ?? null;
    const cwd = row.cwd ?? row.working_directory ?? row.message?.cwd ?? null;
    const timestamp = parseClaudeTimestamp(row.timestamp ?? row.ts ?? row.time ?? row.created_at);
    const content = row.message?.content ?? row.content ?? row.text;
    let role = null;
    let body = '';
    if (type === 'user') {
      recognized = true;
      format = format ?? 'claude';
      entries.push(...claudeUserEntries(content, { sessionId, cwd, timestamp }));
      continue;
    } else if (type === 'assistant') {
      recognized = true;
      format = format ?? 'claude';
      role = 'assistant';
      body = extractClaudeContent(content);
    } else if (type === 'tool_use') {
      recognized = true;
      format = format ?? 'claude';
      role = 'tool';
      const tool = row.tool ?? row.name ?? row.tool_name ?? 'unknown';
      const input = row.input ?? row.arguments ?? {};
      body = `tool ${tool}: ${JSON.stringify(input)}`;
    } else if (type === 'tool_result') {
      recognized = true;
      format = format ?? 'claude';
      role = 'tool';
      const tool = row.tool ?? row.name ?? row.tool_name ?? 'unknown';
      const output = row.output ?? row.content ?? row.result ?? '';
      body = `tool ${tool} result: ${typeof output === 'string' ? output : JSON.stringify(output)}`;
    } else {
      continue;
    }
    if (!body || !normalizeText(body)) continue;
    entries.push({
      sessionId,
      cwd,
      timestamp,
      role,
      text: body,
    });
  }
  return { entries, recognized, format };
}

function extractPiContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
      continue;
    }
    if (!block || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    } else if (block.type === 'toolCall' || block.type === 'tool_use') {
      const input = block.arguments ?? block.input ?? {};
      parts.push(`tool ${block.name ?? 'unknown'}: ${typeof input === 'string' ? input : JSON.stringify(input)}`);
    } else if (block.type === 'toolResult' || block.type === 'tool_result') {
      const output = block.content ?? block.result ?? block.output ?? '';
      parts.push(`tool result: ${typeof output === 'string' ? output : JSON.stringify(output)}`);
    }
  }
  return parts.filter(Boolean).join('\n');
}

function piTranscriptEntries(text) {
  const entries = [];
  let recognized = false;
  let sessionId = null;
  let cwd = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row;
    try {
      row = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    if (row.type === 'session') {
      recognized = true;
      sessionId = row.id ?? row.sessionId ?? sessionId;
      cwd = row.cwd ?? cwd;
      continue;
    }
    if (row.type !== 'message' || !row.message || typeof row.message !== 'object') continue;
    recognized = true;
    const message = row.message;
    const role = message.role === 'user'
      ? 'user'
      : (message.role === 'assistant'
        ? 'assistant'
        : (message.role === 'toolResult' || message.role === 'tool' ? 'tool' : null));
    if (!role) continue;
    if (message.role === 'tool' && message.toolName) {
      const body = `tool ${message.toolName}: ${extractPiContent(message.content)}`;
      if (!body || !normalizeText(body)) continue;
      entries.push({
        sessionId: message.sessionId ?? row.sessionId ?? sessionId,
        cwd: message.cwd ?? row.cwd ?? cwd,
        timestamp: parseClaudeTimestamp(row.timestamp ?? message.timestamp ?? row.ts),
        role,
        text: body,
      });
      continue;
    }
    const body = extractPiContent(message.content ?? message.text ?? message.result);
    if (!body || !normalizeText(body)) continue;
    entries.push({
      sessionId: message.sessionId ?? row.sessionId ?? sessionId,
      cwd: message.cwd ?? row.cwd ?? cwd,
      timestamp: parseClaudeTimestamp(row.timestamp ?? message.timestamp ?? row.ts),
      role,
      text: body,
    });
  }
  return { entries, recognized };
}

const SESSION_PREFIX = { 'claude-code': 'claude', codex: 'codex', pi: 'pi' };

function listTranscriptFiles(roots) {
  const files = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && entry.name.endsWith('.jsonl')) files.push(full);
    }
  };
  for (const root of roots) {
    if (!root) continue;
    let stat;
    try {
      stat = fs.statSync(root);
    } catch {
      continue;
    }
    if (stat.isDirectory()) visit(root);
    else if (stat.isFile() && root.endsWith('.jsonl')) files.push(root);
  }
  return [...new Set(files)].sort();
}

function transcriptRoots(agent, home = null) {
  const base = home || process.env.HOME || os.homedir();
  if (agent === 'claude-code') return [path.join(base, '.claude', 'projects')];
  if (agent === 'codex') return [path.join(base, '.codex', 'sessions'), path.join(base, '.codex', 'archived_sessions')];
  if (agent === 'pi') return [path.join(base, '.pi', 'agent', 'sessions')];
  return [];
}

function ingestTranscripts(historyDb, memoryDb, { agent, file, files, home = null, sessionId = null, cwd = null, dryRun = false, privatePatterns } = {}) {
  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const prefix = SESSION_PREFIX[agent] ?? agent;
  let inputs = [];
  let source = null;
  if (Array.isArray(files)) {
    inputs = files.filter(Boolean);
    source = inputs[0] ?? null;
  } else if (file) {
    source = file;
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return { source: file, skipped: true, sessions: 0, turns: 0, reason: 'not found' };
    }
    inputs = stat.isDirectory() ? listTranscriptFiles([file]) : [file];
  } else {
    const roots = transcriptRoots(agent, home);
    source = roots[0] ?? null;
    inputs = listTranscriptFiles(roots);
  }
  if (!inputs.length) {
    return { source, skipped: true, sessions: 0, turns: 0, reason: 'not found' };
  }
  if (!source) source = inputs[0];

  const errors = [];
  let sessions = 0;
  let turns = 0;
  const fallbackCwd = cwd && fs.existsSync(cwd) ? normalizePath(cwd) : (cwd ? path.resolve(cwd) : null);

  for (const input of inputs) {
    let raw;
    try {
      raw = fs.readFileSync(input, 'utf8');
    } catch (error) {
      errors.push({ file: input, error: error.message });
      continue;
    }
    let parsed;
    try {
      parsed = agent === 'pi' ? piTranscriptEntries(raw) : claudeTranscriptEntries(raw);
    } catch (error) {
      errors.push({ file: input, error: error.message });
      continue;
    }
    if (!parsed.recognized) {
      if (String(raw).trim()) errors.push({ file: input, error: `unsupported ${agent} transcript format` });
      continue;
    }
    const fallbackSession = sessionId || path.basename(input, path.extname(input));
    const groups = new Map();
    for (const entry of parsed.entries) {
      const externalId = String(entry.sessionId || fallbackSession || 'unknown');
      const dbSessionId = `${prefix}:${externalId}`;
      const entryCwd = entry.cwd ?? fallbackCwd;
      const normalizedCwd = entryCwd
        ? (fs.existsSync(entryCwd) ? normalizePath(entryCwd) : path.resolve(entryCwd))
        : null;
      let group = groups.get(dbSessionId);
      if (!group) {
        group = {
          dbSessionId,
          externalId,
          cwd: normalizedCwd,
          turns: [],
          startedAt: null,
          endedAt: null,
          fallbackTs: 0,
          title: null,
        };
        groups.set(dbSessionId, group);
      } else if (!group.cwd && normalizedCwd) {
        group.cwd = normalizedCwd;
      }
      const ts = entry.timestamp ?? group.fallbackTs ?? 0;
      group.fallbackTs = ts;
      if (group.startedAt == null || ts < group.startedAt) group.startedAt = ts;
      if (group.endedAt == null || ts > group.endedAt) group.endedAt = ts;
      if (entry.role === 'user' && !group.title) group.title = entry.text;
      group.turns.push({ role: entry.role, text: entry.text, ts });
    }

    if (dryRun) {
      sessions += groups.size;
      turns += [...groups.values()].reduce((sum, group) => sum + group.turns.length, 0);
      continue;
    }

    for (const group of groups.values()) {
      try {
        const addedTurns = transaction(historyDb, () => {
          const project = memoryDb && group.cwd ? findProjectByPath(memoryDb, group.cwd) : null;
          const projectId = project?.id ?? null;
          upsertSession(historyDb, {
            id: group.dbSessionId,
            agent,
            projectId,
            externalId: group.externalId,
            cwd: group.cwd,
            title: group.title ? truncate(redact(group.title, patterns), 80) : `${agent}: ${group.externalId}`,
            model: null,
            startedAt: group.startedAt,
            endedAt: group.endedAt,
            sourcePath: input,
            createdAt: now(),
          }, patterns);
          let localTurns = 0;
          for (const turn of group.turns) {
            if (insertTurn(historyDb, {
              sessionId: group.dbSessionId,
              agent,
              projectId,
              role: turn.role,
              text: turn.text,
              ts: turn.ts,
              sourcePath: input,
            }, patterns)) localTurns += 1;
          }
          return localTurns;
        });
        sessions += 1;
        turns += addedTurns;
      } catch (error) {
        errors.push({ file: input, session: group.dbSessionId, error: error.message });
      }
    }
  }

  if (!dryRun) {
    if (errors.length) recordIngestFailure(historyDb, agent, errors, { privatePatterns: patterns });
    else recordIngestSuccess(historyDb, agent);
  }
  const result = {
    source: inputs.length === 1 ? inputs[0] : source,
    files: inputs.length,
    sessions,
    turns,
    dryRun: Boolean(dryRun),
  };
  if (errors.length) result.errors = errors;
  return result;
}

export function ingestClaudeCode(historyDb, memoryDb, options = {}) {
  return ingestTranscripts(historyDb, memoryDb, { ...options, agent: 'claude-code' });
}

export function ingestCodex(historyDb, memoryDb, options = {}) {
  return ingestTranscripts(historyDb, memoryDb, { ...options, agent: 'codex' });
}

export function ingestPi(historyDb, memoryDb, options = {}) {
  return ingestTranscripts(historyDb, memoryDb, { ...options, agent: 'pi' });
}

function stripProjectName(value) {
  return String(value ?? '').split('/')[0].trim();
}

function readClaudeMemSource(source, { limit = 0 } = {}) {
  const observations = !tableExists(source, 'observations')
    ? []
    : (limit > 0
      ? source.prepare('SELECT * FROM observations ORDER BY id DESC LIMIT ?').all(limit)
      : source.prepare('SELECT * FROM observations ORDER BY id').all());
  const summaries = !tableExists(source, 'session_summaries')
    ? []
    : (limit > 0
      ? source.prepare('SELECT * FROM session_summaries ORDER BY id DESC LIMIT ?').all(limit)
      : source.prepare('SELECT * FROM session_summaries ORDER BY id').all());
  const prompts = !tableExists(source, 'user_prompts')
    ? []
    : (limit > 0
      ? source.prepare('SELECT * FROM user_prompts ORDER BY id DESC LIMIT ?').all(limit)
      : source.prepare('SELECT * FROM user_prompts ORDER BY id').all());
  const sessions = tableExists(source, 'sdk_sessions')
    ? source.prepare('SELECT * FROM sdk_sessions ORDER BY id').all()
    : [];
  const byMemory = new Map();
  const byContent = new Map();
  const byId = new Map();
  for (const row of sessions) {
    byId.set(row.id, row);
    if (row.memory_session_id) byMemory.set(row.memory_session_id, row);
    if (row.content_session_id) byContent.set(row.content_session_id, row);
  }
  const projectByMemory = new Map();
  for (const row of observations) {
    if (row.memory_session_id && row.project && !projectByMemory.has(row.memory_session_id)) {
      projectByMemory.set(row.memory_session_id, row.project);
    }
  }
  return { observations, summaries, prompts, sessions, byMemory, byContent, byId, projectByMemory };
}

function claudeMemSession(sdk, projectName, sourcePath) {
  if (sdk) {
    const key = sdk.memory_session_id || sdk.content_session_id || String(sdk.id);
    const prompt = String(sdk.user_prompt ?? '').replace(/\s+/g, ' ').trim();
    const title = sdk.custom_title || (prompt ? truncate(prompt, 80) : `claude-mem: ${projectName || 'unknown'}`);
    return {
      id: `cm:${key}`,
      externalId: key,
      cwd: sdk.cwd || null,
      title,
      model: sdk.observed_model || null,
      startedAt: sdk.started_at_epoch ?? null,
      endedAt: sdk.completed_at_epoch ?? null,
      sourcePath,
    };
  }
  const sessionId = `cm:${slugify(projectName || 'unknown')}`;
  return {
    id: sessionId,
    externalId: null,
    cwd: null,
    title: `claude-mem: ${projectName || 'unknown'}`,
    model: null,
    startedAt: null,
    endedAt: null,
    sourcePath,
  };
}

function loadClaudeMemTurns(historyDb) {
  const rows = historyDb.prepare("SELECT id, project_id, session_id, source_path, hash FROM turns WHERE agent = 'claude-mem'").all();
  const bySource = new Map();
  const byHash = new Map();
  for (const row of rows) {
    if (row.source_path) bySource.set(row.source_path, row);
    if (row.hash) byHash.set(row.hash, row);
  }
  return { bySource, byHash };
}

function findExistingClaudeMemTurn(historyDb, sourcePath, legacySessionId, role, ts, text, cache = null, privatePatterns = []) {
  if (cache) {
    const bySource = cache.bySource.get(sourcePath);
    if (bySource) return bySource;
    const normalized = normalizeTurnText(text, privatePatterns);
    if (!normalized) return null;
    const hash = turnHash('claude-mem', legacySessionId, role, ts, normalized);
    return cache.byHash.get(hash) ?? null;
  }
  const bySource = historyDb.prepare("SELECT id, project_id, session_id FROM turns WHERE agent = 'claude-mem' AND source_path = ?").get(sourcePath);
  if (bySource) return bySource;
  const normalized = normalizeTurnText(text, privatePatterns);
  if (!normalized) return null;
  const hash = turnHash('claude-mem', legacySessionId, role, ts, normalized);
  return historyDb.prepare("SELECT id, project_id, session_id FROM turns WHERE agent = 'claude-mem' AND hash = ?").get(hash) ?? null;
}

function claudeMemResolver(memoryDb, mapEntries, resolverCache) {
  const canonicalProjects = () => {
    let sql = "SELECT * FROM projects WHERE id NOT LIKE 'legacy_%'";
    try {
      memoryDb.prepare('SELECT archived_at FROM projects LIMIT 0');
      sql += ' AND archived_at IS NULL';
    } catch { /* old schema without archived_at */ }
    return memoryDb.prepare(`${sql} ORDER BY id`).all();
  };
  const findByNames = (names) => {
    const wanted = new Set(names.map((name) => String(name ?? '').trim().toLowerCase()).filter(Boolean));
    if (!wanted.size) return null;
    let best = null;
    for (const row of canonicalProjects()) {
      const rowPath = row.path ? String(row.path) : '';
      if (rowPath && normalizePathSafe(rowPath) === homeDir) continue;
      const pathBase = rowPath ? path.basename(rowPath).toLowerCase() : '';
      const rowName = String(row.name ?? '').trim().toLowerCase();
      let score = (pathBase && wanted.has(pathBase) ? 2 : 0) + (rowName && wanted.has(rowName) ? 1 : 0);
      if (!score) continue;
      // Prefer canonical projects with codes and real checkouts over worktree/workspace copies.
      if (row.code) score += 50;
      if (rowPath && !/(?:\/worktrees?\/|\/\.bb\/plugins\/|\/\.zcode\/|\/\.local\/share\/herdr-ide\/|\/host-data\/workspaces\/)/.test(rowPath)) score += 20;
      if (rowPath && fs.existsSync(rowPath)) score += 5;
      if (!best || score > best.score || (score === best.score && row.id.localeCompare(best.row.id) < 0)) {
        best = { row, score };
      }
    }
    return best?.row ?? null;
  };
  const homeDir = (() => { try { return normalizePathSafe(os.homedir()); } catch { return path.resolve(os.homedir()); } })();

  return function resolve(projectName, rawCwd) {
    const cleanName = String(projectName ?? '').trim();
    const cwd = typeof rawCwd === 'string' && rawCwd.trim() ? path.resolve(rawCwd.trim()) : null;
    const key = `${cleanName}\0${cwd ?? ''}`;
    if (resolverCache.has(key)) return resolverCache.get(key);

    let target = null;
    const exists = cwd ? fs.existsSync(cwd) : false;
    const normalizedCwd = exists ? normalizePathSafe(cwd) : cwd;
    const isHome = Boolean(normalizedCwd && normalizedCwd === homeDir);
    if (exists && normalizedCwd && !isHome) {
      const byPath = findProjectByPath(memoryDb, normalizedCwd);
      if (byPath) {
        target = { action: 'existing', legacy: false, projectId: byPath.id, name: byPath.name, path: byPath.path ?? normalizedCwd };
      } else {
        const base = path.basename(normalizedCwd);
        const stripped = stripProjectName(cleanName);
        const matched = findByNames([base, stripped]);
        if (matched) {
          const action = matched.path && path.basename(matched.path).toLowerCase() === base.toLowerCase() ? 'worktree' : 'name';
          target = { action, legacy: false, projectId: matched.id, name: matched.name, path: matched.path ?? null };
        } else {
          target = {
            action: 'create',
            legacy: false,
            projectId: `p_${sha1(normalizedCwd).slice(0, 10)}`,
            name: base || cleanName || 'unknown',
            path: normalizedCwd,
          };
        }
      }
    } else {
      const stripped = stripProjectName(cleanName);
      const base = cwd && !isHome ? path.basename(cwd) : '';
      const matched = findByNames([cleanName, stripped, base]);
      if (matched) {
        target = { action: 'name', legacy: false, projectId: matched.id, name: matched.name, path: matched.path ?? null };
      }
    }
    if (!target) {
      const legacyName = cleanName || (cwd ? path.basename(cwd) : 'unknown');
      target = {
        action: 'legacy',
        legacy: true,
        projectId: `legacy_${slugify(legacyName)}`,
        name: legacyName,
        path: null,
      };
    }
    const resolved = { ...target, project: cleanName || null, cwd };
    resolverCache.set(key, resolved);
    return resolved;
  };
}

function normalizePathSafe(value) {
  try {
    return fs.realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

function buildClaudeMemPlan(source, memoryDb, { sourcePath, limit = 0 } = {}) {
  const data = readClaudeMemSource(source, { limit });
  const map = new Map();
  const resolverCache = new Map();
  const resolve = claudeMemResolver(memoryDb, map, resolverCache);
  const refTarget = new Map();

  const registerEntry = (target, kind) => {
    const key = `${target.project ?? ''}\0${target.cwd ?? ''}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        key,
        project: target.project || 'unknown',
        cwd: target.cwd ?? null,
        action: target.action,
        legacy: target.legacy,
        canonical: !target.legacy,
        projectId: target.projectId,
        name: target.name,
        path: target.path ?? null,
        counts: { observations: 0, summaries: 0, prompts: 0 },
      };
      map.set(key, entry);
    }
    entry.counts[kind] += 1;
    target.entryKey = key;
    return target;
  };

  const observations = data.observations.map((row) => {
    const sdk = (row.memory_session_id && (data.byMemory.get(row.memory_session_id) ?? data.byContent.get(row.memory_session_id))) || null;
    const projectName = row.project || sdk?.project || '';
    const cwd = sdk?.cwd || null;
    const target = registerEntry(resolve(projectName, cwd), 'observations');
    const text = [
      row.title,
      row.subtitle,
      row.facts,
      row.narrative,
      row.text,
    ].filter(Boolean).join('\n');
    const ts = row.created_at_epoch ?? now();
    const sourcePathRef = `${sourcePath}#observation:${row.id}`;
    const legacySessionId = `cm:${slugify(row.project || 'unknown')}`;
    const session = claudeMemSession(sdk, projectName, sourcePath);
    refTarget.set(`observation:${row.id}`, target);
    return { row, projectName, cwd, target, text, ts, sourcePath: sourcePathRef, legacySessionId, session, role: 'observation' };
  });

  const summaries = data.summaries.map((row) => {
    const sdk = (row.memory_session_id && (data.byMemory.get(row.memory_session_id) ?? data.byContent.get(row.memory_session_id))) || null;
    const projectName = row.project || sdk?.project || '';
    const cwd = sdk?.cwd || null;
    const target = registerEntry(resolve(projectName, cwd), 'summaries');
    const text = [
      row.request ? `Request: ${row.request}` : null,
      row.investigated ? `Investigated: ${row.investigated}` : null,
      row.learned ? `Learned: ${row.learned}` : null,
      row.completed ? `Completed: ${row.completed}` : null,
      row.next_steps ? `Next: ${row.next_steps}` : null,
      row.notes ? `Notes: ${row.notes}` : null,
    ].filter(Boolean).join('\n');
    const ts = row.created_at_epoch ?? now();
    const sourcePathRef = `${sourcePath}#summary:${row.id}`;
    const legacySessionId = `cm:${slugify(row.project || 'unknown')}`;
    const session = claudeMemSession(sdk, projectName, sourcePath);
    refTarget.set(`summary:${row.id}`, target);
    return { row, projectName, cwd, target, text, ts, sourcePath: sourcePathRef, legacySessionId, session, role: 'summary' };
  });

  const prompts = data.prompts.map((row) => {
    const sdk = (row.content_session_id && data.byContent.get(row.content_session_id))
      || (row.session_db_id && data.byId.get(row.session_db_id))
      || null;
    const projectName = sdk?.project
      || (sdk?.memory_session_id && data.projectByMemory.get(sdk.memory_session_id))
      || '';
    const cwd = sdk?.cwd || null;
    const target = registerEntry(resolve(projectName, cwd), 'prompts');
    const ts = row.created_at_epoch ?? now();
    const sourcePathRef = `${sourcePath}#prompt:${row.id}`;
    const legacySessionId = `cm:${slugify(projectName || 'unknown')}`;
    const session = claudeMemSession(sdk, projectName, sourcePath);
    refTarget.set(`prompt:${row.id}`, target);
    return { row, projectName, cwd, target, text: row.prompt_text ?? '', ts, sourcePath: sourcePathRef, legacySessionId, session, role: 'user' };
  });

  const mapEntries = [...map.values()].sort((a, b) => a.project.localeCompare(b.project) || (a.cwd ?? '').localeCompare(b.cwd ?? ''));
  return { data, observations, summaries, prompts, map: mapEntries, refTarget };
}

function planClaudeMemTurnChanges(historyDb, plan, privatePatterns = []) {
  const existingTurns = historyDb.prepare("SELECT COUNT(*) AS count FROM turns WHERE agent = 'claude-mem'").get().count;
  const allTurns = historyDb.prepare("SELECT id, project_id, source_path FROM turns WHERE agent = 'claude-mem'").all();
  const remap = [];
  for (const turn of allTurns) {
    const match = String(turn.source_path ?? '').match(/#(observation|summary|prompt):(\d+)$/);
    if (!match) continue;
    const target = plan.refTarget.get(`${match[1]}:${match[2]}`);
    if (!target || target.projectId === turn.project_id) continue;
    remap.push({ id: turn.id, from: turn.project_id, to: target.projectId, ref: match[0].replace(/^#/, '') });
  }
  const rows = [...plan.observations, ...plan.summaries, ...plan.prompts];
  const cache = loadClaudeMemTurns(historyDb);
  let missingTurns = 0;
  for (const item of rows) {
    const text = normalizeTurnText(item.text, privatePatterns);
    if (!text) continue;
    if (!findExistingClaudeMemTurn(historyDb, item.sourcePath, item.legacySessionId, item.role, item.ts, item.text, cache, privatePatterns)) missingTurns += 1;
  }
  return { existingTurns: Number(existingTurns), remap, missingTurns };
}

function ensureClaudeMemTargets(memoryDb, plan) {
  for (const entry of plan.map) {
    if (entry.action === 'create') {
      const existingPath = memoryDb.prepare('SELECT * FROM projects WHERE path = ?').get(entry.path);
      if (existingPath) {
        entry.projectId = existingPath.id;
        entry.name = existingPath.name;
        continue;
      }
      const existing = memoryDb.prepare('SELECT * FROM projects WHERE id = ?').get(entry.projectId);
      if (existing) continue;
      const row = registerProject(memoryDb, {
        id: entry.projectId,
        path: entry.path,
        name: entry.name,
        domains: fs.existsSync(entry.path) ? detectDomains(entry.path) : [],
        code: null,
      });
      entry.projectId = row.id;
      entry.name = row.name;
      entry.path = row.path;
    } else if (entry.action === 'legacy') {
      const existing = memoryDb.prepare('SELECT * FROM projects WHERE id = ?').get(entry.projectId);
      if (!existing) {
        registerProject(memoryDb, { id: entry.projectId, path: null, name: entry.name, domains: [] });
      }
    }
  }
  const byKey = new Map(plan.map.map((item) => [item.key, item]));
  for (const target of plan.refTarget.values()) {
    const entry = byKey.get(target.entryKey);
    if (entry) {
      target.projectId = entry.projectId;
      target.name = entry.name;
      target.path = entry.path;
    }
  }
}

function importClaudeMemPlan(historyDb, memoryDb, plan, { remap = true, privatePatterns = [] } = {}) {
  let sessions = 0;
  let observations = 0;
  let summaries = 0;
  let prompts = 0;
  let remapped = 0;
  let skipped = 0;
  const touchedSessions = new Set();

  if (memoryDb) {
    transaction(memoryDb, () => ensureClaudeMemTargets(memoryDb, plan));
  }
  transaction(historyDb, () => {
    if (remap) {
      const existingTurns = historyDb.prepare("SELECT id, project_id, source_path FROM turns WHERE agent = 'claude-mem'").all();
      const update = historyDb.prepare('UPDATE turns SET project_id = ? WHERE id = ?');
      for (const turn of existingTurns) {
        const match = String(turn.source_path ?? '').match(/#(observation|summary|prompt):(\d+)$/);
        if (!match) continue;
        const target = plan.refTarget.get(`${match[1]}:${match[2]}`);
        if (!target || target.projectId === turn.project_id) continue;
        update.run(target.projectId, turn.id);
        remapped += 1;
      }
      historyDb.prepare(`UPDATE sessions SET project_id = (
        SELECT t.project_id FROM turns t WHERE t.session_id = sessions.id
        GROUP BY t.project_id ORDER BY COUNT(*) DESC LIMIT 1
      ) WHERE agent = 'claude-mem' AND EXISTS (SELECT 1 FROM turns t WHERE t.session_id = sessions.id)`).run();
    }
    const cache = loadClaudeMemTurns(historyDb);
    const groups = [
      ['observations', plan.observations],
      ['summaries', plan.summaries],
      ['prompts', plan.prompts],
    ];
    for (const [kind, rows] of groups) {
      for (const item of rows) {
        const text = normalizeTurnText(item.text, privatePatterns);
        if (!text) { skipped += 1; continue; }
        const existing = findExistingClaudeMemTurn(historyDb, item.sourcePath, item.legacySessionId, item.role, item.ts, item.text, cache, privatePatterns);
        if (existing) {
          if (remap && existing.project_id !== item.target.projectId) {
            historyDb.prepare('UPDATE turns SET project_id = ? WHERE id = ?').run(item.target.projectId, existing.id);
            existing.project_id = item.target.projectId;
            remapped += 1;
          }
          skipped += 1;
          continue;
        }
        if (!touchedSessions.has(item.session.id)) {
          upsertSession(historyDb, {
            id: item.session.id,
            agent: 'claude-mem',
            projectId: item.target.projectId,
            externalId: item.session.externalId,
            cwd: item.session.cwd,
            title: item.session.title,
            model: item.session.model,
            startedAt: item.session.startedAt,
            endedAt: item.session.endedAt,
            sourcePath: item.session.sourcePath,
            createdAt: now(),
          }, privatePatterns);
          touchedSessions.add(item.session.id);
          sessions += 1;
        }
        if (insertTurn(historyDb, {
          sessionId: item.session.id,
          agent: 'claude-mem',
          projectId: item.target.projectId,
          role: item.role,
          text,
          ts: item.ts,
          sourcePath: item.sourcePath,
        }, privatePatterns)) {
          const normalized = normalizeTurnText(item.text, privatePatterns);
          const turnHashValue = turnHash('claude-mem', item.session.id, item.role, item.ts, normalized);
          const created = { id: 0, project_id: item.target.projectId, session_id: item.session.id, source_path: item.sourcePath, hash: turnHashValue };
          cache.bySource.set(item.sourcePath, created);
          cache.byHash.set(turnHashValue, created);
          if (kind === 'observations') observations += 1;
          else if (kind === 'summaries') summaries += 1;
          else prompts += 1;
        }
      }
    }
    const meta = {
      version: 1,
      at: now(),
      sourcePath: plan.sourcePath,
      observations,
      summaries,
      prompts,
      remapped,
      sessions,
      skipped,
    };
    metaSet(historyDb, 'claudeMem.migration', JSON.stringify(meta));
  });
  return { observations, summaries, prompts, remapped, skipped, sessions };
}

export function ingestClaudeMem(historyDb, memoryDb, { file, limit = 0, dryRun = false, privatePatterns } = {}) {
  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const sourcePath = file || path.join(os.homedir(), '.claude-mem/claude-mem.db');
  const source = openReadOnly(sourcePath);
  if (!source) return { source: sourcePath, skipped: true, observations: 0, summaries: 0, prompts: 0, reason: 'not found' };
  try {
    const plan = buildClaudeMemPlan(source, memoryDb, { sourcePath, limit });
    plan.sourcePath = sourcePath;
    if (dryRun) {
      const changes = planClaudeMemTurnChanges(historyDb, plan, patterns);
      return {
        source: sourcePath,
        observations: plan.observations.length,
        summaries: plan.summaries.length,
        prompts: plan.prompts.length,
        existingTurns: changes.existingTurns,
        remapTurns: changes.remap.length,
        dryRun: true,
      };
    }
    const result = importClaudeMemPlan(historyDb, memoryDb, plan, { privatePatterns: patterns });
    recordIngestSuccess(historyDb, 'claude-mem');
    return { source: sourcePath, observations: result.observations, summaries: result.summaries, prompts: result.prompts, remapped: result.remapped, sessions: result.sessions, dryRun: false };
  } catch (error) {
    if (!dryRun) recordIngestFailure(historyDb, 'claude-mem', error, { privatePatterns: patterns });
    throw error;
  } finally {
    source.close();
  }
}

export function migrateClaudeMem(historyDb, memoryDb, { file, limit = 0, dryRun = true, remap = true, privatePatterns } = {}) {
  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const sourcePath = file || path.join(os.homedir(), '.claude-mem/claude-mem.db');
  const source = openReadOnly(sourcePath);
  if (!source) {
    return {
      source: sourcePath,
      skipped: true,
      reason: 'not found',
      dryRun,
      applied: false,
      map: [],
      unresolved: [],
      counts: { observations: 0, summaries: 0, prompts: 0, existingTurns: 0, remapTurns: 0, missingTurns: 0 },
    };
  }
  try {
    const plan = buildClaudeMemPlan(source, memoryDb, { sourcePath, limit });
    plan.sourcePath = sourcePath;
    const changes = planClaudeMemTurnChanges(historyDb, plan, patterns);
    const map = plan.map.map((entry) => ({
      project: entry.project,
      cwd: entry.cwd,
      action: entry.action,
      legacy: entry.legacy,
      canonical: entry.canonical,
      projectId: entry.projectId,
      name: entry.name,
      path: entry.path,
      counts: { ...entry.counts },
    }));
    const unresolved = map.filter((entry) => entry.legacy);
    const base = {
      source: sourcePath,
      dryRun,
      applied: false,
      map,
      unresolved,
      counts: {
        observations: plan.observations.length,
        summaries: plan.summaries.length,
        prompts: plan.prompts.length,
        existingTurns: changes.existingTurns,
        remapTurns: changes.remap.length,
        missingTurns: changes.missingTurns,
      },
    };
    if (dryRun) return base;
    const result = importClaudeMemPlan(historyDb, memoryDb, plan, { remap, privatePatterns: patterns });
    if (!dryRun) recordIngestSuccess(historyDb, 'claude-mem');
    if (memoryDb) {
      metaSet(memoryDb, 'claudeMem.imported', '1');
      metaSet(memoryDb, 'claudeMem.migration', JSON.stringify({
        version: 1,
        at: now(),
        source: sourcePath,
        observations: result.observations,
        summaries: result.summaries,
        prompts: result.prompts,
        remapped: result.remapped,
        sessions: result.sessions,
      }));
    }
    return {
      ...base,
      dryRun: false,
      applied: true,
      result: { ...result, remapped: remap ? result.remapped : changes.remap.length },
      counts: {
        ...base.counts,
        inserted: { observations: result.observations, summaries: result.summaries, prompts: result.prompts },
        remapped: result.remapped,
        skipped: result.skipped,
        sessions: result.sessions,
      },
    };
  } finally {
    source.close();
  }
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
  else if (input.includeTool !== true) { filters.push("t.role != 'tool'"); }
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
    text: items.length ? items.map((row) => historyCard(row, { brief: input.brief })).join('\n') : 'Nothing found.',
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
