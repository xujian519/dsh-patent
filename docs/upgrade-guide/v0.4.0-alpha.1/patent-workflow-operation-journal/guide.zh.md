---
kind: upgrade-guide
description: "在执行前记录工作流阶段操作，并要求对未知结果显式确认重试。"
---

# 专利工作流外部操作写入持久日志

[English](guide.md) | 中文

## 变更

挂载 `ctx.storageDomain` 时，`PatentWorkflow.runWorkflow()` 会在每个非审批门阶段尝试执行前把操作写入 `patent_workflow_operations` 域。完成记录保存输出、顶层状态变化和回退信号，使续跑无需再次调用适配器即可重放该阶段。已开始或失败但没有完成记录的尝试会返回带 `outcomeUnknown` 的未完成结果，并停在该阶段。

稳定的 `baseOperationId` 会作为 `idempotencyKey` 传给 `StageProvider.callLLM`、`StageProvider.search` 与 `PatentModelRequest`，并连同具体 `operationId` 出现在可选第五个 `StageExecutor` 参数中。具体尝试以 `:aN` 后缀记账，重试保持同一基础键。支持该键的适配器可以在重试时去重；不支持该键的适配器仍会留下结果未知的外部效果，调用者必须在核对外部系统后再续跑。

基础 bundle 把 `patent_workflow_operations` 与 `patent_workflow_recovery` 路由到 SQLite。库直接调用 `runWorkflow()` 时，只有调用方提供 `options.operationJournal` 才启用操作日志。

## 迁移

1. 为服务保留带持久后端的 `ctx.storageDomain`。基于随包 base bundle 的部署已经把两个工作流域路由到 SQLite。
2. 更新处理中断运行的自动化。结果带 `outcomeUnknown` 时，先到外部系统核对效果，再用 `resumeFrom` 与 `retryUnknownOperations: [result.outcomeUnknown.operationId]` 重新调用 `runWorkflow()`。
3. 自定义 provider 与 executor 应在下游服务支持幂等时消费 `idempotencyKey` 或第五个 executor 参数。下游服务忽略该键时，不能把流程当成恰好一次。
4. 在启用新操作日志前，停止可能续跑同一活动工作流的旧 DSH 进程。旧二进制不会读取 `patent_workflow_operations`，可能重复执行新日志会停在未知状态的外部效果。
5. 运行 `pnpm exec vitest run packages/patent/patent-workflow/tests/workflow-operation.spec.ts packages/patent/patent-workflow/tests/workflow.spec.ts packages/patent/patent-workflow/tests/workflow/executor.spec.ts packages/patent/patent-workflow/tests/workflow-recovery.spec.ts`、`pnpm run typecheck` 与 `pnpm run doc-sync` 验证。
