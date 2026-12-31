---
name: quality-gate
category: workflow
description: "Use when checking .ai/quality.yml gates before closing a task: TDD adherence, coverage, mutation score, report and human review requirements"
source: aks
version: 1.0.0
---

# Quality gate

AKS uses the project's quality configuration for executable gates. If `.ai/quality.yml` is absent, inspect `aks project quality` and applicable AKS defaults (including `.ai/quality.md` if present); do not assume the YAML file or configured gates exist. Report missing configuration and checks without weakening gates.

## Checks

1. Read the available project quality configuration, if present (normally `.ai/quality.yml`): `quality_level`, `max`, `pass`, `repair_limit`,
   `groups`, `tdd`, `test`, `dor`, `dod`, `checks`, `quality_gates`,
   `human_review_required_for`, `security_checks_required_for`,
   `security_checks`.
2. Inspect the task: `aks task tdd-status --task ABC-N` (or
   `aks task show ABC-N --json`).
3. Confirm every configured gate reports no issues:
   - `failing_test_exists` and `tests_pass` for TDD-required tasks;
   - test types required by `dod.require_test_types` (`unit`, `integration`,
     `e2e`, `contract`) are present and passing;
   - `coverage` not below `test.coverage` / `dod.coverage_min`;
   - `mutation_score` meets `tdd.mutation_score_min` (a hard gate by default);
   - static analysis checks from `checks` (`lint`, `typecheck`, `build`) are
     recorded as passed with `aks check record`;
   - `report_filled` with RED/GREEN confirmation and self-check answers;
   - `verifier` approval, human approval for sensitive tags, and passed
     `security_checks` for tags listed in `security_checks_required_for`.
4. Review the project with `aks retro`; if TDD adherence is below
   `tdd.min_adherence`, recommend process improvements for the next iteration.
5. Block closing (`aks task done`) while any gate fails; report the exact missing
   checks instead of weakening thresholds.
