# AKS: память, история и обучение агентов

AKS (Agent Knowledge System) — локальный слой поверх SQLite. Он даёт агентам короткие правила, память по запросу, поиск по истории диалогов и управление скиллами. Сеть и внешний LLM для базовой работы не нужны.

## Зачем

- Не грузить всю память в каждый промпт: всегда только короткий bootstrap.
- Не терять решения и предпочтения между сессиями и проектами.
- Не смешивать факты разных проектов.
- Хранить историю отдельно от оперативной памяти, чтобы поиск оставался быстрым.
- Автоматически извлекать кандидатов в факты и скиллы, но не активировать их без проверки.

## Установка с нуля

```bash
git clone https://github.com/tikhomirov/aks.git
cd aks
./install.sh --dry-run     # посмотреть план
./install.sh               # применить
```

`install.sh` вызывает `aks init`: настраивает конфиг, политики, SQLite-память, историю, адаптеры и фоновые задачи, синхронизирует скиллы из источников и линкует их агентам. Если репозитория ещё нет, он клонируется в `~/.local/share/aks/repo`.

Полезные варианты:

```bash
./install.sh --no-skills                 # только AKS, без источников скиллов
./install.sh --update-skills             # обновить источники скиллов
./install.sh --skills-repo <url|path>    # другой репозиторий собственных скиллов
./install.sh --agents opencode           # только OpenCode
./install.sh --no-import                 # без старых данных
./install.sh --no-timers                 # без фоновых задач
./install.sh --keep-claude-mem           # не отключать claude-mem runtime
./install.sh --offline                   # без сетевых проверок
```

Повторный запуск идемпотентен. `--dry-run` не создаёт даже каталоги.

## Что создаётся

```text
~/.local/bin/aks                     # CLI
~/.config/aks/config.json            # настройки
~/.config/aks/policy/bootstrap.md    # короткие правила для агентов
~/.config/aks/policy/routing.md      # когда что вызывать
~/.config/aks/agents/<agent>.json    # манифесты адаптеров
~/.config/aks/skills/active|drafts|archive/
~/.cache/aks/sources/                # кэш git-источников скиллов
~/.local/share/aks/aks.db            # память, проекты, скиллы
~/.local/share/aks/history.db        # сессии и реплики + FTS5
~/.local/share/aks/skills.lock.json  # pinned commit и хэши скиллов
~/.local/share/aks/backups/
~/.local/state/aks/                  # логи, состояние, eval
~/.config/systemd/user/aks-*.timer   # фоновые задачи (или cron)
```

Агентам добавляется управляемый блок `<!-- aks:managed -->` в их правила. Существующий текст не затирается.

## Уровни контекста

| Уровень | Что | Когда | Бюджет |
|---|---|---|---:|
| L0 | Bootstrap: поведение и маршрутизация | Всегда | ≤ 500 токенов |
| L1 | Рабочая память проекта и задачи | `aks recall` | ≤ 600 токенов |
| L2 | Знания: проектные факты, domain, скиллы | `aks recall` / `get` | ≤ 800 |
| L3 | История диалогов | `aks history` | ≤ 800 |
| L4 | Архив и сырые старые данные | не загружается | 0 |

## Команды

### Память

```bash
aks remember "Предпочитаю Pest" --scope global --type preference --key testing.framework
aks remember "В этом проекте PHPUnit" --scope project --type rule --key testing.runner
aks remember "Теперь используем Pest" --scope global --key testing.framework --replace

aks recall "какой тест-раннер?" --brief
aks recall --scope task --brief
aks recall "laravel" --project all --brief      # явно по всем проектам
aks get m_12
aks forget m_12
aks resolve m_13            # принять кандидата
aks resolve m_13 --reject   # отклонить
aks feedback m_12 --helpful # или --wrong
```

Правила:

- `--scope global` — общие предпочтения;
- `--scope domain --domain laravel` — опыт по технологии;
- `--scope project` — факты проекта (по умолчанию вне глобального контекста);
- `--scope task` — состояние длинной задачи, TTL 7 дней;
- `--scope agent` — особенности конкретного агента.

