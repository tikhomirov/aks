# Состав модулей

## 1. Оценка предварительного списка

| Предлагаемый модуль | Есть ли основание в коде | Решение |
| --- | --- | --- |
| **Core** | Да: `util`, `paths`, `db`, конфиг, транзакции, миграции используются всеми 48 файлами | Оставить, сделать минимальным (без доменных таблиц и доменных функций) |
| **Memory** | Да: `memory.mjs` (603), `semantic.mjs` (178), `reflect.mjs` (151), `importers.mjs` (96), таблицы `memories*`, `memory_*` | Оставить. Semantic-эмбеддинги — подсистема Memory; метрики/граф вынести в Analytics |
| **Skills** | Да: `skills.mjs` (658), `project-skills.mjs` (284), `sources.mjs` (661), `skill-categories.mjs` (124), 3 таблицы | Оставить. Зависит от Projects и Agent Adapters; проектные навыки переносятся сюда целиком |
| **Tasks** | Да: `tasks.mjs` (2 669, из них ~1 500 — качество/доказательства/отчёты) | Оставить ядро задач (CRUD, статусы, комментарии, артефакты, нумерация). Quality выделить отдельно |
| **Strategy** | Да: `strategy.mjs` (310), таблицы `strategies`, `plans`; код решений/циклов лежит там же | Оставить для стратегий и планов; `decisions`/`drift` — в Governance, циклы — в Cycles |
| **Orchestrator** | В AKS ядре есть только `board.mjs` (handoff/board) и роли задач; реальная оркестрация воркеров/режимов — в `bb-plugin-aks` (`lib/role-policy.ts` 339, ~2 300 строк `server.ts`) | Оставить, но как **BB-модуль/адаптер** поверх AKS-способностей Tasks/Projects/Skills/Memory; в ядре — только контракт ролей и доска/передачи |
| **Cycles** | Да: `startCycle/closeCycle/cycleStatus/listCycles` используют отдельную таблицу `cycles` и ссылаются на strategies/plans/tasks | Оставить отдельным модулем после Strategy; альтернатива — подмодуль Strategy, но отдельная таблица/жизненный цикл и API/CLI/MCP-группа оправдывают выделение |
| **Quality** | Да: `.ai/quality.yml`, TDD/DoD-гейты, `evidence.mjs` (185), `task_tests/task_checks/test_repairs/task_verifications/task_runs`, отчёты `Reports/<ID>.md`, `retro`, блокировки | Оставить. Граница: Quality владеет политикой качества, доказательствами и отчётами; Task-агрегат — Tasks; запись в `tasks` идёт через Tasks-способность в общей транзакции |
| **Models** | В ядре нет отдельной модели/реестра провайдеров: есть только `semantic.mjs` (command-эмбеддер) и заглушка `reflect.provider: none`; выбор LLM-моделей режимов — это BB SDK/UI в плагине | **Не выделять отдельный модуль сейчас.** `semantic` оставить подсистемой Memory; выбор моделей режимов — Orchestrator/BB-адаптер. Если позже появится несколько реальных провайдеров эмбеддингов/LLM с общим кодом, выделить `Models` как адаптерный модуль |
| **Context** | Да: `policy.mjs` (97), `bootstrap/routing`, бюджеты токенов, `projectContribution`, `renderMissingInstructionBlocks`, контекстная вкладка/статистика в плагине | Оставить как композиционный модуль без собственных бизнес-таблиц: сборка инструкций/контекста только из включённых модулей, бюджеты, policy-файлы |
| **Analytics** | Да: `graph.mjs` (439) читает таблицы 6 доменов; `memoryMetrics`, `historyStats`, `retro`, `stats`, dashboard/context-вкладки | Оставить как read-only модуль. Сначала — после появления read-способностей; собственных таблиц нет |
| **Jira** | Да: `providers/jira.mjs` (423) + Jira-специфика в `mapping.mjs`, `pull.mjs`, `sync.mjs`; таблицы трекера общие | Оставить как провайдер-модуль **после** выделения `integrations-core` (аккаунты, биндинги, outbox, конфликты, HTTP); таблицы интеграций принадлежат Integrations Core |
| **Confluence** | Да: `providers/confluence.mjs` (480), `confluence-format.mjs` (903), `docs.mjs` (1 578), таблица `doc_links` | Оставить как отдельный модуль после Integrations Core и Tasks/Quality; владеет `doc_links`, синхронизацией `report/knowledge/handoff` |

