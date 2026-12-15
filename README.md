# AKS — Agent Knowledge System

Локальная память, история диалогов, поиск и управление скиллами для AI-агентов (OpenCode, Claude Code, Codex, Pi и др.). Работает поверх SQLite, без обязательной сети и внешнего LLM.

## Что умеет

- **Память по запросу**: bootstrap ≤ 500 токенов, `aks recall` ≤ 600 токенов на 5 карточек, история ≤ 800 токенов и только по запросу.
- **Контроль точности**: ключи, версии, `superseded` вместо удаления, источник/дата/уверенность, статусы `proposed/disputed/stale/archived`, TTL задач, квоты и redaction секретов.
- **Изоляция проектов**: scope `global`, `domain`, `project`, `task`, `agent`; проектные факты не смешиваются.
- **Проекты и задачи**: код `ABC`, задачи `ABC-N` со статусами, `.ai/TASKS.md` как зеркало AKS, отчёты и оценка по `.ai/QUALITY.md`.
- **История**: отдельная `history.db` с FTS5; импорт OpenCode и claude-mem (claude-mem после импорта отключается и остаётся архивом).
- **Скиллы**: внутренние скиллы системы (`memory-protocol`, `ai-docs-setup`) и внешние источники из git-репозиториев с pinned commit; черновики, аудит, куратор и лимит активных скиллов.
- **Фон**: systemd user-таймеры (fallback — cron) для capture, reflect, maintain, curator, backup, doctor.
- **MCP (опционально)**: `memory_recall`, `memory_get`, `history_search`, `memory_remember`.

## Установка

Нужны Node.js 22+ и Git.

```bash
git clone https://github.com/tikhomirov/aks.git
cd aks
./install.sh --dry-run     # посмотреть план, ничего не записывая
./install.sh               # применить
```

Если репозитория ещё нет, `install.sh` клонирует его в `~/.local/share/aks/repo`.

Полезные флаги:

```bash
./install.sh --no-skills                 # только AKS
./install.sh --update-skills             # обновить источники скиллов
./install.sh --skills-repo <url|path>    # другой репозиторий собственных скиллов
./install.sh --agents opencode           # только OpenCode
./install.sh --no-import                 # без импорта старых данных
./install.sh --no-timers                 # без фоновых задач
./install.sh --keep-claude-mem           # не отключать claude-mem runtime
./install.sh --offline                   # без сети
```

Повторный запуск идемпотентен. `--dry-run` не создаёт каталоги, БД и lock-файлы.

## Быстрый старт

```bash
aks remember "Предпочитаю Pest" --scope global --type preference --key testing.framework
aks recall "какой тест-раннер?" --brief
aks history "что решили по деплою" --brief
aks project init --code ABC
aks task start "Починить повторные вебхуки"
aks task done ABC-1
aks doctor
```

## Скиллы

Манифест источников — `skills/sources.json`. Внутренние скиллы лежат в `skills/internal/`, собственные и внешние подключаются как git-источники:

```bash
aks skills sync              # установить/обновить скиллы из источников
aks skills sync --update     # сначала подтянуть изменения источников
aks skills sync --dry-run    # показать план без записи
aks skills sources           # список источников, версий и скиллов
aks skills list              # активные скиллы
aks skills learn ...         # создать черновик скилла
aks skills promote <name>    # активировать после проверки
```

Скиллы живут в `~/.config/aks/skills/{active,drafts,archive}`, кэш источников — в `~/.cache/aks/sources`, lock-файл — в `~/.local/share/aks/skills.lock.json`. Скиллы из источников (`origin: system|external`) защищены от перезаписи агентом: правки вносятся в исходный репозиторий, затем `aks skills sync`.

## Документация

- [docs/aks.md](docs/aks.md) — полное руководство: команды, уровни контекста, фон, claude-mem, безопасность.
- `aks --help` — краткая справка CLI.

## Разработка

```bash
make check
make test
node --test tests/aks/aks.test.mjs
```

Требования: Node.js 22+, `node:sqlite` (встроен). Тесты используют временные каталоги и не трогают домашние данные.
