# AKS-53. P0: Д3–Д5 — tool_result и isMeta не считаются словами человека в reflect

## 1. Why

При импорте Claude Code `extractClaudeContent` превращал блоки `tool_result` в строку `tool <id> result: ...` с ролью `user`. Из-за этого 54 из 59 пользовательских реплик в живой истории были выводом инструментов, а `aks reflect` строил из них кандидаты памяти (мусор и путь для подсунутых инструкций). Записи `isMeta: true` и синтетические служебные строки (`<wake ...>`, `[Request interrupted...]`, `<local-command-...>`, `<system-reminder>`, `<relay ...>`) также не отсеивались.

## 2. What we did and how

### Изменённые и новые файлы

- `src/aks/modules/history/index.mjs`
  - Разбор контента вынесен в `claudeContentSegments`: текстовые блоки человека отделяются от `tool_use`/`tool_result` (технический вывод).
  - Для Claude `user` (и Codex `response_item message role=user`) человеческий текст пишется с `role=user`, а `tool_result`/`tool_use` — с `role=tool`; технический вывод сохраняется в истории и поиске.
  - Записи с `isMeta === true` (на верхнем уровне или в `message`) пропускаются при ingest; транскрипт при этом остаётся распознанным.
  - Синтетические служебные строки отфильтровываются из пользовательского текста через `isSyntheticUserText`.
  - Экспортирован `humanTurnText` — общий фильтр для старых данных: отбрасывает синтетику, строки `tool ... result:` и отрезает tool-вывод после маркера, сохраняя человеческий префикс.
- `src/aks/modules/memory/reflect.mjs`
  - `reflect` нормализует текст через `humanTurnText`, поэтому даже старые записи с `role=user` из tool-output, meta-обёрток и синтетики не дают кандидатов.
- `plugin/claude-code/runtime/src/aks/modules/history/index.mjs`, `plugin/claude-code/runtime/src/aks/modules/memory/reflect.mjs` — вендоренный runtime синхронизирован через `npm run plugin:sync`.
- `docs/aks.md` — описана политика ролей и фильтрация при ingest/reflect.
- `tests/aks/history-roles.test.mjs` — интеграционные тесты: ingest фикстуры Claude на temp `AKS_HOME` + `reflect --dry-run`; legacy `role=user` строки в temp БД.
- `tests/aks/history-roles-unit.test.mjs` — unit-тест `humanTurnText`/`isSyntheticUserText` на всех маркерах и сохранении человеческого префикса.

### Выбор политики ролей

- `role=user` — только человеческий текст.
- `role=tool` — `tool_result`/`tool_use`, чтобы не терять техническую информацию для `aks history`/`aks session`; схема допускает любую роль, OpenCode уже использует `role=tool`.
- `isMeta` и синтетические служебные строки не пишутся в `turns` (это не реплики человека).
- `reflect` дополнительно фильтрует по признакам текста для legacy-строк, поэтому старую базу не нужно переписывать до запуска reflect.

### RED

До реализации через `aks_task_run` записан падающий прогон на коммите-базе `e76083d`:
- run `run_my2nrn99_ec16dd98` — `node --test tests/aks/history-roles.test.mjs`, expect=fail, reason `AKS-53 RED`, exit 1.
- Фактическая причина: 7 пользовательских реплик вместо 1 (`tool_result`, `isMeta`, `<wake>`, `[Request interrupted...]`, `<local-command-stdout>`, `<system-reminder>` попали в `role=user`), а `reflect` выдал кандидата из legacy `tool ... result:`.

### GREEN

После реализации на коммите `237547a`:
- run `run_my2nz32o_aadba94c` — `node --test tests/aks/history-roles.test.mjs`, expect=pass, kind=test, type=integration (2/2 pass).
- run `run_my2nz3ql_3d4d4b1f` — `node --test tests/aks/history-roles-unit.test.mjs`, expect=pass, kind=test, type=unit (1/1 pass).
- run `run_my2nzdgq_ea730619` — повторный GREEN под именем RED-теста (`history-roles RED`), expect=pass, 2/2 pass; TDD-статус: `failing_test_exists=true`, `tests_pass=true`, `test_types=integration,unit`.
- run `run_my2o0onq_01ff6c6b` — `npm run check`, expect=pass, kind=check, exit 0, `Syntax OK: 156 files`.
- Полный `npm test` выполнен вручную на том же содержимом: 417/417 pass, 0 fail (`duration_ms 129574`).
- `plugin:sync` выполнен, diff `src/aks` и `plugin/claude-code/runtime/src/aks` для изменённых файлов пуст.
- Coverage: 84% по изменённым строкам `src/aks/modules/history/index.mjs` и `src/aks/modules/memory/reflect.mjs` (V8 coverage дочерних CLI-процессов на целевом прогоне; исполняемые изменённые строки покрыты, в проценте учтены и top-level объявления). Записано `coverage=84%`.

## 3. Result

Д3: `tool_result` Claude больше не пишется как `role=user`, а сохраняется как `role=tool`. Д4: `reflect --dry-run` на фикстуре не даёт кандидатов из tool-output, в том числе из старых записей. Д5: `isMeta` отсеивается при ingest, синтетические служебные строки не считаются словами человека. Существующие тесты зелёные, runtime плагина синхронизирован.

Commit: `237547a` (push не выполнялся). Живая `history.db` не изменялась и не чистилась.

## 4. Self-check

1. Цель достигнута: человеческие реплики отделены от вывода инструментов, meta/синтетика отфильтрованы при ingest и в reflect.
2. Проверки: RED и GREEN через `aks_task_run`, unit+integration тесты, `npm test` 417/417, `npm run check` 156 файлов, покрытие изменённых строк 84%.
3. Риски миграции старых записей: старые `role=user` строки в живой БД остаются в истории и поиске (аудит не потерян), но `reflect` их игнорирует по маркерам; старые записи `isMeta` без известной обёртки-префикса теоретически могут не распознаться, поэтому они не удалялись автоматически. Уже созданные ранее proposed-кандидаты из tool-output автоматически не чистятся — их стоит отклонить/архивировать через `aks maintain --archive-auto-proposed` или вручную; живые БД не трогались.
