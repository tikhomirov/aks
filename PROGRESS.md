# AKS P1: current status

Prepared a new isolated candidate on master `3fcdbb032ee94a59e62a6837ebae4cbdaa72e2e9`. The original master and UI worktree remain unchanged. No remote is configured in this isolated clone.

## Prepared scope

The eight-path source/test change is commit `2700acda029474650583e2485a256acf56de641f`, tree `555510d97bc24b0e5dcf4fab3ed733eb51e7b418`. The production source changes are limited to HistoryView.vue, SkillsView.vue, TasksView.vue, and the read-only TaskBoard.vue. The four accompanying UI tests are unchanged from the verified patch. No src/plugin runtime, schema, packaging or built UI assets changed.

The independently reviewed plan covers H4a loading presentation, S5a absent metadata presentation, T4a read-only Tasks board, and T4b project context label. H4b was not part of the tested P1 candidate. This is a narrow presentation slice, not a feature-complete History, Skills, or Tasks implementation.

## Verification so far

- Archive `AKS-partial-ui-20270102.zip`: SHA-256 `cbbf6a637c5e95dc516d48babb922afd7e224fb43c7da65afe426fe428030a8a`; CRC and both inner file digests verified.
- Approved eight-path patch SHA-256: `e7c53fe919996e67c4971033cd57bebf185a468d14cd16f80b501a5a8256baaa`. It matches the final eight-path diff from the exact base to the archived UI candidate, and the exact code/test commit in this clone.
- No tests, builds, migrations, backend or application code executed during preparation.
- Earlier narrow H4a/S5a/T4a evidence, 7/7 on a previous candidate, and earlier T4b evidence, 3/3 elsewhere, are historical and separate. Neither carries acceptance to this SHA.
- Historical M2d is a reference for architecture, not imported here. Unresolved provenance and remaining gates stay OPEN.

## Independent verification and narrow acceptance

Exact tested HEAD: `3a59e906fd60ec419a7aeb64dbb720fd844fcbca`; tree: `f2a5c4d8cb38d55fcacf1ae929a67faf260ebdf9`. Independent tester ran in an isolated exact UI source mirror, not in this candidate checkout. UI-only typecheck and fresh build both returned rc0. The initially missing pinned browser was an environment-blocked attempt before browser assertions, not a product failure; its evidence remains preserved. After isolated installation of the official pinned Chromium 161.0.8219.4 dependency, the same four synthetic UI scenario files ran with Chromium sandbox enabled.

| Scope | Command rc | Named leaf scenarios | Node entries including parent |
|---|---:|---:|---:|
| H4a loading/stale-result presentation | 0 | 2/2 | 3/3 |
| S5a metadata absence and known-zero presentation | 0 | 3/3 | 4/4 |
| T4a read-only board | 0 | 2/2 | 3/3 |
| T4b project context label | 0 | 2/2 | 3/3 |
| Total on this one tested candidate | 0 failures | 9/9 | 13/13 |

The 13 Node entries include four parents; they are not 13 distinct leaf scenarios. These results are newly measured on one exact SHA, not a sum of previous 7/7 and 3/3 runs. The test requests use canned local fixtures; no real backend was contacted. The independent Astra 6.2 High controller and Dot reviewed the final evidence and accepted only the four named ordinary synthetic presentation slices.

Final evidence: `/tmp/aks-p1-independent-test-20270102-_3xxoe9l/REPORT.md` (SHA-256 `79d8cd74120bec100f16ec0e42e518ac18c81609293f82b200724af7c92844bb`), its final update, `pinned-browser/*.tap` / rc files and per-file observations. The earlier `verification.json` reflects the initial blocked attempt, not the final verdict. The later documentation-only commit records this acceptance; the tested SHA remains `3a59e90`, and the eight source/test blobs are unchanged.

## Remaining scope

P1 ordinary synthetic UI presentation: accepted in the bounds above. H4b, actual backend/history capture, Skills lifecycle/router, task tree, broader module behavior, integration, packaging and production/release-candidate acceptance remain OPEN. No deployment, push, PR or merge occurred. This candidate is not an RC.


## P1b H4b: implementation checkpoint (historical before independent verification)

Previous P1 acceptance remains pinned to tested HEAD `3a59e906fd60ec419a7aeb64dbb720fd844fcbca`, tree `f2a5c4d8cb38d55fcacf1ae929a67faf260ebdf9`. The P1b plan was independently approved on the subsequent docs-only HEAD `45bc7b6133b08bb9731970c849c83f674bbb3f31`.

P1b code/test commit `6f5b2b0724031f7343a1c2af030e469cb377af1a`, tree `19e8c772c5d1d216fa25031728a2ad7e032714b7`, changes exactly `ui/src/views/DetailView.vue` and creates `ui/tests/history-detail-pagination-presentation.test.mjs`. Scoped binary/full-index patch SHA-256 `0771804740ba7faa9b1d90662581fbcfd8429d7f6c8623a1286fafca0560eb4e`. Prior eight P1 files are unchanged.

- The outer State hides stale presentation during session-detail loading only; other detail kinds retain their prior loading behavior.
- Both session-detail offset buttons explicitly preserve the existing originating list page without synthesizing a page query when absent.
- One named synthetic-only test file uses canned 42-row details and a 31-session list, held next/previous responses, visible pagination and Back navigation, query-context restoration, and absent-page controls. It enforces loopback-only browser requests and sandbox-enabled Chromium. Evidence directory is optional via `AKS_H4B_EVIDENCE`.
- Source/test creation and local commit are complete; no tests, builds, dependency installation or code execution performed at this implementation step. H4b presentation is **OPEN, independent test and acceptance pending** on the exact new candidate.
- No changes to shared/App/Pager, API/backend, history capture, schema, runtime, packaging, prior P1 tests, or working installation. No push, PR, merge or CI. Broader integration and production acceptance remain OPEN. Prior P1 results do not carry to a new tested SHA.


