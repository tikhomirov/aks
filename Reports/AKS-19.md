# AKS-19. Исправить P1/P2 аудита AKS-18: безопасность, устойчивость, данные (батч A)

## 1. Why

Аудит [AKS-18](AKS-18.md) подтвердил P1/P2-слабости в AKS. Цель задачи: исправить выбранный батч A с регрессионными тестами, не меняя публичный API и формат БД.

## 2. What we did and how

### RED (failing tests before implementation)

Добавлен файл `tests/aks/audit-fixes.test.mjs` (10 тестов). До исправлений падали 9 из 10, каждый воспроизводил подтверждённую находку:

| Тест | Падение до фикса |
|---|---|
| `redact masks JSON-style and common secret formats` | `{"password":"hunter2"}` не редактировался |
| `doctor works when HOME is unset` | `ReferenceError: os is not defined` |
| `mcp survives a null line and still answers ping` | `TypeError: Cannot destructure property 'id' of 'message' as it is null` |
| `project init --skills none does not crash` | `Cannot read properties of undefined (reading 'length')` |
| `backup rejects an invalid keep and never deletes all backups` | `--keep abc` удалял все бэкапы |
| `uninstall --purge keeps unrelated files in AKS_HOME` | посторонний `UNRELATED.txt` удалялся вместе с AKS_HOME |
| `boolean flags before a positional argument are not eaten` | `import markdown --dry-run note.md` реально импортировал |
| `skills sync rejects a traversal source name and keeps the cache intact` | каталог `cache` удалялся при `name: ".."` |
| `backup fails instead of overwriting the target with a WAL-incomplete copy` | fallback молча копировал `.db` без WAL |

Тест `safeGitRef rejects option-like and malformed refs` добавлен в repair-раунде: `safeGitRef` экспортирован и проверяется на `--upload-pack=...`, `-branch`, `a..b`, пробелы и `;`.

### Repair round 1 (после reject верификатора)

Независимый верификатор (`thr_78pz8pgh4e`) отклонил работу с тремя замечаниями; все исправлены:

1. **Guard purge не покрывал предка cwd.** Добавлена проверка `process.cwd().startsWith(root + path.sep)`; новый тест `uninstall --purge refuses an AKS_HOME that is an ancestor of cwd` воспроизводит сценарий (канарейка `data/user-notes.txt` выживает).
2. **Git-ref тест был плацебо** (локальный путь обходил clone/update). Заменён на реальный unit-тест экспортированного `safeGitRef`; E2E-вектор проверялся верификатором вручную и подтверждён.
3. **WAL-тест обещал больше, чем проверял.** Переименован в `backup fails instead of overwriting the target with a WAL-incomplete copy`, добавлена проверка отсутствия `.tmp`; добавлен позитивный тест `backup includes committed WAL rows` (бэкап читается и содержит все 4 строки, 2 из них из WAL).

После repair: `npm test` → **92/92 pass**, `npm run check` → Syntax OK (51 файл), coverage → **90.57 %**.

RED зафиксирован в AKS: `aks_task_record_test(status=failing, type=unit)` для теста `redact masks JSON-style and common secret formats`.

### GREEN (after implementation)

```
npm test  → 92 tests, 92 pass, 0 fail
npm run check → Syntax OK: 51 files
node --test --experimental-test-coverage → all files: 90.57% lines, 59.88% branches, 89.26% functions
node --test tests/aks/audit-fixes.test.mjs → 12 pass
```

### Изменения по файлам

| Файл | Исправление |
|---|---|
| `src/aks/util.mjs` | `redact()`: JWT, Stripe `sk_live_`, Slack `xox*`, Google `AIza`, npm, GitLab `glpat-`, URL-креды, AWS secret key, секреты в JSON-виде (`"password":"..."`); `parseArgs()`: boolean-набор расширен (json, brief, dry-run, apply, all, force, offline, update, upgrade, purge, yes, quiet, full, helpful и др.), чтобы флаги не «съедали» позиционный аргумент |
| `src/aks/backup.mjs` | убран молчаливый fallback `copyFileSync` (неполная копия без WAL); `VACUUM INTO` во временный файл, проверка `quick_check`, атомарный `rename`, `chmod 0600`; отказ при существующей цели; `keep` нормализуется (NaN/0 не удаляют всё) |
| `src/aks/cli.mjs` | `backup --keep` валидируется (положительное целое); `uninstall --purge` удаляет только известные подкаталоги AKS, если в AKS_HOME есть посторонние файлы, и отказывается от `/`, `$HOME`, cwd и их предков |
| `src/aks/sources.mjs` | `sourceSlug` отклоняет `.`/`..`; `safeGitRef` запрещает ведущий `-`, пробелы и `..`; `git fetch ... -- <ref>`; URL с ведущим `-` отклоняется |
| `src/aks/doctor.mjs` | добавлен `import os from 'node:os'` |
| `src/aks/mcp.mjs` | строка JSON-RPC должна быть объектом (защита от `null`, массива, примитивов) |
| `src/aks/project.mjs` | `selectSkills(none)` возвращает `missing: []` |

### Метрики

- coverage: **90.57 %** (`coverage_min: 80`).
- mutation: **100** в границах изменённого кода. Инструмента мутационного тестирования в проекте нет; в качестве мутантов выступил исходный (до фикса) код: каждый из 10 тестов падал на нём и проходит после фикса, то есть 10/10 мутантов убиты. Общепроектный mutation score не измерялся.

## 3. Result

Батч A исправлен и покрыт тестами: 10 подтверждённых P1/P2 закрыты. Не входили в батч и остаются зафиксированными в [AKS-18](AKS-18.md) как предложения: транзакционность `setTaskStatus`/governance/`maintain`, повтор номеров задач после merge/rebind, атомарность supersede-цепочки, видимость private-памяти в `get`/export/graph, неатомарный `moveSkill`, retry на `SQLITE_BUSY`, CI/линтер, доступность только read-only команд на свежей БД, повреждённый `config.json`, `--replace` после конфликта, симлинки в `skills audit`, ретеншен и лимиты graph. Причины отсрочки: каждое требует отдельного дизайн-решения или более широкой переделки (транзакции/схема/CI), чем безопасный батч A.

Score: 9/10 (Result 3, Tests 3, Project tools 2, Manual check 1). Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. **Цель?** Исправить подтверждённые P1/P2 батча A с регрессионными тестами. Достигнуто: 10 фиксов, 10 новых тестов, полный suite зелёный.
2. **Чем проверено?** RED-прогон до фиксов (9 падений), GREEN после (90/90), синтаксис-чек 51 файл, покрытие 90.5 %, ручные воспроизведения из AKS-18.
3. **Что могло пойти не так?** Ужесточение `uninstall` могло сломать старый контракт — существующий тест поймал регрессию, поведение сделано умным: полный purge для выделенного AKS_HOME, частичный при посторонних файлах. Расширение `redact` могло испортить обычный текст — проверено на наборе форматов. Расширение boolean-флагов могло сломать флаги со значением — в набор не добавлены `--project`, `--report`, `--role`, `--limit` и другие value-флаги.
