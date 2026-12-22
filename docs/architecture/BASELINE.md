# AKS-42 · Совместимость и профили MCP

| Компонент | Проверенная версия | Проверка |
| --- | --- | --- |
| Core | 438b2bc, 1.2.0 | API v1, 68 ключей объекта хранилища, 14 инструментов, 68 строк справки, две SQL-схемы |
| BB Plugin | b65f877, master | Все 55 файлов src в vendor/aks-core.json совпали с Core |
| Установка | 0.4.0 | bb plugin list показал running. Содержимое загруженного процесса не проверено |

Статус release candidate не подтверждён. Снимок tests/aks/contracts-v1.json фиксирует исходное состояние до добавления профилей.
Проверка — node --test tests/aks/modules.test.mjs. Обновлять снимок через WRITE_AKS_GOLDEN=1 только после ревью изменений API.

## Настройка MCP

Без настроек сохраняется полный каталог. Примеры команд для отдельной установки

```sh
aks modules
aks modules profile Minimal --global --dry-run
aks modules profile Minimal --global
aks modules profile Developer --project p_example
aks modules disable tasks --project p_example
aks modules reset tasks --project p_example
aks modules reset --project p_example
aks modules reset --global
```

Используйте идентификатор проекта из AKS_PROJECT_ID. Перезапустите MCP после изменений.
Minimal включает память. Assistant добавляет навыки и контекст, Developer добавляет задачи и контроль качества,
Team добавляет модели и оркестрацию, Autonomous добавляет стратегию, циклы и аналитику.
Custom начинает с пустого списка. Для истории используйте aks modules enable history --global.
Профиль заменяет набор на выбранном уровне. Индивидуальные изменения наследуют остальные значения.
Поле source указывает источник, blockedBy перечисляет отключённые зависимости.
Сброс всего раздела проекта восстанавливает наследование. Сброс глобального раздела сохраняет проекты.

На этом этапе фильтрация действует в standalone MCP, для CLI-команд всех модулей каталога
(см. раздел «CLI-модульная фильтрация» ниже) и при установке фоновых заданий по
глобальной конфигурации (см. раздел «Timers и модули» ниже). Встроенный runtime BB
фильтрует agent tools/instructions по `module_catalog` и проверяет `requireModule` для
операций skills/tracker/graph/semantic и модульных операций хоста; прямые API-методы Core
и отдельные инфраструктурные операции привязки проектов пока не охвачены полным
runtime-gating.

## Изменения после исходного снимка

Реестр src/aks/registry.mjs проверяет совместимость с Core API 1, уникальность
владельцев операций и инструментов, наличие зависимостей и отсутствие циклов.
Команда enable включает недостающие обязательные зависимости. Предпросмотр через
--dry-run показывает итоговое состояние без записи. Уже включённые зависимости
продолжают наследоваться. При отключении зависимости флаг enabled у зависимого
модуля сохраняется, active становится false, причины перечислены в blockedBy.

Все изменения config.json из Core выполняются через updateConfig. Файл
config.json.lock.sqlite рядом с конфигурацией служит для межпроцессной
блокировки. SQLite освобождает её при завершении процесса. После пяти секунд
ожидания операция возвращает ошибку занятости. Содержимое JSON читается после
получения блокировки и заменяется атомарно. Внешние редакторы файлов в этом
протоколе не участвуют. Повторная запись одного параметра заменяет его значение.

## Skills pilot (Phase 4)

Манифест модуля `skills` в `src/aks/registry.mjs` объявляет владение
CLI-командами `skills` и `project skills` через поверхность `commands`.
`assertModuleAvailable` в `src/aks/modules.mjs` проверяет состояние модуля для
контекста проекта (`--project` или `AKS_PROJECT_ID`).

При отключённом или приостановленном модуле `skills`:

- `aks skills ...` и `aks project skills ...` завершаются ошибкой
  `Module disabled: skills` или `Module suspended: skills`;
- `aks modules`, `aks help`, `aks init`, `aks version` и `aks mcp` остаются
  доступны; в `aks help` при неактивном Skills скрываются строки команд Skills;
- standalone MCP не показывает инструменты `skills_*` в `tools/list` и
  отклоняет прямой `tools/call`;
- строки таблицы `skills` и файлы навыков сохраняются.

После повторного `aks modules enable skills --project <id>` команды CLI и
инструменты MCP возвращаются, данные остаются на месте. Профиль и `--dry-run`
не меняют состояние до фактической записи конфигурации.

