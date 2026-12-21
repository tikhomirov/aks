# AKS-23. План внедрения Jira/Confluence-интеграции по рекомендациям AKS-22

## 1. Why

Превратить стратегию AKS-22 в исполнимый план: вертикальные тикеты с зависимостями, критериями приёмки и тест-планами, чтобы запускать цикл разработки.

## 2. What we did and how

Планировщик в отдельном BB-треде (`thr_zyguz2k7dz`) разобрал [Reports/AKS-22.md](AKS-22.md), текущее дерево репозитория и отчёты AKS-18/20/21. Код не менялся. План ниже разбит на фазы 0-4, каждый тикет T-xx готов к превращению в отдельную AKS-задачу.

## 3. Result

21 тикет; фазы 0 (нумерация) и 1 (Jira push MVP) расписаны детально, фазы 2-4 - блоками. Порядок, параллелизм, решения человека и риски - в разделах плана.

Score: 8/10 (Result 4, Tests 2, Project tools 1, Manual check 1). Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. **Цель?** Получить готовый к запуску план. Достигнуто: 21 тикет с зависимостями и критериями.
2. **Чем проверено?** Основание - AKS-22 и read-only инспекция репозитория; план сверен с текущими задачами AKS-18..21.
3. **Что могло пойти не так?** Планер мог не учесть незакоммиченные изменения - учёл (транзакции/целостность AKS-21 в допущениях).

---

# Приложение: полный план планировщика

# AKS-23. План внедрения интеграции AKS с Jira/Confluence

**Основание:** [Reports/AKS-22.md](Reports/AKS-22.md), read-only инспекция репозитория `aks` (текущее рабочее дерево с незакоммиченными AKS-18..21), отчёты AKS-18/20/21, память и навыки AKS.

**Допущения плана**
- `T-xx` — это план-тикеты, а не существующие AKS-задачи. Оркестратор создаёт по каждому отдельную AKS-задачу с DoR-полями ниже.
- Оценка: **S** ≈ 1 TDD-цикл, **M** ≈ 2–3, **L** ≈ 4+.
- Все code-тикеты проходят DoR/TDD/DoD по `.ai/quality.yml`; `non-code` — только документация и решения.
- Я согласен со стратегией AKS-22. Уточнения (не смена решений): отдельный connect-timeout 5 с нельзя сделать обычным `fetch` без undici-диспетчера; формула merge-последовательностей должна учитывать и max номеров источника; Atlassian API-токены не имеют стабильного префикса, поэтому редактировать надо заголовок `Authorization`, а не только regex.

## Сводная таблица тикетов

| ID | Тикет | Фаза | Зависит от | Сложность |
|---|---|---|---|---|
| T-01 | `project_sequences`: аллокация номеров задач | 0 | — | M |
| T-02 | CLI: `aks project numbering get/set` | 0 | T-01 | S |
| T-03 | Merge/rebind: последовательности и project-scoped таблицы | 0 | T-01 + инфра P1 | L |
| T-04 | Numbering: `doctor`, документация, глоссарий | 0 | T-02 | S |
| T-05 | HTTP-слой интеграций: timeout, retry, redaction | 1 | — | M |
| T-06 | Tracker-схема, аккаунты, binding, CLI `tracker add/list/test/bind/status` | 1 | T-05 | M |
| T-07 | Jira adapter: контракт + create/update/transition/comment | 1 | T-05, решение Q1 | L |
| T-08 | Links, outbox и enqueue из `recordEvent` | 1 | T-06 | M |
| T-09 | Outbox worker, `tracker sync`, timer, идемпотентный create | 1 | T-07, T-08 | L |
| T-10 | Наблюдаемость: `tracker status/log/retry`, link в задаче | 1 | T-09 | S |
| T-11 | E2E, документация, skill `tracker-protocol` | 1 | T-09, T-10 | M |
| T-12 | Pull/import: JQL polling, cursor, `importTask(planned)` | 2 | T-09, Q3/Q4/Q12/Q13 | L |
| T-13 | Конфликты и защита ворот AKS | 2 | T-12 | L |
| T-14 | BB UI: RPC, `aks_tracker_*`, вкладка Integrations | 2 | T-13 + релиз ядра | L |
| T-15 | Pull полей/статусов и комментарии в память | 2 | T-12 | M |
| T-16 | Опционально: `task_comments` / `task_artifacts` | 2 | Q6, T-15 | M |
| T-17 | Confluence push: `DocAdapter`, `doc_links`, отчёты | 3 | T-06, Q2 | L |
| T-18 | Confluence pull и версии страниц | 3 | T-17 | M |
| T-19 | GitHub Issues adapter | 4 | T-11 | M |
| T-20 | Следующие трекеры: Linear, YouTrack, GitLab, Azure DevOps, Trello | 4 | T-19 | M–L каждый |
| T-21 | Docs-адаптеры: Notion, GitHub Wiki, Outline | 4 | T-18 | M каждый |

