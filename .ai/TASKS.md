# Tasks of project AKS

Generated from AKS. Do not edit manually.

| ID | Description | Status |
|---|---|---|
| AKS-1 | TDD: интеграция AKS с BB через отдельный плагин | done |
| AKS-2 | Единая айдентика AKS: баннер и иконка в стиле плагина, первый релиз v1.1.0 | done |
| AKS-3 | Полностью перерисовать баннер AKS с нуля | done |
| AKS-4 | TDD hooks, DoR/DoD gates and BB integration | done |
| AKS-5 | BB+AKS integration: canonical projects and lifecycle | done |
| AKS-6 | claude-mem migration, project skills, roles, workflow docs | done |
| AKS-7 | Закрыть обходы ворот DoR/TDD/DoD и самопроверку (P0) | done |
| AKS-8 | Убрать дубли MCP и выровнять контекст/инструкции AKS для OpenCode и BB | done |
| AKS-9 | Общая память: доска задачи, handoff, каналы видимости и конфликты | done |
| AKS-10 | Захваты памяти: claims и защита от параллельной перезаписи | done |
| AKS-11 | Дефекты обслуживания общей памяти: каналы в dedup и pin существующей записи | done |
| AKS-12 | Governance: реестр агентов и ACL, решения с вариантами, drift inbox с решением человека | done |
| AKS-13 | Стратегический контур: Strategy, Plan, Cycle, stop-rule и роли strategist/planner | done |
| AKS-14 | Опциональный семантический поиск и эвристические метрики памяти | done |
| AKS-15 | Graph API для облака памяти: узлы, связи, фильтры, показатели | done |
| AKS-16 | Порядок в памяти: скрывать пустые проекты, prune-noise и архивация auto-proposed | done |
| AKS-17 | Нормализация legacy ISO-дат в Graph API | done |
| AKS-18 | Аудит AKS на слабые места: безопасность, устойчивость, целостность данных, тесты, docs/CLI, упаковка | done |
| AKS-19 | Исправить P1/P2 аудита AKS-18: безопасность, устойчивость, данные (батч A) | done |
| AKS-20 | Батч B: redact metadata/истории/remote, skills audit, numeric flags, file modes | done |
| AKS-21 | Батч C: транзакции задач/governance/maintain, savepoints, busy retry, lock TASKS.md, ID задач | done |
| AKS-22 | Анализ и дизайн интеграции AKS с Jira, Confluence и другими трекерами | done |
| AKS-23 | План внедрения Jira/Confluence-интеграции по рекомендациям AKS-22 | done |
| AKS-24 | T-01/T-02: последовательности номеров задач и CLI project numbering | done |
| AKS-25 | T-03: merge/rebind project-scoped данных и последовательностей, project unarchive | done |
| AKS-26 | T-04: doctor предупреждает о несогласованной нумерации, документация и глоссарий | done |
| AKS-27 | T-05: HTTP-слой интеграций - timeout, retry, redaction, бюджет | done |
| AKS-28 | T-06: tracker-схема, аккаунты, binding, CLI tracker, конфиг секретов | done |
| AKS-29 | T-07: Jira adapter REST v2 (DC): create/update/transition/comment/get/search | done |
| AKS-30 | T-08: links + durable outbox + enqueue из recordEvent | done |
| AKS-31 | T-09: outbox worker, aks tracker sync, timer, идемпотентный create | done |
| AKS-32 | T-09: outbox worker, tracker sync, timer, идемпотентный create | cancelled |
| AKS-33 | T-10: tracker status/log/retry, link во внешних выводах задачи | done |
| AKS-34 | T-11: E2E-приёмка MVP трекеров, документация, skill tracker-protocol | done |
| AKS-35 | T-12: pull/import — JQL polling, cursor, importTask(planned) | done |
| AKS-36 | T-13: конфликты синхронизации и защита ворот AKS | done |
| AKS-37 | T-15: pull полей/статусов по ID, assignee-политики, комментарии Jira в память | done |
| AKS-38 | T-19: GitHub Issues adapter — contract suite, PAT/GitHub App, labels/milestone, links | done |
| AKS-39 | T-16: task_comments/task_artifacts — аддитивная модель и CRUD | done |
| AKS-40 | T-17: Confluence Server/DC push — DocAdapter, doc_links, отчёты, CLI | done |
| AKS-41 | T-18: Confluence pull — knowledge manual, версии/хэши, конфликты | done |
| AKS-42 | AKS 2.0 — контракты, модули Core и интерфейс BB | in progress |
| AKS-43 | Привести пути HANDOFF/Knowledge/Reports к конвенции skill: .ai/handoff, .ai/knowledge, .ai/reports | done |
| AKS-44 | Исправить тихую обрезку результатов в aks recall: total, пометка об обрезке, maxTokens<=0 без лимита | done |
| AKS-45 | Плагин Claude Code для AKS: MCP, hooks, skills и автоустановка при aks init | done |
| AKS-46 | T1: Пакет плагина Claude Code (AKS-45): manifest, MCP, hooks, skills, launcher | cancelled |
| AKS-47 | T2: Hook-рантайм и ingest истории Claude Code в AKS (AKS-45) | cancelled |
| AKS-48 | T3: aks init: автоустановка плагина Claude и отключение claude-mem (AKS-45) | cancelled |
| AKS-49 | T4: uninstall/doctor/docs для плагина Claude Code (AKS-45) | cancelled |
| AKS-50 | Верификация фактов документа «Верификация AKS» на копиях БД, без правок | done |
| AKS-51 | P0: надёжный ingest --all — Д1 изоляция сбоев, Д6 Claude Code без --file, Д7 Codex/Pi | done |
| AKS-52 | P0: Д2 — плагин Claude Code из чистого клона (yaml dist) + archive-тест | done |
| AKS-53 | P0: Д3–Д5 — tool_result и isMeta не считаются словами человека в reflect | done |
| AKS-54 | P1: применение retentionDays и privatePatterns в ядре AKS | done |
| AKS-55 | P0: doctor показывает здоровье импорта, плагина и политик | done |
| AKS-56 | Backfill: импорт пропущенных сессий в живую БД исправленным ingest + doctor ok | done |
| AKS-57 | bb-plugin-aks: синхронизация вендорного ядра AKS до текущего HEAD + тесты | done |
| AKS-58 | P1: сводки сессий, стартовый указатель, reflect из сводок (без обязательной LLM) | done |
| AKS-59 | P1: поиск по истории без tool-шума по умолчанию | done |
| AKS-60 | Закрытие пробелов верификации В2,В4–В13, §4/§5 вживую где возможно | done |
| AKS-61 | P2: aks ui — отдельный локальный веб-интерфейс AKS | done |
| AKS-62 | P2: агенты без собственных логов — сбор AKS отдельной БД только в этом случае | done |
| AKS-63 | P2: сервер AKS с API+токеном, локальная БД по умолчанию | done |
| AKS-64 | P0: пустые/metadata-only транскрипты Claude Code не должны ронять ingest-источник | done |
