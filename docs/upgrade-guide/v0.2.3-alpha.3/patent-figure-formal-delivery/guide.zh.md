---
kind: upgrade-guide
description: 附图正式交付现在要求 PDIR v2 制品、figure-semantic receipt、已记录的字体文件与交付记录器。
---

# 附图正式交付

[English](guide.md) | 中文

## 变更

`generate_patent_figure` 现在把规范化输入写在预览 SVG 旁，并返回 `figureInputPath`、`figureInputAbsolutePath` 与 `figureInputSha256`。预览 SVG 不是正式交付文件。

新增模型面工具 `build_pdir_figure_artifact`。`action: "prepare"` 编译 PDIR-S，按标号与关系端点挂回说明书证据，返回 `semanticDigest` 与仍缺证据的对象；`action: "build"` 校验该摘要的 `figure-semantic` receipt、求解 PDIR-G、只从 PDIR-G 序列化交付 SVG，并把新的 `drawing_artifact` 写入案卷存储。

可复现性检查现在只在制品带 `geometryContent` 且 `Config.figureFontFiles` 记录每个实际字体文件时通过；缺任一项时保持 `not_assessed`，正式成文门禁拒绝该制品。`Config.figureFontFiles` 是可选字体文件路径数组；任一路径不可读会使插件加载失败。

`build_patent_filing` 接受 `delivery_pdf`，在把 DOCX、交付记录与可选 PDF 摘要追加到 artifact 交付链后报告 `figureDeliveryRef` 与 `figureDeliveryManifestSha256`。`verify_patent_filing` 报告 `deliveryArtifactRef`、`deliveryManifestSha256` 与 PDF 摘要，并拒绝字节不符的同目录 PDF。`error` 门禁现在要求 `patentFigureCapabilities.deliveries`；缺少记录器会报 `setup_required`。

原始 DOT、内置模板与面板仍走预览通路。面板需逐面板构建。

## 迁移

1. 在 `cordis.yml` 的 `figureFontFiles` 下列出部署实际使用的字体文件。
2. 继续用 `generate_patent_figure` 出预览，把返回的 `figureInputPath` 连同说明书路径交给 `build_pdir_figure_artifact` 的 `action: "prepare"`；实用新型案件同时给 `application_type: "utility_model"`。
3. 用返回的 `semanticDigest` 调 `record_figure_review`（`scope: "figure-semantic"`）审批，再以 `action: "build"` 与 `semantic_receipt_ref` 调 `build_pdir_figure_artifact`。
4. 复核返回的 `svgPath`，用 `record_figure_review`（`scope: "figure-delivery"`）审批，再用 `verify_patent_figure` 写出验收。
5. 把验收引用与（如交付）`delivery_pdf` 交给 `build_patent_filing`。确认结果含 `figureDeliveryRef`，且 `verify_patent_filing` 报告 `figureDelivery.status: "verified"`。

用 `pnpm run verify-config-catalog` 与一次正式附图用例回放确认迁移。
