# 专利附图总方案：架构迁移、标注准确性与交付证据

- 日期：2026-12-05
- 版本：3.2（2026-12-05 契约归属裁决：PDIR 纯类型放 `patent-core`；其余沿用 v3.1）
- 性质：总方案（program plan）。本文统一阶段、工作流、契约边界与验收；架构与 ADR 以设计文档为准，逐文件实施细节以标注方案为准。
- 上位依据：
  - 专利附图架构级重新设计（v3.2）（`.design/patent-figure-architecture-redesign.md`，仓外设计稿）
  - [专利附图标注优化方案（2026-12-05）](2026-12-05-patent-figure-annotation-optimization.md)
  - [专利附图模块优化方案（2026-11-30）](2026-11-30-patent-figure-optimization.md)（PR-1 至 PR-6 已合并）
  - [专利制图模块审查报告](../audits/2026-11-30-patent-figure-review.md)
- 文档关系：设计文档保留 A–F 分层、PDIR、类型注册表和 ADR（v3 的 ADR-001–008 均已接受）；本文把 ADR 落成 M0–M5 与 T 轨道，并裁决两份文档之间的重复与冲突；标注方案保留 A1–A6/A4A 的详细契约，作为本文的执行切片。
- 编号：M0–M5 是架构迁移主线；T1a/T1b、T2、T3 是当前架构上的止血轨道；A1–A6/A4A 仅用于追溯标注方案，不再作为独立阶段序列。
- v3.1 基线：保留 v3 的无损 PDIR、完整图元归属、逐视图锚点和能力注入；交付审批增加最终 SVG 字节绑定，验收记录以完整 artifactRef 定位不可变 artifact，planDigest／receiptRef 消除自引用，证据评估进入验收记录；T1b/M0 改用独立 legacy artifact，不再提前依赖 PDIR。设计文档与标注方案必须同批同步。
- v3.2 修订：`DrawingArtifact` 内联 `PdirSemantic`，而 `patent-core` 不依赖 `patent-tools`；PDIR-S/G 与共享纯类型改由 `patent-core/src/figure/pdir.ts` 持有，`patent-tools/src/figure/pdir.ts` 重导出并持有编译、投影与 payload schema。`DrawingStyle`、渲染器实现与坐标解析留 `patent-tools`。当前阶段不拆包。
- 实施许可：T1a 可立即开始；M0 以 §4.1–§4.2 的类型冻结为前置，M1 以逐字段覆盖矩阵为前置，T1b/M4 以 §4.5 的能力提供方接线为前置；不得以阶段日期替代这些条件。

## 1. 目标、范围与硬约束

### 1.1 目标

本方案要同时解决三类问题：

1. **图面语义没有中间表示。** 四类渲染入口（矢量、DOT、FreeCAD 结构线稿、FreeCAD 剖切来源）从工具 JSON 直接走到 SVG 片段或 DOT 文本，坐标决策与图形语义混在一起；改标号、换体例、加视图、跨图排布都只能重跑整条链路或手改 SVG。
2. **体例不是一等公民。** 线宽、字号、字体、剖面线、引线间距至少散落在六套默认值与部署配置里，同案不同图可能不一致。
3. **产物没有稳定组件身份，交付证据可被绕过。** 生成物没有“图元属于哪个部件”的标识，标注无法反查生成源；空结果、未量测和跳过检查仍可能显示通过。

标注准确性是第三条的具体表现。总方案把标注端点、净距和证据链放进 PDIR 与统一验收记录，避免在各类通路上各修一遍。

### 1.2 范围

**在范围内：**

- 入口与文档解析的归属；
- 专利语义抽取、附图规划、类型注册表；
- PDIR-S / PDIR-G、布局求解、渲染后端白名单；
- 体例数据化与版本化；
- 合规、一致性、四态报告与证据；
- 标注与说明书联动；
- 迁移路径、测试与回滚。

**不在范围内：**

- 三维建模本身（复用 FreeCAD/TechDraw）；
- 阶梯剖、旋转剖的多平面几何切分；
- 成文文档排版与页码；
- 专利制图工作台与图形级标注面板（M5 只交付 patch 协议，界面用外部标注器）；
- 外观设计整条产品线；
- 视觉模型的能力建设，只定义 advisory 权限边界。

### 1.3 硬约束

| # | 约束 | 来源 |
| --- | --- | --- |
| C1 | 本模块的中国专利说明书附图基线采用黑白线条，要求线条均匀清晰、缩至 2/3 可辨；法域允许的照片或彩色例外不自动扩大本模块输入范围 | 《专利审查指南》第一部分第一章 4.3；`office-profile.ts`；例外由成文侧既有规则另行处理 |
| C2 | 附图标记用阿拉伯数字，同件同号，附图、说明书文字、标记表三向一致 | 细则第二十一条；`figure-set-consistency.ts`、`spec-figure-marks.ts` |
| C3 | 图号「图N」置于图正下方；图内除必需词语外无注释 | 细则第二十一条；`submission-page.ts`、`delivery-review.ts` |
| C4 | 页码不进图，由文档层或提交系统承载 | 2026-11-30 裁决；`docs/subsystems/patent-figures.md` |
| C5 | 渲染必须是确定性程序化绘制；位图与生成式图像不得作为本模块附图源。这是产品主动采用的更严限制，不表述为所有申请类型一律适用的法定禁令 | `raster-input.ts`；`patent-tools/README.md` |
| C6 | 同一语义输入、体例、配置、引擎版本与执行环境摘要产生相同输出；跨环境只承诺可重算，不承诺字节一致 | 本方案 §4.3–§4.4；设计文档 §10.4 |
| C7 | 系统不得擅自补充技术特征、改变连接关系或创造说明书中没有依据的结构；引用存在与引用支持语义分别验收 | `EvidenceRef` 与语义审批，见 §5.3 |
| C8 | 证据来源必须覆盖全部合法输入通路：说明书、权项、摘要、既有附图、CAD 模型、用户确认；结构化工具 JSON 只有在逐部件携带依据时才进入 PDIR 通路 | 本方案 §4.1、§5.3 |
| C9 | 验收记录不是权威：成文门禁通过受信能力重新计算确定性检查并校验验收 ref → artifactRef 只读链；人工确认只接受绑定相应规划、语义、证据或产物摘要且可由宿主验证的审批凭证，交付审批另绑最终 SVG 哈希 | 本方案 §4.4–§4.5、§5.3 |

## 2. 现状与证据

现状判断与行号证据由设计文档 §2 和标注方案 §4–§5 持有，本文只保留执行需要的、已按现行代码核对过的结论：

| 事实 | 证据位置 | 对方案的含义 |
| --- | --- | --- |
| 四类渲染入口：矢量图型（circuit/plot/cross_section/sequence/appearance）、DOT 图型、FreeCAD 结构线稿、FreeCAD 剖切来源（`sections.source` 汇入矢量剖视） | 设计文档 §2.2；`figure-input.ts`、`dot-builder.ts`、`freecad-renderer.ts`、`section-source.ts` | 上游需要统一 PDIR；“三条通路”是简化说法，迁移清单必须按四类入口逐一覆盖 |
| 入口在落版之后才第一次汇合 | 设计文档 §2.2；`render-check-gate.ts:7-9` | 不能继续在各类入口各修一遍 |
| 生成物没有组件身份，生成输入不落盘 | 设计文档 §2.3、`vector-figure.ts:42-51` | M0 先写 `data-dsh-entity` 与 artifact；M1 补 PDIR |
| 体例默认值至少六套：矢量 0.35、导线 0.25、剖视粗线 0.5/字号 3.5、结构线稿 0.5、曲线字号 3.2、图号 4/外观视图名 3.5 | `vector-figure.ts:57`、`circuit-diagram.ts:100`、`section-diagram.ts:222,245`、`freecad-structure-script.ts:181`、`plot-diagram.ts:90`、`submission-page.ts:29`、`appearance-view-sheet.ts:88` | `DrawingStyle` 只做默认层；必须有按图型覆盖，否则机械与电气的线宽无法共存 |
| 引线配置已有四项（净距、外推步长、外推上限、候选顺序） | `config.ts:213-223` | `DrawingStyle.leader` 必须整组收纳，不能只收 `labelGapMm` |
| 剖视零件支持逐件 `hatch` 与 `strokeWidthMm` | `section-diagram.ts:76-87` | `DrawingStyle.hatch` 是默认值，不是唯一值；逐件输入继续有效 |
| 复核可降级、可跳过、可默认不阻断 | `render-check-gate.ts:46,76`；`figure-delivery.ts:86`；README `figureFailOnRenderFindings` | T1a/M4 用四态与三档权限关闭假通过 |
| `gateRenderedSvg` 当前返回 `void`、不产出哈希 | `render-check-gate.ts:46` | T2 的改造点；返回状态与哈希会影响两个生成工具与测试 |
| 剖视图显式锚点 `labels[].from` 只做有限数校验；DOT 轮廓求交失败回退包围盒 | `section-diagram.ts:285,888`；`leader-line.ts:392` | T2 先止血；M3 把锚点选择收进 Solver |
| 交付 SVG 通常已文字转路径；图号证据有 `<metadata data-dsh-caption>` 回写先例 | `wiring.ts:578`；`svg-caption-metadata.ts`；`docs/subsystems/patent-figures.md` | 关联标识优先放元素本身，必要时再用根 `<metadata>` 映射表；可复用图号元数据的回写模式 |
| 已存在法域画像、几何复核、引线放置、标号三向一致、拼版等护栏 | 设计文档 §2.4 | 不重复实现；M 阶段只重组与接线 |
| 章节切分已存在：`SPEC_PART_ORDER` / `SPEC_PART_HEADINGS` 与 `sectionBodies` | `patent-core/src/draft/assemble-disclosure.ts`；`patent-tools/src/tool/spec-placeholder.ts` | M2 写“复用并迁入”，不是“新增章节切分” |
| 标号表已带 `componentId`、`figureNumbers`、`specParagraphs`、`claimNumbers` | `numeral-store.ts` | 跨图组件身份与 evidence 段落映射已有存储基础，应直接复用 |
| 空的 `figures` / `bindings` 已被拒绝 | `figure-mark-list.ts:89`；`check-claim-figure-coverage.ts` | T1a 的“仍报 `invalid_tool_input`”是保持现状 |
| 严重度有两套：评审层把部分检查映射为 warning，生成门禁按 `blockingFindings` 阻断 | `review/figure-findings.ts`；`render-check-findings.ts:841` | 必须指定门禁口径为权威，评审映射只做展示 |
| 附图 spec 数量不是稳定口径：设计文档快照为 61，当前 `tests/figure-*.spec.ts` 为 54 | 设计文档 §2.1；当前树 | 验收改为显式 baseline corpus，不再写死 spec 数量 |

## 3. 目标架构

数据流：

```text
A 入口 → B 语义 → C 规划 → D PDIR-S → Solver → PDIR-G → E Renderer → F 校验/交付
```

