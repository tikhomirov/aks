# AKS-5. BB+AKS integration: canonical projects and lifecycle

## 1. Why
Сделать AKS единым источником истины для BB: один canonical проект на путь/репозиторий, безопасная привязка и перенастройка BB-проектов, полный task lifecycle через Integration API/CLI, исполняемые ворота DoR/TDD/DoD по умолчанию, понятные ошибки pathless, retro без ложного «Process is stable».

## 2. What we did and how
- Расширены `bindProject`/`resolveProjectContext`/`rebindProject`/`projectStatus`: поиск существующего проекта по path/remote, сохранение canonical имени и code, перенос memories/tasks при rebind, аудит в `integration_events`.
- Добавлен полный lifecycle API: `taskStart`, `taskSetDor`, `taskUnblock`, `taskReopen`, `taskReport`, `taskGet`, `taskList`, `retro`, с `operationId`/`expectedRevision`; запрещён `role: human` из агентского API.
- Ворота по умолчанию: задачи без тегов в проектах с настроенными `tdd`/`dor`/`dod` получают тег `code`; явный `docs`/`non-code` отключает. Pathless-ошибки без `TypeError`.
- CLI: `aks project rebind`, `aks project status/info` (path/code/quality/counts/bindings/duplicates), `aks project quality --upgrade`; retro показывает gated/ungated warning.
- Обновлены тесты и документация.
- Проверки: `npm run check`, `npm test` — 48/48; миграция production-привязок выполнена после backup.

## 3. Result
- BB-проект `aks` привязан к `p_75d1d24f12`; `woo2iiko-demo` — к `p_f257bf8e81`; memory `m_118` перенесена в canonical проект; пустые дубли `bb_*` помечены archived.
- `bb aks tdd-status AKS-4` находит задачу; `bb aks project status` показывает canonical путь, code, quality gates и bindings.
