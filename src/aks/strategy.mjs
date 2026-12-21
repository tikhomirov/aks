import { now } from './util.mjs';
import { transaction } from './db.mjs';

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

function parseGuardrails(value) {
  const list = Array.isArray(value) ? value : parseJson(value, splitList(value));
  return (Array.isArray(list) ? list : splitList(list)).map((entry) => {
    if (entry && typeof entry === 'object') return entry;
    const match = String(entry).match(/^([A-Za-z0-9_.-]+)\s*(>=|<=)\s*(-?\d+(?:\.\d+)?)$/);
    return match ? { key: match[1], [match[2] === '<=' ? 'max' : 'min']: Number(match[3]) } : null;
  }).filter(Boolean);
}

function parseStrategy(row) {
  return {
    ...row,
    goals: parseJson(row.goals, []),
    metrics: parseJson(row.metrics, []),
    guardrails: parseJson(row.guardrails, []),
  };
}

function parseCycle(row) {
  if (!row) return null;
  return {
    ...row,
    baseline: parseJson(row.baseline, {}),
    evaluation: row.evaluation ? parseJson(row.evaluation, {}) : null,
    metrics_delta: parseJson(row.metrics_delta, {}),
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

function cycleBudget(db, projectId, taskId) {
  if (!projectId || !taskId) return null;
  const row = db.prepare('SELECT max_cycles FROM cycle_budgets WHERE project_id = ? AND task_id = ?')
    .get(projectId, String(taskId));
  if (!row) return null;
  const used = Number(db.prepare('SELECT COUNT(*) AS used FROM cycles WHERE project_id = ? AND task_id = ?')
    .get(projectId, String(taskId)).used);
  const maxCycles = Number(row.max_cycles);
  return { taskId: String(taskId), maxCycles, used, remaining: Math.max(0, maxCycles - used) };
}

export function setCycleBudget(db, { project, taskId, maxCycles } = {}) {
  if (!project?.id) throw new Error('Project context is required for a cycle budget');
  const task = String(taskId ?? '').trim();
  if (!task || !db.prepare('SELECT 1 FROM tasks WHERE id = ? AND project_id = ?').get(task, project.id)) {
    throw new Error('Task not found in this project');
  }
  if (!Number.isInteger(maxCycles) || maxCycles < 1 || maxCycles > 1000) {
    throw new Error('Cycle budget must be an integer between 1 and 1000');
  }
  return transaction(db, () => {
    db.prepare(`
      INSERT INTO cycle_budgets(project_id, task_id, max_cycles, updated_at) VALUES(?, ?, ?, ?)
      ON CONFLICT(project_id, task_id) DO UPDATE SET max_cycles = excluded.max_cycles, updated_at = excluded.updated_at
    `).run(project.id, task, maxCycles, now());
    return cycleBudget(db, project.id, task);
  });
}

export function startCycle(db, {
  project,
  kind = 'implementation',
  strategyId = null,
  planId = null,
  taskId = null,
  hypothesis,
  baseline = null,
  guardrails = [],
  parentCycleId = null,
} = {}) {
  if (!project) throw new Error('Project context is required for a cycle');
  if (!['strategy', 'planning', 'implementation'].includes(kind)) throw new Error(`Unknown cycle kind: ${kind}`);
  const text = String(hypothesis ?? '').trim();
  if (!text) throw new Error('Cycle hypothesis is required (--hypothesis)');
  if (strategyId !== null && strategyId !== undefined) {
    const strategy = getStrategy(db, strategyId);
    if (!strategy) throw new Error(`Strategy not found: ${strategyId}`);
    if (strategy.project_id !== project.id) throw new Error(`Strategy ${strategyId} belongs to another project`);
  }
  if (planId !== null && planId !== undefined) {
    const plan = getPlan(db, planId);
    if (!plan) throw new Error(`Plan not found: ${planId}`);
    if (plan.project_id !== project.id) throw new Error(`Plan ${planId} belongs to another project`);
  }
  if (taskId !== null && taskId !== undefined) {
    const task = db.prepare('SELECT id FROM tasks WHERE id = ? AND project_id = ?').get(String(taskId), project.id);
    if (!task) throw new Error(`Task ${taskId} not found in this project`);
  }
  if (parentCycleId !== null && parentCycleId !== undefined) {
    const parent = getCycle(db, parentCycleId);
    if (!parent) throw new Error(`Parent cycle not found: ${parentCycleId}`);
    if (parent.project_id !== project.id) throw new Error(`Parent cycle ${parentCycleId} belongs to another project`);
  }
  const baselineObject = parseMetrics(baseline);
  const guardrailList = parseGuardrails(guardrails);
  const scope = `project_id = ? AND kind = ? AND COALESCE(plan_id, 0) = COALESCE(?, 0)
    AND COALESCE(strategy_id, 0) = COALESCE(?, 0) AND COALESCE(task_id, '') = COALESCE(?, '')`;
  const binding = [project.id, kind, planId ?? null, strategyId ?? null, taskId ?? ''];
  // The check and the sequence allocation must be one transaction: two
  // simultaneous requests must not both see an available start.
  return transaction(db, () => {
    const budget = cycleBudget(db, project.id, taskId);
    if (budget && budget.remaining === 0) {
      throw new Error(`Cycle budget exhausted for task ${budget.taskId} (${budget.used}/${budget.maxCycles})`);
    }
    const open = db.prepare(`SELECT id FROM cycles WHERE ${scope} AND status = 'open' LIMIT 1`).get(...binding);
    if (open) throw new Error(`Cycle #${open.id} is still open; finish its evaluation before starting another`);
    const recent = db.prepare(`SELECT * FROM cycles WHERE ${scope} AND status = 'closed' ORDER BY id DESC LIMIT 2`)
      .all(...binding).reverse().map(parseCycle);
    const status = recommendCycleContinuation(recent, { patience: 2, minDelta: 0.01 });
    if (status.recommended === 'stop') throw new Error(`Cycle stop rule: ${status.reason}`);
    const iterationRow = db.prepare(`SELECT COUNT(*) AS count FROM cycles WHERE ${scope}`).get(...binding);
    const ts = now();
    const result = db.prepare(`
      INSERT INTO cycles(kind, project_id, parent_cycle_id, strategy_id, plan_id, task_id, iteration, hypothesis, baseline, guardrails, status, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,'open',?)
    `).run(
      kind, project.id, parentCycleId ?? null, strategyId ?? null, planId ?? null, taskId ?? null,
      Number(iterationRow.count ?? 0) + 1, text, JSON.stringify(baselineObject), JSON.stringify(guardrailList), ts,
    );
    return { cycle: parseCycle(db.prepare('SELECT * FROM cycles WHERE id = ?').get(Number(result.lastInsertRowid))) };
  });
}

export function getCycle(db, id) {
  return parseCycle(db.prepare('SELECT * FROM cycles WHERE id = ?').get(Number(id)));
}

export function closeCycle(db, id, { evaluation = null, verdict = 'iterate', note = null } = {}) {
  const cycle = getCycle(db, id);
  if (!cycle) throw new Error(`Cycle not found: ${id}`);
  if (cycle.status !== 'open') throw new Error(`Cycle ${id} is already ${cycle.status}`);
  const allowed = ['keep', 'iterate', 'revert', 'stop'];
  if (!allowed.includes(verdict)) throw new Error(`Unknown verdict: ${verdict}`);
  const evaluated = parseMetrics(evaluation);
  let baseline = cycle.baseline ?? {};
  if (!Object.keys(baseline).length) {
    const previous = db.prepare(`
      SELECT evaluation FROM cycles
      WHERE id < ? AND status = 'closed' AND kind = ? AND project_id = ?
        AND COALESCE(plan_id, 0) = COALESCE(?, 0) AND COALESCE(strategy_id, 0) = COALESCE(?, 0)
        AND COALESCE(task_id, '') = COALESCE(?, '')
      ORDER BY id DESC LIMIT 1
    `).get(cycle.id, cycle.kind, cycle.project_id, cycle.plan_id ?? null, cycle.strategy_id ?? null, cycle.task_id ?? '');
    if (previous?.evaluation) baseline = parseMetrics(parseJson(previous.evaluation, {}));
  }
  const delta = {};
  for (const key of new Set([...Object.keys(baseline), ...Object.keys(evaluated)])) {
    if (Number.isFinite(baseline[key]) && Number.isFinite(evaluated[key])) {
      delta[key] = evaluated[key] - baseline[key];
    }
  }
  const guardrails = parseGuardrails(cycle.guardrails);
  const maximize = (key) => !/(?:^|[_.-])latency(?:$|[_.-])/i.test(key)
    && !guardrails.some((rule) => rule.key === key && Number.isFinite(rule.max));
  // Keep the numbers shown as raw metric deltas; the score uses improvement direction.
  const improvement = Object.entries(delta)
    .reduce((sum, [key, change]) => sum + Math.max(0, maximize(key) ? change : -change), 0);
  const measured = (key) => Object.hasOwn(evaluated, key) && Number.isFinite(evaluated[key]);
  const violation = guardrails.some((rule) => measured(rule.key)
    && ((Number.isFinite(rule.min) && evaluated[rule.key] < rule.min)
      || (Number.isFinite(rule.max) && evaluated[rule.key] > rule.max)));
  const missing = [...new Set(guardrails.filter((rule) => !measured(rule.key)).map((rule) => rule.key))];
  // A known regression is already sufficient to stop; otherwise require
  // complete guardrail data before recording a closed evaluation.
  if (!violation && missing.length) {
    throw new Error(`Missing or invalid guardrail measurements: ${missing.join(', ')}`);
  }
  const ts = now();
  db.prepare(`
    UPDATE cycles SET evaluation = ?, metrics_delta = ?, improvement = ?, guardrail_violation = ?,
      verdict = ?, stop_reason = ?, note = ?, status = 'closed', closed_at = ?
    WHERE id = ?
  `).run(
    JSON.stringify(evaluated), JSON.stringify(delta), improvement, violation ? 1 : 0,
    verdict, violation ? 'guardrail_violation' : (improvement <= 0 ? 'no_improvement' : null),
    note, ts, cycle.id,
  );
  return { cycle: getCycle(db, cycle.id) };
}

export function cycleStatus(db, {
  projectId = null,
  kind = null,
  planId = null,
  strategyId = null,
  taskId = null,
  patience = 2,
  minDelta = 0.01,
} = {}) {
  const filters = [];
  const args = [];
  if (projectId) { filters.push('project_id = ?'); args.push(projectId); }
  if (kind) { filters.push('kind = ?'); args.push(kind); }
  if (planId) { filters.push('plan_id = ?'); args.push(Number(planId)); }
  if (strategyId) { filters.push('strategy_id = ?'); args.push(Number(strategyId)); }
  if (taskId) { filters.push('task_id = ?'); args.push(String(taskId)); }
  const cycles = db.prepare(`
    SELECT * FROM cycles ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ORDER BY id ASC
  `).all(...args).map(parseCycle);
  const status = recommendCycleContinuation(cycles, { patience, minDelta });
  const budget = cycleBudget(db, projectId, taskId);
  if (!budget) return status;
  if (budget.remaining === 0 && status.recommended !== 'stop') {
    return { ...status, budget, recommended: 'stop', reason: `cycle budget exhausted (${budget.used}/${budget.maxCycles})` };
  }
  return { ...status, budget };
}

function recommendCycleContinuation(cycles, { patience, minDelta }) {
  const closed = cycles.filter((cycle) => cycle.status === 'closed');
  const last = closed[closed.length - 1] ?? null;
  const limit = Math.max(1, Number(patience) || 2);
  const threshold = Number(minDelta ?? 0.01);
  let streak = 0;
  for (let index = closed.length - 1; index >= 0; index -= 1) {
    const cycle = closed[index];
    if (cycle.guardrail_violation || cycle.verdict === 'revert' || cycle.verdict === 'stop') break;
    if (Number(cycle.improvement) <= threshold) streak += 1;
    else break;
  }
  let recommended = 'iterate';
  let reason = 'improvement available or not enough cycles';
  if (last && last.guardrail_violation) {
    recommended = 'stop';
    reason = `guardrail violation in cycle #${last.id}`;
  } else if (last && ['revert', 'stop'].includes(last.verdict)) {
    recommended = 'stop';
    reason = `last cycle verdict is ${last.verdict}`;
  } else if (streak >= limit) {
    recommended = 'stop';
    reason = `no improvement for ${streak} cycle(s) above threshold ${threshold}`;
  }
  return {
    cycles,
    recommended,
    reason,
    no_improvement_streak: streak,
    patience: limit,
    min_delta: threshold,
    last_cycle_id: last?.id ?? null,
  };
}

export function listCycles(db, { projectId = null, kind = null, planId = null, strategyId = null, taskId = null } = {}) {
  const filters = [];
  const args = [];
  if (projectId) { filters.push('project_id = ?'); args.push(projectId); }
  if (kind) { filters.push('kind = ?'); args.push(kind); }
  if (planId) { filters.push('plan_id = ?'); args.push(Number(planId)); }
  if (strategyId) { filters.push('strategy_id = ?'); args.push(Number(strategyId)); }
  if (taskId) { filters.push('task_id = ?'); args.push(String(taskId)); }
  return db.prepare(`SELECT * FROM cycles ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''} ORDER BY id DESC`).all(...args).map(parseCycle);
}
