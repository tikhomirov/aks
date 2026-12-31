---
name: task-protocol
category: workflow
description: "Use when working with project tasks: start, track, close, score and report tasks with AKS (task system like Jira, but simple)"
source: aks
version: 1.0.0
---

# Task protocol

AKS tasks are simple project tasks with IDs `ABC-N`, statuses and optional scoring. A task is created when work begins; code tasks pass an executable DoR/TDD gate and may wait in `planned` until prerequisites are filled.

## Definition of Ready (DoR) before start

Before `aks task start` check:
- acceptance criteria are checkable (concrete inputs, outputs, edge cases);
- test plan is defined;
- dependencies are known;
- constraints are stated (what must not be changed).

For a code task AKS enforces DoR via `.ai/quality.yml` (`dor.required`). If fields are
missing, `aks task start "description" --tag code` returns a `planned` task ID and the
missing fields list. Fill them:

```bash
aks task set-dor --task ABC-1 --field acceptance_criteria --value "Given ... then ..."
```

If the task cannot pass DoR, keep it `blocked` with the reason instead of starting.

## Create a task

```bash
aks task start "short description"
aks task start "code change" --tag code     # requires DoR + failing test
```

- ID: `ABC-{num}`; the number is issued by AKS, only grows and is never reused.
- Description — one line up to 100 characters.
- The new task gets status `in_progress`; gated tasks stay `planned` until prerequisites pass.
- A complex task is split into vertical end-to-end slices; each slice delivers
  observable value, can be closed independently and has its own TDD subtask.

## TDD and roles

For tasks tagged `code` (TDD required):

1. `tdd-test-writer` writes a failing test; record it:
   `aks test record --task ABC-N --status failing --name <test>`
2. Start implementation: `aks task start ABC-N` (blocked without a failing test).
3. `tdd-implementer` writes minimal code, records passing tests/coverage and the report
   with RED/GREEN confirmation.
4. `verifier` (role `tdd-verifier`) independently reruns tests and approves:
   `aks task verify --task ABC-N`.

Order is strict: `tdd-test-writer` → `tdd-implementer` → `verifier`.
`tdd-implementer` cannot call `aks task done` without `verifier` approval — AKS blocks it.
After 3 failed `aks test repair` attempts the task becomes `blocked` and needs
`aks task unblock --task ABC-N`.
Task tags in `review.human_required` additionally need
`aks task verify --task ABC-N --role human`.

## Track a task

```bash
aks task list
aks task show ABC-1
aks task status ABC-1 blocked --note "waiting for access"
aks task unblock --task ABC-1
aks task reopen ABC-1
```

Statuses:

| Status | Meaning |
|---|---|
| `planned` | created, waiting for DoR/TDD prerequisites before starting |
| `in_progress` | created and being worked on |
| `blocked` | needs a person, access, DoR or an external condition |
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

1. `aks task report ABC-12` — create `.ai/reports/ABC-12.md`.
2. Fill in three sections: why; what we did and how; result, plus the three self-check
   answers and, for code tasks, explicit RED/GREEN confirmation.
3. Score per `.ai/quality.yml` (group sum 0–10, `pass` default 5).
4. `aks task done ABC-12 --score 7 --report`.

- `--score` without `--report` is an error; `--report` without `--score` is an error.
- Score below threshold → `not_done`; otherwise → `done`.
- Score without report and report without score are not accepted.
- Definition of Done gates from `.ai/quality.yml`: TDD criteria, passing tests,
  coverage not below `test.coverage`, filled report, verifier approval and human
  review for sensitive tags. Any unmet gate blocks `done` with the list of issues.
- `aks retro` shows metrics (TDD adherence, average score, rework, blocked reasons)
  and suggests process improvements for the next iteration.

### Report template (`.ai/reports/ABC-12.md`)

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
- The report (`.ai/reports/ABC-12.md`) is a human-readable file for the person.
- `.ai/TASKS.md` is a generated mirror for people; do not edit it manually.
