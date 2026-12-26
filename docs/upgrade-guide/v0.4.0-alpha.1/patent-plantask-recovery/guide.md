---
kind: upgrade-guide
description: "Persist plantask approval state and require the owner Session for decisions."
---

# Patent plantask recovery becomes durable

English | [中文](guide.zh.md)

## Change

`PatentWorkflow.runPlantask()` now writes a non-ignorable `patent/plantask-recovery` Session event and requires `ctx.storageDomain` for its rebuildable per-matter index. Pending plans and planning rounds survive service and process restarts. `patent/plantask` remains as an observational compatibility event and is not read as recovery authority.

`approve(caseId)` and `reject(caseId, feedback?)` become asynchronous owner-checked methods with an explicit reviewed generation: `await approve(agent, caseId, { expectedGeneration, workspaceId? })` and `await reject(agent, caseId, { expectedGeneration, workspaceId?, feedback? })`. A different Session cannot decide the plan; stale generations, an ambiguous case recorded in multiple workspaces without `workspaceId`, and a missing or corrupt authority fail with `PlantaskRecoveryError`. An older reader that does not know the required recovery event refuses the Session instead of continuing from stale approval state.

`JsonFileCheckpointStore` now reads unversioned legacy graph checkpoints from its top-level directory and writes `schemaVersion: 2` records under `v2/` without moving or overwriting legacy files. Unknown checkpoint versions and unknown fields fail validation.

## Migration

1. Mount `@deepseek-ai/dsh-storage-domain` with a durable KV backend before calling `runPlantask`. Configure `PatentWorkflow` `recoveryDir` only when the per-matter `withFileLock` files must live outside the default `<DSH_HOME>/patent-workflow` directory.
2. Update programmatic callers from `workflow.approve(caseId)` / `workflow.reject(caseId, feedback)` to `await workflow.approve(agent, caseId, { expectedGeneration })` / `await workflow.reject(agent, caseId, { expectedGeneration, feedback })`, passing the Session owner and the generation returned with the pending plan. Add `workspaceId` when the owner Session has the same case id in multiple workspaces.
3. Stop older DSH writers that share the workspace before enabling the new recovery protocol. An old reader refuses a Session containing `patent/plantask-recovery`, but an old process does not consult the new workspace index.
4. Existing `patent/plantask` events remain readable for history but cannot restore a pending decision. Existing graph checkpoint files require no manual move; the first new save creates the `v2/` record.
5. Verify with `pnpm exec vitest run packages/patent/patent-workflow/tests/plantask-recovery.spec.ts packages/patent/patent-workflow/tests/workflow-operation.spec.ts packages/patent/patent-core/tests/graph packages/patent/patent-core-host/tests/checkpoint-store.spec.ts`, `pnpm run typecheck`, `pnpm run verify-persistence-changes`, and `pnpm run doc-sync`.
