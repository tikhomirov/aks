# Аудит AKS и BB-плагина

Дата: 2026-12-21. Состояние исходников на момент аудита:
`/home/alex/Projects/aks` — `743d0ecfe2be6b3b5279a9a5bea111004420fc07`,
`/home/alex/Projects/bb-plugin-aks` — `c023c4a9906b9812a17994d86baff266b305149c`.
Исходный код не изменялся; добавлены только документы.

Обозначения:
- **AKS** — standalone-ядро `@tikhomirov/aks` (`src/aks/**`, 48 `.mjs`, ~24 945 строк, `tests/aks/**`, 30 тестовых файлов).
- **Плагин** — `bb-plugin-aks` (`server.ts` 7 198 строк, `app.tsx` 5 474, `host/aks-adapter.mjs` 2 846, `lib/**`).
- В плагине вендорена копия AKS: `vendor/aks-core.json` содержит 149 файлов,
  источник `tikhomirov/aks@a8eea4a4ad9714a9f4b1c297013829021739de13`,
  `apiVersion: 1`. Текущий `aks` HEAD новее вендоренной копии (есть расхождение версий,
  см. [COMPATIBILITY.md](COMPATIBILITY.md)).

## 1. Фактический граф импортов

Статический граф относительных импортов AKS: **48 файлов, 204 ребра** (включая реэкспорты
и импорт шаблонов/схем через `new URL`). Основные хабы по числу входящих импортов:

| Файл | Входящих | Исходящих | Роль |
| --- | ---: | ---: | --- |
| `util.mjs` | 37 | 0 | примитивы |
| `paths.mjs` | 21 | 0 | пути/каталоги |
| `db.mjs` | 20 | 2 | SQLite, конфиг, миграции |
| `project.mjs` | 9 | 5 | проекты, шаблоны, качество, merge |
| `memory.mjs` | 8 | 5 | память |
| `integrations/config.mjs` | 7 | 3 | настройки/секреты трекеров |
| `integrations/mapping.mjs` | 7 | 0 | маппинг статусов/полей |
| `integrations/adapter.mjs` | 6 | 0 | контракты адаптеров |
| `skills.mjs` | 6 | 4 | навыки |
| `integrations/registry.mjs` | 5 | 8 | фабрика адаптеров |
| `tasks.mjs` | 4 | 6 | задачи + качество + отчёты + outbox |
| `api.mjs` | 0 | 14 | публичный фасад |
| `cli.mjs` | 0 | 32 | CLI-монолит |
| `mcp.mjs` | 1 | 10 | MCP-фасад |
| `integrations/pull.mjs` | 1 | 10 | pull-монолит трекера |
| `integrations/sync.mjs` | 1 | 10 | sync-монолит трекера |

Полный список рёбер — в [DEPENDENCIES.md](DEPENDENCIES.md). Модулей-пакетов нет:
всё лежит в одном каталоге `src/aks`, интеграции — в `src/aks/integrations`.
Плагин импортирует ядро двумя способами: статически в `host/aks-adapter.mjs`
(напрямую из `./src/aks/*`) и через `vendor/aks-core.json` в `lib/runtime.ts`.

## 2. Циклические зависимости

Статических циклов на уровне ES-модулей AKS **не найдено** (SCC-анализ дал 48
компонент размера 1). Однако есть скрытые логические циклы и циклы ответственности:

- `project.mjs` ↔ `project-skills.mjs`/`skills.mjs`: проект вызывает синхронизацию
  навыков при init/status, а навыки читают проект и его путь из БД.
- `tasks.mjs` → `governance.mjs` (блокирующие решения) → `memory.mjs` (создаёт
  memory-запись решения) → `project.mjs`/`access.mjs`; обратно `tasks` читает
  `memories`/`decisions` через отчётность и `retro`.
- `tasks.mjs` → `integrations/outbox.mjs` (синхронно пишет outbox в транзакции
  задачи), а `integrations/pull.mjs` → `memory.mjs`/`tasks.mjs` (импорт и
  обновление задач).
