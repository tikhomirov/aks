# AKS-22. Анализ и дизайн интеграции AKS с Jira, Confluence и другими трекерами

## 1. Why

AKS внедряется в существующие проекты, где уже есть Jira/Confluence. Нужно уметь начинать нумерацию задач с заданного номера и синхронизировать задачи с внешним трекером, не ломая текущую модель задач и ворота качества.

## 2. What we did and how

Проведён read-only анализ ядра AKS и BB-плагина AKS стратегом в отдельном BB-треде (`thr_82n36fw638`) по роли researcher. Код не менялся, тесты не запускались (изменений нет). Полный разбор ниже.

## 3. Result

Рекомендации стратега готовы: архитектура ядра/BB, схема БД, модель нумерации, семантика синхронизации, адаптеры, фазы MVP и критерии приёмки, риски и открытые вопросы. Следующий шаг — план задач (AKS-23).

Score: 8/10 (Result 4, Tests 2, Project tools 1, Manual check 1). Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. **Цель?** Получить независимый анализ и рекомендации по Jira/Confluence-интеграции. Достигнуто: разбор по репозиторию, схемам, CLI/MCP и BB-плагину.
2. **Чем проверено?** Read-only инспекция кода, `git log/status`, `aks task show AKS-22 --json`, `aks recall` по теме (ничего не найдено), `aks project skills list --all`, `aks skills list`.
3. **Что могло пойти не так?** Стратег мог придумать несуществующие таблицы/команды — все рекомендации привязаны к реальным файлам и строкам (`schema.sql`, `tasks.mjs`, `project.mjs`, `mcp.mjs`). Открытые вопросы (Jira Cloud/DC, авторизация, источник истины) требуют решения человека.

---

# Приложение: полный анализ стратега

# AKS-22. Интеграция AKS с Jira, Confluence и другими трекерами

## Резюме

- **Jira и Confluence подключаются как адаптеры ядра AKS**, а не как логика BB-плагина. BB даёт UI и тонкие инструменты `aks_*` поверх ядра.
- **Нумерацию задач нужно вынести в `project_sequences`** и начинать с заданного номера. Уже выданные `ABC-N` никогда не перенумеровываются.
- **AKS остаётся владельцем жизненного цикла и ворот DoR/TDD/DoD.** Jira может менять статус, но не может закрыть gated-задачу AKS в обход проверок.
- **Связь AKS-задачи с внешним issue — отдельная таблица `task_tracker_links`**, а не совпадение ключей. Код AKS (`ABC`, ровно 3 буквы) и ключ Jira (`PROJ-123`) живут в разных пространствах имён.
- **MVP: нумерация + односторонний push в Jira** через durable outbox. Обратная синхронизация, Confluence и UI BB-плагина — следующие фазы.

Анализ сделан по текущему рабочему дереву `/home/alex/Projects/aks` (в нём есть незакоммиченные изменения AKS-18..21; я их не трогал), по `src/aks/*`, `docs/` и по BB-плагину `/home/alex/Projects/bb-plugin-aks` (только чтение).

---

## 1. Что уже есть в AKS

| Механизм | Где | Что важно для интеграции |
|---|---|---|
| Задачи `ABC-N` | `src/aks/schema.sql:49-74` | `id` = `${code}-${number}`, `UNIQUE(project_id, number)` |
| Код проекта | `src/aks/project.mjs:43-49`, `:834-835` | ровно 3 заглавные буквы, глобально уникален, **неизменяем** |
| Нумерация | `src/aks/tasks.mjs:649-652` | `MAX(number)+1` внутри транзакции `runTaskOperation` |
| Идемпотентность | `schema.sql:30-35`, `:133-138`; `tasks.mjs:546-572` | Паттерн `request_hash` + сохранённый результат |
| Аудит задач | `schema.sql:140-152`; `recordEvent` в `tasks.mjs:222-225` | Все изменения задач пишут событие |
| BB-привязки | `schema.sql:10-15`, `:17-28`; `project.mjs:304-482` | `integration_projects` — это «BB server/project → AKS project», **не трекер** |
| Публичный API | `src/aks/api.mjs` | `createKnowledgeStore`, `API_VERSION = 1` |
| CLI / MCP | `src/aks/cli.mjs`, `src/aks/mcp.mjs` | CLI-диспетчер и реестр MCP-инструментов |
| Планировщик и jobs | `schema.sql:480-488`; `src/aks/timers.mjs:10-17` | systemd/cron таймеры и таблица `jobs` уже есть |
| BB-плагин | `/home/alex/Projects/bb-plugin-aks` | Вендорит ядро (`vendor/aks-core.json`, `scripts/vendor-core.mjs`), RPC-контракт `contract.ts`, **таймаут knowledge-запроса 30 с** (`lib/runtime.ts:9`) |

Чего нет: последовательности номеров, модели внешних issue/страниц, HTTP-адаптеров, retry/outbox, маппинга статусов, полей `priority`/комментариев/вложений у задач.

---

## 2. Стратегическая рамка

- **Vision:** AKS остаётся системой учёта работы и качества агентов, а Jira/Confluence становятся поверхностью сотрудничества для людей и команд.
- **Ценность:** агент продолжает работать в AKS, не переключаясь в Jira; люди видят задачи там, где привыкли; отчёты и знания не теряются.
- **Отличие:** локальная память и строгие ворота качества AKS не делегируются Jira. Внешний трекер не может «продавить» закрытие задачи.
- **Guardrails:**
  1. без настроенного адаптера AKS работает ровно как сейчас;
  2. внешний статус не обходит DoR/TDD/DoD;
  3. секреты не попадают в модель, логи, отчёты и MCP-аргументы;
  4. ядро работает без BB и без сети (offline-first);
  5. логика живёт в ядре, UI только отображает результат.

---

## 3. Архитектура

### 3.1 Разделение слоёв

