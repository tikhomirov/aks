// Durable outbox: enqueue tracker operations inside the same transaction as
// the task change. This module must not import tasks.mjs (tasks.mjs imports
// it), and it never touches the network.

import { hashText, now as currentNow } from '../util.mjs';
import { buildIssuePayload } from './mapping.mjs';

const SUMMARY_LIMIT = 255;
const PUSH_DIRECTIONS = "('push','both')";

function parseJsonObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(String(value ?? '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseTags(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function stableJson(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeTimestamp(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function resolveTaskRow(db, task) {
  const id = typeof task === 'string' ? task : task?.id;
  if (id !== null && id !== undefined && String(id).trim() !== '') {
    const raw = String(id).trim();
    const upper = raw.toUpperCase();
    const found = db.prepare('SELECT * FROM tasks WHERE id = ?').get(upper)
      ?? (raw !== upper ? db.prepare('SELECT * FROM tasks WHERE id = ?').get(raw) : null);
    if (found) return found;
  }
  return task && typeof task === 'object' ? task : null;
}

function projectCodeFor(db, projectId) {
  if (!projectId) return null;
  const row = db.prepare('SELECT code FROM projects WHERE id = ?').get(projectId);
  return row?.code ?? null;
}

function taskSnapshot(task, projectCode) {
  const id = String(task.id ?? '').trim();
  const [codeFromId, numberFromId] = id.split('-');
  const parsedNumber = numberFromId !== undefined ? Number(numberFromId) : NaN;
  return {
    id,
    number: task.number ?? (Number.isFinite(parsedNumber) ? parsedNumber : null),
    projectCode: projectCode ?? codeFromId ?? null,
    description: String(task.description ?? '').trim(),
    status: task.status ?? null,
    role: task.role ?? null,
    assignee: task.assignee ?? null,
    kind: task.kind ?? null,
    tags: parseTags(task.tags),
  };
}

function bindingConfig(binding) {
  const parsed = parseJsonObject(binding?.config);
  return {
    labels: Array.isArray(parsed.labels) ? parsed.labels : [],
    issueType: parsed.issue_type ?? parsed.issueType ?? 'Task',
  };
}

function buildIssueFields(snapshot, binding) {
  const options = bindingConfig(binding);
  const externalKey = binding?.external_project_key ?? binding?.external_project_id ?? null;
  const config = {
    labels: options.labels,
    issue_type: options.issueType,
    project: externalKey,
    project_code: snapshot.projectCode,
  };
  let built;
  try {
    built = buildIssuePayload({
      task: {
        id: snapshot.id,
        number: snapshot.number,
        description: snapshot.description,
        status: snapshot.status,
        role: snapshot.role,
        kind: snapshot.kind,
        tags: snapshot.tags,
      },
      config,
    });
  } catch {
    const labels = ['aks'];
    if (snapshot.projectCode && snapshot.number !== null && snapshot.number !== undefined) {
      labels.push(`aks-${snapshot.projectCode}-${snapshot.number}`);
    }
    built = {
      projectKey: externalKey,
      summary: snapshot.description.slice(0, SUMMARY_LIMIT),
      description: `AKS: ${snapshot.id}`,
      issueType: options.issueType,
      labels,
    };
  }
  return { ...built, projectKey: externalKey ?? built.projectKey ?? null };
}

function createPayload(snapshot, binding) {
  const fields = buildIssueFields(snapshot, binding);
  return {
    projectKey: fields.projectKey,
    summary: fields.summary,
    description: fields.description,
    issueType: fields.issueType,
    labels: fields.labels,
    status: snapshot.status,
    taskId: snapshot.id,
    taskNumber: snapshot.number,
    role: snapshot.role,
    assignee: snapshot.assignee,
    kind: snapshot.kind,
  };
}

function updateFieldsPayload(snapshot, binding) {
  const fields = buildIssueFields(snapshot, binding);
  return {
    summary: fields.summary,
    labels: fields.labels,
    status: snapshot.status,
    taskId: snapshot.id,
    role: snapshot.role,
    assignee: snapshot.assignee,
    kind: snapshot.kind,
  };
}

function fieldsSignature(payload) {
  return stableJson({
    summary: payload?.summary ?? null,
    labels: Array.isArray(payload?.labels) ? payload.labels : [],
    status: payload?.status ?? null,
    role: payload?.role ?? null,
    assignee: payload?.assignee ?? null,
    kind: payload?.kind ?? null,
  });
}

const UPDATE_ACTIONS = new Set(['assigned', 'updated', 'update_fields', 'fields', 'summary', 'labels']);

function isUpdateEvent(action) {
  return UPDATE_ACTIONS.has(action)
    || action.startsWith('summary:')
    || action.startsWith('labels:')
    || action.startsWith('fields:');
}

function transitionTarget(action, meta, db, taskId) {
  let from = meta.from ?? null;
  let to = meta.to ?? null;
  if (action.startsWith('status:')) {
    if (!to) to = action.slice('status:'.length) || null;
  } else if (action === 'blocked') {
    if (!to) to = 'blocked';
  } else if (action === 'reopened' || action === 'unblocked') {
    if (!to) to = 'in_progress';
  } else {
    return null;
  }
  if (!from && meta.eventId !== null && meta.eventId !== undefined) {
    const previous = db.prepare('SELECT to_status FROM task_events WHERE task_id = ? AND id < ? ORDER BY id DESC LIMIT 1')
      .get(taskId, meta.eventId);
    from = previous?.to_status ?? null;
  }
  if (!to) return null;
  const resolvedFrom = from ?? 'unknown';
  if (resolvedFrom === to) return null;
  return { from: resolvedFrom, to };
}

function commentNote(action, meta) {
  if (isUpdateEvent(action)) return null;
  if (action === 'created' || action === 'started' || action === 'planned' || action === 'imported') return null;
  const note = meta.note === null || meta.note === undefined ? '' : String(meta.note).trim();
  return note || null;
}

function linkIdFor(db, taskId, trackerProjectId) {
  const link = db.prepare('SELECT id FROM task_tracker_links WHERE task_id = ? AND tracker_project_id = ?')
    .get(taskId, trackerProjectId);
  return link?.id ?? null;
}

function insertOutbox(db, trackerProjectId, {
  taskId,
  linkId = null,
  operation,
  dedupeKey,
  payload,
  timestamp,
  availableAt,
}) {
  const info = db.prepare(`INSERT INTO tracker_outbox(
      tracker_project_id, task_id, link_id, operation, dedupe_key, payload,
      status, attempts, available_at, created_at, updated_at
    ) VALUES(?,?,?,?,?,?,'pending',0,?,?,?)
    ON CONFLICT(tracker_project_id, dedupe_key) DO NOTHING`).run(
    trackerProjectId,
    taskId,
    linkId,
    operation,
    dedupeKey,
    stableJson(payload),
    availableAt,
    timestamp,
    timestamp,
  );
  if (!info.changes) return null;
  return {
    id: Number(info.lastInsertRowid),
    tracker_project_id: trackerProjectId,
    task_id: taskId,
    operation,
    dedupe_key: dedupeKey,
  };
}

export function enqueueTrackerEvent(db, task, action, options = {}) {
  const meta = {
    from: null,
    to: null,
    score: null,
    note: null,
    eventId: null,
    origin: 'local',
    now: null,
    availableAt: null,
    ...options,
  };
  const row = resolveTaskRow(db, task);
  if (!row || !row.project_id) return [];
  const taskId = String(row.id ?? '').trim();
  const actionName = String(action ?? '').trim();
  if (!taskId || !actionName) return [];
  // Tracker-originated changes never echo back into the outbox.
  if (String(meta.origin ?? 'local').trim().toLowerCase() === 'remote') return [];
  // Imported tasks come from the tracker (origin = remote): never echo them
  // back into the outbox for any binding.
  if (actionName === 'imported') return [];

  const bindings = db.prepare(`SELECT * FROM tracker_projects
    WHERE project_id = ? AND direction IN ${PUSH_DIRECTIONS}
    ORDER BY id`).all(row.project_id);
  if (!bindings.length) return [];

  const timestamp = normalizeTimestamp(meta.now, currentNow());
  const availableAt = normalizeTimestamp(meta.availableAt ?? meta.available_at, timestamp);
  const snapshot = taskSnapshot(row, projectCodeFor(db, row.project_id));
  const transition = transitionTarget(actionName, meta, db, taskId);
  const start = (actionName === 'created' || actionName === 'started')
    && !transition
    && (meta.to === null || meta.to === undefined || meta.to === 'in_progress');
  const update = isUpdateEvent(actionName);
  const comment = commentNote(actionName, meta);
  if (!start && !transition && !update && !comment) return [];

  const inserted = [];
  for (const binding of bindings) {
    const linkId = linkIdFor(db, taskId, binding.id);

    if (start && linkId === null) {
      const entry = insertOutbox(db, binding.id, {
        taskId,
        linkId,
        operation: 'create_issue',
        dedupeKey: `create:${taskId}`,
        payload: createPayload(snapshot, binding),
        timestamp,
        availableAt,
      });
      if (entry) inserted.push(entry);
    }

    if (transition) {
      // Deduplicate by the stable task-event id, not by from/to: the same
      // transition legitimately recurs (in_progress -> blocked -> in_progress
      // -> blocked) and each occurrence is a distinct operation. Replaying
      // the same event reuses its id and still dedupes. Direct callers without
      // an event id keep the legacy from/to key.
      const eventPart = meta.eventId !== null && meta.eventId !== undefined && String(meta.eventId) !== ''
        ? `event:${meta.eventId}`
        : `${transition.from}:${transition.to}`;
      const entry = insertOutbox(db, binding.id, {
        taskId,
        linkId,
        operation: 'transition',
        dedupeKey: `transition:${taskId}:${eventPart}`,
        payload: {
          taskId,
          from: transition.from,
          to: transition.to,
          status: transition.to,
          score: meta.score ?? null,
          eventId: meta.eventId ?? null,
        },
        timestamp,
        availableAt,
      });
      if (entry) inserted.push(entry);
    }

    if (update) {
      const payload = updateFieldsPayload(snapshot, binding);
      const signature = fieldsSignature(payload);
      const previous = db.prepare(`SELECT payload FROM tracker_outbox
        WHERE tracker_project_id = ? AND task_id = ? AND operation IN ('create_issue', 'update_fields')
        ORDER BY id DESC LIMIT 1`).get(binding.id, taskId);
      let previousSignature = null;
      if (previous) {
        try {
          previousSignature = fieldsSignature(JSON.parse(previous.payload));
        } catch {
          previousSignature = null;
        }
      }
      if (previousSignature !== signature) {
        const entry = insertOutbox(db, binding.id, {
          taskId,
          linkId,
          operation: 'update_fields',
          dedupeKey: `update_fields:${taskId}:${hashText(signature)}`,
          payload,
          timestamp,
          availableAt,
        });
        if (entry) inserted.push(entry);
      }
    }

    if (comment) {
      const keyPart = meta.eventId !== null && meta.eventId !== undefined && String(meta.eventId) !== ''
        ? String(meta.eventId)
        : hashText(stableJson({
          action: actionName,
          from: meta.from ?? null,
          to: meta.to ?? null,
          score: meta.score ?? null,
          note: comment,
        }));
      const entry = insertOutbox(db, binding.id, {
        taskId,
        linkId,
        operation: 'comment',
        dedupeKey: `comment:${taskId}:${keyPart}`,
        payload: {
          taskId,
          action: actionName,
          note: comment,
          from: meta.from ?? null,
          to: meta.to ?? null,
          status: snapshot.status,
          score: meta.score ?? null,
          reportPath: row.report_path ?? null,
        },
        timestamp,
        availableAt,
      });
      if (entry) inserted.push(entry);
    }
  }
  return inserted;
}

// Queue the local side of a resolved conflict: description -> update_fields,
// status -> transition. Deduplicated per conflict so repeated resolve/retry
// never creates duplicate operations.
export function enqueueConflictResolutionPush(db, task, binding, {
  conflictId,
  field,
  timestamp = currentNow(),
  availableAt = null,
} = {}) {
  const row = resolveTaskRow(db, task);
  if (!row || !row.project_id) return null;
  if (!binding?.id) return null;
  const taskId = String(row.id ?? '').trim();
  if (!taskId) return null;
  const ts = normalizeTimestamp(timestamp, currentNow());
  const readyAt = normalizeTimestamp(availableAt ?? ts, ts);
  const snapshot = taskSnapshot(row, projectCodeFor(db, row.project_id));
  const linkId = linkIdFor(db, taskId, binding.id);
  if (field === 'description') {
    const payload = updateFieldsPayload(snapshot, binding);
    const signature = fieldsSignature(payload);
    return insertOutbox(db, binding.id, {
      taskId,
      linkId,
      operation: 'update_fields',
      dedupeKey: `resolve:${conflictId}:update_fields:${hashText(signature)}`,
      payload,
      timestamp: ts,
      availableAt: readyAt,
    });
  }
  if (field === 'status') {
    const target = snapshot.status;
    if (!target) return null;
    return insertOutbox(db, binding.id, {
      taskId,
      linkId,
      operation: 'transition',
      dedupeKey: `resolve:${conflictId}:transition:${target}`,
      payload: {
        taskId,
        from: null,
        to: target,
        status: target,
        score: null,
      },
      timestamp: ts,
      availableAt: readyAt,
    });
  }
  throw new Error(`Cannot enqueue conflict resolution for unsupported field: ${field}`);
}
