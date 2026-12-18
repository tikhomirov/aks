import { transaction } from './db.mjs';
import { currentProject, projectById } from './project.mjs';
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

export const SCOPES = ['global', 'domain', 'project', 'task', 'agent'];
export const TYPES = ['preference', 'decision', 'fact', 'feedback', 'lesson', 'negative', 'rule', 'reference', 'state'];

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, Number(value)));
}

function titleFrom(body) {
  const first = normalizeText(body).split(/(?<=[.!?])\s+/)[0] ?? body;
  return compactText(first, 90) || 'No title';
}

function expiry(value) {
  if (!value) return null;
  if (typeof value === 'number') return value;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function saveVersion(db, memory, actor, note) {
  db.prepare(`
    INSERT INTO memory_versions(memory_id, revision, title, body, status, confidence, source, source_ref, changed_at, changed_by, note)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(memory.id, memory.revision, memory.title, memory.body, memory.status, memory.confidence, memory.source, memory.source_ref, now(), actor, note ?? null);
}

function addEvent(db, memoryId, action, actor, note = null) {
  db.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
    .run(memoryId, action, actor, note, now());
}

function findExisting(db, { scope, projectId, domain, key, taskId, agentId }) {
  return db.prepare(`
    SELECT * FROM memories
    WHERE scope = ?
      AND COALESCE(project_id, '') = COALESCE(?, '')
      AND COALESCE(domain, '') = COALESCE(?, '')
      AND key = ?
      AND COALESCE(task_id, '') = COALESCE(?, '')
      AND COALESCE(agent_id, '') = COALESCE(?, '')
      AND status IN ('active', 'proposed', 'disputed')
    ORDER BY id DESC LIMIT 1
  `).get(scope, projectId, domain, key, taskId, agentId);
}

export function remember(db, input = {}) {
  const scope = input.scope || 'project';
  if (!SCOPES.includes(scope)) throw new Error(`Unknown scope: ${scope}`);
  const type = input.type || 'fact';
  if (!TYPES.includes(type)) throw new Error(`Unknown type: ${type}`);

  let project = null;
  if (scope === 'project' || scope === 'task' || (scope === 'agent' && input.project)) {
    project = input.project
      ? projectById(db, input.project)
      : currentProject(db, { cwd: input.cwd, create: input.createProject !== false });
    if (!project) throw new Error('No registered project detected. Run inside a registered project, pass project, or run aks project init --code ABC.');
  }

  let domain = input.domain ?? null;
  if (scope === 'domain' && !domain && project) {
    const domains = JSON.parse(project.domains || '[]');
    domain = domains[0] ?? null;
  }
  if (scope === 'domain' && !domain) throw new Error('Domain scope requires --domain.');

  const body = redact(normalizeText(input.text ?? input.body));
  if (!body) throw new Error('Memory text is empty.');
  const key = normalizeText(input.key) || `auto.${hashText(body).slice(0, 12)}`;
  const title = input.title ? compactText(redact(input.title), 90) : titleFrom(body);
  const hash = hashText(body);
  const confidence = clamp(input.confidence ?? 0.8);
  const status = input.status || 'active';
  const source = input.source || 'cli';
  const sourceRef = input.sourceRef || input['source-ref'] || null;
  const timestamp = now();
  const expiresAt = expiry(input.expires);
  const taskId = scope === 'task' ? input.taskId ?? null : null;
  const agentId = scope === 'agent' ? input.agentId ?? null : null;
  const requestHash = hashText(JSON.stringify({
    scope, projectId: project?.id ?? null, domain, type, key, title, body, confidence,
    status, source, sourceRef, expiresAt, taskId, agentId, replace: !!input.replace,
    expectedRevision: input.expectedRevision ?? null, metadata: input.metadata ?? null,
  }));

  return transaction(db, () => {
    if (input.operationId) {
      const previous = db.prepare('SELECT * FROM memory_operations WHERE id = ?').get(input.operationId);
      if (previous) {
        if (previous.request_hash !== requestHash) throw new Error('Operation ID already used with a different request');
        return JSON.parse(previous.result);
      }
    }
    const finish = (result) => {
      const plain = { ...result, memory: { ...result.memory } };
      if (input.operationId) {
        db.prepare('INSERT INTO memory_operations(id, request_hash, result, created_at) VALUES(?,?,?,?)')
          .run(input.operationId, requestHash, JSON.stringify(plain), timestamp);
      }
      return plain;
    };
    const existing = findExisting(db, { scope, projectId: project?.id ?? null, domain, key, taskId, agentId });
    if (input.expectedRevision !== undefined && existing?.revision !== input.expectedRevision) {
      throw new Error('Revision conflict: read the current record before replacing');
    }

    if (existing && existing.hash === hash) {
      db.prepare(`
        UPDATE memories SET evidence_count = evidence_count + 1, updated_at = ?, verified_at = CASE WHEN status = 'active' THEN ? ELSE verified_at END, confidence = MAX(confidence, ?)
        WHERE id = ?
      `).run(timestamp, timestamp, confidence, existing.id);
      addEvent(db, existing.id, 'reinforced', input.actor || 'cli');
      return finish({ action: 'reinforced', memory: db.prepare('SELECT * FROM memories WHERE id = ?').get(existing.id) });
    }

    if (existing && input.replace) {
      saveVersion(db, existing, input.actor || 'cli', 'replaced');
      db.prepare(`
        UPDATE memories SET
          title = ?, body = ?, hash = ?, confidence = ?, status = 'active', evidence_count = evidence_count + 1,
          source = ?, source_ref = ?, updated_at = ?, verified_at = ?, expires_at = ?, revision = revision + 1, metadata = ?
        WHERE id = ?
      `).run(title, body, hash, confidence, source, sourceRef, timestamp, timestamp, expiresAt, input.metadata ? JSON.stringify(input.metadata) : existing.metadata, existing.id);
      addEvent(db, existing.id, 'replaced', input.actor || 'cli', input.note ?? null);
      return finish({ action: 'replaced', memory: db.prepare('SELECT * FROM memories WHERE id = ?').get(existing.id), replaced: existing.id });
    }

    const insertStatus = existing ? 'proposed' : status;
    const result = db.prepare(`
      INSERT INTO memories(scope, project_id, domain, type, key, title, body, status, confidence, evidence_count,
        source, source_ref, created_at, updated_at, verified_at, expires_at, supersedes_id, hash, metadata, task_id, agent_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      scope,
      project?.id ?? null,
      domain,
      type,
      key,
      title,
      body,
      insertStatus,
      confidence,
      existing ? 2 : 1,
      source,
      sourceRef,
      timestamp,
      timestamp,
      insertStatus === 'active' ? timestamp : null,
      expiresAt,
      existing?.id ?? null,
      hash,
      input.metadata ? JSON.stringify(input.metadata) : null,
      taskId,
      agentId,
    );
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(Number(result.lastInsertRowid));
    addEvent(db, memory.id, existing ? 'conflict' : 'created', input.actor || 'cli', existing ? `supersedes ${existing.id}` : null);
    return finish({ action: existing ? 'conflict' : 'created', memory, conflictWith: existing?.id ?? null });
  });
}

