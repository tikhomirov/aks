# AKS P1: preserve ordinary UI behavior

Base: `3fcdbb032ee94a59e62a6837ebae4cbdaa72e2e9` (public master).
Reference only: archived UI candidate `1ab7a16e273202d521cfea703bfb3fb4f477588e`.
This checklist belongs to the isolated P1 candidate, not the historical branches.

- [x] Reconcile the approved ordinary UI scope with an independent controller.
- [x] Verify the existing archive, confirm its eight-path patch against the pinned source candidate, and apply it on the pinned base.
- [x] Record the isolated UI code/test commit separately from coordination documents.
- [x] Independent tester: UI-only typecheck/build and the four ordinary synthetic UI files PASS on exact tested HEAD `3a59e906fd60ec419a7aeb64dbb720fd844fcbca`, tree `f2a5c4d8cb38d55fcacf1ae929a67faf260ebdf9`. H4a 2/2, S5a 3/3, T4a 2/2, T4b 2/2: 9 named leaf scenarios, 13 Node entries including four parents, zero failures.
- [x] Independent Astra 6.2 High controller and Dot accepted only this ordinary synthetic presentation scope using the exact candidate and final report. The later docs-only commit records evidence; it was not itself tested.
- [x] P1b H4b: controller approved narrow presentation plan on docs HEAD `45bc7b6133b08bb9731970c849c83f674bbb3f31`.
- [x] P1b implement only session loading guard, both detail pagination handlers preserving the originating list page, and one new synthetic test file. Code/test commit `6f5b2b0724031f7343a1c2af030e469cb377af1a`.
- [ ] P1b independent tester: run exact synthetic H4b test with a 42-row fixture, delayed next/previous page, list context restoration and absent list-page control. Validate exact candidate SHA and scope.
- [ ] P1b independent controller and Dot acceptance: OPEN; no H4b execution or result yet. Prior P1 acceptance remains pinned to `3a59e90`, not transferred to the new SHA.
- [ ] Broader module, backend/runtime, integrations and release acceptance: OPEN; explicitly outside P1.

No publication, PR, merge, or execution of broad test suites is authorized by this checklist.
