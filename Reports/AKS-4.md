# AKS-4. TDD hooks, DoR/DoD gates and BB integration

## 1. Why

Цель — превратить TDD из декларативного правила AKS в исполняемый механизм
управления агентами и замкнуть контур качества:

- кодовая задача не стартует без DoR и зафиксированного падающего теста;
- задача не закрывается без TDD/DoD-критериев, отчёта, покрытия и независимого
  верификатора;
- починка теста ограничена тремя попытками с эскалацией человеку;
- поражения превращаются в правила-уроки, а метрики — в ретроспективу;
- BB-плагин видит TDD-статус и блокирует раннее завершение.

Критерий успеха: поведение системы блокирует некачественную работу, а не
только возвращает предупреждение; существующие простые задачи и публичные
команды остаются совместимыми.

## 2. What we did and how

### Ядро AKS

- **Схема и миграция.** `tasks` получила `tags`, `tdd_required`, `dor`,
  `repair_attempts`, `coverage_percent`, `mutation_score`, `revision`, статус
  `planned`; добавлены `task_tests`, `test_repairs`, `task_verifications`,
  `task_operations`. Миграция старых БД пересобирает `tasks` без потери событий.
- **TDD-хук старта.** `aks task start "..." --tag code` (или
  `--require-failing-test`) без DoR/падающего теста оставляет задачу в
  `blocked` с понятным списком причин; после `aks test record --status failing`
  повторный `start` переводит её в `in_progress`.
- **Quality gates.** В `.ai/quality.yml` добавлены `tdd` (`required`,
  `applies_to`, `failing_test_exists`, `tests_pass`, `mutation_score_min`,
  `min_adherence`, `penalties`), `test`, `dor`, `dod`, `quality_gates`,
  `review.human_required`; поддержаны алиасы `human_review_required_for`,
  `definition_of_done.checks`. Старые `quality_level/max/pass/groups` не изменены.
- **Доказательство RED.** `task_tests.ever_failed` сохраняет красную фазу
  после перевода теста в `passing`; `failing_test_exists` остаётся `true`.
- **Score.** Невыполненные TDD-критерии снижают итоговый score на штрафы из
  `tdd.penalties`; ошибка `done` показывает скорректированный score.
- **Bounded repair.** `aks test repair` считает попытки; после 3-й задача
  становится `blocked`, пишется `Reports/ABC-N.md` с попытками и ошибками,
  возвращается сообщение `Repair limit reached...`; `aks task unblock`
  возвращает в работу (и не обходит DoR/TDD у ещё не стартовавшей задачи).
- **DoR/DoD.** `aks task set-dor`; `aks test coverage|mutation`; `task done`
  проверяет тесты, покрытие, заполненный отчёт с RED/GREEN и самопроверкой,
  verifier/human approval.
- **Роли.** Созданы системные скиллы `tdd-protocol`, `tdd-test-writer`,
  `tdd-implementer`, `verifier`, `quality-gate`; `task-protocol` описывает
  DoR, вертикальные срезы, порядок ролей и REPORT RED/GREEN. `aks task verify`
  пишет одобрение верификатора/человека; закрытие без verifier заблокировано.
- **Рефлексия и ретро.** `aks reflect --suggest-rules` пишет правила с
  задачей-источником в `skills/lessons.md` (идемпотентно). `aks retro`
  агрегирует TDD adherence, средний score, score по группам, переделки,
  причины `blocked` и даёт 1–2 улучшения.
- **API.** `createKnowledgeStore` получил `tddStatus`, `taskRecordTest`,
  `taskRepair`, `taskVerify`, `taskCoverage`, `taskMutation`, `taskDone` с
  `operationId`/`expectedRevision`.

### BB-плагин `bb-plugin-aks`

- Инструменты `aks_tdd_status` (поля `failing_test_exists`, `tests_pass`,
  `mutation_score`, `repair_attempts`, покрытие, верификатор, проблемы) и
  `aks_task_done` с проверкой TDD/DoD-ворот, идемпотентностью `operationId` и
  защитой `expectedRevision`.
