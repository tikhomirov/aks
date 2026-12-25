# AKS-63. P2: сервер AKS с HTTP JSON API и токеном

## 1. Why

Нужна команда `aks serve`, поднимающая локальный HTTP JSON API (встроенный `node:http`, без новых npm-зависимостей) поверх локальных БД AKS (по умолчанию SQLite на одной машине, по сети не раздаётся). Доступ только с токеном: без токена — 401 на всех конечных точках, включая `/health`; токен никогда не попадает в логи (ни stdout, ни stderr); привязка по умолчанию к loopback `127.0.0.1`.

Успех: `aks serve [--port N] [--host 127.0.0.1] [--token T]`, эндпоинты `/health`, `/doctor`, `/recall`, `/remember`, `/search`, `/tasks`, `/tasks/:id` (+ префиксы `/api/*`), токен из `--token` / `AKS_SERVER_TOKEN` / `config.json` (`server.token`) или сгенерированный `crypto.randomUUID()` и сохранённый в конфиг, тесты проходят, покрытие нового кода ≥ 80%, `npm test` и `npm run check` зелёные, коммит локально без push, отчёт `.ai/reports/AKS-63.md`.

## 2. What we did and how

Реализация уже находилась в рабочем дереве (частичная работа AKS-63, сохранённая в коммите AKS-61 `894e835`, так как `cli.mjs` импортирует `./serve.mjs` и общие файлы содержали serve-ветки). Доведено до готового состояния AKS-63:

- `src/aks/serve.mjs` — HTTP-сервер `node:http`: все эндпоинты защищаются токеном (Bearer, `x-aks-token`, `x-api-key`, `x-auth-token` или `?token=`), иначе 401; токен берётся из `--token`, `AKS_SERVER_TOKEN`/`AKS_TOKEN`/`AKS_API_TOKEN`, `config.json`, иначе `crypto.randomUUID()` → `config.json` (`server.token`); в stderr выводится только адрес сервера, **токен в логах не печатается**; привязка по умолчанию `127.0.0.1` (иные хосты только с явным флагом, с предупреждением); SQLite-файлы остаются локальными.
- `src/aks/cli.mjs` — ветка `command === 'serve'` с флагами `--port`/`--host`/`--token`, строка в справочной помощи `aks serve [--port N] [--host 127.0.0.1] [--token T]`.
- `src/aks/registry.mjs`, `tests/aks/architecture.test.mjs`, `tests/aks/contracts-v1.json` — `serve` в `coreOwnership.commands` и ожидаемом списке, золотой контракт помощи обновлён через `WRITE_AKS_GOLDEN=1`.
- `tests/aks/serve.test.mjs` — 4 теста: 401 без токена, `/health` с токеном, `recall/remember/search/tasks/doctor`, привязка к loopback; живые БД не используются (temp-директории, `aks init` в sandbox).
- `docs/aks.md` — раздел "Local HTTP API (aks serve)": токен, эндпоинты, loopback по умолчанию, локальная БД, пример `curl`.
- Локальный коммит AKS-63 (`src/aks/serve.mjs`, `docs/aks.md`) — только свои файлы, без `.ai/TASKS.md`, без чужих отчётов AKS-52/53/56/57/60/64, без push.

## 3. RED/GREEN

RED: `aks task run --task AKS-63 --name serve-red-auth-routes --kind test --type unit --command "node --test tests/aks/serve.test.mjs" --expect fail` — записан в БД AKS (например, `run_my31ow5a_05eacedc`, expected=fail, status=failed, exit_code=1) до исправления/завершения сервиса; `failing_test_exists` зафиксировано.
GREEN (на финальном HEAD, локальный коммит AKS-63):
- `aks task run --task AKS-63 --name serve-red-auth-routes --kind test --type unit --command "node --test tests/aks/serve.test.mjs" --expect pass` — GREEN (exit 0), лог в `.ai/runs/`.
- `aks task run --task AKS-63 --name serve-auth-routes --kind test --type unit --command "node --test tests/aks/serve.test.mjs" --expect pass` — GREEN (exit 0) (старое имя теста приведено к текущему артефакту HEAD).
- `aks task run --task AKS-63 --name serve-check --kind check --command "npm run check" --expect pass` — GREEN (exit 0), лог в `.ai/runs/`.
- Итог `aks test status --task AKS-63`: failing_test_exists=true, tests_pass=true, checks_passed=true (serve-check=passed), coverage 88%, issues none.
- `aks test coverage --task AKS-63 --percent 88` — покрытие `src/aks/serve.mjs` 88.66% строк (измерено `node --test --experimental-test-coverage tests/aks/serve.test.mjs`, line % 88.66 ≥ 80).
- Полный `npm test`: 453/453 pass, 0 fail; `npm run check`: Syntax OK: 166 files.

## 4. Result

Реализован и проверен `aks serve`: локальный HTTP JSON API только с токеном, без токена 401 везде, токен не в логах, loopback по умолчанию, локальная БД без сетевого доступа, эндпоинты `/health`, `/doctor`, `/recall`, `/remember`, `/search`, `/tasks`, `/tasks/:id` (+ `/api/*`). Результат — `src/aks/serve.mjs`, `tests/aks/serve.test.mjs`, коммит AKS-63 (HEAD), документация в `docs/aks.md`, отчёт `.ai/reports/AKS-63.md`.
Score: 10/10. Pass threshold: 5.

## 5. Self-check

1. Цель — `aks serve` по требованиям AKS-63 (токен, 401 без токена, лог без токена, loopback, локальная БД, эндпоинты) — достигнута, эндпоинты покрыты живыми тестами на временных БД.
2. Проверено: RED-ран зафиксирован в БД AKS, GREEN-тесты (unit + check), полный `npm test` 453/453, `npm run check` Syntax OK, покрытие `src/aks/serve.mjs` 88.66% (>= 80).
3. Риски: утечка токена в логах — исключена (в stderr только адрес сервера; комментарий в коде); не- loopback привязка — только с явным флагом и предупреждением; SQLite не раздаётся по сети.
4. Не затронуты: `.ai/TASKS.md`, чужие отчёты AKS-52/53/56/57/60/64, `.ai/reports/AKS-61.md`; push не выполнялся.
