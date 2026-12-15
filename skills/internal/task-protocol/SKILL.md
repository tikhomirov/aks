---
name: task-protocol
description: "Use when working with project tasks: start, track, close, score and report tasks with AKS (task system like Jira, but simple)"
version: 1.0.0
---

# Task protocol

AKS tasks are simple project tasks with IDs `ABC-N`, statuses and optional scoring. A task is created when work begins; there is no backlog and no planning before start.

## Create a task

```bash
aks task start "short description"
```

- ID: `ABC-{num}`; the number is issued by AKS, only grows and is never reused.
- Description — one line up to 100 characters.
- The new task gets status `in_progress`.

## Track a task

```bash
aks task list
aks task show ABC-1
aks task status ABC-1 blocked
aks task reopen ABC-1
```

Statuses:

| Status | Meaning |
|---|---|
| `in_progress` | created and being worked on |
| `blocked` | needs a person, access or an external condition |
| `done` | goal achieved |
| `not_done` | goal not achieved, or score below threshold |
| `cancelled` | task no longer needed |

- `done`, `not_done`, `cancelled` are final; return to work only via `aks task reopen <ID>`.
- `.ai/TASKS.md` is a generated mirror of AKS for people; do not edit it manually.

## Close a simple task

```bash
aks task done ABC-1
```

A simple task is closed without a report and without a score.

## Close a complex task

A task is complex if at least one holds:

- `.ai/handoff/` or a separate git-worktree is used;
- architecture, contract, integration or data schema changes;
- changes risky for production;
- the person explicitly asked for a report.

For a complex task:

1. `aks task report ABC-12` — create `reports/ABC-12.md`.
2. Fill in three sections: why; what we did and how; result.
3. Score per `.ai/quality.yml` (group sum 0–10, `pass` default 5).
4. `aks task done ABC-12 --score 7 --report`.

- `--score` without `--report` is an error; `--report` without `--score` is an error.
- Score below threshold → `not_done`; otherwise → `done`.
- Score without report and report without score are not accepted.

### Report template (`reports/abc-12.md`)

```markdown
# ABC-12. Short title

## 1. Why
What task we solved and what result was considered success.

## 2. What we did and how
What changed, where the edits are, how we verified.

## 3. Result
What turned out, what remains, where to see the result.
Score: 7/10. Goal achieved.
```

## Task evaluation

AKS does not only store what the agent did — it also scores it. The score lets a person judge whether the agent actually solved the task, not just looked busy.

- `score < pass` (default 5) → `not_done`;
- `score >= pass` → `done`;
- score and report are required together for a complex task.

## Agent duties

- Close every task you start; do not leave `in_progress` tasks behind.
- Record task state in AKS via `aks task ...`, not in chat history.
- For a long task keep `.ai/handoff/now.md` and `.ai/handoff/state.md` up to date.
- Write only verified facts to AKS memory while working on a task.

## Working memory vs task files

- Task lifecycle (ID, status, score) lives in AKS SQLite memory.
- The report (`reports/abc-12.md`) is a human-readable file for the person.
- `.ai/TASKS.md` is a generated mirror for people; do not edit it manually.
