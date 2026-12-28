import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ensureDirs, paths } from './paths.mjs';
import { now, readJson, writeJson } from './util.mjs';

const memorySchema = new URL('./schema.sql', import.meta.url);
const historySchema = new URL('./history-schema.sql', import.meta.url);
const captureSchema = new URL('./capture-schema.sql', import.meta.url);

export const DEFAULT_CONFIG = {
  version: 1,
  language: 'ru',
  projectsRoot: '~/Projects',
  retentionDays: 180,
  recall: { limit: 5, maxTokens: 600 },
  history: { limit: 5, maxTokens: 800 },
  reflect: { provider: 'none', cmd: '' },
  summaries: { enabled: false, maxTokens: 200, provider: 'none', cmd: '' },
  semantic: { enabled: false, provider: 'command', cmd: '', model: '', dimensions: 0, minScore: 0.25 },
  activeSkills: [],
  privatePatterns: [],
  claudeMem: { path: '~/.claude-mem/claude-mem.db', imported: false, disabled: false },
  agents: [],
  trackers: {},
  skillsRouter: { enabled: false },
};

function merge(base, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return base;
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      out[key] = merge(base[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function loadConfig(p = paths()) {
  const stored = readJson(p.configFile, {});
  return merge(DEFAULT_CONFIG, stored);
}

export function configuredPrivatePatterns(p = paths()) {
  const patterns = loadConfig(p).privatePatterns;
  return Array.isArray(patterns) ? patterns : [];
}

export function configuredSummaries(p = paths()) {
  const stored = readJson(p.configFile, {});
  const raw = stored && typeof stored === 'object' && !Array.isArray(stored)
    && stored.summaries && typeof stored.summaries === 'object' && !Array.isArray(stored.summaries)
    ? stored.summaries : {};
  const max = Number(raw.maxTokens);
  return {
    enabled: raw.enabled === true,
    maxTokens: Number.isFinite(max) && max > 0 ? Math.floor(max) : 200,
    provider: typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : 'none',
    cmd: typeof raw.cmd === 'string' ? raw.cmd.trim() : '',
  };
}

export function configuredRetentionDays(p = paths()) {
  const stored = readJson(p.configFile, {});
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  if (!Object.prototype.hasOwnProperty.call(stored, 'retentionDays')) return null;
  const value = Number(stored.retentionDays);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function readStoredConfig(p) {
  try {
    const value = JSON.parse(fs.readFileSync(p.configFile, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid AKS config');
    return value;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {};
  }
}

// A separate SQLite file coordinates CLI and host processes even while the
// memory database is in a transaction. Process exit releases the OS lock.
export function updateConfig(p, transform) {
  fs.mkdirSync(p.configDir, { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(p.configFile + '.lock.sqlite');
  try {
    lock.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE');
    const next = transform(readStoredConfig(p));
    if (next !== undefined) writeJson(p.configFile, next);
    return next;
  } finally {
    lock.close();
  }
}

export function ensureConfig(p = paths()) {
  ensureDirs(p);
  if (!fs.existsSync(p.configFile)) {
    updateConfig(p, () => fs.existsSync(p.configFile) ? undefined : DEFAULT_CONFIG);
  }
  return loadConfig(p);
}

const TASKS_COLUMNS_SQL = `
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  description TEXT NOT NULL,
  role TEXT,
  assignee TEXT,
  kind TEXT,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('planned', 'in_progress', 'blocked', 'done', 'not_done', 'cancelled')),
  score INTEGER CHECK (score IS NULL OR (score >= 0 AND score <= 10)),
  quality_level INTEGER,
  score_breakdown TEXT,
  report_path TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  tdd_required INTEGER,
  dor TEXT NOT NULL DEFAULT '{}',
  repair_attempts INTEGER NOT NULL DEFAULT 0,
  coverage_percent REAL,
  mutation_score REAL,
  revision INTEGER NOT NULL DEFAULT 1,
  evidence_epoch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  closed_at INTEGER,
  UNIQUE (project_id, number),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
`;

function migrateTasksStatus(db) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get();
  if (!row || String(row.sql).includes("'planned'")) return;
  const names = new Set(db.prepare('PRAGMA table_info(tasks)').all().map((column) => column.name));
  const select = (name, fallback) => (names.has(name) ? name : fallback);
  const columns = [
    'id', 'project_id', 'number', 'description', 'role', 'assignee', 'kind', 'status', 'score', 'quality_level', 'score_breakdown',
    'report_path', 'tags', 'tdd_required', 'dor', 'repair_attempts', 'coverage_percent', 'mutation_score', 'revision',
    'evidence_epoch', 'created_at', 'updated_at', 'closed_at',
  ];
  const expressions = {
    role: select('role', 'NULL'),
    assignee: select('assignee', 'NULL'),
    kind: select('kind', 'NULL'),
    tags: select('tags', "'[]'"),
    tdd_required: select('tdd_required', 'NULL'),
    dor: select('dor', "'{}'"),
    repair_attempts: select('repair_attempts', '0'),
    coverage_percent: select('coverage_percent', 'NULL'),
    mutation_score: select('mutation_score', 'NULL'),
    revision: select('revision', '1'),
    evidence_epoch: select('evidence_epoch', '0'),
  };
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(`CREATE TABLE tasks_migrated (${TASKS_COLUMNS_SQL})`);
      db.exec(`INSERT INTO tasks_migrated (${columns.join(', ')})
        SELECT ${columns.map((name) => expressions[name] ?? name).join(', ')} FROM tasks`);
      db.exec('DROP TABLE tasks');
      db.exec('ALTER TABLE tasks_migrated RENAME TO tasks');
      db.exec('CREATE INDEX IF NOT EXISTS tasks_project_idx ON tasks(project_id, number)');
      db.exec('CREATE INDEX IF NOT EXISTS tasks_status_idx ON tasks(status, updated_at)');
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw error;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

function migrate(db) {
  migrateTasksStatus(db);
  const oldAgents = db.prepare("SELECT sql FROM sqlite_master WHERE name='agents'").get()?.sql;
  if (oldAgents?.includes('CHECK (role IN')) {
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      transaction(db, () => {
        db.exec(`CREATE TABLE agents_upgrade (
          id TEXT PRIMARY KEY, name TEXT, role TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        INSERT INTO agents_upgrade SELECT id,name,role,status,created_at,updated_at FROM agents;
        DROP TABLE agents;
        ALTER TABLE agents_upgrade RENAME TO agents;`);
      });
    } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
  const columns = [
    ['projects', 'code', 'TEXT'],
    ['projects', 'archived_at', 'INTEGER'],
    ['memories', 'success_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['memories', 'failure_count', 'INTEGER NOT NULL DEFAULT 0'],
    ['memories', 'task_id', 'TEXT'],
    ['memories', 'agent_id', 'TEXT'],
    ['memories', 'channel', "TEXT NOT NULL DEFAULT 'shared'"],
    ['memories', 'pinned', 'INTEGER NOT NULL DEFAULT 0'],
    ['tasks', 'role', 'TEXT'],
    ['tasks', 'assignee', 'TEXT'],
    ['tasks', 'kind', 'TEXT'],
    ['tasks', 'tags', "TEXT NOT NULL DEFAULT '[]'"],
    ['tasks', 'tdd_required', 'INTEGER'],
    ['tasks', 'dor', "TEXT NOT NULL DEFAULT '{}'"],
    ['tasks', 'repair_attempts', 'INTEGER NOT NULL DEFAULT 0'],
    ['tasks', 'coverage_percent', 'REAL'],
    ['tasks', 'mutation_score', 'REAL'],
    ['tasks', 'revision', 'INTEGER NOT NULL DEFAULT 1'],
    ['tasks', 'evidence_epoch', 'INTEGER NOT NULL DEFAULT 0'],
    ['task_verifications', 'artifact_id', 'TEXT'],
    ['task_verifications', 'epoch', 'INTEGER NOT NULL DEFAULT 0'],
    ['agent_permissions', 'can_create', 'INTEGER NOT NULL DEFAULT -1'],
    ['agent_permissions', 'can_draft', 'INTEGER NOT NULL DEFAULT -1'],
    ['agent_permissions', 'can_promote', 'INTEGER NOT NULL DEFAULT -1'],
    ['agent_permissions', 'can_replace', 'INTEGER NOT NULL DEFAULT -1'],
    ['agent_permissions', 'can_forget', 'INTEGER NOT NULL DEFAULT -1'],
    ['task_tests', 'type', "TEXT NOT NULL DEFAULT 'unit'"],
    ['task_events', 'origin', "TEXT NOT NULL DEFAULT 'local'"],
    ['tracker_conflicts', 'type', "TEXT NOT NULL DEFAULT 'diverged'"],
    ['tracker_conflicts', 'note', 'TEXT'],
    ['skills', 'category', 'TEXT'],
    ['project_skills', 'category', 'TEXT'],
  ];
  for (const [table, column, definition] of columns) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all();
    if (info.length === 0) continue;
    if (!info.some((row) => row.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
  // Create unique index after ALTER: an old database may not have the code column.
  const projects = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'projects'").get();
  if (projects) db.exec('CREATE UNIQUE INDEX IF NOT EXISTS projects_code_idx ON projects(code) WHERE code IS NOT NULL');
}

function open(file, schema, { readOnly = false } = {}) {
  const db = new DatabaseSync(file, { readOnly });
  if (readOnly) {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;');
    return db;
  }
  if (process.platform !== 'win32') {
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(schema, 'utf8'));
  migrate(db);
  return db;
}

export function openMemory({ readOnly = false, p = paths() } = {}) {
  if (!readOnly) ensureDirs(p);
  return open(p.memoryDb, memorySchema, { readOnly });
}

export function openHistory({ readOnly = false, p = paths() } = {}) {
  if (!readOnly) ensureDirs(p);
  return open(p.historyDb, historySchema, { readOnly });
}

// Separate database for captured history of agents without own logs (AKS-62).
// Kept apart from history.db on purpose: agents that write their own logs are
// never duplicated here.
export function openCapture({ readOnly = false, p = paths() } = {}) {
  if (readOnly && !fs.existsSync(p.captureDb)) throw new Error(`Capture database does not exist: ${p.captureDb}`);
  if (!readOnly) ensureDirs(p);
  const db = new DatabaseSync(p.captureDb, { readOnly });
  if (readOnly) {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;');
    return db;
  }
  if (process.platform !== 'win32') {
    try { fs.chmodSync(p.captureDb, 0o600); } catch { /* best effort */ }
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(captureSchema, 'utf8'));
  return db;
}

export function metaGet(db, key, fallback = null) {
  const row = db.prepare('SELECT v FROM meta WHERE k = ?').get(key);
  return row ? row.v : fallback;
}

export function metaSet(db, key, value) {
  db.prepare('INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, String(value));
}

const transactionDepth = new WeakMap();

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function beginImmediate(db, attempts = 4) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      db.exec('BEGIN IMMEDIATE');
      return;
    } catch (error) {
      if (attempt >= attempts - 1 || !/busy|locked/i.test(String(error.message))) throw error;
      sleepSync(150 * (attempt + 1));
    }
  }
}

export function transaction(db, fn) {
  const depth = transactionDepth.get(db) ?? 0;
  if (depth > 0) {
    const savepoint = `aks_sp_${depth}`;
    db.exec(`SAVEPOINT ${savepoint}`);
    transactionDepth.set(db, depth + 1);
    try {
      const result = fn();
      db.exec(`RELEASE ${savepoint}`);
      return result;
    } catch (error) {
      try {
        db.exec(`ROLLBACK TO ${savepoint}`);
        db.exec(`RELEASE ${savepoint}`);
      } catch { /* ignore */ }
      throw error;
    } finally {
      transactionDepth.set(db, depth);
    }
  }
  beginImmediate(db);
  transactionDepth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  } finally {
    transactionDepth.set(db, 0);
  }
}

export function dbSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

export function recordJob(db, kind, status, stats = null, error = null) {
  const started = now();
  const result = db.prepare('INSERT INTO jobs(kind, status, started_at, finished_at, stats, error) VALUES(?,?,?,?,?,?)').run(
    kind,
    status,
    started,
    status === 'running' ? null : now(),
    stats ? JSON.stringify(stats) : null,
    error ? String(error) : null,
  );
  return Number(result.lastInsertRowid);
}

export function latestJobs(db, limit = 10) {
  return db.prepare('SELECT * FROM jobs ORDER BY id DESC LIMIT ?').all(limit);
}
