# Карта файлов: будущее расположение и владелец

Пути будущих файлов указаны относительно корня соответствующего репозитория.
Для ядра (`aks`) целевая структура: `src/aks/core`, `src/aks/modules/<id>`,
`src/aks/surfaces`, `src/aks/operations`. Для плагина: `server.ts`/`app.tsx`
распадаются на `src/plugin/**` и `src/app/**` (точные имена могут уточняться
при реализации; владелец указан однозначно).

> Статус: манифесты всех текущих модулей вынесены в
> `src/aks/modules/manifests/<id>.mjs`, а реализации модулей — в
> `src/aks/modules/<id>/` (включая `access`, `agent-adapters`, `projects`,
> `operations`). Старые пути верхнего уровня оставлены тонкими фасадами
> совместимости; интеграции уже разделены в `src/aks/integrations/` и
> `src/aks/integrations/providers/`. Оставшиеся строки таблицы — целевая
> структура для следующих срезов (разделение крупных файлов Tasks/Quality и
> поверхностей CLI/MCP/API, вынос шаблонов).

## 1. Репозиторий `aks` — исходники

| Существующий файл | Строк | Будущее расположение | Владелец |
| --- | ---: | --- | --- |
| `bin/aks` | 13 | `bin/aks` | Core / surfaces/cli |
| `src/aks/util.mjs` | 259 | `src/aks/core/util.mjs` | Core |
| `src/aks/paths.mjs` | 117 | `src/aks/core/paths.mjs` | Core |
| `src/aks/db.mjs` | 283 | `src/aks/core/{storage,migrations,config}.mjs` + `DEFAULT_CONFIG` по модулям | Core |
| `src/aks/schema.sql` | 689 | `src/aks/core/schema.sql` + `src/aks/modules/*/schema.sql` | Core + владельцы таблиц |
| `src/aks/history-schema.sql` | 65 | `src/aks/modules/history/schema.sql` | History |
| `src/aks/api.mjs` | 906 | `src/aks/surfaces/api.mjs` (совместимый фасад `createKnowledgeStore`, `API_VERSION=1`) | Core/surfaces (делегирует модулям) |
| `src/aks/cli.mjs` | 2 772 | `src/aks/surfaces/cli/main.mjs` + `modules/*/cli.mjs` (регистрация команд в Tool Registry) | Core/surfaces + модули |
| `src/aks/mcp.mjs` | 619 | `src/aks/surfaces/mcp.mjs` (инструменты из Tool Registry) | Core/surfaces + модули |
| `src/aks/access.mjs` | 199 | `src/aks/modules/access/index.mjs`, `cli.mjs` | Access |
| `src/aks/agents.mjs` | 172 | `src/aks/modules/agent-adapters/index.mjs` | Agent Adapters |
| `src/aks/backup.mjs` | 213 | `src/aks/modules/operations/backup.mjs` | Operations |
| `src/aks/board.mjs` | 156 | `src/aks/modules/orchestrator/board.mjs` | Orchestrator (в ядре — доска/передачи) |
| `src/aks/detect.mjs` | 359 | `src/aks/modules/projects/detect.mjs` | Projects |
| `src/aks/doctor.mjs` | 119 | `src/aks/modules/operations/doctor.mjs` | Operations |
| `src/aks/eval.mjs` | 71 | `src/aks/modules/operations/eval.mjs` | Operations |
| `src/aks/evidence.mjs` | 185 | `src/aks/modules/quality/evidence.mjs` | Quality |
| `src/aks/governance.mjs` | 246 | `src/aks/modules/governance/index.mjs`, `cli.mjs` | Governance |
| `src/aks/graph.mjs` | 439 | `src/aks/modules/analytics/graph.mjs` | Analytics |
| `src/aks/history.mjs` | 825 | `src/aks/modules/history/index.mjs`, `cli.mjs` | History |
| `src/aks/importers.mjs` | 96 | `src/aks/modules/memory/importers.mjs` | Memory |
| `src/aks/init.mjs` | 290 | `src/aks/modules/operations/init.mjs` | Operations (composition root) |
| `src/aks/maintain.mjs` | 139 | `src/aks/modules/operations/maintain.mjs` + `modules/skills/curate.mjs` | Operations / Skills |
| `src/aks/memory.mjs` | 603 | `src/aks/modules/memory/index.mjs` (+ `conflicts.mjs`, `claims.mjs`) | Memory |
| `src/aks/reflect.mjs` | 151 | `src/aks/modules/memory/reflect.mjs` | Memory |
| `src/aks/semantic.mjs` | 178 | `src/aks/modules/models/semantic.mjs`; `memoryMetrics` → `analytics/metrics.mjs` | Memory + Analytics |
| `src/aks/policy.mjs` | 97 | `src/aks/modules/context/policy.mjs` | Context |
| `src/aks/project.mjs` | 1 355 | `src/aks/modules/projects/{index,bindings,transfer,docs}.mjs`; `upgradeQualityFile` → Quality; `projectLinkSkills` → Skills | Projects (+ Quality/Skills) |
| `src/aks/project-skills.mjs` | 284 | `src/aks/modules/skills/project-skills.mjs` | Skills |
| `src/aks/skills.mjs` | 658 | `src/aks/modules/skills/{index,router,agent-links}.mjs` | Skills |
| `src/aks/sources.mjs` | 661 | `src/aks/modules/skills/sources.mjs` | Skills |
| `src/aks/skill-categories.mjs` | 124 | `src/aks/modules/skills/categories.mjs` | Skills |
| `src/aks/strategy.mjs` | 310 | `src/aks/modules/strategy/index.mjs` + `src/aks/modules/cycles/index.mjs` | Strategy + Cycles |
| `src/aks/tasks.mjs` | 2 669 | `src/aks/modules/tasks/{index,comments,artifacts,numbering,operations}.mjs` + `src/aks/modules/quality/{gates,reports,retro,evidence-store}.mjs` | Tasks + Quality |
| `src/aks/timers.mjs` | 165 | `src/aks/modules/operations/timers.mjs` (units из манифестов модулей) | Operations |
| `src/aks/templates/project-AGENTS.md` | 36 | `src/aks/modules/projects/templates/AGENTS.md` | Projects |
| `src/aks/templates/project-INDEX.md` | 13 | `src/aks/modules/projects/templates/INDEX.md` | Projects |
| `src/aks/templates/project-glossary.md` | 9 | `src/aks/modules/projects/templates/glossary.md` | Projects |
| `src/aks/templates/project-quality.yml` | 116 | `src/aks/modules/quality/templates/quality.yml` | Quality |

