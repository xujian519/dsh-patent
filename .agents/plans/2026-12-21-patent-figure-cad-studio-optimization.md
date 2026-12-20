# 专利制图模块吸收 dsh-cad-studio 经验的实施方案

- 日期：2026-12-21
- 版本：1.4（2026-12-21 二次评审修订：P1/P3 纳入 PDIR 正式构建链；轴线中心线增加视图可见性门控；修正重试长度、轴线区间去重与中心线冲突判据；补齐异常隔离、摘要承载与旧基线兼容、P2 取消/路径/路由约束、P4a 已解析图案与流式 stdio、斜圆柱轴长、落版缩放复核与斜视角字段）
- 性质：实施方案（分阶段、可独立回退）。本方案只落文档，实现按阶段另行提交。
- 研究依据：对 `stofone/dsh-cad-studio` v0.50.0（commit `8fa71769010615e0b4dedfcae178d955425ed99a`，MIT）的只读分析，以及本仓 `packages/patent/patent-tools` 制图模块现状对照；外部仓库只作参考，不 vendoring、不作为依赖。
- 上位依据：[专利附图总方案](2026-12-05-patent-figure-program-plan.md)、[附图子系统文档](../../docs/subsystems/patent-figures.md)、[patent-tools README](../../packages/patent/patent-tools/README.md)。
- 硬约束：维持 C1–C9（CNIPA 黑色墨水与无多余注释、阿拉伯数字标号、图号正下方、A4 边距、确定性程序化绘制、证据与成文绑定）；不新增 npm/Python 依赖；除本次明确声明的自动中心线默认行为变化外，其余既有附图的图面渲染默认结果不变（manifest/输出/PDIR 载荷只做加法字段）；不在专利附图中引入图框、标题栏、尺寸标注、BOM、球标或「4×Ø6 通孔」这类文字标注。

## 1. 背景与目标

### 1.1 研究结论摘要

- dsh-cad-studio 路线出图质量高的主因是补齐了「真实 3D 建模入口」与「先看图再交付的预览闭环」，而不是它的出图引擎更强；其 `sheet` 的 HLR 投影、标注避让与工程图排版对专利图有参考价值，但图框/标题栏/尺寸/BOM/球标/文字标注与 CNIPA 说明书附图要求冲突，不能照搬。
- 本仓 `generate_structure_figure` 已经具备专利相关能力：多视图 TechDraw 投影、3D 锚点与自动锚点、逐视图可见性、局部放大、分解图、中心线、隐藏线型、落版、复核、PDIR 与证据链；它只消费已有的 STEP/IGES/BREP，没有上游建模入口，也没有生成后的图像预览闭环。
- 因此本轮优先做三件可独立交付、风险可控的事：结构线稿的圆柱/孔识别与自动中心线（`generate_structure_figure` 与 `build_pdir_figure_artifact` 的 PDIR 正式构建同口径）、SVG 预览闭环、模型预检与 SVG 不变量测试；性能项仅保留 P4a（单进程两阶段完成剖切与全部剖面线组，按 P0 基线与协议 spike 决定），专利域 3D 建模入口按已裁决路线 A 只补工作流文档。

### 1.2 目标

1. 机械/实用新型结构线稿能从模型自动识别通孔、盲孔与轴类圆柱，按视图可见性与需要生成细点划线中心线，减少手工给视图坐标；工具链路与 PDIR 正式构建链路共用同一识别与降级语义。
2. 生成后的 SVG 可以低成本栅格化成 PNG 供模型或人工目检，形成「生成 → 看图 → 修正 → 交付」闭环，且不破坏现有 SVG 交付物。
3. 结构投影前对输入模型做轻量合法性预检，并为结构线稿补齐 SVG 坐标/变换不变量测试，拦住「量测通过但图面错」的回归。
4. 明确记录不照搬项与合规边界，避免把工程图元素带入专利附图。

### 1.3 非目标

- 不移植 dsh-cad-studio 的 `sheet` 图框、标题栏、尺寸标注、BOM 明细表、装配球标、孔文字标注、中文视图名。
- 不替换本地 `TechDraw::DrawViewPart` + `viewPartAsSvg` + `projectPoint` 的投影链路。
- 不引入 dsh-cad-studio 作为包依赖，不复制其源码；如需吸收具体算法，按 MIT 许可保留版权声明并自行重写与测试。
- manifest、工具输出与 PDIR 载荷只做加法字段；自动中心线默认开启，图面会为可见的圆柱特征新增细点划线中心线，提供 Config 与单次关闭开关，受影响基线与升级指南按仓库流程更新。

## 2. 阶段总览与决策门（裁决见 §10）

| 阶段 | 内容 | 预估 | 前置/决策门 | 产物 |
| --- | --- | --- | --- | --- |
| P0 | 对照验证与基线 | 0.5 天 | 无（只读 + 已有工具） | 对照记录与性能基线 |
| P1 | 圆柱/孔识别与自动中心线（默认开启 + Config/单次可关；数据常返回；工具与 PDIR 正式构建同口径） | 3.5–4.5 天 | P0 确认收益方向 | 工具参数、Config 字段、manifest/PDIR 载荷字段、中心线渲染、可见性门控、逐特征冲突降级与测试 |
| P2 | SVG 预览闭环（独立新工具 `preview_patent_figure`，已裁决） | 1–1.5 天 | 独立，可与 P1 并行 | 新工具、Inkscape 端口接线、图片能力门控、路径约束与测试 |
| P3 | 模型预检与 SVG 不变量测试 | 0.5–1 天 | 无 | 预检脚本分支、`modelWarnings`（工具与 PDIR）、不变量测试与变异牙 |
| P4 | 性能项 P4a（单进程两阶段完成剖切+全部剖面线组，携带已解析图案并走流式 stdio；常驻 worker 暂缓） | 2.5–3.5 天（条件） | P0 多 hatch 组基线显示进程开销占比高，且协议与流式 stdio spike 通过 | 两阶段协议、合并脚本、回放与等价性测试；不通过则记录并跳过 |
| P5 | 专利域 3D 建模入口：路线 A（已裁决；路线 B 不立项） | 0.5 天文档 | P0–P3 完成；仅补工作流与技能文档 | 工作流文档与技能指引 |

每个阶段独立提交、可单独回退；P1 与 P2 不互相依赖，可按顺序或并行推进。

## 3. P0：对照验证与基线

### 3.1 目的

确认「dsh-cad-studio + FreeCAD 路线质量更高」的增益来源（建模、预览或排版），并为 P4 采集 FreeCAD 进程耗时基线；不改代码。

### 3.2 做法

- 选样本：复用 `packages/patent/patent-tools/tests/fixtures/structure-bracket.step`、`section-holes-plate.step`，另用 dsh-cad-studio 新建 3 个模型（带孔板+凸台+圆角、轴类/套筒、两件装配）并导出 STEP；P1 另补空心轴/套筒、同轴同径但轴向分离双孔、封闭内腔、沉头孔、台阶轴与斜圆柱夹具，P4a 至少选一个含两种以上 `angle/spacing/direction` 剖面线参数组的剖视样本。
- 对比三路产物：A = `generate_patent_figure` 直绘 SVG（剖视图/外观/框图）；B = dsh-cad-studio 建模 → `cad_studio_export` STEP → 本仓 `generate_structure_figure`；B' = `cad_studio_sheet {frame:false,dims:false,holes:false}`，仅作对照不作提交。
- 指标：`verify_patent_figure` 的发现项与量测值（文字贯穿、净距、引线交叉、叠压、字高、线宽、越界、剖面线冲突）、`delivery_review`、人眼可读性记录、单次投影耗时，以及剖切来源的「1 次 geometry + N 次 hatch」总耗时、进程启动耗时和各阶段耗时；N 必须按实际参数组数记录，不预设 N=1。
- 记录落点：本计划附录或 PR 说明；不新增长期文档。若需要脚本，放 `scripts/` 并遵守脚本门禁。

### 3.3 退出条件

- 形成归因结论；确认 P1/P2 的预期收益。
- 记录 FreeCAD 进程启动、geometry、逐 hatch 组与总耗时；若多次调用下启动时间明显主导总耗时，允许进入 P4a 的两阶段协议 spike，否则跳过 P4a。spike 不能在不复制 TS 图案/区域匹配逻辑的前提下保持语义与错误分类时，同样跳过 P4a。

## 4. P1：圆柱特征识别与自动中心线（结构线稿，含 PDIR 正式构建）

### 4.1 行为契约