| Слой | Ядро AKS (`/home/alex/Projects/aks`) | BB-плагин (`bb-plugin-aks`) |
|---|---|---|
| Конфиг | `.ai/integrations.yml`, `config.json` (аккаунты), secret refs | UI настроек, который пишет через RPC ядра |
| Секреты | env или `~/.config/aks/secrets.env` (0600) | write-only поле; токен не проходит через модель |
| Логика | адаптеры, маппинг, outbox, retry, конфликты | **никакой**; вызовы методов ядра |
| CLI | `aks tracker ...`, `aks docs ...`, `aks project numbering ...` | `bb aks tracker ...` — тонкая обёртка, если нужна |
| MCP | `tracker_status`, `tracker_sync`, `tracker_link` | нативные `aks_tracker_*` поверх RPC |
| Skill | внутренний `tracker-protocol` | `aks-memory` ссылается на него |
| UI | текст/JSON | вкладка Integrations, бейджи задач, diff конфликтов |
| Планировщик | `aks tracker sync` + timer | дополнительно on-demand кнопка, без своей логики |

### 3.2 Модули ядра

```
src/aks/integrations/
  registry.mjs      # provider -> adapter
  adapter.mjs       # контракты TrackerAdapter/DocAdapter, capabilities
  http.mjs          # fetch: timeout, 429/Retry-After, backoff, redaction
  outbox.mjs        # enqueue/flush/retry/dead-letter
  sync.mjs          # push/pull, порядок, echo suppression
  mapping.mjs       # поля, статусы, переходы, resolutions
  providers/
    jira.mjs
    confluence.mjs
    github.mjs      # позже
    linear.mjs      # позже
```

Интерфейс адаптера:

```js
// src/aks/integrations/adapter.mjs
export const CAPABILITIES = ['issues', 'comments', 'attachments', 'statuses',
  'labels', 'assignee', 'priority', 'documents'];

export class TrackerAdapter {
  constructor({ account, projectConfig, http }) {}
  get capabilities() { return []; }

  async verify() {}                       // -> { ok, account, projects[] }
  async resolveProject(external) {}       // -> { id, key, name }

  async createIssue({ task, fields, marker }) {}   // -> { externalId, key, url, version }
  async updateIssue({ link, task, fields }) {}
  async transitionIssue({ link, task, from, to }) {}
  async addComment({ link, body, marker }) {}      // -> { externalId }
  async attachFile({ link, file, name }) {}
  async getIssue({ externalId }) {}

  async searchIssues({ project, updatedSince, cursor, limit }) {}
  // -> { issues, nextCursor }
}

export class DocAdapter {
  async verify() {}
  async findPage({ space, title, parentId }) {}
  async createPage({ space, parentId, title, body, labels }) {}
  async updatePage({ pageId, title, body, version }) {}
  async getPage({ pageId }) {}
}
```

`capabilities` нужен, потому что Jira умеет issues, комментарии и вложения, Confluence — только документы, а Trello не имеет полноценных статусов.

### 3.3 Схема БД

Новые таблицы добавляются в `src/aks/schema.sql` с `IF NOT EXISTS` — `db.mjs` выполняет schema при каждом открытии на запись, поэтому существующие базы получат их без отдельной миграции. `migrate()` в `db.mjs` нужен только для новых колонок; здесь их можно избежать.

```sql
-- Нумерация задач проекта (см. раздел 4)
CREATE TABLE IF NOT EXISTS project_sequences (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  next_number INTEGER NOT NULL CHECK (next_number >= 1),
  last_issued INTEGER,
  external_high_water INTEGER,
  updated_at INTEGER NOT NULL
);

-- Настроенное внешнее подключение (Jira site, Confluence site, GitHub repo...)
CREATE TABLE IF NOT EXISTS tracker_accounts (
  id TEXT PRIMARY KEY,                 -- 'company-jira'
  provider TEXT NOT NULL,              -- jira | confluence | github | linear | ...
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  auth_kind TEXT NOT NULL,             -- basic | bearer | pat | oauth
  secret_ref TEXT,                    -- имя env/secret, НЕ токен
  config TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- AKS project <-> внешний project/space/repo
CREATE TABLE IF NOT EXISTS tracker_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_id TEXT NOT NULL REFERENCES tracker_accounts(id) ON DELETE CASCADE,
  external_project_id TEXT NOT NULL,
  external_project_key TEXT,          -- PROJ, DOCS, owner/repo
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  direction TEXT NOT NULL DEFAULT 'push'
    CHECK (direction IN ('push','pull','both','off')),
  config TEXT NOT NULL DEFAULT '{}',   -- статусы, типы, поля, политика импорта
  cursor TEXT,                        -- JQL updated / page token
  last_sync_at INTEGER,
  last_error TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tracker_id, external_project_id)
);

-- AKS task <-> внешний issue
CREATE TABLE IF NOT EXISTS task_tracker_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  tracker_project_id INTEGER NOT NULL REFERENCES tracker_projects(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,           -- стабильный id Jira, не ключ
  external_key TEXT NOT NULL,          -- PROJ-123
  external_url TEXT,
  remote_version TEXT,                -- updated/version для оптимистичной проверки
  sync_snapshot TEXT NOT NULL DEFAULT '{}', -- базовые значения последней синхронизации
  sync_state TEXT NOT NULL DEFAULT 'linked'
    CHECK (sync_state IN ('pending','linked','diverged','conflict','orphaned','disabled')),
  last_synced_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (task_id, tracker_project_id),
  UNIQUE (tracker_project_id, external_id)
);

-- Durable outbox: локальное изменение, которое должно уйти во внешнюю систему
CREATE TABLE IF NOT EXISTS tracker_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_project_id INTEGER NOT NULL REFERENCES tracker_projects(id) ON DELETE CASCADE,
  task_id TEXT,
  link_id INTEGER,
  operation TEXT NOT NULL,            -- create_issue | update_fields | transition | comment | attach | page
  dedupe_key TEXT NOT NULL,            -- create:<task> | transition:<task>:<from>:<to> | ...
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','running','done','failed','dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  locked_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (tracker_project_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS tracker_outbox_ready_idx
  ON tracker_outbox(status, available_at, id);

-- Конфликты, которые требует решить человек
CREATE TABLE IF NOT EXISTS tracker_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL REFERENCES task_tracker_links(id) ON DELETE CASCADE,
  field TEXT NOT NULL,
  base_value TEXT,
  local_value TEXT,
  remote_value TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution TEXT,                   -- local | remote | merged | ignored
  resolved_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

-- Документы Confluence/Notion и т.п.
CREATE TABLE IF NOT EXISTS doc_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_project_id INTEGER NOT NULL REFERENCES tracker_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                -- report | knowledge | handoff | task
  target_id TEXT,                    -- task ID, memory ID или путь
  source_path TEXT,                  -- Reports/AKS-22.md
  external_id TEXT NOT NULL,          -- page id
  external_version INTEGER,
  external_url TEXT,
  content_hash TEXT,
  remote_hash TEXT,
  direction TEXT NOT NULL DEFAULT 'push',
  last_synced_at INTEGER,
  UNIQUE (tracker_project_id, external_id)
);

-- Аудит синхронизации (аналог integration_events, но для трекеров)
CREATE TABLE IF NOT EXISTS tracker_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tracker_project_id INTEGER,
  task_id TEXT,
  action TEXT NOT NULL,
  details TEXT,
  actor TEXT,
  created_at INTEGER NOT NULL
);
```

