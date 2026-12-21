# AKS-38. T-19: GitHub Issues adapter — contract suite, PAT/GitHub App, labels/milestone, links

## 1. Why

По плану [AKS-23](AKS-23.md) (T-19), дизайну [AKS-22](AKS-22.md) §5.8 и §6 (GitHub Issues) нужен второй полноценный tracker-provider ядра AKS с тем же контрактом `TrackerAdapter`, что и Jira: PAT и GitHub App, labels/milestone, links, outbox/sync/pull/doctor без реальной сети. Ожидаемый результат: `github` зарегистрирован в ядре, `aks tracker add --provider github` и `.ai/integrations.yml` валидируют `repository`, адаптер GitHub Issues реализует все методы контракта, GitHub App выпускает RS256 JWT и кеширует installation token, секреты редактируются, ядро и loopback-интеграция работают без настоящих GitHub-вызовов, Jira-контракт и существующие тесты не сломаны.

## 2. What we did and how

### RED (до реализации)

Финальный контрактный набор `tests/aks/tracker-github-contract.test.mjs` (18 тестов: 3 unit + 15 integration, fake fetch + локально сгенерированная RSA-пара + loopback `127.0.0.1`, без реальной сети) прогнан на исходном `HEAD c13b555` до любых изменений исходников: **18 fail / 0 pass**. Все 18 тестов записаны как failing (`aks test record --status failing`) и verified RED через `task run --expect fail` с причиной имени теста.

### GREEN (реализация)

- `src/aks/integrations/adapter.mjs`: `KNOWN_PROVIDERS` включает `github`.
- `src/aks/integrations/config.mjs`: `AUTH_KINDS` включает `github-app`; добавлены `GITHUB_DEFAULT_BASE_URL`, `normalizeGithubRepository`, `resolveGithubRepository`; `.ai/integrations.yml` требует `repository: owner/repo` или `owner` + `repo` для `provider: github`, отклоняет невалидный формат.
- `src/aks/integrations/providers/github.mjs`: новый адаптер GitHub Issues REST API `2022-11-28`:
  - `verify()` (`GET /user`, user login/name/displayName), `resolveProject()` (`GET /repos/{owner}/{repo}`, key/name/full_name/id/url);
  - `createIssue()` (`POST /repos/{owner}/{repo}/issues`: title из summary, body из description, нормализованные labels, milestone числом/дефолтом, assignees при наличии; `externalId/key/url/version`);
  - `updateIssue()` (`PATCH /repos/{owner}/{repo}/issues/{number}` только переданных полей title/body/labels/milestone/state/assignees; пустой update отклоняется до HTTP);
  - `transitionIssue()` (open/closed mapping, `state_reason` completed/not_planned, конфиг-оверрайд `status.github.push`, идемпотентный no-op без PATCH, совместимый возврат id/name/to/state/state_reason/changed/version);
  - `addComment()` (`POST .../comments`, маркер без дублирования, возврат id/created/body), `listComments()` (`GET .../comments`, нормализация id/issueKey/author/body/created/updated/url), `getIssue()` (нормализованная форма с status id/name/category/categoryKey, labels, updated, url, priority/assignee/resolution), `searchIssues()` (`GET /search/issues`: JQL-like `labels`/`updated` → GitHub qualifiers, всегда `repo:owner/repo is:issue` или явный `q/query`, `limit` → `per_page` ≤ 100, `startAt` → `page`);
  - `parseIssueKey`/`formatIssueKey`: `#N`, `N`, `owner/repo#N`, канонический `owner/repo#N`; capabilities `issues/comments/statuses/labels/assignee` (priority не заявлен);
  - ошибки `400/401/403/404/422/429` нормализуются в `GitHubError` с подсказками; секрет/PEM/JWT/installation token редактируются через redaction.
  - Auth: PAT/bearer — `Authorization: Bearer <secret>`; GitHub App — локальный RS256 JWT (`node:crypto`, `iss/iat=now-60/exp=now+600`), `POST /app/installations/{id}/access_tokens`, кеш installation token с запасом 60 с и refresh, все API-запросы с installation token; PEM не отправляется как Bearer.
