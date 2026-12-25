# AKS-55. P0: doctor показывает здоровье импорта, плагина и политик

## 1. Why

Дефект Д1 долго оставался незамеченным: `aks doctor` не показывал, когда последний раз успешно импортировались данные агентов и были ли ошибки импорта. Плагин Claude Code проверялся только по записям установки/включения без проверки реального runtime и готовности чистого клона (в `git archive`/`git ls-files` не было `runtime/vendor/yaml/dist`), а политики `retentionDays` и `privatePatterns` не отражались в диагностике.

## 2. Что сделано

### Импорт по агентам

- `src/aks/modules/history/index.mjs`:
  - добавлены `recordIngestSuccess`/`recordIngestFailure`: в существующую таблицу `meta` истории пишутся `ingest.<agent>.last` (время последнего чистого импорта) и `ingest.<agent>.error` (`{at, message}` последней ошибки). Новых таблиц нет.
  - успешный импорт `opencode`, `claude-code`, `codex`, `pi`, `claude-mem` обновляет `last` и очищает `error`; ошибки (частичные `errors[]`, исключения, ошибки источника) пишут `error` и не обновляют `last`.
  - текст ошибки проходит `redact` с `privatePatterns` и обрезается до 500 символов до записи в `meta`.
  - `claude-mem` дополнительно фиксирует успех при `ingest` и `import claude-mem --apply`.
- `src/aks/cli.mjs`: `runSource` записывает ошибку источника для `opencode`, `claude-mem`, `claude-code`, `codex`, `pi`, включая исключения, чтобы сбой был виден в doctor.
- `src/aks/modules/operations/doctor.mjs`: для каждого из пяти агентов выводится проверка `ingest-<agent>`:
  - `ok` — есть свежий успешный импорт (моложе 24 часов), деталь `last success: <ISO>`;
  - `warn` — успешного импорта ещё не было (`no successful import recorded`) или последний успех старше 24 часов (`stale: ...h > 24h`);
  - `error` — последняя попытка импорта завершилась ошибкой; деталь показывает `last success: never|<ISO>; last error at <ISO>: <redacted message>` и не печатает секреты/паттерны.
  - `claude-mem` при отсутствии нового ключа использует время `claudeMem.migration` как совместимый fallback.

### Плагин Claude Code

- `src/aks/modules/agent-adapters/claude-plugin.mjs`:
  - `claude-plugin` теперь `ok` только если плагин включён в `settings.json`, есть marketplace/install record и успешен runtime probe; при сломанном runtime статус не маскируется в `ok`.
  - `claude-runtime`: запускает установленный `runtime/bin/aks version` и сравнивает версию с версией пакета; ошибка запуска/невалидный JSON/несовпадение версии — `error`, отсутствие установленного runtime — `warn`/`error` по состоянию плагина.
  - `claude-archive`: внутри git-репозитория через `git ls-files` и проверку на диске валидирует наличие `runtime/bin/aks`, `runtime/src/aks/cli.mjs`, `runtime/vendor/yaml/dist/index.js`, `runtime/vendor/yaml/package.json`; отсутствие в git archive/ls-files или на диске — `error`, невозможность опросить git — `warn`; вне git-репозитория проверяет доступные файлы runtime и отдаёт честный `ok`/`warn`.
- `plugin/claude-code/runtime/**` синхронизирован `npm run plugin:sync`.

### Политики

- `src/aks/modules/operations/doctor.mjs`:
  - `retention`: `effective <N> days` или `disabled` (через `configuredRetentionDays`);
  - `private-patterns`: количество активных пользовательских шаблонов или `none configured (built-in redaction only)`; сами паттерны и секреты не выводятся.
- Doctor остаётся read-only: память/история открываются `readOnly`, auto-fix отсутствует; runtime probe запускает только `version`.

### Документация и тесты

- `docs/aks.md`: описаны проверки doctor, ключи `meta`, порог stale 24 часа, семантика `ok/warn/error`, exit code (warn → 0, error → 1), runtime/archive проверки и вывод политик без паттернов.
- `tests/aks/doctor-health.test.mjs`: temp `HOME`/`AKS_HOME` фикстуры — свежий импорт всех пяти агентов, битый импорт с redaction ошибки и восстановлением, stale/отсутствующий импорт, здоровый/сломанный runtime плагина, отсутствие `vendor/yaml/dist` в моке `git ls-files`, retention on/off и privatePatterns.
- `tests/aks/doctor-health-unit.test.mjs`: `claudePluginArchiveCheck` вне git-репозитория (полный и неполный runtime).

## 3. Семантика doctor