---

## Фаза 0 (детально, готова к запуску)

### T-01. `project_sequences`: аллокация номеров задач
- **Цель:** явная последовательность номеров проекта; `startTask` больше не зависит только от `MAX(number)+1`.
- **Зависимости:** нет.
- **Файлы/таблицы:** `src/aks/schema.sql` (`project_sequences`), `src/aks/tasks.mjs` (`allocateTaskNumber`, `startTask` строки 649–652), новый `tests/aks/numbering.test.mjs`.
- **Критерии приёмки:**
  - существующая БД без строки sequence получает номер `MAX(number)+1`, строка создаётся;
  - `next_number=5001` → следующая задача `AKS-5001`, затем `AKS-5002`;
  - sequence ниже max не даёт коллизию (`Math.max(seq, max+1)` + проверка ID);
  - replay `operationId` возвращает ту же задачу и не тратит номер;
  - задача, созданная как `planned` и заблокированная DoR, номер не переиспользует;
  - без tracker-конфига все существующие тесты зелёные.
- **Тест-план RED:** «allocation starts from project sequence», «sequence never goes below max task number», «operation replay does not consume a number». **GREEN:** helper + вызов в `startTask` внутри `runTaskOperation`.
- **Сложность:** M.

### T-02. CLI: `aks project numbering get/set`
- **Цель:** смотреть и задавать стартовый номер проекта.
- **Зависимости:** T-01.
- **Файлы/таблицы:** `src/aks/cli.mjs` (блок `project`, новая action `numbering`), функции в `project.mjs`/`tasks.mjs`, `docs/aks.md`, `tests/aks/numbering.test.mjs`.
- **Критерии приёмки:**
  - `aks project numbering [--project AKS] [--json]` → `next_number`, `last_issued`, `max_task_number`;
  - `set --start 5001` принимается только при `N > max(number)`, иначе ошибка с подсказкой `N >= max+1`;
  - `--start abc` отклоняется (numeric flags);
  - понижение не перенумеровывает существующие задачи.
- **Тест-план RED:** CLI в временном `AKS_HOME`: «set above max is accepted», «set below max is rejected with hint», «numbering get reports max separately». **GREEN:** реализация + JSON-вывод.
- **Сложность:** S.

### T-03. Merge/rebind: последовательности и project-scoped таблицы
- **Цель:** после `project merge`/`rebind` номера не пересекаются, а tracker-связи не теряются.
- **Зависимости:** T-01; инфраструктурные P1 из раздела «Инфраструктура».
- **Файлы/таблицы:** `src/aks/project.mjs` (`mergeProjects:1062`, `rebindIntegrationProject:393`), `project_sequences`, `tracker_projects`, `task_tracker_links`, все project-scoped таблицы.
- **Критерии приёмки:**
  - sequence объединяется как `max(target.next, source.next, max(всех номеров после переноса)+1)`; строка источника удаляется или явно сбрасывается;
  - `tracker_projects` переносится на целевой проект; конфликт `UNIQUE(tracker_id, external_project_id)` показывается в dry-run, а не решается молча;
  - после merge `aks task start` не падает на `UNIQUE constraint failed`;
  - источник либо доступен после `project unarchive`, либо его недоступность явно описана;
  - dry-run показывает план по sequence и tracker-таблицам.
