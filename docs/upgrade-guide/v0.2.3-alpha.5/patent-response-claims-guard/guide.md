---
kind: upgrade-guide
description: "patent_workflow_run now rejects oa_previous_claims without an explicit claims argument in an oa_response manifest, refuses artifacts beside approveStageIds only when a saved recovery point would actually resume, and writes an artifact receipt sidecar beside the run record."
---

# Response claim artifacts and the run receipt sidecar

English | [中文](guide.zh.md)

## Change

`patent_workflow_run` previously rejected `artifacts` together with `approveStageIds` unconditionally. It now rejects that combination only when the run would actually resume from a saved interruption. A fresh run accepts both: the artifacts are injected and the approval grants apply to the new run. A real resume from a recovery point still fails before any stage executes, with a message that says to use another `caseId` or clear the case's `workflow-runs/` interruption record. An artifact that is fully overridden by an explicit `claims` writes no state key, so it does not block a resume.

In an `oa_response` manifest, injecting `oa_previous_claims` now requires an explicit `claims` argument. Without it, the artifact would fill both `previous_claims` and `claims`, and the response plan would compare a claim set with itself. A call that injects `oa_previous_claims` beside `claims_draft` without an explicit `claims` is rejected because both would fill the shared `claims` key. An explicit `claims` argument remains authoritative: `claims_draft` is reported in `artifactsOverridden` instead of injecting `claims`.

An artifact-injecting run now writes `<runsDir>/receipts/<runId>.json` under the run directory. The sidecar records the resolved `name@digest` refs and the overridden names. It is absent when the run injects no artifact. The run JSON, `WorkflowRunResult`, `SessionEventMap`, and `SESSION_FORMAT_VERSION` are unchanged.

## Migration

1. Callers that inject `oa_previous_claims` in an `oa_response` manifest must add the current round's claims as an explicit `claims` argument. If the previous claims are also the current claims, pass that text explicitly; do not rely on the artifact to fill both fields.
2. Callers that previously received the unconditional `artifacts + approveStageIds` rejection can now pass both on a fresh run. If a saved interruption exists for the same case and manifest, the call still fails before execution; change the `caseId` or remove the case's `workflow-runs/` interruption record to run fresh.
3. Tooling that copies or cleans `<caseDir>/workflow-runs/` should include the `receipts/<runId>.json` sidecar beside `<runId>.json` and `<runId>.mmd`. A missing sidecar means no artifact injection; a sidecar that is malformed or whose `runId` does not match the run file is an error.
4. Callers that only read the tool result keep reading `artifactsResolved` and `artifactsOverridden`. The sidecar is the durable copy for readers that cannot see the tool result, such as the OAS benchmark runner.

Confirm: a fresh run with `artifacts` and `approveStageIds` completes and reports the resolved artifacts; a run with a saved recovery point and `artifacts` fails before stages and writes no new run; an `oa_response` run with `oa_previous_claims` and no explicit `claims` is rejected; an artifact-injecting run leaves `receipts/<runId>.json` with the same refs as `artifactsResolved`.
