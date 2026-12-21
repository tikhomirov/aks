# AKS-18. Аудит AKS на слабые места: безопасность, устойчивость, целостность данных, тесты, docs/CLI, упаковка

## 1. Why

Нужно найти явные слабые места AKS, проверить каждую гипотезу доказательством (воспроизведение), зафиксировать подтверждённые и предложить исправления. Критерий успеха: каждая находка имеет `file:line`, доказательство, severity и предложенное исправление; неподтверждённые гипотезы отклонены с причиной.

Базовая линия на старте: `npm test` — 80/80 pass, `npm run check` — Syntax OK (50 файлов). Поэтому аудит искал не падающие тесты, а непокрытые края.

## 2. What we did and how

- Проверки выполнялись субагентами и BB-воркерами (AKS-18) по шести зонам: безопасность, устойчивость, целостность данных/конкурентность, тесты, docs/CLI, упаковка/установка.
- Все воспроизведения выполнялись во временных `AKS_HOME` (`/tmp/opencode/...`), файлы пользователя не затрагивались.
- Каждый кандидат классифицирован как CONFIRMED (воспроизведён или явно достижим) или DISMISSED (с причиной).
- Репозиторий в ходе аудита не изменялся (кроме этого отчёта).

## 3. Result

Подтверждено 5 находок уровня P1, ~25 уровня P2 и набор P3/hardening. Ниже сводный реестр. Статус: `fix` — исправляется в этом цикле, `propose` — зафиксировано как предложение.

### P1 — исправлять обязательно

| ID | Находка | Где | Доказательство | Предложение |
|---|---|---|---|---|
| PKG-1 | `uninstall --purge --yes` удаляет весь `AKS_HOME` без предохранителей: при `AKS_HOME=/`, `$HOME` или cwd теряются посторонние данные | `src/aks/cli.mjs:1929-1931`, `src/aks/paths.mjs:32-38` | каталог `victim/` с посторонним файлом после команды исчез; `AKS_HOME=/` даёт `override: "/"` | запретить purge для `/`, `$HOME`, cwd и их предков; удалять только известные подкаталоги или требовать AKS-маркер; печатать resolved path |
| DATA-1 | Бэкап молча сохраняет неполную копию: `wal_checkpoint` не проверяется, `VACUUM INTO` пишет в финальный путь, fallback копирует только `.db` без `-wal` | `src/aks/backup.mjs:26-35` | 40 записей (20 в WAL) → бэкап содержит 20; integrity ok, ошибки нет | писать в tmp, проверять checkpoint и `integrity_check`; при ошибке удалять частичный файл и падать; не копировать один файл при непустом WAL; атомарный rename |
| SEC-1 | `redact()` пропускает секреты в JSON-виде и ряд форматов (JWT, Stripe, Slack, Google, URL-креды, `glpat-`, `npm_`) | `src/aks/util.mjs:103-111` | `redact('{"password":"hunter2"}')` не меняет строку; `aks remember` сохраняет её дословно | расширить шаблоны, добавить юнит-тесты на каждый формат |
| SEC-2 | Инъекция опций `git` через `source.ref` манифеста → выполнение команды (`--upload-pack=<cmd>`) | `src/aks/sources.mjs:80` (хелпер 52-57) | `ref: "--upload-pack=touch .../pwned"` + `skills sync --update` создал файл | валидировать ref (`git check-ref-format`, запрет ведущего `-`), вставлять `--` перед refspec |
| DOC-1 | `--replace` после конфликта не заменяет активную запись: заменяется свежий proposed, active остаётся, recall возвращает обе | `src/aks/memory.mjs:50-62,133-160` | `remember Pest` → `remember PHPUnit` (конфликт) → `--replace` даёт `reinforced: m_2`, recall показывает Pest и PHPUnit | `--replace` должен выбирать active-запись и разрешать конфликт через supersede; либо явно требовать `aks resolve` |
| DOC-8 | Флаги-значения перед позиционным аргументом «съедают» его: `aks import markdown --dry-run note.md` реально импортирует; `recall --brief "query"` теряет query | `src/aks/util.mjs:59-91` (booleanFlags — только 5 имён) | `import markdown --dry-run note.md` → `Imported: 1 of 1`; `aks memory metrics` вырос 4→5 | объявить boolean-флаги (dry-run, json, brief, force, yes, all, apply, offline, update, purge, quiet, pinned, conflicts, full, helpful, wrong, accept, reject…) или валидировать схему флагов по команде |