| 层 | 职责 | 现状落点 | 目标增量 |
| --- | --- | --- | --- |
| A 入口与文档解析 | 工具参数、结构化 JSON、CAD/SVG 文件、拒绝位图 | `figure-input.ts`、`section-source.ts`（渲染输入）、`raster-input.ts` | `FigureIntake` 门面；文档结构化不放进制图包；`section-source` 归入 D/E 的渲染输入 |
| B 专利语义 | 技术特征、部件、关系、视图需求、EvidenceRef | 仅有 `analyze_patent_figure` 的反向雏形 | M2 复用 `SPEC_PART_*` 与 `sectionBodies`，补章节切分与语义抽取 |
| C 制图规划 | 类型注册表、附图规划、标记管理 | `inferFigureType`、`numeral-store.ts`、`figureDescriptions.ts` | M2 新增 `DrawingTypeRegistry`、`FigurePlan` |
| D PDIR | 语义层与坐标层、体例、Solver | `VectorFigureSpec`、各 `build*()`、散装常量 | M1 影子 PDIR；M3 Solver 收口 |
| E 绘制与渲染 | 白名单适配器、引线求解 | `render-selector.ts`、`leader-line.ts`、FreeCAD/Inkscape 渲染器 | M3 RendererAdapter 注册表、LeaderSolver |
| F 质量与交付 | 合规、一致性、四态、artifact、拼版、成文、工作流合同 | `render-check-*`、`compliance.ts`、`submission-*`、`worker-contract.ts` | M4 证据与门禁；M5 标注桥 |

四条架构决定：

1. **PDIR 双层，语义层是唯一权威。** `PDIR-S` 零坐标、案件级保存；`PDIR-G` 全毫米、可重算。渲染器只吃 `PDIR-G`，不写坐标。
2. **体例是数据。** `DrawingStyle` 带 `id/version/basis`，进 artifact 摘要；Config 只保留部署默认值与选择器。
3. **渲染后端白名单。** 只允许 `svg-emitter` / `graphviz` / `freecad-techdraw`，每个适配器声明确定性、实现变体（如 WASM/CLI）与外部版本；Inkscape 是后处理，不参与几何决策，但版本进入 artifact。
4. **证据硬门禁。** 部件与关系必须有 `EvidenceRef`；无依据的对象进 `PdirIssue`，按输入通路决定阻断；M4 前必须让工作流具备证据供给能力。

## 4. 统一契约

### 4.1 PDIR-S（零坐标，案件级）

共享对象与局部纯类型见设计文档 §5.2；**PDIR 执行字段以本节为唯一权威**。本节把组件与关系提升到案件级，解决跨图同一部件的身份问题（C2）。

```ts
type CaseId = Branded<'CaseId'>
type ComponentId = Branded<'ComponentId'>
type RelationId = Branded<'RelationId'>
type ViewId = Branded<'ViewId'>
type FigureId = Branded<'FigureId'>
type AnnotationId = Branded<'AnnotationId'>
type AnnotationGroupId = Branded<'AnnotationGroupId'>
type AnchorId = Branded<'AnchorId'>

type ApplicationType = 'invention' | 'utility_model'
type DrawingTypeId = string // 注册表 id，例如 'mechanical.section'

type RelationKind =
  | 'contains'
  | 'supports'
  | 'connects'
  | 'drives'
  | 'slides'
  | 'rotates'
  | 'coaxial'
  | 'adjacent'
  | 'data_flow'
  | 'control_flow'
  | 'electrical'
  | 'message'

type SourceContentRef = {
  /** 内容寻址引用；读取方必须重新计算完整 SHA-256。 */
  ref: string
  sha256: string
  mediaType: 'application/json' | 'text/plain' | 'image/svg+xml' | 'model/step' | 'model/iges' | 'application/octet-stream'
}

type EvidenceBase = {
  quote: string
  documentDigest: string
  /** 原文或模型内容，供成文阶段复核 quote、段落和摘要。 */
  sourceContent: SourceContentRef
}

type EvidenceRef =
  | (EvidenceBase & { source: 'specification' | 'claims' | 'abstract'; paragraph: string })
  | (EvidenceBase & { source: 'drawing' | 'cad-model'; locator: string })
  | (EvidenceBase & {
      source: 'user-confirmed'
      confirmedBy: string
      confirmedAt: string
      basis: string
      confirmationReceiptRef: string
    })

type Component = {
  id: ComponentId
  name: string
  numeral?: string
  kind: 'structure' | 'moving' | 'power' | 'control' | 'material'
  parent?: ComponentId
  evidence: readonly EvidenceRef[]
}

type Relation = {
  id: RelationId
  source: ComponentId
  target: ComponentId
  kind: RelationKind
  direction: 'directed' | 'undirected'
  label?: string
  evidence: readonly EvidenceRef[]
}

type DrawingView = {
  id: ViewId
  kind: 'primary' | 'section' | 'detail' | 'auxiliary' | 'state'
  name?: string
  /** 视图名称与表达目的的逐条依据；空数组在 PDIR 通路为 unsupported。 */
  evidence: readonly EvidenceRef[]
  projection: 'first-angle'
  baseView?: ViewId
  scale?: number
  /** 外部几何或既有矢量内容的不可变引用；Solver 不读取路径字符串猜测内容。 */
  sourceContent?: SourceContentRef
}

type AnnotationTarget =
  | { kind: 'component'; viewId: ViewId; componentId: ComponentId; anchorId?: AnchorId }
  | { kind: 'relation'; viewId: ViewId; relationId: RelationId }
  | { kind: 'view'; viewId: ViewId }
  | { kind: 'figure'; figureId: FigureId }

type Annotation = {
  id: AnnotationId
  /** 同一标号、引线和辅助文字共享 groupId；id 仍逐对象唯一。 */
  groupId: AnnotationGroupId
  kind: 'numeral' | 'text' | 'leader' | 'view-name' | 'caption'
  target: AnnotationTarget
  text?: string
  /** 文本、标号目标与辅助说明的逐条依据；引线使用与同组标号相同的 EvidenceRef 项。 */
  evidence: readonly EvidenceRef[]
  /** 仅提示，不得作为唯一定位依据（ADR-003）；Solver 必须重新求解。 */
  anchorHintMm?: Point
}

/** 每个图型插件通过 declaration merging 声明本联合成员及其 JSON Schema。 */
type FigureTypePayload = FigureTypePayloadMap[keyof FigureTypePayloadMap]
interface FigureTypePayloadMap {
  'dot.raw': { version: 1; dot: string }
  'template.generic': { version: 1; template: string; sourceContent?: SourceContentRef }
  // 其余注册图型在此扩充；禁止 unknown、任意 JSON 或未版本化扩展字段。
}

type PdirDocument = {
  version: 1
  caseId: CaseId
  applicationType: ApplicationType
  components: readonly Component[]
  relations: readonly Relation[]
  sources: readonly SourceContentRef[]
  /** PDIR 通路出图前必须完成；digest 对排除本字段后的 canonical PDIR 计算。 */
  semanticConfirmation?: {
    status: 'approved'
    semanticDigest: string
    approvalReceiptRef: string
  }
}

type PdirFigure = {
  id: FigureId
  number: number
  typeId: DrawingTypeId
  views: readonly DrawingView[]
  /** 本图只引用案件级对象；期望清单与同图关系检查以这两个集合为边界。 */
  components: readonly ComponentId[]
  relations: readonly RelationId[]
  /** 无损保存该图型全部语义输入；坐标提示不是权威几何。 */
  payload: FigureTypePayload
  annotations: readonly Annotation[]
  constraints: readonly Constraint[]
  issues: readonly PdirIssue[]
}

type PdirSemantic = {
  document: PdirDocument
  figures: readonly PdirFigure[]
}
```

- `Constraint`、`PdirIssue`、`Shape`、`AppearanceRef`、`Point` 的完整定义见设计文档 §5.2 与 §5.4；本方案固定跨阶段字段。`FigureTypePayloadMap` 使用 declaration merging 由图型插件扩充，形成合并可扩展联合；消费端按注册表分派，未注册图型走 documented default 并 fail loud，不对该联合使用 `assertNever`。
- 每个图型插件必须登记版本化 TypeScript 类型、JSON Schema、`compile()`、`projectLegacy()` 与字段覆盖表。最低载荷为：流程图的节点形状和带标签后继；状态图的节点类型和转移条件；框图的块类型和边标签；层级树；电路的元件类型、连接及离散布局提示；曲线图的系列、数据点、坐标轴、单位与范围；时序图的消息标签、类型和激活标记；剖视图的几何来源引用、孔、剖切标记与标注输入；外观视图的视图名称、顺序与矢量来源引用。`dot.raw` 与 `template.generic` 保留带摘要的 opaque payload，只允许旧通路投影，不参与新案自动规划。
- M1 开工前必须产生“现行输入字段 → PDIR 字段／SourceContentRef → 还原字段”的逐图型覆盖矩阵。任何未映射字段、默认值展开差异或数组顺序差异都使覆盖矩阵不通过；不得用保存整份旧输入后原样返回代替 PDIR 往返验收。
- `components` 与 `relations` 位于 `PdirDocument`，每张图只引用其 branded id；同一部件在图1、图2 是同一个对象，`numeral` 唯一。标号表的 `componentId` 是既有先例，M1 的编译结果必须与该表对齐。
- `anchorHintMm` 和逐图型离散布局提示只用于兼容旧输入，不进入权威坐标；Solver 重新求解后的点是唯一写入值。
- 证据来源新增 `cad-model`：仅用于用户提供的 STEP/IGES/BREP 等几何文件，`quote` 写部件在模型中的路径或名称，`locator` 写可重定位的模型对象路径，`documentDigest` 取文件完整 SHA-256。`structured-input` 不是合法来源：结构化工具 JSON 中的部件必须由调用方逐条给出依据，或整案改走 B 层抽取。
- `drawing` 只指既有参考图，不得引用本方案正在生成的图（避免循环证据）。所有文本类依据都必须能通过 `sourceContent` 重新读取原文；只有摘要而没有来源内容时，`sourceIntegrity` 为 `not_assessed`。

关系词汇以本节的 12 种为唯一权威。标注方案的 9 种按以下映射并入：

| 标注方案 | 总方案 |
| --- | --- |
| `electrical_connection` | `electrical` |
| `connected_to` | `connects` |
| `coaxial_with` | `coaxial` |
| `relative_position` | `adjacent` |
| `message` | `message` |
| `data_flow` / `control_flow` / `contains` / `supports` | 同名保留 |

设计文档 §5.2 在 v2 中的 11 种词汇不含 `message`，且 `components` 为 id 数组；v3 已统一为本文的案件级对象模型。

标注方案的 `FigureExpectationManifest` 改为 PDIR-S 的投影：

```ts
function projectExpectation(pdir: PdirSemantic, figureNumber: number): FigureExpectationManifest
```

现行代码没有可保留的“期望清单”实现（`FigureExpectationManifest` 仅存在于标注方案）。M1 直接以投影作为唯一生成入口，不存在 `LegacyExpectation`；标注方案 A2 中原计划新建的提取器由该投影取代。

图型 id 迁移：

| 现行模型面 `figure_type` | 注册表 id | 说明 |
| --- | --- | --- |
| `flowchart` / `state_diagram` / `block_diagram` / `component_hierarchy` / `template` / `raw_dot` | `software.flow` / `software.state` / `system.block` / `system.hierarchy` / `template.generic` / `dot.raw` | 保留旧名作为 `legacyAliases`，工具输入继续接受 |
| `circuit` | `electrical.circuit` | |
| `plot` | `mechanical.plot` | |
| `cross_section` | `mechanical.section` | |
| `sequence_diagram` | `software.sequence` | |
| `appearance_view` | `appearance.view` | 本方案只保留现有能力，不扩展外观设计产品线 |
| 结构线稿（`generate_structure_figure`） | `mechanical.structure` | |

`DrawingTypeRegistry.resolve` 接受旧名并返回规范 id；`typeRef` 记录规范 id 与注册表版本。`dot.raw` 与 `template.generic` 虽为兼容投影保留注册项，但标记 `escapeHatch: true`，新案 `resolve()` 不返回它们。模型面词汇的变更单独走升级指南，M2 之前不改。