- `project.mjs` знает таблицы и колонки всех доменных модулей: merge/rebind
  перечисляет `strategies`, `plans`, `cycles`, `decisions`, `drift_reports`,
  `memory_conflicts`, `project_skills`, `tracker_projects`, ссылки и очередь.
- `graph.mjs` и `semantic.mjs:memoryMetrics` читают таблицы Memory, Tasks,
  Skills, Strategy, Cycles, Governance напрямую.
- В плагине: `server.ts` → `contract.ts` → `lib/runtime.ts` → `vendor/aks-core.json`
  → `host/aks-adapter.mjs` → снова вендоренный AKS; UI (`app.tsx`) импортирует типы
  и константы из `server.ts` и `lib/role-policy.ts`, то есть клиентская сборка
  тянет серверный модуль (только типы/константы, но граница размыта).
- В плагине повторены одни и те же перечни операций: `contract.ts` (z.enum),
  `lib/runtime.ts` (union), `server.ts` (вызовы), `host/aks-adapter.mjs`
  (`switch` и таблица ролей), `app.tsx` (RPC). Это не статический цикл, но
  цикл сопровождения и источник дрейфа контракта.

## 3. Владельцы таблиц SQLite

БД `aks.db` (43 таблицы/виртуальные таблицы из `schema.sql`) и `history.db`
(4: `meta`, `sessions`, `turns`, `history_fts` из `history-schema.sql`).
Таблица `meta` существует независимо в каждой БД. Фактические владельцы по коду:

| Таблицы | Кто читает/пишет сейчас | Целевой владелец |
| --- | --- | --- |
| `meta` (memory DB) | `db`, `paths`, `cli`, `graph`, `history`, `init`, `skills`, `sources`, `timers`, `integrations/*` и др. | Core (namespaced keys) |
| `meta` (history DB) | `history`, `reflect` | History |
| `integration_projects`, `integration_events` | `api`, `project`, `history` (события) | Projects |
| `projects` | `project`, `api`, `cli`, `memory`, `tasks`, `skills`, `history`, `graph`, `integrations/*`, `eval`, `policy` | Projects |
| `project_sequences`, `tasks`, `task_tests`, `task_checks`, `test_repairs`, `task_verifications`, `task_runs`, `task_operations`, `task_events`, `task_comments`, `task_artifacts` | `tasks.mjs` (почти всё), `doctor`, `graph`, `project`, `integrations/outbox`, `pull`, `sync`, `conflicts`, `docs` | Tasks / Quality (см. границу ниже) |
| `memories`, `memory_conflicts`, `memory_claims`, `memory_versions`, `memory_events`, `memory_links`, `memory_embeddings`, `memory_fts`, `memory_operations` | `memory`, `access`, `semantic`, `governance`, `board`, `project`, `maintain`, `graph`, `reflect`, `integrations/pull` | Memory |
| `agents`, `agent_permissions` | `access`, `cli`, `doctor`, `graph`, `init`, `mcp`, `project`, `paths` (только config) | Access |
| `decisions`, `decision_options`, `drift_reports` | `governance`, `memory` (метрики), `graph`, `semantic`, `policy`, `project`, `tasks` (блокировки) | Governance |
| `strategies`, `plans`, `cycles` | `strategy.mjs`, `cli`, `mcp`, `graph`, `project` | Strategy / Cycles |
| `skills`, `project_skills`, `skill_events` | `skills`, `sources`, `project-skills`, `project`, `maintain`, `graph`, `semantic`, `reflect`, `doctor`, `detect`, `init`, `paths`, `policy`, `timers`, `mcp`, `cli` | Skills |
| `jobs` | `db.recordJob`, `cli`, `integrations/sync` | Core / Operations |
| `tracker_accounts`, `tracker_projects`, `task_tracker_links`, `tracker_outbox`, `tracker_conflicts`, `tracker_events` | `integrations/{tracker,outbox,conflicts,sync,pull,docs,config,registry}`, `tasks`, `project`, `graph` | Integrations Core (провайдеры без таблиц; `task_tracker_links` — связка Tasks↔Integrations) |
| `doc_links` | `integrations/docs`, `cli` | Confluence |
| `sessions`, `turns`, `history_fts` | `history`, `reflect`, `doctor`, `project`, `init`, `cli`, `timers` | History |

