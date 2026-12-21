# AKS-43. Привести пути HANDOFF/Knowledge/Reports к конвенции skill: .ai/handoff, .ai/knowledge, .ai/reports

## 1. Why
Правило проекта: вся документация агента живёт внутри `.ai/`, папки и файлы — с маленькой буквы, капсом только индексные файлы (`INDEX.md`, `TASKS.md`, `AGENTS.md`) и префиксы кода проектов в именах отчётов (`AKS-43.md`). Skill `ai-docs-setup` и шаблоны INDEX/glossary обещали канон `.ai/handoff/`, `.ai/knowledge/`, `.ai/reports/`, но код CLI v1.2.0 создавал `.ai/HANDOFF/`, `.ai/Knowledge/` и корневой `Reports/`, а doctor, гейты отчётов и docs-интеграция жёстко ссылались на легаси-пути. Успех: CLI создаёт, читает, мигрирует и валидирует только канонический нижний регистр; легаси-проекты продолжают работать через fallback.

## 2. What we did and how
Изменения (не закоммичены на момент отчёта, ветка main):

- `src/aks/tasks.mjs`: `reportFile()` → `.ai/reports/<ID>.md`; добавлены `legacyReportFile()` (корневой `Reports/`) и `resolveReportFile()` (canonical → legacy fallback); гейты `completionGates`, валидация `--report` (canonical или legacy), `writeRepairReport`, сохранение фактического пути отчёта в `report_path`.
- `src/aks/project.mjs`: init создаёт `.ai/handoff/`, `.ai/knowledge/`, `.ai/reports/` (легаси больше не создаётся); `upgradeProjectFiles()` переименовывает `Memory→handoff`, `HANDOFF→handoff`, `Knowledge→knowledge`, переносит корневой `Reports/` в `.ai/reports/`, обновляет `tasks.report_path` в БД; идемпотентно, с бэкапами; `stack.md` пишется в `.ai/knowledge/`; `detectExistingDocs` видит оба регистра.
- `src/aks/doctor.mjs`: проверки канонических `.ai/handoff`, `.ai/knowledge`; легаси-пути (`.ai/Memory`, `.ai/HANDOFF`, `.ai/Knowledge`, `.ai/Reports`, корневой `Reports/`) → warn с подсказкой `aks project init --upgrade`.
- `src/aks/evidence.mjs`: SKIP_PATHS дополнен каноническими путями (легаси сохранён).
- `src/aks/importers.mjs`: импорт markdown берёт первый существующий из `.ai/handoff`, `.ai/HANDOFF`, `.ai/Memory`.
- `src/aks/integrations/docs.mjs`: `KNOWLEDGE_DIR = '.ai/knowledge'`; `assertKnowledgeRelPath` нормализует легаси-префикс; резолв отчёта для docs push: `report_path` → canonical → legacy.
- Шаблоны: `project-AGENTS.md` (`.ai/reports/<ID>.md`), `project-glossary.md`, `project-INDEX.md` (пример `ABC-12.md`).
- Тесты: новый `tests/aks/project-layout.test.mjs` (4 сценария: канонический init, отчёт+done, legacy fallback, миграция `--upgrade` + `report_path`); обновлены `aks.test.mjs`, `tdd.test.mjs`, `integration-api.test.mjs`, `tracker-confluence-pull.test.mjs`.

Проверка:
- **RED**: снапшот HEAD 743d0ec (`/tmp/opencode/aks43-red/base`) + новый тест-файл — `node --test tests/aks/project-layout.test.mjs`: 3 fail / 1 pass (fallback-тест проходил и на старом коде). Верифицированные RED-раны записаны через `aks task run --expect fail` (run_mxx5xx0n, run_mxx5y3lb, run_mxx5y88h).
- **GREEN**: те же тесты на исправленном коде — 4/4 pass; верифицированные GREEN-раны (run_mxx5yf10, run_mxx5yh1r, run_mxx5yirx, run_mxx5yku7).
- Полный прогон: `npm test` — 338/338 pass (ран run_mxx64gb1, GREEN); `npm run check` — Syntax OK: 96 files (ран GREEN); coverage 93.2% (`node --test --experimental-test-coverage`, all files).
- `aks task verify --task AKS-43` — verifier pass; `aks task tdd-status` — issues: none.
- Dogfooding: `aks task report AKS-43` создал этот файл в `.ai/reports/`.

## 3. Result
CLI и интеграции работают с каноническим layout `.ai/handoff/`, `.ai/knowledge/`, `.ai/reports/`; старые проекты читаются через fallback и мигрируются явной командой `aks project init --upgrade` (с бэкапами и обновлением `report_path`). Обратная совместимость сохранена: публичный CLI API не менялся, легаси-пути принимаются на чтение. Остаётся: прогнать `--upgrade` в уже настроенных проектах (включая сам AKS и GPB) — отдельные коммиты в этих репозиториях.

Score: 9/10. Pass threshold: 5. Criteria: .ai/quality.yml.
Оценка по группам: Result 4 (критерии, обратная совместимость, миграция,docs), Tests 2 (новый интеграционный тест-файл + обновление 4 существующих), Project tools 2 (npm test, npm run check, coverage), Manual check 1 (сценарии проверены тестами и dogfooding'ом отчёта).

## 4. Self-check
1. Цель: единый канон `.ai/` в нижнем регистрe для всех инструментов AKS. Достигнута: init/doctor/tasks/docs/import/evidence согласованы, расхождение skill↔code устранено в сторону skill.
2. Проверено: 4 новых сценария (RED→GREEN), полный набор из 338 тестов, coverage 93.2%, verifier, гейты TDD/DoD, создание отчёта в новом пути.
3. Риски: (а) сломать старые проекты — закрыто fallback-чтением и идемпотентной миграцией с бэкапами; (б) рассинхрон `report_path` и файла — `done` сохраняет фактический путь, миграция обновляет БД; (в) регрессии в docs/confluence-интеграции — полный прогон тестов зелёный, легаси-префикс `.ai/Knowledge/` нормализуется.
