PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);

CREATE TABLE IF NOT EXISTS integration_projects (
  server_id TEXT NOT NULL,
  external_project_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  PRIMARY KEY (server_id, external_project_id)
);

CREATE TABLE IF NOT EXISTS integration_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT,
  external_project_id TEXT,
  action TEXT NOT NULL,
  from_project_id TEXT,
  source_project_id TEXT,
  to_project_id TEXT,
  actor TEXT,
  details TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_operations (
  id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  path TEXT UNIQUE,
  name TEXT NOT NULL,
  remote TEXT,
  domains TEXT NOT NULL DEFAULT '[]',
  private INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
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
);

CREATE INDEX IF NOT EXISTS tasks_project_idx ON tasks(project_id, number);
CREATE INDEX IF NOT EXISTS tasks_status_idx ON tasks(status, updated_at);

CREATE TABLE IF NOT EXISTS project_sequences (
  project_id TEXT PRIMARY KEY,
  next_number INTEGER NOT NULL CHECK (next_number >= 1),
  last_issued INTEGER,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS task_tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'unit' CHECK (type IN ('unit', 'integration', 'e2e', 'contract')),
  status TEXT NOT NULL CHECK (status IN ('failing', 'passing')),
  ever_failed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (task_id, name),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_tests_task_idx ON task_tests(task_id, name);

CREATE TABLE IF NOT EXISTS task_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed')),
  command TEXT,
  output TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (task_id, name),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_checks_task_idx ON task_checks(task_id, name);

CREATE TABLE IF NOT EXISTS test_repairs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS test_repairs_task_idx ON test_repairs(task_id, attempt);

CREATE TABLE IF NOT EXISTS task_verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  role TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pass', 'fail')),
  note TEXT,
  actor TEXT,
  artifact_id TEXT,
  epoch INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_verifications_task_idx ON task_verifications(task_id, id);

CREATE TABLE IF NOT EXISTS task_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 0,
  attempt INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('test', 'check')),
  type TEXT NOT NULL DEFAULT 'unit',
  expected TEXT NOT NULL CHECK (expected IN ('pass', 'fail')),
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'error')),
  exit_code INTEGER,
  signal TEXT,
  reason TEXT,
  reason_ok INTEGER NOT NULL DEFAULT 0,
  env_ok INTEGER NOT NULL DEFAULT 0,
  command TEXT NOT NULL,
  cwd TEXT,
  environment TEXT,
  artifact_id TEXT NOT NULL,
  artifact TEXT,
  output_path TEXT,
  output_digest TEXT,
  output_excerpt TEXT,
  executor TEXT NOT NULL,
  duration_ms INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_runs_task_idx ON task_runs(task_id, id);
CREATE INDEX IF NOT EXISTS task_runs_artifact_idx ON task_runs(task_id, artifact_id, kind);

