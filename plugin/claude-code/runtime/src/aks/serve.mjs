import http from 'node:http';
import crypto from 'node:crypto';
import { paths, ensureDirs } from './paths.mjs';
import { loadConfig, openMemory, openHistory, ensureConfig, updateConfig } from './db.mjs';
import { currentProject, projectById } from './modules/projects/index.mjs';
import { recall, remember } from './modules/memory/index.mjs';
import { historySearch } from './modules/history/index.mjs';
import { listTasks, getTask } from './modules/tasks/index.mjs';
import { doctor } from './modules/operations/doctor.mjs';

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = '127.0.0.1';
const MAX_BODY = 1024 * 1024;

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message, status });
}

function parseUrl(req) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  return url;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { text: raw };
  }
}

function paramsFrom(req, url, body) {
  const out = {};
  for (const [k, v] of url.searchParams.entries()) out[k] = v;
  if (body && typeof body === 'object') Object.assign(out, body);
  return out;
}

function tokenFrom(req, url) {
  const auth = req.headers.authorization || req.headers.Authorization;
  if (auth) {
    const m = String(auth).match(/^Bearer\s+(.+)$/i);
    if (m) return m[1].trim();
    return String(auth).trim();
  }
  for (const h of ['x-aks-token', 'x-api-key', 'x-auth-token']) {
    if (req.headers[h]) return String(req.headers[h]).trim();
  }
  if (url.searchParams.has('token')) return String(url.searchParams.get('token')).trim();
  return null;
}

function normalizePath(pathname) {
  let p = (pathname || '/').trim();
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  p = p.toLowerCase();
  return p || '/';
}

function isLoopbackHost(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '0:0:0:0:0:0:0:1';
}

function resolveProject(db, params, cwd) {
  if (params.project && params.project !== 'all') {
    const found = projectById(db, params.project);
    if (found) return found;
  }
  if (params.projectId) {
    const found = projectById(db, params.projectId);
    if (found) return found;
  }
  try {
    return currentProject(db, { cwd, create: false, touch: false });
  } catch {
    return null;
  }
}

function handleRecall(db, params, cwd) {
  const projectParam = params.project === 'all' ? 'all' : (params.project || params.projectId);
  const input = {
    query: params.query || params.q || params.question || params.search || '',
    scope: params.scope,
    limit: params.limit ? Number(params.limit) : undefined,
    maxTokens: params.maxTokens ? Number(params.maxTokens) : (params.max_tokens ? Number(params.max_tokens) : undefined),
    type: params.type,
    project: projectParam,
    domain: params.domain,
    agentId: params.agentId || params.agent_id,
    taskId: params.taskId || params.task_id,
    cwd,
    allProjects: params.allProjects === true || params.all_projects === true || params.project === 'all',
    includeProposed: params.includeProposed === true || params.include_proposed === true,
  };
  const result = recall(db, input);
  return result;
}

function handleRemember(db, params, cwd) {
  const input = {
    text: params.text || params.message || params.content || params.value || '',
    scope: params.scope,
    type: params.type,
    key: params.key,
    title: params.title,
    domain: params.domain,
    project: params.project || params.projectId || params.project_id,
    replace: params.replace === true || params.replace === 'true',
    taskId: params.taskId || params.task_id || params['task-id'],
    agentId: params.agentId || params.agent_id || params['agent-id'],
    channel: params.channel,
    pinned: params.pin === true || params.pinned === true || params.pin === 'true',
    operationId: params.operationId || params.operation_id || params['operation-id'],
    expectedRevision: params.expectedRevision ? Number(params.expectedRevision) : (params.expected_revision ? Number(params.expected_revision) : undefined),
    cwd,
    createProject: false,
    source: 'serve',
    actor: params.actor || 'serve',
  };
  if (!input.text) throw new Error('text is required');
  const result = remember(db, input);
  return result;
}

function handleSearch(historyDb, params, cwd) {
  const input = {
    query: params.query || params.q || params.question || params.search || '',
    brief: params.brief === true || params.brief === 'true',
    limit: params.limit ? Number(params.limit) : undefined,
    days: params.days ? Number(params.days) : undefined,
    project: params.project || params.projectId || params.project_id,
    includeTool: params.includeTool === true || params.includeTool === 'true',
    cwd,
  };
  const result = historySearch(historyDb, input);
  return result;
}

function handleTasksList(db, params, cwd) {
  const project = resolveProject(db, params, cwd);
  if (!project) throw new Error('No registered project detected');
  const rows = listTasks(db, project, { status: params.status || null });
  return rows;
}

function handleTaskGet(db, params, cwd, id) {
  const project = resolveProject(db, params, cwd);
  if (!project) throw new Error('No registered project detected');
  const taskId = id || params.id || params.taskId || params.task_id || params['task-id'];
  if (!taskId) throw new Error('task id is required');
  const task = getTask(db, project, taskId);
  return task;
}

