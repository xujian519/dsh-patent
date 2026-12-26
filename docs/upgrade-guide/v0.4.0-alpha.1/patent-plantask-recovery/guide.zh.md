---
kind: upgrade-guide
description: "持久化 plantask 审批状态，并要求由所有者会话作出决定。"
---

# 专利 plantask 恢复状态持久化

[English](guide.md) | 中文

## 变更

`PatentWorkflow.runPlantask()` 现在写入不可忽略的 `patent/plantask-recovery` 会话事件，并要求通过 `ctx.storageDomain` 保存可按案卷重建的索引。挂起计划和规划轮次在服务及进程重启后保留。`patent/plantask` 仍作为兼容观察事件写入，但不再作为恢复权威读取。

`approve(caseId)` 与 `reject(caseId, feedback?)` 改为异步、校验所有者并显式携带审阅时的 generation：`await approve(agent, caseId, { expectedGeneration, workspaceId? })` 与 `await reject(agent, caseId, { expectedGeneration, workspaceId?, feedback? })`。其他会话不能决定该计划；generation 陈旧、同一案卷存在于多个工作区却未传 `workspaceId`、权威记录缺失或损坏时抛出 `PlantaskRecoveryError`。不认识该必需恢复事件的旧读取器会拒绝整个会话，而不是从过期的审批状态继续。

`JsonFileCheckpointStore` 现在从顶层目录读取无版本旧图检查点，并把 `schemaVersion: 2` 记录写入 `v2/`，不移动或覆盖旧文件。未知检查点版本与未知字段都会校验失败。

## 迁移

1. 在调用 `runPlantask` 前以持久 KV 后端挂载 `@deepseek-ai/dsh-storage-domain`。只有按案卷的 `withFileLock` 文件需要离开默认的 `<DSH_HOME>/patent-workflow` 目录时，才配置 `PatentWorkflow` 的 `recoveryDir`。
2. 把程序调用从 `workflow.approve(caseId)` / `workflow.reject(caseId, feedback)` 改为 `await workflow.approve(agent, caseId, { expectedGeneration })` / `await workflow.reject(agent, caseId, { expectedGeneration, feedback })`，传入记录该计划的所有者会话及挂起结果返回的 generation。同一所有者会话有多个工作区的相同案卷时，再传 `workspaceId`。
3. 在共享工作区启用恢复协议前停止旧 DSH 写者。旧读取器会拒绝含 `patent/plantask-recovery` 的会话，但旧进程不会检查新的工作区索引。
4. 既有 `patent/plantask` 事件仍可读取作历史记录，但不能恢复挂起决定。既有图检查点文件无需手动移动；首次新保存会创建 `v2/` 记录。
5. 运行 `pnpm exec vitest run packages/patent/patent-workflow/tests/plantask-recovery.spec.ts packages/patent/patent-workflow/tests/workflow-operation.spec.ts packages/patent/patent-core/tests/graph packages/patent/patent-core-host/tests/checkpoint-store.spec.ts`、`pnpm run typecheck`、`pnpm run verify-persistence-changes` 与 `pnpm run doc-sync` 验证。
