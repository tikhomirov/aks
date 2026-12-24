---
name: aks
description: Use AKS local memory, dialog history search, tasks and skills. Recall facts on demand, save confirmed decisions, search past sessions and continue AKS tasks with the aks CLI.
---

# AKS (Agent Knowledge System)

AKS stores project memory, conversation history, tasks and skills in local SQLite on the user's machine.
Use it when the person asks to remember something, when a past decision or discussion matters, or when working on an AKS task.

## Availability

Check whether the `aks` CLI is available:

```bash
command -v aks && aks version
```

If `aks` is missing, tell the user to install AKS from https://github.com/tikhomirov/aks (Node.js 22.13+ and Git required):

```bash
git clone https://github.com/tikhomirov/aks.git
cd aks
./install.sh
```

For automatic Claude Code integration with MCP and hooks, the user can run `aks init --agents claude` after installing AKS.

## Rules

- Do not load all memory by default. Start with bootstrap rules, then recall on demand.
- Save only confirmed durable knowledge: preferences, decisions, rules, feedback, constraints. Never save secrets or tokens.
- One fact — one key. Replace an existing memory by key instead of duplicating it.
- If an earlier decision or discussion is needed, search AKS memory and history instead of guessing.
- If nothing is found, say «not found» instead of inventing an answer.
- Prefer AKS tools when they are exposed by the session; otherwise call the `aks` CLI.

## Common CLI commands

```bash
aks recall "<question>" --brief
aks remember "<confirmed fact>" --scope project --key <key>
aks get <id>
aks history "<question>" --brief
aks task list --status in_progress
aks board --task <ID>
aks project init --code ABC --dry-run
```

## History

Search imported dialog history with `aks history "<question>" --brief`. Import a Claude Code or Codex transcript manually with:

```bash
aks ingest --claude-code --file <transcript.jsonl>
```

Secrets are redacted on import; turns are deduplicated by content hash.