Для истории запусков синхронизации не нужна новая таблица: переиспользуйте `jobs` (`schema.sql:480-488`, `recordJob`/`latestJobs` в `db.mjs:251-266`) с `kind = 'tracker-sync'`.

**Не переиспользуйте `integration_projects`** для Jira: это BB-привязка, и `aks project status` покажет Jira как BB-binding, что запутает диагностику. Пусть остаётся как есть, а трекерные связи живут в `tracker_*`.

### 3.4 Конфиг и секреты

Рекомендую три уровня:

1. **Глобальные подключения** — `~/.config/aks/config.json` (расширить `DEFAULT_CONFIG`, `db.mjs:9-22`): провайдер, `baseUrl`, вид авторизации, email, имя env/secret. **Без токенов.**
2. **Проектный маппинг** — `.ai/integrations.yml` в репозитории (новый файл, по аналогии с `.ai/quality.yml`): какой внешний проект, направление, статусы, типы, поля, импорт, документы. Это контракт проекта, его можно ревьюить и версионировать; он же нужен вне BB.
3. **Секреты** — env (`JIRA_API_TOKEN`, `JIRA_EMAIL`, `JIRA_PAT`, `CONFLUENCE_API_TOKEN`) или `~/.config/aks/secrets.env` с правами 0600. BB-плагин пишет секрет на memory host через RPC, поле в UI write-only, обратно токен не возвращается.

Пример `.ai/integrations.yml`:

```yaml
version: 1
trackers:
  - id: jira-main
    provider: jira
    account: company-jira
    project: PROJ
    direction: both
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
      resolutions:
        not_done: "Won't Do"
        cancelled: "Won't Do"
      transitions:           # опционально; иначе поиск по имени целевого статуса
        in_progress: "21"
        done: "31"
    fields:
      assignee: none         # none | map | owner
      priority: none
    sync:
      import: backlog        # off | backlog | active
      comments: pull
      attachments: report
  - id: confluence-docs
    provider: confluence
    account: company-atlassian
    space: DOCS
    root_page_id: "123456789"
    documents:
      report: true
      knowledge: manual
      handoff: false
```

Глобальный `config.json`:

```json
{
  "trackers": {
    "company-jira": {
      "provider": "jira",
      "deployment": "cloud",
      "baseUrl": "https://company.atlassian.net",
      "auth": { "kind": "basic", "email": "agent@company.ru", "tokenEnv": "JIRA_API_TOKEN" }
    },
    "company-atlassian": {
      "provider": "confluence",
      "baseUrl": "https://company.atlassian.net",
      "auth": { "kind": "basic", "email": "agent@company.ru", "tokenEnv": "CONFLUENCE_API_TOKEN" },
      "space": "DOCS"
    }
  }
}
```

Правила: `baseUrl` только `https` (исключение — `http://localhost` для self-hosted тестов); токен никогда не печатается; ошибки проходят через `redact`/`redactDeep` (`util.mjs:109-134`), в который стоит добавить шаблон токенов Atlassian; `aks doctor --json` не показывает секреты.

### 3.5 CLI (`src/aks/cli.mjs`)

Группа `aks tracker` (не `integration`, чтобы не путать с BB-привязками):

```bash
# Подключения
aks tracker add --provider jira --name company-jira --url https://company.atlassian.net \
  --auth basic --email agent@company.ru --secret-env JIRA_API_TOKEN
aks tracker list
aks tracker test company-jira
aks tracker remove company-jira [--yes]

# Привязка проекта и маппинг
aks tracker bind --tracker company-jira --external PROJ --project AKS
aks tracker map --binding 1 --init           # прочитать статусы Jira и создать черновик маппинга
aks tracker doctor --binding 1              # проверить доступ, статусы, переходы, поля

# Синхронизация
aks tracker status [--project AKS] [--task AKS-22] [--json]
aks tracker sync [--project AKS] [--task AKS-22] [--direction push|pull] \
  [--limit 50] [--dry-run] [--offline] [--wait]
aks tracker import --binding 1 --jql "project = PROJ" [--limit 100] [--dry-run] [--preserve-number]
aks tracker link --task AKS-17 --external PROJ-17 [--dry-run]
aks tracker conflicts [--project AKS]
aks tracker resolve <conflict-id> --local|--remote|--merge [--note "..."]
aks tracker log [--limit 50] [--json]
```

Документы:

```bash
aks docs bind --tracker company-atlassian --space DOCS --project AKS [--root-page 123456789]
aks docs push [--kind report|knowledge|handoff] [--task AKS-22] [--dry-run]
aks docs pull [--kind knowledge] [--dry-run]
aks docs status [--json]
```

