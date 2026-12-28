# Рабочий процесс AKS и BB: роли, цикл задачи, навыки и миграция истории

Документ описывает, как человек, оркестратор, исполнители и проверяющий работают с AKS
внутри BB и в обычном терминале. AKS хранит задачи, память и историю в локальном SQLite;
проектные документы и отчёты остаются обычными файлами в репозитории.

## 1. Участники и роли

Канонический источник ролей и политики — модуль ассистентов AKS
(`src/aks/modules/assistants/catalog.json`). Роли сгруппированы в касты
`elite`, `management`, `workers`; каста задаёт уровень полномочий, а роль —
зону ответственности. BB потребляет контракт (`vendor/assistants.json`) и не
определяет роли самостоятельно.

| Роль (`role`) | Каста | Кто это | Что делает |
|---|---|---|---|
| `human` | — | человек/владелец | ставит цель, подтверждает спорные решения, утверждает чувствительные изменения (`security`, `payments`, `data_migrations`) |
| `strategist` | `elite` | стратег/CTO | задаёт направление, ценность, дифференциацию, цели, метрики и guardrails; ведёт стратегические циклы и решения; единственная разрешённая запись — корневой `STRATEGY.md` (тред работает в режиме только чтения, модель возвращает структурированное предложение `aks:strategy-proposal:v1`, а доверенный runtime AKS проверяет роль и проект и выполняет узкую запись; прямые правки файлов блокирует хост) |
| `orchestrator` | `management` | главный агент/тред | уточняет цель, раскладывает работу на задачи, назначает исполнителей и проверяющего, следит за DoR/DoD |
| `planner` | `management` | планировщик/PM | превращает стратегию в план (scope, риски, rollback) и декомпозирует в задачи с DoR; не реализует изменения |
| `architect` | `management` | архитектор | определяет архитектуру в пределах стратегии и передаёт решения исполнителям; не реализует изменения |
| `test-writer` | `workers` | агент-исполнитель | пишет падающий тест по спецификации (RED) |
| `implementer` | `workers` | агент-исполнитель | пишет минимальный код, чтобы тест стал зелёным (GREEN), заполняет отчёт; не принимает собственную работу |
| `verifier` | `workers` | отдельный агент/тред | независимо перепроверяет тесты, отчёт, RED/GREEN и гейты качества; не изменяет реализацию |
| `researcher` | `workers` | агент-исследователь | собирает проверяемые факты в режиме чтения |

Роли и их границы можно посмотреть командой:

```bash
aks assistants list              # id, каста и границы каждой роли
aks assistants prompt [role]     # системный промпт роли (по умолчанию orchestrator)
```

Пользовательские роли задаются в `assistants.json` в каталоге конфигурации AKS
(`~/.config/aks/assistants.json`; при `AKS_HOME` — `<AKS_HOME>/config/assistants.json`):
объект по ID роли с полями `profile`, `caste`, `boundaries`; каста должна совпадать
с кастой базового профиля.

У задачи есть необязательные поля:

- `role` — роль, за которую она отвечает (`strategist`, `orchestrator`, `planner`,
  `architect`, `test-writer`, `implementer`, `verifier`, `researcher`, `human`);
- `assignee` — идентификатор агента/треда-исполнителя (например, id BB-треда);
- `kind` — тип работы: `code`, `docs`, `non-code`.

Назначение:

```bash
aks task start "Добавить экспорт заказов" --kind code --role implementer --assignee thr_abc
aks task assign ABC-1 --role verifier --assignee thr_review
aks task show ABC-1 --json
```

Важное правило: **проверяющий не может быть тем же агентом/тредом, что исполнитель**.
Если у задачи заполнен `assignee`, а API `taskVerify` вызван с тем же `context.agentId`
(в BB это id треда), AKS отклоняет проверку:
`Verifier must be a different agent/thread than assignee`. Если `agentId` не передан
(человек в CLI), проверка не блокируется; `actor` всё равно фиксируется в
`task_verifications`.

Оркестратор в BB передаёт `agentId = threadId`, поэтому разные треды автоматически
разделяются на исполнителя и проверяющего.

## 2. Цикл задачи: DoR → RED → GREEN → Verify → Done → Retro

### 2.1. Ask-me: минимальное уточнение перед задачей

