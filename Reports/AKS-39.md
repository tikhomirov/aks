# AKS-39. T-16: `task_comments`/`task_artifacts` — аддитивная модель и CRUD

## 1. Why

По решению Q6 и плану [AKS-23](AKS-23.md) (T-16), с учётом ограничений из [AKS-22](AKS-22.md) §5.4/§5.8 и отчёта [AKS-37](AKS-37.md) (T-15), в AKS не было модели комментариев и вложений: Jira-комментарии хранились только в памяти, а отчёт отправлялся как вложение/страница. Нужно аддитивно добавить `task_comments` и `task_artifacts` с CRUD, API и CLI, не меняя поведение, существующие таблицы, выводы и глобальный tracker pull, пока новые возможности не используются.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/task-comments-artifacts.test.mjs` (6 тестов: 2 unit + 4 integration; временные `AKS_HOME`/`HOME`, без сети). На `HEAD 719ac0a` до изменений кода выполнен:

```
node --test tests/aks/task-comments-artifacts.test.mjs
```

Результат: **0 pass / 6 fail** (все 6 падают: таблицы отсутствуют, функции `tasks.mjs` не экспортированы, методы API отсутствуют, CLI не знает `task comment/artifact`).

Записи failing через `./bin/aks test record --task AKS-39 --status failing --name ... --type ...`:

| RED-ID | Тип | Тест |
|---|---|---|
| 286 | integration | additive schema creates task_comments and task_artifacts on an existing database without losing data |
| 287 | unit | unit task comments support add, list, update, delete, validation and cascade |
| 288 | unit | unit task artifacts compute sha256 and size safely and support CRUD |
| 289 | integration | external comments and artifacts upsert idempotently for optional sync mirroring |
| 290 | integration | API comments and artifacts enforce project scope and allowKeys |
| 291 | integration | CLI comments and artifacts support JSON, text, delete confirmation and help |

После записей выполнено `./bin/aks task start AKS-39`: задача переведена `blocked → in_progress` (DoR заполнен, failing-записи есть).

### GREEN (реализация)

Изменённые файлы (файлы T-17 не трогались):

- `src/aks/schema.sql` — аддитивно добавлены `CREATE TABLE IF NOT EXISTS task_comments` и `task_artifacts` с `FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE`, `source TEXT NOT NULL DEFAULT 'local'`, `UNIQUE (task_id, source, external_id)` (NULL допускает локальные дубли), `metadata TEXT NOT NULL DEFAULT '{}'`, `CHECK (path IS NOT NULL OR url IS NOT NULL)`, `CHECK (size IS NULL OR size >= 0)` и индексами `task_comments(task_id, id)`/`task_artifacts(task_id, id)`. Существующие таблицы/колонки не изменены; `db.mjs` не потребовался — `schema.sql` выполняется при каждом открытии БД.
- `src/aks/tasks.mjs` — константы и CRUD:
  - комментарии: `addTaskComment`, `upsertTaskComment`, `listTaskComments`, `updateTaskComment`, `deleteTaskComment`;
  - артефакты: `addTaskArtifact`, `upsertTaskArtifact`, `listTaskArtifacts`, `updateTaskArtifact`, `deleteTaskArtifact`;
  - валидации: непустые `body` (до 20000) и `name` (до 200), `author`/`kind`/`source`/`sourceRef`/`externalId`, обязательность `path` или `url`, `url` только http/https, `metadata` — JSON-объект (до 64 КБ), `sha256` 64 hex и `size >= 0` для внешних значений;
  - путь артефакта: `realpath` + проверка нахождения внутри реального корня `project.path` (отклоняются `..`, абсолютные пути вне проекта, symlink-побеги), обязательный обычный файл, `sha256`/`size` считаются чанками по 64 КБ; отсутствие файла/каталога даёт понятную ошибку валидации;
  - внешний upsert: при `externalId`/`external_id` ищется строка по `(task_id, source, external_id)`; идентичный payload — no-op без изменения `updated_at`, изменённый — обновляет ту же строку с монотонным ростом `updated_at`; локальные записи без `external_id` не дедуплицируются; `upsertTaskComment`/`upsertTaskArtifact` требуют external ID;
  - все мутации в `transaction(db, ...)`, проверяют задачу в рамках проекта; update/delete по ID проверяют принадлежность проекта через JOIN `tasks` и опционально `taskId`; удаление возвращает `{ deleted: true, id, task_id }`;
  - операции не меняют `tasks`/`revision`/`updated_at`/события; `getTask`/`aks task show` сохраняют прежнюю форму.
- `src/aks/api.mjs` — в `createKnowledgeStore` добавлены `taskComments`, `taskCommentAdd`, `taskCommentUpdate`, `taskCommentDelete`, `taskArtifacts`, `taskArtifactAdd`, `taskArtifactUpdate`, `taskArtifactDelete` с `allowKeys`, обязательным project-context (`project(context)`), проверкой taskId и project-scope (чужая задача → not found), поддержкой `externalId`/`external_id`, `sourceRef`/`source_ref`; возвращаются plain JSON-объекты (snake_case, `metadata` — объект). Существующие методы не изменены.
- `src/aks/cli.mjs` — ветка `aks task comment add|list|update|delete` и `aks task artifact add|list|update|delete`, текст и `--json`, `--source`, `--external-id`, `--source-ref`, `--metadata JSON`, `--yes` для delete (без `--yes` отказ и exit 1), понятные ошибки exit 1; HELP обновлён, существующие команды/выводы не изменены.
- `tests/aks/task-comments-artifacts.test.mjs` — новый набор (6 тестов).
- `docs/task-comments.md` — схема, функции ядра, API-методы/allowKeys/формы, CLI, опциональное зеркалирование через идемпотентный upsert, ограничения.

### Проверки на момент отчёта (без финальных verified evidence)

- `node --test tests/aks/task-comments-artifacts.test.mjs`: **6/6 pass, 0 fail**.
- `npm test`: **286/286 pass, 0 fail**, ~102 с (база 280 + 6 новых; на момент прогона файлы/тесты T-17 в дереве ещё не появились).
- `npm run check`: **Syntax OK: 86 files**.

### Метрики

- RED: 6 fail / 0 pass до реализации; GREEN: 6 pass / 0 fail targeted.
- Новые тесты: 6 (2 unit + 4 integration), без сети.
- Покрытие/мутация/финальные verified `task run`/`check` **ещё не записаны** — по инструкции оркестратора они записываются после стабилизации дерева (T-17 идёт параллельно). Ручная оценка mutation — 100 (мутационного инструмента в проекте нет): проверяются default/валидации, unique NULL-семантика, no-op/изменение upsert, каскад, path traversal/symlink, отсутствие файла, project-scope/allowKeys, CLI --yes/exit/help/JSON.

### Семантика и решения

- `UNIQUE (task_id, source, external_id)` покрывает внешнюю дедупликацию; SQLite считает NULL различными, поэтому локальные дубли разрешены осознанно.
- Идемпотентный upsert: одинаковый payload не меняет `updated_at` (строгий no-op), изменённый — обновляет существующую строку; `updated_at` при update/upsert растёт строго монотонно (`max(now, previous+1)`).
- `source` нормализуется trim+lowercase; `path` хранится в переданном виде, но проверяется/хешируется по реальному пути внутри корня проекта.
- Зеркалирование синхронизацией не включено в глобальный pull (tracker-файлы не менялись); документация описывает, как адаптер может вызывать upsert с `source`/`externalId` для идемпотентного зеркалирования.
- Комментарии/артефакты не влияют на `revision` и `updated_at` задачи, поэтому существующие сценарии `expectedRevision`/TDD/DoD не затронуты.

## 3. Result

Аддитивная модель `task_comments`/`task_artifacts` добавлена с CRUD в `tasks.mjs`, API-методами в `createKnowledgeStore` и CLI-группой `aks task comment|artifact`; схема безопасно создаётся на существующей БД, каскадно очищается при удалении задачи, внешние записи дедуплицируются идемпотентным upsert, артефакты безопасно хешируют файлы внутри корня проекта и отклоняют побеги/отсутствующие файлы. Новый набор 6/6 зелёный, общий `npm test` 286/286, `npm run check` Syntax OK 86. Финальные verified runs/check/coverage не записывались по инструкции; задача не закрывалась (`task done`/`verify` не вызывались), коммит не делался.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5.

## 4. Self-check

1. **Цель достигнута?** Да по критериям 1–5 DoR: аддитивная схема, CRUD/валидации/каскад/идемпотентный upsert, API с project-scope/allowKeys/plain JSON, CLI с JSON/text/exit/`--yes`/HELP, RED-записи 286–291 и `task start`, документация `docs/task-comments.md`, отчёт. Существующие таблицы/выводы/команды не менялись; T-17 файлы не трогались.
2. **Чем проверено?** Целевой прогон 6/6, общий `npm test` 286/286, `npm run check` 86 файлов; вручную проверены diff существующих строк схемы/команд и отсутствие изменений в `getTask`/`aks task show`.
3. **Что могло пойти не так и как исключено?** Потеря старых данных при добавлении таблиц — проверка на существующей БД с `DROP`/повторным открытием и сравнением SQL `tasks`; случайные дубли внешних записей — `UNIQUE` + upsert no-op тест; побег по `..`/symlink и чтение вне проекта — `realpath`-проверка и тесты; падение на отсутствующем файле — понятная ошибка валидации и тест; утечка задач чужого проекта — JOIN/`findTask` по `project_id` и тесты API/ядра; поломка существующих команд — старый suite и проверка `task show` без новых полей; необходимость менять T-17 файлы — отсутствует.

### Честные gaps

- Финальные verified evidence (`aks task run --expect pass/fail`, `check record`, coverage, `tdd-status`) не записаны: по указанию оркестратора это делается после стабилизации дерева с параллельной T-17; текущие RED-записи 286–291 имеют статус legacy `failing` (`failing_test_present=true`), verified RED будет записан на финальном этапе.
- Зеркалирование комментариев/артефактов с Jira/Confluence не подключено к sync/pull и не включено по умолчанию; реализован и покрыт тестом только идемпотентный upsert как строительный блок.
- Артефакт с `path` требует существующий обычный файл внутри корня проекта; внешние вложения без локального файла хранятся как `url`/`metadata`, скачивание вложений отсутствует.
- `updateTaskArtifact` пересчитывает `sha256`/`size` только при переданном `path`; неявного пересчёта по изменившемуся файлу без указания `path` нет.
- `aks task show`/`taskGet` не показывают комментарии/артефакты (сохранение прежнего вывода); для них есть отдельные list-команды/методы.
- На момент отчёта в дереве не было файлов/тестов T-17, поэтому общий счёт 286 (280+6); после стабилизации T-17 общий прогон нужно повторить.