CREATE TABLE IF NOT EXISTS task_operations (
  id TEXT PRIMARY KEY,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  score INTEGER,
  note TEXT,
  origin TEXT NOT NULL DEFAULT 'local',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_events_task_idx ON task_events(task_id, created_at);

-- Task comments and artifacts (T-16, see docs/task-comments.md).
CREATE TABLE IF NOT EXISTS task_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  author TEXT,
  body TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'local',
  external_id TEXT,
  source_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (task_id, source, external_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_comments_task_idx ON task_comments(task_id, id);

CREATE TABLE IF NOT EXISTS task_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT,
  path TEXT,
  url TEXT,
  sha256 TEXT,
  size INTEGER CHECK (size IS NULL OR size >= 0),
  source TEXT NOT NULL DEFAULT 'local',
  external_id TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (path IS NOT NULL OR url IS NOT NULL),
  UNIQUE (task_id, source, external_id),
  FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS task_artifacts_task_idx ON task_artifacts(task_id, id);

CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'domain', 'project', 'task', 'agent')),
  project_id TEXT,
  domain TEXT,
  type TEXT NOT NULL CHECK (type IN ('preference', 'decision', 'fact', 'feedback', 'lesson', 'negative', 'rule', 'reference', 'state')),
  key TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('proposed', 'active', 'disputed', 'stale', 'superseded', 'archived')),
  confidence REAL NOT NULL DEFAULT 0.8,
  evidence_count INTEGER NOT NULL DEFAULT 1,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  source_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  verified_at INTEGER,
  expires_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  supersedes_id INTEGER,
  hash TEXT NOT NULL,
  metadata TEXT,
  channel TEXT NOT NULL DEFAULT 'shared',
  pinned INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
  FOREIGN KEY (supersedes_id) REFERENCES memories(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS memories_scope_idx ON memories(scope, project_id, status);
CREATE INDEX IF NOT EXISTS memories_key_idx ON memories(scope, project_id, domain, key);
CREATE INDEX IF NOT EXISTS memories_status_idx ON memories(status, updated_at);
CREATE INDEX IF NOT EXISTS memories_domain_idx ON memories(domain, status);

CREATE TABLE IF NOT EXISTS memory_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  key TEXT NOT NULL,
  left_id INTEGER NOT NULL,
  right_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'same_key',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution TEXT,
  resolved_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  FOREIGN KEY (left_id) REFERENCES memories(id) ON DELETE CASCADE,
  FOREIGN KEY (right_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS memory_conflicts_status_idx ON memory_conflicts(status, created_at);
CREATE INDEX IF NOT EXISTS memory_conflicts_right_idx ON memory_conflicts(right_id, status);

CREATE TABLE IF NOT EXISTS memory_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'released', 'expired')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS memory_claims_memory_idx ON memory_claims(memory_id, status);
CREATE INDEX IF NOT EXISTS memory_claims_expires_idx ON memory_claims(status, expires_at);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT,
  role TEXT NOT NULL CHECK (role IN ('human', 'strategist', 'planner', 'orchestrator', 'test-writer', 'implementer', 'verifier', 'worker')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_permissions (
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL DEFAULT '',
  namespace TEXT NOT NULL,
  can_read INTEGER NOT NULL DEFAULT 0,
  can_write INTEGER NOT NULL DEFAULT 0,
  can_admin INTEGER NOT NULL DEFAULT 0,
  can_create INTEGER NOT NULL DEFAULT -1,
  can_draft INTEGER NOT NULL DEFAULT -1,
  can_promote INTEGER NOT NULL DEFAULT -1,
  can_replace INTEGER NOT NULL DEFAULT -1,
  can_forget INTEGER NOT NULL DEFAULT -1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id, project_id, namespace)
);

CREATE TABLE IF NOT EXISTS decisions (
  memory_id INTEGER PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
  project_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('candidate', 'open', 'resolved', 'superseded')),
  blocking INTEGER NOT NULL DEFAULT 0,
  context TEXT,
  chosen_option INTEGER,
  rationale TEXT,
  resolved_by TEXT,
  resolved_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS decisions_project_idx ON decisions(project_id, status);

CREATE TABLE IF NOT EXISTS decision_options (
  decision_memory_id INTEGER NOT NULL REFERENCES decisions(memory_id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  label TEXT NOT NULL,
  description TEXT,
  tradeoffs TEXT,
  chosen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (decision_memory_id, idx)
);

CREATE TABLE IF NOT EXISTS drift_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT,
  memory_id INTEGER,
  task_id TEXT,
  kind TEXT NOT NULL DEFAULT 'rule_code',
  observation TEXT NOT NULL,
  evidence TEXT,
  proposed_rule TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting_human', 'accepted', 'rejected')),
  resolution TEXT,
  rule_memory_id INTEGER,
  reported_by TEXT,
  resolved_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS drift_reports_status_idx ON drift_reports(status, project_id);

CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  vision TEXT,
  value_proposition TEXT,
  differentiation TEXT,
  goals TEXT NOT NULL DEFAULT '[]',
  metrics TEXT NOT NULL DEFAULT '[]',
  guardrails TEXT NOT NULL DEFAULT '[]',
  horizon TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'paused', 'achieved', 'abandoned', 'superseded')),
  owner TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS strategies_project_idx ON strategies(project_id, status);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_id INTEGER REFERENCES strategies(id) ON DELETE SET NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  scope TEXT,
  assumptions TEXT,
  risks TEXT,
  rollback_plan TEXT,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('draft', 'ready', 'in_progress', 'blocked', 'done', 'cancelled')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS plans_project_idx ON plans(project_id, status);

CREATE TABLE IF NOT EXISTS cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('strategy', 'planning', 'implementation')),
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_cycle_id INTEGER REFERENCES cycles(id) ON DELETE SET NULL,
  strategy_id INTEGER REFERENCES strategies(id) ON DELETE SET NULL,
  plan_id INTEGER REFERENCES plans(id) ON DELETE SET NULL,
  task_id TEXT,
  iteration INTEGER NOT NULL DEFAULT 1,
  hypothesis TEXT NOT NULL,
  baseline TEXT NOT NULL DEFAULT '{}',
  evaluation TEXT,
  metrics_delta TEXT NOT NULL DEFAULT '{}',
  guardrails TEXT NOT NULL DEFAULT '[]',
  improvement REAL NOT NULL DEFAULT 0,
  guardrail_violation INTEGER NOT NULL DEFAULT 0,
  verdict TEXT CHECK (verdict IS NULL OR verdict IN ('keep', 'iterate', 'revert', 'stop')),
  stop_reason TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);

CREATE INDEX IF NOT EXISTS cycles_scope_idx ON cycles(project_id, kind, plan_id, strategy_id, task_id, id);
CREATE INDEX IF NOT EXISTS cycles_project_task_idx ON cycles(project_id, task_id);
CREATE TABLE IF NOT EXISTS cycle_budgets (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  max_cycles INTEGER NOT NULL CHECK (max_cycles BETWEEN 1 AND 1000),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, task_id)
);


CREATE TABLE IF NOT EXISTS memory_embeddings (
  memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  dim INTEGER NOT NULL,
  vector TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (memory_id, model)
);

CREATE INDEX IF NOT EXISTS memory_embeddings_model_idx ON memory_embeddings(model);

