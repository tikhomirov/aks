---
name: quality-gate
description: "Use when checking .ai/quality.yml gates before closing a task: TDD adherence, coverage, mutation score, report and human review requirements"
source: aks
version: 1.0.0
---

# Quality gate

AKS turns `.ai/quality.yml` into executable gates.

## Checks

1. Read `.ai/quality.yml`: `quality_level`, `max`, `pass`, `groups`, `tdd`,
   `test`, `dor`, `dod`, `quality_gates`, `review.human_required`.
2. Inspect the task: `aks task tdd-status --task ABC-N`.
3. Confirm every configured gate reports no issues:
   - `failing_test_exists` and `tests_pass` for TDD-required tasks;
   - `coverage` not below `test.coverage` / `dod.coverage_min`;
   - `mutation_score` when required;
   - `report_filled` with RED/GREEN confirmation and self-check answers;
   - `verifier` approval and human approval for sensitive tags.
4. Review the project with `aks retro`; if TDD adherence is below
   `tdd.min_adherence`, recommend process improvements for the next iteration.
5. Block closing (`aks task done`) while any gate fails; report the exact missing
   checks instead of weakening thresholds.
