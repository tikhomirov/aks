# Definition of Done (DoD) and quality gates

AKS turns `.ai/quality.yml` into executable gates. Existing `quality_level`,
`max`, `pass` and `groups` remain compatible; new sections are optional and
apply by default to tasks tagged `code`. In a project with configured
`tdd`/`dor`/`dod` sections, untagged tasks get `code` automatically; explicit
`--tag docs` or `--tag non-code` opts out.

## Configuration

```yaml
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

quality_gates:
  - failing_test_exists
  - tests_pass
  - coverage
  - report_filled
  - verifier
  - tdd_cycle

review:
  human_required:
    - security
    - payments
    - data_migrations
```

Aliases `definition_of_done.checks` (for `quality_gates`),
`review.human_required` (for `human_review_required_for`), `test.coverage` and
`test.mutation_score` are accepted too.

## Gates

A gated task can close as `done` only when all configured checks pass:

| Gate | How it is checked |
|---|---|
| `failing_test_exists` | A test with `failing` status or recorded red phase exists |
| `tests_pass` | Every recorded test currently has `passing` status |
| `coverage` | `aks test coverage` result is not below `test.coverage` / `dod.coverage_min` |
| `mutation_score` | If listed as a gate, recorded score is not below threshold; otherwise below-threshold score only reduces the task score |
| `report_filled` | `Reports/ABC-N.md` exists, has real content and (for TDD tasks) explicit RED and GREEN confirmation |
| `tdd_cycle` | RED was recorded before implementation, tests are green and the report confirms RED/GREEN |
| `verifier` | `aks task verify --task ABC-N` recorded a passing independent verifier approval |
| human review | Tasks tagged with a category from `review.human_required` need `aks task verify --task ABC-N --role human` |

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
aks test record --task ABC-1 --status passing --name feature.test
aks test coverage --task ABC-1 --percent 85
aks test mutation --task ABC-1 --score 70
# fill Reports/ABC-1.md including RED/GREEN and self-check answers
aks task verify --task ABC-1 --note "verified independently"
aks task done ABC-1 --score 8 --report
```

After three failed `aks test repair` attempts the task becomes `blocked`,
`Reports/ABC-N.md` gets the repair log, and a human must run
`aks task unblock --task ABC-N`.

## Retrospective and lessons

`aks retro` aggregates gated/ungated tasks, TDD adherence against
`tdd.min_adherence`, average score
and score by breakdown group, rework (reopened tasks), not_done tasks, typical
blocked reasons and 1–2 process improvements. `aks reflect --suggest-rules`
writes rules learned from not_done, blocked and low-score tasks to
`skills/lessons.md`.