### 4.2 PDIR-G（全毫米，带归属）

```ts
type RendererAdapterId = 'svg-emitter' | 'graphviz' | 'freecad-techdraw'

type GeometryOwner =
  | { kind: 'component'; id: ComponentId }
  | { kind: 'relation'; id: RelationId }
  | { kind: 'view'; id: ViewId }
  | { kind: 'figure'; id: FigureId }
  | { kind: 'annotation'; id: AnnotationId }

type GeometryAnchor = {
  id: AnchorId
  viewId: ViewId
  componentId: ComponentId
  point: Point
  visibility: 'visible' | 'occluded' | 'not_assessed'
  source: 'auto' | 'explicit'
}

type PdirGeometry = {
  figureId: FigureId
  widthMm: number
  heightMm: number
  elements: readonly Geometry[]
  /** 数组形式可直接进入 JSON Schema；同一视图、部件、锚点 id 三元组唯一。 */
  anchors: readonly GeometryAnchor[]
}

type Geometry = {
  id: string
  /** 唯一对象身份；标注 id 只从 owner.kind === 'annotation' 的 owner.id 派生。 */
  owner: GeometryOwner
  viewId?: ViewId // 图号等案件／图级图元省略；视图内图元必填
  role: 'outline' | 'hatch' | 'centerline' | 'leader' | 'numeral'
      | 'symbol' | 'edge' | 'caption' | 'view-name' | 'axis' | 'data' | 'decoration'
  shape: Shape
  appearance: AppearanceRef // 指向 DrawingStyle 的档位
}
```

- 单位统一毫米；Solver 是唯一坐标写入者。图号、视图名、关系边、坐标轴与数据系列分别归属 figure、view、relation 或 annotation，不得伪造 ComponentId 满足归属检查。
- `anchors` 显式包含视图、部件、锚点 id、可见性与来源；FreeCAD 的逐视图可见性在这里表达，渲染脚本只消费结果。自动锚点只有在 `visibility: 'visible'` 且归属检查通过时才可计 `passed`。
- SVG 关联标识的落点：
  - 能定位到单个图元时，`data-dsh-entity="<ownerId>"` 直接写在既有图元上（`<line>`/`<text>`/`<path>`/`<circle>` 等），视图内图元同时写 `data-dsh-view="<viewId>"`；
  - 标号、引线和辅助文字写相同的 `data-annotation-id="<groupId>"`；当且仅当 `owner.kind === 'annotation'` 时另写 `data-dsh-annotation="<owner.id>"`，此时它必须与 `data-dsh-entity` 相同；其它 owner 不得携带第二份 annotationId；
  - 一条标注跨多个图元时才包 `<g>`；Graphviz 已有 `<g class="node|edge">` 时优先复用该组，不新增包装；
  - 文字转路径后属性仍在；若部署的 Inkscape 丢弃属性，则在根 `<metadata>` 写包含 owner、view、groupId 的映射表，其中 annotationId 从 owner 派生，复用 `svg-caption-metadata.ts` 的回写模式。
- M0 的字节等价判据只剥离新增属性与新增包装，不剥离既有结构；因此“能直接挂元素就不包组”是硬要求。每个图元先按 `GeometryOwner` 判别归属，再序列化 id，不要求所有图元都属于部件。`data-annotation-id` 必须等于该 owner 在 PDIR 中对应 `Annotation.groupId`，元素属性与 `<metadata>` 不一致即检查失败。

### 4.3 DrawingStyle（体例）

```ts
type TerminalStyle = 'none' | 'dot' | 'arrow'

type TerminalRule = {
  default: TerminalStyle
  thinWall?: TerminalStyle
  blackened?: TerminalStyle
  thinWallMaxMm?: number
}

type DrawingStyle = {
  id: string
  version: number
  basis: string // 基准图或规范条文出处
  extends?: { id: string; version: number } // 继承的上游体例；内置基线不设
  office: TargetOffice
  lineWidthsMm: { outline: number; thin: number; medium: number }
  fonts: { bodyMm: number; numeralMm: number; captionMm: number; viewNameMm: number; family: string }
  hatch: { angleDeg: number; spacingMm: number }
  leader: {
    labelGapMm?: number
    toleranceMm: number
    paperGapMinMm?: number
    requireLeaderLines: boolean
    clearanceMm: number
    pushStepMm: number
    pushLimitMm: number
    strategy: 'diagonal-first' | 'orthogonal-first'
  }
  sheet: { marginsMm: { top: number; right: number; bottom: number; left: number } }
  floors: {
    /** SVG 图面字高下限（渲染复核对 <text> 的量测口径）。 */
    minFontMm?: number
    /** 落版后字高下限（源图字号 × pageScale 的核算口径）。 */
    minCharHeightMm?: number
    minStrokeWidthMm?: number
    minSheetFillRatio?: number
  }
  terminal: {
    fallback: TerminalStyle
    metrics: {
      dotDiameterMm: number
      arrowLengthMm: number
      arrowWidthMm: number
    }
  }
  /** 所级可按图型覆盖默认值；案级不可改。 */
  types?: Readonly<Record<DrawingTypeId, Partial<Omit<DrawingStyle, 'id' | 'version' | 'basis' | 'extends' | 'office' | 'types'>>>>
}

type ResolvedStyle = {
  style: DrawingStyle
  chain: readonly { id: string; version: number }[]
  digest: string
  overrides: readonly string[] // 案级实际改写的字段路径
}
```

体例作用域采「所级基准 + 案级白名单覆盖」：

| 层 | 位置 | 维护者 | 继承对象 |
| --- | --- | --- | --- |
| 内置法域基线 | 随 `patent-tools` 发布，只读 | 插件维护者 | 无 |
| 图型默认 | `DrawingTypeRegistry` 的类型插件声明（如电路导线 0.25、曲线字号 3.2、剖视粗线 0.5/字号 3.5） | 插件维护者 | 内置法域基线 |
| 所级基准 | 工作区 `data/figure-styles/<office>.yml`，Config `figureStyleDir` 可改 | 所内质控或制图负责人 | 内置法域基线 + 图型默认 |
| 案级覆盖 | 案卷目录 `figure/style.yml`（默认 `data/cases/<caseId>/figure/style.yml`） | 本案代理人或制图员 | 所级基准的白名单字段 |

- `TargetOffice` 复用 `office-profile.ts` 的 `'cnipa' | 'pct' | 'uspto'`；每个目标法域一份所级基准，`office` 在合并链中必须一致，跨法域继承直接报错。
- 解析顺序：内置法域基线 → 图型默认 → 所级基准 → 案级覆盖，逐层深合并。`extends` 必须命中已知 `{id, version}`，循环继承、未知字段、非法覆盖都按配置加载失败处理，错误信息点名文件与字段路径。
- 案级白名单：`lineWidthsMm`、`fonts`、`hatch`、`leader.labelGapMm`、`leader.toleranceMm`、`leader.clearanceMm`、`leader.pushStepMm`、`leader.pushLimitMm`、`sheet.marginsMm`。`leader.paperGapMinMm`、`leader.requireLeaderLines`、`leader.strategy`、`floors` 与 `terminal` 只允许所级设置；案级不可覆盖。
- 法域下限由 `OfficeProfile` 持有：`sheet.marginsMm` 每边不得小于对应法域的页边距；有 `minCharHeightMm` 的法域（PCT/USPTO）`fonts` 不得低于该值，CNIPA 无该字段时只受 `floors.minCharHeightMm` 约束。案级覆盖只能更严，不能放宽。
- `ResolvedStyle.digest` 取合并后规范 JSON（键排序）的 SHA-256；`overrides` 列出案级实际偏离字段，验收记录与 CLI 输出都显示。
- 既有配置与常量的迁移映射：

| 现有项 | 目标 |
| --- | --- |
| `vector-figure.ts` 0.35、`circuit-diagram.ts` 0.25、`section-diagram.ts` 0.5、`freecad-structure-script.ts` 0.5 | 各图型插件的 `lineWidthsMm` 默认 |
| `plot-diagram.ts` 3.2、`section-diagram.ts` 3.5、`submission-page.ts` 4、`appearance-view-sheet.ts` 3.5 | 各图型插件的 `fonts` 默认 |
| `figureFontMm` / `dotFont` | 所级 `fonts` 默认与 `fonts.family`；Config 保留部署覆盖 |
| `figureMinFontMm` | `floors.minFontMm`（渲染字高）；Config 保留部署默认 |
| `figureMinCharHeightMm` / `figureMinStrokeWidthMm` / `figureMinSheetFillRatio` | `floors.minCharHeightMm` / `minStrokeWidthMm` / `minSheetFillRatio`（落版与版面口径）；Config 保留部署默认 |
| `figureLeaderClearanceMm` / `figureLeaderPushStepMm` / `figureLeaderPushLimitMm` / `figureLeaderGeometry` | `leader.clearanceMm` / `pushStepMm` / `pushLimitMm` / `strategy` |
| `figureLeaderLabelGapMm` / `figureLeaderLabelGapToleranceMm` / `figureRequireLeaderLines` | `leader.labelGapMm` / `toleranceMm` / `requireLeaderLines`（新增，T3 桥接） |
| `figureRequireCuttingMarks` | `DrawingRuleSet` 的图型规则，不进体例 |
| `figureTextToPath`、`figureRenderer`、`figureTargetOffice`、页面尺寸/方向/DPI/页边距覆盖、FreeCAD 开关、输出目录、图型功能开关 | 保留在 Config（部署选择） |

- 初始图型端子规则：

| 图型 | `default` | `thinWall` | `blackened` |
| --- | --- | --- | --- |
| `mechanical.section` / `mechanical.assembly` / `mechanical.structure` | `dot` | `arrow` | `arrow` |
| `mechanical.plot` / `electrical.circuit` / `process.*` / `system.*` / `software.*` | `none` | 不设置 | 不设置 |

- 薄壁判定用材料区域厚度与 `terminal.thinWallMaxMm` 比较；涂黑剖面读材料区域填充状态。两者都复用 `section-source.ts` 的材料区域结果；`insideRegion` 与 `matchRegions` 目前是模块私有函数，M0 必须把它们导出到可复用位置，并补 `SectionPart` 与 `LocatedRegion` 的形状适配（前者 `outline`/`holes`，后者多 `index`/`netAreaMm2`）。
- 端子尺寸由 `DrawingStyle.terminal.metrics` 提供，进入体例摘要；类型规则与注册表版本进入 `typeRef`，规则变更使旧证据失效。
- 逐件 `hatch` 与逐件 `strokeWidthMm` 仍是工具输入，覆盖体例默认值；体例只提供缺省与所级基准。
- `DrawingStyle.version`、`basis` 与 `ResolvedStyle.digest` 进入 artifact 摘要；体例变更使旧证据失效。

### 4.4 DrawingArtifact 与验收记录

