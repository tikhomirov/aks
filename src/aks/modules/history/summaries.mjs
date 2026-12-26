import { spawnSync } from 'node:child_process';
import { configuredPrivatePatterns } from '../../db.mjs';
import { approxTokens, compactText, formatDate, normalizeText, redact, truncate } from '../../util.mjs';
import { humanTurnText, isSyntheticUserText } from './index.mjs';

export const BOOTSTRAP_TOKEN_BUDGET = 500;
export const POINTER_TOKEN_BUDGET = 160;
export const DEFAULT_SUMMARY_MAX_TOKENS = 200;

const TOOL_RESULT_LINE = /^tool\s+(?:[^\s]+\s+)?result\s*:/i;
const TOOL_PREFIX = /^tool\s+[^\s]+\s*:/i;
const META_PREFIX = /^(?:<[^>]+>|\[(?:Request interrupted|system|meta)|attachment:)/i;

function budget(maxTokens, fallback = DEFAULT_SUMMARY_MAX_TOKENS) {
  const value = Number(maxTokens);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** Clamp text so approxTokens(text) <= maxTokens. */
export function fitSummaryTokens(text, maxTokens = DEFAULT_SUMMARY_MAX_TOKENS) {
  const cleaned = normalizeText(text);
  return cleaned ? truncate(cleaned, budget(maxTokens) * 4) : '';
}

/** Keep only human/assistant content; tool and meta lines never enter summaries. */
export function summaryTurnText(turn) {
  const role = String(turn?.role ?? '');
  if (role !== 'user' && role !== 'assistant') return '';
  const raw = normalizeText(turn?.text ?? '');
  if (!raw || isSyntheticUserText(raw) || META_PREFIX.test(raw) || TOOL_PREFIX.test(raw)) return '';
  const lines = raw.split('\n');
  const marker = lines.findIndex((line) => TOOL_RESULT_LINE.test(line.trim()));
  const kept = (marker >= 0 ? lines.slice(0, marker) : lines)
    .map((line) => line.trim())
    .filter((line) => line && !META_PREFIX.test(line) && !TOOL_PREFIX.test(line));
  const text = role === 'user' ? humanTurnText(kept.join('\n')) : normalizeText(kept.join('\n'));
  if (!text || isSyntheticUserText(text) || TOOL_PREFIX.test(text)) return '';
  return text;
}

/** Deterministic summary from human and assistant turns, with redaction before output. */
export function deterministicSummary(turns, { maxTokens = DEFAULT_SUMMARY_MAX_TOKENS, privatePatterns = [] } = {}) {
  const limit = budget(maxTokens);
  const lines = [];
  const seen = new Set();
  for (const turn of turns ?? []) {
    const text = summaryTurnText(turn);
    if (!text) continue;
    const safe = redact(text, privatePatterns);
    if (!safe) continue;
    const label = turn.role === 'user' ? 'Human' : 'Assistant';
    const line = `${label}: ${compactText(safe, 220)}`;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push(line);
    if (approxTokens(lines.join('\n')) > limit) {
      lines.pop();
      break;
    }
  }
  if (!lines.length) return null;
  const summary = fitSummaryTokens(redact(lines.join('\n'), privatePatterns), limit);
  return summary || null;
}

function llmSummary(transcript, config, privatePatterns) {
  if (!config.cmd) return null;
  const input = fitSummaryTokens(redact(transcript, privatePatterns), Math.max(200, config.maxTokens * 8));
  if (!input) return null;
  try {
    const result = spawnSync(config.cmd, {
      shell: true,
      input,
      encoding: 'utf8',
      timeout: 30000,
      maxBuffer: 1024 * 1024,
      env: { ...process.env, AKS_SUMMARY_MAX_TOKENS: String(config.maxTokens) },
    });
    if (result.error || result.status !== 0) return null;
    const output = fitSummaryTokens(redact(result.stdout, privatePatterns), config.maxTokens);
    return output || null;
  } catch {
    return null;
  }
}

export function summarizeSession(historyDb, sessionId, {
  config, privatePatterns, dryRun = false, force = false,
} = {}) {
  const enabled = config?.enabled === true;
  const row = historyDb.prepare('SELECT id, summary FROM sessions WHERE id = ?').get(sessionId);
  if (!row) return { id: sessionId, enabled, changed: false, summary: null, tokens: 0, source: 'none' };
  const existing = row.summary ?? null;
  if (!enabled) return { id: sessionId, enabled: false, changed: false, summary: existing, tokens: approxTokens(existing), source: 'none' };

  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const maxTokens = config.maxTokens ?? DEFAULT_SUMMARY_MAX_TOKENS;
  const turns = historyDb.prepare('SELECT role, text FROM turns WHERE session_id = ? ORDER BY ts, id').all(sessionId);
  const human = turns.map((turn) => summaryTurnText(turn)).filter(Boolean);
  if (!human.length) {
    return { id: sessionId, enabled: true, changed: false, summary: existing, tokens: approxTokens(existing), source: 'none' };
  }

  let summary = deterministicSummary(turns, { maxTokens, privatePatterns: patterns });
  let source = 'deterministic';
  if (config.cmd && (force || !existing)) {
    const generated = llmSummary(human.join('\n'), { ...config, maxTokens }, patterns);
    if (generated) {
      summary = generated;
      source = 'llm';
    }
  }
  if (!summary) return { id: sessionId, enabled: true, changed: false, summary: existing, tokens: approxTokens(existing), source: 'none' };

  const changed = summary !== existing;
  if (changed && !dryRun) historyDb.prepare('UPDATE sessions SET summary = ? WHERE id = ?').run(summary, sessionId);
  return { id: sessionId, enabled: true, changed: !dryRun && changed, summary, tokens: approxTokens(summary), source };
}

export function summarizeSessions(historyDb, {
  config, privatePatterns, sessionId, limit = 100, dryRun = false, force = false,
} = {}) {
  const enabled = config?.enabled === true;
  if (!enabled) return { enabled: false, processed: 0, updated: 0, summaries: [], dryRun };
  const rows = sessionId
    ? historyDb.prepare('SELECT id FROM sessions WHERE id = ?').all(sessionId)
    : historyDb.prepare('SELECT id FROM sessions ORDER BY COALESCE(started_at, created_at) DESC, rowid DESC LIMIT ?').all(Math.max(1, limit));
  const summaries = [];
  let updated = 0;
  for (const row of rows) {
    const result = summarizeSession(historyDb, row.id, { config, privatePatterns, dryRun, force });
    summaries.push(result);
    if (result.changed) updated += 1;
  }
  return { enabled: true, processed: rows.length, updated, summaries, dryRun };
}

/** Compact index of recent summaries; never copies full summary text into bootstrap. */
export function recentWorkPointer(historyDb, {
  config, privatePatterns, maxTokens = POINTER_TOKEN_BUDGET, cwd, projectId, limit = 20,
} = {}) {
  if (config?.enabled !== true) return { text: '', tokens: 0, items: [] };
  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const filters = ['summary IS NOT NULL', "TRIM(summary) != ''"];
  const args = [];
  if (cwd) { filters.push('cwd = ?'); args.push(cwd); }
  if (projectId) { filters.push('project_id = ?'); args.push(projectId); }
  const rows = historyDb.prepare(`
    SELECT id, summary, started_at, created_at FROM sessions
    WHERE ${filters.join(' AND ')}
    ORDER BY COALESCE(started_at, created_at) DESC, rowid DESC LIMIT ?
  `).all(...args, Math.max(1, limit));

  const budgetTokens = budget(maxTokens, POINTER_TOKEN_BUDGET);
  const header = '## Recent work';
  const lines = [];
  const items = [];
  const seen = new Set();
  for (const row of rows) {
    const safe = redact(row.summary, patterns);
    if (!safe || !summaryTurnText({ role: 'assistant', text: safe })) continue;
    const firstLine = safe.split('\n')[0].replace(/^(?:Human|User|Assistant):\s*/i, '');
    const heading = compactText(firstLine, 80);
    if (!heading || seen.has(heading)) continue;
    seen.add(heading);
    const line = `- ${formatDate(row.started_at ?? row.created_at)} ${row.id}: ${heading} (aks session ${row.id})`;
    const candidate = [header, ...lines, line].join('\n');
    if (approxTokens(candidate) > budgetTokens) break;
    lines.push(line);
    items.push({ id: row.id, heading });
  }
  const text = lines.length ? `${header}\n${lines.join('\n')}` : '';
  return { text, tokens: approxTokens(text), items };
}

/** Join static bootstrap and recent-work pointer inside a token budget without duplicate lines. */
export function composeBootstrap(bootstrap, pointerText, maxTokens = BOOTSTRAP_TOKEN_BUDGET) {
  const totalChars = budget(maxTokens, BOOTSTRAP_TOKEN_BUDGET) * 4;
  const base = String(bootstrap ?? '');
  const pointer = String(pointerText ?? '').trim();
  if (!pointer) return truncate(base, totalChars);
  const baseLines = new Set(base.split('\n').map((line) => line.trim()));
  const uniquePointer = pointer.split('\n')
    .filter((line) => line.trim() && !baseLines.has(line.trim()))
    .join('\n');
  if (!uniquePointer) return truncate(base, totalChars);
  const composed = `${base.trimEnd()}\n\n${uniquePointer}`;
  return truncate(composed, totalChars);
}
