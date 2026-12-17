# Integration API v1

The public package entry `@tikhomirov/aks` exports `createKnowledgeStore`
and `API_VERSION`. It shares memory logic with the CLI and MCP server.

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
  by path/name.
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
- Tasks carry optional `role` (`orchestrator`, `test-writer`, `implementer`, `verifier`, `human`), `assignee` (agent/thread ID) and `kind` (`code`, `docs`, `non-code`). `taskStart` accepts them, `taskAssign({ taskId, role, assignee })` updates them, and `taskGet`/`taskList` return them. `taskVerify` rejects self-verification when `task.assignee === context.agentId` with `Verifier must be a different agent/thread than assignee`; without `agentId` (human CLI) it is not blocked. The actor is recorded in `task_verifications`.
- Project skills are a separate scope from global `skills`: `projectSkillsList(context, { all })` returns `{ global, project, effective, conflicts }`; `projectSkillGet(context, { name })` returns `{ scope, skill, content }`; `projectSkillDraft(context, { name, description, body })` writes `<project>/.agents/skills/<name>/SKILL.md` and a `project_skills` row (`draft`, `origin: agent`) without touching global skills; `projectSkillTransition(context, { name, action: 'promote'|'archive' })` transitions only project skills; `projectSkillsSync(context)` removes old managed symlinks to global active skills, registers real project directories and drops rows with missing files. A name conflicting with a global active/draft skill fails with `Skill name conflicts with global skill`.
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
alone does not install a BB plugin.

## Verification

`tests/aks/integration-api.test.mjs` exercises real temporary SQLite stores,
independent connections, identity isolation, idempotency, revision conflicts,
read-only behavior, maintenance, CLI interoperability, and redaction.
