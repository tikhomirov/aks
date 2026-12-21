# AKS-14. Опциональный семантический поиск и метрики памяти

## 1. Why

Нужно добавить опциональный semantic retrieval без обязательной сети и LLM, с настройками через API/BB, а также эвристические метрики памяти для облака и админки.

## 2. What we did and how

RED: `tests/aks/semantic.test.mjs` и `semantic-unit.test.mjs` падали до реализации; падение зафиксировано до старта.

GREEN:
- `schema.sql` — таблица `memory_embeddings`.
- `src/aks/semantic.mjs` — нормализация конфига, локальный провайдер `command`, `parseEmbedding`, `cosine`, `reindexEmbeddings`, `rankSemantic`, `memoryMetrics`.
- `src/aks/memory.mjs` — объединение FTS и cosine в `recall` при включённой настройке; при ошибке провайдера recall не ломается.
- `src/aks/cli.mjs` — `semantic status|reindex`, `memory metrics`.
- `src/aks/api.mjs` — `semanticStatus`, `semanticUpdate`, `semanticReindex`, `memoryMetrics`.
- `src/aks/db.mjs`, `src/aks/init.mjs` — объект настроек semantic с выключенным состоянием по умолчанию.
- `tests/aks/semantic-unit.test.mjs` — unit-тест хелперов.

Проверка: 77 pass, 0 fail; покрытие 90.42%; `npm run check` — Syntax OK: 46 files.

## 3. Result

Семантика выключена по умолчанию, включается настройкой; локальная команда строит векторы, recall находит семантические совпадения. API умеет читать/менять настройки и запускать reindex. Метрики памяти доступны для BB-облака. Ограничение: провайдер только локальная команда; sqlite-vec и встроенные модели не добавлялись как зависимость.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: opt-in семантика, API-настройки, метрики.
2. Проверено integration и unit тестами, полным прогоном 77 тестов, покрытием 90.42%, проверкой синтаксиса.
3. Риски: без команды/настройки поиск работает как раньше; ошибки эмбеддера изолированы; секреты не индексируются отдельно от редактируемой памяти.
