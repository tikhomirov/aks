# AKS-25. T-03: merge/rebind project-scoped данных и последовательностей, project unarchive

## 1. Why

По плану [AKS-23](AKS-23.md), тикет T-03: при слиянии/перепривязке проектов переносить не только memory/tasks/bindings, но и все project-scoped таблицы, а `project_sequences` объединять монотонно (без потери и без отката нумерации). Dry-run должен показывать план, ничего не меняя. Слитый источник должен снова стать рабочим после `project unarchive`.

## 2. What we did and how

### RED (до реализации)

Зафиксирован падающий integration-тест `project merge moves project-scoped data and keeps numbering monotonic` (`aks_task_record_test(status=failing, type=integration)`): до реализации merge не переносил `strategies`/`decisions`/`project_skills`, не объединял `project_sequences`, а команды `project unarchive` не было.

К моменту старта implementer'а рабочее дерево уже содержало реализацию, поэтому RED повторно не воспроизводился (реализацию не откатывали). GREEN подтверждён полным прогоном.

### GREEN (после реализации)

```
node --test tests/aks/project-merge.test.mjs → 4 pass, 0 fail
npm test                                    → 116 tests, 116 pass, 0 fail
npm run check                               → Syntax OK: 55 files
node --test --experimental-test-coverage     → all files: 91.11 % lines
```

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/project.mjs` | `PROJECT_SCOPED_TABLES` (`strategies`, `plans`, `cycles`, `decisions`, `drift_reports`, `memory_conflicts`) + `project_skills`; `tableExists`, `projectScopedCounts`, `moveProjectScoped`; `sequencePlan`/`applySequenceMerge` (next = max(source, target, MAX(number)+1), source-строка удаляется); `unarchiveProject`. `mergeProjects` и `rebindIntegrationProject` кладут `scoped` и `sequence` в план dry-run, а перенос/слияние делают только в одной транзакции. Rebind проверяет конфликты имён project skills. History: перенос `turns` и `sessions` с warning вместо падения. |
| `src/aks/cli.mjs` | `aks project unarchive <id|code>` + help. |
| `tests/aks/project-merge.test.mjs` | 4 теста: merge переносит scoped-данные и монотонную последовательность; dry-run ничего не меняет; unarchive возвращает источник в работу; rebind переносит skills и сливает sequences; unit-тест `mergeProjects`/`unarchiveProject`. |

### Замечание по состоянию дерева

В handoff было указано `112 pass, 3 fail`, но на моём старте полный suite уже проходил (`115/115`, повторено дважды). Регрессий от переноса таблиц не обнаружено. Убран дубликат helper'а `hasProjectArchivedColumn` (используется существующий `hasArchivedColumn`) и добавлен прямой unit-тест новых функций, т.к. TDD-гейт требует passing `unit`, а записанный RED-тест — integration.

### Метрики

- coverage: **91.11 %** (`coverage_min: 80`).
- mutation: не измерялся — в проекте нет мутационного инструмента; `mutation_score` не входит в `quality_gates` закрытия.

## 3. Result

T-03 реализован: merge/rebind переносят все project-scoped таблицы и монотонно объединяют последовательности в одной транзакции, dry-run только планирует, `project unarchive` возвращает источник в работу. Осталось: T-04 (doctor/docs) по плану AKS-23.

Score: 9/10 (Result 4, Tests 2, Project tools 2, Manual check 1). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Перенос scoped-данных и последовательностей при merge/rebind, безопасный dry-run, unarchive. Достигнуто.
2. **Чем проверено?** `project-merge.test.mjs` 4/4, полный `npm test` 116/116, `npm run check` Syntax OK, покрытие 91.11 %.
3. **Что могло пойти не так?** Коллизия sequence откатила бы нумерацию — берётся максимум из source/target/MAX(number)+1; конфликт skills создал бы нарушение UNIQUE — проверяется в плане; dry-run мог что-то изменить — проверено чтением БД; старые схемы без таблиц/колонок — `tableExists`/`hasArchivedColumn`; история без `sessions` больше не валит merge — warning.
