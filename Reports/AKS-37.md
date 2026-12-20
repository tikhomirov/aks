# AKS-37. T-15: pull полей/статусов по ID, assignee-политики, комментарии Jira в память

## 1. Why

По плану [AKS-23](AKS-23.md) (T-15), дизайну [AKS-22](AKS-22.md) (§3.4, §5.4, §5.5, §5.8) и после T-12/T-13 нужно закрыть разрыв: pull уже умел импортировать issues и синхронизировать `description`/`status`, но маппинг статусов опирался на локализованные имена Jira, assignee-политики не были реализованы, `priority` отсутствует в модели AKS, а комментарии Jira не попадали в память AKS. Ожидаемый результат: приоритетный маппинг по `status.id` (`pullById`), политики assignee `none|map|owner` только на push без автоназначения verifier, отложенный `priority` без изменения схемы `tasks`, read-only импорт комментариев Jira в память AKS по `sync.comments: pull` с идемпотентностью, redaction и устойчивостью к ошибкам, обновлённая документация и зелёный полный suite без реальной сети.

## 2. What we did and how

### RED (до реализации, исправленные факты)

Финальный `tests/aks/tracker-fields-comments.test.mjs` (fake fetch, без реальной сети; 15 тестов: 3 unit + 12 integration) проверен на снимке `HEAD 51ebd0a`: `git archive HEAD` в `/tmp/opencode/aks-verify-37-fix/base`, в снимок скопирован финальный тест и подставлен `node_modules`; выполнен `node --test tests/aks/tracker-fields-comments.test.mjs`.

Фактический результат на `HEAD`: **11 fail / 4 pass** (15 tests, 0 skipped).

Падают на `HEAD` (11):
1. unit pull status ID mapping takes priority over localized names and preserves fallbacks
2. unit config validation accepts pullById, assignee policies, priority and comments policy
3. unit assignee and comments helpers implement policy semantics
4. jira issue normalization and listComments contract with redacted errors
5. pull maps localized status through status.pullById on linked task
7. push assignee none omits assignee and owner policy sends configured owner
8. push assignee map applies to create and update and drops unmapped safe
12. pull comments policy saves Jira comments to task-scoped memory with redaction
13. repeated poll and repeated comment id keep one memory and no conflicts
14. comment errors for one issue do not fail pull and are redacted in result and binding
15. AKS marker comments are skipped while normal comments are stored

Проходят на `HEAD` (4) — это **guard/regression-тесты, а не RED**:
6. pull with localized status without mapping falls back to category or stays unchanged
9. pull ignores remote assignee and never overwrites AKS task assignee
10. priority stays deferred: no tasks column, pull tolerates it, push never sends it
11. pull comments off or missing policy makes zero comments HTTP and writes no memory

Исправления по итогам верификации RED-отчёта:
- **Тест №5:** первоначальная фикстура использовала `category: "In Progress"` / `categoryKey: "indeterminate"`, поэтому fallback по категории давал `in_progress` даже без проброса `status.id` — тест не ловил отсутствие ID-маппинга на `HEAD`. Фикстура исправлена на локализованный статус `name: "В работе"`, `statusId: "3"`, `category: "Done"`, `categoryKey: "done"`. Теперь на `HEAD` без проброса `status.id` fallback даёт `done` (закрытие не-gated задачи), тест падает (`assert second.pull.updated / task.status === in_progress`); на текущем коде `status.pullById: { "3": "in_progress" }` с переданным `status.id` даёт `in_progress`, тест проходит.
- **Тест №10:** проверяет отсутствие колонки `priority`, отсутствие синхронизации remote priority и отсутствие priority в push-payload; на `HEAD` он уже выполнялся (поля priority в схеме и коде нет) — это guard/regression-тест, а не RED.
- **Честная оговорка:** первоначальные verified RED-записи для тестов №5 и №10 не воспроизводились на `HEAD` (№5 проходил из-за category-fallback, №10 — guard-тест) и не считаются RED-доказательством. Фактические RED-счётчики после исправления фикстуры: **11 fail / 4 pass** на снимке `HEAD 51ebd0a` (лог: `/tmp/opencode/aks37-head-final-red.log`).

### GREEN (после реализации)

Изменения:

- `src/aks/integrations/mapping.mjs`: `resolvePullStatus(config, name, category, statusId)` — приоритет ID-маппинга: `status.pullById[id]` → `status.pull[id]` → `status.pull[name]` → дефолтные имена → `categoryKey`/`category` → `null`; прежний fallback сохранён. Добавлены `ASSIGNEE_POLICIES`, `normalizeJiraAssignee`, `resolvePushAssignee` (`none` default -> null; `map` только по явному `fields.assignee_map[task.assignee]`, несмаппленный -> null, роль/verifier не маппятся; `owner` из `fields.owner`), поддержка строки/объекта `{ name, id, key, accountId }`.
- `src/aks/integrations/providers/jira.mjs`: `normalizeIssue` отдаёт в объекте issue `status.id`, `status.category`, `status.categoryKey`, `priority { id, name }`, `assignee { identity, name, accountId, displayName }`, `resolution { id, name }`; `priority`/`assignee`/`resolution` в `sync_snapshot` не записываются. `createIssue`/`updateIssue` принимают assignee строкой/объектом; добавлен `listComments({ issueKey, startAt, maxResults })` (`GET /rest/api/2/issue/{key}/comment`) с нормализацией `id/author/body/created/updated/url` (`?focusedCommentId=<id>`); ошибки 400/401/403/404 нормализуются в `JiraError` и редактируются секретом/`redact` в `send`.
- `src/aks/integrations/registry.mjs`: секрет передаётся в фабрику адаптера для redaction ошибок (на диск/в вывод не попадает).
- `src/aks/integrations/config.mjs`: валидация `status.pull`/`status.pullById` (значения только AKS-статусы), `fields.assignee` (`none|map|owner`), `fields.assignee_map`, `fields.owner`, `fields.priority` (принимается/валидируется, sync отложен), `comments`/`sync.comments` (`off|pull`), экспорт `COMMENT_POLICIES`.
- `src/aks/integrations/sync.mjs`: push `create_issue`/`update_fields` передаёт assignee из `resolvePushAssignee` (default `none` не меняет payload); в pull-результат добавлены `comments_saved`/`comments_skipped`.
- `src/aks/integrations/pull.mjs`: `resolveCommentsPolicy` (плоский `comments` и вложенный `sync.comments`, default `off`), выбор связанных/импортируемых issues, `fetchBindingComments` (ошибка по одному issue не валит binding), `saveIssueComments` через `remember` из `memory.mjs` с ключом `jira.comment.<issueId>.<commentId>`, `scope: 'task'`, `project_id`/`task_id`, `type: 'reference'`, `source: 'jira'`, `sourceRef` = URL комментария/fallback, redaction тела; идемпотентность по существующей памяти (повторный poll/комментарий/перекрытие курсора не создаёт дубль/`memory_conflicts`); комментарии с `[aks:outbox:`/`[aks:event` пропускаются; ошибки попадают в `comment_errors`/`errors` и `tracker_projects.last_error` с redaction; `applyBinding` сохраняет комментарии после импорта/обновления задачи в той же транзакции; сеть комментариев только на чтение и вне транзакции; `dry-run`/`offline` комментарии не запрашивают.
- `tests/aks/tracker-fields-comments.test.mjs` (новый, 15 тестов: 3 unit + 12 integration; фикстура теста №5 исправлена на `category: "Done"`/`categoryKey: "done"`); в `tests/aks/tracker-jira-contract.test.mjs` обновлено ожидание расширенной нормализации `getIssue` (добавлены `categoryKey`, `priority`, `assignee`, `resolution`).
- `docs/trackers.md`: обновлены объём, пример `.ai/integrations.yml`, правила валидации, разделы «Маппинг по ID», «Политики assignee», «Priority отложен», «Комментарии Jira → память AKS», ограничения MVP; уточнено, что `priority`/`assignee`/`resolution` нормализуются в объекте issue адаптера, но **не** сохраняются в `sync_snapshot` импорта/linked (в snapshot — summary/description/status/labels/updated и base local/remote), исправлена неточность формулировки.

GREEN verified `./bin/aks task run --task AKS-37 --expect pass --json` на финальном артефакте (все `valid=true`):

| GREEN run | Тип | Тест |
|---|---|---|
| `run_mxv7rxzg_3c674345` | unit | unit pull status ID mapping takes priority over localized names and preserves fallbacks |
| `run_mxv7ryta_b680b1e7` | unit | unit config validation accepts pullById, assignee policies, priority and comments policy |
| `run_mxv7rzmd_ba161343` | unit | unit assignee and comments helpers implement policy semantics |
| `run_mxv7s0hf_13d3f3d3` | integration | jira issue normalization and listComments contract with redacted errors |
| `run_mxv7s1dn_98bb1af5` | integration | pull maps localized status through status.pullById on linked task |
| `run_mxv7s29l_f5e0917a` | integration | pull with localized status without mapping falls back to category or stays unchanged |
| `run_mxv7s35r_7bddc6ca` | integration | push assignee none omits assignee and owner policy sends configured owner |
| `run_mxv7s41h_32935ecd` | integration | push assignee map applies to create and update and drops unmapped safe |
| `run_mxv7s4xu_24f6bc45` | integration | pull ignores remote assignee and never overwrites AKS task assignee |
| `run_mxv7s5tv_a5fd2c53` | integration | priority stays deferred: no tasks column, pull tolerates it, push never sends it |
| `run_mxv7s6pt_1a29fc7c` | integration | pull comments off or missing policy makes zero comments HTTP and writes no memory |
| `run_mxv7s7le_e1dd5197` | integration | pull comments policy saves Jira comments to task-scoped memory with redaction |
| `run_mxv7s8hd_10351326` | integration | repeated poll and repeated comment id keep one memory and no conflicts |
| `run_mxv7s9dl_42b8591d` | integration | comment errors for one issue do not fail pull and are redacted in result and binding |
| `run_mxv7sa9j_ebff42b5` | integration | AKS marker comments are skipped while normal comments are stored |

