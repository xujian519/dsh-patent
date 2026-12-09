---
kind: upgrade-guide
description: "移除 `patent_workflow` recap 工具；所有工作流改走 `patent_workflow_run`。"
---

# 移除 `patent_workflow` recap 工具

[English](guide.md) | 中文

## 变更

`patent_workflow` 不再注册。它把调用方提供的逐阶段文本组装成运行记录，不执行任何阶段（包括审批门）。8 个内置 manifest 全部含审批门，因此 recap 可以在不询问用户的情况下把门记成已通过。本工具直接移除而不是保留为拒绝路径，因为已经没有内置 manifest 可供它服务。

`patent_workflow_run` 仍是唯一的工作流入口。它真实执行各阶段；`approveStageGates` 开启时，每个审批门向本部署的 approval 服务取用户决策；开关关闭时，门暂停运行，等待后续 `approveStageIds` 调用。

## 迁移

1. 把每一处 `patent_workflow` 调用替换为同一 `manifestId` 的 `patent_workflow_run`；材料用 `input`、权利要求用 `claims` 传入，不再使用逐阶段 `outputs`。
2. 依赖 recap 汇总既有文本的调用方，改为运行 manifest 并让它执行各阶段。审批门在前台询问用户；后台运行停在门前，须改前台重跑。
3. 确认会话工具集不再包含 `patent_workflow`，且 `patent_workflow_run` 能为同一 manifest 返回运行记录。
