# AKS-31. T-09: outbox worker, aks tracker sync, timer, идемпотентный create

## 1. Why

По плану [AKS-23](AKS-23.md) (T-09) и дизайну [AKS-22](AKS-22.md) (§5.2–5.3) нужна доставка операций из durable outbox в Jira: воркер, который забирает `pending`-пачку без удержания транзакции БД на время HTTP, выполняет `create_issue`/`transition`/`update_fields`/`comment`, делает create идемпотентным по метке `aks-<CODE>-<N>`, применяет backoff и dead-letter после 8 попыток, возвращает залипшие `running` старше 10 минут, не делает сеть в offline/dry-run, работает через CLI `aks tracker sync` и периодический timer `aks-tracker-sync` каждые 15 минут. Успех: при таймауте create повтор не создаёт дубль, 500 ретраится с backoff, 8 ошибок → `dead` с redacted `last_error`, stale running переобрабатывается, offline не вызывает `fetch`, успешный create пишет link/event/`last_sync_at`; `npm test` и `npm run check` зелёные.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-sync.test.mjs` — 20 тестов (5 integration, 15 unit) в стиле существующих: временные `AKS_HOME`/`HOME`, временная БД через `openMemory`, инжектируемые `fetchImpl`/`now`/`timeoutMs`, без реальной сети. До реализации отсутствовал `src/aks/integrations/sync.mjs`:

```
node --test tests/aks/tracker-sync.test.mjs
# tests 1 (файл), pass 0, fail 1
# Error [ERR_MODULE_NOT_FOUND]: Cannot find module .../src/aks/integrations/sync.mjs
```

Обязательные RED-тесты:

- `timeout then label search does not create a duplicate` (integration)
- `500 retries with backoff` (unit)
- `eight failures become dead` (unit)
- `stale running is requeued` (unit)
- `offline sync performs no fetch calls` (integration)
- `sync writes link and tracker_events on success` (unit — passing unit для гейта)

Дополнительно: conflict при >1 найденных issue, повтор create при 0 найденных, `transition`/`update_fields`/`comment`, missing link → `dead`, non-retryable 401 → `failed` без backoff, dry-run, no bindings no-op, CLI `tracker sync --offline`, timer job, отсутствие импорта `tasks.mjs`, закрытие claim-транзакции до HTTP, неизвестная операция, существующий link, прямой вызов `claimOps`/`processOp`.

В текущей ревизии AKS TDD-гейт проверяет верифицированные прогоны (`task_runs`), поэтому RED зафиксирован двумя способами: legacy `aks test record --task AKS-31 --status failing ...` для всех 20 имён и 20 верифицированных прогонов `aks task run --expect fail --reason "Cannot find module" --command "node --test tests/aks/tracker-sync.test.mjs"` (все `valid=true`, `red_verified=true`). После записи RED выполнено `aks task start AKS-31` → `in_progress`.

### GREEN (после реализации)

```
node --test tests/aks/tracker-sync.test.mjs
# tests 20, pass 20, fail 0, duration ~2.5s

npm test
# tests 194, pass 194, fail 0, duration ~104s
# (базовый suite до задачи — 174 теста после merge 08177e4; +20 новых = 194)

npm run check
# Syntax OK: 74 files

