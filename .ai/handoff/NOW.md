# AKS-1: BB integration, in progress

User approved full plan, TDD, separate repo `/home/alex/Projects/bb-plugin-aks`,
isolated BB instance and test projects, running real test agents repeatedly,
and enabling production immediately after successful verification.
Do not ask again for these permissions. No commits requested.

## Done in AKS
- Added public `src/aks/api.mjs`, exported at package root.
- Explicit server/project bindings; project/task/agent visibility on recall/get.
- Operation-id dedup in transaction; expected revision on replacement/archive.
- Additive schema; read-only opens no longer migrate.
- Task/agent identities included in maintenance dedup.
- CLI identity/idempotency/revision flags; CLI/MCP default project scope.
- Docs: `docs/integration-api.md`.
- TDD: first missing-module failure, then implementation; additional failing
  CLI identity/limit cases fixed. `npm test`: 25/25; `npm run check`: pass;
  `git diff --check`: pass (2026-12-16).

## Next
1. Create standalone bb-plugin-aks via bb scaffold. Update BB thread directory
   using update_environment_directory after it exists; end that turn as required.
2. TDD plugin with official SDK testing harness. Version 0.6.313.
3. Use server and host entry. Choose explicit knowledge host/home, never read
   invoking-machine paths on server. Existing AKS package is symlinked by `aks`.
   Host runtime can resolve public AKS export from configured checkout root
   with createRequire; avoid bundling SQL URLs incorrectly.
4. Native tools `aks_recall/get/remember/history`, CLI `bb aks`, settings/UI,
   diagnostic for duplicate instructions/tools, optional BB Tasks integration.
5. Separate BB instance with own data dir and port, test projects, repeated real
   agent scenarios. Inspect launcher docs in bb/packages/bb-app.
6. Only after passing: configure production AKS plugin + Tasks, project mappings,
   source provenance, skills ownership, no duplicate MCP or bootstrap. Existing
   task migration must keep single owner and meaningful status mapping.
7. Report AKS-1, record real results and score, close only when entire task done.

## Important facts
- BB source `/home/alex/Projects/bb`; running app SDK 0.6.313.
- Production server http://127.0.0.1:38886, server ID
  srv_1eae852873b441f0a02f893d7643ecbe; host host_r59jwiwdnz.
- Production AKS BB project proj_d2zxnrc75f, thread thr_xgtsn4788f.
- Memory and Tasks exist as official plugins in source but are not installed.
- BB thread search has only query/limitPerGroup, no project filter; do not
  claim complete project search after filtering capped global results.
- BB dispatch hook cannot rewrite prompt. Agent configure is synchronous and
  changes only when provider session constructed. Events not replayed.
- BB has host RPC, native agent tools, CLI, RPC, UI; use public SDK only.
- Current .gitignore changes predate this task; preserve them.
- `aks project init --code AKS --skills none` generated AGENTS/.ai and registered
  code but CLI renderer failed reading an undefined length. `node bin/aks task
  start ...` succeeded: AKS-1. Generated docs have legacy casing; actual reports
  code uses `Reports/`. Task remains in progress.
