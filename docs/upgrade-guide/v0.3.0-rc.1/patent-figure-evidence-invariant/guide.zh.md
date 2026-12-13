---
kind: upgrade-guide
description: "成文与拼版现在要求案件级附图验收引用；figureEvidenceGate 默认 error，assemble_patent_figures 改用带图号的 figures，交付记录升到版本 2 并保存全部逐图绑定。"
---

# 成文与拼版前必须提供附图验收证据

[English](guide.md) | 中文

## 变更

`figureEvidenceGate` 在插件配置与直接库调用路径中的默认值都改为 `error`。有附图的成文必须给出案件级 `acceptance_ref`；成文按图 1..N 逐张套用同一判据（正式 PDIR v2 artifact、五项检查重算一致、`consistent=true`、无阻断或未评估事项、人工复核已批准且审批回执可验证、源图字节匹配）。此前的 `warning` 默认会让没有验收引用的成文静默通过。

`assemble_patent_figures` 改用 `acceptance_ref`、`figures: [{ path, figure_number }]` 与可选的 `case_id`，不再接受 `figure_paths`。数组顺序即落版顺序，`figure_number` 必须等于下标 + 1。`figureAssembleGate` 默认 `require`，缺少验收或任一图未通过时报 `figure_evidence_rejected`；`warn` 保留拼版但把结果标记为 `degraded`，且只允许有名有期的豁免。工具 schema 不提供 `force` 或 `skip` 参数。

交付记录升到版本 2，用 `figures[]` 保存全部逐图绑定。`verify_patent_filing` 遍历记录中的每张图；`figure_delivery_refs` 提供对应的内容寻址交付引用。版本 1 记录仍可读取，用于核对既有成品。

`analyze_patent_figure` 的指引改用 `image_path`；输入是 SVG 时须先栅格化为 PNG。

## 迁移

1. 成文或拼版前先运行 `verify_patent_figure` 写 `acceptance_out`，再运行 `record_figure_review` 签发审批回执；把返回的 `figure_acceptance@…` 引用作为 `acceptance_ref`。
2. 把 `assemble_patent_figures` 的调用从 `figure_paths: [...]` 改为 `figures: [{ path, figure_number: 1 }, …]`，并传 `acceptance_ref` 与 `case_id`。
3. 多图成文把 `build_patent_filing` 返回的 `figure_delivery_refs` 传给 `verify_patent_filing`；单图仍可用 `figure_delivery_ref`。
4. 存量案件在补齐验收记录前会被阻断。试点或有名有期的豁免可设 `figureEvidenceGate: warning` 或 `figureAssembleGate: warn`，结果按 `degraded` 处理，不得作为正式交付。
5. 未发布 `patentFigureCapabilities` 的部署在默认门禁下报 `setup_required`，不再只记提示。

**回滚。** 设 `figureEvidenceGate: warning` 与 `figureAssembleGate: warn` 可恢复此前的宽松行为，产物标记 `degraded`。版本 1 交付记录仍可核验。回退包版本会恢复旧默认值；已写出的版本 2 记录仍可由新读取器读取。
