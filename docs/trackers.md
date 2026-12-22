# Трекеры: Jira, Confluence и другие

Интеграция с внешними трекерами живёт в ядре AKS (`src/aks/integrations/`, модуль `integrations` в модульной архитектуре AKS 2.0). BB-плагин не хранит секреты и в отдельном репозитории `bb-plugin-aks` вендорит ядро (`1598dc4`) со своей реализацией Integrations UI/RPC; по README плагина его runtime предоставляет только Jira tracker sync (GitHub Issues и Confluence sync — возможности standalone CLI). Текущий объём (T-06…T-13, T-15, T-17, T-18, T-19 / AKS-28…AKS-41): локальные аккаунты и привязки, проверка подключения, **Jira Server/Data Center REST API v2** (PAT/Bearer и Basic), **GitHub Issues REST API `2022-11-28`** (PAT/Bearer и GitHub App), **Confluence Server/Data Center REST API v1 push отчётов и ручной pull knowledge-страниц** (`DocAdapter`, `doc_links`, конвертеры Markdown ↔ storage XHTML, `documents.knowledge: manual`, `.ai/Knowledge`, версии/хэши/конфликты, ядро `docs bind/push/pull/status`), проверка проекта/статусов/переходов (`tracker doctor`), `task → outbox → issue`, идемпотентный create по метке, доставка и retry/dead-letter, offline, наблюдаемость (`status`/`log`/`retry`), отображение внешних ссылок в задаче, **pull/import новых issues в AKS-backlog (`planned`) с курсором и политикой импорта**, **трёхсторонняя синхронизация уже связанных задач (description/status), конфликты `tracker_conflicts`, echo suppression и защита ворот AKS** (`tracker conflicts` / `tracker resolve`, `allow_remote_close`), **маппинг статусов/полей по ID (`status.pullById`), assignee-политики `none|map|owner`, отложенный `priority` и односторонний импорт комментариев в память AKS (`sync.comments: pull`)**, а также **read-only проверка и чтение одного объекта Atlassian Cloud через API gateway** (`aks tracker test`/`aks tracker read`). Не реализованы: вложения, полный pull labels/priority в модель задач, GitHub Wiki, автоматическое разрешение/merge Confluence-конфликтов pull, docs-адаптеры других провайдеров (кроме Confluence Server/DC), ручные команды `tracker link/map/unbind/numbering` и синхронизация (sync/outbox/docs push/pull) для Jira/Confluence Cloud.

> Важно: **BB-binding** (`integration_projects`, `aks project status`) и **tracker-binding** (`tracker_*`, `task_tracker_links`, `aks tracker status`) — разные сущности. Они не смешиваются и не заменяют друг друга; подробнее — в [docs/integration-api.md](integration-api.md).

## Требования

- Node.js 22.13+ (встроенный `node:sqlite`).
- Jira Server/Data Center с REST API v2 (PAT/Bearer и Basic). Jira Cloud через Atlassian API gateway (`https://api.atlassian.com/ex/jira/<cloud-id>`, Basic email + scoped API token) поддерживается только для `aks tracker test` и `aks tracker read <id> <issue-key>`; sync/outbox/pull для Cloud не поддерживаются (фабрика адаптеров отклоняет Cloud-аккаунты как `verify-only`).
- Confluence Server/Data Center с REST API v1 (`/rest/api/content`, `/rest/api/user/current`, `/rest/api/content/{id}/label`). Confluence Cloud через gateway (`https://api.atlassian.com/ex/confluence/<cloud-id>`) поддерживается только для `aks tracker test` и `aks tracker read <id> <page-id>`; docs push/pull для Cloud не поддерживаются.
- GitHub Issues REST API (public `https://api.github.com` по умолчанию или GitHub Enterprise API URL) с заголовками `Accept: application/vnd.github+json` и `X-GitHub-Api-Version: 2022-11-28`.
- Сетевой доступ с хоста AKS до Jira/Confluence/GitHub по HTTPS. `http://` разрешён только для `localhost`, `127.0.0.1` и `::1` (локальные тесты/стенды); URL с логином/паролем, query или fragment отклоняется.
- Для корпоративного прокси/CA: Node `fetch` не читает `HTTP_PROXY` автоматически; используйте прямой доступ и `NODE_EXTRA_CA_CERTS` для корпоративного CA (прокси-адаптер — отдельная задача).

## Быстрый старт

```bash
# 1. Сохраните токен в окружение или ~/.config/aks/secrets.env (chmod 600)
export JIRA_PAT='...'

# 2. Добавьте аккаунт (в БД попадёт только имя переменной secret_ref, не токен)
aks tracker add --provider jira --name jira-main \
  --url https://jira.example.com --auth pat --secret-env JIRA_PAT

# 3. Привяжите проект AKS к Jira-проекту
aks tracker bind --tracker jira-main --external PROJ --project AKS

# 4. Проверьте подключение и доступ к проекту
aks tracker test jira-main
aks tracker doctor --project AKS

# 5. Работайте с задачами как обычно; outbox наполняется атомарно
aks task start "first tracked task" --tag docs
aks tracker status --project AKS
aks tracker sync --limit 50

# 6. Внешний ключ и URL появятся в задаче
aks task show AKS-1
```

## Аккаунты и секреты

```bash
aks tracker add --provider jira --name <id> --url <https-url> \
  --auth pat --secret-env <ENV> [--email agent@example.com]
aks tracker add --provider github --name <id> [--url <https-url>] \
  --repository owner/repo --auth pat --secret-env <ENV>
aks tracker add --provider github --name <id> [--url <https-url>] \
  --repository owner/repo --auth github-app --secret-env <ENV> \
  --app-id <APP_ID> --installation-id <INSTALLATION_ID>
aks tracker list [--json]
aks tracker test <id> [--json]
aks tracker remove <id> --yes
aks tracker doctor [--project CODE] [--json]
```

- `--provider` — `jira`, `github` (tracker-адаптеры) и `confluence` (docs-адаптер для push отчётов и pull knowledge, см. раздел Confluence Server/DC ниже).
- `--auth` — `pat` (Bearer), `bearer`, `basic` (нужен `--email`, токен кодируется в `email:token`). `oauth` валиден в конфиге, но сетевой адаптер его пока не поддерживает. Для GitHub: `pat`/`bearer` или `github-app`; `basic`/`oauth` отклоняются.
- `--secret-env` — **имя** переменной/ключа, а не токен. Передача `--token`/`--api-token` в CLI запрещена.
- Токен/приватный ключ никогда не хранится в БД: в `tracker_accounts.secret_ref` лежит только имя ссылки (`JIRA_PAT`, `GH_PAT`, `GH_APP_KEY`).
- Atlassian Cloud gateway (`https://api.atlassian.com/ex/jira/<cloud-id>` или `.../confluence/<cloud-id>`) добавляется как обычный аккаунт с `--auth basic --email <email>` и scoped API token в `secret_ref`; `aks tracker test <id>` проверяет scoped endpoint (`/rest/api/3/myself` или `/wiki/api/v2/spaces?limit=1`), `aks tracker read <id> <issue-key|page-id> [--json]` читает один Jira issue (`summary,status,description`) или одну Confluence-страницу (`body.storage`, version) и возвращает только выбранные поля. Для таких аккаунтов sync/outbox/pull и docs push/pull недоступны (`verify-only`).
- Для GitHub `--repository owner/repo` (или `--owner` + `--repo`) обязателен и сохраняется в `tracker_accounts.config.repository`; `--url` по умолчанию `https://api.github.com`. Для `github-app` в `config` также хранятся `app_id` и `installation_id`, а в `secret_ref` — PEM приватного ключа.
- Источники секрета в порядке приоритета:
  1. переменная окружения с именем `secret_ref`;
  2. файл `~/.config/aks/secrets.env` (при `AKS_HOME` — `$AKS_HOME/config/secrets.env`), формат `KEY=VALUE`, комментарии `#`, кавычки для пробелов; при записи файл получает права `0600`.
- Ошибки, `status`, `log`, `task show` и `doctor` проходят через `redact`/scrub; значение токена не печатается даже если сервер вернул его в `statusText` или теле ошибки.
- `aks tracker test <id>` вызывает `verify()` соответствующего адаптера (Jira Server/DC `GET /rest/api/2/myself`, GitHub `GET /user`, Confluence Server/DC `GET /rest/api/user/current`, Atlassian Cloud gateway — scoped endpoint) и подтверждает авторизацию/пользователя. Доступность конкретного проекта проверяет `tracker doctor`.
- `aks tracker remove <id> --yes` без `--yes` отказывает; удаление аккаунта каскадно удаляет его привязки/связи/outbox.

## Привязка проекта (tracker-binding)

```bash
aks tracker bind --tracker jira-main --external PROJ --project AKS \
  [--external-id 10000] [--direction push|pull|both|off] \
  [--import off|backlog|active] [--json]
```

