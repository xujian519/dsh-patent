---
kind: upgrade-guide
description: "工作流 manifest 与 runStageOnce 现在把 maxRetries 限制在 100 以内。"
---

# 工作流重试预算上限为 100

[English](guide.md) | 中文

## 变更

过去工作流 manifest 中的 `validation.maxRetries` 与 `stages[].retry.maxRetries` 接受任意非负整数，`runStageOnce` 也接受任意 `options.maxRetries`，因此 `1e20` 这类值能通过校验并驱动实际无界的重试循环。现在 manifest 校验与执行器都要求 0 到 100 之间的安全整数；更大或非安全的值会抛出点名字段与收到值的 `WorkflowError`，且该阶段不会执行。设置了超过 100 预算的自定义工作流 manifest 部署与直接调用执行器的代码会受影响。

## 迁移

1. 找出所有 `validation.maxRetries` 或 `stages[].retry.maxRetries` 超过 100 的工作流 manifest，以及直接向 `runStageOnce` 传入超过 100 的 `maxRetries` 的调用方。
2. 将各值降到 100 以内，或省略字段以保留现有默认值（阶段默认为 `1`；顶层 `validation.maxRetries` 为可选）。
3. 确认：加载或运行该工作流不再抛出重试上限 `WorkflowError`，阶段仍按配置的预算重试。
