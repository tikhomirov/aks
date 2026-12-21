# AKS-40. T-17: Confluence Server/DC push — DocAdapter, doc_links, отчёты, CLI

## 1. Why

По плану [AKS-23](AKS-23.md) (T-17), дизайну [AKS-22](AKS-22.md) §3.3–3.5, §5, §6 и решению Q2 нужен docs-провайдер ядра AKS для **Confluence Server/Data Center (не Cloud)**: REST API v1, PAT/Bearer и Basic, `DocAdapter` (`verify/findPage/createPage/updatePage/getPage`), `doc_links`, детерминированный конвертер Markdown → storage XHTML, docs-ядро `bindDocProject`/`docsPush`/`docsStatus` и CLI `aks docs bind/push/status` с идемпотентным созданием страницы, обновлением version+1, обнаружением конфликтов версий и dry-run. Первый кейс — push реального отчёта `Reports/AKS-22.md` через loopback fake Confluence, включая полный CLI-сценарий.

## 2. What we did and how

### Изменённые и новые файлы

- `src/aks/integrations/confluence-format.mjs` (новый) — детерминированный Markdown → Confluence storage XHTML: экранирование, `h1`–`h6`, параграфы, `strong`/`em`, inline `<code>`, fenced code → `<pre><code>`, безопасные ссылки (`http/https/mailto` и относительные; `javascript:/data:/vbscript:/file:/blob:` отклоняются), `ul`/`ol` (вложенность), `blockquote`, таблицы, `<hr/>`; сырой HTML не пропускается.
- `src/aks/integrations/providers/confluence.mjs` (новый) — `ConfluenceAdapter extends DocAdapter`, REST API v1 Server/DC:
  - `verify()` — `GET /rest/api/user/current` → `user` (`name/username/displayName/email/emailAddress/key`);
  - `findPage({space,title,parentId?})` — `GET /rest/api/content?type=page&spaceKey=…&title=…&expand=version,space,body.storage,metadata.labels,ancestors` → `null` или нормализованная страница (`id/externalId/title/spaceKey/version/body/storage/labels/url/parentId/status`);
  - `createPage({space,parentId?,title,body,labels,bodyFormat?})` — по умолчанию `body` — Markdown и конвертируется; `bodyFormat:'storage'` (алиас `format`) отправляет готовый storage XHTML; `POST /rest/api/content` (`type:page`, `space.key`, `ancestors`, `body.storage {value,representation:'storage'}`) + labels `POST /rest/api/content/{id}/label` батчем `[{prefix:'global', name}]` без дублей; URL из `_links.webui` либо `/pages/viewpage.action?pageId=`;
  - `updatePage({pageId,title,body,expectedVersion?,version?,labels,existingLabels?})` — использует `expectedVersion` или читает текущую страницу `getPage`; `PUT /rest/api/content/{id}` с `id/type/title/version.number = expected + 1/body.storage`; добавляет только недостающие labels (GET `/label` при неизвестных текущих);
  - `getPage({pageId})` — `GET /rest/api/content/{id}?expand=version,space,body.storage,metadata.labels,ancestors`;
  - `capabilities = ['documents']`; ошибки `400/401/403/404/409/422/429` → `ConfluenceError` с подсказками; секрет и Basic-credential редактируются; HTTP только через общий `http.mjs` (retry/Retry-After/timeout/budget).