- 新增 Config 字段 `structureFigureAutoCenterlines`（boolean，默认 `true`，schema 用 `z.boolean().default(true)`，同 `figureConsistencyEnabled` 口径）与工具输入参数 `auto_centerlines?: boolean`；单次参数覆盖 Config 默认值；默认开启（未传参数且 Config 未关闭时自动画中心线），传 `auto_centerlines: false` 或把 Config 设为 `false` 时关闭，关闭后图面与既有图面一致。`build_pdir_figure_artifact` 用同一解析规则，并把解析后的布尔值写入 PDIR 载荷，使审批与证据绑定该选择。
- 投影时对每个普通视图做圆柱特征识别：完整圆柱面先区分外圆柱与内圆柱，再把外圆柱归为轴类、把内圆柱归为通孔或盲孔，按视图投影给出结构化的 `cylinders[]`。识别数据始终写入 manifest（新渲染的每个普通视图都有 `cylinders` 字段，可能为空数组），与是否画线无关；不改动现有 `anchors`、`parts`、`warnings` 语义。无法可靠分类的圆柱不猜测角色、不生成中心线，写视图 warning。检测逻辑逐面、逐视图异常隔离，任何识别异常只降级为无检测数据并写 warning，不得让整次投影失败。
- 自动中心线只为「该视图中实际有投影几何存在」的特征生成：以 TechDraw 输出的该视图 HLR 片段为准。轴线垂直于视图（圆孔视图）时核对该圆柱端部圆边的投影是否出现在片段中；轴线在视图平面时核对两条圆柱轮廓生成线（轴线两侧各偏半径 r，沿轴向区间）的投影是否都出现在片段中，不能用可能与他人轮廓重叠的端圆投影作判据。任一必需几何在片段中找不到时，跳过该视图的自动中心线并把 `visibleInView` 记为 `false`（特征仍保留 `cylinders[]` 数据）；存在时记 `true`。`show_hidden=false` 时不可见特征的边不在片段中，因此不会在侧视图或不可见位置凭空出现中心线；`show_hidden=true` 时隐藏线进入片段，相应特征可参与自动中心线。
- 当解析后的开关为 `true` 时，对每个满足可见性门控的特征按视图生成中心线段，复用现有细点划线渲染追加到视图 SVG；不输出任何文字标注（禁止 `4×Ø6 通孔` 一类文本）。冲突处理只自动降级自动中心线，不改变调用方显式提供的手工中心线。
- 工具结果新增可选字段 `cylinderSummary`：仅当本次渲染的 manifest 中至少一个视图带 `cylinders` 字段时给出，内容是跨视图按物理特征几何去重的通孔/盲孔/轴数量、不同直径列表、解析后的 `autoCenterlines` 以及 `drawn`/`skipped`/`retried` 组数（不写进图面）；旧录制 manifest 没有 `cylinders` 时不写该字段，保证旧 baseline/receipt 的 canonical 值逐字节不变。`renderStructureResult` 按 `value.cylinderSummary` 输出一行识别摘要；关闭画线且检测到特征时提示「检测到 N 个圆柱特征，未开启自动中心线」。
- 识别只作用于普通投影视图；`exploded` 分解图、`details` 局部放大视图与 `iso` 斜视图首版不画自动中心线（在说明与警告中写明），目录批量逐模型同样适用；iso 仍返回识别数据。PDIR 正式构建（`build_pdir_figure_artifact` → `freecad-pdir.ts`）使用同一套识别、可见性门控、去重与冲突降级语义；旧 PDIR 载荷缺 `autoCenterlines` 时按 `false` 保持历史行为，新构建总是写入解析后的布尔值。
- 默认开启的风险控制见 §4.5：严格圆柱判据与精确轴长、径向内外材料采样、按所属零件判定通孔、带轴向区间的特征去重与按共线/同心分组的独立显示去重、视图可见性门控、检测异常隔离、逐特征冲突缩短/跳过并告警、复用键版本化、冻结基线保护、单次与部署两级关闭开关。

### 4.2 Python 侧实现（`freecad-structure-script.py`）

- 在 [freecad-structure-script.py](../../packages/patent/patent-tools/src/figure/freecad-structure-script.py) 增加 `detect_cylinders(shapes, view, view_name, center, project_point)`，在 `build_view_svg` 内调用并把结果写入该视图 meta/manifest。整个调用与每个面的处理各自包在 `try/except Exception` 内：单面异常跳过该面并累计一条视图 warning（同类原因合并计数），整个识别异常则写一条视图 warning、该视图 `cylinders` 记为 `[]` 后继续出图，绝不让检测异常走脚本顶层 traceback 退出。
- 遍历每个 `shapes[i].Faces`，`face.Surface.__class__.__name__ == "Cylinder"` 且半径 `r > 1e-6` 的候选留给后续判定。
- 完整圆柱判据：不用轴对齐的 `face.BoundBox` 沿轴投影（斜圆柱会被过估计而误拒），改用 `face.Vertexes` 与 `face.OuterWire` 各边离散点投影到单位轴求精确轴向区间 `[tMin, tMax]` 与轴长 `h = tMax - tMin`；比较 `abs(face.Area - 2*pi*r*h) <= 1e-3 * (2*pi*r*h)`，排除圆角柱面片与 `isUClosed()` 假阳性。同时保存轴向区间，不只保存长度。纵向被拆成半圆柱面的场景无法通过面积判据，按保守漏检处理并记入已知限制，不做半面拼接。
- 内外圆柱判据：在圆柱面参数域中点取面上点 `p_face`，计算其到轴线的单位径向向量 `u`，以 `max(0.001, min(0.05, r*0.001))` mm 为径向采样距离，分别检查 `p_face ± u*distance`，统一使用本文件已有的 `point_strictly_inside(shape, point)`（约 822 行，已处理边界面误判）。仅轴内侧有材料 → 外圆柱/`shaft`；仅轴外侧有材料 → 内圆柱，继续判通孔/盲孔；两侧都有或都没有材料 → 视为歧义，跳过该面并写 warning，禁止再仅凭轴线是否为空把外圆柱猜成孔。
- 通孔/盲孔判据：只对所属零件自身 shape 采样，不看其他零件。以圆柱面的轴向区间为基准，分别向所属零件 `BoundBox` 的两端外扩 0.5 mm，在区间外两侧各取 21–33 个采样点；两侧都无材料 → `through_hole`，恰好一侧有材料 → `blind_hole`，两侧都有材料 → 封闭内腔或复杂相交，跳过并写 warning。装配体逐件独立判定，视图层再合并显示。沉头孔的大径段沿轴线继续通入小径通孔，两侧采样会判为 `through_hole`；大小径作为不同半径特征分别进入 `cylinders[]` 与摘要，视图层只画一组中心线，角色语义按「沿轴线是否贯通材料」记入已知限制与测试。
- 特征级去重：仅在同一 `model` 内，按无向同轴（轴向量同向/反向，平行度 `abs(dot) >= 0.999999`）、轴线距离 < 0.01 mm、半径差 < 0.01 mm 且轴向区间重叠或间隙 ≤ 0.01 mm 合并；合并时取区间并集。同轴同径但轴向分离的孔必须保留为两个物理特征。同轴不同半径的沉头孔、衬套、台阶孔不做特征级合并，留待视图显示去重。
- 视图映射与可见性门控：先把 `axis` 与 `view_dir` 都归一化，再计算点积。圆孔判据 `abs(axis · view_dir) >= 0.999`，中心用现有 `project_point` 转到画布帧（与 manifest `bbox`/`anchors.point2d` 同帧），直径 `2*r`；轴在视图平面（`abs(axis · view_dir) <= 0.05`）时记录轴投影方向 `axis2d`；其余斜视角只给 `center2d` 与 `axis2d`，不自动生成中心线。可见性门控复用本文件把几何投影到画布帧的现有能力（`view.projectPoint` 与片段路径/线段采样比对，容差 0.5 mm，同 `EDGE_OWNER_TOLERANCE` 量级）：圆孔视图核对该圆柱端部圆边（圆上 16–32 个采样点）在片段中有对应投影几何；轴在视图平面时构造两条轮廓生成线 `center3d + axis*t ± r * normalize(axis × view_dir)`（t 覆盖轴向区间，每条 16–32 个采样点），要求两条线都在片段中有对应投影，避免把与板边重合的端圆投影误判为可见。满足条件记 `visibleInView=true` 并生成候选，否则记 `false` 且不生成该视图候选（不写 warning）；`show_hidden=true` 时隐藏边进入片段，规则相同。`iso`、`exploded`、`details` 无论点积结果如何都不自动生成中心线。
- 中心线段候选：圆孔画十字两条细点划线，初始半长 `max(radius + 4.0, 4.0)` mm，冲突重试半长 `radius + 2.0` mm；轴线初始把投影轴线段两端各延长 3.0 mm，冲突重试各延长 1.0 mm。均输出为画布帧 `{from:[x,y], to:[x,y]}`，并保留所属物理特征标识供逐组降级。坐标随 `SCALE` 的口径沿用现有脚本（片段坐标不随 `DrawViewPart.Scale` 变化，画布帧与 manifest 同帧）。重试候选与初始候选相同则直接按重试失败处理，不重复检查。
- 视图显示去重（在特征级去重之后单独执行）：圆孔按 `center2d`（距离 < 0.01 mm）分组成一组，组内取最大半径计算唯一一组中心十字长度，同一 `center2d` 的沉头孔/衬套/台阶孔只显示一组十字；轴线按无向共线分组（方向一致、垂直偏移 < 0.01 mm），把组内各特征的轴向投影区间求并集（含端点延长前的并集），只生成一条覆盖最外跨度的轴线中心线，避免多层/装配叠层出现共线重叠点划线。同轴多层圆柱只显示一条中心十字/轴线，但 manifest 仍保留各物理特征与各自 `center2d`/`axis2d`。
- 在脚本 payload 中传入 `detectCylinders` 与解析后的 `autoCenterlines`；脚本用 `PARAMS.get("detectCylinders", False)`，直接调用脚本的旧调用方默认不检测，`generate_structure_figure` 与 PDIR 两条链路都显式传 `detectCylinders: true`（配合识别版本常量 `cylinderDetection: 2`，默认开启属于图面行为变化）。首版识别与中心线候选始终计算并写入 manifest，是否画线由 TS 后处理按解析后的开关决定，脚本层参数留作后续脚本内画线扩展。
- 在 [freecad-structure-script.ts](../../packages/patent/patent-tools/src/figure/freecad-structure-script.ts) 的 `StructureScriptParams` 增加 `autoCenterlines?: boolean` 与 `detectCylinders?: boolean`，构建 payload 时传入并写进 `ScriptPayload`；更新 JSDoc；不要接触 FreeCAD 的单测仍需可跑。`StructureRenderSpec` 已继承 `StructureScriptParams` 且 `renderStructureViews` 已把 spec 原样交给 `buildStructureScript`，不在这两处重复定义或透传字段。

