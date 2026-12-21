# AKS-10. Захваты памяти: claims и защита от параллельной перезаписи

## 1. Why

Нужно защитить общую память от одновременной перезаписи: агент берёт lease на запись, другой агент получает конфликт, а истёкший lease можно перехватить. Успех — чужой claim блокирует `remember --replace`, release доступен владельцу/force, истёкший claim перехватывается, старые тесты проходят.

## 2. What we did and how

RED: добавлены `tests/aks/memory-claims.test.mjs` и `tests/aks/memory-claims-unit.test.mjs`; до реализации оба падали (функции claim/release и CLI-команды отсутствовали), падение зафиксировано в AKS до старта.

GREEN:
- `src/aks/schema.sql` — таблица `memory_claims` (active/released/expired, expires_at, индексы).
- `src/aks/memory.mjs` — `activeClaim`, `claimMemory` (claimed/renewed/conflict, TTL), `releaseMemory` (released/conflict/none/expired, force), проверка активного claim в ветке `remember --replace`.
- `src/aks/cli.mjs` — `aks claim`, `aks release`, коды возврата 2 для конфликтов.
- `src/aks/api.mjs` — методы `claim` и `release`.
- `src/aks/maintain.mjs` — очистка истёкших claim (`claimsExpired`).
- `docs/aks.md` — описание lease.

Проверка: `npm test` — 70 pass, 0 fail; покрытие 90.06%; `npm run check` — Syntax OK: 35 files.

## 3. Result

Агенты могут брать и отпускать lease на память; чужая перезапись заблокирована до release или истечения TTL. Ограничение: распределённые блокировки между хостами не поддерживаются (один SQLite-хост).

Score: 8/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: claim, renew, conflict, release, force и истечение работают.
2. Проверено integration и unit тестами, полным прогоном 70 тестов, покрытием 90.06% и проверкой синтаксиса.
3. Риски: старые БД получают таблицу через `CREATE TABLE IF NOT EXISTS`; истёкшие claim не блокируют запись и чистятся `maintain`; обратная совместимость подтверждена существующими тестами.