Скрытые зависимости владения: `project.mjs` массово переписывает чужие таблицы
(`compare projectScopedCounts`, `moveProjectScoped`, `mergeProjects`), `governance`
и `tasks` пишут `memory_events`, `memory` и `semantic` читают `decisions`/`drift_reports`,
`tasks.recordEvent` синхронно пишет `tracker_outbox`. Правила «одна таблица — один
владелец» сейчас нет.

## 4. Владельцы MCP tools

В `mcp.mjs` 14 инструментов:

| Инструмент | Владелец |
| --- | --- |
| `memory_recall`, `memory_get`, `memory_remember` | Memory |
| `history_search` | History |
| `skills_categories`, `skills_list`, `skills_search`, `skills_get`, `skills_learn` | Skills |
| `task_board` | Orchestrator (совместная доска/передачи) |
| `strategy`, `plan` | Strategy |
| `cycle` | Cycles |
| `decision` | Governance |

MCP-сервер целиком отключается `AKS_MCP_DISABLE=1/true`. В плагине `server.ts`
регистрирует 39 agent tools (`aks_*`). Их владельцы:

- Memory: `aks_recall`, `aks_remember`, `aks_get`.
- History: `aks_history`.
- Skills: `aks_skills`, `aks_project_skills_sync`.
- Projects: `aks_project_status`, `aks_project_reconcile`, `aks_project_adopt`.
- Tasks: `aks_task_start`, `aks_task_set_dor`, `aks_task_report`, `aks_task_get`,
  `aks_task_list`, `aks_task_assign`, `aks_task_unblock`, `aks_task_reopen`,
  `aks_task_done`.
- Quality: `aks_tdd_status`, `aks_task_record_test` (legacy claim), `aks_task_run`,
  `aks_task_check` (legacy claim), `aks_task_repair`, `aks_task_verify`,
  `aks_task_metrics`, `aks_retro`.
- Strategy: `aks_strategy`, `aks_plan`.
- Cycles: `aks_cycle`.
- Governance: `aks_decision`.
- Integrations: `aks_tracker_status`, `aks_tracker_sync`, `aks_tracker_resolve_conflict`.
- Orchestrator: `aks_mode_enter`, `aks_spawn_worker`, `aks_worker_wait`,
  `aks_worker_output`, `aks_worker_send`, `aks_worker_list`.

Дублирования схем и прав доступа: `contract.ts` (z.enum операций),
`lib/runtime.ts` (union `KnowledgeRequest`), `host/aks-adapter.mjs` (таблица
`ROLE_OPERATION_POLICY` и 74 обработчика) и `server.ts` (zod-параметры и проверка
режима) поддерживаются вручную.

## 5. Владельцы CLI-команд

Публичное ядро: 47 верхнеуровневых команд в `cli.mjs` (2 772 строки), один файл-
диспетчер. Группировка по владельцам:

| Владелец | Команды/подкоманды |
| --- | --- |
| Core/Operations | `help`, `version`, `mcp`, `init`, `doctor`, `backup [restore]`, `timers`, `eval`, `maintain`, `selftest`, `uninstall`, `stats`, `export` |
| Access | `agent list/register/grant/revoke` |
| Projects | `project init/list/current/info/status/rebind/unarchive/merge/prune-legacy/prune-noise/numbering`, `project skills` (Skills), `project quality` (Quality) |
| Memory | `remember`, `recall`, `get`, `forget`, `resolve`, `feedback`, `claim`, `release`, `conflicts`, `memory metrics`, `semantic status/reindex`, `reflect`, `import markdown`, `import claude-mem` |
| Orchestrator | `handoff`, `board` |
| History | `history`, `session`, `ingest` |
| Governance | `decision`, `drift` |
| Strategy | `strategy`, `plan` |
| Cycles | `cycle` |
| Skills | `skills list/categories/category/router/search/sync/sources/learn/promote/archive/audit/curate`, `project skills list/show/draft/promote/archive/sync/link` |
| Tasks | `task start/assign/list/show/status/done/reopen/unblock/set-dor/report/comment/artifact/sync` |
| Quality | `task verify`, `test record/repair/coverage/mutation/status`, `check record/status`, `retro`, `project quality [--upgrade]` |
| Context | `policy print/sync` |
| Analytics | `graph`, (частично `stats`, `memory metrics`, `retro`) |
| Integrations | `tracker add/list/remove/test/bind/status/log/retry/doctor/sync/import/conflicts/resolve` (+ провайдеры Jira/GitHub) |
| Confluence | `docs bind/push/pull/status` |

