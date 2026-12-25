# AKS-54. P1: применение retentionDays и privatePatterns в ядре AKS

## 1. Why

В конфиге AKS (`db.mjs`, `init.mjs`, `config.json`) были объявлены `retentionDays` (по умолчанию 180) и `privatePatterns` (`[]`), но ядро их не читало: старые записи не вытеснялись, а пользовательские приватные шаблоны не применялись при записи памяти/истории. Нужно применить обе настройки без очистки живых БД и без изменения поведения без заданной настройки.

## 2. Что сделано и где политика применяется

### Файлы

- `src/aks/util.mjs`
  - `redact(text, privatePatterns)` расширен: после встроенных шаблонов применяет `privatePatterns` из массива строк (регулярное выражение и/или literal-подстрока; поддержан формат `/pattern/flags`), совпадения заменяются на `[REDACTED]`.
  - `redactDeep(value, privatePatterns)` прокидывает шаблоны во вложенные строки/массивы/объекты.
- `src/aks/db.mjs`
  - `configuredPrivatePatterns(p)` — массив приватных шаблонов из конфига (пустой по умолчанию).
  - `configuredRetentionDays(p)` — срок хранения только если `retentionDays` явно задан в `config.json` и `> 0`; отсутствие ключа или `<= 0` отключает retention (совместимость со старым поведением).
- `src/aks/modules/memory/index.mjs`
  - `remember` применяет `privatePatterns` до записи в SQLite: `body`, `title`, `key`, `source_ref`, `metadata` (`redactDeep`), `note` события; также используется при replace/reinforced/conflict. Через `remember` покрыты CLI/MCP/API/reflect/importMarkdown/governance/tracker comments.
- `src/aks/modules/memory/importers.mjs` — `importMarkdown` принимает/прокидывает `privatePatterns` в `remember`.
- `src/aks/modules/memory/reflect.mjs`
  - кандидаты из истории редактируются (`humanTurnText` -> `redact`) до формирования `title/text/key` и до возврата `--dry-run`, а также передаются в `remember`.
- `src/aks/modules/history/index.mjs`
  - `ingestOpencode`, `ingestTranscripts` (Claude Code/Codex/Pi), `ingestClaudeMem`, `migrateClaudeMem` читают `privatePatterns` один раз на операцию и прокидывают в `upsertSession`, `insertTurn`, `normalizeTurnText`, рендер tool-input и de-dup хэши.
  - Редактируются `turns.text`, `sessions.title`, `sessions.summary` до записи в БД.
- `src/aks/modules/agent-adapters/claude-hook.mjs` — hook передаёт приватные шаблоны из конфига в `ingestClaudeCode`.
- `src/aks/modules/operations/init.mjs` — импорт при init (`importMarkdown`, `ingestOpencode`, `ingestClaudeMem`) получает `privatePatterns` из конфига.
- `src/aks/modules/operations/maintain.mjs`
  - Retention применяется при штатной операции `aks maintain` (ежедневный timer `aks-maintain`, есть `--dry-run` и транзакция):
    - память в статусах `active/proposed/disputed/stale` старше `retentionDays` по `COALESCE(updated_at, created_at)` архивируется (`status='archived'`, `revision+1`, событие `archived` от `retention`);
    - история: строки `turns` старше `retentionDays` по `ts` удаляются (`DELETE FROM turns WHERE ts < cutoff`), FTS поддерживается триггерами;
    - `--dry-run` только считает `retainedMemories`/`retainedTurns`.
  - Осознанно не трогаются: `projects`, `tasks`, `sessions`, `skills`, история версий памяти/событий. Retention не удаляет данные молча из чужих сущностей.
  - В результат добавлены `retainedMemories`, `retainedTurns`, `retentionDays`; опция `retentionDays`/`p` позволяет явно задать политику.
- `src/aks/api.mjs` — API `remember` передаёт `privatePatterns` из конфига store (`loadConfig(p)`).
- `src/aks/cli.mjs` — вызовы `maintain` передают `p` для чтения конфига.
- `plugin/claude-code/runtime/src/aks/**` — вендоренный runtime синхронизирован `npm run plugin:sync`.
- `docs/aks.md` — описан контракт `retentionDays` и `privatePatterns`, включая формат и ограничения.
- `tests/aks/retention-private-patterns.test.mjs` — интеграционные тесты на temp `AKS_HOME` (фикстуры разных дат, секрет-паттерны, БД-проверки, dry-run, сохранность tasks/projects, совместимость); дополнительно покрыты ветки `replace`/`importMarkdown`/API `remember`/Claude hook/`init` re-import/`skills curate` → `maintain`, явная опция `retentionDays`, OpenCode ingest и claude-mem ingest/migrate.
- `tests/aks/retention-private-patterns-unit.test.mjs` — unit-тест `redact`/`redactDeep` с `privatePatterns`, включая `RegExp`-объекты и literal-паттерны с regex-метасимволами.

### Выбор места для retention

Выбрано `maintain`, потому что это минимальная штатная операция обслуживания, уже запускаемая по расписанию (`aks-maintain`), с `--dry-run`, транзакционной семантикой и доступом к обеим БД (memory/history). Выполнять удаление в `init`/`doctor`/`ingest` означало бы побочный эффект у команд с другой ответственностью.