Перед `aks task start` используйте навык `ask-me`, если цель, границы, критерии
приёмки или план тестов неясны:

- не допрашивайте пользователя обо всём; факты ищите сами в проекте (файлы, тесты,
  `AGENTS.md`, `.ai/`, `aks recall`, `aks history`);
- простая задача — 3–5 вопросов, средняя — 5–8, сложную делите на ветки/срезы;
- каждый вопрос сопровождайте рекомендуемым ответом по умолчанию;
- задавайте вопросы одним раундом или по одному, если следующий зависит от предыдущего;
- остановитесь, когда задачу можно сформулировать одним предложением и заполнить DoR;
- выберите `kind` и `role`;
- не создавайте задачу, пока цель не ясна.

### 2.2. DoR (Definition of Ready)

Для задач `code` в проекте с настроенными секциями `.ai/quality.yml` AKS требует
заполнить DoR до старта работы:

- `acceptance_criteria` — проверяемые входы, выходы и граничные случаи;
- `test_plan` — как будут проверены RED и GREEN;
- `dependencies` — зависимости от людей, сервисов, данных;
- `constraints` — что нельзя менять.

```bash
aks task start "Короткое описание" --tag code   # вернёт ID и список недостающих полей
aks task set-dor --task ABC-1 --field acceptance_criteria --value "При пустом вводе возвращается 400"
```

Если DoR заполнить нельзя, задача остаётся `blocked` с причиной.

### 2.3. RED

Пишется тест по спецификации до production-кода. Результат фиксируется в AKS:

```bash
aks test record --task ABC-1 --status failing --name feature.test
aks task start ABC-1        # blocked → in_progress
```

Без записи падающего теста гейт TDD не пропустит старт задачи.

### 2.4. GREEN

Пишется минимальный код, тест переводится в `passing`, фиксируются покрытие,
мутация (если настроено), отчёт с явным упоминанием `RED` и `GREEN`:

```bash
aks test record --task ABC-1 --status passing --name feature.test
aks test coverage --task ABC-1 --percent 85
aks test mutation --task ABC-1 --score 70
aks task report ABC-1
# заполнить .ai/reports/ABC-1.md: RED ... GREEN ... и self-check
```

### 2.5. Verify

Проверяющий тред/агент независимо перезапускает тесты, проверяет отчёт, граничные
случаи, отсутствие выдуманных API и секретов, затем записывает результат:

```bash
aks task verify --task ABC-1 --note "тесты перезапущены независимо; RED/GREEN подтверждены"
aks task verify --task ABC-1 --fail --note "тест не воспроизводит баг"
```

Для тегов из `human_review_required_for` (например `security`, `payments`,
`data_migrations`) нужно явное подтверждение человека:

```bash
aks task verify --task ABC-1 --role human --note "согласовано человеком"
```

### 2.6. Done

```bash
aks task done ABC-1                                  # простая задача без отчёта
aks task done ABC-1 --score 8 --report               # сложная задача с отчётом и оценкой
```

Гейты DoD из `.ai/quality.yml` проверяют TDD, тесты, покрытие, отчёт, verifier и
human review. Если оценка ниже `pass`, задача закрывается как `not_done`. После трёх
неудачных попыток `aks test repair` задача становится `blocked` и ждёт человека
(`aks task unblock --task ABC-1`).

### 2.7. Retro

```bash
aks retro
```

`aks retro` показывает соблюдение TDD, среднюю оценку, переделки (`reopen`/`not_done`),
частые причины блокировок и предлагает улучшения процесса. `aks reflect --suggest-rules`
записывает уроки в `skills/lessons.md`.

## 3. Где обязателен человек

Человек нужен, когда:

- нельзя определить цель или принять продуктовое решение;
- задача заблокирована внешним доступом, секретами или ожиданием;
- исчерпан лимит `aks test repair` (3 попытки);
- тег задачи входит в `human_review_required_for` (безопасность, платежи, миграции);
- глобальные навыки (`skills` table, `~/.config/aks/skills/active`) создаются,
  меняются, продвигаются или архивируются — это зона человека;
- нужно установить внешний источник навыков или внешний навык из интернета;
- миграция истории (`aks import claude-mem --apply`) запускается на реальных данных
  после просмотра dry-run;
