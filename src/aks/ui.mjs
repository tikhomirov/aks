import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureConfig, openHistory, openMemory } from './db.mjs';
import { historySearch, historyStats, showSession } from './modules/history/index.mjs';
import { listConflicts, memoryStats, resolveMemory } from './modules/memory/index.mjs';
import { doctor } from './modules/operations/doctor.mjs';
import { currentProject, listProjects, projectById, projectSummary } from './modules/projects/index.mjs';
import { listTasks, getTask, listTaskComments, listTaskArtifacts } from './modules/tasks/index.mjs';
import { listStrategies, listPlans } from './modules/strategy/index.mjs';
import { SKILL_CATEGORIES } from './modules/skills/categories.mjs';
import { listSkillsWithCategory } from './modules/skills/index.mjs';
import { readUiModules, changeUiModules } from './ui-modules.mjs';
import { queryIntegrations } from './ui-integrations.mjs';
import { queryGraph } from './ui-graph.mjs';
import { assertModuleAvailable } from './modules.mjs';
import { queryOverview } from './ui-overview.mjs';
import { createUiMemory, createUiTask, updateUiTask, editUiTask } from './ui-actions.mjs';
import { paths } from './paths.mjs';
import { now, toFtsQuery } from './util.mjs';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8788;
const UI_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'ui-dist');
function readBuiltIndex() {
  try {
    const html = fs.readFileSync(path.join(UI_DIST, 'index.html'), 'utf8');
    if (html.includes('data-aks-ui')) return html;
    return html.replace('<body', '<body data-aks-ui="2"');
  } catch {
    return null;
  }
}
const MAX_BODY = 256 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "frame-ancestors 'self' http://127.0.0.1:* http://localhost:* https://localhost:* app://* file://*",
].join('; ');

export function isLoopbackHost(host) {
  const normalized = String(host ?? '').trim().toLowerCase();
  return LOOPBACK_HOSTS.has(normalized);
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (origin === 'null') return false;
  try {
    if (!isLoopbackHost(new URL('http://' + req.headers.host).hostname)) return false;
  } catch { return false; }
  if (origin && origin !== 'null') {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'app:' || parsed.protocol === 'file:') return true;
      if (!isLoopbackHost(parsed.hostname)) return false;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (referer) {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol === 'app:' || parsed.protocol === 'file:') return true;
      if (!isLoopbackHost(parsed.hostname)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': Buffer.byteLength(html),
    'cache-control': 'no-store',
    'content-security-policy': HTML_CSP,
    'x-content-type-options': 'nosniff',
  });
  res.end(html);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message, status });
}

function normalizePath(pathname) {
  let clean = (pathname || '/').trim();
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  return clean || '/';
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error('Invalid JSON body');
  }
}

function resolveProjectFilter(memoryDb, projectParam) {
  if (!projectParam || projectParam === 'all') return null;
  return projectById(memoryDb, projectParam);
}

function queryHealth(p, cwd, projectParam) {
  const hasProject = Boolean(projectParam && projectParam !== 'all');
  let targetProject = null;
  const memoryDb = openMemory({ readOnly: true, p });
  const historyDb = openHistory({ readOnly: true, p });
  try {
    targetProject = hasProject
      ? projectById(memoryDb, projectParam)
      : currentProject(memoryDb, { cwd, create: false, touch: false });
    const report = doctor(p, { project: Boolean(targetProject), cwd: targetProject?.path ?? cwd });
    const mem = memoryStats(memoryDb);
    const hist = historyStats(historyDb);
    const proposed = Number(memoryDb.prepare("SELECT COUNT(*) AS count FROM memories WHERE status = 'proposed'").get().count);
    const conflicts = listConflicts(memoryDb, { projectId: targetProject?.id ?? null }).length;
    let skillDrafts = 0;
    try {
      skillDrafts = Number(memoryDb.prepare("SELECT COUNT(*) AS count FROM skills WHERE status = 'draft'").get().count);
    } catch {
      skillDrafts = 0;
    }
    const projects = listProjects(memoryDb).length;
    const importChecks = report.checks
      .filter((entry) => entry.name.startsWith('ingest-'))
      .map((entry) => ({
        agent: entry.name.slice('ingest-'.length),
        status: entry.status,
        detail: entry.detail,
      }));
    return {
      ok: report.ok,
      errors: report.errors,
      warnings: report.warnings,
      checks: report.checks,
      import: importChecks,
      memoryStats: mem,
      historyStats: hist,
      queue: { proposed, conflicts, skillDrafts },
      projects,
      project: targetProject ? projectSummary(memoryDb, targetProject) : null,
      generatedAt: report.generatedAt,
    };
  } finally {
    historyDb.close();
    memoryDb.close();
  }
}

