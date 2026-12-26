import fs from 'node:fs';
import path from 'node:path';
import { configuredPrivatePatterns, configuredSummaries, metaGet, metaSet } from '../../db.mjs';
import { remember } from './index.mjs';
import { humanTurnText } from '../history/index.mjs';
import { summarizeSessions, summaryTurnText } from '../history/summaries.mjs';
import { hashText, normalizeText, redact, writeFileAtomic } from '../../util.mjs';

const PATTERNS = [
  /\bremember\b/i,
  /\brecall\b/i,
  /\bdecided\b/i,
  /\bdecision\b/i,
  /\bchose\b/i,
  /\bagreed\b/i,
  /\brefused\b/i,
  /\buse\b/i,
  /\bdon't use\b/i,
  /\balways\b/i,
  /\bnever\b/i,
  /\bprefer\b/i,
  /\bpin\b/i,
  // Russian equivalents (user dialogs may be in any language)
  /запомни/i,
  /решили/i,
  /выбрали/i,
  /договорились/i,
  /отказались/i,
  /используй/i,
  /не используй/i,
  /всегда/i,
  /никогда/i,
  /надо/i,
  /не надо/i,
  /предпочитаю/i,
  /зафиксируй/i,
];

function classify(sentence) {
  if (/предпочитаю|всегда|никогда|prefer|always|never|предпочитаю/i.test(sentence)) return 'preference';
  if (/решили|выбрали|отказались|договорились|decided|decision|chose|agreed|refused/i.test(sentence)) return 'decision';
  if (/используй|не используй|надо|не надо|запомни|use|don't use|pin/i.test(sentence)) return 'feedback';
  return 'fact';
}

function sentences(text) {
  return normalizeText(text)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 12 && line.length <= 1200);
}

function reflectFromSummaries(memoryDb, historyDb, { dryRun, limit, patterns, config }) {
  const summaries = summarizeSessions(historyDb, {
    config, privatePatterns: patterns, dryRun, limit: 100,
  });
  const cursor = Number(metaGet(historyDb, 'reflect.summary.cursor', '0')) || 0;
  const rows = historyDb.prepare(
    "SELECT rowid, * FROM sessions WHERE rowid > ? AND summary IS NOT NULL AND TRIM(summary) != '' ORDER BY rowid LIMIT ?",
  ).all(cursor, limit);

  const candidates = [];
  for (const session of rows) {
    const text = redact(summaryTurnText({ role: 'assistant', text: session.summary }), patterns);
    if (!text) continue;
    if (!PATTERNS.some((pattern) => pattern.test(text))) continue;
    for (const sentence of sentences(text)) {
      if (!PATTERNS.some((pattern) => pattern.test(sentence))) continue;
      const clean = redact(sentence, patterns);
      candidates.push({
        key: `auto.${hashText(clean).slice(0, 12)}`,
        scope: session.project_id ? 'project' : 'global',
        project: session.project_id || null,
        type: classify(clean),
        title: clean.slice(0, 90),
        text: clean,
        source: `reflect:summary:${session.id}`,
        sourceKind: 'summary',
        sourceRef: session.id,
      });
    }
  }

  let created = 0;
  if (!dryRun) {
    for (const candidate of candidates) {
      const existing = memoryDb.prepare('SELECT id FROM memories WHERE hash = ? LIMIT 1').get(hashText(candidate.text));
      if (existing) continue;
      const result = remember(memoryDb, {
        scope: candidate.scope,
        project: candidate.project || undefined,
        type: candidate.type,
        key: candidate.key,
        title: candidate.title,
        text: candidate.text,
        status: 'proposed',
        confidence: 0.45,
        source: candidate.source,
        sourceRef: candidate.sourceRef,
        actor: 'reflect',
        privatePatterns: patterns,
      });
      if (result.action === 'created') created += 1;
    }
    if (rows.length) metaSet(historyDb, 'reflect.summary.cursor', String(rows[rows.length - 1].rowid));
  }

  return {
    processed: rows.length,
    created,
    candidates: candidates.slice(0, 50),
    cursor: dryRun ? cursor : Number(metaGet(historyDb, 'reflect.summary.cursor', String(cursor))),
    dryRun,
    source: 'summary',
    summaries,
  };
}