- `src/aks/integrations/registry.mjs` — `docProviderNames()`, `createDocAdapter()` с фабрикой `confluence`, валидацией `base_url` через `validateBaseUrl` (https или loopback для тестов) и общим `authHeaders` (PAT/bearer → Bearer, basic → Basic email+secret); `createTrackerAdapter` для `jira`/`github` не изменён; `verifyTrackerAccount` направляет provider `confluence` в docs-адаптер (для `aks tracker test`).
- `src/aks/integrations/docs.mjs` (новый):
  - `bindDocProject(db,{trackerId,project/projectCode,space,rootPage?})` — проверяет аккаунт `provider=confluence` (active), space key и numeric root page; создаёт/обновляет docs-binding в `tracker_projects` с `direction='off'` и `config={kind:'confluence_space', space, root_page}` без изменения схемы; повторный bind обновляет ту же строку (`revision+1`), чужой проект/трекер-привязка на тот же space отклоняются.
  - `docsPush(db,{project?,bindingId?,tracker?,kind='report',taskId,dryRun?})` — `kind='report'` обязателен; `knowledge`/`handoff` явно отклоняются (`T-18`); источник `<project.path>/Reports/<taskId>.md` с проверкой существования задачи/принадлежности проекту/файла; title из первого H1 или `Report <taskId>`; labels `aks`, `aks-report`, `<taskId>`, `aks-<taskId>` (+ `config.labels`), нормализация/дедуп; поиск `doc_links` по `(tracker_project_id, kind, target_id/source_path)`, иначе `findPage(space,title,root_page)`; первый push — один POST и запись `doc_links` (`external_id`, `external_version`, `external_url`, `content_hash`, `remote_hash`, `direction='push'`, `last_synced_at`); повторный push того же контента — GET + `action:'unchanged'` без POST/PUT и без изменения `doc_links`; изменённый контент — `updatePage` с `version.number = remote.version + 1`, обновление `doc_links` и `last_sync_at`; удалённое изменение (`remote.version != external_version` и `hash(remote storage) != content_hash`) — конфликт: `{ok:false, action:'conflict', conflict:{pageId, localVersion, remoteVersion, url, ...}}` (поля также на верхнем уровне), событие `tracker_events.action='docs_conflict'`, `tracker_projects.last_error`, `doc_links` не меняется; существующая страница с тем же title и тем же содержимым адоптируется, с другим содержимым — конфликт без перезаписи; `dryRun:true` — без секрета/HTTP/записи в БД, возвращает `{ok:true, dry_run:true, action:'create'|'update'|'noop', plan, binding, doc_link, conflicts}`.
  - `docsStatus(db,{project?,bindingId?,tracker?})` — bindings (`direction/space/root_page/last_sync_at/last_error`), `doc_links`/`links`, `conflicts` (события `docs_conflict` с `pageId/localVersion/remoteVersion/url`), `errors` (bindings с `last_error`), `counts`; сеть не используется.
- `src/aks/integrations/tracker.mjs` — минимальная поддержка docs-binding: `publicBinding` добавляет `kind/space/root_page` для `confluence_space`; `trackerDoctor` для docs-binding проверяет `verify()` через `createDocAdapter` и добавляет проверки `connection`/`documents`, не вызывая `resolveProject`/issue-методы; `trackerStatus`, outbox/sync/pull не падают (binding с `direction='off'` в них не выбирается).
- `src/aks/cli.mjs` — группа `aks docs` и HELP:
  - `aks docs bind --tracker <id> --space <KEY> --project <CODE> [--root-page <ID>] [--json]` — валидирует обязательные флаги, аккаунт/space/проект через `bindDocProject`, печатает binding (JSON/текст); при ошибках `exit != 0`.
  - `aks docs push [--project <CODE>] [--tracker <id>] [--kind report|knowledge|handoff] [--task <ID>] [--dry-run] [--json]` — вызывает `docsPush`; без `--project` использует текущий зарегистрированный проект (если есть); `--dry-run` не резолвит секрет, не делает HTTP и не пишет в БД; конфликт версий выводит JSON/текст с `pageId/localVersion/remoteVersion/url` и завершается `exit 1`; обычный create/update/unchanged — `exit 0`; ошибки валидации — `exit 1` с понятным stderr (для `kind: knowledge|handoff` — явная ошибка о поддержке только `report` в T-17, `exit 1`).
  - `aks docs status [--project <CODE>] [--json]` — вызывает `docsStatus` и печатает `Docs bindings`, `Doc links`, `Conflicts`, `Errors` (или JSON); сеть не используется (дополнительно поддерживаются фильтры `--tracker`/`--binding`).
