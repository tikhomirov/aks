# AKS: agent memory, history and skills

AKS (Agent Knowledge System) is a local layer over SQLite. It gives agents short rules, on-demand memory, dialog history search and skill management. No network or external LLM is needed for basic operation.

## Architecture map

This is a brief map of the implementation in this repository; source files are the authority. The separate BB plugin is not described here.

```text
bin/aks -> cli.mjs -> domain modules -> db.mjs -> local SQLite
             |-> mcp.mjs (stdio tools)
             |-> ui.mjs (local admin HTTP) <- ui/ Vue application
             |-> serve.mjs (HTTP API)
package export -> api.mjs -> domain modules
```

- **Runtime and entry points:** Node.js 22.13+, ESM and `yaml` (`package.json`). `bin/aks` calls `src/aks/cli.mjs`; the package exports `src/aks/api.mjs` (`API_VERSION = 1`). CLI, MCP, API and HTTP handlers import domain functions directly; they are not all generated from a single operation registry.
- **Modules:** `src/aks/modules/` contains domain implementations, including memory, history, tasks, skills, projects, access, governance, strategy, cycles, integrations and operations. Some top-level `src/aks/*.mjs` files remain alongside them. `registry.mjs` validates static manifests and dependency/ownership metadata; `modules.mjs` resolves profiles, overrides and blocked dependencies. The catalog does not yet include every domain (for example Access and Projects). See the code for surface-specific enforcement.
- **Storage:** `paths.mjs` resolves platform directories and `AKS_HOME`; `db.mjs` uses `node:sqlite` and `schema.sql`, `history-schema.sql` and `capture-schema.sql`. Memory and history use separate `aks.db` and `history.db`; `capture.db` is created when needed for agents without their own logs. Config is in `config.json`.
- **Admin UI and integrations:** `ui/` is a Vue/TypeScript/Vite app; `src/aks/ui.mjs` serves its built assets from `src/aks/ui-dist` and provides local HTTP handlers (default `127.0.0.1:8788`). `src/aks/integrations/` contains configuration, sync/outbox and Jira, GitHub and Confluence providers. `serve.mjs` is a separate HTTP surface, defaulting to `127.0.0.1:8787`.
- **Adapters and checks:** `plugin/claude-code/` contains the Claude Code plugin/runtime; `src/aks/modules/agent-adapters/` contains agent integration code. Backend tests live under `tests/`; UI tests and build scripts under `ui/`.

### Local stdio direct Memory reads

For source-checkout `aks mcp`, a trusted local operator/launcher that controls process startup and environment must explicitly delegate `memory_get` to one registered exact project ID through `AKS_PROJECT_ID`. The value is captured at startup; missing, blank or unknown IDs fail closed with a tool error. Names, paths, cwd and request fields never supply this binding. An untrusted launcher is unsupported: the environment value is not actor authentication or a general ACL.

This intentionally changes legacy `memory_get`: only records in the bound project's `project` scope and `shared` channel are readable. Other projects, unsupported scopes/channels, absent records and invalid IDs all return `Not found.`. Only the `id` argument is accepted; extra arguments are rejected before request-dependent module lookup. Admitted detail retains existing version metadata; linked endpoint metadata is restricted to that same project/shared boundary in both directions. The operation opens Memory read-only.

Owner CLI/API/UI and other MCP tools, including recall/remember, retain their existing contracts and do not inherit this scoped-read claim. Packaged/native runtime parity and broader lifecycle, identity/ACL and Foundation acceptance are not established by this source-checkout change.

The local `.ai/docs/architecture/ARCHITECTURE.md`, when present, is a historical proposal, not a description of the current code.

## Why

- Don't load full memory into every prompt — only a short bootstrap.
- Don't lose decisions and preferences between sessions and projects.
- Don't mix facts from different projects.
- Keep history separate from working memory so search stays fast.
- Automatically extract candidate facts and skills, but don't activate them without review.

## Install from scratch

```bash
git clone https://github.com/tikhomirov/aks.git
cd aks
./install.sh --dry-run     # show the plan
./install.sh               # apply
```

`install.sh` runs `aks init`: configures config, policies, SQLite memory, history, agent adapters and background tasks, syncs skills from sources and links them to agents. If the repository doesn't exist yet, it's cloned into `~/.local/share/aks/repo`.

Useful options:

```bash
./install.sh --no-skills                 # AKS only, without skill sources
./install.sh --update-skills             # update skill sources
./install.sh --skills-repo <url|path>    # another repository of your own skills
./install.sh --agents opencode           # OpenCode only
./install.sh --no-import                 # without old data
./install.sh --no-timers                 # without background tasks
./install.sh --keep-claude-mem           # don't disable claude-mem runtime
./install.sh --offline                   # without network checks
```

Re-running is idempotent. `--dry-run` doesn't even create directories.

## What is created

