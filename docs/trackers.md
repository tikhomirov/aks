# Трекеры: Jira, Confluence и другие

Интеграция с внешними трекерами живёт в ядре AKS (`src/aks/integrations/`). BB-плагин только вызывает ядро и не хранит секреты.

Текущий объём (T-06 / AKS-28): схема БД, аккаунты, привязка проекта, проверка подключения и валидация `.ai/integrations.yml`. Синхронизация задач, outbox и Jira-адаптер появятся в T-07…T-10.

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

aks tracker status [--project AKS] [--json]
```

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

- Jira-адаптер реализует только `verify()`; create/update/transition/comment — T-07.
- `tracker sync`, outbox worker и pull/import — T-08…T-12.
- Confluence-адаптер и `doc_links`-операции — T-17/T-18.