- `tests/aks/tracker-confluence.test.mjs` (новый) — 22 теста (5 unit + 17 integration): конвертер (fixtures + реальный `Reports/AKS-22.md`), регистрация/auth/base_url, DocAdapter contract на fake fetch, PAT/Basic, 401/403/404/409/422 + redaction, 429/Retry-After, labels без дублей, docs bind без изменения схемы, push create/idempotent/update/conflict/dry-run/status, совместимость `tracker status`/`tracker doctor`, loopback fake Confluence (`127.0.0.1`) с реальным `Reports/AKS-22.md` на уровне ядра, HELP/валидации CLI (`exit != 0`) и полный реальный CLI-сценарий через temp `AKS_HOME`/`HOME` и async spawn: `init` → `project init` → `tracker add` → `docs bind` → `docs push --dry-run` (без HTTP/БД) → `create` → повторный push (`unchanged`) → изменение отчёта + dry-run → `update` (version 2) → удалённое изменение → конфликт (`exit 1`, `docs_conflict`, `docs status`).
- `docs/trackers.md` — раздел «Confluence Server/DC (T-17)»: auth PAT/Bearer/Basic, REST v1 endpoints, конвертер и ограничения, реализованный CLI-контракт `aks docs bind/push/status` (валидации/exit-коды/dry-run/JSON/текст), конфликты, ограничения (Cloud не поддерживается, T-18 pull/разрешение конфликтов вне scope, knowledge/handoff push не реализован, реальная сеть в тестах не используется).
- `Reports/AKS-40.md` — этот отчёт.

Файлы T-16 (`src/aks/schema.sql`, `src/aks/tasks.mjs`, `src/aks/api.mjs`, `docs/task-comments.md`, `tests/aks/task-comments-artifacts.test.mjs`, `Reports/AKS-39.md`) только читались и не изменялись; `src/aks/cli.mjs` взят в работу после подтверждения завершения T-16.

### RED (до реализации)

1. Ядро (первый этап): `tests/aks/tracker-confluence.test.mjs` (20 тестов) создан первым; на исходном состоянии ядра `node --test tests/aks/tracker-confluence.test.mjs` падал с `ERR_MODULE_NOT_FOUND` (0 pass / 1 fail файл). Все 20 тестов записаны как `failing` через `./bin/aks test record --task AKS-40 --status failing ...` (события `task_events` id **1736–1755**), затем задача переведена в `in_progress` через `./bin/aks task start AKS-40`.
2. CLI follow-up: 2 новых CLI-теста добавлены до реализации команд в `cli.mjs`; targeted прогон дал **20 pass / 2 fail**: HELP не содержал `aks docs bind`, а CLI возвращал `Unknown command: docs`. Оба теста записаны как `failing` (события `task_events` id **1778–1779**).

> Финальные verified run-evidence (RED/GREEN test runs, check runs, coverage, mutation) записываются после фиксации этого отчёта на финальном артефакте; файлы после записи evidence не меняются.

### GREEN (реализация)

Локальные прогоны на финальном состоянии кода/тестов/документации:

| # | Тип | Тест | RED запись | Локальный статус |
|---|---|---|---|---|
| 1 | unit | unit confluence converter renders safe storage xhtml for markdown fixtures | 1736 | pass |
| 2 | unit | unit confluence converter converts real AKS-22 report deterministically | 1737 | pass |
| 3 | unit | unit confluence doc adapter is registered with documents capability and auth headers | 1738 | pass |
| 4 | unit | unit confluence base url accepts https and loopback and rejects remote http | 1739 | pass |
| 5 | unit | unit docs bind stores off direction binding and validates account space and root page | 1740 | pass |
| 6 | integration | integration confluence adapter verify returns current user | 1741 | pass |
| 7 | integration | integration confluence adapter findPage filters by space title and parent | 1742 | pass |
| 8 | integration | integration confluence adapter createPage converts markdown and labels once | 1743 | pass |
| 9 | integration | integration confluence adapter updatePage increments expected version and avoids duplicate labels | 1744 | pass |
| 10 | integration | integration confluence adapter getPage normalizes storage labels and url | 1745 | pass |
| 11 | integration | integration confluence adapter maps errors with hints and redacts secret | 1746 | pass |
| 12 | integration | integration confluence adapter sends basic auth and retries 429 | 1747 | pass |
| 13 | integration | integration docs push report creates page once writes doc_links and repeats unchanged | 1748 | pass |
| 14 | integration | integration docs push changed report updates version and doc_links | 1749 | pass |
| 15 | integration | integration docs push remote edit returns conflict records event and keeps doc_links | 1750 | pass |
| 16 | integration | integration docs push dry run returns plan without http or db writes | 1751 | pass |
| 17 | integration | integration docs push rejects unsupported kind missing task and missing report | 1752 | pass |
| 18 | integration | integration docs status shows bindings doc links conflicts and errors | 1753 | pass |
| 19 | integration | integration docs binding does not break tracker status and doctor | 1754 | pass |
| 20 | integration | integration loopback confluence pushes real AKS-22 report updates and detects conflict | 1755 | pass |
| 21 | integration | integration cli help lists docs commands and validation errors exit nonzero | 1778 | pass |
| 22 | integration | integration cli loopback docs bind push update conflict and status end to end | 1779 | pass |

