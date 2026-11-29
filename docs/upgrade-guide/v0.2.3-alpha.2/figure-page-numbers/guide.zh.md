---
kind: upgrade-guide
description: "附图图片不再绘制页码，页码移到 DOCX/PDF，CNIPA 默认落 A4 并带图号，成文附图核验图号，sheet_number 系列参数进入弃用期。"
---

# 附图页码移到申请文件

[English](guide.md) | 中文

## 变更

`generate_patent_figure`、`generate_structure_figure` 及其面板输出不再把页码画进任何 SVG、PNG 或 PDF。附图图片不再包含 `data-dsh-role="sheet-number"`，「未写页码」警告一并删除。

页码改由申请文件承载。`build_patent_filing` 通过模板页脚的 `PAGE` 域写 DOCX 页码。`render_patent_document` 在 Chrome 渲染后给 PDF 每页盖 `N/M`。HTML 是预览件：显示 PDF 回填的总页数，打印时隐藏该行。

`sheet_number`、`sheet_index`、`sheet_total`、`sheet_font_mm` 保留一个版本。传任一参数会给出弃用 warning，且不改变输出；`SubmissionLayout.sheetNumber` 返回空串并标 `@deprecated`。下一版本删除这些输入。

`figureTargetOffice` 是 `@deepseek-ai/dsh-patent-tools` 的新配置字段，缺省 `cnipa`。未传 `target_office` 的调用现在会落 A4 并写图号。单次调用传 `target_office: 'none'`，或部署设 `figureTargetOffice: none`，可保留不落版的紧致图形。CNIPA 单幅附图现在写「图1」；PCT 与 USPTO 单幅保持不编号。

受影响：依赖未配置附图输出的部署、传页码参数的调用方，以及钉住旧图片字节的快照或黄金产物。

`build_patent_filing` 在栅格化之前逐图核验 `.svg`：图内要有可见的 `<text data-dsh-role="caption">`，或非空的 `data-dsh-caption` metadata。落版页会写这枚 metadata，文字转路径后证据仍在；注释与 `defs`/`symbol`/`clipPath`/`mask` 块里的文字不算。新配置 `figureCaptionGate` 缺省把提示记入成文结果，设为 `error` 则拒绝成文并列出缺证据的图；下一版本缺省改为 `error`。位图无法读取图内文字，未逐图声明时只给提示。`captionInImage` 逐图一个布尔值，供图号无法被检出的源件声明，长度必须等于 `figureFiles`。`verify_patent_filing` 看不到嵌入图片里的图号，成文时的这道门禁是唯一的图号检查。

## 迁移

1. 从附图工具调用中删除 `sheet_number`、`sheet_index`、`sheet_total`、`sheet_font_mm`。页码改为从 DOCX/PDF 读取，不再读 `layout.sheetNumber`。
2. 需要旧紧致画布的调用方，在单次调用传 `target_office: 'none'`，或在 `@deepseek-ai/dsh-patent-tools` 插件配置设 `figureTargetOffice: none`。
3. 不能使用 CNIPA 默认值的部署，显式设置 `figureTargetOffice`。允许值：`cnipa`、`pct`、`uspto`、`none`。
4. 旧快照钉住了页码元素或 CNIPA 单幅缺图号时，按预期重录 SVG 输出。预期差异是 A4 版面与一行图号，不再出现页码文本。
5. 确认：不传 `target_office` 生成一张 CNIPA 附图，SVG 含「图1」且不含 `sheet-number`。生成 DOCX 与 PDF，逐页都有页码；传 `sheet_number: false` 时图片不出现页码。
6. 给缺图号的图补上可见图号或 `data-dsh-caption`，图号无法被检出的源件用 `captionInImage` 声明。图库清理完毕后把 `figureCaptionGate` 设为 `error`。
