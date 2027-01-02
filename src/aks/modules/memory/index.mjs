import { configuredPrivatePatterns, transaction } from '../../db.mjs';
import { currentProject, projectById } from '../projects/index.mjs';
import { canMemory } from '../access/index.mjs';
import { rankSemantic, semanticConfig } from '../models/semantic.mjs';
import { assertProposedStatus, isArchivedStatus } from './explicit-status.mjs';
import {
  approxTokens,
  compactText,
  formatDate,
  hashText,
  normalizeText,
  now,
  redact,
  redactDeep,
  slugify,
  toFtsQuery,
  truncate,
} from '../../util.mjs';

export const SCOPES = ['global', 'domain', 'project', 'task', 'agent'];
export const TYPES = ['preference', 'decision', 'fact', 'feedback', 'lesson', 'negative', 'rule', 'reference', 'state'];
export const CHANNELS = ['shared', 'private', 'handoff'];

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

function findExisting(db, { scope, projectId, domain, key, taskId, agentId, channel = 'shared' }) {
  return db.prepare(`
    SELECT * FROM memories
    WHERE scope = ?
      AND COALESCE(project_id, '') = COALESCE(?, '')
      AND COALESCE(domain, '') = COALESCE(?, '')
      AND key = ?
      AND COALESCE(channel, 'shared') = ?
      AND COALESCE(task_id, '') = COALESCE(?, '')
      AND COALESCE(agent_id, '') = COALESCE(?, '')
      AND status IN ('active', 'proposed', 'disputed')
    ORDER BY id DESC LIMIT 1
  `).get(scope, projectId, domain, key, channel, taskId, agentId);
}

