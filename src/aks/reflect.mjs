import { metaGet, metaSet } from './db.mjs';
import { remember } from './memory.mjs';
import { hashText, normalizeText } from './util.mjs';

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

export function reflect(memoryDb, historyDb, { dryRun = false, limit = 500 } = {}) {
  const cursor = Number(metaGet(historyDb, 'reflect.cursor', '0')) || 0;
  const rows = historyDb.prepare("SELECT * FROM turns WHERE id > ? AND role = 'user' ORDER BY id LIMIT ?").all(cursor, limit);
  if (rows.length === 0) return { processed: 0, created: 0, candidates: [], cursor };

  const candidates = [];
  for (const turn of rows) {
    const text = normalizeText(turn.text);
    if (!PATTERNS.some((pattern) => pattern.test(text))) continue;
    for (const sentence of sentences(text)) {
      if (!PATTERNS.some((pattern) => pattern.test(sentence))) continue;
      candidates.push({
        key: `auto.${hashText(sentence).slice(0, 12)}`,
        scope: turn.project_id ? 'project' : 'global',
        project: turn.project_id || null,
        type: classify(sentence),
        title: sentence.slice(0, 90),
        text: sentence,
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
