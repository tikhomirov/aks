import http from 'node:http';
import { ensureConfig, openHistory, openMemory } from './db.mjs';
import { historySearch, historyStats, showSession } from './modules/history/index.mjs';
import { listConflicts, memoryStats, resolveMemory } from './modules/memory/index.mjs';
import { doctor } from './modules/operations/doctor.mjs';
import { currentProject, listProjects, projectById, projectSummary } from './modules/projects/index.mjs';
import { listTasks } from './modules/tasks/index.mjs';
import { paths } from './paths.mjs';
import { now, toFtsQuery } from './util.mjs';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8788;
const MAX_BODY = 256 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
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
    const filters = ["m.status = 'proposed'"];
    const args = [];
    if (project) {
      filters.push('m.project_id = ?');
      args.push(project.id);
    }
    const items = memoryDb.prepare(`
      SELECT m.*, p.code AS project_code, p.name AS project_name, s.title AS supersedes_title
      FROM memories m
      LEFT JOIN projects p ON p.id = m.project_id
      LEFT JOIN memories s ON s.id = m.supersedes_id
      WHERE ${filters.join(' AND ')}
      ORDER BY m.updated_at DESC, m.id DESC
      LIMIT 200
    `).all(...args);
    const conflicts = listConflicts(memoryDb, { projectId: project?.id ?? null });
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
    const filters = [];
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
    let rows;
    if (fts) {
      rows = memoryDb.prepare(`
        SELECT m.*, p.code AS project_code, p.name AS project_name
        FROM memory_fts
        JOIN memories m ON m.id = memory_fts.rowid
        LEFT JOIN projects p ON p.id = m.project_id
        WHERE memory_fts MATCH ?
          ${filters.length ? `AND ${filters.join(' AND ')}` : ''}
        ORDER BY bm25(memory_fts), m.updated_at DESC
        LIMIT ?
      `).all(fts, ...args, limit);
    } else {
      if (query) {
        filters.push('(m.title LIKE ? OR m.body LIKE ? OR m.key LIKE ?)');
        const pattern = `%${query}%`;
        args.push(pattern, pattern, pattern);
      }
      rows = memoryDb.prepare(`
        SELECT m.*, p.code AS project_code, p.name AS project_name
        FROM memories m
        LEFT JOIN projects p ON p.id = m.project_id
        ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
        ORDER BY m.pinned DESC, m.updated_at DESC, m.id DESC
        LIMIT ?
      `).all(...args, limit);
    }
    return {
      items: rows,
      total: rows.length,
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

function queryProjectTimeline(p, idParam) {
  const memoryDb = openMemory({ readOnly: true, p });
  const historyDb = openHistory({ readOnly: true, p });
  try {
    const project = projectById(memoryDb, idParam);
    if (!project) return null;
    const memories = memoryDb.prepare(`
      SELECT id, scope, type, key, title, status, confidence, created_at, updated_at
      FROM memories WHERE project_id = ?
      ORDER BY updated_at DESC LIMIT 50
    `).all(project.id);
    let tasks = [];
    try {
      tasks = listTasks(memoryDb, project).slice(0, 30);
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
        kind: 'memory',
        at: m.updated_at,
        title: `m_${m.id} [${m.status}] ${m.title}`,
        detail: `${m.scope}/${m.type} · key=${m.key}`,
      })),
      ...tasks.map((t) => ({
        kind: 'task',
        at: t.updated_at ?? t.created_at,
        title: `${t.id} [${t.status}] ${t.description}`,
        detail: [t.role, t.assignee].filter(Boolean).join(' · '),
      })),
      ...sessions.map((s) => ({
        kind: 'session',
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

    const searchResult = historySearch(historyDb, {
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
    const sessions = historyDb.prepare(`
      SELECT id, agent, project_id, title, model, started_at, ended_at, created_at
      FROM sessions
      ${sessionFilters.length ? `WHERE ${sessionFilters.join(' AND ')}` : ''}
      ORDER BY COALESCE(started_at, created_at) DESC
      LIMIT 30
    `).all(...sessionArgs);

    return {
      ...searchResult,
      sessions,
    };
  } finally {
    historyDb.close();
    memoryDb.close();
  }
}

function renderHtml() {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AKS UI — Локальная панель памяти и истории</title>
<style>
  :root {
    --bg: #f6f7f9;
    --surface: #ffffff;
    --border: #dfe3ea;
    --text: #17202b;
    --muted: #5a6577;
    --accent: #0f62fe;
    --accent-soft: #e8f0ff;
    --ok: #137333;
    --ok-soft: #e6f4ea;
    --warn: #b06000;
    --warn-soft: #fef7e0;
    --err: #c5221f;
    --err-soft: #fce8e6;
    --radius: 10px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0f141b;
      --surface: #171e28;
      --border: #2a3444;
      --text: #e6edf3;
      --muted: #8b98a9;
      --accent: #58a6ff;
      --accent-soft: #1a2d47;
      --ok: #3fb950;
      --ok-soft: #142f1e;
      --warn: #d29922;
      --warn-soft: #312511;
      --err: #f85149;
      --err-soft: #3a1618;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font-size: 14px; line-height: 1.45; }
  .wrap { max-width: 1180px; margin: 0 auto; padding: 16px; }
  body.embed .wrap { max-width: 100%; padding: 10px; }
  body.embed header { margin-bottom: 10px; padding-bottom: 8px; }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; border-bottom: 1px solid var(--border); padding-bottom: 12px; }
  .brand { display: flex; align-items: center; gap: 10px; }
  .brand h1 { margin: 0; font-size: 18px; font-weight: 650; }
  .badge { display: inline-flex; align-items: center; gap: 4px; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 500; background: var(--surface); border: 1px solid var(--border); color: var(--muted); }
  .badge.ok { background: var(--ok-soft); color: var(--ok); border-color: transparent; }
  .badge.warn { background: var(--warn-soft); color: var(--warn); border-color: transparent; }
  .badge.error { background: var(--err-soft); color: var(--err); border-color: transparent; }
  .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  select, input, button { font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; }
  button { cursor: pointer; font-weight: 500; }
  button:hover { border-color: var(--accent); }
  button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
  button.ok { background: var(--ok); color: #fff; border-color: var(--ok); }
  button.danger { background: var(--err); color: #fff; border-color: var(--err); }
  nav.tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 16px; }
  nav.tabs button { padding: 7px 14px; border-radius: 8px; background: var(--surface); }
  nav.tabs button.active { background: var(--accent-soft); color: var(--accent); border-color: var(--accent); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-bottom: 16px; }
  .card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 14px; margin-bottom: 12px; }
  .stat-val { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .muted { color: var(--muted); font-size: 12px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; }
  .list { display: flex; flex-direction: column; gap: 10px; }
  .item { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: 12px; }
  .item-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
  .item-title { font-weight: 600; }
  .item-body { white-space: pre-wrap; word-break: break-word; font-size: 13px; color: var(--text); }
  .actions { display: flex; gap: 8px; margin-top: 10px; }
  .filter-bar { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .filter-bar input[type="search"] { flex: 1 1 240px; }
  .split { display: grid; grid-template-columns: 320px 1fr; gap: 12px; }
  @media (max-width: 780px) { .split { grid-template-columns: 1fr; } }
  .empty { padding: 24px; text-align: center; color: var(--muted); border: 1px dashed var(--border); border-radius: var(--radius); }
  .toast { position: fixed; right: 16px; bottom: 16px; background: var(--surface); border: 1px solid var(--border); padding: 10px 14px; border-radius: 8px; box-shadow: 0 4px 16px rgba(0,0,0,0.16); display: none; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
</style>
</head>
<body data-aks-ui="1">
<div class="wrap">
  <header>
    <div class="brand">
      <h1>AKS UI</h1>
      <span id="health-pill" class="badge">Загрузка...</span>
    </div>
    <div class="controls">
      <label class="muted">Проект:
        <select id="project-select">
          <option value="all">Все проекты</option>
        </select>
      </label>
      <button id="refresh-btn" type="button">Обновить</button>
    </div>
  </header>

  <nav class="tabs" role="tablist">
    <button type="button" data-tab="health" class="active">Здоровье</button>
    <button type="button" data-tab="queue">Очередь <span id="queue-count" class="badge">0</span></button>
    <button type="button" data-tab="history">История и поиск</button>
    <button type="button" data-tab="projects">Память по проектам</button>
  </nav>

  <main id="view"></main>
</div>
<div id="toast" class="toast"></div>
<script>
(() => {
  const qs = new URLSearchParams(location.search);
  if (qs.get('embed') === '1' || location.pathname === '/embed') document.body.classList.add('embed');

  const state = {
    tab: ['health', 'queue', 'history', 'projects'].includes(qs.get('tab')) ? qs.get('tab') : 'health',
    project: qs.get('project') || 'all',
    health: null,
    projects: [],
    proposed: { items: [], conflicts: [], skillDrafts: [] },
    history: { items: [], sessions: [] },
    selectedSession: null,
    projectMemory: { items: [] },
    projectTimeline: null,
    memoryStatus: 'active',
    memoryQuery: '',
    historyQuery: '',
    historyAgent: '',
    historyDays: '30',
  };

  const view = document.getElementById('view');
  const projectSelect = document.getElementById('project-select');
  const healthPill = document.getElementById('health-pill');
  const queueCount = document.getElementById('queue-count');
  const toastEl = document.getElementById('toast');

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtTime(ms) {
    if (!ms) return '—';
    const d = new Date(Number(ms));
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('ru-RU');
  }
  function notify(msg) {
    toastEl.textContent = msg;
    toastEl.style.display = 'block';
    clearTimeout(notify._t);
    notify._t = setTimeout(() => { toastEl.style.display = 'none'; }, 2800);
  }
  async function api(url, opts) {
    const res = await fetch(url, opts);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    return data;
  }

  async function loadMeta() {
    const [health, projData] = await Promise.all([
      api('/api/health' + (state.project !== 'all' ? '?project=' + encodeURIComponent(state.project) : '')),
      api('/api/projects'),
    ]);
    state.health = health;
    state.projects = projData.projects || [];
    const currentVal = state.project;
    projectSelect.innerHTML = '<option value="all">Все проекты</option>' +
      state.projects.map((p) => '<option value="' + esc(p.code || p.id) + '">' + esc((p.code ? p.code + ' — ' : '') + p.name) + '</option>').join('');
    if ([...projectSelect.options].some((o) => o.value === currentVal)) projectSelect.value = currentVal;
    healthPill.textContent = health.ok ? ('OK · warn: ' + health.warnings) : ('Ошибки: ' + health.errors);
    healthPill.className = 'badge ' + (health.errors > 0 ? 'error' : (health.warnings > 0 ? 'warn' : 'ok'));
    queueCount.textContent = String(health.queue?.proposed ?? 0);
  }

  async function loadTab() {
    if (state.tab === 'health') {
      await loadMeta();
    } else if (state.tab === 'queue') {
      const q = state.project !== 'all' ? ('?project=' + encodeURIComponent(state.project)) : '';
      state.proposed = await api('/api/proposed' + q);
    } else if (state.tab === 'history') {
      const sp = new URLSearchParams();
      if (state.historyQuery) sp.set('query', state.historyQuery);
      if (state.historyAgent) sp.set('agent', state.historyAgent);
      if (state.historyDays) sp.set('days', state.historyDays);
      if (state.project !== 'all') sp.set('project', state.project);
      sp.set('limit', '30');
      state.history = await api('/api/history?' + sp.toString());
    } else if (state.tab === 'projects') {
      const sp = new URLSearchParams();
      sp.set('project', state.project || 'all');
      sp.set('status', state.memoryStatus || 'active');
      if (state.memoryQuery) sp.set('query', state.memoryQuery);
      sp.set('limit', '80');
      state.projectMemory = await api('/api/memory?' + sp.toString());
      state.projectTimeline = state.project && state.project !== 'all'
        ? await api('/api/projects/' + encodeURIComponent(state.project) + '/timeline')
        : null;
    }
    render();
  }

  function renderHealth() {
    const h = state.health;
    if (!h) return '<div class="empty">Нет данных</div>';
    return \`
      <div class="grid">
        <div class="card"><div class="muted">Всего записей памяти</div><div class="stat-val">\${esc(h.memoryStats?.total ?? 0)}</div></div>
        <div class="card"><div class="muted">В очереди proposed</div><div class="stat-val">\${esc(h.queue?.proposed ?? 0)}</div></div>
        <div class="card"><div class="muted">Сессий / ходов истории</div><div class="stat-val">\${esc(h.historyStats?.sessions ?? 0)} / \${esc(h.historyStats?.turns ?? 0)}</div></div>
        <div class="card"><div class="muted">Проектов / конфликтов</div><div class="stat-val">\${esc(h.projects ?? 0)} / \${esc(h.queue?.conflicts ?? 0)}</div></div>
      </div>
      <div class="card">
        <h3>Здоровье импорта по агентам</h3>
        <div class="list">
          \${(h.import || []).map((row) => \`
            <div class="row">
              <div><b>\${esc(row.agent)}</b> <span class="muted">\${esc(row.detail)}</span></div>
              <span class="badge \${esc(row.status)}">\${esc(row.status)}</span>
            </div>
          \`).join('') || '<div class="muted">Нет данных импорта</div>'}
        </div>
      </div>
      <div class="card">
        <h3>Диагностика doctor</h3>
        <div class="list">
          \${(h.checks || []).map((c) => \`
            <div class="row">
              <div><code>\${esc(c.name)}</code> <span class="muted">\${esc(c.detail)}</span></div>
              <span class="badge \${esc(c.status)}">\${esc(c.status)}</span>
            </div>
          \`).join('')}
        </div>
      </div>
    \`;
  }

  function renderQueue() {
    const items = state.proposed.items || [];
    const conflicts = state.proposed.conflicts || [];
    return \`
      <div class="card">
        <div class="row">
          <div><b>Очередь proposed</b> <span class="muted">(\${items.length})</span></div>
          <div class="muted">Открытых конфликтов: \${conflicts.length} · Черновиков навыков: \${(state.proposed.skillDrafts || []).length}</div>
        </div>
      </div>
      <div class="list">
        \${items.length ? items.map((m) => \`
          <div class="item" data-memory-id="\${esc(m.id)}">
            <div class="item-head">
              <div>
                <span class="badge">\${esc(m.scope)}/\${esc(m.type)}</span>
                \${m.project_code ? '<span class="badge">' + esc(m.project_code) + '</span>' : ''}
                <span class="item-title">m_\${esc(m.id)} — \${esc(m.title)}</span>
              </div>
              <span class="muted">\${fmtTime(m.updated_at)} · key=\${esc(m.key)}</span>
            </div>
            <div class="item-body">\${esc(m.body)}</div>
            \${m.supersedes_title ? '<div class="muted">Заменяет: ' + esc(m.supersedes_title) + '</div>' : ''}
            <div class="actions">
              <button type="button" class="ok" data-action="accept" data-id="\${esc(m.id)}">Принять (accept)</button>
              <button type="button" class="danger" data-action="reject" data-id="\${esc(m.id)}">Отклонить (reject)</button>
            </div>
          </div>
        \`).join('') : '<div class="empty">Очередь proposed пуста</div>'}
      </div>
    \`;
  }

  function renderHistory() {
    const items = state.history.items || [];
    const sessions = state.history.sessions || [];
    return \`
      <form id="history-form" class="filter-bar">
        <input type="search" id="history-q" placeholder="Поиск по диалогам (FTS5)..." value="\${esc(state.historyQuery)}">
        <select id="history-agent">
          <option value="">Все агенты</option>
          \${['opencode', 'claude-code', 'codex', 'pi', 'claude-mem'].map((a) => '<option value="' + a + '"' + (state.historyAgent === a ? ' selected' : '') + '>' + a + '</option>').join('')}
        </select>
        <input type="number" id="history-days" min="1" max="3650" value="\${esc(state.historyDays)}" style="width:90px" title="Дней">
        <button type="submit" class="primary">Найти</button>
      </form>
      <div class="split">
        <div class="card">
          <h3>Сессии (\${sessions.length})</h3>
          <div class="list">
            \${sessions.map((s) => \`
              <button type="button" data-session-id="\${esc(s.id)}" style="text-align:left">
                <div><b>\${esc(s.agent)}</b> · \${esc(s.title || s.id)}</div>
                <div class="muted">\${fmtTime(s.started_at || s.created_at)}</div>
              </button>
            \`).join('') || '<div class="muted">Сессий нет</div>'}
          </div>
        </div>
        <div>
          \${state.selectedSession ? \`
            <div class="card">
              <div class="row">
                <b>Сессия \${esc(state.selectedSession.session.id)} (\${esc(state.selectedSession.session.agent)})</b>
                <button type="button" id="close-session">Закрыть</button>
              </div>
              <div class="list" style="margin-top:10px">
                \${(state.selectedSession.turns || []).map((t) => \`
                  <div class="item"><div class="muted">[\${esc(t.role)}] \${fmtTime(t.ts)}</div><div class="item-body">\${esc(t.text)}</div></div>
                \`).join('')}
              </div>
            </div>
          \` : ''}
          <div class="list">
            \${items.length ? items.map((row) => \`
              <div class="item">
                <div class="item-head">
                  <span><b>\${esc(row.agent)}</b> · \${esc(row.role)}</span>
                  <span class="muted">\${fmtTime(row.ts)} · <a href="#" data-session-id="\${esc(row.session_id)}">\${esc(row.session_id)}</a></span>
                </div>
                <div class="item-body">\${esc(row.text)}</div>
              </div>
            \`).join('') : '<div class="empty">Совпадений в истории не найдено</div>'}
          </div>
        </div>
      </div>
    \`;
  }

  function renderProjects() {
    const items = state.projectMemory.items || [];
    const tl = state.projectTimeline;
    return \`
      <form id="memory-form" class="filter-bar">
        <input type="search" id="memory-q" placeholder="Фильтр памяти..." value="\${esc(state.memoryQuery)}">
        <select id="memory-status">
          \${['active', 'proposed', 'disputed', 'archived', 'all'].map((s) => '<option value="' + s + '"' + (state.memoryStatus === s ? ' selected' : '') + '>' + s + '</option>').join('')}
        </select>
        <button type="submit" class="primary">Фильтр</button>
      </form>
      <div class="split">
        <div class="card">
          <h3>Проекты (\${state.projects.length})</h3>
          <div class="list">
            \${state.projects.map((p) => \`
              <button type="button" data-pick-project="\${esc(p.code || p.id)}" style="text-align:left">
                <div><b>\${esc(p.code || p.id)}</b> — \${esc(p.name)}</div>
                <div class="muted">память: \${esc(JSON.stringify(p.memory || {}))} · задач: \${esc(p.tasks?.total ?? 0)}</div>
              </button>
            \`).join('') || '<div class="muted">Проекты не зарегистрированы</div>'}
          </div>
        </div>
        <div>
          \${tl ? \`
            <div class="card">
              <h3>Хронология проекта \${esc(tl.project.code || tl.project.name)}</h3>
              <div class="list">
                \${(tl.events || []).slice(0, 15).map((ev) => \`
                  <div class="row"><div><span class="badge">\${esc(ev.kind)}</span> \${esc(ev.title)}</div><span class="muted">\${fmtTime(ev.at)}</span></div>
                \`).join('') || '<div class="muted">Событий нет</div>'}
              </div>
            </div>
          \` : ''}
          <div class="list">
            \${items.length ? items.map((m) => \`
              <div class="item">
                <div class="item-head">
                  <div>
                    <span class="badge">\${esc(m.scope)}/\${esc(m.type)}</span>
                    <span class="badge">\${esc(m.status)}</span>
                    \${m.project_code ? '<span class="badge">' + esc(m.project_code) + '</span>' : ''}
                    <span class="item-title">m_\${esc(m.id)} — \${esc(m.title)}</span>
                  </div>
                  <span class="muted">\${fmtTime(m.updated_at)}</span>
                </div>
                <div class="item-body">\${esc(m.body)}</div>
              </div>
            \`).join('') : '<div class="empty">Записей памяти не найдено</div>'}
          </div>
        </div>
      </div>
    \`;
  }

  function render() {
    document.querySelectorAll('nav.tabs button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });
    if (state.tab === 'health') view.innerHTML = renderHealth();
    else if (state.tab === 'queue') view.innerHTML = renderQueue();
    else if (state.tab === 'history') view.innerHTML = renderHistory();
    else view.innerHTML = renderProjects();
  }

  document.querySelectorAll('nav.tabs button').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.tab = btn.dataset.tab;
      loadTab().catch((e) => notify(e.message));
    });
  });

  projectSelect.addEventListener('change', () => {
    state.project = projectSelect.value;
    state.selectedSession = null;
    loadMeta().then(loadTab).catch((e) => notify(e.message));
  });

  document.getElementById('refresh-btn').addEventListener('click', () => {
    loadMeta().then(loadTab).catch((e) => notify(e.message));
  });

  view.addEventListener('click', async (event) => {
    const actionBtn = event.target.closest('button[data-action]');
    if (actionBtn) {
      const id = actionBtn.dataset.id;
      const action = actionBtn.dataset.action;
      try {
        await api('/api/proposed/' + encodeURIComponent(id) + '/' + action, { method: 'POST' });
        notify(action === 'accept' ? 'Запись принята' : 'Запись отклонена');
        await loadMeta();
        await loadTab();
      } catch (e) {
        notify(e.message);
      }
      return;
    }
    const sessEl = event.target.closest('[data-session-id]');
    if (sessEl) {
      event.preventDefault();
      try {
        state.selectedSession = await api('/api/sessions/' + encodeURIComponent(sessEl.dataset.sessionId));
        render();
      } catch (e) {
        notify(e.message);
      }
      return;
    }
    if (event.target.id === 'close-session') {
      state.selectedSession = null;
      render();
      return;
    }
    const projBtn = event.target.closest('[data-pick-project]');
    if (projBtn) {
      state.project = projBtn.dataset.pickProject;
      projectSelect.value = state.project;
      loadMeta().then(loadTab).catch((e) => notify(e.message));
    }
  });

  view.addEventListener('submit', (event) => {
    if (event.target.id === 'history-form') {
      event.preventDefault();
      state.historyQuery = document.getElementById('history-q').value;
      state.historyAgent = document.getElementById('history-agent').value;
      state.historyDays = document.getElementById('history-days').value;
      loadTab().catch((e) => notify(e.message));
    } else if (event.target.id === 'memory-form') {
      event.preventDefault();
      state.memoryQuery = document.getElementById('memory-q').value;
      state.memoryStatus = document.getElementById('memory-status').value;
      loadTab().catch((e) => notify(e.message));
    }
  });

  loadMeta().then(loadTab).catch((e) => {
    view.innerHTML = '<div class="empty">Ошибка загрузки: ' + esc(e.message) + '</div>';
  });
})();
</script>
</body>
</html>`;
}

export function createUiHandler(options = {}) {
  const p = options.p || options.paths || paths();
  const cwd = options.cwd || process.cwd();
  const html = renderHtml();

  return async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = normalizePath(url.pathname);

    if (req.method !== 'GET' && req.method !== 'HEAD' && !originAllowed(req)) {
      sendError(res, 403, 'Forbidden: non-loopback origin');
      return;
    }

    try {
      if (req.method === 'GET' && (pathname === '/' || pathname === '/embed' || pathname === '/ui')) {
        sendHtml(res, 200, html);
        return;
      }

      if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
        sendJson(res, 200, queryHealth(p, cwd, url.searchParams.get('project')));
        return;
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
          sendJson(res, 200, session);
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
