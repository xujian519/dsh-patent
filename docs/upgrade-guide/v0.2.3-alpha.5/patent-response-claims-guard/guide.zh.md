---
kind: upgrade-guide
description: "patent_workflow_run 在 oa_response manifest 中不再接受没有显式 claims 的 oa_previous_claims；只有实际从已保存恢复点续跑时才拒绝 artifacts 与 approveStageIds 同用；并在 run 记录旁写制品回执 sidecar。"
---

# 答复权项制品与 run 回执 sidecar

[English](guide.md) | 中文

## 变更

`patent_workflow_run` 此前无条件拒绝 `artifacts` 与 `approveStageIds` 同用。现在只有实际从已保存的中断记录续跑时才拒绝该组合。新 run 可以同时使用两者：制品被注入，审批授权作用于本次新 run。真正从恢复点续跑时仍在任何阶段执行前失败，错误文案提示换一个 `caseId`，或清掉该案卷的 `workflow-runs/` 中断记录。被显式 `claims` 完全覆盖的制品不写 state 键，因此不阻止续跑。

在 `oa_response` manifest 中，注入 `oa_previous_claims` 现在必须同时传显式 `claims`。否则该制品会同时填 `previous_claims` 与 `claims`，答复计划会把同一版权项与自身比较。`oa_previous_claims` 与 `claims_draft` 同时注入、且没有显式 `claims` 时，两者会争用共享的 `claims` 键，调用被拒绝。显式 `claims` 仍然是权威输入：`claims_draft` 记入 `artifactsOverridden`，不再注入 `claims`。

注入制品的 run 现在在 run 目录下写 `<runsDir>/receipts/<runId>.json`。sidecar 记录已解析的 `name@digest` 与 overridden 名称；没有注入制品时不写。run JSON、`WorkflowRunResult`、`SessionEventMap` 与 `SESSION_FORMAT_VERSION` 均不变。

## 迁移

1. 在 `oa_response` manifest 中注入 `oa_previous_claims` 的调用方，必须补上本轮权项作为显式 `claims`。若上一轮权项同时也是本轮权项，也应显式传该文本，不得依赖制品同时填两个字段。
2. 此前收到 `artifacts + approveStageIds` 无条件拒绝的调用方，现在可以在新 run 上同时传两者。若同一 case 与 manifest 已有可恢复的中断记录，调用仍在执行前失败；换 `caseId`，或删除该案卷 `workflow-runs/` 下的中断记录后整次重跑。
3. 复制或清理 `<caseDir>/workflow-runs/` 的工具，应把 `receipts/<runId>.json` 与 `<runId>.json`、`<runId>.mmd` 一起处理。sidecar 缺失表示未注入；sidecar 损坏或 `runId` 与 run 文件不符是错误。
4. 只读工具结果的调用方继续读 `artifactsResolved` 与 `artifactsOverridden`。sidecar 是给读不到工具结果的读取方（例如 OAS benchmark runner）使用的持久副本。

确认：新 run 同时带 `artifacts` 与 `approveStageIds` 可以完成并报告已解析制品；有已保存恢复点的 run 带 `artifacts` 时在执行阶段前失败且不写新 run；`oa_response` run 带 `oa_previous_claims` 但没有显式 `claims` 时被拒绝；注入制品的 run 留下 `receipts/<runId>.json`，其中的 ref 与 `artifactsResolved` 一致。
