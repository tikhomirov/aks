# AKS-41. T-18: Confluence pull — knowledge manual, версии/хэши, конфликты

## 1. Why

По плану [AKS-23](AKS-23.md) (T-18), дизайну [AKS-22](AKS-22.md) §3.2–3.3, §5.6, §6 и решениям Q2/Q5 нужен ручной pull knowledge-страниц из **Confluence Server/Data Center (REST API v1, не Cloud)** в локальные `.ai/Knowledge` с версиями, SHA-256-хэшами и явными конфликтами. Pull допускается только при политике `documents.knowledge: manual` (default `off`), только для `kind=knowledge`, только по явному вызову CLI (`aks docs pull`) — без таймера и автоматического pull. Требуется также обратный конвертер storage XHTML → Markdown и адаптерный метод `listPages` с пагинацией.

## 2. What we did and how

### Изменённые и новые файлы

- `src/aks/integrations/confluence-format.mjs` — добавлен детерминированный обратный конвертер `storageToMarkdown(storageHtml)` без зависимостей и без DOM/исполнения HTML:
  - `h1`–`h6`, параграфы, `strong`/`em`, inline `<code>`, `<pre><code>` (язык из `class="language-…"`), ссылки/изображения (небезопасные URL оставляют только текст), `ul`/`ol` с вложенностью, `blockquote`, GFM-таблицы, `<hr/>`, HTML-сущности (named/numeric, включая `&nbsp;`, `&mdash;` и т.п.);
  - `script`/`style` отбрасываются; текст, похожий на HTML-тег после декодирования сущностей (`&lt;script&gt;`), экранируется (`\<script>`), чтобы Markdown не содержал сырой HTML; одинаковый вход даёт одинаковый Markdown; разумный roundtrip базовых элементов; в прямой конвертер добавлен escape `<` для обратного roundtrip.
- `src/aks/integrations/providers/confluence.mjs` — `ConfluenceAdapter.listPages({space, rootPage?, limit?})`:
  - без `rootPage`: `GET /rest/api/content?type=page&spaceKey=…&start=…&limit=…&expand=version,space,body.storage,metadata.labels,ancestors`;
  - с `rootPage` (только numeric page id): `GET /rest/api/content/{rootPage}/child/page?start=…&limit=…&expand=…`; `parentId` берётся из `ancestors` или fallback на `rootPage`;
  - `limit` по умолчанию 50, максимум 100; авто-пагинация `start`/`limit` (учитывает `_links.next` и усечённые сервером страницы) до лимита; нормализация через общий `normalizePage` (`id/title/version/storage/body/url/parentId/spaceKey/...`); ошибки идут через `send`/`http.mjs` (401/403/404/429/5xx, retry/backoff, redaction секрета).
