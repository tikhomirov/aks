# Комментарии и артефакты задач (`task_comments`, `task_artifacts`)

Аддитивная модель для хранения комментариев и вложений/ссылок задачи AKS (решение Q6, тикет T-16). Таблицы создаются в `src/aks/schema.sql` через `CREATE TABLE IF NOT EXISTS` и не меняют существующие таблицы, колонки, команды и выводы, пока новые методы/команды не используются.

## Схема

### `task_comments`

| Колонка | Тип/свойства | Назначение |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | локальный ID комментария |
| `task_id` | `TEXT NOT NULL`, FK → `tasks(id)` `ON DELETE CASCADE` | задача |
| `author` | `TEXT NULL` | автор (локальный или внешний) |
| `body` | `TEXT NOT NULL` | текст комментария (хранится trim) |
| `source` | `TEXT NOT NULL DEFAULT 'local'` | источник: `local`, `jira`, `github`, ... |
| `external_id` | `TEXT NULL` | ID комментария во внешней системе |
| `source_ref` | `TEXT NULL` | ссылка/якорь источника |
| `created_at` | `INTEGER NOT NULL` | ms epoch |
| `updated_at` | `INTEGER NOT NULL` | ms epoch |

Ограничения: `UNIQUE (task_id, source, external_id)`. Для локальных записей `external_id IS NULL`, а SQLite считает `NULL` различными, поэтому локальные комментарии с одинаковым текстом не конфликтуют. Внешние записи дедуплицируются по `(task_id, source, external_id)`. Индекс: `task_comments(task_id, id)`.

### `task_artifacts`

| Колонка | Тип/свойства | Назначение |
|---|---|---|
| `id` | `INTEGER PRIMARY KEY AUTOINCREMENT` | локальный ID артефакта |
| `task_id` | `TEXT NOT NULL`, FK → `tasks(id)` `ON DELETE CASCADE` | задача |
| `name` | `TEXT NOT NULL` | имя артефакта |
| `kind` | `TEXT NULL` | тип: `report`, `link`, `file`, ... |
| `path` | `TEXT NULL` | путь к файлу внутри корня проекта |
| `url` | `TEXT NULL` | http/https-ссылка |
| `sha256` | `TEXT NULL` | SHA-256 файла (или переданный для внешнего URL) |
| `size` | `INTEGER NULL` | размер файла в байтах |
| `source` | `TEXT NOT NULL DEFAULT 'local'` | источник |
| `external_id` | `TEXT NULL` | ID вложения/страницы во внешней системе |
| `metadata` | `TEXT NOT NULL DEFAULT '{}'` | JSON-объект метаданных |
| `created_at` | `INTEGER NOT NULL` | ms epoch |
| `updated_at` | `INTEGER NOT NULL` | ms epoch |

Ограничения: `CHECK (path IS NOT NULL OR url IS NOT NULL)`, `CHECK (size IS NULL OR size >= 0)`, `UNIQUE (task_id, source, external_id)` (локальные строки с `external_id IS NULL` не конфликтуют между собой). Индекс: `task_artifacts(task_id, id)`.

Таблицы создаются при каждом открытии БД: существующая база получает их без потери данных, старые таблицы не пересоздаются и не мигрируются. Удаление задачи каскадно удаляет её комментарии и артефакты (`PRAGMA foreign_keys = ON`).

## Ядро (`src/aks/modules/tasks/index.mjs`, фасад `src/aks/tasks.mjs`)

Все операции работают в транзакции `transaction(db, ...)`, проверяют существование задачи в рамках переданного проекта и возвращают обычные JSON-объекты (snake_case-поля строк БД, `metadata` — распарсенный объект).

### Комментарии

- `addTaskComment(db, { project, taskId, body, author?, source?, externalId?|external_id?, sourceRef?|source_ref? })` → комментарий.
  - `body` обязателен, trim, не пустой, максимум 20000 символов; `author` до 120; `source` по умолчанию `local` (trim + lowercase, `[a-z0-9._-]`, до 64); `sourceRef` до 1000.
  - Если передан `externalId`, выполняется идемпотентный upsert по `(task_id, source, external_id)`: совпадающий payload — no-op (тот же `id` и `updated_at`), изменённый — обновляет ту же строку и увеличивает `updated_at` (строго монотонно).