- нужно удалить данные или сделать `--purge`.

Агент может сам: заводить/обновлять/продвигать/архивировать **проектные** навыки,
вести задачи, писать память проекта, запускать тесты и отчёты.

## 4. «Используй AKS» и работа без AKS

Когда пользователь пишет «используй AKS», нажимает кнопку/команду в BB или запускает
тред в проекте с AKS, происходит следующее:

1. Агент читает `AGENTS.md` и управляемый блок `<!-- aks:managed -->`, при необходимости
   `.ai/INDEX.md`, `.ai/TASKS.md`, `AGENTS.md` проекта.
2. Через MCP/CLI вызывает `aks recall` / `aks history` только по необходимости (память не
   грузится целиком в промпт).
3. Загружает подходящие навыки: глобальные и проектные из `.agents/skills`.
4. Уточняет задачу (`ask-me`), затем `aks task start` и проходит цикл
   DoR → RED → GREEN → Verify → Done → Retro.
5. Пишет подтверждённые факты в память проекта, отчёт — в `.ai/reports/<ID>.md`.

Без AKS агент работает только с текущим контекстом чата и файлами репозитория: пропадают
межсессионная память, единый реестр задач, гейты DoR/TDD/DoD, независимая проверка,
история диалогов и учёт навыков. Ничего не ломается, но решения приходится повторять,
а контроль качества держится только на дисциплине промпта.

## 5. Глобальные и проектные навыки

### Глобальные навыки

- Живут в таблице `skills` и каталоге `~/.config/aks/skills/{active,drafts,archive}`.
- Управляются человеком: `aks skills learn`, `promote`, `archive`, `sync` (синхронизация
  внутренних и внешних источников).
- Агент их **не меняет**. `projectSkillDraft` не может писать в глобальную таблицу.

### Проектные навыки

Проектные навыки — отдельный scope:

- таблица `project_skills(id, project_id, name, description, status, origin, path, hash, ...)`;
- реальные файлы в `<project>/.agents/skills/<name>/SKILL.md` (не симлинки на глобальные);
- статусы `draft` → `active` → `archived`; происхождение `agent` или `user`;
- имя не может пересекаться с глобальным активным/черновым навыком — ошибка
  `Skill name conflicts with global skill`.

Агент видит оба набора: глобальные плюс проектные текущего проекта. Команды и API:

```bash
aks project skills list [--all] [--json]
aks project skills draft --name deploy-check --description "Use when deploying" --body "..."
aks project skills promote deploy-check
aks project skills archive deploy-check
aks project skills sync
```

В Integration API: `projectSkillsList`, `projectSkillGet`, `projectSkillDraft`,
`projectSkillTransition`, `projectSkillsSync`. Все они работают только в контексте
проекта и не трогают глобальные навыки.

`aks project init` и `aks project skills link` больше не создают симлинки глобальных
навыков в проекте. `aks project skills sync` удаляет старые AKS-managed симлинки из
`.agents/skills`, указывающие в глобальный `active`, регистрирует реальные каталоги
проекта и убирает записи об отсутствующих файлах.

### Встроенные и внешние источники

- `skills/aks/` — системные навыки AKS (входит в репозиторий и npm-пакет),
  включая `ask-me`, `tdd-protocol`, `tdd-test-writer`, `tdd-implementer`,
  `verifier`, `quality-gate`, `task-protocol`, `skills-protocol`,
  `memory-protocol`, `ai-docs-setup`.
- `skills/sources.json` содержит источник `mattpocock/skills`
  (`https://github.com/mattpocock/skills.git`, ref `main`, `origin: external`) с
  `include`/`exclude`: подключаются инженерные и продуктовые навыки, но исключаются
  конфликтующие имена (`grilling`, `wayfinder`, `ask-me`, `grill-with-docs`,
  `setup-matt-pocock-skills`). Синхронизация: `aks skills sync [--update] [--dry-run]`.

## 6. BB-механики

AKS встраивается в BB через Integration API (`createKnowledgeStore`), где
`context.projectId` — канонический проект AKS, `context.agentId` — id треда/агента,
а `context.taskId` — внешняя задача при необходимости.