## P1b independent verification and narrow acceptance

Exact tested HEAD: `eba1ab027ba75a18f5eeb224a5ec32f8d530e4f2`; tree: `aef4c1c2469ea98491d1457a705dac314079bc94`. Candidate was clean and unchanged before/after. The independent tester prepared a new exact isolated UI mirror: all 39/39 tracked UI source/config/static/test copies were SHA-256 verified before and after. UI-only typecheck and fresh build both returned rc0 in that mirror. The five individual synthetic UI scenario files ran on that one fresh build using pinned Chromium 161.0.8219.4 with Chromium sandbox enabled.

| Scope | Command rc | Named leaf scenarios | Node entries including parent |
|---|---:|---:|---:|
| H4b detail loading, list context and absent-page control | 0 | 3/3 | 4/4 |
| H4a loading/stale-result presentation | 0 | 2/2 | 3/3 |
| S5a metadata absence and known-zero presentation | 0 | 3/3 | 4/4 |
| T4a read-only board | 0 | 2/2 | 3/3 |
| T4b project context label | 0 | 2/2 | 3/3 |
| Total on this one tested candidate | 0 failures | 12/12 | 17/17 |

All five observations have failures=[] and browser response/served/fresh build asset hashes match. The new H4b file exercises the 42-row canned session with delayed next/previous offsets, loading without stale rows/range/false empty, settled two-row final page, visible list Back restoring page 2 and list query, and absent list page not synthesized. This is only ordinary synthetic UI presentation evidence. The 17 Node entries include five parents; these are not 17 distinct named leaves. All five slices were rerun on this exact HEAD: results are not added to prior historical P1 results.

Final report: `/tmp/aks-p1b-independent-test-20270102-90ueha39/REPORT.md` (SHA-256 `0fa32befc8221d8b5042e6f4aad4e16205ec23f50f1e16686d63289e8d1c9d25`); the directory contains source-manifest.json, build-assets.json, verification.json, exact TAP/rc logs, observations and screenshots.

Independent Astra 6.2 High controller and Dot accepted H4b only within ordinary synthetic UI presentation and the same five-slice result on the pinned tested SHA. The subsequent docs-only commit records acceptance; the tested SHA remains `eba1ab0`, and all ten source/test blobs are unchanged. Actual backend, History capture and full History acceptance, Memory, Skills lifecycle/router, task nesting, broader module behavior, integration, packaging, security/RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; this candidate is not an RC.


## M2a — ordinary explicit import mapping implementation (historical before independent verification)

The previous P1b ordinary synthetic UI acceptance remains pinned to tested HEAD `eba1ab027ba75a18f5eeb224a5ec32f8d530e4f2`, tree `aef4c1c2469ea98491d1457a705dac314079bc94`. No new UI tests on this SHA.

The pure helper refinement was independently approved on `25ebc7f75f356ddbf66f801a307045aca31de033`. Code/test commit `dbd08f1fb9e6e31e9b4af4cff591a88736d8101b`, tree `a4c58fc12654e90f7edff02d9d53d338e7292ad8`, changes exactly `src/aks/modules/memory/importers.mjs`, adds `src/aks/modules/memory/imported-type.mjs`, and adds `tests/aks/memory-imported-type-unit.test.mjs`. Scoped binary/full-index patch SHA-256 `95a7e9fb420640cf616c0ca6b74912a75273391de70769e01efe7ceff9ee2836`.

- Pure `mapImportedMemoryType(value, types)` lowercases without trimming, preserves all nine existing canonical memory types (including rule/state), maps correction/user/project to feedback/preference/decision, and defaults other values to fact.
- Only imports, removed local mapper and unchanged input call replaced with helper(value, TYPES) in the existing explicit importer; current scope, state overrides, normal import behavior and other runtime remain untouched.
- The one new pure test file imports only the helper and standard test/assert libraries, with a frozen copy of existing nine canonical types. Four named cases cover exact/uppercase canonical, mixed-case legacy aliases, missing/unknown/numeric fallback, and no-trim fallback. Test file SHA-256 `a7ca442286122fe230ab9c9fd738430d55292eaeb493d8facac5526f1f3756`.
- Implementation complete; test and independent acceptance pending. No code, tests, importer/index, DB, runtime, capture/reflection, build or dependency installation executed during implementation. All prior ten P1/P1b source/test blobs are unchanged. Broad Memory and other module behavior, History, integration, packaging and RC/production acceptance remain OPEN. No CI, push, PR or merge.


## M2a independent pure helper and static wiring acceptance

Exact tested HEAD: `5743bf325676e92f608f52ef4833b37e2accf8e3`; tree: `095993a7fe532e66055abcc471147629eba6480c`. Candidate was exact and clean before and after. The independent tester made a two-file isolated mirror containing only the byte-identical pure helper and the single named unit test file. Both file SHA-256 digests matched candidate before/after. Node 22.22.1 ran only `node --test tests/aks/memory-imported-type-unit.test.mjs`, rc0; **4/4 named pure unit scenarios PASS**.

- All nine canonical types exact and uppercase; mixed-case rule/state preserved.
- All three legacy aliases correction/user/project exact, uppercase and mixed-case.
- Null, undefined, empty, unknown and numeric input fall back to fact.
- Padded aliases and rule/state, as well as whitespace-only strings, deliberately do not trim and fall back to fact.

Static inspection independently confirmed that the explicit importer references the canonical existing TYPES and the pure helper with the original metadata value expression unchanged; importer/index/DB were not imported or executed during the test. All ten prior UI files are unchanged.

Final report: `/tmp/aks-m2a-independent-test-20270102-isjuya1m/REPORT.md` (SHA-256 `6eacd3bc092e87db04ead53c1b16887d29a6faa65d4f1b131306abc7de8a9fb9`); evidence includes source-manifest.json, verification.json, test.tap and test.rc.

