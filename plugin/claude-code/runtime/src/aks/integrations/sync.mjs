// Outbox worker and tracker sync. This module must not import tasks.mjs:
// delivery is decoupled from task mutations, HTTP never runs inside a DB
// transaction, and create_issue is made idempotent via the unique task label
// `aks-<CODE>-<N>`.

import { transaction } from '../db.mjs';
import { paths } from '../paths.mjs';
import { redact, truncate } from '../util.mjs';
import { resolveSecret } from './config.mjs';
import { createTrackerAdapter } from './registry.mjs';
import { resolveGithubTransition } from './providers/github.mjs';
import { resolvePushAssignee, resolvePushStatus } from './mapping.mjs';
import { buildSnapshot, canonicalDescription, cloneBase, parseSnapshot } from './snapshot.mjs';
import {
  buildPullJql,
  importFromTracker,
  pullProject,
  resolveImportPolicy,
} from './pull.mjs';

export { buildPullJql, importFromTracker, pullProject, resolveImportPolicy };
export { listTrackerConflicts, resolveTrackerConflict } from './conflicts.mjs';

export const MAX_ATTEMPTS = 8;
export const BASE_BACKOFF_MS = 30_000;
export const MAX_BACKOFF_MS = 15 * 60_000;
export const BACKOFF_JITTER_MIN = 0.8;
export const BACKOFF_JITTER_MAX = 1.2;
export const STALE_RUNNING_MS = 10 * 60_000;
export const DEFAULT_SYNC_LIMIT = 50;
export const DEFAULT_SYNC_BUDGET_MS = 10_000;

const STALE_REQUEUE_NOTE = 'Requeued after stale lock; create outcome unknown';
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const RETRYABLE_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);
const SUPPORTED_OPERATIONS = new Set(['create_issue', 'transition', 'update_fields', 'comment']);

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

function normalizeOperation(value) {
  const name = String(value ?? '').trim().toLowerCase();
  if (name === 'create' || name === 'createissue' || name === 'create_issue') return 'create_issue';
  if (name === 'transition' || name === 'transitionissue') return 'transition';
  if (name === 'update' || name === 'updatefields' || name === 'update_fields') return 'update_fields';
  if (name === 'comment' || name === 'addcomment' || name === 'add_comment') return 'comment';
  return name;
}

export function backoffMs(attempts, random = Math.random) {
  const count = Math.max(0, Number(attempts) || 0);
  const exponential = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** count);
  const roll = Number(typeof random === 'function' ? random() : random);
  const bounded = Number.isFinite(roll) ? Math.min(1, Math.max(0, roll)) : 0.5;
  const factor = BACKOFF_JITTER_MIN + (BACKOFF_JITTER_MAX - BACKOFF_JITTER_MIN) * bounded;
  return Math.max(0, Math.min(MAX_BACKOFF_MS, Math.round(exponential * factor)));
}

function retryAfterFromError(error) {
  for (const candidate of [error?.retryAfterMs, error?.retry_after_ms]) {
    if (candidate === null || candidate === undefined) continue;
    const value = Number(candidate);
    if (Number.isFinite(value) && value >= 0) return Math.round(value);
  }
  return null;
}

function errorMessage(error, secret) {
  let text = error && typeof error === 'object'
    ? String(error.message ?? error)
    : String(error ?? '');
  const token = String(secret ?? '');
  if (token.length >= 4) text = text.split(token).join('[REDACTED]');
  text = redact(text).replace(/\s+/g, ' ').trim();
  return truncate(text || 'Unknown error', 500);
}

function isRetryableError(error) {
  if (!error) return false;
  if (error.code === 'BUDGET_EXHAUSTED') return true;
  if (error.retryable === true) return true;
  if (error.retryable === false) return false;
  const status = Number(error.status);
  if (RETRYABLE_STATUS.has(status)) return true;
  if (Number.isFinite(status) && status >= 400 && status < 500) return false;
  if (error.code && RETRYABLE_CODES.has(String(error.code))) return true;
  if (error.name === 'TimeoutError') return true;
  return /timed? ?out|timeout|network error|socket hang up|fetch failed|ECONNRESET|ETIMEDOUT/i.test(String(error.message ?? ''));
}

function resolveProjectRow(db, project) {
  if (!project) return null;
  if (typeof project === 'object' && project.id) {
    return db.prepare('SELECT * FROM projects WHERE id = ?').get(project.id) ?? project;
  }
  const value = String(project).trim();
  if (!value) return null;
  const row = db.prepare('SELECT * FROM projects WHERE id = ? OR code = ? OR path = ?')
    .get(value, value.toUpperCase(), value);
  if (!row) throw new Error(`Project not found: ${value}`);
  return row;
}

function selectBindings(db, project) {
  const base = `SELECT tp.id, tp.tracker_id, tp.external_project_id, tp.external_project_key,
      tp.project_id, tp.direction, tp.config, tp.last_sync_at
    FROM tracker_projects tp
    JOIN tracker_accounts ta ON ta.id = tp.tracker_id
    WHERE tp.direction IN ('push','both') AND ta.status = 'active'`;
  if (project) return db.prepare(`${base} AND tp.project_id = ? ORDER BY tp.id`).all(project.id);
  return db.prepare(`${base} ORDER BY tp.id`).all();
}

