---
kind: upgrade-guide
description: "Workflow runs with a case id now write named intermediate products under <caseDir>/artifacts/, expose a read-only onStageOutput callback, and accept name@digest artifacts through patent_workflow_run; resume backfills skipped stages."
---

# Case-level workflow artifacts

English | [中文](guide.zh.md)

## Change

A manifest run with a `caseId` now collects named intermediate products under `<caseDir>/artifacts/`, a sibling of `workflow-runs/`. Each product is stored as `<name>@<12-hex sha256>.md`, with `index.json` holding the metadata. The store is case-level so a later run can reference a previous product as `name@digest` without knowing the producing run id. The six input names are `claims_draft`, `spec_draft`, `claim_strategy`, `feature_table`, `search_summary`, and `response_plan`; the store also accepts `oa_previous_claims` and `oa_previous_claim_strategy` for the response chain's write-back. Empty values produce no file.

`WorkflowRunOptions.onStageOutput` is a read-only callback invoked after a stage output merges into shared state. A callback error is captured in `WorkflowRunResult.warnings` and does not change stage success or run completion. On a resume, stages skipped before the recovery point are backfilled from the recorded `stages[].output` and marked `recoveredFromRun`; structured keys that cannot be reconstructed from the main output remain partial.

`patent_workflow_run` accepts `artifacts: [{ name, ref }]`, where `ref` is `<name>@<12-hex digest>`. It requires `caseId`, rejects duplicate names and two names mapping to the same state key, and refuses to run together with `approveStageIds` because backfill and injection contend for the same state keys. A missing ref or a digest mismatch fails the call; there is no fallback to the newest version. Graph runs reject the field because they have no manifest stages.

`claims_draft` injects `claims`; `oa_previous_claims` injects `previous_claims` and, without an explicit `claims` argument, also `claims`. An explicit `claims` argument wins for `claims`, and a fully skipped `claims_draft` appears in `artifactsOverridden`. `spec_draft` injects `previous_specification`, `claim_strategy` and `oa_previous_claim_strategy` inject `previous_claim_strategy`, `feature_table` injects `previous_feature_table`, `search_summary` injects `previous_search_summary`, and `response_plan` injects `previous_response_plan`. The result's `artifactsResolved` reports each resolved name, digest, and producing stage.

## Migration

1. Existing cases create `artifacts/` on the next run with a `caseId`; no configuration change is needed. Runs without a `caseId` write nothing.
2. Tooling that pins, copies, or cleans the case directory should include `artifacts/` alongside `workflow-runs/` and `outputs/`.
3. Deleting `artifacts/` is safe and the next run recreates it. An explicit `name@digest` reference fails loudly when the file is missing; there is no fallback to the newest version.
4. Library callers that provide `onStageOutput` should treat the state argument as read-only. Callback errors appear in `result.warnings`; they do not fail the run.
5. A resumed run writes the skipped stages' primary artifacts and marks them with `recoveredFromRun`; the secondary structured product of a stage may be absent or partial.
6. Callers that pass `artifacts` must also pass `caseId` and must omit `approveStageIds`; the run fails before any stage executes otherwise.

Confirm: a manifest run with a `caseId` leaves `<caseDir>/artifacts/index.json` and the expected `<name>@<digest>.md` files; the same run without a `caseId` leaves no `artifacts/` directory. A run with `artifacts` and an explicit `claims` reports the resolved entry in `artifactsResolved` and the skipped one in `artifactsOverridden`.
