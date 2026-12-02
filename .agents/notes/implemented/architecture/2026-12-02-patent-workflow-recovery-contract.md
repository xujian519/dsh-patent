# Agent Note: Extend the workflow recovery contract with material digests and executor cancellation

Status: implemented

English | [中文](2026-12-02-patent-workflow-recovery-contract.zh.md)

## Problem

The interrupted-run recovery point recorded the pipeline state but not what the first run was given as material. Resuming spread the caller's new context over the restored state, so a material key in that context (`input`, `claims`) replaced the first run's material in the restored state, and when a completed stage id matched a material key it also replaced that stage's output. A resumed run could neither read the initial material fact from its recovery record nor tell its own material from the one the paused run used.

`StageExecutor` also had no cancellation channel. `runStageOnce` handed the signal to atom handlers but called the executor with three arguments, so an atom-less stage could only observe a cancellation after it returned, at the next stage boundary. The graph adapter had the node's signal available and likewise dropped it.

## Decision

**The recovery point carries an optional material digest set.** `WorkflowRunRecovery.materials` holds the `sha256` prefix-16 digest of the first run's non-empty `input` and `claims`, the same digest helper `RevisionRecord` uses. The first run derives it from its context; a resumed run keeps the recorded set, so the new run's context never rewrites it, and an older record without the field derives it once from its recovery state. Absent when the first run had no material.

Only digests are recorded. The full material already lives in the recovery state and in the paused run's own record, which continuation leaves untouched under a new run id; storing it again in every pause would duplicate the largest value in the record and buy nothing the existing state does not already hold.

**Resuming protects completed stage outputs.** The caller's context overrides restored keys except the ids of stages already in the result prefix. A stage id that collides with a material key (`input`) keeps its output, so `consumes` and rewind digests read the upstream fact rather than this run's material text. Material keys without a stage of that name still take the new value: that is how this run's material reaches the execution.

**`StageExecutor` takes the run's signal as a fourth argument.** `runStageOnce` passes `options.signal`, the graph adapter passes the node's engine-derived signal, and the chain-stage executor forwards it to the provider call. The executor's own failure is treated as cancellation whenever the signal is aborted: an `AbortError` or any other rejection after cancellation becomes `StageCancelledError` instead of being retried, and each attempt checks the signal first. A handler- or executor-initiated cancellation therefore never consumes the retry budget or writes a degraded output.

The persistence change is same-version: the field is optional, old records stay valid, and readers treat its absence as unrecorded. `docs/persistence-changes/2026-12-02-patent-recovery-materials.md` acknowledges it.

## Alternatives considered

**Store the material text in the recovery point.** Rejected: the recovery state already contains it, and each pause would grow by the material size. A digest answers the question the recovery protocol needs — did the material change between runs — without a second copy.

**Keep the restored material on resume and expose the new material under another key.** Rejected: the caller's context is the execution context of this run, and the executor reads `ctx.input` and `state.input` as the material; moving it would change every consumer's reading. Keeping the first-run digest in the recovery record separates the two facts without changing how a stage reads material.

**Protect every restored key instead of completed stage outputs.** Rejected: then a resumed run could never replace a material it was explicitly given, and the caller would have to delete the first run's context to pass a new one.

**Add a separate cancellation-aware executor type or wrapper.** Rejected: one optional parameter keeps every existing three-argument executor assignable, and the two call sites (manifest and graph) are the whole surface.

## Consequences

`patent/workflow-run` session events can now carry `recovery.materials`; older records replay without it. A resumed run reports the first run's digests even when its own context supplied different material.

Cancellation reaching an executor now rejects the run with `StageCancelledError` regardless of which error the executor threw, matching the handler path. Executors that ignore the signal keep the existing stage-boundary behavior.

## Testing

- `pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-recovery.spec.ts` — material digest on pause, resume without overwriting a stage output named like a material key, initial digests kept across a resumed pause, legacy record read and digest derivation.
- `pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-degradation.spec.ts` — an executor receives the signal and a mid-stage abort rejects without retry or later stages; a cancellation inside a parallel group stops the run before the next stage.
- `pnpm exec vitest run packages/patent/patent-core/tests/graph/adapter.spec.ts` — the graph adapter hands the node signal to the executor.

## Related

- [F-PAT-118 evidence](../../../../docs/code-review/12-patent-r2/10-external-evidence.md) — the review findings this contract extension closes.
- [Persistence change record](../../../../docs/persistence-changes/2026-12-02-patent-recovery-materials.md) — the acknowledged type change.