Independent Astra 6.2 High controller and Dot accepted only M2a pure mapping and static wiring on the exact tested SHA. The subsequent docs-only commit records this acceptance, not a separately tested SHA. P1b 12/12 named ordinary synthetic UI leaf scenarios remain separate historical evidence on exact `eba1ab027ba75a18f5eeb224a5ec32f8d530e4f2`; no UI rerun for M2a and no combined PASS across SHAs. Actual explicit importer runtime, automatic memory capture, actual History, DB, lifecycle, search/recall, backend, integration, packaging and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred.


## M2c — ordinary Memory type UI presentation implementation (historical before independent verification)

Prior P1b and M2a acceptance remain on their separate tested SHAs, not transferred or combined. Independently approved narrow presentation plan on docs HEAD `299d4fae48b4283e2e3c39e6b5742c37c84883a4`.

M2c code/test commit `f13cf95a12ce13dc8714fdae57b81c87f3465535`, tree `7f6d2ceeb5caa7aadf6a7d130e7d57d222f2574b`, changes exactly `ui/src/shared.ts`, `ui/src/views/MemoryView.vue`, `ui/src/views/CreateView.vue` and creates `ui/tests/memory-type-presentation.test.mjs`. Scoped binary/full-index patch SHA-256 `cf8a9c9462d512ed1b42afd54e0c531bc74de1172295fb378550cb3a5161a9fc`.

- Add static native group metadata and help definitions for the existing nine canonical labels: Основные (fact/decision/rule/preference), Дополнительные (feedback/lesson/negative/reference/state). The existing types declaration is unchanged.
- The Memory list filter retains the ungrouped all-types option and prior value/change semantics. Only memory creation gets grouped native options and dynamic visible help linked by aria-labelledby and aria-describedby, using the existing default fact and v-model. Help includes a common disclaimer that type does not determine status, confidence or authority; no enforcement or automatic expiry implied. No changes to route/filter semantics, wizard/submit/validation, other creation type, runtime, CLI/MCP, actual Memory/History or DB.
- New synthetic test file SHA-256 `9ea83fb6173ac5c9ca45e63060da262855f46b4279ca2370e3070ac07f73ce60`. Four named leaf checks: list native options/groups/all and filter roundtrip, create native groups/default/accessible label, dynamic nine-type help, keyboard Home/End and live help. Uses fixed canned GETs, loopback-only browser requests, service workers blocked, sandbox-enabled Chromium, never submits. Evidence directory optional via `AKS_M2C_EVIDENCE`.
- All 13 previously changed code/test files are unchanged. Implementation only: no tests, builds, dependencies, application/backend, data or live Memory execution. Independent tester/controller/Dot acceptance is OPEN. Broad Memory and other modules, integration, packaging and RC/production acceptance remain OPEN. No CI, push, PR or merge.


## M2c independent ordinary UI and separate pure M2a acceptance

Exact tested HEAD: `3b614e2e427d05cc49a963222b3cf9bf27846957`; tree: `6dde17cf99ef2ff0ef001dde50bb37bcb4526f60`. Candidate was exact and clean before and after. The independent tester made a fresh exact 40-file UI source/config/static/test mirror and separate two-file M2a pure mirror; SHA-256 verified all copies before and after. UI-only typecheck/build rc0. Six named synthetic UI files ran on that one fresh mirror build with pinned Chromium 161.0.8219.4, sandbox enabled.

| Scope | Command rc | Named leaf scenarios | Node entries including parent |
|---|---:|---:|---:|
| M2c type groups and accessible help | 0 | 4/4 | 5/5 |
| H4a loading/stale-result presentation | 0 | 2/2 | 3/3 |
| H4b detail loading and list context | 0 | 3/3 | 4/4 |
| S5a absent metadata and known-zero presentation | 0 | 3/3 | 4/4 |
| T4a read-only board | 0 | 2/2 | 3/3 |
| T4b project context label | 0 | 2/2 | 3/3 |
| Total on this one tested candidate | 0 failures | 16/16 | 22/22 |

All six browser observations: failures=[], served/browser/fresh-build asset hashes match. The 22 Node entries include six parents and are not 22 independent named leaf scenarios. M2c verified native groups, original labels/values and list all-types/filter roundtrip, create default fact, all nine visible accessible descriptions and disclaimer, native Home/End. Only canned GET fixtures on loopback; the create form was never submitted. Desktop scope select was taller than the type select due to alignment and help wrapping, a minor visual observation not a failed gate; no broader visual acceptance claimed.

Separately, M2a direct pure helper test ran on a byte-identical isolated two-file mirror at the same candidate: 4/4 named leaves, rc0. No importer/index/DB/runtime execution. Keep this score separate from the 16/16 ordinary synthetic UI leaves. Previous P1/P1b/M2a reports are historical evidence on their own exact SHAs, not additive results.

Final report: `/tmp/aks-m2c-independent-test-20270102-vy2zgoe_/REPORT.md` (SHA-256 `147504e30b1905dd3e25a7d56831025e7819505fc77b2c1dec0e6f1e5e61b766`); source-manifest.json, build-assets.json, verification.json, exact TAP/rc logs, observations and screenshots are in that report directory.

Independent Astra 6.2 High controller and Dot accepted only the named ordinary synthetic UI presentation slices and separate pure M2a mapping on this exact tested SHA. The subsequent docs-only commit records acceptance, not a separately tested SHA. Actual runtime, Memory/History capture, backend/DB, CLI/MCP/access, lifecycle, task nesting, search/recall, integration, packaging, security and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; this candidate is not an RC.


## M3a — ordinary Memory global-scope empty hint implementation (historical before independent verification)

Prior accepted M2c UI and separate M2a pure-helper results remain pinned to tested HEAD `3b614e2e427d05cc49a963222b3cf9bf27846957`, tree `6dde17cf99ef2ff0ef001dde50bb37bcb4526f60`. Independent plan approval on docs HEAD `0809f75c2ddb5040d31d9e55e08f13f6d1113a1b`.

