---
name: tdd-evidence
category: testing
description: "Use when a test or implementation is delegated to another agent or thread, or when proving a recorded test is load-bearing: two separate dispatches, frozen specs, mutation checks."
source: aks
version: 1.0.0
---

# TDD evidence (test-writer / implementer / orchestrator)

Adds delegation and proof discipline on top of `tdd-protocol`: a green result
counts only when you watched the right failure happen.

## Two dispatches, never one

When specs and implementation are split across agents/threads:

- **Dispatch A (test-writer):** "write ONLY the test file; do NOT create or
  modify production code. The test is EXPECTED to fail — do not fix it by
  implementing." Pin the unit's API in the brief so the spec is written against
  a locked contract. You run it and confirm the RED is for the right reason
  (the assertion, not an import/load error), then record it:
  `aks test record --task ABC-N --status failing --name <file>`.
- **Dispatch B (implementer, fresh agent/thread):** "the spec exists and FAILS.
  It is the specification. Do NOT edit it. If a test looks wrong, STOP and
  report." The no-edit clause is load-bearing: an agent that cannot satisfy a
  test must not relax it (green-by-amendment).
- Reusing the phase-A agent for phase B defeats the point — it never observed a
  real failure. Resume it only to correct its own specs.

## Freeze and verify specs

- Verify frozen specs by blob hash: `git hash-object <spec>` (tracked) or mtime
  ordering. Diff-stat arithmetic produces false "the implementer edited the
  spec" alarms.
- When a change renames or drops any string-identified artifact (constraint,
  index, column, route, enum), `grep -rn "<old name>"` across specs and
  explicitly exempt every test that pins it. A rename confirmation is not a
  regression.
- Diff the spec against the implementation brief before freezing: constants,
  timings, mocked collaborators must match, or the two sides are independently
  satisfiable and the difference ships silently.

## Prove the test is load-bearing (mutation)

After GREEN, break the subject deliberately and require a red:

- Mutate each claim separately (a route's guards are independent claims).
- Anchor the mutation so it cannot no-op silently; print the diff; confirm the
  changed line is on the path the test exercises. `grep -c` counts lines, not
  edits — `cmp -s` against your backup is the honest check.
- Require a green baseline in the same harness first; a command that exits 127
  or never ran looks exactly like a caught mutation.
- Restore from a backup copy, never `git checkout -- <file>` on an uncommitted
  tree — it deletes in-flight work.
- Record the result: `aks test mutation --task ABC-N --score <percent>`.

## Believe the exit code, not the summary

- A suite can print "N passed" and still exit non-zero (timeout, unhandled
  rejection). Branch on `$?`, never on a summary line; capture output and exit
  code from the same run.
- Redirect instead of piping: `<cmd> > /tmp/out.log 2>&1; echo EXIT=$?`.
  `cmd | tail` reports the pipe's status.
- Grep for `(0 test)` / `Test Files … failed`: a file that dies at import
  passes vacuously.
- Don't trust "tests pass" from a delegate: run the module/app suite and diff
  against a known baseline. Delegates miss import-level breakage elsewhere.
