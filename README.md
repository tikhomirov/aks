![AKS — Agent Knowledge System](docs/assets/aks-banner-v2.png)

# AKS — Agent Knowledge System

CLI, integrations and `aks modules`

> [!NOTE]
> **Beta · Active development.** Features and interfaces may change.

> ⭐ **If AKS helps you, please star the repository:** [github.com/tikhomirov/aks](https://github.com/tikhomirov/aks). Stars and issues help other developers discover AKS and keep the project moving.

AKS gives coding agents shared project memory, searchable conversation history, skills and task records in local SQLite. Save a decision in one session and recall it in another without loading the entire history. Basic memory and search do not require a cloud model.

- **Using OpenCode, Claude Code, Codex or Pi directly?** Start with this CLI.
- **Using BB?** Install [AKS Memory for BB](https://github.com/tikhomirov/bb-plugin-aks) instead. The plugin bundles AKS and adds the BB panel and worker threads; you do not need a separate CLI installation to try it.

## Quick start: save and recall a project fact

Requires Git, npm and Node.js **22.13+**. This demo uses [AKS v1.2.0](https://github.com/tikhomirov/aks/releases/tag/v1.2.0), a disposable project and a separate home and database. The dependency install can use the network; the memory demo runs with network-backed AKS features disabled.

```bash
(
  set -e
  demo="$(mktemp -d)"
  git clone --depth 1 --branch v1.2.0 https://github.com/tikhomirov/aks.git "$demo/aks"
  (cd "$demo/aks" && npm ci --omit=dev --ignore-scripts)

  mkdir "$demo/home" "$demo/project"
  export HOME="$demo/home" AKS_HOME="$demo/memory"
  export XDG_CONFIG_HOME="$HOME/.config" XDG_DATA_HOME="$HOME/.local/share"
  export XDG_STATE_HOME="$HOME/.local/state" XDG_CACHE_HOME="$HOME/.cache"
  aks() { node "$demo/aks/bin/aks" "$@"; }

  aks init --dry-run --no-import --no-timers --keep-claude-mem --no-skills --offline
  aks init --no-import --no-timers --keep-claude-mem --no-skills --offline
  cd "$demo/project"
  git init -q
  aks project init --code DEM --name Demo --migrate-docs none
  aks remember "Demo decision: keep preview exports as CSV" --scope project --key demo.export-format
  aks recall "preview exports CSV" --scope project --brief
  printf 'Demo files: %s\n' "$demo"
)
```

The recall command should return the CSV decision from SQLite. The fact is written and read by separate CLI invocations, so it survives a session boundary. The demo leaves the directory printed on the last line for inspection; it does not install a global `aks` command.

## Run admin UI

```bash
aks ui
# or install as a user service (Linux: systemd --user, Windows: Task Scheduler)
aks ui install
aks ui status
```

The UI binds to localhost by default (`http://127.0.0.1:8788`).

## Install for daily use

```bash
git clone --branch v1.2.0 https://github.com/tikhomirov/aks.git
cd aks
./install.sh --dry-run --no-import --no-timers --keep-claude-mem --no-skills
./install.sh           --no-import --no-timers --keep-claude-mem --no-skills
```

> [!IMPORTANT]
> On a fresh checkout, `install.sh --dry-run` can still install npm dependencies into the checkout. The AKS initialization dry-run itself does not apply the proposed changes. To separate dependency installation from previewing setup, use the `npm ci` and `aks init --dry-run` sequence above.

**What changes:** initialization creates local AKS files, can register MCP and update selected agent configs, and normally adds the CLI link. On Linux the default databases are `~/.local/share/aks/aks.db` and `history.db` in the same directory (or under `$XDG_DATA_HOME/aks`). An explicit `AKS_HOME` keeps them under `$AKS_HOME/data`. Keep the SQLite files on one machine; do not share them over a network filesystem.

The flags above skip existing Markdown and agent-history imports, timers, skill setup and changes to the existing claude-mem runtime. Remove only the flags for the features you want. To limit adapter changes to a particular agent, add e.g. `--agents opencode`. See the [installation and storage guide](docs/aks.md). For an existing project, run `aks project init --code ABC --dry-run` from its root and review the plan before applying it. [Migration and project workflow](docs/aks-workflow.md).

### Claude Code plugin

With `--agents claude`, `aks init` registers the local marketplace and installs/enables `aks@aks` automatically (via the `claude` plugin CLI when available, or atomically in `~/.claude/plugins/*.json` and `~/.claude/settings.json` otherwise). The plugin adds the AKS MCP server (`node ${CLAUDE_PLUGIN_ROOT}/scripts/aks-launcher.mjs mcp`), a skill and hooks: `SessionStart` injects the short AKS bootstrap, while `UserPromptSubmit`, `Stop` and `SessionEnd` import Claude Code transcripts into AKS history (idempotent, with secret redaction). Hook failures never break the session.

- `--dry-run` writes nothing and does not invoke the `claude` CLI.
- `--no-mcp` skips the plugin and falls back to the managed rules block in `~/.claude/CLAUDE.md`.
- `--keep-claude-mem` keeps claude-mem runtime enabled after import; without it, `claude-mem@*` entries are set to `false` in Claude settings after a successful import.
- `aks ingest --claude-code --file <transcript.jsonl>` imports a transcript manually; `aks hook claude session-start` prints the hook context.
- `aks uninstall` removes AKS plugin/marketplace/settings entries and hooks while keeping AKS data and other plugins; `aks doctor` checks `claude-plugin` and `claude-mcp` (no `~/.claude` is not an error).

### Codex and ChatGPT desktop

The same plugin folder includes a Codex manifest (`.codex-plugin/plugin.json`), shared icons (`assets/logo.png`, `assets/composer-icon.png`) and a Codex repository marketplace (`.agents/plugins/marketplace.json` in a local checkout). Add it with `codex plugin marketplace add /path/to/aks` or `codex plugin marketplace add tikhomirov/aks`, then install `aks@aks`. The plugin is also discoverable from a checkout opened in ChatGPT/Codex desktop; restart the app after updating. Codex rollout transcripts are parsed by `aks ingest --claude-code` as well.

For the OpenAI/ChatGPT public directory, `npm run plugin:package:openai` builds `dist/aks-openai-plugin-<version>.zip` (portable root `plugin.json`, `mcp.json`, skill, icons, bundled runtime, no lifecycle hooks). See [plugin README](plugin/claude-code/README.md) for details.

If AKS helps you, please ⭐ star [github.com/tikhomirov/aks](https://github.com/tikhomirov/aks).

## What AKS provides

| Area | How it helps |
| --- | --- |
| Memory and history | Recall scoped facts on demand; search imported history separately. Agents can share project memory without sharing the full prompt. |
| Tasks and handoff | Keep task IDs, acceptance criteria, test evidence, reports and scores. [Quality gates and Definition of Done](docs/dod.md). |
| Skills | Keep global skills separate from project-local `.agents/skills`. Project drafts stay inactive until promoted; external search results are suggestions, not automatic installs. |
| Human-readable knowledge | Version project rules and decisions in files such as `AGENTS.md` and `.ai/` (including `.ai/reports/`). Store working facts in AKS. |

Use the [CLI guide](docs/aks.md) for commands, [roles and workflows](docs/aks-workflow.md) for collaboration, and [releases](https://github.com/tikhomirov/aks/releases) to see what's published. `main` can contain changes not in the latest release.

## Is AKS the right fit?

| Your need | Recommendation |
| --- | --- |
| Several coding agents need the same local project decisions and task trail | Start with AKS. |
| You only need one chat's built-in memory | You probably do not need AKS. |
| You need managed multi-user storage, a remote vector index at scale, or a ready-made RAG service | Use a service built for that purpose. AKS is not a drop-in replacement. |

Local SQLite does not mean your agent stays offline. A configured remote model or integration may receive the context you send to it. Try AKS with non-sensitive data first and do not store credentials in memory.

## Repository access

Only the public surface is tracked in git and shipped in the npm package:

- Public: `README.md`, `LICENSE`, `AGENTS.md`, `bin/`, `src/`, `tests/check.mjs`, `install.sh`, `Makefile`, `docs/` (user docs and assets), `skills/catalog.json`, `skills/sources.json`, `skills/aks/` (system skills required for AKS to work), `.claude-plugin/`, `plugin/` (plugin manifests, hooks, assets, scripts and the vendored plugin runtime), `package.json`, `.github/workflows/ci.yml`.
- Local-only (gitignored, not part of the npm package): `.ai/`, `docs/architecture/`, `.agents/`.

## Development

```bash
npm ci
make check
make test
```

License: [MIT](LICENSE).