```text
~/.local/bin/aks                     # CLI
~/.config/aks/config.json            # settings
~/.config/aks/policy/bootstrap.md    # short rules for agents
~/.config/aks/policy/routing.md      # when to call what
~/.config/aks/agents/<agent>.json    # adapter manifests
~/.config/aks/skills/active|drafts|archive/
~/.cache/aks/sources/                # git skill source cache
~/.local/share/aks/aks.db            # memory, projects, skills
~/.local/share/aks/history.db        # sessions and turns + FTS5
~/.local/share/aks/skills.lock.json  # pinned commit and skill hashes
~/.local/share/aks/backups/
~/.local/state/aks/                  # logs, state, eval
~/.config/systemd/user/aks-*.timer   # background tasks (or cron)
```

Agents get a managed block `<!-- aks:managed -->` in their rules. Existing text is not overwritten.

## Context levels

| Level | What | When | Budget |
|---|---|---|---:|
| L0 | Bootstrap: behaviour and routing | Always | ≤ 500 tokens |
| L1 | Project working memory and tasks | `aks recall` | ≤ 600 tokens |
| L2 | Knowledge: project facts, domain, skills | `aks recall` / `get` | ≤ 800 |
| L3 | Dialog history | `aks history` | ≤ 800 |
| L4 | Archive and raw old data | not loaded | 0 |

## Commands

### Memory

```bash
aks remember "I prefer Pest" --scope global --type preference --key testing.framework
aks remember "This project uses PHPUnit" --scope project --type rule --key testing.runner
aks remember "Now we use Pest" --scope global --key testing.framework --replace

aks recall "which test runner?" --brief
aks recall --scope task --brief
aks recall "laravel" --project all --brief   # explicitly across all projects
aks get m_12
aks forget m_12
aks resolve m_13            # accept candidate
aks resolve m_13 --reject   # reject candidate
aks feedback m_12 --helpful # or --wrong
```

Rules:

- `--scope global` — general preferences;
- `--scope domain --domain laravel` — technology experience;
- `--scope project` — project facts (outside global context by default);
- `--scope task` — state of a long task, TTL 7 days;
- `--scope agent` — specifics of a particular agent.

A new value for the same key without `--replace` creates a `proposed` candidate and shows a conflict. This protects against silent overwrites.

### Общая память агентов: доска, handoff, каналы и конфликты

```bash
aks remember "Общее правило задачи" --scope task --task-id ABC-1 --key pinned.rule --pin
aks remember "Личная заметка исполнителя" --scope project --channel private --agent-id thr_impl --key private.note
aks handoff --task ABC-1 --from implementer --to verifier --summary "Готово к проверке" --artifact .ai/reports/ABC-1.md --question "Покрытие достаточно?"
aks board --task ABC-1 [--since EVENT] [--max-tokens N] [--json]
aks conflicts [--all] [--json]
```

- `board` собирает задачу, `pinned`-записи и все `handoff` по задаче в бюджет токенов; это общий blackboard для ролей.
- `handoff` создаёт запись канала `handoff` с метаданными `from`, `to`, `summary`, `artifacts`, `questions`, `nextSteps`; запись видна в доске и в аудите.
- `channel=private` привязан к `agent_id`: другие агенты и вызовы без `--agent-id` её не увидят.
- `aks claim <id> --agent-id <id> [--ttl-minutes 15]` берёт lease на запись; чужой claim блокирует `remember --replace` и возвращает конфликт; `aks release <id> --agent-id <id>` снимает lease, `--force` — для администратора. Истёкшие lease очищаются в `maintain`.
- Конфликт при записи одного ключа с другим текстом создаёт `proposed`-кандидата и запись в `memory_conflicts`; `aks conflicts` показывает открытые, `aks resolve <id>` закрывает конфликт как `accepted`/`rejected`.
- MCP: `task_board` читает доску задачи; `memory_remember` принимает `channel` и `pin`.

### Реестр агентов, ACL, решения и drift

```bash
aks agent register reviewer --role verifier --name "Reviewer"
aks agent list
aks agent revoke reviewer --namespace project
aks agent grant reviewer --namespace project --read --write

aks decision create --key storage --title "Storage choice" --context "Choose the store" --options "SQLite|Postgres" --blocking
aks decision list --status open
aks decision resolve m_12 --choice 1 --rationale "Local-first and offline"
aks decision reopen m_12

aks drift flag --memory m_12 --observation "Code uses local time, rule says UTC" --evidence src/time.mjs --task ABC-1
aks drift list
aks drift resolve 1 --accept --role human --rule "All timestamps are UTC ISO" --note "Новое правило"
```

- Зарегистрированный агент получает права по роли; `agent revoke` ставит явный deny на namespace, `agent grant` возвращает разрешение. Незарегистрированные агенты сохраняют совместимое поведение.
- Решение — запись памяти `decision` со статусом `candidate|open|resolved|superseded`, вариантами и обоснованием выбора.
- Открытое `blocking`-решение проекта (или глобальное) блокирует `aks task start`, `task unblock`, `task reopen` и перевод задачи в `in_progress`: задача создаётся/остаётся `blocked`, а ошибка называет id решения и команду `aks decision resolve`. После `resolve` задача разблокируется; повторное `reopen` снова блокирует.
- Drift сообщает о расхождении кода и правила. Принять или отклонить drift и сформировать новое правило может только роль `human`; агент лишь создаёт запись в inbox.
- API: `store.decisionCreate`, `store.decisionList`, `store.decisionResolve`, `store.decisionReopen` (строгий контекст проекта, `allowKeys`).