- `upsertTaskComment(db, options)` — явный алиас для внешнего зеркалирования; требует `externalId`/`external_id`.
- `listTaskComments(db, { project, taskId })` → массив комментариев по `id`.
- `updateTaskComment(db, { project, id, taskId?, body, author? })` → обновлённый комментарий; меняет `body` (и `author`, если передан), увеличивает `updated_at`; при указанном `taskId` проверяет принадлежность комментария этой задаче.
- `deleteTaskComment(db, { project, id, taskId? })` → `{ deleted: true, id, task_id }`.

### Артефакты

- `addTaskArtifact(db, { project, taskId, name, kind?, path?, url?, sha256?, size?, metadata?, source?, externalId?|external_id? })` → артефакт.
  - `name` обязателен (до 200), `kind` до 60; нужен `path` или `url`.
  - `path`: файл должен существовать, быть обычным файлом и после `realpath` находиться внутри реального корня проекта (`project.path`); `..`, абсолютные пути вне проекта и symlink-побеги отклоняются понятной ошибкой. Для существующего файла безопасно (чанками по 64 КБ) вычисляются `sha256` и `size`; отсутствующий файл — ошибка валидации `Artifact file not found: ...`, а не падение процесса.
  - `url`: валидный `http:` или `https:`; `metadata`: JSON-объект (или строка с JSON-объектом), по умолчанию `{}`, лимит 64 КБ; `source` как у комментариев.
  - При `externalId` — идемпотентный upsert по `(task_id, source, external_id)` (идентичный payload — no-op, изменённый — обновление строки с ростом `updated_at`).
- `upsertTaskArtifact(db, options)` — явный алиас внешнего upsert; требует `externalId`/`external_id`.
- `listTaskArtifacts(db, { project, taskId })` → массив артефактов по `id`.
- `updateTaskArtifact(db, { project, id, taskId?, name?, kind?, path?, url?, metadata? })` → обновлённый артефакт. При передаче `path` пересчитывает `sha256`/`size`; пустой `path` очищает путь и хеш (но должен остаться `url`); `url`, `name`, `kind`, `metadata` обновляются при передаче. `updated_at` растёт монотонно.
- `deleteTaskArtifact(db, { project, id, taskId? })` → `{ deleted: true, id, task_id }`.

Операции с комментариями и артефактами не меняют строки `tasks`, `revision`, `updated_at` и события задачи; `getTask`/`aks task show` сохраняют прежнюю форму и не содержат новых полей.

## API (`createKnowledgeStore`, `src/aks/api.mjs`)

Методы требуют зарегистрированный проект в `context.projectId`; задачи чужого проекта недоступны (ошибка `Task not found`/`not found`). Все аргументы проверяются через `allowKeys`.

| Метод | `allowKeys` | Возврат |
|---|---|---|
| `taskComments(context, { taskId })` | `taskId` | `Comment[]` |
| `taskCommentAdd(context, { taskId, body, author?, source?, externalId?, external_id?, sourceRef?, source_ref? })` | `taskId, body, author, source, externalId, external_id, sourceRef, source_ref` | `Comment` |
| `taskCommentUpdate(context, { id, taskId?, body, author? })` | `id, taskId, body, author` | `Comment` |
| `taskCommentDelete(context, { id, taskId? })` | `id, taskId` | `{ deleted: true, id, task_id }` |
| `taskArtifacts(context, { taskId })` | `taskId` | `Artifact[]` |
| `taskArtifactAdd(context, { taskId, name, kind?, path?, url?, metadata?, source?, externalId?, external_id?, sha256?, size? })` | `taskId, name, kind, path, url, metadata, source, externalId, external_id, sha256, size` | `Artifact` |
| `taskArtifactUpdate(context, { id, taskId?, name?, kind?, path?, url?, metadata? })` | `id, taskId, name, kind, path, url, metadata` | `Artifact` |
| `taskArtifactDelete(context, { id, taskId? })` | `id, taskId` | `{ deleted: true, id, task_id }` |

