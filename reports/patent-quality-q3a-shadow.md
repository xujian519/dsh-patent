# 专利质量共性问题治理 — Q3a 落版与 shadow 度量报告

- 日期：2026-12-16（Asia/Shanghai）
- 方案：`.agents/plans/2026-12-16-patent-quality-common-issues-plan.md`（v3）
- 范围：真实夹具 SVG 与合成边界样本的 `build_patent_filing` 落版度量；只记录，不新增 formal 阻断
- 夹具：`scripts/fixtures/patent-defect-corpus/cases/`（Q0）

## 一、度量口径

- 摘要附图节使用 40×60 mm 版心内等比适配；说明书附图节保持模板图宽 14.5 cm。两者均不拉伸改变宽高比。
- `placedScale = placedWidthMm / sourceWidthMm`；`sourceWidthMm` 取源 SVG 视口宽，位图取 72 dpi 下的物理宽。
- `paperFontSizeMm` 优先取源旁 `figure-input.json` 的生成侧字号并乘源布局缩放与 `placedScale`；无元数据时从源 SVG 正文 `<text>` 的 `font-size` 连同累计变换量测后乘 `placedScale`；两者均不可得时为 `not-measured`。
- `paperCharHeightMm` 只允许来自文字或路径轮廓的实际测量；Q3a 未实现轮廓字高测量，本报告全部为 `not-measured`，不以字号乘比例冒充字高。
- 部署 shadow 阈值 `figureAbstractMinFontSizeMm` 默认 1.0 mm；产品内 `shadow.status` 只区分相对阈值的 `below-minimum` / `ok` / `not-measured`。下表另按 D2 的 1.0–1.5 mm 提示带标注。

## 二、真实夹具 SVG（摘要附图 40×60 mm）

| 夹具 | `<text>` 数 | 源视口 (mm) | 入文宽×高 (mm) | placedScale | paperFontSizeMm | 字号来源 | paperCharHeightMm | D2 分带 |
|---|---:|---|---|---:|---:|---|---|---|
| `03-fig1.svg` | 10 | 210×297 | 40×56.5743 | 0.190476 | 1.1429 | `svg-text` | `not-measured` | 1.0–1.5 mm 提示带 |
| `03-fig2.svg` | 13 | 210×297 | 40×56.5743 | 0.190476 | 0.8571 | `svg-text` | `not-measured` | 低于 1.0 mm |
| `03-fig3.svg` | 7 | 210×297 | 40×56.5743 | 0.190476 | 0.8571 | `svg-text` | `not-measured` | 低于 1.0 mm |
| `hongjiang-fig1.svg` | 11 | 210×297 | 40×56.5743 | 0.190476 | 1.0269 | `svg-text` | `not-measured` | 1.0–1.5 mm 提示带 |
| `um005-fig1.svg`（路径轮廓） | 0 | 210×297 | 40×56.5743 | 0.190476 | `not-measured` | `not-measured` | `not-measured` | 未量测 |

真实夹具可量测样本分布：2 件低于 1.0 mm、2 件处于 1.0–1.5 mm 提示带、0 件达到 1.5 mm；1 件转路径且无源旁元数据为未量测。三张 03 夹具与泓江夹具的说明书附图节入文宽均为 145 mm，对应 `paperFontSizeMm` 分别为 4.1429、3.1071、3.1071、3.7224 mm，均高于 1.0 mm。

## 三、合成边界样本（摘要附图 40×60 mm）

| 样本 | 构造 | 源类型 | paperFontSizeMm | 字号来源 | shadow.status | 结论 |
|---|---|---|---:|---|---|---|
| `below-1.0` | 210 mm 页内 `font-size=4.5` | SVG | 0.8571 | `svg-text` | `below-minimum` | 低于阈值 |
| `at-1.0` | `font-size=5.25` | SVG | 1.0000 | `svg-text` | `ok` | 恰好达到阈值 |
| `band-1.0-to-1.5` | `font-size=7` | SVG | 1.3333 | `svg-text` | `ok` | 提示带内 |
| `at-1.5` | `font-size=7.875` | SVG | 1.5000 | `svg-text` | `ok` | 提示带上界 |
| `above-1.5` | `font-size=8.5` | SVG | 1.6190 | `svg-text` | `ok` | 高于提示带 |
| `scaled-text-at-1.0` | 外层 `scale(0.5)` + `font-size=10.5` | SVG | 1.0000 | `svg-text` | `ok` | 累计变换已计入 |
| `outlined-no-metadata` | 仅 `<path>`，无 `figure-input.json` | SVG | 未量测 | `not-measured` | `not-measured` | 转路径且无元数据 |
| `outlined-with-metadata` | 仅 `<path>` + `label_font_size_mm=7`、布局 `scale(0.75)` | SVG | 1.0000 | `figure-input-json` | `ok` | 生成侧元数据路径 |
| `raster` | 100×150 px 位图 | 位图 | 未量测 | `not-measured` | `not-measured` | 位图无字号元数据 |
| 混合来源（真实 `hongjiang-fig1` 有 `<text>`） | 无源旁 sidecar，回退 `svg-text` | SVG | 1.0269 | `svg-text` | `ok` | 字号来源可区分 |

## 四、误报与缺口观察

- `<text>` 路径量测依赖显式 `font-size` 与可解析的 translate/scale/rotate/matrix 变换；CSS 类字号、相对单位、`<tspan>` 位移或未知变换不会进入量测，可能漏报，因此未量测状态不能当通过。
- 路径轮廓且仅有旧式 `figure-input.json` 时，本实现以源图首个绘图元素的累计缩放估算生成侧字号到源根坐标的换算；该启发式对现有生成器落版页有效，但未覆盖任意外部 SVG，Q3b 前需用更多真实路径图核对。
- 位图与无元数据路径图当前无法得到字号或字高；`verify_patent_figure` 对 `textCount=0` 且无源旁元数据的图补充 advisory `not-measured`，不参与 pdir/basic 聚合阻断。
- 本报告未完成打印样张评审，Q3b 不得据此启用 formal enforce。

## 五、Q3b 校准所需后续输入

- 打印样张：至少覆盖低于 1.0 mm、1.0–1.5 mm、达到 1.5 mm、转路径且有元数据、位图五类，人工确认缩小到 40×60 mm 后的可辨性。
- 真实案卷扩充：补充带 `figure-input.json` 的路径轮廓 SVG、不同页幅/变换的 SVG 与带 DPI 的位图，核对来源摘要与 `placedScale`。
- 若未来启用 `paperCharHeightMm` 阈值，需先实现独立的文字/路径轮廓量测与校准，不能复用本报告的 `paperFontSizeMm` 分布代替。