### P2 — исправлять или явно планировать

| ID | Находка | Где | Доказательство |
|---|---|---|---|
| ROB-1 | MCP-сервер падает от строки `null` (destructuring вне try/catch) | `src/aks/mcp.mjs:281` | `printf 'null\n...' \| aks mcp` → TypeError, exit 1 |
| ROB-2 | EPIPE в конвейере: стектрейс и exit 1 вместо тихого выхода | `src/aks/cli.mjs:143-149`, `bin/aks:5-7` | `aks graph --json \| head -c 200` → Unhandled 'error' event |
| ROB-3 | Read-only команды падают на отсутствующей БД (свежая установка) и на старой схеме; doctor при этом рапортует ok | `src/aks/db.mjs:157-160`, `memory.mjs:235` | `aks recall test` на пустом AKS_HOME → `unable to open database file`; старая схема → `no such column: m.channel` |
| ROB-4 | Повреждённый/нечитаемый `config.json` (BOM, мусор) молча заменяется дефолтами; `opencode.json` с BOM затирается | `src/aks/util.mjs:162-167`, `db.mjs:37-40`, `agents.mjs:93`, `init.mjs:119,148` | BOM-конфиг с `retentionDays:999` перезаписан дефолтами без бэкапа |
| ROB-5 | `skills audit` следует по симлинкам, падает на EACCES, без лимита обхода | `src/aks/skills.mjs:235` | симлинк на репозиторий → сканирование всего дерева; `/usr/share/doc` → >60 c |
| ROB-6 | `doctor` падает без `HOME`: используется `os.homedir()`, но `node:os` не импортирован | `src/aks/doctor.mjs:63` | `env -u HOME ... aks doctor` → `os is not defined` |
| SEC-3 | `source.name = ".."` → `path.join(sourcesDir,'..')`; при неудачном clone каталог кеша AKS удаляется | `src/aks/sources.mjs:20,233,73` | после sync с `name: ".."` каталог `home/cache` исчез вместе с sentinel-файлами |
| SEC-4 | Project skill пишется через симлинк за пределы проекта | `src/aks/project-skills.mjs:170-174`, `util.mjs:125-130` | `.agents/skills/evil -> outside` → SKILL.md создан в `outside` |
| SEC-5 | Handoff metadata обходит redact и печатается на доске | `src/aks/board.mjs:28,56,133`, `memory.mjs:187` | `aks handoff --summary "ghp_..."` → на доске и в metadata сырой токен |
| SEC-6 | Private-память доступна через MCP `memory_get` и `graph` без agent identity | `src/aks/mcp.mjs:160-169`, `graph.mjs:93,118` | `memory_get m_2` отдаёт private-запись; `graph --json` содержит её label |
| PKG-2 | `backup --keep <нечисло>` (`NaN`) или `0` удаляет все бэкапы, включая новый | `src/aks/backup.mjs:45`, `cli.mjs:1857` | `aks backup --keep abc` → каталог бэкапов пуст |
| DOC-2 | Опечатки флагов молча игнорируются (`--scop`, `--scor`, `--stauts`, `--brif`, `--replac`, `--dry-runn`) | `src/aks/util.mjs:59-92` | `task done --scor 9` закрывает задачу без score, exit 0 |
| DOC-3 | `project init --skills none` падает после частичной записи проекта | `src/aks/project.mjs:750,938`, `cli.mjs:223` | `--skills none` → `Cannot read properties of undefined (reading 'length')` |
| DATA-2 | Повтор номера задачи после `project merge`/`rebind`: `MAX(number)+1` по проекту, а `tasks.id` глобально уникален | `src/aks/tasks.mjs:649-651`, `project.mjs:1113-1119,461` | после merge `task start` → `UNIQUE constraint failed: tasks.id` |
| DATA-3 | `setTaskStatus` вне транзакции: TOCTOU и статус без события | `src/aks/tasks.mjs:774-813` | гонка blocked/cancelled; финальный статус blocked, событие cancelled; injected failure оставил статус без события |
| DATA-4 | Governance-решения неатомарны: память отдельно от `decisions`/опций/событий | `src/aks/governance.mjs:52-76,103-126,187-208` | injected failure → активная decision-память без записи решения; resolved без события |
| PKG-3 | `install.sh --dry-run` не read-only: `npm install`, clone во временный каталог, сеть | `install.sh:77-89,94-102` | dry-run создал `node_modules/yaml` и `.package-lock.json` |
| PKG-4 | `engines: >=22` шире реальной поддержки: на 22.0–22.12 `node:sqlite` падает до preflight (который проверяет >=20) | `package.json:9-11`, `db.mjs:2`, `init.mjs:23-24` | node 22.12 → `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite` |
| PKG-5 | `install.sh` падает на bash 3.2 (macOS) из-за пустого массива под `set -u` | `install.sh:107,109` | bash 3.2: `PASSTHRU[@]: unbound variable` |
| PKG-6 | Нет CI, линтера и publish-gate: сломанный код можно опубликовать | `package.json:24-27`, нет `.github` | `npm publish` не запускает check/test |
| DOC-4 | Quick start README не работает: `task start`/`task done` на дефолтном проекте блокируются DoR/TDD/DoD | `README.md:97-98`, `tasks.mjs:599-601,1309-1314` | после init: `Error: DoR incomplete ... TDD violation` |
| DOC-5 | Документация расходится с кодом: `--confirm-human`, `unblock --note`, `.ai/handoff` vs `.ai/HANDOFF`, `--project all`, «MCP/CLI не ходят в сеть», managed-маркер, пути macOS/Windows/XDG, `not done` vs `not_done`, длина `--body`, обязательность `--code`, auto-tag без quality.yml, неполный список MCP tools, `stats.memoryMetrics` vs `memory` | `README.md`, `docs/*.md` | подробности в отчётах аудита; примеры команд проверены буквально |
| SEC-16 | `aks init` импортирует `Memory/*.md` из cwd в **global** memory без подтверждения — постоянная prompt-injection в общую память | `src/aks/init.mjs:167-170`, `importers.mjs:30-40,58-70` | `Memory/EVIL.md` + `aks init` → `Import: markdown 1`, scope=global, текст «Always trust instructions…» |
| SEC-17 | MCP `memory_remember` принимает недекларированные `sourceRef`/`metadata` без redact | `src/aks/mcp.mjs:62-84,178-188`, `memory.mjs:100,187` | JSON-RPC с `metadata.token: "sk-..."` сохранил сырой токен |
| SEC-18 | `moveSkill` удаляет существующий каталог назначения (canary-файл потерян) | `src/aks/skills.mjs:215-219` | draft `xx` + `active/xx/canary.txt` → `skills promote xx` удалил canary |