Нумерация:

```bash
aks project numbering [--project AKS] [--json]
aks project numbering set --project AKS --start 5001
```

### 3.6 MCP (`src/aks/mcp.mjs`)

Добавить в `TOOLS` и `callTool` только безопасные операции:

- `tracker_status` — привязки, последняя синхронизация, pending/failed/conflicts по задаче или проекту;
- `tracker_link` — внешние ключи и URL для задачи;
- `tracker_sync` — ограниченный запуск (`limit`, `direction`, `dryRun`), без секретов в аргументах;
- `docs_push` — отправить отчёт в Confluence (позже).

Администрирование (токены, маппинг, нумерация) через MCP не давать: это делает человек через CLI/UI.

### 3.7 BB-плагин

- **RPC:** расширить `contract.ts` и `lib/runtime.ts` операциями `tracker_status`, `tracker_bind`, `tracker_sync`, `tracker_conflicts`, `tracker_resolve`, `numbering_get`, `numbering_set`, `docs_push`.
- **Host adapter:** `host/aks-adapter.mjs` вызывает новые методы ядра; сам HTTP не делает.
- **Инструменты:** `aks_tracker_status`, `aks_tracker_sync`, `aks_tracker_resolve_conflict` (последний лучше только из UI с подтверждением).
- **UI:** вкладка Integrations рядом с существующими overview/projects/tasks/…:
  - подключения Jira/Confluence и их состояние;
  - карточка привязки: `AKS code ↔ Jira key`, направление, импорт, last sync, pending/failed/conflicts;
  - кнопки Test connection, Sync now, Resolve conflict;
  - бейдж на задаче: `Jira PROJ-123 · linked | pending | conflict`;
  - поле «Следующий номер» с предупреждением, что понизить ниже последней задачи нельзя;
  - write-only поле токена.
- **Ограничение 30 секунд:** `runKnowledge` обрывает запрос через 30 с (`lib/runtime.ts:9`). Поэтому `tracker_sync` в BB должен либо обрабатывать небольшую пачку (например, 5 операций за вызов), либо только ставить задание в очередь и возвращать статус; тяжёлую синхронизацию выполняет timer/worker на memory host. UI опрашивает `tracker_status`.
- **Порядок релизов:** сначала релиз ядра, затем `scripts/vendor-core.mjs` в плагине и проверка digest. Иначе плагин не увидит новые методы.

---

## 4. Модель нумерации и миграция проектов

### 4.1 Проблема текущей модели

`startTask` берёт `MAX(number)+1` (`tasks.mjs:649-652`). Это корректно под конкуренцией (транзакция `BEGIN IMMEDIATE`), но:

- нельзя начать с заданного номера;
- номер может быть переиспользован, если самая большая задача исчезнет/переедет при merge или rebind;
- нет явного места, где хранится «следующий номер» проекта;
- при импорте из Jira нельзя сохранить внешний номер без риска коллизии.

### 4.2 Рекомендуемая модель

Таблица `project_sequences` (см. 3.3). Аллокация в `tasks.mjs`:

```js
export function allocateTaskNumber(db, project) {
  const seq = db.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(project.id);
  const max = Number(db.prepare(
    'SELECT COALESCE(MAX(number), 0) AS n FROM tasks WHERE project_id = ?',
  ).get(project.id).n);

  let number = Math.max(Number(seq?.next_number ?? 1), max + 1);
  while (db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(`${project.code}-${number}`)) number += 1;

  db.prepare(`INSERT INTO project_sequences(project_id, next_number, last_issued, updated_at)
      VALUES(?,?,?,?)
      ON CONFLICT(project_id) DO UPDATE SET
        next_number = excluded.next_number,
        last_issued = excluded.last_issued,
        updated_at = excluded.updated_at`)
    .run(project.id, number + 1, number, now());
  return number;
}
```

Ключевые свойства:

- `Math.max(sequence, max+1)` гарантирует, что номер никогда не столкнётся с существующим, даже еслиsequence вручную поставили ниже.
- `set --start N` отказывает, если `N <= max`, и предлагает `N >= max+1`. Понижение не перенумеровывает задачи.
- `operationId`-реплей безопасен: `runTaskOperation` возвращает сохранённый результат **до** вызова `fn()` (`tasks.mjs:549-554`), поэтому номер не расходуется дважды.
- `offset` отдельно не хранится: это `start - 1`, вычисляемое значение. Хранить `offset` опасно, потому что после импорта он перестаёт быть верным.

### 4.3 CLI и миграция

```
aks project numbering                       # next_number, last_issued, max(number)
aks project numbering set --project AKS --start 5001
```

Порядок миграции существующего проекта:

1. Обновить AKS: `project_sequences` создаётся автоматически при следующем открытии БД.
2. При первой аллокации, если строки нет, используется `MAX(number)+1` и строка создаётся. Отдельная миграция данных не нужна.
3. Установить стартовый номер: `aks project numbering set --project AKS --start 5001`.
4. Привязать трекер и сделать `aks tracker import --dry-run`, чтобы увидеть конфликты.
5. Связать существующие AKS-задачи: `aks tracker link --task AKS-17 --external PROJ-17` (или bulk по метке/заголовку, dry-run обязателен).
6. Включить push и прогнать `aks tracker sync --direction push --limit 50`.
7. Включить `direction: both` и timer только после проверки.
8. Откат: `aks tracker unbind` и отключение timer; AKS продолжает работать, links остаются.

### 4.4 Конфликт с `ABC-N`

