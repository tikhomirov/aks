# AKS plugin for Claude Code

This plugin connects Claude Code to [AKS](https://github.com/tikhomirov/aks) — local memory, searchable dialog history, tasks and skills backed by SQLite.

## What it provides

- **MCP server** (`aks`): `memory_recall`, `memory_get`, `history_search`, `memory_remember`, tasks, decisions, strategy/plan/cycle and skills tools. Transport is stdio via `scripts/aks-launcher.mjs`, which locates the `aks` binary (`AKS_BIN`, `AKS_ROOT/bin/aks`, repository `bin/aks`, `~/.local/bin/aks`, then `PATH`).
- **Hooks**:
  - `SessionStart` — injects the short AKS bootstrap context (budget ≤ 500 tokens).
  - `UserPromptSubmit`, `Stop`, `SessionEnd` — import the Claude Code transcript into AKS history (JSONL parser, dedup by hash, secret redaction). Hook failures never break the session: `scripts/aks-hook.mjs` always exits 0.
- **Skill** `aks` — short guidance for using AKS memory, history and tasks from Claude Code.

## Install

`aks init --agents claude` registers the local marketplace and installs/enables `aks@aks` automatically:

- when the `claude` CLI is available, it calls `claude plugin marketplace add <repo>` and `claude plugin install aks@aks`;
- otherwise it writes the same registration into `~/.claude/plugins/known_marketplaces.json`, `~/.claude/plugins/installed_plugins.json` and `~/.claude/settings.json` (atomic writes with backups).

Useful flags:

```bash
aks init --agents claude --dry-run          # show plan, write nothing
aks init --agents claude --no-mcp           # skip plugin install and keep managed rules block
aks init --agents claude --keep-claude-mem  # do not disable claude-mem after import
aks uninstall                               # remove AKS plugin/marketplace records, keep AKS data
aks doctor                                  # check claude-plugin and claude-mcp
```

In Claude Code the plugin is enabled in `~/.claude/settings.json` as `"enabledPlugins": { "aks@aks": true }`.
When the plugin is active, AKS does not write a managed rules block to `~/.claude/CLAUDE.md`.