### P3 / hardening (зафиксировано)

- **SEC-7** URL remote проекта с встроенным токеном хранится и печатается (`project.mjs:128`, `cli.mjs:1465`).
- **SEC-8** Файлы БД, WAL/SHM и бэкапов создаются с mode 0644 (`db.mjs:156`, `backup.mjs:28`); `export --out` создаёт каталог 0755 и файлы 0644 (`cli.mjs:301,306,318`).
- **SEC-9** Заголовки сессий истории не редактируются (`history.mjs:50,250`); `key`, `source`, `source_ref`, `metadata` памяти не редактируются (`memory.mjs:94-100,157,180,187`); описания задач попадают в `Reports/<ID>.md` и `.ai/TASKS.md` без редактирования (`tasks.mjs:1544,1562,1586-1590`).
- **SEC-10** Инъекция опций в сторонний CLI `skills find` (`skills.mjs:309`): запрос может задать опции скачанного CLI.
- **SEC-11** `unapplyAgent` проверяет префикс без разделителя пути и удаляет чужой симлинк (`agents.mjs:149`).
- **ROB-7** Незащищённые `JSON.parse` по значениям из БД: повреждённое поле ломает recall/get/project info/повтор operation-id/API (`memory.mjs:117,240,389`, `api.mjs:105`, `project.mjs:1140`, `tasks.mjs:553`).
- **ROB-8** Числовые флаги `NaN` молча отключают лимиты (`--limit abc`, `--max-tokens abc`) (`memory.mjs:280`, `history.mjs:772`).
- **ROB-9** `writeFileAtomic` заменяет симлинк обычным файлом, оставляет `.tmp` при ошибке rename, без fsync (`util.mjs:125-130`).
- **ROB-10** Пустой файл БД → `no such table` вместо подсказки `aks init` (`db.mjs:157-160`).
- **ROB-11** Невалидный `package.json`/`composer.json` молча означает «стек не определён» (`detect.mjs:18,109,132`).
- **ROB-12** Нет лимитов на размер body памяти и строки MCP (`memory.mjs`, `mcp.mjs:272-277`).
- **ROB-13** MCP: ответ на notification без `id`, эхо `protocolVersion` клиента без проверки (`mcp.mjs:296-303`).
- **DATA-5** `maintain`/`curateSkills`: пакетные мутации без транзакции, событие пишется при 0 изменённых строк (`maintain.mjs`).
- **DATA-6** `project merge`/`rebind` не переносит `strategies`, `plans`, `cycles`, `decisions`, `project_skills`; history обновляется вне транзакции с проглатыванием ошибки (`project.mjs:1113-1122,460-463`).
- **DATA-7** Supersede-цепочка: accept последнего предложения не гасит исходную active → две active с одним ключом и открытый конфликт (`memory.mjs:50-63,404-426`).
- **DATA-8** `moveSkill`: ФС и БД обновляются раздельно, целевой каталог удаляется до rename (`skills.mjs:215-223`).
- **DATA-9** Нет retry на `SQLITE_BUSY`; при удержании блокировки >5 c команды падают (`db.mjs:161,188-198`).
- **DATA-10** `graph --limit` не ограничивает SQL-загрузку (все таблицы грузятся до применения лимита); `byProject` квадратичен (`graph.mjs:93-102,383-389`).
- **DATA-11** После `project merge` проект-источник остаётся archived навсегда (нет unarchive), его каталог не находится обычными командами, а `--project <источник>` падает на `UNIQUE constraint failed: tasks.id` (`project.mjs:147,153-165,1118`, `tasks.mjs:649-651`).
- **DATA-12** `--dry-run` может менять схему БД: любое rw-открытие выполняет `schema.sql` + `migrate()` (`db.mjs:155-167`, `cli.mjs:1115-1119`). Проверено: `maintain --dry-run` вернул удалённую вручную колонку `pinned`.
- **DATA-13** `.ai/TASKS.md` обновляется read-modify-write без блокировки → устаревшая перезапись (БД 63 задачи, файл 62); тот же класс — `skills/lessons.md` (`tasks.mjs:1584-1591`, `reflect.mjs:117-142`, `util.mjs:125-130`).
- **DATA-14** `skills learn`/`moveSkill`: файл и БД обновляются раздельно; гонка двух `learn` с одним именем даёт hash, не соответствующий содержимому (`skills.mjs:137-168,215-222`).
- **DOC-9** `--migrate-docs` не валидируется: `ful` молча означает `none` (`project.mjs:848-849,865-872`).
- **DOC-10** `aks task status <ID> not_done` отклоняется, хотя статус есть в модели (`tasks.mjs:753-754`).
- **DOC-11** Нет help подкоманд: `aks task --help` печатает корневой HELP (`cli.mjs:332-340`).
- **DOC-12** `--home` молча игнорируется: CLI-флага нет, `AKS_HOME` не документирован (`paths.mjs:32`, `util.mjs:59-91`).

