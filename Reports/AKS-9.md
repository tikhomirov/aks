# AKS-9. Общая память: доска задачи, handoff, каналы видимости и конфликты

## 1. Why

Нужно, чтобы несколько агентов работали с общей памятью задачи: видели закреплённый контекст и передачи между ролями, не перезаписывали чужие факты молча и не читали приватные заметки других агентов. Успех — рабочие `handoff`, `board`, `private`-канал и журнал конфликтов при сохранении обратной совместимости.

## 2. What we did and how

RED: до реализации добавлен `tests/aks/shared-memory.test.mjs`, тест падал (`undefined !== 1` на `pinned`), падение зафиксировано в AKS до старта.

GREEN:
- `src/aks/schema.sql`, `src/aks/db.mjs` — колонки `channel`, `pinned` у `memories`, таблица `memory_conflicts`, идемпотентные миграции.
- `src/aks/memory.mjs` — каналы `shared|private|handoff`, `pinned`, фильтрация private по `agent_id`, запись конфликтов, `listConflicts`, закрытие конфликта в `resolveMemory`.
- `src/aks/board.mjs` — `handoff` с метаданными `from/to/summary/artifacts/questions/nextSteps`, `taskBoard` с pinned, handoff, `since` и бюджетом токенов.
- `src/aks/cli.mjs` — команды `handoff`, `board`, `conflicts`, флаги `remember --channel/--pin`.
- `src/aks/api.mjs`, `src/aks/mcp.mjs` — `board`, `handoff`, `conflicts`, MCP `task_board`, видимость private, `channel/pin` в `memory_remember`.
- `src/aks/policy.mjs`, `docs/aks.md` — правила и описание.
- `tests/aks/shared-memory-unit.test.mjs` — unit-тест каналов и конфликтов.

Проверка: `npm test` — 68 pass, 0 fail; покрытие 90.06%; `npm run check` — Syntax OK: 33 files.

## 3. Result

Реализованы общая доска задачи, handoff между ролями, приватные заметки агента и inbox конфликтов с явным разрешением. Ограничения: синхронизация между хостами и distributed memory не входили в задачу; ACL ролей ограничен каналами и видимостью, реестр агентов — следующий этап.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: доска, handoff, private-канал и конфликты работают через CLI/API/MCP.
2. Проверено тестами RED/GREEN, unit+integration, полным прогоном 68 тестов, покрытием 90.06% и проверкой синтаксиса.
3. Риски: миграция старых БД — добавление колонок идемпотентно, старые записи получают `channel='shared'`; утечка private закрыта фильтром в recall и API; обратная совместимость подтверждена существующими тестами.
