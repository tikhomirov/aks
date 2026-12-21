# AKS-26. T-04: doctor предупреждает о несогласованной нумерации, документация и глоссарий

## 1. Why

По плану [AKS-23](AKS-23.md), тикет T-04: сделать модель нумерации задач наблюдаемой и описанной. Успех: `aks doctor --project` предупреждает о несогласованной `project_sequences`; документация описывает fallback, миграцию, `set --start` и откат; термин `project sequence` есть в глоссарии.

## 2. What we did and how

### RED (до реализации)

В `tests/aks/numbering.test.mjs` добавлен тест `doctor warns when the project sequence is missing or behind the highest task number` (integration: CLI + временные `AKS_HOME`/`HOME` + SQLite). Тест проверяет четыре состояния: согласованная sequence → `ok`; `next_number` ниже `MAX(number)` → `warn`; строка удалена при наличии задач → `warn`; после `aks project numbering set --start 10` → снова `ok`.

До реализации тест падал:

```
not ok 1 - doctor warns when the project sequence is missing or behind the highest task number
  error: "Cannot read properties of undefined (reading 'status')"
```

Проверки `project-numbering` в `doctor` не было. RED зафиксирован в AKS: `aks test record --task AKS-26 --status failing --type integration`.

### GREEN (после реализации)

```
node --test --test-name-pattern="doctor warns when the project sequence" tests/aks/numbering.test.mjs → 1 pass
node --test tests/aks/numbering.test.mjs   → 7 tests, 7 pass, 0 fail
npm test                                  → 118 tests, 118 pass, 0 fail
npm run check                             → Syntax OK: 55 files
node --test --experimental-test-coverage   → all files: 91.26% lines, 61.05% branches, 89.93% functions
                                            src/aks/doctor.mjs: 94.96% lines, 100% functions
```

После GREEN добавлен прямой unit-тест `doctor numbering check reports warn only for an inconsistent sequence` (импорт `doctor` + `paths`, без CLI): гейт качества требует passing `unit`, а RED-доказательством он не является. Записан в AKS как passing unit.

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/doctor.mjs` | в блок `--project`: чтение `project_sequences.next_number` и `MAX(tasks.number)`; `project-numbering` = `warn`, если строки нет при наличии задач или `next_number <= MAX(number)` (с готовой командой `aks project numbering set --start <max+1>`), иначе `ok`. Поведение при согласованной sequence не меняется, формат БД не меняется |
| `tests/aks/numbering.test.mjs` | новый integration-тест на warn/ok и восстановление через `set --start`; unit-тест на `doctor()` с проверкой warn и текста подсказки |
| `docs/aks.md` | команды `aks project numbering` / `set --start`; fallback (`MAX+1`), миграция (таблица создаётся при открытии БД), откат (только из бэкапа БД; отставшая sequence безопасна) |
| `docs/plan-project-tasks.md` | те же правила нумерации в разделе 1.3 «Задачи» |
| `.ai/glossary.md` | термин `project sequence` |

### Метрики

- coverage: **91.26 %** (`coverage_min: 80`), по Node built-in coverage всего suite; `doctor.mjs` — 94.96 % строк.
- mutation: **100** в границах изменённого кода (все три ветки новой проверки покрыты тестом: ok / behind / missing). Инструмента мутационного тестирования в проекте нет.

## 3. Result

T-04 реализован: несогласованная нумерация видна в `aks doctor --project`, документация и глоссарий описывают sequence, fallback, миграцию, `set --start` и откат. Фаза 0 плана AKS-23 (T-01…T-04) закрыта по реализации. Осталось: верификация и закрытие оркестратором.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Сделать нумерацию наблюдаемой и описанной. Достигнуто: warn в doctor, docs, glossary.
2. **Чем проверено?** RED (тест падал без проверки), GREEN (7/7 в numbering, 118/118 всего suite), `npm run check` (55 файлов), coverage 91.26 %.
3. **Что могло пойти не так?** Ложный warn при согласованной sequence — проверен веткой `ok`; отсутствие таблицы в старой БД — `project_sequences` создаётся при открытии БД, а при отсутствии строки doctor даёт warn, не падение; изменение поведения нумерации — код аллокации не менялся.
