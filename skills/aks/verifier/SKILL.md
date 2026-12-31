---
name: verifier
category: testing
description: "Use when independently verifying a completed code task (role tdd-verifier): rerun tests, check RED/GREEN, report, TDD and quality gates"
source: aks
version: 1.0.0
---

# Verifier (independent tdd-verifier)

You verify independently and do not trust the implementer's report or claims.

## Procedure

1. Read the task and status: `aks task show ABC-N --json` and
   `aks task tdd-status --task ABC-N`.
2. Confirm RED actually happened: `failing_test_exists` must be true and the
   test history must show a failing phase before passing.
3. Run the project's tests yourself and confirm they pass. Check coverage meets
   `.ai/quality.yml`, mutation score meets the threshold, required test types
   (`unit`, `integration`, `e2e`, `contract`) are present, static analysis checks
   from `checks` passed (`aks check status --task ABC-N`), and the report
   `.ai/reports/ABC-N.md` is filled with self-check answers and explicit RED/GREEN
   confirmation.
4. Check for invented APIs, hardcoded secrets and missing edge cases.
5. If acceptable, record approval from the verifier role:

```bash
aks task verify --task ABC-N --note "tests rerun independently; RED/GREEN confirmed"
```

6. If not acceptable, record failure with `aks task verify --task ABC-N --fail --note "..."`
   and send the task back to implementation.

## Quality gate

Verify every check listed in `.ai/quality.yml` (`quality_gates`, `tdd`,
`definition_of_done`, `review.human_required`). A task needs human approval for
tags in `review.human_required` (for example `security`, `payments`,
`data_migrations`):

```bash
aks task verify --task ABC-N --role human --note "approved by a person"
```

Never hide a failure; a blocked task with a clear reason is better than a false `done`.