M3a code/test commit `424759032f245d7b2824a14f2bd6c164c8f0ecdc`, tree `50f6d98221aeebcb5b4e790858737d4167245ef9`, changes exactly `ui/src/views/MemoryView.vue` and creates `ui/tests/memory-global-scope-hint.test.mjs`. Scoped binary/full-index patch SHA-256 `ac8504ab2e51ab76fb9cd5a72fd99cf6d250033b3d10d6a2912b58d11a821dc7`.

- Hint appears only when neither loading nor error, a project is selected, scope is global, total is exactly 0 and items are empty. Empty out-of-range page, non-global, all-projects, populated, loading and errored results do not meet that condition.
- The explicit native button clears only the project filter using the existing filter helper and preserves the existing page and every other query field. No automatic switch or default, no statement that records exist or that access is granted. Generic empty-state and existing M2c native group presentation retained; no changes to params/API/shared/App/scope mapping/authorization/backend.
- Single new synthetic test file SHA-256 `3313b7c5107b98afc500045b13af8fda72ca049dafcc2f502af06ed1a2260c63`. Three named checks: genuine zero + no pending hint + explicit clear preserving q/scope/type/status/page/extra query; nonmatching scope or result cases; no stale hint during delayed error and after error. Fixed canned same-origin GET fixtures, explicit expected 503, service workers blocked, sandbox-enabled Chromium. No actual data/backend/Memory query or DB; optional evidence directory via `AKS_M3A_EVIDENCE`.
- All other 16 prior source/test files are unchanged. Implementation complete; independent test/controller/Dot acceptance is OPEN. No code, tests, builds, dependency installation or backend execution in this implementation step. Broader Memory/History/CLI/MCP/access, capture, integration, packaging and RC/production acceptance remain OPEN. No CI, push, PR or merge.


## M3a independent ordinary UI and separate pure M2a acceptance

Exact tested HEAD: `c7b418772c143f2643342684bbe4e9b2c28172d4`; tree: `396002527946f11f541e02b41c0b64de37d42fc8`. Candidate was exact and clean before/after. Independent tester used a fresh exact 41-file UI source/config/static/test mirror and separate two-file M2a pure mirror, SHA-256 verified before and after. UI-only typecheck/build rc0. Seven named synthetic UI files ran on that one fresh mirror build with pinned Chromium 161.0.8219.4 and sandbox enabled.

| Scope | Command rc | Named leaf scenarios | Node entries including parent |
|---|---:|---:|---:|
| M3a global-scope hint | 0 | 3/3 | 4/4 |
| M2c type groups and accessible help | 0 | 4/4 | 5/5 |
| H4a loading/stale-result presentation | 0 | 2/2 | 3/3 |
| H4b detail loading and list context | 0 | 3/3 | 4/4 |
| S5a absent metadata and known-zero presentation | 0 | 3/3 | 4/4 |
| T4a read-only board | 0 | 2/2 | 3/3 |
| T4b project context label | 0 | 2/2 | 3/3 |
| Total on this one tested candidate | 0 failures | 19/19 | 26/26 |

M3a tested eight canned same-origin GET requests with predefined inputs, seven 200 and one deliberately held 503. Genuine zero with matching selected project/global shows hint; explicit clear removes only project, preserves q/type/status/scope/page/days and fixture offset 20; no hint during initial or stale pending, error, nonmatching scope, all-projects, nonempty or out-of-range empty page. The existing generic empty result is still visible during stale pending, and pagination shows «2 из 1» on zero result with retained page 2; both observations are outside this narrow hint gating scope, not hidden or claimed fixed. No actual access or Memory query correctness inferred. All seven browser observations failures=[], served/browser/build asset hashes match. The 26 entries include seven parents; they are not 26 independent leaves.

Separate pure M2a on the same candidate: 4/4 rc0 in an independent byte-identical two-file mirror, no actual importer/index/DB. Do not combine with UI results. Historical candidate reports remain pinned to their own SHAs and are not additive.

Final report: `/tmp/aks-m3a-independent-test-20270102-qkmyo411/REPORT.md` (SHA-256 `e04b02519aa51f2b78c94d467d332c0de87fe2e5701c6c438c53c577f09b81c4`); source-manifest.json, build-assets.json, verification.json, exact TAP/rc logs, observations and screenshots are in its directory.

Independent Astra 6.2 High controller and Dot accepted only the named ordinary synthetic UI presentation slices and separate pure M2a on exact tested SHA. The subsequent docs-only commit records acceptance, not a separately tested SHA. Actual runtime, automatic Memory, History/backend/DB, CLI/MCP/access, capture, lifecycle, task nesting, search/recall, retention, integration, packaging, security and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; this candidate is not an RC.


## M4e — ordinary Memory expiry display implementation (historical before independent verification)

Prior accepted M3a UI and separate M2a pure-helper results remain pinned to tested HEAD `c7b418772c143f2643342684bbe4e9b2c28172d4`, tree `396002527946f11f541e02b41c0b64de37d42fc8`. Independently approved presentation-only plan, applied on docs HEAD `731d9682e740065ba74d62f9e39ccd57002839b7`.

M4e code/test commit `6bb90a2458dd915cc69f1ed1b14174c61da7b7ef`, tree `34b20821063400b6c9560108da41a5bec4683eb6`, changes exactly `ui/src/shared.ts`, `ui/src/views/DetailView.vue` and creates `ui/tests/memory-expiry-presentation.test.mjs`. Scoped binary/full-index patch SHA-256 `76b660b25901284c8173a703062c7e5ca8e3dc43fdb92ec57a0abb8996c071cf`.