function queryProposed(p, projectParam) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const project = resolveProjectFilter(memoryDb, projectParam);
    if (projectParam && projectParam !== 'all' && !project) {
      return { items: [], conflicts: [], skillDrafts: [], project: null };
    }
    const filters = ["m.status = 'proposed'", "m.channel <> 'private'"];
    const args = [];
    if (project) {
      filters.push('m.project_id = ?');
      args.push(project.id);
    }
    const items = memoryDb.prepare(`
      SELECT m.*, p.code AS project_code, p.name AS project_name, s.title AS supersedes_title
      FROM memories m
      LEFT JOIN projects p ON p.id = m.project_id
      LEFT JOIN memories s ON s.id = m.supersedes_id AND s.channel <> 'private'
      WHERE ${filters.join(' AND ')}
      ORDER BY m.updated_at DESC, m.id DESC
      LIMIT 200
    `).all(...args);
    const visible = memoryDb.prepare("SELECT id FROM memories WHERE id = ? AND channel <> 'private'");
    const conflicts = listConflicts(memoryDb, { projectId: project?.id ?? null })
      .filter(c => visible.get(c.left_id) && visible.get(c.right_id));
    let skillDrafts = [];
    try {
      skillDrafts = memoryDb.prepare("SELECT id, name, scope, description, updated_at FROM skills WHERE status = 'draft' ORDER BY updated_at DESC LIMIT 50").all();
    } catch {
      skillDrafts = [];
    }
    return {
      items,
      conflicts,
      skillDrafts,
      project: project ? projectSummary(memoryDb, project) : null,
    };
  } finally {
    memoryDb.close();
  }
}

function queryMemory(p, params) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const projectParam = params.get('project') || '';
    const isAll = !projectParam || projectParam === 'all';
    const project = isAll ? null : projectById(memoryDb, projectParam);
    if (!isAll && !project) {
      return { items: [], project: null, total: 0 };
    }
    const filters = ["m.channel <> 'private'"];
    const args = [];
    if (project) {
      filters.push('m.project_id = ?');
      args.push(project.id);
    }
    const status = (params.get('status') || 'active').trim();
    if (status && status !== 'all') {
      filters.push('m.status = ?');
      args.push(status);
    }
    const scope = (params.get('scope') || '').trim();
    if (scope && scope !== 'all') {
      filters.push('m.scope = ?');
      args.push(scope);
    }
    const type = (params.get('type') || '').trim();
    if (type && type !== 'all') {
      filters.push('m.type = ?');
      args.push(type);
    }
    const query = (params.get('query') || params.get('q') || '').trim();
    const limit = Math.max(1, Math.min(200, Number(params.get('limit') || 50)));
    const fts = toFtsQuery(query);
    const offset = Math.max(0, Math.trunc(Number(params.get('offset')) || 0));
    if (fts) {
      filters.push('memory_fts MATCH ?');
      args.push(fts);
    } else if (query) {
      filters.push('(m.title LIKE ? OR m.body LIKE ? OR m.key LIKE ?)');
      const pattern = `%${query}%`;
      args.push(pattern, pattern, pattern);
    }
    const source = `FROM memories m ${fts ? 'JOIN memory_fts ON m.id = memory_fts.rowid' : ''}`;
    const where = `WHERE ${filters.join(' AND ')}`;
    const order = fts ? 'bm25(memory_fts)' : 'm.pinned DESC';
    const rows = memoryDb.prepare(`
      SELECT m.*, p.code AS project_code, p.name AS project_name
      ${source} LEFT JOIN projects p ON p.id = m.project_id
      ${where} ORDER BY ${order}, m.updated_at DESC, m.id DESC
      LIMIT ? OFFSET ?
    `).all(...args, limit, offset);
    const { total } = memoryDb.prepare(`SELECT COUNT(*) AS total ${source} ${where}`).get(...args);
    return {
      items: rows,
      total,
      project: project ? projectSummary(memoryDb, project) : null,
    };
  } finally {
    memoryDb.close();
  }
}