```ts
type DrawingArtifact = {
  version: 2
  caseId: CaseId // FigureIntake 从案卷持久元数据读取；不得由单图输入摘要派生
  figureId: FigureId
  figureNumber: number
  /** 本图出图时的案件级快照；共享语义变化使同案旧 artifact 全部失效。 */
  pdir: PdirSemantic
  /** 可重读的 canonical PDIR-G；M1 影子阶段可缺省，M4 正式交付必须提供或有等效原始证据。 */
  geometryContent?: SourceContentRef
  /** HLR 等成文重检所需的原始证据；没有时相应检查为 not_assessed。 */
  supportingEvidence: readonly SourceContentRef[]
  typeRef: { id: DrawingTypeId; version: number; digest: string }
  styleRef: {
    id: string
    version: number
    digest: string
    chain: readonly { id: string; version: number }[]
    overrides: readonly string[]
  }
  engine: {
    renderer: RendererAdapterId
    flavor?: 'wasm' | 'cli' | 'python'
    version: string
    postProcessors?: readonly { id: string; version: string }[]
    environment: {
      /** 实际字体文件而非仅字体 family；缺失时不得承诺字节级可复现。 */
      fontFiles: readonly { family: string; sha256: string }[]
      rendererExecutableSha256?: string
      platform: string
    }
  }
  digests: {
    caseSourceDigest: string
    caseSemanticDigest: string
    figureSourceDigest: string
    configDigest: string
    environmentDigest: string
    artifactDigest: string
    ruleVersion: string
  }
  chain: {
    checkedSvgSha256: string
    deliveredSvgSha256: string
    sheetSvgSha256?: string
    rasterSha256?: string
    pdfSha256?: string
    docxSha256?: string
    deliveryManifestSha256?: string
  }
}

/** T1b/M0 的旧通路制品；不得伪装成 PDIR artifact，也不得用于 M4 后的正式交付。 */
type LegacyDrawingArtifact = Omit<DrawingArtifact, 'version' | 'pdir' | 'digests' | 'geometryContent'> & {
  version: 1
  /** 可重读的规范化旧输入 canonical JSON；不得只保存路径或摘要。 */
  inputContent: SourceContentRef
  /** legacy 不得伪造 PDIR-G；可使用 supportingEvidence 中已持久化的 HLR。 */
  geometryContent?: never
  digests: Omit<DrawingArtifact['digests'], 'caseSourceDigest' | 'caseSemanticDigest'> & {
    /** 规范化旧输入与已提交标号分配的完整 SHA-256；不引入 LegacyExpectation，也不是 caseSemanticDigest。 */
    legacySemanticDigest: string
  }
}

type VersionedDrawingArtifact = LegacyDrawingArtifact | DrawingArtifact

type FigureCheckName = 'renderCheck' | 'annotationCheck' | 'analysisComparison' | 'reproducibilityCheck' | 'evidenceCheck'
type CaseCheckName = 'setConsistency' | 'claimReferenceCheck' | 'claimRelationCheck'
type ApprovalScope = 'figure-plan' | 'figure-semantic' | 'figure-delivery' | 'evidence-confirmation'

/** 不包含 receiptRef 的待签发内容；receiptRef 只对这份 canonical payload 计算。 */
type ApprovalReceiptBase = {
  version: 1
  caseId: CaseId
  scope: ApprovalScope
  decision: 'approved' | 'rejected'
  reviewer: string
  reviewedAt: string
  issuer: string
}

type ApprovalReceipt = ApprovalReceiptBase & (
  | { scope: 'figure-plan'; planDigest: string }
  | { scope: 'figure-semantic'; semanticDigest: string }
  | { scope: 'figure-delivery'; artifactDigest: string; semanticDigest: string; deliveredSvgSha256: string }
  | { scope: 'evidence-confirmation'; evidenceDigest: string }
)

type ApprovalReceiptEnvelope = {
  /** `figure_review@<完整64位sha256>`；对 canonical ApprovalReceipt 计算，不覆盖本信封。 */
  receiptRef: string
  receipt: ApprovalReceipt
}

type EvidenceObjectAssessment = {
  object:
    | { kind: 'component'; id: ComponentId }
    | { kind: 'relation'; id: RelationId }
    | { kind: 'annotation'; id: AnnotationId }
    | { kind: 'view'; id: ViewId }
  assessments: readonly EvidenceAssessment[]
}

type EvidenceCheckReport = FigureCheckReport & {
  objects: readonly EvidenceObjectAssessment[]
}

type FigureChecks = {
  renderCheck: FigureCheckReport
  annotationCheck: FigureCheckReport
  analysisComparison: FigureCheckReport
  reproducibilityCheck: FigureCheckReport
  evidenceCheck: EvidenceCheckReport
}

type FigureAcceptanceRecord = {
  version: 1
  scope: 'figure'
  recordDigest: string // canonical JSON 排除本字段后的完整 SHA-256
  parentRecordDigest?: string
  generatedBy: { tool: string; version: string }
  /** `drawing_artifact@<完整64位sha256>`，唯一指向 LegacyDrawingArtifact 或 DrawingArtifact 的完整 canonical JSON。 */
  artifactRef: string
  artifactDigest: string
  checks: FigureChecks
  manualReview: {
    status: 'pending' | 'approved' | 'rejected'
    approvalReceiptRef?: string
    note?: string
  }
}

type CaseAcceptanceRecord = {
  version: 1
  scope: 'case'
  caseId: CaseId
  figures: readonly { figureNumber: number; artifactDigest: string; recordDigest: string }[]
  checks: Record<CaseCheckName, FigureCheckReport>
  summary: string
}

type FigureAcceptanceFile = {
  version: 1
  recordDigest: string // canonical JSON 排除本字段、包含 parentRecordDigest 后的完整 SHA-256
  parentRecordDigest?: string
  generatedBy: { tool: string; version: string }
  figures: readonly FigureAcceptanceRecord[]
  case: CaseAcceptanceRecord
}
```

摘要范围：

- `caseSourceDigest`：案件级规范化来源清单与各 `SourceContentRef` 的完整 SHA-256；`figureSourceDigest`：本图解析后的输入、其引用来源与已提交的标号分配。两者都不包含索引时间戳或输出路径；标号分配只取 `scope`、按 `componentId` 排序的 `numeral`。
- `caseSemanticDigest`：排除 `semanticConfirmation` 后的 canonical PDIR。任一共享组件、关系、标号或图规划变化都会产生新摘要，并使同案旧 artifact 与审批失效；只改单图 payload 时仍因案件快照变化而产生新 artifact，是否复用旧图由显式重建计划决定，不静默沿用旧证据。
- `configDigest`：影响几何的部署配置（渲染器、FreeCAD 开关、页面与输出选择）；体例由 `styleRef` 单独覆盖，不重复计入。
- `environmentDigest`：渲染器与后处理器版本、可执行文件摘要（可取得时）、实际字体文件摘要和平台。缺少实际字体文件摘要时，artifact 可生成，但 `reproducibilityCheck` 必须为 `not_assessed`，不得宣称字节级可复现。
- `artifactDigest`：v2 取 `caseSourceDigest` + `caseSemanticDigest` + `figureSourceDigest` + `typeRef` + `styleRef` + `configDigest` + `environmentDigest` + 渲染引擎与 `postProcessors` + `ruleVersion` + `pdir`；legacy v1 取 `legacySemanticDigest` + `figureSourceDigest` + `typeRef` + `styleRef` + `configDigest` + `environmentDigest` + 渲染引擎与 `postProcessors` + `ruleVersion`。两者都不包含 `chain`，不得把 legacy 摘要称为 `caseSemanticDigest`。
- `artifactRef`：对完整 `VersionedDrawingArtifact` canonical JSON 计算完整 SHA-256，包含 `chain`、全部摘要以及 inputContent／geometryContent／supportingEvidence 引用；artifact 不反向包含验收记录，因此没有循环引用。同一 `artifactDigest` 下任何 chain 或证据字段变化都产生新 `artifactRef`。读取方还须重算这些 SourceContentRef 的实际内容哈希。legacy 的 figureSourceDigest 必须与 inputContent 的规范化内容及已提交标号分配一致。
- `recordDigest`：对排除该字段后的验收记录 canonical JSON 计算完整 SHA-256，包含 `artifactRef`；文件级摘要包含 `parentRecordDigest`。canonical 规则固定对象键排序、数值格式、数组顺序和缺省字段，不允许把记录时间或输出路径纳入摘要。
- `chain`：复核落版 SVG、最终单图 SVG、拼版页、入文位图、PDF、DOCX 与交付清单分别记哈希。生成工具写 SVG 相关哈希；`build_patent_filing` 写盘并 read-back 后追加位图、DOCX 与交付清单哈希，先产生新 artifact 与 `artifactRef`，再产生指向它、带新 `recordDigest` 和 `parentRecordDigest` 的新验收文件，不原地改写旧版本。

验收与防伪：

- 验收记录由工具写出：`verify_patent_figure` 增加 `acceptance_out`，或新增只做汇总的验收工具。制图员负责调用工具、整理过程稿、提交人工复核，不手写 `passed`、哈希或检查清单；`generatedBy` 只是展示信息，不是真实性证明。
- 验收记录本身**不是权威**。`build_patent_filing` 先由验收记录中的 `artifactRef` 读取唯一 artifact，再通过 §4.5 的 `FigureVerification` 对每个 figure 重新计算可重算的检查，并重新计算 `chain` 中各文件的实际哈希；不一致即拒绝成文。v2 的转路径或位图输入从 PDIR-G／HLR 等原始证据重算；legacy v1 只能读取已持久化的规范化旧输入与 HLR 证据重算，且始终不是 PDIR 正式交付。输入不足时为 `not_assessed`，不得只凭 `generatedBy` 放行。
- `manualReview.approvalReceiptRef` 只接受可信存储中的 `ApprovalReceiptEnvelope` 引用。T1b 新增 `record_figure_review`，由宿主审批服务签发 canonical `ApprovalReceipt`、计算 receiptRef 并保存信封，再把 `approvalReceiptRef` 写入验收记录；模型、制图员和普通文件写入工具都不能签发。规划审批绑定 canonical `FigurePlan` 的 `planDigest`；出图前的语义审批绑定 `semanticDigest`，v2 取 `caseSemanticDigest`，legacy v1 取 `legacySemanticDigest`，不要求提前构造 artifact；交付审批同时绑定 `semanticDigest`、`artifactDigest` 与实际呈现给审批人的 `deliveredSvgSha256`。同一 artifactDigest 下 SVG 字节变化必须取得新 delivery receipt。`build_patent_filing` 通过 `ApprovalReceiptVerifier` 验证 receipt 的签发者、`caseId`、scope 对应的摘要与 decision，任何字段不匹配都拒绝。`approvalSource` 或 `generatedBy` 字符串本身不构成证据。
- 新 artifact 与验收文件分别通过内容寻址的只读制品保存为 `drawing_artifact@<完整64位sha256>` 与 `figure_acceptance@<完整64位sha256>`。现有 artifact store 需先扩展 JSON media type、对应扩展名与这两个白名单；既有 12 位摘要 ref 只保留给旧制品，新附图证据不得复用短摘要。工作流只引用 ref，`patent-filing` 经 `AcceptanceArtifactReader` 按“验收 ref → FigureAcceptanceRecord.artifactRef → VersionedDrawingArtifact”读取并逐级校验完整内容哈希。
- `figure-acceptance.json` 放在案卷输出目录，与 `figure-deliverable.md` 同级；同时作为 `figure-deliverable.md` 的机器可读附件登记进 worker contract。
- `build_patent_filing` 原有的图号门禁（`.svg` 必须带可见「图N」或 `captionInImage` 声明）保留；本方案只在其上追加证据与哈希校验。成文写盘后必须重新打开实际 DOCX 核对内嵌媒体；`verify_patent_filing` 增加验收文件／ref 输入，沿上述两级 ref 取得最终 artifact，对最终交付路径再次核验 DOCX 与媒体摘要，并输出内容寻址的最终交付引用。