- `tracker_projects` хранит соответствие `AKS project ↔ tracker account/external project`.
- `external_project_id` по умолчанию равен `external_project_key` (`PROJ`); можно задать числовой id Jira через `--external-id`.
- `direction`: `push` (по умолчанию) и `both` участвуют в доставке outbox; `pull` и `both` участвуют в pull/import; `pull` и `off` не ставят outbox-операции. Повторный `bind` обновляет существующую привязку и увеличивает `revision`.
- `--import off|backlog|active` сохраняет политику импорта в `tracker_projects.config` (`{ "import": "..." }`), не теряя остальные ключи существующего config. Без флага существующий config не меняется; для новой привязки политика по умолчанию — `off`.
- Если код проекта AKS совпадает с ключом Jira (`AKS` и `AKS`), `bind` выводит предупреждение и поле `warning` в JSON: это разные пространства имён, AKS-номера не равны Jira-номерам.
- Несколько привязок допустимы; worker обрабатывает операции каждой привязки последовательно и не смешивает их.

### `.ai/integrations.yml`

Проектный контракт (версионируется в репозитории, валидируется `validateIntegrationsConfig`/`loadIntegrationsConfig`):

```yaml
version: 1
trackers:
  - id: jira-main
    provider: jira
    account: jira-main          # id из aks tracker add
    project: PROJ               # ключ внешнего проекта
    direction: push             # push | pull | both | off
    issue_type: Task
    labels: [aks]
    status:
      push:
        planned: "To Do"
        in_progress: "In Progress"
        blocked: "Blocked"
        done: "Done"
        not_done: "Done"
        cancelled: "Done"
      pull:
        "To Do": planned
        "In Progress": in_progress
        "Blocked": blocked
        "Done": done
        "4": blocked            # ID-ключ в status.pull тоже работает
      pullById:                # приоритетный маппинг по status.id
        "3": in_progress
        "4": blocked
      resolutions:
        not_done: "Won't Do"
        cancelled: "Won't Do"
      transitions:             # явные id/имена переходов; иначе поиск по имени целевого статуса
        in_progress: "21"
        done: "31"
    fields:
      assignee: none           # none | map | owner (default none)
      assignee_map:            # для assignee: map — AKS assignee/agent -> Jira user
        thr_agent_1: jsmith
        thr_agent_2: { id: "u-42" }
      owner: { name: project-owner }   # для assignee: owner — ответственный человек
      priority: High           # принимается/валидируется, но НЕ синхронизируется (deferred)
    sync:
      import: backlog          # off | backlog | active
      comments: pull           # off | pull (default off)
  - id: confluence-docs
    provider: confluence
    account: confluence-main
    space: DOCS
    direction: push
    documents:
      report: true
```

Правила валидации:

- `version` обязателен и равен `1`;
- `trackers` — массив; `id` уникален; `provider` из `jira|confluence`; `account` и `direction` (`push|pull|both|off`) обязательны;
- для `jira` обязателен `project`, для `confluence` — `space`, для `github` — `repository: "owner/repo"` или `owner` + `repo` (невалидный формат отклоняется);
- `labels` — массив строк; `status`, `fields`, `sync`, `documents` — объекты; ошибки собираются списком с путём (`trackers[0].direction: ...`).

- `sync.import` (и/или `import`) в `.ai/integrations.yml` валидируется как `off|backlog|active`.
- `status.pull` и `status.pullById` — объекты `ключ -> AKS status` (`planned|in_progress|blocked|done|not_done|cancelled`), иное значение отклоняется.
- `fields.assignee` — только `none|map|owner` (default `none`); неизвестное значение отклоняется. `fields.assignee_map` — объект `AKS assignee -> Jira user (строка или объект с name/id/key/accountId)`; `fields.owner` — строка или объект с name/id/key/accountId.
- `fields.priority` — принимается как непустая строка или объект и валидируется, но синхронизация priority отложена (поле игнорируется runtime).
- `sync.comments` (и плоский `comments`) — `off|pull`, default `off`; иное значение отклоняется.

**Текущее ограничение:** `.ai/integrations.yml` валидируется (`validateIntegrationsConfig`/`loadIntegrationsConfig`), но автоматического переноса его маппинга/политики в `tracker_projects.config` нет. Runtime использует `tracker_projects.config` (в частности `import` / `sync.import`, `comments` / `sync.comments`, `status.pull`, `status.pullById`, `fields.assignee`, `fields.assignee_map`, `fields.owner`) и дефолтный маппинг из `src/aks/integrations/mapping.mjs` (см. ниже); автоматическая загрузка `.ai/integrations.yml` в runtime и UI-настройка маппинга не реализованы. `tracker doctor` проверяет то, что реально отдаёт адаптер.

## Маппинг по умолчанию

| AKS-статус | Jira-статус | Resolution |
|---|---|---|
| `planned` | To Do | — |
| `in_progress` | In Progress | — |
| `blocked` | Blocked | — |
| `done` | Done | Done |
| `not_done` | Done | Won't Do |
| `cancelled` | Done | Won't Do |

- Summary = описание задачи (до 255 символов); description содержит блок `AKS: <ID>`, статус, роль, теги.
- Метки: `aks`, `aks-<CODE>-<N>`, теги задачи, `kind`, `role`; метка `aks-<CODE>-<N>` — ключ идемпотентности create.
- `issue_type` по умолчанию `Task`.
- Переход ищется по явному `transitionId` из `status.transitions`, иначе по имени целевого статуса (`to.name`, затем `name`); неоднозначность/отсутствие перехода — ошибка с перечнем доступных. Явные ID переходов (`status.transitions`) и `status.push` не изменились.

### Маппинг по ID (T-15)

- Нормализация Jira issue (`providers/jira.mjs`) сохраняет в объекте issue `status.id`, `status.name`, `status.category` и `status.categoryKey`, `priority { id, name }`, `assignee { identity, name, accountId, displayName }`, `resolution { id, name }` (при наличии; иначе `null`). `searchIssues`, `getIssue` и `listComments` используют эту нормализацию. В `sync_snapshot` импорта/linked сохраняются только summary/description/status/labels/updated (и base local/remote); `priority`/`assignee`/`resolution` в snapshot не записываются.
- Pull-маппинг статуса `resolvePullStatus(config, name, category, statusId)` применяет в порядке приоритета:
  1. `status.pullById[status.id]` → AKS-статус;
  2. `status.pull[status.id]` (ключ-ID в существующей таблице) → AKS-статус;
  3. `status.pull[name]` / `status.pull[name.toLowerCase()]` → AKS-статус;
  4. дефолтные имена (`To Do` → `planned`, `In Progress` → `in_progress`, `Blocked` → `blocked`, `Done` → `done`);
  5. `status.categoryKey` / `status.category` (`new`/`to do` → `planned`, `indeterminate`/`in progress` → `in_progress`, `done` → `done`);
  6. иначе `null` — статус задачи не меняется, pull не падает.
- Локализованные имена статусов (например, `name: "В работе"`, `id: "3"`, `category: "Done"`) с `status.pullById: { "3": "in_progress" }` маппятся в `in_progress`; без `pullById` остаётся fallback по имени/категории/дефолту (`Done` → `done`), и локализованное неизвестное имя не ломает pull (задача остаётся как есть). Pull `active`-политики использует тот же ID-приоритет.

### Политики assignee (`fields.assignee`)

`none | map | owner`, default `none`. Применяется к push (`create_issue` и `update_fields`); pull **не перезаписывает** `tasks.assignee` (удалённый assignee нормализуется только в объекте issue адаптера, не пишется в `sync_snapshot` и игнорируется для локального поля — явного reverse-маппинга в этой фазе нет).

- `none` — Jira assignee не отправляется ни в create, ни в update; существующие payload по умолчанию не меняются; удалённый assignee игнорируется.
- `map` — `fields.assignee_map` переводит `task.assignee` (AKS-агента/тред) в Jira-пользователя: строка → `{ name }`, объект с `name`/`id`/`key`/`accountId` передаётся соответствующему полю Jira. Несмаппленный assignee безопасно опускается (без assignee в payload, без ошибки). Роль/`verifier` автоматически не маппятся — только явное значение `task.assignee`.
- `owner` — ответственный человек из `fields.owner` (строка или объект с `name`/`id`/`key`/`accountId`) передаётся в Jira как assignee при push. Если `fields.owner` не задан, assignee безопасно опускается. Verifier/люди по роли никогда не назначаются автоматически.

### Priority отложен

`fields.priority` валидируется и принимается конфигом, но **не синхронизируется**: схема `tasks` не меняется (колонки `priority` нет); remote `priority` нормализуется в объекте issue адаптера и не сохраняется в `sync_snapshot`, поэтому не ломает pull/маппинг; push не добавляет `priority` в Jira payload. В будущей фазе — nullable `tasks.priority` и явный маппинг.

