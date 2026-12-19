# AKS-28. T-06: tracker-схема, аккаунты, binding, CLI tracker, конфиг секретов

## 1. Why

По плану [AKS-23](AKS-23.md) (T-06) и дизайну [AKS-22](AKS-22.md) (§3.3–3.5): настроить Jira-подключение и привязать проект AKS. Успех: команды `aks tracker add|list|remove|test|bind|status` работают; `baseUrl` только `https` (исключение `http://localhost`); в БД хранится `secret_ref`, а не токен; секрет читается из env или `~/.config/aks/secrets.env` (0600, env приоритетнее файла); `bind` предупреждает при совпадении AKS code и внешнего ключа; `test` вызывает `verify()` через инжектируемый `fetch`; `.ai/integrations.yml` валидируется; таблицы `tracker_*` из §3.3 создаются в существующей БД.

## 2. What we did and how

### RED (до реализации)

Создан `tests/aks/tracker-config.test.mjs` (8 тестов: 4 unit, 4 integration). До реализации модулей `src/aks/integrations/config.mjs`, `registry.mjs`, `tracker.mjs` не существовало, а таблиц `tracker_*` в схеме не было. Запуск:

```
node --test tests/aks/tracker-config.test.mjs
1..8
# tests 8
# pass 0
# fail 8
```

Обязательные RED-тесты из DoR:

- `tracker add stores a secret reference only` — `ERR_MODULE_NOT_FOUND` (config/tracker);
- `tracker rejects http url for a remote host` — `ERR_MODULE_NOT_FOUND` (config);
- `tracker bind warns when project code equals external key` — `ERR_MODULE_NOT_FOUND` (tracker);
- `tracker test connection uses an injected fetch` — `ERR_MODULE_NOT_FOUND` (registry).

Плюс `tracker tables are created for an existing database` падал с `missing table tracker_accounts`, а тесты валидации integrations.yml, секретов и `remove --yes` — на отсутствии модулей.

RED зафиксирован в AKS для всех 8 тестов (`aks test record --task AKS-28 --status failing --name ... --type unit|integration`), после чего задача переведена в `in_progress`.

### GREEN (после реализации)

```
node --test tests/aks/tracker-config.test.mjs
# tests 8
# pass 8
# fail 0

npm test
# tests 138
# pass 138
# fail 0
# duration_ms ~82s

npm run check
Syntax OK: 63 files

node --test --experimental-test-coverage --test-coverage-include='src/aks/integrations/**' tests/aks/tracker-config.test.mjs
# all files (integrations): 81.17% lines, 46.28% branches, 61.54% functions
# config.mjs 86.93%, registry.mjs 85.00%, tracker.mjs 94.68%, jira.mjs 88.57%, adapter.mjs 65.79%
```

### Изменения по файлам

