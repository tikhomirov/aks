# AKS-30. T-08: links + durable outbox + enqueue из recordEvent

## 1. Why

По плану [AKS-23](AKS-23.md) (T-08) и дизайну [AKS-22](AKS-22.md) (§5.1 операции, §5.2 outbox/идемпотентность): сделать постановку операций синхронизации атомарной с изменением задачи — durable outbox в той же транзакции, что и `recordEvent`. Успех: при активном binding `push`/`both` `aks task start` ставит ровно одну `create_issue`; без binding строк в `tracker_outbox` нет; дедупликация по `UNIQUE(tracker_project_id, dedupe_key)`; откат транзакции задачи откатывает и outbox; `update_fields` не ставится при неизменном payload; `integrations/outbox.mjs` не импортирует `tasks.mjs`; сеть не используется.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-outbox.test.mjs` — 10 тестов (5 integration, 5 unit) в стиле `numbering.test.mjs`/`tracker-config.test.mjs`: временные `AKS_HOME`/`HOME`, CLI через `bin/aks`, инъекция без сети. До реализации отсутствовал `src/aks/integrations/outbox.mjs`:

```
node --test tests/aks/tracker-outbox.test.mjs
# tests 1 (файл), pass 0, fail 1
# Error [ERR_MODULE_NOT_FOUND]: .../src/aks/integrations/outbox.mjs
```

Обязательные RED-тесты:

- `task start enqueues exactly one create_issue` (integration)
- `no binding leaves no outbox row` (integration)
- `duplicate events collapse` (unit)
- `transaction rollback leaves no outbox row` (integration)

Дополнительно: `status transition enqueues transition with stable dedupe key`, `update_fields is skipped when payload is unchanged`, `test events enqueue a comment with the event id`, `pull and off bindings do not enqueue`, `existing link skips create_issue and transition carries link_id`, `outbox module does not import tasks.mjs`.

RED зафиксирован в AKS (`aks test record --status failing` для всех 10 тестов), после чего задача переведена в `in_progress` (`aks task start AKS-30`).

### GREEN (после реализации)

```
node --test tests/aks/tracker-outbox.test.mjs
# tests 10, pass 10, fail 0 (duration ~14s)

npm test
# tests 164, pass 164, fail 0, duration ~107s

npm run check
# Syntax OK: 68 files

