# Q3b 摘要附图纸面字号打印样张评审数据

- 日期：2026-12-17（Asia/Shanghai）
- 数据来源：对 `samples/` 与真实夹具逐张调用真实 `build_patent_filing` 引擎得到的 `figureMetrics`；所有样本均作为摘要附图（40×60 mm 版心）落版。
- 阈值：默认 `figureAbstractMinFontSizeMm = 1.0` mm；`below-minimum`/`not-measured` 在 formal 档拒绝，`ok` 放行；review 档只写入 warnings。
- 说明：`outlined-with-metadata.svg` 旁有 `outlined-with-metadata.figure-input.json`（`label_font_size_mm = 7`，首个绘图元素 `scale(0.75)`），`fontSizeSource = figure-input-json`；`outlined-no-metadata.svg` 为同一路径轮廓但缺少 sidecar，`not-measured`。
- 扩充覆盖：`wide-page-297x420.svg`（不同页幅、`placedScale=0.13468`）、`rotated-text.svg`（rotate 变换）、`raster-72dpi.png` 与 `raster-150dpi.png`（DPI/物理尺寸不同）。

| 样本 | 源类型 | 源尺寸 (mm) | 入文尺寸 (mm) | placedScale | paperFontSizeMm | 字号来源 | 生成元数据 | 线索 | shadow.status |
|---|---|---|---:|---:|---:|---|---|---|---|
| `below-1.0` | svg | 210×297 | 40×56.5743 | 0.190476 | 0.8571 | `svg-text` | False | text 3 | `below-minimum` |
| `at-1.0` | svg | 210×297 | 40×56.5743 | 0.190476 | 1 | `svg-text` | False | text 3 | `ok` |
| `band-1.0-to-1.5` | svg | 210×297 | 40×56.5743 | 0.190476 | 1.3333 | `svg-text` | False | text 3 | `ok` |
| `at-1.5` | svg | 210×297 | 40×56.5743 | 0.190476 | 1.5 | `svg-text` | False | text 3 | `ok` |
| `above-1.5` | svg | 210×297 | 40×56.5743 | 0.190476 | 1.619 | `svg-text` | False | text 3 | `ok` |
| `scaled-text-at-1.0` | svg | 210×297 | 40×56.5743 | 0.190476 | 1 | `svg-text` | False | text 3 | `ok` |
| `wide-page-297x420` | svg | 297×420 | 40×56.5628 | 0.13468 | 1.2121 | `svg-text` | False | text 3 | `ok` |
| `rotated-text` | svg | 210×297 | 40×56.5743 | 0.190476 | 1.2 | `svg-text` | False | text 3 | `ok` |
| `outlined-with-metadata` | svg | 210×297 | 40×56.5743 | 0.190476 | 1 | `figure-input-json` | True | text 0 | `ok` |
| `outlined-no-metadata` | svg | 210×297 | 40×56.5743 | 0.190476 | 未量测 | `not-measured` | False | text 0 | `not-measured` |
| `raster-72dpi` | raster | 35.27777777777778×52.916666666666664 | 40×60 | 1.133858 | 未量测 | `not-measured` | False | dpi 72 | `not-measured` |
| `raster-150dpi` | raster | 50.8×76.2 | 40×60 | 0.787402 | 未量测 | `not-measured` | False | dpi 150 | `not-measured` |
| `real-03-fig1` | svg | 210×297 | 40×56.5743 | 0.190476 | 1.1429 | `svg-text` | False | text 10 | `ok` |
| `real-03-fig2` | svg | 210×297 | 40×56.5743 | 0.190476 | 0.8571 | `svg-text` | False | text 13 | `below-minimum` |
| `real-03-fig3` | svg | 210×297 | 40×56.5743 | 0.190476 | 0.8571 | `svg-text` | False | text 7 | `below-minimum` |
| `real-hongjiang-fig1` | svg | 210×297 | 40×56.5743 | 0.190476 | 1.0269 | `svg-text` | False | text 11 | `ok` |
| `real-um005-fig1` | svg | 210×297 | 40×56.5743 | 0.190476 | 未量测 | `not-measured` | False | text 0 | `not-measured` |