- **Тест-план RED:** «merge keeps numbering monotonic», «merge moves tracker bindings without losing links», «merged source does not fail on explicit project». **GREEN:** полный перенос + upsert sequence в одной транзакции.
- **Сложность:** L.

### T-04. Numbering: `doctor`, документация, глоссарий
- **Цель:** сделать модель наблюдаемой и описанной.
- **Зависимости:** T-02.
- **Файлы/таблицы:** `src/aks/doctor.mjs`, `docs/aks.md`, `docs/plan-project-tasks.md`, `README.md`, `.ai/glossary.md`.
- **Критерии приёмки:**
  - `aks doctor --json` предупреждает, если `next_number <= max(number)` или sequence отсутствует при наличии задач;
  - документация описывает fallback, миграцию, `set --start`, откат;
  - термин `project sequence` в глоссарии.
- **Тест-план RED:** «doctor flags an inconsistent sequence». **GREEN:** предупреждение в doctor + docs.
- **Сложность:** S.

---

## Фаза 1 (детально, готова к запуску)

> Перед T-07 нужен ответ на Q1 (Jira Cloud/DC и авторизация). До этого можно делать T-05, T-06 и T-08.

### T-05. HTTP-слой интеграций: timeout, retry, redaction
- **Цель:** один fetch-слой для всех адаптеров, без сетевой логики в адаптерах.
- **Зависимости:** нет.
- **Файлы/таблицы:** новый `src/aks/integrations/http.mjs`, `src/aks/util.mjs` (`redact`/`redactDeep`), `tests/aks/tracker-http.test.mjs`.
- **Критерии приёмки:**
  - `fetchImpl` инжектируется; тесты не ходят в сеть;
  - общий таймаут 20 с через `AbortSignal.timeout`; connect-timeout 5 с — только если доступен диспетчер, иначе документированное ограничение;
  - повтор `408/425/429/500/502/503/504` и сетевых ошибок; `Retry-After` (секунды и HTTP-date), экспоненциальный backoff с jitter; `400/401/403/404` не повторяются;
  - заголовок `Authorization` и тело ошибки не попадают в текст ошибки/лог даже при отсутствии префикса у токена;
  - бюджет запуска (`budgetMs`) и лимит попыток.
- **Тест-план RED:** «429 retries and honours Retry-After», «401 is not retried», «timeout aborts the request», «authorization header is never echoed». **GREEN:** реализация клиента.
- **Сложность:** M.

### T-06. Tracker-схема, аккаунты, binding, CLI
- **Цель:** настроить Jira-подключение и привязать проект AKS.
- **Зависимости:** T-05.
- **Файлы/таблицы:** `src/aks/schema.sql` (все `tracker_*` из AKS-22 §3.3 с `IF NOT EXISTS`), новый `src/aks/integrations/config.mjs`, `registry.mjs`, `src/aks/cli.mjs`, `src/aks/db.mjs` (`DEFAULT_CONFIG.trackers`), `docs/trackers.md`.
- **Критерии приёмки:**
  - `aks tracker add|list|remove [--yes]|test|bind|status` работают;
  - `baseUrl` только `https` (исключение `http://localhost` для тестов);
  - в БД хранится `secret_ref`, а не токен; секрет читается из env или `~/.config/aks/secrets.env` (0600);
  - `bind` предупреждает, если AKS code совпадает с Jira key;
  - `test` вызывает `verify()` через фейковый fetch;
  - `.ai/integrations.yml` валидируется (`version`, `provider`, `direction`, обязательные поля).
- **Тест-план RED:** «tracker add stores a secret reference only», «http url is rejected», «bind warns on identical code and key», «test connection uses injected fetch». **GREEN:** схема + конфиг + CLI.
- **Сложность:** M.