Новое значение по тому же ключу без `--replace` создаёт `proposed`-кандидат и показывает конфликт. Это защита от молчаливой перезаписи.

### История

```bash
aks ingest --all                  # OpenCode + claude-mem
aks history "что решили по деплою" --brief
aks history "авторизация" --agent opencode --days 90
aks session ses_...
```

Сырая история живёт в `history.db`. Память (`aks.db`) остаётся маленькой и быстрой.

### Проект

```bash
cd /path/to/project
aks project init --code ABC [--skills none|a,b] [--dry-run] [--upgrade]
aks project skills link laraway pest-testing
aks project info
aks doctor --project
```

`aks project init` — агентский onboarding, а не только создание папок:

- код проекта обязателен: ровно три латинские заглавные буквы, уникальные в AKS;
- определяется стек, версии, пакетные менеджеры, тесты, линтеры, статический анализ, CI, Docker;
- определяются модули, точки входа, интеграции, проблемы и концепции;
- создаются `AGENTS.md`, `.ai/{index.md,glossary.md,QUALITY.md,TASKS.md,HANDOFF/,Knowledge/,Reports/}`;
- `Knowledge/stack.md` пишется как черновик детекции с пометкой «проверить агенту»;
- `.project-id` не создаётся; код дублируется в `AGENTS.md` строкой `Код проекта: ABC`;
- подходящий скилл подключается автоматически; при выборе между равнозначными init возвращает рекомендацию и альтернативы — агент задаёт один вопрос человеку и вызывает `aks project skills link <name>`.

`--upgrade` аккуратно переносит старые проекты: `.ai/Memory` → `.ai/HANDOFF`, пустой `Proposals` удаляет, непустой сохраняет в `~/.local/share/aks/backups/`, `.project-id` убирает с резервной копией. Без `--upgrade` старые папки не трогаются.

### Задачи

```bash
aks task start "Починить повторные вебхуки"   # выдаёт ABC-1
aks task list
aks task show ABC-1
aks task status ABC-1 blocked
aks task reopen ABC-1
aks task done ABC-1                            # простая задача
aks task report ABC-2                          # Reports/ABC-2.md
aks task done ABC-2 --score 8 --report         # сложная задача
aks task sync                                  # перестроить .ai/TASKS.md
```

- ID: `ABC-{num}`, номер только растёт и не переиспользуется.
- Описание — одна строка до 100 символов.
- Статусы: `in_progress` (в работе), `blocked` (заблокирована), `done` (выполнена), `not_done` (не выполнена), `cancelled` (отменена).
- `done`, `not_done`, `cancelled` — финальные; вернуть в работу можно только `aks task reopen`.
- `.ai/TASKS.md` — генерируемое зеркало AKS с колонками `ID | Description | Status`; вручную не редактируется.

Сложная задача — это `.ai/HANDOFF/`, отдельный git-worktree, изменение архитектуры/контракта/интеграции/схемы данных, рискованные изменения в проде или явная просьба человека. Для неё обязателен отчёт `Reports/ABC-12.md` с тремя разделами: зачем, что делали и как, итог.

Оценка ставится по `.ai/QUALITY.md`: `quality-level` (версия критериев), сумма групп 0–10, `pass: 5`. `score < 5` → `not_done`, иначе `done`. Оценка принимается только вместе с отчётом; простая задача закрывается без отчёта и оценки.

### Скиллы

```bash
aks skills sync                 # установить/обновить скиллы из источников
aks skills sync --update        # обновить источники и синхронизировать
aks skills sync --dry-run       # показать план без записи
aks skills sync --force         # принять существующие неуправляемые каталоги с резервной копией
aks skills sources              # источники, pinned commit и скиллы
aks skills list
aks skills search "деплой"
aks skills learn --name deploy-check --description "Используй когда…" --file SKILL.md
aks skills promote deploy-check
aks skills archive old-skill
aks skills audit
aks skills curate
```

