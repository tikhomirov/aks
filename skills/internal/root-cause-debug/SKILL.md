---
name: root-cause-debug
category: workflow
description: "Use when a test fails, a build breaks, behavior doesn't match expectations, or any unexpected error appears: reproduce red first, rank falsifiable hypotheses, end with a regression test."
source: aks
version: 1.0.0
---

# Root-cause debug (debugger)

Debugging is a loop with a rule: **no theory before the failure is reproduced.**
A bug fix starts as a failing regression test recorded in AKS
(`aks test record --task ABC-N --status failing`).

## Stop-the-line rule

When something breaks unexpectedly: stop adding features, preserve the scene
(logs, stack trace, command, exit code), and reproduce the failure once with
your own eyes before touching anything.

## Check the instrument before believing the reading

- Confirm the harness works: run one known-good test and see it pass.
- Check system load, environment, cwd, env vars, process bindings — phantom
  failures under load or with a stale port look exactly like real ones.
- `cmd | tail` reports the pipe's status, not the tool's. Redirect:
  `<cmd> > /tmp/out.log 2>&1; echo EXIT=$?`.

## Scope the symptom

Write down precisely: expected vs actual, where, since when, what changed last
(git log, recent deploys, config). "It's broken" is not a symptom;
"POST /orders returns 500 for empty cart since commit X" is.

## Hypothesis discipline

Rank falsifiable hypotheses by prior probability, cheapest test first:

1. Each hypothesis states what observation would kill it.
2. Test ONE hypothesis per experiment; change nothing else meanwhile.
3. After each experiment record: confirmed / rejected / inconclusive, and the
   evidence (log line, diff, query result).
4. Never apply two fixes at once — you won't know which one worked, and the
   other ships blind.

## Instrumentation guidelines

- Prefer observations that already exist (logs, DB state, response bodies)
  over adding print statements.
- When you do add instrumentation, mark it and remove it before finishing;
  leftover debug code is a diff-review finding.

## Verification and done

- The fix makes the recorded failing test pass AND the surrounding suite green.
- Watch the regression test fail on the buggy code (restore the bug temporarily,
  run only the new test, confirm the exact symptom, restore the fix).
- Record GREEN: `aks test record --task ABC-N --status passing`, fill the task
  report with RED/GREEN evidence, then hand to `verifier`.
- If the root cause was environmental (not code), say so explicitly in the
  report — an unexplained recurrence is worse than a documented external cause.