### 4.5 契约放置与兼容

- `PDIR-S/G` 及其共享纯类型（branded id、`Component`、`Relation`、`Annotation`、`DrawingView`、`GeometryOwner`、`Geometry`、`Shape`、`SourceContentRef`、`EvidenceRef`）定义在 `packages/patent/patent-core/src/figure/pdir.ts`，作为 `DrawingArtifact` 与两个消费方共享的数据契约；`packages/patent/patent-tools/src/figure/pdir.ts` 重导出这些类型，并持有 `compile()`、`projectLegacy()`、逐图型 payload schema 与投影。当前阶段不拆包。
- `DrawingStyle`、渲染器适配器实现与坐标解析放在 `packages/patent/patent-tools/src/figure`；`DrawingArtifact` 需要的 `RendererAdapterId` 等纯联合类型随 artifact 放 `patent-core`。体例文件的读取、路径解析与 Config 注入放在工具层与 `wiring.ts`，`figure/` 只保留纯合并与校验，避免引擎面引入 IO。
- `DrawingArtifact`、`figure-acceptance.json` 与下述能力接口是跨包契约，JSON Schema 和纯类型放在 `patent-core`；`patent-core` 不放渲染、布局、文件读取或 FreeCAD 逻辑。两个消费方现已声明对 `patent-core` 的 peer/dev 依赖，本条不新增包依赖边。
- 成文重检使用完整的能力 seam，而不是跨包复制检查器：
  - **Service Definition**：`patent-core` 定义 `FigureVerification`、`AcceptanceArtifactReader`、`ApprovalReceiptVerifier` 的纯接口、输入输出与错误分类；
  - **Service Provider**：`patent-tools` 提供实际渲染／标注／一致性／来源完整性检查，`patent-workflow` 提供只读 artifact 与验收制品的两级引用读取，宿主审批服务提供四类 scope 的 receipt 验证；
  - **Consumer**：`patent-filing` 只通过工具工厂注入的接口调用三者。`figureEvidenceGate: 'error'` 时任一提供方未接线即 `setup_required`，不得退化为只校验 JSON 字段。
- 宿主在真实 Loader／应用组合中完成接线，并增加非手工 `ctx.plugin()` 的组合测试：正式成文必须沿真实入口调用提供方；替换提供方后，成文结果随之变化。`patent-filing` 与 `patent-workflow` 不因此新增对 `patent-tools` 的依赖。
- `patent-tools` 写出 artifact 时校验一次，`patent-filing` 读入时再校验一次。出现 Web UI、SDK 或 Python 运行时等第二个 PDIR 消费方，或 `patent-core` 的 schema 需要引用渲染器实现类型时，再拆独立契约包。
- `DrawingArtifact` 的 JSON Schema 带 `version: 2`，`LegacyDrawingArtifact` 带 `version: 1`，`figure-acceptance.json` 带 `version: 1`；验收记录以 artifactRef 指向的 artifact `version` 分派读取，未知版本 fail loud，不做静默降级。M4 后正式成文只接受 v2，并要求 geometryContent 或足以重算的 supportingEvidence；legacy v1 仅限 T1b–M3 的草稿与迁移通路。
- 旧的 `consistent` / `covered` 字段保留一个发布周期用于展示；代码中除工具展示层外没有内部消费者，工作流改读 `status`。删除时写升级指南。
- 升级指南至少覆盖：`figure-acceptance.json`、legacy artifact v1 与 PDIR artifact v2（新契约）、验收记录新增 `artifactRef`、delivery receipt 新增 `deliveredSvgSha256`、`figure_type` → 注册表 id 的别名策略、体例配置迁移（Config 项 → `DrawingStyle`）、四态状态字段替代 `consistent`/`covered`、`not_assessed` 命名替代原子的 `unassessed`、`generate_patent_figure` 输入新增逐部件 evidence 字段、审批自述字段改为 `approvalReceiptRef`、单源摘要拆为案件／单图摘要、最终验收文件版本链与完整摘要 ref。

## 5. 状态、权限与证据

### 5.1 四态与三档

```ts
type FigureCheckStatus = 'passed' | 'failed' | 'not_assessed' | 'not_applicable'

type FigureSeverity = 'blocking' | 'advisory' | 'manual'

type FigureFinding = {
  check: string
  severity: FigureSeverity
  message: string
  locator?: { figureNumber: number; view?: string; numeral?: string; paragraph?: string }
}

type FigureAssessmentIssue = {
  code: string
  check: string
  message: string
}

type FigureCheckReport = {
  status: FigureCheckStatus
  findings: FigureFinding[]
  assessmentIssues: FigureAssessmentIssue[]
  summary: string
}
```

`FigureAssessmentIssue.code` 的完整封闭联合见标注方案 §6.2；本方案只固定报告结构。

映射规则：

| 严重度 | 对状态的影响 | 说明 |
| --- | --- | --- |
| `blocking` | `failed` | 确定性判据命中即阻断 |
| `manual` | `not_assessed` | 机器不判，明确需代理师确认，不得计入通过 |
| `advisory` | 不改变状态 | 提示级；全部检查完成且无 blocking/manual 时仍可 `passed` |

门禁口径以生成侧的 `blockingFindings` 为准：除 `not-measured` 与 `advisory` 外的发现都按 `blocking` 处理。`review/figure-findings.ts` 的 `warning`/`info` 只用于评审报告展示，不改变门禁状态。旧的 `error/warning/info` 在过渡期按上表映射；`not-measured` 映射为 `not_assessed`，不得当作通过。

### 5.2 聚合规则

- 任一必需检查存在 `blocking`：`failed`；
- 无 `blocking`，但任一必需检查存在 `manual` 或未完成：`not_assessed`；
- 所有必需检查完成且无 `blocking/manual`：`passed`；
- 某单项依法或按图型不适用：`not_applicable`；
- 全部必需检查均为 `not_applicable`：报告为 `not_applicable`，由具体门禁决定是否放行。

`findings.length === 0` 不再作为交付依据。工作流、成文与评审统一读 `status`。

命名迁移：现有 `figure-consistency` 原子输出 `figure_consistency_scope: 'unassessed' | 'not-applicable'` 与 `figure_consistency_passed: false`。M4 改为 `not_assessed` / `not_applicable` 与结构化 `status`，并同步原子的 `outputSchema`、工作流 JSON 校验与测试；过渡期两者并存一个发布周期。

### 5.3 证据门禁与迁移模式

证据验收分为两个独立事实，任一都不能由另一项代替：

```ts
type EvidenceAssessment = {
  /** 对排除 confirmationReceiptRef 的 canonical EvidenceRef 计算完整 SHA-256，避免与确认回执循环引用。 */
  evidenceDigest: string
  sourceIntegrity: 'passed' | 'failed' | 'not_assessed'
  semanticSupport: 'approved' | 'rejected' | 'pending' | 'not_assessed'
  /** 覆盖 caseSemanticDigest 的 figure-semantic receipt；legacy 通路只作草稿复核。 */
  approvalReceiptRef?: string
}
```

- `sourceIntegrity` 由确定性工具检查：`sourceContent` 可读、完整 SHA-256 与 `documentDigest` 一致、`quote` 在声明来源中逐字存在、段落或 `locator` 可定位。引用真实原文但挂在错误部件或关系上，不影响本项结果，却绝不能据此判 `semanticSupport` 通过。每条 EvidenceRef 的评估进入 `FigureAcceptanceRecord.checks.evidenceCheck.objects[]`，不得只保留聚合状态；成文阶段按 `artifactRef` 重读 PDIR 和来源并重算。
- `semanticSupport` 由审批通道确认“声明的原文是否支持该部件、关系、标注或视图”。M2 的 PDIR 通路在出图前必须取得覆盖 `caseSemanticDigest` 的 `figure-semantic` approval receipt；仅确认 `FigurePlan` 的图号和视图数量不等于语义获批。`user-confirmed` 单条依据还需 `scope: 'evidence-confirmation'`、绑定同一 `caseId + evidenceDigest` 的 ApprovalReceipt，并由同一 `ApprovalReceiptVerifier` 验证；`EvidenceRef.confirmationReceiptRef` 指向其信封。
- `Component` 与 `Relation` 的 `evidence` 为空：该对象进入 `PdirIssue { code: 'unsupported' }`。文本标注、关系标签与视图目的同样要有来源或纳入语义审批，不得利用 evidence 只挂在部件上的空隙加入无依据文字。
- 强制方式按输入通路判定：
  - 旧 JSON 通路（T1b–M3 的止血与双写兼容路径）：`unsupported` 以 `advisory` 报出，对象照常渲染；只用于草稿与存量案件迁移。
  - PDIR 通路：`unsupported`、`sourceIntegrity: 'failed'` 或 `semanticSupport` 非 `approved` 均以 `blocking` 报出，对象不渲染；M2 起新案默认走这条路。
- 证据来源规则：
  - `specification` / `claims` / `abstract`：必须带段落编号、原文片段与可重读来源；文档摘要变化使依据失效。
  - `drawing`：只指既有参考图，不得引用正在生成的图；`locator` 必须指明图号、视图或区域。
  - `cad-model`：用户提供的几何文件；`quote` 写部件在模型中的路径或名称，`locator` 写模型对象路径，`documentDigest` 取文件完整 SHA-256。
  - `user-confirmed`：必须记录确认人、时间、依据与可信 `evidence-confirmation` receipt，缺一视为空引用；receipt 不得绑定包含 confirmationReceiptRef 自身的摘要。
  - 结构化工具 JSON 不是来源本身；直接调用工具时必须逐部件给出上述依据，或由 B 层从说明书抽取后再完成语义审批。
- **M4 进入条件**：工作流的制图员路径必须先具备证据供给、来源完整性复核与 PDIR 语义审批能力。未满足前不得删除旧 JSON 通路；M4 的排期以该条件为前置，而不是按日期推进。
- M4 删除旧 JSON 通路后，`enforce` 成为唯一行为；长期规则由 `DrawingRuleSet` 持有（证据强制、图型形式规则、端子规则），随类型注册表版本化。
- 存量案件在 M2–M4 期间可继续走旧通路重新生成；M4 后重新生成或重新交付必须补 evidence、来源完整性与语义审批。已提交或授权的案件不追溯。

## 6. 迁移路线

### 6.1 双轨与依赖

- **T 轨道（止血）**：T1a 先修状态语义，T1b 再接验收记录、可信审批与成文证据；T2/T3 修标注。只有 T2/T3 的临时几何修补标记 `@legacy`，状态与证据代码由 M0/M4 复用。
- **M 轨道（架构）**：按设计文档 M0–M5 推进 PDIR、类型注册表、Solver 与证据。
- 迁移开关 `figurePlanning`、`figureLayoutSolver` 是临时项，M4 完成后删除；证据强制由输入通路决定，长期规则进 `DrawingRuleSet`。

依赖顺序：