function queryProjects(p) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const projects = listProjects(memoryDb).map((project) => projectSummary(memoryDb, project));
    return { projects };
  } finally {
    memoryDb.close();
  }
}

function queryTasks(p, params, cwd) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const projectParam = params.get('project') || '';
    const project = projectParam && projectParam !== 'all' ? projectById(memoryDb, projectParam) : null;
    if (projectParam && projectParam !== 'all' && !project) return { items: [], project: null };
    let target = project;
    if (!target && !projectParam) {
      try { target = currentProject(memoryDb, { cwd, create: false, touch: false }); } catch { target = null; }
    }
    if (!target) {
      // all projects
      const projects = listProjects(memoryDb);
      const items = projects.flatMap((proj) => listTasks(memoryDb, proj).map((task) => ({ ...task, project_code: proj.code, project_name: proj.name })));
      return { items, project: null };
    }
    const rows = listTasks(memoryDb, target);
    return { items: rows.map((t) => ({ ...t, project_code: target.code, project_name: target.name })), project: projectSummary(memoryDb, target) };
  } finally {
    memoryDb.close();
  }
}

function queryTask(p, idParam, params, cwd) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const projectParam = params.get('project') || '';
    const project = projectParam && projectParam !== 'all' ? projectById(memoryDb, projectParam) : null;
    if (projectParam && projectParam !== 'all' && !project) return null;
    const target = project || (!projectParam && currentProject(memoryDb, { cwd, create: false, touch: false }))
      || projectById(memoryDb, idParam.split('-')[0]);
    if (!target || target.archived_at) return null;
    const task = memoryDb.prepare('SELECT id FROM tasks WHERE id = ? AND project_id = ?').get(idParam.toUpperCase(), target.id);
    if (!task) return null;
    const scope = { project: target, taskId: task.id };
    return {
      task: { ...getTask(memoryDb, target, task.id), project_code: target.code, project_name: target.name,
        comments: listTaskComments(memoryDb, scope), artifacts: listTaskArtifacts(memoryDb, scope) },
      project: projectSummary(memoryDb, target),
    };
  } finally {
    memoryDb.close();
  }
}

function queryStrategy(p, params) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const projectParam = params.get('project') || '';
    const project = projectParam && projectParam !== 'all' ? projectById(memoryDb, projectParam) : null;
    if (projectParam && projectParam !== 'all' && !project) return { strategies: [], plans: [], project: null };
    const projectId = project?.id ?? null;
    const strategies = listStrategies(memoryDb, { projectId });
    const plans = listPlans(memoryDb, { projectId });
    return { strategies, plans, project: project ? projectSummary(memoryDb, project) : null };
  } finally {
    memoryDb.close();
  }
}

function querySkills(p, params) {
  const memoryDb = openMemory({ readOnly: true, p });
  try {
    const rows = listSkillsWithCategory(memoryDb, {});
    const requested = params.get('project');
    const project = resolveProjectFilter(memoryDb, requested);
    if (requested && requested !== 'all' && !project) return { items: [] };
    const local = memoryDb.prepare(`
      SELECT s.*, p.name AS project_name, p.code AS project_code, 'project' AS scope
      FROM project_skills s JOIN projects p ON p.id = s.project_id
      WHERE p.archived_at IS NULL ${project ? 'AND s.project_id = ?' : ''}
      ORDER BY s.name
    `).all(...(project ? [project.id] : []));
    return { items: [...local, ...rows], categories: Object.fromEntries(SKILL_CATEGORIES.map(c => [c.id, c.title])) };
  } finally {
    memoryDb.close();
  }
}