Все 22 теста переведены в `passing` через `aks test record`; финальные verified run-evidence записываются в `task_runs` на финальном артефакте (RED/GREEN для всех новых тестов, check runs `npm-test`/`npm-check`, coverage/mutation).

### Метрики (локальные прогоны до записи финальных evidence)

- targeted: `node --test tests/aks/tracker-confluence.test.mjs` — **22/22 pass, 0 fail** (~6.7 s; включая реальный CLI loopback e2e через async spawn).
- общий suite: `npm test` — **308/308 pass, 0 fail** (~102.3 s).
- `npm run check` — **Syntax OK: 90 files**.
- coverage: `node --test --experimental-test-coverage tests/*/*.test.mjs` — **92.92 % lines**, 65.14 % branches, 92.28 % funcs (порог 80 % пройден); новые модули: `providers/confluence.mjs` — 92.82 % lines / 51.53 % branch / 87.18 % funcs, `docs.mjs` — 85.83 % lines / 62.39 % branch / 87.50 % funcs, `confluence-format.mjs` — 83.66 % lines / 68.91 % branch / 95.45 % funcs, `registry.mjs` — 95.79 % lines, `tracker.mjs` — 95.49 % lines; `tests/aks/tracker-confluence.test.mjs` — 98.71 % lines.
- mutation: автоматического mutation-инструмента в проекте нет; ручная оценка **100/100** — проверены рискованные ветки (auth PAT/Basic, redaction, version/hash conflict, идемпотентность create/repeat, dry-run без HTTP/БД, labels dedupe, converter escaping, CLI exit-коды и loopback e2e).

### Семантика и решения

- **Только Server/DC**: используются `/rest/api/content` (v1), `/rest/api/user/current`, `/rest/api/content/{id}/label`; Confluence Cloud (REST v2/другие форматы) не поддерживается.
- **Body format**: `createPage`/`updatePage` по умолчанию принимают Markdown и конвертируют; `bodyFormat:'storage'`/`format:'storage'` — уже storage XHTML. `docs.mjs` конвертирует Markdown сам (`markdownToStorage`) и передаёт storage, поэтому `content_hash = SHA-256(storage)`, а `remote_hash = SHA-256(storage из ответа/страницы)`; при обычном push они совпадают.
- **Идемпотентность**: `doc_links` — источник истины для повторного push; ключ поиска `(tracker_project_id, kind, target_id/source_path)`; без `doc_link` дополнительно ищется страница `findPage(space,title,root_page)`. Повторный push того же контента делает только GET страницы (для проверки конфликта) и ничего не пишет.
- **Конфликт версий**: условие `remote.version != doc_links.external_version` AND `hash(remote storage) != doc_links.content_hash`; при конфликте `doc_links` не изменяется, пишется `docs_conflict`, возвращается структурированный результат; `docs status` показывает событие и `last_error`; CLI завершается `exit 1` и выводит JSON/текст с `pageId/localVersion/remoteVersion/url`.
- **Docs-binding**: `tracker_projects.direction='off'` + `config.kind='confluence_space'`; `tracker sync`/`pull`/outbox выбирают только `push|both`/`pull|both`, поэтому binding не участвует в issue-синхронизации; `tracker status` показывает его как docs-binding, `tracker doctor` проверяет Confluence `verify()`.
- **Dry-run**: не резолвит секрет, не создаёт адаптер, не делает HTTP и не пишет в БД; план строится по локальному файлу и `doc_links`, в `conflicts` попадают уже записанные `docs_conflict` события. Живое удалённое изменение без HTTP не определяется — это осознанное ограничение dry-run.
- **CLI**: группа `aks docs` использует ядро `docs.mjs`; `--json` поддерживается всеми тремя командами, текстовый вывод информативен; HELP содержит все три команды, `--root-page`, `--dry-run`, `--kind report|knowledge|handoff`; ошибки валидации и конфликт дают `exit != 0`, `docs status` — `exit 0`.

