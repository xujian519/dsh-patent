---
kind: upgrade-guide
description: "成品 DOCX 回读改为核对图片关系、实际图序、摘要指定、显示尺寸、裁切与内容一致性，记录引擎版本与未测项，缺少落版期望的旧交付记录报告为 not_assessed。"
---

# 成品 DOCX 回读

[English](guide.md) | 中文

## 变更

此前交付核验按集合比较交付记录的媒体名与字节摘要，两图调换或关系 ID 错指时只要总数和媒体字节相同仍可能通过；`verify.py` 不解析绘图关系、不比较实际显示尺寸，也不检查裁切与重图；交付记录没有引擎版本、摘要指定、落版顺序或图片内容身份。

现在 `docx-media.ts`、`delivery-verification.ts` 与 `verify.py` 把 `word/document.xml` 的每个绘制对象经 `word/_rels/document.xml.rels` 解析到实际 `word/media` 字节，核对顺序、摘要指定、`wp:extent` 尺寸、`a:srcRect` 裁切、缺图重图与图片内容（PNG 的 RGBA 像素摘要允许像素相同的转码；字节摘要只证明相同字节）。`readDocxFigurePreviews` 返回基于成品 DOCX 字节生成的复核预览。v3 交付记录保存 `engineVersion`、`abstractFigureNumber`、`placements` 与逐图 `preparedImage`；验收结果报告 `info.engineVersion` 与 `info.unmeasured`。成品 DOCX 与落版期望不一致时，成文在发布 DOCX 或交付记录之前以 `filing_docx_figures_invalid` 拒绝。缺少摘要指定或落版位置的旧交付记录把文档级核对报告为 `not_assessed`，不再报告 `verified`。旧交付记录仍可读取。

## 迁移

1. 用当前引擎重新成文，使 v3 交付记录带 `engineVersion`、`abstractFigureNumber` 与 `placements`；旧记录的文档级 `not_assessed` 结论按需要重新成文处理，不能当作通过。
2. 读取嵌入媒体的调用方改用 `readDocxFigurePreviews` 或 `readDocxDelivery().drawings`，并同时处理 `filing_docx_figures_invalid` 与 `filing_docx_media_mismatch`。
3. 不要仅凭字节摘要确认图片身份；转码时保持 PNG 像素一致，或接受报告的 `figure-content-mismatch`/`figure-order-mismatch` 问题。
4. 用两幅附图的成品 DOCX 验证：修改源文件后预览仍反映成品内嵌字节；再改图序、关系 ID、显示尺寸、裁切或内嵌字节，确认各失败均被定位。
