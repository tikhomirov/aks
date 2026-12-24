// Tracker conflict listing and resolution. Conflict values are redacted on
// output with the binding secret and generic redaction patterns.

import { transaction } from '../db.mjs';
import { paths } from '../paths.mjs';
import { now as currentNow, redact, truncate } from '../util.mjs';
import { resolveSecret } from './config.mjs';
import { resolvePullStatus } from './mapping.mjs';
import { enqueueConflictResolutionPush } from './outbox.mjs';
import { buildSnapshot, canonicalDescription, cloneBase, parseSnapshot } from './snapshot.mjs';
import {
  applyRemoteTaskUpdate,
  isFinalStatus,
  TASK_STATUSES,
  taskDor,
  taskTags,
} from '../modules/tasks/index.mjs';

function parseConfig(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function allowRemoteClose(configSource) {
  const config = parseConfig(configSource);
  const raw = config.allow_remote_close ?? config.sync?.allow_remote_close;
  if (raw === true || raw === 1) return true;
  const text = String(raw ?? '').trim().toLowerCase();
  return text === 'true' || text === '1' || text === 'yes';
}

export function isTaskGated(db, project, task) {
  if (!task) return false;
  if (Number(task.tdd_required) === 1) return true;
  const tags = taskTags(task);
  if (tags.includes('code')) return true;
  if (String(task.kind ?? '').trim().toLowerCase() === 'code') return true;
  const dor = taskDor(task);
  return Object.values(dor).some((value) => String(value ?? '').trim().length > 0);
}

export function openConflictForField(db, linkId, field) {
  return db.prepare(`SELECT * FROM tracker_conflicts
    WHERE link_id = ? AND field = ? AND status = 'open'
    ORDER BY id LIMIT 1`).get(linkId, field) ?? null;
}

export function openConflictCount(db, linkId) {
  return Number(db.prepare(`SELECT COUNT(*) AS count FROM tracker_conflicts
    WHERE link_id = ? AND status = 'open'`).get(linkId).count);
}

function valueOrNull(value) {
  return value === undefined || value === null ? null : String(value);
}

export function upsertConflict(db, {
  linkId,
  field,
  type = 'diverged',
  baseValue = null,
  localValue = null,
  remoteValue = null,
  timestamp = currentNow(),
} = {}) {
  const existing = openConflictForField(db, linkId, field);
  const next = {
    type: String(type ?? 'diverged'),
    base_value: valueOrNull(baseValue),
    local_value: valueOrNull(localValue),
    remote_value: valueOrNull(remoteValue),
  };
  if (existing) {
    const changed = String(existing.type ?? '') !== next.type
      || valueOrNull(existing.base_value) !== next.base_value
      || valueOrNull(existing.local_value) !== next.local_value
      || valueOrNull(existing.remote_value) !== next.remote_value;
    if (changed) {
      db.prepare(`UPDATE tracker_conflicts
        SET type = ?, base_value = ?, local_value = ?, remote_value = ?
        WHERE id = ?`).run(next.type, next.base_value, next.local_value, next.remote_value, existing.id);
    }
    return {
      conflict: db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(existing.id),
      created: false,
      updated: changed,
    };
  }
  const info = db.prepare(`INSERT INTO tracker_conflicts(
      link_id, field, type, base_value, local_value, remote_value, status, created_at
    ) VALUES(?,?,?,?,?,?,'open',?)`).run(
    linkId,
    field,
    next.type,
    next.base_value,
    next.local_value,
    next.remote_value,
    timestamp,
  );
  return {
    conflict: db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(Number(info.lastInsertRowid)),
    created: true,
    updated: false,
  };
}

function secretForProject(db, trackerProjectId, { p, env }) {
  try {
    const row = db.prepare(`SELECT ta.secret_ref
      FROM tracker_projects tp
      JOIN tracker_accounts ta ON ta.id = tp.tracker_id
      WHERE tp.id = ?`).get(trackerProjectId);
    if (!row?.secret_ref) return null;
    return resolveSecret(row.secret_ref, { p: p ?? paths(), env: env ?? process.env });
  } catch {
    return null;
  }
}

function scrubText(value, secret) {
  if (value === null || value === undefined) return null;
  let text = String(value);
  const token = String(secret ?? '');
  if (token.length >= 4) text = text.split(token).join('[REDACTED]');
  return redact(text);
}

function toPublicConflict(row, link, secret) {
  const taskId = link?.task_id ?? row.task_id ?? null;
  return {
    id: row.id,
    task_id: taskId,
    link_id: row.link_id,
    tracker_project_id: link?.tracker_project_id ?? row.tracker_project_id ?? null,
    field: row.field,
    type: row.type ?? 'diverged',
    base_value: scrubText(row.base_value, secret),
    local_value: scrubText(row.local_value, secret),
    remote_value: scrubText(row.remote_value, secret),
    status: row.status,
    resolution: row.resolution ?? null,
    resolved_by: row.resolved_by === null || row.resolved_by === undefined ? null : scrubText(row.resolved_by, secret),
    resolved_at: row.resolved_at ?? null,
    note: scrubText(row.note, secret),
    created_at: row.created_at,
    external_key: scrubText(link?.external_key ?? row.external_key ?? null, secret),
    external_url: scrubText(link?.external_url ?? row.external_url ?? null, secret),
  };
}

function toPublicLink(row, secret) {
  if (!row) return null;
  return {
    id: row.id,
    task_id: row.task_id,
    tracker_project_id: row.tracker_project_id,
    external_id: scrubText(row.external_id, secret),
    external_key: scrubText(row.external_key, secret),
    external_url: scrubText(row.external_url, secret),
    remote_version: scrubText(row.remote_version, secret),
    sync_state: row.sync_state,
    last_synced_at: row.last_synced_at ?? null,
    last_error: row.last_error === null || row.last_error === undefined ? null : scrubText(row.last_error, secret),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function toPublicTask(row, secret) {
  if (!row) return null;
  return {
    id: row.id,
    project_id: row.project_id,
    number: row.number,
    description: scrubText(row.description, secret),
    status: row.status,
    tdd_required: row.tdd_required,
    score: row.score ?? null,
    closed_at: row.closed_at ?? null,
    revision: row.revision,
    updated_at: row.updated_at,
  };
}

export function listTrackerConflicts(db, {
  project = null,
  all = false,
  p = undefined,
  env = process.env,
} = {}) {
  const filters = [];
  const params = [];
  if (!all) filters.push("c.status = 'open'");
  if (project?.id) {
    filters.push('tp.project_id = ?');
    params.push(project.id);
  }
  const rows = db.prepare(`SELECT c.*, l.task_id AS link_task_id, l.external_key,
      l.external_url, l.tracker_project_id AS link_tracker_project_id
    FROM tracker_conflicts c
    JOIN task_tracker_links l ON l.id = c.link_id
    JOIN tracker_projects tp ON tp.id = l.tracker_project_id
    ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
    ORDER BY c.id`).all(...params);
  const secrets = new Map();
  return rows.map((row) => {
    const trackerProjectId = row.link_tracker_project_id ?? row.tracker_project_id;
    if (!secrets.has(trackerProjectId)) {
      secrets.set(trackerProjectId, secretForProject(db, trackerProjectId, { p, env }));
    }
    return toPublicConflict(row, {
      task_id: row.link_task_id,
      tracker_project_id: trackerProjectId,
      external_key: row.external_key,
      external_url: row.external_url,
    }, secrets.get(trackerProjectId));
  });
}

function normalizeMergeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

// Deterministic three-way merge for description text. Preserves both edits:
// if both sides changed the same value differently, both values are kept in
// local-then-remote order separated by " | ".
export function mergeDescriptions(baseValue, localValue, remoteValue) {
  const base = normalizeMergeText(baseValue);
  const local = normalizeMergeText(localValue);
  const remote = normalizeMergeText(remoteValue);
  if (local === remote) return local;
  if (local === base) return remote;
  if (remote === base) return local;
  if (local && remote.includes(local)) return remote;
  if (remote && local.includes(remote)) return local;
  if (!local) return remote;
  if (!remote) return local;
  return `${local} | ${remote}`;
}

function mapRemoteStatus(config, raw) {
  const mapped = resolvePullStatus(config, raw, null);
  if (mapped) return mapped;
  const normalized = String(raw ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (TASK_STATUSES[normalized]) return normalized;
  return null;
}

function safeError(message, secret) {
  return new Error(scrubText(message, secret) ?? 'Tracker conflict resolution failed');
}

export function resolveTrackerConflict(db, {
  conflictId,
  choice,
  note = null,
  actor = 'cli',
  now: timestampNow = currentNow,
  p = undefined,
  env = process.env,
} = {}) {
  const id = Number(conflictId);
  if (!Number.isInteger(id) || id < 1) throw new Error(`Tracker conflict not found: ${conflictId ?? '—'}`);
  const mode = String(choice ?? '').trim().toLowerCase();
  if (!['local', 'remote', 'merge'].includes(mode)) {
    throw new Error('Resolution choice must be one of local|remote|merge');
  }
  const initial = db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(id);
  if (!initial) throw new Error(`Tracker conflict not found: ${id}`);
  if (initial.status === 'resolved') throw new Error(`Tracker conflict ${id} is already resolved`);
  const initialLink = db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(initial.link_id);
  if (!initialLink) throw new Error(`Tracker link not found for conflict ${id}`);
  const secret = secretForProject(db, initialLink.tracker_project_id, { p, env });
  const timestamp = Number(typeof timestampNow === 'function' ? timestampNow() : timestampNow);
  const cleanNote = note === null || note === undefined
    ? null
    : (() => {
      const text = String(note).trim();
      return text ? scrubText(text, secret) : null;
    })();

  let outcome;
  try {
    outcome = transaction(db, () => {
      const conflict = db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(id);
      if (!conflict) throw new Error(`Tracker conflict not found: ${id}`);
      if (conflict.status === 'resolved') throw new Error(`Tracker conflict ${id} is already resolved`);
      const link = db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(conflict.link_id);
      if (!link) throw new Error(`Tracker link not found for conflict ${id}`);
      let task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(link.task_id);
      if (!task) throw new Error(`Task not found for conflict ${id}: ${link.task_id}`);
      const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(task.project_id) ?? null;
      const binding = db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(link.tracker_project_id);
      if (!binding) throw new Error(`Tracker binding not found for conflict ${id}`);
      const config = parseConfig(binding.config);
      const parsed = parseSnapshot(link.sync_snapshot);
      const base = parsed.recognized
        ? cloneBase(parsed.base)
        : {
          local: { description: task.description, status: task.status },
          remote: {
            description: conflict.field === 'description'
              ? valueOrNull(conflict.remote_value) ?? task.description
              : task.description,
            status: conflict.field === 'status'
              ? valueOrNull(conflict.remote_value) ?? task.status
              : task.status,
          },
        };

      let resolution = mode;
      let pushEntry = null;
      const field = String(conflict.field ?? '').trim();
      if (!['description', 'status'].includes(field)) {
        throw new Error(`Conflict field ${field || '(none)'} is not supported`);
      }

      if (mode === 'local') {
        if (field === 'description') {
          base.remote.description = valueOrNull(conflict.remote_value) ?? '';
        } else {
          base.remote.status = conflict.remote_value ?? null;
        }
        resolution = 'local';
        pushEntry = enqueueConflictResolutionPush(db, task, binding, {
          conflictId: conflict.id,
          field,
          timestamp,
        });
      } else if (mode === 'remote') {
        if (field === 'description') {
          const target = canonicalDescription(conflict.remote_value ?? '');
          if (!target) throw new Error(`Conflict ${id} has no remote description to apply`);
          task = applyRemoteTaskUpdate(db, task.id, {
            description: target,
            note: `remote conflict #${conflict.id}`,
            timestamp,
          });
          base.local.description = target;
          base.remote.description = target;
        } else {
          const raw = valueOrNull(conflict.remote_value);
          const mapped = mapRemoteStatus(config, raw);
          if (!mapped) {
            throw new Error(`Cannot map remote status ${raw ?? '(none)'} for conflict ${id}`);
          }
          const closing = isFinalStatus(mapped);
          if (closing && !isFinalStatus(task.status) && isTaskGated(db, project, task)) {
            throw new Error(
              `Cannot apply remote close to gated task ${task.id} via --remote: close it with \`aks task done\` after DoR/TDD/DoD gates pass, or use --local to keep ${task.status} and push it back`,
            );
          }
          task = applyRemoteTaskUpdate(db, task.id, {
            status: mapped,
            note: `remote conflict #${conflict.id}`,
            timestamp,
          });
          base.local.status = mapped;
          base.remote.status = raw;
        }
        resolution = 'remote';
      } else {
        if (field !== 'description') {
          throw new Error(
            `Cannot merge conflict ${id}: --merge supports description only (field=${field}); use --local or --remote`,
          );
        }
        const merged = mergeDescriptions(
          conflict.base_value,
          conflict.local_value,
          conflict.remote_value,
        );
        if (!merged) throw new Error(`Conflict ${id} has no text to merge`);
        task = applyRemoteTaskUpdate(db, task.id, {
          description: merged,
          note: `merged conflict #${conflict.id}`,
          timestamp,
        });
        base.remote.description = valueOrNull(conflict.remote_value) ?? '';
        resolution = 'merged';
        pushEntry = enqueueConflictResolutionPush(db, task, binding, {
          conflictId: conflict.id,
          field,
          timestamp,
        });
      }

      const savedNote = cleanNote ?? conflict.note ?? null;
      db.prepare(`UPDATE tracker_conflicts
        SET status = 'resolved', resolution = ?, resolved_by = ?, resolved_at = ?, note = ?
        WHERE id = ?`).run(resolution, String(actor ?? 'cli'), timestamp, savedNote, conflict.id);
      const openCount = openConflictCount(db, link.id);
      const syncState = openCount > 0 ? 'conflict' : 'linked';
      const remoteVersion = parsed.recognized
        ? (parsed.remote_version ?? link.remote_version ?? null)
        : (link.remote_version ?? null);
      const snapshot = JSON.stringify(buildSnapshot(base, remoteVersion, parsed.recognized ? parsed.raw : {}));
      db.prepare(`UPDATE task_tracker_links
        SET sync_snapshot = ?, sync_state = ?, last_synced_at = ?, last_error = NULL, updated_at = ?
        WHERE id = ?`).run(snapshot, syncState, timestamp, timestamp, link.id);
      db.prepare(`INSERT INTO tracker_events(
          tracker_project_id, task_id, action, details, actor, created_at
        ) VALUES(?,?,?,?,?,?)`).run(
        link.tracker_project_id,
        task.id,
        'resolve',
        JSON.stringify({
          conflictId: conflict.id,
          field,
          resolution,
          note: savedNote,
          pushOutboxId: pushEntry?.id ?? null,
        }),
        String(actor ?? 'cli'),
        timestamp,
      );
      return {
        conflict: db.prepare('SELECT * FROM tracker_conflicts WHERE id = ?').get(conflict.id),
        link: db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(link.id),
        task: db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id),
        pushEntry,
      };
    });
  } catch (error) {
    if (error && typeof error === 'object' && typeof error.message === 'string') {
      const message = String(error.message)
        .split(String(secret ?? '').length >= 4 ? String(secret) : '\u0000')
        .join('[REDACTED]');
      error.message = redact(message);
    }
    throw error;
  }

  const conflictView = toPublicConflict(outcome.conflict, outcome.link, secret);
  const linkView = toPublicLink(outcome.link, secret);
  return {
    ...conflictView,
    action: 'resolved',
    conflict: conflictView,
    link: linkView,
    task: toPublicTask(outcome.task, secret),
    pushed: outcome.pushEntry
      ? { id: outcome.pushEntry.id, operation: outcome.pushEntry.operation }
      : null,
  };
}

export function formatConflictValue(value) {
  if (value === null || value === undefined) return '—';
  return truncate(String(value).replace(/\s+/g, ' '), 80);
}