### Метрики

- `npm test`: **262/262 pass, 0 fail** (база 247 + 15 новых), duration ~98 s.
- `npm run check`: **Syntax OK: 83 files** (было 82 + новый тест).
- coverage (`node --test --experimental-test-coverage tests/*/*.test.mjs`): **92.41 % lines** (64.62 % branches, 91.77 % functions); затронутые файлы: `mapping.mjs` 99.60 %, `jira.mjs` 95.74 %, `pull.mjs` 89.62 %, `config.mjs` 87.45 %, `sync.mjs` 93.41 %, `registry.mjs` 85.00 %, `memory.mjs` 95.36 %, `util.mjs` 92.28 %, `tracker-fields-comments.test.mjs` 98.42 %.
- mutation: **100** — ручная оценка (мутационного инструмента в проекте нет): покрыты ID-приоритет над именем и fallback имени/категории/default, локализованный статус с `pullById` и без, валидация всех политик и неверных значений, `none/map/owner` create/update/несмаппленный/owner/verifier, pull не трогает `tasks.assignee`, priority no-op и отсутствие колонки, контракт `listComments` + 400/401/403/404 redaction, `sync.comments` off/pull, ключ/source/sourceRef/scope/redaction, повторный poll/тот же id/новый id, ошибка 404 и невалидный ответ по одному issue при успехе остальных, пропуск обоих AKS-маркеров.
- TDD: `failing_test_exists=true` по историческим verified RED-записям в БД задачи; фактические RED-счётчики на снимке `HEAD` после исправления теста №5 — **11 fail / 4 pass**; `tests_pass=true` после GREEN; required unit-тип покрыт (3 unit-теста).

### Семантика и решения

- **ID-маппинг:** `resolvePullStatus` сначала использует `status.pullById[status.id]` и ключи `status.pull[status.id]`, затем имя (`status.pull[name]` → дефолт), затем `categoryKey`/`category`; локализованное имя без ID-маппинга не ломает pull (статус остаётся как есть), но `active`-политика и связанные задачи используют ту же функцию. Push/transitions с явными ID не изменены.
- **Assignee:** default `none` — Jira assignee не отправляется в create/update, удалённый assignee игнорируется; `map` — только явная таблица `fields.assignee_map[task.assignee]` -> `{ name|id|key|accountId }`, несмаппленный опускается; `owner` — `fields.owner` как assignee. Роль/`verifier` автоматически не назначаются. Pull никогда не перезаписывает `tasks.assignee` (reverse-маппинга в этой фазе нет); remote assignee нормализуется только в объекте issue адаптера и не пишется в `sync_snapshot`.
- **Priority:** `fields.priority` принимается/валидируется (непустая строка или объект), но не синхронизируется; колонка `tasks.priority` не добавлялась, схема `tasks` не менялась; remote `priority` нормализуется в объекте issue адаптера (не в `sync_snapshot`) и не мешает pull; push не отправляет priority.
- **Комментарии:** только чтение Jira (`GET .../comment`) и запись в `memories` через `remember`; ключ `jira.comment.<issueId>.<commentId>`, `source='jira'`, `sourceRef` = URL комментария, `type='reference'`, `scope='task'` с привязкой к проекту/задаче; тело проходит redaction; повторный poll/комментарий с тем же id пропускается по существующей памяти без дубля и `memory_conflicts`; маркеры `[aks:outbox:`/`[aks:event` не сохраняются; ошибки получения/парсинга по одному issue фиксируются в результате и `last_error` (redacted), не прерывая импорт остальных и не сдвигая курсор назад; POST/PUT комментариев в Jira нет.

## 3. Result

