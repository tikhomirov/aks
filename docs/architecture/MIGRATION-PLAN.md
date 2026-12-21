# План миграции на модульную архитектуру

Статус: проект. **Реализацию не начинать до завершения стабилизации**:
фиксации публичных контрактов, базовых golden-тестов и согласования границ
модулей/владения таблицами. Настоящий документ — план, не разрешение на
изменение кода.

Принцип порядка: сначала низкорисковые и базовые модули (без пользовательского
поведения), затем доменные, затем самые связанные (`Tasks`/`Quality`,
`Integrations`/`Confluence`) и адаптеры (`Orchestrator`, UI плагина).
Каждый шаг сохраняет все текущие поверхности и данные и может быть остановлен
без потери данных.

## Этап 0. Стабилизация контрактов (до кода)

1. Утвердить этот пакет документов и ADR; заморозить список модулей и
   владельцев таблиц ([DEPENDENCIES.md §3](DEPENDENCIES.md#3-матрица-владельцев-таблиц-цель)).
2. Зафиксировать golden-снимки:
   - 47 CLI-команд: имена, флаги, JSON-поля, коды выхода, ключевые текстовые
     строки;
   - 14 MCP tools: `tools/list` (имена, `inputSchema`) и примеры ответов;
   - 66 методов `createKnowledgeStore` (`API_VERSION=1`);
   - 39 BB agent tools, 35 RPC-методов, 17 CLI `bb aks`, 12 вкладок UI,
     `hostContract`;
   - схема БД (`schema.sql`, `history-schema.sql`) и тестовая БД со старыми
     данными/колонками.
3. Зафиксировать тест-базу: `make test` ядра (`node --test`), тесты плагина
   (`vitest`), `npm run typecheck`, `npm run build`, `npm run check`.
4. Согласовать правила:
   - любой модуль читает/пишет только свои таблицы (через способности);
   - критические межмодульные записи идут в одной транзакции Core;
   - Event Bus — только post-commit;
   - отключённый модуль не даёт tools/instructions/jobs/UI, данные сохраняются.
5. Решить спорные вопросы до старта:
   - где живёт `Projects` (ядро) и как он переносит данные при merge/rebind;
   - кто владеет `project_sequences` (Projects, выдача Tasks) и
     `task_tracker_links` (Integrations Core);
   - остаётся ли `board/handoff` в ядре (Orchestrator) или уходит в BB-слой;
   - какие модули обязательны (Core, Access, Projects, Memory?, Tasks?) и
     какие можно отключать.

Критерий выхода: подписанный контракт и зелёные golden-тесты на текущем коде.
Реализация не начинается, пока этап 0 не завершён.

## Этап 1. Core-каркас без изменения поведения

Цель: выделить инфраструктуру и реестры, оставив текущие функции на месте.

1. Разложить существующие `paths.mjs`, `util.mjs`, `db.mjs` в `core`:
   открытие БД, транзакции/savepoint, атомарная запись, конфиг-конверт,
   журнал миграций (`core_migrations`), namespaced `meta`.
2. Ввести Module Registry + манифесты (пока модуль-«обёртка» на каждый
   существующий файл/группу), Dependency Resolution, Capability Registry,
   Event Bus (только post-commit), Tool Registry (дескрипторы могут быть
   переходными, пока обработчики остаются в `cli.mjs`/`mcp.mjs`/`api.mjs`).
3. Включить runtime-guard таблиц в dev/test и тест на дубли владельцев/команд.
4. Перевести `schema.sql` на `core` + фрагменты таблиц по будущим модулям
   (физически можно оставить один файл, но объявить `tables` в манифестах).
5. Базовая проверка совместимости: golden-тесты CLI/MCP/API/DB зелёные,
   внешне ничего не изменилось.

Риск: средний (миграции/конфиг). Откат: реестры/манифесты необязательны для
старых путей до включения guard; БД только добавляет журнал миграций.

## Этап 2. Низкорисковые доменные модули

Порядок:

1. **Access** (`access.mjs`): таблицы `agents`, `agent_permissions`, CLI
   `agent`, способность `access.check/canMemory`. Зависимостей почти нет.
2. **History** (`history.mjs`, `history-schema.sql`): отдельная БД, ingest,
   поиск, сессия, stats; запись `projects` заменить вызовом способности
   Projects. Вынести `reflect`/`importers` пока в Memory-заготовку или
   оставить в History до этапа Memory.
3. **Projects** (`project.mjs`, `detect.mjs`, шаблоны): сначала разделить
   файл на части: identity/paths/detect, bindings/merge/rebind, docs/templates,
   quality-файл (последний — в Quality). `project.mjs` перестаёт импортировать
   `project-skills` и вызывает `skills.syncProject` как необязательную
   способность. `merge/rebind` используют `transferProject` владельцев;
   на переходный период допустим реестр «переносчиков» (callback от каждого
   модуля), но не прямые SQL по чужим таблицам.
4. **Quality** как библиотека/политика: вынести из `tasks.mjs` и
   `project.mjs` чтение/валидацию/upgrade `.ai/quality.yml`, правила TDD/DoD,
   `evidence.mjs`, расчёт гейтов/ретро. Сначала без переноса таблиц
   доказательств — определить контракт `evaluate/record` и вызывать его из
   Tasks; затем перенести владение таблицами `task_tests/task_checks/
   test_repairs/task_verifications/task_runs`.
5. **Governance** (`governance.mjs`): таблицы решений/drift, способность
   `blockingDecisions`; внутри `createDecision` вызывает `memory.remember`
   (Memory ещё может быть в старом файле через переходный адаптер).
6. **Strategy** и **Cycles**: разделить `strategy.mjs`; Strategy владеет
   `strategies/plans`, Cycles — `cycles` и вызывает `tasks.get`/
   `strategy.get` через способности.
7. **Memory**: `memory.mjs`, `semantic.mjs` (эмбеддинги), `reflect.mjs`,
   `importers.mjs`; убрать чтение `decisions/drift` в метриках (в Analytics).
8. **Skills** (`skills.mjs`, `project-skills.mjs`, `sources.mjs`,
   `skill-categories.mjs`): после Projects и Agent Adapters; перенести
   symlink/линковку и router; проверить git-операции и файловые тесты.
9. **Agent Adapters** (`agents.mjs`) + **Context** (`policy.mjs`, инструкции):
   адаптеры используют Context для текстов правил; Skills берёт каталоги
   агентов через способность.

Критерий этапа: каждый модуль имеет манифест, владеет таблицами, тесты
модуля изолированы; старые `api/cli/mcp` работают через переходные вызовы
способностей; golden-тесты зелёные; отключение каждого извлечённого модуля
проходит тест (нет tools/команд/задач, данные целы).

Риск этапа: Projects (XL) и перенос таблиц Quality (XL) — высокий; поэтому
Projects дробится на подшаги с отдельными ревью, а Quality сначала работает
как библиотека без переноса таблиц.

## Этап 3. Tasks (ядро задач)

- После Quality/Governance/Integrations Core-заготовки:
  - `tasks.mjs` делится на ядро Tasks (CRUD/статусы/назначение/комментарии/
    артефакты/нумерация/идемпотентность/`syncTasksFile`) и Quality
    (доказательства/гейты/отчёты/ретро).
  - Tasks вызывает `quality.evaluate`, `governance.blockingDecisions`,
    `integrations.enqueueTaskEvent` через способности в общей транзакции Core.
  - Удалить прямые SQL к `memories`/`decisions`/`tracker_*` из Tasks
    (кроме `task_tracker_links` через способность Integrations).
- Тесты: все `tests/aks/{tdd,workflow,task-*,strategy*,governance*}` и
  `integration-api` + golden BB tools/CLI.

Самый высокий риск регрессии: гейты, ревизии/epoch, scores, operationId,
отчёты, статусы. Обязательны characterization-тесты до переноса и
параллельный прогон старых/новых функций на одних данных.

## Этап 4. Интеграции: ядро → провайдеры → Confluence

1. **Integrations Core**: `config`, `adapter`, `http`, `mapping`, `snapshot`,
   `registry`, `tracker`, `outbox`, `conflicts`; владеет `tracker_*` и
   `secrets.env`. `enqueueTaskEvent` принимает снимок задачи/события от Tasks
   и не импортирует Tasks. `integrations-sync` (общая часть `sync/pull`)
   зависит от Integrations Core + Tasks (+ Memory после рефакторинга pull).
2. **Jira**: вынести Jira-специфику из `mapping/pull/sync` в провайдер-модуль
   (adapter + поля/статусы/переходы/импорт); общая синхронизация остаётся в
   `integrations-sync`. Проверить все `tests/aks/tracker-*`.
3. **GitHub**: аналогично Jira; проверить `tracker-github-contract` и
   OAuth/app-ветки.
4. **Confluence**: после стабилизации Core/Tasks/Quality: `docs.mjs`,
   `confluence-format.mjs`, `providers/confluence.mjs`; владеет `doc_links`;
   доступ к отчётам/файлам — через способности Projects/Quality/Context.
   Проверить большие тесты `tracker-confluence*`.

Риск: высокий (сеть/секреты/idempotency/конкурентность SQLite). Откат:
провайдеры остаются в старых файлах за флагом до готовности; таблицы не
меняются; миграции только добавляют новые индексы/колонки.

## Этап 5. Analytics, Orchestrator и BB-плагин

1. **Analytics**: после появления read-способностей заменить прямые SQL в
   `graph.mjs`, `memoryMetrics`, `historyStats`, `retro`/dashboard на
   вызовы способностей. Собственных таблиц нет.
2. **Orchestrator (ядро)**: перенести `board.mjs`/роли/контракт режимов в
   Orchestrator; ядро не должно знать BB-потоки/метаданные.
3. **BB-плагин**:
   - вынести BB-модули из `server.ts`: activation/operations, projects,
     tasks/quality, planning (strategy/cycles/governance), skills, memory
     (semantic/graph/dashboard), tracker, orchestration, CLI;
   - `contract.ts`: host-contract сохраняет `prepare/knowledge`; добавить
     `modules[]` и сборку RPC из дескрипторов; убрать дублирующие enum/union
     через генерацию из Tool Registry (или единый экспортируемый список);
   - `host/aks-adapter.mjs`: разбить на диспетчер и обработчики модулей;
     использовать манифесты/права/операции ядра вместо `ROLE_OPERATION_POLICY`
     и ручных case-списков; при вызове отключённого модуля возвращать
     `module_disabled`;
   - `role-policy.ts` оставить в BB-Orchestrator, но роли/права брать из
     контракта Access/Orchestrator; убрать двойные таблицы ролей;
   - `app.tsx`: разбить по вкладкам; список вкладок/секций — из UI Registry
     (только включённые модули); импорт серверных типов заменить общим
     `contracts/` модулем;
   - фоновые задачи плагина: activation loop (Operations), reconcile
     (Projects), tracker worker (Integrations), dashboard/реалтайм
     (Analytics/UI), dispatch/воркеры (Orchestrator) — регистрируются только
     для включённых модулей;
   - вендоринг: `vendor-core.mjs` собирает модули/манифесты и пишет
     `modules[]`/версии; `runtime.ts` проверяет совместимость; выровнять
     `package.json engines`/README (0.6.255 vs 0.6.313) и не тянуть
     experimental Next SDK без отдельного решения.
4. **UI**: обновить тесты `app.test`, `plugin.test`, `runtime.test`,
   добавить тест скрытия вкладок/инструментов отключённого модуля.

Риск: высокий из-за размера `server.ts`/`app.tsx` и BB SDK. Делать
инкрементально по модулям, сохраняя имена tools/RPC/каналов и контракт хоста.

## Этап 6. Operations и финализация

- `init/uninstall/doctor/backup/maintain/timers/eval` переводятся на манифесты
  и реестры: init применяет миграции включённых модулей и регистрирует
  agent-адаптеры/правила/скиллы/таймеры только включённых модулей;
  doctor показывает состояние модулей/ошибки; backup остаётся полным снимком
  БД (включая таблицы отключённых модулей); timers устанавливает только
  задания включённых модулей.
- Удалить переходные адаптеры/старые дублирующие списки после периода
  совместимости (не раньше следующей major-версии).
- Обновить документацию (README, docs/aks.md, integration-api, package exports).

## Оценка порядка величин

Оценка относительная, при наличии golden-тестов и без параллельных крупных
фич (в человеко-днях, ориентир, не обязательство):

| Этап | Оценка | Основной риск |
| --- | ---: | --- |
| 0. Стабилизация/тесты | 5–10 | неполные golden-тесты |
| 1. Core-каркас | 8–15 | миграции/конфиг/guard |
| 2. Access/History/Projects/Quality/Governance/Strategy/Cycles/Memory/Skills/Adapters/Context | 25–45 | Projects и Quality-таблицы |
| 3. Tasks | 12–20 | гейты/ревизии/идемпотентность |
| 4. Integrations/Jira/GitHub/Confluence | 20–35 | сеть/секреты/idempotency/HTML |
| 5. Analytics/Orchestrator/BB-плагин | 20–35 | 7k строк server + 5k app, BB SDK |
| 6. Operations/финализация | 6–10 | установка/таймеры/совместимость |
| **Итого** | **~96–190** | — |

## Порядок извлечения с минимальным риском (сводно)

1. Core (без поведения).
2. Access → History → Projects → Quality-политика → Governance → Strategy →
   Cycles → Memory → Skills → Agent Adapters/Context.
3. Tasks (с Quality-доказательствами).
4. Integrations Core → Jira → GitHub → Confluence.
5. Analytics → Orchestrator → BB-плагин (UI/tools/RPC/worker).
6. Operations/init/doctor/backup/timers → удаление переходных слоёв.

Правило остановки: если на шаге ломается golden-тест или тест отключения
модуля — шаг не мержится; модуль остаётся за переходным адаптером, данные не
меняются.