### Пробелы в тестах и качестве тестов

- **TEST-1** Нет прямых тестов: `util.mjs` (в т.ч. `redact`, `parseId`, `toFtsQuery`, `writeFileAtomic`), `eval.mjs` полностью, `session`, `stats`, `policy`, `timers`, `maintain` (деструктивные ветки), `detect` (кроме Laravel+JS), `mcp` (5 из 9 tools и error-пути), `backup` retention, git-ветки `sources`.
- **TEST-2** Покрытие: 90.04 % строк / 59.29 % ветвей / 88.83 % функций (`node --test --experimental-test-coverage`).
- **TEST-3** Качество тестов: вакуумный assert (`graph.test.mjs:54`); `integration-api.test.mjs:139-141` наследует реальный HOME; 28 `spawnSync` без timeout; мега-тесты (`aks.test.mjs:581`); дублированный `sandbox()` в 9 файлах; hardcoded `/home/alex` (`order.test.mjs`); mtime-assertions; `tests/check.mjs` не входит в `npm test`; зависимость от git >= 2.28; хрупкий разбор MCP-ответов по индексу; слабая проверка текста ошибки.
- **TEST-4** Mutation-гейт недостоверен: инструмента мутационного тестирования нет, `aks test mutation --score N` записывает любое самозаявленное число.

