![AKS — Agent Knowledge System for AI agents, including memory, task management, conversation history, skills and AI documentation](docs/assets/aks-banner.png)

# AKS — Agent Knowledge System

AKS (Agent Knowledge System) is a local layer over SQLite that gives AI agents short rules, on-demand memory, dialog-history search and skill management. It runs locally, needs no network or external LLM for basic operation, and works with OpenCode, Claude Code, Codex, Pi and other agents.

## Why AKS exists

Agents working on long projects face the same problems every time:

- **Context is lost between sessions.** Decisions, preferences and project facts disappear when the conversation ends.
- **Memory is mixed with history.** Everything is loaded into every prompt, making it slow and noisy.
- **Facts from different projects get mixed.** There is no isolation, so one project's rules leak into another.
- **There is no task score.** You cannot tell whether the agent actually solved the task or just looked busy.
- **People and agents use the same files.** It is hard to see what the human decided and what the agent did.

AKS solves this by separating **working memory** (for the agent, on demand) from **documentation** (for people and agents, in files), keeping per-project isolation, and scoring every complex task the agent completes.

## What AKS does

### Memory system — memory
On-demand, scoped memory in a local SQLite database. A short bootstrap (≤ 500 tokens) is always loaded; the rest is recalled only when requested (`aks recall`, `aks history`). Scopes: `global`, `domain`, `project`, `task`, `agent`. One fact — one key, with source, date and confidence. Secrets are redacted on write.

### Task system — tasks (like Jira, but simple)
Tasks get IDs `ABC-N` with an immutable three-letter project code, just like simple Jira keys; numbers only grow and are never reused. Statuses: `planned`, `in_progress`, `blocked`, `done`, `not_done`, `cancelled`. `.ai/TASKS.md` is a generated mirror for people. A complex task requires a report (`Reports/ABC-N.md`) and a score per `.ai/quality.yml`; below the threshold the task is `not_done`. Criteria groups, their levels and the pass threshold are configurable per project in `.ai/quality.yml` (`quality_level`, `max`, `pass`, `groups`), and the report template uses the configured threshold. Code tasks are gated by `.ai/quality.yml`: untagged tasks in a project with configured `tdd`/`dor`/`dod` sections get the `code` tag by default (explicit `--tag docs` / `--tag non-code` opts out). Gates require DoR fields before start, a recorded failing test (RED) before implementation, bounded repair (`aks test repair`, 3 attempts then `blocked` and `aks task unblock`), test/coverage/mutation records, independent verifier approval, and a filled report with explicit RED/GREEN confirmation before `aks task done`. `aks retro` reports TDD adherence, scores, rework and blocked reasons; `aks reflect --suggest-rules` writes lessons to `skills/lessons.md`. See [docs/dod.md](docs/dod.md).

### Skill management — skills
Internal system skills and external skills from git repositories with pinned commits. Drafts → audit → active. Agents can list, search, read and draft skills through the CLI and MCP tools (`skills_list`, `skills_search`, `skills_get`, `skills_learn`); online skills.sh search returns suggestions only and never installs silently. The curator only touches unlocked agent skills. Global active skills are linked into agent directories and managed by a person; project skills are a separate scope stored as real files in `<project>/.agents/skills/<name>/SKILL.md` (never symlinks to global skills) with their own `draft → active → archived` lifecycle and name-conflict check against global skills.

### Knowledge base — knowledge
Documentation split by audience: files for people (`AGENTS.md`, `.ai/INDEX.md`, `knowledge/`, `reports/`) and working memory for agents (the AKS database). This lets people control what agents do and keeps agents from getting lost in human rules.

## How an agent works with AKS

```text
Person asks
    ↓
Agent reads AGENTS.md + .ai/TASKS.md + .ai/handoff/ (current long task)
    ↓
Agent recalls facts: aks recall "<question>" --brief
    ↓
Agent starts a task: aks task start "description"  →  ABC-N
    ↓
Agent works, writes verified facts to AKS memory
    ↓
Complex task: agent writes reports/ABC-N.md (why / what / result)
    ↓
Agent scores: aks task done ABC-N --score 7 --report
    ↓
Result: the person sees the report and the score; the project keeps isolated knowledge
```

The result is an agent that does not lose context, does not mix projects, can be evaluated by score, and whose work is visible to people in separate, human-readable files.

## Working across agents

AKS is shared between OpenCode, Claude Code, Codex, Pi and other agents on the same machine: they read and write the same SQLite memory, use the same active skills linked into their skill directories, and follow the same versioned `.ai/` docs (`AGENTS.md`, `TASKS.md`, `quality.yml`, `knowledge/`, `handoff/`, `Reports/`). A task, report or project fact created by one agent is visible to another; `aks history` covers imported OpenCode and claude-mem sessions, while project docs and memory carry the rest. The SQLite database is a local file with WAL locking; keep it on one machine (one memory host) — do not share one database file across independent servers over a network filesystem.