function countPending(db, ids, timestamp, onlyReady = false) {
  if (!ids.length) return 0;
  const placeholders = ids.map(() => '?').join(',');
  if (onlyReady) {
    return Number(db.prepare(`SELECT COUNT(*) AS count FROM tracker_outbox
      WHERE status = 'pending' AND available_at <= ? AND tracker_project_id IN (${placeholders})`)
      .get(timestamp, ...ids).count);
  }
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM tracker_outbox
    WHERE status = 'pending' AND tracker_project_id IN (${placeholders})`)
    .get(...ids).count);
}

function humanSummary(counts, { offline = false, dryRun = false, noBindings = false } = {}) {
  if (noBindings) return 'Tracker sync: no bindings, nothing to do';
  if (offline) return `Tracker sync (offline): ${counts.claimed} pending, no requests sent`;
  if (dryRun) return `Tracker sync (dry-run): ${counts.claimed} ready, nothing changed`;
  const tail = counts.skippedNoBinding ? `, skipped ${counts.skippedNoBinding}` : '';
  return `Tracker sync: claimed ${counts.claimed}, done ${counts.done}, failed ${counts.failed}, dead ${counts.dead}, conflicts ${counts.conflicts}${tail}`;
}

function releaseOps(db, ids, timestamp) {
  if (!ids.length) return;
  transaction(db, () => {
    const statement = db.prepare(`UPDATE tracker_outbox
      SET status = 'pending', locked_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'running'`);
    for (const id of ids) statement.run(timestamp, id);
  });
}

export function claimOps(db, {
  limit = DEFAULT_SYNC_LIMIT,
  now,
  trackerProjectIds = null,
  projectId = null,
} = {}) {
  const clock = makeClock(now);
  const timestamp = clock();
  const parsedLimit = Number(limit);
  const max = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.floor(parsedLimit)
    : DEFAULT_SYNC_LIMIT;
  const scope = { sql: '', params: [] };
  if (Array.isArray(trackerProjectIds)) {
    if (trackerProjectIds.length === 0) return [];
    scope.sql = ` AND tracker_project_id IN (${trackerProjectIds.map(() => '?').join(',')})`;
    scope.params = trackerProjectIds.map((id) => Number(id));
  } else if (projectId) {
    scope.sql = ' AND tracker_project_id IN (SELECT id FROM tracker_projects WHERE project_id = ?)';
    scope.params = [String(projectId)];
  }
  return transaction(db, () => {
    db.prepare(`UPDATE tracker_outbox
      SET status = 'pending', locked_at = NULL, updated_at = ?,
          last_error = CASE WHEN last_error IS NULL OR last_error = '' THEN ? ELSE last_error END
      WHERE status = 'running' AND (locked_at IS NULL OR locked_at <= ?)${scope.sql}`)
      .run(timestamp, STALE_REQUEUE_NOTE, timestamp - STALE_RUNNING_MS, ...scope.params);
    const rows = db.prepare(`SELECT * FROM tracker_outbox
      WHERE status = 'pending' AND available_at <= ?${scope.sql}
      ORDER BY id LIMIT ?`)
      .all(timestamp, ...scope.params, max);
    // Per-task ordering: an operation must not overtake an earlier operation
    // for the same task and binding that is waiting for retry (pending with
    // a future available_at) or running elsewhere. Earlier operations inside
    // this same candidate batch do not block: they are processed first, in
    // id order. Terminal failed/dead rows do not block.
    const candidateIds = rows.map((row) => Number(row.id));
    const blockerStatement = candidateIds.length
      ? db.prepare(`SELECT 1 FROM tracker_outbox earlier
          WHERE earlier.tracker_project_id = ? AND earlier.task_id = ?
            AND earlier.id < ? AND earlier.status IN ('pending', 'running')
            AND earlier.id NOT IN (${candidateIds.map(() => '?').join(',')})
          LIMIT 1`)
      : null;
    const eligible = blockerStatement
      ? rows.filter((row) => !row.task_id || !blockerStatement.get(
        row.tracker_project_id, row.task_id, row.id, ...candidateIds,
      ))
      : rows;
    const claimed = [];
    const claim = db.prepare(`UPDATE tracker_outbox
      SET status = 'running', locked_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`);
    for (const row of eligible) {
      const info = claim.run(timestamp, timestamp, row.id);
      if (!info.changes) continue;
      claimed.push({
        ...row,
        status: 'running',
        locked_at: timestamp,
        updated_at: timestamp,
      });
    }
    return claimed;
  });
}

function loadBinding(db, trackerProjectId) {
  return db.prepare(`SELECT tp.*, p.code AS project_code,
      ta.provider, ta.base_url, ta.auth_kind, ta.secret_ref,
      ta.status AS account_status, ta.config AS account_config
    FROM tracker_projects tp
    JOIN tracker_accounts ta ON ta.id = tp.tracker_id
    LEFT JOIN projects p ON p.id = tp.project_id
    WHERE tp.id = ?`).get(trackerProjectId) ?? null;
}

function resolveLink(db, row, taskId) {
  if (row.link_id !== null && row.link_id !== undefined) {
    const byId = db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(row.link_id);
    if (byId) return byId;
  }
  if (taskId) {
    return db.prepare('SELECT * FROM task_tracker_links WHERE task_id = ? AND tracker_project_id = ?')
      .get(taskId, row.tracker_project_id) ?? null;
  }
  return null;
}

function escapeJql(value) {
  return String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function createLabel(payload, taskId, projectCode) {
  const labels = Array.isArray(payload?.labels) ? payload.labels.map(String) : [];
  const unique = labels.find((label) => /^aks-.+-\d+$/i.test(label) && label.toLowerCase() !== 'aks');
  if (unique) return unique;
  if (taskId) return `aks-${taskId}`;
  if (projectCode && payload?.taskNumber !== null && payload?.taskNumber !== undefined) {
    return `aks-${projectCode}-${payload.taskNumber}`;
  }
  return 'aks';
}

function browseUrl(binding, key) {
  const base = String(binding?.base_url ?? '').replace(/\/+$/, '');
  return base ? `${base}/browse/${encodeURIComponent(key)}` : null;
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

function markOutboxFailure(db, row, { status, attempts, timestamp, message, availableAt = null }) {
  transaction(db, () => {
    if (availableAt !== null && availableAt !== undefined) {
      db.prepare(`UPDATE tracker_outbox
        SET status = ?, attempts = ?, available_at = ?, locked_at = NULL, last_error = ?, updated_at = ?
        WHERE id = ?`).run(status, attempts, availableAt, message, timestamp, row.id);
    } else {
      db.prepare(`UPDATE tracker_outbox
        SET status = ?, attempts = ?, locked_at = NULL, last_error = ?, updated_at = ?
        WHERE id = ?`).run(status, attempts, message, timestamp, row.id);
    }
    if (row.tracker_project_id) {
      db.prepare('UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?')
        .run(message, timestamp, row.tracker_project_id);
    }
  });
}

function permanentFailure(db, row, message, {
  status = 'failed',
  outcome = status === 'dead' ? 'dead' : 'failed',
  clock,
  operation,
}) {
  const timestamp = clock();
  const current = db.prepare('SELECT attempts FROM tracker_outbox WHERE id = ?').get(row.id);
  const attempts = Number(current?.attempts ?? row.attempts ?? 0) + 1;
  const clean = errorMessage(message, null);
  markOutboxFailure(db, row, { status, attempts, timestamp, message: clean, availableAt: null });
  return { outcome, status, operation, attempts, error: clean };
}

function handleFailure(db, row, error, { secret, clock, operation, random }) {
  const timestamp = clock();
  const message = errorMessage(error, secret);
  const current = db.prepare('SELECT attempts FROM tracker_outbox WHERE id = ?').get(row.id);
  const attempts = Number(current?.attempts ?? row.attempts ?? 0) + 1;
  if (isRetryableError(error)) {
    if (attempts >= MAX_ATTEMPTS) {
      markOutboxFailure(db, row, { status: 'dead', attempts, timestamp, message, availableAt: null });
      return { outcome: 'dead', status: 'dead', operation, attempts, error: message };
    }
    const retryAfter = retryAfterFromError(error);
    const delay = retryAfter !== null ? retryAfter : backoffMs(attempts, random);
    const availableAt = timestamp + delay;
    markOutboxFailure(db, row, { status: 'pending', attempts, timestamp, message, availableAt });
    return {
      outcome: 'retried',
      status: 'pending',
      operation,
      attempts,
      error: message,
      availableAt,
      retryAfterMs: retryAfter,
    };
  }
  markOutboxFailure(db, row, { status: 'failed', attempts, timestamp, message, availableAt: null });
  return { outcome: 'failed', status: 'failed', operation, attempts, error: message };
}

function mappedPushStatus(config, status, provider = 'jira') {
  const target = String(status ?? '').trim();
  if (!target) return null;
  if (String(provider ?? '').trim().toLowerCase() === 'github') {
    try {
      const resolved = resolveGithubTransition(target, { config });
      return resolved.state === 'closed' ? 'Closed' : 'Open';
    } catch {
      return target;
    }
  }
  try {
    return resolvePushStatus(config, target).status;
  } catch {
    return target;
  }
}

function snapshotBaseAfterPush(db, {
  linkId,
  row,
  taskId,
  operation,
}) {
  const linkRow = linkId
    ? db.prepare('SELECT sync_snapshot FROM task_tracker_links WHERE id = ?').get(linkId)
    : null;
  const task = taskId
    ? db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId)
    : null;
  const binding = loadBinding(db, row.tracker_project_id);
  const config = parseJsonObject(binding?.config);
  const provider = binding?.provider ?? 'jira';
  const payload = parseJsonObject(row.payload);
  const parsed = parseSnapshot(linkRow?.sync_snapshot ?? '{}');
  let base;
  if (parsed.recognized) {
    base = cloneBase(parsed.base);
  } else {
    const status = task?.status ?? null;
    base = {
      local: { description: String(task?.description ?? ''), status },
      remote: {
        description: String(task?.description ?? ''),
        status: mappedPushStatus(config, status, provider) ?? status,
      },
    };
  }
  if (operation === 'create_issue' || operation === 'update_fields') {
    const description = canonicalDescription(payload.summary ?? task?.description ?? '');
    base.local.description = description;
    base.remote.description = description;
    if (operation === 'create_issue' && payload.status) {
      const target = String(payload.status);
      base.local.status = target;
      base.remote.status = mappedPushStatus(config, target, provider) ?? target;
    }
  } else if (operation === 'transition') {
    const target = String(payload.to ?? payload.status ?? task?.status ?? '').trim();
    if (target) {
      base.local.status = target;
      base.remote.status = mappedPushStatus(config, target, provider) ?? target;
    }
  }
  return base;
}

function updateLinkAfterPush(db, {
  linkId,
  row,
  taskId,
  operation,
  timestamp,
  version = null,
}) {
  if (!linkId) return;
  if (!['create_issue', 'update_fields', 'transition'].includes(operation)) {
    db.prepare(`UPDATE task_tracker_links
      SET last_synced_at = ?, last_error = NULL, updated_at = ?
      WHERE id = ?`).run(timestamp, timestamp, linkId);
    return;
  }
  const base = snapshotBaseAfterPush(db, { linkId, row, taskId, operation });
  const remoteVersion = version !== null && version !== undefined && String(version).trim() !== ''
    ? String(version)
    : new Date(Number(timestamp)).toISOString();
  const snapshot = JSON.stringify(buildSnapshot(base, remoteVersion));
  db.prepare(`UPDATE task_tracker_links
    SET last_synced_at = ?, last_error = NULL, sync_snapshot = ?, remote_version = ?, updated_at = ?
    WHERE id = ?`).run(timestamp, snapshot, remoteVersion, timestamp, linkId);
}

function completeOperation(db, row, {
  operation,
  taskId,
  link = null,
  external = null,
  timestamp,
  eventAction,
  details = {},
  version = null,
}) {
  return transaction(db, () => {
    let linkId = link?.id ?? row.link_id ?? null;
    if (operation === 'create_issue' && external) {
      db.prepare(`INSERT OR IGNORE INTO task_tracker_links(
          task_id, tracker_project_id, external_id, external_key, external_url,
          sync_state, last_synced_at, created_at, updated_at
        ) VALUES(?,?,?,?,?,'linked',?,?,?)`).run(
        taskId,
        row.tracker_project_id,
        String(external.externalId),
        String(external.externalKey),
        external.url ?? null,
        timestamp,
        timestamp,
        timestamp,
      );
      const saved = db.prepare('SELECT id FROM task_tracker_links WHERE task_id = ? AND tracker_project_id = ?')
        .get(taskId, row.tracker_project_id);
      if (saved) {
        linkId = saved.id;
        updateLinkAfterPush(db, {
          linkId,
          row,
          taskId,
          operation,
          timestamp,
          version: version ?? external.version ?? null,
        });
      }
      db.prepare(`UPDATE tracker_outbox
        SET status = 'done', link_id = ?, locked_at = NULL, last_error = NULL, updated_at = ?
        WHERE id = ?`).run(linkId, timestamp, row.id);
    } else {
      if (linkId) {
        updateLinkAfterPush(db, {
          linkId,
          row,
          taskId,
          operation,
          timestamp,
          version,
        });
      }
      db.prepare(`UPDATE tracker_outbox
        SET status = 'done', locked_at = NULL, last_error = NULL, updated_at = ?
        WHERE id = ?`).run(timestamp, row.id);
    }
    const eventDetails = { outboxId: row.id, operation, ...(details ?? {}) };
    if (external) {
      eventDetails.externalId = external.externalId;
      eventDetails.externalKey = external.externalKey;
      eventDetails.url = external.url ?? null;
      eventDetails.recovered = Boolean(external.recovered);
      eventDetails.alreadyLinked = Boolean(external.alreadyLinked);
    }
    db.prepare(`INSERT INTO tracker_events(
        tracker_project_id, task_id, action, details, actor, created_at
      ) VALUES(?,?,?,?,?,?)`).run(
      row.tracker_project_id,
      taskId ?? row.task_id ?? null,
      eventAction,
      JSON.stringify(eventDetails),
      'aks',
      timestamp,
    );
    db.prepare('UPDATE tracker_projects SET last_sync_at = ?, last_error = NULL, updated_at = ? WHERE id = ?')
      .run(timestamp, timestamp, row.tracker_project_id);
    return linkId;
  });
}

function createPayloadForOperation(payload, binding, label) {
  const projectKey = payload.projectKey ?? payload.project_key
    ?? binding.external_project_key ?? binding.external_project_id ?? null;
  const labels = Array.isArray(payload.labels) ? payload.labels.map(String) : [];
  if (!labels.length) labels.push('aks');
  if (label && !labels.includes(label)) labels.push(label);
  return {
    projectKey,
    summary: payload.summary,
    description: payload.description ?? '',
    issueType: payload.issueType ?? payload.issue_type ?? 'Task',
    labels,
  };
}

export async function processOp(db, opInput, deps = {}) {
  if (!opInput || opInput.id === undefined || opInput.id === null) {
    throw new Error('processOp requires an outbox operation with an id');
  }
  const row = db.prepare('SELECT * FROM tracker_outbox WHERE id = ?').get(opInput.id) ?? opInput;
  const operation = normalizeOperation(row.operation);
  const payload = parseJsonObject(row.payload);
  const taskId = row.task_id ?? payload.taskId ?? payload.task_id ?? null;
  const clock = makeClock(deps.now);
  const binding = loadBinding(db, row.tracker_project_id);
  if (!binding) {
    return permanentFailure(db, row, 'Tracker binding not found for outbox operation', {
      status: 'dead',
      clock,
      operation,
    });
  }
  if (binding.account_status && binding.account_status !== 'active') {
    return permanentFailure(db, row, `Tracker account ${binding.tracker_id} is disabled`, {
      status: 'failed',
      clock,
      operation,
    });
  }
  if (!SUPPORTED_OPERATIONS.has(operation)) {
    return permanentFailure(db, row, `Unsupported tracker operation: ${row.operation ?? '(none)'}`, {
      status: 'failed',
      clock,
      operation,
    });
  }
  if (operation === 'create_issue' && !taskId) {
    return permanentFailure(db, row, 'Outbox create_issue operation has no task_id', {
      status: 'failed',
      clock,
      operation,
    });
  }
  const link = resolveLink(db, row, taskId);
  if (operation !== 'create_issue' && !link) {
    return permanentFailure(
      db,
      row,
      `No tracker link for ${taskId ?? 'unknown task'}; ${operation} requires a linked issue`,
      { status: 'dead', clock, operation },
    );
  }

  let secret = null;
  try {
    if (operation === 'create_issue' && link) {
      const timestamp = clock();
      const external = {
        externalId: link.external_id,
        externalKey: link.external_key,
        url: link.external_url,
        alreadyLinked: true,
        version: link.remote_version ?? null,
      };
      completeOperation(db, row, {
        operation,
        taskId,
        link,
        external,
        timestamp,
        eventAction: 'create',
        details: { alreadyLinked: true },
      });
      return {
        outcome: 'done',
        status: 'done',
        operation,
        externalId: external.externalId,
        externalKey: external.externalKey,
        url: external.url,
        alreadyLinked: true,
      };
    }

    secret = resolveSecret(binding.secret_ref, {
      p: deps.p ?? paths(),
      env: deps.env ?? process.env,
    });
    const adapter = createAdapter(binding, secret, clock, deps);

    if (operation === 'create_issue') {
      const label = createLabel(payload, taskId, binding.project_code);
      const projectKey = payload.projectKey ?? payload.project_key
        ?? binding.external_project_key ?? binding.external_project_id ?? null;
      let external = null;
      const recoverySearch = Number(row.attempts ?? 0) > 0
        || String(row.last_error ?? '') === STALE_REQUEUE_NOTE;
      if (recoverySearch) {
        const jqlParts = [];
        if (projectKey) jqlParts.push(`project = "${escapeJql(projectKey)}"`);
        jqlParts.push(`labels = "${escapeJql(label)}"`);
        const found = await adapter.searchIssues({ jql: jqlParts.join(' AND '), limit: 50 });
        const issues = Array.isArray(found?.issues) ? found.issues : [];
        if (issues.length > 1) {
          const keys = issues.map((issue) => issue?.key ?? issue?.id ?? '?').join(', ');
          return permanentFailure(
            db,
            row,
            `Create conflict: ${issues.length} issues found for label ${label} (${keys})`,
            { status: 'failed', outcome: 'conflict', clock, operation },
          );
        }
        if (issues.length === 1) {
          const issue = issues[0];
          if (!issue?.key) throw new Error(`Search by label ${label} returned an issue without a key`);
          external = {
            externalId: issue.id === null || issue.id === undefined ? String(issue.key) : String(issue.id),
            externalKey: String(issue.key),
            url: issue.url ?? browseUrl(binding, issue.key),
            recovered: true,
            version: issue.updated ?? null,
          };
        }
      }
      if (!external) {
        const config = parseJsonObject(binding.config);
        const createPayload = createPayloadForOperation(payload, binding, label);
        const milestone = config.milestone ?? config.default_milestone;
        if (milestone !== undefined && milestone !== null) createPayload.milestone = milestone;
        const created = await adapter.createIssue({
          ...createPayload,
          assignee: resolvePushAssignee(config, payload),
        });
        if (!created?.key) throw new Error('createIssue returned no issue key');
        external = {
          externalId: created.externalId === null || created.externalId === undefined
            ? String(created.key)
            : String(created.externalId),
          externalKey: String(created.key),
          url: created.url ?? browseUrl(binding, created.key),
          recovered: false,
          version: created.version ?? null,
        };
      }
      const timestamp = clock();
      completeOperation(db, row, {
        operation,
        taskId,
        external,
        timestamp,
        eventAction: 'create',
      });
      return {
        outcome: 'done',
        status: 'done',
        operation,
        ...external,
      };
    }

    if (operation === 'transition') {
      const target = payload.to ?? payload.status ?? null;
      const config = parseJsonObject(binding.config);
      const result = await adapter.transitionIssue({
        issueKey: link.external_key,
        status: target,
        mapping: config,
      });
      const timestamp = clock();
      completeOperation(db, row, {
        operation,
        taskId: taskId ?? link.task_id,
        link,
        timestamp,
        eventAction: 'transition',
        version: result?.version ?? null,
        details: {
          externalKey: link.external_key,
          status: target,
          transitionId: result?.id ?? null,
        },
      });
      return { outcome: 'done', status: 'done', operation, externalKey: link.external_key };
    }

    if (operation === 'update_fields') {
      const config = parseJsonObject(binding.config);
      const result = await adapter.updateIssue({
        issueKey: link.external_key,
        summary: payload.summary,
        labels: payload.labels,
        assignee: resolvePushAssignee(config, payload),
      });
      const timestamp = clock();
      completeOperation(db, row, {
        operation,
        taskId: taskId ?? link.task_id,
        link,
        timestamp,
        eventAction: 'update',
        version: result?.version ?? null,
        details: {
          externalKey: link.external_key,
          summary: payload.summary ?? null,
          url: result?.url ?? null,
        },
      });
      return { outcome: 'done', status: 'done', operation, externalKey: link.external_key };
    }

    const bodyText = String(payload.note ?? payload.body ?? payload.text ?? '').trim();
    if (!bodyText) throw new Error('comment operation requires a non-empty note');
    const extras = [];
    if (payload.score !== null && payload.score !== undefined && payload.score !== '') {
      const scoreText = `${payload.score}/10`;
      if (!bodyText.includes(scoreText)) extras.push(`Score: ${scoreText}`);
    }
    const reportPath = payload.reportPath ?? payload.report_path ?? null;
    if (reportPath && !bodyText.includes(String(reportPath))) extras.push(`Report: ${reportPath}`);
    const commentBody = [bodyText, ...extras].join('\n');
    const comment = await adapter.addComment({
      issueKey: link.external_key,
      body: commentBody,
      marker: payload.marker ?? `[aks:outbox:${row.id}]`,
    });
    const timestamp = clock();
    completeOperation(db, row, {
      operation,
      taskId: taskId ?? link.task_id,
      link,
      timestamp,
      eventAction: 'comment',
      details: {
        externalKey: link.external_key,
        commentId: comment?.id ?? null,
      },
    });
    return { outcome: 'done', status: 'done', operation, externalKey: link.external_key };
  } catch (error) {
    return handleFailure(db, row, error, { secret, clock, operation, random: deps.random });
  }
}

async function pushProject(db, {
  project = null,
  limit = DEFAULT_SYNC_LIMIT,
  offline = false,
  dryRun = false,
  budgetMs = DEFAULT_SYNC_BUDGET_MS,
  wait = false,
  now,
  random,
  deps = {},
} = {}) {
  const clock = makeClock(now ?? deps.now);
  const resolvedProject = resolveProjectRow(db, project);
  const bindings = selectBindings(db, resolvedProject);
  if (!bindings.length) {
    const empty = {
      claimed: 0,
      done: 0,
      failed: 0,
      dead: 0,
      conflicts: 0,
      skippedNoBinding: 1,
      pending: 0,
      offline: Boolean(offline),
      dryRun: Boolean(dryRun),
      budgetExhausted: false,
    };
    return { ...empty, human: humanSummary(empty, { noBindings: true }) };
  }
  const ids = bindings.map((binding) => Number(binding.id));
  const parsedLimit = Number(limit);
  const max = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.floor(parsedLimit)
    : DEFAULT_SYNC_LIMIT;

  if (dryRun || offline) {
    const timestamp = clock();
    const totalPending = countPending(db, ids, timestamp, false);
    const readyPending = countPending(db, ids, timestamp, true);
    const counts = {
      claimed: offline ? totalPending : readyPending,
      done: 0,
      failed: 0,
      dead: 0,
      conflicts: 0,
      skippedNoBinding: 0,
      pending: totalPending,
      offline: Boolean(offline),
      dryRun: Boolean(dryRun),
      budgetExhausted: false,
    };
    return { ...counts, human: humanSummary(counts, { offline, dryRun }) };
  }

  const startedAt = clock();
  const parsedBudget = Number(budgetMs);
  const effectiveBudget = Number.isFinite(parsedBudget) && parsedBudget > 0
    ? parsedBudget
    : DEFAULT_SYNC_BUDGET_MS;
  const deadline = wait ? Number.POSITIVE_INFINITY : startedAt + effectiveBudget;
  const counts = {
    claimed: 0,
    done: 0,
    failed: 0,
    dead: 0,
    conflicts: 0,
    skippedNoBinding: 0,
    pending: 0,
    offline: false,
    dryRun: false,
    budgetExhausted: false,
  };
  let remaining = max;
  const baseDeps = random === undefined || deps.random !== undefined ? deps : { ...deps, random };
  const childDeps = {
    ...baseDeps,
    now: clock,
    p: baseDeps.p ?? paths(),
    env: baseDeps.env ?? process.env,
  };

  const processBatch = async (batch) => {
    if (!batch.length) return false;
    // Keep all operations of a tracker project together and sequential: no
    // concurrency across rows, and one active batch per pass (limit is enforced
    // by claimOps and `remaining`).
    const groups = new Map();
    for (const row of batch) {
      const key = row.tracker_project_id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const ordered = [];
    for (const group of groups.values()) ordered.push(...group);
    for (let index = 0; index < ordered.length; index += 1) {
      if (!wait && clock() >= deadline) {
        releaseOps(db, ordered.slice(index).map((row) => row.id), clock());
        counts.budgetExhausted = true;
        return true;
      }
      const current = ordered[index];
      if (current.task_id) {
        // An earlier operation for this task may have just failed back to
        // pending/retry inside this batch; never deliver a later one first.
        const blocker = db.prepare(`SELECT id FROM tracker_outbox
          WHERE tracker_project_id = ? AND task_id = ? AND id < ?
            AND status IN ('pending', 'running') LIMIT 1`)
          .get(current.tracker_project_id, current.task_id, current.id);
        if (blocker) {
          releaseOps(db, [current.id], clock());
          remaining -= 1;
          if (remaining <= 0) return false;
          continue;
        }
      }
      const result = await processOp(db, current, childDeps);
      counts.claimed += 1;
      if (result.outcome === 'done') counts.done += 1;
      else if (result.outcome === 'dead') counts.dead += 1;
      else if (result.outcome === 'conflict') counts.conflicts += 1;
      else counts.failed += 1;
      remaining -= 1;
      if (remaining <= 0) {
        if (index + 1 < ordered.length) {
          releaseOps(db, ordered.slice(index + 1).map((row) => row.id), clock());
        }
        return false;
      }
    }
    return false;
  };

  while (remaining > 0) {
    if (!wait && clock() >= deadline) {
      counts.budgetExhausted = true;
      break;
    }
    const batch = claimOps(db, {
      limit: remaining,
      now: clock(),
      trackerProjectIds: ids,
    });
    if (!batch.length) break;
    const released = await processBatch(batch);
    if (released) break;
  }

  counts.pending = countPending(db, ids, clock(), false);
  return { ...counts, human: humanSummary(counts) };
}

function pullSyncResult(pull, { direction = 'pull', offline = false, dryRun = false } = {}) {
  const errors = Array.isArray(pull.errors) ? pull.errors : [];
  const base = {
    claimed: 0,
    done: 0,
    failed: 0,
    dead: 0,
    conflicts: Array.isArray(pull.conflicts) ? pull.conflicts.length : 0,
    skippedNoBinding: 0,
    pending: 0,
    offline: Boolean(offline),
    dryRun: Boolean(dryRun),
    budgetExhausted: false,
    direction,
    fetched: Number(pull.fetched ?? 0),
    imported: Number(pull.imported ?? 0),
    planned: Number(pull.planned ?? 0),
    skipped: Number(pull.skipped ?? 0),
    comments_saved: Number(pull.comments_saved ?? 0),
    comments_skipped: Number(pull.comments_skipped ?? 0),
    pullErrors: errors.length,
    errors,
    pull,
  };
  const stats = `fetched ${base.fetched}, imported ${base.imported}, skipped ${base.skipped}, errors ${base.pullErrors}`;
  const label = dryRun ? 'dry-run' : (offline ? 'offline' : 'pull');
  return {
    ...base,
    human: `Tracker sync (${label}): ${stats}`,
  };
}

function parseJobStats(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function trackerSyncJobSummary(result, direction) {
  const errors = Array.isArray(result?.errors)
    ? result.errors.map((entry) => truncate(redact(String(entry?.message ?? entry ?? '')), 300)).slice(0, 20)
    : [];
  return {
    direction,
    claimed: Number(result?.claimed ?? 0),
    done: Number(result?.done ?? 0),
    failed: Number(result?.failed ?? 0),
    dead: Number(result?.dead ?? 0),
    conflicts: Number(result?.conflicts ?? 0),
    pending: Number(result?.pending ?? 0),
    offline: Boolean(result?.offline),
    dryRun: Boolean(result?.dryRun),
    budgetExhausted: Boolean(result?.budgetExhausted),
    fetched: Number(result?.fetched ?? 0),
    imported: Number(result?.imported ?? 0),
    planned: Number(result?.planned ?? 0),
    skipped: Number(result?.skipped ?? 0),
    comments_saved: Number(result?.comments_saved ?? 0),
    comments_skipped: Number(result?.comments_skipped ?? 0),
    pullErrors: Number(result?.pullErrors ?? 0),
    errors,
    human: truncate(redact(String(result?.human ?? '')), 500),
  };
}

function claimTrackerSyncJob(db, jobId, timestamp, excludeIds = []) {
  const staleBefore = timestamp - STALE_RUNNING_MS;
  return transaction(db, () => {
    const candidates = db.prepare(`SELECT id FROM jobs
      WHERE kind = 'aks-tracker-sync'
        AND (status = 'queued' OR (status = 'running' AND (started_at IS NULL OR started_at <= ?)))
        ${jobId === null || jobId === undefined ? '' : 'AND id = ?'}
      ORDER BY id`).all(...(jobId === null || jobId === undefined ? [staleBefore] : [staleBefore, Number(jobId)]));
    for (const candidate of candidates) {
      if (excludeIds.includes(Number(candidate.id))) continue;
      const info = db.prepare(`UPDATE jobs SET status = 'running', started_at = ?, error = NULL
        WHERE id = ? AND kind = 'aks-tracker-sync'
          AND (status = 'queued' OR (status = 'running' AND (started_at IS NULL OR started_at <= ?)))`)
        .run(timestamp, candidate.id, staleBefore);
      if (!info.changes) continue;
      return db.prepare('SELECT * FROM jobs WHERE id = ?').get(candidate.id);
    }
    return null;
  });
}

function finishTrackerSyncJob(db, jobId, { status, requestStats, summary = null, error = null, timestamp }) {
  const stats = { ...requestStats };
  if (summary) stats.result = summary;
  delete stats.queued;
  transaction(db, () => {
    db.prepare(`UPDATE jobs SET status = ?, finished_at = ?, stats = ?, error = ?
      WHERE id = ? AND status = 'running'`)
      .run(status, timestamp, JSON.stringify(stats), error ? truncate(redact(String(error)), 500) : null, jobId);
  });
}

async function executeClaimedTrackerSyncJob(db, claimed, deps, clock) {
  const requestStats = parseJobStats(claimed.stats);
  try {
    const direction = String(requestStats.direction ?? 'push').trim().toLowerCase();
    if (!['push', 'pull', 'both'].includes(direction)) throw new Error(`Invalid queued tracker sync direction: ${direction}`);
    const rawLimit = Number(requestStats.limit ?? DEFAULT_SYNC_LIMIT);
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 ? rawLimit : DEFAULT_SYNC_LIMIT;
    const projectRef = requestStats.projectId ?? requestStats.project ?? null;
    const project = projectRef ? resolveProjectRow(db, projectRef) : null;
    const result = await syncProject(db, {
      project,
      direction,
      jql: requestStats.jql ?? null,
      limit,
      offline: Boolean(requestStats.offline),
      dryRun: Boolean(requestStats.dryRun),
      wait: true,
      budgetMs: requestStats.budgetMs,
      now: clock(),
      deps: {
        p: deps.p ?? paths(),
        env: deps.env ?? process.env,
        ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
        ...(deps.adapterFactory !== undefined ? { adapterFactory: deps.adapterFactory } : {}),
        ...(deps.random !== undefined ? { random: deps.random } : {}),
        ...(deps.sleep !== undefined ? { sleep: deps.sleep } : {}),
        ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
        now: clock,
      },
    });
    const summary = trackerSyncJobSummary(result, direction);
    finishTrackerSyncJob(db, claimed.id, { status: 'ok', requestStats, summary, error: null, timestamp: clock() });
    return { jobId: Number(claimed.id), status: 'ok', result: summary };
  } catch (error) {
    const message = errorMessage(error, null);
    finishTrackerSyncJob(db, claimed.id, { status: 'error', requestStats, summary: null, error: message, timestamp: clock() });
    return { jobId: Number(claimed.id), status: 'error', error: message };
  }
}

export async function runQueuedTrackerSyncJob(db, jobId, deps = {}) {
  const clock = makeClock(deps.now);
  const claimed = claimTrackerSyncJob(db, jobId, clock());
  if (!claimed) return { jobId: jobId === undefined || jobId === null ? null : Number(jobId), status: 'skipped' };
  return executeClaimedTrackerSyncJob(db, claimed, deps, clock);
}

export async function runQueuedTrackerSyncJobs(db, deps = {}) {
  const clock = makeClock(deps.now);
  const maxJobs = Number.isInteger(Number(deps.maxJobs)) && Number(deps.maxJobs) >= 1 ? Number(deps.maxJobs) : 10;
  const seen = new Set();
  const processed = [];
  while (processed.length < maxJobs) {
    const next = claimTrackerSyncJob(db, null, clock(), [...seen]);
    if (!next) break;
    seen.add(Number(next.id));
    processed.push(await executeClaimedTrackerSyncJob(db, next, deps, clock));
  }
  return { processed: processed.length, jobs: processed };
}

export async function syncProject(db, {
  direction = 'push',
  jql = null,
  ...options
} = {}) {
  const dir = String(direction ?? 'push').trim().toLowerCase();
  if (!['push', 'pull', 'both'].includes(dir)) {
    throw new Error('--direction must be one of push|pull|both');
  }
  if (dir === 'push') return pushProject(db, options);
  const offline = Boolean(options.offline);
  const dryRun = Boolean(options.dryRun);
  const resolvedProject = resolveProjectRow(db, options.project);
  const pullDeps = options.deps ?? {};
  if (dir === 'pull') {
    const pull = await pullProject(db, {
      project: resolvedProject,
      jql,
      limit: options.limit ?? DEFAULT_SYNC_LIMIT,
      offline,
      dryRun,
      now: options.now,
      deps: {
        ...pullDeps,
        ...(options.random !== undefined && pullDeps.random === undefined ? { random: options.random } : {}),
      },
    });
    return pullSyncResult(pull, { direction: 'pull', offline, dryRun });
  }
  const push = await pushProject(db, options);
  const pull = await pullProject(db, {
    project: resolvedProject,
    jql,
    limit: options.limit ?? DEFAULT_SYNC_LIMIT,
    offline,
    dryRun,
    now: options.now,
    deps: {
      ...pullDeps,
      ...(options.random !== undefined && pullDeps.random === undefined ? { random: options.random } : {}),
    },
  });
  const pullView = pullSyncResult(pull, { direction: 'both', offline, dryRun });
  const pullHasBindings = Array.isArray(pull.bindings) && pull.bindings.length > 0;
  return {
    ...push,
    direction: 'both',
    skippedNoBinding: push.skippedNoBinding && !pullHasBindings ? 1 : 0,
    conflicts: Number(push.conflicts ?? 0) + Number(pullView.conflicts ?? 0),
    fetched: pullView.fetched,
    imported: pullView.imported,
    planned: pullView.planned,
    skipped: pullView.skipped,
    comments_saved: pullView.comments_saved,
    comments_skipped: pullView.comments_skipped,
    pullErrors: pullView.pullErrors,
    errors: pullView.errors,
    pull,
    human: `${push.human}; ${pullView.human}`,
  };
}