### 4.3 TypeScript 与契约变更

- [structure-types.ts](../../packages/patent/patent-tools/src/tool/structure-types.ts)：
  - 新增 `StructureManifestCylinder = { featureId: string, model: number | null, role: 'through_hole' | 'blind_hole' | 'shaft', axis: number[], center3d: number[], diameter: number, axialLength: number, axialRange: [number, number], center2d: number[] | null, axis2d: number[] | null, centerlines: { from: number[], to: number[] }[], retryCenterlines: { from: number[], to: number[] }[], visibleInView?: boolean }`。`axis` 为单位向量，`axialRange` 是以 `center3d` 为原点、沿 `axis` 的相对标量区间，`axis2d` 是画布帧的轴方向（退化时 `null`），`featureId` 只用于视图内分组与告警，不代替跨视图几何去重。
  - `StructureManifestView` 增加可选 `cylinders?: StructureManifestCylinder[]`；同步 `STRUCTURE_MANIFEST_VIEW_SCHEMA`（`additionalProperties: false`）与输出 schema；`StructureManifest` 顶层可选增加 `modelWarnings?: string[]`（P3 使用）。
  - `GenerateStructureFigureInput` 增加 `auto_centerlines?: boolean`；`GenerateStructureFigureDeps` 增加 `defaultAutoCenterlines?: boolean`（Config 注入）。
  - `STRUCTURE_FIGURE_OUTPUT_SCHEMA` 增加可选 `cylinderSummary = { autoCenterlines: boolean, throughHoles: number, blindHoles: number, shafts: number, diameters: number[], drawn: number, skipped: number, retried: number }`；执行期仅当至少一个视图含 `cylinders` 字段时写入。
- [config.ts](../../packages/patent/patent-tools/src/config.ts) 新增 `structureFigureAutoCenterlines: z.boolean().default(true)`；wiring 注入为 `GenerateStructureFigureDeps.defaultAutoCenterlines` 与 `build_pdir_figure_artifact` 的同名默认；README 配置表同步。
- [structure-model.ts](../../packages/patent/patent-tools/src/tool/structure-model.ts) 的 `readManifest` 在需要时补 `cylinders`/`modelWarnings` 校验（`axis2d`、`axialRange`、初始/重试线段、`featureId`、`visibleInView`、`model` 下标范围）；保持旧 manifest 可读（缺省字段）。
- [structure-render.ts](../../packages/patent/patent-tools/src/tool/structure-render.ts) 与新的共享模块（例如 `figure/structure-auto-centerlines.ts`）：
  - `StructureRun` 增加 `autoCenterlines: boolean`，由 `resolveStructureRun` 归一为 `input.auto_centerlines ?? deps.defaultAutoCenterlines ?? true`（schema 已约束 boolean，仍按模型实参边界复核）。
  - `renderStructureFigures` 在现有 `run.deps.render({...})` 调用中显式补传 `autoCenterlines: run.autoCenterlines` 与 `detectCylinders: true`；这是解析结果进入 FreeCAD payload 的实际调用点，不能只改 `StructureScriptParams`。
  - 新增共享纯函数（例如 `resolveAutoViewCenterlines(svg, view, manualCenterlines, autoCenterlines, warnings, options)`）：先以手工中心线建立基准 SVG，再完成视图显示去重、逐组初始/重试/跳过与冲突复核，返回改写后的 SVG、已接受的自动中心线段、统计（`drawn`/`skipped`/`retried`）与警告；工具路径的 `applyViewCenterlines` 用返回的 SVG 写文件，PDIR 路径用已接受线段生成 PDIR-G 图元，保证同一视觉与降级结果。
  - `applyViewCenterlines` 的入参增加 `warnings: string[]` 并改为调用共享函数：先追加手工 `run.centerlines`，再处理 `run.autoCenterlines === true` 时的自动候选；最终仍调用现有 `applyStructureCenterlines`（[structure-svg-postprocess.ts](../../packages/patent/patent-tools/src/figure/structure-svg-postprocess.ts) 约 144 行）画细点划线。调用点 `generate-structure-figure.ts` 的 `applyViewCenterlines` 调用同步传入 `warnings` 并收集统计。
  - 自动摘要跨视图按 `figureNumber + modelPath/model`、无向轴线、`center3d`、轴向区间与直径的几何容差去重，不能用 `featureId` 字符串拼接或简单累加各视图数量；同一视图先复用特征级去重结果，目录批量不同 figure/modelPath 不得因局部 model 下标相同而互相合并；仅当至少一个视图带 `cylinders` 时给出 `cylinderSummary`。
  - 对分解图/放大视图/iso 不追加自动中心线；新脚本在 iso 上仍返回 `cylinders[]`。
- PDIR 正式构建链路同步（`build_pdir_figure_artifact` → `pdir/electrical-mechanical.ts` → `freecad-pdir.ts`）：
  - `ProjectionPayloadSemantics`（[payload-electrical-mechanical.ts](../../packages/patent/patent-tools/src/figure/pdir/payload-electrical-mechanical.ts)）增加可选 `autoCenterlines?: boolean`；`readProjection` 读取可选 `auto_centerlines` boolean（模型输入边界校验）；`build_pdir_figure_artifact` 在调用编译前按 `input.auto_centerlines ?? Config.structureFigureAutoCenterlines ?? true` 解析并把解析值交给编译器，`compileProjection` 总是把显式布尔值写入结构/装配载荷；缺字段的旧输入/旧载荷在 `solveFreeCadProjection` 中按 `false` 保持历史行为，新构建总是写入显式 true/false；roundtrip 输出 `auto_centerlines`。
  - `solveFreeCadProjection`（[freecad-pdir.ts](../../packages/patent/patent-tools/src/figure/freecad-pdir.ts)）构造 `StructureRenderSpec` 时补传 `autoCenterlines: payload.autoCenterlines === true` 与 `detectCylinders: true`；读取每个视图 SVG 后调用共享 `resolveAutoViewCenterlines`（传入该视图手工中心线与 `payload.autoCenterlines`），把返回的已接受自动线段按现有手工中心线方式生成 `role: 'centerline'`、细线、`dash-dot`、归属视图的 PDIR-G 线段，不把自动中心线 SVG 交给 `parseViewSvg`（该解析器当前不继承 `<g data-dsh-role>`，未知角色仍 fail-loud，保持不变）；`manifest.modelWarnings` 并入 PDIR 警告；新 `cylinders` manifest 字段在 `parseManifest` 中按可选字段解析/校验，旧 manifest 缺省仍可读。
  - PDIR 载荷编译/求解测试（`figure-freecad-pdir.spec.ts`、`figure-freecad-pdir-real.spec.ts`、`figure-pdir-electrical-mechanical.spec.ts` 及 artifact 工具测试）同步覆盖默认开启、`auto_centerlines:false`、旧载荷缺字段保持不出线、PDIR-G 含中心线图元与证据/审批摘要更新。
- [generate-structure-figure.ts](../../packages/patent/patent-tools/src/tool/generate-structure-figure.ts)：
  - parameters 增加 `auto_centerlines`（描述写明缺省取部署配置 `structureFigureAutoCenterlines`，默认开启，传 `false` 关闭），DESCRIPTION 说明「识别通孔/盲孔/轴并输出结构化数据；仅为当前视图可见特征自动画中心线，不输出文字标注」。
  - `structureReuseKey` 增加解析后的 `autoCenterlines` 与圆柱识别版本常量（例如 `cylinderDetection: 2`，默认开启属于图面行为变化，必须让旧收据失效），保证旧复用收据失效，避免命中旧结果缺 `cylinders` 字段或旧图面。
  - `renderStructureResult` 按 `value.cylinderSummary` 附一行识别摘要（数量与直径，不写进图面；关闭画线时提示已检测到但未画中心线；旧 manifest 无检测数据时不显示）；如果共享统计需要在 render 中用，只从 canonical `value` 读取，不依赖 render 的 `args`。
