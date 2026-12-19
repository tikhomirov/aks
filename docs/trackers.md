# Трекеры: Jira, Confluence и другие

Интеграция с внешними трекерами живёт в ядре AKS (`src/aks/integrations/`). BB-плагин только вызывает ядро и не хранит секреты.

Текущий объём (T-06…T-10 / AKS-28…AKS-33): схема БД, аккаунты, привязка проекта, проверка подключения, валидация `.ai/integrations.yml`, Jira-адаптер Server/DC REST v2 (create/update/transition/comment/get/search), durable outbox, `tracker sync` с идемпотентным create и наблюдаемость (`status`/`log`/`retry`, ссылки трекера в задаче). Pull/import — T-11…T-12.

## Секреты

- Токен **никогда** не передаётся аргументом CLI и не хранится в БД. В `tracker_accounts` лежит только `secret_ref` — имя переменной окружения или ключа в файле секретов.
- Источники секрета (в порядке приоритета):
  1. переменная окружения с именем `secret_ref`;
  2. файл `~/.config/aks/secrets.env` (при `AKS_HOME` — `$AKS_HOME/config/secrets.env`).
- Формат файла: `KEY=VALUE`, комментарии с `#`, кавычки для значений с пробелами. При записи файл получает права `0600`.
- Ошибки и логи проходят через `redact`; значение токена не печатается ни в `list`, ни в `status`, ни в `test`.

```bash
# ~/.config/aks/secrets.env
JIRA_PAT=...
JIRA_EMAIL=agent@example.com
```

## Команды

```bash
# Добавить подключение. id = --name; токен задаётся только именем переменной.
aks tracker add --provider jira --name jira-main \
  --url https://jira.example.com --auth pat --secret-env JIRA_PAT

# Jira Server/DC с basic auth (для совместимости)
aks tracker add --provider jira --name jira-basic \
  --url https://jira.example.com --auth basic --email agent@example.com --secret-env JIRA_PAT

aks tracker list [--json]
aks tracker test jira-main [--json]      # GET /rest/api/2/myself, verify() через fetch
aks tracker remove jira-main [--yes]     # без --yes ничего не удаляет

# Привязать проект AKS к внешнему проекту
aks tracker bind --tracker jira-main --external PROJ --project AKS \
  [--external-id 10000] [--direction push|pull|both|off] [--json]

aks tracker status [--project AKS] [--task AKS-1] [--json]
aks tracker log [--limit 20] [--json]
aks tracker retry <outbox-id>

# Синхронизация outbox с внешним трекером
aks tracker sync [--project AKS] [--limit 50] [--offline] [--wait] [--dry-run] [--json]
```

Наблюдаемость:

- `tracker status --project CODE` — bindings (`tracker_id`, `provider`, внешний ключ, `direction`, `last_sync_at`, `last_error`), счётчики outbox (`pending`/`running`/`done`/`failed`/`dead`) и число links. Секреты не выводятся.
- `tracker status --task ID` — ссылки `task_tracker_links` (`external_key`, `external_url`/`url`, `sync_state`, `last_synced_at`, `last_error`) и связанные операции outbox.
- `tracker log [--limit N]` — последние `tracker_events` (новые первыми), `details` редактируются и обрезаются.
- `tracker retry <outbox-id>` — только для `dead`/`failed`: возвращает операцию в `pending`, сбрасывает `attempts` и `last_error`, ставит `available_at`/`updated_at` на текущее время и пишет событие `retry` в `tracker_events`.
- `aks task show ID` и `--json` (`tracker_links`) показывают внешние ссылки задачи строкой `Tracker: <KEY> <URL>` и массивом, не меняя прежние поля.
- Backoff воркера — экспоненциальный с потолком 15 минут и jitter (0.8–1.2), учитывает `Retry-After` (секунды и HTTP-date) из ответа 429/503.

Правила:

- `baseUrl` — только `https`. Исключение — `http://localhost` и `http://127.0.0.1` для локальных тестов. URL с логином/паролем, query или fragment отклоняется.
- `bind` создаёт или обновляет строку `tracker_projects`. По умолчанию `external_project_id` = внешний ключ (`PROJ`), `external_project_key` = `PROJ`.
- Если код проекта AKS совпадает с внешним ключом (например, `AKS` и `AKS`), `bind` выводит предупреждение и поле `warning` в JSON, но привязку создаёт: это разные пространства имён.
- `tracker test` в CLI использует реальный `fetch`; в тестах `verify()` вызывается с инжектированным `fetchImpl`, сеть не нужна.
- `tracker status` не смешивается с `aks project status` (там BB-привязки).

## `.ai/integrations.yml`

Проектный контракт: какой внешний проект, направление синхронизации и маппинг. Файл версионируется вместе с репозиторием.

```yaml
version: 1
trackers:
  - id: jira-main
    provider: jira
    account: jira-main          # id из aks tracker add
    project: PROJ               # ключ внешнего проекта
    direction: both             # push | pull | both | off
    issue_type: Task
    labels: [aks]
    status:
      push:
        planned: "To Do"
        in_progress: "In Progress"
        done: "Done"
    fields:
      assignee: none            # none | map | owner
    sync:
      import: backlog           # off | backlog | active
      comments: pull
  - id: confluence-docs
    provider: confluence
    account: confluence-main
    space: DOCS
    direction: push
    documents:
      report: true
```