### Интеграции AKS

| Существующий файл | Строк | Будущее расположение | Владелец |
| --- | ---: | --- | --- |
| `integrations/adapter.mjs` | 76 | `src/aks/modules/integrations-core/adapter.mjs` | Integrations Core |
| `integrations/config.mjs` | 328 | `src/aks/modules/integrations-core/config.mjs` (секреты/`.ai/integrations.yml`) | Integrations Core |
| `integrations/http.mjs` | 233 | `src/aks/modules/integrations-core/http.mjs` | Integrations Core |
| `integrations/mapping.mjs` | 247 | `src/aks/modules/integrations-core/mapping.mjs` + провайдер-специфика в `jira`/`github` | Integrations Core + провайдеры |
| `integrations/registry.mjs` | 190 | `src/aks/modules/integrations-core/registry.mjs` | Integrations Core |
| `integrations/snapshot.mjs` | 71 | `src/aks/modules/integrations-core/snapshot.mjs` | Integrations Core |
| `integrations/tracker.mjs` | 621 | `src/aks/modules/integrations-core/tracker.mjs` | Integrations Core |
| `integrations/outbox.mjs` | 446 | `src/aks/modules/integrations-core/outbox.mjs` | Integrations Core |
| `integrations/conflicts.mjs` | 456 | `src/aks/modules/integrations-core/conflicts.mjs` | Integrations Core |
| `integrations/sync.mjs` | 1 162 | `src/aks/modules/integrations-sync/sync.mjs` (+ Jira-специфика в `jira`) | Integrations Sync |
| `integrations/pull.mjs` | 1 270 | `src/aks/modules/integrations-sync/pull.mjs` (+ провайдер-хуки) | Integrations Sync |
| `integrations/providers/jira.mjs` | 423 | `src/aks/modules/jira/provider.mjs` (+ `mapping.mjs`) | Jira |
| `integrations/providers/github.mjs` | 741 | `src/aks/modules/github/provider.mjs` | GitHub |
| `integrations/providers/confluence.mjs` | 480 | `src/aks/modules/confluence/provider.mjs` | Confluence |
| `integrations/confluence-format.mjs` | 903 | `src/aks/modules/confluence/format.mjs` | Confluence |
| `integrations/docs.mjs` | 1 578 | `src/aks/modules/confluence/docs.mjs` | Confluence |