Формы JSON:

```json
// Comment
{ "id": 1, "task_id": "ABC-1", "author": "alice", "body": "...", "source": "local",
  "external_id": null, "source_ref": null, "created_at": 0, "updated_at": 0 }

// Artifact
{ "id": 1, "task_id": "ABC-1", "name": "Report", "kind": "report", "path": ".ai/reports/ABC-1.md",
  "url": null, "sha256": "...", "size": 123, "source": "local", "external_id": null,
  "metadata": {}, "created_at": 0, "updated_at": 0 }
```

## CLI (`src/aks/cli.mjs`)

```bash
aks task comment add <ID> --body "..." [--author A] [--source S] [--external-id ID] [--source-ref REF] [--json]
aks task comment list <ID> [--json]
aks task comment update <comment-id> --body "..." [--author A] [--json]
aks task comment delete <comment-id> [--yes] [--json]

aks task artifact add <ID> --name NAME (--path FILE|--url URL) [--kind K] [--source S] [--external-id ID] [--metadata JSON] [--json]
aks task artifact list <ID> [--json]
aks task artifact update <artifact-id> [--name N] [--kind K] [--path P] [--url U] [--metadata JSON] [--json]
aks task artifact delete <artifact-id> [--yes] [--json]
```

- `--json` печатает объект/массив из ядра; текстовый вывод — короткие строки (`Comment N added to ABC-1`, `Artifact N added to ABC-1: ...`, `No comments.`/`No artifacts.`).
- `delete` без `--yes` завершается ошибкой (exit code 1) и ничего не удаляет.
- Ошибки валидации (пустой `body`, отсутствующий файл, неверный URL/metadata, чужая/несуществующая задача) печатаются в stderr и дают exit code 1.
- Справка `aks --help` содержит новые команды.

## Опциональное зеркалирование синхронизацией

Глобальное поведение tracker pull/import не изменено: синхронизация не вызывает новые методы автоматически. Когда потребуется зеркалирование (например, Jira comments/attachments или Confluence pages), адаптер синхронизации может вызывать `upsertTaskComment`/`upsertTaskArtifact` (или API-методы) с `source` и `externalId`/`external_id` (для комментариев также `sourceRef`): повторный poll того же внешнего объекта обновляет ту же строку и не создаёт дубль благодаря `UNIQUE (task_id, source, external_id)` и no-op при идентичном payload. Локальные записи (`source='local'`, `external_id=NULL`) не дедуплицируются и могут повторяться. Это покрыто тестом идемпотентного upsert (без сети).

## Ограничения

- Зеркалирование с трекерами не включено и не подключено к существующему pull; HTTP-загрузка/скачивание вложений отсутствует.
- `path` артефакта должен существовать внутри корня проекта на момент добавления/обновления; внешние ссылки хранятся через `url`/`metadata`.
- `updateTaskArtifact` не перемещает и не изменяет файлы на диске; он только фиксирует новое состояние пути/метаданных.
- `comments.body` ограничен 20000 символами, `metadata` — 64 КБ JSON; лимиты зафиксированы в коде (`COMMENT_BODY_LIMIT`, `ARTIFACT_NAME_LIMIT` и внутренние константы).
- `aks task show`/`taskGet` намеренно не расширены списками комментариев/артефактов — для них есть отдельные list-методы/команды.

## Проверка

Новый набор: `tests/aks/task-comments-artifacts.test.mjs` (6 тестов: 2 unit + 4 integration; временные `AKS_HOME`/`HOME`, без сети) — аддитивная схема на существующей БД, CRUD/валидации/каскад комментариев и артефактов, sha256/size и защита путей (traversal/symlink), внешний идемпотентный upsert, project-scope и `allowKeys` API, CLI JSON/text/exit/help/`--yes`.

```bash
node --test tests/aks/task-comments-artifacts.test.mjs
npm test
npm run check
```