T-15 реализована: нормализация Jira issue расширена (`status.id/category/categoryKey`, `priority`, `assignee`, `resolution` в объекте issue), `resolvePullStatus` и pull используют ID-маппинг `status.pullById`/`status.pull[id]` с обратной совместимостью, добавлены assignee-политики `none|map|owner` (только push, default `none`, без автоназначения verifier), `priority` валидируется, но отложен без миграции `tasks`, `listComments` и импорт комментариев Jira в память AKS по `sync.comments: pull` (default `off`, 0 HTTP при off, идемпотентно, redaction, устойчиво к ошибкам, без полного зеркалирования), обновлены `docs/trackers.md` и тесты. Тест №5 исправлен и реально падает на снимке `HEAD 51ebd0a` (11 fail / 4 pass на HEAD, 4 проходящих — guard/regression); финальные новые тесты 15/15 verified GREEN; полный suite 262/262; `npm run check` — 83 файла; coverage 92.41 %; mutation 100 (ручная оценка). Не закоммичено; `aks task done`/`task verify` не вызывались.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель достигнута?** Да: критерии 1–5 T-15 покрыты — ID-маппинг статусов и полей, assignee-политики, deferred priority без изменения схемы, комментарии Jira → память с ключом/source/sourceRef/redaction/идемпотентностью/обработкой ошибок/маркерами, документация и отчёт; замечания верификатора по RED-отчёту и формулировке `sync_snapshot` исправлены.
2. **Чем проверено?** Снимок `HEAD 51ebd0a` с финальным тестом — 11 fail / 4 pass (11 реальных RED, 4 guard/regression); 15 финальных verified GREEN `task run --expect pass` (ID выше); `npm test` 262/262; `npm run check` 83 файла; coverage 92.41 %; TDD/unit типы покрыты. Все тесты без реальной сети (fake fetch / tmp DB).
3. **Что могло пойти не так и как исключено?** Ложный RED по статусу — тест №5 теперь использует `category: Done`, без ID-маппинга на `HEAD` статус становится `done`, а не `in_progress`; проверено на снимке HEAD; ложный RED по priority — тест №10 явно отмечен guard (на HEAD уже проходил); ломание T-12/T-13 по умолчанию — `sync.comments` default off (0 HTTP/0 памяти), полный suite 262/262; обход ворот/эхо — pull комментариев только читает и пишет в память, POST/PUT отсутствуют в тесте; дубли памяти — проверка существующего ключа до `remember` + тест повторного poll/того же id/нового id и `memory_conflicts = 0`; утечка токена — redaction секрета в адаптере/ошибках binding и проверка в контрактном тесте и тесте ошибок комментариев; падение всего pull из-за одного comment issue — 404/невалидный ответ по двум issue при успешном импорте третьего; случайное назначение verifier/человека — `resolvePushAssignee` не смотрит на роль, тесты с `role=verifier`; изменение схемы tasks — PRAGMA-тест отсутствия `priority`; неточность docs про snapshot — формулировки исправлены: priority/assignee/resolution только нормализуются в объекте issue, в `sync_snapshot` не пишутся.

### Честные gaps

- Первоначальные verified RED-записи для тестов №5 и №10 в истории задачи не воспроизводились на `HEAD` (№5 проходил из-за category-fallback, №10 — guard-тест); они сохранены в БД как исторические, но не считаются RED-доказательством. Фактический RED подтверждён на снимке `HEAD 51ebd0a` (11 fail / 4 pass).
- Pull не выполняет reverse-маппинг assignee в `tasks.assignee` (осознанно: assignee задачи — агент/тред, Jira assignee — человек; политики `none|map|owner` работают только на push).
- Комментарии в pull запрашиваются одной страницей `listComments` на issue (default `maxResults=50` Jira); пагинация больших тредов и хранение `task_comments` — вне scope (T-16).
- Ошибки комментариев по нескольким issues сохраняются полностью в `result.comment_errors`/`errors`, но в `tracker_projects.last_error` пишется только первая (с redaction).
- `fields.owner` не обязателен при `fields.assignee: owner`: если не задан, assignee безопасно опускается (явная ошибка конфига не требуется валидатором).
- `fields.priority` принимается как строка/объект и игнорируется; маппинг priority в Jira и nullable `tasks.priority` — будущая фаза.
- `priority`/`assignee`/`resolution` нормализуются в объекте issue адаптера, но не сохраняются в `sync_snapshot` импорта/linked (там summary/description/status/labels/updated и base local/remote); docs приведены в соответствие.
- `.ai/integrations.yml` по-прежнему только валидируется; runtime читает `tracker_projects.config` (поддерживаются плоские/вложенные формы `import` и `comments`, `status.pullById`, `fields.*`), автоматический перенос из YAML не делался.
- Мутационный скор — ручная оценка 100, автоматического mutation-инструмента в проекте нет.