export function startServe(options = {}) {
  const p = options.paths || paths();
  ensureConfig(p);
  const config = loadConfig(p);

  const host = options.host || config.server?.host || process.env.AKS_SERVER_HOST || DEFAULT_HOST;
  if (!isLoopbackHost(host) && options.allowNetwork !== true) {
    if (process.stderr) {
      process.stderr.write(`Warning: aks serve binds to non-loopback host ${host}; the Bearer token still guards all endpoints, but SQLite files are never served over the network\n`);
    }
  }

  let token = options.token || process.env.AKS_SERVER_TOKEN || process.env.AKS_TOKEN || process.env.AKS_API_TOKEN ||
    config.server?.token || config.apiToken || config.token;
  if (!token) {
    token = crypto.randomUUID();
    try {
      updateConfig(p, (current) => {
        const next = { ...(current || {}) };
        next.server = { ...(next.server || {}), token };
        return next;
      });
    } catch {
      // best effort
    }
  }

  const port = Number(options.port ?? config.server?.port ?? process.env.AKS_SERVER_PORT ?? DEFAULT_PORT);

  let memoryDbPath = p.memoryDb;
  // local DB by default; no network SQLite

  const server = http.createServer(async (req, res) => {
    const url = parseUrl(req);
    const pathname = normalizePath(url.pathname);

    // CORS preflight
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
        'access-control-allow-headers': 'content-type,authorization,x-aks-token,x-api-key,x-auth-token',
      });
      res.end();
      return;
    }

    // health endpoints may be public? Requirement: API only with token, no 401 without. We'll require token for all except /health maybe.
    // To satisfy "без токена 401", require token everywhere including health.
    const supplied = tokenFrom(req, url);
    if (supplied !== token) {
      sendError(res, 401, 'Unauthorized: missing or invalid token');
      return;
    }

    let body = {};
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        body = await readBody(req);
      } catch (e) {
        sendError(res, 413, e.message);
        return;
      }
    }
    const params = paramsFrom(req, url, body);
    const cwd = params.cwd || process.cwd();

    try {
      // health
      if (['/health', '/healthz', '/status', '/api/health', '/api/healthz', '/api/status'].includes(pathname)) {
        sendJson(res, 200, { ok: true, status: 'ok', version: '1.3.0', service: 'aks', time: Date.now() });
        return;
      }

      // doctor
      if (pathname === '/doctor' || pathname === '/api/doctor') {
        const result = doctor(p, { project: params.project === 'true' || params.projectCheck === true, cwd });
        sendJson(res, 200, result);
        return;
      }

      // recall
      if (['/recall', '/api/recall', '/memory/recall', '/api/memory/recall'].includes(pathname)) {
        const db = openMemory({ readOnly: true, p });
        try {
          const result = handleRecall(db, params, cwd);
          sendJson(res, 200, result);
        } finally {
          db.close();
        }
        return;
      }

      // remember
      if (['/remember', '/api/remember', '/memory/remember', '/api/memory/remember'].includes(pathname)) {
        const db = openMemory({ p });
        try {
          const result = handleRemember(db, params, cwd);
          sendJson(res, 200, result);
        } finally {
          db.close();
        }
        return;
      }

      // search
      if (['/search', '/api/search', '/history/search', '/api/history/search', '/search/history'].includes(pathname)) {
        const hdb = openHistory({ readOnly: true, p });
        try {
          const result = handleSearch(hdb, params, cwd);
          sendJson(res, 200, result);
        } finally {
          hdb.close();
        }
        return;
      }

      // tasks list
      if (pathname === '/tasks' || pathname === '/api/tasks' || pathname === '/tasks/list' || pathname === '/api/tasks/list') {
        if (req.method === 'GET' || req.method === 'POST') {
          const db = openMemory({ readOnly: true, p });
          try {
            const result = handleTasksList(db, params, cwd);
            sendJson(res, 200, result);
          } finally {
            db.close();
          }
          return;
        }
      }

      // task get: /tasks/:id
      let taskId = null;
      const taskMatch = pathname.match(/^\/(?:api\/)?tasks\/(.+)$/);
      if (taskMatch) {
        taskId = decodeURIComponent(taskMatch[1]);
        if (taskId !== 'list') {
          const db = openMemory({ readOnly: true, p });
          try {
            const result = handleTaskGet(db, params, cwd, taskId);
            sendJson(res, 200, result);
          } finally {
            db.close();
          }
          return;
        }
      }

      // fallback 404
      sendError(res, 404, `Not found: ${pathname}`);
    } catch (error) {
      sendError(res, 400, error?.message || String(error));
    }
  });

  return new Promise((resolve, reject) => {
    server.listen(port, host, () => {
      const actualPort = server.address().port;
      const info = { host, port: actualPort, token, url: `http://${host}:${actualPort}` };
      if (process.stderr) {
        // Токен никогда не пишется в логи: он доступен в config.json (server.token)
        // и через переменную окружения AKS_SERVER_TOKEN.
        process.stderr.write(`AKS serve listening on ${info.url}\n`);
      }
      resolve({ server, ...info, close: () => new Promise((r) => server.close(() => r())) });
    });
    server.on('error', reject);
  });
}