export function reflect(memoryDb, historyDb, {
  dryRun = false, limit = 500, privatePatterns, p, summaries: summariesConfig,
} = {}) {
  const patterns = privatePatterns !== undefined ? privatePatterns : configuredPrivatePatterns();
  const config = summariesConfig ?? configuredSummaries(p);
  if (config.enabled) return reflectFromSummaries(memoryDb, historyDb, { dryRun, limit, patterns, config });
  const cursor = Number(metaGet(historyDb, 'reflect.cursor', '0')) || 0;
  const rows = historyDb.prepare("SELECT * FROM turns WHERE id > ? AND role = 'user' ORDER BY id LIMIT ?").all(cursor, limit);
  if (rows.length === 0) return { processed: 0, created: 0, candidates: [], cursor };

  const candidates = [];
  for (const turn of rows) {
    const text = redact(humanTurnText(turn.text), patterns);
    if (!text) continue;
    if (!PATTERNS.some((pattern) => pattern.test(text))) continue;
    for (const sentence of sentences(text)) {
      if (!PATTERNS.some((pattern) => pattern.test(sentence))) continue;
      const clean = redact(sentence, patterns);
      candidates.push({
        key: `auto.${hashText(clean).slice(0, 12)}`,
        scope: turn.project_id ? 'project' : 'global',
        project: turn.project_id || null,
        type: classify(clean),
        title: clean.slice(0, 90),
        text: clean,
        source: `reflect:turn:${turn.id}`,
        sourceRef: turn.session_id,
      });
    }
  }

  let created = 0;
  if (!dryRun) {
    for (const candidate of candidates) {
      const existing = memoryDb.prepare('SELECT id FROM memories WHERE hash = ? LIMIT 1').get(hashText(candidate.text));
      if (existing) continue;
      const result = remember(memoryDb, {
        scope: candidate.scope,
        project: candidate.project || undefined,
        type: candidate.type,
        key: candidate.key,
        title: candidate.title,
        text: candidate.text,
        status: 'proposed',
        confidence: 0.45,
        source: candidate.source,
        sourceRef: candidate.sourceRef,
        actor: 'reflect',
        privatePatterns: patterns,
      });
      if (result.action === 'created') created += 1;
    }
    const lastId = rows[rows.length - 1].id;
    metaSet(historyDb, 'reflect.cursor', String(lastId));
  }

  return {
    processed: rows.length,
    created,
    candidates: candidates.slice(0, 50),
    cursor: dryRun ? cursor : Number(metaGet(historyDb, 'reflect.cursor', String(cursor))),
    dryRun,
  };
}


export function suggestRules(memoryDb, { project, pass = 5, dryRun = false } = {}) {
  if (!project) throw new Error('Project context is required: run inside a project or pass --project');
  const tasks = memoryDb.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY number').all(project.id);
  const failed = tasks.filter((task) =>
    ['not_done', 'blocked'].includes(task.status)
    || (task.score !== null && task.score !== undefined && Number(task.score) < Number(pass)));
  const file = project.path ? path.join(project.path, 'skills', 'lessons.md') : null;
  const relative = project.path ? path.posix.join('skills', 'lessons.md') : null;
  const existing = file && fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8')
    : '# Lessons\n\nGenerated by `aks reflect --suggest-rules`. Apply these rules in the next task.\n';
  const suggestions = [];
  const additions = [];
  for (const task of failed) {
    if (existing.includes(`Source task: ${task.id}`)) continue;
    let reason;
    let rule;
    if (task.status === 'blocked') {
      reason = `blocked after ${Number(task.repair_attempts ?? 0)} repair attempts`;
      rule = `Task ${task.id} is blocked: before starting and repairing, confirm DoR fields, a recorded failing test and the 3-attempt repair limit.`;
    } else if (task.status === 'not_done') {
      reason = `closed as not_done with score ${task.score ?? '—'}/${pass}`;
      rule = `For tasks like ${task.id}, verify acceptance criteria, edge cases and TDD gates with the verifier before closing.`;
    } else {
      reason = `low score ${task.score}/${pass}`;
      rule = `For task ${task.id}, address the criteria in .ai/quality.yml and add self-check answers to Reports/${task.id}.md.`;
    }
    const entry = { taskId: task.id, status: task.status, score: task.score ?? null, reason, rule };
    suggestions.push(entry);
    additions.push(`\n## ${task.id} — ${task.status}\n\n- Source task: ${task.id}\n- Rule: ${rule}\n- Reason: ${reason}\n`);
  }
  if (!dryRun && file && additions.length) {
    writeFileAtomic(file, `${existing.trimEnd()}\n${additions.join('')}`);
  }
  return {
    project: project.code ?? project.id,
    file,
    relative,
    created: additions.length,
    suggestions,
    dryRun,
  };
}