Любая фактическая глобальная запись модулей (`--global` без `--dry-run`)
идемпотентно применяет состояние Skills через `applySkillsModuleState` из
`src/aks/module-lifecycle.mjs` (композиционный слой Operations, Core не
импортирует доменные модули), даже если активность Skills не изменилась.
Если предыдущее применение упало после сохранения конфигурации, повторная
глобальная команда повторяет lifecycle и доводит управляемые ссылки до
нужного состояния. Управляемые
symlink-ссылки в каталогах агентов, ведущие в `activeSkillsDir` или
`routerSkillRoot(p)` (включая `skill-router`), и ссылки `.bb/skills` проектов
на `.agents/skills` снимаются. Файлы навыков, источники, router-файлы и записи
таблиц `skills`/`project_skills` сохраняются. При повторном глобальном
включении ссылки восстанавливаются идемпотентно, существующие конфликты не
перезаписываются, значение `skillsRouter.enabled` не меняется. Отключение
только для проекта (`--project`) и `--dry-run` ссылки не трогают.

## Контракт владения таблицами и операциями (Phase 3)

`src/aks/registry.mjs` объявляет поверхность `tables` в манифестах модулей.
`createRegistry` проверяет уникальность владельцев таблиц так же, как
инструментов, операций, команд и способностей, и сохраняет порядок манифестов.

Владение таблицами текущих модулей (по `docs/architecture/DEPENDENCIES.md` §3):

- `memory`: `memories`, `memory_conflicts`, `memory_claims`, `memory_operations`,
  `memory_versions`, `memory_events`, `memory_links`, `memory_embeddings`, `memory_fts`;
- `skills`: `skills`, `project_skills`, `skill_events`;
- `tasks`: `tasks`, `task_operations`, `task_events`, `task_comments`, `task_artifacts`;
- `quality`: `task_tests`, `task_checks`, `test_repairs`, `task_verifications`, `task_runs`;
- `strategy`: `strategies`, `plans`, `decisions`, `decision_options`, `drift_reports`;
- `cycles`: `cycles`, `cycle_budgets`;
- `history`: `sessions`, `turns`, `history_fts`;
- `integrations`: `tracker_accounts`, `tracker_projects`, `task_tracker_links`,
  `tracker_outbox`, `tracker_conflicts`, `tracker_events`, `doc_links`.

Служебные таблицы `meta` и `jobs` закреплены за Core в экспортируемом
`coreOwnership.tables`; системные операции `status`, `module_catalog`,
`modules` перечислены в `coreOwnership.operations` и не входят в манифесты
модулей. Таблицы `agents`, `agent_permissions`, `projects`,
`integration_projects`, `integration_events`, `project_sequences` пока не
имеют модуля-владельца в каталоге (в §3 это Access и Projects); они явно
перечислены в `plannedTableOwners`.

Операции хоста закреплены за модулями: `cycle_budget_set` → `cycles`;
`tracker_cloud_read` → `integrations`; `semantic_status`, `semantic_update`,
`semantic_reindex` → `models`; `graph`, `dashboard` → `analytics`;
`project_status`, `project_bind`, `project_rebind`, `project_reconcile`,
`project_resolve`, `project_adopt`, `numbering_get`, `numbering_set` → `tasks`.

Архитектурный тест `tests/aks/architecture.test.mjs` проверяет запрет импорта
доменных модулей из Core-файлов (`paths`, `util`, `db`, `registry`, `modules`),
наличие владельца у каждого MCP-инструмента и перечисленных операций хоста,
отклонение дублей таблиц/операций и покрытие всех таблиц из `schema.sql` и
`history-schema.sql`. Снимок `tests/aks/contracts-v1.json` и поведение профиля
Legacy не менялись.

Проверки:

```sh
node --test tests/aks/architecture.test.mjs tests/aks/modules.test.mjs
node --test tests/aks/modules.test.mjs tests/aks/skills-module-lifecycle.test.mjs
npm test
npm run check
git diff --check
```

## CLI-модульная фильтрация

`src/aks/registry.mjs` объявляет поверхность `commands` для модулей каталога:

- `memory`: `remember`, `recall`, `get`, `forget`, `resolve`, `feedback`, `claim`, `release`,
  `conflicts`, `handoff`, `board`, `reflect`, `import`, `memory`;
- `skills`: `skills`, `project skills`;
- `tasks`: `task`, `retro`;
- `quality`: `test`, `check`;
- `strategy`: `strategy`, `plan`, `decision`, `drift`;
- `cycles`: `cycle`;
- `models`: `semantic`;
- `analytics`: `graph`, `stats`;
- `history`: `history`, `session`, `ingest`;
- `integrations`: `tracker`, `docs`;
- `context`: `policy`.

