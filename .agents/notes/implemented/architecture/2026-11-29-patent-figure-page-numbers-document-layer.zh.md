# Agent Note: 专利附图页码移到文档层

Status: implemented

[English](2026-11-29-patent-figure-page-numbers-document-layer.md) | 中文

## 问题

附图工具在给了目标法域时把页码画进每一张 SVG。这个页码属于图片，图片被复用到合并申请文件后，会与文件本身的编页冲突。交付的 DOCX 保留了模板页脚的 `PAGE` 域，PDF 却以 `--no-pdf-header-footer` 打印，HTML 只有一个静态页脚占位，三条文档通道里有两条没有页码。

同一个默认缺口让 CNIPA 单幅附图不编号：`office-profile.ts` 给三个法域都设了 `captionOnlyWhenMultiple`，而说明书始终把第一幅写成「图1」。未传 `target_office` 的申请既没有目标附图页，也没有图号，成文门禁拿不到任何图号证据。

## 决策

页码是文档属性。任何法域、任何格式的附图图片都不画页码。DOCX 与 PDF 承担逐页页码；HTML 作为预览件显示总页数，打印时隐藏，因为浏览器打印引擎不提供逐页计数。

`patent-tools` 配置有 `figureTargetOffice`，缺省 `cnipa`，部署与单次调用都可以用 `none` 退出。CNIPA 单幅附图写图号。`sheet_number`、`sheet_index`、`sheet_total`、`sheet_font_mm` 输入保留一个版本作为弃用空操作，传值时给出 warning；弃用窗口内 `SubmissionLayout.sheetNumber` 返回空串并标 `@deprecated`。

三条产品约束约束这次改动：

- 只按中国专利实践验收；美国与 PCT 保留为参考能力。
- 附图图片不承载页码；DOCX 与 PDF 承担逐页页码，HTML 只报总页数。
- 附图引线不得交叉，并且交叉必须可复核。

成文图号门禁随同一决策落地：`build_patent_filing` 在栅格化之前检查每张 `.svg` 是否有可见的 `data-dsh-role="caption"` 或非空的 `data-dsh-caption` metadata，`figureCaptionGate` 缺省 `warning`。落版页写入该 metadata，Inkscape 丢掉时 `outlineSvgText` 从原图补回，证据因此能穿过文字转路径。实用新型申请通过 `draft.patentType` 拒绝位图附图；可选的 `figureMinStrokeWidthMm` 在线宽按三分之二缩小后低于部署值时报警。

## 备选方案

**继续把页码画进图片。** 拒绝：图片复用到合并申请文件后会带上属于另一份文件的页码，四件已交案已经在手工删除。

**PDF 用「第N页 共M页」。** 首个版本拒绝：需要嵌入中文字体。数字式 `N/M` 跨平台稳定；中文文风留作后续选项。

**用 JavaScript 给 HTML 分页。** 拒绝：浏览器分页不可复现，`@page` 也不能计页。HTML 保持预览件，逐页页码由 PDF/DOCX 提供权威值。

**默认不做落版。** 拒绝：会保留缺图号的路径。需要紧致图形的调用方仍可用 `none`。

## 影响

`pdf-lib` 已评审通过（1.17.1，MIT，兼容 ESM）；PDF 通道给每页盖 `N/M`，HTML 总页数由同一次打印回填。默认目标法域会改变每张生成图的画布与图号，专利会话快照与附图升级指南随之一并更新。弃用页码输入保留一个版本并提示，下一版本删除。

图号门禁买到的是栅格化后唯一还能核验图号的通道；代价是默认档位先给一个版本的 warning，再升为 `error`。调用方声明 `patent_type: utility_model` 后，实用新型照片规则会拒绝存量位图草案；未声明类型的草案仍可成文并带提示。线宽代理默认关闭，部署设置 `figureMinStrokeWidthMm` 后才判。

## 测试

`patent-document/tests/pdf-page-numbers.spec.ts` 钉住盖章页数与失败时原文件不变；`render-patent-document.spec.ts` 钉住 HTML 总页数回填与没有 PDF 时的提示；`patent-filing/tests/figureless-filing-real-engine.e2e.ts` 钉住 DOCX 页脚 `PAGE` 断言。图号证据由 `patent-filing/tests/svg-caption.spec.ts`、成文门禁用例与 Inkscape metadata 补写用例覆盖。无密钥的会话快照通过已发布 profile 回放专利链。