- CLI `bb aks tdd-status <ID>` и `bb aks task done <ID> ...`.
- Обновлены host adapter, RPC contract, runtime types, вендоренное ядро,
  README/README.ru и навык `aks-memory`.

### Документация

- `docs/dod.md`, `docs/aks.md`, `docs/integration-api.md`, README AKS и плагина,
  шаблоны `project-quality.yml` и `project-AGENTS.md`.

## 3. Result

### Проверки

- `npm test` (AKS): 39/39 тестов, включая новый `tests/aks/tdd.test.mjs` (11
  сценариев: старт-хук, DoR, DoD, repair/unblock, роли, verifier/human,
  reflect lessons, retro, миграция старой БД) и API-тест TDD.
- `npm run check`: синтаксис 28 файлов — OK.
- `bb-plugin-aks`: `npm test` 20/20, `npx tsc --noEmit` — 0 ошибок,
  `bb plugin build` — собраны server/app/host.
- Сценарии самопроверки запускались реально через CLI: без DoR/теста старт
  возвращает ошибку и оставляет задачу `blocked`; после `test record` старт
  проходит; при `tests_pass=false` `done` возвращает ошибку и score со
  штрафом; 3 вызова `test repair` дают `blocked` и отчёт; `task unblock`
  возвращает `in_progress`; `aks retro` отдаёт метрики; BB-инструмент
  `aks_task_done` блокирует неготовую задачу и не дублирует событие при
  повторе `operationId`.

### Самопроверка по задачам

**Задача 1 (TDD-хук старта).**
1. *Цель и достижение:* агент не может стартовать кодовую задачу без
   падающего теста. Достигнуто: `task start` без теста вернул статус 1,
   задача осталась `blocked`; после `test record --status failing` тот же
   `start` перевёл её в `in_progress`.
2. *Что проверил:* CLI-сценарии в `tdd.test.mjs` (без теста / после
   `failing` / без тега `code`), полный `npm test`.
3. *Что могло пойти не так:* задачи без тега `code` могли бы сломаться —
   проверено, они создаются в `in_progress` как раньше; повторный `start`
   мог бы создавать новый номер — проверено, он переиспользует ту же задачу.

**Задача 2 (TDD-группа и score).**
1. *Цель:* оценка учитывает TDD, `done` блокируется. Достигнуто: при
   `tests_pass=false` `task done` вернул ошибку; `score_penalty`/`adjusted_score`
   снизились; при mutation score 40 задача закрылась со score 7 вместо 8.
2. *Что проверил:* `test record failing/passing`, `task show --json`,
   `task done`, проверка `tdd` в шаблоне `quality.yml`.
3. *Что могло пойти не так:* старый формат `quality.yml` без секций `tdd` —
   парсер даёт значения по умолчанию только для тега `code`, старые проекты
   не блокируются; проверил существующие 27 тестов AKS.

**Задача 3 (Bounded repair loop).**
1. *Цель:* цикл починки ограничен. Достигнуто: после 3-го `test repair`
   задача стала `blocked`, создан `Reports/<ID>.md` с попытками и ошибками,
   получено точное сообщение об эскалации; `task unblock` вернул `in_progress`
   и сбросил счётчик.
2. *Что проверил:* CLI-сценарий трёх repair, содержимое отчёта, статус и
   счётчик после unblock, `operationId`-идемпотентность в API.
3. *Что могло пойти не так:* unblock мог бы обойти DoR/TDD у ещё не
   стартовавшей задачи — добавлена проверка и тест, что такой unblock
   отклоняется; существующий отчёт не затирается, а дополняется секцией.

**Задача 4 (DoR).**
1. *Цель:* старт без DoR невозможен. Достигнуто: ошибка перечисляет
   отсутствующие поля (`acceptance_criteria, test_plan, dependencies,
   constraints`), после `task set-dor` по всем полям старт проходит.
