# Integration API v1

The public package entry `@tikhomirov/aks` exports `createKnowledgeStore`
and `API_VERSION`. It shares memory, task and skill logic with the CLI and MCP
server.

```js
import { createKnowledgeStore } from '@tikhomirov/aks';

const store = createKnowledgeStore({ home: '/absolute/aks-home' });
try {
  const project = store.bindProject({
    serverId: 'bb-server-id',
    externalProjectId: 'bb-project-id',
    name: 'Example',
    path: '/work/example', // canonical binding by normalized path (or unique remote)
    // aksProjectId: 'existing-id', // explicitly adopt an existing project
  });
  const context = {
    projectId: project.id,
    taskId: 'external-task-id',
    agentId: 'stable-agent-id',
    source: 'bb:server-id',
    sourceRef: 'thread-id',
  };
  store.remember(context, {
    text: 'Use the shared test command.',
    key: 'tests.command',
    operationId: 'unique-write-request',
  });
  const result = store.recall(context, { query: 'test', brief: true });
  console.log(result.text);
} finally {
  store.close();
}
```

## Two independent binding layers

AKS deliberately keeps **BB bindings** and **tracker bindings** separate. They
answer different questions, use different tables and must not be conflated in
code, diagnostics or docs.

| | BB binding (`integration_projects`) | Tracker binding (`tracker_*`) |
|---|---|---|
| Question | Which AKS project is this BB server/project/checkout? | Which AKS project/task maps to which external Jira project/issue? |
| Side | BB plugin ↔ AKS | AKS ↔ Jira (or another tracker) |
| Owner / entry | `bindProject`, `rebindProject`, `resolveProject`, `resolveProjectContext` in this API; `aks project init/rebind/status` | `aks tracker add`, `aks tracker bind`, `aks tracker status/doctor`; core `src/aks/integrations/*` |
| Tables | `integration_projects` | `tracker_accounts`, `tracker_projects`, `task_tracker_links`, `tracker_outbox`, `tracker_conflicts`, `doc_links`, `tracker_events` |
| Identity | BB `serverId` + `externalProjectId` → AKS `projects.id` | AKS `project_id` → `tracker_projects` (external project key/id); AKS task ID (`ABC-N`) → `task_tracker_links` (`external_id`, `external_key` like `PROJ-123`, URL) |
| Secrets | none | only `tracker_accounts.secret_ref` (env/file name), never the token |
| Diagnostics | `aks project status` / `projectStatus(context)` | `aks tracker status/doctor`, `trackerLog`; task `show` includes `tracker_links`/`Tracker:` |
| Failure mode | wrong checkout/project identity; rebind/merge moves project-scoped data | wrong account/secret/permissions/project key; outbox `failed`/`dead`/conflict |

Important consequences:

- `tracker_projects` is **not** stored in `integration_projects`; `aks project
  status` never lists Jira accounts as BB bindings and `aks tracker status` never
  lists BB server bindings.
- AKS task IDs (`ABC-N`) and Jira keys (`PROJ-123`) live in separate namespaces.
  A code/key match (for example AKS project `AKS` and Jira project `AKS`) is
  only a warning in `aks tracker bind`; mapping is always through
  `task_tracker_links`, never by ID equality.
- `bindProject`/`rebindProject` manage project identity and moves of
  project-scoped data (memories, tasks, project skills, tracker bindings via
  merge/rebind); they do not create tracker links or make network calls.
- Tracker binding is created explicitly by `aks tracker add` + `bind` (or the
  core functions in `src/aks/integrations/tracker.mjs`). It is not inferred from
  a BB project or from matching project codes.

## Tracker API layer (core modules)

The tracker MVP is implemented in the core so it works offline-first, outside
BB and without an MCP/UI dependency. All modules live under
`src/aks/integrations/`:

