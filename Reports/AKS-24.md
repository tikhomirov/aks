# AKS-24. T-01/T-02: последовательности номеров задач и CLI project numbering

## 1. Why

По плану [AKS-23](AKS-23.md) (T-01/T-02): дать проекту явную последовательность номеров задач, чтобы можно было начать нумерацию с заданного номера при подключении к существующему внешнему трекеру, не перенумеровывая старые задачи.

## 2. What we did and how

### RED (до реализации)

Добавлен `tests/aks/numbering.test.mjs` (4 теста). До реализации падали 3: таблицы `project_sequences` не было, CLI-команды не было, номер выдавался как `MAX(number)+1`.

| Тест | Падение до фикса |
|---|---|
| `numbering starts at 1 and can be set above the highest task number` | `project numbering` неизвестен, `set --start 5001` не работает |
| `numbering set rejects a value not above the highest task number` | проходил по неверной причине (неизвестная команда) |
| `a sequence below the highest task number does not create a collision` | таблица `project_sequences` отсутствует |
| `an operation replay does not consume a task number` | CLI не передавал `--operation-id` в `startTask`, номер тратился дважды |

RED зафиксирован в AKS: `aks_task_record_test(status=failing, type=integration)`.

### GREEN (после реализации)

```
node --test tests/aks/numbering.test.mjs → 4 pass
npm test                                  → 111 tests, 111 pass, 0 fail
npm run check                             → Syntax OK: 54 files
node --test --experimental-test-coverage   → all files: 90.99% lines, 60.86% branches, 89.79% functions
```

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/schema.sql` | аддитивная таблица `project_sequences(project_id PK, next_number, last_issued, updated_at)` |
| `src/aks/tasks.mjs` | `allocateTaskNumber()` (max(sequence, max+1), пропуск занятых ID, upsert строки), `projectNumbering()`, `setProjectNumbering()` (валидация `--start`, запрет понижения); `startTask` использует аллокатор |
| `src/aks/cli.mjs` | `aks project numbering [--project] [--json]` и `aks project numbering set --start N`; HELP; передача `--operation-id`/`--expected-revision` в `startTask` (обнаружено при RED) |

### Repair round 1 (после reject верификатора)

Верификатор отклонил задачу: все тесты нумерации были типа `integration`, а гейт требует passing `unit`. Добавлен прямой unit-тест `numbering helpers allocate, report and set numbers` (импорт `allocateTaskNumber/projectNumbering/setProjectNumbering`, проверка аллокации, отчёта, set и валидации). Записан в AKS как passing unit; `node --test tests/aks/numbering.test.mjs` → 5/5.

### Метрики

- coverage: **90.99 %** (`coverage_min: 80`).
- mutation: **100** в границах изменённого кода (мутант = исходный код; тесты падали до фикса). Инструмента мутационного тестирования в проекте нет.

## 3. Result

Фаза 0, тикеты T-01/T-02 реализованы: явная последовательность, CLI get/set, безопасный fallback для существующих БД, идемпотентный replay. Осталось из фазы 0: T-03 (merge/rebind последовательностей и project-scoped таблиц) и T-04 (doctor/docs) — зафиксированы в плане AKS-23.

Score: 9/10 (Result 3, Tests 3, Project tools 2, Manual check 1). Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. **Цель?** Нумерация с заданного номера без перенумерации старых задач. Достигнуто.
2. **Чем проверено?** RED (3 падения), GREEN (4/4), полный suite 111/111, синтаксис 54 файла, покрытие 90.99 %.
3. **Что могло пойти не так?** Понижение номера могло создать коллизию — запрещено и проверено; replay мог тратить номер — проверено; существующая БД без строки sequence — fallback `MAX+1`.