### Стратегия, план и циклы до идеального результата

```bash
aks strategy create --title T --vision V --value V --differentiation D --goals "A|B" --metrics "quality=8" --guardrails "coverage>=80"
aks plan create --strategy 1 --title P --goal G --scope S --risks R --rollback B
aks cycle start --kind implementation --plan 1 --hypothesis H --baseline "score=7;coverage=88" --guardrails "coverage>=80"
aks cycle close 1 --evaluation "score=8;coverage=90" --verdict keep --note "improved"
aks cycle status --plan 1 --patience 2
```

- Ключевые роли: `strategist` (CTO / Product Strategy) задаёт направление и ценность, `planner` (Product & Project Manager) превращает стратегию в план и задачи. Внутренние навыки: `skills/aks/strategist/SKILL.md`, `planner/SKILL.md` (каталог `skills/aks/`, входит в репозиторий и npm-пакет).
- Cycle хранит гипотезу, baseline, оценку, дельту метрик, guardrail-нарушения, вердикт и причину остановки.
- `cycle status` рекомендует `stop`, когда улучшения исчерпаны (`patience` циклов без прироста), guardrail нарушен или последний вердикт `revert`/`stop`. `cycle list|status` по умолчанию ограничены текущим проектом (`--all` снимает фильтр).
- API: `store.strategyCreate|strategyList|strategyGet`, `store.planCreate|planList|planGet`, `store.cycleStart|cycleClose|cycleList|cycleGet|cycleStatus`; все операции строго привязаны к проекту из trusted context, чужие id не читаются и не изменяются.
- MCP: инструменты `strategy`, `plan`, `cycle`, `decision` с action-режимами и проверкой проекта.

### Семантика (опционально) и метрики памяти

```bash
aks semantic status
aks semantic reindex [--force] [--limit 1000]
aks memory metrics [--json]
```

- По умолчанию семантика выключена: AKS работает на FTS5 без сети.
- Включение: в `~/.config/aks/config.json` (или через API/BB-админку) задать
  `semantic: { enabled: true, provider: "command", cmd: "локальная команда эмбеддера", model: "...", dimensions: N, minScore: 0.25 }`.
  Команда получает текст в stdin и возвращает JSON-массив вектора; `model` передаётся в `AKS_EMBED_MODEL`.
- `semantic reindex` сохраняет векторы в SQLite (`memory_embeddings`), `recall` объединяет FTS и cosine при включённой настройке.
- `memory metrics` — эвристические показатели: статусы, scope/type, pinned, embeddings, конфликты, claims, решения, drift.

### Граф памяти для визуализации

```bash
aks graph --json
aks graph --projects proj_a,proj_b --type rule --status active --days 30
aks graph --pinned --search "deploy"
```

- Узлы: память/решения, задачи, проекты, навыки, стратегии, планы, циклы, агенты.
- Связи: вхождения проекта, `memory_links`, `supersedes`, конфликты, claims, handoff, drift, план/цикл, назначение агента.
- `stats` содержит `memoryMetrics`, задачи по статусам, циклы, навыки и разрез `byProject`; private-записи не отдаются чужому `agentId`.
- API: `store.graph({ projectIds, types, statuses, channels, search, limit })`.

### History

```bash
aks ingest --all                  # OpenCode + claude-mem + Claude Code + Codex + Pi (auto-discovery)
aks ingest --claude-code          # auto-discovers ~/.claude/projects/**/*.jsonl
aks ingest --claude-code --file ~/.claude/projects/<project>/<session>.jsonl
aks ingest --codex --file ~/.codex/sessions/.../rollout-*.jsonl
aks ingest --pi                   # auto-discovers ~/.pi/agent/sessions/**/*.jsonl
aks history "what did we decide about deploy?" --brief
aks history "authorization" --agent opencode --days 90
aks session ses_...
```

