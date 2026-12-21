# Зависимости: фактический граф и целевые границы

## 1. Фактический граф импортов AKS

Построен по относительным `import`/`export ... from`/динамическим `import()` в
`src/aks/**/*.mjs` (48 файлов, 204 ребра). Внешние зависимости: `node:*`,
`yaml`, `path`/`url`/`os`/`child_process` (алиасы Node). Статических циклов (SCC
размера > 1) нет. Ниже — все рёбра в компактном виде (пути относительно
`src/aks/`):

```
access.mjs:
agents.mjs: paths.mjs, policy.mjs, util.mjs
api.mjs: db.mjs, access.mjs, semantic.mjs, paths.mjs, project.mjs, memory.mjs,
  board.mjs, graph.mjs, governance.mjs, history.mjs, strategy.mjs,
  project-skills.mjs, tasks.mjs, util.mjs
backup.mjs: paths.mjs, db.mjs, util.mjs
board.mjs: util.mjs, memory.mjs
cli.mjs: backup.mjs, doctor.mjs, db.mjs, eval.mjs, history.mjs, importers.mjs,
  init.mjs, maintain.mjs, mcp.mjs, memory.mjs, board.mjs, access.mjs,
  governance.mjs, strategy.mjs, semantic.mjs, graph.mjs, paths.mjs, policy.mjs,
  project.mjs, project-skills.mjs, reflect.mjs, tasks.mjs, skills.mjs,
  sources.mjs, timers.mjs, agents.mjs, util.mjs, integrations/tracker.mjs,
  integrations/registry.mjs, integrations/sync.mjs, integrations/conflicts.mjs,
  integrations/docs.mjs
db.mjs: paths.mjs, util.mjs
detect.mjs: paths.mjs
doctor.mjs: db.mjs, agents.mjs, policy.mjs, skills.mjs, timers.mjs, project.mjs, util.mjs
eval.mjs: paths.mjs, util.mjs
evidence.mjs: util.mjs
governance.mjs: memory.mjs, db.mjs, util.mjs
graph.mjs: semantic.mjs, util.mjs
history.mjs: db.mjs, project.mjs, util.mjs
importers.mjs: memory.mjs, project.mjs, util.mjs
init.mjs: agents.mjs, backup.mjs, doctor.mjs, db.mjs, history.mjs, importers.mjs,
  paths.mjs, policy.mjs, skills.mjs, sources.mjs, timers.mjs, util.mjs
integrations/adapter.mjs:
integrations/config.mjs: paths.mjs, integrations/adapter.mjs, integrations/mapping.mjs
integrations/conflicts.mjs: db.mjs, paths.mjs, util.mjs, integrations/config.mjs,
  integrations/mapping.mjs, integrations/outbox.mjs, integrations/snapshot.mjs, tasks.mjs
integrations/confluence-format.mjs:
integrations/docs.mjs: paths.mjs, db.mjs, util.mjs, project.mjs, integrations/config.mjs,
  integrations/registry.mjs, integrations/confluence-format.mjs, integrations/tracker.mjs
integrations/http.mjs: util.mjs
integrations/mapping.mjs:
integrations/outbox.mjs: util.mjs, integrations/mapping.mjs
integrations/providers/confluence.mjs: integrations/adapter.mjs, util.mjs,
  integrations/confluence-format.mjs
integrations/providers/github.mjs: integrations/adapter.mjs, util.mjs,
  integrations/mapping.mjs, integrations/config.mjs
integrations/providers/jira.mjs: integrations/adapter.mjs, util.mjs, integrations/mapping.mjs
integrations/pull.mjs: db.mjs, paths.mjs, util.mjs, integrations/config.mjs,
  integrations/registry.mjs, integrations/mapping.mjs, memory.mjs,
  integrations/conflicts.mjs, integrations/snapshot.mjs, tasks.mjs
integrations/registry.mjs: paths.mjs, util.mjs, integrations/http.mjs,
  integrations/config.mjs, integrations/adapter.mjs, integrations/providers/jira.mjs,
  integrations/providers/github.mjs, integrations/providers/confluence.mjs
integrations/snapshot.mjs:
integrations/sync.mjs: db.mjs, paths.mjs, util.mjs, integrations/config.mjs,
  integrations/registry.mjs, integrations/providers/github.mjs,
  integrations/mapping.mjs, integrations/snapshot.mjs, integrations/pull.mjs,
  integrations/conflicts.mjs
integrations/tracker.mjs: paths.mjs, db.mjs, util.mjs, integrations/config.mjs,
  integrations/adapter.mjs, integrations/registry.mjs
maintain.mjs: db.mjs, util.mjs
mcp.mjs: db.mjs, history.mjs, memory.mjs, board.mjs, governance.mjs, project.mjs,
  paths.mjs, skills.mjs, strategy.mjs, util.mjs
memory.mjs: db.mjs, project.mjs, access.mjs, semantic.mjs, util.mjs
paths.mjs:
policy.mjs: paths.mjs, util.mjs
project-skills.mjs: util.mjs, skills.mjs, skill-categories.mjs
project.mjs: db.mjs, paths.mjs, project-skills.mjs, detect.mjs, util.mjs
reflect.mjs: db.mjs, memory.mjs, util.mjs
semantic.mjs: util.mjs
skill-categories.mjs:
skills.mjs: paths.mjs, util.mjs, db.mjs, skill-categories.mjs
sources.mjs: paths.mjs, db.mjs, skills.mjs, skill-categories.mjs, util.mjs
strategy.mjs: util.mjs
tasks.mjs: db.mjs, integrations/outbox.mjs, project.mjs, evidence.mjs,
  governance.mjs, util.mjs
timers.mjs: paths.mjs
util.mjs:
```

