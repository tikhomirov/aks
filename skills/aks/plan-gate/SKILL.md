---
name: plan-gate
category: workflow
description: "Use when planning non-trivial work: front-load every decision question before execution, keep a decision log, and never implement while the approval gate is open."
source: aks
version: 1.0.0
---

# Plan gate (planner / orchestrator)

Complements `grill-me` (minimal clarification before `aks task start`) with the
execution-side discipline: every decision is settled up front, in writing, and
no implementation happens while questions are open.

## Workflow

1. Collect context yourself first: project docs, `AGENTS.md`, `.ai/`,
   `aks recall "<question>" --brief`, `aks history`. Ask the human only about
   decisions you cannot derive from facts.
2. Write the plan down as a committed file (or `aks plan create` fields):
   phases, steps with sizes (S/M/L), explicit assumptions, risks, rollback.
3. **Front-load EVERY question** into one batched round before starting. A
   second round is allowed only for questions that depend on a first-round
   answer. Each question carries a recommended default so the human can answer
   in one pass ("use default" counts as an answer).
4. Keep a **decision log** inside the plan: decision, chosen option, reason,
   who decided (human vs derived-from-facts). Never decide silently.
5. Record an **Always / Never** list next to the log — invariants the
   implementation must not violate.
6. **The approval gate**: present the plan + open decisions to the human and
   wait. While the gate is open, do not create code tasks, do not write code,
   do not run migrations. Only research and reading are allowed.
7. After approval, execute autonomously; when reality contradicts the plan,
   update the decision log and notify — do not drift silently.

## Rules

- One task stays small enough for one verifiable cycle with a failing test
  first (see `tdd-protocol`).
- Decomposition into AKS tasks fills the DoR fields (`acceptance_criteria`,
  `test_plan`, `dependencies`, `constraints`) — the plan is their source.
- Contradictions between strategy and plan go to `strategist`, not around it.
