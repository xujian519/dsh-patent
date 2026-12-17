---
kind: upgrade-guide
description: "专利成文缺省输出带非提交件标识的审阅稿，验收失败改为原子拒绝，正式交付必须提供审核与签认 receipt。"
---

# 采用正式申请文件交付与审阅稿文件名

[English](guide.md) | 中文

## 变更

`build_patent_filing` 缺省改为 `deliveryProfile: review`。审阅稿使用派生文件名 `<outputName>（待确认稿，非提交件）.docx`（PDF 同名主干），在 DOCX metadata 与报告中写入非提交件标识，并在最终文件旁写出 v3 `.figure-delivery.json` 交付记录。验收失败现在直接拒绝调用并保留旧成品与旧交付记录，不再返回 `verification.passed: false` 同时把新文件留在盘上。`render_patent_document` 的 `claims-spec` 固定为审阅稿并显示「审阅稿·非提交件」，不再切换到正式提交版。

正式交付只能由 `build_patent_filing` 的 `deliveryProfile: formal` 产生。它要求 `draft`、`caseId`、`filing_review_ref`、`signing_receipt_ref`（由 `record_figure_review` 以 `filing-formal` scope 签发）、strict 预检通过以及 `checks-clear` 的审核 receipt；文件名包含 `.formal-<draftDigest hex>`。带附图的 formal 成文还会在摘要附图纸面字号低于 `Config.figureAbstractMinFontSizeMm`（默认 1.0 毫米）或无法量测（位图、无生成元数据的转路径 SVG、缺失落版度量）时以 `filing_figure_font_rejected` 拒绝；review 成文在给出落版度量时把同一原因写入 `warnings`。既有 v1/v2 交付记录仍可读取，不会自动升级为 formal。

## 迁移

1. 需要读取 DOCX 路径的调用方改用返回值 `docxPath`，或按「（待确认稿，非提交件）」派生主干；`delivery_pdf` 必须与同一主干同名。
2. 删除把 `verification.passed === false` 当作正常成文结果的逻辑：捕获 `filing_verification_failed` 并保留旧文件。
3. 正式成文先运行 `patent_filing_review_v1`，取其 `receipt.draftDigest`，调用 `record_figure_review({ scope: "filing-formal", case_id, draft_digest })` 签发签认 receipt，再把 `filing_review_ref`、`signing_receipt_ref` 与 `deliveryProfile: "formal"` 一起传入；部署需配置带预检、审核与审批校验的 `patentFigureCapabilities`。
4. 把 claims-spec 的正式提交流程改为 `build_patent_filing`；`render_patent_document` 的 `claims-spec` 只用于审阅稿。
5. 若部署覆盖内容卫生词表，把 spec `forbid_text` 或本地词表迁移到 `Config.contentHygienePolicy` 的对应类别，并用 `pnpm run test:docs` 和一次 formal 成文确认。
6. 带附图的 formal 成文应确保摘要附图为带可量测 `<text>` 字号的 SVG，或带生成侧 `figure-input.json` 元数据；仅在经复核的部署决策下降低 `Config.figureAbstractMinFontSizeMm`。

确认方式：review 成文的文件名与报告含「（待确认稿，非提交件）」；验收失败时旧 DOCX 不变；formal 成文产出带草案摘要的文件名与 v3 交付记录；低于下限的摘要附图以 `filing_figure_font_rejected` 拒绝并写明实际值、阈值与度量来源。
