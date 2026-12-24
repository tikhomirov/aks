import { now } from '../../util.mjs';
import { transaction } from '../../db.mjs';

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function splitList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (value === undefined || value === null || value === '') return [];
  return String(value).split('|').map((item) => item.trim()).filter(Boolean);
}

export function parseMetrics(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const out = {};
  const entries = Array.isArray(value) ? value : String(value ?? '').split(/[;,]/);
  for (const entry of entries) {
    const text = String(entry).trim();
    if (!text) continue;
    const at = text.indexOf('=');
    if (at < 0) continue;
    const key = text.slice(0, at).trim();
    const raw = text.slice(at + 1).trim();
    if (!key) continue;
    const number = Number(raw);
    out[key] = raw !== '' && Number.isFinite(number) ? number : raw;
  }
  return out;
}


function parseStrategy(row) {
  return {
    ...row,
    goals: parseJson(row.goals, []),
    metrics: parseJson(row.metrics, []),
    guardrails: parseJson(row.guardrails, []),
  };
}


export function createStrategy(db, {
  project,
  title,
  vision = null,
  valueProposition = null,
  differentiation = null,
  goals = [],
  metrics = [],
  guardrails = [],
  horizon = null,
  owner = null,
} = {}) {
  if (!project) throw new Error('Project context is required for a strategy');
  const name = String(title ?? '').trim();
  if (!name) throw new Error('Strategy title is required (--title)');
  const ts = now();
  const result = db.prepare(`
    INSERT INTO strategies(project_id, title, vision, value_proposition, differentiation, goals, metrics, guardrails, horizon, status, owner, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,'active',?,?,?)
  `).run(
    project.id, name, vision, valueProposition, differentiation,
    JSON.stringify(splitList(goals)), JSON.stringify(splitList(metrics)), JSON.stringify(splitList(guardrails)),
    horizon, owner, ts, ts,
  );
  return { strategy: parseStrategy(db.prepare('SELECT * FROM strategies WHERE id = ?').get(Number(result.lastInsertRowid))) };
}

export function listStrategies(db, { projectId = null, status = null } = {}) {
  const filters = [];
  const args = [];
  if (projectId) { filters.push('project_id = ?'); args.push(projectId); }
  if (status) { filters.push('status = ?'); args.push(status); }
  return db.prepare(`SELECT * FROM strategies ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ORDER BY id DESC`).all(...args).map(parseStrategy);
}

export function getStrategy(db, id) {
  const row = db.prepare('SELECT * FROM strategies WHERE id = ?').get(Number(id));
  return row ? parseStrategy(row) : null;
}

export function createPlan(db, {
  project,
  strategyId = null,
  title,
  goal,
  scope = null,
  assumptions = null,
  risks = null,
  rollbackPlan = null,
  status = 'ready',
} = {}) {
  if (!project) throw new Error('Project context is required for a plan');
  const name = String(title ?? '').trim();
  const target = String(goal ?? '').trim();
  if (!name) throw new Error('Plan title is required (--title)');
  if (!target) throw new Error('Plan goal is required (--goal)');
  if (strategyId !== null && strategyId !== undefined) {
    const strategy = getStrategy(db, strategyId);
    if (!strategy) throw new Error(`Strategy not found: ${strategyId}`);
    if (strategy.project_id !== project.id) throw new Error(`Strategy ${strategyId} belongs to another project`);
  }
  const allowed = ['draft', 'ready', 'in_progress', 'blocked', 'done', 'cancelled'];
  if (!allowed.includes(status)) throw new Error(`Unknown plan status: ${status}`);
  const ts = now();
  const result = db.prepare(`
    INSERT INTO plans(strategy_id, project_id, title, goal, scope, assumptions, risks, rollback_plan, status, created_at, updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `).run(strategyId ?? null, project.id, name, target, scope, assumptions, risks, rollbackPlan, status, ts, ts);
  return { plan: db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(result.lastInsertRowid)) };
}

export function listPlans(db, { projectId = null, status = null, strategyId = null } = {}) {
  const filters = [];
  const args = [];
  if (projectId) { filters.push('project_id = ?'); args.push(projectId); }
  if (status) { filters.push('status = ?'); args.push(status); }
  if (strategyId) { filters.push('strategy_id = ?'); args.push(strategyId); }
  return db.prepare(`SELECT * FROM plans ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ORDER BY id DESC`).all(...args);
}

export function getPlan(db, id) {
  const row = db.prepare('SELECT * FROM plans WHERE id = ?').get(Number(id));
  return row ?? null;
}