- `src/aks/integrations/registry.mjs`: FACTORIES регистрирует `github`; `authHeaders` корректно обрабатывает PAT/bearer и `github-app` (не отправляет PEM как Bearer, требует `app_id`/`installation_id` в config); `createTrackerAdapter` поддерживает default base URL `https://api.github.com`, передаёт нормализованный clock в фабрику.
- `src/aks/integrations/http.mjs`: `403` с `Retry-After` теперь retryable (как и `429`), без `Retry-After` поведение 403 не изменилось.
- `src/aks/integrations/tracker.mjs` и `src/aks/cli.mjs`: `aks tracker add --provider github` принимает `--repository`/`--owner`+`--repo`, `--auth pat|bearer|github-app`, `--app-id`/`--installation-id`, default URL `https://api.github.com`; `account.config` хранит `repository` (и `app_id`/`installation_id` для App); понятные ошибки при отсутствии/невалидном repository и параметрах App; account public view/help обновлены.
- `src/aks/integrations/sync.mjs`: snapshot push для GitHub использует GitHub-состояния (`Open`/`Closed`) вместо Jira-имён (иначе pull видел бы ложное изменение remote status), передаёт `milestone` из config привязки в `createIssue`.
- `src/aks/integrations/pull.mjs`: импорт комментариев обобщён по провайдеру: ключ `github.comment.<issueId>.<commentId>`, source/provider `github`, title `GitHub comment ...`; для Jira поведение/ключ `jira.comment...` сохранены.
- `tests/aks/tracker-github-contract.test.mjs`: 18 тестов (3 unit + 15 integration): регистрация/auth headers/capabilities, config validation, parseIssueKey, verify/resolveProject, create/update, transition/no-op/config, comment/marker, getIssue/status mapping, listComments, search/page cap, errors/redaction, GitHub App JWT/кеш/refresh/redaction, CLI add, loopback start→outbox→sync→link + test/doctor, update→transition→comment, pull/import + comments memory; после первичного RED тест ошибок дополнен проверкой 403 `Retry-After` (GREEN на финальном артефакте).
- `docs/trackers.md`: добавлен раздел GitHub Issues (PAT/GitHub App, repository/owner+repo, default base_url, маппинг open/closed и `state_reason`, labels/milestone, комментарии/память, поиск/пагинация, ошибки, ограничения: Wiki отложен, реальная сеть не используется, priority не синхронизируется, `--preserve-number` и `GET /user` для App).

### RED/GREEN evidence

RED (на `HEAD c13b555` до реализации; 18 fail / 0 pass) и GREEN (verified `task run --expect pass` на финальном артефакте; 18 pass):

| # | Тип | Тест | RED run | GREEN run |
|---|---|---|---|---|
| 1 | unit | unit github provider is registered and auth headers do not send private keys | `run_mxv9t7h4_0b09daad` | `run_mxvaa7ew_11e1912a` |
| 2 | unit | unit config validates github repository or owner and repo | `run_mxv9t8bd_bc8ba6a8` | `run_mxvaa89y_338fce54` |
| 3 | unit | unit parseIssueKey accepts issue forms and canonical external keys | `run_mxv9t95g_84fe7e30` | `run_mxvaa956_d0b40aaa` |
| 4 | integration | github resolveProject and verify return user and repository identity | `run_mxv9t9zh_814c2084` | `run_mxvaaa0b_9d849e27` |
| 5 | integration | github createIssue sends fields labels milestone assignees and returns link | `run_mxv9tatt_285579df` | `run_mxvaaava_fb7214ff` |
| 6 | integration | github updateIssue sends only supplied fields and rejects empty update | `run_mxv9tbnx_28388826` | `run_mxvaabqx_8ca7b7ca` |
| 7 | integration | github transitionIssue maps statuses to open or closed with state reason | `run_mxv9tchp_9e1c31bf` | `run_mxvaacm1_70e15fbe` |
| 8 | integration | github addComment appends the marker once | `run_mxv9tdba_4e1aae22` | `run_mxvaadh5_a39ca36d` |
| 9 | integration | github getIssue normalizes open and closed statuses for pull mapping | `run_mxv9te5a_e2e6fd18` | `run_mxvaaec1_9bbe57fd` |
| 10 | integration | github listComments normalizes comments and paginates | `run_mxv9teza_7bf66bac` | `run_mxvaaf6k_3aa8cc4b` |
| 11 | integration | github searchIssues translates query and caps pagination | `run_mxv9tft4_df45f8a4` | `run_mxvaag1b_1e9ca6ad` |
| 12 | integration | github errors 401 403 404 422 normalize with hints and redact token | `run_mxv9tgn3_c0764d09` | `run_mxvaagx6_96a02faf` |
| 13 | integration | github app exchanges rs256 jwt caches installation token and refreshes | `run_mxv9thhe_9468ec3b` | `run_mxvaahtm_9d752a43` |
| 14 | integration | github app errors redact private key jwt and installation token | `run_mxv9tic6_d3c38f22` | `run_mxvaaipb_f1a5b094` |
| 15 | integration | cli tracker add github stores repository defaults url and rejects invalid repository | `run_mxv9tjt0_7c0b2480` | `run_mxvaalaq_8b7128c2` |
| 16 | integration | loopback github task start sync links issue and doctor test pass | `run_mxv9tl96_5a6cb075` | `run_mxvaaoo0_621f3cc5` |
| 17 | integration | loopback github task updates transitions comments through sync | `run_mxv9tmpc_5ee885e7` | `run_mxvaas0b_b6a95cd9` |
| 18 | integration | loopback github pull imports issues and saves comments memory | `run_mxv9to5v_38f69c7a` | `run_mxvaav1v_1c698bce` |

