# AKS P1: current status

Prepared a new isolated candidate on master `3fcdbb032ee94a59e62a6837ebae4cbdaa72e2e9`. The original master and UI worktree remain unchanged. No remote is configured in this isolated clone.

## Prepared scope

The eight-path source/test change is commit `2700acda029474650583e2485a256acf56de641f`, tree `555510d97bc24b0e5dcf4fab3ed733eb51e7b418`. The production source changes are limited to HistoryView.vue, SkillsView.vue, TasksView.vue, and the read-only TaskBoard.vue. The four accompanying UI tests are unchanged from the verified patch. No src/plugin runtime, schema, packaging or built UI assets changed.

The independently reviewed plan covers H4a loading presentation, S5a absent metadata presentation, T4a read-only Tasks board, and T4b project context label. H4b is not part of this candidate. This is a narrow presentation slice, not a feature-complete History, Skills, or Tasks implementation.

## Verification so far

- Archive `AKS-partial-ui-20270102.zip`: SHA-256 `cbbf6a637c5e95dc516d48babb922afd7e224fb43c7da65afe426fe428030a8a`; CRC and both inner file digests verified.
- Approved eight-path patch SHA-256: `e7c53fe919996e67c4971033cd57bebf185a468d14cd16f80b501a5a8256baaa`. It matches the final eight-path diff from the exact base to the archived UI candidate, and the exact code/test commit in this clone.
- No tests, builds, migrations, backend or application code executed during preparation.
- Earlier narrow H4a/S5a/T4a evidence, 7/7 on a previous candidate, and earlier T4b evidence, 3/3 elsewhere, are historical and separate. Neither carries acceptance to this SHA.
- Historical M2d is a reference for architecture, not imported here. Unresolved provenance and remaining gates stay OPEN.

## Next ownership

Separate tester runs only the named ordinary UI scenarios on one pinned candidate SHA; independent controller reviews scope and evidence; Dot decides acceptance. This candidate is not an RC.