### T-07. Jira adapter: контракт + create/update/transition/comment
- **Цель:** чистый адаптер AKS → Jira с общим контрактом и диалектами.
- **Зависимости:** T-05, Q1.
- **Файлы/таблицы:** `src/aks/integrations/adapter.mjs`, `providers/jira.mjs`, `mapping.mjs`, `tests/aks/tracker-jira-contract.test.mjs` + fixtures.
- **Критерии приёмки:**
  - contract suite на фикстурах Jira Cloud v3 (ADF) и DC v2 (текст), если Q1 требует оба;
  - `createIssue` → `externalId`, `key`, `url`, `version`; `updateIssue` (summary/labels); `transitionIssue` по ID из карты или по имени с ошибкой при неоднозначности; `addComment` с маркером;
  - `getIssue` и `searchIssues` (заготовка для фазы 2);
  - разбор ошибок 400/401/403/404 с понятным текстом.
- **Тест-план RED:** по одному контрактному тесту на метод и диалект. **GREEN:** адаптер и конвертеры.
- **Сложность:** L (M, если MVP только один диалект).

### T-08. Links, outbox и enqueue из `recordEvent`
- **Цель:** атомарная постановка операций синхронизации вместе с изменением задачи.
- **Зависимости:** T-06.
- **Файлы/таблицы:** `src/aks/integrations/outbox.mjs`, `src/aks/tasks.mjs` (`recordEvent:222`), `task_tracker_links`, `tracker_outbox`, `tracker_events`.
- **Критерии приёмки:**
  - при активном binding `aks task start` ставит ровно одну `create_issue`;
  - без binding строк нет;
  - дедупликация по `UNIQUE(tracker_project_id, dedupe_key)`;
  - откат транзакции задачи откатывает и outbox;
  - нет цикла импортов (`outbox.mjs` не импортирует `tasks.mjs`);
  - `update_fields` не ставится, если payload не изменился.
- **Тест-план RED:** «task start enqueues exactly one create», «rollback leaves no outbox row», «duplicate events collapse». **GREEN:** hook в `recordEvent` + маппинг событий.
- **Сложность:** M.

### T-09. Outbox worker, `tracker sync`, timer, идемпотентный create
- **Цель:** доставка в Jira без дублей и без блокировки БД на время сети.
- **Зависимости:** T-07, T-08.
- **Файлы/таблицы:** `src/aks/integrations/outbox.mjs`, `sync.mjs`, `src/aks/cli.mjs` (`tracker sync`), `src/aks/timers.mjs` (job `aks-tracker-sync`), `tests/aks/tracker-sync.test.mjs`.
- **Критерии приёмки:**
  - claim пачки в `BEGIN IMMEDIATE`, HTTP — вне транзакции;
  - успех: `done` + link + `tracker_events`; ошибка: `attempts++`, backoff, `dead` после 8;
  - `running` старше 10 минут возвращается в `pending`;
  - при неизвестном исходе create сначала поиск по метке `aks-<CODE>-<N>`, потом повтор; несколько найденных → конфликт;
  - `--offline` только ставит в outbox; foreground flush ограничен 5–10 с; `--wait` — без ограничения;
  - нет bindings → команда быстро выходит;
  - timer каждые 10–15 минут.
- **Тест-план RED:** «timeout then search does not create a duplicate», «500 retries with backoff», «eight failures become dead», «stale running is requeued», «offline creates only outbox». **GREEN:** worker + CLI + timer.
- **Сложность:** L.

### T-10. Наблюдаемость: `tracker status/log/retry`, link в задаче
- **Цель:** видно, что происходит с интеграцией.
- **Зависимости:** T-09.
- **Файлы/таблицы:** `src/aks/cli.mjs`, `src/aks/tasks.mjs` (`getTask`/`formatTask`), `docs/trackers.md`.
- **Критерии приёмки:**
  - `tracker status [--project|--task] [--json]`: link key/url/state, счётчики outbox по статусам, last error, last sync;
  - `tracker log [--limit]`; `tracker retry <outbox-id>`;
  - `aks task show AKS-22` показывает `PROJ-123` и URL, не ломая прежние JSON-поля.
