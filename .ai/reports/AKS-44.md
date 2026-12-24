# AKS-44. Исправить тихую обрезку результатов в aks recall: total, пометка об обрезке, maxTokens<=0 без лимита

## 1. Why
`aks recall` тихо обрезал результаты по бюджету токенов: вызывающий не видел, сколько совпадений найдено всего и был ли ответ усечён. Также `--max-tokens 0` отклонялся CLI/API и фактически ломал сценарий «без лимита». Успех: `recall()` возвращает `total`, текстовый вывод явно помечает обрезку, `maxTokens <= 0` означает «без лимита», дефолт 600 сохранён, регрессионные тесты и полный набор проверок зелёные.

## 2. What we did and how
Изменения (в рабочей копии, без коммита):

- `src/aks/modules/memory/index.mjs` (recall): после фильтрации фиксируется `total = rows.length` до применения limit/maxTokens; `maxTokens <= 0` (или не finite) трактуется как безлимитный бюджет (`Infinity`), дефолт 600 сохранён; при `items.length < total` в `result.text` добавляется пометка `(показано N из M; остальные обрезаны бюджетом токенов — увеличь --max-tokens или используй --brief)`; в результат добавлено поле `total`. Ключевые строки: ~385-410.
- `src/aks/cli.mjs`: для `recall` парсинг `--max-tokens` принимает любое целое число (<=0 = unlimited), дефолт не менялся (undefined → recall() даёт 600); tail показывает `N/total` при усечении; обновлена строка help для `recall` (default 600; <=0 = unlimited; total/truncation note). Строки: ~133, ~986-1015.
- `src/aks/api.mjs`: `validateBounds` разрешает `maxTokens` как целое <=0 (unlimited) вместо 1..4000; recall-wrapper сохраняет `total` после повторной visibility-фильтрации и пересобирает `text` с той же пометкой об обрезке. Строки: ~118-129, ~297-307.
- Тестовый контракт обновлён под новое поведение: `tests/aks/integration-api.test.mjs` (maxTokens -1/0 допустимы, NaN — нет) и golden `tests/aks/contracts-v1.json` (help строка recall) — иначе полный `npm test` падал на устаревших ожиданиях.
- Вендор `/home/alex/Projects/bb-plugin-aks` не трогался.

Проверка (RED/GREEN):
- **RED (до реализации, зафиксирован в задаче):** `node --test tests/aks/recall-budget.test.mjs` — 2 fail / 2 pass (artifact `589a945940a4ae1b635851d6872401174dac62f53eadcc52579f4f6fab98d64b`, RED записан ранее в AKS-44).
- **GREEN (после реализации):** `node --test tests/aks/recall-budget.test.mjs` — 4/4 pass (aks task run `run_my1pi9f3_69023d1c`, expect=pass, exit 0, log `.ai/runs/AKS-44-run_my1pi9f3_69023d1c.log`).
- `node tests/check.mjs` — Syntax OK: 148 files (aks task run `run_my1pokx3_361ac5df`, kind=check, exit 0).
- `npm test` — полный набор зелёный (EXIT:0) после обновления контракта API/золотой help-строки; до обновления контракта были 2 ожидаемых падения (`integration-api` ожидал reject maxTokens=-1, `modules` ожидал старую help-строку).

## 3. Result
`recall()` отдаёт `total` и пометку об обрезке; `--max-tokens 0`/отрицательные работают как безлимит; дефолт 600 не изменён; JSON обратно совместим (добавлено поле `total`). Осталось: запись полного npm test как отдельного aks_task_run (выполняется/может быть записан при необходимости) и независимая верификация/закрытие задачи оркестратором.
Score: —/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check
1. Цель: убрать тихую обрезку recall и сделать бюджет управляемым. Достигнута: total/truncation note видны, maxTokens<=0 = unlimited, тесты зелёные.
2. Проверено: целевой `tests/aks/recall-budget.test.mjs` (4/4), `node tests/check.mjs` (syntax OK), `npm test` (полный прогон EXIT:0); подтверждено acceptance-критериями задачи.
3. Риски: изменение контракта `maxTokens<=0` ломало старый API-тест — тест обновлён под требование; golden help-контракт обновлён намеренно; двойная фильтрация visible в API-wrapper учтена (total корректируется при удалении).
