---
kind: upgrade-guide
description: "Workflow runs with a case id now write named intermediate products under <caseDir>/artifacts/ and expose a read-only onStageOutput callback; resume backfills skipped stages."
---

# Case-level workflow artifacts

English | [中文](guide.zh.md)

## Change

A manifest run with a `caseId` now collects named intermediate products under `<caseDir>/artifacts/`, a sibling of `workflow-runs/`. Each product is stored as `<name>@<12-hex sha256>.md`, with `index.json` holding the metadata. The store is case-level so a later run can reference a previous product as `name@digest` without knowing the producing run id. The six input names are `claims_draft`, `spec_draft`, `claim_strategy`, `feature_table`, `search_summary`, and `response_plan`; the store also accepts `oa_previous_claims` and `oa_previous_claim_strategy` for the response chain's write-back. Empty stage values produce no file.

`WorkflowRunOptions.onStageOutput` is a new read-only callback invoked after a stage output merges into shared state. A callback error is captured in `WorkflowRunResult.warnings` and does not change stage success or run completion. On a resume, stages skipped before the recovery point are backfilled from the recorded `stages[].output` and marked `recoveredFromRun`; structured keys that cannot be reconstructed from the main output remain partial.

## Migration

1. Existing cases create `artifacts/` on the next run with a `caseId`; no configuration change is needed. Runs without a `caseId` write nothing.
2. Tooling that pins, copies, or cleans the case directory should include `artifacts/` alongside `workflow-runs/` and `outputs/`.
3. Deleting `artifacts/` is safe and the next run recreates it. An explicit `name@digest` reference fails loudly when the file is missing; there is no fallback to the newest version.
4. Library callers that provide `onStageOutput` should treat the state argument as read-only. Callback errors appear in `result.warnings`; they do not fail the run.
5. A resumed run writes the skipped stages' primary artifacts and marks them with `recoveredFromRun`; the secondary structured product of a stage may be absent or partial.

Confirm: a manifest run with a `caseId` leaves `<caseDir>/artifacts/index.json` and the expected `<name>@<digest>.md` files; the same run without a `caseId` leaves no `artifacts/` directory.