export function remember(db, input = {}) {
  const privatePatterns = input.privatePatterns !== undefined ? input.privatePatterns : configuredPrivatePatterns();
  const scope = input.scope || 'project';
  if (!SCOPES.includes(scope)) throw new Error(`Unknown scope: ${scope}`);
  const type = input.type || 'fact';
  if (!TYPES.includes(type)) throw new Error(`Unknown type: ${type}`);
  const channel = input.channel || 'shared';
  if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel: ${channel}`);
  const pinned = input.pinned === true || input.pinned === 1 || input.pinned === '1' ? 1 : 0;

  let project = null;
  if (scope === 'project' || scope === 'task' || (scope === 'agent' && input.project)) {
    project = input.project
      ? projectById(db, input.project)
      : currentProject(db, { cwd: input.cwd, create: input.createProject !== false });
    if (!project) throw new Error('No registered project detected. Run inside a registered project, pass project, or run aks project init --code ABC.');
  }
  const permissionProject = project ?? (input.permissionProjectId ? projectById(db, input.permissionProjectId) : null);

  let domain = input.domain ?? null;
  if (scope === 'domain' && !domain && permissionProject) {
    const domains = JSON.parse(permissionProject.domains || '[]');
    domain = domains[0] ?? null;
  }
  if (scope === 'domain' && !domain) throw new Error('Domain scope requires --domain.');

  const source = input.source || 'cli';
  const trusted = input.trusted === true || !input.agentId || source === 'cli';
  let action = input.replace
    ? 'replace'
    : (input.status === 'proposed' || input.status === 'draft' ? 'draft' : 'create');
  const permission = (act) => canMemory(db, {
    agentId: input.agentId,
    role: input.role ?? null,
    projectId: permissionProject?.id ?? null,
    scope,
    channel,
    action: act,
    source,
    trusted,
  });
  let status = input.status || 'active';
  if (input.agentId && !permission(action)) {
    const sharedRule = scope === 'global' || scope === 'domain';
    const requestedActive = input.status === 'active' || input.status === 'proposed' || input.status === 'draft';
    if (action === 'create' && sharedRule && !input.status && permission('draft')) {
      action = 'draft';
      status = 'proposed';
    } else if (action === 'draft' && !permission('draft')) {
      throw new Error(`Access denied: agent ${input.agentId} cannot draft ${scope}/${channel}`);
    } else if (action === 'create' && sharedRule && permission('draft') && !requestedActive) {
      action = 'draft';
      status = 'proposed';
    } else {
      throw new Error(`Access denied: agent ${input.agentId} cannot ${action} ${scope}/${channel}`);
    }
  }
  if (input.status === 'draft') status = 'proposed';

  const body = redact(normalizeText(input.text ?? input.body), privatePatterns);
  if (!body) throw new Error('Memory text is empty.');
  const rawKey = normalizeText(input.key);
  const key = rawKey ? redact(rawKey, privatePatterns) : `auto.${hashText(body).slice(0, 12)}`;
  const title = input.title ? compactText(redact(input.title, privatePatterns), 90) : titleFrom(body);
  const hash = hashText(body);
  const confidence = clamp(input.confidence ?? 0.8);
  const rawSourceRef = input.sourceRef || input['source-ref'] || null;
  const sourceRef = rawSourceRef == null ? null : redact(rawSourceRef, privatePatterns);
  const timestamp = now();
  const expiresAt = expiry(input.expires);
  const taskId = scope === 'task' ? input.taskId ?? null : null;
  const agentId = scope === 'agent' || channel === 'private' ? input.agentId ?? null : null;
  if (channel === 'private' && !agentId) throw new Error('Private channel requires agent identity');
  const requestHash = hashText(JSON.stringify({
    scope, projectId: project?.id ?? null, domain, type, key, title, body, confidence,
    status, source, sourceRef, expiresAt, taskId, agentId, replace: !!input.replace,
    expectedRevision: input.expectedRevision ?? null, metadata: input.metadata ?? null, channel, pinned,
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
    const existing = findExisting(db, { scope, projectId: project?.id ?? null, domain, key, taskId, agentId, channel });
    if (input.expectedRevision !== undefined && existing?.revision !== input.expectedRevision) {
      throw new Error('Revision conflict: read the current record before replacing');
    }

    if (existing && existing.hash === hash) {
      db.prepare(`
        UPDATE memories SET evidence_count = evidence_count + 1, updated_at = ?,
          verified_at = CASE WHEN status = 'active' THEN ? ELSE verified_at END,
          confidence = MAX(confidence, ?), pinned = MAX(pinned, ?)
        WHERE id = ?
      `).run(timestamp, timestamp, confidence, pinned, existing.id);
      addEvent(db, existing.id, 'reinforced', input.actor || 'cli');
      return finish({ action: 'reinforced', memory: db.prepare('SELECT * FROM memories WHERE id = ?').get(existing.id) });
    }

    if (existing && input.replace) {
      const claim = activeClaim(db, existing.id, timestamp);
      const claimOwner = input.agentId ? String(input.agentId).trim() : null;
      if (claim && claim.agent_id !== claimOwner) {
        throw new Error(`Memory m_${existing.id} is claimed by ${claim.agent_id} until ${new Date(claim.expires_at).toISOString()}`);
      }
      saveVersion(db, existing, input.actor || 'cli', 'replaced');
      db.prepare(`
        UPDATE memories SET
          title = ?, body = ?, hash = ?, confidence = ?, status = 'active', evidence_count = evidence_count + 1,
          source = ?, source_ref = ?, updated_at = ?, verified_at = ?, expires_at = ?, revision = revision + 1, metadata = ?,
          channel = ?, pinned = ?, agent_id = ?
        WHERE id = ?
      `).run(title, body, hash, confidence, source, sourceRef, timestamp, timestamp, expiresAt, input.metadata ? JSON.stringify(redactDeep(input.metadata, privatePatterns)) : existing.metadata, channel, pinned, agentId, existing.id);
      addEvent(db, existing.id, 'replaced', input.actor || 'cli', input.note == null ? null : redact(input.note, privatePatterns));
      return finish({ action: 'replaced', memory: db.prepare('SELECT * FROM memories WHERE id = ?').get(existing.id), replaced: existing.id });
    }

    const insertStatus = existing ? 'proposed' : status;
    const result = db.prepare(`
      INSERT INTO memories(scope, project_id, domain, type, key, title, body, status, confidence, evidence_count,
        source, source_ref, created_at, updated_at, verified_at, expires_at, supersedes_id, hash, metadata, task_id, agent_id,
        channel, pinned)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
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
      input.metadata ? JSON.stringify(redactDeep(input.metadata, privatePatterns)) : null,
      taskId,
      agentId,
      channel,
      pinned,
    );
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(Number(result.lastInsertRowid));
    if (existing) {
      db.prepare(`
        INSERT INTO memory_conflicts(scope, project_id, task_id, key, left_id, right_id, kind, status, created_at)
        VALUES(?,?,?,?,?,?,?,'open',?)
      `).run(scope, project?.id ?? existing.project_id ?? null, taskId ?? existing.task_id ?? null, key, existing.id, memory.id, 'same_key', timestamp);
    }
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
  const marks = `${memory.pinned ? 'pinned ' : ''}${memory.channel && memory.channel !== 'shared' ? `${memory.channel} ` : ''}`;
  const head = `m_${memory.id} ${marks}${memory.scope}/${memory.type} ${formatDate(memory.updated_at)} conf ${Number(memory.confidence).toFixed(2)} key=${memory.key}`;
  if (brief) return `${head} — ${memory.title}`;
  const source = memory.source ? `\n  source: ${memory.source}${memory.source_ref ? ` ${memory.source_ref}` : ''}` : '';
  return `${head}\n  ${memory.title}${memory.body && memory.body !== memory.title ? ` — ${compactText(memory.body, 220)}` : ''}${source}`;
}

