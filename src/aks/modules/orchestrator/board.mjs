import { approxTokens, compactText, now, redact } from '../../util.mjs';
import { remember } from '../memory/index.mjs';

function stringList(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value !== 'string') return [];
  return value.split(/[;,]/).map((item) => item.trim()).filter(Boolean);
}

function parseMetadata(row) {
  if (!row?.metadata) return {};
  try {
    const parsed = JSON.parse(row.metadata);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function handoffCard(row) {
  const meta = parseMetadata(row);
  return {
    id: row.id,
    revision: row.revision,
    from: meta.from ?? null,
    to: meta.to ?? null,
    summary: redact(meta.summary ?? row.body),
    artifacts: Array.isArray(meta.artifacts) ? meta.artifacts : [],
    questions: Array.isArray(meta.questions) ? meta.questions : [],
    nextSteps: Array.isArray(meta.nextSteps) ? meta.nextSteps : [],
    createdAt: meta.createdAt ?? row.updated_at,
  };
}

export function handoff(db, {
  project,
  taskId,
  from,
  to,
  summary,
  artifacts = [],
  questions = [],
  nextSteps = [],
  actor = 'cli',
  cwd,
} = {}) {
  if (!project) throw new Error('Project context is required');
  const fromRole = String(from ?? '').trim();
  const toRole = String(to ?? '').trim();
  if (!fromRole || !toRole) throw new Error('Handoff requires --from and --to');
  const text = String(summary ?? '').trim();
  if (!text) throw new Error('Handoff requires --summary');
  const metadata = {
    from: fromRole,
    to: toRole,
    summary: text,
    artifacts: stringList(artifacts),
    questions: stringList(questions),
    nextSteps: stringList(nextSteps),
    createdAt: now(),
  };
  const stamp = now().toString(36);
  return remember(db, {
    scope: 'task',
    project: project.id,
    taskId,
    type: 'state',
    key: `handoff.${fromRole}.${toRole}.${stamp}`,
    title: compactText(`handoff ${fromRole} -> ${toRole}: ${text}`, 90),
    text,
    channel: 'handoff',
    source: 'handoff',
    sourceRef: `${fromRole}->${toRole}`,
    metadata,
    actor,
    cwd,
  });
}

export function taskBoard(db, {
  project,
  taskId,
  since = null,
  agentId = null,
  maxTokens = 800,
} = {}) {
  if (!project) throw new Error('Project context is required');
  const id = String(taskId ?? '').trim();
  if (!id) throw new Error('Board requires a task ID (--task ABC-N)');
  const task = db.prepare('SELECT id, description, status, role, assignee, kind, tags, dor, revision, updated_at FROM tasks WHERE project_id = ? AND id = ?')
    .get(project.id, id);
  if (!task) throw new Error(`Task not found: ${id}`);

  let cutoff = null;
  if (since !== null && since !== undefined && since !== '') {
    const event = db.prepare('SELECT created_at FROM memory_events WHERE id = ?').get(Number(since));
    if (event?.created_at) cutoff = event.created_at;
  }

  const pinnedRows = db.prepare(`
    SELECT * FROM memories
    WHERE status = 'active' AND pinned = 1 AND project_id = ?
      AND COALESCE(channel, 'shared') <> 'private'
      AND ((scope = 'task' AND task_id = ?) OR scope = 'project')
    ORDER BY updated_at DESC, id DESC
  `).all(project.id, id);
  const pinned = pinnedRows
    .filter((row) => !cutoff || row.updated_at >= cutoff)
    .filter((row) => row.channel !== 'private' || row.agent_id === agentId);

  const handoffRows = db.prepare(`
    SELECT * FROM memories
    WHERE status IN ('active', 'proposed') AND project_id = ? AND task_id = ?
      AND scope = 'task' AND channel = 'handoff'
      AND COALESCE(channel, 'shared') <> 'private'
    ORDER BY id ASC
  `).all(project.id, id).filter((row) => !cutoff || row.updated_at >= cutoff);
  const handoffs = handoffRows.map(handoffCard);

  const lines = [
    `Task ${task.id}: ${task.description} [${task.status}]`,
  ];
  if (task.role || task.assignee) lines.push(`Role: ${task.role ?? '—'}, assignee: ${task.assignee ?? '—'}`);
  if (pinned.length) {
    lines.push('', 'Pinned:');
    for (const row of pinned) lines.push(`- ${row.key}: ${row.title}`);
  }
  if (handoffs.length) {
    lines.push('', 'Handoffs:');
    for (const item of handoffs) {
      const artifacts = item.artifacts.length ? ` artifacts: ${item.artifacts.join(', ')}` : '';
      const questions = item.questions.length ? ` questions: ${item.questions.join('; ')}` : '';
      lines.push(`- ${item.from ?? 'unknown'} -> ${item.to ?? 'unknown'}: ${item.summary}${artifacts}${questions}`);
    }
  }
  if (!pinned.length && !handoffs.length) lines.push('', 'No shared memory for this task yet.');

  const limit = Math.max(1, Math.min(4000, Number(maxTokens) || 800));
  const kept = [];
  let tokens = 0;
  for (const line of lines) {
    const next = kept.length ? `${kept.join('\n')}\n${line}` : line;
    const cost = approxTokens(next);
    if (kept.length && cost > limit) break;
    kept.push(line);
    tokens = cost;
  }
  return {
    task,
    pinned,
    handoffs,
    since: since ?? null,
    text: kept.join('\n'),
    tokens,
  };
}