### Формат privatePatterns

Принят простой строковый массив, совместимый с текущим `config.json` (`privatePatterns: []`): строка трактуется как regex и/или literal-подстрока; `"/pattern/flags"` — как regex-литерал. Без отдельного формата в проекте новый объектный формат не вводился.

## 3. TDD evidence

### RED (до реализации, HEAD `237547a`)

- `aks_task_run` name `retention-private-patterns RED`, kind=`test`, type=`integration`, expect=`fail`, reason=`AKS-54 RED`
- run id: `run_my2rx7a2_30c9bbd2`, exit 1, output `.ai/runs/AKS-54-run_my2rx7a2_30c9bbd2.log`
- Фактические падения: `privatePatterns` не редактировали memory/history/reflect, `maintain` не возвращал/не применял retention.

### GREEN (HEAD `07f5c29`)

- `run_my2s3z74_7dd18f54` — `node --test tests/aks/retention-private-patterns.test.mjs`, kind=`test`, type=`integration`, expect=`pass`: 3/3 pass.
- `run_my2s4224_7367edc0` — `node --test tests/aks/retention-private-patterns-unit.test.mjs`, kind=`test`, type=`unit`, expect=`pass`: 2/2 pass.
- `run_my2s5y1v_06246457` — повторный GREEN под именем RED-теста `retention-private-patterns RED`, expect=`pass`: 3/3 pass; TDD-статус: `failing_test_exists=true`, `tests_pass=true`, `test_types=integration,unit`.
- `run_my2s5fjo_d4a300d9` — `npm run check`, kind=`check`, expect=`pass`, exit 0: `Syntax OK: 157 files`.
- Полный `npm test` на HEAD `07f5c29` выполнен вручную (shell): 422/422 pass, 0 fail, duration ~130.9 s. Попытка записать полный прогон через `aks_task_run` превысила дедлайн host-плагина (~120 s); targeted GREEN/check записаны через `aks_task_run`.
- `git status`: коммит `07f5c29` (локально, без push): `feat(core): apply retentionDays and privatePatterns in memory and history (AKS-54)`.

## 3a. Coverage (V8 NODE_V8_COVERAGE)

Замер на HEAD (коммит с тестами) тестами `tests/aks/retention-private-patterns.test.mjs` + `tests/aks/retention-private-patterns-unit.test.mjs` с `NODE_V8_COVERAGE=/tmp/opencode/aks54-cov` (покрытие собрано и из дочерних CLI-процессов, 19–21 процесс на файл). Изменённые строки `src/aks` относительно базы `237547a` разобраны по `git diff --unified=0`; строки без V8-диапазонов (комментарии/пустые) исключены; строка изменённого `api.mjs` учтена как исполняемая после загрузки тестом API.

- Покрыто: **178** изменённых исполняемых строк из **179**.
- Итог: **99.4%** (порог 80% превышен с запасом).
- Непокрыта одна защитная ветка: `src/aks/modules/history/index.mjs:782` — `findExistingClaudeMemTurn` без кэша (в текущих вызовах всегда передаётся `loadClaudeMemTurns`, поэтому ветка не достигается тестами).
- Покрыты: `init.mjs` (import-контур), `importers.mjs`, `claude-hook.mjs`, `cli.mjs` (`skills curate`), `api.mjs`, `memory/index.mjs` (`replace`), `maintain.mjs` (`normalizeRetentionDays`), `util.mjs` (`RegExp`-объект и literal-ветка), `history/index.mjs` (OpenCode ingest, claude-mem dry-run/apply/plan/import/migrate/de-dup).

## 3b. Дополнительные тесты (без изменения поведения)

Новые тесты добавлены в те же файлы `retention-private-patterns*.test.mjs`; поведение кода не менялось. Покрытие поднято с 76.0% до 99.4% (178/179 изменённых исполняемых строк).

## 4. Что НЕ покрыто и почему

- Старые строки в уже существующих живых БД не переписываются и не чистятся: по ограничению задачи живые БД не трогались; политика действует на новые записи и на `maintain` при явно настроенном `retentionDays`.
- `retentionDays` не удаляет `projects`, `tasks`, `sessions`, `skills`, `memory_events`/`memory_versions`: политика применима по смыслу только к памяти (архивирование) и репликам истории (`turns`).
- `sessions` без `turns` после retention остаются (метаданные сессий не удаляются); это осознанно, чтобы не терять структуру истории и не удалять чужие сущности.
- `privatePatterns` — политика записи/импорта, не read-time маскировка: строки, уже лежащие в БД до включения шаблонов, не меняются.
- Редактируются текстовые поля памяти (`title/body/key/source_ref/metadata/note`) и истории (`turns.text`, `sessions.title/summary`), но не служебные пути `source_path`/`cwd` и не все прочие таблицы (трекеры/задачи/навыки), т.к. задача про память и историю.
- Полный `npm test` не записан как `aks_task_run` из-за дедлайна host-инструмента; результат подтверждён shell-прогоном на том же HEAD.
- Одна защитная ветка (`history/index.mjs:782`, `findExistingClaudeMemTurn` без кэша) не покрыта тестами; она не используется текущими вызовами (везде передаётся кэш `loadClaudeMemTurns`).