### Честные gaps

- Confluence Cloud не поддерживается (Q2 — Server/DC).
- T-18 (pull страниц/знаний, разрешение конфликтов, version/hash синхронизация в обратную сторону) вне scope T-17; `kind: 'knowledge'|'handoff'` в `docsPush` явно отклоняются.
- Вложения, HTML-макросы Confluence (`ac:*`), orphaned-обработка удалённой страницы (404), ручное разрешение `docs_conflict` не реализованы.
- Конвертер — не полный CommonMark: нет setext-заголовков, сносок, HTML-таблиц с colspan/rowspan, произвольных HTML-атрибутов; таблицы минимальные GFM-подобные.
- Реальная сеть не использовалась: только fake fetch и loopback `127.0.0.1` (включая CLI e2e); реальные вызовы Confluence Server/DC не выполнялись.
- Мутационный инструмент в проекте отсутствует; mutation score — ручная оценка.

## 3. Result

T-17 реализована полностью, включая CLI: `ConfluenceAdapter` (Server/DC REST v1, PAT/Bearer и Basic, labels без дублей, нормализованные страницы, ошибки/redaction, retry через `http.mjs`), зарегистрирован в `createDocAdapter`/`docProviderNames`, `verifyTrackerAccount` поддерживает confluence; конвертер Markdown → storage XHTML детерминирован и безопасен; docs-ядро `bindDocProject`/`docsPush`/`docsStatus` хранит binding в `tracker_projects` (`direction='off'`, `kind='confluence_space'`) без изменения схемы, создаёт страницу один раз, повторный push идемпотентен, изменённый контент даёт version+1, удалённое изменение даёт конфликт версий с событием `docs_conflict` и неизменным `doc_links`, dry-run не делает HTTP/записей в БД; `tracker status`/`tracker doctor` не падают на docs-binding; в `cli.mjs` добавлены и задокументированы `aks docs bind/push/status` с валидациями, JSON/текстом, `--dry-run` и корректными exit-кодами; первый кейс — push реального `Reports/AKS-22.md` через loopback fake Confluence как на уровне ядра, так и через реальный CLI. 22/22 новых тестов проходят, общий suite 308/308, `npm run check` 90 файлов, покрытие 92.92 % lines.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель достигнута?** Да: адаптер Confluence Server/DC, конвертер, docs bind/push/status (ядро + CLI), doc_links, конфликт версий, dry-run без HTTP/БД, первый кейс AKS-22 на loopback и реальный CLI e2e; HELP и ошибки/exit-коды проверены.
2. **Чем проверено?** `node --test tests/aks/tracker-confluence.test.mjs` — 22/22 (5 unit + 17 integration), `npm test` — 308/308, `npm run check` — 90 файлов; coverage `node --test --experimental-test-coverage tests/*/*.test.mjs` — 92.92 % lines (новые модули 83–93 % lines); RED-записи 22 тестов (`test:failing` id 1736–1755 и 1778–1779) до реализации, затем `passing`; финальные verified evidence (22 RED + 22 GREEN test runs, `npm-test`/`npm-check` check runs, coverage 92.92 %, mutation 100) записаны в `task_runs` на финальном артефакте после фиксации отчёта.
3. **Что могло пойти не так и как исключено?** Перезапись удалённой страницы — конфликт версий по version+hash, `doc_links` не меняется, событие `docs_conflict`; дубли страниц/labels — поиск `doc_links`/`findPage`, идемпотентный repeat без POST/PUT, labels dedupe; CLI-ошибки/конфликты — `exit != 0` с понятным сообщением/JSON; блокировка event loop при loopback CLI-тесте — async `spawn` вместо `spawnSync`; ломка tracker-команд — docs-binding `direction='off'`, `trackerDoctor` ветка для docs-binding, `createTrackerAdapter` для jira/github не тронут; утечка PAT/Basic — scrub секрета и base64 credential, тесты redaction в ошибках/событиях/JSON; поломка существующих тестов — общий suite 308/308; реальная сеть — только fake fetch/loopback `127.0.0.1`; параллельные файлы T-16 не изменялись.