### Модули, пропущенные в предварительном списке, но подтверждённые кодом

| Модуль | Подтверждение | Решение |
| --- | --- | --- |
| **Access** (агенты и права) | `access.mjs` 199 строк, таблицы `agents`, `agent_permissions`, CLI `aks agent`, используется Memory/Tasks/CLI/MCP | Обязательный отдельный небольшой модуль |
| **Projects** (проекты, привязки, merge) | `project.mjs` 1 355 строк, `detect.mjs` 359, таблицы `projects`, `integration_projects`, `integration_events`, `project_sequences`; входят в 9 файлов | Обязательный; самый связанный доменный модуль, требует распила на identity/bindings/transfer/docs |
| **History** | `history.mjs` 825 строк, отдельная БД `history.db`, `sessions`, `turns`, `history_fts` | Обязательный отдельный модуль |
| **Governance** (решения и drift) | `governance.mjs` 246 строк, таблицы `decisions`, `decision_options`, `drift_reports`, блокировка запуска задач | Отдельный модуль; иначе размывает Memory/Strategy |
| **Integrations Core** | `integrations/{config,adapter,http,mapping,registry,snapshot,tracker,outbox,conflicts,sync,pull}.mjs` (~4 700 строк), 6 таблиц `tracker_*` | Обязательный базовый модуль для Jira/GitHub/Confluence |
| **GitHub** | `providers/github.mjs` 741 строка, зарегистрирован в `KNOWN_PROVIDERS`, доступен в CLI `tracker add --provider github` | Добавить в список (провайдер-модуль как Jira) |
| **Agent Adapters** | `agents.mjs` 172 строки: конфиги OpenCode/Claude/Codex/Pi/Hermes/BB, MCP-регистрация, установка/удаление managed-блоков | Небольшой модуль адаптеров; используется Operations/init и Skills для каталогов навыков |
| **Operations/Admin** | `init.mjs` 290, `backup.mjs` 213, `doctor.mjs` 119, `maintain.mjs` 139, `eval.mjs` 71, `timers.mjs` 165 | Композиционный/административный модуль (composition root), зависит от всех, но от него не зависят доменные модули |

Итого целевой набор: **Core, Operations, Access, Projects, History, Memory,
Governance, Strategy, Cycles, Quality, Tasks, Skills, Agent Adapters, Context,
Orchestrator, Analytics, Integrations Core, Jira, GitHub, Confluence**.
Это 20 модулей, из них 4 инфраструктурных/композиционных (Core, Operations,
Agent Adapters, Context), 14 доменных, 2 провайдера трекера (+Confluence).
Для первого этапа можно физически не разделять `integrations-core` и `jira`
до стабилизации контракта, но владельцы таблиц и способностей определяются
сразу.

## 2. Ответственность и границы модулей

### Core (обязателен, отключить нельзя)
- `paths.mjs`, `util.mjs`, низкоуровневое открытие SQLite, `transaction`,
  `PRAGMA`, миграционный журнал, версия схемы.
- Module Registry, манифесты, Dependency Resolution, Lifecycle (stage → commit
  → dispose), Capability Registry, Event Bus (post-commit), конфиг-конверт,
  реестр операций/инструментов/CLI (Tool/Operation Registry), health/ошибки.
- Не знает доменных таблиц и доменных типов. Не импортирует доменные модули.

### Operations / Admin
- `init`, `uninstall`, `doctor`, `backup/restore`, `maintain`, `eval`, `timers`,
  `stats`/`export`, CLI-хелп/версия, установка/снятие внешних unit-файлов.
- Composition root: читает манифесты включённых модулей, запускает их миграции
  в топологическом порядке, собирает команды/фоновые задачи, агрегирует
  диагностику и бэкапы. Для отключённых модулей не планирует задачи и миграции.

### Access
- `agents`, `agent_permissions`, `AGENT_ROLES`, `canMemory`.
- Единственный источник правил ролей/прав для доменных операций. BB-адаптер и
  Tasks используют способность `access.check`, а не дублируют таблицы ролей.

