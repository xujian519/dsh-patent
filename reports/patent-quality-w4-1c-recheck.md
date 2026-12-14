# W4-1c 回源核对（图种、提交页与 render-check）

- 日期：2026-12-15
- 基线：`origin/master`（2026-12-15，含 #1189 规划、W4-1a #1194、W4-1b #1192）
- 范围：原第 24 批的 `G-W5R1-S3`（8 条）与 `G-W5R2-U3`（7 条），共 15 条
- 方法：逐条在当前树核对源码与测试，不以注释承诺或旧记录结论为准；先复现疑点，再修源码并按规范补测试

## 1. 结论

- `G-W5R1-S3` 8 条：回源时 5 条已由 2026-12-10 的渲染复核门禁修复批次（strict 未评估拒绝、退化图元记账、两两比较上限、单幅缩小警告）与后续 `assertRangeCovers` / 拼版纸面净距接线修复；3 条仍有真实缺口（剖面线分组按 hatch 参数派生、中心线未退出剖面线识别、`geometryOf` 对缺 `d` 的 `<path>` 仍静默丢弃），另有 `render-check-gate` 的 `pageScale` 分支仍无生产调用方。本批全部修复或清理。
- `G-W5R2-U3` 7 条：回源时 4 条已修（plot 越界用例、单页缩放过小用例、spacing 下界用例、三处整模块 mock 的遗留范围）；3 条仍需本批处理（同参数分组被钉成材料分组、四态优先级缺组合用例、baseline `not_applicable` 对未声明外部依赖的用例也静默跳过）。另将三处基于「实例不保留 code」的错误记录整模块 mock 改回直接断言 `error.code`。
- W4-1c 的 15 条名义条目现已全部闭合，无 `deferred` 或「前提不成立」条目。

## 2. 逐条状态

### 2.1 S3 图种、提交页与 render-check（8 条）

| 编号 | 发现 | 回源状态 | 证据（当前树） | 本批处理 |
|---|---|---|---|---|
| W4-1c-01 | strict 门禁对 `not_assessed` 放行且状态不入账 | fixed | `render-check-gate.ts:141-174`：strict 对 `failed` 与 `not_assessed` 都拒绝交付；`not_assessed` 不返回 `checkedSvgSha256`；用例见 `render-check-gate.spec.ts:74-92` | 复核确认，无改动 |
| W4-1c-02 | 剖面线分组按参数值派生，相邻同参数可跳过碰撞判据 | open → fixed | `primitives/section-layout.ts:1108,1126` 的 `hatchGroupOf` 原按 `angle|spacing|direction` 生成跨零件分组号，两个相邻独立零件参数相同即同组，`render-check-findings.ts:797-830` 的 `hatchCollisions` 直接跳过；现按零件下标分组，只把同一零件的轮廓与孔环归为一件，不同零件即使参数相同也各自成组；测试见 `figure-section-diagram.spec.ts:615-660` 与 `figure-render-check.spec.ts:147-158` | 修 `section-layout.ts` 分组与注释；测试改为断言不同零件各占一号并补端到端碰撞用例 |
| W4-1c-03 | `hatchSegments` 与 `hatchCollisions` 输入集不同、中心线未排除 | open（残余）→ fixed | 两处自 2026-12-10 的渲染复核门禁修复批次起共用同一 `hatchLines` 集合；但 `openNonLeader` 仍收入中心线，生成侧 `segmentElement` 也未写中心线角色。现 `section-layout.ts:977-980` 给中心线写 `data-dsh-role="centerline"`，`render-check-element.ts:60,755` 让角色自 `<g>` 继承，`render-check-findings.ts:1245` 把带中心线角色的线段排除在剖面线识别之外；用例见 `figure-render-check.spec.ts` 的「中心线不参与剖面线识别」两条与 `figure-section-diagram.spec.ts:438` | 修 `section-layout.ts`、`render-check-element.ts`、`render-check-scan.ts`、`render-check-findings.ts`；同步基线产物与快照 |
| W4-1c-04 | `geometryOf` 静默丢弃不可解析元素 | open（残余）→ fixed | 2026-12-10 的渲染复核门禁修复批次已为 line/polyline/polygon/rect/circle/ellipse 与不可解析 path 记 `not-measured`；回源发现缺 `d` 的 `<path>` 仍直接 `return NO_GEOMETRY` 无说明。现 `render-check-element.ts:706-709` 记录「`<path>` 缺少 d，该路径的几何未量测」；用例见 `figure-render-check.spec.ts` 的「缺少 d 的 path 记为未量测」 | 修 `render-check-element.ts`；补用例 |
| W4-1c-05 | `outlineOverlaps`/`hatchCollisions` 无 O(n²) 上限 | fixed | 2026-12-10 的渲染复核门禁修复批次新增 `PAIRWISE_OUTLINE_LIMIT = 200`，超限整组跳过并报 `not-measured`（`render-check-findings.ts:148,1302-1306`）；用例 `figure-render-check.spec.ts:618-623` | 复核确认，无改动 |
| W4-1c-06 | plot 不校验数据落在显式轴范围 | fixed | `primitives/plot-layout.ts:178-193,398-399` 的 `assertRangeCovers` 对越界点抛 `invalid_input`；用例 `figure-plot-diagram.spec.ts:302-315` | 复核确认，无改动 |
| W4-1c-07 | 单幅落版缩得过小无警告 | fixed | `submission-page.ts:29,361-363` 的 `MIN_SHEET_SCALE = 0.25` 在单幅页低于 25% 时写入警告；拼版/摘要附图同一阈值见 `submission-sheet.ts:367-369`；用例 `figure-submission.spec.ts:199`、`figure-submission-sheet.spec.ts:180` | 复核确认，无改动 |
| W4-1c-08 | `paperGapMinMm` 与 gate 的 `pageScale` 分支无生产调用方 | open（残余）→ fixed | `paperGapMinMm` 已接线：`wiring.ts:836` 提供 `resolveConfiguredPaperGapMinMm`，`assemble-patent-figures.ts:415` 按目标法域解析并进入 `submission-sheet` 判定；但 `render-check-gate.ts` 的 `pageScale`/`paperLabelGaps` 分支仍无生产调用方。现删除该死分支、`paperLabelGaps` 结果字段与 gate 上的重复再导出；`paperLabelGapMeasurements` 由 `submission-sheet.ts` 与 `figure/checks.ts` 提供，原单元测试迁入 `figure-submission-sheet.spec.ts` | 清理 `render-check-gate.ts` 死 API；删对应 gate 用例并迁移函数用例 |