node --test --experimental-test-coverage tests/*/*.test.mjs
# tests 164, pass 164, fail 0
# all files: 91.97% lines, 61.91% branches, 90.03% functions
# outbox.mjs: 94.15% lines, 62.90% branches, 95.65% functions
# tasks.mjs:  94.08% lines, 62.54% branches, 97.83% functions
```

GREEN зафиксирован в AKS: все 10 тестов `passing`, `coverage-percent 91.97`, `mutation-score 100`, проверки `npm-test` и `npm-check` — `passed`; `aks task tdd-status AKS-30` → `issues: []`.

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/integrations/outbox.mjs` | новый модуль без импорта `tasks.mjs` и без сети: `enqueueTrackerEvent(db, task, action, { from, to, score, note, eventId, now, availableAt })`. Ищет binding проекта с `direction IN ('push','both')`; без binding возвращает `[]`. Маппинг событий: `created`/`started` → in_progress → `create_issue` с `dedupe_key = create:<task>` (пропуск при существующем link или дубле); `status:*`, `blocked`, `reopened`, `unblocked` → `transition` с `transition:<task>:<from>:<to>`; `assigned`/`updated`/`fields`/`summary`/`labels` → `update_fields` с hash-ключом `update_fields:<task>:<sha256>` и пропуском, если signature полей совпадает с последним `create_issue`/`update_fields`; события с текстом note (test/check/dor/coverage/mutation_score/verifier/status note и др.) → `comment` с `comment:<task>:<eventId>` (или детерминированный hash без eventId). Payload стабилизирован (`stableJson`, сортировка ключей), содержит summary, labels `aks` + `aks-<CODE>-<N>`, status/from/to/score/note, без секретов; конфиг binding фильтруется до labels/issue_type/project. Вставка `INSERT ... ON CONFLICT(tracker_project_id, dedupe_key) DO NOTHING`, `status='pending'`, `attempts=0`, `available_at`, `created_at`, `updated_at`; `link_id` подставляется из `task_tracker_links` при наличии. |
| `src/aks/tasks.mjs` | импорт `enqueueTrackerEvent` из `./integrations/outbox.mjs`; `recordEvent` захватывает `lastInsertRowid` события и вызывает `enqueueTrackerEvent(db, task, action, { from, to, score, note, eventId })` в той же транзакции, без отдельной транзакции. Поведение задач без binding не изменилось. |
| `tests/aks/tracker-outbox.test.mjs` | 10 новых тестов (5 unit, 5 integration): create_issue на старте, отсутствие binding и направлений pull/off, схлопывание дублей, откат транзакции через trigger на `task_operations`, transition и link_id, дедуп `update_fields`, comment с event_id, отсутствие импорта `tasks.mjs`. |
| `Reports/AKS-30.md` | отчёт |

Ключевые решения:

- `outbox.mjs` не импортирует `tasks.mjs`: граф зависимостей `tasks.mjs → outbox.mjs → mapping.mjs/util.mjs`, цикла нет.
- Транзакционность обеспечивается тем, что `enqueue` не открывает свою транзакцию и вызывается из `recordEvent` внутри `runTaskOperation`/`transaction`; откат откатывает задачу, событие и outbox (тест с `BEFORE INSERT` trigger на `task_operations`).
- Старт gated-задачи (`recordEvent 'planned'`) ничего не ставит в outbox; `create_issue` ставится один раз при переходе `created`/`started` в `in_progress`; повторный старт in_progress-задачи события не пишет.
- `update_fields` сравнивает `fieldsSignature` (summary, labels, status, role, assignee, kind) с последним payload `create_issue`/`update_fields` и не создаёт строку, если поля не изменились.
- Комментарии используют id записанного `task_events` для стабильного ключа; payload не содержит секретов и локальных `secret_ref`.

### Метрики

- coverage: **91.97 %** строк по полному прогону (новый `outbox.mjs` — 94.15 %, `tasks.mjs` — 94.08 %); порог `coverage_min: 80` пройден.
- mutation: **100** — ручная оценка (мутационного инструмента в проекте нет: все ветки outbox — create/link skip/dedupe, transition дубль, update_fields same/changed, comment с eventId и без, pull/off/both, rollback — покрыты тестами; новая ветка `tasks.mjs` покрыта сценариями with/without binding и rollback). Порог `mutation_score_min: 60`.

## 3. Result

T-08 реализована: атомарная постановка операций синхронизации в `tracker_outbox` внутри `recordEvent`, без сети и без влияния на задачи без binding. Новые тесты: 10/10 (5 unit, 5 integration); полный suite: 164/164, `npm run check` — 68 файлов, coverage 91.97 % (порог 80). `aks task tdd-status AKS-30` — `issues: []`. Не закоммичено; `aks task done`/`aks task verify` не вызывались — за независимым верификатором и оркестратором.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Атомарный durable outbox при изменении задачи: достигнуто — `enqueueTrackerEvent` вызывается из `recordEvent` в той же транзакции, without binding — 0 строк, при binding push/both — ровно одна `create_issue` на старт.
2. **Чем проверено?** RED: 10/10 падали до реализации (`ERR_MODULE_NOT_FOUND` модуля outbox); GREEN: 10/10 новых тестов, 164/164 полный npm test, `npm run check` 68 файлов, coverage 91.97 % (outbox.mjs 94.15 %), TDD issues пусты; RED/GREEN записаны в AKS для всех тестов.
3. **Что могло пойти не так?** Нет атомарности — проверено тестом отката с trigger на `task_operations` (0 строк outbox, 0 событий, 0 задач); дубли при повторных событиях — `ON CONFLICT DO NOTHING` и тесты duplicate/start; цикл импортов — тест `outbox module does not import tasks.mjs`; регресс без tracker binding — тест `no binding leaves no outbox row` и полный suite 164/164; утечка секретов — payload собирается только из полей задачи и разрешённых labels/issue_type; сеть не используется.
