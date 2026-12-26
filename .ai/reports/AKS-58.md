# AKS-58. P1: сводки сессий, стартовый указатель, reflect из сводок (без обязательной LLM)

## 1. Why

План #4 (P1-1..P1-3), решение `decision.verification.llm-summaries` (m_1090): сводки сессий и стартовый указатель недавней работы нужны агентам между сессиями, но ядро AKS обязано работать без сети и без обязательной LLM (З14). До задачи `sessions.summary` использовалась только при импорте извне, `SessionStart` отдавал статический bootstrap, а `aks reflect` разбирал сырые реплики. Требовалось включить сводки только по явному конфигу, детерминированно извлекать human/assistant без tool/meta, редактировать секреты до сводки, держать сводки и указатель в токен-бюджете и брать кандидатов для self-learning из сводок с пометкой источника.

## 2. What we did and how

Коммит `65a2d7a` (локально, без push): `feat(summaries): deterministic session summaries, recent-work pointer and reflect from summaries (AKS-58)`.

- `src/aks/db.mjs`: `DEFAULT_CONFIG.summaries = { enabled: false, maxTokens: 200, provider: 'none', cmd: '' }` и `configuredSummaries(p)` — читает только явный ключ `enabled: true` из `config.json`, по умолчанию всё выключено.
- `src/aks/modules/history/summaries.mjs` (новый):
  - `summaryTurnText` — оставляет только `user`/`assistant`, отсекает `role=tool`, `observation`, `summary`, `isMeta`, `<system-reminder>`, `tool ... result:` и служебные строки;
  - `deterministicSummary` — собирает `Human:`/`Assistant:` строки, применяет `redact(..., privatePatterns)` до промежуточного и итогового текста, укладывается в `maxTokens` (`approxTokens`);
  - `summarizeSession` / `summarizeSessions` — пишут `sessions.summary` только при включённом конфиге; пустая/tool-only сессия не даёт сводки; при заданном `summaries.cmd` редактированный текст передаётся на stdin внешней команды (опциональная LLM, без обязательной сети), вывод повторно редактируется и ограничивается бюджетом, при сбое используется детерминированная сводка; повторный вызов идемпотентен;
  - `recentWorkPointer` и `composeBootstrap` — компактный указатель по недавним сводкам (`aks session <id>`), не копирует полный текст сводки и укладывает bootstrap + указатель в 500 токенов;
  - `fitSummaryTokens` — гарантирует `approxTokens(text) <= maxTokens`.
- `src/aks/modules/agent-adapters/claude-hook.mjs`: `SessionStart` при включённых сводках добавляет указатель в `additionalContext` в бюджете 500 токенов; `session-end` после импорта обновляет сводки. При выключенном конфиге поведение не меняется.
- `src/aks/cli.mjs`: `aks ingest` и `aks reflect` прокидывают конфиг сводок и `privatePatterns`.
- `src/aks/modules/memory/reflect.mjs`: при `summaries.enabled` сначала обновляет сводки, затем формирует `proposed`-кандидатов из отредактированных сводок с `source: reflect:summary:<session-id>` и `sourceKind: 'summary'`; курсор `reflect.summary.cursor` и дедуп по `hash` не плодят дубли при повторе. Без конфига сохранён прежний детерминированный контур по репликам.
- `docs/aks.md`: раздел «Session summaries and recent-work pointer» с контрактом конфига.
- `plugin/claude-code/runtime/src/aks/**`: вендоренный runtime синхронизирован с `src/aks`.
- Тесты: `tests/aks/session-summaries.test.mjs` (5 интеграционных сценариев на temp `AKS_HOME`), `tests/aks/session-summaries-unit.test.mjs` (3 unit-теста).

### TDD evidence

**RED** (до реализации, артефакт `32b1fc8…`):
- `aks_task_run` `session-summaries RED`, kind=`test`, type=`integration`, expect=`fail`, reason=`Cannot find module '/home/alex/Projects/aks/src/aks/modules/history/summaries.mjs'`
- run `run_my4875xc_56164703`, exit 1, лог `.ai/runs/AKS-58-run_my4875xc_56164703.log` (2 файла тестов упали на отсутствии модуля сводок).

