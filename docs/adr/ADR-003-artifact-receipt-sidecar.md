# ADR-003: Artifact receipt sidecar

English | [中文](ADR-003-artifact-receipt-sidecar.zh.md)

Status: Proposed. Date: 2026-12-12.

## Summary

`patent_workflow_run` records each injected named artifact in a sidecar under the run directory: `<runsDir>/receipts/<runId>.json`. The sidecar is not part of `WorkflowRunResult`, and the run JSON format does not change. The OAS benchmark runner reads the sidecar to prove that an artifact was actually resolved and injected, rather than only mentioned in a prompt.

## Context

`patent_workflow_run` resolves `artifacts: [{ name, ref }]` before execution and reports `artifactsResolved` in its tool result. That receipt exists only in the model-facing result and session log; the workflow store persists `WorkflowRunResult`, which has no equivalent field. The OAS runner reads run files from `<caseDir>/workflow-runs/` and cannot read the tool result, so it currently cannot distinguish "the run injected the artifact" from "the prompt named the artifact".

Adding `artifactsResolved` to `WorkflowRunResult` would change a persisted type and every reader of the run JSON. A sidecar keeps the run format stable, gives the benchmark a durable receipt, and remains additive for existing case directories. The OAS runner already owns the surrounding files: it copies a previous round's agent state, deletes stale run records before a round, and enumerates the case artifact index.

## Decision

- When a run supplies at least one named artifact, `writeRunArtifacts` writes `<runsDir>/receipts/<runId>.json` after the run record is persisted.
- `runId` is the run record's file-name stem, `<caseKey>__<manifestId>`, including any plan suffix the store used.
- The sidecar is written atomically with `writeFileAtomic` and mode `0o644`. Its version-1 document is:
  - `version: 1`;
  - `runId` and `manifestId`;
  - `resolved`: one entry per resolved artifact, with `name`, `ref` (`name@digest`), `digest`, and `stageId`;
  - `overridden`: one entry per artifact skipped because an explicit `claims` argument won, with `name` and `digest`.
- A run that supplies no artifacts writes no sidecar. For a record predating this ADR, a missing sidecar means "no injection".
- A reader that expected injection (the OAS runner when it requested a ref) treats a missing, malformed, or mismatched sidecar as a failure. It does not fall back to "no injection" or to another artifact version.
- An artifact fully overridden by an explicit `claims` argument writes no state key and does not block a resume. A reader derives actual injection from `resolved` entries that are not named in `overridden`.
- The OAS runner deletes the copied target run record, Mermaid file, and the `receipts/<runId>.json` sidecar before each new round, keeping the case `artifacts/` store and `_matter-log.md`. A round whose model never calls `patent_workflow_run` therefore has no run record or sidecar to read.
- `WorkflowRunResult`, the run JSON, `SessionEventMap`, and `SESSION_FORMAT_VERSION` do not change.
- The sidecar is owned by `patent-tools`; `patent-workflow` continues to own the run record and the `workflow-runs/` layout.
- This ADR is Proposed. The domain owner approves it to Accepted before the T1 change merges.

## Consequences

- The `workflow-runs/` directory can contain one additional file per artifact-injecting run.
- The writer and reader are separate operations; the run record can exist without a sidecar if the sidecar write fails. The OAS runner fails the round when it requested injection and the sidecar is absent, so the failure is visible rather than silent.
- Existing case directories remain readable: old runs have no sidecar, and readers treat that as no injection.
- Tests must cover sidecar presence, absence, malformed JSON, run-id mismatch, and the copied-file cleanup. The OAS run record gains `artifactsInjected` entries derived from the sidecar.
- The sidecar adds no model-visible text and no Session event.

## Out of scope

- Adding an artifact-receipt field to `WorkflowRunResult` or the run JSON.
- Changing the artifact store's index or ref grammar.
- Setting an injection-rate threshold or changing benchmark scoring.
- Recording prompt text as evidence of injection.

## Leftover risks

- The run record and sidecar are two writes, not one atomic transaction. A crash between them leaves a completed run with no receipt; the OAS runner reports that as a failed round rather than accepting the run.
- Every OAS round currently shares one run id within a case and manifest. The sidecar identifies the run, not the round; the OAS run record's `rounds` position and the exact ref digest carry round identity.
- A future manifest that derives `oa_previous_claims` from `claims_draft` instead of `claims` changes the expected digest. The collector must fail and be extended rather than guess a version.
- Readers outside the OAS runner must decide whether a missing sidecar means "no injection" or "receipt unavailable"; this record permits the former only for records predating the sidecar.