- `src/aks/integrations/config.mjs` — `DOCUMENT_KNOWLEDGE_POLICIES = ['manual','off']`; валидация `.ai/integrations.yml`: `documents.knowledge` (если задан) только `manual|off`.
- `src/aks/integrations/docs.mjs`:
  - policy: `bindDocProject(..., knowledge?)` валидирует `manual|off` и сохраняет в `config.documents.knowledge`; без флага существующий config/policy сохраняются, новый binding остаётся T-17-совместимым (`config` без `documents`, эффективная policy `off`); `publicDocBinding` отдаёт `knowledge` и `documents.knowledge` (для `docs status`), reader поддерживает также плоский `knowledge`.
  - `docsPull(db, {project?, bindingId?, tracker?, kind='knowledge', limit?, dryRun?, ...})`:
    - проверяет `kind` (только `knowledge`; `report`/`handoff`/неизвестный отклоняются) и policy `manual` до HTTP/секрета/записей; при `off` — понятная ошибка и 0 HTTP/0 записей;
    - `dryRun`: 0 HTTP, 0 записей в БД/файлы, не резолвит секрет; возвращает policy/plan/существующие knowledge-`doc_links` и конфликты;
    - сеть (`adapter.listPages`) вне транзакций; конвертация `storageToMarkdown`; целевые файлы `<project.path>/.ai/Knowledge/<slug>.md` (slug из title, стабильный; коллизии страниц и существующие неуправляемые файлы не перезаписываются — уникализация суффиксом page id/номером; проверка `.ai/Knowledge/`-префикса, безопасного имени файла, отсутствия symlink-компонентов; запись атомарная через `writeFileAtomic`, `0600`; mkdir только внутри проверенных каталогов);
    - `doc_links`: `kind='knowledge'`, `target_id=source_path='.ai/Knowledge/<slug>.md'`, `external_id=<page id>`, `external_version=<version>`, `external_url`, `content_hash=SHA-256(локального Markdown)`, `remote_hash=SHA-256(remote storage)`, `direction='pull'`, `last_synced_at`; повторный pull обновляет ту же строку по `(tracker_project_id, external_id)` без дублей;
    - события: `tracker_events.action='knowledge_pull'` для `created`/`updated`/`local_modified` (redaction), `action='docs_conflict'` для конфликтов (добавлены поля `localPath`, `localHash`, `storedHash`, `remoteHash`, `localVersion`, `remoteVersion` в payload события; `publicDocConflict` показывает их в `docsStatus`);
    - матрица версий/хэшей: remote unchanged (`version` + `remote_hash`) и local unchanged (`localHash == content_hash`) → `unchanged` no-op (0 записей); remote изменён, локальный файл не изменён → атомарное обновление файла + `doc_link` (`updated`); локальный файл изменён, remote не изменён → файл не перезаписывается, `status:'local_modified'`, `action:'skipped'`, событие `knowledge_pull`; изменены оба → конфликт: локальный файл цел, `doc_link` не сдвигается, событие `docs_conflict`, результат `{ok:false, action:'conflict', conflicts:[...]}`, CLI `exit 1`, `docsStatus` показывает конфликт;
    - ошибка listPages/сети: обновляет `tracker_projects.last_error` (redacted) и пробрасывает redacted-ошибку, не меняя файлы/`doc_links`/события; ошибка отдельной страницы (путь/symlink/IO) ловится per-page в `errors`, не прерывает уже обработанные/следующие страницы;
    - `limit` default 50/cap 100 передаётся в `listPages`; результат содержит `results/created/updated/unchanged/skipped/local_modified/conflicts/errors/counts/policy/binding/limit/plan`.
  - `insertDocConflictEvent` расширен полями knowledge-конфликта без изменения схемы БД (используются существующие `doc_links`, `tracker_events`, `tracker_projects`).
- `src/aks/cli.mjs` — HELP и группа `aks docs`:
  - `aks docs bind ... [--knowledge manual|off] [--json]`, валидация значения, вывод policy (`knowledge ...`);
  - `aks docs pull [--project CODE] [--tracker <id>] [--binding <N>] [--kind knowledge] [--limit N] [--dry-run] [--json]`; dry-run текст/JSON; конфликт и per-page errors → `exit 1` с JSON/текстом; policy/kind/limit ошибки → stderr + `exit 1`; успех/skipped → `exit 0`;
  - `aks docs status` показывает policy binding (`knowledge=...`) в тексте и `knowledge`/`documents.knowledge` в JSON, а также `doc_links`/конфликты/ошибки; секреты не выводятся.
- `tests/aks/tracker-confluence-pull.test.mjs` (новый) — 13 тестов (1 unit + 12 integration): конвертер/roundtrip, `listPages` (space/дети/пагинация/limit cap/ошибки/redaction), policy/валидация/`docs status`, отказ `off`/не-knowledge (0 HTTP), создание файла/`doc_link`/хэшей/события, repeat no-op, remote update, local_modified, конфликт обоих изменений, dry-run без HTTP/БД/файлов, path safety/коллизии/symlink/неуправляемые файлы/злобный `source_path`, limit/пагинация/изоляция ошибки страницы, сетевая ошибка + redaction, CLI loopback e2e (`127.0.0.1`): bind/default off → `--knowledge manual` → pull dry-run → pull → repeat → remote change → local change → conflict → status. Реальная сеть не используется (fake fetch/loopback, temp `AKS_HOME`/project).
- `docs/trackers.md` — обновлены сводка и раздел Confluence Server/DC: pull knowledge только при `documents.knowledge: manual`, CLI/пути `.ai/Knowledge`, версии/хэши/конфликты/события, dry-run, ограничения (только ручной pull, без auto/timer, Cloud не поддерживается, разрешение конфликтов ручное, вложения/макросы не поддерживаются).
- `Reports/AKS-41.md` — этот отчёт.