Команда `import` (варианты `markdown` и `claude-mem`) закреплена за `memory`, потому что
`import markdown` пишет только в память, а `import claude-mem` переносит наблюдения и сводки
в память и историю. `stats` закреплена за `analytics` вместе с `graph`. Системные команды
`help`, `version`, `modules`, `mcp`, `init`, `project` (кроме `project skills`), `agent`,
`doctor`, `backup` (включая `backup restore`), `timers`, `export`, `eval`, `selftest`,
`uninstall`, `maintain` перечислены в `coreOwnership.commands` и модулями не блокируются.

`src/aks/cli.mjs` определяет владельца команды через `registry.owner('commands', key)` и
проверяет доступность через `assertModuleAvailable` с контекстом
`flags.project ?? process.env.AKS_PROJECT_ID`. При отключённом или приостановленном модуле
команда завершается ошибкой `Module disabled: <id>` или `Module suspended: <id>`.
`--dry-run` у `aks modules` не записывает конфигурацию и не меняет поведение команд.
При всех активных модулях вывод `aks help` байт-в-байт прежний; при отключённых модулях
строки справки фильтруются по владельцам команд, включая смешанные строки с несколькими
командами (`reflect`/`retro`/`maintain`, `backup`/`timers`/`stats`).

Проверки:

```sh
node --test tests/aks/modules.test.mjs tests/aks/cli-module-gating.test.mjs tests/aks/architecture.test.mjs
npm test
npm run check
git diff --check
```

## Timers и модули

`src/aks/timers.mjs` связывает каждое фоновое задание с владельцем-модулем:
`aks-capture` → `history`, `aks-reflect` и `aks-maintain` → `memory`,
`aks-curator` → `skills`, `aks-tracker-sync` → `integrations`;
`aks-backup` и `aks-doctor` закреплены за Core Operations и ставятся всегда.

При `aks init` и `aks timers install` учитывается только глобальная конфигурация
(`resolveModules(readStoredConfig(p).modules)` без проектного контекста):

- задания активных модулей (включая Core Operations) создаются и обновляются как раньше;
- задания отключённых или приостановленных модулей не создаются, а их ранее созданные
  unit-файлы удаляются с записью `action: 'removed'` в отчёте; при `--dry-run`
  отчёт содержит `would-remove`, а файлы не изменяются;
- `systemctl --user enable --now` получает только активные timer-ы, cron fallback
  содержит только строки активных заданий; для отключённых timer-ы отключаются;
- повторный `installTimers` идемпотентен (`kept`), после `aks modules enable <id> --global`
  файлы задания возвращаются; проектные overrides на установку не влияют;
- `removeTimers` по-прежнему удаляет unit-файлы всех известных заданий;
- профиль Legacy сохраняет 14 файлов для 7 заданий; Minimal ставит 4 задания
  (`aks-reflect`, `aks-maintain`, `aks-backup`, `aks-doctor`), без Skills, History и
  Integrations; `init --no-timers` установку не выполняет; `tests/aks/contracts-v1.json`
  не менялся.

Проверки:

```sh
node --test tests/aks/timers-modules.test.mjs tests/aks/modules.test.mjs
npm test
npm run check
git diff --check
```

## Physical module extraction (Phases 5–8 slice)

Module implementations for the domain catalog now live under
`src/aks/modules/<id>/`:

- `memory/` — `index.mjs`, `reflect.mjs`, `importers.mjs`;
- `models/` — `semantic.mjs`;
- `skills/` — `index.mjs`, `project-skills.mjs`, `sources.mjs`,
  `categories.mjs`, `lifecycle.mjs`;
- `context/` — `policy.mjs`;
- `tasks/` — `index.mjs`;
- `quality/` — `evidence.mjs`;
- `orchestrator/` — `board.mjs`;
- `governance/` — `index.mjs`;
- `strategy/` — `index.mjs` (strategies and plans);
- `cycles/` — `index.mjs` (cycle lifecycle, budget and stop rule);
- `analytics/` — `graph.mjs`;
- `history/` — `index.mjs`;
- `access/` — `index.mjs`;
- `agent-adapters/` — `index.mjs`;
- `projects/` — `index.mjs`, `detect.mjs`;
- `operations/` — `backup.mjs`, `doctor.mjs`, `eval.mjs`, `init.mjs`,
  `maintain.mjs`, `timers.mjs`.

`src/aks/strategy.mjs` remains as a compatibility facade re-exporting both
Strategy and Cycles. Other old top-level module paths are thin re-export
facades so existing imports and tests continue to work.

Static module manifests moved to `src/aks/modules/manifests/<id>.mjs`;
`registry.mjs` only imports those data-only files. The architecture test
verifies that manifests contain no imports and match the registry catalog.
Integration providers remain under `src/aks/integrations/` (`providers/`
already separates Jira, GitHub and Confluence).