## Комментарии Jira → память AKS (T-15)

Адаптер Jira получил read-only метод `listComments({ issueKey, startAt?, maxResults? })`:
`GET /rest/api/2/issue/{key}/comment` (REST v2). Нормализация: `id`, `issueKey`, `author { identity, name, accountId, displayName }`, `body`, `created`, `updated`, `url` (`/browse/<KEY>?focusedCommentId=<id>`). Ошибки 400/401/403/404 — понятные `JiraError` с редактированием секрета/токена; повторов нет.

Политика `sync.comments` читается из `tracker_projects.config` в плоской (`comments`) или вложенной (`sync.comments`) форме, значения `off|pull`, **default `off`**:
- `off`/отсутствует — HTTP к `/comment` не выполняется, память не пишется (поведение T-12/T-13 сохранено).
- `pull` — после `searchIssues` pull запрашивает комментарии для связанных/импортируемых issues (по одной странице на issue; read-only, без POST/PUT в Jira) и сохраняет их через `remember` из `memory.mjs`:
  - ключ `jira.comment.<issueId>.<commentId>` (Jira `id` issue и комментария, не локализованный ключ);
  - `scope: 'task'`, привязка к проекту AKS (`project_id`) и задаче (`task_id`), `type: 'reference'`;
  - `source: 'jira'`, `sourceRef`: URL комментария (`focusedCommentId=...`) или fallback `<issueKey>#comment-<id>`;
  - `text`: тело комментария (проходит `redact`; секреты/токены не сохраняются), `title`/`metadata`: автор, даты, issue key/id, comment id, url.
- **Идемпотентность:** перед записью проверяется существующая память по ключу/проекту; повторный poll, перекрытие окна курсора (`updated >= cursor - 2 мин`) и повторный комментарий с тем же `id` не создают вторую память и не плодят `memory_conflicts`. Новый комментарий с новым `id` добавляет одну память.
- **AKS-маркеры:** комментарии, содержащие `[aks:outbox:` или `[aks:event`, пропускаются (не засоряют память; это эхо служебных маркеров AKS).
- **Ошибки:** сбой получения/парсинга комментариев по одному issue не валит весь pull binding — остальные issue импортируются/обновляются, курсор двигается; ошибка фиксируется в результате (`comment_errors`/`errors`, счётчики `comments_saved`/`comments_skipped`) и в `tracker_projects.last_error` с redaction секрета.
- **Ограничение:** полного зеркалирования комментариев в Jira или двусторонней синхронизации комментариев нет — только чтение Jira-комментариев в память AKS. Модель комментариев и артефактов задач (`task_comments`/`task_artifacts`, CLI `aks task comment|artifact`, API `taskComments`/`taskArtifacts`, см. `docs/task-comments.md`) реализована отдельно, но pull Jira/GitHub-комментариев в неё не пишет.

## GitHub Issues (T-19)

GitHub Issues — второй полноценный tracker-provider ядра с тем же контрактом `TrackerAdapter`/outbox/pull/doctor. Вызовы идут через общий HTTP-слой (`timeout`, retry/`Retry-After`, budget, redaction), включая `403`/`429` с `Retry-After`.

### Настройка и ключи

```bash
export GH_PAT='...'            # PAT с доступом к репозиторию (repo/issues read+write)
aks tracker add --provider github --name gh-main --repository acme/app \
  --auth pat --secret-env GH_PAT
aks tracker bind --tracker gh-main --external acme/app --project AKS --direction both --import backlog
aks tracker test gh-main
aks tracker doctor --project AKS
```

- `base_url` по умолчанию `https://api.github.com` (или API URL GitHub Enterprise); `http://` допустим только для loopback в тестах.
- GitHub App: локально генерируется RS256 JWT (`node:crypto`, `iss=app_id`, `iat=now-60`, `exp=now+600`), меняется на installation token через `POST /app/installations/{installation_id}/access_tokens`, токен кешируется с запасом до истечения и переиспользуется; все API-запросы идут с installation token. PEM/JWT/токены не попадают в ошибки/логи/JSON.
- Внешний ключ issue детерминированный: `owner/repo#N` (например `acme/app#42`); `parseIssueKey` также принимает `#N`, `N` и `owner/repo#N`. `external_id` — глобальный GitHub `id` issue, `external_url` — `html_url`.
- В `.ai/integrations.yml` для `provider: github` обязателен `repository: owner/repo` или `owner` + `repo`; `tracker add` без/с невалидным repository даёт понятную ошибку.

### Статусы, labels, milestone, assignees

- Push-переходы: `planned`, `in_progress`, `blocked` → `state: open`; `done` → `state: closed` + `state_reason: completed`; `not_done`, `cancelled` → `state: closed` + `state_reason: not_planned`. Переопределение: `status.github.push: { in_progress: { state: closed, state_reason: not_planned } }` (строка `open|closed` тоже принимается) в `tracker_projects.config`/account config.
- `transitionIssue` сначала читает текущее issue и не делает PATCH, если состояние/причина уже совпадают (идемпотентный no-op); возвращает совместимую форму `id/name/to/state/state_reason/changed/version`.
- Pull-нормализация статуса: `open` → `{ id: open, name: Open, category: To Do, categoryKey: new }`, `closed` → `{ id: closed, name: Closed, category: Done, categoryKey: done }`; `resolvePullStatus` по умолчанию даёт `planned` для open и `done` для closed, переопределяется `status.pull`/`status.pullById` (например `status.pull.Open: in_progress`).
- `createIssue`: `title` из summary, `body` из description (+ marker), `labels` из массива с нормализацией (без пробелов, дедуп), `milestone` числом (аргумент, `config.milestone`/`default_milestone` аккаунта или `milestone` привязки), `assignees` при наличии (строка/объект `login|name|accountId|id`).
- `updateIssue` отправляет PATCH только с переданными полями (`title/summary`, `body/description`, `labels`, `milestone`, `state`/`state_reason`, `assignees`/`assignee`); пустой update отклоняется до HTTP. `priority` не синхронизируется и не заявляется в capabilities (`issues`, `comments`, `statuses`, `labels`, `assignee`).
- AKS-метки `aks` и `aks-<CODE>-<N>` работают как в Jira: по ним же выполняется идемпотентный recovery-search create.

### Поиск, комментарии, ошибки

- `searchIssues` принимает `jql` (транслирует `labels = "..."` → `label:"..."`, `updated >= "..."` → `updated:>=ISO`, `project` игнорирует, всегда добавляет `repo:owner/repo is:issue`) либо явный `q`/`query` как есть; `limit` → `per_page` (максимум 100), `startAt` → `page = floor(startAt/per_page)+1`.
- `listComments` (`GET /repos/{owner}/{repo}/issues/{N}/comments`) нормализует `id, issueKey, author, body, created, updated, url`; pull с `sync.comments: pull` сохраняет комментарии в память как `github.comment.<issueId>.<commentId>` (`source='github'`, `metadata.provider='github'`), пропуская AKS-маркеры `[aks:outbox:`/`[aks:event`; повторный poll идемпотентен.
- `getIssue` нормализует `id,key,summary,description,status{id,name,category,categoryKey},labels,updated,url`, а также `priority:null`, `assignee`, `resolution` (из `state_reason` для closed) для совместимости с pull/mapping/конфликтами.
- Ошибки `401/403/404/422` нормализуются в `GitHubError` с понятными подсказками; токен/PEM/JWT/installation token редактируются в сообщениях/стеке/полях ошибок.

### Ограничения GitHub-провайдера

- GitHub Wiki не поддерживается; docs-адаптеры реализованы только для Confluence Server/DC (`aks docs`), для GitHub их нет.
- Реальная сеть в тестах не используется: контрактные тесты на fake fetch/локально сгенерированной RSA-паре и loopback `127.0.0.1`; реальные GitHub-вызовы не выполнялись.
- `priority` не синхронизируется (как и в Jira); `milestone` синхронизируется числом, резолв milestone по title не выполняется.
- `verify()` для GitHub App по контракту вызывает `GET /user`; на реальном GitHub installation token может не иметь прав на `/user` (нужен PAT/подходящие права приложения или отдельная проверка репозитория) — это ограничение реального GitHub, в фикстурах контракт проверен.
- `--preserve-number` для импорта рассчитан на формат внешнего ключа `KEY-N`; ключ `owner/repo#N` даёт `invalid_external_key` (используйте обычную нумерацию AKS).
- Pull-комментарии читают одну страницу `listComments` на issue (до 100); полного обхода больших тредов нет.

## Confluence Server/DC (T-17, T-18)

