# Q3b 摘要附图纸面字号打印样张评审包

[English](README.md) | 中文

本目录用于完成 Q3b 合并前置条件中的“打印样张评审”和真实样本扩充核对，不改变代码行为，也不替代人工结论。

## 文件

- `print-proof.pdf`：可直接打印的 A4 样张（2 页，包含 50 mm 打印校验条与 17 个 40×60 mm 摘要附图样张）。打印时选 A4、100% / 实际大小，不要选“适合页面”。
- `print-proof.html`：PDF 的源文件，方便浏览器打开或调整版式。
- `samples/`：合成边界样本与真实路径/位图扩充样本（SVG、PNG、`outlined-with-metadata.figure-input.json`）。
- `metrics.md` / `metrics.json`：逐样本通过真实 `build_patent_filing` 引擎得到的 `figureMetrics`，覆盖 40×60 mm 落版尺寸、`placedScale`、来源摘要、字号来源与 `shadow.status`。
- `review-checklist.md`：打印后记录每张样张可辨性和阈值结论的表格。

## 打印样张覆盖类别

- 低于 1.0 mm：`below-1.0`、真实 `real-03-fig2`、`real-03-fig3`
- 1.0–1.5 mm 提示带 / 恰好 1.0 mm：`at-1.0`、`band-1.0-to-1.5`、`scaled-text-at-1.0`、`wide-page-297x420`、`rotated-text`、`outlined-with-metadata`、真实 `real-03-fig1`、`real-hongjiang-fig1`
- 至少 1.5 mm：`at-1.5`、`above-1.5`
- 转路径：`outlined-with-metadata`（带 sidecar，`figure-input-json`，1.0 mm）、`outlined-no-metadata`（无 sidecar，未量测）、真实 `real-um005-fig1`（未量测）
- 位图：`raster-72dpi`、`raster-150dpi`（均未量测；不同像素/DPI/物理尺寸）

真实夹具引用仓库 `scripts/fixtures/patent-defect-corpus/cases/` 中的现有 SVG；合成样本用于稳定复现边界，不包含真实案卷个人信息。

## 真实案卷扩充核对结果

- `outlined-with-metadata.svg`：首个绘图元素 `scale(0.75)` + `figure-input.json` `label_font_size_mm=7` → `fontSizeSource=figure-input-json`、`paperFontSizeMm=1`、`placedScale=0.190476`、`ok`。
- `wide-page-297x420.svg`：源视口 297×420 mm，`placedWidthMm=40`、`placedHeightMm=56.5628`、`placedScale=0.13468`、`paperFontSizeMm=1.2121`、`ok`。
- `rotated-text.svg`：`rotate(15)` 变换下 `fontSizeSource=svg-text`、`paperFontSizeMm=1.2`、`ok`。
- `raster-72dpi.png` / `raster-150dpi.png`：物理尺寸分别约 35.28×52.92 / 50.8×76.2 mm，落版均填满 40×60 mm（`placedScale` 1.133858 / 0.787402），均 `fontSizeSource=not-measured`、`shadow.status=not-measured`。
- `outlined-no-metadata.svg` 与 `real-um005-fig1.svg`：`text_count=0`、无 sidecar，保持 `not-measured`。

## 完成评审

1. 打印 `print-proof.pdf` 并量取 50 mm 校验条。
2. 按 `review-checklist.md` 勾选并记录每张样张的可辨性，重点确认 1.0 mm 是否可辨、1.0–1.5 mm 是否需要提示、1.5 mm 是否应保持提示带或提升要求。
3. 将评审日期、设备、结论和是否需要调整阈值记录到 `review-checklist.md` 或后续 Q3b 报告中；完成后才能满足 Q3b 的打印样张前置条件。
