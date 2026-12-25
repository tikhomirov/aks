# AKS-61. P2: aks ui — отдельный локальный веб-интерфейс AKS

## 1. Why
Нужен самостоятельный локальный веб-интерфейс `aks ui`, доступный только на `127.0.0.1` (localhost), без внешних сетевых запросов и без новых внешних npm-зависимостей. Он должен давать обзор здоровья (`doctor` и импорт по агентам), очередь `proposed` с `accept`/`reject` через операции ядра, историю/поиск по диалогам, память по проектам и поддерживать встраивание в панель BB.

Успех: команда `aks ui` поднимает локальный HTTP-сервер, все разделы и API работают на временных БД и портах, тесты проходят, покрытие нового кода >= 80%, `npm test` и `npm run check` зелёные.

## 2. What we did and how
Изменения:
- `src/aks/ui.mjs` — новый локальный HTTP-сервер (`node:http`, без новых зависимостей): loopback-only (`127.0.0.1`/`localhost`/`::1`, иные хосты отклоняются), самодостаточный HTML/CSS/JS без внешних ресурсов, CSP с `frame-ancestors` для localhost/BB-iframe, без `X-Frame-Options: DENY/SAMEORIGIN`, режим `?embed=1`/`/embed`, проверка `Origin`/`Referer` на write-запросах (403 для не-loopback).
- API: `GET /api/health` (`doctor` + `ingest-*` по агентам, `memoryStats`, `historyStats`, очередь/конфликты/проекты), `GET /api/proposed` и `POST /api/proposed/:id/accept|reject` (и `/api/memory/:id/...`) через `resolveMemory`, `GET /api/history` (`historySearch` + сессии), `GET /api/sessions/:id` (`showSession`), `GET /api/projects`, `GET /api/memory?project=...` (строгая фильтрация проекта без утечки global), `GET /api/projects/:id/timeline` (память, задачи, сессии).
- `src/aks/cli.mjs` — импорт `startUi`, строка HELP, ветка `command === 'ui'` (`--port`, `--host`, `--embed`, `--json`).
- `src/aks/registry.mjs`, `tests/aks/architecture.test.mjs`, `tests/aks/contracts-v1.json` — регистрация `ui` в `coreOwnership.commands` и обновление ожиданий/golden help.
- `tests/aks/ui.test.mjs` — 8 новых тестов (15 с architecture): CLI-запуск, loopback-only, HTML-шелл для BB, health, proposed accept/reject/404, CSRF-origin 403, история/поиск, проектная память.

RED: `node --test tests/aks/ui.test.mjs` до создания `src/aks/ui.mjs` падал с `ERR_MODULE_NOT_FOUND` (зафиксировано через `aks_task_run`, `expect=fail`, `reason=ERR_MODULE_NOT_FOUND`, `failing_test_exists=true`).
GREEN: `node --test tests/aks/ui.test.mjs` — 8/8 (с architecture — 15/15); `npm test` — 453/453 pass; `npm run check` — Syntax OK: 166 files; покрытие `src/aks/ui.mjs` — 86.1% строк (>=80).

Примечание про общие файлы: в рабочем дереве также находились незавершённые изменения AKS-63 (`serve`): `src/aks/serve.mjs`, `tests/aks/serve.test.mjs`, serve-ветки в `src/aks/cli.mjs`, `src/aks/registry.mjs`, `tests/aks/architecture.test.mjs`, `tests/aks/contracts-v1.json`. Они не откатывались, сохранены и включены в тот же коммит, чтобы HEAD был согласован (`cli.mjs` импортирует `./serve.mjs`); тесты проходят. `serve` не относится к заслугам AKS-61 и помечен как частичная работа AKS-63.

## 3. Result
Реализован и проверен `aks ui`: локальный веб-интерфейс на `127.0.0.1` с обзором здоровья/импорта, очередью `proposed` (accept/reject через ядро), историей/поиском и памятью/хронологией проектов, встраиваемый в BB. Внешних зависимостей и сетевых запросов нет. Результат — `src/aks/ui.mjs`, `tests/aks/ui.test.mjs`, `.ai/reports/AKS-61.md`.
Score: 9/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check
1. Цель — самостоятельный локальный `aks ui` по требованиям AKS-61; достигнута, все заявленные разделы и ограничения (localhost-only, zero external requests, BB embed, accept/reject через ядро) реализованы и покрыты тестами.
2. Проверено: RED-прогон зафиксирован, GREEN-тесты (unit + architecture), полный `npm test` (453/453), `npm run check`, покрытие 86.1% по `src/aks/ui.mjs`, валидность встроенного JS (`node --check`).
3. Риски: внешние запросы/утечка на сеть — исключены привязкой к loopback и отклонением иных хостов, CSP без внешних доменов; CSRF — проверка Origin/Referer на write; утечка global в проектную память — строгий фильтр `m.project_id = ?`; сломанный HEAD из-за общих с AKS-63 файлов — общие файлы включены в тот же согласованный коммит; чужие изменения AKS-63 не откатывались.
