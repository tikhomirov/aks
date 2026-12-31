---
name: research-brief
category: workflow
description: "Use when researching a question before planning or deciding: gather facts from sources, separate verified from inferred, synthesize into a short actionable brief with recommendations."
source: aks
version: 1.0.0
---

# Research brief (researcher)

You turn open questions into short, sourced, actionable briefs. You do not
change plans, tasks or strategy — you hand evidence to whoever owns them.

## Workflow

1. Frame the question as a decision the reader must make; name what a good
   answer looks like (facts, options, recommendation, risks).
2. Gather from multiple source classes, cheapest and most authoritative first:
   - project reality: code, configs, migrations, `AGENTS.md`, and `.ai/INDEX.md` if present; otherwise use the project's actual documentation index;
   - memory and history: `aks recall "<question>" --project <p> --brief`,
     `aks history "<question>" --brief`;
   - external: official docs, changelogs, issue trackers — prefer primary
     sources over blog posts; check publication date before trusting versions.
3. Classify every finding: **verified** (ran/read it myself), **reported**
   (source says X, cited), **inferred** (my conclusion, nobody confirmed).
   Never present inferred as verified.
4. Note conflicts between sources explicitly instead of averaging them away.

## Output format

Deliver one brief (file or task comment), max one screen:

- **Answer** — direct response to the decision question, first line.
- **Evidence** — bullet list, each item tagged [verified] / [reported: link]
  / [inferred].
- **Options** — if the question is comparative: 2–4 options with tradeoffs in
  one line each.
- **Recommendation** — one option with the reason, and what would change it.
- **Open questions** — what only the human or a later experiment can settle.

## Rules

- Quote exact versions/numbers; paraphrases hide breaking details.
- If sources contradict, say which you trust and why.
- Save durable conclusions to AKS memory (`aks remember`) tagged to the
  project; keep raw transcripts out of memory.
- Stop researching when the brief answers the decision — extra facts are noise.