Наблюдения:
- Доменные модули в основном получают `db` аргументом, а не импортируют
  хранилище друг друга; это скрывает фактические связи через SQL-таблицы.
- `strategy.mjs`, `semantic.mjs`, `skill-categories.mjs`, `access.mjs`,
  `integrations/mapping.mjs`, `integrations/adapter.mjs`,
  `integrations/snapshot.mjs`, `integrations/confluence-format.mjs` не импортируют
  другие доменные файлы, но `strategy` читает `tasks` SQL-запросом, `access`
  читает/пишет `agents`, `semantic` — `memories`/`memory_embeddings`.
- Плагин (`bb-plugin-aks`): `server.ts` → (`contract.ts`, `lib/activation`,
  `lib/role-policy`, `lib/instruction-blocks`, `@get-bb/plugin-sdk`);
  `host.ts` → (`contract.ts`, `lib/runtime`);
  `lib/runtime.ts` → `vendor/aks-core.json` (материализует `src/aks/**` и
  `aks-adapter.mjs` в `<dataDir>/runtime`);
  `host/aks-adapter.mjs` → `./src/aks/*` (вендоренная копия) напрямую;
  `app.tsx` → типы `server.ts`, `lib/role-policy`, UI-примитивы.

## 2. Целевой граф модулей (без циклов)

Стрелка `A → B` означает «A использует публичный контракт/способность B».
Внутренние импорты реализаций запрещены.

```
core
 ├─ access
 ├─ quality
 ├─ history ───────────── projects
 ├─ projects ──────────── quality (конфиг/шаблон quality.yml), [skills опционально]
 ├─ memory ────────────── access, projects, history (импорт/reflect), models(semantic)
 ├─ governance ────────── memory, projects
 ├─ strategy ──────────── projects
 ├─ cycles ────────────── strategy, projects, tasks
 ├─ integrations-core ─── projects (маппинг проекта), core
 ├─ tasks ─────────────── projects, governance, quality, integrations-core, access
 ├─ integrations-sync ─── integrations-core, tasks, memory
 ├─ jira/github ───────── integrations-core (+ регистрируют провайдер в registry)
 ├─ confluence ─────────── integrations-core, projects, tasks, quality (+ context/orchestrator при docs handoff)
 ├─ skills ────────────── projects, agent-adapters
 ├─ agent-adapters ────── context (текст правил)
 ├─ context ───────────── core (реестр провайдеров инструкций)
 ├─ orchestrator ──────── projects, memory, tasks, quality, skills, strategy, cycles,
 │                        governance, integrations-core
 ├─ analytics ─────────── read-capabilities перечисленных доменов (без записи)
 ├─ models/semantic ───── memory (владелец подсистемы; отдельный модуль не выделяется сейчас)
 └─ operations/admin ──── все публичные контракты (composition root)
```

