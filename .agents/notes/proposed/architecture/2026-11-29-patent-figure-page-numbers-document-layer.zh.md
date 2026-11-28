# Agent Note: 专利附图页码移到文档层

Status: proposed

[English](2026-11-29-patent-figure-page-numbers-document-layer.md) | 中文

## 问题

附图工具在给了目标法域时把页码画进每一张 SVG。这个页码属于图片，图片被复用到合并申请文件后，会与文件本身的编页冲突。交付的 DOCX 保留了模板页脚的 `PAGE` 域，PDF 却以 `--no-pdf-header-footer` 打印，HTML 只有一个静态页脚占位，三条文档通道里有两条没有页码。

同一个默认缺口让 CNIPA 单幅附图不编号：`office-profile.ts` 给三个法域都设了 `captionOnlyWhenMultiple`，而说明书始终把第一幅写成「图1」。未传 `target_office` 的申请既没有目标附图页，也没有图号，成文门禁拿不到任何图号证据。

## 提案

页码改为文档属性。任何法域、任何格式的附图图片都不画页码。DOCX 与 PDF 承担逐页页码；HTML 作为预览件显示总页数，打印时隐藏，因为浏览器打印引擎不提供逐页计数。

`patent-tools` 配置新增 `figureTargetOffice`，缺省 `cnipa`，部署与单次调用都可以用 `none` 退出。CNIPA 单幅附图开始写图号。`sheet_number`、`sheet_index`、`sheet_total`、`sheet_font_mm` 输入保留一个版本作为弃用空操作，传值时给出 warning；弃用窗口内 `SubmissionLayout.sheetNumber` 返回空串并标 `@deprecated`。

三条产品约束约束这次改动：

- 只按中国专利实践验收；美国与 PCT 保留为参考能力。
- 附图图片不承载页码；DOCX 与 PDF 承担逐页页码，HTML 只报总页数。
- 附图引线不得交叉，并且交叉必须可复核。

## 备选方案

**继续把页码画进图片。** 拒绝：图片复用到合并申请文件后会带上属于另一份文件的页码，四件已交案已经在手工删除。

**PDF 用「第N页 共M页」。** 首个版本拒绝：需要嵌入中文字体。数字式 `N/M` 跨平台稳定；中文文风留作后续选项。

**用 JavaScript 给 HTML 分页。** 拒绝：浏览器分页不可复现，`@page` 也不能计页。HTML 保持预览件，逐页页码由 PDF/DOCX 提供权威值。

**默认不做落版。** 拒绝：会保留今天缺图号的路径。需要紧致图形的调用方仍可用 `none`。

## 验收标准

- 三个法域生成的 SVG 都不含 `data-dsh-role="sheet-number"` 元素，也不含页码绘制调用。
- DOCX 每个节的有效默认页脚含 `PAGE` 域；PDF 每页有一枚盖章页码；HTML 显示 PDF 回填的总页数。
- CNIPA 单幅与多幅 SVG 都含「图1」或「图N」；`generate_structure_figure` 走同一图号规则。
- 传弃用页码参数时出现 warning，且 `layout.sheetNumber === ''`。

## 风险

`pdf-lib` 必须先通过 ESM、源码启动、CI 与原子写检查，PR-1 才能依赖它；评审不通过时 PDF 退化为无页码，需要产品签字。默认目标法域会改变每张生成图的画布与图号，快照和升级指南随 PR-3 一起走。图号证据必须在 Inkscape 文字转路径后通过 `<metadata data-dsh-caption>` 保留，这是成文门禁最大的失败模式。
