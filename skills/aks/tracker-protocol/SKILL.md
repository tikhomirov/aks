---
name: tracker-protocol
category: workflow
description: "Use when working with external trackers (Jira) in AKS: configure bindings, sync outbox, inspect status/log, recover dead or conflicted operations, run doctor"
source: aks
version: 1.0.0
---

# Tracker protocol

Use AKS as the system of record for task lifecycle and quality gates, and push
task changes to Jira through the core tracker adapters and durable outbox.

## Hard rules

- **Never call Jira (or any tracker) with direct HTTP/curl from an agent or a
  skill.** All network traffic goes through `src/aks/integrations/*` (adapters,
  HTTP client, outbox worker) via `aks tracker ...` commands. No ad-hoc tokens,
  URLs or custom fetch scripts in task work.
- **Never pass, print, log or store tokens.** Accounts keep only `secret_ref`
  (an env variable name or key in `secrets.env`). Pass secrets to CLI subprocesses
  only via environment; never put them in `--token`, reports, JSON output, task
  descriptions, comments or MCP arguments.
- **Do not edit `tracker_outbox`, `task_tracker_links`, `tracker_projects` or
  `tracker_accounts` with SQL**, and do not manually enqueue operations. Task
  mutations enqueue operations atomically inside the task transaction.
- AKS owns the task lifecycle and DoR/TDD/DoD gates. An external tracker status
  cannot close a gated task or bypass `aks task done`.
- Do not create a second issue to "fix" a timeout or failed create. Search by
  the label `aks-<CODE>-<N>` happens in the worker before retrying.
- Never promote or archive skills yourself; skill lifecycle belongs to a human.

## First checks

```bash
aks tracker list --json
aks tracker status --project ABC --json
aks tracker doctor --project ABC --json
```

- No binding or no network is fine: AKS tasks still work locally, operations
  stay `pending` in the outbox.
- `aks tracker test <account>` checks only connection/auth (`/myself`).
  `aks tracker doctor` checks account/secret, connection, project access,
  statuses and transitions (if the adapter provides them); non-zero exit means
  a problem that must be fixed before syncing.
- Never copy `secret_ref` values or tokens into chat; report only whether the
  secret is configured.

## Normal workflow

1. Agent runs normal task commands (`task start`, `task status`, `task done
   --score N --report`, test/check events). With an active push/both binding,
   AKS queues exactly one `create_issue` at start, transitions for status
   changes, field updates when changed, and a `done` transition + comment with
   score and `.ai/reports/<ID>.md`.
2. Delivery is done by `aks tracker sync` (timer `aks-tracker-sync` runs every
   15 minutes) or on demand:

```bash
aks tracker sync --limit 50 --json
aks tracker sync --project ABC --dry-run --json   # inspect without change
aks tracker sync --offline                        # no HTTP, pending only
```

3. Offline-first: `--offline` / `AKS_OFFLINE=1` never calls the network and
   never resolves the secret. A later `sync` creates the issue once.
4. Check result in the task (do not duplicate links elsewhere):

```bash
aks task show ABC-1 --json   # tracker_links: external_key, external_url, sync_state
```

## Outbox states and recovery

`aks tracker status` shows counts `pending | running | done | failed | dead`
and linked keys/URLs; `aks tracker log [--limit N]` shows recent redacted
events.

| State | Meaning | Agent action |
|---|---|---|
| `pending` | Waiting for `available_at` (backoff or `Retry-After`) | Wait or run `sync` after it is due. **Do not call `retry`** for pending — it only accepts `failed`/`dead`. |
| `running` | Claimed by a worker; older than 10 min is requeued automatically | Run `sync` later; a create after stale requeue searches by label first. |
| `done` | Delivered; link and event recorded | Nothing. |
| `failed` | Non-retryable error: `400`, `401`, `403`, `404`, invalid config/unsupported op, missing link, or create conflict (>1 issues with the label) | Read `last_error`, fix the cause, only then `aks tracker retry <id>` (resets attempts/error, sets pending now) and `sync`. |
| `dead` | 8 retryable failures exhausted (or missing binding/link for dependent op) | Find root cause in `status`/`log`, fix network/rate limit/auth, then `aks tracker retry <id>` and `sync`. |

Details:

- `401 authentication failed` → check `secret_ref` env/file and token expiry;
  `403` → permissions; `400` → project/issue fields; `404` → project key/base
  URL (`tracker doctor` helps). These fail immediately without retries; fix
  and `retry`.
- `429`/`500`/network/timeouts retry automatically with jitter/`Retry-After`.
  Do not hammer `sync` in a loop waiting for backoff.
- `Create conflict: N issues found for label ...`: multiple Jira issues match
  the unique AKS label. Do not delete issues or blindly retry. Escalate to a
  human to clean up duplicates/the label; resolve manually before retrying.
- `No tracker link ...`: a dependent operation ran before `create_issue`
  succeeded. Inspect `tracker status --task ID`; deliver create first, then
  retry the failed/dead dependent operation.
- `tracker retry` requires an outbox id from `tracker status --json`; it creates
  a `retry` event in `tracker log`. Never retry without fixing the cause.

## Commands

```bash
aks tracker add --provider jira --name jira-main --url https://jira.example.com \
  --auth pat --secret-env JIRA_PAT
aks tracker bind --tracker jira-main --external PROJ --project ABC --direction push
aks tracker test jira-main
aks tracker doctor [--project ABC] [--json]
aks tracker sync [--project ABC] [--limit N] [--offline] [--wait] [--dry-run] [--json]
aks tracker status [--project ABC] [--task ABC-1] [--json]
aks tracker log [--limit N] [--json]
aks tracker retry <outbox-id>
aks timers status
```

## Current MVP boundaries

- Push-only Jira Server/DC REST API v2 (`create/update/transition/comment`,
  `verify`, `resolveProject`, statuses/transitions); no pull/import, Confluence,
  attachments, or automatic conflict resolution commands yet.
- `.ai/integrations.yml` is validated, but runtime uses the default mapping
  until config wiring/phase 2; do not assume custom file mappings are applied.
- No tracker MCP tools or BB UI in this iteration; use the CLI and core modules.
- If an operation is `failed`/`dead` due to a product limitation or a conflict,
  report the exact outbox id, key and redacted `last_error` to the human instead
  of attempting bypasses or raw API calls.