function queryProjectTimeline(p, idParam) {
  const memoryDb = openMemory({ readOnly: true, p });
  const historyDb = openHistory({ readOnly: true, p });
  try {
    const project = projectById(memoryDb, idParam);
    if (!project) return null;
    const memories = memoryDb.prepare(`
      SELECT id, scope, type, key, title, status, confidence, created_at, updated_at
      FROM memories WHERE project_id = ? AND channel <> 'private'
      ORDER BY updated_at DESC LIMIT 50
    `).all(project.id);
    let tasks = [];
    try {
      tasks = listTasks(memoryDb, project).sort((a, b) => b.updated_at - a.updated_at).slice(0, 30);
    } catch {
      tasks = [];
    }
    const sessions = historyDb.prepare(`
      SELECT id, agent, title, model, started_at, ended_at
      FROM sessions WHERE project_id = ?
      ORDER BY COALESCE(started_at, created_at) DESC LIMIT 30
    `).all(project.id);
    const events = [
      ...memories.map((m) => ({
        kind: 'memory', id: m.id,
        at: m.updated_at,
        title: `m_${m.id} [${m.status}] ${m.title}`,
        detail: `${m.scope}/${m.type} · key=${m.key}`,
      })),
      ...tasks.map((t) => ({
        kind: 'task', id: t.id,
        at: t.updated_at ?? t.created_at,
        title: `${t.id} [${t.status}] ${t.description}`,
        detail: [t.role, t.assignee].filter(Boolean).join(' · '),
      })),
      ...sessions.map((s) => ({
        kind: 'session', id: s.id,
        at: s.started_at ?? 0,
        title: `${s.agent}: ${s.title || s.id}`,
        detail: s.model || s.id,
        sessionId: s.id,
      })),
    ].sort((a, b) => Number(b.at || 0) - Number(a.at || 0)).slice(0, 60);
    return {
      project: projectSummary(memoryDb, project),
      memories,
      tasks,
      sessions,
      events,
    };
  } finally {
    historyDb.close();
    memoryDb.close();
  }
}

function queryHistory(p, params) {
  const memoryDb = openMemory({ readOnly: true, p });
  const historyDb = openHistory({ readOnly: true, p });
  try {
    const projectParam = (params.get('project') || '').trim();
    let projectId;
    if (projectParam && projectParam !== 'all') {
      projectId = projectById(memoryDb, projectParam)?.id ?? projectParam;
    }
    const query = (params.get('query') || params.get('q') || '').trim();
    const agent = (params.get('agent') || '').trim() || undefined;
    const role = (params.get('role') || '').trim() || undefined;
    const daysRaw = params.get('days');
    const days = daysRaw ? Number(daysRaw) : undefined;
    const limit = Math.max(1, Math.min(50, Number(params.get('limit') || 25)));
    const maxTokens = Number(params.get('maxTokens') || 8000);
    const includeTool = params.get('includeTool') === 'true';

    const searchResult = params.get('view') === 'sessions' ? { items: [] } : historySearch(historyDb, {
      query,
      agent,
      project: projectId,
      role,
      includeTool,
      days,
      limit,
      maxTokens,
      brief: false,
    });

    const sessionFilters = [];
    const sessionArgs = [];
    if (agent) { sessionFilters.push('agent = ?'); sessionArgs.push(agent); }
    if (projectId) { sessionFilters.push('project_id = ?'); sessionArgs.push(projectId); }
    const agents = historyDb.prepare(`SELECT DISTINCT agent FROM sessions ${projectId ? 'WHERE project_id = ?' : ''} ORDER BY agent`)
      .all(...(projectId ? [projectId] : [])).map(row => row.agent);
    const offset = Math.max(0, Math.trunc(Number(params.get('offset')) || 0));
    const sessions = historyDb.prepare(`
      SELECT id, agent, project_id, title, model, started_at, ended_at, created_at
      FROM sessions
      ${sessionFilters.length ? `WHERE ${sessionFilters.join(' AND ')}` : ''}
      ORDER BY COALESCE(started_at, created_at) DESC
      LIMIT 30 OFFSET ?
    `).all(...sessionArgs, offset);
    const { total } = historyDb.prepare(`SELECT COUNT(*) AS total FROM sessions
      ${sessionFilters.length ? 'WHERE ' + sessionFilters.join(' AND ') : ''}`).get(...sessionArgs);

    return {
      ...searchResult,
      sessions, agents, total,
    };
  } finally {
    historyDb.close();
    memoryDb.close();
  }
}