| 阶段 | 依赖 | 说明 |
| --- | --- | --- |
| T1a 状态语义 | 无 | 可立即开始 |
| T1b 证据传输与审批 | T1a、§4.5 能力接口与提供方接线 | 只实例化 `LegacyDrawingArtifact v1`；验收 schema、artifactRef／receiptRef、legacy semanticDigest、交付 SVG 绑定与成文 read-back；不得要求 M1/M2 的 PDIR 能力 |
| T2 端点与严格复核 | 无 | 与 T1a/T1b 并行 |
| T3 净距与关联 | T2 | 复用 T2 的端点结果；关联属性只作 legacy 子集，M0 收敛到 GeometryOwner |
| M0 身份、标号事务与体例 | T1a、v3.2 类型冻结、baseline corpus | 跨进程标号分配与 SVG 身份先行；只实例化 legacy artifact v1，v2 schema 冻结但不填空 PDIR |
| M1 PDIR 影子 | M0、逐图型字段覆盖矩阵 | 双写、无损还原与逐字节等价；从本阶段起可实例化 artifact v2，但语义未审批前只作影子制品 |
| M2 语义与规划 | M1、语义审批通道 | 语义抽取、类型注册表、来源完整性、逐对象 evidenceCheck 与 PDIR 语义确认 |
| M3 布局求解 | M1 | 可与 M2 并行；使用逐视图锚点 |
| M4 审计与证据 | T1b、T2、T3、M2、M3、工作流证据供给 | 四态、三档、验收、成文门禁；正式成文只接受 artifact v2，旧通路此时才可删除 |
| M5 标注桥 | M0、M1、M2、M3；完成和正式交付另需 M4 | 标注 patch 与说明书联动；重渲染必须经 Solver，patch 后重新审批 |

如果只能单线推进，按 T1a → T1b → T2 → M0 → M1 → M2 → M3 → M4 → M5 执行，T3 在 T2 之后插入。T1a 可以独立交付；T1b 不得因 schema 已落盘就宣称完整证据链完成。

### 6.2 T 轨道

**T1a 状态语义**

- 内容：A1 四态与下游状态消费，不包含完整验收链。
- 验收：
  - `compare_patent_figure_analysis` 收到空期望＋空识别时为 `not_assessed`；
  - `check_claim_figure_coverage` 收到空 `bindings`、`check_patent_figure_consistency` 收到空 `figures` 时仍报 `invalid_tool_input`；
  - 明确缺陷与未量测同时存在时为 `failed`，未量测不得被空 findings 掩盖。
- 回滚：保留旧布尔字段一个发布周期；状态语义变更写升级指南。

**T1b 证据传输与审批**

- 内容：A5 验收 JSON、legacy artifact v1 与两级只读引用；可信 `ApprovalReceipt`／信封和 `record_figure_review`；§4.5 三个能力的定义、提供方与真实组合接线；A6 成文哈希、图号门禁、DOCX read-back 与最终 `verify_patent_filing` 复核。本阶段 semanticDigest 明确取 `legacySemanticDigest`，不创建空 PDIR；`evidenceCheck` 只记录旧通路已有证据，否则为 `not_assessed`。正式交付所必需的 `annotationCheck` 在 T2/T3 前保持 `not_assessed`，因此本阶段只能交付草稿证据链，不得宣称正式附图已可交付。
- 验收：
  - 手工改写验收 JSON、伪造 `generatedBy`、手写 `approvalSource: 'user'` 或自制 artifact ref 均在成文门禁失败；
  - receipt 绑定其他案件、其他 artifact、其他 scope 或旧 semanticDigest 时失败；
  - 同一 artifactDigest 下更换 deliveredSvgSha256 后，旧 delivery receipt 必须失败；
  - 验收 ref 能定位唯一 artifactRef；build 追加哈希后产生新 artifactRef 与新验收版本，旧版本保持只读；
  - planDigest 与 receiptRef 可从各自 canonical payload 重算，摘要输入不包含自身；
  - SVG/位图/PDF/DOCX 哈希不符拒绝成文；
  - 成文写盘后替换 DOCX 内嵌媒体，最终 `verify_patent_filing` 失败；
  - `figureEvidenceGate: 'error'` 缺少任一能力提供方时报 `setup_required`，不得降级为字段检查；
  - 真实 Loader／应用入口完成一次受控草稿成文，证明三个能力并非只在手工单元测试上下文可用；必需检查仍为 `not_assessed` 时正式交付持续阻断。
- 回滚：保留旧布尔字段与旧验收字段一个发布周期；新审批 receipt 不被旧构建识别时，旧构建只能按草稿处理，不能显示正式通过。

**T2 端点与严格复核**

- 内容：A4 的 `gateRenderedSvg` 返回状态与哈希；A4A-1 剖视图显式锚点归属与材料区域校验；DOT 取消包围盒静默回退；FreeCAD 逐视图可见性的测试缝。
- 验收：
  - 无效显式锚点报 `invalid_tool_input`；
  - DOT 求交失败标 `not_assessed`；
  - FreeCAD 第二视图被遮挡不得静默通过；
  - 没有测试缝时不宣称逐视图可见性完成。
- 回滚：DOT 保留 `figureLeaderGeometry: 'orthogonal-first'` 一键回退；严格门禁按配置关闭。

**T3 净距与关联**

- 内容：A4A-2 的源图毫米净距与 `pageScale` 报告；`data-dsh-entity` / `data-annotation-id` 关联标识（按 §4.2 的落点规则）；`figureLeaderLabelGapMm` 作为 Config 桥接。T3 先落源图判定与纸面报告，`paperGapMinMm` 下限判定在 M3 接入。T3 的关联属性只覆盖旧通路可确定的 component／annotation id，标记 `@legacy`，不宣称已实现五类 GeometryOwner；M0 必须复用同一序列化规则并收敛身份来源，不另建第二套属性。
- 验收：
  - 标号 `1/10/100` 在源图口径落入容差；
  - 两图一页与摘要附图分别报告纸面值；
  - 文字转路径后仍能关联标号与引线；
  - 新增属性不产生新的组包装（除标注跨多图元的情况）。
- 回滚：配置缺省不设置时不判定；删除新增字段即回到现状。

### 6.3 M0–M5

| 阶段 | 内容 | 验收 | 回滚 |
| --- | --- | --- | --- |
| M0 身份、标号事务与体例 | baseline corpus；`GeometryOwner` 与 SVG 关联 id；跨进程原子标号分配；`DrawingStyle`；`LegacyDrawingArtifact` v1 骨架与 artifactRef；冻结 `DrawingArtifact` v2 schema 但不实例化；导出 `insideRegion`/`matchRegions` | corpus 中每份产物剥离新增属性与新增包装后逐字节一致；每个图元按联合类型有合法 owner，标注属性只从 owner 派生；两个真实进程并行出图不撞号、不旧号新图；style 与环境摘要进 legacy artifact；inputContent 可重读且 legacySemanticDigest 可重算；体例非法继承 fail loud | 删除新增字段/文件；关闭体例解析并恢复常量；标号锁失败时停止新生成，不回退为非原子写入 |
| M1 PDIR 影子 | 逐图型 `FigureTypePayload` 与 SourceContentRef；`compile(input)` → PDIR-S；PDIR-S → 现有 DOT/JSON；期望清单投影；标号表对齐；实例化影子 artifact v2 | 字段覆盖矩阵无未映射项；corpus 输入经 PDIR 还原后与现状逐字节一致；案件／单图摘要对同输入稳定且不含时间戳；artifactRef 指向完整 v2 而非 legacy v1；不得以原样返回旧输入伪造往返 | 删除双写调用 |
| M2 语义与规划 | 复用章节契约抽取部件／关系／EvidenceRef；来源完整性验证；逐对象 `evidenceCheck`；`DrawingTypeRegistry`；`FigurePlan` 与覆盖 caseSemanticDigest 的语义审批；申请类型规则裁剪 | 引用可重读且 quote/段落匹配；每个评估带 evidenceDigest 并进入验收记录；真实原文挂到错误关系时 semanticSupport 仍不通过；未审批 PDIR 不出图；旧 JSON 缺 evidence 仅 advisory；注册表旧名可用且 escape hatch 不参与新案规划 | 开关 `figurePlanning`：`legacy` / `ir` |
| M3 布局求解 | 按图型把坐标决策搬进 Solver；LeaderSolver；`GeometryAnchor` 按视图记录归属与可见性；端子按材料区域求解；删除 T2/T3 临时路径 | 同一输入新旧模式产物等价（逐图型容差在实施前冻结）；多视图同部件使用不同锚点；标号与引线按 groupId 唯一关联；净距与端子检查通过；渲染器不含坐标决策 | 开关 `figureLayoutSolver` |
| M4 审计与证据 | 四态 + 三档；验收版本链；工作流 JSON 校验；成文经能力重检；可信审批验证；删除旧 JSON 通路 | 空输入/未量测/跳过检查各自 `not_assessed`；伪造审批或短摘要 ref 失败；`manual` 不计通过；正式成文只接受 artifact v2 并拒绝过期证据；旧通路调用报错；最终 DOCX read-back 通过 | 保留旧验收字段一个版本；回退到 M3 构建恢复旧通路，但不得继承新构建的正式通过状态 |
| M5 标注桥 | `AnnotationBridge`；px → user unit → mm；`AnnotationPatch` 绑定 artifactRef、artifactDigest 与 annotation group；`SpecLinkFinding`；经 Solver 重渲染；产生新 artifactRef 并重新取得 semantic／delivery receipt | 真实案件把标号 12 的引线移到同一部件的另一可见锚点，重渲染后标号仍为 12、目标部件不变、其余图元逐字节不变；跨视图 patch 不错用锚点；旧 artifactRef 与旧 receipt 不复用；说明书未同步段落可定位；M4 未完成时不得正式交付 | 删除 bridge 调用 |

M5 的重渲染必须在 M3 之后：patch 若绕过 Solver，会形成第四条坐标写入路径，与架构决定 1 冲突。研发可与 M4 并行，但阶段完成和正式交付必须以 M4 为前置；若业务要求提前演示，只能交付“仅改文字/视图名”的窄 patch，明确不承诺几何稳定性，不签发正式 delivery receipt。

### 6.4 A1–A6/A4A 映射

| 标注方案 | T 轨道 | M 轨道 | 处理 |
| --- | --- | --- | --- |
| A1 状态语义 | T1a | M4 | 四态先落，M4 接三档与成文 |
| A2 期望清单 | — | M1/M2 | 改为 PDIR-S 投影，类型注册表键控；无旧实现可保留 |
| A3 关系比对 | — | M2/M4 | 关系词汇统一后合并 |
| A4 几何与严格复核 | T2 | M3/M4 | 复核接入 PDIR-G |
| A4A-1 显式锚点 | T2 | M0/M3 | 三通路修补收敛到 Solver；复用导出的材料区域函数 |
| A4A-2 净距与证据 | T3 | M0/M3/M4 | `labelGapMm` 迁入 `DrawingStyle` |
| A5 工作流证据 | T1b | M4 | 验收记录以完整 artifactRef 引用 artifact，并登记进 worker contract；T1b 只引用 legacy v1 |
| A6 成文绑定 | T1b | M4/M5 | 交付哈希、能力重算、图号门禁与最终 DOCX read-back |

## 7. 标注专项的最终落点

### 7.1 端点归属

- 显式锚点必须带 `viewId + componentId + anchorId`，或能唯一解析到这三项；无效显式点报 `invalid_tool_input`。跨视图不得复用同一个二维点或可见性结论。
  - DOT：节点 id 已是组件身份，直接使用；复合节点还需目标子轮廓或 targetPoint 消歧。
  - 剖视图：显式 `labels[].from` 先按材料区域唯一归属解析；落在孔内、区域外或跨两个区域即失败。复用导出的 `insideRegion` / `matchRegions`，并补 `SectionPart` 到 `LocatedRegion` 的适配。
  - FreeCAD：每个 `GeometryAnchor` 独立记录视图、三维来源点、投影点和可见性；当前无可见性证据时 `not_assessed`。
