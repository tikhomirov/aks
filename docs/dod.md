# Definition of Done (DoD) and quality gates

AKS turns `.ai/quality.yml` into executable gates. Existing `quality_level`,
`max`, `pass` and `groups` remain compatible; new sections are optional and
apply by default to tasks tagged `code`. In a project with configured
`tdd`/`dor`/`dod` sections, untagged tasks get `code` automatically; explicit
`--tag docs` or `--tag non-code` opts out.

## Configuration

```yaml
quality_level: 1        # 1: base gates; 2: +integration tests, coverage 85, mutation 70; 3: +contract tests, coverage 90, mutation 80
repair_limit: 3

tdd:
  required: true
  applies_to: [code]
  failing_test_exists: true
  tests_pass: true
  mutation_score_min: 60
  min_adherence: 0.8
  penalties:
    failing_test_exists: 2
    tests_pass: 3
    mutation_score: 1

test:
  coverage: 80
  mutation_score: 60

dor:
  applies_to: [code]
  required: [acceptance_criteria, test_plan, dependencies, constraints]

dod:
  applies_to: [code]
  require_tests: true
  coverage_min: 80
  require_report: true
  require_verifier: true
  require_test_types: [unit]

checks:
  lint: "npm run lint"
  typecheck: "npm run typecheck"
  build: "npm run build"

quality_gates:
  - failing_test_exists
  - tests_pass
  - coverage
  - mutation_score
  - checks_passed
  - test_types
  - report_filled
  - verifier
  - tdd_cycle

human_review_required_for:
  - security
  - payments
  - data_migrations

security_checks_required_for:
  - security
  - payments

security_checks:
  - dependency_audit
  - secret_scan
```

Aliases `definition_of_done.checks` (for `quality_gates`),
`review.human_required` (for `human_review_required_for`), `test.coverage`,
`test.mutation_score` and `quality_checks` (for `checks`) are accepted too.
`quality_level` sets minimum thresholds and required test types: explicit values
in the file can raise requirements, never lower them below the level defaults.

## Gates

A gated task can close as `done` only when all configured checks pass:

| Gate | How it is checked |
|---|---|
| `failing_test_exists` | A test with `failing` status or recorded red phase exists |
| `tests_pass` | Every recorded test currently has `passing` status |
| `coverage` | `aks test coverage` result is not below `test.coverage` / `dod.coverage_min` |
| `mutation_score` | Recorded score is not below `tdd.mutation_score_min` (a hard gate in the default template) |
| `checks_passed` | Every required check from `checks` (`lint`, `typecheck`, `build`) is recorded as passed with `aks check record` |
| `test_types` | For every type in `dod.require_test_types` (`unit`, `integration`, `e2e`, `contract`) at least one passing test is recorded with `--type` |
| `report_filled` | `.ai/reports/ABC-N.md` (legacy `Reports/ABC-N.md` also accepted) exists, has real content and (for TDD tasks) explicit RED and GREEN confirmation |
| `tdd_cycle` | RED was recorded before implementation, tests are green and the report confirms RED/GREEN |
| `verifier` | `aks task verify --task ABC-N` recorded a passing independent verifier approval from a different agent/thread |
| human review | Tasks tagged with a category from `human_review_required_for` need `aks task verify --task ABC-N --role human` |
| security checks | Tasks tagged with a category from `security_checks_required_for` need every `security_checks` entry recorded as passed (e.g. `dependency_audit`, `secret_scan`) |

When any gate fails, `aks task done` returns an error listing every unmet check
and does not change the task status. For scored tasks, unmet TDD criteria also
reduce the score by configured penalties; the error shows the adjusted score.

## Workflow

```bash
aks task start "Add feature" --tag code             # returns blocked task ID + missing DoR/TDD
aks task set-dor --task ABC-1 --field acceptance_criteria --value "Given ... then ..."
# write a failing test and run it
aks test record --task ABC-1 --status failing --name feature.test
aks task start ABC-1                                # blocked -> in_progress
# implement minimal code
aks test record --task ABC-1 --status passing --name feature.test --type unit
aks test coverage --task ABC-1 --percent 85
aks test mutation --task ABC-1 --score 70
aks check record --task ABC-1 --name lint --status passed --command "npm run lint"
aks check record --task ABC-1 --name typecheck --status passed --command "npm run typecheck"
aks check record --task ABC-1 --name build --status passed --command "npm run build"
# fill .ai/reports/ABC-1.md including RED/GREEN and self-check answers
aks task verify --task ABC-1 --note "verified independently"
aks task done ABC-1 --score 8 --report
```

After `repair_limit` (default 3) failed `aks test repair` attempts the task
becomes `blocked`, `.ai/reports/ABC-N.md` gets the repair log, and a human must run
`aks task unblock --task ABC-N`.

## Retrospective and lessons

`aks retro` aggregates gated/ungated tasks, TDD adherence against
`tdd.min_adherence`, average score
and score by breakdown group, rework (reopened tasks), not_done tasks, typical
blocked reasons and 1–2 process improvements. `aks reflect --suggest-rules`
writes rules learned from not_done, blocked and low-score tasks to
`skills/lessons.md`.