- `ingest --all` auto-discovers Claude Code (`~/.claude/projects`), Codex (`~/.codex/sessions`, `~/.codex/archived_sessions`) and Pi (`~/.pi/agent/sessions`) transcripts without `--file`.
- A failing source or session is reported in the result (`error` / `errors`) and makes the command exit non-zero, while healthy sources and sessions still import. Re-running is idempotent.
- Claude Code import stores human text as `role=user`, keeps `tool_result`/`tool_use` output as `role=tool` for search, and skips `isMeta` entries plus synthetic service lines (`<wake ...>`, `[Request interrupted...]`, `<local-command-...>`, `<system-reminder>`). `aks reflect` applies the same filters to legacy `role=user` rows, including old tool-output turns.
- `aks history` and `history_search` exclude `role=tool` turns from results by default so tool output does not crowd out human dialog; `--include-tool` (or `includeTool: true` in API/MCP) brings them back, and an explicit `--role tool` also works. Tool rows stay in `history.db`, only the search output is filtered.
- Metadata-only Claude Code transcripts (only `last-prompt`, `mode`, `permission-mode`, `attachment`, metadata `system` and `cost-state` records, 0 turns) import as empty successfully: the agent's last success is updated, no source error is recorded, and `ingest --all` continues. Unknown formats with substantive records still report `unsupported <agent> transcript format`.
- History agents are `opencode`, `claude-code`, `codex`, `pi` and `claude-mem`.
- The last clean import time and last error for each agent are stored in the existing `meta` table of `history.db` (`ingest.<agent>.last`, `ingest.<agent>.error`). A successful import clears the agent's last error; error text is redacted before storing. `aks doctor` prints an `ingest-<agent>` check for every agent: `ok` with the last success time, `warn` when there was no import yet or the last success is stale (> 24 hours), and `error` with the redacted failure and last success time when the latest import failed.

Raw history lives in `history.db`. Memory (`aks.db`) stays small and fast.

### Claude Code plugin

`aks init --agents claude` installs and enables the local Claude Code plugin `aks@aks` (marketplace `.claude-plugin/marketplace.json`, plugin in `plugin/claude-code`):

- If the `claude` CLI is on `PATH`, AKS runs `claude plugin marketplace add <repo>` and `claude plugin install aks@aks`.
- Otherwise AKS writes the registration atomically (with backups) to `~/.claude/plugins/known_marketplaces.json`, `~/.claude/plugins/installed_plugins.json` and `~/.claude/settings.json` (`enabledPlugins["aks@aks"] = true`). Re-running is idempotent; broken JSON is reported and preserved.
- `--dry-run` writes nothing and does not call the `claude` CLI. `--no-mcp` skips the plugin and keeps the managed rules block in `~/.claude/CLAUDE.md`.
- When the plugin is active, the managed AKS block is not written to `~/.claude/CLAUDE.md` (an existing one is removed); the plugin provides MCP, hooks and the `aks` skill.
- The plugin MCP server is stdio `node ${CLAUDE_PLUGIN_ROOT}/scripts/aks-launcher.mjs mcp`; the launcher finds AKS via `AKS_BIN`, `AKS_ROOT/bin/aks`, repo `bin/aks`, `~/.local/bin/aks`, then `PATH`.

Hooks in the plugin (`plugin/claude-code/hooks/hooks.json`):

- `SessionStart` prints valid JSON `hookSpecificOutput` with `hookEventName: "SessionStart"` and `additionalContext` (AKS bootstrap, ≤ 500 tokens).
- `UserPromptSubmit`, `Stop`, `SessionEnd` import the transcript at the `transcript_path` from hook stdin JSON into AKS history (`agent = "claude-code"`, project bound by `cwd`, secrets redacted, turns deduplicated by hash).
- Hooks tolerate broken/empty stdin and always exit 0; `scripts/aks-hook.mjs` is a thin wrapper around `aks hook claude <event>`.

```bash
aks hook claude session-start      # prints SessionStart hook JSON
aks ingest --claude-code --file <transcript.jsonl>
aks uninstall                      # removes aks marketplace/plugin/enabledPlugins/hooks and CLAUDE.md block, keeps data
aks doctor                         # checks plugin, runtime probe, archive readiness, imports and policies
```

- `claude-plugin` verifies enabled state in `settings.json`, marketplace and installation records; if the plugin is active but its installed runtime fails, the check is not `ok`.
- `claude-runtime` runs the installed plugin's `runtime/bin/aks version` and compares it with the package version. A failed probe or version mismatch is an `error`.
- `claude-archive` verifies clean-clone/archive readiness: inside a git checkout the required runtime files (including `plugin/claude-code/runtime/vendor/yaml/dist/index.js`) must exist on disk and be listed by `git ls-files`, otherwise the check is `error` (or `warn` when git cannot be queried). Outside a git checkout the available runtime files are inspected and reported as `ok` or `warn`.
- Missing `~/.claude` is not an error.

### Project

```bash
cd /path/to/project
aks project init --code ABC [--skills none|a,b] [--dry-run] [--upgrade]
aks project skills list
aks project skills draft --name deploy-check --description "Use when deploying" --body "..."
aks project skills promote deploy-check
aks project skills sync
aks project info
aks project status                    # path/code/quality/counts/bindings/duplicates
aks project quality                   # show quality.yml settings and missing sections
aks project quality --upgrade [--dry-run]   # append missing gate sections with backup
aks project rebind --server <id> --external <id> --to <id|code|path> [--dry-run]
aks project numbering [--project ID]              # next number, last issued, highest task
aks project numbering set --start 5001            # move the next number above the highest task
aks doctor --project
```

`aks project init` is agent onboarding, not just folder creation:

- project code is required: exactly three uppercase Latin letters, unique in AKS;
- stack, versions, package managers, tests, linters, static analysis, CI, Docker are detected;
- modules, entry points, integrations, problems and concepts are detected;
- `AGENTS.md`, `.ai/{INDEX.md,glossary.md,quality.yml,TASKS.md,handoff/,knowledge/,reports/}` are created;
- `.ai/knowledge/stack.md` (relative to the project root) is written as a detection draft with a "verify with agent" note;

  Human documentation map: `.ai/INDEX.md`, `.ai/glossary.md` and `.ai/knowledge/` describe project knowledge maintained by human owners, distinct from AKS Memory in SQLite. The stack draft is not authoritative until verified. Optional Tasks & Projects artifacts are `.ai/TASKS.md` (generated mirror), `.ai/handoff/` and `.ai/reports/`; optional Quality criteria are in `.ai/quality.yml`. Skills is a separate optional module. A file's presence does not establish that a workflow is enabled; this map describes purpose, not installation or delivery.

- `.project-id` is not created; code is duplicated in `AGENTS.md` as `Project code: ABC`;
- a suitable skill is recommended (not symlinked); when choosing between equivalent ones, init returns a recommendation and alternatives — the agent asks the person one question and creates a project-local skill with `aks project skills draft` (project and global scopes are separate).

`--upgrade` carefully migrates old projects: `.ai/Memory` → `.ai/handoff`, empty `Proposals` is removed, non-empty is saved to `~/.local/share/aks/backups/`, `.project-id` is removed with a backup. Without `--upgrade` old folders are not touched.

### Tasks

```bash
aks task start "Fix duplicate webhooks"   # yields ABC-1
aks task list
aks task show ABC-1
aks task status ABC-1 blocked --note "waiting for access"
aks task unblock --task ABC-1
aks task reopen ABC-1
aks task done ABC-1                            # simple task
aks task report ABC-2                          # .ai/reports/ABC-2.md
aks task done ABC-2 --score 8 --report         # complex task
aks task sync                                  # rebuild .ai/TASKS.md
```

- ID: `ABC-{num}`, number only grows and is never reused.
- Numbering is stored per project in `project_sequences` (`next_number`, `last_issued`): `aks project numbering` shows it, `aks project numbering set --start N` moves it (`N` must be above the highest task number).
- Fallback: if the sequence row is missing or behind `MAX(number)` (for example after restoring an old database or a merge), the next number is `MAX(number)+1`; no collision is possible. `aks doctor --project` reports `project-numbering` as `warn` and prints the exact `set --start` command.
- Migration: `project_sequences` is created automatically when AKS opens the database; existing projects keep working through the fallback and get a sequence row on the next `task start` or `set --start`.
- Rollback: there is no destructive rollback for numbering; to undo `set --start` restore a database backup. Leaving the sequence behind is safe (fallback) and only produces a doctor warning.
- Description — one line up to 100 characters.
- Statuses: `planned`, `in_progress` (in progress), `blocked` (blocked), `done` (done), `not done` (not done), `cancelled` (cancelled).
- `done`, `not done`, `cancelled` are final; return to work only via `aks task reopen`.

### TDD, DoR and DoD gates

Code tasks are gated by `.ai/quality.yml`. In a project with configured
`tdd`/`dor`/`dod` sections, a task started without tags automatically gets the
`code` tag (an agent cannot bypass gates by omitting the tag). Explicit
`--tag docs` or `--tag non-code` opts out for non-code work.

- DoR fields (`acceptance_criteria`, `test_plan`, `dependencies`, `constraints`) are required before start: `aks task set-dor --task ABC-N --field <name> --value <value>`.
- A recorded failing test is required before start: `aks test record --task ABC-N --status failing --name <test>`; otherwise `aks task start` keeps the task `blocked` with `TDD violation`.
- RED/GREEN tests, coverage and mutation are recorded via `aks test record|coverage|mutation`; `aks test repair` allows 3 attempts, then blocks and writes `.ai/reports/ABC-N.md`; `aks task unblock` returns a started task to work.
- Definition of Done checks tests, coverage, filled report with RED/GREEN confirmation, independent verifier (`aks task verify --task ABC-N`) and human approval for tags in `review.human_required` (`--role human` in CLI; the integration API accepts only verifier approvals).
- Roles live in internal skills: `tdd-protocol`, `tdd-test-writer`, `tdd-implementer`, `verifier`, `quality-gate` (order: test writer → implementer → verifier).
- `aks retro` shows gated/ungated tasks, TDD adherence, average score, rework and blocked reasons; when there are no gated tasks it warns instead of reporting a stable process. `aks reflect --suggest-rules` writes `skills/lessons.md`.
- Pathless projects (old `bb_*` bindings) return a clear error for report/quality operations: bind the source path or run `aks project init --code ABC` in the project directory; `aks project rebind` moves an old binding to the canonical project.
- Full reference: [docs/dod.md](dod.md).
- `.ai/TASKS.md` is a generated mirror of AKS with columns `ID | Description | Status`; do not edit manually.