export function createUiHandler(options = {}) {
  const p = options.p || options.paths || paths();
  const cwd = options.cwd || process.cwd();
  const html = readBuiltIndex();

  return async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = normalizePath(url.pathname);

    if (req.method !== 'GET' && req.method !== 'HEAD' && !originAllowed(req)) {
      sendError(res, 403, 'Forbidden: non-loopback origin');
      return;
    }

    try {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/embed' || pathname === '/ui')) {
        if (!html) return sendError(res, 503, 'Сборка интерфейса отсутствует. Выполните npm --prefix ui run build.');
        sendHtml(res, 200, html);
        return;
      }

      if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
        sendJson(res, 200, queryHealth(p, cwd, url.searchParams.get('project')));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/overview') {
        return sendJson(res, 200, queryOverview(p, url.searchParams));
      }

      if (req.method === 'GET' && pathname === '/api/modules') return sendJson(res, 200, readUiModules(p, url.searchParams));
      if (req.method === 'GET' && pathname === '/api/integrations') return sendJson(res, 200, queryIntegrations(p, url.searchParams));
      if (req.method === 'GET' && pathname === '/api/graph') return sendJson(res, 200, queryGraph(p, url.searchParams));

      const changeStatus = pathname.match(/^\/api\/tasks\/([^/]+)\/(status|assign|comments)$/);
      if (req.method === 'POST' && (changeStatus || pathname === '/api/modules' || pathname === '/api/tasks' || pathname === '/api/memory')) {
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return sendError(res, 415, 'Ожидается application/json');
        }
        const body = await readJsonBody(req);
        if (pathname === '/api/modules') return sendJson(res, 200, changeUiModules(p, body));
        if (changeStatus) {
          const id = decodeURIComponent(changeStatus[1]);
          const op = changeStatus[2];
          const result = op === 'status' ? updateUiTask(p, id, body) : editUiTask(p, id, op, body);
          return sendJson(res, 200, result);
        }
        if (pathname === '/api/tasks') return sendJson(res, 201, createUiTask(p, body));
        return sendJson(res, 201, createUiMemory(p, body));
      }

      const memoryMatch = pathname.match(/^\/api\/memory\/(\d+)$/);
      if (req.method === 'GET' && memoryMatch) {
        const db = openMemory({ readOnly: true, p });
        try {
          const memory = db.prepare(`
            SELECT m.*, p.code AS project_code, p.name AS project_name, s.title AS supersedes_title
            FROM memories m LEFT JOIN projects p ON p.id = m.project_id
            LEFT JOIN memories s ON s.id = m.supersedes_id AND s.channel <> 'private'
            WHERE m.id = ? AND m.channel <> 'private'
          `).get(Number(memoryMatch[1]));
          if (!memory) return sendError(res, 404, 'Запись не найдена.');
          return sendJson(res, 200, { memory });
        } finally {
          db.close();
        }
      }

      if (req.method === 'GET' && pathname === '/api/proposed') {
        sendJson(res, 200, queryProposed(p, url.searchParams.get('project')));
        return;
      }

      const resolveMatch = pathname.match(/^\/api\/(?:proposed|memory)\/(\d+)\/(accept|reject|resolve)$/);
      if (req.method === 'POST' && resolveMatch) {
        const id = Number(resolveMatch[1]);
        const verb = resolveMatch[2];
        const body = await readJsonBody(req);
        const accept = verb === 'accept' ? true : (verb === 'reject' ? false : body.accept !== false);
        const actor = String(body.actor || 'ui');
        const memoryDb = openMemory({ p });
        try {
          const current = memoryDb.prepare("SELECT status, project_id FROM memories WHERE id = ? AND channel <> 'private'").get(id);
          if (!current) return sendError(res, 404, 'Запись не найдена.');
          if (current.status !== 'proposed') return sendError(res, 409, 'Запись уже рассмотрена. Обновите список.');
          assertModuleAvailable(p, 'memory', current.project_id);
          const memory = resolveMemory(memoryDb, id, { accept, actor });
          if (!memory) {
            sendError(res, 404, `Memory not found: m_${id}`);
            return;
          }
          sendJson(res, 200, { ok: true, action: accept ? 'accepted' : 'rejected', memory, updatedAt: now() });
        } finally {
          memoryDb.close();
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/history') {
        sendJson(res, 200, queryHistory(p, url.searchParams));
        return;
      }

      const sessionMatch = pathname.match(/^\/api\/sessions\/(.+)$/);
      if (req.method === 'GET' && sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]);
        const historyDb = openHistory({ readOnly: true, p });
        try {
          const session = showSession(historyDb, sessionId, {
            limit: Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 100))),
          });
          if (!session) {
            sendError(res, 404, `Session not found: ${sessionId}`);
            return;
          }
          const { total } = historyDb.prepare('SELECT COUNT(*) AS total FROM turns WHERE session_id = ?').get(sessionId);
          const offset = Math.max(0, Math.trunc(Number(url.searchParams.get('offset')) || 0));
          if (offset > 0) session.turns = historyDb.prepare('SELECT * FROM turns WHERE session_id = ? ORDER BY ts, id LIMIT ? OFFSET ?')
            .all(sessionId, session.turns.length, offset);
          sendJson(res, 200, { ...session, total });
        } finally {
          historyDb.close();
        }
        return;
      }

      if (req.method === 'GET' && pathname === '/api/projects') {
        sendJson(res, 200, queryProjects(p));
        return;
      }

      const projectTimelineMatch = pathname.match(/^\/api\/projects\/([^/]+)\/(?:timeline|memory)$/);
      if (req.method === 'GET' && projectTimelineMatch) {
        const projectId = decodeURIComponent(projectTimelineMatch[1]);
        const timeline = queryProjectTimeline(p, projectId);
        if (!timeline) {
          sendError(res, 404, `Project not found: ${projectId}`);
          return;
        }
        sendJson(res, 200, timeline);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/memory') {
        sendJson(res, 200, queryMemory(p, url.searchParams));
        return;
      }

      if (req.method === 'GET' && (pathname === '/api/tasks' || pathname === '/api/tasks/list')) {
        sendJson(res, 200, queryTasks(p, url.searchParams, cwd));
        return;
      }

      const taskDetailMatch = pathname.match(/^\/api\/tasks\/(.+)$/);
      if (req.method === 'GET' && taskDetailMatch && taskDetailMatch[1] !== 'list') {
        const taskId = decodeURIComponent(taskDetailMatch[1]);
        const result = queryTask(p, taskId, url.searchParams, cwd);
        if (!result) { sendError(res, 404, `Task not found: ${taskId}`); return; }
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && pathname === '/api/strategy') {
        sendJson(res, 200, queryStrategy(p, url.searchParams));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/skills') {
        sendJson(res, 200, querySkills(p, url.searchParams));
        return;
      }

      // Only local files emitted by Vite are served.
      if (req.method === 'GET' && pathname.startsWith('/assets/')) {
        const rel = pathname.replace(/^\/+/, '');
        const filePath = path.join(UI_DIST, rel);
        if (filePath.startsWith(UI_DIST) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const type = ext === '.js' ? 'application/javascript; charset=utf-8'
            : ext === '.css' ? 'text/css; charset=utf-8'
            : ext === '.woff2' ? 'font/woff2'
            : ext === '.svg' ? 'image/svg+xml'
            : ext === '.map' ? 'application/json; charset=utf-8'
            : 'application/octet-stream';
          res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
          fs.createReadStream(filePath).pipe(res);
          return;
        }
      }

      sendError(res, 404, `Not found: ${pathname}`);
    } catch (error) {
      const status = error?.message === 'Request body too large' ? 413 : 400;
      sendError(res, status, error?.message || String(error));
    }
  };
}

export async function startUi(options = {}) {
  const host = String(options.host || DEFAULT_HOST).trim();
  if (!isLoopbackHost(host)) {
    throw new Error(`aks ui binds to localhost only (127.0.0.1, localhost, or ::1); got ${host}`);
  }
  const p = options.p || options.paths || paths();
  ensureConfig(p);
  if (!fs.existsSync(p.memoryDb)) openMemory({ p }).close();
  if (!fs.existsSync(p.historyDb)) openHistory({ p }).close();
  const rawPort = options.port !== undefined && options.port !== null ? Number(options.port) : DEFAULT_PORT;
  const port = Number.isFinite(rawPort) ? rawPort : DEFAULT_PORT;

  const server = http.createServer(createUiHandler({ p, cwd: options.cwd }));
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      const printableHost = host.includes(':') ? `[${host}]` : host;
      const baseUrl = `http://${printableHost}:${actualPort}`;
      const suffix = options.embed ? '/embed' : '';
      const url = `${baseUrl}${suffix}`;
      if (!options.quiet && process.stderr) {
        process.stderr.write(`AKS ui listening on ${url}\n`);
      }
      resolve({
        server,
        host,
        port: actualPort,
        url,
        baseUrl,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