function scopeClause(scope, project, domains, allProjects, input) {
  if (scope === 'global') return { sql: "m.scope = 'global'", args: [] };
  if (scope === 'project') {
    if (allProjects) return { sql: "m.scope = 'project'", args: [] };
    if (!project) return null;
    return { sql: "(m.scope = 'project' AND m.project_id = ?)", args: [project.id] };
  }
  if (scope === 'task') {
    if (!project) return null;
    return { sql: "(m.scope = 'task' AND m.project_id = ? AND m.task_id IS ?)", args: [project.id, input.taskId ?? null] };
  }
  if (scope === 'agent') {
    return { sql: "(m.scope = 'agent' AND m.agent_id IS ? AND m.project_id IS ?)", args: [input.agentId ?? null, project?.id ?? null] };
  }
  if (scope === 'domain') {
    if (!domains.length) return null;
    const placeholders = domains.map(() => '?').join(', ');
    return { sql: `(m.scope = 'domain' AND m.domain IN (${placeholders}))`, args: domains };
  }
  return null;
}

function card(memory, { brief = false } = {}) {
  const head = `m_${memory.id} ${memory.scope}/${memory.type} ${formatDate(memory.updated_at)} conf ${Number(memory.confidence).toFixed(2)} key=${memory.key}`;
  if (brief) return `${head} — ${memory.title}`;
  const source = memory.source ? `\n  source: ${memory.source}${memory.source_ref ? ` ${memory.source_ref}` : ''}` : '';
  return `${head}\n  ${memory.title}${memory.body && memory.body !== memory.title ? ` — ${compactText(memory.body, 220)}` : ''}${source}`;
}