- **`threads.spawn` / дочерние треды.** Оркестратор создаёт дочерние треды под роли
  `test-writer`, `implementer`, `verifier` и передаёт `assignee = threadId`. Проверяющий
  всегда отдельный тред: self-verify блокируется сравнением `assignee` и `agentId`.
- **Provider/model picker.** Модель/провайдер выбираются для каждого треда отдельно;
  роли и `kind` задачи сохраняются в AKS, поэтому смена модели не теряет контекст
  задачи и историю проверки.
- **Worktree.** Тред может работать в отдельном worktree. Привязка проекта идёт по
  каноническому пути/имени: `bindProject({ path, ... })` и резолвер истории
  (`findProjectByPath`, worktree → базовый проект по имени папки) сводят worktree к
  одному проекту AKS. Задачи, память и отчёты остаются в одном проекте.
- **Parent-child.** Родительский тред оркестратора видит отчёты и статусы дочерних,
  а дочерние пишут факты в тот же проект; `context.source`/`sourceRef` фиксируют, откуда
  пришла запись.

Кейсы из гайда BB «Orchestrate coding agents»
(https://getbb.app/guides/orchestrate-coding-agents):

- **Build + review.** Один тред реализует (`implementer`), второй независимо проверяет
  (`verifier`). В AKS: две роли/два `assignee`, `taskAssign`, `taskVerify` от другого
  `agentId`, отчёт с RED/GREEN и гейты DoD.
- **Manager.** Оркестратор-менеджер держит список задач, назначает исполнителей, следит
  за DoR/DoD и эскалирует человеку блокировки. В AKS: `taskList`, `taskAssign`,
  `retro`, статусы `blocked`/`not_done`.
- **Fan-out workflow.** Несколько независимых подзадач запускаются параллельно в разных
  worktree/тредах. В AKS: вертикальные срезы с собственными ID, общий канонический проект,
  разные `assignee`, затем сведение результатов и проверка.
- **Automation.** Регулярные проверки/ретро/синхронизация через BB automations и
  системные таймеры AKS (`aks timers`, `aks maintain`, `aks reflect`, `aks skills sync`).

## 7. Миграция claude-mem и canonical-привязка истории

Старые записи claude-mem импортируются в `history.db` и привязываются к каноническим
проектам AKS по `sdk_sessions.cwd` и имени проекта:

```bash
aks import claude-mem --dry-run --json   # карта project/cwd → canonical/legacy, counts, remap
aks import claude-mem --apply --json     # бэкап, привязка, импорт prompts/сессий, отчёт
aks project prune-legacy --dry-run
aks project prune-legacy --apply
```

Что делает миграция:

- связывает observations, session_summaries и user_prompts с `sdk_sessions` по
  `memory_session_id` / `content_session_id`;
- выбирает canonical проект по `cwd` (самый длинный существующий путь, worktree → базовый
  проект по имени папки), затем по имени проекта (включая `name/...` → `name`), затем
  создаёт проект с путём для существующей на диске папки без записи; неизвестные пути
  остаются в `legacy_*`;
- импортирует `user_prompts` как `role='user'`, observations как `observation`,
  summaries как `summary`; новые сессии — по `sdk_sessions` (`cm:<memory_session_id>`),
  старые `cm:<slug>` совместимы и не дублируются;
- в транзакции перепривязывает уже импортированные turns из `legacy_*` на canonical
  `project_id` по `source_path#observation:id` / `#summary:id` / `#prompt:id`;
- пишет мета-ключ `claudeMem.migration` и делает backup БД перед `--apply`; повторный
  `--apply` идемпотентен;
- `prune-legacy --apply` архивирует (`archived_at`, без физического удаления) только
  пустые `legacy_*` проекты без задач, памяти и turns; архивные проекты не показываются
  в обычном `aks project list` (см. `--all`) и не участвуют в поиске дублей.

## 8. Ссылки

- [README.md](../README.md) — обзор и быстрый старт.
- [docs/aks.md](aks.md) — команды, уровни контекста, безопасность.
- [docs/dod.md](dod.md) — DoR/DoD, TDD-хуки и гейты качества.
- [docs/integration-api.md](integration-api.md) — Integration API для BB-плагина.
- [BB guide: Orchestrate coding agents](https://getbb.app/guides/orchestrate-coding-agents).
