PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- Separate capture database (AKS-62): holds AKS-collected history for agents
-- that do not write their own session logs. Agents with own logs are never
-- copied here; if no such agent exists the database is not created at all.

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  agent TEXT NOT NULL,
  project_id TEXT,
  external_id TEXT,
  cwd TEXT,
  title TEXT,
  source_path TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS capture_sessions_agent_idx ON sessions(agent, created_at);

CREATE TABLE IF NOT EXISTS turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  ts INTEGER NOT NULL,
  source_path TEXT,
  hash TEXT NOT NULL UNIQUE,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS capture_turns_session_idx ON turns(session_id, ts);
CREATE INDEX IF NOT EXISTS capture_turns_agent_idx ON turns(agent, ts);