A complex task is one that uses `.ai/handoff/`, a separate git-worktree, changes architecture/contract/integration/data schema, risky production changes, or an explicit request from the person. For it a report `.ai/reports/ABC-12.md` is mandatory with three sections: why, what we did and how, result (legacy `Reports/ABC-12.md` is still accepted for existing projects).

Scoring is per `.ai/quality.yml`: `quality_level` (criteria version), `max` (score range 0–10, default 10), `pass` (pass threshold, default 5) and `groups` with custom `levels` describing your criteria. `score < pass` → `not done`, otherwise `done`; the report template uses the configured `pass` and `max`. Score is accepted only together with a report; a simple task is closed without a report and score.

### Trackers and Confluence docs

```bash
export JIRA_PAT='...'                          # or ~/.config/aks/secrets.env (0600)
aks tracker add --provider jira --name jira-main \
  --url https://jira.example.com --auth pat --secret-env JIRA_PAT
aks tracker bind --tracker jira-main --external PROJ --project ABC --direction both --import backlog
aks tracker doctor --project ABC
aks tracker sync --direction both --limit 50
aks tracker import --project ABC --jql 'project = PROJ' --dry-run
aks tracker conflicts --project ABC
aks tracker resolve <id> --local|--remote|--merge
aks tracker read <id> <issue-key|page-id>      # Atlassian Cloud, read only
aks docs bind --tracker conf-main --space DOCS --project ABC --knowledge manual
aks docs push --project ABC --kind report --task ABC-1
aks docs pull --project ABC --kind knowledge --dry-run
```

- Accounts store only `secret_ref` (environment variable or `secrets.env`), never tokens; errors and outputs are redacted.
- Supported: Jira Server/DC REST v2, GitHub Issues (PAT/Bearer and GitHub App), Confluence Server/DC docs (report push and manual knowledge pull). Atlassian Cloud gateway accounts are verify/read-only (`tracker test`/`tracker read`).
- `aks tracker`/`aks docs` belong to the `integrations` module: `aks modules disable integrations` gates these CLI commands and the `aks-tracker-sync` timer; `aks modules enable integrations` restores them.
- Pull/import, three-way sync, conflict resolution and `.ai/integrations.yml` validation are described in [trackers.md](trackers.md).

### Skills

```bash
aks skills sync                 # install/update skills from sources
aks skills sync --update        # update sources and sync
aks skills sync --dry-run       # show plan without writing
aks skills sync --force         # accept existing unmanaged directories with backup
aks skills sources              # sources, pinned commit and skills
aks skills list
aks skills list --category seo
aks skills categories
aks skills category deploy-check workflow
aks skills router on|off|status
aks skills search "deploy"
aks skills learn --name deploy-check --description "Use when…" --file SKILL.md
aks skills promote deploy-check
aks skills archive old-skill
aks skills audit
aks skills curate
```

Sources are described in `skills/sources.json`: internal skills (`origin: system`, `locked: true`) and external git repositories with `ref`/`include`/`exclude`. Your own skill repository defaults to `tikhomirov/skills` (overridable via `--skills-repo` or `AKS_SKILLS_REPO_URL`). Clones are cached in `~/.cache/aks/sources`, pinned commit is written to `skills.lock.json`. Skills from sources cannot be overwritten via `aks skills learn` — edit the source repository and run `aks skills sync`.

Drafts are not visible to agents until promoted. Agents can list, search, read and create drafts through the CLI and through MCP tools (`skills_list`, `skills_search`, `skills_get`, `skills_learn`); `skills_learn` always creates a draft. `aks skills search` can query skills.sh online, but online results are suggestions only — AKS never installs arbitrary internet skills silently; add a trusted Git source or the person's own skill repository and run `aks skills sync`. The curator touches only skills with `origin: agent` and `locked = 0`.

### Maintenance

```bash
aks doctor
aks selftest
aks stats
aks backup
aks export
aks maintain
aks reflect [--suggest-rules]
aks retro
aks timers status
```

### Retention and private patterns

`config.json` controls two write-time policies:

- `retentionDays` — positive number of days. During `aks maintain` (the scheduled maintenance operation) memories older than the limit (`updated_at`, falling back to `created_at`) in `active`/`proposed`/`disputed`/`stale` state are archived, and history turns older than the limit (`ts`) are deleted from `turns` (the FTS index is kept in sync by triggers). Projects, tasks, sessions, skills and memory history are not deleted by retention. If `retentionDays` is absent or `<= 0`, retention is disabled and behavior stays as before; `--dry-run` only reports `retainedMemories`/`retainedTurns`.
- `privatePatterns` — array of strings applied after the built-in secret redaction. A string is treated as a regular expression and/or literal substring; `/pattern/flags` regex literals are also accepted. Matches are replaced with `[REDACTED]` before writing memory (`remember`, Markdown import, reflect candidates, API/MCP writes), history (`ingest` for OpenCode, Claude Code, Codex, Pi, claude-mem and hook imports), and before reflect returns dry-run candidates. An empty array adds nothing beyond built-in redaction. Existing rows in old databases are not rewritten automatically.
- `aks doctor` reports `retention` as `effective <N> days` or `disabled`, and `private-patterns` as the number of active custom patterns or `none configured`. Doctor never prints pattern sources or secrets. Warning checks keep exit code 0; error checks exit 1. Doctor is read-only and does not fix state.

