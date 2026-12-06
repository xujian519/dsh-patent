---
kind: upgrade-guide
description: 附图正式交付现在要求 PDIR v2 制品、已签名的语义与交付 receipt、验收存储引用、已记录的字体文件与交付记录器。
---

# 附图正式交付

[English](guide.md) | 中文

## 变更

`generate_patent_figure` 把规范化输入写在预览 SVG 旁，并返回 `figureInputPath`、`figureInputAbsolutePath` 与 `figureInputSha256`。预览 SVG 不是交付文件。

新增 `build_pdir_figure_artifact`。`prepare` 编译 PDIR-S，按标号与关系端点挂回说明书证据，返回 `semanticDigest` 与仍缺证据的对象；`build` 校验 `figure-semantic` receipt、求解 PDIR-G、只从 PDIR-G 序列化 SVG，并把新的 `drawing_artifact` 写入存储。

`verify_patent_figure` 现在总把验收写入案卷存储并返回 `acceptance.ref`（`figure_acceptance@<64 位摘要>`）；`acceptance_out` 只是可选副本。`record_figure_review` 在 `figure-delivery` 下接受 `acceptance_out` 或 `acceptance_ref`，把回填后的版本写入存储并返回新引用。

审批 receipt 可带部署签名。配置 `Config.figureApprovalKey` 后，receipt 带 HMAC-SHA256 签名，校验方拒绝缺失或签名不符的信封。密钥必须放在模型不可读的配置里；`Config.figureApprovalIssuer` 仍是展示与白名单身份。正式门禁还会校验 artifact 的 `semanticConfirmation` receipt。

可复现性检查只在制品带 `geometryContent` 且 `Config.figureFontFiles` 记录每个实际字体文件时通过；否则保持 `not_assessed`，正式门禁拒绝。`figureFontFiles` 是可选项；任一路径不可读会使插件加载失败。

`build_patent_filing` 接受 `delivery_pdf`，在把 DOCX、交付记录与可选 PDF 摘要追加到 artifact 交付链后报告 `figureDeliveryRef` 与 `figureDeliveryManifestSha256`。交付 PDF 必须是同目录同主干的 `<outputName>.pdf`。`verify_patent_filing` 在 `error` 门禁下要求 `figure_delivery_ref`，并拒绝当前 DOCX、交付记录与 PDF 无法重算的引用。`error` 门禁还要求 `patentFigureCapabilities.deliveries`。

`Config.figurePlanning` 与 `enforceFigureEvidence` 已删除；PDIR 通路是唯一正式通路。原始 DOT、内置模板与面板仍走预览通路。

## 迁移

1. 设置 `figureApprovalIssuer` 与模型不可读的 `figureApprovalKey`，在 `figureFontFiles` 下列出字体文件，并设置 `figureEvidenceGate: error`。
2. 把 `figureInputPath` 连同说明书路径交给 `build_pdir_figure_artifact` 的 `action: "prepare"`；实用新型案件给 `application_type: "utility_model"`。
3. 用 `record_figure_review`（`figure-semantic`）审批 `semanticDigest`，再以 `build` 与 `semantic_receipt_ref` 构建。
4. 复核 `svgPath`，用 `verify_patent_figure` 并给出 `artifact_ref` 与 `case_id` 写验收；再用 `record_figure_review`（`figure-delivery`，artifact 与语义摘要、交付 SVG 哈希、`acceptance_ref`）审批交付，保留返回的引用。
5. 把最终验收引用与可选 `delivery_pdf` 交给 `build_patent_filing`，保留 `figureDeliveryRef`；用 `acceptance_ref`、`case_id` 与 `figure_delivery_ref` 调 `verify_patent_filing`，期望 `figureDelivery.status: "verified"`。

用 `pnpm run verify-config-catalog` 与一次回放确认迁移。
