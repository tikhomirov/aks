![AKS banner — simple and reliable like the folding Kalashnikov automatic](docs/assets/aks-banner.svg)

# AKS — Agent Knowledge System

Local memory, dialog history, search and skill management for AI agents (OpenCode, Claude Code, Codex, Pi and others). Runs on SQLite, no mandatory network or external LLM.

> Simple and reliable like AKS — the folding Kalashnikov automatic.

## What it does

- **On-demand memory**: bootstrap ≤ 500 tokens, `aks recall` ≤ 600 tokens on 5 cards, history ≤ 800 tokens and only on request.
- **Accuracy control**: keys, versions, `superseded` instead of deletion, source/date/confidence, statuses `proposed/disputed/stale/archived`, task TTL, quotas and secret redaction.
- **Project isolation**: scopes `global`, `domain`, `project`, `task`, `agent`; project facts are not mixed.
- **Projects and tasks**: code `ABC`, tasks `ABC-N` with statuses, `.ai/TASKS.md` as AKS mirror, reports and scoring per `.ai/quality.yml`.
- **History**: separate `history.db` with FTS5; OpenCode and claude-mem import (claude-mem is disabled after import and remains an archive).
- **Skills**: internal system skills (`memory-protocol`, `ai-docs-setup`) and external sources from git repositories with pinned commit; drafts, audit, curator and active skill limit.
- **Background**: systemd user timers (cron fallback) for capture, reflect, maintain, curator, backup, doctor.
- **MCP (optional)**: `memory_recall`, `memory_get`, `history_search`, `memory_remember`.

## Installation

Node.js 22+ and Git are required.

```bash
git clone https://github.com/tikhomirov/aks.git
cd aks
./install.sh --dry-run     # show the plan, write nothing
./install.sh               # apply
```

If the repository doesn't exist yet, `install.sh` clones it into `~/.local/share/aks/repo`.

Useful flags:

```bash
./install.sh --no-skills                 # AKS only
./install.sh --update-skills             # update skill sources
./install.sh --skills-repo <url|path>    # another repository of your own skills
./install.sh --agents opencode           # OpenCode only
./install.sh --no-import                 # without old data import
./install.sh --no-timers                 # without background tasks
./install.sh --keep-claude-mem           # don't disable claude-mem runtime
./install.sh --offline                   # without network
```

Re-running is idempotent. `--dry-run` doesn't create directories, DB or lock files.

## Quick start

### New project

```bash
cd /path/to/new-project
aks project init --code NEW [--skills none|laraway,pest-testing] [--dry-run]
# review detected stack and skill choices
aks project skills link laraway          # if a choice needs your confirmation
aks task start "Implement the first feature"
aks task done NEW-1                      # simple task, no report
```

### Existing system

```bash
cd /path/to/existing-system
aks project init --code EXS --upgrade    # migrates .ai/Memory → .ai/HANDOFF, removes .project-id
# migrate old docs if you want:
# aks project init --code EXS --migrate-docs full|partial|none
aks task start "Adopt AKS on the legacy codebase"
```

Then, on every work session:

```bash
aks recall "<question>" --brief          # what did we decide?
aks task start "short description"       # begin work, ID is EXS-N
aks task done EXS-N                      # close simple task
aks task report EXS-2                    # Reports/EXS-2.md (complex task)
aks task done EXS-2 --score 7 --report   # close complex task with score
aks doctor                               # project health check
```

## Skills

### External skills (from sources)

Manifest: `skills/sources.json`. Internal skills live in `skills/internal/`; your own and external ones connect as git sources:

```bash
aks skills sync              # install/update skills from sources
aks skills sync --update     # pull source changes first
aks skills sync --dry-run    # show plan without writing
aks skills sources           # list sources, versions and skills
```

Skills live in `~/.config/aks/skills/{active,drafts,archive}`, source cache in `~/.cache/aks/sources`, lock file in `~/.local/share/aks/skills.lock.json`. Skills from sources (`origin: system|external`) are protected from agent overwrites: edits go into the source repository, then `aks skills sync`.

### Project skills

Only skills relevant to the project are linked into the project:

```bash
aks project skills link laraway pest-testing
```

One candidate is linked automatically during `aks project init`. When choosing between equivalent skills, init returns a recommendation and alternatives — the agent asks the person one question and then runs `aks project skills link <name>`.

Drafts are not visible to agents. They are activated manually after review. The curator touches only skills with `origin: agent` and `locked = 0`.

## Documentation

- [docs/aks.md](docs/aks.md) — full guide: commands, context levels, background, claude-mem, security.
- `aks --help` — brief CLI help.

## Advantages and comparison

| | AKS | Long-term chat memory | Vector memory / RAG | Full contract engines |
|---|---|---|---|---|
| Setup | Zero-config, local SQLite | Requires external service | Embeddings + DB | Heavy, complex |
| Network | Not required | Required | Often required | Optional |
| Project isolation | Built-in scopes | Weak | Manual | Built-in |
| Tasks + scoring | `ABC-N`, `quality.yml` | No | No | Yes, but heavy |
| Skills | Drafts → active, pinned commit | No | No | Yes |
| History | Separate FTS5 DB | Mixed with memory | Semantic only | Yes |
| Secrets | Redaction on input | No | No | Partial |

## File naming convention

Index files are UPPER CASE, everything else is lower case:

- `AGENTS.md` — agent rules (upper case)
- `.ai/INDEX.md` — `.ai/` map (upper case)
- `.ai/TASKS.md` — task mirror (upper case)
- `.ai/quality.yml` — scoring criteria (lower case)
- `.ai/glossary.md` — terms (lower case)
- `Knowledge/stack.md`, `HANDOFF/NOW.md`, `STATE.md` (lower case)
- `Reports/ABC-12.md` (lower case directory, task-ID file)

## Development

```bash
make check
make test
node --test tests/aks/aks.test.mjs
```

Requirements: Node.js 22+, `node:sqlite` (built in). Tests use temporary directories and don't touch home data.
