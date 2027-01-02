# Knowledge map

## Core human documentation

| Path | Purpose |
|---|---|
| `INDEX.md` | Map of project documentation |
| [Glossary](glossary.md) | Project terms and abbreviations |
| `knowledge/` | Project documentation maintained by its human owners |
| [Stack draft](knowledge/stack.md) | Detected stack and tooling; a draft to verify before treating as authoritative |

Project documentation is human-owned and distinct from AKS Memory in SQLite. This map describes the purpose of files, not their current presence or module enablement.

## Optional human workflow artifacts

| Path | Purpose |
|---|---|
| `TASKS.md` | Project task index; generated AKS mirror, do not edit manually |
| `handoff/` | Current long task only: `now.md` — now, `state.md` — snapshot |
| `reports/` | Reports for people on complex tasks: `ABC-12.md` |
| `quality.yml` | Optional Quality workflow criteria for scoring complex tasks |

Skills is a separate optional module. The presence of a file does not establish that an optional workflow is enabled.

Procedures are stored in skills, not in `knowledge/`.
Hypotheses are not kept in a separate folder: unconfirmed items go to AKS with status `proposed`.
