---
name: aks
description: Use AKS local memory, dialog history search, tasks and skills. Recall facts on demand, save confirmed decisions, search past sessions and continue AKS tasks.
---

# AKS (Agent Knowledge System)

AKS stores project memory, conversation history, tasks and skills in local SQLite.
Use it when the person asks to remember something, when a past decision or discussion matters, or when working on an AKS task.

## Rules

- Do not load all memory by default. Start with bootstrap rules, then recall on demand.
- Save only confirmed durable knowledge: preferences, decisions, rules, feedback, constraints. Never save secrets or tokens.
- One fact — one key. Replace an existing memory by key instead of duplicating it.
- If an earlier decision or discussion is needed, search AKS memory and history instead of guessing.
- If nothing is found, say «not found» instead of inventing an answer.
- Use AKS MCP tools when available (`memory_recall`, `memory_get`, `history_search`, `memory_remember`, skills and task tools); otherwise call the `aks` CLI.

## Common CLI commands

```bash
aks recall "<question>" --brief
aks remember "<confirmed fact>" --scope project --key <key>
aks history "<question>" --brief
aks task list --status in_progress
aks board --task <ID>
```

## History

Claude Code and Codex transcripts are imported into AKS history on Stop, SessionEnd, UserPromptSubmit and manually with:

```bash
aks ingest --claude-code --file <transcript.jsonl>
```

Secrets are redacted on import; turns are deduplicated by content hash.