### 2.2 U3 测试质量 · 图种/render-check（7 条）

| 编号 | 发现 | 回源状态 | 证据（当前树） | 本批处理 |
|---|---|---|---|---|
| W4-1c-09 | 剖面线同参数被钉成材料分组 | open → fixed | `figure-section-diagram.spec.ts:615-660` 原断言两段同参数零件与「缺省+显式等价」都同组，等于把 W4-1c-02 的缺陷钉成契约。现断言不同零件各占一号、同一零件的轮廓与孔环同组，并补端到端复核碰撞用例 | 随 W4-1c-02 改测试 |
| W4-1c-10 | 四态优先级无用例 | open → fixed | `patent-core/tests/figure-status.spec.ts` 有各分支用例，但缺 `failed > not_assessed > not_applicable > passed` 混合组合；`renderCheckReport` 无阻断/未量测/提示并存的优先级用例。现补 `figure-status.spec.ts:60-75` 的组合优先级，以及 `figure-render-check.spec.ts` 的 `renderCheckReport 四态优先级` 两条：阻断级优先于未量测与提示级，提示级与未量测并存为未评估 | 补两组用例 |
| W4-1c-11 | plot 越界无用例 | fixed | `figure-plot-diagram.spec.ts:302-315` 断言 x/y 显式范围未覆盖数据时抛 `invalid_input`，并含非递增/非有限数用例 `:317-331` | 复核确认，无改动 |
| W4-1c-12 | 单页缩放过小无提示 | fixed | 单幅与拼版两条通路均有警告用例：`figure-submission.spec.ts:199`、`figure-submission-sheet.spec.ts:180` | 复核确认，无改动 |
| W4-1c-13 | spacing 下界不可写测试 | fixed | Wave 2 的 `MIN_HATCH_SPACING_MM = 0.01` 与 `MAX_HATCH_LINES` 已落地（`section-layout.ts:269-271,468-475,531-538`）；用例 `figure-section-diagram.spec.ts:323-340` 覆盖 0、负数、NaN、0.001 与过密拒绝 | 复核确认，无改动 |
| W4-1c-14 | 四处基于「实例不保留 code」的整模块 mock | open（残余）→ fixed | `figure-plot-diagram.spec.ts`、`figure-sequence-diagram.spec.ts`、`figure-appearance-view-sheet.spec.ts` 仍 `vi.mock('../src/figure/primitives/vector-figure.ts')` 拦截 `VectorFigureError` 构造以记录 `code`，注释还称实例不保留 `code`（实际已保留）。三处删除整模块 mock，直接断言抛出的 `VectorFigureError.code`/`message`。`figure-delivery.spec.ts` 的模块 mock 用于替换 `insertSvgDocumentTitle` 触发非 `VectorFigureError` 重抛分支，与错误码无关，保留 | 改三份测试，去掉错误记录器与模块 mock |
| W4-1c-15 | baseline `not_applicable` 静默 skip | open → fixed | `figure-baseline.spec.ts:262-267` 原对任何 `not_applicable` 直接 `context.skip`，未核对是否登记了外部工具依赖。现在跳过后必须 `testCase.requires` 存在（清单中仅 `dot-cli-engine` 与 `dot-text-to-path` 声明 `graphviz-cli`/`inkscape`），其余用例返回不适用即断言失败 | 改 `figure-baseline.spec.ts` 跳过前置条件 |

