# AKS-57. Синхронизация вендорного ядра AKS в bb-plugin-aks до HEAD `cfe902c`

## 1. Why

`vendor/aks-core.json` в отдельном репозитории `bb-plugin-aks` отставал от HEAD AKS: `source.sha` указывал на `3bc05bb48e793eb391fe0a65dbcb13d144594d43`, тогда как HEAD проекта AKS — `cfe902c4d1d63c5d4c46694465989588a81caec0` (17 коммитов, включая исправления ingest, retention, privatePatterns, doctor). Нужно обновить вендор принятым механизмом, сохранить чужие незакоммиченные правки `components/panel.tsx` и `tests/app.test.tsx`, сделать локальный коммит без push и подтвердить тесты плагина.

## 2. Что сделано

### Механизм sync

- Использован штатный скрипт репозитория: `npm run vendor:core -- /home/alex/Projects/aks` (`scripts/vendor-core.mjs`), он собирает `src`, `bin`, `skills`, `package.json`, `LICENSE`, `host/aks-adapter.mjs` и `yaml` в `vendor/aks-core.json`.
- Результат первого sync: 202 файла, digest `6f98505619f438c8f5dda0eaaf688bf7ca02f00c54d7c0e8f8aa1b1f08d73b65`, `source.sha=cfe902c4d1d63c5d4c46694465989588a81caec0`.
- `README.md` и `README.ru.md`: обновлена зафиксированная ссылка на коммит AKS (`3bc05bb…` → `cfe902c…`).
- После правки адаптера (см. ниже) `vendor:core` пересобран, чтобы упакованный `aks-adapter.mjs` совпадал с исходником; итоговый digest `b69e6ca413781c679258c0ca506003335922c0e4cad1f6160bf3c78834be753a`, `source.sha` без изменений.

### RED / GREEN

- RED `run_my2uqbs1_faa9901a`: проверка лага `git rev-list --count <source.sha>..HEAD` в AKS — `source.sha=3bc05bb… vendor lag=17`, expect=fail, exit 1.
- GREEN `run_my2v2ja9_6e3b3e84` (то же имя теста): после sync `source.sha=cfe902c… vendor lag=0`, expect=pass, exit 0.
- GREEN `run_my2v26en_0681b91f`: targeted `tests/plugin.test.ts -t "adopts a BB project with quality gates"`, expect=pass, exit 0.
- Checks: `run_my2v3aep_b194a7d1` — `npm run typecheck` (pass); `run_my2v3cp9_e908d236` — `npm run build` (pass).

### Причина падения теста после sync и исправление

После обновления ядра `tests/plugin.test.ts:1226` упал: `skillAnalysis.draftsCreated` не содержал `project-frontend-ui`. В новом вендоре появился внутренний глобальный навык `design-direction` с описанием «Use when designing or restyling a UI: choose colors, typography, spacing…». `analyzeProjectSkillNeeds` в `host/aks-adapter.mjs` проверял покрытие темы по регулярному выражению темы (`\bui\b`, `компонент`, …) по строке `name + description` любого существующего навыка. Это давало ложное срабатывание: `design-direction` про дизайн-токены/визуальный стиль, а не про проектную процедуру фронтенд-разработки (`project-frontend-ui`: структура компонентов, состояния, доступность, проверки).

Исправление минимальное в адаптере (не в вендоре): покрытие темы определяется идентичностью навыка — точное имя темы, вхождение `topic.id` в имя или шаблон темы по имени навыка; описание навыка больше не сканируется широким ключевым шаблоном. В `tests/plugin.test.ts` добавлена регрессионная проверка `frontendNeed.coveredBy` не содержит `design-direction`; существующая проверка создания черновика подтверждает результат.

### Коммиты в bb-plugin-aks (локально, без push)

- `102522b` — `chore(vendor): sync AKS core to cfe902c (AKS-57)`: только `vendor/aks-core.json`, `README.md`, `README.ru.md`.
- `9ee9cee` — `fix(skills): match project skill coverage by name, not description (AKS-57)`: `host/aks-adapter.mjs`, `tests/plugin.test.ts`, пересобранный `vendor/aks-core.json` (digest `b69e6ca413781c679258c0ca506003335922c0e4cad1f6160bf3c78834be753a`).

### Результат полного прогона

- `npm test` (повторный прогон после фикса): `Test Files 9 passed (9)`, `Tests 179 passed (179)`, duration `242.38s`.
- `npm run typecheck`: pass (`run_my2v3aep_b194a7d1`).
- `npm run build`: pass (`run_my2v3cp9_e908d236`).

- `components/panel.tsx` (`750fbd49d345e584ce7791293333b3d3ac4810bc6cbf14b996b9e54742f7a2c6`) и `tests/app.test.tsx` (`eb4f1e7df2faf42c61ed8a127dc250c19268a69ef77245bb154fffd2c78e8356`) не изменялись, не откатывались и не включались в коммиты.

## 3. Result

Вендорное ядро обновлено до HEAD AKS `cfe902c`, лаг `17 → 0`; полный набор тестов bb-plugin-aks и статические проверки — см. итоги прогонов ниже.

## 4. Self-check

- Цель: `vendor/aks-core.json source.sha == cfe902c…`, README синхронизированы, digest пересобран принятым механизмом.
- Тесты: targeted-тест проектного adopt зелёный; полный `npm test` — см. финальный отчёт/сообщение; `typecheck` и `build` зелёные.
- Риски: покрытие проектных тем теперь матчится по имени навыка, а не по описанию — навыки с несвязанным именем, но релевантным описанием больше не считаются покрытием (это осознанно, чтобы избежать ложных совпадений вроде `design-direction`).