Плагин регистрирует CLI-неймспейс `bb aks` с 17 командами: `status`, `remember`,
`recall`, `history`, `get`, `forget`, `tdd-status`, `task`, `test`, `check`,
`retro`, `strategy`, `plan`, `cycle`, `decision`, `project`, `skills`.
Они вызывают хост через строковую операцию и дублируют логику форматирования и
разбора аргументов с `cli.mjs`.

## 6. Фоновые процессы

AKS (systemd user/cron через `timers.mjs`, 7 задач):

| Задача | Команда | Владелец |
| --- | --- | --- |
| `aks-capture` | `ingest --all` | History |
| `aks-reflect` | `reflect` | Memory |
| `aks-maintain` | `maintain` | Operations (Memory/History) |
| `aks-curator` | `skills curate` | Skills |
| `aks-backup` | `backup` | Operations |
| `aks-doctor` | `doctor --quiet` | Operations |
| `aks-tracker-sync` | `tracker sync --direction both --drain-jobs ...` | Integrations |

Плагин:

- `bb.background.service("activation")` — цикл активации/проверки раз в 60 секунд;
- `bb.background.schedule("aks-project-reconcile", "*/5 * * * *")` — авто-починка
  привязок/дублей проектов;
- in-process цепочка `queueTrackerSyncWorker()` — дренаж `tracker_sync_worker`
  (вызывается при активации и после постановки sync);
- `bb.experimental_hooks.on("message.dispatch")` — перехват `«используй AKS»`/`/aks`
  и запуск/wait воркеров;
- `setTimeout` на 1.5 с для публикации `dashboard-changed`, подписки на
  `project:changed`/`thread:changed`;
- периодический 60-секундный таймер живёт внутри activation service.

Все фоновые задачи в модульной системе должны регистрироваться через манифест
модуля и не запускаться/не устанавливаться для отключённого модуля (см.
[MODULE-CONTRACT.md](MODULE-CONTRACT.md)).

## 7. Настройки

AKS: единый `~/.config/aks/config.json` (`DEFAULT_CONFIG` в `db.mjs`) с ключами
`version`, `language`, `projectsRoot`, `retentionDays`, `recall`, `history`,
`reflect`, `semantic`, `activeSkills`, `privatePatterns`, `claudeMem`, `agents`,
`trackers`, `skillsRouter`, `offline`, `mcp`. Секреты трекеров — отдельный
`secrets.env` (0600), имя переменной/файла в `tracker_accounts.secret_ref`.
Переменные окружения: `AKS_HOME`, `AKS_ACTOR`, `AKS_OFFLINE`, `AKS_PROJECT_ID`,
`AKS_MCP_DISABLE`, `AKS_EMBED_MODEL`, `AKS_SKILLS_REPO`,
`AKS_SKILLS_REPO_URL`; в плагине также `AKS_BB_HOME`, `AKS_USER_HOME`,
`AKS_SOURCE_SHA`.

Проблемы: нет владельца ключей/валидации (кроме отдельных мест), `loadConfig`
смешивает все домены, `saveConfig` перезаписывает файл целиком, модули читают
`config.*` напрямую и знают чужие поля (`skillsRouter`, `semantic`, `trackers`,
`agents`), а плагин хранит часть состояния отдельно от AKS: BB settings
(`autoDisableConflicts`, `extraConflictingPlugins`, `memoryHostId`, `aksHome`,
`mirrorBbTasks`, `autoHealProjects`, `skillsRouterEnabled`), BB KV
(`activation`, `mode-execution-defaults`, `pending-modes:<projectId>`,
`mirror:tracker:*`, `mirror:task:*`, spawn attempts) и thread metadata
(`aksMode`, `aksRole`, `aksTaskId`, `aksSpawnAttemptKey`).