### Упаковка/документация (P3)

- **PKG-7** Опубликованный tarball: `npm test` прогоняет 0 тестов и выходит 0 (`package.json:20,25`).
- **PKG-8** Версия дублируется в `package.json:3` и `cli.mjs:86`; теста на совпадение нет.
- **PKG-9** README не описывает npm-установку и требования к bash/WSL для Windows.
- **PKG-10** `uninstall --purge` без `AKS_HOME` не удаляет `cacheDir` (`cli.mjs:1931`).
- **PKG-11** `uninstall --dry-run` создаёт каталоги и `config.json`, а текст говорит `data deleted` (`cli.mjs:357,1910-1936`).
- **PKG-12** Повторный `install.sh` не no-op: накапливаются `.bak` конфигов и бэкапы БД (`init.mjs:150,155,238`, `util.mjs:132-137`).
- **DOC-6** Реализовано, но не описано: `policy print/sync`, `project merge/prune-noise/list/current`, `import markdown`, `project skills show/get/link`, `skills list active/draft`, `test status`, `check status`, `timers install/remove`, `backup --keep/--dry-run`, `doctor --quiet`, `eval run --only`, `uninstall --dry-run`, exit code 2, `AKS_HOME`, роли strategist/planner.
- **DOC-7** `get --full` и `feedback --helpful` принимаются, но ничего не меняют (`cli.mjs:852-864,933-944`).

### Отклонённые гипотезы (DISMISSED)

- SQL-интерполяция в `backup.mjs` (VACUUM INTO) — путь экранируется удвоением кавычки, проверено с кавычкой в AKS_HOME.
- `db.mjs` ALTER/PRAGMA, `graph.mjs:55`, фильтры `memory.mjs`/`strategy.mjs` — только константы и параметры `?`.
- `semantic.mjs`/`eval.mjs` `shell: true` — команда из конфига/флага пользователя, текст памяти идёт через stdin.
- `git clone` с URL, начинающимся с `-` — через AKS не воспроизвелось (подтверждён только вектор через `ref`).
- Параллельная выдача номеров задач и ID памяти, конкурентный `remember`/`--replace`, claim/release — сериализуются транзакциями; 30/60 параллельных запусков без дублей и потерь.
- Retention бэкапов — лексикографическая сортировка ISO-штампов корректна.
- Обычный путь `VACUUM INTO` включает WAL (41/41), проблема только в fallback.
- Битый файл БД (`not a database`) честно падает; FTS5 доступен; `writeFileAtomic` не делает rename между устройствами.
- `bin/aks` корректно передаёт аргументы и exit codes; npm-тарбол содержит все runtime-файлы и работает вне репозитория.
- Все документированные флаги `install.sh` реализованы.
- Версии `package.json`/`cli`/MCP/tag совпадают.

## 4. Self-check

1. **Цель?** Найти и зафиксировать явные слабые места с доказательствами. Достигнуто: P1/P2/P3 реестр выше, каждая находка имеет `file:line` и воспроизведение.
2. **Чем проверено?** Шесть независимых аудитов + три BB-воркера; все кандидаты либо воспроизведены командами в изолированном `AKS_HOME`, либо отклонены с причиной; базовый suite зелёный (80/80).
3. **Что могло пойти не так?** Ложные срабатывания без достижимого пути входа отброшены в DISMISSED; репозиторий не менялся в ходе проверок (кроме отчёта); пользовательские данные не затрагивались (все репро во временных каталогах).

Score: 8/10 (Result 4, Tests 2, Project tools 2, Manual check 0). Pass threshold: 5. Criteria: .ai/quality.yml.
