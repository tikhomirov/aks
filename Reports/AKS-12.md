# AKS-12. Governance: реестр агентов и ACL, решения, drift inbox

## 1. Why

Нужно закрепить управляемость общей памятью: роли агентов и права на namespace, структурированные решения с вариантами и drift-записи, где решение о новом правиле принимает только человек.

## 2. What we did and how

RED: `tests/aks/governance.test.mjs` падал до реализации; падение зафиксировано в AKS до старта.

GREEN:
- `schema.sql` — таблицы `agents`, `agent_permissions`, `decisions`, `decision_options`, `drift_reports`.
- `src/aks/access.mjs` — роли, дефолтная матрица, `registerAgent`, `setAgentPermission`, `revokeAgentPermission`, `canMemory`.
- `src/aks/memory.mjs` — проверка ACL на запись и чтение для зарегистрированных агентов.
- `src/aks/governance.mjs` — `createDecision`, `resolveDecision`, `reopenDecision`, `listDecisions`, `flagDrift`, `listDrift`, `resolveDrift`; принятие drift требует `role=human` и нового правила.
- `src/aks/cli.mjs` — команды `agent`, `decision`, `drift`.
- `tests/aks/governance-unit.test.mjs` — unit-тест ACL и решений.

Проверка: 73 pass, 0 fail; покрытие 90.36%; `npm run check` — Syntax OK: 40 files.

## 3. Result

Есть реестр агентов с `grant/revoke`, решения с вариантами и историей, drift inbox с обязательным человеческим подтверждением. Ограничение: blocking-решения пока информационные, без жёсткой блокировки старта задач.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: ACL, решения и drift работают через CLI и БД.
2. Проверено integration и unit тестами, полным прогоном 73 тестов, покрытием 90.36%, проверкой синтаксиса.
3. Риски: незарегистрированные агенты сохраняют старое поведение; drift нельзя принять без роли human; секреты редактируются на входе.
