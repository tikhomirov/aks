# AKS — Agent Knowledge System plugin

**Give your AI coding agent a durable local memory.** AKS (Agent Knowledge System) keeps project memory, searchable dialog history, tasks and reusable skills in local SQLite — so the next session starts where the last one left off.

> ⭐ **If AKS helps you, please star the repository:** [github.com/tikhomirov/aks](https://github.com/tikhomirov/aks)
> Stars help other developers discover AKS and keep the project moving. Found a bug or have an idea? [Open an issue](https://github.com/tikhomirov/aks/issues).

AKS works with **Claude Code**, **Codex** and **ChatGPT** (desktop plugins). The same plugin package carries the AKS logo/icon and one shared skill, so the experience stays consistent across surfaces.

## What it provides

- **MCP server** (`aks`): `memory_recall`, `memory_get`, `history_search`, `memory_remember`, task/decision/strategy tools and skills tools. Transport is stdio; `scripts/aks-launcher.mjs` finds the bundled AKS runtime or an installed `aks` CLI (`AKS_BIN` → `AKS_ROOT/bin/aks` → repository `bin/aks` → bundled `runtime/bin/aks` → `~/.local/bin/aks` → `PATH`).
- **Local memory:** scoped facts, decisions, rules and preferences with conflict protection (`proposed`/`disputed`/`superseded`) and secret redaction.
- **Searchable history:** imports Claude Code / Codex transcripts with deduplication by content hash.
- **Hooks (Claude Code / Codex desktop):**
  - `SessionStart` — injects the short AKS bootstrap context (budget ≤ 500 tokens).
  - `UserPromptSubmit`, `Stop`, `SessionEnd` — import the session transcript into AKS history. Hook failures never break the session: `scripts/aks-hook.mjs` always exits 0.
- **Skill `aks`** — short guidance for using AKS memory, history and tasks.
- **Local-first:** no telemetry, no cloud account and no data upload; everything is stored under `~/.local/share/aks` and `~/.config/aks`. See [privacy and terms](https://github.com/tikhomirov/aks/blob/main/docs/plugin-policy.md).

## Install

### Claude Code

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

Manual marketplace route: `/plugin marketplace add tikhomirov/aks` then `/plugin install aks@aks`.

### Codex / ChatGPT desktop

The plugin ships a Codex compatibility manifest (`.codex-plugin/plugin.json`), the AKS logo (`assets/logo.png`, `assets/composer-icon.png`) and a repository marketplace (`.agents/plugins/marketplace.json` in a local checkout).

From the repository checkout:

```bash
codex plugin marketplace add /path/to/aks
codex plugin add aks@aks
```

Or add from GitHub after pushing: `codex plugin marketplace add tikhomirov/aks`.

ChatGPT/Codex desktop can also discover the repository marketplace at `.agents/plugins/marketplace.json` in a local checkout (or the legacy `.claude-plugin/marketplace.json`) when the project is opened. Restart the desktop app after updating the plugin files.

### ChatGPT / OpenAI public directory

The portable OpenAI package is generated from this folder:

```bash
npm run plugin:package:openai
```

It produces two archives:

- `dist/aks-openai-plugin-1.3.0.zip` — portable package with a root `plugin.json`, `mcp.json` (stdio local MCP), the `aks` skill, icons and the bundled AKS runtime. Lifecycle hooks are intentionally excluded because the OpenAI public directory does not accept plugins with hooks; local Codex/ChatGPT desktop installs keep the hooks. Local stdio MCP submissions require the submitting organization to be allowlisted by OpenAI.
- `dist/aks-openai-skills-plugin-1.3.0.zip` — skills-only package (`aks-knowledge-system`) with no MCP or hooks, for public directory submission when local MCP is not available.

## Promotion

If you find AKS useful:

1. ⭐ Star the repository: https://github.com/tikhomirov/aks
2. Share it with your team or mention it in your setup notes.
3. Open issues and ideas: https://github.com/tikhomirov/aks/issues

## License

MIT — see [LICENSE](./LICENSE).