### TDD RED

Создан `tests/aks/tracker-confluence-pull.test.mjs` до реализации; `node --test tests/aks/tracker-confluence-pull.test.mjs` на исходном HEAD 3e3eda9 дал **0 pass / 13 fail** (отсутствуют `storageToMarkdown`, `listPages`, policy, `docsPull`, CLI `docs pull/--knowledge`). Все 13 тестов записаны как failing:

| RED-ID | Тип | Тест |
|---|---|---|
| 314 | unit | unit storageToMarkdown converts xhtml fixture deterministically and roundtrips |
| 315 | integration | integration adapter listPages paginates space pages and caps limit |
| 316 | integration | integration adapter listPages fetches child pages and normalizes errors |
| 317 | integration | integration docs bind knowledge policy validates and status shows it |
| 318 | integration | integration docs pull rejects off policy and non knowledge kind with no http |
| 319 | integration | integration docs pull creates knowledge file link hashes and event |
| 320 | integration | integration docs pull repeat unchanged noop and remote change updates file and link |
| 321 | integration | integration docs pull preserves local edit and reports conflict when both changed |
| 322 | integration | integration docs pull dry run performs no http db or file writes |
| 323 | integration | integration docs pull handles path safety collisions symlink and unmanaged files |
| 324 | integration | integration docs pull paginates limit and isolates page errors |
| 325 | integration | integration docs pull network error keeps files links and redacts secret |
| 326 | integration | integration cli loopback docs bind knowledge pull conflict status end to end |

После записей выполнено `./bin/aks task start AKS-41`: задача переведена в `in_progress`.

### GREEN и локальные метрики (до записи финальных verified evidence)

- targeted: `node --test tests/aks/tracker-confluence-pull.test.mjs` — **13/13 pass, 0 fail** (~6.0 s).
- общий suite: `npm test` — **321/321 pass, 0 fail** (308 существующих + 13 новых; T-17 regress не сломан).
- `npm run check` — **Syntax OK: 91 files**.
- coverage: `node --test --experimental-test-coverage tests/*/*.test.mjs` — **93.12 % lines**, 65.26 % branches, 92.36 % funcs (порог 80 % пройден); новые/изменённые модули: `docs.mjs` 91.00 % lines, `providers/confluence.mjs` 93.75 % lines, `confluence-format.mjs` 83.61 % lines, `config.mjs` 88.41 % lines.
- mutation: автоматического mutation-инструмента в проекте нет; ручная оценка **90/100** (рискованные ветки: policy off/veto, version+hash матрица, no-op без записей, local_modified без перезаписи, conflict без сдвига `doc_links`, симлинк/`..`/коллизии slug, dry-run без HTTP/БД/файлов, лимит/пагинация и redaction секрета; часть веток конвертера/ошибок покрыта не полностью).

### Семантика и решения

- **Только Server/DC**: REST v1 `/rest/api/content` и `/rest/api/content/{id}/child/page`; Cloud не поддерживается.
- **Policy**: эффективное значение `documents.knowledge` (или плоский `knowledge`) — только `'manual'` включает pull; всё остальное/отсутствие = `off`. `bind` без флага сохраняет прежний config (совместимость T-17), с флагом пишет `documents.knowledge`; `docs status` показывает policy.
- **Никакого авто/timer pull**: `docsPull` вызывается только из ручного `aks docs pull`; docs-binding остаётся `direction='off'` и не выбирается outbox/sync/pull.
- **Local-first конфликты**: локальный файл никогда не перезаписывается при локальных изменениях; при конфликте обоих изменений фиксируется событие и результат, baseline `doc_links` остаётся прежним; разрешение — ручное (вне scope T-18).
- **Пути**: только `.ai/Knowledge/<safe>.md` внутри `project.path`; существующие неуправляемые файлы и файлы других страниц не трогаются (уникализация), symlink-компоненты отклоняются, запись атомарная.
- **Секреты**: адаптер и `docsPull` скрубят/редактируют сообщения; события редактируются `redact`; CLI/JSON/БД не содержат значения токена (только `secret_ref`).