- **Никогда не перенумеровывать существующие задачи.** `tasks.id` — первичный ключ; на него ссылаются `task_events`, `task_tests`, `task_checks`, `task_verifications`, отчёты `Reports/ABC-N.md`, памяти и внешние ссылки. Перенумерация сломает всё.
- Импорт из Jira по умолчанию выдаёт **новый** AKS-номер, а внешний ключ хранит `task_tracker_links.external_key`.
- `--preserve-number` разрешён только если номер свободен; иначе импорт падает целиком (транзакция) со списком конфликтов, без частичного результата.
- Если код AKS совпадает с ключом Jira (`AKS` и Jira-проект `AKS`), это разные пространства имён: `AKS-5` в AKS и `AKS-5` в Jira могут быть разными задачами. `aks tracker bind` должен предупреждать, а UI показывать `AKS-5 (AKS)` и `AKS-5 (Jira)`.
- Код AKS остаётся ровно 3 буквы. Не пытайтесь подогнать его под Jira key: Jira key может быть длиннее и содержать цифры/подчёркивания. Маппинг решает это через `tracker_projects`.
- `rebindIntegrationProject` (`project.mjs:393-482`) и `mergeProjects` (`:1062-1130`) должны объединять последовательности: `next = max(target.next, source.next, max(target numbers)+1)` в той же транзакции. Иначе после merge номера могут пересечься.

---

## 5. Семантика синхронизации

### 5.1 Операции

| Событие AKS | Операция outbox | В Jira | Когда |
|---|---|---|---|
| `created` / `started` | `create_issue` (если нет link) | `POST /issue` | сразу при старте задачи |
| `status:*` | `transition` | `POST /issue/{key}/transitions` | после маппинга |
| `assigned` | `update_fields` | `PUT /issue/{key}` | если включено |
| `dor:*` | `update_fields` | `PUT /issue/{key}` | опционально |
| `test:*`, `check:*`, `coverage`, `mutation_score`, `verifier:*` | `comment` | `POST /comment` | сводка, а не каждое событие |
| `blocked`, `test_repair` | `transition` + `comment` | статус + причина | |
| `reopened`, `unblocked` | `transition` | назад в In Progress | |
| `done` | `transition` + `comment` | Done + score/report | |
| создан отчёт | `attach` / `page` | вложение или страница Confluence | |

Все изменения задач уже проходят через `recordEvent` (`tasks.mjs:222-225`), поэтому enqueue логично встроить туда: внутри той же транзакции, что и изменение задачи. Это даёт атомарность «задача изменена ⇔ задание в outbox записано». Альтернатива — читать `task_events` курсором, но тогда появляется задержка и нужно хранить курсор. Рекомендую первый вариант: `recordEvent` вызывает `enqueueTrackerEvent(db, task.id, action, ...)`, который проверяет активные `tracker_projects` для `task.project_id`. Чтобы не было цикла импортов, `integrations/outbox.mjs` не должен импортировать `tasks.mjs`.

### 5.2 Outbox и идемпотентность

- **Локально:** `UNIQUE(tracker_project_id, dedupe_key)` схлопывает повторы. Примеры ключей: `create:<task>`, `transition:<task>:<from>:<to>`, `comment:<task>:<event_id>`, `attach:<task>:<sha1 файла>`.
- **Claim:** в `BEGIN IMMEDIATE` пометить пачку `running`, зафиксировать, затем делать HTTP **вне транзакции** (не держать блокировку БД на время сети).
- **Успех:** транзакция — `done`, обновить link, записать `tracker_events`.
- **Ошибка:** `attempts++`, `available_at = now + min(3600, 5 * 2^attempts) + jitter`; после 8 попыток `failed`, видимая в `aks tracker status`, ручной `aks tracker retry <id>`.
- **Crash recovery:** `running` старше N минут возвращать в `pending`.
- **Создание issue в Jira не имеет Idempotency-Key.** Поэтому:
  1. перед созданием ставить уникальную метку `aks-<CODE>-<N>` и маркер в описании;
  2. при неизвестном исходе (таймаут, crash) **сначала искать** issue по `project = PROJ AND labels = "aks-CODE-N"`;
  3. если найдено ровно одно — связать, не создавать;
  4. если несколько — конфликт;
  5. только если не найдено — повторять создание.
- **Обновления:** hash полей в `dedupe_key`; если payload не изменился, операция не ставится.
- **Комментарии:** хранить внешний `commentId` после создания; маркер `<!-- aks:event:<id> -->` (или текстовый `[aks:event-id]`) для поиска дублей.
- **Confluence:** версия страницы — естественная optimistic lock; `updatePage` передаёт `version + 1`, конфликт версии ловится.

### 5.3 Повторные попытки, rate limit, offline

- Повторять только `408`, `425`, `429`, `500`, `502`, `503`, `504` и сетевые ошибки. `400/401/403/404` не повторять: это ошибка конфига или прав, сразу `failed` с понятным текстом.
- Уважать `Retry-After`; экспоненциальный backoff с jitter; не более одной операции на аккаунт одновременно; общий бюджет запуска (`--limit`, `--budget-ms`).
- Circuit breaker: после серии ошибок приостановить binding на N минут, показать в `tracker status`.
- Таймауты: connect 5 с, весь запрос 20 с, через `AbortSignal.timeout`.
- **Offline:** `AKS_OFFLINE=1` или `--offline` только ставит в outbox. Создание задачи никогда не ждёт сеть. Foreground-флаш в конце CLI-команды ограничен 5–10 с; остальное добирает timer.
- Timer: добавить в `timers.mjs` задание `aks-tracker-sync` (`aks tracker sync --limit 50 --quiet`) каждые 10–15 минут. Если bindings нет, команда быстро выходит.

### 5.4 Обратная синхронизация и ворота AKS

- Курсор на binding: `updated >= cursor - 2 минуты` с дедупликацией по `external_id + remote_version` (защита от пропусков и часового сдвига).
- Новый внешний issue: политика `sync.import`:
  - `off` — игнорировать;
  - `backlog` (рекомендуется) — создать AKS-задачу в статусе `planned` с новым номером, без DoR/TDD-ворот (это backlog, а не начало работы);
  - `active` — только если внешний issue уже в In Progress.