### Метрики

- `npm test`: **280/280 pass, 0 fail** (база 262 + 18 новых; duration ~99.8 s).
- `npm run check`: **Syntax OK: 85 files** (было 83 + `providers/github.mjs` + новый тест).
- coverage (`node --test --experimental-test-coverage tests/*/*.test.mjs`): **92.73 % lines** (64.65 % branches, 92.02 % functions); `providers/github.mjs` — **93.52 % lines** (59.62 % branches, 94.74 % funcs), `config.mjs` 88.09 %, `registry.mjs` 90.28 %, `pull.mjs` 89.69 %, `sync.mjs` 93.29 %, `http.mjs` 96.14 %, `tracker.mjs` 95.49 %, `tracker-github-contract.test.mjs` 98.72 %.
- mutation: **100** — ручная оценка (мутационного инструмента нет): проверены регистрация/фабрика/auth headers, default base URL и repository validation, key parsing, create/update payload (только переданные поля, пустой update, labels/milestone/assignees, default milestone), mapping transition/no-op/config override, comment marker dedupe, getIssue open/closed + pull mapping, listComments page/fields, search JQL translation/cap 100/explicit query, errors 401/403/404/422 + 403/429 Retry-After + redaction, GitHub App JWT signature/claims/exchange/cache/refresh/redaction, CLI add github/PAT/App, loopback create→link→update→transition→comment, pull/import/comments memory/идемпотентность.
- TDD: `failing_test_exists=true` (18 verified RED), `tests_pass=true` (18 verified GREEN на финальном артефакте), required unit type покрыт (3 unit).

### Семантика GitHub и решения

- **Ключи:** канонический external key `owner/repo#N`; `external_id` — глобальный `id` issue, `external_url` — `html_url`; `parseIssueKey` принимает `#N`, `N`, `owner/repo#N`, проверяет несовпадение repository.
- **Статусы:** push `planned/in_progress/blocked → open`; `done → closed + state_reason completed`; `not_done/cancelled → closed + state_reason not_planned`; override через `status.github.push` (строка `open|closed` или `{ state, state_reason }`). Переход идемпотентен: сначала GET, при совпадении состояния/причины PATCH не выполняется. Pull-нормализация: open `{Open, category To Do, categoryKey new}`, closed `{Closed, category Done, categoryKey done}`; `resolvePullStatus` по умолчанию даёт `planned`/`done`, настраивается `status.pull`/`status.pullById`. Snapshot push для GitHub хранит remote status `Open`/`Closed`, чтобы pull не создавал ложных изменений.
- **Labels/milestone/assignees:** метки нормализуются (пробелы → дефис, дедуп case-insensitive), `aks`/`aks-CODE-N` используются для идемпотентного recovery create; milestone передаётся числом (аргумент, `account.config.milestone/default_milestone` или `binding.config.milestone`); assignees принимают строку/объект и отправляются массивом логинов. `priority` не синхронизируется и не в capabilities.
- **Поиск/комментарии:** `searchIssues` всегда добавляет `repo:owner/repo is:issue` и транслирует `labels`/`updated` из JQL-подобной строки, либо использует явный `q/query`; `per_page` ограничен 100, `startAt` переводится в `page`. `listComments` нормализует поля как Jira T-15; pull comments сохраняет память с ключом `github.comment.<issueId>.<commentId>`, `source='github'`, `metadata.provider='github'`, пропускает AKS-маркеры и идемпотентен.
- **Auth/redaction:** PAT/bearer — Bearer из `secret_ref`; GitHub App — PEM в `secret_ref`, `app_id`/`installation_id` в `account.config`, JWT подписывается локально RS256, installation token кешируется до истечения с запасом 60 с и обновляется; PEM/JWT/токены редактируются в ошибках/стеке/JSON, `authHeaders` не отправляет PEM как Bearer. Общий HTTP-слой обрабатывает retry/backoff/budget/`Retry-After` для 429 и 403 с `Retry-After`.

