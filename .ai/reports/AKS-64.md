# AKS-64. P0: пустые/metadata-only транскрипты Claude Code не должны ронять ingest-источник

## 1. Why

Живой файл Claude Code (11 JSONL-строк: `last-prompt`, `mode`, `permission-mode`, `attachment`, `system` с `isMeta:true`, `cost-state`) не содержит ни одной реплики `user`/`assistant`/`tool`. В `claudeTranscriptEntries` признак `recognized` выставлялся только для содержательных записей и `isMeta` user/assistant, поэтому metadata-only файл считался неизвестным форматом: `unsupported claude-code transcript format`, `ingest --all` exit 1, `ingest.claude-code.error` в `meta`, `doctor` error, `aks-capture.service` failed.

## 2. Что изменено

- `src/aks/modules/history/index.mjs`:
  - добавлен `CLAUDE_METADATA_TYPES` (`last-prompt`, `mode`, `permission-mode`, `attachment`, `cost-state`) и экспортированный предикат `isClaudeMetadataRecord(row)`, распознающий также `system` с `isMeta:true` (на верхнем уровне или в `message`);
  - `claudeTranscriptEntries` при встрече metadata-записи помечает транскрипт как распознанный формат `claude`, не добавляя реплик: metadata-only файл даёт `entries=[]`, `recognized=true`, импортируется как пустой успешно (0 sessions/turns), обновляет `ingest.claude-code.last` и очищает ошибку;
  - смешанные файлы и неизвестные форматы с содержательными записями обрабатываются как раньше.
- `plugin/claude-code/runtime/src/aks/modules/history/index.mjs` — синхронизировано `npm run plugin:sync`.
- `docs/aks.md` — описано поведение metadata-only Claude Code транскриптов.
- `tests/aks/ingest-empty-claude.test.mjs` — интеграционные тесты: metadata-only через `--claude-code --file` (exit 0, 0 turns, last success, нет error, doctor `ingest-claude-code=ok`), через `--all` автообнаружение (exit 0), смешанный файл (2 реплики), неизвестный формат с содержательной записью (exit 1, `unsupported claude-code transcript format`).
- `tests/aks/ingest-empty-claude-unit.test.mjs` — unit-тест `isClaudeMetadataRecord` на всех metadata-типах, `system isMeta`, отсеве content/unknown/не-объектов.

## 3. Evidence

- RED: `run_my2ttp3n_d4771973` — `node --test tests/aks/ingest-empty-claude.test.mjs`, expect=fail, reason `AKS-64 RED`, exit 1 (metadata-only: `unsupported claude-code transcript format`, ingest exit 1).
- GREEN targeted: `run_my2tvui6_2166722a` (`node --test tests/aks/ingest-empty-claude.test.mjs`, 4/4 pass), `run_my2tvwu3_1c2a64fe` (`node --test tests/aks/ingest-empty-claude-unit.test.mjs`, 2/2 pass), повтор `run_my2tw6yb_a7615453` под именем RED-теста (4/4 pass). TDD: `failing_test_exists=true`, `tests_pass=true`, `test_types=integration,unit`.
- Full `npm test` на HEAD `cfe902c`: 441/441 pass, 0 fail (duration 202860 ms). Выполнен вручную в shell: `aksi_task_run` для полного прогона упёрся в deadline host plugin (~3m25s).
- Check: `run_my2u236i_d1885bcb` — `npm run check`, kind=check, expect=pass, exit 0, `Syntax OK: 162 files`.
- Coverage: 100% изменённых исполняемых строк `src/aks/modules/history/index.mjs` (12/12, V8 coverage через `NODE_V8_COVERAGE` на targeted unit+integration прогоне). Записано `coverage=100%`.
- `plugin:sync` выполнен; diff `src/aks` и `plugin/claude-code/runtime/src/aks` для изменённого файла пуст.

## 4. Result

Metadata-only Claude Code транскрипт импортируется как пустой без ошибки источника; `ingest --all` больше не завершается exit 1 из-за него, `ingest.claude-code` в doctor остаётся `ok`; смешанные и неизвестные содержательные форматы обрабатываются по-прежнему. Файлы пользователя в `~/.claude` и живые БД не изменялись.

Commit: `cfe902c` (локально, без push).
