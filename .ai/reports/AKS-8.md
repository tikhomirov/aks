# AKS-8. Убрать дубли MCP и выровнять контекст/инструкции AKS для OpenCode и BB

## 1. Why

В связке BB + OpenCode одновременно были доступны два набора AKS-инструментов: `bb-bridge.aks_*` от BB-плагина и `aks.memory_*` / `aks.skills_*` от MCP-сервера, зарегистрированного в `~/.config/opencode/opencode.json`. MCP также определял проект по `cwd` и мог автоматически создавать мусорные проекты (`thr_*`, `tmp`), а managed-блок `AGENTS.md` требовал CLI-команды вместо инструментов сессии.

Цель: один инструмент-поверхность в BB+OpenCode, корректный контекст проекта для MCP в standalone OpenCode и непротиворечивые инструкции.

## 2. What we did and how

RED (тесты падали до реализации):
- `tests/aks/aks.test.mjs` → `MCP disables its tools when AKS_MCP_DISABLE=1`: `tools/list` возвращал 8 инструментов вместо пустого списка, `tools/call` не возвращал ошибку отключения.
- `tests/aks/aks.test.mjs` → `MCP does not create projects from unregistered cwd and supports AKS_PROJECT_ID`: `memory_remember` из незарегистрированного `cwd` создавал проект и не использовал `AKS_PROJECT_ID`.
- `tests/aks/aks.test.mjs` → `managed bootstrap prefers session AKS tools over CLI-only instructions`: managed-блок всё ещё требовал `aks recall` CLI.

GREEN:
- `src/aks/mcp.mjs`: `AKS_MCP_DISABLE=1|true` отключает поверхность инструментов (`tools/list: []`, понятная ошибка на `tools/call`, `instructions` в `initialize`); `AKS_PROJECT_ID` подставляется по умолчанию в `memory_recall`, `memory_remember`, `history_search`; MCP-запись вызывает `remember` с `createProject: false`; уточнены описания `memory_remember` и `skills_learn` (глобальный draft, проектные навыки — через `aks project skills draft`).
- `src/aks/memory.mjs`: `remember` поддерживает `createProject: false` и возвращает понятную ошибку без автосоздания проекта.
- `src/aks/policy.mjs`: `BOOTSTRAP` (413 токенов, в пределах 500) и `ROUTING` предпочитают инструменты сессии (`aks_*` в BB, `memory_recall`/`memory_remember`/`history_search` в OpenCode MCP), CLI — только fallback; проектные и глобальные скиллы разделены.
- `docs/aks.md`: описаны `AKS_MCP_DISABLE`, `AKS_PROJECT_ID` и запрет автосоздания проекта из MCP.

Проверки:
- `npm test` в `aks`: 66/66 passed.
- `npm run check` в `aks`: `Syntax OK: 30 files`.
- Покрытие `node --test --experimental-test-coverage`: 90.11% строк.

## 3. Result

MCP можно безопасно отключать в BB-потоках OpenCode; standalone OpenCode сохраняет MCP, получает явный проект через `AKS_PROJECT_ID` или зарегистрированный `cwd` и больше не плодит проекты. Инструкции больше не конфликтуют между CLI и инструментами сессии.

Остаётся: обновить managed-блок в уже настроенных `AGENTS.md` через `aks init` / `aks policy sync`; расширение MCP task-инструментами не входило в объём.

Score: 9/10. Pass threshold: 5. Criteria: .ai/quality.yml.

## 4. Self-check

1. Цель достигнута: дубли MCP отключаются флагом, контекст проекта MCP корректен, bootstrap не противоречит инструментам сессии.
2. Проверено: RED-тесты падали до изменений, после реализации проходят; полные сюиты AKS и синтаксис зелёные, покрытие 90.11%.
3. Риски: существующие MCP-клиенты вне BB продолжают работать без изменений; `memory_remember` из незарегистрированного проекта теперь возвращает ошибку с инструкцией `aks project init`, это осознанное ужесточение.