Пояснения к циклам, которые нужно разорвать при миграции:
- `tasks → integrations/outbox` уже односторонний; после выделения
  `integrations-core` он сохраняется, а `pull/sync` переносятся в
  `integrations-sync`, который зависит от `tasks`, а не наоборот.
- `project.mjs → project-skills/skills` инвертируется: `Projects` отдаёт
  `project.get/path`, `Skills` сам синхронизирует проектные навыки по
  способности; `project init` вызывает `skills.syncProject` как необязательную
  способность (если модуль Skills отключён — шаг пропускается).
- `tasks → governance → memory` остаётся направленным; `Tasks` не читает
  `decisions` напрямую, а спрашивает `governance.blockingDecisions(projectId)`
  (способность), `Memory` не читает `decisions` (метрики уходят в Analytics).
- `graph/metrics` перестают читать все таблицы: Analytics вызывает read-методы
  способностей `memory.readModel`, `tasks.readModel`, `skills.list`, и т.д.
- `project.merge/rebind` не переписывает чужие таблицы напрямую: он вызывает
  `transferProject(source, target)` у каждого владельца данных (Memory, Tasks,
  Skills, Strategy, Cycles, Governance, Integrations) в одной транзакции Core.

## 3. Матрица владельцев таблиц (цель)

| Модуль | Таблицы (единственный писатель) |
| --- | --- |
| Core | `core_meta`/`meta` (namespace `core.*`), `core_migrations`, `core_modules` (если нужно), `jobs` (или Operations) |
| Access | `agents`, `agent_permissions` |
| Projects | `projects`, `integration_projects`, `integration_events`, `project_sequences` |
| History | `sessions`, `turns`, `history_fts`, `meta` в `history.db` |
| Memory | `memories`, `memory_conflicts`, `memory_claims`, `memory_versions`, `memory_events`, `memory_links`, `memory_fts`, `memory_embeddings`, `memory_operations` |
| Governance | `decisions`, `decision_options`, `drift_reports` |
| Strategy | `strategies`, `plans` |
| Cycles | `cycles` |
| Tasks | `tasks`, `task_operations`, `task_events`, `task_comments`, `task_artifacts` |
| Quality | `task_tests`, `task_checks`, `test_repairs`, `task_verifications`, `task_runs` |
| Skills | `skills`, `project_skills`, `skill_events` |
| Integrations Core | `tracker_accounts`, `tracker_projects`, `task_tracker_links`, `tracker_outbox`, `tracker_conflicts`, `tracker_events` |
| Confluence | `doc_links` |
| Jira, GitHub, Models, Context, Orchestrator, Analytics, Operations | нет собственных таблиц (только через способности) |

Примечание: в переходный период `task_tracker_links` может остаться у
Integrations Core (владелец связи), Tasks получает её только через
`integrations.linkTask/updateLink`; `Quality` владеет доказательствами
(`task_tests`, `task_runs`, ...), а изменение `tasks.revision/evidence_epoch`
делает Tasks через `tasks.applyEvidenceMeta` в той же транзакции Core.

## 4. Целевые способности (минимальный набор)

- `projects@1`: `resolve`, `get`, `bind`, `rebind`, `list`, `transferProject`.
- `access@1`: `canMemory`, `resolveAgent`.
- `memory@1`: `remember`, `recall`, `get`, `forget`, `resolve`, `claim`,
  `release`, `feedback`, `board/handoff` (или board в Orchestrator),
  `readModel`.
- `governance@1`: `createDecision`, `resolveDecision`, `reopenDecision`,
  `listDecisions`, `blockingDecisions`, `flagDrift`, `resolveDrift`.
