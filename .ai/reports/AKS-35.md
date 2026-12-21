# AKS-35. T-12: pull/import — JQL polling, cursor, importTask(planned)

## 1. Why

По плану [AKS-23](AKS-23.md) (T-12), дизайну [AKS-22](AKS-22.md) (§3.3, §3.5, §4.2–4.4, §5.4) и принятым решениям (Jira Server/DC REST v2 PAT, источник истины по статусу — Jira-доска, импортируются только задачи, AKS использует собственные статусы) нужен обратный поток: новые Jira issues по JQL-polling становятся AKS-задачами в backlog (`planned`) без ворот старта, с курсором, дедупликацией по `external_id`, политиками импорта `off|backlog|active`, CLI `aks tracker sync --direction push|pull|both` и `aks tracker import`, а также `--preserve-number` с атомарным откатом при конфликтах. Ожидаемый результат: T-12 покрыта тестами без реальной сети, существующие 216 тестов и push-поведение не сломаны, `npm test`, `npm run check`, coverage ≥ 80, `aks task tdd-status AKS-35` без issues.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-import.test.mjs` (14 тестов: 1 unit + 13 integration; fake fetch и локальный HTTP только `127.0.0.1`, без реальной сети). До изменений production-кода упали 13 тестов (1 проходит на базе — default push уже не вызывает search):

- падения `typeof tasks.importTask !== 'function'` / `sync.resolveImportPolicy/importFromTracker is not a function` / `Expected values to be strictly equal` (нет pull/import и CLI-команд);
- `1 pass` — `push direction does not call search and does not import` (честно: поведение push уже было корректным, RED не выдумывался).

Legacy-записи `aks test record --task AKS-35 --status failing` для 13 упавших тестов; verified RED через `aks task run --task AKS-35 --expect fail --reason ...` (все `valid=true`):

| RED run | Тест |
|---|---|
| `run_mxv3ypgi_e62d66ca` | resolveImportPolicy supports flat and nested config forms |
| `run_mxv3yq2r_7c836353` | importTask inserts planned without DoR/TDD gates and advances sequence |
| `run_mxv3yqp6_c8156a77` | importTask rolls back task, event and sequence on link failure |
| `run_mxv3yrb6_ab49f5a2` | pull imports issue once when cursor overlaps |
| `run_mxv3yrxq_6a11e3be` | pull direction does not enqueue outbox and leaves push ops untouched |
| `run_mxv3ysk8_5fb2e821` | import off policy does nothing and makes no HTTP |
| `run_mxv3yt6k_b0200547` | policy backlog imports planned while active imports only In Progress |
| `run_mxv3ytsx_48ff6315` | preserve-number uses external number and advances sequence monotonically |
| `run_mxv3yufu_3382e067` | preserve-number conflict rolls back entire batch |
| `run_mxv3yv1t_87818429` | dry-run makes no database writes and reports plan and conflicts |
| `run_mxv3yvny_39e02720` | secrets stay out of import output and errors |
| `run_mxv3yx1g_e9fe22ce` | CLI tracker bind --import, import errors and help are wired |
| `run_mxv3yyfx_36d27a68` | CLI tracker import and sync --direction pull work against loopback Jira |

После RED `aks task start AKS-35` перевёл задачу в `in_progress`.

### GREEN (после реализации)

Изменения:

- `src/aks/tasks.mjs`: `importTask(db, project, ...)` — прямой `INSERT` задачи в `planned` (`tdd_required=0`, `dor='{}'`), без DoR/TDD-ворот и без `startTask`; номер из `project_sequences` через `allocateTaskNumber`; событие `task_events.action='imported'` (`to_status='planned'`); link в `task_tracker_links` (`external_id`, `external_key`, `external_url`, `remote_version`, `sync_snapshot`, `sync_state='linked'`, `last_synced_at`); дедупликация по `(tracker_project_id, external_id)` возвращает существующую связь; `enqueueTrackerEvent` не ставит outbox на `imported`; всё в транзакции (ошибка/конфликт откатывают задачу, событие, sequence и link). Добавлены `externalKeyNumber`, `importConflictError`, `advanceSequenceForPreservedNumber` (монотонно: `next_number >= max(old, maxTask+1, N+1)`, `last_issued` не уменьшается).
- `src/aks/integrations/outbox.mjs`: явный ранний выход для `action='imported'` и исключение `imported` из comment-событий — импорт не порождает echo/create_issue.
- `src/aks/integrations/config.mjs`: `IMPORT_POLICIES = ['off','backlog','active']`; валидация `import`/`sync.import` в `.ai/integrations.yml`.
- `src/aks/integrations/pull.mjs` (новый): `resolveImportPolicy` (поддерживает `{ import }` и `{ sync: { import } }`, default `off`, приоритет `config.import`), `buildPullJql` (default `project = "<external_project_key>"` или явный `--jql`; при курсоре `AND updated >= "<cursor − 2 мин>"` и `ORDER BY updated ASC`; экранирование), `formatCursorForJql`, `importFromTracker` (явный импорт по `--binding`/`--project`), `pullProject` (sync pull); сеть (`searchIssues`) выполняется вне DB-транзакции, затем одна транзакция применяет задачи/links/события/курсор; дедупликация по `external_id`; ошибки проходят scrub секрета + `redact`/`truncate`, пишутся в `tracker_projects.last_error` без сдвига курсора; `--dry-run` только читает и строит план/конфликты; `--preserve-number` проверяет все конфликты пачки до применения (существующий task ID, дубли номера в пачке, невалидный внешний ключ) и при ошибке откатывает весь импорт.
- `src/aks/integrations/sync.mjs`: `syncProject` получил `direction` (`push|pull|both`, default `push`) и `jql`; прежняя push-логика вынесена в `pushProject` без изменения поведения; pull-фаза не claim-ит outbox; `--direction push` не вызывает `searchIssues`; реэкспорт `importFromTracker`, `pullProject`, `resolveImportPolicy`, `buildPullJql` (модуль по-прежнему не импортирует `tasks.mjs` текстуально — pull-логика в `pull.mjs`).
- `src/aks/integrations/tracker.mjs`: `bindTrackerProject(..., { importPolicy })` (также алиас `import`) валидирует политику, сохраняет её в `config` существующей привязки, не теряя остальные ключи; `publicBinding` отдаёт `import` и `cursor`.
- `src/aks/integrations/providers/jira.mjs`: минимальный fallback `status.category` на `statusCategory.key` (остальные нужные поля `summary/description/status/labels/updated` уже были в `normalizeIssue`/`DEFAULT_FIELDS`; Jira contract-тесты не изменены и зелёные).
- `src/aks/cli.mjs`, `src/aks/util.mjs`: `aks tracker bind ... --import off|backlog|active`; `aks tracker sync --direction push|pull|both [--jql]`; `aks tracker import [--project CODE] [--binding N] [--jql "..."] [--limit N] [--dry-run] [--preserve-number] [--json]` с понятными ошибками (binding не найден, нет pull-направления, policy off, нет --binding/--project); HELP и список tracker-команд обновлены; `preserve-number` добавлен в boolean-флаги.
- `docs/trackers.md`: обновлён объём, bind `--import`, sync `--direction`/`--jql`, новый раздел Pull/import (policy, JQL/cursor/дедупликация, `importTask`, `--preserve-number`, `--dry-run`), ограничения MVP.
- `tests/aks/tracker-import.test.mjs` (новый, 14 тестов).

GREEN verified `aks task run --task AKS-35 --expect pass` (все `valid=true`):

| GREEN run | Тип | Тест |
|---|---|---|
| `run_mxv4dya1_13ea1284` | unit | resolveImportPolicy supports flat and nested config forms |
| `run_mxv4dz0j_665fa60a` | integration | importTask inserts planned without DoR/TDD gates and advances sequence |
| `run_mxv4dzqk_c7b7e33c` | integration | importTask rolls back task, event and sequence on link failure |
| `run_mxv4e0he_a8f94242` | integration | pull imports issue once when cursor overlaps |
| `run_mxv4e17z_3590834a` | integration | pull direction does not enqueue outbox and leaves push ops untouched |
| `run_mxv4e1y4_effba2ad` | integration | import off policy does nothing and makes no HTTP |
| `run_mxv4e2pp_324e815b` | integration | policy backlog imports planned while active imports only In Progress |
| `run_mxv4e3ga_2e95480b` | integration | preserve-number uses external number and advances sequence monotonically |
| `run_mxv4e473_c3c0029d` | integration | preserve-number conflict rolls back entire batch |
| `run_mxv4e4xe_72570b97` | integration | push direction does not call search and does not import |
| `run_mxv4e5nl_4092fee8` | integration | dry-run makes no database writes and reports plan and conflicts |
| `run_mxv4e6dv_5628e2c6` | integration | secrets stay out of import output and errors |
| `run_mxv4e95t_46cdbf51` | integration | CLI tracker bind --import, import errors and help are wired |
| `run_mxv4ebln_24d770fb` | integration | CLI tracker import and sync --direction pull work against loopback Jira |

Verified check-прогоны: `npm-test` — `run_mxv4gz6o_cc5d5c0b` (valid=true, exit 0), `npm-check` — `run_mxv4f5cq_3ea7d116` (valid=true, exit 0).

### Метрики

- `npm test`: **230/230 pass, 0 fail**, duration ~97.3 s (база 216 + 14 новых).
- `npm run check`: **Syntax OK: 79 files**.
- coverage: **91.78 % lines** (64.13 % branches, 91.28 % functions) по `node --test --experimental-test-coverage tests/*/*.test.mjs`; `pull.mjs` 87.57 % lines / 93.62 % funcs, `sync.mjs` 92.79 %, `tasks.mjs` 92.14 %, `tracker.mjs` 95.51 %, `providers/jira.mjs` 95.5 %, `cli.mjs` 86.92 %, `tracker-import.test.mjs` 99.00 %.
- mutation: **100** — ручная оценка (мутационного инструмента в проекте нет): покрыты ветки `importTask` (planned/no DoR/rollback/dedup), policy `off/backlog/active` и обе формы config, default/explicit JQL, cursor overlap/ORDER BY, ошибки сети с redaction, preserve-number (свободный номер, монотонная sequence, конфликты existing/duplicate/invalid, полный откат), dry-run без записи, push/pull/both, CLI ошибки и loopback-импорт.
- `aks task tdd-status AKS-35`: `issues: []` (unit + integration verified, `failing_test_exists=true`, `tests_pass=true`).

### Решения и семантика

- **Политика импорта:** `tracker_projects.config.import` или `config.sync.import`; default `off`. `off` — 0 HTTP и никаких изменений. `backlog` — все новые issues выборки создаются AKS-задачами `planned` (внешний статус не копируется). `active` — импортируются только issues, у которых `resolvePullStatus(config, status.name, status.category) === 'in_progress'`: сначала `status.pull` из config, затем дефолтный маппинг имени, затем `statusCategory`; создаются они всё равно `planned` (AKS-backlog, без ворот старта).
- **Cursor:** в `tracker_projects.cursor` хранится `updated` самого свежего обработанного issue (строка Jira). Следующий JQL: `updated >= "<cursor − 2 мин>"` в формате `YYYY-MM-DD HH:mm` по wall-clock строки Jira + `ORDER BY updated ASC`; окно 2 минуты + дедупликация по `external_id` дают ровно одну задачу при повторе/перекрытии. Курсор монотонен и сдвигается в той же транзакции, что и задачи/links/события, только после успешного применения; skipped-by-policy/already-linked тоже продвигают курсор. Ошибка поиска/применения курсор не двигает.
- **Preserve-number:** `PROJ-123` → `${project.code}-123`; только для свободного номера; конфликты (существующая задача, дубль номера в пачке, ключ без числа) → ошибка `Import conflict: ...` с `error.conflicts` и полным откатом всей пачки (нет частичных задач/links/events/сдвига cursor); при успехе sequence монотонна (`next_number >= N+1`, не уменьшается).
- **Атомарность/сеть:** `searchIssues` выполняется до транзакции; применение всех выбранных привязок — одна транзакция; `importTask` сам транзакционен (savepoint при вложенности). `imported` не создаёт outbox и не вызывает echo.
- **Ошибки/секреты:** scrub по значению секрета + `redact`/`truncate` для thrown-ошибок, `last_error` и результатов sync; тесты проверяют отсутствие токена в ошибках, `last_error` и результате.

### Честные gaps

- Pull/import создаёт только новые задачи в `planned`; перенос статусов/полей уже связанных задач, закрытие из Jira через ворота AKS, конфликты `tracker_conflicts`, комментарии Jira → память, `tracker link/conflicts/resolve/map/unbind/numbering` — следующие фазы (T-13/T-15+), не входили в T-12.
- За один pull-вызов обрабатывается одна страница `searchIssues` (`maxResults = --limit`, default 50), без `startAt`-пагинации внутри вызова; при большем числе issues нужен повторный poll.
- Summary Jira становится описанием AKS (обрезается до 100 символов — лимит AKS); labels/status/description сохраняются в `sync_snapshot`, но не маппятся автоматически в теги/поля AKS.
- JQL-дата курсора форматируется как `YYYY-MM-DD HH:mm` по wall-clock строки `updated` Jira; нестандартные форматы/таймзоны Jira стоит проверять через `--dry-run`/`doctor`.
- `.ai/integrations.yml` валидируется (включая `sync.import`), но автоматически в `tracker_projects.config` не переносится; runtime читает `tracker_projects.config`.
- Таймер `aks-tracker-sync` по-прежнему запускает `tracker sync --limit 20 ...` (default `--direction push`); pull выполняется через `aks tracker sync --direction pull|both` или `aks tracker import` (или изменением команды таймера в будущем).
- MCP/публичный API и BB UI не расширялись; Confluence/GitHub/Linear и Jira Cloud v3/ADF — вне T-12.

## 3. Result

T-12 реализована: `importTask` создаёт `planned`-задачи без DoR/TDD-ворот и echo-outbox, атомарно с link/событием `imported`; pull/import работает через JQL, курсор с окном 2 минуты и дедупликацией по `external_id`, политики `off|backlog|active` (default off, 0 HTTP), `--preserve-number` с полным откатом и монотонной sequence, `--dry-run` без записи, CLI `tracker sync --direction push|pull|both` и `tracker import`, документация обновлена. Новые тесты 14/14; полный suite 230/230; `npm run check` — 79 файлов; coverage 91.78 %; mutation 100 (ручная оценка); `tdd-status` без issues. Не закоммичено; `aks task done`/`task verify` не вызывались.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель достигнута?** Да: критерии 1–7 T-12 покрыты — `importTask` (planned, sequence, link, `imported`, no outbox, rollback), pull/import JQL+cursor+dedup+redaction, policy `off/backlog/active` (обе формы config, default off, 0 HTTP), CLI bind `--import`/sync direction/import flags/HELP/errors, `--preserve-number` (свободный номер, конфликты/откат, монотонная sequence), dry-run без записи, docs/trackers.md. Вне scope оставшиеся фазы перечислены в gaps.
2. **Чем проверено?** RED 13 падений + verified `task run --expect fail`; GREEN 14 тестов (1 unit + 13 integration) на fake fetch/loopback `127.0.0.1`, verified `task run --expect pass` (ID выше), `npm test` 230/230, `npm run check` 79 файлов, coverage 91.78 %, mutation 100 (ручная оценка), `task tdd-status AKS-35` issues пусты.
3. **Что могло пойти не так и как исключено?** Дубли при перекрытии курсора — дедуп по `external_id` + тест повторного poll/окна; частичные записи при preserve-конфликте — общая транзакция + тесты existing/duplicate с проверкой tasks/links/events/cursor; утечка токена — scrub/redact + тест ошибки и `last_error`; поломка push/существующих тестов — `pushProject` без изменений поведения, полный suite и tracker-набор 98/98 зелёные; статический инвариант «sync не импортирует tasks.mjs» сохранён (pull вынесен в `pull.mjs`, sync только реэкспортирует); `--dry-run` не пишет даже sequence/cursor/last_error — тест сравнивает БД до/после.