## 8. `app.tsx` и `server.ts` плагина

- `server.ts` — 7 198 строк: zod-схемы и 35 RPC-методов (`rpcContract`),
  активация/конфликты, привязка проектов, dashboard/промпты, skills UI,
  planning/strategy/cycles, tracker RPC и mirror в BB Tasks, регистрация 39
  agent tools, инструкции по режимам, запуск воркеров, CLI `bb aks`,
  background service/schedule. Один файл одновременно является контрактом,
  контроллером, доменной логикой адаптера и UI-бэкендом.
- `app.tsx` — 5 474 строки: статический список 12 вкладок (`overview`,
  `projects`, `tasks`, `strategy`, `integrations`, `prompts`, `memory`, `cloud`,
  `skills`, `context`, `modes`, `settings`) и монолитный компонент `AKSApp`.
  UI напрямую импортирует типы и константы из `server.ts` и `lib/role-policy.ts`.
  Контракт RPC описан в `server.ts`, `contract.ts` отвечает только за
  host-RPC (`prepare`/`knowledge`), а `app.tsx` использует `useRpc` по
  `rpcContract`.
- Плагин не поддерживает включение/отключение частей UI: список вкладок и
  RPC статичны. Для модульной системы UI должен строиться по дескрипторам
  включённых модулей, а RPC/валидаторы — по единому реестру операций.

## 9. Скрытые зависимости между функциями

1. **Сырой `db` как общий контракт.** Доменные модули принимают `db` и сами
   выполняют SQL к чужим таблицам; прав/изоляция/валидация проектов повторяются
   в `api.mjs`, `cli.mjs`, `mcp.mjs` и `host/aks-adapter.mjs`.
2. **Таблицы как неявные API.** `project.merge/rebind` перечисляет таблицы;
   `graph` и `metrics` читают все домены; `tasks` пишет `memory_events` (через
   `memory`/`governance`) и `tracker_outbox`; `history.ingest` создаёт проекты
   через `registerProject`.
3. **Файловая система как общий канал.** `.ai/quality.yml`, `Reports/<ID>.md`,
   `AGENTS.md`, `.ai/INDEX.md`, `.ai/HANDOFF`, `.agents/skills`, `.bb/skills`,
   `Memory/`, `.ai/integrations.yml`, `~/.config/aks/secrets.env`, policy-файлы
   и systemd units читаются/пишутся несколькими модулями.
4. **Общий `config.json` и глобальные env.** Модули читают чужие ключи;
   `AKS_HOME` влияет на все пути; `AKS_PROJECT_ID`/`AKS_MCP_DISABLE` меняют
   поведение фасадов.
5. **Порядок и идемпотентность операций.** `operationId` реализован отдельно
   для memory (`memory_operations`) и tasks (`task_operations`/хэш контекста в
   `api.mjs`); повторение логики idempotency в адаптерах плагина.
6. **Роли и права.** `access.mjs` — единственный владелец `canMemory` для памяти,
   но блокировки/проверки ролей задач и BB-режимов живут в `api.mjs`,
   `tasks.mjs`, `role-policy.ts` и `host/aks-adapter.mjs` (четыре источника).
   В `host/aks-adapter.mjs` таблица `ROLE_OPERATION_POLICY` дублирует
   `lib/role-policy.ts` и `contract.ts`.
7. **Транзакции через границы.** `tasks.recordEvent` вызывает
   `integrations/outbox.enqueueTrackerEvent` внутри транзакции задачи;
   `governance.createDecision` вызывает `memory.remember` в `transaction(db)`;
   `history.ingest` пишет `projects` через `transaction(memoryDb)`. Разрывать
   это на асинхронные события без сохранения атомарности нельзя.
