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


## P1b H4b: implemented, independent test and acceptance pending

Previous P1 acceptance remains pinned to tested HEAD `3a59e906fd60ec419a7aeb64dbb720fd844fcbca`, tree `f2a5c4d8cb38d55fcacf1ae929a67faf260ebdf9`. The P1b plan was independently approved on the subsequent docs-only HEAD `45bc7b6133b08bb9731970c849c83f674bbb3f31`.

P1b code/test commit `6f5b2b0724031f7343a1c2af030e469cb377af1a`, tree `19e8c772c5d1d216fa25031728a2ad7e032714b7`, changes exactly `ui/src/views/DetailView.vue` and creates `ui/tests/history-detail-pagination-presentation.test.mjs`. Scoped binary/full-index patch SHA-256 `0771804740ba7faa9b1d90662581fbcfd8429d7f6c8623a1286fafca0560eb4e`. Prior eight P1 files are unchanged.

- The outer State hides stale presentation during session-detail loading only; other detail kinds retain their prior loading behavior.
- Both session-detail offset buttons explicitly preserve the existing originating list page without synthesizing a page query when absent.
- One named synthetic-only test file uses canned 42-row details and a 31-session list, held next/previous responses, visible pagination and Back navigation, query-context restoration, and absent-page controls. It enforces loopback-only browser requests and sandbox-enabled Chromium. Evidence directory is optional via `AKS_H4B_EVIDENCE`.
- Source/test creation and local commit are complete; no tests, builds, dependency installation or code execution performed at this implementation step. H4b presentation is **OPEN, independent test and acceptance pending** on the exact new candidate.
- No changes to shared/App/Pager, API/backend, history capture, schema, runtime, packaging, prior P1 tests, or working installation. No push, PR, merge or CI. Broader integration and production acceptance remain OPEN. Prior P1 results do not carry to a new tested SHA.
