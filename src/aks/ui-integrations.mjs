import { openHistory, openMemory } from './db.mjs';
import { projectById } from './modules/projects/index.mjs';
import { redact } from './util.mjs';

const RECENT_LIMIT = 20;

function agentActivity(history, projectId) {
  // The latest message can be newer than an imported session's timestamps.
  return history.prepare(`
    SELECT s.agent, COUNT(*) AS sessions,
      MAX(MAX(COALESCE(s.ended_at, s.started_at, s.created_at),
        COALESCE((SELECT MAX(t.ts) FROM turns t WHERE t.session_id = s.id), 0))) AS last_activity
    FROM sessions s
    ${projectId ? 'WHERE s.project_id = ?' : ''}
    GROUP BY s.agent ORDER BY last_activity DESC, s.agent
  `).all(...(projectId ? [projectId] : [])).map((row) => ({ ...row }));
}

// Keep the dashboard independent of tracker adapters and secret resolution.
// Never select account config, payloads, issue contents or raw error messages.
function readTrackers(db, projectId, result) {
  const args = projectId ? [projectId] : [];
  const scope = projectId ? 'b.project_id = ?' : '1';
  const join = `
    JOIN tracker_accounts a ON a.id = b.tracker_id
    JOIN projects p ON p.id = b.project_id`;
  result.accounts = db.prepare(`
    SELECT id, provider, status FROM tracker_accounts
    ${projectId ? 'WHERE id IN (SELECT tracker_id FROM tracker_projects WHERE project_id = ?)' : ''}
    ORDER BY provider, id
  `).all(...args).map((row) => ({ ...row }));
  result.bindings = db.prepare(`
    SELECT b.id, b.tracker_id, a.provider, a.status, p.code AS project_code, p.name AS project_name,
      COALESCE(b.external_project_key, b.external_project_id) AS external_key,
      b.direction, b.last_sync_at, COALESCE(TRIM(b.last_error), '') <> '' AS has_error,
      CASE WHEN a.provider = 'confluence'
        THEN (SELECT COUNT(*) FROM doc_links WHERE tracker_project_id = b.id)
        ELSE (SELECT COUNT(*) FROM task_tracker_links WHERE tracker_project_id = b.id)
      END AS links
    FROM tracker_projects b ${join}
    WHERE ${scope} ORDER BY a.provider, b.tracker_id, b.id
  `).all(...args).map((row) => ({
    ...row,
    has_error: Boolean(row.has_error),
    // A project/space key or owner/repository is useful, a pasted URL is unsafe.
    external_key: /^[\w.-]+(?:\/[\w.-]+)?$/.test(row.external_key) ? redact(row.external_key) : null,
  }));
  const outbox = `
    FROM tracker_outbox o JOIN tracker_projects b ON b.id = o.tracker_project_id
    ${join} WHERE ${scope}`;
  const counts = db.prepare(`SELECT o.status, COUNT(*) AS count ${outbox} GROUP BY o.status`).all(...args);
  for (const { status, count } of counts) result.queue[status] = count;
  result.recent = db.prepare(`
    SELECT o.id, b.id AS binding_id, a.provider, p.code AS project_code,
      o.task_id, o.operation, o.status, o.attempts, o.updated_at
    ${outbox} ORDER BY o.updated_at DESC, o.id DESC LIMIT ?
  `).all(...args, RECENT_LIMIT).map((row) => ({ ...row }));
  const conflicts = db.prepare(`
    SELECT c.id, b.id AS binding_id, a.provider, p.code AS project_code,
      l.task_id, c.field, c.type, c.created_at, COUNT(*) OVER () AS total
    FROM tracker_conflicts c
    JOIN task_tracker_links l ON l.id = c.link_id
    JOIN tracker_projects b ON b.id = l.tracker_project_id
    ${join} WHERE ${scope} AND c.status = 'open'
    ORDER BY c.created_at DESC, c.id DESC LIMIT ?
  `).all(...args, RECENT_LIMIT);
  result.conflictCount = conflicts[0]?.total ?? 0;
  result.conflicts = conflicts.map(({ total, ...row }) => row);
}

export function queryIntegrations(p, params) {
  const result = {
    accounts: [], bindings: [], recent: [], conflicts: [], conflictCount: 0, agents: [],
    queue: { pending: 0, running: 0, done: 0, failed: 0, dead: 0 },
  };
  const memory = openMemory({ readOnly: true, p });
  let history;
  try {
    const selector = params.get('project')?.trim();
    const scoped = selector && selector !== 'all';
    const projectId = scoped ? projectById(memory, selector)?.id : null;
    if (scoped && !projectId) return result;
    readTrackers(memory, projectId, result);
    history = openHistory({ readOnly: true, p });
    result.agents = agentActivity(history, projectId);
    return result;
  } finally {
    history?.close();
    memory.close();
  }
}
