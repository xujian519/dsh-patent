---
kind: upgrade-guide
description: "附图落版拒绝把已落版页再次落版，在主图页与摘要视图之间共享可比对的落版记录，并让 DOCX 按模板实际版心嵌入。"
---

# 统一附图落版记录

[English](guide.md) | 中文

## 变更

此前 `assemble_patent_figures` 接受已落版的 A4 页并按整页缩略图再次缩小，单幅落版与拼版路径不记录可逐项比对的落版信息，`build.py` 又按 spec 固定宽度（14.5 厘米）嵌入主图而不看模板实际版心，超高图可能溢出，主图与摘要也不记录布局摘要或共享原图引用。

现在 `buildSubmissionPage`、`buildFigureSheet`、`buildAbstractFigure` 与 `assemble_patent_figures` 共用 `figure/figure-layout`：已落版的主图页或摘要视图再作为图形本体传入会以 `invalid_tool_input` 拒绝，不再二次缩放；源图已有图号又传入新图号会拒绝，不再重复绘制图号；`assemble_patent_figures` 新增 `rotate_deg`（0/90/180/270），沿用同一套旋转规则。结果以 `layout` 或 `layouts` 报告角色、页面策略（`packed-sheet` 与 `document-one-per-page` 或 `abstract-box` 分开）、旋转、图号角色、留白、实际嵌入尺寸、`sourceRef` 与 `layoutDigest`。成文引擎按模板实际版心（纸张尺寸减页边距）嵌入主图，超高图按可用高度收缩，对已落版页面的 SVG 给出提示，并把逐图 `layout` 写入 `figure_metrics`；主图与摘要共用 `sourceRef` 且布局摘要不同。超出可用区、原图引用不一致或复用同一布局摘要的度量以 `filing_figure_layout_invalid` 拒绝；旧引擎缺少 `layout` 的报告仍可读取。受影响：向 `assemble_patent_figures`、`buildSubmissionPage` 或 `buildFigureSheet` 传已落版页的调用方，读取 `figure_metrics` 落版宽度的代码，以及锁定旧 145 毫米模板宽度的测试。

## 迁移

1. 向 `buildSubmissionPage`、`buildFigureSheet`、`buildAbstractFigure` 与 `assemble_patent_figures` 传未落版的图形本体（例如 `generate_patent_figure` 传 `target_office: "none"` 的产物或直绘片段）；已落版页只用于独立交付。
2. 中国法域下横长图需要图顶朝左时传 `rotate_deg: 270`（90 与 180 仍给出朝向警告）。
3. 从 `figureMetrics[].layout` 读取角色、策略、旋转、图号角色、可用区、嵌入尺寸、`sourceRef` 与 `layoutDigest`；缺少 `layout` 视为旧引擎报告，不补默认值。
4. 把主图预期宽度与高度从 spec 固定宽度（145 毫米）更新为模板实际版心（随包模板约 146.51 × 246.23 毫米），或从模板页边距计算。
5. 用未落版图形本体拼版确认主图 `layouts` 与摘要 `layout` 共用 `sourceRef` 且布局摘要不同，确认已落版页被拒绝，再成文一件确认 `figure_metrics` 带 `layout.role`、`page_policy: document-one-per-page` 与 `area_*` 实测值。
