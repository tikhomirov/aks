PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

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
  model TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  tokens_input INTEGER DEFAULT 0,
  tokens_output INTEGER DEFAULT 0,
  summary TEXT,
  source_path TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS sessions_agent_idx ON sessions(agent, started_at);
CREATE INDEX IF NOT EXISTS sessions_project_idx ON sessions(project_id, started_at);

CREATE TABLE IF NOT EXISTS turns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  project_id TEXT,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  ts INTEGER NOT NULL,
  source_path TEXT,
  hash TEXT NOT NULL UNIQUE,
  FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS turns_session_idx ON turns(session_id, ts);
CREATE INDEX IF NOT EXISTS turns_project_idx ON turns(project_id, ts);
CREATE INDEX IF NOT EXISTS turns_agent_idx ON turns(agent, ts);

CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(
  text,
  content = 'turns',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS turns_ai AFTER INSERT ON turns BEGIN
  INSERT INTO history_fts(rowid, text) VALUES (new.id, new.text);
END;

CREATE TRIGGER IF NOT EXISTS turns_ad AFTER DELETE ON turns BEGIN
  INSERT INTO history_fts(history_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;

CREATE TRIGGER IF NOT EXISTS turns_au AFTER UPDATE ON turns BEGIN
  INSERT INTO history_fts(history_fts, rowid, text) VALUES ('delete', old.id, old.text);
  INSERT INTO history_fts(rowid, text) VALUES (new.id, new.text);
END;
