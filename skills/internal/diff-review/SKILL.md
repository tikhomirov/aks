---
name: diff-review
category: workflow
description: "Use when reviewing any diff (own before commit, a delegate's, or a colleague's PR): standards axis, spec axis, verify findings before acting, posting structured review comments."
source: aks
version: 1.0.0
---

# Diff review (verifier / reviewer discipline)

A diff gets two independent passes: **standards** (is the code good?) and
**spec** (does it do what the task said?). A diff that passes only one of the
axes is not approved.

## Hard rules — every diff, whoever wrote it

- One responsibility per unit; a change stays inside its task's scope — no
  drive-by refactors mixed into a fix.
- Match the codebase's existing conventions (naming, error style, layering);
  read 2–3 neighbouring files before judging style.
- No invented APIs, no hardcoded secrets, no dead configuration. Every new
  dependency or public symbol must be justified by the task.
- Tests come with the change: a loosened or deleted assertion is a finding,
  not a cleanup. Expected values must not recompute the implementation's own
  answer (tautology test).
- Error paths are written, not skipped: empty input, null/zero/falsy, timeout,
  dependency failure → fail safe/denied, never crash.

## The spec pass

Read the task (`aks task show ABC-N --json`) and its DoR fields first, then
check the diff against `acceptance_criteria` and boundary cases listed there —
including cases the diff does NOT cover. Missing edge case from DoR = finding.

## Verify a flagged issue before acting on it

Never report or "fix" a finding you have not reproduced:

1. Locate the exact line and confirm the problem exists in the current tree
   (not stale context, not already fixed upstream).
2. For behavior claims, run something that demonstrates it (test, script, curl)
   or state plainly that it is static-analysis-only.
3. Severity comes from impact: blocker (breaks build/security/data), major
   (wrong behavior on a real path), minor (style/maintainability). Taste notes
   stay separate from real problems.

## Dead code: prove it first

Before deleting anything marked dead:

- `grep -rn "<symbol>"` across the repo including tests, configs, migrations,
  templates and dynamic references (string-based routes, DI keys, event names).
- Check exported/public surfaces other packages or agents may consume.
- Only after all references are accounted for, delete and run the suite; record
  the deletion in the task report.

## Reporting

Post findings ordered by severity, each with: location, why it matters,
concrete fix fitting the existing design. Ask which findings to fix when the
task owner decides; do not silently widen scope. Tie review outcomes back to
the task (`aks task verify --task ABC-N --fail --note "..."` for blocking
findings).