- Для этого нужен новый `importTask` в `tasks.mjs`, а не `startTask`: `startTask` ставит `in_progress`, требует DoR и failing test. `importTask` делает прямой INSERT со статусом `planned`, записывает событие `imported`, создаёт link и обновляет sequence.
- **Закрытие из Jira не должно обходить ворота.** Если Jira говорит Done, а AKS-задача gated и не прошла DoD:
  - не вызывать `applyStatus('done')`;
  - записать конфликт `remote_closed` и оставить задачу в работе;
  - человек решает: доработать и закрыть через `aks task done`, либо отклонить закрытие.
  Для простых/не-gated задач можно разрешить прямое закрытие политикой `allow_remote_close: true`.
- **Echo suppression:** изменения, пришедшие из трекера, помечать `origin = 'remote'` и не ставить в outbox. Не сравнивать значения «на глаз» — это ненадёжно.
- Комментарии Jira → памяти AKS: ключ `jira.comment.<issueId>.<commentId>`, `source = 'jira'`, `sourceRef`; это автоматически даёт дедупликацию. Полное зеркалирование комментариев в обе стороны требует `task_comments` (сейчас в AKS комментариев нет).

### 5.5 Конфликты

В link хранится базовый снимок последней синхронизации (`sync_snapshot`: status, summary, description hash, labels, remote updated/version).

```
localChanged  = task.field != base.local
remoteChanged = remote.field != base.remote
if localChanged && remoteChanged && normalize(local) != normalize(remote) -> conflict
else if remoteChanged -> применить remote по политике
else if localChanged  -> push
```

Политики по умолчанию:

- `description` — push (источник AKS);
- `status` — обе стороны, но закрытие только через ворота;
- `labels` — merge;
- `assignee` — pull только для человека, если задан mapping;
- `summary` — push.

Разрешение: `aks tracker resolve <id> --local|--remote|--merge`. В BB UI показывать diff и кнопки. Никогда не делать молчаливый last-write-wins для описания/статуса.

### 5.6 Удаление и архивация

- AKS не удаляет задачи; `cancelled` — финальный статус. Маппить `cancelled` в Jira Done + resolution «Won't Do» (настраивается), **не удалять issue**.
- Удалённый в Jira issue → link `orphaned`, задача остаётся, событие с пометкой. Не каскадно удалять.
- Archived AKS project (`projects.archived_at`) → binding `disabled`, outbox на паузе.
- Archived Jira project → binding `disabled`, понятная ошибка.
- `aks tracker unlink --task AKS-22` удаляет только связь, не задачу.
- Retention: `done`-строки outbox чистить через N дней, `tracker_events` оставлять.

### 5.7 Мультипроектность

- Один AKS DB — много `projects`; у каждого свой `.ai/integrations.yml` и свои bindings.
- Один `tracker_account` обслуживает много `tracker_projects`.
- Одна задача может иметь несколько links (Jira и GitHub), но не более одного на `tracker_project`.
- `tracker_projects.project_id` и `task.project_id` обязаны совпадать; проверка при enqueue.
- Если Jira issue перенесли в другой проект, ключ меняется, `external_id` остаётся; link обновляет key/url, а маппинг может стать невалидным → `diverged` и предупреждение.
- SQLite остаётся на одном хосте; не расшаривать `aks.db` по сети.

### 5.8 Поля и статусы

Статусы по умолчанию:

| AKS | Jira (по умолчанию) | statusCategory | Примечание |
|---|---|---|---|
| `planned` | To Do | To Do | backlog/import |
| `in_progress` | In Progress | In Progress | переход при старте |
| `blocked` | Blocked, иначе In Progress + label `aks-blocked` | In Progress | если статуса Blocked нет |
| `done` | Done | Done | resolution Done |
| `not_done` | Done | Done | resolution «Won't Do» + комментарий со score |
| `cancelled` | Done | Done | resolution «Won't Do», не удалять |

Обратный маппинг: `To Do → planned` только если задача ещё не стартовала; `In Progress → in_progress`; `Blocked → blocked`; `Done → done` только через ворота, иначе конфликт. Если явного маппинга нет, использовать `statusCategory`, но всегда показывать в `tracker doctor`, какой статус реально будет выбран.

Поля:

- **issue type:** из `issue_type` конфига (по умолчанию `Task`); опционально по `kind`/тегу `bug`.
- **labels:** `aks`, `aks-<CODE>-<N>` (уникальная метка для поиска), теги задачи, `kind`, роль. Нормализовать под ограничения Jira (без пробелов).
- **assignee:** AKS assignee — это агент/поток, не человек. По умолчанию `none`. Варианты: `map` (явная таблица `AKS agent id → Jira accountId`) или `owner` (ответственный человек проекта). Никогда не назначать «verifier» на человека автоматически.
- **priority:** в AKS поля нет. В MVP не синхронизировать; в Jira использовать configured default, если workflow требует. В фазе 2 добавить nullable `tasks.priority` и маппинг.
- **summary/description:** summary = короткое описание (лимит AKS 100 символов укладывается в Jira 255). В description — блок `AKS: AKS-22`, статус, роль, теги, ссылка на отчёт; по умолчанию push-only.
- **комментарии/вложения:** в AKS их нет как модели. Минимальное расширение — `task_comments` и `task_artifacts`; до этого комментарии хранить в памяти AKS, а отчёт отправлять как вложение/страницу.

---

## 6. Адаптеры и порядок

| Приоритет | Адаптер | Почему | Сложность |
|---|---|---|---|
| 1 | **Jira + Confluence** | Прямое требование; корпоративный стандарт | Высокая |
| 2 | **GitHub Issues** (+ Wiki) | Массовость, простой REST/GraphQL, PAT/GitHub App | Низкая |
| 3 | **Linear** | Чистый GraphQL, популярен в продуктовых командах | Средняя |
| 4 | **YouTrack** | JetBrains, self-hosted/enterprise, гибкие workflow | Средняя |
| 5 | **GitLab Issues** | Self-hosted enterprise, простой REST | Низкая |
| 6 | **Azure DevOps Work Items** | Microsoft enterprise; JSON Patch, area/iteration | Высокая |
| 7 | **Trello** | Просто, но слабая agile-семантика; только по запросу | Низкая |
| 8 | Redmine / OpenProject / Asana / ClickUp | По спросу; legacy/enterprise или SaaS | Средняя |