### Projects
- Регистрация/поиск/канонизация проектов, `code`, `domains`, `remote`,
  нормализация путей, привязки BB (`integration_projects`, `integration_events`),
  rebind/merge/prune/unarchive, нумерация проектов (`project_sequences`),
  шаблоны `AGENTS.md`/`.ai/INDEX.md`, планирование переноса данных.
- Владелец `projects`, `integration_projects`, `integration_events`,
  `project_sequences`.
- Не переписывает таблицы других модулей напрямую: `transferProject` вызывает
  способности владельцев в одной транзакции Core.

### History
- `history.db`: `sessions`, `turns`, `history_fts`; импорт OpenCode/claude-mem,
  поиск, показ сессии, статистика, курсоры ingest.
- При импорте создаёт/находит проекты через `Projects` (способность), не пишет
  `projects` SQL-ом.

### Memory
- `memories`, `memory_conflicts`, `memory_claims`, `memory_versions`,
  `memory_events`, `memory_links`, `memory_fts`, `memory_operations`,
  `memory_embeddings`.
- `remember/recall/get/forget/resolve/feedback`, handoff? (handoff/board — см.
  Orchestrator; запись handoff идёт через `memory.remember`), reflect, импорт
  markdown, семантический поиск/эмбеддинги (`models`-провайдер как подсистема),
  claim/release, конфликты памяти.
- `readModel` для Analytics/Graph вместо прямого чтения таблиц.

### Governance
- `decisions`, `decision_options`, `drift_reports`; создание решения через
  `memory.remember` (в одной транзакции), разрешение/переоткрытие, drift
  flag/resolve, `blockingDecisions(projectId)` для Tasks.

### Strategy
- `strategies`, `plans`; создание/чтение, валидация принадлежности проекту.

### Cycles
- `cycles`; старт/закрытие цикла, расчёт дельты/guardrail, stop-rule;
  проверяет связи strategy/plan/task через способности Strategy/Tasks.

### Tasks
- `tasks`, `task_operations`, `task_events`, `task_comments`, `task_artifacts`,
  `project_sequences` (совместно с Projects: числовой sequence принадлежит
  проекту, но выдаётся задачам; владелец — Projects, выдача — Tasks через
  capability).
- Старт/назначение/статусы/переоткрытие/разблокировка/завершение, докомменты/
  артефакты, `syncTasksFile`, комментарии, идемпотентность `operationId`,
  `expectedRevision`.
- Вызывает `governance.blockingDecisions`, `quality.evaluate/record*`,
  `integrations.enqueueTaskEvent`; не знает SQL чужих таблиц.

### Quality
- `.ai/quality.yml` (чтение/валидация/upgrade), TDD/DoD-политики, уровни
  качества, `evidence.mjs`, `task_tests`, `task_checks`, `test_repairs`,
  `task_verifications`, `task_runs`; отчёты `Reports/<ID>.md`, `createReport`,
  `retro`, оценка/штрафы.
- Не меняет `tasks` напрямую: возвращает решение/метаданные, Tasks применяет
  их в той же транзакции; либо Quality вызывает `tasks.applyEvidenceMeta`.

### Skills
- `skills`, `project_skills`, `skill_events`, категории/router, глобальные и
  проектные навыки, источники/git-sync, журналы, symlink-линковка в каталоги
  агентов (через Agent Adapters), `aks_skills` UI/инструмент.
- Не создаёт/не меняет проект; читает через Projects.

### Agent Adapters
- `agents.mjs`: определения OpenCode/Claude/Codex/Pi/Hermes/BB, конфиги,
  MCP-запись, managed-блоки `AGENTS.md`. Использует Context для текста правил.
- Не является доменным владельцем БД.

### Context
- `policy.mjs`: bootstrap/routing, лимиты токенов; сборка инструкций из
  зарегистрированных провайдеров включённых модулей; дедупликация блоков
  (`aks:block:*`), проектные/режимные вклады; бюджеты recall/history.
- Не хранит бизнес-данные; отключённый модуль не даёт вклад.

