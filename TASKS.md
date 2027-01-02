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
- [x] P1b independent tester: H4b 3/3 named ordinary synthetic UI leaf scenarios; H4a 2/2, S5a 3/3, T4a 2/2, T4b 2/2 rerun on the same fresh exact UI mirror. UI-only typecheck/build rc0, 12/12 named leaves, 17/17 Node entries including five parents, no failures, pinned sandboxed Chromium 161.0.8219.4. Tested HEAD `eba1ab027ba75a18f5eeb224a5ec32f8d530e4f2`, tree `aef4c1c2469ea98491d1457a705dac314079bc94`.
- [x] P1b independent Astra 6.2 High controller and Dot accepted only the five ordinary synthetic presentation slices on this tested SHA; prior results are historical, not carried over or added to new results. Subsequent docs-only commit records results, not a separately tested SHA.
- [ ] Actual backend and History capture, Memory, Skills lifecycle/router, task nesting, integration, packaging and RC/production acceptance remain OPEN.
- [ ] Broader module, backend/runtime, integrations and release acceptance: OPEN; explicitly outside P1.

No publication, PR, merge, or execution of broad test suites is authorized by this checklist.


## M2a — ordinary explicit import type mapping

- [x] Independently approved a pure helper plan on docs HEAD `25ebc7f75f356ddbf66f801a307045aca31de033`.
- [x] Implement the pure imported-type mapper, wire the existing explicit Markdown import call to it using canonical TYPES, add one direct pure unit file. Preserve lowercase-without-trim behavior, legacy aliases and unknown-input fallback.
- [x] Independent tester: only the named pure helper file ran in a byte-identical isolated two-file mirror; four named scenarios 4/4 rc0. Static importer wiring independently checked, not executed. Exact tested HEAD `5743bf325676e92f608f52ef4833b37e2accf8e3`, tree `095993a7fe532e66055abcc471147629eba6480c`.
- [x] Independent Astra 6.2 High controller and Dot accepted only pure M2a mapping and static wiring; previous P1b UI acceptance remains separate on its tested SHA, not combined. Subsequent docs-only commit records results; it is not the tested SHA.
- [ ] Actual explicit importer runtime, automatic memory, History, DB, lifecycle, search/recall, integration, packaging and RC/production acceptance remain OPEN.


## M2c — ordinary Memory type UI presentation

- [x] Independently approved the narrow UI presentation plan on docs HEAD `299d4fae48b4283e2e3c39e6b5742c37c84883a4`.
- [x] Group the nine existing native type options on the list filter and memory creation wizard, retain list all option and default fact, add dynamic visible accessible descriptive help. Keep existing labels and type/function semantics.
- [x] Independent tester: M2c 4/4 plus exact five prior ordinary UI files rerun on fresh exact candidate UI mirror; 16/16 named ordinary UI leaves, 22/22 Node entries including six parents, typecheck/build rc0, pinned sandboxed Chromium 161.0.8219.4. Separate pure M2a mirror: 4/4 rc0. Do not combine scores. Tested HEAD `3b614e2e427d05cc49a963222b3cf9bf27846957`, tree `6dde17cf99ef2ff0ef001dde50bb37bcb4526f60`.
- [x] Independent Astra 6.2 High controller and Dot accepted only narrow ordinary synthetic UI and separate pure M2a on tested SHA. M2c strict same-origin canned GETs, creation form never submitted. Subsequent docs-only commit records results, not a separately tested SHA.
- [ ] Actual runtime, Memory/History/backend, CLI/MCP/access, lifecycle, task nesting, integration, packaging and RC/production acceptance remain OPEN.


## M3a — ordinary Memory global-scope empty hint

- [x] Independently approved a narrow presentation-only plan on docs HEAD `0809f75c2ddb5040d31d9e55e08f13f6d1113a1b`.
- [x] Add an explicit user-operated hint only for a settled, error-free, selected-project/global-scope result with exactly zero total and zero items. Preserve other filters and existing page on explicit project removal.
- [x] Independent tester: M3a 3/3 named ordinary synthetic UI leaf scenarios; exact six prior ordinary UI files rerun on same fresh exact UI mirror. 19/19 named leaves, 26 Node entries including seven parents, typecheck/build rc0, pinned sandboxed Chromium 161.0.8219.4. Separate pure M2a 4/4 rc0. Tested HEAD `c7b418772c143f2643342684bbe4e9b2c28172d4`, tree `396002527946f11f541e02b41c0b64de37d42fc8`.
- [x] Independent Astra 6.2 High controller and Dot accepted only narrow ordinary synthetic UI and separate pure M2a on tested SHA; no actual Memory/query/access/backend/DB. Later docs-only commit records results, not a separately tested SHA.
- [ ] Actual runtime, automatic Memory, History/backend, access, CLI/MCP, lifecycle, task nesting, retention, integration, packaging and RC/production acceptance remain OPEN.


## M4e — ordinary Memory expiry display

