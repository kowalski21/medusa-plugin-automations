# Run Workflow

- [x] Phase 1 — Validate registered workflows at save and execution, protect durable dispatch, record cancellation outcomes.
- [x] Phase 2 — Group workflows, select store records, map arrays and upstream values, restore in-editor drafts.
- [x] Phase 3 — Inspect output schemas, samples and runs, copy expressions, validate resolved inputs and confirm live trials.
- [x] Phase 4 — Add 16 catalog presets, favorites, recent workflows and plugin schema registration.
- [x] Phase 5 — Enforce workflow and trial permissions, require trusted approvals, configure per-item execution, retry delays and duplicate keys.
- [x] Verify backend and admin types, plugin build and the unit suite.
- [x] Test the editor in Chrome with simulated API responses.
- [x] Verify the demo database with a disposable workflow, duplicate delivery, cancellation after replay and validation of the five presets with default inputs.

## Deployment checks

- [ ] Configure store-specific permissions and required approvals before activating sensitive automations.
- [ ] Review fulfillment quantities against the remaining quantities on partially fulfilled orders.

## Reusable automations

- [x] Phase 1 — Define input and output schemas on the trigger and provide explicit Return Data for simple and durable runs.
- [x] Phase 2 — Add the five-tab Run Automation editor with visual field mapping and sample output.
- [x] Phase 3 — Preview connections, navigate to children, list callers and check static calls for cycles.
- [x] Phase 4 — Validate inputs without dispatch, test a real call with confirmation and link parent and child run history.
- [x] Phase 5 — Pin graph versions, list reusable automations and enforce the current child access policy.
- [x] Run the read-only dispatch briefing twice against the demo database and verify its child run, version, input and result.
- [x] Test version selection, mapping controls, output preview and validation in Chrome with simulated API responses.
- [x] Run the parent and child HTTP integration suite with isolated PostgreSQL and Redis.
- [x] Inspect child output in the parent log and per child run with expandable, copyable JSON.