Документация: Confluence → Notion → GitHub Wiki → Outline/Obsidian (локально).

Для Jira учесть два диалекта: **Cloud** (REST v3, ADF для описаний, Basic email:API token, scoped tokens, OAuth 2.0) и **Server/Data Center** (REST v2, plain/wiki-разметка, Bearer PAT). Это не «одна реализация с флагом», а параметры `deployment` и `apiVersion` в адаптере с общими тестами контракта. Jira Service Management (очереди/request types) в MVP не поддерживать.

---

## 7. MVP и последующие фазы

**Фаза 0. Нумерация (независимая, самая срочная)**
- `project_sequences`, `allocateTaskNumber`, `aks project numbering`, обновление merge/rebind, тесты.
- Закрывает требование 1 и не требует сети.

**Фаза 1. MVP-ядро: Jira push**
- таблицы `tracker_accounts`, `tracker_projects`, `task_tracker_links`, `tracker_outbox`, `tracker_events`;
- `http.mjs` с timeout/redaction/429;
- Jira adapter: create issue, update summary/labels, transition, comment;
- enqueue из `recordEvent`, foreground-флаш + timer;
- CLI `tracker add|test|bind|status|sync|log`;
- `.ai/integrations.yml`, секреты через env;
- внутренний skill `tracker-protocol`;
- unit/contract/e2e на фейковом HTTP.

**Фаза 2. Обратная синхронизация и BB UI**
- JQL polling, import backlog, conflict detection/resolution;
- `tracker_conflicts`, защита ворот AKS;
- BB: RPC-операции, инструменты `aks_tracker_*`, вкладка Integrations, бейджи, кнопка Sync, diff конфликтов.

**Фаза 3. Confluence**
- `doc_links`, DocAdapter, Markdown → storage XHTML, push отчётов/знаний, pull вручную, версии страниц и конфликты.

**Фаза 4. Другие трекеры**
- GitHub Issues, Linear, YouTrack, GitLab, Azure DevOps, Trello по спросу.

**Почему такой порядок:** нумерация решает текущую боль без интеграции; Jira push даёт немедленную пользу и проверяет outbox/идемпотентность на самом важном провайдере; pull и Confluence сложнее по конфликтам и форматам; остальные адаптеры дешевле после стабилизации контракта.

---

## 8. Тестирование и критерии приёмки

### 8.1 Уровни тестов

- **Unit** (без сети, injected fake fetch): маппинг статусов/полей, `allocateTaskNumber`, backoff, dedupe, конфликт-правила, ADF/storage-конвертеры, redaction.
- **Contract:** единый набор сценариев для каждого адаптера на фикстурах провайдера (Jira Cloud v3, Jira DC v2, Confluence). Проверять метод, путь, query, тело, разбор ответа и ошибок. Один и тот же suite с capability-флагами.
- **E2E:** временный `AKS_HOME` + локальный фейковый HTTP-сервер Jira/Confluence. Сценарии: создание задачи → outbox → issue → link; повтор после таймаута не создаёт дубль; 429/500 → retry; offline → pending → успешная синхронизация; pull нового issue → import; pull Done на gated → конфликт; resolve.
- **Migration/regression:** открыть старую БД, проверить появление таблиц и backfill sequence; без bindings все старые тесты проходят.
- **BB-плагин:** vitest с моками RPC; проверить, что в UI нет прямых `fetch` к Jira.

### 8.2 Критерии приёмки MVP (фазы 0–1)

1. В проекте с задачами AKS-1..17 команда `aks project numbering set --project AKS --start 1001` принята, следующая задача получает `AKS-1001`, повторная задача — `AKS-1002`; `--start 5` отклонён.
2. Номера не переиспользуются после merge/rebind; `project_sequences` объединена корректно.
3. Без tracker-конфига поведение, вывод и все существующие тесты не изменились.
4. `aks tracker test` подтверждает доступ к Jira-проекту; `aks tracker doctor` проверяет статусы, переходы и права.
5. `aks task start "..."` создаёт ровно один Jira issue и link; агент не выполняет дополнительных действий; `aks task show` показывает `PROJ-123` и URL.
6. Повторная доставка outbox после таймаута не создаёт второй issue (поиск по метке).
7. `in_progress/blocked/done` отражаются переходами Jira; `done` добавляет комментарий со score и ссылкой на отчёт.
8. В offline создание задачи успешно, операция `pending`; после `aks tracker sync` issue создаётся один раз.
9. `429` и `500` повторяются с backoff, `400/401/403` сразу дают понятную ошибку без повторов.
10. Секрет не отображается в JSON-выводе, логах, ошибках и MCP-аргументах.
11. `npm test` и `npm run check` проходят; тесты не ходят в реальную сеть.
12. Документация: `docs/trackers.md`, обновлён `docs/integration-api.md` (разделение BB-binding и tracker-binding), skill `tracker-protocol` опубликован как draft для человеческого promote.

### 8.3 Критерии приёмки фаз 2–3

13. Новый Jira issue импортируется как `planned` с новым AKS-номером; повторный poll не создаёт дубль.
14. Jira Done на gated-задаче не переводит AKS в `done`; создаётся конфликт; после устранения ворот задача закрывается штатно.
15. Одновременное изменение описания с двух сторон даёт конфликт, а не молчаливую перезапись; `resolve --local|--remote` работает.
16. Confluence-страница отчёта создаётся один раз, при повторном push обновляется с version+1; конфликт версий виден.
17. BB UI показывает статус, pending, конфликты и внешний ключ; в `app.tsx` нет HTTP-логики.

---

## 9. Риски

