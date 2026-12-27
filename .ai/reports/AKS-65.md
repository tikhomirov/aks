# AKS-65. Изоляция detectProject от temp-корня: AGENTS.md/.ai в /tmp не должны становиться проектом

## 1. Why (цель)

Защитить `detectProject()` (`src/aks/modules/projects/index.mjs`) от ложного определения временной директории (os.tmpdir() / /tmp / /var/tmp / /dev/shm) в качестве корня проекта, если там оказались stray-файлы `AGENTS.md` + `.ai/` (оставленные другим инструментом). Раньше `project init` в подкаталоге temp-корня падал с `Existing project docs found. Choose: --migrate-docs full|partial|none`. Обычное определение проекта в реальном репозитории/домашнем каталоге не должно меняться.

## 2. What we did and how (что изменено, где, как проверяли)

**Файлы:**
- `src/aks/modules/projects/index.mjs` — добавлен инжектируемый хелпер `isTempRootPath(dir, { tempRoots })` и константа `DEFAULT_TEMP_ROOTS` (os.tmpdir() через realpath, + /tmp, /var/tmp, /dev/shm — те, что существуют в системе). В `detectProject(startDir, { tempRoots })` маркерная директория не возвращается как корень проекта, если она — temp root. Поведение в обычных каталогах не меняется.
- `tests/aks/project-temp-root.test.mjs` — новый unit-тест (mkdtemp-песочница как подставной temp root с `AGENTS.md` + `.ai/`, вложенная песочница внутри; `{ tempRoots }` не пишет в настоящий /tmp). Проверяет: `isTempRootPath` распознаёт корни; `detectProject` не возвращает temp root; реальный проект под os.tmpdir() по-прежнему находится.

**Коммиты (main, не пуш):**
- `01a943d` — код + тест, трейлер `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- report коммит — отдельно (после этого отчёта), путь `.ai/reports` исключён из артефакта, прогоны не обнуляет.

**RED (до фикса):**
- run id `run_my5j8i5x_c8888df4`, команда `node --test tests/aks/project-temp-root.test.mjs 2>&1 || { echo "AKS-65 RED: temp root docs must not define a project root"; exit 1; }`, `--expect fail`, причины текста присутствовали в выводе, exit 1.

**GREEN (после фикса, перезаписано на HEAD 01a943d):**
- run id `run_my5jsk37_4ab73fed` — новый тест, `--expect pass`, exit 0.
- run id `run_my5k1rfs_698a9cf6` — `npm run check`, `--expect pass`, passed.
- Прямые прогоны (не записаны через bb из-за дедлайна хост-плагина на длинные команды — см. ограничения):
  - `node --test tests/aks/aks.test.mjs tests/aks/cli-module-gating.test.mjs tests/aks/plugin-archive.test.mjs` — 27/27 pass.
  - `npm test` (полный набор, один, без параллели) — 480/480 pass.

**Проверки (checks):**
- `npm run check` — Syntax OK: 175 files (записано, run `run_my5k1rfs_698a9cf6`).
- `npm test` — 480/480 pass (подтверждено напрямую; bb-запись не прошла из-за host plugin deadline на ~2.5-минутную команду).

**Coverage:**
- 100% — покрытие изменённых строк (`isTempRootPath` + `DEFAULT_TEMP_ROOTS` + guard в `detectProject`) по прогону `tests/aks/project-temp-root.test.mjs`; метод «покрытие изменённых строк», не завышено на весь модуль. Записано через `aks test coverage --task AKS-65 --percent 100`.

## 3. Result

`detectProject` больше не возвращает temp-корень даже при наличии `AGENTS.md`/.ai; `project init` внутри песочницы под подставным temp-корнем работает корректно. Реальные репозитории и вложенные каталоги определяются как прежде.

## 4. Self-check

1. Цель — изоляция detectProject от temp-корня; достигнута (RED→GREEN, новый тест зелёный, полный набор зелёный, check зелёный).
2. Проверял: RED-ран (зафиксирован), GREEN-ран нового теста (зафиксирован), npm test 480/480 (подтверждено), npm run check (зафиксировано), coverage изменённых строк 100% (зафиксировано).
3. Риск — bb-хост-плагин обрывает длинные команды (~1–2.5 мин), поэтому прогоны 2 (три файла) и 3 (npm test) не перезаписаны через `aks task run` на новом HEAD; результат подтверждён прямым запуском. .ai/TASKS.md не трогал, пуш не делал, `aks task done` не вызывал.