Валидация (`validateIntegrationsConfig`, `loadIntegrationsConfig`):

- `version` обязателен и равен `1`;
- `trackers` — массив;
- у каждого элемента: уникальный `id`, известный `provider` (`jira`, `confluence`), `account`, `direction` из `push|pull|both|off`;
- для `jira` обязателен `project`, для `confluence` — `space`;
- `labels` — массив строк; `status`, `fields`, `sync`, `documents` — объекты;
- ошибки собираются списком с путём (`trackers[0].direction: ...`), а не обрывают проверку на первой.

## Jira-адаптер (Server/DC, REST v2)

Единственный диалект — Jira Server/Data Center REST API v2 с PAT (`Bearer`); Cloud (REST v3/ADF) не поддерживается. Все запросы идут через общий HTTP-клиент (`src/aks/integrations/http.mjs`: timeout, retry, redaction), сеть в тестах не нужна (`fetchImpl` инжектируется).

`JiraAdapter` (`src/aks/integrations/providers/jira.mjs`) реализует контракт `TrackerAdapter`:

- `createIssue({ projectKey, summary, description, issueType, labels, priority, assignee, marker })` → `POST /rest/api/2/issue`, возвращает `{ externalId, key, url: <baseUrl>/browse/<key>, version }`;
- `updateIssue({ issueKey, summary, labels })` → `PUT /rest/api/2/issue/<key>`; в payload уходят только переданные поля, пустой payload — ошибка;
- `transitionIssue({ issueKey, status, transitionId, mapping })` → `GET .../transitions`, затем `POST .../transitions`. `transitionId` берётся явно или из `mapping.status.transitions`; иначе поиск перехода по имени целевого статуса (`to.name`, затем `name`); 0 совпадений — ошибка со списком доступных, >1 — ошибка неоднозначности с id; для `not_done`/`cancelled` в переход включается `resolution` из маппинга;
- `addComment({ issueKey, body, marker })` → `POST .../comment`; маркер (например `[aks:AKS-25]`) добавляется в конец и не дублируется; возвращает `{ id, created, body }`;
- `getIssue({ issueKey, fields })` → `GET /rest/api/2/issue/<key>?fields=...` → нормализованный `{ id, key, summary, description (plain/wiki), status: { id, name, category }, labels, updated, url }`;
- `searchIssues({ jql, limit, startAt, fields })` → `GET /rest/api/2/search?jql=...&startAt=...&maxResults=...&fields=...` → `{ issues, total, startAt, maxResults }`;
- `verify()` → `GET /rest/api/2/myself` (как в `aks tracker test`).

Маппинг (`src/aks/integrations/mapping.mjs`, чистые функции без сети):

- `resolvePushStatus(config, aksStatus)` → `{ status, resolution }`; дефолты AKS-22 §5.8 (`planned→To Do`, `in_progress→In Progress`, `blocked→Blocked`, `done/not_done/cancelled→Done` с resolution `Done`/`Won't Do`/`Won't Do`); переопределяется `status.push` и `status.resolutions` в `.ai/integrations.yml`; неизвестный AKS-статус — ошибка;
- `resolvePullStatus(config, jiraStatusName, category?)` → AKS-статус или `null`; сначала `status.pull`, затем дефолты, затем fallback на `statusCategory`;
- `resolveTransitionId(mapping, ...keys)` → id перехода из `status.transitions` (по AKS- или Jira-имени) или `null`;
- `buildLabels({ projectCode, taskNumber, tags, kind, role, extra })` → `['aks', 'aks-<CODE>-<N>', ...]` с нормализацией под Jira (пробелы → `-`, допустимые символы) и дедупликацией;
- `buildIssuePayload({ task, config, marker })` → `{ projectKey, summary (≤255), description с блоком `AKS: <ID>`, issueType (по умолчанию `Task`), labels }`;
- `normalizeJiraError(error)` → понятный текст для 400/401/403/404 (401 — проверьте PAT в `secret_ref`, 403 — нет прав, 404 — issue/project не найден, 400 — проверьте поля); значение токена не попадает в сообщение.

## Схема БД

Таблицы создаются в `src/aks/schema.sql` с `IF NOT EXISTS`, поэтому существующая база получает их при следующем открытии на запись:

- `tracker_accounts` — подключения, `secret_ref`, без токенов;
- `tracker_projects` — привязка AKS-проекта к внешнему, `direction`, cursor;
- `task_tracker_links` — связь AKS-задачи с внешним issue;
- `tracker_outbox` + `tracker_outbox_ready_idx` — durable-очередь операций;
- `tracker_conflicts` — конфликты для ручного решения;
- `doc_links` — документы Confluence/Notion;
- `tracker_events` — аудит синхронизации.

## Ограничения текущей итерации

- Jira-адаптер реализует `verify()`, `createIssue`, `updateIssue`, `transitionIssue`, `addComment`, `getIssue`, `searchIssues` (диалект Server/DC v2, PAT); вложения и `resolveProject`-валидация прав — позже.
- Pull/import из внешнего трекера — T-11/T-12.
- Confluence-адаптер и `doc_links`-операции — T-17/T-18.