| Module | Responsibility |
|---|---|
| `config.mjs` | `.ai/integrations.yml` validation (`version: 1`, providers `jira|confluence`, directions, required fields), `baseUrl` policy (HTTPS; loopback HTTP allowed only for local tests; no credentials/query/fragment), auth kind/secret-ref validation, `secrets.env` parsing, `resolveSecret` (env first, then `~/.config/aks/secrets.env`, mode `0600`). |
| `adapter.mjs` | `TrackerAdapter` / `DocAdapter` contracts and `KNOWN_PROVIDERS`, `CAPABILITIES`. Adapters contain no HTTP policy: they call the injected client. |
| `http.mjs` | Single fetch layer: 20 s timeout via `AbortSignal.timeout`, bounded budget, status retry policy (`408/425/429/500/502/503/504` + network/timeouts; `400/401/403/404` not retried), `Retry-After` (seconds and HTTP-date), exponential backoff with jitter, response-header sanitizing and `redact`. |
| `providers/jira.mjs` | Jira Server/DC REST v2 adapter: `verify`, `resolveProject`, `getProjectStatuses`, `getTransitions`, `createIssue`, `updateIssue`, `transitionIssue`, `addComment`, `getIssue`, `searchIssues`. Errors 400/401/403/404 become readable messages via `mapping.normalizeJiraError`; tokens are scrubbed. |
| `mapping.mjs` | Pure status/label/field mapping: default push/pull tables, resolutions, explicit transition IDs, `buildLabels`, `buildIssuePayload`, `normalizeJiraError`. |
| `registry.mjs` | Provider → adapter factory (`createTrackerAdapter`), auth headers (`Bearer` / `Basic`), `verifyTrackerAccount` (secret resolution + scrub). |
| `outbox.mjs` | `enqueueTrackerEvent(db, task, action, meta)` called by `tasks.recordEvent` **inside the same task transaction**. Maps task events to `create_issue`, `transition`, `update_fields`, `comment`; dedupes with `UNIQUE(tracker_project_id, dedupe_key)`; never touches the network and never imports `tasks.mjs`. |
| `sync.mjs` | Durable worker: `claimOps` in `BEGIN IMMEDIATE`, `processOp` (HTTP outside the transaction), `syncProject` with limit/budget/offline/dry-run/wait. Idempotent `create_issue` via label search before retry; backoff/`Retry-After`, `dead` after 8 attempts, stale `running` requeue (>10 min), non-retryable `failed`, link/event writes on success. Does not import `tasks.mjs`. |
| `tracker.mjs` | Account/binding storage (`addTrackerAccount`, `bindTrackerProject`, `removeTrackerAccount`), `public*` redacted views, `trackerStatus`, `trackerLog`, `retryTrackerOutbox`, `trackerDoctor`. |

### Flow and invariants

1. `aks task start` / status change / `aks task done --score --report` / test or
   check events call `tasks.recordEvent`; that atomically inserts `tracker_outbox`
   rows for active `push`/`both` bindings (or nothing when unbound/offline).
   `done` enqueues a `transition` plus a `comment` containing score and
   `Reports/<ID>.md`; the worker adds `Score:`/`Report:` lines when absent.
2. `aks tracker sync` (or the 15-minute `aks-tracker-sync` timer) claims ready
   `pending` rows in `BEGIN IMMEDIATE`, commits, then performs HTTP through the
   adapter/HTTP layer **outside** the DB transaction. No network runs while a
   DB lock is held.
3. `create_issue` idempotency: before any retry (`attempts > 0` or stale
   `running` requeue) the worker searches `project = "<KEY>" AND labels =
   "aks-<CODE>-<N>"`; exactly one match is linked, none leads to create, more
   than one becomes `failed` with a conflict message (never auto-deletes).
4. `400/401/403/404`, invalid config/unsupported op, or a missing link for
   `transition`/`update_fields`/`comment` fail immediately (`failed`/`dead`)
   with a redacted `last_error`; retryable failures stay `pending` with
   `available_at` from `Retry-After` or jittered exponential backoff (cap 15
   minutes), becoming `dead` after 8 attempts.
5. Observability never exposes secrets: `trackerStatus`, `trackerLog`,
   `retryTrackerOutbox`, `trackerDoctor`, task `tracker_links` and CLI outputs
   apply redaction/truncation and never select `tracker_outbox.payload` or
   secret values. `trackerDoctor` checks account/secret, `verify()` (myself),
   `resolveProject()` (project access), and statuses/transitions when the
   adapter exposes `getProjectStatuses`/`getTransitions`; exit code is non-zero
   on any error.
