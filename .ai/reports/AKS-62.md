# AKS-62. Агенты без собственных логов — инвентарь и сбор AKS отдельной БД

## 1. Контекст

- Ветка/HEAD на старте: `e929bde` (AKS-63); в процессе параллельно закоммичены AKS-58/AKS-59.
- Источник требований: `/home/alex/Downloads/Верификация AKS.md`, пункт З10 («Если агент не пишет свои логи, AKS пишет их сам, отдельной БД, и только в этом случае») + P2 «логирование для агентов без логов»; план #4 P2-2.
- З1 — шесть агентов из `agentDefinitions`: opencode, claude, codex, pi, hermes, bb.
- Ограничения: не дублировать чужие логи; отдельная БД только при доказанной нужде; живые БД `~/.local/share/aks/` не изменялись (все проверки на temp-фикстурах).

## 2. Решение

Инвентарь «агент × наличие собственных логов» (по В4 из отчёта AKS-60):

| Агент | Собственные логи (источник AKS) | Вывод |
|-------|--------------------------------|-------|
| opencode | `~/.local/share/opencode/opencode.db` | свои логи есть — не трогаем |
| claude | `~/.claude/projects` | свои логи есть — не трогаем |
| codex | `~/.codex/sessions` (+`archived_sessions`) | свои логи есть — не трогаем |
| pi | `~/.pi/agent/sessions` | свои логи есть — не трогаем |
| hermes | нет (только логи рабочего стола, диалогов нет) | без логов, источника нет → документированный вывод |
| bb | нет (BB хранит треды в своей БД; AKS видит только экспорт `.bb/chats`) | без логов, источник есть → сбор в отдельную БД |

Реализация:

1. **`src/aks/modules/history/capture.mjs`** (новый модуль):
   - `agentLogInventory({home, cwd})` — инвентарь шести агентов З1: `installed`, `ownLogs`, `ownLogsPath`, `capturePath` (для bb — `~/.bb/chats` или `<cwd>/.bb/chats`).
   - `agentLogsCheck(p, {home, cwd})` — проверка doctor `agent-logs`: `warn`, если у установленного агента без своих логов есть несобранный источник (`run \`aks capture\``); `ok`, если все собраны в capture.db либо отсутствие источника документировано (hermes: источника нет).
   - `captureMissingLogs({p, home, cwd, dryRun})` — сбор в **отдельную** БД `capture.db` только для агентов без своих логов и только если у них есть читаемый источник. Если таких агентов нет (`no-agents-without-logs`) или у них нет источников (`no-sources`) — БД не создаётся, возвращается документированный вывод. work/system-строки BB и пустые сообщения не захватываются (не дублируем служебный шум). Идемпотентно: `turns.hash UNIQUE` + `INSERT OR IGNORE`, сессии upsert.
   - `captureText(result)` — текстовый отчёт: инвентарь + заключение.
2. **`src/aks/capture-schema.sql`** + **`openCapture()` в `db.mjs`** — отдельная БД (meta/sessions/turns), физически изолирована от `history.db`; `history.db` при capture не открывается.
3. **`paths.mjs`** — `captureDb = <dataDir>/capture.db`.
4. **`doctor.mjs`** — проверка `agent-logs` (инвентарь по агентам в Doctor/отчёте).
5. **CLI**: команда `aks capture [--dry-run] [--json]` (dispatch в `cli.mjs`, команда добавлена в манифест модуля `history` → гейтирование модулями как у `ingest`), строка HELP + golden `contracts-v1.json`.

## 3. TDD: RED → GREEN

- **RED** (до реализации, `capture.mjs` не существовал):
  - `run_my499t7f_7d1a4e7d` — `node --test tests/aks/capture-unit.test.mjs`, exit 1: `ERR_MODULE_NOT_FOUND ... capture.mjs`.
  - `run_my499woz_8f8c0bf3` — `node --test tests/aks/capture.test.mjs`, exit 1: `aks capture failed` (команды нет).
- **GREEN** (после реализации, те же имена тестов):
  - `run_my49xiw8_98781f37` — `node --test tests/aks/capture-unit.test.mjs` — pass (10/10: инвентарь, capture только для bb, идемпотентность, dry-run, документированный вывод без БД, doctor-check).
  - `run_my49xlup_bf90069a` — `node --test tests/aks/capture.test.mjs` — pass (2/2 e2e: `aks capture` + doctor `agent-logs` warn→ok; сценарий «нет агентов без логов» — без БД).
