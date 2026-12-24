# AKS-45. Плагин Claude Code для AKS: MCP, hooks, skills и автоустановка при aks init

## 1. Why

Нужен полноценный плагин Claude Code для AKS: локальный marketplace, MCP-сервер через launcher, hooks для bootstrap и импорта транскриптов, skill, автоматическая установка/включение при `aks init --agents claude`, отключение claude-mem после импорта, очистка при `aks uninstall`, проверки в `aks doctor` и документация.

Успех: все сценарии из `tests/aks/claude-plugin.test.mjs` проходят, unit-тесты новых функций проходят, полный `npm test`, `npm run check` зелёные, существующие адаптеры (OpenCode/Codex/Pi/BB) не затронуты.

## 2. What we did and how

### Изменённые и новые файлы

Плагин:
- `.claude-plugin/marketplace.json`
- `plugin/claude-code/.claude-plugin/plugin.json`
- `plugin/claude-code/.mcp.json`
- `plugin/claude-code/hooks/hooks.json`
- `plugin/claude-code/scripts/aks-launcher.mjs`
- `plugin/claude-code/scripts/aks-hook.mjs`
- `plugin/claude-code/skills/aks/SKILL.md`
- `plugin/claude-code/README.md`

Код:
- `src/aks/modules/agent-adapters/claude-plugin.mjs` — CLI/файловая установка плагина, strict JSON + backup/атомарная запись, dry-run, `--no-mcp`, отключение `claude-mem@*`, uninstall, doctor-проверки `claude-plugin`/`claude-mcp`.
- `src/aks/modules/agent-adapters/claude-hook.mjs` — обработчик `hook claude <event>`: SessionStart JSON-контекст ≤500 токенов, импорт `transcript_path` для остальных событий, устойчивость к битому stdin/ошибкам.
- `src/aks/modules/history/index.mjs` — `ingestClaudeCode`: разбор JSONL (user/assistant/tool_use/tool_result), redact, hash-дедуп, привязка к проекту по cwd, идемпотентность.
- `src/aks/modules/operations/init.mjs` — автоустановка плагина для агента `claude`, plugin-managed режим CLAUDE.md, сохранение состояния импорта claude-mem с/без `--keep-claude-mem`, отключение `enabledPlugins['claude-mem@*']=false`, статус в `runInitCli`.
- `src/aks/modules/operations/doctor.mjs` — проверки Claude plugin/MCP (отсутствие `~/.claude` не ошибка).
- `src/aks/cli.mjs` — ветки `hook`, `ingest --claude-code --file`, очистка Claude-интеграции в `uninstall`.
- `src/aks/util.mjs` — boolean-флаг `claude-code`.
- `package.json` — `.claude-plugin` и `plugin` в `files`.

Тесты и документация:
- `tests/aks/claude-plugin-unit.test.mjs` — 2 unit-теста (`resolveAksBin`, `invocationFor`).
- `docs/aks.md`, `README.md` — установка плагина, hooks, MCP, `--no-mcp`, `--keep-claude-mem`, uninstall, doctor.

### RED

До реализации test-writer записал падающий контракт `tests/aks/claude-plugin.test.mjs` (RED run `run_my1whqij_628deb68`, artifact `4a8d373d0961c38a17c7b9f0c1bb6d4358a4c24c22760d3006fd0d056742519d`).

### GREEN

Записаны реальные прогоны через `aks task run` на текущем артефакте (HEAD `b05073c`):
- `run_my1xkhdn_706bfedc` — `green-claude-plugin`, integration, `node --test tests/aks/claude-plugin.test.mjs`, exit 0.
- `run_my1xki15_e8e25b2a` — `green-claude-plugin-unit`, unit, `node --test tests/aks/claude-plugin-unit.test.mjs`, exit 0.
- `run_my1xkwyj_35929a5d` — `syntax-check`, check, `npm run check`, exit 0.
- `run_my1xl7ve_a87e4933` — `red-claude-plugin` (GREEN-прогон под тем же именем теста, что RED), integration, exit 0.

Предыдущие GREEN-прогоны на артефакте до коммита AKS-44: `run_my1x1cru_8eedb5d1`, `run_my1x1dir_335f5582`, `run_my1x1t5l_4c836f1c`, `run_my1x3mif_197228ea` (инвалидированы сменой HEAD, перезапущены выше).

Дополнительно локально:
- `node --test tests/aks/claude-plugin.test.mjs tests/aks/claude-plugin-unit.test.mjs` — все 14 тестов прошли.
- `npm test` — 406/406 тестов прошли, 0 падений.
- `npm run check` — Syntax OK: 152 files.
- Coverage новых модулей (`node --test --experimental-test-coverage`): `claude-plugin.mjs` 83.13%, `claude-hook.mjs` 94.44%, `aks-launcher.mjs` 68.27%; записано `coverage: 82%` через `aks task metrics`.

## 3. Result

Все acceptance criteria реализованы: плагин поставляется в репозитории и npm-пакете, `aks init` для claude использует mock/реальный CLI и файловый fallback идемпотентно с backup и dry-run, `--no-mcp` и `--keep-claude-mem` работают, uninstall сохраняет данные и чужие плагины, doctor проверяет плагин и MCP, hooks безопасны и идемпотентны, документация обновлена.

Отклонение от контракта: строка `aks ingest ...` в `HELP` оставлена без изменений, потому что существующий контракт-тест `legacy Core contracts` сверяет точный текст help; поддержка `--claude-code` при этом работает и описана в docs.

Score: —/10. Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. Цель: довести RED-контракт AKS-45 до GREEN без поломки существующих адаптеров и тестов — достигнута, все 406 тестов и syntax-check проходят.
2. Проверено: `node --test tests/aks/claude-plugin.test.mjs` (12/12), unit (2/2), полный `npm test` (406/406), `npm run check`, покрытие новых модулей через `--experimental-test-coverage`.
3. Риски: битый JSON в `~/.claude/settings.json` не перезаписывается и даёт ошибку; `dry-run` ничего не пишет и не вызывает CLI; секреты редактируются в истории; повторные импорт/init идемпотентны; `uninstall` не трогает `claude-mem`, чужие плагины и данные AKS.
