# Glossary

| Term | Meaning |
|---|---|
| AKS | Agent Knowledge System — local agent memory and skills |
| handoff | State of the current long task: `now.md`, `state.md` |
| Task | Work with ID `ABC-N`, a status, and — for complex tasks — a report |
| project sequence | Per-project task number allocator in `project_sequences` (`next_number`, `last_issued`); `aks project numbering` reads it, `set --start` moves it, and a missing/behind row falls back to `MAX(number)+1` |
| Report | File `reports/ABC-N.md` for people, not agent memory |
| quality.yml | Criteria for scoring complex task completion |