Источники описаны в `skills/sources.json`: внутренние скиллы (`origin: system`, `locked: true`) и внешние git-репозитории с `ref`/`include`/`exclude`. Собственный репозиторий скиллов по умолчанию — `tikhomirov/skills` (переопределяется `--skills-repo` или `AKS_SKILLS_REPO_URL`). Клоны кэшируются в `~/.cache/aks/sources`, pinned commit пишется в `skills.lock.json`. Скиллы из источников нельзя перезаписать через `aks skills learn` — правьте исходный репозиторий и запускайте `aks skills sync`.

Черновики не видны агентам. Активируются вручную после проверки. Куратор трогает только скиллы с `origin: agent` и `locked = 0`.

### Обслуживание

```bash
aks doctor
aks selftest
aks stats
aks backup
aks export
aks maintain
aks reflect
aks timers status
```

### MCP (опционально)

OpenCode получает локальный MCP автоматически. Инструменты: `memory_recall`, `memory_get`, `history_search`, `memory_remember`. Для остальных агентов спецификация лежит в `~/.config/aks/agents/<agent>.json`.

## Области и изоляция

Проектные записи видны только своему проекту. Domain-записи — только проектам с этим доменом. Global — всем. `--project all` и `--all-projects` включаются только явно.

## Точность и рост

- один факт — один ключ;
- источник, дата и уверенность у каждой записи;
- `proposed` для догадок, `disputed` для конфликтов;
- `superseded` вместо удаления;
- TTL задач, квоты, decay, архив;
- redaction секретов при записи и импорте;
- FTS5 без эмбеддингов; при необходимости позже можно добавить `sqlite-vec`.

## Фоновая работа

| Задача | Расписание | Что делает |
|---|---|---|
| capture | каждые 15 мин | забирает новые сессии OpenCode/claude-mem |
| reflect | 03:10 | извлекает кандидатов по паттернам |
| maintain | 04:10 | дедуп, decay, квоты, reindex |
| curator | вс 05:10 | архив неиспользуемых скиллов |
| backup | 02:20 | копии баз, retention 14 |
| doctor | пн 06:10 | проверка состояния |

Reflection по умолчанию детерминированный, без LLM. Если нужен LLM — подключи внешнюю команду отдельно; кандидаты всё равно попадают в `proposed`.

## claude-mem

claude-mem используется как источник эпизодической истории. При установке его observations и summaries импортируются в `history.db`. После успешного импорта runtime отключается:

- MCP `claude-mem` удаляется из `opencode.json` (с резервной копией);
- плагин переносится в `plugins/disabled/`;
- база остаётся read-only архивом.

Флаг `--keep-claude-mem` сохраняет runtime. Повторный импорт: `aks ingest --claude-mem`.

## Безопасность

- Данные лежат в `~/.local/share/aks`, права `0700`.
- Секреты вырезаются на входе (`sk-…`, токены, приватные ключи).
- MCP и CLI не ходят в сеть.
- Импорт из claude-mem не копирует настройки и ключи, только тексты наблюдений и сводок.
- `aks uninstall` удаляет адаптеры и таймеры, данные сохраняет. `--purge --yes` удаляет и данные.

## Тесты

```bash
make check
make test
node --test tests/aks/aks.test.mjs
```

Проверяются: установка и dry-run, идемпотентность, жизненный цикл памяти, изоляция проектов, redaction, ingest истории, reflect, импорт Markdown, скиллы и синхронизация источников, проекты и задачи, детекция стека, отчёты и оценки, MCP, backup, uninstall.

Поведенческие сценарии: `aks eval list`. Запуск на конкретном агенте:

```bash
aks eval run --cmd "opencode run" --runs 3
```

`--cmd` получает промпт в stdin или вместо `{prompt}`. Отчёт пишется в `~/.local/state/aks/eval.json`.

## Ограничения v1

- Автоматически настраивается OpenCode; остальные агенты получают манифест и инструкции.
- Семантический поиск выключен.
- LLM-reflection не обязателен.
- Проектный уровень запускается отдельно: `aks project init --code ABC` (обычно через `ai-docs-setup`).
- Бэклог задач до старта не ведётся: задача создаётся, когда начинается работа.
- Код проекта после создания не меняется.