### Честные gaps

- GitHub Wiki / docs-адаптеры (T-21) не реализованы — отложены по плану.
- Реальная сеть не использовалась: все проверки на fake fetch, локально сгенерированной RSA-паре и loopback `127.0.0.1`; реальные GitHub-вызовы не выполнялись.
- `priority` не синхронизируется (как и в Jira); milestone синхронизируется только числом, резолв по title не реализован.
- `verify()` для GitHub App по контракту вызывает `GET /user`; в реальном GitHub installation token может не иметь прав на `/user` — в тестах контракт проверен на фикстурах; для реального App может потребоваться отдельная проверка репозитория/прав.
- `--preserve-number` для GitHub не поддерживает формат `owner/repo#N` (ожидается `KEY-N`) и вернёт `invalid_external_key`; используется обычная нумерация AKS.
- Pull-комментарии читают одну страницу `listComments` на issue (до 100), полного обхода больших тредов нет.
- `searchIssues` при `startAt`, не кратном `per_page`, округляет страницу вниз (`floor(startAt/per_page)+1`) — GitHub page-пагинация не поддерживает произвольный offset.
- `.ai/integrations.yml` по-прежнему только валидируется; runtime читает `tracker_projects.config` (и `account.config`), автоматический перенос YAML не менялся.
- Тест 12 после первичного RED был расширен проверкой 403 `Retry-After`; его RED-run зафиксирован на исходном `HEAD` (отсутствие провайдера), финальный GREEN-run проверяет расширенный сценарий на финальном артефакте.
- Мутационный скор — ручная оценка 100, автоматического mutation-инструмента в проекте нет.

## 3. Result

T-19 реализована: `github` зарегистрирован в ядре и CLI, `.ai/integrations.yml`/`tracker add` валидируют repository и auth (PAT/bearer/GitHub App), GitHub Issues адаптер реализует контракт `TrackerAdapter` (verify, resolveProject, create/update/transition/comment/get/search/listComments, capabilities, parseIssueKey), настроены labels/milestone/assignees и идемпотентные переходы open/closed, GitHub App JWT/кеш/refresh/redaction, общий HTTP-слой с 403/429 Retry-After, интеграция с outbox/sync/pull/doctor и импорт комментариев в память AKS. Документация `docs/trackers.md` обновлена разделом GitHub Issues и ограничениями. Финальные тесты: 18/18 новых verified GREEN, полный suite 280/280, `npm run check` 85 файлов, coverage 92.73 %, mutation 100 (ручная оценка). Не закоммичено; `aks task done`/`aks task verify` не вызывались.

Score: —/10 (выставляет оркестратор после верификации). Pass threshold: 5. Criteria: `.ai/quality.yml`.

## 4. Self-check

1. **Цель достигнута?** Да: критерии 1–5 покрыты — регистрация/конфиг/CLI, полный контракт GitHub Issues, PAT и GitHub App с RS256 JWT/кешем/refresh/redaction, интеграция с ядром/loopback, RED→GREEN TDD, docs и отчёт.
2. **Чем проверено?** 18 новых тестов (3 unit + 15 integration) с verified RED и GREEN; `npm test` 280/280; `npm run check` 85 файлов; coverage 92.73 %; mutation 100 (ручная оценка); loopback-сервер `127.0.0.1` для e2e start→sync→link, update→transition→comment, pull/import/comments memory и tracker test/doctor; все секреты проверены на отсутствие в выводах/БД/ошибках.
3. **Что могло пойти не так и как исключено?** Ложные конфликты pull из-за Jira-имён статусов — snapshot push для GitHub теперь хранит `Open`/`Closed`, e2e pull не создаёт конфликтов; утечка PEM/JWT/installation token — adapter scrub + registry authHeaders не отправляет PEM + тесты redaction; обход идемпотентности create — метка `aks-CODE-N` и recovery search по `label:`; поломка Jira — ключ `jira.comment...`/Jira-контракт сохранены, полный suite 280/280; реальная сеть — только fake fetch/loopback; лишние поля payload — updateIssue проверяет только переданные поля и отклоняет пустой update до HTTP; 403 без Retry-After остаётся не retryable (существующий tracker-http тест проходит), с Retry-After — retryable.
