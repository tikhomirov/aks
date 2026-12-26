# AKS-56. Backfill: импорт пропущенных сессий в живую БД исправленным ingest + doctor ok

## 1. Why

После исправлений AKS-51..55 и AKS-64 (HEAD `cfe902c`) выполнить backfill живой БД AKS (`~/.local/share/aks/aks.db`, `history.db`) штатным `aks ingest --all`, подтвердить идемпотентность повтора, получить `aks doctor` без ошибок импорта и работоспособный `aks-capture.service`. Ограничения: без правок и коммитов кода, без `maintain`/retention на живой БД, только после `.backup` баз.

## 2. Что сделано

### Бинарь

- `~/.local/bin/aks` — symlink на `/home/alex/Projects/aks/bin/aks` (HEAD `cfe902c`).
- `aks --version`: `{"version":"1.3.0","node":"22.22.1","sqlite":"node:sqlite"}`. Переустановка не потребовалась.

### Бэкапы

- `/tmp/opencode/aks-backfill-20261225-132019/aks.db` — `sqlite3 .backup`, `PRAGMA quick_check` = `ok`.
- `/tmp/opencode/aks-backfill-20261225-132019/history.db` — `sqlite3 .backup`, `PRAGMA quick_check` = `ok`.
- Логи/снимки: `/tmp/opencode/aks-backfill-20261225-132019/` (`counts-before.txt`, `ingest-1.log`, `counts-after-1.txt`, `counts-before-2.txt`, `ingest-2.log`, `counts-after-2.txt`, `doctor-after.txt`, `coverage-aks51-55.json`).
- Первый бэкап и RED-этап до AKS-64: `/tmp/opencode/aks-backfill-20261225-125822/`.

### RED/DEGREE evidence

- RED (до AKS-64): `run_my2tj7aw_43690bf9` — `doctor before backfill`, `aks doctor`, expect=fail, exit 1, `unsupported claude-code transcript format`.
- После AKS-64 и backfill: `run_my2ucx7n_f271e881` — `doctor after backfill`, expect=pass, exit 0.
- `run_my2ud8bu_c3fd72f2` — `history counts backfill`, проверка счётчиков SQL, expect=pass, exit 0.
- `run_my2ugoii_87187068` — `doctor-health tests` (`node --test tests/aks/doctor-health.test.mjs tests/aks/doctor-health-unit.test.mjs`), expect=pass, exit 0.
- `run_my2ugzuy_c351dc5d` — повторный GREEN под именем RED-теста `doctor before backfill`, expect=pass, exit 0.
- TDD status: `failing_test_exists=true`, `tests_pass=true`, `coverage=90.11`, `checks_passed=true`, `test_types=integration,unit`.

### Backfill и счётчики (SQL read-only)

До ingest (2026-12-25 13:20:24 +03):

| Агент | sessions | turns |
|---|---:|---:|
| claude-code | 64 | 643 |
| claude-mem | 1357 | 30293 |
| codex | 16 | 1743 |
| opencode | 841 | 98653 |
| pi | 2 | 4 |

После 1-го `aks ingest --all` (13:21:22 +03, exit 0):

| Агент | sessions | turns |
|---|---:|---:|
| claude-code | 64 | 643 |
| claude-mem | 1357 | 30293 |
| codex | 16 | 1743 |
| opencode | 843 (+2) | 98926 (+273) |
| pi | 2 | 4 |

Первый запуск: `opencode` sessions=828, turns=269; `claudeMem` без новых; `claudeCode` files=66, sessions=65, turns=0 без ошибок; `codex`/`pi` без новых; exit 0.

Повторный `aks ingest --all` (13:21:25 → 13:21:56 +03, exit 0): sessions по всем агентам не изменились (opencode 843, claude-code 64, claude-mem 1357, codex 16, pi 2); turns opencode 98926 → 98933 (+7 — новые реплики текущей живой OpenCode-сессии), остальные агенты без изменений. Идемпотентность по sessions подтверждена, дублей нет (`turns.hash` UNIQUE). Итог: sessions 64/1357/16/843/2, turns 643/30293/1743/98933/4.

### Doctor после

- `ingest-opencode`, `ingest-claude-code`, `ingest-claude-mem`, `ingest-codex`, `ingest-pi` — все `ok`; `ingest-claude-code` обновился успешно на metadata-only файле `5fe91e3c...` (0 turns, без ошибки).
- `retention` (effective 180 days), `private-patterns` (none configured), `claude-runtime`, `claude-archive` — `ok`; единственный warn `timers: 6/7 installed` (к AKS-56 не относится). Exit 0.

### Сервис/таймер

- `systemctl --user restart aks-capture.service` — exit 0; `aks-capture.service` — `inactive (dead)`, `status=0/SUCCESS` (13:23:09 MSK), свежий journal без failed.
- `aks-capture.timer` — `active (waiting)`, enabled; следующий trigger запланирован.
- Примечание: тик таймера в 13:21:22 совпал с ручным `ingest --all` и получил транзиентный `database is locked` по `opencode.db` (не claude-code); после завершения ручного прогона рестарт сервиса прошёл чисто (opencode/others ok, claudeCode ok).

### Coverage (V8)

- Замер `NODE_V8_COVERAGE` тестами `doctor-health`, `ingest-reliability`, `ingest-empty-claude`, `history-roles`, `retention-private-patterns`, `claude-plugin`, `plugin-archive` (49/49 pass): **90.11% (747/829)** изменённых исполняемых строк `src/aks` относительно базы `00759b9` (AKS-51..55). По файлам: `history/index.mjs` 410/469 (87.4%), `operations/doctor.mjs` 64/72 (88.9%), `agent-adapters/claude-plugin.mjs` 96/110 (87.3%), `cli.mjs` 38/39 (97.4%), остальные 100%.
- Записано в `aks_task_metrics`: `coverage=90.11` (порог 80% превышен).

## 3. Result

Backfill выполнен на живой БД: OpenCode импортировал +2 сессии/+273 реплики, metadata-only Claude Code файл больше не роняет источник, повтор идемпотентен по sessions, `aks doctor` exit 0 со всеми `ingest-*` ok, `aks-capture.service` успешно завершается, таймер активен. Код не менялся и не коммитился; живые БД не восстанавливались.

## 4. Self-check

1. Цель достигнута: backfill, повтор, doctor ok, сервис не failed, coverage >= 80%.
2. Проверки: GREEN `aks_task_run` (doctor, counts, doctor-health), SQL-снимки до/после/повтора, systemd status/journal, V8 coverage.
3. Риск/исключение: транзиентный lock `opencode.db` при одновременном ручном ingest и тике таймера; на текущий момент сервис/таймер в рабочем состоянии. Metadata-only файл обработан кодом AKS-64, пользовательские файлы не изменялись.