## 3. 本批修改范围

源码与测试：

- `packages/patent/patent-tools/src/figure/primitives/section-layout.ts`：剖面线分组按零件下标（轮廓与孔环同组，不再按 hatch 参数跨零件合并）；中心线线段写出 `data-dsh-role="centerline"`；同步 `SectionPart.hatchSegments` 与 `readProvidedHatchSegments` 的契约文字。
- `packages/patent/patent-tools/src/figure/render-check-element.ts`：`Frame` 增加可继承的 `role`；缺 `d` 的 `<path>` 记 `not-measured`。
- `packages/patent/patent-tools/src/figure/render-check-scan.ts`：新增 `CENTERLINE_ROLE`，图形角色读取自帧（自身声明或祖先 `<g>` 继承）。
- `packages/patent/patent-tools/src/figure/render-check-findings.ts`：剖面线识别排除 `CENTERLINE_ROLE`；同步剖面线分组的 JSDoc。
- `packages/patent/patent-tools/src/figure/render-check-gate.ts`：删除无生产调用方的 `pageScale` 参数、`paperLabelGaps` 结果与重复再导出，修正 strict 抛错文档。
- `packages/patent/patent-tools/src/figure/vector-figure-build.ts`：同步剖面线分组注释。
- 测试：`figure-section-diagram.spec.ts`、`figure-render-check.spec.ts`、`figure-plot-diagram.spec.ts`、`figure-sequence-diagram.spec.ts`、`figure-appearance-view-sheet.spec.ts`、`figure-vector-tool.spec.ts`、`render-check-gate.spec.ts`、`figure-submission-sheet.spec.ts`、`figure-baseline.spec.ts`、`patent-core/tests/figure-status.spec.ts`。
- 冻结产物：`section-complete` 与 `vector-cross-section-complete` 的期望 SVG/摘要（中心线新增角色属性，身份剥离后的 legacy 摘要不变），`figure-render-regression.spec.ts.snap` 同步中心线角色属性。
- `docs/TECH_DEBT.md`：`render-check-findings.ts` 上限 1368 → 1370。

## 4. 剩余范围与已知约束

- W4-1c 15 条已全部闭合，无 `deferred` 或「前提不成立」条目。
- 剖面线分组仍无法表达「同一零件的多个轮廓由不同 `parts` 项给出」：输入没有跨零件材料归属字段，本批按每个 `parts` 项就是一件处理；同一零件的轮廓与孔环天然同组。若后续需要在输入层声明跨 `parts` 同件，应作为显式字段设计，而不是从剖面线参数推断。
- 外部 SVG 若中心线未带 `data-dsh-role="centerline"`，剖面线识别仍只能靠几何推断；工具生成的剖视图、PDIR 与结构线稿中心线均带该角色。
- `figure-delivery.spec.ts` 的 `insertSvgDocumentTitle` 模块 mock 保留，见 W4-1c-14。

## 5. 对台账的影响

- `G-W5R1-S3` 的 8 条全部转 fixed。
- `G-W5R2-U3` 的 7 条全部转 fixed。
- p2-register §8：已修/已闭合 90 → 105，仍 open 估算 390 → 375。