export function recall(db, input = {}) {
  const project = input.project === 'all'
    ? null
    : (input.project ? projectById(db, input.project) : currentProject(db, { cwd: input.cwd, create: false, touch: false }));
  const allProjects = input.allProjects || input.project === 'all';
  const projectDomains = project ? JSON.parse(project.domains || '[]') : [];
  const domains = input.domain ? String(input.domain).split(',').map((v) => slugify(v)).filter(Boolean) : projectDomains;

  let scopes;
  if (input.scope) {
    scopes = String(input.scope).split(',').map((s) => s.trim()).filter(Boolean);
    for (const scope of scopes) {
      if (!SCOPES.includes(scope)) throw new Error(`Unknown scope: ${scope}`);
    }
  } else {
    scopes = ['project', 'task', 'domain', 'global'];
  }

  const clauses = [];
  const args = [];
  for (const scope of scopes) {
    const part = scopeClause(scope, project, domains, allProjects, input);
    if (part) {
      clauses.push(part.sql);
      args.push(...part.args);
    }
  }
  if (clauses.length === 0) return { items: [], project, query: input.query ?? '', text: 'Nothing found.' };

  const statuses = input.includeProposed ? "('active', 'proposed', 'disputed')" : "('active')";
  const filters = [`m.status IN ${statuses}`, '(m.expires_at IS NULL OR m.expires_at > ?)'];
  const filterArgs = [now()];
  if (input.type) {
    filters.push('m.type = ?');
    filterArgs.push(input.type);
  }
  if (input.includeStale) {
    // Explicitly requested stale records are still filtered by status above.
  }

  const fts = toFtsQuery(input.query);
  const limit = Math.max(1, Math.min(50, Number(input.limit ?? 5)));
  let rows;
  if (fts) {
    rows = db.prepare(`
      SELECT m.*, bm25(memory_fts) AS rank
      FROM memory_fts
      JOIN memories m ON m.id = memory_fts.rowid
      WHERE memory_fts MATCH ?
        AND ${filters.join(' AND ')}
        AND (${clauses.join(' OR ')})
      LIMIT 100
    `).all(fts, ...filterArgs, ...args);
  } else {
    rows = db.prepare(`
      SELECT m.*, 0 AS rank
      FROM memories m
      WHERE ${filters.join(' AND ')}
        AND (${clauses.join(' OR ')})
      ORDER BY m.updated_at DESC
      LIMIT 100
    `).all(...filterArgs, ...args);
  }

  const nowMs = now();
  const scopeBoost = { task: 1.0, project: 0.95, domain: 0.6, global: 0.35, agent: 0.4 };
  for (const row of rows) {
    const ageDays = Math.max(0, (nowMs - row.updated_at) / 86400000);
    const recency = 0.25 * Math.exp(-ageDays / 180);
    const evidence = 0.05 * Math.log1p(row.evidence_count ?? 1);
    row._score = (-Number(row.rank) || 0) + (scopeBoost[row.scope] ?? 0) + Number(row.confidence) * 0.4 + recency + evidence;
  }
  rows.sort((a, b) => b._score - a._score);

  const maxTokens = Number(input.maxTokens ?? 600);
  const items = [];
  let tokens = 0;
  for (const row of rows) {
    if (items.length >= limit) break;
    const rendered = card(row, { brief: input.brief });
    const cost = approxTokens(rendered) + 1;
    if (items.length > 0 && tokens + cost > maxTokens) break;
    items.push(row);
    tokens += cost;
  }

  return {
    items,
    project,
    query: input.query ?? '',
    text: items.length ? items.map((row) => card(row, { brief: input.brief })).join('\n') : 'Nothing found.',
    tokens,
  };
}

export function getMemory(db, id) {
  const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  if (!memory) return null;
  const versions = db.prepare('SELECT revision, changed_at, changed_by, note FROM memory_versions WHERE memory_id = ? ORDER BY revision DESC').all(id);
  const links = db.prepare(`
    SELECT l.relation, m.id, m.title, m.scope
    FROM memory_links l JOIN memories m ON m.id = l.to_id
    WHERE l.from_id = ?
    UNION ALL
    SELECT l.relation, m.id, m.title, m.scope
    FROM memory_links l JOIN memories m ON m.id = l.from_id
    WHERE l.to_id = ?
  `).all(id, id);
  return { ...memory, metadata: memory.metadata ? JSON.parse(memory.metadata) : null, versions, links };
}