### Session summaries and recent-work pointer

`summaries` in `config.json` is **off by default**; no network or LLM is required:

```json
"summaries": { "enabled": true, "maxTokens": 200, "provider": "none", "cmd": "" }
```

- Without `"enabled": true`, `sessions.summary` is not written, `SessionStart` returns only the static bootstrap, and `aks reflect` keeps its deterministic turn-based behavior.
- With `"enabled": true`, `ingest`, Claude Code hooks and `aks reflect` build `sessions.summary` from redacted human/assistant turns only (`tool`/meta turns and synthetic service lines are excluded). Empty or tool-only sessions get no summary. Summaries are clamped to `maxTokens` (`approxTokens`, default 200).
- If `cmd` is set (an optional local or external LLM command), redacted human/assistant text is passed on stdin and its stdout becomes the summary (also redacted and clamped); when the command fails or returns nothing, the deterministic summary is used.
- `SessionStart` appends a compact recent-work pointer built from summaries inside the 500-token bootstrap budget; full summaries are not copied into the pointer.
- With summaries enabled, `aks reflect` takes proposed-memory candidates from redacted summaries with `source: reflect:summary:<session-id>`, deduplicated on repeat.

### Assistants (roles and castes)

Канонические роли, их касты (`elite`, `management`, `workers`), границы и наборы
инструментов определяются модулем ассистентов AKS:

```bash
aks assistants list              # id, каста и границы каждой роли
aks assistants prompt [role]     # системный промпт роли (по умолчанию orchestrator)
```

- Базовые роли: `strategist` (elite), `orchestrator`, `planner`, `architect` (management),
  `test-writer`, `implementer`, `verifier`, `researcher` (workers).
- `strategist` работает в принудительном режиме только чтения (`readOnlyCode: true`):
  прямые правки файлов блокируются хостом (Plan-режим провайдера). В Plan-сессии
  модель не вызывает инструментов записи, а возвращает полный текст `STRATEGY.md`
  в одном явном структурированном блоке `aks:strategy-proposal:v1`. Доверенный
  runtime AKS проверяет роль, проект и корневой путь и выполняет отдельную узкую
  запись через операцию `strategy_file_write` (принимает только `content`; путь
  всегда `<корень проекта>/STRATEGY.md` после `realpath`, файл открывается один раз
  с `O_NOFOLLOW`, симлинки и hardlink-и отвергаются, запись идёт через проверенный
  дескриптор после `fstat`).
- Пользовательские роли: `assistants.json` в каталоге конфигурации AKS
  (`~/.config/aks/assistants.json`; при `AKS_HOME` — `<AKS_HOME>/config/assistants.json`) —
  объект по ID роли с полями `profile`, `caste`, `boundaries`; ID должен подходить под
  `^[a-z][a-z0-9-]{0,39}$`, каста должна совпадать с кастой базового профиля,
  `boundaries` обязателен. Резервные ID (`off`, `worker`, `human`, `constructor`,
  `prototype`) использовать нельзя.
- Шаблоны промптов живут в `src/aks/modules/assistants/prompts/`; BB-плагин
  потребляет готовый контракт (`vendor/assistants.json` + шаблоны из
  `vendor/aks-core.json`) и не определяет роли самостоятельно. Подробнее —
  «Рабочий процесс AKS и BB» (`docs/aks-workflow.md`, раздел «Участники и роли»).

### MCP (optional)

OpenCode gets local MCP automatically. Tools: `memory_recall`, `memory_get`, `history_search`, `memory_remember`, `skills_categories`, `skills_list`, `skills_search`, `skills_get`, `skills_learn`, `task_board`, `strategy`, `plan`, `cycle`, `decision`. Tracker/docs operations are CLI/core only; there are no tracker or docs MCP tools. For other agents the specification is in `~/.config/aks/agents/<agent>.json`.

- `AKS_MCP_DISABLE=1` disables the MCP tool surface for the session (returns an empty `tools/list` and a clear error on calls). BB sets it for OpenCode provider threads because `bb-bridge` already exposes the richer `aks_*` tools.
- `AKS_PROJECT_ID` sets the default project for MCP memory and history calls when the cwd is not a registered project.
- MCP writes never auto-create projects from an unregistered cwd; pass `project` or `AKS_PROJECT_ID`, or run `aks project init --code ABC` first.

### Local HTTP API (`aks serve`)

`aks serve` поднимает локальный HTTP JSON API (встроенный `node:http`, без внешних зависимостей) поверх тех же локальных баз AKS, что и CLI:

