# AKS — Agent Knowledge System (Claude directory plugin)

**Local memory, dialog history, tasks and reusable skills for Claude.**

AKS is a local-first knowledge layer for AI coding agents. It keeps project facts, decisions, preferences, searchable dialog history, tasks and skills in SQLite on your machine. Save a decision in one session and recall it in another without loading the entire history or sending your data to a cloud service.

> ⭐ **If AKS helps you, please star the repository:** [github.com/tikhomirov/aks](https://github.com/tikhomirov/aks)
> Stars help other developers discover AKS and keep the project moving. Found a bug or have an idea? [Open an issue](https://github.com/tikhomirov/aks/issues).

## What this plugin provides

This plugin installs the **AKS skill** for Claude. The skill teaches Claude when and how to use the AKS CLI for memory recall, history search, tasks and reusable procedures.

For the full experience with automatic memory injection, transcript import and the `aks` MCP server, install the AKS CLI and the companion Claude Code plugin from the same repository: https://github.com/tikhomirov/aks

## Install AKS CLI

Requires Node.js 22.13+ and Git.

```bash
git clone https://github.com/tikhomirov/aks.git
cd aks
./install.sh
```

After installation the `aks` command is available in your terminal. To connect AKS to Claude Code with MCP and hooks run:

```bash
aks init --agents claude
```

## Usage

Once the skill is active, ask Claude to remember a confirmed project decision, recall what the project knows, or search past discussions. Claude will call the `aks` CLI when it is available:

```bash
aks recall "<question>" --brief
aks remember "<confirmed fact>" --scope project --key <key>
aks history "<question>" --brief
aks task list --status in_progress
```

AKS is local-first: data is stored under `~/.local/share/aks` and `~/.config/aks`, no telemetry is collected, and secret-like values are redacted on import. See [privacy and terms](https://github.com/tikhomirov/aks/blob/master/docs/plugin-policy.md).

## Promotion

If you find AKS useful:

1. ⭐ Star the repository: https://github.com/tikhomirov/aks
2. Share it with your team or mention it in your setup notes.
3. Open issues and ideas: https://github.com/tikhomirov/aks/issues

## License

MIT — see [LICENSE](./LICENSE).