## Installation

Node.js 22.13+ and Git are required.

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
aks project skills draft --name deploy --description "Use when deploying" --body "..."  # project-local skill
aks project skills list
aks task start "Implement the first feature"
aks task done NEW-1                      # simple task, no report
```

### Existing system

```bash
cd /path/to/existing-system
aks project init --code EXS --upgrade    # migrates .ai/Memory → .ai/handoff, removes .project-id
# migrate old docs if you want:
# aks project init --code EXS --migrate-docs full|partial|none
aks task start "Adopt AKS on the legacy codebase"
```

Then, on every work session:

```bash
aks recall "<question>" --brief          # what did we decide?
aks task start "short description"       # begin work, ID is EXS-N
aks task done EXS-N                      # close simple task
aks task report EXS-2                    # reports/EXS-2.md (complex task)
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
aks skills router on|off     # toggle skill-router router: hide the full catalog or restore links
aks skills categories        # fixed skill categories with active counts
aks skills list --category seo  # list skills in one fixed category
aks skills category <name> <id> # assign a fixed category (new categories are human-only)
```

Skills live in `~/.config/aks/skills/{active,drafts,archive}`, source cache in `~/.cache/aks/sources`, lock file in `~/.local/share/aks/skills.lock.json`. Skills from sources (`origin: system|external`) are protected from agent overwrites: edits go into the source repository, then `aks skills sync`.

### Project skills

Project skills live separately from global skills in `<project>/.agents/skills/<name>/SKILL.md` and the `project_skills` table. Agents see both sets (global + project) but can modify only project skills; a name that conflicts with a global active/draft skill is rejected (`Skill name conflicts with global skill`).

```bash
aks project skills list [--all]
aks project skills draft --name deploy-check --description "Use when deploying" --body "..."
aks project skills promote deploy-check
aks project skills archive deploy-check
aks project skills sync              # remove old global symlinks, register real project dirs
```

`aks project init` detects stack and recommends relevant skills but no longer links global skills into `.agents/skills`. The agent asks the person one question when choosing between equivalents, then creates or syncs project-local skills.

Drafts are not visible to agents until promoted. Global skills (`~/.config/aks/skills/active`) are managed by a person; the curator touches only skills with `origin: agent` and `locked = 0`.

### Built-in skills

- `grill-me` — minimal clarification before starting an AKS task: 3–5 questions for simple tasks, recommended defaults, stop at DoR.
- `ai-docs-setup` — project memory and tasks: layout, `AGENTS.md`, `.ai/`, scoring, project code, reading/writing protocols.
- `memory-protocol` — agent memory: recall/remember rules, where to write facts, tasks, agent duties, markdown level.
- `task-protocol` — project tasks: DoR, vertical slices, TDD roles, start, track, close, score and report tasks.
- `tdd-protocol` — executable RED → GREEN → REFACTOR cycle with DoR/TDD/DoD hooks.
- `tdd-test-writer` / `tdd-implementer` / `verifier` / `quality-gate` — role-separated TDD workflow and quality gates.
- `skills-protocol` — work with skills themselves: sync from sources, project skill drafts, audit, curate, archive.

## Documentation

- [docs/aks.md](docs/aks.md) — full guide: commands, context levels, background, claude-mem, security.
- [docs/dod.md](docs/dod.md) — Definition of Ready/Done, TDD hooks, quality gates and retrospective.
- [docs/aks-workflow.md](docs/aks-workflow.md) — roles, DoR→RED→GREEN→Verify→Done→Retro, BB mechanics, project vs global skills, claude-mem migration.
- `aks --help` — brief CLI help.

## Advantages and comparison

| | AKS | Chat memory | Vector memory / RAG | Contract engines | Cloud memory |
|---|---|---|---|---|---|
| Setup | Zero-config, local SQLite | External service | Embeddings + DB | Heavy, complex | Third-party account |
| Network | Not required | Required | Often required | Optional | Required |
| Project isolation | Built-in scopes | Weak | Manual | Built-in | Per-account |
| Tasks + scoring | `ABC-N`, `quality.yml` | No | No | Yes, heavy | No |
| Skills | Drafts → active, pinned commit | No | No | Yes | No |
| History | Separate FTS5 DB | Mixed with memory | Semantic only | Yes | Vendor-locked |
| Secrets | Redaction on input | No | No | Partial | Vendor |
| Replaces | — | built-in chat memory | Pinecone / Weaviate | hlv contract engine | Mem0 / cloud memory |

AKS can replace cloud memory services (for example Mem0 or similar), simple vector RAG setups, and heavy contract engines — while keeping data local and under your control.

## Development

```bash
make check
make test
node --test tests/aks/aks.test.mjs
```

Requirements: Node.js 22.13+, `node:sqlite` (built in). Tests use temporary directories and don't touch home data.