- 冲突判据扩展（[render-check-findings.ts](../../packages/patent/patent-tools/src/figure/render-check-findings.ts) 与 [render-check-scan.ts](../../packages/patent/patent-tools/src/figure/render-check-scan.ts)）：复用现有 `scanSvg` 的 role 识别（不新建解析器）增加两项角色感知判据：`centerline-crosses-leader`（`data-dsh-role="centerline"` 线段与引线/端子相交或贴入端子外框）与 `centerline-overlap`（中心线与其它非中心线描边线段共线重叠，不依赖点划签名阈值）；两种判据同时进入 `render-check-findings.ts` 的 finding 列表、`render-finding.ts` 的 code 联合类型与 `review/figure-findings.ts` 的规则映射，`verify_patent_figure` 文档与测试同步。`element-overlap` 只判闭合轮廓，不作为中心线冲突判据。
- 合规：自动中心线只产生 `data-dsh-role="centerline"` 的细点划线，不产生文字；`verify_patent_figure` 的线型/净距/叠压量测照常覆盖；默认开启；部署可经 Config 设为 `false` 全局关闭，单次调用 `auto_centerlines: false` 可覆盖。

### 4.4 测试与验收

- 单测（无 FreeCAD）：
  - `figure-freecad-structure-script.spec.ts`：payload 含 `autoCenterlines`、`detectCylinders` 往返；缺省时脚本 `detectCylinders` 为 false；`freecad-structure-script.ts` 构建参数校验；`renderStructureFigures` 的 fake render port 断言实际收到这两个字段。
  - 新增或扩展 TS 共享逻辑单测（用注入 manifest 构造 `cylinders[]`）：自动中心线与手工中心线合并、圆孔同心取最大半径、轴线共线区间并集去重、默认开启时画线、`auto_centerlines:false` 不画线、分解图/放大图/iso 不画线、`visibleInView=false` 或无候选不画线；识别数据在开关关闭时仍进入结果与摘要；无 `cylinders` 字段的旧 manifest 不产生 `cylinderSummary` 且 canonical 结果与旧基线一致。
  - 去重单测：同轴同径且区间相接的拆面合并；同轴同径但区间分离的两个孔不合并；同轴不同半径保留两个物理特征但只显示一条中心线（圆孔取最大半径、轴线区间取并集）；多视图摘要只计一个物理特征；装配体叠层/台阶轴共线区间合并。
  - 冲突单测：fake/真实 SVG 分别覆盖初始候选无冲突、初始冲突而重试成功（使用 `r >= 1` 的常规半径保证初始与重试长度不同）、重试仍冲突而跳过、手工中心线不被自动降级、既有 finding 不被误算为本次新增冲突（含多重集计数）；新增 `centerline-crosses-leader` 与 `centerline-overlap` 触发与不误报测试（普通圆孔中心线穿过圆轮廓不算冲突）；warning 含图号、视图、`featureId` 与最终动作。
  - Config 默认与覆盖单测：未传 `auto_centerlines` 时取 `deps.defaultAutoCenterlines`（默认 true；false/true 两档），显式 `auto_centerlines` 覆盖 Config；Config 字段解析与类型校验测试。
  - reuse key 测试：解析后的 `autoCenterlines` 或识别版本变化时复用键不同；旧版本（无 `cylinderDetection`）收据不命中；旧收据缺 `cylinderSummary` 也能通过 schema 校验。
  - manifest/输出 schema 与读取校验单测：含 `cylinders`、`axis2d`、`modelWarnings`、`cylinderSummary` 与不含两版都通过，校验 `axialRange`、初始/重试线段、`featureId`、`visibleInView` 与 `model` 范围；旧 manifest 缺省字段仍可读。
  - PDIR 单测：`readProjection`/`compileProjection` 读写 `auto_centerlines`；新载荷写入解析后的布尔值；旧载荷缺字段 `solveFreeCadProjection` 不传自动线/自动中心线；PDIR-G 含由共享函数已接受线段生成的自动中心线图元（`role: 'centerline'`、`dash-dot`、细线）并与手工中心线共存；`freecad-pdir` 的 `parseManifest` 接受/校验新 `cylinders`/`modelWarnings` 字段且旧 manifest 可读；roundtrip 保留 `auto_centerlines`。
  - 摘要承载测试：`execute` 写 `cylinderSummary` 且 render 文本按它输出；关闭画线时提示未开启自动中心线；旧 manifest 回放不产生该字段、不改动旧 expected/receipt。
- 真实渲染（CI `node-cad-render`，本机有 `freecadcmd` 时运行）：
  - 用 `section-holes-plate.step`（60×30×8，两个 r5 通孔）断言 `cylinders` 含 2 个 `through_hole`、直径 10；`top` 视图圆孔 `center2d` 与投影中心一致（≤0.1 mm）且默认产出十字中心线；`front`/`right` 视图默认（`show_hidden=false`）不生成自动中心线，`show_hidden=true` 时按可见门控生成轴线段；同一用例同时验证可见性门控不会误画隐藏孔。
  - 用 `structure-bracket.step` 断言立圆柱为 `shaft`、默认前视/右视有轴线中心线、俯视有十字、iso 只有数据无中心线；带圆角的 fixture 圆角不被误判为通孔；杯/盲孔 fixture 不是 `through_hole`；斜圆柱 fixture 的 `axialLength`、`diameter` 与预期一致且可见视图出线。
  - 空心轴/套筒断言外圆柱为 `shaft`、内圆柱为 `through_hole`；封闭内腔不猜测为通孔；同轴同径但轴向分离双孔保留两个特征；沉头孔/台阶轴/装配叠层只产生一组不重叠的中心线；装配体同轴零件中心线不重复；检测异常隔离（构造异常面/损坏几何时图仍生成且 warning 可见）；含 `callouts` 的图验证初始、缩短与跳过三条路径（含中心线穿引线/压实线的 `centerline-crosses-leader`/`centerline-overlap` 触发）并记 warning。
  - PDIR 真实用例验证新载荷默认自动中心线进入 PDIR-G、`auto_centerlines:false` 或旧载荷缺字段不出线、审批/证据摘要随载荷变化而失效/重建。
- 冻结基线与快照：
  - 既有 `structure-*` baseline 的输入显式固定 `auto_centerlines:false`，保留其已录制的 manifest/SVG、`legacy.json` 与冻结摘要，不向旧 fixture 回写 `cylinders`；旧录制 manifest 无 `cylinders` 时工具不产生 `cylinderSummary`，回放 canonical 值与 SVG/legacy 字节保持不变；新增的 `centerline-crosses-leader` 复核判据会给已含手工中心线的 pinned `section-complete` / `structure-complete` expected 增加 warning（SVG 与 legacy 摘要不变），已同步 expected 并在 PR 说明列明；不通过修改剥离函数绕过冻结校验。旧回放只继续证明历史图面不变，当前识别契约由新增用例覆盖。
  - 新增至少一个默认开启的结构 baseline 用例，单独录制含 `cylinders`/`cylinderSummary` 的 manifest、带自动中心线的 SVG、`expected` 与新 legacy 摘要；其中必须含空心轴/套筒及一个冲突降级场景，并同步 `tests/fixtures/figure-baseline/manifest.json`、用例目录与必要的 `coverage.json` 登记。
  - 重录新增用例及确实受影响的 pinned 快照：包括 `figure-render-regression.spec.ts` 锁定结构与脚本的 SHA-256、工具输出/schema 快照、PDIR 真实/golden 用例与 approvals；在 PR 说明列出。写升级指南说明默认开启、关闭方法与图面变化；不得把「重录既有冻结 baseline」作为实施步骤。
- 验收：上述测试全绿；默认开启在带孔/轴件上中心线位置、数量正确且无重复，隐藏孔不出线；空心轴外圆柱不误报为孔；关闭开关时图面与旧版本一致；工具与 PDIR 正式构建语义一致；`verify_patent_figure` 的新增阻断项只在中心线穿过引线/端子或与实线共线重叠时触发，自动中心线会先自行缩短或跳过。

### 4.5 默认开启的风险与冲突降级契约

中心线仍在线型处理后、落版前追加，落版后照常执行现有 `gateRenderedSvg`。冲突降级在共享的自动中心线处理函数内完成，工具与 PDIR 路径都调用它，不能只依赖最终复核报错：

