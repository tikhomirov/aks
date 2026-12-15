# {{name}}

## Purpose
<!-- 1–3 sentences: what this project is and its boundaries. -->

## Stack
{{stack}}

## Commands
- Install: …
- Run: …
- Checks: …

## Architecture
- …

## Rules
- Project code: `{{code}}`
- A task gets ID `{{code}}-N`; the number is issued by AKS and never reused.
- Start a new task with `aks task start "short description"`, close it with `aks task done <ID>`.
- Close a complex task with a report: `aks task report <ID>`, then `aks task done <ID> --score N --report`. Report file: `reports/<ID>.md`.
- Status changes only through AKS; `.ai/TASKS.md` is not edited manually.
- Do not silently rewrite rules.

## Memory and knowledge
- Project in AKS: `{{projectId}}`
- Project facts: `aks recall "<question>" --project {{code}} --brief`
- History: `aks history "<question>" --brief`
- Documentation: `.ai/INDEX.md`
- Priority: live instruction → this file → project knowledge → domain → global.

## Checks before finishing
- [ ] Tests / linter / static analysis
- [ ] Report for complex task and score per `.ai/quality.yml`
- [ ] Documentation and memory updated when the contract changes