Confluence Server/Data Center — docs-провайдер ядра AKS. Реализованы **push отчётов** и **ручной pull knowledge-страниц** (`documents.knowledge: manual`) с версиями/хэшами и явными конфликтами; автоматического/timer pull нет. Confluence Cloud через gateway поддерживает только verify и чтение одной страницы (`aks tracker read`), docs push/pull для Cloud не работают. Автоматическое разрешение конфликтов pull (только фиксация и ручное решение), вложения и HTML-макросы (`ac:*`) не поддерживаются. Все HTTP-вызовы идут через общий слой `http.mjs` (`timeout`, retry/`Retry-After`, budget, redaction); `base_url` — только `https`, либо loopback `http://localhost`, `http://127.0.0.1`, `http://[::1]` для тестов.

### Аутентификация и аккаунт

```bash
export CONFLUENCE_PAT='...'
aks tracker add --provider confluence --name conf-main \
  --url https://confluence.example.com --auth pat --secret-env CONFLUENCE_PAT

# Basic: email хранится в config аккаунта, пароль/API-токен — только в secret_ref
aks tracker add --provider confluence --name conf-basic \
  --url https://confluence.example.com --auth basic --email agent@example.com \
  --secret-env CONFLUENCE_PASSWORD
```

- `--auth pat` и `bearer` → `Authorization: Bearer <secret>`; `basic` → `Authorization: Basic base64(email:secret)` через существующий `authHeaders` (`config.email`). `oauth`, `github-app` для confluence отклоняются.
- `createDocAdapter` (`src/aks/integrations/registry.mjs`, `docProviderNames()`) создаёт `ConfluenceAdapter` (наследник `DocAdapter`) для `provider: confluence`; `createTrackerAdapter` остался для `jira`/`github`. Capabilities адаптера: `['documents']`.
- Токен, Basic-credential и секреты редактируются в ошибках/JSON/событиях; в `tracker_accounts.secret_ref` хранится только имя переменной/ключа.

### REST API v1 endpoints (`providers/confluence.mjs`)

| Метод `DocAdapter` | HTTP-вызов | Результат |
|---|---|---|
| `verify()` | `GET /rest/api/user/current` | `{deployment:'server', apiVersion:'1', user:{name, username, displayName, email, emailAddress, key}}` |
| `findPage({space,title,parentId?})` | `GET /rest/api/content?type=page&spaceKey=...&title=...&expand=version,space,body.storage,metadata.labels,ancestors` | `null` или нормализованная страница; `parentId` фильтрует по последнему `ancestor` |
| `createPage({space,parentId?,title,body,labels,bodyFormat?})` | `POST /rest/api/content` + `POST /rest/api/content/{id}/label` | `type: page`, `space.key`, `ancestors` при `parentId`, `body.storage {value, representation:'storage'}`; labels батчем `[{prefix:'global', name}]` без дублей; возвращает `{externalId, id, version, url, title, labels, ...}` |
| `updatePage({pageId,title,body,expectedVersion?,version?,labels,existingLabels?})` | `GET` текущей версии (если expected не передан) + `PUT /rest/api/content/{id}` + POST только недостающих labels | `PUT` с `id`, `type:'page'`, `title`, `version.number = expected + 1`, `body.storage`; возвращает `{externalId, version, url, labels, ...}` |
| `getPage({pageId})` | `GET /rest/api/content/{id}?expand=version,space,body.storage,metadata.labels,ancestors` | нормализованная страница `{id, externalId, title, spaceKey, space, version, body, storage, labels, url, parentId, status}` |
| `listPages({space, rootPage?, limit?})` | `GET /rest/api/content?type=page&spaceKey=...&start=...&limit=...&expand=...` либо при `rootPage` — `GET /rest/api/content/{rootPage}/child/page?start=...&limit=...&expand=...` | массив нормализованных страниц (`id`, `title`, `version`, `storage`, `url`, `parentId`, `spaceKey`, ...); `limit` по умолчанию 50, максимум 100; пагинация `start`/`limit` до лимита или конца результатов |

- Нормализация страницы: `body`/`storage` — строка storage XHTML; `labels` — имена из `metadata.labels.results`; `url` — из `_links.webui` (относительный путь дополняется `base_url`) либо fallback `/pages/viewpage.action?pageId=<id>`; `parentId` — последний элемент `ancestors`.
- `body` в `createPage`/`updatePage` по умолчанию считается **Markdown** и конвертируется в storage XHTML. Явный `bodyFormat: 'storage'` (алиас `format: 'storage'`) отправляет уже готовый storage XHTML без конвертации — так делает `docs.mjs`, чтобы `content_hash` совпадал с отправленным телом.
- Ошибки `400/401/403/404/409/422/429` нормализуются в `ConfluenceError` с подсказками (`authentication failed`, `access denied`, `not found`, `version conflict`, `validation failed`, `rate limit`); `401/403/404/409/422` не повторяются, `429/5xx/сеть` — через общий retry/backoff/budget/`Retry-After` из `http.mjs`.
- Реальная сеть в тестах не используется: fake fetch и loopback-сервер `127.0.0.1` в `tests/aks/tracker-confluence.test.mjs`.

### Конвертеры Markdown ↔ storage XHTML (`confluence-format.mjs`)

- Детерминированный конвертер без зависимостей Markdown → storage: заголовки `h1`–`h6`, параграфы, `**strong**`, `*em*`/`_em_`, inline `<code>`, fenced code blocks → `<pre><code>`, ссылки `<a href>` (безопасные `http/https/mailto` и относительные; `javascript:`, `data:`, `vbscript:`, `file:`, `blob:` отклоняются — остаётся текст), списки `ul`/`ol` (включая вложенность), `blockquote`, таблицы `<table><thead>…<tbody>`, `<hr/>`.
- Обратный конвертер `storageToMarkdown(storage)` (T-18): `h1`–`h6`, параграфы, `strong`/`em`, inline `<code>`, `<pre><code>` (язык из `class="language-…"`), ссылки/изображения (небезопасные URL — только текст), `ul`/`ol` (вложенность), `blockquote`, таблицы GFM, `<hr/>`, HTML-сущности (named/numeric). `script`/`style` отбрасываются; декодированный текст, похожий на тег (`&lt;script&gt;`), экранируется в Markdown (`\<script>`), чтобы не пропускать сырой HTML. Чистый строковый парсер без DOM/исполнения HTML; одинаковый вход даёт одинаковый Markdown; разумный roundtrip базовых элементов покрыт фикстурами.
- Сырой HTML и спецсимволы экранируются (`<script>` не проходит); одинаковый вход даёт одинаковый XHTML. Выход используется как `body.storage.value`; `content_hash`/`remote_hash` — SHA-256 от storage XHTML.
- Ограничения конвертеров: это не полный CommonMark (setext-заголовки, сноски, HTML-таблицы с colspan/rowspan, произвольные атрибуты и макросы Confluence не поддерживаются); таблицы — минимальный GFM-подобный синтаксис; обратный конвертер нормализует пробелы/разметку, а не восстанавливает байт-в-байт исходный Markdown.

### Docs-ядро: bind / push / pull / status (`docs.mjs`)

CLI-команды реализованы в `src/aks/cli.mjs` (группа `aks docs`, HELP содержит `bind/push/pull/status`, `--root-page`, `--knowledge manual|off`, `--dry-run`, `--kind`, `--limit`) и вызывают ядро `bindDocProject`/`docsPush`/`docsPull`/`docsStatus` из `src/aks/integrations/docs.mjs`:

```bash
aks docs bind --tracker conf-main --space DOCS --project AKS [--root-page 123456789] [--knowledge manual|off] [--json]
aks docs push [--project AKS] [--tracker conf-main] [--kind report|knowledge|handoff] [--task AKS-22] [--dry-run] [--json]
aks docs pull [--project AKS] [--tracker conf-main] [--binding N] [--kind knowledge] [--limit N] [--dry-run] [--json]
aks docs status [--project AKS] [--json]
```