- 自动锚点由 Solver 生成，记录 `source: 'auto'`；经过归属与逐视图可见性校验后计 `passed`。
- 无法从几何上确认归属或可见性：`not_assessed`，要求人工复核或显式锚点；人工复核只针对 `not_assessed`，其 delivery receipt 必须绑定包含这些锚点的新 artifactDigest 与实际复核的 deliveredSvgSha256。
- FreeCAD 逐视图可见性需要一次带隐藏线的 HLR；测试缝用 fake `FreeCAD`/`TechDraw` 或录制 HLR，CI 没有 `freecadcmd` 时自跳过，真实 FreeCAD 信号由独立宿主依赖 job 提供。

### 7.2 净距

- 净距定义：引出线非部件端到标号文字框边的最短距离。
- 默认基准是源图毫米：`labelGapMm` 与 `toleranceMm` 都在源图口径判定。
- 落版与拼版按实际 `pageScale` 计算 `paperGapMm = sourceGapMm × pageScale`，写入 `annotationCheck`。
- 主附图版式：所级设置 `paperGapMinMm` 时，纸面值低于下限报 `failed`，由版式或源图净距调整解决；未设置时只报告。
- 摘要附图等其它版式：报告纸面值；低于下限报 `advisory`，不阻断。
- 固定纸面净距只在部署显式要求某版式时启用：在检查前按该版式求解，生成版式专属 artifact；同一张图用于多个版式时各自持有产物与证据。
- `ResolvedStyle.style.leader.labelGapMm` 是唯一源图配置源；案级覆盖只改这一个字段，解析后的值进入 `styleRef.digest`。缺省不设置时不判定，所级或案级显式设置后生效；建议内控起点 `1.0 ± 0.2 mm`，先用样图确认。
- 既有 `leader.clearanceMm` 是引线避让净距（0.5 默认），与 `labelGapMm`（引线端到文字框）是两个判据；文档、配置与报告都必须分开命名，不得混用。

### 7.3 关联标识

- 标号、引线与部件通过 `data-annotation-id="<groupId>"`、`data-dsh-annotation="<owner.id>"`、`data-dsh-entity="<ownerId>"` 与 `data-dsh-view="<viewId>"` 关联；annotation 属性只从 annotation owner 派生并与 entity 相同，单图元能承载时不为分组而分组；根 `<metadata>` 保留同一组字段的映射表作为第二路径。
- 验收记录的 `annotationCheck` 记录 groupId、从 owner 派生的 annotationId、标号、部件、视图、anchorId、归属、可见性、源图净距、`pageScale`、纸面净距、锚点来源与状态。
- 文字转路径、拼版缩放或修改标注目标后，旧证据失效并重新计算。修改目标部件或视图必须产生新 artifactDigest、artifactRef 和新 delivery receipt，不能只更新 SVG 属性。

### 7.4 端子

- 端子按图型求解：锚点落在薄壁区域用 `thinWall`，落在涂黑剖面用 `blackened`，其余用类型 `default`；类型未声明规则时用 `DrawingStyle.terminal.fallback`。
- `dot`：圆心在材料区域内，整圆不越出可见轮廓，直径取 `metrics.dotDiameterMm`。
- `arrow`：箭尖落在可见轮廓上，方向沿指向材料内部的方向，长度与宽度取 `metrics.arrowLengthMm` / `arrowWidthMm`。
- `none`：引线止于锚点，不画端子；流程图、框图、电路图、曲线图使用这一档。
- 检查项：端子不压其它轮廓、圆点不落空腔、箭头方向不反、端子不与标号文字重叠。失败按 `blocking` 报出。
- 渲染：`svg-emitter` 直接画 `<circle>` 或箭头路径；Graphviz 若不能用毫米控制端子尺寸，则在后处理阶段绘制或把该类型绑定到 `svg-emitter`；FreeCAD TechDraw 用引线端点样式，画不出来时该图型回退到 `svg-emitter`。
- 端子样式、尺寸与类型规则版本进入 artifact；任一变更使旧证据失效。

## 8. 测试与验收矩阵

M0/M1 的等价性验收统一使用 **baseline corpus**：M0 开工前在 `packages/patent/patent-tools/tests/fixtures/figure-baseline/` 录制并在清单登记，不再以 spec 数量作为口径。每类入口至少包含最小输入、完整可选字段、边界值与非法输入；覆盖 Graphviz WASM／CLI、多面板、跨图续号、文字转路径、落版比例和错误／警告输出。结构线稿与剖切来源使用录制 HLR／几何 fixture，真实 FreeCAD 由独立宿主依赖 job 验证。等价比较覆盖 SVG 字节、错误码、诊断、输出顺序和文件副作用；M3 的逐图型数值容差必须在实施前写入清单，不能在失败后临时放宽。

除 corpus 外，每个能力 seam 都要通过真实 Loader／应用入口做组合验收，不能用只组装 `ctx.plugin()` 的单元测试替代。并行标号测试必须使用两个真实进程；审批伪造测试必须覆盖“内容合法但签发来源不可信”的输入。

| 层级 | 场景 | 预期 |
| --- | --- | --- |
| T1a 状态 | `compare_patent_figure_analysis` 空期望＋空识别 | `not_assessed` |
| T1a 状态 | 明确缺陷＋未量测 | `failed` |
| T1a 输入 | `check_claim_figure_coverage` 空 `bindings`、`check_patent_figure_consistency` 空 `figures` | `invalid_tool_input` |
| T1b 证据 | 手工改写验收 JSON、伪造 generatedBy 或短摘要 ref | 成文门禁重算失败 |
| T1b 证据 | 手写 approvalSource、自制 receipt、跨 artifact／scope 复用 receipt | 不被接受 |
| T1b 审批 | artifactDigest 不变但 deliveredSvgSha256 改变 | 旧 delivery receipt 失效 |
| T1b 摘要 | planDigest／receiptRef 对 canonical payload 重算 | 稳定且不需要预先知道自身摘要 |
| T1b 引用 | build 前后两级 ref 解析 | 各定位唯一 artifact；build 后 artifactRef 与 recordDigest 均更新 |
| T1b 成文 | SVG/位图/PDF/DOCX 哈希不符 | 拒绝成文 |
| T1b 能力 | 正式档缺少验证、制品读取或审批验证提供方 | `setup_required` |
| T2 端点 | 图外、孔内、空腔、错误部件 | 失败 |
| T2 端点 | DOT 求交失败 | `not_assessed`，无包围盒回退 |
| T2 端点 | FreeCAD 第二视图被遮挡 | 换点或 `not_assessed` |
| T3 净距 | `1/10/100`、各方向、各通路 | 源图净距落入容差 |
| T3 净距 | 两图一页、摘要附图 | 报告源图值、`pageScale`、纸面值 |
| T3 关联 | 文字转路径后 | 元素属性或 `<metadata>` 仍可关联 |
| M0 身份 | baseline corpus 剥离新增属性/包装；figure/view/relation/annotation 图元 | 逐字节一致；owner 类型合法 |
| M0 标号 | 两个真实进程并行分配不同部件 | 不撞号、不保留旧号新图，摘要指向已提交分配 |
| M0 体例 | 未知字段、循环 `extends`、跨法域继承 | 加载失败，点名文件与字段 |
| M0 环境 | 同 family 不同字体文件、缺少字体摘要 | environmentDigest 不同或 reproducibilityCheck 为 `not_assessed` |
| M0 体例 | 同一输入解析两次 | `styleRef.digest` 相同 |
| M0 过渡契约 | M0 写出 artifact | 只能是 legacy v1；不要求或伪造 PDIR，v2 schema 已冻结 |
| M1 PDIR | baseline corpus 输入往返、逐字段覆盖矩阵 | 逐字节一致；无未映射字段、无旧输入旁路 |
| M1 摘要 | 同输入重复编译、索引时间变化 | 案件／单图摘要不变 |
| M2 语义 | 章节 → 部件/关系/evidence | quote 可重读、段落匹配、semanticDigest 稳定 |
| M2 语义审批 | 真实原文支持其他关系、PDIR 未获语义审批 | `blocking`，对象不渲染 |
| M2 证据 | PDIR 输入缺 evidence | `blocking`，对象不渲染 |
| M2 证据 | 旧 JSON 输入缺 evidence | `advisory`，对象渲染 |
| M2 证据 | 逐对象 EvidenceAssessment 进入 evidenceCheck | 每条带 evidenceDigest、来源状态和语义 receipt ref；成文可重算 |
| M2 证据 | user-confirmed receipt 跨 caseId／evidenceDigest 复用 | `ApprovalReceiptVerifier` 拒绝 |
| M2 规划 | `FigurePlan.excluded` 有排除项 | 理由可读 |
| M2 类型 | `DrawingTypeRegistry.resolve` 旧名与新 id | 纯函数、确定性排序、别名可用 |
| M3 布局 | 同一输入新旧模式 | 等价（容差写明） |
| M3 净距 | 主附图纸面值低于 `paperGapMinMm` | `failed` |
| M3 净距 | 摘要附图纸面值低于下限 | `advisory`，不阻断 |
| M3 净距 | 同一图用于两个版式 | 各自 artifact，哈希独立 |
| M3 端子 | 机械剖面锚点在材料内 | `dot` |
| M3 端子 | 薄壁或涂黑区域 | `arrow` |
| M3 端子 | 流程图/框图 | `none` |
| M3 端子 | 圆点越出轮廓或落空腔 | `failed` |
| M3 端子 | 箭头方向反向 | `failed` |
| M3 锚点 | 同一部件在两个视图中的可见性不同 | 各自 anchorId；遮挡换点或 `not_assessed`，不共享结论 |
| M3 关联 | 同部件多个标号／引线组 | groupId 唯一关联，不串号 |
| M4 审计 | 四态 + 三档 | `manual` 不计通过 |
| M4 工作流 | JSON schema / 摘要 | 不匹配即阻断 |
| M4 证据 | 工作流未提供 evidence、来源复核或语义审批 | M4 进入条件未满足，不删除旧通路 |
| M4 成文 | 成文后追加 `docxSha256` | 生成新 artifactRef、`recordDigest` 与 parent，旧 artifact 和旧记录不改 |
| M4 成文 | 正式档输入 legacy artifact v1 | 拒绝正式交付，不回退为 PDIR 通过 |
| M5 标注 | 改标号/引线后经 Solver 重渲染 | 其余图元逐字节不变；产生新 artifactRef 并重新审批，旧 receipt 失效 |
| 跨阶段 | 成文 read-back 后替换 DOCX 内嵌图片 | 最终 `verify_patent_filing` 媒体核验失败 |

第 8 节不替代标注方案 §9 的专项用例；T 轨道的验收以标注方案为准，M 阶段以本表为准。

## 9. 风险、回滚与决策

### 9.1 风险