- `quality@1`: `settings(root)`, `evaluate(taskSnapshot, evidence)`,
  `recordTest/Run/Check/Repair/Verify/Coverage/Mutation`, `upgradeQualityFile`,
  `retro/readModel`, `createReport`.
- `tasks@1`: `start`, `get`, `list`, `assign`, `setDor`, `status`, `reopen`,
  `unblock`, `complete`, `comments/artifacts`, `syncTasksFile`, `applyEvidenceMeta`.
- `skills@1`: `list/get/categories`, `draft/promote/archive`, `syncSources`,
  `syncProject`, `routerStatus/update`, `linkToAgents`.
- `integrations@1`: `accounts/bindings`, `enqueueTaskEvent` (в транзакции),
  `conflicts/resolve`, `status`, `claimOps/processOp` (sync-слой).
- `history@1`: `ingest`, `search`, `session`, `stats`.
- `context@1`: `renderInstructions(scope)`, `policyBundle`, `bootstrapTokens`.
- `analytics@1`: `graph`, `dashboard`, `retroAggregate`, `memoryMetrics` (только чтение).

Способности вызываются через `ModuleContext.capabilities.call(name, input)`.
Критичные для атомарности вызовы (например `enqueueTaskEvent`,
`remember` внутри `createDecision`) выполняются внутри общей транзакции Core
(`ctx.transaction(() => ...)`) без превращения в асинхронные события.

## 5. Скрытые функциональные зависимости (сводка)

1. **Транзакционные цепочки** (нельзя делать async): `createDecision →
   memory.remember`; `task transition → governance.blockingDecisions +
   integrations.enqueueTaskEvent`; `history ingest → projects.register`.
2. **Общие файлы/каталоги**: `.ai/quality.yml` (Quality + Projects + Tasks),
   `Reports/<ID>.md` (Quality/Tasks + Confluence docs), `AGENTS.md`/`.ai/INDEX.md`
   (Projects + Operations/agent-adapters), `.agents/skills` и `.bb/skills`
   (Skills + Projects), `.ai/integrations.yml` и `secrets.env` (Integrations),
   `policy/*.md` (Context + Operations).
3. **Общий config.json**: 15 ключей верхнего уровня, читаются разными модулями
   без валидации; `loadConfig/saveConfig` целиком заменяют файл.
4. **Переменные окружения**: `AKS_HOME` (Core), `AKS_PROJECT_ID` (фасады),
   `AKS_MCP_DISABLE` (MCP-адаптер), `AKS_OFFLINE` (Integrations),
   `AKS_ACTOR` (CLI Tasks), `AKS_EMBED_MODEL` (Models/Semantic),
   `AKS_SKILLS_REPO*` (Skills), `AKS_BB_HOME/AKS_USER_HOME` (плагин).
5. **Версии и вендоринг**: плагин проверяет `API_VERSION` регуляркой и
   содержит копию 149 файлов; текущая копия соответствует `a8eea4a`, а не HEAD
   `743d0ec`; список операций хоста (75 значений в `contract.ts`) должен
   совпадать с обработчиками `host/aks-adapter.mjs` (74 case/if) и вызовами
   `server.ts`; ручная синхронизация уже отстаёт от ядра.
6. **Права/роли**: `access.defaultPermission` для памяти; `tasks.mjs` принимает
   `role` и проверяет `verifier` вручную; `lib/role-policy.ts` задаёт наборы
   инструментов для BB; `host/aks-adapter.mjs` — отдельную таблицу разрешённых
   операций по ролям. Один источник ролей/прав должен переехать в контракт
   модулей/способностей, а BB-адаптер — только проецировать его в tools.
7. **Инструкции**: `policy.mjs` (`BOOTSTRAP`/`ROUTING`) и `lib/role-policy.ts`
   (`AKS_CORE_INSTRUCTIONS`, режимные блоки) независимы; плагин дублирует
   `aks-memory` SKILL.md и маркеры `<!-- aks:block:... -->`. Нужен реестр
   провайдеров инструкций в Context.