### Orchestrator
- В ядре: контракт ролей/режимов, `board.mjs` (handoff/taskBoard), способность
  планирования/координации.
- В BB-плагине: `role-policy.ts`, `message.dispatch`, spawn/wait/output/send/list
  воркеров, `aks_mode_enter`, режимные инструкции, настройка моделей по
  режимам (BB-специфика, не модели AKS Core). Зависит от Tasks/Quality/Projects/
  Skills/Strategy/Cycles/Governance/Integrations через их способности.

### Analytics
- Только чтение: `graph.mjs`, `memoryMetrics`, `historyStats`, сводки dashboard/
  context/retro; собственных таблиц нет. Вызывает read-способности доменов.
  Отключение Analytics не влияет на запись и данные.

### Integrations Core
- `config`, `adapter`, `http`, `mapping`, `registry`, `snapshot`, `tracker`,
  `outbox`, `conflicts`, `sync/pull` (общая часть).
- Владелец `tracker_accounts`, `tracker_projects`, `task_tracker_links`,
  `tracker_outbox`, `tracker_conflicts`, `tracker_events`, `secrets.env`
  (только ссылки/резолв, значения не логируются).
- Не импортирует Tasks: `enqueueTaskEvent` принимает снимок задачи/события от
  Tasks; `sync/pull` — отдельный слой `integrations-sync`, зависящий от Tasks.

### Jira / GitHub / Confluence
- Jira (`providers/jira.mjs`): Jira REST v2 adapter, статусы/переходы/поля.
- GitHub (`providers/github.mjs`): GitHub adapter, auth/app/JWT/installation.
- Confluence (`providers/confluence.mjs`, `confluence-format.mjs`, `docs.mjs`):
  doc sync report/knowledge/handoff, `doc_links`, HTML↔Markdown-конвертация.
- Все три регистрируют провайдера в `integrations-core`; собственных таблиц
  Jira/GitHub не имеют. Confluence владеет `doc_links`.

## 3. Инструменты, команды, UI и фоновые задачи по модулям

