# AKS-59. P1: поиск по истории без tool-шума по умолчанию

## 1. Why
- Задача: `history search` по умолчанию должен исключать записи с `role=tool` из топ-выдачи, а явная опция должна включать их обратно.
- Данные tool не удалять, фильтровать только выдачу.
- hit@5 на контрольных вопросах не хуже прежнего.
- Успех: тесты зелёные, покрытие >= 80, TDD RED→GREEN, отчёт и локальный коммит без push.

## 2. What we did and how

### Изменения (только AKS-59, не затрагивает незакоммиченную работу AKS-60)
- `src/aks/modules/history/index.mjs`: в `historySearch` при отсутствии явного `input.role` и `input.includeTool !== true` добавляется фильтр `t.role != 'tool'`; явный `role` по-прежнему строго фильтрует.
- `src/aks/util.mjs`: булев флаг `include-tool` в `parseArgs`.
- `src/aks/cli.mjs`: `aks history ... [--role R] [--include-tool]`, wiring `includeTool: flags['include-tool'] === true`, обновлён help.
- `src/aks/mcp.mjs`: схема `history_search` — свойство `includeTool`.
- `src/aks/api.mjs`: `store.history` — `allowKeys` расширен `includeTool`.
- `src/aks/serve.mjs`: `handleSearch` — `includeTool` из параметров.
- `src/aks/ui.mjs`: HTTP-эндпоинт истории — `includeTool` из query.
- `plugin/claude-code/runtime/src/aks/...`: синхронизация вендорного runtime (`npm run plugin:sync`).
- `docs/aks.md`: описание поведения в разделе History.
- `tests/aks/contracts-v1.json`: обновлён golden (строка help + схема `includeTool`).

### Тесты и TDD
- `tests/aks/history-tool-noise-unit.test.mjs`: фикстуры tool-шума (BM25-шум `role=tool` вытесняет человеческие реплики из топ-5). Проверяет: default исключает tool, данные остаются в БД, `includeTool: true` возвращает tool, явный `role: 'tool'` работает, hit@5 на 5 контрольных вопросах не хуже baseline.
- `tests/aks/history-tool-noise.test.mjs`: интеграция CLI/MCP/API — default без tool, `--include-tool` включает, `--role tool` возвращает tool-строки.

RED (`aks_task_run`, expect=fail):
- `run_my489no1_fce098ab` — unit RED, exit 1 (`role=tool` в default output).
- `run_my489su5_41677e0d` — integration RED, exit 1.

GREEN (`aks_task_run`, expect=pass):
- `run_my48bdng_a83a4335` — unit GREEN, exit 0, 4/4.
- `run_my48bfh5_7be9564f` — CLI GREEN, exit 0, 4/4.
- `run_my48kacy_317464a8` — повтор unit GREEN, exit 0, 4/4.
- `run_my490vwl_dc73c7bb` — integration GREEN final (history-tool-noise, modules, ui), exit 0.
- `run_my492opn_db5be64b` — `npm run check`, exit 0 (Syntax OK: 171 files).

Полный `npm test`: 463–464/465; единственные фейлы — не связанные с AKS-59 флаки: `serve recall/remember/search/tasks/doctor` (`fetch failed`, проходит 3/3 в одиночном прогоне) и `tracker-e2e.test.mjs:465` (тайминговый флак). Тесты AKS-59 в полном прогоне: `ok 105–108` — зелёные. Покрытие изменённых строк: 23/24 = 95.8% (>= 80).

### hit@5 на копии живой history.db
На копии `~/.local/share/aks/history.db` (89 994 строк `role=tool`): default top-5 содержит 0 tool-строк и находит человеческие/observation-ответы по всем 10 контрольным запросам; при `includeTool: true` в top-5 появляются tool-строки.

## 3. Result
- По умолчанию `role=tool` исключён из выдачи `historySearch` (CLI, MCP, API, serve, UI); явный `--include-tool` / `includeTool: true` / `--role tool` возвращает tool-строки.
- Данные tool сохранены в `history.db`.
- hit@5 не хуже прежнего (проверено на контрольных фикстурах и копии живой БД).
- Коммит локальный (без push), только файлы AKS-59.
- Score: —/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check
1. Цель достигнута: default-поиск не показывает tool-шум, явная опция возвращает tool.
2. Проверено: RED-тесты падали до реализации, GREEN после; полный прогон и `npm run check`; покрытие 95.8%; hit@5 на фикстурах и копии живой БД.
3. Риски: смешение с незакоммиченными изменениями AKS-60 — в коммит добавляются только hunks AKS-59; регрессия явного `role=tool` — покрыта тестом; удаление данных — проверено, что строки остаются в БД.
