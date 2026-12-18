# AKS-15. Graph API для облака памяти

## 1. Why

Нужен единый read-only источник графа и метрик для визуального облака в BB: узлы памяти/задач/решений/стратегий/проектов/навыков/агентов, связи и фильтры по проектам и атрибутам.

## 2. What we did and how

RED: `tests/aks/graph.test.mjs` падал до реализации; падение зафиксировано до старта.

GREEN:
- `src/aks/graph.mjs` — `buildGraph`: сбор узлов и связей, фильтры `projectIds/scopes/types/statuses/channels/agentId/days/pinnedOnly/conflictsOnly/search/limit`, метрики `stats` и `byProject`, privacy для private-памяти, truncation.
- `src/aks/cli.mjs` — `aks graph`.
- `src/aks/api.mjs` — `store.graph(input)`.
- `tests/aks/graph-unit.test.mjs` — unit-тест фильтров и private-видимости.

Проверка: 79 pass, 0 fail; покрытие 89.99%; `npm run check` — Syntax OK: 49 files.

## 3. Result

Graph API/CLI готов для подключения визуального облака в BB: узлы и рёбра сериализуются в JSON, метрики доступны в `stats`, приватные записи скрыты от чужого агента. Ограничение: UI BB-плагина ещё не подключён — следующий срез.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: граф и метрики отдаются с фильтрами и privacy.
2. Проверено integration и unit тестами, полным прогоном 79 тестов, покрытием 89.99%, проверкой синтаксиса.
3. Риски: при большом числе узлов включается `truncated`; связи строятся только между включёнными узлами; фильтр проектов учитывает код проекта; существующие CLI/API не изменены.