- **Тест-план RED:** «status joins link and outbox counts», «retry moves a dead operation back to pending», «task show includes external key». **GREEN:** реализация.
- **Сложность:** S.

### T-11. E2E, документация, skill `tracker-protocol`
- **Цель:** приёмка MVP и передача процедуры.
- **Зависимости:** T-09, T-10.
- **Файлы/таблицы:** `tests/aks/tracker-e2e.test.mjs` (локальный фейковый Jira-сервер), `docs/trackers.md`, `docs/integration-api.md`, `skills/internal/tracker-protocol/SKILL.md` (draft, не active).
- **Критерии приёмки:**
  - покрыты 12 критериев AKS-22 §8.2;
  - `npm test` и `npm run check` зелёные, реальной сети нет;
  - документация разделяет BB-binding и tracker-binding;
  - skill создан как draft и ждёт promote человека.
- **Тест-план RED:** e2e-сценарии «start → outbox → issue → link», «timeout → retry without duplicate», «offline → sync», «429/500 → retry», «400/401 → immediate error». **GREEN:** стабилизация.
- **Сложность:** M.

---

## Фазы 2–4 (крупные блоки)

### T-12. Pull/import: JQL polling, cursor, `importTask(planned)`
- **Цель:** новые Jira issues становятся AKS-backlog без ворот старта.
- **Зависимости:** T-09, Q3/Q4/Q12/Q13. **Файлы:** `integrations/sync.mjs`, `providers/jira.mjs`, `tasks.mjs` (новый `importTask`), `tracker_projects.cursor`.
- **Приёмка:** `importTask` делает прямой INSERT в `planned` без DoR/TDD, выдаёт номер из sequence, создаёт link; курсор `updated >= cursor − 2 мин` с дедупликацией по `external_id + remote_version`; политики `import: off|backlog|active`; `--preserve-number` только для свободного номера и целиком транзакционен.
- **Тест:** повторный poll → одна задача; конфликт preserve → rollback; `off` → ничего. **L.**

### T-13. Конфликты и защита ворот AKS
- **Цель:** Jira не может закрыть gated-задачу в обход DoD.
- **Зависимости:** T-12, Q3. **Файлы:** `sync.mjs`, `mapping.mjs`, `tracker_conflicts`, `cli.mjs` (`conflicts`, `resolve`), `tasks.mjs`.
- **Приёмка:** base snapshot; при двойном изменении разных значений — конфликт, не last-write-wins; remote Done на gated-задаче → конфликт, задача остаётся в работе; `allow_remote_close` только для не-gated; echo suppression; `resolve --local|--remote|--merge`.
- **Тест:** remote Done gated; одновременное изменение description; resolve; отсутствие echo-цикла. **L.**

### T-14. BB UI: RPC, `aks_tracker_*`, вкладка Integrations
- **Цель:** человек видит и управляет интеграцией из BB.
- **Зависимости:** T-13 + релиз ядра + пересборка vendor. **Файлы (другой репозиторий `bb-plugin-aks`):** `contract.ts`, `lib/runtime.ts` (30 с), `host/aks-adapter.mjs`, инструменты, `app.tsx`.
- **Приёмка:** статус, pending/failed/conflicts, внешний ключ и URL, write-only токен, «Sync now» только ставит в очередь, в UI нет HTTP, таймаут RPC обработан.
- **Тест:** vitest с моками RPC; проверка отсутствия `fetch` в `app.tsx`; digest vendor. **L.**

### T-15. Pull полей/статусов и комментарии в память
- **Зависимости:** T-12. **Файлы:** `mapping.mjs`, `memory.mjs`, `providers/jira.mjs`.
- **Приёмка:** маппинг по ID, а не по локализованным именам; assignee `none|map|owner`; priority отложен; комментарии → память с ключом `jira.comment.<issueId>.<commentId>`, `source=jira`; полного зеркала нет.
- **Тест:** фикстуры статусов; повторный комментарий не создаёт вторую память. **M.**

