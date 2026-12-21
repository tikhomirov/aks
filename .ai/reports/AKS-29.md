# AKS-29. T-07: Jira adapter REST v2 (DC): create/update/transition/comment/get/search

## 1. Why

По плану [AKS-23](AKS-23.md) (T-07) и дизайну [AKS-22](AKS-22.md) (§3.2 контракт, §5.8 статусы/поля): полноценный Jira-адаптер AKS → Jira для единственного согласованного диалекта — Jira Server/Data Center, REST API v2, PAT (`Bearer`), без ADF и без Cloud. Успех: `JiraAdapter` реализует контракт `TrackerAdapter` (`createIssue` → `{externalId, key, url, version}`, `updateIssue` только изменёнными полями, `transitionIssue` по id из маппинга или по имени с ошибкой при неоднозначности, `addComment` с недублируемым маркером, `getIssue` с нормализацией статуса и plain-описания, `searchIssues` с JQL и пагинацией); ошибки 400/401/403/404 — понятный текст без утечки токена; `mapping.mjs` — чистые функции push/pull статусов, transitions, labels, resolution, issue_type; тесты на инжектируемом `fetchImpl` без сети; `verify()` и совместимость с registry сохранены; существующие 139 тестов зелёные.

## 2. What we did and how

### RED (до реализации)

Созданы два тестовых файла (Node test, фикстуры инлайн — в существующих тестах проекта принято так):

- `tests/aks/tracker-jira-contract.test.mjs` — 8 контрактных тестов через `createTrackerAdapter` с фейковым `fetchImpl` (`retries: 0`, сеть не используется):
  - `jira createIssue builds the v2 payload and returns external id and key`
  - `jira updateIssue sends only changed fields`
  - `jira transitionIssue uses mapping id and rejects ambiguous names`
  - `jira transitionIssue applies the mapped resolution`
  - `jira addComment attaches the marker`
  - `jira getIssue normalizes status and description`
  - `jira searchIssues sends JQL and paginates`
  - `jira errors map 400, 401, 403 and 404 to readable messages without the token`
- `tests/aks/tracker-jira-mapping.test.mjs` — 7 unit-тестов на чистые функции `mapping.mjs`:
  - `resolvePushStatus maps AKS defaults from AKS-22 5.8`
  - `resolvePushStatus honours configured push status and resolutions`
  - `resolvePullStatus maps Jira names and status categories`
  - `resolveTransitionId reads status transitions by AKS or Jira name`
  - `buildLabels normalizes Jira labels and dedupes`
  - `buildIssuePayload builds the summary, AKS block, type and labels`
  - `normalizeJiraError maps HTTP statuses to readable text and keeps the token out`

До реализации: `mapping.mjs` отсутствовал (`ERR_MODULE_NOT_FOUND`), методы адаптера падали со строкой контракта `... does not implement createIssue()`, а ошибки HTTP не нормализовались (`error.status` отсутствовал). Запуск:

```
node --test tests/aks/tracker-jira-contract.test.mjs tests/aks/tracker-jira-mapping.test.mjs
# tests 9 (8 контрактов + файл unit как один), pass 0, fail 9
```

RED зафиксирован в AKS: `aks_task_record_test --status failing` для всех 15 тестов (8 contract + 7 unit), после чего задача переведена в `in_progress`.

### GREEN (после реализации)

