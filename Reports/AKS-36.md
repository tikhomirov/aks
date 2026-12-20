# AKS-36. T-13: конфликты синхронизации и защита ворот AKS

## 1. Why

По плану [AKS-23](AKS-23.md) (T-13), дизайну [AKS-22](AKS-22.md) (§3.3, §5.4–5.5) и принятому решению «источник истины по статусу — Jira-доска для импортированных задач, импортируются только задачи» нужно закрыть разрыв T-12: связанный issue, обновлённый в Jira, не должен молча перезаписывать локальную задачу (никакого last-write-wins), а remote Done/закрывающий статус не может обходить TDD/DoR/DoD-ворота AKS. Ожидаемый результат: 3-way проверка base/local/remote по `description` и `status`, открытые конфликты `tracker_conflicts`, защита ворот (`remote_closed`, `allow_remote_close` только для не-gated), echo suppression без циклов `outbox ↔ pull`, CLI `tracker conflicts` / `tracker resolve` (`--local|--remote|--merge`), обновлённая документация и зелёный полный suite без реальной сети.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-conflicts.test.mjs` (fake fetch/loopback без реальной сети). Первый прогон: **16 fail / 0 pass** на базе `018666d` (отсутствовали base snapshot, обновление связанных issues, конфликты, `allow_remote_close`, CLI-команды и push-обновление snapshot). Записаны failing-тесты через `./bin/aks test record --task AKS-36 --status failing --name ... --type integration` и verified RED через `./bin/aks task run --task AKS-36 ... --expect fail --json` (все `valid=true`), затем `./bin/aks task start AKS-36` перевёл задачу в `in_progress`.

| RED run | Тип | Тест |
|---|---|---|
| `run_mxv5azo3_c48478fb` | integration | pull stores base local/remote snapshot and remote_version for imported links |
| `run_mxv5b34c_70f87d28` | integration | remote Done on gated task opens remote_closed conflict without closing |
| `run_mxv5b3uk_24a15e7e` | integration | allow_remote_close is ignored for gated tasks |
| `run_mxv5b4ld_5bf2fc98` | integration | allow_remote_close closes non-gated tasks in flat and nested config |
| `run_mxv5b5bg_592c7d19` | integration | concurrent description changes create one conflict and keep local value |
| `run_mxv5b62e_b5829f8e` | integration | remote-only description and non-closing status apply with origin remote and no outbox |
| `run_mxv5b6t8_7ec68895` | integration | open conflict blocks only its field while other remote-only fields apply |
| `run_mxv5b7pa_c78ed701` | integration | CLI tracker conflicts lists open/all conflicts with required fields and help is wired |
| `run_mxv5b8gl_0f2958cd` | integration | resolve --local keeps local value, queues push, and prevents repeat conflict |
| `run_mxv5b96y_8254af21` | integration | resolve --local on gated remote_closed keeps status and queues transition |
| `run_mxv5b9yl_972c0faf` | integration | resolve --remote applies remote without echo and refuses gated remote_closed |
| `run_mxv5bapj_22d33f6f` | integration | resolve --merge merges description deterministically and rejects status merge |
| `run_mxv5bbfm_7d9ce767` | integration | push updates snapshot and next pull has no false conflict or echo outbox |
| `run_mxv5bc5q_2c171fda` | integration | secrets are redacted in conflicts output and resolve errors |
| `run_mxv5bcw6_04314eeb` | integration | legacy link without snapshot is handled safely and gated close is still blocked |
| `run_mxv5bdnc_915472fb` | integration | T-12 legacy import snapshot is migrated and detects concurrent description edits |

После GREEN для требования `test_types: integration (required: unit)` качества добавлен 1 unit-тест на чистые helper'ы (`mergeDescriptions`, `allowRemoteClose`, snapshot parse/build); его RED-прогон не записывался, так как функция `conflicts.mjs` появилась уже в GREEN. Итог: 17 новых тестов (16 integration + 1 unit).

### GREEN (после реализации)

Изменения:

- `src/aks/integrations/snapshot.mjs` (новый): чистые функции `canonicalDescription`, `parseSnapshot`, `buildSnapshot`, `cloneBase`. Формат `sync_snapshot`: `{ version: 2, remote_version, base: { local: { description, status }, remote: { description, status } }, ...legacy summary/status/labels/updated }`. Для T-12-снимков и пустых snapshot предусмотрена безопасная миграция/baseline.
- `src/aks/schema.sql`, `src/aks/db.mjs`: `task_events.origin` (default `local`) и `tracker_conflicts.type` (default `diverged`), `tracker_conflicts.note`; миграция существующих БД через `ALTER TABLE`.
- `src/aks/tasks.mjs`: `recordEvent(..., origin)` пишет `origin` и передаёт его в outbox; `applyRemoteTaskUpdate(db, taskId, { description, status, note, timestamp })` атомарно применяет remote-only изменения без ворот и с `origin='remote'` (outbox не ставится).
- `src/aks/integrations/outbox.mjs`: `enqueueTrackerEvent` ранний выход при `origin === 'remote'`; `enqueueConflictResolutionPush` ставит `update_fields` (description) или `transition` (status) с dedupe `resolve:<conflictId>:...`.
- `src/aks/integrations/conflicts.mjs` (новый): `allowRemoteClose` (плоский `config.allow_remote_close` и `config.sync.allow_remote_close`), `isTaskGated`, `openConflictForField`, `openConflictCount`, `upsertConflict` (переиспользует открытый конфликт по `link_id+field`, без дублей), `listTrackerConflicts`, `mergeDescriptions`, `resolveTrackerConflict`; redaction значений/ошибок/заметок секретом привязки + `redact`.
- `src/aks/integrations/pull.mjs`: pull больше не пропускает уже связанные issues: для них выполняется 3-way проверка `base/local/remote` по `description` (Jira summary) и `status`; remote-only применяется через `applyRemoteTaskUpdate`; конфликт local+remote создаёт/обновляет открытый `tracker_conflicts`, `link.sync_state='conflict'`, локальная задача не перезаписывается; открытый конфликт блокирует только своё поле; `remote Done` на gated задаче даёт `remote_closed` и не закрывает; `allow_remote_close` закрывает только не-gated; обновляются base snapshot, `remote_version`, `last_synced_at`, `sync_state`, cursor; для новых импортов пишется rich snapshot с base local/remote.
- `src/aks/integrations/sync.mjs`: `completeOperation` после успешного `create_issue` / `update_fields` / `transition` обновляет `sync_snapshot` (base по затронутым полям) и `remote_version` (версия адаптера либо ISO-метка timestamp успешной синхронизации); адаптерные `version` пробрасываются из `createIssue`/`recovery`/`updateIssue`/`transitionIssue`; реэкспорт `listTrackerConflicts`/`resolveTrackerConflict`.
- `src/aks/cli.mjs`, `src/aks/util.mjs`: команды `aks tracker conflicts [--project CODE] [--all] [--json]` и `aks tracker resolve <id> --local|--remote|--merge [--note "..."] [--json]`; `local|remote|merge` добавлены в boolean-флаги; HELP и список tracker-команд обновлены; ошибки/вывод редактируются.
- `docs/trackers.md`: обновлены объём, новый раздел «Конфликты синхронизации и защита ворот AKS (T-13)» (3-way, snapshot, `allow_remote_close`, ворота, echo suppression, CLI, семантика resolve, redaction, границы с T-15), обновлены ограничения MVP.
- `tests/aks/tracker-conflicts.test.mjs` (новый, 17 тестов: 1 unit + 16 integration).

GREEN verified `./bin/aks task run --task AKS-36 --expect pass --json` (все `valid=true`, текущий артефакт):

| GREEN run | Тип | Тест |
|---|---|---|
| `run_mxv5pps5_d599883b` | unit | unit conflict helpers merge deterministic and allow_remote_close config forms |
| `run_mxv5pqrp_406b104c` | integration | pull stores base local/remote snapshot and remote_version for imported links |
| `run_mxv5prqh_17dae13f` | integration | remote Done on gated task opens remote_closed conflict without closing |
| `run_mxv5psqd_bdc98909` | integration | allow_remote_close is ignored for gated tasks |
| `run_mxv5ptpq_9ee9f5de` | integration | allow_remote_close closes non-gated tasks in flat and nested config |
| `run_mxv5puoz_2e9a7f26` | integration | concurrent description changes create one conflict and keep local value |
| `run_mxv5pvoc_33f70c84` | integration | remote-only description and non-closing status apply with origin remote and no outbox |
| `run_mxv5pwnk_5275d65f` | integration | open conflict blocks only its field while other remote-only fields apply |
| `run_mxv5pyb6_c531b49a` | integration | CLI tracker conflicts lists open/all conflicts with required fields and help is wired |
| `run_mxv5pzhf_78d8ccda` | integration | resolve --local keeps local value, queues push, and prevents repeat conflict |
| `run_mxv5q0ni_37f9fd6d` | integration | resolve --local on gated remote_closed keeps status and queues transition |
| `run_mxv5q27p_5a00367f` | integration | resolve --remote applies remote without echo and refuses gated remote_closed |
| `run_mxv5q3s7_f663d115` | integration | resolve --merge merges description deterministically and rejects status merge |
| `run_mxv5q4rt_0a8206ee` | integration | push updates snapshot and next pull has no false conflict or echo outbox |
| `run_mxv5q6hj_f0684a94` | integration | secrets are redacted in conflicts output and resolve errors |
| `run_mxv5q7h9_3e472dc2` | integration | legacy link without snapshot is handled safely and gated close is still blocked |
| `run_mxv5q8g3_005dd0ae` | integration | T-12 legacy import snapshot is migrated and detects concurrent description edits |

### Метрики

- `npm test`: **247/247 pass, 0 fail** (база 230 + 17 новых), duration ~98.3 s.
- `npm run check`: **Syntax OK: 82 files**.
- coverage (`node --test --experimental-test-coverage tests/*/*.test.mjs`): **92.20 % lines** (63.83 % branches, 91.47 % functions); новые/затронутые файлы: `conflicts.mjs` 94.30 %, `pull.mjs` 89.45 %, `snapshot.mjs` 97.18 %, `sync.mjs` 93.34 %, `tasks.mjs` 92.38 %, `outbox.mjs` 94.74 %, `cli.mjs` 87.15 %, `tracker-conflicts.test.mjs` 99.63 %.
- mutation: **100** — ручная оценка (мутационного инструмента в проекте нет): покрыты ветки 3-way (local-only/remote-only/both-conflict), remote-only description/status, оба поля конфликта и блокировка по полю, оба вида `allow_remote_close` (flat/nested), gated/non-gated, повторный poll без дубля, resolve `--local`/`--remote`/`--merge`, отказ gated `remote_closed`, ошибка merge для status, echo suppression push `update_fields`/`transition`, миграция legacy snapshot без snapshot и T-12-формата, redaction секрета в выводе/ошибках.
- `aks task tdd-status AKS-36`: `issues: []` (16 integration RED/GREEN + 1 unit GREEN, `failing_test_exists=true`, `tests_pass=true`).

### Решения и семантика

- **3-way:** `localChanged = local != base.local`, `remoteChanged = remote != base.remote`. Remote-only (`local == base`) применяется: description ← Jira summary (канонизируется/обрезается до лимита AKS 100), status ← `resolvePullStatus` (`status.pull` → default mapping → category). Если изменились обе стороны и значения расходятся — открытый конфликт `field=description|status` (`type=diverged`), локальное значение сохраняется; повторный poll обновляет/переиспользует тот же открытый конфликт. Открытый конфликт поля не блокирует применение другого поля без конфликта.
- **Ворота:** gated = `tdd_required=1` ИЛИ тег/kind `code` ИЛИ непустые DoR-поля. `remote Done`/любой закрывающий mapped-статус на gated задаче создаёт `type=remote_closed` (`field=status`, `local_value=текущий статус`, `remote_value=Done`), задача остаётся в работе, `aks task done` не вызывается. `allow_remote_close` (flat или nested `sync`) закрывает напрямую только не-gated; для gated игнорируется. Незакрывающие статусы применяются без эха.
- **Echo suppression:** `origin=remote` события не ставят outbox; успешный push `create_issue`/`update_fields`/`transition` обновляет base snapshot и `remote_version`. Сценарий «push description → pull того же значения» и «local status → push → pull того же статуса» дают 0 конфликтов и 0 новых outbox.
- **Resolve:** `--local` оставляет локальное значение, обновляет `base.remote` текущим remote (чтобы повторный poll не создал конфликт заново) и ставит outbox `update_fields`/`transition`; `--remote` применяет remote без эха и обновляет base, для gated `remote_closed` отказывает с инструкцией `aks task done`; `--merge` только для description, детерминированно сохраняет оба изменения (`local | remote` при конфликте одной строки) и ставит merged `update_fields`. Resolve пишет `resolution`, `resolved_by`, `resolved_at`, `note`, событие `resolve`, возвращает `link.sync_state='linked'` при отсутствии других открытых конфликтов и не плодит дубли.
- **Legacy:** пустой snapshot получает baseline из текущего состояния без перезаписи задачи (но gated remote close всё равно блокируется); T-12-снимок (`summary`/`status`/`updated`) мигрирует в base и позволяет детектировать последующие изменения.
- **Секреты:** значения конфликтов, note, task/link в ответе resolve и ошибки проходят через `scrubText` (подстановка `[REDACTED]` для секрета привязки + `redact`); `tracker conflicts` и `resolve` не печатают токен.

## 3. Result

T-13 реализована: base snapshot (`base.local`/`base.remote` для description/status + `remote_version`), 3-way pull для связанных issues с открытыми конфликтами без last-write-wins и без дублей, remote-only применение с `origin=remote` без outbox, защита ворот AKS (`remote_closed`, `allow_remote_close` только для не-gated), echo suppression на успешном push, CLI `tracker conflicts` / `tracker resolve --local|--remote|--merge [--note]`, redaction, миграция legacy snapshot и документация. Новые тесты 17/17 (16 integration + 1 unit); полный suite 247/247; `npm run check` — 82 файла; coverage 92.20 %; mutation 100 (ручная оценка); `tdd-status` без issues. Не закоммичено; `aks task done`/`task verify` не вызывались.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель достигнута?** Да: критерии 1–5 T-13 покрыты — 3-way base/local/remote snapshot + конфликты без дублей, remote-only description/status с `origin=remote` и без outbox, защита ворот `remote_closed`/`allow_remote_close` (gated всегда конфликт, не-gated закрывается только с флагом), echo suppression после push create/update/transition, CLI `conflicts`/`resolve` с `--local`/`--remote`/`--merge`/`--note`/`--json`, redaction, legacy snapshot, HELP/docs.
2. **Чем проверено?** 16 verified RED `task run --expect fail` (ID выше) + 17 verified GREEN `task run --expect pass` (ID выше), `npm test` 247/247, `npm run check` 82 файла, coverage 92.20 %, `tdd-status` issues пусты. Все тесты без реальной сети (fake fetch / CLI на tmp DB).
3. **Что могло пойти не так и как исключено?** Ложный конфликт после push — snapshot/remote_version обновляются в `completeOperation`, тест push→pull для description и status; обход ворот — `remote_closed` проверяется до любого apply, `completeTask`/`applyStatus('done')` не вызываются, тесты gated + allow_remote_close flat/nested; дубли конфликтов — upsert по `link_id+field` и тест повторного/обновлённого poll; утечка секрета — scrub секретом привязки в list/resolve/error, тест с токеном в remote summary и в stdout/stderr; поломка T-12 — pull-off/dry-run/preserve-number/legacy проверки и полный suite 247/247; статические инварианты `outbox.mjs`/`sync.mjs` не импортируют `tasks.mjs` напрямую сохранены.

### Честные gaps

- Синхронизируются только минимум `description` и `status` (плюс защита ворот); полный pull labels/assignee/priority и комментарии Jira → память AKS, вложения — T-15, вне scope T-13.
- `--merge` объединяет description детерминированной конкатенацией (`local | remote`) при конфликте одной строки; сложный diff3/семантическое слияние не реализованы. Merged-значение не ограничивается лимитом 100 символов AKS, чтобы не терять изменения; дальнейший push в Jira обрежет summary по лимиту Jira (255).
- `getIssue`-путь использует те же helper'ы конфликтной логики на уровне модулей, но отдельной CLI-команды «pull одного issue через getIssue» нет; обновления связанных задач приходят через JQL poll (`tracker sync --direction pull|both` / `tracker import`).
- После успешного push Jira не возвращает новую версию issue (REST v2 update/transition 204), поэтому `remote_version` при отсутствии версии адаптера помечается ISO-меткой времени успешной синхронизации; это не влияет на 3-way (сравниваются значения base/local/remote).
- `tracker conflicts` показывает конфликты, но `tracker status` не получил отдельный счётчик конфликтов (в задаче не требовался; состояние ссылки `conflict` видно в `tracker status`/`task show`).
- Unit-тест добавлен после RED-фазы (для обязательного `unit` в `test_types`); RED-фаза выполнена 16 integration-тестами.
- BB UI (T-14), Confluence/GitHub/Linear и MCP-обёртки не затрагивались.
