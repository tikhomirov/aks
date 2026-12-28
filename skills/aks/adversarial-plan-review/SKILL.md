---
name: adversarial-plan-review
category: workflow
description: "Use when the human asks for adversarial review of a drafted or approved plan: independent seats attack the plan, contested claims get fact-checked, one batched question gate remains."
source: aks
version: 1.0.0
---

# Adversarial plan review (orchestrator)

A plan review is not a second opinion pass — it is structured attack. Use only
when the human explicitly asks for adversarial/multi-seat work on a plan
(`aks plan show`, a task breakdown, or an approved execution plan). Not for
code diffs (use `diff-review`) and not for ideation.

## Guardrails before spending anything

- Each seat is an independent context (separate thread/agent via
  `aks_spawn_worker` or a fresh sub-agent brief); seats never see each other's
  answers until the fact-check round.
- Budget the rounds up front and tell the human the cost estimate before
  starting. One gate of questions at the end, not interruptions per seat.

## Seats (run in parallel, same brief)

Give every seat the identical problem statement plus the full plan text, and
one lens:

1. **Facts & assumptions** — list every factual claim and hidden assumption in
   the plan; mark each verified / unverified / wrong against project reality
   (`aks recall`, code, docs). Unverified load-bearing assumptions are findings.
2. **Failure modes** — how does this plan fail in production? Missing rollback,
   silent data loss, irreversible steps, dependency on something undefined.
3. **Scope & value** — does the plan actually deliver the stated goal? What
   can be cut without loss? What is missing entirely?
4. **Verifier's eye** — which DoR/test_plan items are unmeasurable or could be
   gamed; where would verification be impossible after the fact.

## Fact-check round

Collect contested claims across seats. For each, verify against primary source
(run it, read the file, query AKS). A claim survives only if evidence exists;
"the seat said so" is not evidence. Record verdicts in the plan's decision log.

## Question gate

Merge surviving disagreements into ONE batched round for the human: question,
each seat's position, recommended default. The human decides; decisions go
into the plan and `aks decision` record. Then execution proceeds under
`plan-gate` discipline.

## Done criteria

- Every seat produced findings; every contested claim has an evidence-backed
  verdict; the human got exactly one decision round; the updated plan states
  what changed and why. Never call it done with unresolved contested claims
  left implicit.