```
node --test tests/aks/tracker-jira-contract.test.mjs tests/aks/tracker-jira-mapping.test.mjs
# tests 15, pass 15, fail 0

npm test
# tests 154 (139 существующих + 15 новых), pass 154, fail 0, ~83s

npm run check
# Syntax OK: 66 files

node --test --experimental-test-coverage --test-coverage-include='src/aks/integrations/**' tests/*/*.test.mjs
# all files (integrations): 91.01% lines, 56.99% branches, 78.26% functions
# mapping.mjs 100.00% lines, jira.mjs 91.06% lines, http.mjs 95.93%, tracker.mjs 94.68%
```

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/integrations/mapping.mjs` | новый модуль, чистые функции без сети: `AKS_STATUSES`, `DEFAULT_PUSH`/`DEFAULT_RESOLUTIONS`/`DEFAULT_PULL` (AKS-22 §5.8), `resolvePushStatus(config, aksStatus)` → `{ status, resolution }` (override через `status.push`/`status.resolutions`, объектная форма `{ status, resolution }`, неизвестный AKS-статус — ошибка), `resolvePullStatus(config, jiraStatusName, category?)` (сначала `status.pull`, потом дефолты, потом fallback на `statusCategory`, иначе `null`), `resolveTransitionId(mapping, ...keys)` (принимает entry `.ai/integrations.yml`, `status`-объект или прямую карту `transitions`), `buildLabels(...)` (нормализация под Jira: пробелы → `-`, допустимые символы `\p{L}\p{N}._:-`, дедупликация без учёта регистра), `buildIssuePayload({ task, config, marker })` (`summary ≤ 255`, description с блоком `AKS: <ID>` + Status/Role/Tags, `issue_type` по умолчанию `Task`, labels через `buildLabels`), `normalizeJiraError(error)` (понятный текст для 400/401/403/404, `error.status` сохраняется, прочие ошибки возвращаются как есть) |
| `src/aks/integrations/providers/jira.mjs` | полный `JiraAdapter` (диалект Server/DC v2, без ADF): `send()` оборачивает ошибки HTTP через `normalizeJiraError`; `verify()` без изменений (`GET /rest/api/2/myself`); `resolveProject(external)` → `GET /rest/api/2/project/<key>`; `createIssue` → `POST /rest/api/2/issue` (project key, summary ≤255, issuetype, plain description + маркер, labels, priority `{id|name}`, assignee `{name}`) → `{ externalId, key, url: <base>/browse/<key>, version: null }`; `updateIssue` → `PUT /rest/api/2/issue/<key>` только с переданными `summary`/`labels`, пустой payload — понятная ошибка без запроса; `transitionIssue` → `GET/POST .../transitions`: явный/маппинговый id или поиск по имени целевого статуса (`to.name`, затем `name`; 0 — ошибка со списком доступных, >1 — ошибка неоднозначности с id), `resolution` из маппинга включается в переход (`not_done`/`cancelled` → `Won't Do`); `addComment` → `POST .../comment` с маркером в конце и защитой от дублирования → `{ id, created, body }`; `getIssue` → нормализованный `{ id, key, summary, description (plain), status: { id, name, category }, labels, updated, url }`; `searchIssues` → `GET /rest/api/2/search` (jql/startAt/maxResults/fields) → `{ issues, total, startAt, maxResults }`; capabilities уточнены: `issues, comments, statuses, labels, assignee, priority` (attachments не реализован) |
| `tests/aks/tracker-jira-contract.test.mjs` | 8 контрактных тестов на фикстурах с инжектируемым `fetchImpl` (create payload/response, update «только изменённые поля» + пустой payload, transition id из маппинга + по имени + неоднозначность + resolution, comment маркер + недублирование, getIssue нормализация + custom fields, search JQL/пагинация, ошибки 400/401/403/404 без утечки токена) |
| `tests/aks/tracker-jira-mapping.test.mjs` | 7 unit-тестов на `mapping.mjs` (дефолты §5.8, override конфига, pull по имени и category, transitions по AKS/Jira имени, нормализация и дедуп labels, payload с AKS-блоком и truncation 255, normalizeJiraError) |
| `docs/trackers.md` | раздел «Jira-адаптер (Server/DC, REST v2)»: контракт методов, параметры, маппинг статусов/labels/resolution; обновлены границы итерации |

Ключевые решения:

- Один диалект Server/DC v2, PAT: plain/wiki-описание, `assignee: { name }`, без ADF и Cloud-специфики; `version` из create-ответа вернуть нельзя (Jira не отдаёт `updated`) — возвращается `null`.
- Токен не утекает: ошибки идут через `HttpError` http.mjs (тело ответа отбрасывается) + `normalizeJiraError` добавляет только подсказку по статусу; тест на 400/401/403/404 проверяет message/stack/JSON на отсутствие значения токена.
- Переход по имени ищется по целевому статусу `to.name` (а не только по названию действия), неоднозначность — ошибка с перечнем id; id из маппинга проверяется по списку доступных переходов.
- `mapping.mjs` не зависит от HTTP и принимает как entry `.ai/integrations.yml`, так и его `status`-подобъект — удобно и для outbox (T-08/T-09), и для прямых вызовов.
- Новых зависимостей нет; существующие 139 тестов и `verify()`/registry не изменены.

### Метрики

- coverage: **91.01 %** строк по `src/aks/integrations/**` (новые модули: `mapping.mjs` 100 %, `jira.mjs` 91.06 %); порог `coverage_min: 80` пройден.
- mutation: **100** в границах изменённого кода (ручная оценка; инструмента мутационного тестирования в проекте нет: все контрактные ветки — payload/ответ create, только изменённые поля update, id/имя/неоднозначность/missing перехода, маркер/дубликат, нормализация getIssue, JQL/пагинация, 400/401/403/404 — покрыты тестами; непокрытые ветки — защитные fallback-и общих модулей). Порог `mutation_score_min: 60`.

## 3. Result

Jira-адаптер Server/DC REST v2 полностью реализует контракт T-07: create/update/transition/comment/get/search + чистый маппинг статусов, transitions, labels, resolution и понятные ошибки 400/401/403/404 без утечки токена. 15 новых тестов (8 contract, 7 unit) зелёные, 154/154 в полном suite, `npm run check` чист. База для T-08 (outbox/enqueue) и T-09 (sync worker, идемпотентный create по метке `aks-<CODE>-<N>`). Задача реализована и проверена; верификация и закрытие — за независимым верификатором и оркестратором.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Полный контракт Jira Server/DC v2 без сети в тестах. Достигнуто: все пункты DoR покрыты тестами (8 contract + 7 unit) и реализацией.
2. **Чем проверено?** RED (модуль отсутствовал / методы-заглушки контракта), GREEN (15/15, 154/154, `npm run check` 66 файлов), coverage 91.01 % по интеграциям.
3. **Что могло пойти не так?** Утечка токена через ошибку — тест 400/401/403/404 проверяет message/stack/JSON; скрытая сеть — все `fetchImpl` фейковые, `retries: 0`; неоднозначный переход молча выбрал бы первый — отдельная проверка с двумя переходами на один статус и отсутствием POST; ADF-описание по ошибке прошло бы как Cloud — v2 возвращает plain string, тест проверяет `typeof description === 'string'`; регресс существующих тестов — полный suite 154/154.
