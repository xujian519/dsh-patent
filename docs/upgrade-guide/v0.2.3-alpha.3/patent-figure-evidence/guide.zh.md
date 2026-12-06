---
kind: upgrade-guide
description: "附图成文与最终核验接入内容寻址的验收文件、宿主签发的审批凭证与可拒绝交付的证据门禁。"
---

# 附图证据门禁

[English](guide.md) | 中文

## 变更

`verify_patent_figure` 新增 `acceptance_out`、`artifact_ref` 与 `case_id`，三者必须同时给出。它从 `<caseDir>/artifacts/` 读取 `drawing_artifact@<64 位摘要>`，重算 artifact 引用与 SVG 哈希，并写出 v1 `figure-acceptance.json`。每张图的记录绑定一个 artifact 引用，携带五项四态检查与 `manualReview`；本期无法评估的检查保持 `not_assessed`；v2 artifact 的标注几何与分析比对由 PDIR-G 重算。`recordDigest` 不覆盖自身；文件摘要还覆盖 `parentRecordDigest`。未知版本、短摘要与摘要不符直接失败。`generatedBy` 与 `approvalSource` 字符串只作展示，不构成证据。

`record_figure_review` 只在 `allowed-once` 时签发 `figure_review@<64 位摘要>`。`figure-plan` 直接接收 canonical `FigurePlan` 并返回 `plan_digest`；空白表达目的、依据或排除理由、单独给出 `plan_digest`、以及非交付 scope 的 `acceptance_out` 都会被拒绝。规划审批不等于语义获批。其余 scope 的绑定：`semantic_digest`、`artifact_digest` 加 `semantic_digest` 与 `delivered_svg_sha256`、或 `evidence_digest`。签发方：`Config.figureApprovalIssuer`；未配置签发方或审批服务时报 `setup_required`。

`build_patent_filing` 接受 `acceptance_ref`（`figure_acceptance@<64 位摘要>`）与可选的 `figure_number`。它通过 `patentFigureCapabilities` 重读验收文件与 artifact、重算全部检查、校验人工复核凭证，并按该图号对草案附图取哈希；`figureEvidence` 报告重算状态与差异。`Config.provideFigureCapabilities`（默认 `false`）发布该服务；`patent` preset 把 `patent-tools` 与 `patent-filing` 挂在同一领域。

`figureEvidenceGate` 默认 `warning`，只报告缺口。`error` 在缺少提供方、检查为 `not_assessed`、人工复核待定或被拒、重算差异、交付记录缺失、审批凭证未通过校验、源图或 DOCX 哈希不符时，以 `figure_evidence_rejected` 拒绝成文或最终核验。v1 写出器只评估渲染检查；v2 写出器从 PDIR-G 重算标注与分析，可复现与证据检查仍按输入是否充分决定。`error` 要求五项均可评估且无缺口。

DOCX 写盘后，成文重新打开它，把每一项 `word/media` 与准备入文的位图比对，并在成品旁写出 `<文件名>.figure-delivery.json`。`verify_patent_filing` 接受 `acceptance_ref`、`case_id` 与可选的 `figure_number`，在 `figureDelivery` 报告 `verified`、`mismatch` 或 `not_assessed`。

artifact 为 legacy v1：按案件绑定，带可重读的 `inputContent` 与 `legacySemanticDigest`，不含 PDIR。v2 增加 PDIR-S/G 与案件摘要；读取方按 `version` 分派，未知版本直接拒绝。目前没有工具写出 artifact，因此证据通路只在已含 artifact 的案卷目录生效。

正式交付现在只接受 v2。`build_patent_filing` 在 `figureEvidenceGate: error` 下以 `figure_evidence_rejected` 拒绝 legacy v1，也拒绝既没有 `geometryContent` 又没有 `supportingEvidence` 的 v2。验收读取器按版本分派两种制品；`createFigureVerification` 重算 v2 的案件摘要、与 `chain.checkedSvgSha256` 或 `chain.deliveredSvgSha256` 一致的 SVG 渲染检查、PDIR-G 的标注几何与分析比对，以及逐对象证据来源完整性。`verify_patent_figure` 的验收写盘也对 v2 重算同一组检查；没有 `geometryContent` 时标注与分析仍记 `not_assessed`。

## 迁移

1. 已有成文不受影响：门禁默认 `warning`，不带 `acceptance_ref` 的成文不读也不写证据。
2. 需要强制执行时，在 `patent-filing` 设 `figureEvidenceGate: error`，在 `patent-tools` 设 `provideFigureCapabilities: true` 并配置 `figureApprovalIssuer`；两个插件必须共享同一领域。
3. 复制或清理案卷目录时把 `figure-acceptance.json` 与 `<文件名>.figure-delivery.json` 一并处理；两者都由输入重建。
4. 只传完整引用：`drawing_artifact@…` 与 `figure_acceptance@…` 要求 64 位小写十六进制；现有 12 位摘要只用于六个工作流文本制品。
5. 不要手改验收文件或审批信封。改动任一字节、跨案件或跨 scope 复用、换 SVG 哈希、或由 `figureApprovalIssuer` 之外的签发方签名，都会被拒绝。
6. 正式交付必须使用带 `geometryContent` 或 `supportingEvidence` 的 v2 制品。草稿与迁移保持 `warning`；v1 记录仍可读取，但无法通过 `error` 门禁。

确认方式：`error` 下带 `acceptance_ref` 且缺少提供方的成文报 `setup_required`；记录匹配时写出交付记录，`verify_patent_filing` 报 `verified`；改动草案附图或验收文件的任一字节都会失败。