### Прочие файлы AKS

| Существующий файл/каталог | Будущее расположение | Владелец |
| --- | --- | --- |
| `skills/catalog.json`, `skills/sources.json`, `skills/internal/**` | остаются данными ядра/модуля Skills (`modules/skills/data/**` при упаковке) | Skills (контент), Core пути |
| `docs/aks.md`, `docs/aks-workflow.md`, `docs/integration-api.md`, `docs/task-comments.md`, `docs/trackers.md`, `docs/dod.md`, `docs/plan-project-tasks.md` | обновить ссылки на модули; остаются в `docs/` | документация проекта |
| `install.sh`, `Makefile`, `package.json`, `.agents/skills/tracker-protocol` | без переноса; при модульности package exports дополнить | Core/Operations |
| `tests/aks/**` | остаются, группируются по владельцу модуля: access/memory/skills/task/quality/strategy/governance/project/integration/analytics; добавляются модульные тесты контракта/отключения | владельцы модулей |
| `tests/check.mjs` | `tests/check.mjs` | Core/CI |

## 2. Репозиторий `bb-plugin-aks` — исходники

| Существующий файл | Строк | Будущее расположение | Владелец |
| --- | ---: | --- | --- |
| `server.ts` | 7 198 | `src/plugin/{server,contracts/rpc}.ts` + `src/plugin/modules/*/server.ts` (см. разбиение ниже) | Core плагина + BB-модули |
| `app.tsx` | 5 474 | `src/app/AppShell.tsx` + `src/app/modules/*/{tab,section}.tsx` + `src/app/shared/*` | UI shell + BB-модули |
| `contract.ts` | 54 | `src/plugin/contracts/host.ts` (расширить `modules[]`) + `src/plugin/contracts/operations.ts` из Tool Registry | Core плагина |
| `host.ts` | 36 | `src/plugin/host-entry.ts` (тонкий entry, вызывает runtime dispatcher) | Core плагина |
| `host/aks-adapter.mjs` | 2 846 | `src/host/dispatcher.mjs` + `src/host/handlers/<module>.mjs` + `src/host/permissions.mjs` (из ядра, без локальной таблицы ролей) | Core плагина + handlers модулей |
| `lib/runtime.ts` | 303 | `src/plugin/runtime/{launch,integrity,bundle}.ts` | Core плагина (runtime/вендоринг) |
| `lib/activation.ts` | 29 | `src/plugin/modules/operations/activation.ts` | Operations (BB) |
| `lib/instruction-blocks.ts` | 100 | `src/plugin/modules/context/instruction-blocks.ts` (или общий `contracts/instructions`) | Context |
| `lib/role-policy.ts` | 339 | `src/plugin/modules/orchestrator/role-policy.ts` (+ общие роли/права из ядра) | Orchestrator |
| `lib/thread-context.ts` | 18 | удалить/слить с `orchestrator/role-policy.ts` (экспортный фасад совместимости) | Orchestrator |
| `lib/ime-keyboard.ts` | 16 | `src/app/shared/ime-keyboard.ts` | UI shell |
| `lib/portal-scope.ts` | 15 | `src/app/shared/portal-scope.ts` | UI shell |
| `lib/utils.ts` | 17 | `src/app/shared/utils.ts` | UI shell |
| `hooks/useBrowserDimmingModal.ts` | 32 | `src/app/shared/hooks/useBrowserDimmingModal.ts` | UI shell |
| `components/ui/button.tsx` | 59 | `src/app/shared/ui/button.tsx` | UI shell |
| `components/ui/card.tsx` | 83 | `src/app/shared/ui/card.tsx` | UI shell |
| `components/ui/checkbox.tsx` | 29 | `src/app/shared/ui/checkbox.tsx` | UI shell |
| `components/ui/dialog.tsx` | 453 | `src/app/shared/ui/dialog.tsx` | UI shell |
| `components/ui/icon.tsx` | 8 | `src/app/shared/ui/icon.tsx` | UI shell |
| `components/ui/input.tsx` | 30 | `src/app/shared/ui/input.tsx` | UI shell |
| `components/ui/motion.ts` | 4 | `src/app/shared/ui/motion.ts` | UI shell |
| `components/ui/overlay-trigger.ts` | 96 | `src/app/shared/ui/overlay-trigger.ts` | UI shell |
| `components/ui/responsive-overlay.tsx` | 903 | `src/app/shared/ui/responsive-overlay.tsx` | UI shell |
| `components/ui/coarse-pointer-sizing.ts` | 69 | `src/app/shared/ui/coarse-pointer-sizing.ts` | UI shell |
| `components/ui/hooks/use-compact-viewport.tsx` | — | `src/app/shared/ui/hooks/use-compact-viewport.tsx` | UI shell |
| `components/ui/hooks/use-media-query.ts` | — | `src/app/shared/ui/hooks/use-media-query.ts` | UI shell |
| `components/ui/hooks/use-pointer-coarse.ts` | — | `src/app/shared/ui/hooks/use-pointer-coarse.ts` | UI shell |
| `scripts/vendor-core.mjs` | 57 | `scripts/vendor-core.mjs` (добавить манифесты/версии модулей) | Core/сборка |
| `skills/aks-memory/SKILL.md` | 319 | остаётся; текст генерируется/согласуется с Context и включёнными модулями | Context/документация плагина |
| `package.json` | 102 | без переноса; выровнять engines (BB SDK), добавить поле/скрипт сборки модулей | Core плагина |
| `assets/**`, `docs/**`, `README*`, `PLUGIN_OVERVIEW.md`, `THIRD_PARTY_NOTICES.md` | остаются; обновить под модули | документация/бренд |
| `components.json`, `tsconfig.json`, `vitest.config.ts` | остаются, при необходимости алиасы `@/src/app` | UI/сборка |
| `tests/*.test.ts(x)` | остаются; разбиваются по модулям (activation→operations, instruction-blocks→context, runtime→core runtime, plugin/app→интеграционные тесты плагина, tracker→integrations) | владельцы модулей |