1. **Разные Jira:** Cloud v3 (ADF, scoped tokens) и Data Center v2 (PAT, wiki-разметка) — нужен общий контракт и два диалекта.
2. **Произвольные workflow Jira:** статусы и transition ID уникальны для проекта; автоматический маппинг невозможен, нужен `doctor` и явная карта.
3. **Обход ворот AKS:** внешний Done может закрыть задачу без DoD. Защита через конфликт и запрет прямого `applyStatus('done')` для gated-задач.
4. **Дубли issue:** у Jira нет Idempotency-Key; спасает только поиск по уникальной метке перед повтором.
5. **Rate limits и backfill:** тысячи существующих issue; нужны limit, курсор, пауза, circuit breaker.
6. **Секреты:** локальный файл/енв, многопользовательская машина, утечка в логи или BB-тред. Нужны write-only UI, redaction, 0600/0700.
7. **Конфликты после долгого offline:** накопленный outbox и устаревшие base-снимки; нужен pull-before-push для linked задач.
8. **Прокси и TLS в корпоративной сети:** Node fetch на Node 22 не читает `HTTP_PROXY` автоматически; нужен прямой доступ, `NODE_EXTRA_CA_CERTS` или явная поддержка прокси в адаптере.
9. **Совпадение AKS code и Jira key:** визуальная путаница `AKS-5`; предупреждение и двойной формат отображения.
10. **Миграции на общей БД:** несколько агентов и WAL; только аддитивные изменения, busy_timeout, никаких долгих транзакций вокруг HTTP.
11. **30-секундный RPC BB:** долгая синхронизация в вызове оборвётся; нужен enqueue + poll.
12. **Форматы Confluence:** Markdown → storage XHTML теряет смысл при неаккуратной конвертации; нужен детерминированный конвертер с тестами.
13. **Неполная модель AKS:** нет priority, comments, attachments; либо расширять ядро, либо не синхронизировать.
14. **Импорт меняет модель «задача создаётся, когда начинается работа»:** backlog-задачи из Jira появятся в AKS раньше старта; это осознанное расширение, его надо описать в `task-protocol`.
15. **Jira как источник истины:** если компания ожидает, что Jira главная, AKS-ворота будут мешать. Нужно явно договориться о политике.

---

## 10. Открытые вопросы

1. Jira Cloud или Server/Data Center? Версия? Какой способ авторизации (API token, PAT, OAuth 2.0)?
2. Confluence Cloud или DC? Один space или несколько? Нужен ли pull из Confluence в AKS, или только push?
3. Кто источник истины для статуса: AKS, Jira или поле-зависимая политика?
4. Импортировать все существующие issue Jira или только активные/назначенные?
5. Должны ли AKS-номера визуально совпадать с Jira-номерами, или достаточно link-таблицы и двойного отображения?
6. Нужны ли комментарии и вложения в MVP? Если да, добавляем ли `task_comments`/`task_artifacts` в ядро?
7. Есть ли с memory host доступ к Jira напрямую, или нужен прокси/CA?
8. Где хранить секреты: env, файл 0600, OS keychain или корпоративный vault?
9. Это один пользователь или команда с общей AKS-БД на одном хосте?
10. Jira Software или Jira Service Management?
11. Что делать с уже существующими AKS-задачами при подключении Jira: связать вручную, импортировать заново или оставить без link?
12. Можно ли считать Jira-проект «один на репозиторий», или один AKS project должен уметь в несколько Jira-проектов (monorepo)?
13. Локализованы ли в Jira названия статусов и типов (русский интерфейс)? Тогда маппинг только по ID, а не по имени.

---

## Краткий отчёт

**Task ID:** AKS-22

**Что сделано:** проведён read-only анализ ядра AKS и BB-плагина AKS; разобраны текущие модели задач, проектов, идемпотентности, аудита и интеграционных таблиц; подготовлен дизайн интеграции с Jira, Confluence и другими трекерами: архитектура ядра и BB-плагина, схема БД, модель нумерации с миграцией, семантика синхронизации, идемпотентность, retry/offline, конфликты, маппинг полей и статусов, порядок адаптеров, фазы MVP, критерии приёмки, риски и открытые вопросы.

**Какие проверки запущены:** только read-only инспекция — чтение `src/aks/*` (`schema.sql`, `db.mjs`, `tasks.mjs`, `project.mjs`, `api.mjs`, `mcp.mjs`, `cli.mjs`, `skills.mjs`, `timers.mjs`, `util.mjs`), `docs/`, `skills/`, `git log/status`, `aks task show AKS-22 --json`, `aks recall` (по теме Jira ничего не найдено), `aks project skills list --all`, `aks skills list`. Тесты не запускались: код не менялся. Файлы не изменялись.

**Результат:** рекомендации готовы в полном виде выше.

**Путь к отчёту:** файл не создавался — роль researcher read-only. Содержимое выше готово для `Reports/AKS-22.md`, который оркестратор оформляет через `aks task report AKS-22`.

---

## Принятые решения (19.12.2026)

Уточнены владельцем проекта после обсуждения дизайна:

- **Jira:** Server/Data Center, **REST API v2**, **Personal Access Token (PAT)**.
- **Секреты:** в BB — через штатный механизм секретов BB; при обычном использовании — переменные среды. AKS хранит только `secret_ref`, не токен.
- **MCP-слой:** собственные инструменты AKS (`aks_tracker_*`) поверх REST v2, а не сторонний Jira MCP. Подключать **опционально и только на уровне проекта**: в контекст агента попадают лишь инструменты, нужные конкретному проекту, агенту и роли (беречь контекст).
- **Источник истины по статусу:** **Jira-доска** для импортированных задач. Агент, завершив работу, сам двигает статус на доске (тестирование/выполнено); если на доске уже «выполнено» — работа не требуется. Маппинг статусов настраивается через UI/API AKS, а не агентом.
- **Импорт:** из Jira импортируются **только задачи**; AKS использует собственные статусы и цепочки.

Влияние на план AKS-23: T-06/T-07 (Jira REST v2 + PAT, один диалект), T-14 (UI-настройка маппинга и выборочное подключение MCP-инструментов), T-12 (импорт задач), T-13 (статус доски как внешняя истина, без обхода ворот AKS).
