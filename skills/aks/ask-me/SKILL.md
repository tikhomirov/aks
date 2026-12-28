---
name: ask-me
category: product
description: "Use before starting an AKS task when the goal, scope, acceptance criteria or test plan are unclear; ask only the minimum questions needed."
source: aks
version: 1.0.0
---

# Ask me for AKS task

Use this before `aks task start` when the goal, scope, acceptance criteria or test plan
are not clear enough for a gated task. The purpose is a minimal clarification round,
not a full interrogation.

## Rules

- Do not ask the user everything you could find yourself. Inspect the repository, docs,
  tests, git history and AKS memory first (`aks recall`, `aks history`, `aks project info`).
- Ask only questions whose answers are decisions the user owns, not facts you can look up.
- Keep the number of questions proportional to the task:
    - simple task: 3–5 questions maximum;
    - medium task: 5–8 questions maximum;
    - complex or multi-branch task: split it into vertical slices and clarify only the
      branches needed for the first slice, or ask the user to pick a slice.
- Ask in one round (or one question at a time when the next question depends on the
  previous answer). Do not dump a questionnaire for a small task.
- Attach a recommended default answer to every question so the user can simply confirm
  or correct it.
- Stop as soon as the task can be stated in one sentence and the Definition of Ready
  can be filled:
    - `acceptance_criteria` — checkable inputs, outputs and edge cases;
    - `test_plan` — how RED and GREEN will be verified;
    - `dependencies` — external services, data, other tasks or people;
    - `constraints` — what must not change.
- Choose `kind` (`code`, `docs`, `non-code`) and the first `role`
  (`strategist`, `orchestrator`, `planner`, `architect`, `test-writer`,
  `implementer`, `verifier`, `researcher`, `human`) with the user.

## Stop condition

Do not create the AKS task (`aks task start`) until the goal is clear. When it is clear,
state the task in one sentence, show the proposed DoR fields, kind and role, and only then
start the task with the agreed values.