1. 先写入手工中心线，得到当前视图基准 SVG；用现有 `checkFigureRendering` 计算基准 findings，以 `check + message` 的**多重集**作为本次比较键（保留重复项计数，避免两条相同文案互相掩盖）；既有问题只保留，不归因于自动中心线。候选导致既有 finding 文案中距离数值变化而产生的新键按保守冲突处理。
2. 对每个视图显示去重后的 `featureId` 组，把该组初始候选临时追加到「基准 + 已接受自动中心线」的 SVG，再调用 `checkFigureRendering`。冲突判据集合为新旧「文字/中心线/画布」判据：`text-crossed-by-line`、`text-clearance`、`centerline-covered`、`ink-outside-canvas`，加上角色感知的 `centerline-crosses-leader`（与引线/端子相交）与 `centerline-overlap`（与已有非中心线描边线段共线重叠）；`element-overlap` 不纳入（只判闭合轮廓，中心线 `<line>` 不会触发）。只把相对当前 SVG 新增（多重集差）的上述 finding 视为本组冲突；不得另写一套 SVG transform、文字框或图线解析器。
3. 有新增冲突时改用该组 `retryCenterlines`（长度按 §4.2 与初始明显不同）再检查；仍冲突则整组跳过。成功则接受该组并作为下一组的比较基准。每组最多检查初始与重试两次，避免无界重试。
4. 跳过或重试成功均向 `warnings` 写入图号、视图、`featureId`、角色、直径与动作，并累计 `drawn`/`skipped`/`retried` 供 `cylinderSummary` 使用；warning 随后进入 `generate_structure_figure` 的既有 warnings 汇总（PDIR 路径并入其 warnings）。最终 SVG 只写一次，临时候选不落盘。
5. 落版缩放与净距口径：视图 SVG 的净距在落版后会按 `pageScale` 缩放，而最终复核仍按 1.5 mm 判定。落版前冲突检查先取得本次落版缩放（复用 `buildSubmissionPage` 的尺寸核算或布局结果），有效净距取 `textClearanceMm / min(1, pageScale)`；落版后仍执行 `gateRenderedSvg`，若最终复核出现由自动中心线新增的阻断 finding，则撤销该视图自动中心线并按修正净距重跑候选或重建落版页后再复核，不能把预落版通过当作最终通过；PDIR 路径同样在进入 PDIR-G 前完成对应检查。
6. 性能验收记录每视图特征数与冲突检查耗时；若大装配两阶段全量复核超出既有结构渲染预算，可在同一 `scanSvg` 事实上抽取共享冲突计算优化，但不得改变上述判定集合与逐组语义。

| 风险 | 可能表现 | 缓解措施 |
| --- | --- | --- |
| 圆角/部分柱面误判 | 圆角或圆角柱面片被当成孔画十字 | 只用完整圆柱面积判据 `2πrh`（±1e-3）；非 Cylinder 面与非完整面跳过；圆角 fixture 回归断言 |
| 斜圆柱轴长过估计 | 斜孔/斜轴因 BoundBox 投影面积不符被漏检，区间偏差 | 轴长与轴向区间用面顶点/外环离散点投影到轴精确求取；斜圆柱 fixture 断言 `axialLength`/区间/直径 |
| 空心轴/套筒内外面误分 | 外圆柱轴线为空而被误报为通孔 | 先按面径向内外材料采样区分外圆柱与内圆柱；歧义跳过并告警；空心轴测试同时断言两个面的角色 |
| 封闭内腔/复杂相交误判 | 两侧都有材料却被当作盲孔 | 只对圆柱面轴向区间外两侧分类；两侧都有材料时跳过并告警 |
| 同轴分离特征或同轴多层重复 | 不同孔被合并，或同轴多层叠加多组共线点划线 | 特征级增加轴向区间条件；视图级圆孔取最大半径一组十字、轴线按共线分组并合并轴向区间为一条最外跨度线；沉头孔/台阶轴/装配叠层测试 |
| 装配体通孔误判 | 其他零件材料占据轴线，把某件通孔判成盲孔或反之 | 分类只对所属零件自身 shape 采样；`cylinders[].model` 保留归属；视图层再合并显示 |
| 不可见特征在侧视图/隐藏孔出线 | `show_hidden=false` 时在实心轮廓内凭空出现中心线（如板块通孔的 front/right 视图） | 仅当圆柱端部圆边或侧视轮廓投影出现在该视图 HLR 片段中时才生成候选；`show_hidden=true` 时隐藏边同样参与；`section-holes-plate` 默认 front/right 不出线、top 出线的真实断言 |
| 与标号/引线/图线冲突 | 自动中心线穿过标号、引线、端子或压住实线 | 角色感知 `centerline-crosses-leader` 与 `centerline-overlap` 加既有文字/画布判据，逐特征初始/重试/跳过并写 warning；手工中心线不被自动改写；落版后复核与缩放净距修正；最终仍进入 render-check |
| 检测异常打断整次投影 | 复杂或异常几何让 `freecadcmd` 顶层异常退出，原本可出的图失败 | `detect_cylinders` 整个调用与逐面 `try/except` 隔离，异常写视图 warning 并返回空/跳过，不向上抛出；补异常面测试 |
| 摘要与开关无法到达 render / 旧基线被改 | render 只有 value 无法知道 Config 解析值；新增字段破坏旧 baseline 冻结结果 | 在 `execute` 计算 `cylinderSummary`（含双开关与 drawn/skipped/retried）写入可选输出字段，render 只读 canonical `value`；仅当视图带 `cylinders` 时输出，旧录制 manifest 回放无该字段、无 `cylinderSummary`（新增复核判据给含手工中心线的 pinned expected 增加的 warning 已单独同步，SVG/legacy 不变） |
| 默认图面变化与基线/快照/PDIR 批准失效 | 既有输出新增中心线，旧基线与复用收据不一致，PDIR 审批/制品摘要变化 | `cylinderDetection` 版本常量 bump 使旧复用收据失效；旧冻结 baseline 固定关闭且不改 legacy，新增默认开启用例；更新 pinned 快照（含脚本 SHA、PDIR 真实/golden）与升级指南 |
| PDIR 与工具链路不一致 | 工具自动出中心线，正式 PDIR 制品没有或引用未知 role 出错 | P1 同步扩展 PDIR 载荷 `autoCenterlines`、`freecad-pdir.ts` 规格、复用共享去重/冲突函数并用已接受线段生成 PDIR-G `centerline` 图元；旧载荷缺字段按 false；两条链路单测与真实用例 |
| 螺纹孔/密集小孔/斜视图 | 非常规圆柱或 iso 视图出现杂乱中心线 | 面积判据排除非完整柱面；iso 只输出 `cylinders[]` 数据不画线；需要时单次 `auto_centerlines:false` 或 Config 全局关闭；纵向拆面半圆柱按保守漏检记录 |
| 沉头孔角色与计数 | 沉头孔大径段被标为 `through_hole`，摘要按不同半径分别计数 | 角色按「沿轴线是否贯通材料」语义记录，大小径留作不同特征并在视图层合并显示；测试与文档写明已知限制 |
| 跨视图摘要重复 | 同一孔按 front/top/right 重复计数 | 按 figureNumber、modelPath/model、无向轴线、center3d、轴向区间和直径跨视图几何去重 |
| 落版缩放后净距变短 | 预落版净距通过，落版缩小后最终复核报 `text-clearance` 甚至阻断 | 预落版按 `min(1, pageScale)` 放大有效净距，落版后复核发现新增阻断则撤销自动中心线或重建页面；补小 pageScale 用例 |
| 合规风险 | 中心线被误当文字注释，或线宽/线型不符合图面要求 | 仅画细点划线并带 `data-dsh-role="centerline"`，不产生任何文字；线宽与叠压进入既有复核；不在图面写孔尺寸文字 |
| 性能 | 大装配/多圆柱模型检测与冲突检查耗时上升 | 只遍历 Cylinder 面，采样点固定；每组最多两次检查；检测与冲突耗时纳入 P0/渲染预算，超预算时优化共享扫描而非降低判据 |

## 5. P2：SVG 预览闭环

### 5.1 工具形态

- 已裁决：新增独立工具 `preview_patent_figure`，不并入 `verify_patent_figure`（职责单一：把已交付或已生成的 SVG 栅格化成预览 PNG，并在模型支持图像输入时附带图片内容块）。默认不覆盖交付 SVG 本身，预览文件默认写到同目录 `<stem>.preview.png`。
- 输入：
  - `svg_path: string`（必填）：工作区相对或绝对路径；复用 `tool/internal/svg-input.ts` 的 `readSvgInput` 读取路径与文本，并在新工具中显式调用 `assertSafeSvg(svg, DEFAULT_SVG_MAX_BYTES)`；`readSvgInput` 本身不做安全校验。缺文件返回 `file_not_found` 风格错误。
  - `png_path?: string`：可选输出路径，必须以 `.png` 结尾；相对路径按 cwd 解析并像 `analyze_patent_figure` 的 `resolveConfinedPath` 一样限制在工作区根内（wiring 传入 workspaceRoot）；不得与源 SVG 指向同一文件，输出目录不存在时自动创建；预览文件允许覆盖（仅工作区内），交付 SVG 不写。缺省同目录 `<stem>.preview.png`（同样经工作区约束校验；`svg_path` 在工作区外且未给 `png_path` 时返回 `invalid_tool_input`，要求显式给出工作区内的 `png_path`）。
  - `width?: integer`：预览像素宽，默认 1200，schema 带 `min: 200, max: 4000` 并在执行期复核整数与范围；用 SVG 的毫米宽高（`resolveSvgViewport`/`parseLengthMm`，px/pt 等单位会先折算成毫米）换算 `dpi = width * 25.4 / widthMm`；SVG 缺少可解析的 width/height/mm 尺寸时返回 `invalid_tool_input` 并提示用已落版 SVG。
  - `include_image?: boolean`：默认 true；仅在当前会话模型（按 `exec.agent?.session.requestHeader()?.config ?? exec.agent?.options` 取 provider/model，与读图工具同一口径）声明 `image` 输入模态时把 PNG 作为图片内容块返回。
