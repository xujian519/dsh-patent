---
kind: upgrade-guide
description: "工作流被取消时返回可续跑的结果与运行记录，不再以拒绝结束。"
---

# 工作流取消保留运行记录与恢复点

[English](guide.md) | 中文

## 变更

调用方取消 manifest 运行不再以 `WorkflowError('工作流执行已取消')` 拒绝。信号在阶段边界已中止时，`runWorkflow` 返回 `completed: false`、`interrupted.data.cancelled === true` 的运行结果，内含已完成阶段的结果，以及指向未开始阶段的 `recovery` 恢复点。运行存储会持久化该记录，`patent_workflow_run` 因此返回 `ok: true`，并带 `⏹ 已取消…` 说明与运行 id。被所有者取消的后台 job 仍结算为 `killed`，但现在同样携带这段渲染结果，而不是没有结果。

续跑沿用既有的暂停入口：`patent_workflow_run` 传 `resumePaused`，库调用传 `resumeFrom`，材料保持不变。此前拒绝路径会把已经计费的阶段产出与恢复点一并丢弃。阶段内部的取消仍表现为该阶段自身的失败，只有阶段之间才走这条新记录。

## 迁移

1. 过去把 `runWorkflow` 拒绝当作「已取消」的调用方，改为检查返回值：`interrupted?.data.cancelled === true` 表示取消，`completed` 仍为 `false`；正常跑完的运行不会带 `interrupted`。
2. 用 `resumePaused`（工具）或 `resumeFrom`（库）续跑，方式与审批门暂停完全相同；恢复点指向第一个未执行的阶段。
3. 后台运行：`killed` 的 job 也要读 `job_output`。job 状态仍是 `killed`，但结果里现在带有取消记录。
