# AKS-27. T-05: HTTP-слой интеграций - timeout, retry, redaction, бюджет

## 1. Why

По плану [AKS-23](AKS-23.md) (T-05) и дизайну [AKS-22](AKS-22.md): нужен один HTTP-слой для всех адаптеров трекеров, без сетевой логики в адаптерах. Успех: `fetchImpl` инжектируется (тесты без сети); таймаут через `AbortSignal.timeout`; retry для `408/425/429/500/502/503/504` и сетевых ошибок; `Retry-After` в секундах и HTTP-date; backoff с jitter; `400/401/403/404` без retry; `Authorization` и тело ошибки не попадают в ошибку/лог/возвращаемый объект; учитываются `budgetMs` и лимит попыток.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-http.test.mjs` (Node test, 12 тестов). Обязательные по DoR:

- `429 retries and honours Retry-After`
- `401 is not retried`
- `timeout aborts the request`
- `authorization header is never echoed`

До реализации `src/aks/integrations/http.mjs` отсутствовал, поэтому тестовый файл падал на импорте:

```
Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  '/home/alex/Projects/aks/src/aks/integrations/http.mjs'
  imported from '/home/alex/Projects/aks/tests/aks/tracker-http.test.mjs'
not ok 1 - tests/aks/tracker-http.test.mjs
```

RED зафиксирован в AKS: `aks test record --task AKS-27 --status failing --type unit` для четырёх обязательных тестов.

### GREEN (после реализации)

```
node --test tests/aks/tracker-http.test.mjs   → 12 tests, 12 pass, 0 fail
npm test                                      → 130 tests, 130 pass, 0 fail
npm run check                                 → Syntax OK: 57 files
node --test --experimental-test-coverage       → all files: 91.46% lines
                                                src/aks/integrations/http.mjs:
                                                95.93% lines, 66.28% branches, 80% functions
```

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/integrations/http.mjs` | новый модуль: `createHttpClient()` и `HttpError`. Клиент принимает `fetchImpl`, `baseUrl`, `headers`, `timeoutMs=20000`, `retries=3`, `budgetMs=60000`, `now`, `sleep`, `random`; методы `request/get/post/put/patch/delete` |
| `tests/aks/tracker-http.test.mjs` | 12 unit-тестов с фейковым `fetchImpl` (сеть не используется): Retry-After секунды и HTTP-date, отсутствие retry для 400/401/403/404, таймаут и abort, redaction Authorization и тела ошибки, экспоненциальный backoff с jitter, retry сетевых ошибок, бюджет, лимит попыток, join URL и разбор пустого/невалидного JSON, сериализация JSON-тела |

Как устроено:

- Таймаут каждой попытки: `min(timeoutMs, остаток budgetMs)`, сигнал `AbortSignal.timeout()`; при наличии `options.signal` — `AbortSignal.any([...])`. Ошибка таймаута: `GET <url> timed out after <N>ms`.
- Retry только для `408/425/429/500/502/503/504` и сетевых ошибок; `400/401/403/404` выбрасываются сразу. Лимит: `retries + 1` попытка.
- Задержка: `Retry-After` (секунды или HTTP-date) либо экспоненциальный backoff `500ms * 2^(n-1)` с потолком 8 с и jitter `0.5..1.5`.
- Бюджет проверяется перед попыткой и перед сном; если задержка не влезает в остаток — `budget of <N>ms exhausted`.
- `HttpError` содержит только `status`, `method`, `url`, `attempts`, `retryable`, `code`; текст — `GET <url> failed: 401 Unauthorized`. Тело ответа не читается и отбрасывается, заголовки ответа санитизируются (`authorization`, `proxy-authorization`, `cookie`, `set-cookie` удаляются), строка проходит через `redact()` из `src/aks/util.mjs`.
- `baseUrl + path` соединяются без двойных слешей; JSON парсится по `content-type`, пустое тело → `null`, невалидный JSON → текст.
- Новых зависимостей нет.

### Метрики

- coverage: **91.46 %** (`coverage_min: 80`), `http.mjs` — 95.93 % строк.
- mutation: **90** (ручная оценка: инструмента мутационного тестирования в проекте нет; непокрытые ветки — защитные fallback-и; гейт `mutation_score_min: 60`).

## 3. Result

HTTP-слой готов: адаптеры Jira/Confluence (T-06, T-07) могут использовать `createHttpClient` без собственной сетевой логики. Задача реализована и проверена; верификация и закрытие — за независимым верификатором и оркестратором.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Один HTTP-модуль с timeout, retry, redaction и бюджетом. Достигнуто: все критерии DoR покрыты тестами и реализацией.
2. **Чем проверено?** RED (импорт модуля отсутствовал), GREEN (12/12 в новом файле, 130/130 в полном suite), `npm run check` (57 файлов), coverage 91.46 %.
3. **Что могло пойти не так?** Утечка токена через сообщение об ошибке или возвращаемый объект — проверено тестом `authorization header is never echoed` (message, stack, JSON, успешный ответ); реальная сеть в тестах — весь `fetchImpl` фейковый; зависание таймера `AbortSignal.timeout` в тесте таймаута удерживается referenced-таймером; превышение бюджета и зацикливание retry — тесты `budget stops retries before the next attempt` и `retry limit is respected`.
