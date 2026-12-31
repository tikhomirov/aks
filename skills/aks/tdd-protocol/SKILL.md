---
name: tdd-protocol
category: testing
description: "Use when starting, implementing or closing a code task: executable RED → GREEN → REFACTOR cycle, DoR gate, TDD hooks and Definition of Done"
source: aks
version: 1.0.0
---

# TDD protocol

TDD is an executable gate in AKS, not a recommendation. For a task tagged `code`
(`aks task start "description" --tag code`), AKS enforces this order.

## 1. Definition of Ready (DoR)

Before code work starts, fill every field required by `.ai/quality.yml` (by default
`acceptance_criteria`, `test_plan`, `dependencies`, `constraints`):

```bash
aks task start "short description" --tag code       # returns planned task ID and missing fields
aks task set-dor --task ABC-N --field acceptance_criteria --value "Given ... when ... then ..."
```

Acceptance criteria must be checkable: concrete inputs, outputs and edge cases.
If the task cannot pass DoR, record the reason and keep it `blocked`; do not start.

Split a complex task into vertical end-to-end slices. Each slice delivers observable
value, can be closed independently and has its own TDD subtask.

## 2. RED

1. Write a test from the specification before production code.
2. Run it and verify it fails for the expected reason.
3. Record the red phase before implementation:

```bash
aks test record --task ABC-N --status failing --name <test_name> --type unit
aks task start ABC-N                              # or re-run the same start command
```

`aks task start` is blocked with `TDD violation` until a failing test is recorded.
Use `--type unit|integration|e2e|contract` to mark the test level; level 2 requires
integration tests and level 3 requires contract tests.

## 3. GREEN

Write the minimal implementation that turns the test green. Do not add speculative
features. Record the result:

```bash
aks test record --task ABC-N --status passing --name <test_name> --type unit
aks test coverage --task ABC-N --percent 85
aks test mutation --task ABC-N --score 70         # required by default
aks check record --task ABC-N --name lint --status passed --command "npm run lint"
aks check record --task ABC-N --name typecheck --status passed --command "npm run typecheck"
aks check record --task ABC-N --name build --status passed --command "npm run build"
```

Record every check configured in `.ai/quality.yml` (`checks`). For tasks tagged
`security` or `payments`, also record the configured `security_checks` such as
`dependency_audit` and `secret_scan`.

## 4. REFACTOR

Improve structure without changing behavior. Tests stay green; re-record passing
tests if they change. If a test fails and needs repair, use `aks test repair`
with the error. After 3 failed repair attempts AKS blocks the task and writes
`.ai/reports/ABC-N.md`; a person must run `aks task unblock --task ABC-N`.

## 5. Roles and Done

Run roles in order: `tdd-test-writer` → `tdd-implementer` → `verifier`.
The implementer cannot call `aks task done` without independent verifier approval.

Before `aks task done`, the task report `.ai/reports/ABC-N.md` must contain the
self-check answers and explicit RED and GREEN confirmation. Then:

```bash
aks task verify --task ABC-N --note "independent checks passed"
aks task done ABC-N --score 7 --report
```

Use `aks retro` to review TDD adherence, scores, rework and blocked reasons.
Learn from failed tasks: `aks reflect --suggest-rules` writes rules to
`skills/lessons.md`; apply them in the next task.
