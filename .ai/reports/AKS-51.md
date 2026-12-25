# AKS-51. Надёжный `ingest --all`: Д1 изоляция сбоев, Д6 Claude Code без `--file`, Д7 Codex/Pi

## 1. Why

`aks ingest --all` падал целиком на архивном проекте с тем же `path` (`UNIQUE constraint failed: projects.path`), не читал Claude Code без `--file`, записывал Codex-транскрипты как `claude-code` и молча возвращал 0 по Pi. Нужно: изолировать сбой одного источника/сессии, автоматически находить Claude Code/Codex/Pi, писать агентов корректно и не терять остальные источники.

## 2. What we did and how

### Изменённые и новые файлы

- `src/aks/modules/history/index.mjs`
  - `memoryProjectFor` ищет существующий проект по нормализованному `path` (включая архивные), поэтому не пытается вставить дубликат `projects.path`.
  - `ingestOpencode` обрабатывает каждую сессию отдельной транзакцией: ошибка одной сессии пишется в `errors[]`, остальные сессии и источники продолжают импорт.
  - Разбор транскриптов вынесен в общий `ingestTranscripts` с автообнаружением:
    - Claude Code: `~/.claude/projects/**/*.jsonl` → `agent='claude-code'`;
    - Codex: `~/.codex/sessions/**/*.jsonl` и `~/.codex/archived_sessions/**/*.jsonl` → `agent='codex'`;
    - Pi: `~/.pi/agent/sessions/**/*.jsonl` → `agent='pi'` (парсер `type=session`/`type=message`, system/thinking пропускаются; неизвестный формат даёт явную ошибку `unsupported ... transcript format`).
  - Ошибки чтения/парсинга/записи файла или сессии возвращаются в `errors[]` с `file`/`session`/`error`; повторный импорт идемпотентен за счёт upsert сессий и hash-дедупликации реплик. Явный legacy-вызов `ingest --claude-code --file` сохраняет прежнее имя агента для обратной совместимости существующего теста.
- `src/aks/cli.mjs`
  - `ingest` запускает источники через `runSource`: исключение источника превращается в `{ error }`, частичные ошибки остаются в `result.<source>.errors`, здоровые источники всё равно импортируются.
  - При `error`/`errors`/`unsupported` команда возвращает exit code 1; текстовый и JSON-вывод показывают ошибку.
  - Добавлены ключи `codex` и `pi` в `ingest --all` (и флаги `--codex`/`--pi`), Claude Code без `--file` обнаруживается автоматически.
- `docs/aks.md` — обновлён раздел History: автообнаружение Claude Code/Codex/Pi, имена агентов, поведение ошибок и идемпотентность.
- `plugin/claude-code/runtime/src/aks/cli.mjs`, `plugin/claude-code/runtime/src/aks/modules/history/index.mjs` — синхронизированный вендоренный runtime (`npm run plugin:sync`).
- `tests/aks/ingest-reliability.test.mjs` (новый) — 4 интеграционных теста: архивный path + автопоиск Claude/Codex/Pi + повтор x2; изоляция битой OpenCode-сессии; явный unsupported Pi-формат; сбой источника при импорте здорового Claude.

### RED

До реализации записан падающий прогон через `aks_task_run`:
- run `run_my2m4brf_85efd191` — `node --test tests/aks/ingest-reliability.test.mjs`, expect=fail, reason `AKS-51 RED`, exit 1.
- Фактическая причина: `Error: UNIQUE constraint failed: projects.path`, а также отсутствие автообнаружения/`agent='codex'`/`agent='pi'` и отсутствие отчёта об ошибке источника.

### GREEN

После реализации (команды записаны в `task_runs` на текущем артефакте):
- `node --test tests/aks/ingest-reliability.test.mjs` — 4/4 pass, 0 fail.
- `npm test` — 413/413 pass, 0 fail.
- `npm run check` — `Syntax OK: 153 files`.
- `node --test --experimental-test-coverage tests/*/*.test.mjs` — общий coverage 60.92% lines (много CLI-тестов исполняется в дочерних процессах, поэтому общий процент занижен; `tests/aks/ingest-reliability.test.mjs` — 100%). Мутационный инструмент в проекте отсутствует; mutation score вручную не заявляется.

## 3. Result

Д1: архивный проект переиспользуется по `path`, ошибки сессий/источников изолированы и видны в отчёте и коде возврата, повтор идемпотентен. Д6: `ingest --all` и `ingest --claude-code` без `--file` находят транскрипты Claude Code. Д7: Codex пишется с `agent='codex'`, Pi парсится с `agent='pi'`, неизвестный формат Pi явно reported unsupported. Схема БД не изменялась.

## 4. Self-check

1. Цель: все три дефекта закрыты минимальными изменениями в `history/index.mjs`, `cli.mjs`, документации и тестах.
2. Проверки: RED и GREEN прогоны через `aks_task_run`, полный `npm test` 413/413, `npm run check` 153 файла, plugin runtime синхронизирован.
3. Риск/ограничение: явный legacy-флаг `--claude-code --file` с Codex-файлом сохраняет `agent='claude-code'` ради обратной совместимости существующего теста; автообнаружение через `--all`/`--codex` пишет `agent='codex'`. Pi поддерживает основные `session`/`message` блоки (`text`, `toolCall`, `toolResult`); экзотические расширения формата будут явно помечены unsupported.
