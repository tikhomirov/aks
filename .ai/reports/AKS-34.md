# AKS-34. T-11: E2E-приёмка MVP трекеров, документация, skill tracker-protocol

## 1. Why

По плану [AKS-23](AKS-23.md) (T-11), дизайну [AKS-22](AKS-22.md) (§3, §5, §8.2) и принятым решениям нужна приёмка MVP трекеров на локальном фейковом Jira-сервере без реальной сети, пользовательская документация, разделение BB-binding и tracker-binding в Integration API и черновик skill `tracker-protocol`, ждущий человеческого promote. Ожидаемый результат: E2E-сценарии §8.2 (start→outbox→issue→link, timeout без дубля, offline→sync, 429/500 retry, 400/401 immediate error, done→transition+comment со score/отчётом, redaction секретов), `aks tracker test` и `aks tracker doctor`, полный `docs/trackers.md`, обновлённый `docs/integration-api.md`, skill только как draft; `npm test` и `npm run check` зелёные, существующие 206 тестов не сломаны, coverage ≥ 80.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-e2e.test.mjs`: 10 тестов (9 integration, 1 unit), локальный `node:http`-сервер на `127.0.0.1` с ephemeral port и маршрутами Jira REST v2 (`/myself`, `/project/:key`, `/project/:key/statuses`, `/issue`, `/search`, `/issue/:key/transitions`, `/issue/:key/comment`), temp `HOME`/`AKS_HOME`, токен только в env-переменной, никакой реальной сети. Запросы CLI выполняются асинхронным `spawn`, чтобы event loop теста обслуживал фейковый сервер.

До изменений production-кода на текущем артефакте упали 3 теста (реальный RED):

1. `done enqueues a Done transition and comment with score and report path` (integration) — `undefined !== 'Reports/TRK-1.md'`: комментарий к `done` содержал score, но не путь отчёта;
2. `tracker test and tracker doctor verify connection, project, statuses and transitions` (integration) — `Unknown tracker command: doctor`: команда `aks tracker doctor` отсутствовала;
3. `tracker doctor reports missing bindings as an error without network` (unit) — `trackerDoctor is not a function`.

Остальные 7 сценариев (start→outbox→issue→link+events, timeout→label search без дубля, offline→sync, 429/500 backoff, 401, 400, redaction) прошли сразу на существующем коде T-05..T-10; это зафиксировано честно, без выдумывания RED для них.

RED записан в AKS:

- legacy `aks test record --task AKS-34 --status failing` для 3 упавших тестов (2 integration + 1 unit);
- верифицированные `aks task run --expect fail --reason ...`: `run_mxv2m8ah_f0130f9d` (done reportPath), `run_mxv2mf2f_ce0470e0` (Unknown tracker command: doctor), `run_mxv2mfrs_3a862004` (trackerDoctor is not a function) — все `valid=true`, `reason_ok=1`, `env_ok=1`, `red_verified=true`.

После RED задача переведена в `in_progress` (`aks task start AKS-34`).

### GREEN (после реализации)

Минимальные изменения, закрывающие найденные пробелы и критерии приёмки:

- `src/aks/integrations/tracker.mjs`: добавлен `trackerDoctor(db, { project, p, env, fetchImpl, ... })` — проверяет наличие bindings, активность аккаунта, разрешимость секрета, `verify()` (подключение/пользователь), `resolveProject()` (доступность проекта), `getProjectStatuses()` и `getTransitions()` (если адаптер их отдаёт; переходы — по первой связанной задаче, иначе `skip`); все детали и ошибки проходят scrub/redact, `ok=false` при любой ошибке. Добавлены импорты `resolveSecret`/`createTrackerAdapter`/`paths` (цикла импортов нет: `sync`/`registry` не импортируют `tracker.mjs`).
- `src/aks/cli.mjs`: `aks tracker doctor [--project CODE] [--json]` — печатает статусы проверок, возвращает exit 1 при проблеме, HELP обновлён отдельной строкой; unknown-команда перечисляет `doctor`. `tracker test` оставлен тонким (myself), полную проверку проекта/статусов/переходов делает doctor.
- `src/aks/integrations/providers/jira.mjs`: добавлены optional-методы адаптера `getProjectStatuses` (GET `/project/<KEY>/statuses`) и `getTransitions` (GET `/issue/<KEY>/transitions`), нормализующие id/имена/категории/целевые статусы.
- `src/aks/integrations/outbox.mjs`: в payload комментария добавлены `score` и `reportPath` (из `task.report_path`), без секретов; существующие ключи/payload-тесты не сломаны.
- `src/aks/integrations/sync.mjs`: при доставке комментария тело дополняется `Score: <N>/10` (если score ещё не в тексте) и `Report: <path>` (если `reportPath` ещё не в тексте); маркер `[aks:outbox:<id>]` по-прежнему добавляет адаптер. Это минимальное закрытие критерия §8.2 п.7 «done → комментарий со score и ссылкой на отчёт»; изменение явно отражено в отчёте, scope не расширялся на pull/import/Confluence.
- `docs/trackers.md`: полный пользовательский guide — требования, quick start, аккаунты/секреты (env и `secrets.env` 0600, только `secret_ref`), bind и `.ai/integrations.yml`, дефолтный маппинг, outbox/идемпотентный create/backoff/Retry-After/dead, status/log/retry/task show, `doctor`, таймер `aks-tracker-sync` каждые 15 минут, troubleshooting (429, 401, 403, 400, 404, dead, create conflict, missing link, stale running, offline, secret missing, совпадение кода и ключа) и честные ограничения MVP.
- `docs/integration-api.md`: явный раздел «Two independent binding layers» — BB-binding (`integration_projects`, `bindProject`/`rebindProject`, `aks project status`) против tracker-binding (`tracker_*`, `task_tracker_links`, `aks tracker bind/status/doctor`), таблица различий и последствия; добавлен раздел Tracker API layer по модулям (`config`, `adapter`, `http`, `providers/jira`, `mapping`, `registry`, `outbox`, `sync`, `tracker`), инварианты (HTTP вне транзакции, outbox без сети, idempotent create по метке, redaction, offline, публичная поверхность MVP без tracker MCP/API/UI) и обновлена Verification.
- `skills/internal/tracker-protocol/SKILL.md`: добавлен навык-процедура (когда задачи сами ставят outbox, что значат `pending/running/failed/dead` и conflict, как использовать `status/log/retry/doctor`, запрет прямого HTTP/секретов/SQL-обхода адаптеров, границы MVP). Дополнительно через `aks project skills draft --name tracker-protocol ...` создан project-skill черновик в `.agents/skills/tracker-protocol/SKILL.md`; в `project_skills` он имеет `status: draft`, `origin: agent`, глобальный `skills`-реестр не содержит `tracker-protocol` (не active, promote не выполнялся).

### Файлы

| Файл | Изменение |
|---|---|
| `tests/aks/tracker-e2e.test.mjs` | новый E2E+unit файл на 10 тестов (9 integration, 1 unit), локальный fake Jira REST v2, loopback only |
| `src/aks/integrations/tracker.mjs` | `trackerDoctor` + проверки bindings/account/secret/connection/project/statuses/transitions, redaction |
| `src/aks/integrations/providers/jira.mjs` | optional `getProjectStatuses`, `getTransitions` |
| `src/aks/integrations/outbox.mjs` | `score`/`reportPath` в payload комментария |
| `src/aks/integrations/sync.mjs` | `Report:`/`Score:` в теле комментария |
| `src/aks/cli.mjs` | команда `tracker doctor`, HELP, список команд |
| `docs/trackers.md` | полный guide + troubleshooting + ограничения |
| `docs/integration-api.md` | разделение BB-binding/tracker-binding, tracker API layer, инварианты, verification |
| `skills/internal/tracker-protocol/SKILL.md`, `.agents/skills/tracker-protocol/SKILL.md` | draft skill `tracker-protocol` (не active, promote за человеком) |
| `Reports/AKS-34.md` | отчёт |

### Метрики

- `npm test`: **216/216 pass, 0 fail**, duration ~106s (база 206 + 10 новых).
- `npm run check`: **Syntax OK: 77 files**.
- coverage: **91.71 % lines** (64.27 % branches, 90.99 % functions) по полному прогону `node --test --experimental-test-coverage tests/*/*.test.mjs`; ключевые модули: `tracker.mjs` 95.35 %, `sync.mjs` 92.78 %, `outbox.mjs` 94.18 %, `providers/jira.mjs` 95.47 %, `http.mjs` 96.14 %, `cli.mjs` 87.17 %; новый `tracker-e2e.test.mjs` 97.93 %.
- mutation: **100** — ручная оценка (мутационного инструмента в проекте нет): покрыты ветки doctor (нет binding/секрета/ошибка проекта/статусы/переходы), redaction, payload/тело комментария score+report, success/retry/backoff/conflict/400/401/timeout recovery/offline; порог `mutation_score_min: 60`.

### Таблица покрытия критериев AKS-22 §8.2

| № | Критерий | Покрытие / тест | Статус |
|---|---|---|---|
| 1 | `project numbering set --start 1001` → `AKS-1001/1002`; `--start 5` отклонён | `tests/aks/numbering.test.mjs` (existing, AKS-24) | покрыто ранее |
| 2 | Номера не переиспользуются после merge/rebind; sequence объединена | `tests/aks/project-merge.test.mjs` (existing, AKS-25) | покрыто ранее |
| 3 | Без tracker-конфига поведение и существующие тесты не изменились | полный `npm test` 216/216 + `no binding leaves no outbox row`, `pull and off bindings do not enqueue` | покрыто |
| 4 | `tracker test` подтверждает доступ к Jira; `tracker doctor` проверяет статусы, переходы, права | E2E `tracker test and tracker doctor verify connection, project, statuses and transitions` + unit `tracker doctor reports missing bindings...`; ошибки 401/403/404 — `tracker-jira-contract.test.mjs` | покрыто (тест проверяет connection/myself; проект/статусы/переходы проверяет doctor; 403-путь покрыт contract-тестом) |
| 5 | `task start` создаёт ровно один issue и link; `task show` показывает `PROJ-123` и URL | E2E `start enqueues exactly one create op and sync links key and URL to the task` (+ `tracker_events`, `tracker_links`, `Tracker:`-строка) | покрыто |
| 6 | Повторная доставка после таймаута не создаёт второй issue (поиск по метке) | E2E `timeout after create retries by label search without creating a duplicate` + existing `tracker-sync.test.mjs` | покрыто |
| 7 | `in_progress/blocked/done` → переходы; `done` → комментарий со score и ссылкой на отчёт | E2E `done enqueues a Done transition and comment with score and report path` (transition Done + resolution + comment body `8/10` и `Reports/TRK-1.md`); переходы status/blocked — existing `tracker-outbox`/`tracker-sync` | покрыто (в E2E добавлен и закрыт gap reportPath в комментарии) |
| 8 | Offline: задача создана, op pending, 0 HTTP; sync создаёт issue один раз | E2E `offline mode creates only an outbox operation and sync creates the issue once` + existing offline sync tests | покрыто |
| 9 | 429/500 retry с backoff; 400/401 сразу понятная ошибка без повторов | E2E `429 and 500 responses retry with backoff and succeed after recovery`, `401 fails immediately...`, `400 fails immediately...`; `tracker-http.test.mjs` | покрыто |
| 10 | Секрет не попадает в JSON/логи/ошибки/аргументы | E2E `secrets stay out of status, logs, JSON and stored errors...` + `assertNoSecrets` во всех сценариях; `tracker-config.test.mjs` (`--token` запрещён) | покрыто для CLI/core; tracker-MCP-инструментов в MVP нет (MCP-слой — фаза 2) |
| 11 | `npm test` и `npm run check` зелёные; тесты без реальной сети | 216/216, Syntax OK 77 files; fake Jira только `127.0.0.1` ephemeral | покрыто |
| 12 | Документация `trackers.md`, `integration-api.md` (BB vs tracker), skill `tracker-protocol` как draft | `docs/trackers.md`, `docs/integration-api.md`, `skills/internal/tracker-protocol/SKILL.md` + project draft `.agents/skills/tracker-protocol/SKILL.md` (`project_skills.status=draft`) | покрыто; skill не active, promote не выполнялся |

### Честные gaps и ограничения MVP

- **`.ai/integrations.yml` не подключён к runtime-маппингу:** файл валидируется, но `tracker_projects.config` при `bind` остаётся `{}`; runtime использует дефолтный маппинг. Загрузка/UI-настройка маппинга — фаза 2; отмечено в docs и skill.
- **Pull/import, Confluence, Cloud v3/ADF, вложения, `tracker conflicts/resolve/link`, `tracker map`** не реализованы; `tracker_conflicts` — только схема. Конфликт создания (>1 issue по метке) виден как `failed` с `Create conflict...`, автоматического разрешения нет.
- **`tracker test`** проверяет только подключение (`/myself`), доступность проекта/статусы/переходы — `tracker doctor`; это осознанное разделение, но §8.2 п.4 в части «test подтверждает доступ к Jira-проекту» закрыт через doctor, а не через один test.
- **MCP/публичный API:** tracker-методы не экспортированы в `src/aks/api.mjs` и `src/aks/mcp.mjs` в этой итерации; MCP-аргументы с секретами отсутствуют как поверхность. BB UI — T-14.
- **Skill draft:** файл лежит в `skills/internal/tracker-protocol/SKILL.md` (как указано в T-11) и дополнительно создан project-draft через `aks project skills draft` (`.agents/skills/tracker-protocol/SKILL.md`, статус `draft`, promote не вызывался). Осторожно: `skills/internal/` — локальный system-источник; будущий `aks skills sync` может установить его как active system-навык без явного promote. Чтобы сохранить черновик, sync/promote не запускались; человек должен решить, перемещать ли файл в черновики/исключать из источника перед sync.
- **Секреты в тестах:** E2E использует фиктивные токены в temp env; сервер получает `Authorization` внутри loopback-процесса, наружу ничего не уходит; `dbDump`/stdout/stderr/JSON проверяются на отсутствие обоих токенов.
- **Timer:** задание `aks-tracker-sync` уже зарегистрировано в `timers.mjs` (каждые 15 минут) и проверено существующим тестом; в этой задаче таймер не переустанавливался.

## 3. Result

T-11 выполнена: добавлен E2E-набор `tracker-e2e.test.mjs` (10 тестов, 0 fail), закрыты найденные RED-пробелы — минимальный `aks tracker doctor` с проверкой bindings/секрета/подключения/проекта/статусов/переходов и exit 1 при ошибке, optional-методы Jira-адаптера, а также score/reportPath в комментарии `done`; написаны полный `docs/trackers.md` и обновлён `docs/integration-api.md` с явным разделением BB-binding и tracker-binding; создан draft skill `tracker-protocol` без активации. `npm test` — 216/216, `npm run check` — 77 файлов, coverage 91.71 %, mutation 100 (ручная оценка). GREEN evidence и финальные метрики записываются в AKS на текущем артефакте после этого отчёта; `aks task done`/`aks task verify` не вызывались, коммит не делался.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Какую цель преследовал и достиг ли её?** Цель — приёмка MVP трекеров по §8.2, документация и draft skill. Достигнуто: 10 E2E/unit тестов на локальном fake Jira, включая start→outbox→issue→link+events, timeout→label search без дубля, offline→sync, 429/500 backoff, 400/401 immediate failure, done→transition+comment со score и `Reports/TRK-1.md`, redaction; `tracker test`/`doctor` работают на фейке; docs и skill добавлены. Не входившие в MVP pull/import/Confluence/MCP/BB UI явно перечислены как gaps.
2. **Чем проверил, что цель достигнута?** RED зафиксирован 3 упавшими тестами и 3 верифицированными `task run --expect fail` (run_mxv2m8ah_f0130f9d, run_mxv2mf2f_ce0470e0, run_mxv2mfrs_3a862004); GREEN — 10 новых тестов (9 integration + 1 unit), полный `npm test` 216/216, `npm run check` Syntax OK 77 файлов, coverage 91.71 %, mutation 100; после записи GREEN evidence `aks task tdd-status AKS-34` должен иметь пустые issues; отдельно проверены docs/trackers.md, docs/integration-api.md, `project skills list --all` (tracker-protocol: draft, global отсутствует) и отсутствие токенов в выводах/БД.
3. **Что могло пойти не так и как исключил?** Дедлок `spawnSync` с loopback-сервером в одном процессе — перевёл запуск CLI в тестах на асинхронный `spawn`; утечка секрета через echo сервера/`last_error`/логи — проверяется `assertNoSecrets` по stdout/stderr/JSON/dbDump во всех сценариях; дубль issue после timeout — fake-сервер создаёт issue до задержки, а worker ищет по метке и не делает второй POST; повторные ретраи 400/401 — проверено `attempts=1`, `status=failed` и отсутствием HTTP на следующем sync; поломка существующих контрактов из-за новых полей payload — полный suite 216/216 и профильные tracker-тесты зелёные; артефакт evidence — все правки файлов (включая `Reports/AKS-34.md`) сделаны до финальной записи GREEN/метрик, после неё файлы не меняются.
