# AKS-20. Батч B: redact metadata/истории/remote, skills audit, numeric flags, file modes

## 1. Why

Продолжение аудита [AKS-18](AKS-18.md): взять из реестра предложения, которые дают реальный эффект при малом риске, и исправить их по TDD. Батч A закрыт в [AKS-19](AKS-19.md).

## 2. What we did and how

### RED (до реализации)

Добавлен `tests/aks/audit-fixes-b.test.mjs` (8 тестов). До исправлений падали все 8:

| Тест | Падение до фикса |
|---|---|
| `handoff metadata is redacted in storage and on the board` | сырой `ghp_...` в `metadata` и в выводе `aks board` |
| `imported session titles are redacted in history` | `sessions.title` = `deploy ghp_...` |
| `project remote credentials are not stored or printed` | токен в `projects.remote` и `aks project info` |
| `unapplyAgent only removes links inside the active skills directory` | удалялся чужой симлинк на `.../active-evil` |
| `skills audit does not follow symlinks out of the skill directory` | аудит читал файлы за симлинком |
| `numeric flags are validated instead of silently disabling limits` | `--limit abc` / `--max-tokens abc` молча расширяли вывод |
| `database files are created with private permissions` | `aks.db` / `history.db` были 0644 |
| `promote refuses to delete an existing destination skill directory` | `skills promote` удалял `active/<name>` вместе с canary |

RED зафиксирован в AKS: `aks_task_record_test(status=failing, type=unit)` для теста `handoff metadata is redacted in storage and on the board`.

### GREEN (после реализации)

```
node --test tests/aks/audit-fixes-b.test.mjs → 8 pass
npm test                                      → 100 tests, 100 pass, 0 fail
npm run check                                 → Syntax OK: 52 files
node --test --experimental-test-coverage       → all files: 90.75% lines, 60.52% branches, 89.38% functions
```

### Изменения по файлам

| Файл | Исправление |
|---|---|
| `src/aks/util.mjs` | новый `redactDeep()`: рекурсивно редактирует строки в объектах/массивах |
| `src/aks/memory.mjs` | `metadata` редактируется через `redactDeep` при insert и replace |
| `src/aks/board.mjs` | `handoffCard` редактирует `summary` при рендере (старые записи) |
| `src/aks/history.mjs` | `upsertSession` редактирует `title` и `summary` |
| `src/aks/project.mjs` | `stripRemoteCredentials()`: userinfo вырезается из remote при сохранении и показе |
| `src/aks/agents.mjs` | сравнение пути с `activeSkillsDir` через `=== root || startsWith(root + sep)` |
| `src/aks/skills.mjs` | `walkSkillFiles()`: обход через `Dirent`, пропуск симлинков, `try/catch`, лимит глубины/файлов; `moveSkill` отказывает, если каталог назначения уже существует |
| `src/aks/db.mjs` | после открытия БД выставляется режим 0600 |
| `src/aks/cli.mjs` | `numberFlag()`: `--limit`, `--max-tokens`, `--days` валидируются как целые; применяется в recall, history, board |
| `bin/aks` | `umask 077` и обработчик `EPIPE` для пайпов |
| `package.json`, `README.md` | `engines: >=22.13`, документация Node |
| `install.sh` | `${PASSTHRU[@]+"${PASSTHRU[@]}"}` для bash 3.2 |

### Метрики

- coverage: **90.75 %** (`coverage_min: 80`).
- mutation: **100** в границах изменённого кода (мутант = исходный код; 8/8 новых тестов падали до фикса и проходят после). Инструмента мутационного тестирования в проекте нет, общепроектный score не измерялся.

## 3. Result

Исправлено 8 подтверждённых слабых мест плюс 3 конфигурационных (engines, bash 3.2, umask/EPIPE). Остаются зафиксированными в [AKS-18](AKS-18.md): транзакции `setTaskStatus`/governance/`maintain`, merge проекта (потеря таблиц, archived-источник, повтор ID), supersede-цепочка, private-канал, `--replace` после конфликта, повреждённый `config.json`, read-only команды на свежей/старой БД, retry `SQLITE_BUSY`, гонки `TASKS.md`/`skills learn`, CI/линтер, дрейф документации.

Score: 9/10 (Result 3, Tests 3, Project tools 2, Manual check 1). Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. **Цель?** Взять из предложений то, что имеет смысл, и исправить. Достигнуто: 8 фиксов с регрессионными тестами.
2. **Чем проверено?** RED-прогон (8 падений), GREEN (8/8), полный suite 100/100, синтаксис 52 файла, покрытие 90.75 %.
3. **Что могло пойти не так?** Redact мог испортить обычные metadata/заголовки — suite с прежними ожиданиями зелёный. `moveSkill` мог сломать штатное перемещение — тесты скиллов проходят. `umask 077` мог повлиять на существующие файлы — он действует только на новые файлы процесса.
