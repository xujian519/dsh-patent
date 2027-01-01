---
kind: upgrade-guide
description: "Workflow manifests and runStageOnce now cap maxRetries at 100."
---

# Workflow retry budgets are capped at 100

English | [中文](guide.zh.md)

## Change

Previously `validation.maxRetries` and `stages[].retry.maxRetries` in a workflow manifest accepted any non-negative integer, and `runStageOnce` accepted any `options.maxRetries`, so values such as `1e20` passed validation and drove an effectively unbounded retry loop. Both manifest validation and the executor now require a safe integer from 0 to 100; larger or non-safe values are rejected with a `WorkflowError` naming the field and the received value, and the stage does not execute. Deployments with custom workflow manifests or direct executor calls that set a budget above 100 are affected.

## Migration

1. Find every workflow manifest with `validation.maxRetries` or `stages[].retry.maxRetries` above 100, and any direct `runStageOnce` caller passing `maxRetries` above 100.
2. Lower each value to at most 100, or omit the field to keep the existing default (stage default `1`; top-level `validation.maxRetries` is optional).
3. Confirm: loading or running the workflow no longer throws the retry-limit `WorkflowError`, and a stage still retries up to its configured budget.