- Optional expires_at?: number | null on existing Memory interface only; shared date/group helpers unchanged. Local Memory-only presenter returns «Не задан» for null/undefined, «Нет данных» for non-number/nonfinite/invalid date, and formats valid values including epoch 0 in existing ru-RU short date/time style, direct milliseconds. Exactly one always-visible «Срок действия» row near updated.
- No current-time comparison, seconds reinterpretation, status changes, retention, access, auto-deletion, backend or other detail rules. H4b loading/pagination and M2c group metadata retained bytewise except approved additive hunks. All other 16 prior source/test paths unchanged.
- Single new synthetic test file SHA-256 `b12981b95d10e91963cb255a8d5be51497f8926a1a02fa08528afe62f75be887`. Four named checks: valid future/past/epoch0 direct milliseconds, null/missing, invalid string/out-of-range, archived expiry preserving status/Back. Active list + detail/back and visible archived filter, independent UTC Intl formatting, exact one visible expiry row and unchanged header/status/updated. Fixed canned same-origin GET only, no submit or mutation; service workers blocked, sandbox-enabled Chromium. Optional evidence directory via `AKS_M4E_EVIDENCE`.
- Implementation complete; test and independent controller/Dot acceptance pending. No code, tests, builds, dependencies or actual Memory data/DB/backend execution during implementation. Retention and broader Memory/History/CLI/MCP/access, capture, integration, packaging and RC/production acceptance remain OPEN. No CI, push, PR or merge.


## M4e independent ordinary UI and separate pure M2a acceptance

Exact tested HEAD: `ef0d3893ba1116ac58803c760fa75be4e93cd91a`; tree: `20c53dbcb3d9b2df3fcd77c9078a95c093804e92`. Candidate exact and clean before/after. Verified 42 tracked UI source/config/static/test copies and separate two pure files against exact candidate before and after. UI-only typecheck/build rc0. Eight named synthetic UI files on one fresh mirror build, pinned Chromium 161.0.8219.4 with sandbox enabled.

| Scope | Command rc | Named leaves | Node entries including parent |
|---|---:|---:|---:|
| M4e expiry display | 0 | 4/4 | 5/5 |
| M3a global-scope hint | 0 | 3/3 | 4/4 |
| M2c type groups and accessible help | 0 | 4/4 | 5/5 |
| H4b detail loading and list context | 0 | 3/3 | 4/4 |
| H4a loading/stale-result presentation | 0 | 2/2 | 3/3 |
| S5a absent metadata and known-zero presentation | 0 | 3/3 | 4/4 |
| T4a read-only board | 0 | 2/2 | 3/3 |
| T4b project context label | 0 | 2/2 | 3/3 |
| Total on this one tested candidate | 0 failures | 23/23 | 31/31 |

M4e tested 18 strict same-origin canned GET requests, eight fixture observations. Future/past/epoch0 direct numeric milliseconds match independent localized UTC formatting; null/missing show «Не задан», invalid string/out-of-range show «Нет данных». Archived record accessed via visible filter, one expiry row per detail and unchanged header/status/updated/Back; no status transitions, retention, access or DB tested. All eight browser observations failures=[], served/browser/build asset hashes match. M3a’s pre-existing stale generic empty and zero-result «2 из 1» are outside M4e scope and remain recorded. The 31 entries include eight parents, not 31 independent leaves.

Separate pure M2a 4/4 rc0 on a byte-identical isolated two-file mirror at the same candidate; no importer/index/DB execution. Do not combine with UI results. Historical candidate reports remain pinned to their own SHAs and are not additive.

Final report: `/tmp/aks-m4e-independent-test-20270102-fok0z1mi/REPORT.md` (SHA-256 `6f31b41122ddea30768eb3f3c911c47438484968ad4db98da70f00523ca7caa2`); source-manifest.json, build-assets.json, verification.json, exact TAP/rc logs, observations and screenshots are in its directory.

Independent Astra 6.2 High controller and Dot accepted only the named ordinary synthetic UI presentation slices and separate pure M2a on exact tested SHA. Subsequent docs-only commit records acceptance, not a separately tested SHA. Actual runtime, automatic Memory, History/backend/DB, CLI/MCP/access, capture, lifecycle, task nesting, search/recall, retention, integration, packaging, security and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; candidate is not an RC.


## Ordinary Memory loading and pagination polish implementation (historical before independent verification)

Independent Astra 6.2 High controller approved this revised narrow presentation plan on the same isolated candidate after M4e docs HEAD `0bd81c23f5b43fd05ecb4199c0631c0f86ea3581`. Prior independent M4e 23/23 ordinary UI leaves and separate pure M2a 4/4 remain pinned to their exact tested HEAD `ef0d3893ba1116ac58803c760fa75be4e93cd91a`; no new or combined pass claimed.

Code/test commit `1861e60f6b66a4f053645da8d825dfb84623be88`, tree `9169366b17a825e75f07271a124e5270a31d5d4a`: exactly two template line changes in `ui/src/views/MemoryView.vue`, two expectation tokens in `ui/tests/memory-global-scope-hint.test.mjs`, one new `ui/tests/memory-loading-pagination-presentation.test.mjs`. Binary/full-index patch SHA-256 `d22f21cb619f61f34e66f0c10debf3929a40aabaecf2ed914942c5b7c2b31ae4`.

- Always use the existing State loading flag rather than showing the previous result while new requests are pending. Filters outside State remain available. No change to State/Pager/shared/App/backend, request, field, route or filter semantics. Pager is only mounted if `data.total>0`; a genuine zero no longer shows misleading «2 из 1» but the URL page remains unchanged. Positive navigation is unchanged. M3a global-scope hint guard and explicit project-clear button remain exactly intact.
- Existing M3a test now expects `stalePending.generic` to be false in exactly two assertions, because hiding stale empty during new requests is the intended corrected behavior. No other old tests, cases or assertions changed. All other 17 prior code/test paths unchanged.
- New test file SHA-256 `ea2fe8ea6d287a30a1e8b0e6cc8f3e9c4d764416af87aed49c0853c24a918b13`; four named leaf scenarios: initial zero-page and explicit clear, stale empty hidden while filtering/on error, retry yields truthful positive rows, positive next/previous paging hides stale rows/controls. Seven sequential held canned GET fixtures, including one expected 503; visible controls, precise URLs and filter values, rows/count/CSV/segments/skeleton/empty/hint/pager, positive page2/page3/previous page2. Strict same-origin GET-only, loopback-only fake server, service workers blocked, sandbox-enabled Chromium. Evidence directory via `AKS_MEMORY_LOADING_EVIDENCE`.
- Implementation only; independent test/controller/Dot acceptance is pending. No actual Memory query/access/DB/History/CLI/MCP, capture, retention or policy, integration, packaging or security verification. No code/test/build execution during implementation, no CI, push, PR or merge; not an RC.


