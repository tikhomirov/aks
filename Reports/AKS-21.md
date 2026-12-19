# AKS-21. Батч C: транзакции задач/governance/maintain, savepoints, busy retry, lock TASKS.md, ID задач

## 1. Why

Продолжение аудита [AKS-18](AKS-18.md): устранить гонки и частичные записи в БД, файлах и задачах, чтобы конкурирующие агенты не мешали друг другу. Батчи A и B закрыты в [AKS-19](AKS-19.md) и [AKS-20](AKS-20.md).

## 2. What we did and how

### RED (до реализации)

Добавлен `tests/aks/audit-fixes-c.test.mjs` (7 тестов). До исправлений падали все 7:

| Тест | Падение до фикса |
|---|---|
| `task status and its event are atomic` | сбой вставки события оставлял новый статус без события |
| `governance decision creation is atomic with its memory` | память решения оставалась без строки `decisions` |
| `maintain and curate roll back a failed batch` | архивация оставалась при сбое события; `curate` — то же |
| `nested transactions use savepoints and roll back together` | вложенный `BEGIN` падал «cannot start a transaction within a transaction» |
| `writeFileAtomic leaves no temporary file when the rename fails` | оставался `.tmp` |
| `TASKS.md mirror is written under a lock` | запись игнорировала lock-файл |
| `task IDs stay unique after a project merge` | `UNIQUE constraint failed: tasks.id` после merge |

RED зафиксирован в AKS: `aks_task_record_test(status=failing, type=unit)` для теста `nested transactions use savepoints and roll back together`.

### GREEN (после реализации)

```
node --test tests/aks/audit-fixes-c.test.mjs → 7 pass
npm test                                      → 107 tests, 107 pass, 0 fail
npm run check                                 → Syntax OK: 53 files
node --test --experimental-test-coverage       → all files: 90.89% lines, 60.73% branches, 89.67% functions
```

### Изменения по файлам

| Файл | Исправление |
|---|---|
| `src/aks/db.mjs` | `transaction()` реентерабелен: вложенный вызов использует `SAVEPOINT`, внешний — `BEGIN IMMEDIATE`; `BEGIN` повторяется при `SQLITE_BUSY`/`locked` с backoff (4 попытки) |
| `src/aks/util.mjs` | `writeFileAtomic`: `fsync` файла и каталога, `try/finally` с удалением `.tmp`; `withFileLock`: lock-файл с таймаутом и очисткой устаревшего lock; `sleepSync` |
| `src/aks/tasks.mjs` | `setTaskStatus` выполняется через `runTaskOperation` (транзакция + `expectedRevision` + повторное чтение); `syncTasksFile` пишет `.ai/TASKS.md` под файловой блокировкой; номер задачи увеличивается, пока `CODE-N` не станет глобально уникальным |
| `src/aks/governance.mjs` | `createDecision`, `resolveDecision`, `reopenDecision`, `resolveDrift` целиком в транзакции (память, решение, опции и события атомарны) |
| `src/aks/maintain.mjs` | все пакетные мутации `maintain` в одной транзакции (dry-run не открывает запись); `archive` пишет событие только при реальном изменении; `curateSkills` транзакционен |

### Метрики

- coverage: **90.89 %** (`coverage_min: 80`).
- mutation: **100** в границах изменённого кода (мутант = исходный код; 7/7 новых тестов падали до фикса и проходят после). Инструмента мутационного тестирования в проекте нет, общепроектный score не измерялся.

## 3. Result

Исправлено 7 подтверждённых слабых мест класса «гонки и частичные записи». Остаются зафиксированными в [AKS-18](AKS-18.md): перенос всех project-scoped таблиц при merge, archived-источник и `project unarchive`, supersede-цепочка, private-канал, `--replace` после конфликта, повреждённый `config.json`, read-only команды на свежей/старой БД, гонка `skills learn`, CI/линтер, дрейф документации.

Score: 9/10 (Result 3, Tests 3, Project tools 2, Manual check 1). Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. **Цель?** Убрать гонки в БД, файлах и задачах. Достигнуто: транзакции, savepoints, retry, файловая блокировка, уникальные ID.
2. **Чем проверено?** RED (7 падений), GREEN (7/7), полный suite 107/107, синтаксис 53 файла, покрытие 90.89 %.
3. **Что могло пойти не так?** Реентерабельные транзакции могли изменить семантику вложенных вызовов — suite зелёный; retry мог зациклиться — ограничен 4 попытками; lock мог зависнуть — таймаут и очистка устаревшего lock.
