# AKS-22. Анализ и дизайн интеграции AKS с Jira, Confluence и другими трекерами

## 1. Why

AKS внедряется в существующие проекты, где уже есть Jira и Confluence. Нужно синхронизировать задачи с внешним трекером, не ломая текущую модель задач и ворота качества.

## 2. Что уже есть в AKS

| Механизм | Где | Что важно для интеграции |
|---|---|---|
| Задачи `ABC-N` | `src/aks/schema.sql` | `id` = `${code}-${number}` |
| Код проекта | `src/aks/project.mjs` | ровно 3 заглавные буквы |
| Публичный API | `src/aks/api.mjs` | `API_VERSION = 1` |
| CLI / MCP | `src/aks/cli.mjs`, `src/aks/mcp.mjs` | CLI-диспетчер и реестр MCP-инструментов |

## 3. Пример обмена

```xml
<?xml version="1.0" encoding="UTF-8"?>
<page><title>AKS-22</title><body>&lt;script&gt;alert(1)&lt;/script&gt;</body></page>
```

## 4. Result

Рекомендации готовы: адаптеры ядра, нумерация задач, durable outbox и критерии приёмки.

## 5. Self-check

- Цель достигнута: разбор по репозиторию, схемам и CLI/MCP.
- Проверено: read-only инспекция кода и тестовые прогоны конвертера.