- CLI-валидации и ошибки (неизвестный аккаунт/проект/команда, нет docs-binding, неверный `--binding`, неподдерживаемый `kind`, `--knowledge` не из `manual|off`, pull при policy `off` или `kind != knowledge`, неверный `--limit`) печатают понятную ошибку в stderr и завершаются с `exit != 0`; при `docs push` конфликт версий и при `docs pull` конфликт/ошибка страницы возвращают `exit 1` и JSON/текст с причиной; `docs status` остаётся информационной командой (`exit 0`) и показывает bindings (включая `knowledge`/policy), doc_links, conflicts, errors. `--dry-run` не резолвит секрет, не делает HTTP и не пишет в БД/файлы. Без `--project` команды push/pull/status используют текущий зарегистрированный проект (если он есть), а bind требует `--project` или запуск в проекте. `--json` поддерживается всеми четырьмя командами. Автоматического/timer pull нет — только ручной вызов `aks docs pull`.
- `bindDocProject(db, {trackerId, project, space, rootPage?, knowledge?})`: проверяет аккаунт `provider: confluence` (и `status: active`), синтаксис space key, numeric `rootPage` и значение `knowledge` (`manual|off`, default эффективно `off`); создаёт/обновляет docs-binding в `tracker_projects` с `direction: 'off'` и `config: {kind: 'confluence_space', space, root_page}` **без изменения схемы БД**. `--knowledge` сохраняется в `config.documents.knowledge` (`manual|off`); без флага существующая policy сохраняется, а новый T-17-совместимый binding остаётся с прежним config и читается как `off`. Повторный bind обновляет ту же строку и увеличивает `revision`; другой проект/трекер-привязка на тот же space отклоняются. `direction: 'off'` исключает binding из outbox/sync/pull. `.ai/integrations.yml` валидирует `documents.knowledge: manual|off`.
- Совместимость `tracker status`/`tracker doctor`: docs-binding виден в `tracker status` с полями `kind: 'confluence_space'`, `space`, `root_page`, `direction: 'off'`; `tracker doctor` для такого binding проверяет `verify()` через DocAdapter и добавляет проверки `connection`/`documents`, не вызывая issue-методы и не роняя команды.
- `docsPush(db, {project?, bindingId?, tracker?, kind='report', taskId, dryRun?, ...})`:
  - T-17 поддерживает только `kind: 'report'`; `knowledge` и `handoff` явно отклоняются (`only kind "report" is supported; T-18 covers knowledge/pull`).
  - Источник — отчёт задачи в `<project.path>/.ai/reports/<taskId>.md` (канонический путь; legacy `Reports/<taskId>.md` также принимается для совместимости). Задача должна существовать в БД и принадлежать проекту binding, файл отчёта — существовать. В `doc_links`: `kind: 'report'`, `target_id = taskId`, `source_path` — фактический относительный путь (`.ai/reports/<TASK>.md` или legacy `Reports/<TASK>.md`).
  - Стабильный title: первый `H1` отчёта (inline-разметка снимается) либо `Report <taskId>`. Labels: `aks`, `aks-report`, `<taskId>`, `aks-<taskId>` (+ `binding.config.labels`), нормализуются и дедуплицируются.
  - Поиск существующей страницы: сначала `doc_links` по `(tracker_project_id, kind, target_id/source_path)`; если ссылки нет — `findPage(space, title, root_page)`. Совпавшая по содержимому страница адоптируется (doc_link без POST), страница с тем же title и другим содержимым даёт конфликт без перезаписи.
  - Первый push создаёт страницу один раз (`POST /rest/api/content`, затем labels) и пишет `doc_links` (`external_id`, `external_version`, `external_url`, `content_hash`, `remote_hash`, `direction: 'push'`, `last_synced_at`) + `tracker_projects.last_sync_at`. Повторный push того же контента делает GET страницы, проверяет конфликт и возвращает `action: 'unchanged'` без POST/PUT и без изменения `doc_links`.
  - Изменённый контент: `PUT` с `version.number = remote.version + 1`, обновление labels без дублей, обновление `doc_links` (`external_version`, `content_hash`, `remote_hash`, `external_url`, `last_synced_at`) и `last_sync_at` binding.
  - **Конфликт версий:** перед update/unchanged читается удалённая страница (`getPage`). Если `remote.version != doc_links.external_version` и `hash(remote storage) != doc_links.content_hash` (страница изменена в Confluence), ничего не перезаписывается: результат `{ok: false, action: 'conflict', conflict: {pageId, localVersion, remoteVersion, url, ...}, ...}` (те же поля также на верхнем уровне), в `tracker_events` пишется `action: 'docs_conflict'` с pageId/localVersion/remoteVersion/url (redaction), выставляется `tracker_projects.last_error`, `doc_links` не меняется. Автоматическое разрешение конфликтов не реализовано (конфликт фиксируется и виден в `docsStatus`).
  - `dryRun: true` (CLI `--dry-run`): не читает секрет, не делает HTTP и не пишет в БД; возвращает `{ok: true, dry_run: true, action: 'create'|'update'|'noop', plan: {binding_id, tracker_id, space, root_page, kind, task_id, source_path, title, labels, content_hash, page_id?, expected_version?, url?}, binding, doc_link, conflicts}`. Удалённое изменение без HTTP не определяется: dry-run показывает план по локальному `doc_links` и уже записанные события `docs_conflict`.
- `docsPull(db, {project?, bindingId?, tracker?, kind='knowledge', limit?, dryRun?, ...})` (T-18):
  - работает только при policy `documents.knowledge: manual` (читается также плоский `knowledge`) и `kind='knowledge'`; `off`/отсутствие policy и `report`/`handoff`/неизвестный `kind` отклоняются до HTTP и записей (`exit != 0` в CLI, 0 HTTP, 0 файлов/doc_links/событий).
  - Получает страницы через `adapter.listPages({space, rootPage, limit})` вне транзакций; `limit` default 50, cap 100; конвертирует `storage` → Markdown (`storageToMarkdown`). Целевые файлы — `<project.path>/.ai/Knowledge/<slug>.md` (slug из title, безопасный, стабильный; коллизии двух страниц или существующий неуправляемый файл не перезаписываются — выбирается суффикс с page id/номером). Путь проверяется на `.ai/Knowledge/`-префикс, отсутствие `..`/symlink-компонентов; запись атомарная (`writeFileAtomic`), ошибка пути/symlink — per-page error без записи наружу.
  - `doc_links` для knowledge: `kind='knowledge'`, `target_id=source_path='.ai/Knowledge/<slug>.md'` (относительный путь), `external_id=<page id>`, `external_version=<version>`, `external_url`, `content_hash=SHA-256(локального Markdown)`, `remote_hash=SHA-256(remote storage)`, `direction='pull'`, `last_synced_at`. Повторный pull ищет запись по `(tracker_project_id, external_id)` и обновляет ту же строку без дублей; события аудита — `tracker_events.action='knowledge_pull'` (`created`/`updated`/`local_modified`), конфликты — `docs_conflict`.
  - Сравнение версии и хэшей: remote unchanged (`version` + `remote_hash`) и local unchanged (`localHash == content_hash`) → `unchanged` no-op (без записи БД/файла); remote изменён, локальный файл не изменён (hash == `content_hash`) → атомарное обновление файла и `doc_link` (`external_version`/хэши/url/`last_synced_at`), `action:'updated'`; локальный файл изменён, remote не изменён → файл **не перезаписывается**, возвращается `status:'local_modified'`, `action:'skipped'`, пишется событие `knowledge_pull`; изменены и локальный файл, и remote → **конфликт**: локальный файл не трогается, `doc_links` не повреждается/не сдвигается, пишется `tracker_events.action='docs_conflict'` с `pageId`, `localPath`, `localHash`, `storedHash`, `localVersion`, `remoteVersion`, `remoteHash`, `url` (redaction), возвращается `{ok:false, action:'conflict', conflicts:[...]}`, CLI `exit 1`, `docsStatus` показывает конфликт.
  - Ошибка сети/списка/страницы не меняет локальные файлы и `doc_links`: ошибка listPages обновляет `tracker_projects.last_error` (redacted) и пробрасывается; per-page ошибка (путь/symlink/IO) попадает в `errors` с redaction и не валит уже обработанные страницы; секрет не попадает в ошибки/JSON/события.
  - `dryRun: true` (`--dry-run`): 0 HTTP, 0 записей в БД/файлы, не резолвит секрет; возвращает `{ok:true, dry_run:true, policy, kind, limit, plan:{... knowledge_dir:'.ai/Knowledge', policy, limit}, doc_links:[...existing], conflicts:[...]}`.
