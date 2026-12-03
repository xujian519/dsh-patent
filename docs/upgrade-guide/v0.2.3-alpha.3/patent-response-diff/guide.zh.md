---
kind: upgrade-guide
description: "答复链现在比对上一轮权项，新增按精确制品引用读取的 response_diff 工具，并在完成时写回 oa_previous_claims / oa_previous_claim_strategy。"
---

# 上一轮权项比对

[English](guide.md) | 中文

## 变更

`response_diff` 是新增的确定性工具。`previous` 与 `current` 都是 `name@digest` 制品引用，经 `<caseDir>/artifacts/` 解析；工具读取这两个精确版本，报告新增、删除、修改、编号调整与未改。文件缺失或 digest 不符时调用直接失败，不回退到最新版本。权项先按规范化正文、再按权项号对齐，纯编号重排归入 `renumbered`，不会同时出现在 `removed` 与 `added` 里。工具不调用模型，`basisHint` 只是 A33 检查的候选位置。

`response-plan` 现在读取 `previous_claims`；两侧都能解析时，在计划旁写出 `response_diff_report` 与 `claims_changed`。有上一轮且文本无变化时，计划清空通知书驱动的修改动作并声明本次未修改权利要求。没有可用的上一轮时，写出 `artifacts_missing: ['oa_previous_claims']` 与明示行 `缺少上一轮交付物，修改事实未核对`，不编造上一轮内容。上一轮文本无法解析时按缺失处理，并报 `previous-claims-unparseable` 缺口。

完成的 `oa_response` 运行把本轮权项写回 `oa_previous_claims`、把权项策略写回 `oa_previous_claim_strategy`。收口写入优先取 `claims_draft`，答复链没有独立权项阶段时回退到 `claims`（本轮在案权项）；策略依次回退 `claim_strategy`、`claim_strategy_report`、已注入的 `previous_claim_strategy`。答复正文修改了权项的调用方应把修改后的权项作为 `claims` 传入，因为正文没有结构化权项输出可复制。在审批门暂停的运行两者都不写。

制品读取路径现在区分两种角色：`claims_draft` 仍注入 `claims`；`oa_previous_claims` 注入 `previous_claims`，调用方没有显式传 `claims` 时同时注入 `claims`。显式 `claims` 在 `claims` 键上优先，被完全跳过的 `claims_draft` 出现在 `artifactsOverridden`。

## 迁移

1. 传 `oa_previous_claims` 的调用方现在除 `claims` 回退外还会得到 `previous_claims`。显式 `claims` 仍在 `claims` 键上优先。
2. 假定计划总有上一轮的消费方必须读取 `artifacts_missing`，不得把"缺上一轮"读成"权项未修改"。
3. `response_diff` 要求 `caseId` 与两个精确的 `name@digest` 引用。它不会只按制品名解析；请保存产出运行回执中的 ref。
4. 工具目录与 `patent-oa-response` 工具 schema 快照现在包含 `response_diff`。钉住完整工具清单的夹具需要重录；只回放模型调用的 keyless 回放不受影响。
5. 在审批门暂停的答复运行不写 `oa_previous_*` 制品。下一轮引用这些名字前，先把本次运行续跑到完成。

确认方式：带 `caseId` 的 `patent_oa_response_v1` 运行完成后，`<caseDir>/artifacts/` 出现 `oa_previous_claims`；用上一轮与本轮 ref 调用 `response_diff`，纯编号重排报为 `renumbered` 且 `removed`、`added` 均为 0；不带 `previous_claims` 的 `response-plan` 运行带 `artifacts_missing: ['oa_previous_claims']`，且没有虚构的上一轮陈述。