## Independent ordinary Memory loading/pagination and separate pure M2a acceptance

Exact tested HEAD: `317e1f66b11b2c2ae61e92f8b60c600c9e8cf412`; tree: `37557df74c485d2985c4d1f9131fd7e15767ddfd`. Candidate exact and clean before/after. Verified 43 exact UI files and separate two-file pure mirror bytewise against candidate before and after. UI-only typecheck/build rc0, nine named synthetic UI files on same fresh mirror build, pinned Chromium 161.0.8219.4 with sandbox enabled.

| Scope | Command rc | Named leaves | Node entries including parent |
|---|---:|---:|---:|
| Memory loading/pagination polish | 0 | 4/4 | 5/5 |
| M4e expiry display | 0 | 4/4 | 5/5 |
| M3a global-scope hint, updated pending expectation | 0 | 3/3 | 4/4 |
| M2c type groups and accessible help | 0 | 4/4 | 5/5 |
| H4b detail loading and list context | 0 | 3/3 | 4/4 |
| H4a loading/stale-result presentation | 0 | 2/2 | 3/3 |
| S5a absent metadata and known-zero presentation | 0 | 3/3 | 4/4 |
| T4a read-only board | 0 | 2/2 | 3/3 |
| T4b project context label | 0 | 2/2 | 3/3 |
| Total on this one tested candidate | 0 failures | 27/27 | 36/36 |

Seven strict held same-origin canned GET requests, 14 observations/screenshots. Pending phases retain filters and exact URL while skeleton replaces old rows/count/export/segments/empty/hint/pager. Zero page2 shows count0 and true empty/global hint with no pager; explicit project clear retains page2 and other filters, removes hint. Held expected503 shows error only, explicit retry gives correct positive fixture. Positive page1→2→3→2 shows correct rows, controls and unchanged filters. Earlier M3a stale generic empty and misleading «2 из 1» are fixed in this candidate; exactly two old pending-empty expectations superseded, historical reports remain accurate for earlier SHAs. All nine browser observations failures=[], served/browser/build asset hashes match. The 36 entries include nine parents, not 36 independent leaves.

Separate pure M2a 4/4 rc0 on a byte-identical isolated two-file mirror at same candidate; no importer/index/DB execution. Do not combine with UI results. Historical candidate reports remain pinned to their own SHAs and are not additive.

Final report: `/tmp/aks-memory-polish-independent-test-20270102-dds358di/REPORT.md` SHA-256 `59a55ef63263cd0c023cb83cf19636ed4f7b6e785f939a01cf8c5a586c3f7897`; verification.json SHA-256 `4c16950b3ef3b703db1c6ffa16ac91b10695225885a7c6e887863b59250f022a`. Source manifest, build assets, exact TAP/rc logs, observations and screenshots are in its directory.

Independent Astra 6.2 High controller and Dot accepted only these named ordinary synthetic UI presentation slices and separate pure M2a on exact tested SHA. Subsequent docs-only commit records acceptance, not a separately tested SHA. Actual runtime, automatic Memory, History/backend/DB, CLI/MCP/access, capture, lifecycle, task nesting, search/recall, retention, integration, packaging, security and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; candidate is not an RC.


## M4a/b ordinary explicit Memory status rules implementation (historical before independent verification)

Independent Astra 6.2 High controller approved narrow pure status helper/static wiring plan on same isolated candidate after ordinary Memory UI polish docs HEAD `c9cc4350b96dfa7a0435777bcb91b9c7c4233c45`. Prior ordinary UI 27/27 and separate pure M2a 4/4 remain pinned to exact tested HEAD `317e1f66b11b2c2ae61e92f8b60c600c9e8cf412`; no new or combined pass claimed.

Code/test commit `4823cc97e942eb79890dfc1a8e547422cd0428e3`, tree `379da5678ed43db7c0fcbc1da9cdc096e707038d`: exactly three source/test paths. Scoped binary/full-index patch SHA-256 `382fe01e570df7dbb475992c647aa968fceba311595d8ef79663f1b0a490d5c3`.

- New pure `src/aks/modules/memory/explicit-status.mjs` SHA-256 `840b446b927c6be182e624e90dd58ee61af847deb25680905f71fe56b14a3a75`: no imports/IO, `assertProposedStatus` requires exact proposed or throws ordinary Error with stable message `Memory must be proposed to resolve`; `isArchivedStatus` returns true only for exact archived. No coercion, normalization or status transition logic in helper.
- Existing `src/aks/modules/memory/index.mjs` has exactly three added lines: named helper import, resolve assertion immediately after existing missing-row null return and before existing predecessor lookup, archived early return after existing revision check and before existing saveVersion/update/event. All pre-existing lines remain unchanged, including permission/revision/transaction ordering; no schema, conflict-chain or other runtime changes. Static wiring only, not a runtime guarantee.
- New `tests/aks/memory-explicit-status-unit.test.mjs` SHA-256 `0a6fd0b0bc8bc38a58c378e9dab3267a70da76872dd4d56abfec7627ce8d9840`; four named direct pure tests over the six existing UI status values, unknown/rejected/missing/non-string/case/whitespace variants, Error name and exact message, strict archived predicate. Imports only Node assert/test and pure helper; no actual index/DB/resolve/forget runtime or eval.
- All 20 prior changed source/test paths unchanged (23 total at current candidate). Implementation only; independent pure test/static review/controller/Dot acceptance is pending. Actual Memory writes/transactions/conflict chain/lifecycle/retention/access/authorization/History/CLI/MCP, automatic capture/reflect, integration, packaging and security remain OPEN. No code/test/build execution during implementation, no CI, push, PR or merge; not an RC.