### MCP-инструменты AKS (14)
См. [AUDIT.md §4](AUDIT.md#4-владельцы-mcp-tools): Memory (3), History (1),
Skills (5), Strategy (2), Cycles (1), Governance (1), Orchestrator (1:
`task_board`).

### Agent tools плагина (39)
- **Memory**: `aks_recall`, `aks_remember`, `aks_get`
- **History**: `aks_history`
- **Skills**: `aks_skills`, `aks_project_skills_sync`
- **Projects**: `aks_project_status`, `aks_project_reconcile`, `aks_project_adopt`
- **Tasks**: `aks_task_start`, `aks_task_set_dor`, `aks_task_report`,
  `aks_task_get`, `aks_task_list`, `aks_task_assign`, `aks_task_unblock`,
  `aks_task_reopen`, `aks_task_done`
- **Quality**: `aks_tdd_status`, `aks_task_record_test`, `aks_task_run`,
  `aks_task_check`, `aks_task_repair`, `aks_task_verify`, `aks_task_metrics`,
  `aks_retro`
- **Strategy**: `aks_strategy`, `aks_plan`
- **Cycles**: `aks_cycle`
- **Governance**: `aks_decision`
- **Integrations**: `aks_tracker_status`, `aks_tracker_sync`,
  `aks_tracker_resolve_conflict`
- **Orchestrator**: `aks_mode_enter`, `aks_spawn_worker`, `aks_worker_wait`,
  `aks_worker_output`, `aks_worker_send`, `aks_worker_list`

### RPC плагина (35)
- Плагин-инфраструктура: `activation_status`, `activation_refresh`,
  `settings_update`, `dashboard`
- Orchestrator: `aks_mode_defaults_update`, `aks_thread_state`,
  `aks_thread_mode`, `aks_thread_pending_state`, `aks_thread_pending_mode`,
  `aks_worker_execution`
- Projects: `projects_binding`, `project_state`, `project_adopt`
- Skills: `skills_router_update`, `skills_sync`, `skills_transition`,
  `skills_draft`, `project_skills_sync`, `project_skills_transition`
- Memory/Semantic: `semantic_status`, `semantic_update`, `semantic_reindex`
- Analytics: `graph`
- Strategy/Cycles/Governance: `planning_state`, `planning_action`
- Integrations: `tracker_status`, `tracker_conflicts`, `tracker_sync`,
  `tracker_test`, `tracker_resolve`, `tracker_bind`, `tracker_account_add`
- Tasks: `numbering_get`, `numbering_set`

### UI-вкладки плагина (12)
`overview` → Analytics/dashboard shell; `projects` → Projects; `tasks` → Tasks+
Quality; `strategy` → Strategy/Cycles/Governance; `integrations` → Integrations
(Jira/GitHub/Confluence); `prompts` → плагин-адаптер истории промптов BB;
`memory` → Memory; `cloud` (граф) → Analytics; `skills` → Skills; `context` →
Context+Analytics; `modes` → Orchestrator; `settings` → Core/settings shell+
секции модулей (`SemanticSettings` → Memory, model defaults → Orchestrator).

### Фоновые задачи
| Задача | Модуль |
| --- | --- |
| `aks-capture`, `ingest --all` | History |
| `aks-reflect` | Memory |
| `aks-maintain` | Operations |
| `aks-curator` | Skills |
| `aks-backup`, `aks-doctor` | Operations |
| `aks-tracker-sync`, `tracker_sync_worker` | Integrations (sync) |
| activation loop плагина | Operations/плагин-инфраструктура |
| `aks-project-reconcile` | Projects |
| publish `dashboard-changed` / realtime | Analytics/UI shell плагина |
| `message.dispatch` / воркеры | Orchestrator |

## 4. Сложность и риски извлечения

Оценка: S — до 300 строк/простой контракт, M — 300–1 000, L — 1 000–2 000,
XL — >2 000 или много связей. Риск — вероятность регрессии поведения/данных.

| Модуль | Объём (строк) | Сложность | Риск | Главные риски |
| --- | ---: | --- | --- | --- |
| Core | ~550 (`util`, `paths`, `db`) + новые реестры | M | Средний | миграции/совместимость схемы, границы БД |
| Access | 199 | S | Низкий | дублирование ролей с Tasks/BB |
| History | 825 + ingestion | M | Средний | внешние файлы OpenCode/claude-mem, запись `projects` |
| Projects | 1 714 (`project`, `detect`) | XL | Высокий | god-module, merge/rebind всех таблиц, файлы/docs/quality |
| Memory | ~1 200 с reflect/import/semantic | L | Средний | скрытые вызовы access/project/history; идемпотентность |
| Governance | 246 | S | Низкий | транзакция `createDecision → remember` |
| Strategy | ~150 (выделение из 310) | S | Низкий | раздел файла без изменения ответов |
| Cycles | ~160 | S | Низкий | SQL-проверка связей, stop-rule |
| Quality | ~1 500 (выделение из `tasks`) | XL | Высокий | общая транзакция с `tasks`, ревизии/epoch, отчёты |
| Tasks | ~1 500 остатка `tasks` | XL | Очень высокий | 2 669 строк, таблицы, гейты, outbox, API/CLI/BB |
| Skills | ~1 730 (`skills`, `project-skills`, `sources`, `categories`) | L | Средний-высокий | git-сеть, symlink-файлы, router, категории |
| Agent Adapters | 172 | S | Низкий | запись в конфиги пользователя/AGENTS.md |
| Context | 97 + инструкции плагина | M | Средний | дедупликация блоков, бюджеты токенов |
| Orchestrator | ~2 500 в плагине | XL | Высокий | BB SDK/thread metadata/воркеры/режимы |
| Analytics | 439 + метрики | M | Низкий-средний | сейчас прямые SQL ко всем таблицам |
| Integrations Core | ~3 000 | XL | Высокий | HTTP/секреты/outbox/idempotency/контракты БД |
| Jira | ~600 с Jira-маппингом | M | Средний-высокий | разделение Jira-специфики в `pull/sync` |
| GitHub | 741 | M | Средний | auth github-app, API-специфика |
| Confluence | ~2 900 (`docs`+format+provider) | XL | Высокий | HTML↔Markdown, doc-links, файлы/report/handoff |
| Operations | ~880 + CLI-сборка | L | Средний | init/doctor/backup/timers должны знать манифесты |