- Новые проверки: `ingest-opencode`, `ingest-claude-code`, `ingest-claude-mem`, `ingest-codex`, `ingest-pi`, `claude-runtime`, `claude-archive`, `retention`, `private-patterns`.
- `ok` — дефекта нет; `warn` — внимание/неполная конфигурация (exit code остаётся 0); `error` — реальная ошибка (exit code 1, `report.ok=false`). Предупреждения и ошибки не маскируются в `ok`.
- Старые зелёные сценарии без дефектов не ломаются: отсутствие `~/.claude` не даёт ошибок, отсутствие импортов даёт только `warn`.

## 4. TDD evidence

### RED (до реализации, HEAD `95c48fc`)

- `aks_task_run` name `doctor-health RED`, kind=`test`, type=`integration`, expect=`fail`, reason=`AKS-55 RED`.
- run id: `run_my2svisa_cc44c32c`, exit 1, output `.ai/runs/AKS-55-run_my2svisa_cc44c32c.log`.
- Падения: отсутствовал экспорт `claudePluginArchiveCheck`, doctor не содержал `ingest-*`/`retention`/`private-patterns` проверок, doctor оставался `ok` после битого импорта.

### GREEN (HEAD `70211ae`)

- `run_my2t498p_df9de30f` — `node --test tests/aks/doctor-health.test.mjs tests/aks/doctor-health-unit.test.mjs`, kind=`test`, type=`integration`, expect=`pass`: 8/8 pass.
- `run_my2t4skq_151e4f07` — `node --test tests/aks/doctor-health-unit.test.mjs`, kind=`test`, type=`unit`, expect=`pass`: 2/2 pass.
- `run_my2t57iy_ed914bc8` — повторный GREEN под именем RED-теста `doctor-health RED`, expect=`pass`: 8/8 pass.
- `run_my2t4nwi_e6d1efbf` — `npm run check`, kind=`check`, expect=`pass`: exit 0, `Syntax OK: 160 files`.
- Полный `npm test` выполнен на HEAD `70211ae`: 435/435 pass, 0 fail (~137.9 s). Попытка записать полный прогон через `aks_task_run` не делалась из-за лимита времени host-плагина (~120 s); targeted GREEN/check записаны через `aks_task_run`.
- TDD status: `failing_test_exists=true`, `tests_pass=true`, `coverage=88.4`, `checks_passed=true`, `test_types=integration,unit`.

## 5. Coverage (V8 `NODE_V8_COVERAGE`)

Замер на HEAD `70211ae` тестами `doctor-health`, `doctor-health-unit`, `ingest-reliability`, `claude-plugin`, `retention-private-patterns` (99 файлов покрытия, включая дочерние CLI-процессы). Изменённые исполняемые строки `src/aks` относительно базы `95c48fc`:

- `src/aks/cli.mjs`: 8/9 (88.9%)
- `src/aks/modules/agent-adapters/claude-plugin.mjs`: 97/110 (88.2%)
- `src/aks/modules/history/index.mjs`: 36/41 (87.8%)
- `src/aks/modules/operations/doctor.mjs`: 64/72 (88.9%)
- Итого: **205/232 = 88.4%** (порог 80% превышен; записано в `aks_task_metrics`).

Непокрытые ветки — защитные/редкие: `cli.mjs` fallback для `value.error/reason`, `claude-plugin` ошибка `spawnSync`/невалидный JSON/несовпадение версии/`git` недоступен/файл отсутствует на диске, `history` fallback при сбое записи ошибки и catch `claude-mem`, `doctor` fallback формата времени/невалидный JSON ошибки/исключение archive-проверки.

## 6. Результат и риски

- `aks doctor` показывает последний успешный импорт и последнюю ошибку по каждому агенту, stale >24h и отсутствие импорта как `warn`, ошибку импорта как `error`; секреты и privatePatterns не утекают.
- Плагин: enabled/marketplace/install, runtime version probe и clean-clone/archive готовность (включая `vendor/yaml/dist`), с честным поведением вне git.
- Политики retention/privatePatterns видны в doctor без вывода паттернов.
- Commit: `70211ae` (локально, без push), `.ai/reports/AKS-55.md`. Живые БД не изменялись.
- Риски/ограничения: порог stale фиксирован 24 часа (документирован); ошибка импорта одного агента делает `doctor` exit 1 до следующего успешного импорта этого агента; проверка `claude-runtime` запускает короткий `version`-probe (read-only); вне git-репозитория clean-clone готовность проверяется по файлам на диске без `git ls-files` (честный `warn`/`ok`).