- `docsStatus(db, {project?, bindingId?, tracker?})`: возвращает `bindings` (с `direction/space/root_page/knowledge/documents.knowledge/last_sync_at/last_error`), `doc_links` (`links` — алиас), `conflicts` (события `docs_conflict` с `pageId`, `localVersion`, `remoteVersion`, `url`, `localPath`, `localHash`, `storedHash`), `errors` (bindings с `last_error`) и `counts`; сеть не используется.
- Первый кейс push — отчёт AKS-22: loopback fake Confluence (`127.0.0.1`) в `tracker-confluence.test.mjs` пушит содержимое реального `.ai/reports/AKS-22.md` (в temp-проекте теста он лежит по legacy-пути `Reports/AKS-22.md`; заголовки, таблицы, code blocks → storage XHTML, labels), повторный push не создаёт дубль/update, изменённый контент даёт version 2, внешнее изменение страницы даёт видимый конфликт в результате и `docsStatus`. Отдельный CLI e2e-тест поднимает temp `AKS_HOME`/`HOME`, `aks init` + `aks project init`, fake Confluence на `127.0.0.1` и проходит `aks tracker add` → `aks docs bind` → `aks docs push --dry-run` → `create` → повторный push → `update` (version 2) → удалённое изменение → конфликт (`exit 1`) → `aks docs status`.
- Кейсы pull (T-18) в `tests/aks/tracker-confluence-pull.test.mjs`: конвертер storage → Markdown (fixtures + roundtrip), `listPages` (space/root children/пагинация/limit cap/ошибки/redaction), policy `off`/не-knowledge (0 HTTP), bind `--knowledge manual` + policy в `docs status`, первый pull (файл + `doc_link` версии/хэши + событие), повторный no-op, удалённое изменение (обновление файла/version/hash), локальное изменение (файл сохраняется, `local_modified`), конфликт обоих изменений (файл цел, `docs_conflict`, статус, CLI `exit 1`), dry-run без HTTP/БД/файлов, path safety/коллизии/symlink/неуправляемые файлы, limit/пагинация, изоляция ошибки страницы, сетевая ошибка с redaction; CLI loopback e2e: `docs bind --knowledge manual` → `pull --dry-run` → `pull` → repeat → remote change → local change → conflict → `docs status`.
- Ограничения Confluence docs: sync/push/pull для Confluence Cloud не поддерживаются (только verify/read через `aks tracker read`); pull только ручной (`documents.knowledge: manual`, без auto/timer), только страницы/знания (не вложения/комментарии); разрешение конфликтов pull ручное (автоматического merge/resolve нет); `knowledge`/`handoff` push не реализованы; при удалении страницы в Confluence `docsPush` вернёт 404 (orphaned-обработка не реализована); HTML-макросы `ac:*` не генерируются; реальные вызовы Confluence в тестах не выполнялись (fake fetch/loopback `127.0.0.1`).

## Outbox и синхронизация

Изменения задач ставят операции в `tracker_outbox` **в той же транзакции**, что и событие задачи (`recordEvent`):

- `task start` (событие `created`/`started` в `in_progress`) → ровно одна `create_issue` (если ещё нет link; дедуп `create:<task>`);
- смена статуса (`status:*`, `blocked`, `reopened`, `unblocked`) → `transition` (`transition:<task>:<from>:<to>`);
- `assigned`/`updated` и изменение полей → `update_fields` с hash-подписью, если payload изменился;
- `done` (с `--score --report`) → `transition` + `comment` со score и путём отчёта `task.report_path` (канонически `.ai/reports/<ID>.md`, для legacy-отчёта — `Reports/<ID>.md`);
- `test:*`, `check:*`, `coverage`, `mutation_score`, `verifier:*`, заметки → `comment` с `event_id`;
- без привязки `push`/`both` или при `direction: pull|off` строки не создаются; откат транзакции задачи откатывает и outbox.

Доставка:

```bash
aks tracker sync [--project CODE] [--limit 50] [--offline] [--wait] [--dry-run] \
  [--direction push|pull|both] [--jql "JQL"] [--json]
# служебные флаги таймера: --budget-ms 5000 --quiet
```

- `--direction push` (по умолчанию) — прежнее поведение: только доставка outbox, без `searchIssues` и импорта.
- `--direction pull` — только pull/import по привязкам с `direction: pull|both` (outbox-операции не claim-ятся и не отправляются). При `--import off` (default) — 0 HTTP и никаких изменений.
- `--direction both` — сначала push-фаза, затем pull-фаза. `--offline` и `--dry-run` для pull не делают HTTP и не меняют БД. `--jql` задаёт базовый JQL для pull.
- `claimOps` в `BEGIN IMMEDIATE` помечает пачку `running` и фиксирует транзакцию; HTTP выполняется **вне транзакции** (БД не блокируется на время сети). Операции одной привязки идут последовательно.
- `--limit N` ограничивает число операций за проход; foreground-бюджет по умолчанию 10 с (необработанные `running` возвращаются в `pending`), `--wait` снимает бюджет, `--dry-run` только считает готовые `pending`, `--offline` (или `AKS_OFFLINE=1`) не читает секрет и не делает HTTP.
- Без привязок команда быстро выходит (`skippedNoBinding: 1`).
- **Идемпотентный create:** перед повтором при `attempts > 0` или после возврата залипшего `running` (старше 10 минут) worker ищет issue по JQL `project = "<KEY>" AND labels = "aks-<CODE>-<N>"`:
  - найдено ровно одно → link создаётся без нового POST;
  - не найдено → create выполняется;
  - найдено больше одного → операция переходит в `failed` с текстом `Create conflict: ...` (дубли надо разобрать человеку, автоматически не удалять).
- **Повторы:** `408/425/429/500/502/503/504`, сетевые ошибки/таймауты → `attempts++`, `pending` с `available_at` = now + `Retry-After` (секунды или HTTP-date) либо экспоненциальный backoff `30s * 2^attempts` с jitter 0.8–1.2 и потолком 15 минут. После 8 попыток — `dead`.
- **Без повторов:** `400/401/403/404`, невалидный конфиг/неподдерживаемая операция/нет link у `transition|update_fields|comment` → сразу `failed`/`dead` с понятным `last_error`; повторов нет.
- Успех: `done`, link (`external_id`, `external_key`, `external_url`, `sync_state=linked`), событие в `tracker_events`, `last_sync_at` и очистка `last_error`.
- Комментарий к `done` содержит score (`8/10 ...`) и `Report: <task.report_path>` (канонически `.ai/reports/<ID>.md`, для legacy-отчёта — `Reports/<ID>.md`); маркер `[aks:outbox:<id>]` добавляется адаптером.

## Pull/import: Jira → AKS backlog

Новые внешние issues по JQL становятся AKS-задачами в статусе `planned` (backlog) **без DoR/TDD-ворот**: `startTask` не используется, поэтому задача не стартует и не требует failing-теста/DoR. Импорт не ставит outbox-операции и не вызывает echo `create_issue`; событие задачи — `imported`.

```bash
aks tracker import --binding 1 [--jql 'project = PROJ'] [--limit 50] \
  [--dry-run] [--preserve-number] [--json]
aks tracker import --project AKS [--jql '...'] [--limit N] \
  [--dry-run] [--preserve-number] [--json]
```

- Явный импорт требует `--binding N` или `--project CODE`. Понятные ошибки (exit 1, без HTTP): binding не найден; у binding нет pull-направления (`pull|both`); политика импорта `off`; для `--project` нет привязок/нет pull-привязок/все pull-привязки с `off`.
- `--limit N` (по умолчанию 50) ограничивает `maxResults` страницы Jira и размер пачки за один проход. Пагинации за один вызов нет: при большем числе issues следующая порция придёт на следующем poll (курсор сдвинут на `updated` последнего обработанного issue).

### Политика импорта (`tracker_projects.config`)

Политика читается из `config.import` или `config.sync.import` (поддерживаются обе формы; при наличии обеих приоритет у `config.import`). Если не задана — **`off`**. Задать можно `aks tracker bind ... --import off|backlog|active` или через JSON config привязки.

- `off` — ничего не импортировать, `searchIssues` не вызывается (0 HTTP), курсор не меняется. Поведение существующих привязок по умолчанию.
- `backlog` — импортировать все новые issues из выборки как AKS-задачи `planned` (внешний статус не копируется в AKS-статус; AKS использует собственные статусы).
- `active` — импортировать только issues, которые по маппингу `status.pull`/`status.pullById` (если задан) или по дефолтному маппингу имени/категории Jira соответствуют `in_progress`: `status.pullById[status.id]` → `status.pull[id]` → `status.pull[name]` → дефолтные имена (`In Progress` → `in_progress`, `Blocked` → `blocked`, ...) → `statusCategory` (`new`/`To Do` → `planned`, `indeterminate`/`In Progress` → `in_progress`, `done`/`Done` → `done`). Импортируются только те, у кого итоговый pull-статус ровно `in_progress`; в AKS они всё равно создаются как `planned` (backlog без ворот старта). Например, `status.pull: { "Review": "in_progress" }` или `status.pullById: { "3": "in_progress" }` включат соответствующий статус в импорт по `active`.

### JQL, курсор и дедупликация