- 输出（canonical JSON + render）：
  - `{ png_path, source_svg, width_px, height_px, bytes, dpi, warnings, image?: ImageAttachmentRef }`。顶层 `width_px/height_px/bytes` 读取实际导出 PNG 文件（解析 PNG IHDR 宽高与文件 stat，不引入新依赖；若仓库已有图像尺寸工具则复用），描述文件产物；`image` 必须原样使用 `saveImage` 返回的规范化附件引用，其 `mediaType/bytes/width/height` 不根据源 PNG 自行重填。
  - `render` 返回文本（路径、像素尺寸、字节数）与可选 `{ type: 'image', attachment }` 块，attachment 与 canonical `image` 使用同一个返回 ref；内容块投影参考 `packages/document/tool-document/src/content.ts` 的 `renderImagesContent`，`analyze_patent_figure` 只复用附件保存与模态门控模式，不当作 image render 示例。
  - 模型不接受图像、无当前 agent/模型路由、附件服务不可用或 `saveImage` 未注入时，文本写明原因与「用 `analyze_patent_figure` 读图或让有图像模态的模型查看」的指引，不失败；PNG 文件产物与附件引用分别报告，不能把附件不可用写成 PNG 导出失败。

### 5.2 实现落点

- 新文件 `packages/patent/patent-tools/src/tool/preview-patent-figure.ts`：
  - 依赖：`resolveCwd`、`cwd`、`workspaceRoot?`、`exportFigure?: ExportFigurePort`（复用 [inkscape-renderer.ts](../../packages/patent/patent-tools/src/figure/inkscape-renderer.ts) 的 `exportWithInkscape`，已有 PNG 完整性校验与 `--export-area-page`）、`saveImage?: (input) => Promise<ImageAttachmentRef>`（由 wiring 接 `ctx.get('attachments')`，与 `analyze_patent_figure` 同一模式）、`resolveImageInputModalities`（复用 `wiring.ts` 的 `buildImageGateResolver`）；当前模型路由在 `execute` 中按 `exec.agent?.session.requestHeader()?.config ?? exec.agent?.options` 解析，不依赖额外的模型端口。
  - 流程：解析 cwd → `readSvgInput` → 显式 `assertSafeSvg` → 解析视口 mm → 计算 dpi → 解析并约束 `png_path`（`.png`、工作区根内、非源 SVG、父目录创建）→ 在目标同目录创建唯一临时 PNG 路径 → 调 `exportWithInkscape` 并把 `exec.signal` 传入其 `spec.signal` → 导出成功后、rename 前再次 `throwIfAborted()` → 原子 rename 到目标 → 读取实际 PNG 文件统计 → 按图像能力门控保存附件并返回 `image` 字段。`exportWithInkscape` 虽然直接写 `spec.outcomePath`，这里传入的是临时路径，不能另写一套导出实现。
  - 临时文件清理：`finally` 中仅删除尚未 rename 的临时 PNG；导出失败、取消、附件失败均不得留下半成品；取消或失败时既有目标文件保持原样。成功 rename 后不删除完整目标；附件保存发生在 rename 后，附件服务不可用或 `saveImage` 未注入按 §5.1 的降级规则处理，不影响已完成的 PNG。
  - 失败分类：无 Inkscape 端口/端口返回 `not_installed`/宿主缺少 subprocess 服务 → `setup_required` 并给出预览专用安装引导（新增 `inkscapePreviewInstallMessage` 或把 `inkscapeInstallMessage` 参数化用途，不能提示「关掉 figureTextToPath」）；端口返回 `aborted` 或信号已取消 → `tool_aborted`（与 `render-outcome.ts` 同一映射）；导出失败 → `tool_execution_failed`（保留端口错误原因）；不静默返回空路径。
- 接线（[wiring.ts](../../packages/patent/patent-tools/src/wiring.ts)）：注册 `createPreviewPatentFigureTool`，注入 `resolveCwd`、`cwd`、`workspaceRoot`、`get exportFigure() { return exportFigureOf() }`（保持懒取，避免插件加载时 Inkscape 未安装而被固定为 undefined）、附件保存与图片能力查询；关注 `registration.spec.ts` 的工具数量/名称断言并同步。
- 文档/技能：`README.md`/`README.zh.md` 工具表增加该工具；`docs/subsystems/patent-figures.md` 与中文配对加一段「预览闭环」；`docs/tool-catalog.md` 重新生成；在 `patent-quality-gate`/`patent-document-polish` 技能的附图步骤中建议「生成后先 `preview_patent_figure` 目检再 `verify_patent_figure`」，不硬编码强制。

### 5.3 测试与验收

- 单测（注入假 exportFigure 写合法最小 PNG 字节、假 attachments）：
  - width→dpi 换算、默认路径、指定 `png_path`、宽高越界（含非整数与 schema 边界）、SVG 缺可解析尺寸报错、缺少导出端口返回 `setup_required`（预览专用文案）、导出失败透传错误、文本模型不返回图片但成功返回路径、无 agent/无模型路由降级文本、图片模型返回 `attachment` 且 `render` 含 image 块、`include_image:false` 不保存附件。
  - 路径约束测试：`png_path` 含 `..`、绝对路径在工作区外、非 `.png`、指向源 SVG 均拒绝；父目录自动创建；工作区内已有目标覆盖成功；源 SVG 不被写入。
  - 附件规范化测试：fake `saveImage` 返回与源 PNG 不同的 bytes/width/height，断言 canonical `image` 与 render 块严格使用返回 ref，而顶层文件统计仍来自实际 PNG；`saveImage` 缺失或抛出时 PNG 保留并降级文本；补充 unsafe SVG 拒绝测试。
  - 取消与清理测试：导出中取消向 fake port 传递同一 signal；端口返回 `aborted` 映射 `tool_aborted`；导出后、rename 前取消不产生/不覆盖目标文件；导出失败与取消都清理临时 PNG；已有目标在取消时保持原内容。
  - 注册与释放（HMR 安全）测试：工具注册经 `ctx.tools.register`，无全局单例。
- 真机/集成：有 Inkscape 时以 `structure-bracket` 产物 SVG 生成 PNG，断言 PNG 签名、宽高与 `width` 一致（容差 1 px）、`export-area-page` 不裁切；无 Inkscape 环境整组跳过且不失败。
- 验收：上述测试全绿；非图形模型降级为路径 + 指引；无新增依赖（使用既有 Inkscape 端口与 attachments 服务）。

## 6. P3：输入模型预检与 SVG 不变量测试

### 6.1 模型预检

- 在 `freecad-structure-script.py` 载入模型后（`Part.read` 处）保留现有 `shape is None or shape.isNull()` 失败路径，只补以下检查，不重复实现空 shape 分支：
  - `len(shape.Faces) == 0` 或 `len(shape.Edges) == 0` → 现有错误路径 fail loud（不产出空图）。
  - `shape.isValid()` 为假、或存在未闭合壳（`Shell.isClosed()` 为假）→ 不阻断，但把说明写入 manifest 顶层 `modelWarnings[]`，工具层并入 `warnings`；PDIR 路径的 `solveFreeCadProjection` 同样读取 `manifest.modelWarnings` 并入其 warnings，旧 manifest 缺省字段保持可读。
  - 不移植 dsh-cad-studio `check` 的全部边界边/薄壁检查到渲染路径；如后续需要，另做独立预检工具，避免投影脚本膨胀。
- 更新 manifest schema/类型（`modelWarnings?: string[]`）与工具/PDIR warnings 展示；测试覆盖 schema 读写、工具与 PDIR 警告透传；真实 FreeCAD 用例可在 fixture 缺失时只做无 FreeCAD 的 schema 单测 + 有 FreeCAD 的坏 shape 用例（`Part.makeShell` 等构造）。

### 6.2 SVG 坐标/变换不变量测试（复用现有 render-check）

- 不新增第二套 transform 栈、路径顶点或 viewBox 解析器。现有 `scanSvg` 已把根视口和 `translate/scale/rotate/matrix` 累计变换映射到毫米，`checkFigureRendering` 已产生 `ink-outside-canvas`；直接复用这条调用链，并保持既有容差常量与 baseline 数值口径不变。
- 在 `figure-freecad-real-render.spec.ts` 或新 spec 增加：
  - 用本仓生成的视图 SVG 调 `checkFigureRendering`，断言无 `ink-outside-canvas`，且 `<path>` 与自动中心线使用的 `<line>` 都进入扫描结果（新角色判据对它们生效）。
  - 变异牙：构造一份把靠近画布边缘的关键 `<path>` 平移 6 mm 的副本，断言出现 `ink-outside-canvas`；再对 `<line>` 中心线做同样变异，防止只覆盖 path。变异必须在源坐标中确实越过画布，避免把「仍在画布内的合法平移」误写成错误。
  - 单根 `<svg>`、无 BOM、无 `U+FFFD`、XML 声明或根开头合法继续由 `assertSafeSvg` 及现有入口校验覆盖；只补缺失断言，不复制解析逻辑。