### Разбиение `server.ts` по владельцам

| Строки/блоки `server.ts` | Содержимое | Будущий модуль/файл |
| --- | --- | --- |
| 1–74 | импорты, константы, `TOOL_INSTRUCTIONS` | `src/plugin/server.ts` + `modules/*/instructions.ts` |
| 75–697 | zod-схемы (`activationStatus`, dashboard, graph, semantic, tracker, planning, thread/project state, `rpcContract`) | `contracts/*.ts` (собираются из модулей) |
| 700–1040 | `rpcContract` (35 методов) | `contracts/rpc.ts` + модульные `rpc.ts` |
| 1042–1570 | форматтеры и утилиты вывода/промптов/инструкций | `modules/*/format.ts` + `shared/format.ts` |
| 1571–1870 | активация, конфликты, settings, prepare/host client | `modules/operations/activation.ts` + `server.ts` |
| 1872–2319 | привязка BB-проекта, пути тредов, режимы/ожидающие интенты | `modules/projects/binding.ts`, `modules/orchestrator/modes.ts` |
| 2320–2648 | spawn attempts, блокировки, read-only провайдеры, проверка прав/режима | `modules/orchestrator/{spawn-attempts,permissions}.ts` |
| 2649–3100 | reconcile/merge проектов, skills stats, context stats, dashboard | `modules/projects/reconcile.ts`, `modules/skills/stats.ts`, `modules/analytics/dashboard.ts` |
| 3100–3517 | dashboard, project/thread state, history tool, planning RPC | `modules/analytics`, `modules/projects`, `modules/history`, `modules/planning` |
| 3518–3953 | `bb.rpc.register` (35 методов) | модульные RPC-обработчики |
| 3954–4406 | фоновый activation, регистрация 39 tools | `modules/*/tools.ts` |
| 4407–4565 | зеркало AKS→BB Tasks | `modules/integrations/bb-tasks-mirror.ts` |
| 4566–5868 | реализации tools (task/test/check/strategy/plan/cycle/decision/project/skills/tracker/spawn/worker) | соответствующие `modules/*/tools.ts` |
| 5869–6060 | `bb.agents.configure`, contributeInstructions, snapshot контекста, realtime-подписки | `modules/context`, `modules/orchestrator`, `modules/analytics` |
| 6007–6155 | hook `message.dispatch` (`/aks`/«используй AKS») | `modules/orchestrator/dispatch.ts` |
| 6156–7175 | CLI `bb aks` (17 команд) | `modules/*/cli.ts` + `server.ts` shell |
| 7176–7198 | `bb.background.schedule` reconcile, dispose | `modules/projects/schedule.ts`, `server.ts` |