```bash
aks serve [--port N] [--host 127.0.0.1] [--token T]
```

- Порт по умолчанию: `8787`; хост по умолчанию: `127.0.0.1` (только loopback). Чтобы слушать на внешнем хосте, нужен явный флаг, и все конечные точки по-прежнему защищаются токеном.
- Токен берётся из `--token`, `AKS_SERVER_TOKEN` (или `AKS_TOKEN`/`AKS_API_TOKEN`), из `config.json` (`server.token`); если ничего не задано, генерируется `crypto.randomUUID()` и сохраняется в `config.json`.
- **Токен никогда не попадает в логи** (ни stdout, ни stderr). В stderr пишется только адрес сервера.
- Авторизация: `Authorization: Bearer <token>`, `x-aks-token`, `x-api-key`, `x-auth-token` или query `?token=`. Без токена — `401` на всех конечных точках, включая `/health`.
- Конечные точки: `GET /health`, `GET /doctor`, `GET /recall`, `POST /remember`, `GET /search`, `GET /tasks`, `GET /tasks/:id` (также под префиксами `/api/*`).
- База остаётся локальной (SQLite-файл на одной машине); по сети она не раздаётся.

Пример вызова:

```bash
TOKEN=$(node -e "console.log(require('./config.json')?.server?.token)" 2>/dev/null || echo serve-local-token)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8787/health
# {"ok":true,"status":"ok","version":"1.4.0","service":"aks","time":...}
```

## Areas and isolation

Project records are visible only to their project. Domain records — only to projects with that domain. Global — to everyone. `--project all` and `--all-projects` are enabled only explicitly.

## Accuracy and growth

- one fact — one key;
- source, date and confidence for every record;
- `proposed` for guesses, `disputed` for conflicts;
- `superseded` instead of deletion;
- task TTL, quotas, decay, archive;
- redaction of secrets on write and import;
- FTS5 without embeddings; `sqlite-vec` can be added later if needed.

## Background work

| Task | Schedule | What it does |
|---|---|---|
| capture | every 15 min | picks up new OpenCode/claude-mem sessions |
| reflect | 03:10 | extracts candidates by patterns |
| maintain | 04:10 | dedup, decay, quotas, retention, reindex |
| curator | Sun 05:10 | archive unused skills |
| backup | 02:20 | database copies, retention 14 |
| doctor | Mon 06:10 | state check |
| tracker sync | every 15 min | delivers pending tracker outbox (and queued sync jobs) when the `integrations` module is active |

Reflection is deterministic by default, without LLM. If you need LLM — connect an external command separately; candidates still land in `proposed`.

## claude-mem

claude-mem is used as a source of episodic history. On install its observations and summaries are imported into `history.db`. After successful import the runtime is disabled:

- MCP `claude-mem` is removed from `opencode.json` (with backup);
- plugin is moved to `plugins/disabled/`;
- Claude Code plugin entries `claude-mem@*` are set to `false` in `~/.claude/settings.json` (other plugins are preserved);
- database stays as a read-only archive.

`--keep-claude-mem` keeps the runtime (including Claude Code `enabledPlugins`) after import. Re-import: `aks ingest --claude-mem`.

Canonical migration (map project/cwd → existing AKS project or legacy, import `user_prompts`, remap legacy turns, idempotent, backup + meta key):

```bash
aks import claude-mem --dry-run --json
aks import claude-mem --apply --json
aks project prune-legacy --dry-run
aks project prune-legacy --apply
```

See [aks-workflow.md](aks-workflow.md) for the full workflow, roles, project skills scope and BB mechanics.

## Security

- Data lives in `~/.local/share/aks`, permissions `0700`.
- Secrets are cut on input (`sk-…`, tokens, private keys).
- The MCP server does not access the network. CLI commands access the network only for explicitly configured integrations (`aks tracker`/`aks docs`, `aks skills search`, git skill sources).
- claude-mem import doesn't copy settings and keys, only observation and summary texts.
- `aks uninstall` removes adapters and timers, keeps data. `--purge --yes` deletes data too.

## Tests

```bash
make check
make test
node --test tests/aks/aks.test.mjs
```

Installation and dry-run, idempotence, memory lifecycle, project isolation, redaction, history ingest, reflect, Markdown import, skills and source sync, projects and tasks, stack detection, reports and scoring, MCP, backup, uninstall are checked.

Behavioral scenarios: `aks eval list`. Run on a specific agent:

```bash
aks eval run --cmd "opencode run" --runs 3
```

`--cmd` receives the prompt via stdin or instead of `{prompt}`. The report is written to `~/.local/state/aks/eval.json`.

## v1 limitations

- OpenCode is configured automatically; other agents get a manifest and instructions.
- Semantic search is off.
- LLM reflection is not required.
- Project level is run separately: `aks project init --code ABC` (usually via `ai-docs-setup`).
- No manual task backlog before start: `aks task start` creates a task when work begins (tracker import creates `planned` tasks).
- Project code cannot be changed after creation.