- 若现有检查无法表达「viewBox 外扩 2 mm」的专项需求，优先给现有 `scanSvg/checkFigureRendering` 增加带独立选项的检查与测试，不新建平行扫描器；默认 render-check 的既有容差不因此改变。

## 7. P4：性能项（条件触发；已裁决只保留 P4a）

- 裁决：只保留 P4a（同一 FreeCAD 进程内完成剖切与全部剖面线参数组）作为条件项；常驻 FreeCAD worker（P4b）暂缓，不纳入本轮。理由：常驻 worker 需要重做隔离目录策略（现有每渲染临时 HOME/TMP 清理语义不能丢）、生命周期与 dispose（HMR 安全）、崩溃恢复、队列/超时和模块白名单，复杂度高；只有将来出现多步高频 CAD 交互且基线证明收益时才另行立项。
- 现状约束：`section-source.ts` 当前是 **1 次 geometry + N 次 hatch**，N 由 `angle/spacing/direction` 参数组决定；geometry 返回后，TS 还要执行 `verifyDeclaredSize`、`locateRegions`、`matchSourceRegions` 与逐组参数解析，其中 `resolveHatchPattern` 在 TS 侧生成 `.pat` 文本与 `patText/patName/patAngleDeg/patScale`。禁止把两个 Python 脚本直接拼接，也禁止把 TS 区域归并/锚点匹配复制一份到 Python。
- 触发条件：P0 基线显示单次或多步出图中 `freecadcmd` 冷启动与脚本往返占比显著（例如连续建模/投影/剖切场景总耗时中进程启动占主导），且多 hatch 组样本同样存在收益。
- P4a 先做单进程两阶段协议 spike，通过后再实施：
  1. Node 启动一次 `freecadcmd` 合并脚本并发送 geometry 请求；Python 输出与现有 schema 等价的 geometry 消息后等待第二阶段，不退出。通信必须使用子进程 seam 的 `stdin: 'pipe'` / `stdout: 'pipe'`（或专用 control 通道）与自建流式读取/写入；现有 `spawnRenderProcess` 等待进程退出且 `quietStdio()` 忽略 stdin，不能直接复用，需新增或抽取流式运行器并保持与现有超时/取消/清理语义一致。
  2. Node 继续由现有 TS 完成尺寸核对、缩放、区域定位、锚点匹配和 hatch 分组，再把**全部** hatch 组一次性发给同一进程；每组含 `key`、匹配后的 regions、**已解析的 `HatchPattern`**（由 TS `resolveHatchPattern` 产出的 `patText/patName/patAngleDeg/patScale`）以及 `angleDeg/spacingMm/direction` 供校验；不在 Python 复制图案解析逻辑。
  3. Python 复用抽取后的既有 hatch 几何实现，一次性返回 `{ groups: [{ key, regionCounts, segments }] }`；Node 按组 key 与 `regionCounts` 保持现有零件映射，单组失败必须带组 key 和 stage，不能把 geometry/hatch 错误混为 `render_failed`。
  4. 进程通信使用带固定前缀的 JSON-lines 请求/响应，Python 每次写出后显式 flush stdout，FreeCAD 自身日志不参与 JSON 解析；每次渲染创建并在最终响应后关闭一个进程，不形成常驻 worker。总超时、阶段空闲超时、调用方 `AbortSignal`（与 `SectionSourceOptions.signal` 同源）、进程提前退出与临时 HOME/TMP 清理必须覆盖两个阶段。
  5. 复用键增加合并协议版本；只有全部 hatch 组成功后才写现有 section reuse 收据，geometry 阶段或任一组失败不得留下可命中的部分收据。wiring 的 `sectionSourceOf` 与 baseline 的录制/回放同步支持多组结果。
  6. spike 验收：单组与多组结果和旧 `1+N` 路径几何等价，保留逐组 `regionCounts`、错误分类、取消与复用语义；spike 必须验证 Python 行缓冲/刷新、FreeCAD 日志混流、进程提前退出和 Windows/macOS/Linux 的 stdio 行为；若两阶段通信在本仓 FreeCAD 启动方式下不可靠，或只能靠复制 TS 图案/区域匹配才能成立，则记录结论并跳过 P4a，不降低语义要求。
- 保留现有 `renderSectionGeometry`/`renderSectionHatch` 的纯函数构建器与测试，或按预稳定 API 规则同步改调用方。实施落点：[freecad-renderer.ts](../../packages/patent/patent-tools/src/figure/freecad-renderer.ts)、[freecad-section-script.ts](../../packages/patent/patent-tools/src/figure/freecad-section-script.ts)、[freecad-hatch-script.ts](../../packages/patent/patent-tools/src/figure/freecad-hatch-script.ts)、[section-source.ts](../../packages/patent/patent-tools/src/figure/section-source.ts)、wiring 的 `sectionSourceOf`。
- P4b（暂缓，不纳入本轮）：参考 dsh-cad-studio 的常驻 `worker.py` + JSON-lines 协议做会话级 FreeCAD worker；若将来立项，必须满足本仓约束：状态有明确 owner 与 dispose（HMR 安全）、隔离目录策略重做、取消与退出清理测试、模块白名单。

## 8. P5：专利域 3D 建模入口（已裁决：路线 A）

- 裁决：采用路线 A —— 外部 dsh-cad-studio 作为建模作者端，导出 STEP/BREP 进入案卷目录，本仓 `generate_structure_figure` 消费出图；路线 B（仓内自建建模工具）不立项。触发再评估路线 B 的硬需求：部署环境不能安装第三方插件，或必须对建模源（特征 JSON、版本）做仓内内容寻址与证据绑定/复现。
- 路线 A 工作流（只补文档与技能，不改代码）：建模 → `cad_studio_measure`/`cad_studio_check` 校核 → `cad_studio_export` 把 STEP/BREP 写到案卷目录（建议同时保留 `cad-models/*.json` 建模源副本或记录插件版本作为 provenance）→ 本仓 `generate_structure_figure` 出结构线稿、件号、局部放大、中心线、落版与复核。合规提示写明 `cad_studio_sheet` 仅作内部工程图校核，不作说明书附图提交（图框/标题栏/尺寸/BOM/球标/文字标注不合 CNIPA 4.3）。
- 证据链：`mechanical.structure`/`mechanical.assembly` 求解器已把结构模型文件摘要写入 `PdirDocument.sources` 与 `figureSourceDigest`，STEP/BREP 进入案卷即可沿用现有 PDIR 求解、证据与成文绑定链；自动中心线是否开启作为 PDIR 载荷字段随审批与制品摘要绑定，变更会正确使旧审批/旧制品失效。修改落在 `patent-workspace-layout`、`patent-team-composition`、`patent-document-polish`、`patent-quality-gate` 等技能的附图步骤与 `docs/subsystems/patent-figures.md` 及其中文配对。
- 路线 B（不立项，保留设计备忘）：若将来出现上述硬需求，再评估在 `patent-tools` 增加默认关闭的受控建模工具：最小特征集（box / cylinder / extrude / revolve / fuse / cut / fillet / chamfer / shell / pattern + 参数与简单草图）、产物 STEP/BREP 进案卷 artifacts、逐部件/逐特征 `EvidenceRef`（C7）、解析体积/包围盒断言与选择器失败可见等测试；不在本轮实施。

## 9. 文档、门禁与回滚

- 文档同步（与代码同批提交）：`packages/patent/patent-tools/README.md` 与 `README.zh.md`（工具表、配置表新增 `structureFigureAutoCenterlines`（默认 `true`）及关闭方式、结构与已知限制段）、`docs/subsystems/patent-figures.md` 与 `.zh.md`（含 PDIR 载荷 `autoCenterlines`、窗口可见性门控、新的中心线冲突 finding、`cylinderSummary`）、`docs/tool-catalog.md`（用仓库生成器更新）、`verify_patent_figure` 相关文档（新 finding 代码）、受影响技能的附图步骤（含 P5 路线 A 工作流与合规提示）；默认开启自动中心线改变图面输出，按 `dsh-create-upgrade-guide` 写升级指南条目说明变化、PDIR 旧载荷保持关闭的兼容策略与退出方式；新增工具或参数导致 `registration.spec.ts`、工具目录快照或会话工具 schema 快照变化时按仓库规则更新并跑相关快照，明确检查 `snapshots/session/patent-oa-response/tool-schemas.expected.json`、`figure-render-regression.spec.ts` 脚本 SHA 与 PDIR 相关 golden/approvals。
- 必跑检查（按最小充分集合）：相关 `vitest`（`packages/patent/patent-tools/tests` 的 figure 相关 spec + 新增 spec）、`pnpm run typecheck`、`pnpm run lint`、`pnpm run duplication`、`pnpm run test:docs`（含 md-wrap/md-links）、`pnpm run verify-tool-catalog`、`pnpm run verify-patent-figure-renderers`、`pnpm run build:artifacts && pnpm run build:check`；涉及公开导出的按 `figure-public-subpaths.spec.ts` 校验；涉及快照的按 `dsh-pre-push-checks` 选择并运行。CI 的 `node-cad-render` job 覆盖真实 FreeCAD 用例；本机有 FreeCAD 时先本地跑通相关 spec。
- 回滚：P1 默认开启但 Config 与单次调用均可关闭，回退可把 Config 设为 `false` 或撤提交；PDIR 旧载荷缺 `autoCenterlines` 保持历史不出线，新构建可删字段/设 false 回退；P2 是独立工具，可单独下线；P3 预检只增警告与零几何失败；P4 仅 P4a 单提交；P5 路线 A 只改文档与技能，可单独撤文档。

