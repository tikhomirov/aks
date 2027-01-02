# AKS P1: preserve ordinary UI behavior

Base: `3fcdbb032ee94a59e62a6837ebae4cbdaa72e2e9` (public master).
Reference only: archived UI candidate `1ab7a16e273202d521cfea703bfb3fb4f477588e`.
This checklist belongs to the isolated P1 candidate, not the historical branches.

- [x] Reconcile the approved ordinary UI scope with an independent controller.
- [x] Verify the existing archive, confirm its eight-path patch against the pinned source candidate, and apply it on the pinned base.
- [x] Record the isolated UI code/test commit separately from coordination documents.
- [ ] Independent tester: verify H4a loading and stale-result presentation, S5a missing metadata including zero counts, T4a read-only board, T4b context label on the same exact candidate. Select only the ordinary UI tests covered by the patch.
- [ ] Independent controller: inspect exact candidate SHA, diff boundary and test evidence before acceptance.
- [ ] H4b (session detail pagination and return context): OPEN; not present in this patch.
- [ ] Broader module, backend/runtime, integrations and release acceptance: OPEN; explicitly outside P1.

No publication, PR, merge, or execution of broad test suites is authorized by this checklist.
