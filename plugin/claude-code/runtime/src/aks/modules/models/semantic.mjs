import { spawnSync } from 'node:child_process';
import { now } from '../../util.mjs';

const SEMANTIC_DEFAULTS = {
  enabled: false,
  provider: 'command',
  cmd: '',
  model: '',
  dimensions: 0,
  minScore: 0.25,
};

export function semanticConfig(config = {}) {
  const raw = config?.semantic;
  if (raw === true) return { ...SEMANTIC_DEFAULTS, enabled: true };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...SEMANTIC_DEFAULTS };
  return {
    enabled: raw.enabled === true,
    provider: String(raw.provider ?? SEMANTIC_DEFAULTS.provider),
    cmd: String(raw.cmd ?? ''),
    model: String(raw.model ?? ''),
    dimensions: Number(raw.dimensions ?? 0) || 0,
    minScore: Number.isFinite(Number(raw.minScore)) ? Number(raw.minScore) : SEMANTIC_DEFAULTS.minScore,
  };
}

export function parseEmbedding(raw) {
  let value = raw;
  if (typeof value === 'string') {
    const text = value.trim();
    try {
      value = JSON.parse(text);
    } catch (error) {
      throw new Error(`Embedding response is not JSON: ${error.message}`);
    }
  }
  if (value && !Array.isArray(value) && Array.isArray(value.embedding)) value = value.embedding;
  if (value && !Array.isArray(value) && Array.isArray(value.data?.[0]?.embedding)) value = value.data[0].embedding;
  if (!Array.isArray(value) || value.length === 0) throw new Error('Embedding must be a non-empty array of numbers');
  const vector = value.map(Number);
  if (vector.some((number) => !Number.isFinite(number))) throw new Error('Embedding contains non-numeric values');
  return vector;
}

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    throw new Error(`Embedding dimension mismatch: ${a?.length} vs ${b?.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let index = 0; index < a.length; index += 1) {
    dot += a[index] * b[index];
    normA += a[index] * a[index];
    normB += b[index] * b[index];
  }
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function embedText(text, config) {
  const conf = semanticConfig({ semantic: config });
  if (!conf.enabled) throw new Error('Semantic search is disabled');
  if (conf.provider !== 'command') throw new Error(`Unsupported semantic provider: ${conf.provider}`);
  if (!conf.cmd.trim()) throw new Error('Semantic command provider requires semantic.cmd');
  const result = spawnSync(conf.cmd, {
    shell: true,
    input: String(text ?? ''),
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, AKS_EMBED_MODEL: conf.model || '' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Semantic command failed (${result.status}): ${String(result.stderr ?? '').trim()}`);
  const lines = String(result.stdout ?? '').trim().split(/\r?\n/).filter(Boolean);
  const payload = lines.length > 1 && !lines[0].trim().startsWith('[') ? lines[lines.length - 1] : String(result.stdout ?? '').trim();
  const vector = parseEmbedding(payload);
  if (conf.dimensions > 0 && vector.length !== conf.dimensions) {
    throw new Error(`Embedding dimension ${vector.length} does not match configured ${conf.dimensions}`);
  }
  return vector;
}

export function reindexEmbeddings(db, { config, force = false, limit = 1000 } = {}) {
  const conf = semanticConfig(config);
  if (!conf.enabled) throw new Error('Semantic search is disabled (enable semantic.enabled in config or settings)');
  const model = conf.model || 'default';
  const rows = db.prepare("SELECT * FROM memories WHERE status IN ('active','proposed') ORDER BY id LIMIT ?").all(Math.max(1, Number(limit) || 1000));
  const errors = [];
  let indexed = 0;
  let skipped = 0;
  const existing = db.prepare('SELECT 1 FROM memory_embeddings WHERE memory_id = ? AND model = ?');
  const upsert = db.prepare(`
    INSERT INTO memory_embeddings(memory_id, model, dim, vector, updated_at)
    VALUES(?,?,?,?,?)
    ON CONFLICT(memory_id, model) DO UPDATE SET dim = excluded.dim, vector = excluded.vector, updated_at = excluded.updated_at
  `);
  for (const row of rows) {
    if (!force && existing.get(row.id, model)) { skipped += 1; continue; }
    try {
      const vector = embedText(`${row.title}\n${row.body}`, conf);
      upsert.run(row.id, model, vector.length, JSON.stringify(vector), now());
      indexed += 1;
    } catch (error) {
      errors.push({ memory_id: row.id, error: error.message });
    }
  }
  return { model, indexed, skipped, errors, total: rows.length };
}

export function rankSemantic(db, query, candidates, config) {
  const conf = semanticConfig(config);
  if (!conf.enabled || !conf.cmd || !String(query ?? '').trim()) return new Map();
  const queryVector = embedText(query, conf);
  const model = conf.model || 'default';
  const stmt = db.prepare('SELECT vector, dim FROM memory_embeddings WHERE memory_id = ? AND model = ?');
  const scores = new Map();
  for (const row of candidates) {
    const saved = stmt.get(row.id, model);
    if (!saved) continue;
    try {
      const vector = parseEmbedding(saved.vector);
      if (vector.length !== queryVector.length) continue;
      const score = cosine(queryVector, vector);
      if (score >= conf.minScore) scores.set(row.id, score);
    } catch { /* skip broken embeddings */ }
  }
  return scores;
}

export function memoryMetrics(db) {
  const rows = db.prepare('SELECT scope, type, status, pinned, source, key FROM memories').all();
  const byScope = {};
  const byType = {};
  const byStatus = {};
  let active = 0;
  let pinned = 0;
  let withSource = 0;
  let withKey = 0;
  for (const row of rows) {
    byScope[row.scope] = (byScope[row.scope] ?? 0) + 1;
    byType[row.type] = (byType[row.type] ?? 0) + 1;
    byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
    if (row.status === 'active') active += 1;
    if (row.pinned) pinned += 1;
    if (row.source) withSource += 1;
    if (row.key) withKey += 1;
  }
  const count = (sql) => Number(db.prepare(sql).get()?.count ?? 0);
  const embeddings = count('SELECT COUNT(*) AS count FROM memory_embeddings');
  const conflictsOpen = count("SELECT COUNT(*) AS count FROM memory_conflicts WHERE status = 'open'");
  const claimsActive = count("SELECT COUNT(*) AS count FROM memory_claims WHERE status = 'active'");
  const decisionsOpen = count("SELECT COUNT(*) AS count FROM decisions WHERE status IN ('open','candidate')");
  const driftOpen = count("SELECT COUNT(*) AS count FROM drift_reports WHERE status IN ('open','waiting_human')");
  return {
    total: rows.length,
    active,
    proposed: byStatus.proposed ?? 0,
    disputed: byStatus.disputed ?? 0,
    stale: byStatus.stale ?? 0,
    superseded: byStatus.superseded ?? 0,
    archived: byStatus.archived ?? 0,
    pinned,
    withSource,
    withKey,
    embeddings,
    conflictsOpen,
    claimsActive,
    decisionsOpen,
    driftOpen,
    conflictRate: active ? conflictsOpen / active : 0,
    staleRate: rows.length ? (byStatus.stale ?? 0) / rows.length : 0,
    byScope,
    byType,
    byStatus,
  };
}