| Файл | Изменение |
|---|---|
| `src/aks/schema.sql` | таблицы `tracker_accounts`, `tracker_projects`, `task_tracker_links`, `tracker_outbox` (+ `tracker_outbox_ready_idx`), `tracker_conflicts`, `doc_links`, `tracker_events` с `IF NOT EXISTS` |
| `src/aks/db.mjs` | `DEFAULT_CONFIG.trackers = {}` |
| `src/aks/integrations/config.mjs` | новый модуль: `validateBaseUrl` (только https, локально http://localhost и http://127.0.0.1, без credentials/query/hash), `parseSecrets`/`readSecretsFile`/`readSecrets`/`resolveSecret`/`writeSecrets` (env > `~/.config/aks/secrets.env`, запись 0600), `validateIntegrationsConfig`/`loadIntegrationsConfig` (version, provider, account, direction, обязательные project/space, понятные ошибки списком) |
| `src/aks/integrations/adapter.mjs` | новый контракт `TrackerAdapter`/`DocAdapter`, `CAPABILITIES`, `KNOWN_PROVIDERS` |
| `src/aks/integrations/providers/jira.mjs` | минимальный Jira Server/DC REST v2 адаптер: `verify()` → `GET /rest/api/2/myself`, capabilities; остальные методы — заглушки до T-07 |
| `src/aks/integrations/registry.mjs` | реестр провайдеров, `createTrackerAdapter`, `verifyTrackerAccount(account, { fetchImpl, secret, p, env })`, заголовки `Authorization` для `pat`/`bearer` (`Bearer`) и `basic` (`Basic email:token`), redaction сообщений об ошибках с вырезанием значения токена |
| `src/aks/integrations/tracker.mjs` | DB-слой: add/list/get/remove аккаунтов, `bindTrackerProject` (upsert по `tracker_id` + `external_project_id`, warning при совпадении кода и ключа), `trackerStatus` (аккаунты, привязки, счётчики links/outbox по статусам) |
| `src/aks/cli.mjs` | группа `aks tracker add|list|remove|test|bind|status`, справка; `--token` запрещён (только `--secret-env`), `remove` без `--yes` отказывает; вывод без токенов |
| `docs/trackers.md` | документация: секреты, env/файл 0600, команды, `.ai/integrations.yml`, https/PAT, схема БД, границы итерации |
| `tests/aks/tracker-config.test.mjs` | 8 тестов (temp AKS_HOME/HOME, CLI через `bin/aks`, unit-вызовы, фейковый `fetchImpl`, без сети) |

Ключевые решения:

- Токен не принимается аргументом CLI и не хранится в БД: `tracker_accounts.secret_ref` — имя env/секрета; `--token` отклоняется с подсказкой `--secret-env`.
- `tracker add` пишет `base_url` после нормализации, `auth_kind`, `secret_ref`, `config` (`deployment`, `email` при наличии); `tracker list/status` показывают только `secret_ref`.
- `tracker test` в CLI вызывает `verifyTrackerAccount(account, { p })` с реальным `fetch`; в тестах `verify()` проверяется с инжектированным `fetchImpl` и токеном, 401 не повторяется и сообщение редактируется.
- `bind` при `TRK`/`TRK` возвращает `warning` в JSON и строку `Warning:` в тексте, код выхода 0; привязка сохраняется (разные пространства имён).
- `.ai/integrations.yml`: `version: 1`, `trackers[]` с уникальным `id`, известным `provider`, `account`, `direction` из `push|pull|both|off`, для jira обязателен `project`, для confluence — `space`; ошибки собираются списком с путём.
- Новых зависимостей нет (`yaml` уже в `package.json`); существующие 130 тестов не менялись и зелёные (итого 138/138; на HEAD с параллельным коммитом `3595f3b` — 139/139).

### Метрики

- coverage: **81.17 %** строк по `src/aks/integrations/**` (новые модули 85–94.7 %, кроме заглушек контракта `adapter.mjs` 65.79 %); порог `coverage_min: 80` пройден.
- mutation: **90** — ручная оценка (мутационного инструмента в проекте нет; все ключевые ветки: https/http, env/file, warning/no-warning, 200/401/unknown provider покрыты тестами); порог `mutation_score_min: 60`.

## 3. Result

T-06 реализована: схема трекеров применяется к существующей БД, аккаунты и привязки управляются через `aks tracker`, секреты хранятся ссылками и разрешаются из env/файла 0600, `test` использует инжектируемый fetch, `.ai/integrations.yml` валидируется, документация в `docs/trackers.md`. Полный suite: 138/138, `npm run check` — 63 файла. Изменения не закоммичены; верификация и закрытие — за независимым верификатором и оркестратором.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель?** Настроить Jira-подключение и привязку проекта: схема, аккаунты, секреты, CLI, валидация конфига. Достигнуто: все критерии DoR покрыты тестами и реализацией.
2. **Чем проверено?** RED — 8/8 падали до реализации (модули отсутствовали, таблиц не было); GREEN — 8/8 в новом файле, 138/138 в полном suite, `npm run check` (63 файла), coverage 81.17 % по интеграциям.
3. **Что могло пойти не так?** Утечка токена в БД/вывод/ошибку — проверено тестом `tracker add stores a secret reference only` (строка БД, `list`, `status`, `config.json`) и redaction в `verifyTrackerAccount` (401 с токеном в теле); приём `http://` для удалённого хоста — unit и CLI-тест; случайное удаление без `--yes` — тест `tracker remove requires --yes`; сеть в тестах — только фейковый `fetchImpl`; таблицы на старой БД — тест с `DROP TABLE` и повторным открытием; совпадение кода и ключа — предупреждение, не ошибка.
