---
name: skills-protocol
category: workflow
description: "Use when working with skills: sync from sources, project skills scope, draft, audit, curate and archive skills"
source: aks
version: 1.0.0
---

# Skills protocol

A skill is a procedure ("how to do"). AKS manages internal system skills and external skills from git repositories with pinned commits.

## Skill sources

Manifest: `skills/sources.json`. AKS system skills live in `skills/aks/`; your own and external ones connect as git sources:

```bash
aks skills sync              # install/update skills from sources
aks skills sync --update     # pull source changes first
aks skills sync --dry-run    # show plan without writing
aks skills sources           # list sources, versions and skills
```

Skills live in `~/.config/aks/skills/{system,active,drafts,archive}`: `system/` holds AKS system skills, `active/` holds skills installed on top (external and agent ones); they never mix. Source cache in `~/.cache/aks/sources`, lock file in `~/.local/share/aks/skills.lock.json`. Skills from sources (`origin: system|external`) are protected from agent overwrites: edits go into the source repository, then `aks skills sync`.

## List and search

```bash
aks skills list
aks skills search "deploy"
```

## Create a draft skill

```bash
aks skills learn --name deploy-check --description "Use when…" --file SKILL.md
```

Drafts are not visible to agents. They are activated manually after review.

## Project skills (separate scope)

Global skills are managed by a person and are never linked into a project as symlinks.
Project skills live in `<project>/.agents/skills/<name>/SKILL.md` and are managed by the
agent through a separate scope:

```bash
aks project skills list [--all]
aks project skills draft --name deploy-check --description "Use when…" --body "..."
aks project skills promote deploy-check
aks project skills archive deploy-check
aks project skills sync     # remove old global symlinks, register real project dirs
```

A project skill name must not conflict with a global active/draft skill. `aks project init`
recommends relevant skills; when choosing between equivalent ones, init returns a
recommendation and alternatives — the agent asks the person one question and drafts a
project-local skill.

## Promote and archive

```bash
aks skills promote deploy-check
aks skills archive old-skill
aks skills audit
aks skills curate
```

- Promote moves a draft to active after review.
- Archive deactivates a skill.
- Audit checks skill health.
- Curate touches only skills with `origin: agent` and `locked = 0`; it archives unused agent skills.

## Built-in skills

- `ai-docs-setup` — project memory and tasks: layout, `AGENTS.md`, `.ai/`, scoring, project code, reading/writing protocols.
- `memory-protocol` — agent memory: recall/remember rules, where to write facts, tasks, agent duties, markdown level.
- `task-protocol` — project tasks: start, track, close, score and report tasks.
- `grill-me` — minimal clarification before starting an AKS task.
- `skills-protocol` — this skill: work with skills themselves.