### Разбиение `app.tsx` по владельцам

| Строки/блоки `app.tsx` | Содержимое | Будущий модуль/файл |
| --- | --- | --- |
| 1–207 | импорты, `TABS`, типы, форматтеры/лейблы | `src/app/AppShell.tsx`, `src/app/shared/*` |
| 208–471 | Badge/HoverTip/StatCard/SectionCard/EmptyState/SearchInput/Switch/SettingRow | `src/app/shared/ui/*` |
| 472–621 | `OverviewTab` | `modules/analytics/OverviewTab.tsx` |
| 622–891 | `ProjectsTab` | `modules/projects/ProjectsTab.tsx` |
| 892–1017 | `TasksTab` | `modules/tasks/TasksTab.tsx` |
| 1018–1684 | `StrategyTab` (стратегии/планы/циклы/решения) | `modules/planning/StrategyTab.tsx` |
| 1685–1743 | `PromptsTab` | `modules/prompts/PromptsTab.tsx` (BB-адаптер промптов) |
| 1744–1812 | `MemoryTab` | `modules/memory/MemoryTab.tsx` |
| 1813–2079 | `SkillsTab` | `modules/skills/SkillsTab.tsx` |
| 2080–2306 | `ContextTab` | `modules/context/ContextTab.tsx` (+ analytics данные) |
| 2307–2437 | `ProjectFilterPicker`, `ObsidianSelect` | `src/app/shared/*` |
| 2438–3109 | `CloudTab` (граф) | `modules/analytics/GraphTab.tsx` |
| 3110–3846 | `IntegrationsTab` (Jira/трекер/нумерация) | `modules/integrations/IntegrationsTab.tsx` |
| 3847–3935 | `SemanticSettings` | `modules/memory/SemanticSettings.tsx` |
| 3936–3993 | `ModeDefaultPicker` | `modules/orchestrator/ModeDefaultPicker.tsx` |
| 3994–4172 | `SettingsTab` | `src/app/SettingsTab.tsx` + секции модулей |
| 4173–4292 | `ModesTab` | `modules/orchestrator/ModesTab.tsx` |
| 4293–4780 | `AKSApp` (shell, вкладки, подписки, потоки данных) | `src/app/AppShell.tsx` |
| 4781–4811 | `AksComposerAction`, `AksComposerBanner` | `modules/orchestrator/composer.tsx` |
| 4812–5435 | `AksPanel` (панель режимов/статуса) | `modules/orchestrator/Panel.tsx` |
| 5436–5474 | `ModeSettingsSection`, `definePluginApp` (слоты) | `src/app/main.tsx` |

### `host/aks-adapter.mjs` по владельцам

| Блоки | Содержимое | Владелец |
| --- | --- | --- |
| 1–51 | импорты вендоренного ядра, константы | Core плагина |
| 52–118 | `ROLE_OPERATION_POLICY`, проверка ролей | Orchestrator/Access (единый источник в ядре) |
| 119–267 | файлы/дата/`projectBrief`/health/quality | Projects/Quality |
| 268–532 | `readDashboard`, skill view/context stats | Analytics + Memory/Skills |
| 533–645 | `handleSkills`, операции skills | Skills |
| 646–1222 | project skills (включая fallback-реализации) | Skills (убрать дубли после стабилизации ядра) |
| 1223–2151 | задачи, fallback task ops, project resolve/reconcile/status, `callTaskOperation` | Projects/Tasks (fallback-дубли убрать) |
| 2152–2574 | tracker status/conflicts/sync/resolve/bind/account, numbering | Integrations Core + Tasks |
| 2575–2846 | главный `switch` операций, `runKnowledge`, сериализация ответа | Core плагина (dispatcher) |

Примечание: `host/aks-adapter.mjs` содержит крупные fallback-ветки
(`fallbackProjectSkills*`, `fallbackTask*`, `fallbackProjectRebind/Status`),
дублирующие логику ядра. Их нужно удалить после синхронизации вендоренной копии
ядра и перевода операций на способности/реестр.