## 10. 已裁决事项（2026-12-21）

1. `auto_centerlines`：默认开启（`true`）；新增 Config `structureFigureAutoCenterlines`（默认 `true`）作为部署默认，单次 `auto_centerlines: false` 或 Config `false` 可关闭；`cylinders[]` 识别数据始终返回，开关只控制是否画线；工具结果给跨视图物理特征去重后的可选 `cylinderSummary` 摘要（旧无检测 manifest 省略以保旧基线）。默认开启的风险控制按 §4.2、§4.5 执行（精确轴长、径向内外材料采样、按所属零件判通孔、轴向区间特征去重与共线/同心显示去重、视图可见性门控、检测异常隔离、逐特征初始/重试/跳过并告警、参数透传、复用键版本化、旧冻结 baseline 保护与升级指南更新）。
2. 预览工具：保持独立 `preview_patent_figure`，不并入 `verify_patent_figure`，也不塞进生成工具的复用收据。
3. P4/P5：P4 只保留 P4a（单进程两阶段完成剖切与全部 hatch 组，携带已解析图案并走流式 stdio）并在 P0 多组基线证明必要、协议 spike 证明等价后实施，否则跳过；P4b 常驻 worker 暂缓。P5 采用路线 A（外部 dsh-cad-studio 建模 → 导出 STEP/BREP 进案卷 → 本仓 `generate_structure_figure`），路线 B 不立项，仅保留硬需求再评估触发条件。
4. 二次评审（v1.4）补充：P1/P3 纳入 PDIR 正式构建链路（载荷 `autoCenterlines` 随审批绑定、旧载荷缺字段按 `false`、复用共享处理函数并用已接受线段生成 PDIR-G `centerline` 图元，不改 `parseViewSvg` 的未知 role fail-loud）；轴在视图平面时先做 HLR 片段可见性门控（圆视图查端圆、侧视图查两条轮廓生成线）；圆孔与轴线初始/重试长度改为明显不同；中心线冲突判据增加角色感知的 `centerline-crosses-leader` 与 `centerline-overlap` 并移除 `element-overlap`；摘要通过可选 `cylinderSummary` 到达 render；P2 补 `tool_aborted`、预览专用安装文案、工作区路径约束与请求头路由；P4a 组请求携带已解析 `HatchPattern` 并改用流式 stdio；轴长/区间改用面顶点/外环投影；预落版净距按落版缩放修正并在落版后复核。

以上裁决已写回 §2、§4–§8。

## 附录 A：dsh-cad-studio 可借鉴与不可照搬清单

| 项 | dsh-cad-studio 做法 | 本仓处置 |
| --- | --- | --- |
| 通孔/完整圆柱识别 | `sheet.py` 431–513：Cylinder + `2πrh` 面积 + 轴线采样不落入材料 | 只借鉴完整圆柱判据；轴长/区间改用面顶点与外环投影精确求取；先按径向内外材料采样区分外圆柱/内圆柱，再按所属零件轴向区间外两侧材料判通孔/盲孔；输出结构化数据与可选中心线，文字标注不做 |
| 中心线可见性 | 只在 `abs(axis·view_dir) >= 0.999` 的圆孔视图画十字 | 扩展轴在视图平面的轴线时，以该视图 HLR 片段中是否存在对应投影边做可见性门控；不可见特征只留数据不画线 |
| 标注避让 | 球标按四侧候选、障碍含视图/文字/表格/彼此、引线交叉数加权 | 本地引线算法已有类似能力；仅参考其把文字框算障碍的细节，不新增 BOM |
| 标准比例与放不下告警 | GB/T 14690 序列降级 + `clipped` + 车间记法告警 | 专利落版按 A4 幅面 fit；不引入工程图比例要求 |
| 预览 | headless 浏览器栅格化 SVG→PNG，`<img>` 包一层避免 96dpi 裁切 | 用本仓既有 Inkscape 端口（`--export-area-page`）加预览工具；不新增浏览器依赖 |
| 常驻 FreeCAD worker | `worker.py` JSON-lines + 超时/回收/模块白名单 | P4b 暂缓（不纳入本轮）；将来立项需先满足隔离目录与生命周期契约 |
| 建模前端 | 特征图 + 草图约束自检 + 选择器 + BREP 前缀缓存 | P5 选路线 A（外部插件建模导出 STEP，本仓消费）；路线 B 不立项、保留硬需求触发条件 |
| SVG 金标准测试 | transform 栈映射顶点 + viewBox ±2 mm + 变异牙 | 复用本仓 `scanSvg/checkFigureRendering` 补 path 与 line 的 6 mm 越界变异测试；不移植第二套解析器 |
| 图框/标题栏/尺寸/BOM/球标/孔文字标注/中文视图名 | `sheet.py` 全套工程图元素 | 明确不照搬，与 CNIPA 4.3 冲突 |
| `TechDraw.projectToSVG` 自排视图 | 单文件自拼 SVG | 不替换本地 `DrawViewPart` + `viewPartAsSvg` + `projectPoint` 链路 |

## 附录 B：P0 对照与性能基线（2026-12-21）

- 环境：macOS，`freecadcmd` = `/Applications/FreeCAD.app/Contents/Resources/bin/freecadcmd`（FreeCAD 1.1.3），Node 22.22.3，样本为签入的 `structure-bracket.step`、`section-holes-plate.step` 及用 dsh-cad-studio `features.py` 生成的 `plate-boss`（带孔板+凸台+圆角）、`sleeve`（套筒+内孔）、`assembly`（底座+销轴两件）。
- 质量对照（全部用 `checkFigureRendering` 默认净距 1.5 mm 量测；B 用 `generate_structure_figure` + CNIPA 落版 + 自动中心线，B' 用 cad-studio `sheet.py {frame:false,dims:false,holes:false}`）：A 直绘 SVG（vector-cross-section-complete fig1、dot-block-complete fig3）出现 `text-crossed-by-line` 2/2、`text-clearance` 2/1、`leader-angle` 2/0，`minFontMm` 3.1/2.8；B 五个样本（bracket/plate/plate-boss/sleeve/assembly）无穿字、无净距、无引线交叉、无越界，只有诊断阈值下的 `sheet-underfill` 与俯视图 `not-measured`（FreeCAD 写出的 `<circle>` 属性间距导致现有扫描未量测），自动中心线与圆柱摘要分别为 shafts=1/through=0、through=2、through=3+shaft=1、through=1+shaft=2、through=3+shaft=1，均无跳过/缩短；B' 三张为 420×297 A3 画布、`minFontMm` 2.6、只有 `not-measured`（百分比长度/无宽高 rect/圆）与部分 `sheet-underfill`，无 CNIPA 图号与落版，属车间工程图对照而非提交件。
- 归因：可读性增益主要来自 FreeCAD/TechDraw 真实 3D 投影（B），而非外部 sheet 排版（B'）；A 适合非几何示意图但引线/文字冲突仍需例行复核，B 在几何类附图明显更稳，P1 的自动中心线与数据化识别已覆盖原先依赖手工中心线的不足。P0 还暴露并修复了 `centerline-covered` 把 TechDraw 连续轮廓离散成的首尾相接共线短段误判为「被覆盖的点划线」的问题（按子路径合并连续共线段，补回归用例，`structure-complete` 的误报 warning 已移除）。
- 性能基线（本机单次冷进程，3 次除非注明）：FreeCAD 空脚本进程启动中位数 61.9 ms（5 次 61.3–63.7），`probeFreeCad --version` 26.4–29.8 ms；结构三视图 `renderStructureViews` 253.2–259.7 ms；剖切 `renderSectionGeometry` 178.9–183.8 ms；3 组剖面线参数（45°/3 mm/forward、60°/2 mm/forward、45°/3 mm/backward）`renderSectionHatch` 297.6/411.5/317.5 ms，N=3 合计 1026.6 ms，1 次 geometry + 3 次 hatch 约 1210.5 ms。
- P4a 判定：进程启动约占 1+3 剖切总耗时的 5%，geometry 占 15%，3 组剖面线占 85%；冷启动并非明显主导，合并进程预计只省约 62 ms，按 §3.3 与 §7 触发条件跳过 P4a（常驻 worker P4b 仍暂缓），P4 项关闭。工具链路 `generate_structure_figure` 单次五样本总耗时 316–436 ms，含自动中心线识别与冲突复核，满足现有交互预算。