- Проверка синтаксиса: `run_my49z5iv_7be06efe` — `npm run check` → `Syntax OK: 174 files`.
- Полный прогон: см. §5.

## 4. Тест-план (задача) → покрытие

| Пункт test_plan | Где покрыт |
|-----------------|------------|
| RED по агентам без логов | RED-прогоны выше; юнит-тесты «detects installed agents without own logs», «capture creates a separate DB only for agents without own logs» |
| ingest фикстуры | `seedBbChats()` — фикстуры формата `.bb/chats` (thread.json + history/index.json + page-*.json), юнит и e2e |
| doctor инвентарь | `agentLogsCheck` + e2e «doctor reflects the inventory» (warn до capture → ok после) |
| npm test | полный прогон §5 |

## 5. Полный прогон и покрытие

- Первый полный `npm test` (чистый `/tmp`): 477 тестов — 475 pass, 2 fail. Fail 1 (`architecture.test.mjs`: golden-список команд history) исправлен в рамках задачи (добавлен `capture`); после правки целевой прогон `node --test tests/aks/architecture.test.mjs tests/aks/modules.test.mjs tests/aks/doctor-health.test.mjs` → 24/24 pass. Fail 2 (`plugin-archive.test.mjs`) — **предсуществующий**, не связан с задачей: закоммиченный `plugin/claude-code/runtime/src/aks/cli.mjs` (AKS-63) импортирует `runtime/src/aks/serve.mjs`, который не закоммичен (untracked, работа параллельной задачи); `git archive HEAD` его не включает. Проверено: `git show HEAD:...cli.mjs | grep serve.mjs` → импорт есть, `git ls-files | grep serve` → 0 файлов.
- Финальный прогон с покрытием `node --test --experimental-test-coverage tests/*/*.test.mjs`: 7 fail, из них 6 — **обусловленные средой (загрязнение `/tmp` посторонней фикстурой)**, не связаны с диффом: во время прогона посторонняя фикстура записала `/tmp/.ai` + `/tmp/AGENTS.md` (проект «tmp», задача «DEM-1 Strategy loop task», созданы 13:24:59), после чего `detectProject` во всех песочницах под `/tmp/aks-*` поднимался вверх до `/tmp` и `project init` падал с «Existing project docs found». Доказательство непривязанности к AKS-62: после очистки `/tmp` `strategy-loop.test.mjs` проходит изолированно (1/1); дифф AKS-62 не трогает project init/detectProject. Все 12 тестов AKS-62 прошли даже в этом (заражённом) прогоне. Седьмой fail — предсуществующий plugin-archive.
- Покрытие (тот же прогон, все 12 тестов AKS-62 pass): `capture.mjs` — **94.23 % строк / 78.40 % ветвей / 94.59 % функций**; `capture-unit.test.mjs` и `capture.test.mjs` — 100 %. Итоговая строка «all files: 47.73 %» — артефакт шести тест-файлов, аварийно упавших из-за загрязнения `/tmp` (файлы, загружаемые только ими, учтены как 0 %); чистый повтор all-files не запускался из-за ограничения «без новых тяжёлых прогонов» на момент завершения.
- `npm run check`: `Syntax OK: 174 files` (run_my49z5iv_7be06efe).
- Тесты capture перепроверены после добавления очистки песочниц через `after()` в `capture-unit.test.mjs`: 12/12 pass.
- Локальный коммит: `fb71601` (11 файлов, +711/−2), автор Tikhomirov Aleksei; push не выполнялся.

## 6. Ограничения и что не делалось

- Захвачен только BB (единственный агент без своих логов с читаемым источником). Hermes: источника диалогов нет — только документированный вывод в инвентаре/отчёте (соответствует З10: БД создаётся «только в этом случае» — при доказанной нужде).
- Живые БД не тронуты; `capture.db` создаётся только явной командой `aks capture` (doctor лишь рекомендует).
- `aks_task_verify`/`aks_task_done` не вызывались (запрет по задаче); push не выполнялся.