6. Offline: `--offline` / `AKS_OFFLINE=1` keep task creation local (outbox
   `pending`, zero HTTP, secret not resolved); a later `sync` delivers once.
   `--dry-run` changes nothing.

### Current public surface (MVP boundary)

- The tracker layer is available through the **CLI** (`aks tracker ...`) and
  the core modules above; the timer invokes the CLI. `src/aks/api.mjs` (API v1)
  currently exposes project bindings, memory, tasks, strategies, skills and
  graph methods, **not** `tracker_*` methods; `src/aks/mcp.mjs` likewise has no
  tracker tools yet. `tracker_status`/`tracker_sync`/`tracker_link` MCP tools
  and the BB Integrations UI are phase 2 (T-14) and must call the core, not
  implement HTTP themselves.
- `.ai/integrations.yml` is a validated project contract; wiring its mapping
  into `tracker_projects.config` and pull/import/conflicts resolution
  (`tracker_conflicts`, `aks tracker conflicts/resolve/link`) are phase 2
  (T-12/T-13). Runtime mapping currently uses defaults unless
  `tracker_projects.config` is populated.
- `trackerDoctor` adds two optional adapter methods (`getProjectStatuses`,
  `getTransitions`); adapters that do not expose them simply skip those checks.
- Tests for this layer use injected `fetchImpl` or a loopback `node:http` fake
  Jira server (`tests/aks/tracker-e2e.test.mjs`) on `127.0.0.1` with ephemeral
  ports; no test calls real network. Secrets live only in temp environment
  variables and are asserted absent from stdout/stderr/JSON/DB errors.

## Contract

- `home` selects an isolated AKS home without mutating process environment.
  Omit it to use the existing AKS paths.
- `bindProject({ serverId, externalProjectId, aksProjectId, name, path, remote, code, domains })`
  is explicit and idempotent. Bindings are namespaced by BB server and project;
  another checkout is not another knowledge project. Without `aksProjectId`,
  an existing project is resolved by normalized real path, then by unique
  remote; only when nothing exists a new project is created (id by path when
  present, otherwise `bb_<hash>`). Existing `code` is never overwritten and
  empty `path`/`code` are filled. If a binding already points elsewhere, the
  call fails with a rebind hint instead of silently reassigning.
- `resolveProject` returns the bound project or null, without creating one.
  `resolveProjectContext({ serverId, externalProjectId, path, remote, aksProjectId })`
  also finds an existing project by path/remote without creating or binding.
- `rebindProject({ serverId, externalProjectId, aksProjectId, dryRun, mergeFrom })`
  explicitly moves a binding to the canonical project. It plans counts and
  task number/ID conflicts, moves project memories and tasks (`project_id`
  changes, task ID stays), records an audit event and keeps the old project
  record empty instead of deleting it.
- `projectStatus(context)` returns path, code, quality settings/missing
  sections, memory/task counts, integration bindings and duplicate detection
  by path/name. Integration bindings here are **BB bindings only**; tracker
  bindings are reported separately by `aks tracker status`/`trackerDoctor`.
- Trusted adapters derive `context` from the authenticated thread/project.
  Model arguments must never supply another project context.
- `remember` defaults to project scope, requires explicit task/agent identity
  for those scopes, and requires explicit `scope: 'global'` for global writes.
- `replace: true` requires `expectedRevision` in this API. A stale revision
  is rejected in the same transaction as the write.
- `operationId` deduplicates delivery, including across reopened connections.
  Reusing it for different input is an error. It is not a permanent memory key:
  use a new operation ID for an independent observation.
- `get(context, id)` applies the same visibility rules as recall, including
  filtering cross-context links. A foreign record returns null.
- `forget(context, { id, expectedRevision })` soft-deletes and increments
  the revision. Foreign records and stale revisions are rejected.
- `history(context, input)` searches only the bound project's external
  history. BB conversations remain owned and searched by BB.
- `tddStatus(context, { taskId })` returns `failing_test_exists`, `tests_pass`,
  `mutation_score`, `repair_attempts`, coverage, verifier/human review, score
  penalty, adjusted score and issues for a task in the bound project.
