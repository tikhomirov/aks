# AKS-16. Порядок в памяти: скрытие пустых проектов и очистка шума

## 1. Why

256 активных проектов и 602 auto-proposed кандидата забивали граф и фильтры: пустые worktree/claude-mem/legacy проекты и шумные кандидаты делали облако нечитаемым.

## 2. What we did and how

RED: `tests/aks/order.test.mjs` падал до реализации; падение зафиксировано.

GREEN:
- `src/aks/graph.mjs` — граф и `stats.byProject` содержат только проекты с данными или явно выбранные в фильтре; пустые проекты исключены.
- `src/aks/project.mjs` — `pruneNoiseProjects`: архивирует пустые legacy/temp/worktree/workspace/transient проекты без данных и привязок, не трогая текущий и реальные проекты.
- `src/aks/maintain.mjs` — `archiveAutoProposed` + `proposedOlderDays`: архивирует `reflect:*` proposed (confidence ≤ 0.5) с событием аудита, не трогая active и ручные proposed.
- `src/aks/cli.mjs` — `aks project prune-noise [--dry-run|--apply]` и `aks maintain --archive-auto-proposed [--proposed-older-days N]`.
- Live DB cleanup: `prune-noise --apply` архивировал 229 transient-проектов (активных проектов 27); `maintain --archive-auto-proposed` архивировал 602 auto-proposed; active память (83) не изменена.

Проверка: 80 тестов pass, покрытие 90.03%; `npm run check` — Syntax OK: 50 files.

## 3. Result

Граф показывает 11 проектов с активными данными вместо 256; proposed-шум ушёл в архив с сохранением истории; фильтр проектов стал компактным. Ограничение: архивация обратима через БД/CLI, удаление не выполняется.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: пустые проекты скрыты/архивированы, auto-proposed шум очищен.
2. Проверено unit/integration тестом, полным прогоном 80 тестов, покрытием 90.03%, dry-run → apply на реальной базе.
3. Риски: active память не тронута; реальные пустые проекты и текущий проект сохраняются; все действия архивации с аудитом.
