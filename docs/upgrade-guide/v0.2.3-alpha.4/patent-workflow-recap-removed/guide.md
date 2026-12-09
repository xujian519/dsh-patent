---
kind: upgrade-guide
description: "The `patent_workflow` recap tool is removed; every workflow run now goes through `patent_workflow_run`."
---

# `patent_workflow` recap tool removed

English | [中文](guide.zh.md)

## Change

The `patent_workflow` tool is no longer registered. It assembled per-stage text supplied by the caller into a run record without executing any stage, including the approval gate. Every built-in manifest has an approval gate, so a recap could record a gate as passed without asking the user. The tool is removed rather than kept as a refusal path because no built-in manifest is left for it to serve.

`patent_workflow_run` remains the only workflow entry point. It executes the stages and asks the deployment's approval service at each gate when `approveStageGates` is on; with the switch off, a gate pauses the run for a later `approveStageIds` call.

## Migration

1. Replace every `patent_workflow` call with `patent_workflow_run` for the same `manifestId`; pass the material as `input` and the claims as `claims` instead of per-stage `outputs`.
2. A caller that relied on recap to assemble text it had already written must run the manifest and let its stages execute. The approval gate asks the user in the foreground; a background run pauses at the gate and must be rerun in the foreground.
3. Confirm the session tool set no longer contains `patent_workflow`, and that `patent_workflow_run` returns the run record for the same manifest.
