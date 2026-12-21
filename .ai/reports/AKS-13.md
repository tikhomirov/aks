# AKS-13. Стратегический контур: Strategy, Plan, Cycle и stop-rule

## 1. Why

Нужно закрепить роли стратега и планировщика, хранить стратегии, планы и циклы как объекты AKS и останавливать разработку по формальному критерию, а не по самоощущению агента.

## 2. What we did and how

RED: `tests/aks/strategy-loop.test.mjs` падал до реализации; падение зафиксировано до старта.

GREEN:
- `schema.sql` — таблицы `strategies`, `plans`, `cycles`.
- `src/aks/strategy.mjs` — создание и выборка стратегий/планов/циклов, `closeCycle` считает `metrics_delta`, `improvement`, `guardrail_violation`, `stop_reason`; `cycleStatus` рекомендует `stop` при исчерпании улучшений или нарушении guardrails.
- `src/aks/cli.mjs` — команды `strategy`, `plan`, `cycle`.
- `src/aks/tasks.mjs` — роли `strategist`, `planner`.
- `skills/internal/strategist/SKILL.md`, `skills/internal/planner/SKILL.md`.
- `tests/aks/strategy-loop-unit.test.mjs` — unit-тест stop-rule.

Проверка: 75 pass, 0 fail; покрытие 90.26%; `npm run check` — Syntax OK: 43 files.

## 3. Result

Стратегия, план и циклы работают через CLI и SQLite; stop-rule детерминирован; роли strategist/planner добавлены в задачи и skills. Ограничение: автоматической блокировки задач по открытым blocking-решениям пока нет; она вынесена в следующий срез.

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: стратегия → план → цикл → оценка → рекомендация остановки.
2. Проверено integration и unit тестами, полным прогоном 75 тестов, покрытием 90.26%, проверкой синтаксиса.
3. Риски: циклы без baseline используют предыдущую оценку; guardrails проверяются только по `key>=N`; все данные локальны, старые БД получают новые таблицы через `CREATE TABLE IF NOT EXISTS`.