// Single private ranking/card/budget engine shared by owner recall and bound recall.
// Admission for every candidate SQL path comes from the caller's fixed predicate.
function runRecallEngine(db, {
  project,
  input,
  clauses,
  args,
  filters,
  filterArgs,
  scopeBound = false,
  alwaysShowTotal = false,
}) {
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
    `).all(fts, ...filterArgs, ...args);
  } else {
    rows = db.prepare(`
      SELECT m.*, 0 AS rank
      FROM memories m
      WHERE ${filters.join(' AND ')}
        AND (${clauses.join(' OR ')})
      ORDER BY m.updated_at DESC
    `).all(...filterArgs, ...args);
  }

  const allowRow = scopeBound ? () => true : (row) => {
    if (typeof input.visible === 'function' && !input.visible(row)) return false;
    if (!input.agentId && !input.role) return true;
    return canMemory(db, {
      agentId: input.agentId ?? null,
      role: input.role ?? null,
      projectId: row.project_id ?? project?.id ?? null,
      scope: row.scope,
      channel: row.channel ?? 'shared',
      action: 'read',
      source: input.source ?? null,
      trusted: input.trusted === true,
    });
  };
  rows = rows.filter(allowRow);

  if (input.semanticConfig) {
    const conf = semanticConfig(input.semanticConfig);
    if (conf.enabled && conf.cmd && String(input.query ?? '').trim()) {
      try {
        const candidates = db.prepare(`
          SELECT m.* FROM memories m
          WHERE ${filters.join(' AND ')}
            AND (${clauses.join(' OR ')})
          ORDER BY m.updated_at DESC
        `).all(...filterArgs, ...args).filter(allowRow);
        const scores = rankSemantic(db, input.query, candidates, { semantic: conf });
        const byId = new Map(rows.map((row) => [row.id, row]));
        for (const candidate of candidates) {
          const score = scores.get(candidate.id);
          if (score === undefined) continue;
          let row = byId.get(candidate.id);
          if (!row) {
            row = candidate;
            row.rank = 0;
            rows.push(row);
            byId.set(row.id, row);
          }
          row._semantic = score;
        }
      } catch { /* optional semantic provider must not break recall */ }
    }
  }
  const nowMs = now();
  const scopeBoost = { task: 1.0, project: 0.95, domain: 0.6, global: 0.35, agent: 0.4 };
  for (const row of rows) {
    const ageDays = Math.max(0, (nowMs - row.updated_at) / 86400000);
    const recency = 0.25 * Math.exp(-ageDays / 180);
    const evidence = 0.05 * Math.log1p(row.evidence_count ?? 1);
    row._score = (-Number(row.rank) || 0) + (scopeBoost[row.scope] ?? 0) + Number(row.confidence) * 0.4 + recency + evidence
      + (row._semantic ? row._semantic * 2.5 : 0);
  }
  rows.sort((a, b) => b._score - a._score);

  const rawMaxTokens = Number(input.maxTokens ?? 600);
  const unlimitedTokens = !Number.isFinite(rawMaxTokens) || rawMaxTokens <= 0;
  const maxTokens = unlimitedTokens ? Number.POSITIVE_INFINITY : rawMaxTokens;
  const total = rows.length;
  const items = [];
  let tokens = 0;
  for (const row of rows) {
    if (items.length >= limit) break;
    if (!unlimitedTokens && tokens >= maxTokens) break;
    const rendered = card(row, { brief: input.brief });
    const cost = approxTokens(rendered) + 1;
    if (!unlimitedTokens && tokens + cost > maxTokens) continue;
    items.push(row);
    tokens += cost;
  }

  const baseText = items.length ? items.map((row) => card(row, { brief: input.brief })).join('\n') : 'Nothing found.';
  const truncated = items.length < total;
  // Owner recall omits the total footer when nothing was trimmed; bound recall
  // always reports admitted totals so callers can verify the project/shared scope.
  const text = truncated
    ? `${baseText}\n\n(показано ${items.length} из ${total}; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)`
    : alwaysShowTotal && total > 0
      ? `${baseText}\n\n(показано ${items.length} из ${total})`
      : baseText;

  return {
    items,
    total,
    project,
    query: input.query ?? '',
    text,
    tokens,
  };
}

function recallFilters(input) {
  const statuses = input.includeProposed ? "('active', 'proposed', 'disputed')" : "('active')";
  const filters = [
    `m.status IN ${statuses}`,
    '(m.expires_at IS NULL OR m.expires_at > ?)',
    "(COALESCE(m.channel, 'shared') <> 'private' OR m.agent_id = ?)",
  ];
  const filterArgs = [now(), input.agentId ?? null];
  if (input.type) {
    filters.push('m.type = ?');
    filterArgs.push(input.type);
  }
  if (input.includeStale) {
    // Explicitly requested stale records are still filtered by status above.
  }
  return { filters, filterArgs };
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

  const { filters, filterArgs } = recallFilters(input);
  return runRecallEngine(db, { project, input, clauses, args, filters, filterArgs });
}

// Internal non-package entry for the frozen local stdio bound-recall adapter.
// Exact registered project ID only; no cwd/name/path/global fallback, no caller
// admission parameters. The project/shared predicate is fixed here for all
// three candidate SQL paths before any JS ranking, semantic scoring or budget.
export function recallProjectSharedCore(db, projectId, input = {}) {
  if (typeof projectId !== "string" || !projectId.trim()) throw new Error("Registered project ID binding is required");
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
  if (!project) throw new Error("Registered project ID binding is required");

  const clauses = ["(m.project_id = ? AND m.scope = 'project' AND m.channel = 'shared')"];
  const args = [project.id];
  const filters = [
    "m.status = 'active'",
    "(m.expires_at IS NULL OR m.expires_at > ?)",
  ];
  const filterArgs = [now()];
  const scopedInput = {
    query: input.query,
    brief: input.brief,
    limit: input.limit,
    maxTokens: input.maxTokens,
    semanticConfig: input.semanticConfig,
  };
  return runRecallEngine(db, { project, input: scopedInput, clauses, args, filters, filterArgs, scopeBound: true, alwaysShowTotal: true });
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

export function forgetMemory(db, id, {
  actor = 'cli',
  note = null,
  expectedRevision,
  agentId = null,
  role = null,
  source = null,
  trusted = false,
} = {}) {
  return transaction(db, () => {
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
    if (!memory) return null;
    if (agentId && !canMemory(db, {
      agentId,
      role,
      projectId: memory.project_id ?? null,
      scope: memory.scope,
      channel: memory.channel ?? 'shared',
      action: 'forget',
      source,
      trusted,
    })) {
      throw new Error(`Access denied: agent ${agentId} cannot forget ${memory.scope}/${memory.channel ?? 'shared'}`);
    }
    if (expectedRevision !== undefined && memory.revision !== expectedRevision) throw new Error('Revision conflict');
    if (isArchivedStatus(memory.status)) return memory;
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
    assertProposedStatus(memory.status);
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
    db.prepare(`
      UPDATE memory_conflicts SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = ?
      WHERE status = 'open' AND (left_id = ? OR right_id = ?)
    `).run(accept ? 'accepted' : 'rejected', actor, now(), id, id);
    return db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
  });
}

export function listConflicts(db, { all = false, projectId = null, taskId = null } = {}) {
  const filters = [];
  const args = [];
  if (!all) filters.push("c.status = 'open'");
  if (projectId) { filters.push('c.project_id = ?'); args.push(projectId); }
  if (taskId) { filters.push('c.task_id = ?'); args.push(taskId); }
  return db.prepare(`
    SELECT c.*, l.title AS left_title, r.title AS right_title
    FROM memory_conflicts c
    LEFT JOIN memories l ON l.id = c.left_id
    LEFT JOIN memories r ON r.id = c.right_id
    ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
    ORDER BY c.id DESC
  `).all(...args);
}

export function activeClaim(db, memoryId, at = now()) {
  return db.prepare("SELECT * FROM memory_claims WHERE memory_id = ? AND status = 'active' AND expires_at > ? ORDER BY id DESC LIMIT 1")
    .get(memoryId, at) ?? null;
}

export function claimMemory(db, memoryId, { agentId, ttlMinutes = 15, ttlMs = null, actor } = {}) {
  const owner = String(agentId ?? '').trim();
  if (!owner) throw new Error('Agent identity is required to claim memory (--agent-id)');
  return transaction(db, () => {
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(memoryId);
    if (!memory) throw new Error(`Memory not found: m_${memoryId}`);
    const ts = now();
    const latest = db.prepare("SELECT * FROM memory_claims WHERE memory_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(memoryId);
    if (latest && latest.expires_at <= ts) {
      db.prepare("UPDATE memory_claims SET status = 'expired', updated_at = ? WHERE id = ?").run(ts, latest.id);
    }
    const current = latest && latest.expires_at > ts ? latest : null;
    if (current && current.agent_id !== owner) {
      return { action: 'conflict', claim: current, owner: current.agent_id, memory };
    }
    const ttl = ttlMs !== null && ttlMs !== undefined ? Number(ttlMs) : Math.max(1, Number(ttlMinutes) || 15) * 60000;
    const expiresAt = ts + Math.max(1, Number(ttl) || 60000);
    if (current) {
      db.prepare('UPDATE memory_claims SET expires_at = ?, updated_at = ? WHERE id = ?').run(expiresAt, ts, current.id);
      const claim = db.prepare('SELECT * FROM memory_claims WHERE id = ?').get(current.id);
      addEvent(db, memoryId, 'claim-renewed', actor ?? owner, `until ${expiresAt}`);
      return { action: 'renewed', claim, owner, memory };
    }
    const inserted = db.prepare(`
      INSERT INTO memory_claims(memory_id, agent_id, status, expires_at, created_at, updated_at)
      VALUES(?,?,'active',?,?,?)
    `).run(memoryId, owner, expiresAt, ts, ts);
    const claim = db.prepare('SELECT * FROM memory_claims WHERE id = ?').get(Number(inserted.lastInsertRowid));
    addEvent(db, memoryId, 'claimed', actor ?? owner, `until ${expiresAt}`);
    return { action: 'claimed', claim, owner, memory };
  });
}

export function releaseMemory(db, memoryId, { agentId, force = false, actor } = {}) {
  const owner = String(agentId ?? '').trim();
  if (!owner && !force) throw new Error('Agent identity is required to release memory (--agent-id)');
  return transaction(db, () => {
    const memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(memoryId);
    if (!memory) throw new Error(`Memory not found: m_${memoryId}`);
    const ts = now();
    const current = db.prepare("SELECT * FROM memory_claims WHERE memory_id = ? AND status = 'active' ORDER BY id DESC LIMIT 1").get(memoryId);
    if (!current) return { action: 'none', memory };
    if (current.expires_at <= ts) {
      db.prepare("UPDATE memory_claims SET status = 'expired', updated_at = ? WHERE id = ?").run(ts, current.id);
      return { action: 'expired', claim: { ...current, status: 'expired' }, memory };
    }
    if (!force && current.agent_id !== owner) {
      return { action: 'conflict', claim: current, owner: current.agent_id, memory };
    }
    db.prepare("UPDATE memory_claims SET status = 'released', updated_at = ? WHERE id = ?").run(ts, current.id);
    const claim = db.prepare('SELECT * FROM memory_claims WHERE id = ?').get(current.id);
    addEvent(db, memoryId, 'released', actor ?? owner ?? 'system', null);
    return { action: 'released', claim, memory };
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