### T-16. Опционально: `task_comments` / `task_artifacts`
- **Зависимости:** решение Q6, T-15. **Файлы:** `schema.sql`, `tasks.mjs`, `cli.mjs`, `api.mjs`.
- **Приёмка:** аддитивная миграция; CRUD комментариев/артефактов; синхронизация может зеркалить; без включения модель не меняется. **M.**

### T-17. Confluence push: `DocAdapter`, `doc_links`, отчёты
- **Зависимости:** T-06, Q2. **Файлы:** `providers/confluence.mjs`, `adapter.mjs`, `doc_links`, конвертер Markdown → storage XHTML, `cli.mjs` (`docs bind/push/status`).
- **Приёмка:** страница создаётся один раз, повторный push обновляет `version+1`, конфликт версий виден, labels проставлены; отчёт AKS-22 как первый кейс.
- **Тест:** fixtures конвертера; create/update; конфликт версии. **L.**

### T-18. Confluence pull и версии страниц
- **Зависимости:** T-17.
- **Приёмка:** pull только `documents.knowledge: manual`; сравнение версии и hash; конфликт не перезаписывается молча. **M.**

### T-19. GitHub Issues adapter
- **Зависимости:** T-11. **Приёмка:** тот же contract suite; PAT/GitHub App; labels/milestone; link; Wiki опционально. **M.**

### T-20. Следующие трекеры
Linear, YouTrack, GitLab, Azure DevOps, Trello — по одному адаптеру на тикет, только по спросу; общий contract suite и матрица capabilities. **M–L каждый.**

### T-21. Docs-адаптеры
Notion, GitHub Wiki, Outline — после T-18, по одному адаптеру на тикет. **M каждый.**

---

## Порядок

1. **Sprint 0 (можно запускать сейчас):** T-01 ∥ T-05 ∥ инфраструктурный P1 (merge/rebind). Это разные файлы: `tasks.mjs`/`schema.sql`, `integrations/http.mjs`, `project.mjs`.
2. **M1 «Нумерация»:** T-01 → T-02 → T-04; T-03 после инфра-фикса. Gate: AKS-22 §8.2 п.1–3.
3. **M2 «Jira push MVP»:** T-06 → (T-07 ∥ T-08) → T-09 → T-10 → T-11. Gate: §8.2 п.4–12. Timer не включать до T-11.
4. **M3 «Двусторонняя синхронизация + BB»:** после ответов Q3/Q4/Q12/Q13: T-12 → (T-13 ∥ T-15) → T-14; T-16 по решению Q6.
5. **M4 «Confluence»:** после Q2: T-17 → T-18.
6. **M5 «Другие трекеры»:** T-19 → T-20 → T-21 по спросу.

## Параллелизм

```
Сейчас:      T-01 (tasks/schema)  ∥  T-05 (integrations/http)  ∥  инфра-P1 (project.mjs)
После T-01:  T-02 → T-03 (project.mjs), T-04 после T-02
После T-05:  T-06 (schema/cli) → T-07 (providers) ∥ T-08 (outbox/tasks)
После T-08:  T-09 → T-10 → T-11
Фаза 2:      T-12 → T-13 ∥ T-15 → T-14 ∥ T-16
Фаза 3:      T-17 → T-18
```

Правила:
- не больше **2–3** тикетов одновременно;
- **один владелец** `schema.sql` в момент времени;
- `tasks.mjs` и `cli.mjs` — строго последовательно;
- `integrations/*` можно параллелить (T-05/T-07/T-09);
- документация и skill-драфты (T-04/T-11) параллельны коду, если не трогают те же файлы;
- BB-плагин (T-14) разрабатывается параллельно фазе 2 только после заморозки RPC-контракта и релиза ядра.

## Решения человека

