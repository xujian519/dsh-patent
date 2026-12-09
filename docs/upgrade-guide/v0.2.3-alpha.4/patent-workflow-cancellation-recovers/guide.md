---
kind: upgrade-guide
description: "A cancelled workflow run now returns a resumable result with its run record instead of rejecting."
---

# Workflow cancellation keeps the run record and recovery point

English | [中文](guide.zh.md)

## Change

A caller-cancelled manifest run no longer rejects with `WorkflowError('工作流执行已取消')`. When the signal is aborted at a stage boundary, `runWorkflow` now returns a `WorkflowRunResult` with `completed: false`, `interrupted.data.cancelled === true`, the stages that already finished, and a `recovery` point that names the stage which did not start. The run store persists that record, so `patent_workflow_run` reports `ok: true` with a `⏹ 已取消…` note and the run id. A background job cancelled by its owner still settles `killed`, but it now carries the same rendered result instead of none.

Resuming uses the existing pause entry rather than a new one: pass `resumePaused` to `patent_workflow_run` or `resumeFrom` to the library, with unchanged materials. Previously the rejection discarded every paid stage and left no resume point. A cancellation inside a stage still surfaces as the stage's own failure; only the boundary between stages defers to the new record.

## Migration

1. Callers that used to treat a rejected `runWorkflow` as cancellation must inspect the returned result instead. `interrupted?.data.cancelled === true` marks cancellation, and `completed` stays `false`; a run that finished normally never carries `interrupted`.
2. Resume by `resumePaused` (tool) or `resumeFrom` (library) exactly as for an approval-gate pause; the recovery point points at the first stage that did not run.
3. For background runs, read `job_output` for killed jobs too. The job status stays `killed`, and the result now carries the cancellation record instead of being absent.
