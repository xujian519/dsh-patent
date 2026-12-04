---
kind: upgrade-guide
description: "带 caseId 的工作流运行会把具名中间产物写入 <caseDir>/artifacts/，新增只读 onStageOutput 回调，并让 patent_workflow_run 接受 name@digest 制品；续跑会补采被跳过的阶段。"
---

# 案件级工作流制品

[English](guide.md) | 中文

## 变更

带 `caseId` 的 manifest 运行现在把具名中间产物收集到 `<caseDir>/artifacts/`（与 `workflow-runs/` 平级）。每份产物存为 `<名称>@<12 位 sha256>.md`，`index.json` 保存元数据。制品按案件聚合，后续运行只拿得到 `name@digest`，不知道产出 run id。输入白名单六类：`claims_draft`、`spec_draft`、`claim_strategy`、`feature_table`、`search_summary`、`response_plan`；store 另接受 `oa_previous_claims` 与 `oa_previous_claim_strategy`，供答复链写回。空值不落盘。

`WorkflowRunOptions.onStageOutput` 是只读回调，在阶段输出合并进共享 state 后调用。回调抛错写入 `WorkflowRunResult.warnings`，不改变阶段成败或运行完成判定。续跑时，恢复点之前被跳过的阶段从记录的 `stages[].output` 补采，并标记 `recoveredFromRun`；无法由主输出还原的结构化键保持部分状态。

`patent_workflow_run` 接受 `artifacts: [{ name, ref }]`，`ref` 形如 `<名称>@<12 位 digest>`。该入参要求 `caseId`，拒绝重复名字与两个名字映射到同一 state 键，并与 `approveStageIds` 互斥——补采与注入会争同一批 state 键。引用缺失或 digest 不符时调用直接失败，不回退到最新版本。graph 路径没有 manifest 阶段，传入该字段即被拒绝。

`claims_draft` 注入 `claims`；`oa_previous_claims` 注入 `previous_claims`，调用方没有显式传 `claims` 时同时注入 `claims`。显式 `claims` 在 `claims` 键上优先，被完全跳过的 `claims_draft` 出现在 `artifactsOverridden`。`spec_draft` 注入 `previous_specification`，`claim_strategy` 与 `oa_previous_claim_strategy` 注入 `previous_claim_strategy`，`feature_table` 注入 `previous_feature_table`，`search_summary` 注入 `previous_search_summary`，`response_plan` 注入 `previous_response_plan`。结果的 `artifactsResolved` 回执每个已解析的名字、digest 与产出阶段。

## 迁移

1. 已有案件在下次带 `caseId` 运行时创建 `artifacts/`，无需改配置。没有 `caseId` 的运行不写任何制品。
2. 固定、复制或清理案件目录的工具应把 `artifacts/` 与 `workflow-runs/`、`outputs/` 一并处理。
3. 删除 `artifacts/` 是安全的，下次运行会重建。显式的 `name@digest` 引用在文件缺失时直接失败，不回退到最新版本。
4. 自行提供 `onStageOutput` 的库调用方应把 state 参数当作只读。回调错误进入 `result.warnings`，不会让运行失败。
5. 续跑会写入被跳过阶段的主制品并标记 `recoveredFromRun`；某阶段的次级结构化产物可能缺席或不完整。
6. 传 `artifacts` 的调用方必须同时传 `caseId`，并去掉 `approveStageIds`；否则运行在任何阶段执行前就失败。

确认方式：带 `caseId` 的 manifest 运行后，`<caseDir>/artifacts/index.json` 与预期的 `<名称>@<digest>.md` 存在；同一运行不带 `caseId` 时不产生 `artifacts/` 目录。带 `artifacts` 与显式 `claims` 的运行在 `artifactsResolved` 回执已解析条目，在 `artifactsOverridden` 回执被跳过的条目。
