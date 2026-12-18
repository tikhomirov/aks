# AKS-7. Закрыть обходы ворот DoR/TDD/DoD и самопроверку (P0)

## 1. Why
Нужно было убрать штатные обходы AKS-цикла: закрытие задачи через `task status done`, отключение DoR/TDD флагами, самопроверку оркестратором, запись тестов/метрик после `done`, а также невалидный навык и невидимые проектные навыки в BB. Успех: агент и CLI не могут пройти мимо ворот, а BB получает корректный `aks-memory` и проектные навыки.

## 2. What we did and how
RED: добавлены и запущены падающие тесты:
- `tests/aks/tdd.test.mjs` — `agent cannot bypass gates via status done, gate flags or missing quality file` (падал: `task status done` возвращал 0);
- `tests/aks/tdd.test.mjs` — `late test and metric writes...` (падал: повторная запись теста добавляла событие);
- `tests/aks/workflow.test.mjs` — проектный навык должен появляться в `.bb/skills`.

GREEN:
- `src/aks/tasks.mjs`: запрещены `status done/not_done` через `setTaskStatus`; запрещены `requireFailingTest=false`/`requireDor=false`; кодовая задача без `quality.yml` снова требует TDD; проверено, что verifier с `agentId` требует назначенного implementer; human approval требует явного подтверждения; запись тестов, coverage и mutation запрещена для закрытых задач, повтор того же статуса/метрики не плодит события; unblock после repair требует явного note.
- `src/aks/cli.mjs`, `src/aks/util.mjs`: добавлен `--confirm-human` для human approval.
- `src/aks/project-skills.mjs`: активные проектные навыки синхронизируются ссылками в `<project>/.bb/skills`, архивные удаляются.
- BB-плагин: `server.ts` — `aks_task_verify` убран из инструментов оркестратора, убраны флаги отключения DoR/TDD из `aks_task_start` и `bb aks`; `skills/aks-memory/SKILL.md` — исправлен YAML фронтматтера.
- Обновлены тесты: `tests/aks/aks.test.mjs`, `tests/aks/integration-api.test.mjs`, `tests/aks/tdd.test.mjs`, `tests/aks/workflow.test.mjs`, `bb-plugin-aks/tests/plugin.test.ts`, `bb-plugin-aks/vitest.config.ts`.

Проверки:
- `npm test` в `aks`: 56/56 passed; coverage по `node --test --experimental-test-coverage` — 89.41% строк.
- `npm test` в `bb-plugin-aks`: 35/35 passed.
- `npm run typecheck` в `bb-plugin-aks`: успешно.

## 3. Result
Обходы ворот закрыты на уровне ядра и native tools BB; поздние записи после `done` отклоняются; BB видит корректный навык AKS и проектные навыки в `.bb/skills`. Остаются этапы 3–5 аудита: путь worktree/идентичность проекта, стабильные ключи идемпотентности для ретраев, миграция легаси и UI человеческого ревью.
Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check
1. Цель: закрыть P0-обходы и вернуть видимость навыков в BB. Достигнуто, тесты подтверждают запреты.
2. Проверено: RED-тесты падали до изменений; после изменений прошли все тесты AKS и плагина, typecheck, покрытие 89%.
3. Риск: старые интеграции могли полагаться на `task status done` или `--require-*`; это осознанно запрещено, вместо этого нужно использовать `task done` и `kind=docs`. Прямой `aks` CLI всё ещё может запускать агент, но ключевые обходы закрыты; полная изоляция CLI и UI human approval вынесены в следующие задачи.
