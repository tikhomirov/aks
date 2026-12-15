---
name: skills-protocol
description: "Use when working with skills: sync from sources, link to projects, draft, audit, curate and archive skills"
version: 1.0.0
---

# Skills protocol

A skill is a procedure ("how to do"). AKS manages internal system skills and external skills from git repositories with pinned commits.

## Skill sources

Manifest: `skills/sources.json`. Internal skills live in `skills/internal/`; your own and external ones connect as git sources:

```bash
aks skills sync              # install/update skills from sources
aks skills sync --update     # pull source changes first
aks skills sync --dry-run    # show plan without writing
aks skills sources           # list sources, versions and skills
```

Skills live in `~/.config/aks/skills/{active,drafts,archive}`, source cache in `~/.cache/aks/sources`, lock file in `~/.local/share/aks/skills.lock.json`. Skills from sources (`origin: system|external`) are protected from agent overwrites: edits go into the source repository, then `aks skills sync`.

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

## Link skills to a project

Only skills relevant to the project are linked into the project:

```bash
aks project skills link laraway pest-testing
```

One candidate is linked automatically during `aks project init`. When choosing between equivalent skills, init returns a recommendation and alternatives — the agent asks the person one question and then runs `aks project skills link <name>`.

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

## Project skills

A project links only the skills it needs — not all active skills.

## Built-in skills

- `ai-docs-setup` — project memory and tasks: layout, `AGENTS.md`, `.ai/`, scoring, project code, reading/writing protocols.
- `memory-protocol` — agent memory: recall/remember rules, where to write facts, tasks, agent duties, markdown level.
- `task-protocol` — project tasks: start, track, close, score and report tasks.
- `skills-protocol` — this skill: work with skills themselves.