## Independent M4a/b pure status rules/static wiring and ordinary regression acceptance

Exact tested HEAD: `b2a0a19b56480b97a07b90cf3b104f82c8cebf21`; tree: `f641d6d3df45648e26b7ab87f163c6f03192f07f`. Candidate exact and clean before/after. Verified 43 exact UI files and two separate two-file pure mirrors bytewise against exact candidate before and after.

| Separate scope | Command rc | Named leaves | Node entries |
|---|---:|---:|---:|
| Pure M4a/b status helper | 0 | 4/4 | 4/4 |
| Pure M2a imported type | 0 | 4/4 | 4/4 |
| Nine ordinary synthetic UI files | 0 | 27/27 | 36/36 (nine parents) |

Do not sum separate categories into a product score. Pure M4a/b tested six canonical values, strict proposed-only throw semantics and exact archived predicate; missing/null/unknown/rejected/zero/false/object/array/case/whitespace cases, exact ordinary Error message. Independent controller checked the three added source lines and exact guard order statically. Actual index, resolve, forget, DB transactions/mutations, revision and idempotence were not executed or verified. Pure M2a reran only its helper; actual importer not run.

UI-only typecheck/build rc0, fresh output matches prior independent ordinary polish build bytewise; same pinned sandboxed Chromium 161.0.8219.4 and canned same-origin GET data. All nine browser observations failures=[], browser/served/actual build asset hashes match. Exact nine suite leaf counts: polish4, M4e4, M3a3, M2c4, H4b3, H4a2, S5a3, T4a2, T4b2. The 36 entries include nine parents, not 36 independent leaves. Historical reports remain pinned to their own SHAs and are not additive.

Final report: `/tmp/aks-m4ab-independent-test-20270102-2vwvosg5/REPORT.md` SHA-256 `d49551f1868261e4141016d5a8cd5e32d18a2c34102e4367cbff3eae4b7fba6c`; verification.json SHA-256 `7f01d299e7de334f6ef734c4730a4f2d1f3f16d7aa1031228f5d89c17a56d237`. Source manifest, build assets, exact TAP/rc logs, observations and screenshots are in its directory.

Independent Astra 6.2 High controller and Dot accepted only these narrow pure rules/static wiring and ordinary synthetic regressions on exact tested SHA. Subsequent docs-only commit records acceptance, not a separately tested SHA. Actual runtime, automatic Memory, History/backend/DB, CLI/MCP/access, capture, lifecycle, conflict-chain, task nesting, search/recall, retention, integration, packaging, security and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; candidate is not an RC.


## K human project documentation map implementation (historical before independent verification)

Independent Astra 6.2 High controller approved the revised human documentation-only plan after M4a/b acceptance docs HEAD `32761bb4d53e7130065be7441017cc6efcc06908`. Prior ordinary UI and pure results remain pinned to their exact tested SHA `b2a0a19b56480b97a07b90cf3b104f82c8cebf21`; no new or combined pass claimed.

Documentation commit `d3607e895f7f7aad9a5b719f4c687b0306a964e6`, tree `3104c19ee0e86fee824a3ca22ac65cdcbdc9e8b1`, exactly three human documentation paths. Scoped binary/full-index patch SHA-256 `a7c5f00aae5000bed5000b053b04e0f7daac15891a04bd32225ff3930914138d`.

- `src/aks/templates/project-INDEX.md` SHA-256 `3ad88eab4f21fde4d3e6786601de5d08e621290f1b5dd56598ebdbc06c114122`: original table only replaced with core human docs and optional workflow artifacts, relative glossary/stack links, human ownership versus SQLite Memory, stack draft and no file-presence/module-enable inference. TASKS generated mirror, handoff/reports and optional Quality distinguished; Skills described neutrally as optional. Original heading and all trailing bytes including exact two agent-facing procedure/hypothesis lines preserved.
- `src/aks/templates/project-glossary.md` SHA-256 `9d23844dd3870f189259fc883ee39c8791ce7a4edaded2cce0a0d8f2411ed04e`: unchanged heading, relative Knowledge map backlink and human-oriented definitions only.
- `docs/aks.md` SHA-256 `4eb764b55853a317e96b3551b6a8bbfb8f8b7db3fe22fdd53a1157f7d36480be`: original line 279 project-relative `.ai/knowledge/stack.md` with existing draft/note, inserted neutral human map immediately after. Exact original prefix through line278 (including scaffold list) and suffix from line280 unchanged byte-for-byte; agent-facing Skills recommendation, AGENTS, reinit, task mirror, role and other procedures unmodified. No README edit.
- All 23 prior code/test paths unchanged. No altered runtime scaffold/delivery/registration, core skills, role/prompt, router, auto sync/precedence or module state inferred. Independent static verification/controller/Dot acceptance pending. No new test file, no code/test/build execution or actual initialization, no publication. Knowledge runtime and broader Memory/History/Skills/Tasks/Agents, integration, packaging and RC/production acceptance remain OPEN.


## Owner explicit-ingest characterization checkpoint

On runtime HEAD `1f8ac7ec1436da3973bcd1dee3246eede4eb3f82` (tree `8e38da46f597233c4e063a15f756629f77ddcb94`), independent verification accepted three new test-only files: `tests/aks/explicit-ingest-off.test.mjs`, `tests/fixtures/explicit-ingest.mjs`, and `tests/fixtures/explicit-ingest-open-trace.spec.mjs`. Existing owner CLI project/shared ingest with optional modules OFF passed characterization: consumer 7/7, whole-process trace/calibration 15/15, selected API compatibility 4/4, syntax 3/3. No new production ingest implementation or behavioral RED is claimed.