- [x] Independently approved a narrow presentation-only plan, based on the same isolated ordinary candidate after M3a's acceptance docs HEAD `731d9682e740065ba74d62f9e39ccd57002839b7`.
- [x] Add optional expires_at field to the existing Memory UI type and one always-visible Memory detail row. Distinguish unset values from invalid data and format valid numeric milliseconds, including zero, without status or retention logic.
- [x] Independent tester: M4e 4/4 named ordinary synthetic UI leaf scenarios; exact seven prior UI files rerun on same fresh exact UI mirror. 23/23 named leaves, 31 Node entries including eight parents, typecheck/build rc0, pinned sandboxed Chromium 161.0.8219.4. Separate pure M2a 4/4 rc0. Tested HEAD `ef0d3893ba1116ac58803c760fa75be4e93cd91a`, tree `20c53dbcb3d9b2df3fcd77c9078a95c093804e92`.
- [x] Independent Astra 6.2 High controller and Dot accepted only narrow ordinary synthetic UI and separate pure M2a on tested SHA; 18 strict canned GETs, no actual retention/lifecycle/access/DB. Later docs-only commit records results, not a separately tested SHA.
- [ ] Actual runtime, automatic Memory, History/backend, access, CLI/MCP, lifecycle, task nesting, retention, integration, packaging and RC/production acceptance remain OPEN.


## Ordinary Memory loading and pagination polish

- [x] Independent Astra 6.2 High controller approved the revised two-line presentation plan on the same isolated candidate after M4e acceptance docs `0bd81c23f5b43fd05ecb4199c0631c0f86ea3581`.
- [x] Display the existing loading State whenever loading, suppress the Pager only when total is zero, preserve filter controls/query and M3a's exact hint guard/action. Update exactly two old pending-empty expectations and add one named synthetic test file.
- [x] Independent tester: polish 4/4 named ordinary synthetic UI leaf scenarios; eight prior UI files rerun on same fresh exact UI mirror (M3a two corrected expectations). 27/27 named leaves, 36 entries including nine parents, typecheck/build rc0, pinned sandboxed Chromium 161.0.8219.4. Separate pure M2a 4/4 rc0. Tested HEAD `317e1f66b11b2c2ae61e92f8b60c600c9e8cf412`, tree `37557df74c485d2985c4d1f9131fd7e15767ddfd`.
- [x] Independent Astra 6.2 High controller and Dot accepted only narrow ordinary synthetic UI and separate pure M2a on tested SHA; seven held canned GETs including expected503 and 14 observations, no actual Memory query/access/DB. Later docs-only commit records results, not a separately tested SHA.
- [ ] Actual runtime, automatic Memory, History/backend, access, CLI/MCP, lifecycle, task nesting, retention, integration, packaging and RC/production acceptance remain OPEN.


## M4a/b — ordinary explicit Memory status rules

- [x] Independently approved the narrow pure status helper/static wiring plan on same isolated candidate after ordinary Memory UI polish acceptance docs `c9cc4350b96dfa7a0435777bcb91b9c7c4233c45`.
- [x] Implement strict proposed-only resolution assertion and archived-only predicate, wire exact guard calls preserving existing missing-row, revision and transaction ordering. Add one direct pure unit file importing only helper and Node assert/test.
- [x] Independent tester: direct pure status helper 4/4 rc0 in exact two-file mirror, separate pure M2a 4/4, fresh exact nine ordinary synthetic UI files 27/27 named leaves and 36 Node entries including nine parents; UI typecheck/build rc0. Tested HEAD `b2a0a19b56480b97a07b90cf3b104f82c8cebf21`, tree `f641d6d3df45648e26b7ab87f163c6f03192f07f`. Separate categories, no combined product score.
- [x] Independent Astra 6.2 High controller and Dot accepted only narrow pure status return/throw semantics and static guard order/wiring; actual resolve/forget/index/DB runtime, mutation, revision and idempotence were not verified. Later docs-only commit records results, not a separately tested SHA.
- [ ] Actual runtime, automatic Memory, History/backend, access, CLI/MCP, lifecycle, conflict chains, task nesting, retention, integration, packaging and RC/production acceptance remain OPEN.


## K — human project documentation map (static-only slice)

- [x] Independent Astra 6.2 High controller approved the revised human documentation-only plan after M4a/b acceptance docs `32761bb4d53e7130065be7441017cc6efcc06908`.
- [x] Clarify human documentation and optional artifact groups in project INDEX and glossary; fix reciprocal relative links and project-relative stack draft in guide; preserve existing agent-facing procedural lines and guide scaffold list byte-for-byte; no inference of module enablement from file presence.
- [x] Independent static tester, Astra 6.2 High controller and Dot accepted only exact three human documentation paths and byte preservation on HEAD `02406673e8841b01dec468cc21298b0b5972eea9`, tree `0cd379aa7491e2fffa438caec6c97c93bc2621f0`. Reciprocal relative links logically match, human ownership and optional artifact map clear, file presence does not establish enablement; no execution or actual generated files verified. Subsequent docs-only commit records results, not a separately tested SHA.
- [ ] Actual Knowledge K1–K4 scaffold/delivery, core/optional skills, Router, reinit/upgrade, Memory/History, Skills, Tasks/Agents, Foundation/security, integration, packaging and RC/production acceptance remain OPEN.