2. *Что проверил:* постепенное заполнение полей и вывод списка оставшихся,
   сохранение значений в `task show`, старт после заполнения.
3. *Что могло пойти не так:* DoR мог бы затронуть простые задачи — по
   умолчанию применяется только к `code`; проверил существующий тест простых
   задач.

**Задача 5 (DoD).**
1. *Цель:* `done` проверяет эксплуатационные критерии. Достигнуто: по очереди
   заблокированы отсутствие отчёта, незаполненный шаблон, отсутствие
   покрытия, покрытие 60<80, отсутствие RED/GREEN, отсутствие верификатора;
   после выполнения всех критериев задача закрылась `done`.
2. *Что проверил:* отдельные сценарии на каждый критерий в `tdd.test.mjs`,
   `docs/dod.md`.
3. *Что могло пойти не так:* шаблон отчёта мог бы считаться заполненным
   из-за строки про RED/GREEN — проверено, шаблон отклоняется; проверил
   обратную совместимость простых и сложных задач старыми тестами.

**Задача 6 (Роли).**
1. *Цель:* исключить самоодобрение. Достигнуто: без `verifier` `task done`
   возвращает `verifier approval is missing`; `verifier` не может одобрить
   задачу с падающими тестами; скиллы созданы и порядок
   `tdd-test-writer → tdd-implementer → verifier` закреплён в `task-protocol`.
2. *Что проверил:* наличие всех скиллов, порядок в тексте протокола,
   CLI-сценарии verifier pass/fail, human approval для тега `security`.
3. *Что могло пойти не так:* человек мог бы не найти путь для ручного
   одобрения чувствительных изменений — добавлен `--role human` и тест.

**Задача 7 (reflect).**
1. *Цель:* замкнуть обучение на ошибках. Достигнуто: после `blocked` задачи
   `aks reflect --suggest-rules` создал `skills/lessons.md` с задачей-
   источником и правилом; повторный запуск не создал дубль.
2. *Что проверил:* содержимое файла, `Source task: TDD-1`, `Rule:`,
   идемпотентность повторного запуска.
3. *Что могло пойти не так:* правило могло бы потерять источник — формат
   фиксирует `Source task` и причину; dry-run не пишет файл.

**Задача 8 (BB Memory Plugin).**
1. *Цель:* BB видит TDD-статус и блокирует раннее завершение. Достигнуто:
   `aks_tdd_status` вернул все четыре обязательных поля; `aks_task_done` и
   `bb aks task done` отклонили задачу с падающим тестом; повтор с тем же
   `operationId` вернул тот же результат и не создал дубль события.
2. *Что проверил:* плагинные тесты через fake host и реальный runtime
   (20/20), `tsc`, сборка плагина, счётчики `task_events` и `task_operations`.
3. *Что могло пойти не так:* устаревшая ревизия могла бы перезаписать задачу
   — проверено отклонение `expectedRevision: 999`; повтор с тем же
   `operationId`, но другим payload отклоняется как конфликт операции.

**Дополнительно из второго промпта (скорректированные задачи).**
- `tdd-protocol` с явным RED → GREEN → REFACTOR и правило проверки RED;
- расширенный `quality.yml`: `tdd.required`, `tdd.min_adherence`,
  `quality_gates`, `human_review_required_for`, `test.coverage`,
  `test.mutation_score`, при сохранении старых групп;
- вертикальная декомпозиция и DoR-фильтр в `task-protocol`;
- независимая роль `verifier` (tdd-verifier) и `quality-gate`;
- `aks retro` с TDD adherence, средним score, переделками, причинами blocked
  и 1–2 улучшениями — проверено тестом `aks retro aggregates...`;
- всё конфигурируется через `.ai/quality.yml` без сетевых зависимостей.

Score: 8/10. Pass threshold: 5. Criteria: `.ai/quality.yml`.