| # | Вопрос (AKS-22 §10) | Рекомендация по умолчанию | Блокирует |
|---|---|---|---|
| 1 | Jira Cloud или DC? Авторизация? | Cloud v3 + Basic (email:API token) для MVP; DC v2 PAT вторым диалектом | T-06/T-07 |
| 2 | Confluence Cloud/DC, spaces, pull? | Push-only отчётов в один space | T-17 |
| 3 | Источник истины статуса? | AKS владеет lifecycle и воротами, Jira — backlog/комментарии; политика по полям | T-13 |
| 4 | Импортировать все issue? | Только backlog + назначенные/активные, не все | T-12 |
| 5 | AKS-номера = Jira-номера? | Нет: link-таблица + двойное отображение | T-02/T-10 |
| 6 | Комментарии/вложения в MVP? | Нет модели в MVP: сводка комментарием, отчёт вложением | T-09/T-16 |
| 7 | Доступ к Jira с memory host, прокси/CA? | Прямой HTTPS + `NODE_EXTRA_CA_CERTS`; прокси отдельным тикетом при необходимости | T-06 |
| 8 | Где секреты? | Env или `~/.config/aks/secrets.env` 0600; vault позже | T-06 |
| 9 | Один пользователь или команда? | Один хост, много агентов; outbox-lock это учитывает | T-09 |
| 10 | Jira Software или JSM? | Software only в MVP | T-07 |
| 11 | Что с существующими AKS-задачами? | Ручной `tracker link` с обязательным dry-run; не импортировать заново | T-09/T-10 |
| 12 | Один Jira-проект на репозиторий или monorepo? | Схема допускает много bindings, MVP — один | T-06 |
| 13 | Локализованные статусы/типы? | Маппинг только по ID, `doctor` показывает имена | T-07/T-13 |

Q1, Q7, Q8 нужно закрыть до сетевого кода T-06/T-07. Q5, Q6, Q9, Q10, Q11 можно принять по умолчанию и продолжить.

## Риски

| Риск | Влияние | Мера | Фаза |
|---|---|---|---|
| Jira Cloud и DC различаются API/ADF/авторизацией | Адаптер придётся переделывать | Contract fixtures, Q1 до T-07 | 1 |
| Произвольные workflow Jira | Неверный статус/переход | `tracker doctor`, явная карта переходов, не угадывать | 1–2 |
| Обход ворот AKS через Jira Done | Задача закрыта без DoD | Никогда `applyStatus('done')` для gated; конфликт; тест | 2 |
| Дубли issue (нет Idempotency-Key) | Мусор в Jira | Уникальная метка + поиск перед повтором + e2e timeout | 1 |
| Rate limits и backfill | Блокировка синхронизации | `--limit`, курсор, circuit breaker, timer | 1–2 |
| Утечка секретов | Компрометация аккаунта | Redaction заголовков, 0600, write-only UI, токен не в аргументах | 1 |
| Конфликты после долгого offline | Потеря изменений | `pull-before-push` для linked, base snapshot, конфликт вместо LWW | 2 |
| Прокси/TLS в корпоративной сети | Интеграция молча не работает | `NODE_EXTRA_CA_CERTS`, явная ошибка, не ретраить 401/403 | 1 |
| Совпадение AKS code и Jira key | Путаница `AKS-5` | Warning при bind, формат `AKS-5 (AKS)` / `AKS-5 (Jira)` | 1–2 |
| Общая БД и WAL | Блокировки, долгие транзакции | HTTP вне транзакции, короткий claim, `busy_timeout` | 1 |
| 30-секундный RPC BB | Обрыв синхронизации | `sync` только ставит в очередь, UI опрашивает статус | 2 |
| Конвертация Markdown → Confluence | Потеря смысла отчётов | Детерминированный конвертер + fixtures | 3 |
| Неполная модель AKS (priority/comments/attachments) | Некорректный маппинг | Не расширять в MVP; T-16 по решению Q6 | 1–2 |
| Импорт меняет модель «задача создаётся при старте» | Путаница ролей | `planned` backlog, описать в `task-protocol` | 2 |
| Jira как источник истины | Конфликт ожиданий | Явная политика Q3, конфликты, не молчаливое закрытие | 2 |
| Параллельная правка `schema.sql`/`tasks.mjs` | Merge-конфликты и регрессии | Один schema owner, лимит 2–3 задачи | все |
| Нет CI/линтера | Регрессии | `npm test` + `npm run check` в DoD каждого тикета | все |
| Phase 1 без T-03 | Потеря links/номеров при merge | T-03 до T-06/T-08 | 0–1 |