### Ограничения T-18

- Confluence Cloud не поддерживается; pull только ручной (`documents.knowledge: manual`), без таймера/авто.
- Разрешены только knowledge-страницы; вложения, комментарии, `knowledge`/`handoff` push и HTML-макросы `ac:*` не реализованы.
- Конфликты pull не разрешаются автоматически/через отдельную команду — только фиксируются (`docs_conflict`) и видны в `docs status`/результате; повторный pull сохраняет конфликтный baseline и локальный файл.
- Обратный конвертер нормализует Markdown (не байт-в-байт исходник), поддерживает базовые элементы; сложные таблицы/макросы не гарантируются.
- Реальная сеть в тестах не использовалась: только fake fetch и loopback `127.0.0.1` (включая CLI e2e).

## 3. Result

T-18 реализована: `ConfluenceAdapter.listPages` (space/root children, пагинация start/limit, cap 100, ошибки/redaction), детерминированный `storageToMarkdown`, policy `documents.knowledge: manual|off` (ядро/конфиг/CLI/`docs status`), ручной `docsPull` в `.ai/Knowledge` с безопасной атомарной записью, `doc_links` (`kind/version/hashes/url/direction='pull'/last_synced_at`), событиями `knowledge_pull`/`docs_conflict`, матрицей noop/updated/local_modified/conflict, dry-run без HTTP/БД/файлов, изоляцией ошибок и redaction секретов; CLI `aks docs bind/pull/status` и HELP обновлены; документация `docs/trackers.md` и отчёт обновлены. Новый набор 13/13, общий `npm test` 321/321, `npm run check` Syntax OK 91, coverage 93.12 % lines, mutation (ручная оценка) 90/100. Финальные verified evidence (RED на снимке HEAD 3e3eda9, GREEN на текущем артефакте, checks, coverage/mutation, `tdd-status`) записываются после фиксации всех файлов; коммит/`task done`/`verify` не выполнялись.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель достигнута?** Да по критериям AKS-41: policy manual/off с валидацией и совместимостью T-17; `listPages` REST v1 с пагинацией и ошибками; обратный конвертер с фикстурами/roundtrip; `docsPull` с файлами `.ai/Knowledge`, `doc_links`, версиями/хэшами, конфликтами без перезаписи и без сдвига baseline, dry-run без HTTP/записей, path safety/symlink/коллизии; CLI bind/pull/status и HELP; RED-записи 314–326 и `task start`; документация и отчёт.
2. **Чем проверено?** `node --test tests/aks/tracker-confluence-pull.test.mjs` — 13/13; `npm test` — 321/321 (включая T-17 `tracker-confluence.test.mjs`); `npm run check` — 91 файл; coverage 93.12 % lines; ручная mutation-оценка 90/100; проверены реальные loopback CLI сценарии и отсутствие секретов в выводах/БД/событиях.
3. **Что могло пойти не так и как исключено?** Перезапись локальных изменений — матрица localChanged/remoteChanged, `local_modified`/conflict без записи файла и без изменения `doc_links`; дубли `doc_links` — поиск по `(tracker_project_id, external_id)` и обновление той же строки; path traversal/symlink — проверка префикса/имени/компонентов и атомарная запись только внутри `.ai/Knowledge`; коллизии slug/неуправляемые файлы — уникализация без перезаписи; поломка T-17 — config без флага не меняется, push/status/doctor и 308 старых тестов зелёные; утечка секрета — scrub/redact в ошибках/событиях/JSON; автоматический pull — отсутствует, только ручной CLI; реальная сеть — только fake fetch/loopback `127.0.0.1`.