- Task lifecycle methods use `operationId` deduplication and optional
  `expectedRevision` guards: `taskStart`, `taskSetDor`, `taskUnblock`,
  `taskReopen`, `taskReport` (read-only `taskGet`, `taskList`, `retro`) and
  the TDD hooks `taskRecordTest`, `taskRepair`, `taskCoverage`,
  `taskMutation`, `taskVerify` (integration API accepts only
  `role: 'verifier'`; human approval cannot be recorded from agent context)
  and `taskDone`. Reusing an operation ID with different input is rejected;
  a stale revision is rejected before any change. `taskStart` returns the
  task or throws an error containing the task ID and missing DoR/TDD items.
- Tasks carry optional `role` (`orchestrator`, `test-writer`, `implementer`,
  `verifier`, `human`), `assignee` (agent/thread ID) and `kind` (`code`, `docs`,
  `non-code`). `taskStart` accepts them, `taskAssign({ taskId, role, assignee })`
  updates them, and `taskGet`/`taskList` return them. `taskVerify` rejects
  self-verification when `task.assignee === context.agentId` with
  `Verifier must be a different agent/thread than assignee`; without `agentId`
  (human CLI) it is not blocked. The actor is recorded in `task_verifications`.
- Project skills are a separate scope from global `skills`:
  `projectSkillsList(context, { all })` returns
  `{ global, project, effective, conflicts }`; `projectSkillGet(context, { name })`
  returns `{ scope, skill, content }`; `projectSkillDraft(context, { name, description, body })`
  writes `<project>/.agents/skills/<name>/SKILL.md` and a `project_skills` row
  (`draft`, `origin: agent`) without touching global skills;
  `projectSkillTransition(context, { name, action: 'promote'|'archive' })`
  transitions only project skills; `projectSkillsSync(context)` removes old
  managed symlinks to global active skills, registers real project directories
  and drops rows with missing files. A name conflicting with a global
  active/draft skill fails with `Skill name conflicts with global skill`.
- `taskDone` enforces TDD/DoR/DoD gates from `.ai/quality.yml`; it rejects
  incomplete work with the list of unmet checks and returns the closed task
  when gates pass. In a project with configured `tdd`/`dor`/`dod` sections,
  untagged tasks automatically get the `code` tag; explicit `docs`/`non-code`
  tags opt out. Code tasks without a quality file still require a recorded
  TDD cycle.
- A pathless project (for example an old `bb_*` binding) returns a clear
  `AKS project <id> has no path...` error for report/quality operations
  instead of failing inside the filesystem layer. `aks project rebind` or
  binding the source path fixes it.
- `close()` releases the SQLite handles. Dispose a store with its host worker.

Search limits: 1–50 records, 1–4000 estimated tokens. Retrieval returns
structured records for trusted integration code; the adapter must format and
bound agent-facing output rather than dump complete raw records.

## Compatibility and migration

Opening a writable store applies additive schema migrations. Read-only opens
do not initialize, migrate, or create a missing database.

Old task/agent records retain null identities. Standalone legacy retrieval can
still inspect them; the integration does not assign them to a guessed task.
Maintenance groups records by task/agent identity as well as project and key.

CLI equivalents accept `--task-id`, `--agent-id`, `--operation-id`, and
`--expected-revision`. CLI and MCP writes now default to project scope.
Scripts intentionally writing global facts must use `--scope global`.

The BB adapter (including `aks_tdd_status` and gated `aks_task_done` tools),
skill publication, and live deployment are separate deliverables; this API
alone does not install a BB plugin. Tracker adapters/outbox/sync are likewise
core deliverables and do not install a BB Integrations UI or tracker MCP tools
until the phase 2 contract is released and the plugin vendors the updated core.

## Verification

`tests/aks/integration-api.test.mjs` exercises real temporary SQLite stores,
independent connections, identity isolation, idempotency, revision conflicts,
read-only behavior, maintenance, CLI interoperability, and redaction.
`tests/aks/tracker-e2e.test.mjs` exercises the tracker CLI/core end-to-end
against a loopback fake Jira REST v2 server: start → outbox → issue → link,
timeout recovery without duplicate, offline → sync, 429/500 backoff recovery,
400/401 immediate failure, done transition/comment with score/report,
`tracker test`/`tracker doctor` (connection/project/statuses/transitions and
error exits), and secret redaction in outputs/JSON/logs/stored errors.