- Базовый JQL по умолчанию: `project = "<external_project_key>"`; явный `--jql` заменяет базу. Значения экранируются.
- В `tracker_projects.cursor` хранится `updated` самого свежего успешно обработанного issue (ISO-строка Jira). Если курсор задан, к JQL добавляется `AND updated >= "<cursor − 2 минуты>"` (окно перекрытия 2 минуты, формат JQL `YYYY-MM-DD HH:mm` по wall-clock времени строки Jira) и `ORDER BY updated ASC`; существующий `ORDER BY` в базовом JQL заменяется. Без курсора запрос идёт без условия `updated`.
- Курсор сдвигается монотонно (не назад) только после успешной обработки всей пачки. Сеть (`searchIssues`) выполняется **вне** DB-транзакции: сначала поиск, затем одна транзакция на применение задач/ссылок/событий/курсора. Ошибка поиска/обработки не двигает курсор; текст ошибки проходит redaction (секрет не попадает в вывод/`last_error`). Пропущенные из-за policy/уже связанные issues не импортируются, но курсор по ним продвигается, чтобы не застревать на одной выборке.
- Дедупликация — по `external_id` через `task_tracker_links (tracker_project_id, external_id)`: повторный poll и перекрытие окна 2 минут возвращают то же issue, но задача/link уже существуют → дубль не создаётся (событие `tracker_events.action = 'import'` пишется только при реальном создании).
- Задача создаётся через `importTask`: прямой `INSERT` в `planned`, `tdd_required=0`, `dor='{}'`, номер из `project_sequences` (`allocateTaskNumber`), событие `task_events.action='imported'`, link с `external_id`, `external_key`, `external_url`, `remote_version` (= `updated`), `sync_state='linked'`, `sync_snapshot` (summary/description/status/labels/updated). Summary Jira → описание задачи (обрезается до 100 символов — лимит AKS); labels сохраняются в `sync_snapshot`, в теги AKS автоматически не маппятся. `priority`/`assignee`/`resolution` в `sync_snapshot` не входят (только нормализуются в объекте issue). `imported` никогда не ставит outbox-операции.

### `--preserve-number`

- Номер берётся из внешнего ключа: `PROJ-123` → `${project.code}-123` (например `AKS-123`). Разрешён только если задача с таким ID свободна. Без флага номер всегда выдаётся из `project_sequences`.
- При любом конфликте (задача уже существует, два issue в пачке претендуют на один номер, ключ без числового суффикса) весь импорт падает с ошибкой и списком конфликтов (`conflicts` в JSON/ядре) и **полным откатом**: не создаются частичные задачи, links, события и не сдвигается курсор. Транзакция общая на всю пачку/выбранные привязки.
- При успехе sequence обновляется монотонно: `next_number >= N+1`, существующее значение не уменьшается (`MAX(old, new)`), `last_issued` не уменьшается.

### `--dry-run`

`aks tracker import ... --dry-run` (и `importFromTracker(..., { dryRun: true })`) выполняет поиск и строит план, но **не пишет в БД** ни задачи, ни links, ни события, ни `project_sequences`, ни `cursor`, ни `last_error`. В результате есть `planned` (сколько было бы импортировано), `tasks` (план: `action: import|conflict`, `task_id`, `external_key`), `skipped_items` и `conflicts`. При конфликтах `--preserve-number` dry-run не падает, а показывает их списком.

## Конфликты синхронизации и защита ворот AKS (T-13)

Для каждой уже связанной задачи pull сравнивает три состояния (base / local / remote) минимум по `description` (в Jira это `summary`) и `status`:

- `task_tracker_links.sync_snapshot` хранит `remote_version` и `base.local` / `base.remote` (`description`, `status`) — значения последней успешной синхронизации с обеих сторон. Старые ссылки без snapshot безопасно мигрируют: T-12-снимок (`summary`/`status`/`updated`) даёт базовые значения, пустой snapshot получает baseline из текущего состояния без перезаписи локальной задачи (защита ворот при remote close при этом всё равно работает).
- При получении обновлённого связанного issue (JQL poll) `localChanged = local != base.local`, `remoteChanged = remote != base.remote`. Если изменилось только удалённое (`local == base`) — значение применяется к задаче: `description` напрямую, `status` по маппингу `status.pullById`/`status.pull` (ID/имя) / дефолтному маппингу / категории. Изменения применяются с `origin = 'remote'` (`task_events.origin`) и **не ставят outbox-операции** (echo suppression).
- Если локально и удалённо одно поле изменилось на разные значения — создаётся открытый конфликт в `tracker_conflicts` (`link_id`, `field`, `type`, `base_value`, `local_value`, `remote_value`, `status = open`), `task_tracker_links.sync_state = 'conflict'`, локальная задача **не перезаписывается** (никакого молчаливого last-write-wins). Повторный poll того же/обновлённого issue переиспользует открытый конфликт по `(link_id, field)` и не плодит дубли. Открытый конфликт по полю блокирует применение только этого поля; остальные поля без конфликта могут примениться.
- `sync_state` возвращается в `linked`, когда открытых конфликтов по ссылке не осталось.

### Ворота AKS и `allow_remote_close`

- Gated-задача — есть ворота качества: `tdd_required = 1`, тег/kind `code`, либо заполненные обязательные DoR-поля. Не-gated — legacy/импортированные `planned`-задачи без ворот (`tdd_required = 0`, пустые теги/DoR).
- Удалённый закрывающий статус (`Done`/финальный по маппингу) **не закрывает** gated-задачу: создаётся открытый конфликт `type = 'remote_closed'`, `field = 'status'`, `remote_value = 'Done'`, `local_value = <текущий статус>`, задача остаётся в работе. `aks task done`, DoR/TDD/DoD-ворота не обходятся.
- `allow_remote_close` в `tracker_projects.config` (плоский `{ "allow_remote_close": true }` или `{ "sync": { "allow_remote_close": true } }`) разрешает автоматическое закрытие **только для не-gated задач**; для gated он игнорируется и создаётся `remote_closed`. Без флага закрывающий статус также даёт `remote_closed`. Незакрывающие статусы (`in_progress`, `blocked`, `planned`, ...) применяются безопасно без эха.

### Echo suppression и успешный push

- Любое событие с `origin = 'remote'` (pull или `resolve --remote`) не создаёт outbox-операций.
- Успешный push `create_issue` / `update_fields` / `transition` обновляет `sync_snapshot` (base local/remote для затронутых полей) и `remote_version` (версия из ответа адаптера либо ISO-метка времени синхронизации). Следующий pull того же значения не создаёт ложный конфликт и не порождает echo-цикл `outbox ↔ pull`.

### CLI разрешения конфликтов

```bash
aks tracker conflicts [--project CODE] [--all] [--json]
aks tracker resolve <id> --local|--remote|--merge [--note "..."] [--json]
```

- `tracker conflicts` показывает открытые конфликты (с `--all` — и resolved) с полями `id`, `task_id`, `link_id`, `field`, `type`, `base_value`, `local_value`, `remote_value`, `status`, `resolution`, `resolved_by`, `resolved_at`, `note`, `created_at`. Значения проходят redaction секрета привязки и общих шаблонов; заметки/ошибки тоже не раскрывают токен.
- `tracker resolve <id> --local` — оставляет локальное значение, помечает конфликт `resolved` (`resolution = local`), обновляет `base.remote` текущим удалённым значением (повторный poll не создаёт конфликт заново) и ставит в outbox push локального значения: `update_fields` для `description`, `transition` для `status`.
- `tracker resolve <id> --remote` — применяет удалённое значение (`description` или маппинг статуса) без outbox-эха, обновляет base snapshot. Для gated `remote_closed` отказывает с инструкцией закрыть задачу через `aks task done` после прохождения ворот (или использовать `--local`); для не-gated явное `--remote` закрывает задачу.
- `tracker resolve <id> --merge` — детерминированно объединяет `description`, сохраняя оба изменения (при конфликте одной строки — `local | remote`), ставит merged-значение в задачу и outbox `update_fields`; для `status`/несливаемого поля возвращает понятную ошибку.
- Resolve пишет `resolution`, `resolved_by`, `resolved_at`, `note` (если передан `--note`), событие `resolve` в `tracker_events` и возвращает `link.sync_state = linked` при отсутствии других открытых конфликтов; дубли конфликтов не создаются.

**Текущие границы синхронизации:** синхронизируются минимум `description` и `status` + защита ворот; ID-маппинг статусов (`status.pullById`), assignee-политики (`none|map|owner`, только push), отложенный `priority` и чтение комментариев Jira/GitHub в память AKS (`sync.comments: pull`) реализованы. Полный pull labels/assignee в модель задачи, вложения, GitHub Wiki, синхронизация задач с Confluence-страницами и зеркалирование комментариев в `task_comments` не поддерживаются. Исторический дизайн — `.ai/reports/AKS-22.md` §5.4–5.5; BB Integrations UI/RPC реализован в отдельном репозитории `bb-plugin-aks` (вендорит ядро `1598dc4`; по его README runtime поддерживает только Jira tracker sync).

## Наблюдаемость

```bash
aks tracker status [--project CODE] [--task ID] [--json]
aks tracker log [--limit 20] [--json]
aks tracker retry <outbox-id> [--json]
aks task show <ID> [--json]
```

