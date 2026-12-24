import { remember } from '../memory/index.mjs';
import { transaction } from '../../db.mjs';
import { compactText, now } from '../../util.mjs';

function normalizeOptions(options) {
  const raw = Array.isArray(options) ? options : String(options ?? '').split('|');
  return raw
    .map((entry) => String(entry).trim())
    .filter(Boolean)
    .map((entry, index) => {
      const [label, ...rest] = entry.split('::');
      return {
        idx: index + 1,
        label: label.trim(),
        description: rest.join('::').trim() || null,
        tradeoffs: null,
      };
    })
    .filter((entry) => entry.label);
}

function getDecisionRow(db, memoryId) {
  const row = db.prepare(`
    SELECT d.*, m.key, m.title, m.body, m.status AS memory_status, m.revision AS memory_revision
    FROM decisions d JOIN memories m ON m.id = d.memory_id
    WHERE d.memory_id = ?
  `).get(memoryId);
  if (!row) return null;
  const options = db.prepare('SELECT idx, label, description, tradeoffs, chosen FROM decision_options WHERE decision_memory_id = ? ORDER BY idx').all(memoryId);
  return { ...row, options };
}

export function createDecision(db, {
  project = null,
  scope = 'project',
  key,
  title,
  context = null,
  text = null,
  options = [],
  blocking = false,
  agentId = null,
  actor = 'cli',
} = {}) {
  if (scope !== 'project' && scope !== 'global') throw new Error('Decision scope must be project or global');
  if (scope === 'project' && !project) throw new Error('Project context is required for a project decision');
  const rawKey = String(key ?? '').trim();
  if (!rawKey) throw new Error('Decision key is required (--key)');
  const decisionTitle = String(title ?? '').trim();
  if (!decisionTitle) throw new Error('Decision title is required (--title)');
  const normalizedOptions = normalizeOptions(options);
  if (!normalizedOptions.length) throw new Error('At least one decision option is required (--options "A|B")');
  return transaction(db, () => {
    const result = remember(db, {
      scope,
      project: project?.id,
      type: 'decision',
      key: `decision.${rawKey}`,
      title: decisionTitle,
      text: text ?? decisionTitle,
      status: 'active',
      source: 'decision',
      sourceRef: rawKey,
      metadata: { kind: 'decision', context },
      agentId,
      actor,
    });
    const memoryId = result.memory.id;
    const ts = now();
    db.prepare(`
      INSERT INTO decisions(memory_id, project_id, status, blocking, context, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?)
    `).run(memoryId, project?.id ?? null, 'open', blocking ? 1 : 0, context, ts, ts);
    const insertOption = db.prepare('INSERT INTO decision_options(decision_memory_id, idx, label, description, tradeoffs) VALUES(?,?,?,?,?)');
    for (const option of normalizedOptions) {
      insertOption.run(memoryId, option.idx, option.label, option.description, option.tradeoffs);
    }
    return { memory: result.memory, decision: getDecisionRow(db, memoryId) };
  });
}

export function openBlockingDecisions(db, projectId) {
  if (!projectId) return [];
  return db.prepare(`
    SELECT d.memory_id, d.project_id, d.status, d.blocking, d.context, m.title, m.body, m.revision
    FROM decisions d JOIN memories m ON m.id = d.memory_id
    WHERE d.status = 'open' AND d.blocking = 1 AND (d.project_id = ? OR d.project_id IS NULL)
    ORDER BY d.memory_id
  `).all(projectId);
}

export function blockingDecisionMessages(decisions = []) {
  return decisions.map((decision) => (
    `Blocked by open blocking decision m_${decision.memory_id}: ${decision.title}. `
    + `Resolve it with: aks decision resolve m_${decision.memory_id} --choice N --rationale "<reason>"`
  ));
}

export function listDecisions(db, { status = null, projectId = null } = {}) {
  const filters = [];
  const args = [];
  if (status && status !== 'all') { filters.push('d.status = ?'); args.push(status); }
  if (projectId) { filters.push('d.project_id = ?'); args.push(projectId); }
  const rows = db.prepare(`
    SELECT d.memory_id FROM decisions d
    ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
    ORDER BY d.updated_at DESC
  `).all(...args);
  return rows.map((row) => getDecisionRow(db, row.memory_id)).filter(Boolean);
}

export function resolveDecision(db, memoryId, { choice, rationale, actor = 'cli' } = {}) {
  return transaction(db, () => {
    const decision = getDecisionRow(db, memoryId);
    if (!decision) throw new Error(`Decision not found: m_${memoryId}`);
    if (decision.status !== 'open' && decision.status !== 'candidate') throw new Error(`Decision m_${memoryId} is ${decision.status}`);
    const idx = Number(choice);
    if (!Number.isInteger(idx) || !decision.options.some((option) => option.idx === idx)) {
      throw new Error(`Choice must be one of: ${decision.options.map((option) => option.idx).join(', ')}`);
    }
    const reason = String(rationale ?? '').trim();
    if (!reason) throw new Error('Decision rationale is required (--rationale)');
    const ts = now();
    db.prepare("UPDATE decision_options SET chosen = CASE WHEN idx = ? THEN 1 ELSE 0 END WHERE decision_memory_id = ?").run(idx, memoryId);
    db.prepare(`
      UPDATE decisions SET status = 'resolved', chosen_option = ?, rationale = ?, resolved_by = ?, resolved_at = ?,
        updated_at = ?, revision = revision + 1
      WHERE memory_id = ?
    `).run(idx, reason, actor, ts, ts, memoryId);
    db.prepare('UPDATE memories SET updated_at = ?, confidence = MAX(confidence, 0.85) WHERE id = ?').run(ts, memoryId);
    db.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
      .run(memoryId, 'decision-resolved', actor, `option ${idx}: ${compactText(reason, 200)}`, ts);
    return { decision: getDecisionRow(db, memoryId) };
  });
}