**GREEN** (на финальном коммите `65a2d7a`, артефакт текущей ревизии):
- `run_my49fzgr_ef4e66fc` — `session-summaries RED`, `node --test tests/aks/session-summaries.test.mjs tests/aks/session-summaries-unit.test.mjs`, expect=`pass`: 8/8 pass (перезапуск RED-теста под тем же именем).
- `run_my49g330_c2b0a5c3` — `session-summaries unit GREEN`, `node --test tests/aks/session-summaries-unit.test.mjs`, expect=`pass`: 3/3 pass, type=`unit`.
- `run_my49ga1q_ee93be83` — `session-summaries GREEN`, `node --test tests/aks/session-summaries.test.mjs`, expect=`pass`: 5/5 pass, type=`integration`.
- `run_my49gh1j_5f180c3f` — `session-summaries RED -> GREEN`, expect=`pass`: 8/8 pass.
- `run_my49fs5x_e60b8772` — `npm run check`, kind=`check`, expect=`pass`: `Syntax OK: 173 files`.
- Итог `aks_tdd_status`: `failing_test_exists=true`, `tests_pass=true`, `test_types=integration,unit`, `coverage_percent=100`, `checks_passed=true`, `issues: none`.

### Coverage и полный прогон

- V8 `NODE_V8_COVERAGE=/tmp/opencode/aks58-cov` на обоих новых тестовых файлах: **251/251** изменённых исполняемой строки в файлах AKS-58 покрыто = **100%** (порог 80%); записано через `aks_task_metrics`.
- `npm test -- --test-concurrency=2` на коде AKS-58 до появления посторонних незакоммиченных тестов: **465/465 pass, 0 fail** (192.8 s). Обычный `npm test` при 16 параллельных файлах нестабилен по общему CPU (эпизодический `fetch failed` в `serve.test.mjs`); с `--test-concurrency=2` проходит стабильно. Полный прогон через `aks_task_run` не записан из-за дедлайна host-плагина (~120 s) — как и в AKS-54; записаны реальные targeted GREEN-прогоны на текущей ревизии.
- В финальном рабочем дереве появились чужие незакоммиченные `tests/aks/capture*.test.mjs` (задача AKS-62, модуль `capture.mjs` ещё не реализован): они дают 3 падения в полном прогоне и не относятся к коммиту AKS-58.

### Проверка границ

- Живые БД не писались: все сценарии на temp `HOME`/`AKS_HOME`, чтение живой БД только для диагностики статуса задачи.
- Сеть и LLM не требуются: без `summaries.cmd` сводка детерминированная; `cmd` вызывается только при явной конфигурации и только с уже отредактированным текстом.
- Без `summaries.enabled: true` `sessions.summary`, `SessionStart` и `aks reflect` не меняют поведение.

## 3. Result

Сводки сессий, стартовый указатель и reflect из сводок реализованы и включены только явным конфигом. Секреты редактируются до сводки, tool/meta исключены, бюджет указателя соблюдён, источник кандидатов помечен `reflect:summary:<session-id>`. Коммит `65a2d7a` локально, без push. Оценка по самообследованию: 10/10 (порог 5, `.ai/quality.yml`); финальную верификацию выполняет независимый верификатор оркестратора.

## 4. Self-check

1. Цель — P1-1..P1-3 без обязательной LLM, default off: достигнута, конфиг и поведение по умолчанию не меняются.
2. Проверено RED→GREEN реальными `aks_task_run`, полным `npm test` (465/465), `npm run check`, V8 coverage 100%changed lines, `git show HEAD --check`.
3. Риски: утечка секретов в LLM/сводку (исключено двойным `redact` до и после генерации и до `remember`), tool-шум в памяти (отсекается в `summaryTurnText` и `summaryTurnText` при reflect), переполнение бюджета (жёсткий `approxTokens` clamp), дубли при повторе (идемпотентная сводка + курсор + hash-дедуп), поломка существующих агентов при default off (подтверждено регрессионным тестом и полным прогоном).