8. **Версии/вендоринг.** Плагин копирует исходники ядра в JSON и материализует
   их на хосте; `API_VERSION` проверяется regex-ом, а список операций знает
   только вендоренная версия. Текущая копия (sha `a8eea4a`, apiVersion 1)
   старше HEAD `aks` (`743d0ec`); README плагина уже упоминает версию SDK
   `0.6.313+`, а `package.json` — `>=0.6.255` (несогласованность манифеста).

## 10. Ограничения BB SDK для модульной системы

Проверено по коду и документации BB (`docs/plugin-sdk-framework/authoring.md`,
`native-loader.md`, `packages/plugin-build`, `packages/plugin-sdk`):

- Единица установки/включения/переключения в BB — **один плагин** с одним
  манифестом `package.json` (`bb.server`, `bb.app`, `bb.host`, `bb.skills[]`).
  Вложенных «под-плагинов» в манифесте нет. Внутри одного плагина модульность —
  только внутренняя, силами AKS Core/Module Registry.
- У плагина один `server.ts` (backend), один `app.tsx` (UI) и один `host.ts`
  (host-entry). Нельзя зарегистрировать несколько host-entry или отдельные
  server/app на модуль в рамках одного пакета.
- `bb plugin build` статически собирает entry-граф esbuild; динамическая
  подгрузка отдельных ESM-модулей из плагина не является публичным механизмом.
  Динамика возможна только в дочернем рантайме AKS, который плагин
  материализует из `vendor/aks-core.json` и запускает как процесс (сейчас —
  один `aks-adapter.mjs` на запрос).
- Контракт host↔server задаётся `defineRpcContract` в `contract.ts`; сейчас там
  два метода `prepare` и `knowledge`, а перечень операций — один большой
  `z.enum`. Расширять его можно обратносовместимо (новые необязательные
  поля/операции), но одна версия контракта живёт в одном пакете.
- Агентские инструменты (`bb.agents.registerTool`), инструкции
  (`bb.agents.configure`, `bb.agents.contributeInstructions`) и скиллы
  (`skills` манифеста) регистрируются плагином целиком; отключение плагина
  снимает всё сразу. Чтобы отключать только модуль, плагин сам должен не
  регистрировать его tools/instructions/jobs и фильтровать скиллы/подсказки.
- Фоновые задачи: `bb.background.service` и `bb.background.schedule` принадлежат
  плагину и живут, пока плагин включён. Модульный job должен проверять
  включён ли модуль или регистрироваться/останавливаться динамически.
- Настройки: `bb.settings.define` — одно пространство ключей плагина (без
  вложенных схем модулей). Модульные настройки придётся валидировать внутри
  сервера или вводить namespaced-ключи, сохраняя существующие ключи для
  обратной совместимости.
- BB KV (`bb.storage.kv`) и thread metadata — отдельное хранилище плагина, не
  входит в AKS `aks.db` и не покрывается `aks backup`. При разделении на
  несколько BB-плагинов состояние каждого плагина будет своим; общий доступ
  возможен только через RPC/события, а не через прямые импорты.
- `@get-bb/plugin-sdk/next` (Context plugins, preview в 0.6.313) даёт
  `definePlugin` с `inject/provide`, `ctx.provide`, событиями и раздельными
  рантаймами, но в `bb-plugin-aks` заявлен floor `0.6.255` и используется
  legacy API (`bb.settings`, `bb.hosts`, `bb.agents`, `bb.rpc`,
  `bb.background`, `bb.cli`). Переход на experimental Next API сейчас повысит
  floor и риск; для внутренней модульности достаточно собственного реестра в
  AKS Core, а не Context-плагинов BB.
- Следствие: **отдельные BB-плагины для Memory/Skills/Jira/Confluence возможны
  только как самостоятельные пакеты** (свой манифест, server/app/host, свои
  настройки/KV и, при необходимости, общий AKS-рантайм/БД на хосте). Внутри
  одного пакета `bb-plugin-aks` модули должны быть внутренними и иметь
  собственный manifest/lifecycle в AKS Core.