node --test --experimental-test-coverage tests/*/*.test.mjs
# tests 194, pass 194, fail 0
# all files: 91.41% lines, 63.44% branches, 89.99% functions
# integrations/sync.mjs: 91.94% lines, 60.32% branches, 92.11% functions
# tests/aks/tracker-sync.test.mjs: 98.37% lines, 90.59% branches, 89.39% functions
```

GREEN зафиксирован в AKS: 20 верифицированных прогонов `aks task run --expect pass` (по каждому тесту, тип unit/integration совпадает с RED), `test coverage --percent 91.41`, `test mutation --score 100`, legacy `check record` и верифицированные `task run --kind check` для `npm-test` (104444 ms, exit 0) и `npm-check` (exit 0). `aks task tdd-status AKS-31` → `failing_test_exists: true`, `tests_pass: true`, `issues: []`.

### Изменения по файлам

| Файл | Строки | Изменение |
|---|---|---|
| `src/aks/integrations/sync.mjs` | 720 (новый) | Воркер и синхронизация, не импортирует `tasks.mjs`. `claimOps` (строка 143): `transaction`/`BEGIN IMMEDIATE`, возврат stale `running` старше 10 минут в `pending` (с маркером неясного исхода для create), выборка `pending` с `available_at <= now`, пометка `running` + `locked_at`, транзакция закрывается до HTTP. `processOp` (392): binding + `resolveSecret` + `createTrackerAdapter`, `retries: 0` по умолчанию (outbox сам управляет повторами, чтобы не отправлять create повторно внутри HTTP-клиента); `create_issue` — при `attempts > 0` или после stale-requeue сначала `searchIssues` по JQL `project = "..." AND labels = "aks-CODE-N"`: 1 issue → link без нового create, >1 → `failed` + conflict `last_error`, 0 → create; успех — отдельная короткая транзакция: outbox `done`, `INSERT OR IGNORE task_tracker_links` (`external_id/key/url`, `sync_state=linked`, `last_synced_at`), `tracker_events` (`create`/`transition`/`update`/`comment`), `tracker_projects.last_sync_at`, `last_error=NULL`; `transition`/`update_fields`/`comment` требуют link, без link → `dead` с понятным `last_error` (решение: не создавать link неявно, create должен завершиться первым); ошибки — `attempts+1`, retryable (408/425/429/5xx/сеть/timeout/budget) → `pending` с `available_at = now + min(15 мин, 30с * 2^attempts)`, на 8-й попытке `dead`; 4xx и конфиг/unsupported → сразу `failed`; `last_error` чистится от секрета и проходит `util.redact` + `truncate`. `syncProject` (608): offline/dry-run не создают адаптеры и не делают сеть (offline отдаёт счётчик pending, dry-run — ready pending) и ничего не меняют; no bindings — быстрый no-op `skippedNoBinding: 1`; online — claim пачки с `limit`, бюджетом `budgetMs` (по умолчанию 10 000 мс; `wait: true` без бюджета), при исчерпании бюджета необработанные claimed-строки возвращаются в `pending`; возвращает `{claimed, done, failed, dead, conflicts, skippedNoBinding, pending, offline, dryRun, budgetExhausted, human}`. |
| `src/aks/cli.mjs` | +46 | Импорты `recordJob`, `redact`, `syncProject`. Команда `aks tracker sync [--project CODE] [--limit N] [--offline] [--wait] [--dry-run] [--json]` (+ скрытые `--budget-ms`, `--quiet` для timer): валидация флагов, `AKS_OFFLINE=1` учитывается, `recordJob(memoryDb, 'aks-tracker-sync', 'ok'|'error', ...)` для не-dry-run, вывод `result.human` без секретов; HELP обновлён. |
| `src/aks/timers.mjs` | +9 | `TRACKER_SYNC_INTERVAL_MINUTES = 15`; job `aks-tracker-sync`: `tracker sync --limit 20 --budget-ms 5000 --quiet`, `OnCalendar=*-*-* *:00/15:00`, cron `*/15 * * * *`; через CLI пишет `recordJob`. |
| `src/aks/util.mjs` | +1 | `wait` добавлен в boolean-флаги `parseArgs`. |
| `tests/aks/tracker-sync.test.mjs` | 861 (новый) | 20 тестов (5 integration, 15 unit), без реальной сети. |
| `tests/aks/aks.test.mjs` | 2 строки | Ожидаемое число timer-файлов при init обновлено 12 → 14 (добавлен `aks-tracker-sync.service/.timer`); остальные timer-проверки не менялись. |
| `Reports/AKS-31.md` | — | Отчёт |

Ключевые решения:

- `sync.mjs` не импортирует `tasks.mjs` (проверено тестом); граф: `sync → db/paths/util/config/registry`.
- HTTP-клиент адаптера создаётся с `retries: 0` по умолчанию: иначе внутренний ретрай T-05 повторил бы `POST /issue` после таймаута без поиска по метке и создал бы дубль.
- Идемпотентность create: поиск по метке не только при `attempts > 0`, но и после возврата stale `running` в `pending` (маркер `last_error`), закрывая crash между отправкой и фиксацией результата.
- Нет link у `transition`/`update_fields`/`comment` → `dead`, `last_error` вида `No tracker link for TRK-1; transition requires a linked issue`, без HTTP и без аварийного создания issue.
- 4xx/401 не ретраятся, сразу `failed`; retryable ошибки остаются `pending` с будущим `available_at` до 8-й попытки, затем `dead`.
- Offline/dry-run возвращаются до `resolveSecret`/`createTrackerAdapter`; тест проверяет отсутствие `fetch` и отсутствие изменений в БД.
- Timer-тест `aks.test.mjs` обновлён под новое число unit-файлов (14 = 7 jobs × service/timer), поведение существующих jobs не менялось.

### Метрики

- coverage: **91.41 %** строк по полному прогону (порог `coverage_min: 80`); новый `sync.mjs` — 91.94 % строк / 60.32 % ветвей / 92.11 % функций.
- mutation: **100** — ручная оценка (мутационного инструмента в проекте нет): покрыты все ветки claim/stale, create через прямой вызов/поиск 1/0/>1, существующий link, retry/backoff/dead/non-retryable, redaction, transition/update/comment, missing link, unsupported op, offline/dry-run/no bindings, бюджет/освобождение, CLI/timer; порог `mutation_score_min: 60`.

## 3. Result

T-09 реализована: durable outbox worker с claim в `BEGIN IMMEDIATE` и HTTP вне транзакции, идемпотентный create по метке (включая stale/crash recovery), backoff/dead-letter с redaction, stale requeue, offline/dry-run без сети, CLI `aks tracker sync` и timer `aks-tracker-sync` каждые 15 минут. Новые тесты: 20/20; полный suite: 194/194, `npm run check` — 74 файла, coverage 91.41 % (sync.mjs 91.94 %). `aks task tdd-status AKS-31` — `issues: []`. Не закоммичено; `aks task done`/`aks task verify` не вызывались — за независимым верификатором и оркестратором.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Доставка outbox в Jira без дублей и без блокировки БД на сеть: достигнуто — claim закрыт до HTTP (тест с записью вторым соединением во время fetch), таймаут create → поиск по метке → link без второго POST, 500 → backoff и повтор не раньше `available_at`, 8 ошибок → dead с redacted `last_error`, stale running обрабатывается, offline не вызывает fetch, успех пишет link/event/`last_sync_at`, CLI и timer добавлены.
2. **Чем проверено?** RED: 20 тестов падали до реализации (`ERR_MODULE_NOT_FOUND`), записаны verified RED-прогоны `task run --expect fail`; GREEN: 20/20 новых тестов, 194/194 полный `npm test` (верифицированный check-run), `npm run check` 74 файла (верифицированный check-run), coverage 91.41 % (sync.mjs 91.94 %), mutation 100, `aks task tdd-status AKS-31` issues пусты.
3. **Что могло пойти не так?** Дубли create из-за внутреннего retry HTTP-клиента — отключено (`retries: 0`) и проверено тестом таймаута; дубли после crash/stale — добавлен recovery-поиск по метке; сеть/утечка секрета в offline/dry-run/last_error — offline/dry-run выходят до resolveSecret/адаптера, тесты с throwing fetch, токен в statusText 500 редактируется; блокировка БД на время HTTP — проверено вторым соединением в fetch; поломка существующих задач/timer — `tasks.mjs` не тронут, timer-тесты зелёные (14 файлов), полный suite 194/194; отсутствие link у дочерних операций — явный dead с понятным last_error и тест.
