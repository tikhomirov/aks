# AKS-17. Нормализация legacy ISO-дат в Graph API

## 1. Why

На реальной базе у старой задачи `updated_at` хранился ISO-строкой, из-за чего Graph RPC падал с `rpc output validation failed`.

## 2. What we did and how

RED: реальный `aks graph` содержал строку в `updated_at`; добавленная проверка в `graph-unit.test.mjs` воспроизводит кейс.

GREEN:
- `src/aks/graph.mjs` — `toTimestamp` нормализует числовые, строковые числовые и ISO-даты в миллисекунды/null для всех узлов графа (память, задачи, навыки, стратегии, планы, циклы, агенты).
- `tests/aks/graph-unit.test.mjs` — тест на задачу с ISO-датами.

Проверка: 80 тестов pass, покрытие 90.04%, `npm run check` OK; live `aks graph --status active` не содержит строковых дат.

## 3. Result

Graph API снова проходит RPC-валидацию на реальной базе; облако загружается.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: ISO-даты нормализованы.
2. Проверено unit-тестом, полным прогоном 80 тестов, живым выводом `aks graph`.
3. Риски: даты приводятся к number/null; нечисловые невалидные значения становятся null.