CREATE TABLE IF NOT EXISTS memory_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence REAL NOT NULL,
  source TEXT,
  source_ref TEXT,
  changed_at INTEGER NOT NULL,
  changed_by TEXT,
  note TEXT,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS memory_versions_memory_idx ON memory_versions(memory_id, revision);

CREATE TABLE IF NOT EXISTS memory_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  memory_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  actor TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS memory_links (
  from_id INTEGER NOT NULL,
  to_id INTEGER NOT NULL,
  relation TEXT NOT NULL DEFAULT 'related',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (from_id, to_id, relation),
  FOREIGN KEY (from_id) REFERENCES memories(id) ON DELETE CASCADE,
  FOREIGN KEY (to_id) REFERENCES memories(id) ON DELETE CASCADE
);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
  title,
  body,
  key,
  content = 'memories',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
  INSERT INTO memory_fts(rowid, title, body, key) VALUES (new.id, new.title, new.body, new.key);
END;

CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, title, body, key) VALUES ('delete', old.id, old.title, old.body, old.key);
END;

CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
  INSERT INTO memory_fts(memory_fts, rowid, title, body, key) VALUES ('delete', old.id, old.title, old.body, old.key);
  INSERT INTO memory_fts(rowid, title, body, key) VALUES (new.id, new.title, new.body, new.key);
END;

CREATE TABLE IF NOT EXISTS skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'deprecated', 'archived', 'inactive')),
  scope TEXT NOT NULL DEFAULT 'global',
  domains TEXT NOT NULL DEFAULT '[]',
  description TEXT,
  category TEXT,
  hash TEXT,
  version TEXT,
  source_url TEXT,
  usage_count INTEGER NOT NULL DEFAULT 0,
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_used INTEGER,
  last_reviewed INTEGER,
  locked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS skills_status_idx ON skills(status, origin);
CREATE INDEX IF NOT EXISTS skills_name_idx ON skills(name);

CREATE TABLE IF NOT EXISTS project_skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  category TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  origin TEXT NOT NULL DEFAULT 'agent' CHECK (origin IN ('agent', 'user')),
  path TEXT NOT NULL,
  hash TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (project_id, name)
);

CREATE INDEX IF NOT EXISTS project_skills_project_idx ON project_skills(project_id, status);
CREATE INDEX IF NOT EXISTS project_skills_name_idx ON project_skills(name);

CREATE TABLE IF NOT EXISTS skill_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skill_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  session_id TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  stats TEXT,
  error TEXT
);

-- Tracker integrations (Jira, Confluence, ...). See Reports/AKS-22.md §3.3.
CREATE TABLE IF NOT EXISTS tracker_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  auth_kind TEXT NOT NULL,
  secret_ref TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tracker_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_id TEXT NOT NULL REFERENCES tracker_accounts(id) ON DELETE CASCADE,
  external_project_id TEXT NOT NULL,
  external_project_key TEXT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  direction TEXT NOT NULL DEFAULT 'push' CHECK (direction IN ('push', 'pull', 'both', 'off')),
  config TEXT NOT NULL DEFAULT '{}',
  cursor TEXT,
  last_sync_at INTEGER,
  last_error TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tracker_id, external_project_id)
);

CREATE TABLE IF NOT EXISTS task_tracker_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tracker_project_id INTEGER NOT NULL REFERENCES tracker_projects(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  external_key TEXT NOT NULL,
  external_url TEXT,
  remote_version TEXT,
  sync_snapshot TEXT NOT NULL DEFAULT '{}',
  sync_state TEXT NOT NULL DEFAULT 'linked' CHECK (sync_state IN ('pending', 'linked', 'diverged', 'conflict', 'orphaned', 'disabled')),
  last_synced_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (task_id, tracker_project_id),
  UNIQUE (tracker_project_id, external_id)
);

CREATE TABLE IF NOT EXISTS tracker_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_project_id INTEGER NOT NULL REFERENCES tracker_projects(id) ON DELETE CASCADE,
  task_id TEXT,
  link_id INTEGER,
  operation TEXT NOT NULL,
  dedupe_key TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'failed', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  locked_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tracker_project_id, dedupe_key)
);

CREATE INDEX IF NOT EXISTS tracker_outbox_ready_idx ON tracker_outbox(status, available_at, id);

CREATE TABLE IF NOT EXISTS tracker_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL REFERENCES task_tracker_links(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'diverged',
  base_value TEXT,
  local_value TEXT,
  remote_value TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution TEXT,
  resolved_by TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS doc_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_project_id INTEGER NOT NULL REFERENCES tracker_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_id TEXT,
  source_path TEXT,
  external_id TEXT NOT NULL,
  external_version INTEGER,
  external_url TEXT,
  content_hash TEXT,
  remote_hash TEXT,
  direction TEXT NOT NULL DEFAULT 'push',
  last_synced_at INTEGER,
  UNIQUE (tracker_project_id, external_id)
);

CREATE TABLE IF NOT EXISTS tracker_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_project_id INTEGER,
  task_id TEXT,
  action TEXT NOT NULL,
  details TEXT,
  actor TEXT,
  created_at INTEGER NOT NULL
);