export function forgetMemory(db, id, { actor = 'cli', note = null, expectedRevision } = {}) {
  return transaction(db, () => {
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
    if (!memory) return null;
    if (expectedRevision !== undefined && memory.revision !== expectedRevision) throw new Error('Revision conflict');
    saveVersion(db, memory, actor, note ?? 'forget');
    db.prepare("UPDATE memories SET status = 'archived', updated_at = ?, revision = revision + 1 WHERE id = ?").run(now(), id);
    addEvent(db, id, 'archived', actor, note);
    return db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  });
}

export function resolveMemory(db, id, { accept = true, actor = 'user' } = {}) {
  return transaction(db, () => {
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
    if (!memory) return null;
    const old = memory.supersedes_id ? db.prepare('SELECT * FROM memories WHERE id = ?').get(memory.supersedes_id) : null;
    if (accept) {
      if (old && old.status === 'active') {
        saveVersion(db, old, actor, 'superseded');
        db.prepare("UPDATE memories SET status = 'superseded', updated_at = ? WHERE id = ?").run(now(), old.id);
        addEvent(db, old.id, 'superseded', actor, `by ${id}`);
      }
      db.prepare("UPDATE memories SET status = 'active', verified_at = ?, updated_at = ?, confidence = MAX(confidence, 0.8) WHERE id = ?").run(now(), now(), id);
      addEvent(db, id, 'accepted', actor);
    } else {
      db.prepare("UPDATE memories SET status = 'archived', updated_at = ? WHERE id = ?").run(now(), id);
      addEvent(db, id, 'rejected', actor);
    }
    return db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  });
}

export function feedbackMemory(db, id, { helpful = true, actor = 'cli' } = {}) {
  return transaction(db, () => {
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
    if (!memory) return null;
    const confidence = helpful
      ? Math.min(1, Number(memory.confidence) + 0.03)
      : Math.max(0, Number(memory.confidence) - 0.12);
    const failures = Number(memory.failure_count ?? 0) + (helpful ? 0 : 1);
    const status = !helpful && failures >= 2 ? 'disputed' : memory.status;
    db.prepare(`
      UPDATE memories SET evidence_count = evidence_count + 1, confidence = ?, status = ?, updated_at = ?
      WHERE id = ?
    `).run(confidence, status, now(), id);
    if (helpful) db.prepare('UPDATE memories SET success_count = COALESCE(success_count, 0) + 1 WHERE id = ?').run(id);
    addEvent(db, id, helpful ? 'helpful' : 'wrong', actor);
    return db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  });
}

export function memoryStats(db) {
  const byScope = db.prepare('SELECT scope, status, COUNT(*) AS count FROM memories GROUP BY scope, status ORDER BY scope, status').all();
  const total = db.prepare('SELECT COUNT(*) AS count FROM memories').get().count;
  return { total, byScope };
}

export function recentMemories(db, { limit = 10, project = null } = {}) {
  if (project) {
    return db.prepare("SELECT * FROM memories WHERE project_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT ?").all(project.id, limit);
  }
  return db.prepare("SELECT * FROM memories WHERE status = 'active' ORDER BY updated_at DESC LIMIT ?").all(limit);
}

export function formatMemory(memory, { brief = false, full = false } = {}) {
  const head = `m_${memory.id} ${memory.scope}/${memory.type} ${formatDate(memory.updated_at)} conf ${Number(memory.confidence).toFixed(2)} key=${memory.key}`;
  if (brief) return `${head} — ${memory.title}`;
  const lines = [head, memory.title];
  if (full) {
    if (memory.body && memory.body !== memory.title) lines.push('', memory.body);
    lines.push('', `source: ${memory.source ?? '—'}${memory.source_ref ? ` ${memory.source_ref}` : ''}`);
    lines.push(`status: ${memory.status}; evidence: ${memory.evidence_count}; revision: ${memory.revision}`);
    if (memory.expires_at) lines.push(`expires: ${formatDate(memory.expires_at)}`);
    if (memory.versions?.length) lines.push(`versions: ${memory.versions.length}`);
  } else if (memory.body && memory.body !== memory.title) {
    lines.push(truncate(memory.body, 400));
  }
  return lines.join('\n');
}