| 风险 | 触发面 | 处置 |
| --- | --- | --- |
| PDIR 影子往返不一致 | M1 | 停止 M1；修正编译/还原；不一致不得进入 M2 |
| baseline corpus 覆盖不足 | M0/M1 | corpus 未覆盖的入口不得宣称等价；按四类入口逐一登记 |
| 体例迁移改变图面 | M0/M3 | corpus 快照重录；升级指南；按案覆盖；逐件 `hatch`/`strokeWidthMm` 保留 |
| 体例无法表达按图型差异 | M0 | 类型插件与 `types` 覆盖层必须先于 `DrawingStyle` 落地；单一线宽表不接收 |
| T 轨道代码与 M 轨道分叉 | T2/T3 → M3 | 仅几何临时路径标 `@legacy`；T1a/T1b 状态与证据代码被 M0/M4 复用，不标 |
| PDIR 丢失现行输入字段 | M1 | 逐图型字段覆盖矩阵为开工前置；未映射即停止，不用旧输入旁路伪造等价 |
| 跨进程标号撞号 | M0/M1 | 原子分配与真实双进程测试；锁失败停止生成 |
| baseline corpus 只覆盖单一样例 | M0/M1 | 最小／完整／边界／非法输入、双 Graphviz、真实组合与外部版本全部登记 |
| 成文无法调用检查实现 | T1b/M4 | 三项能力接口与提供方经真实 Loader 接线；缺提供方时正式档 setup_required |
| 证据门禁阻断存量案件与 CAD/结构化输入 | M2/M4 | 旧 JSON 通路 `advisory`；PDIR 通路 `blocking`；`cad-model` 作为合法来源；M4 前补齐工作流证据供给 |
| 真实原文支持错误语义 | M2 | sourceIntegrity 与 semanticSupport 分离；语义 receipt 绑定 caseSemanticDigest |
| 工作流无法在 M4 前提供证据 | M4 | M4 进入条件未满足即顺延，不以删除旧通路换取进度 |
| FreeCAD 可见性无测试 | T2/M3 | fake HLR 或录制 fixture；没有测试不宣称完成 |
| 验收 JSON 或审批被模型自述 | T1b/M4 | 成文能力重算 + 完整摘要只读引用 + 宿主 receipt 验证；手写 approvalSource 无效 |
| 契约放置漂移 | M0/M4 | PDIR 纯类型与 JSON schema 及能力接口在 `patent-core`，`patent-tools` 重导出并持有编译与投影；IO 在工具层；版本化 |
| 拼版缩放改变净距 | T3/M3 | 源图基准 + `paperGapMinMm` 下限；其它版式只报 advisory；固定纸面值按版式独立 artifact |
| 端子压轮廓或落空腔 | M3 | 材料区域判定 + 端子几何检查；Graphviz 不能按毫米控制时后处理或改绑 `svg-emitter` |
| M5 绕过 Solver 形成第五条坐标路径 | M5 | M5 依赖 M3；仅文字/视图名 patch 可提前，且不承诺几何稳定 |

### 9.2 回滚

- T1a/T1b/T2/T3：保留旧字段或配置开关一个发布周期；T1b 回滚只恢复草稿兼容，不把缺能力或缺 receipt 的结果显示为正式通过。
- M0：关闭体例解析并恢复常量；`data-*` 与 `data/figure-styles/` 不再参与出图，已写的体例文件保留。
- M1：删除双写调用；保留现有 DOT/JSON 路径。
- M2：`figurePlanning: 'legacy'` 回退到调用方直接给 `figure_type`。
- M3：`figureLayoutSolver` 开关回退；T 轨道几何代码在回退期保留。
- M4：保留旧验收字段一个版本；回退到 M3 构建可恢复旧 JSON 通路。
- M5：删除 bridge 调用；标注只作为外部建议。

### 9.3 决策状态

已确认：

| 问题 | 结论 | 日期 |
| --- | --- | --- |
| 体例作用域 | 所级基准 + 案级白名单覆盖；所级放工作区 `data/figure-styles/<office>.yml`，案级放案卷 `figure/style.yml`；质控或制图负责人维护所级；图型默认来自类型插件 | 2026-12-05 |
| 证据强制时点 | M2 起按输入通路：旧 JSON `advisory`，PDIR `blocking`；M4 删除旧通路，`enforce` 唯一；已交付案件不追溯；M4 以工作流证据供给为进入条件 | 2026-12-05 |
| 证据来源 | 在既有五类外新增 `cad-model`（用户几何文件）；结构化工具 JSON 必须逐部件携带依据，不作为独立来源；`drawing` 不得自引用 | 2026-12-05 |
| 固定纸面净距 | 源图基准 + 纸面报告；主附图按所级 `paperGapMinMm` 判定，其它版式只报 `advisory`；固定纸面值仅按版式显式启用，生成版式专属 artifact | 2026-12-05 |
| 契约放置 | PDIR-S/G 与共享纯类型、artifact、验收 schema 与能力接口在 `patent-core`；`patent-tools` 重导出并持有编译、投影与渲染实现；体例 IO 在工具层/wiring；成文重检经宿主注入，不新增对 `patent-tools` 的依赖边 | 2026-12-05 |
| 验收权威 | 验收记录以完整 artifactRef 定位唯一 artifact，成文门禁通过受信能力重算并逐级校验只读引用；规划、语义、交付审批分别绑定 planDigest、semanticDigest、semanticDigest＋artifactDigest＋deliveredSvgSha256；用户确认另绑 evidenceDigest | 2026-12-05 |
| 跨图身份 | `PdirDocument` 持有案件级组件与关系；单图只引用 branded id；标号表 `componentId` 对齐；共享语义变化使同案旧 artifact 失效 | 2026-12-05 |
| 图元与锚点身份 | GeometryOwner 覆盖 component/relation/view/figure/annotation；Geometry 不另存 annotationId，SVG annotation id 只从 owner 派生；锚点以 viewId + componentId + anchorId 定位；标号与引线共享 groupId | 2026-12-05 |
| 早期过渡契约 | T1b/M0 只实例化 LegacyDrawingArtifact v1 与 legacySemanticDigest；M1 起实例化 artifact v2；M4 后正式交付拒绝 legacy v1 | 2026-12-05 |
| PDIR 无损性 | 每个图型具有版本化 payload、SourceContentRef 与逐字段覆盖矩阵；raw_dot/template 仅作 escape hatch，不参与新案规划 | 2026-12-05 |
| 标号并发 | M0 提供跨进程原子分配；冲突或锁失败停止新生成，不以警告代替一致性 | 2026-12-05 |
| 确定性范围 | 同一执行环境摘要承诺字节一致；环境摘要包含实际字体文件与引擎；跨环境重算但不承诺字节一致 | 2026-12-05 |
| 关联标识落点 | 能挂既有元素就不包组；跨多图元的标注才用 `<g>`；根 `<metadata>` 作第二路径 | 2026-12-05 |
| M5 patch 范围 | 只允许移动标号／引线、改部件名称、删除标号与改视图名；新增图或增删零件必须回到 C/B 层规划与语义审批，不走 AnnotationPatch | 2026-12-05 |
| VLM 权限 | 保留在读取、比对和评审环节作 advisory；不参与 passed、不驱动自动重绘 | 2026-12-05 |
| 最终交付 | build 写盘后 read-back DOCX 媒体；verify_patent_filing 对最终路径复核并输出内容寻址交付引用；PDF 如交付也入哈希链 | 2026-12-05 |
| 工作台/标注面板 | 不在本方案；M5 只交付 patch 协议，标注界面用外部 `dsh-annotator`；M5 后按 patch 驳回率与改图耗时决定是否立项 | 2026-12-05 |
| 外观设计 | 不在本方案；M5 稳定后单独立项，复用 PDIR、体例与 artifact，另行扩展 `PatentType`、视图类型与合规规则，并按类型重划 C5 的位图策略 | 2026-12-05 |
| 端子样式 | 按图型：机械结构/装配/剖面 `dot`，薄壁/涂黑 `arrow`，流程/框图/电路/曲线 `none`；Solver 按材料区域选择，各渲染通路实现；案级不可覆盖 | 2026-12-05 |
| 关系词汇与 PDIR 字段 | 以本文 §4.1 为唯一权威（12 种关系、案件级 `PdirDocument`）；v3 已同步设计文档 §5.2/§5.3 | 2026-12-05 |
| 附图知识库 | 不在本实施基线；M5 后另行评估语料来源、人工标注与授权样本不得直接当合规范本的问题 | 2026-12-05 |
| 案卷持久化 | 图的事实源为案卷文件、`.sati/*.json` 与内容寻址制品；会话只是执行通道，跨机图谱查询出现时再复议数据库 | 2026-12-05 |

待拍板：无。知识库、独立工作台和外观设计均明确不在本实施基线，不作为隐含待决事项。

## 附录 A：ADR 索引

| ADR | 主题 | 状态 | 落点 |
| --- | --- | --- | --- |
| ADR-001 | PDIR 双层（语义/几何） | 已接受（2026-12-05） | M1/M3；本文 §4.1 的字段定义为执行权威，设计文档已同步 |
| ADR-002 | 渲染后端白名单 | 已接受（2026-12-05） | M3；`engine.flavor` 与 `postProcessors` 为落地补充 |
| ADR-003 | 标注坐标：身份是主键，坐标是辅助 | 已接受（2026-12-05） | M0/M5；`anchorHintMm` 仅提示 |
| ADR-004 | 形态：插件内演进 | 已接受（2026-12-05） | 全程 |
| ADR-005 | 体例配置化并版本化 | 已接受（2026-12-05） | M0；本文 §4.3 补全字段与迁移映射 |
| ADR-006 | LLM/VLM 权限 | 已接受（2026-12-05） | M2/M5 |
| ADR-007 | 类型注册表，路由是纯函数 | 已接受（2026-12-05） | M2；含旧图型别名 |
| ADR-008 | 质量评分只做排序信号 | 已接受（2026-12-05） | M4 |

ADR 原文与证据索引见设计文档 §17 和附录 A；本文不复制 ADR 正文。

## 附录 B：术语

- **PDIR-S**：图面语义层，零坐标，案件级保存；`PdirDocument` 持有组件与关系，`PdirFigure` 持有单图标注与问题。
- **PDIR-G**：图面几何层，全毫米，由 Solver 重算，带 `owner` 与 `anchors`。
- **Solver**：唯一写坐标的布局求解器；LeaderSolver 是其中负责标号与引线的部分。
- **DrawingStyle**：体例数据，带 `id/version/basis/office`；内置 → 图型默认 → 所级 → 案级解析成 `ResolvedStyle`，`styleRef` 连同 `digest` 与 `overrides` 进 artifact 摘要。
- **DrawingArtifact**：PDIR 图面产物与证据的载体；`figure-acceptance.json` 通过完整 artifactRef 引用它，不让 artifact 反向包含验收记录。
- **LegacyDrawingArtifact**：T1b/M0 旧通路的过渡制品，以可重读 inputContent 和 legacySemanticDigest 绑定规范化旧输入；不是 PDIR artifact，M4 后不得正式交付。
- **baseline corpus**：M0 开工前录制的输入、产物、诊断与副作用清单，覆盖四类入口及其主要分支；M0/M1 的等价性验收只认这份清单。
- **TerminalRule**：图型声明的引线端子规则；Solver 按材料区域选 `thinWall` 或 `blackened`，缺省回落到 `DrawingStyle.terminal.fallback`。
- **EvidenceRef**：带可重读来源的说明书/权项/CAD 模型/用户确认依据；sourceIntegrity 证明引用完整，semanticSupport 证明引用支持语义，两者分别验收。
- **ApprovalReceipt**：宿主审批服务签发的 canonical 审批内容，绑定案件、规划／语义／产物／证据摘要、审批范围与决定；receiptRef 存在不含自身的外部信封中，普通 JSON 字段不能替代。
- **DrawingRuleSet**：随类型注册表版本化的长期规则集合（证据强制、图型形式规则、端子规则）；不再是临时开关。
- **T 轨道**：当前各类通路上的止血修复；T1a 修状态，T1b 接证据，T2/T3 修标注；几何临时路径标 `@legacy` 并在 M3 删除，状态与证据骨架由 M0/M4 复用。
- **M 轨道**：PDIR 架构迁移主线，M0–M5。
