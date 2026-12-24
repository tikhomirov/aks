// Pull/import: poll external tracker issues with JQL and turn them into AKS
// backlog tasks. Network requests always happen outside a DB transaction; the
// batch apply (tasks, links, events, cursor) is atomic.

import { transaction } from '../db.mjs';
import { paths } from '../paths.mjs';
import { redact, truncate } from '../util.mjs';
import { IMPORT_POLICIES, resolveSecret } from './config.mjs';
import { createTrackerAdapter } from './registry.mjs';
import { resolvePullStatus } from './mapping.mjs';
import { remember } from '../modules/memory/index.mjs';
import {
  allowRemoteClose,
  isTaskGated,
  openConflictCount,
  openConflictForField,
  upsertConflict,
} from './conflicts.mjs';
import { buildSnapshot, canonicalDescription, cloneBase, parseSnapshot } from './snapshot.mjs';
import {
  applyRemoteTaskUpdate,
  externalKeyNumber,
  importConflictError,
  importTask,
  isFinalStatus,
} from '../modules/tasks/index.mjs';

export const DEFAULT_IMPORT_LIMIT = 50;
export const CURSOR_OVERLAP_MS = 2 * 60_000;
export const COMMENT_POLICIES = Object.freeze(['off', 'pull']);
const PULL_DIRECTIONS = new Set(['pull', 'both']);
const AKS_MARKER_RE = /\[aks:(?:outbox:|event)/i;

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

function sourceConfig(source) {
  let config = source;
  if (typeof config === 'string') config = parseJsonObject(config);
  else if (config && typeof config === 'object' && typeof config.config === 'string') {
    config = parseJsonObject(config.config);
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) config = {};
  return config;
}

export function resolveImportPolicy(source) {
  const config = sourceConfig(source);
  const raw = config.import ?? config.sync?.import ?? 'off';
  const policy = String(raw ?? '').trim().toLowerCase() || 'off';
  if (!IMPORT_POLICIES.includes(policy)) {
    throw new Error(`Invalid import policy: ${raw}. Allowed: ${IMPORT_POLICIES.join('|')}`);
  }
  return policy;
}

export function resolveCommentsPolicy(source) {
  const config = sourceConfig(source);
  const raw = config.comments ?? config.sync?.comments ?? 'off';
  const policy = String(raw ?? '').trim().toLowerCase() || 'off';
  if (!COMMENT_POLICIES.includes(policy)) {
    throw new Error(`Invalid comments policy: ${raw}. Allowed: ${COMMENT_POLICIES.join('|')}`);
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

function selectIssuesForComments(db, binding, policy, issues) {
  const config = parseJsonObject(binding.config);
  const linked = new Map(db.prepare('SELECT external_id, task_id FROM task_tracker_links WHERE tracker_project_id = ?')
    .all(binding.id).map((row) => [String(row.external_id), row.task_id]));
  const seen = new Set();
  const selected = [];
  for (const issue of issues) {
    const extId = externalIdOf(issue);
    const extKey = externalKeyOf(issue);
    if (!extId || !extKey || seen.has(extId)) continue;
    seen.add(extId);
    if (linked.has(extId)) {
      selected.push(issue);
      continue;
    }
    if (policy === 'backlog') {
      selected.push(issue);
      continue;
    }
    if (policy === 'active') {
      const mapped = resolvePullStatus(
        config,
        issue.status?.name ?? null,
        issue.status?.categoryKey ?? issue.status?.category ?? null,
        issue.status?.id ?? null,
      );
      if (mapped === 'in_progress') selected.push(issue);
    }
  }
  return selected;
}

async function fetchBindingComments(db, binding, policy, issues, adapter, secret) {
  const commentsPolicy = resolveCommentsPolicy(binding);
  if (commentsPolicy !== 'pull') return { policy: commentsPolicy, byIssue: new Map() };
  const byIssue = new Map();
  for (const issue of selectIssuesForComments(db, binding, policy, issues)) {
    const extId = externalIdOf(issue);
    const extKey = externalKeyOf(issue);
    try {
      const response = await adapter.listComments({ issueKey: extKey });
      const comments = Array.isArray(response?.comments) ? response.comments : null;
      if (!comments) throw new Error('listComments returned an invalid response');
      for (const comment of comments) {
        if (!comment || typeof comment !== 'object'
          || comment.id === null || comment.id === undefined || String(comment.id).trim() === '') {
          throw new Error('listComments returned a comment without an id');
        }
      }
      byIssue.set(extId, { issueKey: extKey, comments, error: null });
    } catch (error) {
      byIssue.set(extId, {
        issueKey: extKey,
        comments: [],
        error: {
          binding_id: binding.id,
          issue_id: extId,
          issue_key: extKey,
          error: scrubError(error, secret),
        },
      });
    }
  }
  return { policy: commentsPolicy, byIssue };
}

function commentAuthorLabel(author) {
  if (!author) return 'unknown';
  if (typeof author === 'string') return author;
  return author.displayName ?? author.name ?? author.identity ?? author.accountId ?? 'unknown';
}

function providerLabel(provider) {
  if (provider === 'github') return 'GitHub';
  if (provider === 'jira') return 'Jira';
  return provider ? `${provider[0].toUpperCase()}${provider.slice(1)}` : 'Tracker';
}

function saveIssueComments(db, { binding, issue, taskId, comments, timestamp }) {
  const result = { saved: 0, skipped: 0, errors: [] };
  if (!comments || !taskId) return result;
  const provider = String(binding.provider ?? 'jira').trim().toLowerCase() || 'jira';
  const providerName = providerLabel(provider);
  const extId = externalIdOf(issue);
  const extKey = externalKeyOf(issue);
  const payload = comments.byIssue?.get(extId);
  if (!payload) return result;
  if (payload.error) {
    result.errors.push(payload.error);
    return result;
  }
  for (const comment of payload.comments) {
    const commentId = String(comment.id).trim();
    const key = `${provider}.comment.${extId}.${commentId}`;
    const body = String(comment.body ?? '').trim();
    if (!body) {
      result.skipped += 1;
      continue;
    }
    if (AKS_MARKER_RE.test(body)) {
      result.skipped += 1;
      continue;
    }
    try {
      const existing = db.prepare(`SELECT id FROM memories
        WHERE key = ? AND COALESCE(project_id, '') = COALESCE(?, '')
        LIMIT 1`).get(key, binding.project_id);
      if (existing) {
        result.skipped += 1;
        continue;
      }
      const author = comment.author ?? null;
      const sourceRef = comment.url ?? `${extKey}#comment-${commentId}`;
      remember(db, {
        scope: 'task',
        project: binding.project_id,
        taskId,
        type: 'reference',
        key,
        title: `${providerName} comment ${extKey} by ${commentAuthorLabel(author)}`,
        text: body,
        source: provider,
        sourceRef,
        metadata: {
          provider,
          binding_id: binding.id,
          issue_id: extId,
          issue_key: extKey,
          comment_id: commentId,
          author,
          created: comment.created ?? null,
          updated: comment.updated ?? null,
          url: comment.url ?? null,
          imported_at: timestamp,
        },
      });
      result.saved += 1;
    } catch (error) {
      result.errors.push({
        binding_id: binding.id,
        issue_id: extId,
        issue_key: extKey,
        error: truncate(redact(String(error?.message ?? error)), 500),
      });
    }
  }
  return result;
}

function operatePlan(db, binding, issues, { policy, preserveNumber, predictNumbers = false }) {
  const config = parseJsonObject(binding.config);
  const existingLinks = new Map(db.prepare('SELECT * FROM task_tracker_links WHERE tracker_project_id = ?')
    .all(binding.id).map((row) => [String(row.external_id), row]));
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
    if (seen.has(extId)) {
      skipped.push({ external_id: extId, external_key: extKey, reason: 'duplicate-in-page' });
      continue;
    }
    seen.add(extId);
    if (existingLinks.has(extId)) {
      const link = existingLinks.get(extId);
      items.push({
        issue,
        extId,
        extKey,
        kind: 'linked',
        link,
        taskId: link.task_id,
        conflict: false,
      });
      continue;
    }
    if (policy === 'active') {
      const mapped = resolvePullStatus(
        config,
        issue.status?.name ?? null,
        issue.status?.categoryKey ?? issue.status?.category ?? null,
        issue.status?.id ?? null,
      );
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
    items.push({ issue, extId, extKey, kind: 'new', link: null, taskId: null, conflict: false });
  }

  const projectCode = binding.project_code;
  const newItems = items.filter((item) => item.kind !== 'linked');
  if (preserveNumber) {
    const claims = new Map();
    for (const item of newItems) {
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
    for (const item of newItems) {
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
    action: item.kind === 'linked' ? 'linked' : (item.conflict ? 'conflict' : 'import'),
    task_id: item.taskId ?? null,
    external_id: item.extId,
    external_key: item.extKey,
  }));
}

function conflictDescriptor(conflict, taskId) {
  return {
    id: conflict.id,
    link_id: conflict.link_id,
    task_id: taskId ?? null,
    field: conflict.field,
    type: conflict.type ?? 'diverged',
    status: conflict.status,
  };
}

function applyLinkedIssueUpdate(db, { link: linkInput, issue, binding, timestamp }) {
  const link = db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(linkInput.id);
  if (!link) return { action: 'missing', applied: [], conflicts: [], linked: false };
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(link.task_id);
  if (!task) return { action: 'missing', applied: [], conflicts: [], linked: false };
  const config = parseJsonObject(binding.config);
  const remoteDesc = canonicalDescription(issue.summary ?? '');
  const remoteStatusRaw = issue.status?.name ?? null;
  const mappedStatus = resolvePullStatus(
    config,
    issue.status?.name ?? null,
    issue.status?.categoryKey ?? issue.status?.category ?? null,
    issue.status?.id ?? null,
  );
  const parsed = parseSnapshot(link.sync_snapshot);
  const extraSnapshot = parsed.raw && typeof parsed.raw === 'object' ? parsed.raw : {};
  const remoteVersion = issue.updated ?? link.remote_version ?? null;

  let base;
  if (parsed.recognized) {
    base = cloneBase(parsed.base);
  } else if (extraSnapshot.summary !== undefined || extraSnapshot.status !== undefined) {
    // Migrate a T-12 import snapshot (summary/status/updated) to base form.
    const legacySummary = extraSnapshot.summary !== null && extraSnapshot.summary !== undefined
      ? canonicalDescription(extraSnapshot.summary)
      : canonicalDescription(task.description);
    const legacyStatusName = typeof extraSnapshot.status === 'string'
      ? extraSnapshot.status
      : (extraSnapshot.status?.name ?? null);
    base = {
      local: {
        description: legacySummary || canonicalDescription(task.description),
        status: 'planned',
      },
      remote: {
        description: legacySummary || remoteDesc,
        status: legacyStatusName,
      },
    };
  } else {
    // Legacy link without a snapshot: establish a safe baseline from current
    // state instead of overwriting the local task. Gate protection still
    // applies if the remote issue is trying to close a gated task.
    base = {
      local: { description: task.description, status: task.status },
      remote: { description: remoteDesc, status: remoteStatusRaw },
    };
    const conflicts = [];
    const closing = mappedStatus !== null && isFinalStatus(mappedStatus);
    if (closing && !isFinalStatus(task.status) && isTaskGated(db, null, task)) {
      const saved = upsertConflict(db, {
        linkId: link.id,
        field: 'status',
        type: 'remote_closed',
        baseValue: task.status,
        localValue: task.status,
        remoteValue: remoteStatusRaw,
        timestamp,
      });
      conflicts.push(conflictDescriptor(saved.conflict, task.id));
      const snapshot = JSON.stringify(buildSnapshot(base, remoteVersion));
      const openCount = openConflictCount(db, link.id);
      db.prepare(`UPDATE task_tracker_links
        SET remote_version = ?, sync_snapshot = ?, sync_state = ?, last_synced_at = ?,
            last_error = NULL, updated_at = ?
        WHERE id = ?`).run(
        remoteVersion,
        snapshot,
        openCount > 0 ? 'conflict' : 'linked',
        timestamp,
        timestamp,
        link.id,
      );
      return { action: 'conflict', applied: [], conflicts, linked: true };
    }
    const snapshot = JSON.stringify(buildSnapshot(base, remoteVersion));
    const openCount = openConflictCount(db, link.id);
    db.prepare(`UPDATE task_tracker_links
      SET remote_version = ?, sync_snapshot = ?, sync_state = ?, last_synced_at = ?,
          last_error = NULL, updated_at = ?
      WHERE id = ?`).run(
      remoteVersion,
      snapshot,
      openCount > 0 ? 'conflict' : 'linked',
      timestamp,
      timestamp,
      link.id,
    );
    return { action: 'unchanged', applied: [], conflicts: [], linked: true };
  }

  const gated = isTaskGated(db, null, task);
  const allowClose = allowRemoteClose(config);
  const applied = [];
  const conflicts = [];
  let currentTask = task;
  let conflictTouched = false;

  // description (mapped from Jira summary)
  {
    const open = openConflictForField(db, link.id, 'description');
    const localDesc = String(currentTask.description ?? '');
    const baseLocal = String(base.local.description ?? '');
    const baseRemote = String(base.remote.description ?? '');
    const localChanged = localDesc !== baseLocal;
    const remoteChanged = remoteDesc !== baseRemote;
    if (open) {
      conflictTouched = true;
      if (remoteChanged || String(open.remote_value ?? '') !== remoteDesc) {
        const saved = upsertConflict(db, {
          linkId: link.id,
          field: 'description',
          type: open.type ?? 'diverged',
          baseValue: baseLocal,
          localValue: localDesc,
          remoteValue: remoteDesc,
          timestamp,
        });
        conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
      } else {
        conflicts.push(conflictDescriptor(open, currentTask.id));
      }
    } else if (remoteChanged) {
      if (localChanged && localDesc !== remoteDesc) {
        const saved = upsertConflict(db, {
          linkId: link.id,
          field: 'description',
          type: 'diverged',
          baseValue: baseLocal,
          localValue: localDesc,
          remoteValue: remoteDesc,
          timestamp,
        });
        conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
        conflictTouched = true;
      } else {
        if (localDesc !== remoteDesc && remoteDesc) {
          currentTask = applyRemoteTaskUpdate(db, currentTask.id, { description: remoteDesc, timestamp });
          applied.push('description');
        }
        base.local.description = remoteDesc;
        base.remote.description = remoteDesc;
      }
    }
  }

  // status (mapped through status.pull / default mapping / category)
  {
    const open = openConflictForField(db, link.id, 'status');
    const localStatus = currentTask.status;
    const baseLocal = base.local.status ?? null;
    const baseRemote = base.remote.status ?? null;
    const localChanged = localStatus !== baseLocal;
    const remoteChanged = remoteStatusRaw !== baseRemote;
    const mapped = mappedStatus;
    const closing = mapped !== null && isFinalStatus(mapped);
    if (open) {
      conflictTouched = true;
      const nextType = closing && gated && !isFinalStatus(localStatus)
        ? 'remote_closed'
        : (open.type ?? 'diverged');
      if (
        remoteChanged
        || String(open.remote_value ?? '') !== String(remoteStatusRaw ?? '')
        || nextType !== open.type
      ) {
        const saved = upsertConflict(db, {
          linkId: link.id,
          field: 'status',
          type: nextType,
          baseValue: baseLocal,
          localValue: localStatus,
          remoteValue: remoteStatusRaw,
          timestamp,
        });
        conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
      } else {
        conflicts.push(conflictDescriptor(open, currentTask.id));
      }
    } else if (remoteChanged && remoteStatusRaw !== null) {
      if (mapped === null) {
        // Unmapped remote status: leave the field untouched (cursor still advances).
      } else if (closing) {
        if (isFinalStatus(localStatus)) {
          if (localStatus === mapped) {
            base.local.status = mapped;
            base.remote.status = remoteStatusRaw;
          } else {
            const saved = upsertConflict(db, {
              linkId: link.id,
              field: 'status',
              type: 'remote_closed',
              baseValue: baseLocal,
              localValue: localStatus,
              remoteValue: remoteStatusRaw,
              timestamp,
            });
            conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
            conflictTouched = true;
          }
        } else if (gated || !allowClose) {
          const saved = upsertConflict(db, {
            linkId: link.id,
            field: 'status',
            type: 'remote_closed',
            baseValue: baseLocal,
            localValue: localStatus,
            remoteValue: remoteStatusRaw,
            timestamp,
          });
          conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
          conflictTouched = true;
        } else if (localChanged && localStatus !== mapped) {
          const saved = upsertConflict(db, {
            linkId: link.id,
            field: 'status',
            type: 'remote_closed',
            baseValue: baseLocal,
            localValue: localStatus,
            remoteValue: remoteStatusRaw,
            timestamp,
          });
          conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
          conflictTouched = true;
        } else {
          if (localStatus !== mapped) {
            currentTask = applyRemoteTaskUpdate(db, currentTask.id, { status: mapped, timestamp });
            applied.push('status');
          }
          base.local.status = mapped;
          base.remote.status = remoteStatusRaw;
        }
      } else if (localChanged && localStatus !== mapped) {
        const saved = upsertConflict(db, {
          linkId: link.id,
          field: 'status',
          type: 'diverged',
          baseValue: baseLocal,
          localValue: localStatus,
          remoteValue: remoteStatusRaw,
          timestamp,
        });
        conflicts.push(conflictDescriptor(saved.conflict, currentTask.id));
        conflictTouched = true;
      } else {
        if (localStatus !== mapped) {
          currentTask = applyRemoteTaskUpdate(db, currentTask.id, { status: mapped, timestamp });
          applied.push('status');
        }
        base.local.status = mapped;
        base.remote.status = remoteStatusRaw;
      }
    }
  }

  const snapshot = JSON.stringify(buildSnapshot(base, remoteVersion, extraSnapshot));
  const openCount = openConflictCount(db, link.id);
  db.prepare(`UPDATE task_tracker_links
    SET remote_version = ?, sync_snapshot = ?, sync_state = ?, last_synced_at = ?,
        last_error = NULL, updated_at = ?
    WHERE id = ?`).run(
    remoteVersion,
    snapshot,
    openCount > 0 ? 'conflict' : 'linked',
    timestamp,
    timestamp,
    link.id,
  );
  const action = conflictTouched || openCount > 0
    ? 'conflict'
    : (applied.length ? 'updated' : 'unchanged');
  return { action, applied, conflicts, linked: true };
}

function applyBinding(db, entry, { preserveNumber, dryRun, timestamp }) {
  const { binding, policy, issues, comments = null } = entry;
  const plan = operatePlan(db, binding, issues, {
    policy,
    preserveNumber,
    predictNumbers: dryRun && !preserveNumber,
  });
  if (dryRun) {
    const planned = plan.items.filter((item) => item.kind !== 'linked' && !item.conflict).length;
    const linked = plan.items.filter((item) => item.kind === 'linked').length;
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
      linked,
      updated: 0,
      planned,
      tasks: planEntries(plan.items),
      skipped: plan.skipped,
      conflicts,
      comments_saved: 0,
      comments_skipped: 0,
      comment_errors: [],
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
  const linkedConflicts = [];
  let linkedCount = 0;
  let updatedCount = 0;
  let commentsSaved = 0;
  let commentsSkipped = 0;
  const commentErrors = [];
  const commentIssuesDone = new Set();
  const collectComments = (issue, taskId) => {
    if (!comments || !taskId) return;
    const extId = externalIdOf(issue);
    if (!extId || commentIssuesDone.has(extId)) return;
    commentIssuesDone.add(extId);
    const saved = saveIssueComments(db, {
      binding,
      issue,
      taskId,
      comments,
      timestamp,
    });
    commentsSaved += saved.saved;
    commentsSkipped += saved.skipped;
    commentErrors.push(...saved.errors);
  };
  for (const item of plan.items) {
    if (item.kind === 'linked') {
      linkedCount += 1;
      const outcome = applyLinkedIssueUpdate(db, {
        link: item.link,
        issue: item.issue,
        binding,
        timestamp,
      });
      if (outcome.applied.length) updatedCount += 1;
      if (outcome.conflicts.length) linkedConflicts.push(...outcome.conflicts);
      if (outcome.action !== 'missing') {
        collectComments(item.issue, item.taskId ?? item.link?.task_id ?? null);
      }
      continue;
    }
    const issue = item.issue;
    const url = issue.url ?? browseUrl(binding, item.extKey);
    const remoteDescription = canonicalDescription(issue.summary ?? '');
    const result = importTask(db, project, {
      description: String(issue.summary ?? '').trim() || item.extKey,
      externalId: item.extId,
      externalKey: item.extKey,
      externalUrl: url,
      remoteVersion: issue.updated ?? null,
      syncSnapshot: {
        version: 2,
        remote_version: issue.updated ?? null,
        base: {
          local: { description: remoteDescription, status: 'planned' },
          remote: { description: remoteDescription, status: issue.status?.name ?? null },
        },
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
    collectComments(issue, taskId);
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
  if (commentErrors.length) {
    const first = commentErrors[0];
    const label = first.issue_key ?? first.issue_id ?? '';
    const message = truncate(redact(`comments${label ? ` (${label})` : ''}: ${first.error}`), 500);
    db.prepare('UPDATE tracker_projects SET last_error = ?, updated_at = ? WHERE id = ?')
      .run(message, timestamp, binding.id);
  }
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
    linked: linkedCount,
    updated: updatedCount,
    planned: 0,
    tasks: imported,
    skipped: plan.skipped,
    conflicts: linkedConflicts,
    comments_saved: commentsSaved,
    comments_skipped: commentsSkipped,
    comment_errors: commentErrors,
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
  const linked = bindingResults.reduce((sum, entry) => sum + Number(entry.linked ?? 0), 0);
  const updated = bindingResults.reduce((sum, entry) => sum + Number(entry.updated ?? 0), 0);
  const planned = bindingResults.reduce((sum, entry) => sum + Number(entry.planned ?? 0), 0);
  const skippedItems = bindingResults.flatMap((entry) => entry.skipped ?? []);
  const conflicts = bindingResults.flatMap((entry) => entry.conflicts ?? []);
  const tasks = bindingResults.flatMap((entry) => entry.tasks ?? []);
  const commentErrors = bindingResults.flatMap((entry) => entry.comment_errors ?? []);
  const allErrors = [...errors, ...commentErrors];
  const commentsSaved = bindingResults.reduce((sum, entry) => sum + Number(entry.comments_saved ?? 0), 0);
  const commentsSkipped = bindingResults.reduce((sum, entry) => sum + Number(entry.comments_skipped ?? 0), 0);
  const prefix = dryRun ? 'Tracker import (dry-run)' : 'Tracker import';
  const human = dryRun
    ? `${prefix}: fetched ${fetched}, would import ${planned}, skipped ${skippedItems.length}, conflicts ${conflicts.length}${allErrors.length ? `, errors ${allErrors.length}` : ''}`
    : `${prefix}: fetched ${fetched}, imported ${imported}, skipped ${skippedItems.length}${commentsSaved || commentsSkipped ? `, comments ${commentsSaved} saved/${commentsSkipped} skipped` : ''}${allErrors.length ? `, errors ${allErrors.length}` : ''}`;
  return {
    dry_run: Boolean(dryRun),
    preserve_number: Boolean(preserveNumber),
    offline: Boolean(offline),
    fetched,
    imported,
    linked,
    updated,
    planned,
    skipped: skippedItems.length,
    skipped_items: skippedItems,
    conflicts,
    tasks,
    errors: allErrors,
    comment_errors: commentErrors,
    comments_saved: commentsSaved,
    comments_skipped: commentsSkipped,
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
    let commentsPolicy = 'off';
    try {
      secret = resolveSecret(binding.secret_ref, { p: effectiveP, env: effectiveEnv });
      commentsPolicy = resolveCommentsPolicy(binding);
      const adapter = createAdapter(binding, secret, clock, deps);
      effectiveJql = buildPullJql({
        baseJql: jql,
        externalProjectKey: binding.external_project_key ?? binding.external_project_id,
        cursor: binding.cursor ?? null,
      });
      const response = await adapter.searchIssues({ jql: effectiveJql, limit: effectiveLimit });
      const issues = Array.isArray(response?.issues) ? response.issues : [];
      let comments = null;
      if (!dryRun && commentsPolicy === 'pull') {
        comments = await fetchBindingComments(db, binding, policy, issues, adapter, secret);
      }
      fetched.push({ binding, policy, issues, jql: effectiveJql, skippedOff: false, comments });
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