---

## Инфраструктура: что делать первым после AKS-20/21

AKS-20/21 уже закрыли транзакции, savepoints, busy-retry, lock `TASKS.md` и уникальность ID после merge. Следующий приоритет:

1. **P1. Merge/rebind: все project-scoped таблицы + `project_sequences` + archived-source (AKS-18: DATA-6, DATA-11, DATA-2).**
   - **Почему первый:** `project_sequences` и все `tracker_*` project-scoped. Без полного переноса merge/rebind теряет Jira-связи, outbox и номера, а T-03 нельзя закрыть.
   - **Состав:** перенос `strategies`, `plans`, `cycles`, `decisions`, `project_skills`, `project_sequences`, `tracker_projects`; history в той же транзакции без проглатывания ошибок; `project unarchive` или явный запрет на источник; объединение sequence.
   - **Критерий:** dry-run показывает все таблицы; next number монотонен; `--project <source>` не падает; tracker binding не теряется.

2. **P1. Конфиг и секреты: ROB-4 (повреждённый `config.json`, BOM) + права `secrets.env`.**
   - **Почему:** tracker-настройки и токены живут в `config.json`/`secrets.env`; молчаливый fallback на дефолты отключит интеграцию или потеряет токен.
   - **Состав:** бэкап повреждённого файла + понятная ошибка; BOM; `secrets.env` 0600; проверка в `aks doctor`.

3. **P2. Redaction: Atlassian/`Authorization` + описания задач в отчётах и `TASKS.md` (SEC-9).**
   - **Почему:** guardrail «секреты не в модель, логи, отчёты». У Atlassian API-токенов нет стабильного префикса, поэтому редактировать заголовки обязательно.

4. **P2. Read-only безопасность: DATA-12 (`--dry-run` не меняет схему) и ROB-10 (свежая/старая БД).**
   - **Почему:** `tracker status/doctor/numbering` и `tracker import --dry-run` должны быть безопасны. Сейчас любое rw-открытие выполняет schema+migrate.

5. **P3. Остальное из AKS-18:** DATA-7 (supersede), SEC-6 (private через MCP), ROB-7 (`JSON.parse` из БД), TEST-3/CI, DOC-6.
   - **Почему не сейчас:** не блокирует Jira; делать параллельно позже.

**Не делать первым:** PKG-11 (`uninstall --dry-run`), упаковку, общий дрейф документации — они не влияют на интеграцию, если не попадают в зону изменения.

---

## Краткий отчёт

**Task ID:** AKS-23

**Что сделано:** прочитан `Reports/AKS-22.md`; read-only проверен репозиторий (`schema.sql`, `tasks.mjs`, `project.mjs`, `db.mjs`, `cli.mjs`, `mcp.mjs`, `timers.mjs`, `util.mjs`, `paths.mjs`, тесты, docs, skills); учтены отчёты AKS-18/20/21; составлен план T-01..T-21 с фазами 0–4, порядком, параллелизмом, решениями человека, рисками и отдельным приоритетом инфраструктурных работ.

**Какие проверки запущены:** только read-only — `aks project status`, `aks recall "Jira Confluence tracker интеграция нумерация задач"` (`Nothing found`), `aks project skills list --all`, `aks skills list`, `aks task show AKS-23 --json`, `aks board --task AKS-23`, `git status`, `git log`. Тесты (`npm test`, `npm run check`) не запускались: код не менялся.

**Результат:** план готов к запуску в разработку; первыми можно стартовать T-01, T-05 и инфраструктурный P1 (merge/rebind).

**Путь к отчёту:** файл не создавался — роль researcher read-only. Содержимое выше готово для `Reports/AKS-23.md` через `aks task report AKS-23`.
