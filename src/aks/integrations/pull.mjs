// Pull/import: poll external tracker issues with JQL and turn them into AKS
// backlog tasks. Network requests always happen outside a DB transaction; the
// batch apply (tasks, links, events, cursor) is atomic.

import { transaction } from '../db.mjs';
import { paths } from '../paths.mjs';
import { redact, truncate } from '../util.mjs';
import { IMPORT_POLICIES, resolveSecret } from './config.mjs';
import { createTrackerAdapter } from './registry.mjs';
import { resolvePullStatus } from './mapping.mjs';
import { externalKeyNumber, importConflictError, importTask } from '../tasks.mjs';

export const DEFAULT_IMPORT_LIMIT = 50;
export const CURSOR_OVERLAP_MS = 2 * 60_000;
const PULL_DIRECTIONS = new Set(['pull', 'both']);

function makeClock(now) {
  if (typeof now === 'function') return () => Number(now());
  if (now !== undefined && now !== null) return () => Number(now);
  return () => Date.now();
}

function parseJsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function resolveImportPolicy(source) {
  let config = source;
  if (typeof config === 'string') config = parseJsonObject(config);
  else if (config && typeof config === 'object' && typeof config.config === 'string') {
    config = parseJsonObject(config.config);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
  const raw = config.import ?? config.sync?.import ?? 'off';
  const policy = String(raw ?? '').trim().toLowerCase() || 'off';
  if (!IMPORT_POLICIES.includes(policy)) {
    throw new Error(`Invalid import policy: ${raw}. Allowed: ${IMPORT_POLICIES.join('|')}`);
  }
  return policy;
}

function escapeJql(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function dateMs(value) {
  const parsed = new Date(String(value ?? '')).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatCursorForJql(cursor, overlapMs = CURSOR_OVERLAP_MS) {
  const raw = String(cursor ?? '').trim();
  if (!raw) throw new Error('Tracker cursor is empty');
  const wall = raw.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  let baseMs;
  if (wall) {
    baseMs = Date.UTC(
      Number(wall[1]),
      Number(wall[2]) - 1,
      Number(wall[3]),
      Number(wall[4]),
      Number(wall[5]),
      Number(wall[6] ?? 0),
    );
  } else {
    const parsed = dateMs(raw);
    if (parsed === null) throw new Error(`Invalid tracker cursor: ${raw}`);
    baseMs = parsed;
  }
  const shifted = new Date(baseMs - overlapMs);
  const pad = (value) => String(value).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

function stripTrailingOrderBy(jql) {
  return String(jql ?? '').trim().replace(/\s+ORDER\s+BY\s+[\s\S]*$/i, '').trim();
}

export function buildPullJql({ baseJql = null, externalProjectKey = null, cursor = null } = {}) {
  let base = String(baseJql ?? '').trim();
  if (!base) {
    const key = String(externalProjectKey ?? '').trim();
    if (!key) throw new Error('Cannot build pull JQL: external project key is missing');
    base = `project = "${escapeJql(key)}"`;
  }
  if (cursor === null || cursor === undefined || String(cursor).trim() === '') return base;
  const withoutOrder = stripTrailingOrderBy(base);
  const condition = `updated >= "${formatCursorForJql(cursor)}"`;
  return `${withoutOrder ? `${withoutOrder} AND ` : ''}${condition} ORDER BY updated ASC`;
}

function scrubError(error, secret) {
  let text = error && typeof error === 'object'
    ? String(error.message ?? error)
    : String(error ?? '');
  const token = String(secret ?? '');
  if (token.length >= 4) text = text.split(token).join('[REDACTED]');
  return truncate(redact(text).replace(/\s+/g, ' ').trim() || 'Unknown error', 500);
}

function createAdapter(binding, secret, clock, deps) {
  const options = {
    account: {
      id: binding.tracker_id,
      provider: binding.provider,
      base_url: binding.base_url,
      auth_kind: binding.auth_kind,
      secret_ref: binding.secret_ref,
      config: binding.account_config ?? '{}',
    },
    secret,
    retries: deps.retries ?? 0,
    now: clock,
  };
  if (deps.fetchImpl !== undefined) options.fetchImpl = deps.fetchImpl;
  if (deps.timeoutMs !== undefined) options.timeoutMs = deps.timeoutMs;
  if (deps.budgetMs !== undefined) options.budgetMs = deps.budgetMs;
  if (deps.sleep !== undefined) options.sleep = deps.sleep;
  if (deps.random !== undefined) options.random = deps.random;
  const factory = deps.adapterFactory ?? createTrackerAdapter;
  return factory(options);
}

function browseUrl(binding, key) {
  const base = String(binding?.base_url ?? '').replace(/\/+$/, '');
  return base ? `${base}/browse/${encodeURIComponent(key)}` : null;
}

function loadBindingRow(db, id) {
  return db.prepare(`SELECT tp.*, p.code AS project_code, p.path AS project_path,
      ta.provider, ta.base_url, ta.auth_kind, ta.secret_ref,
      ta.status AS account_status, ta.config AS account_config
    FROM tracker_projects tp
    JOIN projects p ON p.id = tp.project_id
    JOIN tracker_accounts ta ON ta.id = tp.tracker_id
    WHERE tp.id = ?`).get(id) ?? null;
}

function selectPullBindings(db, project = null) {
  const base = `SELECT tp.*, p.code AS project_code, p.path AS project_path,
      ta.provider, ta.base_url, ta.auth_kind, ta.secret_ref,
      ta.status AS account_status, ta.config AS account_config
    FROM tracker_projects tp
    JOIN projects p ON p.id = tp.project_id
    JOIN tracker_accounts ta ON ta.id = tp.tracker_id
    WHERE tp.direction IN ('pull','both')`;
  if (project) return db.prepare(`${base} AND tp.project_id = ? ORDER BY tp.id`).all(project.id);
  return db.prepare(`${base} ORDER BY tp.id`).all();
}

function selectProjectBindings(db, projectId) {
  return db.prepare(`SELECT tp.*, p.code AS project_code, p.path AS project_path,
      ta.provider, ta.base_url, ta.auth_kind, ta.secret_ref,
      ta.status AS account_status, ta.config AS account_config
    FROM tracker_projects tp
    JOIN projects p ON p.id = tp.project_id
    JOIN tracker_accounts ta ON ta.id = tp.tracker_id
    WHERE tp.project_id = ? ORDER BY tp.id`).all(projectId);
}

function recordBindingError(db, bindingId, message, timestamp) {
  db.prepare('UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?')
    .run(message, timestamp, bindingId);
}

function externalIdOf(issue) {
  const value = issue?.id ?? issue?.key;
  return value === null || value === undefined ? '' : String(value);
}

function externalKeyOf(issue) {
  const value = issue?.key;
  return value === null || value === undefined ? '' : String(value);
}

function nextCursor(current, issues) {
  let bestRaw = current === null || current === undefined || String(current).trim() === ''
    ? null
    : String(current);
  let bestMs = bestRaw === null ? null : dateMs(bestRaw);
  for (const issue of issues) {
    const raw = issue?.updated;
    if (raw === null || raw === undefined || String(raw).trim() === '') continue;
    const ms = dateMs(raw);
    if (ms === null) continue;
    if (bestMs === null || ms > bestMs) {
      bestMs = ms;
      bestRaw = String(raw);
    }
  }
  return bestRaw;
}

function operatePlan(db, binding, issues, { policy, preserveNumber, predictNumbers = false }) {
  const config = parseJsonObject(binding.config);
  const existingLinks = new Set(db.prepare('SELECT external_id FROM task_tracker_links WHERE tracker_project_id = ?')
    .all(binding.id).map((row) => String(row.external_id)));
  const skipped = [];
  const items = [];
  const conflicts = [];
  const seen = new Set();

  for (const issue of issues) {
    const extId = externalIdOf(issue);
    const extKey = externalKeyOf(issue);
    if (!extId || !extKey) {
      skipped.push({ external_id: extId || null, external_key: extKey || null, reason: 'invalid_issue' });
      continue;
    }
    if (existingLinks.has(extId)) {
      skipped.push({ external_id: extId, external_key: extKey, reason: 'already-linked' });
      continue;
    }
    if (seen.has(extId)) {
      skipped.push({ external_id: extId, external_key: extKey, reason: 'duplicate-in-page' });
      continue;
    }
    seen.add(extId);
    if (policy === 'active') {
      const mapped = resolvePullStatus(config, issue.status?.name ?? null, issue.status?.category ?? null);
      if (mapped !== 'in_progress') {
        skipped.push({
          external_id: extId,
          external_key: extKey,
          reason: 'policy-active',
          remote_status: issue.status?.name ?? null,
        });
        continue;
      }
    }
    items.push({ issue, extId, extKey, taskId: null, conflict: false });
  }

  const projectCode = binding.project_code;
  if (preserveNumber) {
    const claims = new Map();
    for (const item of items) {
      const number = externalKeyNumber(item.extKey);
      if (number === null) {
        item.conflict = true;
        conflicts.push({
          type: 'invalid_external_key',
          task_id: null,
          external_id: item.extId,
          external_key: item.extKey,
          message: `${item.extKey}: cannot derive a task number from external key`,
        });
        continue;
      }
      const taskId = `${projectCode}-${number}`;
      item.taskId = taskId;
      if (!claims.has(taskId)) claims.set(taskId, []);
      claims.get(taskId).push(item);
    }
    for (const [taskId, list] of claims) {
      if (list.length > 1) {
        const keys = list.map((item) => item.extKey);
        for (const item of list) {
          item.conflict = true;
          conflicts.push({
            type: 'duplicate_in_batch',
            task_id: taskId,
            external_id: item.extId,
            external_key: item.extKey,
            external_keys: keys,
            message: `${taskId} claimed by ${keys.join(', ')} (${item.extKey})`,
          });
        }
        continue;
      }
      const existing = db.prepare('SELECT id FROM tasks WHERE id = ?').get(taskId);
      if (existing) {
        list[0].conflict = true;
        conflicts.push({
          type: 'task_exists',
          task_id: taskId,
          external_id: list[0].extId,
          external_key: list[0].extKey,
          message: `${taskId} already exists (external key ${list[0].extKey})`,
        });
      }
    }
  } else if (predictNumbers) {
    const sequence = db.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(binding.project_id);
    const max = Number(db.prepare('SELECT COALESCE(MAX(number), 0) AS value FROM tasks WHERE project_id = ?').get(binding.project_id).value);
    let nextNumber = Math.max(Number(sequence?.next_number ?? 1), max + 1);
    for (const item of items) {
      let number = nextNumber;
      while (db.prepare('SELECT 1 AS found FROM tasks WHERE id = ?').get(`${projectCode}-${number}`)) number += 1;
      item.taskId = `${projectCode}-${number}`;
      nextNumber = number + 1;
    }
  }
  return { items, skipped, conflicts };
}

function planEntries(items) {
  return items.map((item) => ({
    action: item.conflict ? 'conflict' : 'import',
    task_id: item.taskId ?? null,
    external_id: item.extId,
    external_key: item.extKey,
  }));
}

function applyBinding(db, entry, { preserveNumber, dryRun, timestamp }) {
  const { binding, policy, issues } = entry;
  const plan = operatePlan(db, binding, issues, {
    policy,
    preserveNumber,
    predictNumbers: dryRun && !preserveNumber,
  });
  if (dryRun) {
    const planned = plan.items.filter((item) => !item.conflict).length;
    const conflicts = plan.conflicts;
    const cursorAfter = nextCursor(binding.cursor ?? null, issues);
    return {
      binding_id: binding.id,
      tracker_id: binding.tracker_id,
      external_project_key: binding.external_project_key ?? binding.external_project_id,
      policy,
      jql: entry.jql,
      cursor_before: binding.cursor ?? null,
      cursor_after: cursorAfter,
      fetched: issues.length,
      imported: 0,
      planned,
      tasks: planEntries(plan.items),
      skipped: plan.skipped,
      conflicts,
      dry_run: true,
    };
  }
  if (plan.conflicts.length) throw importConflictError(plan.conflicts);
  const project = {
    id: binding.project_id,
    code: binding.project_code,
    path: binding.project_path ?? null,
  };
  const imported = [];
  for (const item of plan.items) {
    const issue = item.issue;
    const url = issue.url ?? browseUrl(binding, item.extKey);
    const result = importTask(db, project, {
      description: String(issue.summary ?? '').trim() || item.extKey,
      externalId: item.extId,
      externalKey: item.extKey,
      externalUrl: url,
      remoteVersion: issue.updated ?? null,
      syncSnapshot: {
        external_id: item.extId,
        external_key: item.extKey,
        summary: issue.summary ?? null,
        description: issue.description ?? '',
        status: issue.status ?? null,
        labels: Array.isArray(issue.labels) ? issue.labels : [],
        updated: issue.updated ?? null,
      },
      trackerProjectId: binding.id,
      preserveNumber,
    });
    if (!result.created) continue;
    const task = result.task;
    const taskId = typeof task === 'object' ? task.id : String(task);
    db.prepare(`INSERT INTO tracker_events(
        tracker_project_id, task_id, action, details, actor, created_at
      ) VALUES(?,?,?,?,?,?)`).run(
      binding.id,
      taskId,
      'import',
      JSON.stringify({
        externalId: item.extId,
        externalKey: item.extKey,
        url,
        updated: issue.updated ?? null,
        preserveNumber: Boolean(preserveNumber),
      }),
      'aks',
      timestamp,
    );
    imported.push({
      action: 'import',
      task_id: taskId,
      status: 'planned',
      external_id: item.extId,
      external_key: item.extKey,
      external_url: url,
    });
  }
  const cursorAfter = nextCursor(binding.cursor ?? null, issues);
  db.prepare(`UPDATE tracker_projects
    SET cursor = ?, last_sync_at = ?, last_error = NULL, updated_at = ?
    WHERE id = ?`).run(cursorAfter, timestamp, timestamp, binding.id);
  return {
    binding_id: binding.id,
    tracker_id: binding.tracker_id,
    external_project_key: binding.external_project_key ?? binding.external_project_id,
    policy,
    jql: entry.jql,
    cursor_before: binding.cursor ?? null,
    cursor_after: cursorAfter,
    fetched: issues.length,
    imported: imported.length,
    planned: 0,
    tasks: imported,
    skipped: plan.skipped,
    conflicts: [],
    dry_run: false,
  };
}

function skippedOffBinding(binding) {
  return {
    binding_id: binding.id,
    tracker_id: binding.tracker_id,
    external_project_key: binding.external_project_key ?? binding.external_project_id,
    policy: 'off',
    jql: null,
    cursor_before: binding.cursor ?? null,
    cursor_after: binding.cursor ?? null,
    fetched: 0,
    imported: 0,
    planned: 0,
    tasks: [],
    skipped: [],
    conflicts: [],
    skipped_off: true,
    dry_run: false,
  };
}

function failedBindingEntry(binding, policy, error, entryJql = null) {
  return {
    binding_id: binding.id,
    tracker_id: binding.tracker_id,
    external_project_key: binding.external_project_key ?? binding.external_project_id,
    policy: policy ?? 'off',
    jql: entryJql,
    cursor_before: binding.cursor ?? null,
    cursor_after: binding.cursor ?? null,
    fetched: 0,
    imported: 0,
    planned: 0,
    tasks: [],
    skipped: [],
    conflicts: [],
    error,
    dry_run: false,
  };
}

function aggregate(bindingResults, { dryRun = false, preserveNumber = false, offline = false, errors = [] } = {}) {
  const fetched = bindingResults.reduce((sum, entry) => sum + Number(entry.fetched ?? 0), 0);
  const imported = bindingResults.reduce((sum, entry) => sum + Number(entry.imported ?? 0), 0);
  const planned = bindingResults.reduce((sum, entry) => sum + Number(entry.planned ?? 0), 0);
  const skippedItems = bindingResults.flatMap((entry) => entry.skipped ?? []);
  const conflicts = bindingResults.flatMap((entry) => entry.conflicts ?? []);
  const tasks = bindingResults.flatMap((entry) => entry.tasks ?? []);
  const prefix = dryRun ? 'Tracker import (dry-run)' : 'Tracker import';
  const human = dryRun
    ? `${prefix}: fetched ${fetched}, would import ${planned}, skipped ${skippedItems.length}, conflicts ${conflicts.length}${errors.length ? `, errors ${errors.length}` : ''}`
    : `${prefix}: fetched ${fetched}, imported ${imported}, skipped ${skippedItems.length}${errors.length ? `, errors ${errors.length}` : ''}`;
  return {
    dry_run: Boolean(dryRun),
    preserve_number: Boolean(preserveNumber),
    offline: Boolean(offline),
    fetched,
    imported,
    planned,
    skipped: skippedItems.length,
    skipped_items: skippedItems,
    conflicts,
    tasks,
    errors,
    bindings: bindingResults,
    human,
  };
}

async function executePull(db, bindings, {
  jql = null,
  limit = DEFAULT_IMPORT_LIMIT,
  dryRun = false,
  preserveNumber = false,
  now,
  p = paths(),
  env = process.env,
  deps = {},
  throwOnError = false,
  recordErrors = true,
} = {}) {
  const clock = makeClock(now ?? deps.now);
  const parsedLimit = Number(limit);
  const effectiveLimit = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.floor(parsedLimit)
    : DEFAULT_IMPORT_LIMIT;
  const effectiveP = deps.p ?? p;
  const effectiveEnv = deps.env ?? env;
  const fetched = [];
  const errors = [];

  for (const binding of bindings) {
    let policy;
    try {
      policy = resolveImportPolicy(binding);
    } catch (error) {
      const message = scrubError(error, null);
      if (recordErrors) recordBindingError(db, binding.id, message, clock());
      if (throwOnError) throw new Error(message);
      errors.push({ binding_id: binding.id, error: message });
      fetched.push({ binding, policy: 'off', issues: [], failed: true, error: message, jql: null });
      continue;
    }
    if (policy === 'off') {
      fetched.push({ binding, policy, issues: [], skippedOff: true, jql: null });
      continue;
    }
    if (binding.account_status && binding.account_status !== 'active') {
      const message = `Tracker account ${binding.tracker_id} is disabled`;
      if (recordErrors) recordBindingError(db, binding.id, message, clock());
      if (throwOnError) throw new Error(message);
      errors.push({ binding_id: binding.id, error: message });
      fetched.push({ binding, policy, issues: [], failed: true, error: message, jql: null });
      continue;
    }

    let secret = null;
    let effectiveJql = null;
    try {
      secret = resolveSecret(binding.secret_ref, { p: effectiveP, env: effectiveEnv });
      const adapter = createAdapter(binding, secret, clock, deps);
      effectiveJql = buildPullJql({
        baseJql: jql,
        externalProjectKey: binding.external_project_key ?? binding.external_project_id,
        cursor: binding.cursor ?? null,
      });
      const response = await adapter.searchIssues({ jql: effectiveJql, limit: effectiveLimit });
      const issues = Array.isArray(response?.issues) ? response.issues : [];
      fetched.push({ binding, policy, issues, jql: effectiveJql, skippedOff: false });
    } catch (error) {
      const message = scrubError(error, secret);
      if (recordErrors) recordBindingError(db, binding.id, message, clock());
      if (throwOnError) throw new Error(message);
      errors.push({ binding_id: binding.id, error: message });
      fetched.push({ binding, policy, issues: [], failed: true, error: message, jql: effectiveJql });
    }
  }

  const timestamp = clock();
  let bindingResults;
  if (dryRun) {
    bindingResults = fetched.map((entry) => {
      if (entry.skippedOff) {
        return { ...skippedOffBinding(entry.binding), dry_run: true };
      }
      if (entry.failed) return failedBindingEntry(entry.binding, entry.policy, entry.error, entry.jql);
      return applyBinding(db, entry, { preserveNumber, dryRun: true, timestamp });
    });
  } else {
    bindingResults = transaction(db, () => fetched.map((entry) => {
      if (entry.skippedOff) return skippedOffBinding(entry.binding);
      if (entry.failed) return failedBindingEntry(entry.binding, entry.policy, entry.error, entry.jql);
      return applyBinding(db, entry, { preserveNumber, dryRun: false, timestamp });
    }));
  }
  return aggregate(bindingResults, {
    dryRun,
    preserveNumber,
    offline: false,
    errors,
  });
}

export async function importFromTracker(db, {
  project = null,
  bindingId = null,
  jql = null,
  limit = DEFAULT_IMPORT_LIMIT,
  dryRun = false,
  preserveNumber = false,
  now,
  p,
  env,
  deps = {},
} = {}) {
  const parsedLimit = Number(limit);
  if (!Number.isFinite(parsedLimit) || parsedLimit < 1) {
    throw new Error('--limit must be a positive integer');
  }
  let bindings = [];
  if (bindingId !== null && bindingId !== undefined) {
    const id = Number(bindingId);
    if (!Number.isInteger(id) || id < 1) throw new Error(`Invalid tracker binding id: ${bindingId}`);
    const binding = loadBindingRow(db, id);
    if (!binding) throw new Error(`Tracker binding not found: ${bindingId}`);
    if (project && binding.project_id !== project.id) {
      throw new Error(`Tracker binding ${bindingId} does not belong to project ${project.code ?? project.id}`);
    }
    bindings = [binding];
  } else if (project) {
    const all = selectProjectBindings(db, project.id);
    if (!all.length) throw new Error(`No tracker bindings for project ${project.code ?? project.id}`);
    const pullBindings = all.filter((binding) => PULL_DIRECTIONS.has(String(binding.direction)));
    if (!pullBindings.length) {
      throw new Error(`No pull-direction tracker bindings for project ${project.code ?? project.id}`);
    }
    const enabled = pullBindings.filter((binding) => resolveImportPolicy(binding) !== 'off');
    if (!enabled.length) {
      throw new Error(`Import policy is off for tracker binding(s) of project ${project.code ?? project.id}`);
    }
    bindings = enabled;
  } else {
    throw new Error('Need --binding <N> or --project <CODE> for tracker import');
  }

  for (const binding of bindings) {
    if (!PULL_DIRECTIONS.has(String(binding.direction))) {
      throw new Error(`Tracker binding ${binding.id} has direction ${binding.direction}; pull/import requires direction pull or both`);
    }
    const policy = resolveImportPolicy(binding);
    if (policy === 'off') {
      throw new Error(`Import policy is off for tracker binding ${binding.id}; enable with --import backlog|active`);
    }
  }

  return executePull(db, bindings, {
    jql,
    limit: parsedLimit,
    dryRun: Boolean(dryRun),
    preserveNumber: Boolean(preserveNumber),
    now,
    p: p ?? paths(),
    env: env ?? process.env,
    deps,
    throwOnError: true,
    recordErrors: !dryRun,
  });
}

export async function pullProject(db, {
  project = null,
  jql = null,
  limit = DEFAULT_IMPORT_LIMIT,
  offline = false,
  dryRun = false,
  now,
  p,
  env,
  deps = {},
} = {}) {
  const bindings = selectPullBindings(db, project);
  if (!bindings.length) {
    return {
      ...aggregate([], { dryRun, preserveNumber: false, offline }),
      human: 'Tracker sync (pull): no pull bindings, nothing to do',
    };
  }
  if (offline || dryRun) {
    const results = bindings.map((binding) => {
      const base = {
        binding_id: binding.id,
        tracker_id: binding.tracker_id,
        external_project_key: binding.external_project_key ?? binding.external_project_id,
        policy: 'off',
        jql: null,
        cursor_before: binding.cursor ?? null,
        cursor_after: binding.cursor ?? null,
        fetched: 0,
        imported: 0,
        planned: 0,
        tasks: [],
        skipped: [],
        conflicts: [],
        offline: Boolean(offline),
        dry_run: Boolean(dryRun),
      };
      try {
        base.policy = resolveImportPolicy(binding);
      } catch { /* invalid policy does nothing offline/dry-run */ }
      return base;
    });
    const result = aggregate(results, { dryRun, preserveNumber: false, offline });
    return {
      ...result,
      human: offline
        ? 'Tracker sync (pull, offline): no requests sent'
        : 'Tracker sync (pull, dry-run): nothing changed',
    };
  }
  return executePull(db, bindings, {
    jql,
    limit,
    dryRun: false,
    preserveNumber: false,
    now,
    p: p ?? paths(),
    env: env ?? process.env,
    deps,
    throwOnError: false,
    recordErrors: true,
  });
}
