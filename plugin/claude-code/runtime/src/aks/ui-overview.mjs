import { openHistory, openMemory } from './db.mjs';
import { listProjects, projectById } from './modules/projects/index.mjs';

const RECENT_LIMIT = 12;

function activityWindow(days) {
  // Step by local calendar day, including across daylight-saving changes.
  const today = new Date();
  const midnight = (offset) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  const series = new Map();
  for (let i = 1 - days; i <= 0; i++) {
    const date = midnight(i);
    const key = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((value) => String(value).padStart(2, '0')).join('-');
    series.set(key, { date: key, sessions: 0, tasks: 0, memories: 0 });
  }
  return { start: midnight(1 - days).getTime(), end: midnight(1).getTime(), series };
}

function countDays(window, db, table, time, filter, args) {
  const rows = db.prepare(`
    SELECT date(${time} / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS count
    FROM ${table} WHERE ${filter} AND ${time} >= ? AND ${time} < ?
    GROUP BY day
  `).all(...args, window.start, window.end);
  for (const row of rows) window.series.get(row.day)[table] = row.count;
}

export function queryOverview(p, params) {
  const requested = Number(params.get('days'));
  const days = [7, 14, 30, 90].includes(requested) ? requested : 14;
  const window = activityWindow(days);
  const result = {
    days,
    series: [...window.series.values()],
    totals: { projects: 0, tasks: 0, memories: 0, sessions: 0, proposed: 0 },
    taskStatuses: {},
    recent: [],
  };
  const memory = openMemory({ readOnly: true, p });
  let history;
  try {
    const selector = params.get('project')?.trim();
    const scoped = selector && selector !== 'all';
    const project = scoped ? projectById(memory, selector) : null;
    if (scoped && !project) return result;
    const projects = project ? [project] : listProjects(memory);
    result.totals.projects = projects.length;
    const byId = new Map(projects.map((row) => [row.id, row]));
    const args = project ? [project.id] : [];
    const filter = project ? 'project_id = ?' : '1';
    const taskFilter = project ? filter : 'project_id IN (SELECT id FROM projects WHERE archived_at IS NULL)';
    const memoryFilter = `${filter} AND channel <> 'private'`;
    history = openHistory({ readOnly: true, p });

    const statuses = memory.prepare(`SELECT status, COUNT(*) AS count FROM tasks WHERE ${taskFilter} GROUP BY status`).all(...args);
    for (const { status, count } of statuses) {
      result.taskStatuses[status] = count;
      result.totals.tasks += count;
    }
    const counts = memory.prepare(`
      SELECT status, COUNT(*) AS count FROM memories
      WHERE ${memoryFilter} AND status IN ('active', 'proposed') GROUP BY status
    `).all(...args);
    for (const { status, count } of counts) result.totals[status === 'active' ? 'memories' : 'proposed'] = count;
    result.totals.sessions = history.prepare(`SELECT COUNT(*) AS count FROM sessions WHERE ${filter}`).get(...args).count;

    countDays(window, memory, 'tasks', 'created_at', taskFilter, args);
    countDays(window, memory, 'memories', 'created_at', `${memoryFilter} AND status = 'active'`, args);
    countDays(window, history, 'sessions', 'COALESCE(started_at, created_at)', filter, args);

    // Each database provides only candidates that can appear in the merged feed.
    const tasks = memory.prepare(`
      SELECT 'task' AS kind, id, project_id, description AS title, updated_at AS at, status
      FROM tasks WHERE ${taskFilter} ORDER BY at DESC, id DESC LIMIT ?
    `).all(...args, RECENT_LIMIT);
    const memories = memory.prepare(`
      SELECT 'memory' AS kind, id, project_id, title, updated_at AS at, status
      FROM memories WHERE ${memoryFilter} AND status IN ('active', 'proposed')
      ORDER BY at DESC, id DESC LIMIT ?
    `).all(...args, RECENT_LIMIT);
    const sessions = history.prepare(`
      SELECT 'session' AS kind, id, project_id, COALESCE(NULLIF(title, ''), id) AS title, agent,
        COALESCE(ended_at, started_at, created_at) AS at, NULL AS status
      FROM sessions WHERE ${filter} ORDER BY at DESC, id DESC LIMIT ?
    `).all(...args, RECENT_LIMIT);
    const kind = params.get('event');
    result.recent = [...tasks, ...memories, ...sessions]
      .filter(row => !kind || kind === row.kind)
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT_LIMIT)
      .map(({ project_id, ...row }) => {
        const owner = byId.get(project_id);
        return { ...row, project_code: owner?.code ?? null, project_name: owner?.name ?? null };
      });
    return result;
  } finally {
    history?.close();
    memory.close();
  }
}