Coverage includes durable replay versus reinforcement, fresh-process A/B bound reads, invalid inputs, real late SQLite ledger failure/no success acknowledgement and same-live-connection rollback. Independent M1–M3 mutation evidence remains attributed to unchanged executable bytes; M4 and the initially surviving configured claude-mem transient-source probe were killed and restored after classifier correction. Effective synthetic configured/default source and WAL/SHM/journal boundaries are calibrated. The original observation gap remains part of the evidence history, not erased by the correction.

Portable checks: `node --test tests/aks/explicit-ingest-off.test.mjs` and explicit `node --test tests/fixtures/explicit-ingest-open-trace.spec.mjs` under literal synthetic HOME/AKS_HOME/XDG/TMPDIR environment; trace requires Linux strace. Independent report basename: `aks-explicit-ingest-independent-verification-20270102.md`. Exact accepted SHA256: consumer `f8150eb2517ca983763455c12e7f400e4360e4fb514ecdf83648969cde3792fa`, helper `ec7e266fa0c699df871c63c454f3aff250ede2ec34ef192ecca392f75dc32380`, trace `24480d30af77b5915eadb535da62072fec4a6e8cc6f8ce28b7db979569ec97c0`. This is owner-only current-schema characterization, not an MCP write grant, full Memory/Foundation acceptance, power-loss durability or native/package parity proof. F2/R1/full F5/Dot and general integration/production gates remain OPEN; do not merge/install this draft checkpoint.

## Public checkpoint: narrow MCP admission, not Foundation acceptance

This checkpoint preserves lineage `d6a831e` → `ae74c3f` → `e136d31e3067a13fba1420c069bb519c696eecc2`. Against public master `3fcdbb032ee94a59e62a6837ebae4cbdaa72e2e9`, the accumulated candidate spans 42 files: ordinary synthetic UI presentation/tests, pure imported-type and explicit-status helpers, human Knowledge documentation, progress/task records, and bound MCP get/recall. The checkpoint is not a claim that this whole diff has passed independent module acceptance.

Bound MCP get and recall have narrow admission PASS only. Recall evidence is pinned to exact code SHA `e136d31e3067a13fba1420c069bb519c696eecc2`: consumer 45/45, candidate-boundary engine 7/7, calibration 1/1, selected owner regressions 38/38; independent FTS, empty-query and semantic predicate-removal mutations each failed at the candidate boundary and were restored. Reproduce the primary checks from that SHA:

```sh
node --test tests/aks/mcp-bound-recall.test.mjs
node --test tests/fixtures/bound-recall-engine.spec.mjs
node --test tests/fixtures/bound-recall-calibration.spec.mjs
node --test tests/aks/mcp-memory-get.test.mjs tests/aks/memory-scoped-read.test.mjs tests/fixtures/memory-get-trace.spec.mjs
```

Independent syntax checks covered the eight touched JS modules/tests/fixtures with `node --check`; implementation also passed `npm run check` (207 files). Owner selections covered access/ranking, API retrieval/archive/roundtrip, shared memory, MCP compatibility, direct get, API concurrency, recall budgets and legacy contracts. Detailed local report: `aks-bound-recall-independent-green-review-20270102.md`; the committed tests and exact SHA above are the portable evidence anchors, not the temporary report location.

Build/typecheck and canned ordinary UI observations in earlier entries remain evidence for their exact historical SHAs, not actual backend/module acceptance or a combined product score. General Foundation/Memory, F2/R1/full F5, Dot acceptance of this accumulated checkpoint, native/package parity, integration and RC/production acceptance remain OPEN. Draft review only: do not merge or install this checkpoint. This documentation-only commit does not create a new runtime verification claim.

## Independent human Knowledge documentation static acceptance

Exact inspected HEAD: `02406673e8841b01dec468cc21298b0b5972eea9`; tree: `0cd379aa7491e2fffa438caec6c97c93bc2621f0`. Independent static tester verified exact three docs against approved SHA-256 digests, commit tree and working bytes, and exact candidate clean before/after. Prior 23 code/test paths unchanged. Both template headings, INDEX's two existing procedural directives, guide scaffold prefix and whole procedural suffix unchanged as inert bytes. Reciprocal relative links logically correspond to checked-in INDEX/glossary templates, not evidence of generated-file navigation. Human-owned project knowledge is distinct from AKS Memory in SQLite, stack draft project-relative and nonauthoritative until verified, optional Tasks & Projects/Quality artifacts and separate optional Skills described neutrally, no inference of module enablement from file presence or new runtime delivery/sync claims.

Final report: `/tmp/aks-human-knowledge-static-20270102-m31qiauw/REPORT.md` SHA-256 `ee796df4169ca74d0007071bc376dd3134e1c25dc8bb6a1504a6ba86f48b7582`. Independent Astra 6.2 High controller and Dot accepted only this static documentation slice. No code/tests, generation/init/registration, core skills delivery, reinit or router executed. Existing guide's historical claims preserved as bytes, not validated as runtime behavior.

Prior independent runtime-limited verification stays pinned to exact M4a/b tested candidate HEAD `b2a0a19b56480b97a07b90cf3b104f82c8cebf21`, tree `f641d6d3df45648e26b7ab87f163c6f03192f07f`: 27/27 named ordinary synthetic UI leaves (36 entries including nine parents), separate pure M4a/b 4/4 and M2a 4/4, no combined product score. K static report pertains only to exact inspected SHA above. Subsequent docs-only commit records evidence, not a separately tested SHA.

Actual K1–K4 Knowledge scaffold/delivery, core/optional skills, Router, reinit/upgrade and actual Memory/History/Skills/Tasks/Agents, Foundation/security, integration, packaging and RC/production acceptance remain OPEN. No deployment, push, PR or merge occurred; candidate is not an RC.