export function reopenDecision(db, memoryId, { actor = 'cli', note = null } = {}) {
  return transaction(db, () => {
    const decision = getDecisionRow(db, memoryId);
    if (!decision) throw new Error(`Decision not found: m_${memoryId}`);
    const ts = now();
    db.prepare('UPDATE decision_options SET chosen = 0 WHERE decision_memory_id = ?').run(memoryId);
    db.prepare(`
      UPDATE decisions SET status = 'open', chosen_option = NULL, rationale = NULL, resolved_by = NULL, resolved_at = NULL,
        updated_at = ?, revision = revision + 1
      WHERE memory_id = ?
    `).run(ts, memoryId);
    db.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
      .run(memoryId, 'decision-reopened', actor, note, ts);
    return { decision: getDecisionRow(db, memoryId) };
  });
}

function getDriftRow(db, id) {
  return db.prepare('SELECT * FROM drift_reports WHERE id = ?').get(id) ?? null;
}

export function flagDrift(db, {
  project = null,
  memoryId = null,
  taskId = null,
  observation,
  evidence = null,
  reportedBy = null,
  actor = 'cli',
} = {}) {
  const text = String(observation ?? '').trim();
  if (!text) throw new Error('Drift observation is required (--observation)');
  let memory = null;
  if (memoryId !== null && memoryId !== undefined) {
    memory = db.prepare('SELECT * FROM memories WHERE id = ?').get(memoryId);
    if (!memory) throw new Error(`Memory not found: m_${memoryId}`);
  }
  const ts = now();
  const projectId = project?.id ?? memory?.project_id ?? null;
  const result = db.prepare(`
    INSERT INTO drift_reports(project_id, memory_id, task_id, kind, observation, evidence, status, reported_by, created_at)
    VALUES(?,?,?,?,?,?,'open',?,?)
  `).run(projectId, memory?.id ?? null, taskId ?? null, 'rule_code', text, evidence, reportedBy ?? actor, ts);
  return { report: getDriftRow(db, Number(result.lastInsertRowid)) };
}

export function listDrift(db, { status = 'open', projectId = null, all = false } = {}) {
  const filters = [];
  const args = [];
  if (!all && status && status !== 'all') { filters.push('status = ?'); args.push(status); }
  if (projectId) { filters.push('project_id = ?'); args.push(projectId); }
  return db.prepare(`
    SELECT * FROM drift_reports
    ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
    ORDER BY id DESC
  `).all(...args);
}

export function resolveDrift(db, id, {
  accept = false,
  ruleText = null,
  note = null,
  role = 'agent',
  actor = 'human',
} = {}) {
  return transaction(db, () => {
    const report = getDriftRow(db, Number(id));
    if (!report) throw new Error(`Drift report not found: ${id}`);
    if (!['open', 'waiting_human'].includes(report.status)) throw new Error(`Drift report ${id} is already ${report.status}`);
    if (role !== 'human') throw new Error('Only human can resolve drift and change rules');
    const ts = now();
    if (accept) {
      const rule = String(ruleText ?? '').trim();
      if (!rule) throw new Error('Accepted drift requires a new rule (--rule)');
      const scope = report.project_id ? 'project' : 'global';
      const created = remember(db, {
        scope,
        project: report.project_id || undefined,
        type: 'rule',
        key: `rule.drift.${report.id}`,
        title: compactText(rule, 90),
        text: rule,
        status: 'active',
        confidence: 0.9,
        source: 'drift',
        sourceRef: `drift:${report.id}`,
        actor,
      });
      db.prepare(`
        UPDATE drift_reports SET status = 'accepted', proposed_rule = ?, resolution = ?, rule_memory_id = ?,
          resolved_by = ?, resolved_at = ?, revision = revision + 1
        WHERE id = ?
      `).run(rule, note, created.memory.id, actor, ts, report.id);
      if (report.memory_id) {
        db.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
          .run(report.memory_id, 'drift-accepted', actor, `new rule m_${created.memory.id}`, ts);
      }
      return { report: getDriftRow(db, report.id), rule_memory_id: created.memory.id };
    }
    db.prepare(`
      UPDATE drift_reports SET status = 'rejected', resolution = ?, resolved_by = ?, resolved_at = ?, revision = revision + 1
      WHERE id = ?
    `).run(note, actor, ts, report.id);
    if (report.memory_id) {
      db.prepare('INSERT INTO memory_events(memory_id, action, actor, note, created_at) VALUES(?,?,?,?,?)')
        .run(report.memory_id, 'drift-rejected', actor, note, ts);
    }
    return { report: getDriftRow(db, report.id), rule_memory_id: null };
  });
}