- `tracker status` (без флагов — все привязки): bindings (`tracker_id`, `provider`, `external_project_key`, `direction`, `last_sync_at`, `last_error`), ссылки, счётчики outbox по всем статусам (`pending`, `running`, `done`, `failed`, `dead`). `--task ID` показывает ссылки задачи и связанные операции outbox; `--project CODE` фильтрует по проекту. Секреты и payload не выводятся.
- `tracker log [--limit N]` — последние `tracker_events` (новые первыми), `details` редактируются и обрезаются.
- `tracker retry <outbox-id>` — только для `failed`/`dead`: переводит в `pending`, сбрасывает `attempts` в 0 и `last_error`, ставит `available_at` на сейчас и пишет событие `retry`. Для `pending`/`running`/`done` — ошибка (не трогайте запланированный backoff).
- `aks task show ID` печатает строку `Tracker: <KEY> <URL> (<state>)`; в JSON задачи добавлено `tracker_links` с `external_key`, `external_url`/`url`, `sync_state`, `last_synced_at`, `last_error`; прежние поля не меняются.

### `tracker doctor`

```bash
aks tracker doctor [--project CODE] [--json]
```

Проверки (для каждой привязки, при `--project` — только его):

1. `binding` — наличие привязки; иначе ошибка и exit 1.
2. `account` — аккаунт существует и активен.
3. `connection` — секрет найден (`resolveSecret`) и `verify()` (`/rest/api/2/myself`) успешен; ошибки 401/403/404/сеть показываются с редактированием секрета.
4. `project` — `resolveProject(external)` (`GET /rest/api/2/project/<KEY>`), подтверждает доступность проекта.
5. `statuses` — если адаптер отдаёт `getProjectStatuses`: статусы и их id по типам задач (`GET .../project/<KEY>/statuses`).
6. `transitions` — если адаптер отдаёт `getTransitions`: переходы для первой связанной задачи (`GET .../issue/<KEY>/transitions`); без link — `skip`.

Выход `0` только если нет ошибок; `1` при любой проблеме. `tracker test` проверяет только подключение к Jira, `doctor` — проект/статусы/переходы.

## Таймер

В `aks timers`/`aks init` зарегистрировано задание `aks-tracker-sync` каждые 15 минут:

```ini
ExecStart=node /path/bin/aks tracker sync --limit 20 --budget-ms 5000 --quiet
```

```bash
aks timers status
aks timers install          # или aks init; systemd user units, при недоступности — cron fallback
aks timers remove
```

Таймер забирает `pending`-операции, дозревшие по `available_at`, и не требует ручного `sync`. При `AKS_OFFLINE=1` синхронизация не выходит в сеть. Проверить последние запуски можно через `aks tracker log`/`aks tracker status` и `aks tracker sync --dry-run`.

## Troubleshooting

| Симптом | Что проверить | Действие |
|---|---|---|
| `429` / `503` / rate limit | `tracker status --json`: операция `pending`, `available_at` в будущем, `last_error` содержит статус | Это штатный backoff/`Retry-After`; дождитесь `available_at` или запустите `tracker sync` позже. Не вызывайте `retry` для `pending` — он откажет. |
| `401 authentication failed` | имя `secret_ref` и переменной/файла `secrets.env`; истёк/неверный PAT | Операция `failed` (1 попытка, повторов нет). Исправьте секрет, затем `aks tracker retry <id>` и `aks tracker sync`; проверьте `aks tracker test <id>`. Токен не передавайте аргументом. |
| `403 access denied` | права пользователя/токена на проект или issue | Выдайте права в Jira; операция `failed`. После исправления `tracker retry <id>` + `sync`. |
| `400 bad request` | `project key`, `issue type`, `summary`/`labels`; `tracker doctor --project CODE` | Исправьте привязку/конфиг; операция `failed` без повторов. `retry` после исправления причины. |
| `404 not found` | ключ внешнего проекта/issue или `baseUrl`; `doctor` показывает `project` | Исправьте `--external`/URL; `retry` после исправления. |
| `dead` после 8 попыток | `tracker status --json`/`tracker log`: серия 429/5xx/сетевых ошибок или таймаутов | Сначала устраните причину (сеть/лимиты/секрет), затем `aks tracker retry <id>` (сбросит `attempts` и `last_error`) и `sync`. |
| `failed: Create conflict: N issues found for label ...` | В Jira несколько issue с одной меткой `aks-<CODE>-<N>` | Автоматически дубли не удаляются. Найдите корректный issue вручную, уберите лишние/лишнюю метку в Jira; затем `retry`/`sync`. Отдельной команды ручного связывания `aks tracker link` в CLI нет; связь создаётся синхронизацией/импортом. |
| `failed: No tracker link ...` | Операция `transition/update_fields/comment` попала в outbox раньше `create_issue` или link потерян | Проверьте `tracker status --task ID`; дождитесь/докрутите `create_issue` (`sync`) и повторите операцию через `retry` (если она `failed`/`dead`). |
| `last_error: Scheduled retry ...` / `stale ...` | `running` завис >10 минут (crash/обрыв) | Следующий `sync` вернёт операцию в `pending`; для create сначала выполнится поиск по метке — дубль не создастся. |
| Нет HTTP, задача создана | `AKS_OFFLINE=1` или `sync --offline`; `tracker status --project CODE`: `pending` | Это офлайн-режим: задачи работают локально, `sync` позже создаст issue один раз. |
| `Secret ... is not set` | переменная не задана в окружении процесса (таймер видит не те env?) и нет в `secrets.env` | Задайте переменную в окружении хоста/таймера или в `~/.config/aks/secrets.env` (0600). |
| Ключ `AKS-N` путается с Jira `AKS-N` | предупреждение `bind` | Коды и ключи — разные пространства; смотрите `tracker status` и `Tracker:`-строку в задаче. |

## Ограничения

- Jira Server/DC REST API v2, GitHub Issues REST API 2022-11-28 (PAT/Bearer и GitHub App) и Confluence Server/DC REST API v1 (push отчётов и ручной pull knowledge) реализованы. Jira/Confluence Cloud — только verify/read одного объекта через Atlassian API gateway (`aks tracker test`/`aks tracker read`), без sync/push/pull. Не поддерживаются: Jira Cloud v3/ADF sync, Confluence Cloud docs sync, автоматический/timer pull Confluence, автоматическое разрешение Confluence-конфликтов pull, вложения, GitHub Wiki, docs-адаптеры других провайдеров, Linear и др.
- Pull/import создаёт новые AKS-задачи в `planned` (backlog) с дедупликацией по `external_id` и курсором; для уже связанных задач синхронизируются `description`/`status`, маппинг статусов по ID (`status.pullById`), assignee-политики только на push, priority отложен, комментарии Jira/GitHub читаются в память AKS по `sync.comments: pull`. Не поддерживаются: полное зеркалирование комментариев, вложений и зеркалирование комментариев в `task_comments` (модель `task_comments`/`task_artifacts` доступна отдельно через CLI `aks task comment|artifact` и API `taskComments`/`taskArtifacts`), ручные команды `tracker link/map/unbind/numbering`, автоматическое разрешение Confluence-конфликтов pull. BB Integrations UI/RPC реализован в отдельном репозитории `bb-plugin-aks` (вендорит ядро `1598dc4`); по README плагина BB runtime предоставляет только Jira tracker sync, а GitHub Issues и Confluence sync остаются возможностями standalone CLI.
- За один pull-вызов обрабатывается одна страница `searchIssues` (до `--limit`, по умолчанию 50); при большом объёме нужен повторный poll. Пагинация `startAt` внутри одного вызова не выполняется. Комментарии запрашиваются одной страницей на issue (default `maxResults` Jira); полного обхода больших тредов в pull нет.
- JQL-дата курсора форматируется как `YYYY-MM-DD HH:mm` по wall-clock строки `updated` из Jira (перекрытие 2 минуты компенсирует небольшое расхождение/задержку); при нестандартном формате/таймзоне Jira проверьте `--dry-run`/лог запросов.
- Внешний summary обрезается до 100 символов (лимит описания AKS); labels/status/description сохраняются в `sync_snapshot` (base local/remote), а `priority`/`assignee`/`resolution` только нормализуются в объекте issue адаптера и в `sync_snapshot` импорта/linked не записываются; поля AKS автоматически не перезаписываются (assignee/priority не трогают задачу).
- `.ai/integrations.yml` валидируется, но его маппинг/политика автоматически не применяются к `tracker_projects.config`; runtime использует `tracker_projects.config` (`import`, `sync.import`, `comments`, `sync.comments`, `status.pull`, `status.pullById`, `fields.assignee`, `fields.assignee_map`, `fields.owner`) и дефолтный маппинг.
- MCP (`src/aks/mcp.mjs`) и публичный `createKnowledgeStore` (`src/aks/api.mjs`) не экспортируют tracker/docs-методы и инструменты в текущей итерации; доступны CLI (`aks tracker ...`, `aks docs ...`) и ядро (`src/aks/integrations/*`). BB Integrations UI/RPC находится в `bb-plugin-aks`.
- `tracker doctor` проверяет статусы/переходы в объёме методов адаптера; проверка метаданных полей (assignee/priority/issue types) и прав на запись отдельными вызовами не выполняется.
