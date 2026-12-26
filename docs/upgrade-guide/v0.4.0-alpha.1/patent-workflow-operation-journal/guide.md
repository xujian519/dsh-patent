---
kind: upgrade-guide
description: "Journal workflow stage operations before execution and require explicit retry for unknown outcomes."
---

# Patent workflow external operations become journaled

English | [中文](guide.zh.md)

## Change

When `ctx.storageDomain` is mounted, `PatentWorkflow.runWorkflow()` records every non-approval-gate stage attempt in the `patent_workflow_operations` domain before the adapter runs. Completion records the output, top-level state changes, and revision signals so a resumed run can replay the stage without calling the adapter again. A started or failed attempt without a completion returns an incomplete result with `outcomeUnknown` and stops at that stage.

A journaled run without an explicit `runId` receives a fresh internal operation run identity, while a resumed run inherits its recovery identity. Replay and unknown-operation retry also require the planned action and stage input digest to match; changed inputs fail instead of reusing an old receipt. A receipt write failure restores the pre-stage state and returns `outcomeUnknown` without retrying the adapter. Parallel stages record only their own state changes from an isolated state copy.

The stable `baseOperationId` is passed as `idempotencyKey` to `StageProvider.callLLM`, `StageProvider.search`, and `PatentModelRequest`, and appears with the concrete `operationId` in the optional fifth argument to `StageExecutor`. The concrete attempt adds an `:aN` suffix for receipts; retries keep the base key. Adapters that support the key can deduplicate retries; adapters without support leave the effect unknown, so the caller must verify it before resuming.

The base bundle routes `patent_workflow_operations` and `patent_workflow_recovery` to SQLite. Direct library calls to `runWorkflow()` do not enable journaling unless the caller supplies `options.operationJournal`.

## Migration

1. Keep `ctx.storageDomain` mounted with a durable backend for the service. Deployments based on the shipped base bundle already route both workflow domains to SQLite.
2. Update automation that handles interrupted runs. A result carrying `outcomeUnknown` must be verified at the external system before calling `runWorkflow()` again with `resumeFrom` and `retryUnknownOperations: [result.outcomeUnknown.operationId]`.
3. Update custom providers and executors to consume `idempotencyKey` or the fifth executor argument where the downstream service supports idempotency. Do not treat the journey as exactly-once when the downstream service ignores the key.
4. Stop older DSH processes that may resume the same active workflow run before enabling the new journal. Older binaries do not read `patent_workflow_operations` and can replay an effect that the new journal would hold as unknown.
5. Automations that intentionally reuse operation receipts must pass the same explicit `runId` and resume from the recorded recovery point. Omitting `runId` now starts a new operation identity for each journaled run.
6. Verify with `pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-operation.spec.ts packages/patent/patent-workflow/tests/workflow.spec.ts packages/patent/patent-workflow/tests/workflow/executor.spec.ts packages/patent/patent-workflow/tests/workflow-recovery.spec.ts`, `pnpm run typecheck`, and `pnpm run doc-sync`.
