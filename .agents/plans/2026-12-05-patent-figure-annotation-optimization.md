# 专利说明书附图准确性、标注规范化与交付证据优化方案

- 日期：2026-12-05
- 版本：3.2（对齐专利附图总方案 v3.2，补齐交付字节绑定、artifact 引用、证据持久化、legacy 阶段边界与契约归属）
- 范围：`packages/patent/patent-tools`、`packages/patent/patent-workflow`、`packages/patent/patent-filing` 的附图生成、比对、标注、复核、工作流证据及最终成文绑定
- 性质：基于源码只读审查、规范检索和定向验证形成的实施设计；本文档本身不代表代码已经修改
- 上位依据：[专利附图模块优化方案（2026-11-30）](2026-11-30-patent-figure-optimization.md)、[专利制图模块审查报告](../audits/2026-11-30-patent-figure-review.md)、[附图子系统](../../docs/subsystems/patent-figures.md)
- 编号：本文用 **A1–A6** 表示本轮新序列，用 **A4A** 表示插入 A4 与 A5 之间的标注专项；母计划的 PR-1 至 PR-6 已合并，本文不复用其编号
- 总方案：[专利附图总方案 v3.2（2026-12-05）](2026-12-05-patent-figure-program-plan.md)。本文件保留 A1–A6/A4A 的详细契约与验收；阶段映射见总方案 §6.4，执行字段以总方案 §4 为唯一权威，契约放置与能力接线以 §4.5 为准。A1–A6/A4A 是追溯编号，不再作为独立阶段序列。

## 方案总览

| 阶段 | 目标 | 与其他阶段的关系 |
| --- | --- | --- |
| A1：状态语义 | 先阻止空结果、未量测和跳过检查形成“假通过” | 全部后续阶段的状态基础 |
| A2：期望清单 | 保证组件、标号、关系和文字比对具有完整基准 | 为 A3、A4A 提供目标数据 |
| A3：关系比对 | 补充连接拓扑、方向和权项关系的一致性检查 | 扩展期望清单的技术关系检查 |
| A4：几何与严格复核 | 减少轮廓叠压、文字测量和复核不完整造成的假阴性 | 为 A4A-2 提供严格复核和统一文字测量基础 |
| A4A-1：显式锚点与端点归属 | 防止引出线指错部件、落入空腔或在视图中不可见 | 依赖 A1 的状态语义和 A2 的部件清单 |
| A4A-2：统一标号净距与证据 | 统一净距定义并建立标号—引线—部件关联证据 | 依赖 A4 的几何复核，证据接入 A5、A6 |
| A5：工作流证据 | 让复核工具、验收 JSON 和人工确认真正进入工作流 | 汇总 A1–A4A 的机器可读证据 |
| A6：成文绑定 | 防止换图、旧证据、错图号和最终 DOCX 图片不一致 | 对全部前置证据执行最终交付门禁 |

## 1. 背景与目标

源码审查表明，当前问题不仅包括标注几何，还涉及空结果“假通过”、期望清单不完整、只比标号不比关系、渲染复核跳过后仍可能交付、工作流缺少机器可读验收证据，以及最终成文未完整绑定当前图面和图号。

标注方面存在两个直接影响图面质量的现象：

1. 引出线一端有时不能准确指定部件，可能出现端点悬空、指向错误部件、落入孔洞或在特定视图中被遮挡。
2. 标号与引出线之间的距离不统一，不同方向、标号位数和出图通路可能产生不同净距。

本方案的目标是：

- 让每个标号都能关联到明确的目标部件和目标点；
- 让引出线端点的部件归属、材料区域和逐视图可见性可检查；
- 用明确的坐标基准定义标号净距，并在落版和拼版后如实报告纸面值；
- 将无法自动确认的项目明确标记为“未评估”或“待人工复核”，不把未检查等同于已通过；
- 保留人工对技术关系、图面内容和最终申请文件的复核边界。

## 2. 核心结论

目前只能认定工具具备部分规范基础，不能认定标注已经稳定符合制图规范。

| 现象 | 规范性判断 | 优先级 |
| --- | --- | --- |
| 引出线端点不能准确指定部件 | 属于目标关联和技术表达准确性缺陷；如果造成附图标记与部件对应错误，风险高于一般排版问题 | P0 |
| 标号与引出线距离不统一 | 属于图面一致性和可读性缺陷；不宜直接认定必然导致专利形式审查不合格，但不符合统一、整齐的制图目标 | P1 |

实施顺序应当是“显式锚点＋端点归属校验”在前，“统一间距”在后。

## 3. 规范依据与适用边界

### 3.1 CNIPA 形式要求

《专利审查指南》第一部分第一章 4.3（`packages/patent/patent-law/assets/law/cn-examination-guidelines.yaml` L981–986；实用新型对应第一部分第二章 7.3，L1935–1939）规定：

- 附图线条应当均匀清晰、足够深；
- 剖面图中的剖面线不得妨碍附图标记线和主线条的清楚识别；
- 附图标记应当使用阿拉伯数字编号；
- 同一实施方式中，同一组成部分的附图标记应当一致；
- 说明书文字部分中未提及的附图标记不得在附图中出现，附图中未出现的附图标记不得在说明书文字部分中提及；
- 附图缩小到三分之二时，仍应能清晰分辨各个细节。

上述要求没有给标号到引出线规定统一的固定毫米距离。因此，间距不统一不能直接被表述为“违反法定固定毫米值”，但仍可能影响图面一致性和缩印可辨性。

国家知识产权局 2025-01-27 的公开答复对同一组要求作了复述，可作为辅助说明：[公开答复](https://www.cnipa.gov.cn/jact/front/mailpubdetail.do?transactId=485638&sysid=6)。规范依据以仓库内置的指南文本为准，引用时应同时写出版本与行号。

### 3.2 机械结构图、装配图的工程制图参照

GB/T 4458.2—2003《机械制图 装配图中零、部件序号及其编排方法》可作为机械结构图、装配图的工程制图参照。仓库未内置该标准全文，以下条款按公开标准文本引用：

- 序号注写在指引线的非零件端附近；
- 同一装配图中，序号编注形式应当一致；
- 指引线应自所指部分的可见轮廓内引出，通常末端画圆点；
- 薄壁零件或涂黑剖面内不便画圆点时，可使用箭头指向该部分轮廓；
- 指引线不得相交，通过剖面区域时不应与剖面线平行；
- 指引线最多曲折一次；
- 序号应按水平或竖直方向排列整齐。

来源：[GB/T 4458.2—2003 标准文本](https://i7.antpedia.com/standard/files/pdfs_ora/CN-GB/7cc/GB_T%204458.2-2003.pdf)；[国家标准全文公开系统](https://openstd.samr.gov.cn/bzgk/std/newGbInfo?hcno=6A25994FA2F4188305AE8AB6DF632347)。

### 3.3 适用边界

- CNIPA 形式要求是申请文件审查口径；GB/T 是推荐性工程制图参照，两者不能混同。
- 流程图、框图不应机械套用装配图的圆点规则，但仍须保证标号与节点的对应关系清楚、准确。
- 代理所统一采用的毫米间距属于内部质量控制标准，不应在报告或文档中宣称为法定数值。
- 端子样式按[总方案](2026-12-05-patent-figure-program-plan.md) §7.4 执行：机械结构、装配与剖面用圆点，薄壁或涂黑剖面用箭头，流程图与框图无端子；端子几何检查在 M3 接入。
- 自动检查只能证明已编码判据的结果，不能替代专利代理师对技术关系和最终图面的复核。

## 4. 当前实现的基础与缺口

### 4.1 已有基础

- DOT 通路默认按斜向优先选择引线方向（`DEFAULT_LEADER_GEOMETRY = 'diagonal-first'`），并能对 Graphviz 多边形、椭圆按真实轮廓求交。
- 剖视图支持 `labels[].from` 和 `labels[].at`，引线能够通过 `leaderEnd()` 止于文字框边。
- 剖视图从 CAD 模型切轮廓时，`parts[].anchor` 已经按材料区域校验归属，孔内锚点会被拒绝（`section-source.ts` 的 `insideRegion` 与 `matchRegions`）。
- FreeCAD 通路支持显式 `point3d` 和 `model`，能通过 `distToShape` 检查显式点与所声明零件的距离。
- 现有复核已经覆盖引线交叉、角度、部分图线净距和剖面线冲突等问题。

因此不需要重写绘图工具，重点应放在补齐目标语义、锚点校验、净距定义和证据关联。

### 4.2 DOT／Graphviz 通路：只有节点级目标，没有可靠的部件锚点契约

相关实现：`packages/patent/patent-tools/src/figure/leader-line.ts`。

当前方法从节点包围盒中心沿候选方向发射射线，与多边形或椭圆轮廓求交。主要缺口是：

1. 用户只能指定节点，不能进一步指定该节点上的目标点。
2. 节点解析取首个 `<polygon>`，无多边形时取首个 `<ellipse>`；多轮廓、凹形或复合节点无法可靠表达“应指向哪个部分”。
3. 求交失败时回退到包围盒边中点，可能产生悬空或不准确的端点：

   ```ts
   if (nearest === undefined) return bboxAnchor(rect, dx, dy)
   ```

4. 没有端点与目标部件归属的后验检查，无法证明某条引线确实对应该标号所指的部件。

### 4.3 剖视图通路：重心不等于可见材料内点，显式点只检查有限数

相关实现：`packages/patent/patent-tools/src/figure/section-diagram.ts`。

自动标号直接使用轮廓重心：

```ts
const leader = labelLeader(labelText, polygonCentroid(part.outline), at, fontSizeMm)
```

对凹多边形或带孔零件，重心可能落在空腔、孔洞甚至零件外部，不一定位于可见材料区域。`SectionPart.holes` 可以表达孔，因此材料区域判定有输入基础。

显式 `labels[].from` 当前只执行 `assertFinitePoint`，没有检查：

- 是否属于所声明的部件；
- 是否落在可见材料区域；
- 是否落入孔洞；
- 是否被其他部件遮挡；
- 是否因与文字落点重合等原因导致引线未生成。

`labels[].from` 也没有部件归属字段。CAD 来源的 `parts[].anchor` 已有材料区域匹配逻辑，A4A-1 应复用 `insideRegion` 与 `matchRegions`，避免再实现一套点与区域的关系判断。

省略 `from` 时，当前行为可以只画数字、不画引线。这一行为不应继续被计入“引线标注规范已通过”，其状态语义需要在 A4A-1 明确。

### 4.4 FreeCAD 通路：三维归属不等于逐视图可见

相关实现：`packages/patent/patent-tools/src/figure/freecad-structure-script.py`。

显式点的零件归属检查是正确基础，但自动锚点按首个视图选择，再把同一个三维点投影到其他视图。这样只能保证它属于该零件，不能保证它在每张视图中：

- 可见；
- 未被其他零件遮挡；
- 位于适合引出的可见轮廓或材料区域。

需要把“模型归属”和“视图可见性”拆成两个独立判据。现有测试只校验生成的 Python 源码，不运行 FreeCAD；逐视图可见性需要一个可执行的测试缝，详见 A4A-1。

### 4.5 标号净距：当前统一的是中心位置

三条通路采用不同模型：

- DOT 以 `LEADER_GAP = 10 × drawingScale` 作为引线长度基线，文字位置再按字号的 `0.3`、`0.9` 等比例调整。
- 剖视图把标号中心固定在包围盒右上外 `2 × 字号`，随后让引线止于文字框边，源图净距接近零。
- FreeCAD 以 `10 × {1, 1.6, 2.4}` 确定标号中心，再退到文字框边，源图净距随标号位数、方向和外推档位变化。

文字框度量也不统一：

- DOT 使用普通字符宽度 `0.55`、上伸 `0.8`、下伸 `0.25`；
- `glyph-box.ts` 使用普通字符宽度 `0.6`、大写字符宽度 `0.75`、上伸 `0.75`、下伸 `0.12`。

当前实现混用了引线总长度、标号中心距、避障净距和文字净距，不能得到跨方向、跨位数、跨通路一致的最终图面净距。

三个既有“净距”概念需要分别命名：

- `DEFAULT_LEADER_CLEARANCE_MM`（0.5 mm）：标号与已放标号、图元之间的避障净距；
- `sections.leaderClearanceMm`：引线走廊与剖面线之间的净距；
- 本方案新增的 `figureLeaderLabelGapMm`：引线非部件端到标号文字框边的最短距离。

### 4.6 复核证据不足

SVG 目前主要通过 `data-dsh-role="leader"` 识别引线，没有统一的“标号—引线—目标部件—视图”关联标识。现有文字净距判据又有意排除引线自身，因此无法自动回答：

- 这条引线对应哪个标号；
- 它指向哪个部件；
- 端点是否在该部件上且可见；
- 线端到标号文字框的实际净距是多少。

`Config.figureTextToPath` 缺省为 `true`，交付 SVG 通常已经文字转路径；`<text>` 上的自定义属性会丢失。图号之所以还能核验，是因为落版页把 `data-dsh-caption` 写在根 `<metadata>`。标号与引线的关联标识也必须放在转路径后仍保留的载体上，或者明确以 JSON 验收记录为唯一关联来源。

## 5. 本次定向验证记录

### 5.1 无效剖视图端点探针

执行：

```sh
pnpm exec tsx -e "import { buildSectionDiagram } from './packages/patent/patent-tools/src/figure/section-diagram.ts'; const r=buildSectionDiagram({parts:[{outline:[[0,0],[10,0],[10,10],[0,10]],hatch:'none'}],labels:[{text:'10',at:[20,5],from:[100,100]}],paddingMm:0}); console.log(r.body)"
```

唯一零件轮廓位于 `0～10` 坐标范围，显式起点 `[100,100]` 明显不在任何零件上，但工具仍输出：

```xml
<line x1="100" y1="100" x2="21.283" y2="6.62" stroke-width="0.25" data-dsh-role="leader"/>
<text x="20" y="6.2" font-size="3.5" text-anchor="middle" fill="#000000" stroke="none">10</text>
```

结论：显式端点缺少部件归属和材料区域校验，已被最小用例实证。

### 5.2 聚焦测试基线

执行：

```sh
pnpm exec vitest run packages/patent/patent-tools/tests/figure-leader-line.spec.ts packages/patent/patent-tools/tests/figure-section-diagram.spec.ts packages/patent/patent-tools/tests/figure-freecad-structure-script.spec.ts
```

结果：3 个测试文件、116 项测试全部通过。

现有测试覆盖不到端点归属、凹形或孔洞材料区域、逐视图可见性和最终纸面净距等判据。

### 5.3 零输入口径

“空结果假通过”发生在不同层，修订测试时需要按层处理：

- `checkFigureSetConsistency([])` 纯函数返回 `consistent=true`（`figure-set-consistency.spec.ts`），`check_patent_figure_consistency` 工具对 `figures: []` 直接报 `invalid_tool_input`；
- `checkClaimFigureCoverage([], figures)` 纯函数返回 `covered=true`，`check_claim_figure_coverage` 工具对空 `bindings` 或空 `figures` 直接报 `invalid_tool_input`；
- `compare_patent_figure_analysis` 接受两侧空组件，返回 `consistent=true`，这是 A1 要修正的主要路径。

A1 的验收应写清目标是哪一层的行为，不把纯函数、工具边界和工作流门禁混为一谈。

### 5.4 未执行项

- 未在本机运行 FreeCAD，A4A-1 的逐视图可见性只能从脚本源码和现有测试方式推导；
- 未重新抓取 CNIPA 公开答复与 GB/T 标准全文，外部链接只作辅助说明；
- 未运行全仓测试，A1–A6 的实际门禁以各 PR 的聚焦测试和 `build:check` 为准。

## 6. 主干方案：统一契约与阶段 A1–A6

### 6.1 总体实施原则

改造完成后必须满足：

1. **无证据不得通过**：空识别、解析失败、未量测、工具跳过均不能显示“检查通过”。
2. **有期望才能比对**：每种结构化图型都能生成组件、标号、关系和必需文字的期望清单。
3. **既比部件，也比关系**：漏线、反接、错误方向、跨图拼凑不能被判定为完整覆盖。
4. **端点必须指向目标**：引出线不仅应当外观整齐，还必须能够核验目标部件、材料区域和逐视图可见性。
5. **证据由工具生成**：验收记录必须由确定性工具写出，模型只能触发和引用，不能自行填写 `passed`。
6. **证据绑定产物链**：复核后修改 SVG、替换图片、改变标号文字框、图号变化或拼版缩放变化，旧证据自动失效。
7. **最终交付再次验证**：被复核的 SVG、入文位图、拼版页和 DOCX 中的图片必须属于同一交付链。
8. **T 轨道不重写四类出图入口**：先改状态语义、期望数据、关系与几何检查、证据和交付层，M 轨道再收敛到 PDIR 与 Solver。

自动检查负责形式、几何和声明关系的一致性，技术特征是否真正表达发明构思仍保留人工确认。

### 6.2 统一数据契约

跨包契约按总方案 §4.5 分置：PDIR-S/G 与共享纯类型放 `patent-core`，`patent-tools` 重导出并持有编译与投影；legacy／PDIR artifact、验收 JSON Schema 与能力接口放 `patent-core`。成文重检是完整能力 seam：`patent-core` 定义 `FigureVerification`、`AcceptanceArtifactReader`、`ApprovalReceiptVerifier` 纯接口；`patent-tools` 提供渲染、标注、一致性与来源完整性检查，`patent-workflow` 提供验收 ref → artifactRef 两级只读读取，宿主审批服务验证四类 scope；`patent-filing` 只通过工厂注入调用。不得复制检查器，也不得让 `patent-filing` 或 `patent-workflow` 新增对 `patent-tools` 的依赖。正式档缺任一提供方即 `setup_required`，并须通过真实 Loader／应用组合验收。

契约风格：

- 内部 TypeScript 类型使用驼峰字段；工具参数使用下划线；工具结果沿用该工具现有风格，新增字段在同一 schema 内保持一致，转换在工具层完成；
- 跨包不透明标识使用 `dsh-brand` 的 branded 类型，例如 `type ComponentId = Branded<'ComponentId'>`；
- 关系种类、检查状态、发现种类使用封闭联合，switch 末尾接 `assertNever`；
- 文件边界的验收 JSON 必须经过运行时 schema 校验，不能只做类型断言。

#### 四态检查结果

```ts
type FigureCheckStatus =
  | 'passed'
  | 'failed'
  | 'not_assessed'
  | 'not_applicable'

type FigureAssessmentIssue = {
  code:
    | 'expectation-unavailable'
    | 'expectation-incomplete'
    | 'recognition-unusable'
    | 'recognition-empty'
    | 'parse-failed'
    | 'not-measured'
    | 'check-skipped'
    | 'unsupported-figure-type'
    | 'manual-review-required'
  check: string
  message: string
}

type FigureFinding = {
  check: string
  severity: FigureSeverity
  message: string
  locator?: {
    figureNumber: number
    view?: string
    numeral?: string
  }
}

type FigureCheckReport = {
  status: FigureCheckStatus
  findings: FigureFinding[]
  assessmentIssues: FigureAssessmentIssue[]
  summary: string
}
```

汇总规则固定为：

- 任一必需检查存在明确缺陷：`failed`；
- 无明确缺陷，但任一必需检查未完成：`not_assessed`；
- 所有必需检查完成且通过：`passed`；
- 某单项依法或按图型不适用：`not_applicable`，不拖累其他检查；
- 全部必需检查均为 `not_applicable`：报告为 `not_applicable`，由具体门禁决定是否放行。

现有 `consistent`、`covered` 可暂时保留为展示字段，但内部消费者全部改读 `status`，不得再用 `findings.length === 0` 作为交付依据。

这套四态需要与现有评审词汇对齐：`review/types.ts` 已有 `ReviewFinding.not_assessed`，`ReviewReport.passed` 表示“没有 error 且至少评审了一个输入”。附图报告进入 `validate_specification` 或统一评审报告时，`FigureFinding` 转换为 `ReviewFinding`，`assessmentIssues` 置 `not_assessed=true`；状态权威保留在附图报告中，评审报告只做投影。

#### 期望图面清单

```ts
type ComponentId = Branded<'ComponentId'>

type FigureRelationKind = RelationKind // 总方案 §4.1 的 12 种封闭联合，含 message

type FigureExpectationManifest = {
  version: 1
  caseId: CaseId
  figureNumber: number
  typeRef: { id: DrawingTypeId; version: number; digest: string }
  caseSemanticDigest: string
  figureSourceDigest: string
  extractionStatus: 'complete' | 'partial' | 'unavailable'
  components: Array<{
    id: ComponentId
    refNumber: string
    name: string
    kind?: string
  }>
  relations: Array<{
    id: RelationId
    source: ComponentId
    target: ComponentId
    kind: FigureRelationKind
    direction: 'directed' | 'undirected'
    label?: string
  }>
  captions: string[]
  assessmentIssues: FigureAssessmentIssue[]
}
```

总方案 §4.1 把本清单定义为 PDIR-S 的投影。M1 直接以 `projectExpectation()` 作为唯一生成入口，不设 `LegacyExpectation` 或独立提取器过渡期；本清单是检查视图，不是第二份语义事实源。

`caseSourceDigest`、`caseSemanticDigest` 与 `figureSourceDigest` 的范围以总方案 §4.4 为准。本清单只保存后两者及 `typeRef`，不另算第四份“输入摘要”：

- `figureSourceDigest` 覆盖本图解析后的输入、引用来源与已提交标号分配；`sections` 为 JSON 文件路径、结构线稿为 STEP/IGES/BREP 时，必须经 `SourceContentRef` 绑定实际内容，不得只哈希路径。
- `caseSemanticDigest` 覆盖排除语义审批字段后的 canonical PDIR；共享部件、关系或标号变化使同案旧清单与旧审批失效。
- 规范化固定对象键排序、数值格式、默认值展开与数组顺序；仅字段顺序变化不改变摘要，随机数、索引时间戳和输出路径不进入摘要。

A4A 的 `AnnotationTarget` 应作为该清单的标注目标扩展，复用 `ComponentId`，不另建一套互相独立的部件编号体系。

#### 附图验收记录

`FigureAcceptanceRecord`、`CaseAcceptanceRecord`、`VersionedDrawingArtifact` 与 `ApprovalReceipt` 的完整字段以总方案 §4.4 为准，本文不维护第二份类型。单图记录使用 `checks` 保存 `renderCheck`、`annotationCheck`、`analysisComparison`、`reproducibilityCheck` 与 `evidenceCheck`；案件记录保存三向一致和权项检查。`artifactRef`、`artifactDigest`、`recordDigest`、`parentRecordDigest` 与完整摘要 ref 是跨包验收字段。T1b/M0 的 artifactRef 只能指向 `LegacyDrawingArtifact v1`，M1 起才可指向 PDIR artifact v2。

`checkedSvgSha256` 是复核时的落版 SVG（文字转路径之前）；`deliveredSvgSha256` 是最终单图 SVG（文字转路径之后）；拼版页、入文位图、PDF、DOCX 与交付清单分别记录。两者分开，避免把“复核过的图”和“交付的图”混成同一个哈希。delivery receipt 必须绑定实际呈现给审批人的 deliveredSvgSha256；artifactDigest 不变但 SVG 改变时旧 receipt 失效。

证据有效性同时取决于案件来源、案件语义、单图来源、体例、配置、规则版本与 `environmentDigest`。环境摘要包含渲染器、后处理器、平台和实际字体文件；缺实际字体摘要时 `reproducibilityCheck` 为 `not_assessed`，不得承诺字节级可复现。每条 EvidenceAssessment 带 evidenceDigest 并进入 `evidenceCheck.objects[]`；user-confirmed 依据另验 `evidence-confirmation` receipt 的 caseId 与 evidenceDigest。

`annotationCheck` 由 A4A 产出，并由 A5、A6 纳入工作流和成文门禁；在 A4A 尚未实施时保持 `not_assessed`，不得默认填为 `passed`。

#### 证据生成权

验收记录由工具写出，例如 `verify_patent_figure` 增加 `acceptance_out` 参数，或新增一个只做汇总的验收工具。制图员负责调用工具、整理过程稿和提交人工复核，不负责手写 `passed`、哈希或检查清单。

`build_patent_filing` 不按文件扩展名信任证据，而是通过注入能力重新验证：

- 先按“验收 ref → FigureAcceptanceRecord.artifactRef → VersionedDrawingArtifact”读取两级完整内容引用，再按 legacy inputContent 或 v2 geometryContent／supportingEvidence 取得重算输入；任一引用哈希、版本或实际内容不符即失败；
- 输入仍是带 `<text>` 的落版 SVG：重跑渲染与标注检查，以当前结果为准；
- 输入是已转路径的 SVG、拼版页或位图：v2 读取对应 PDIR-G／HLR 重算；legacy v1 只读已持久化的规范化旧输入与 HLR，且不得用于 M4 后正式交付；没有足够输入的项目为 `not_assessed`；
- `AcceptanceArtifactReader` 只读完整 64 位 SHA-256 内容引用并核对实际内容，`generatedBy` 只是展示信息，不是真实性证明；
- 人工确认由 `ApprovalReceiptVerifier` 验证宿主 receipt 的签发者、案件、scope、决定和相应摘要；delivery 额外核对 deliveredSvgSha256，证据确认额外核对 evidenceDigest，手写状态或 `approvalSource` 均无效。

验收记录只是索引，权威来自受信能力重算、只读内容引用和可信审批。

### 6.3 A1：状态语义——先阻止假通过

#### 代码改造

涉及：

- `figure-comparison.ts`；
- `figure-set-consistency.ts`；
- `claim-figure-coverage.ts`；
- `compare-patent-figure-analysis.ts`；
- `analyze-patent-figure.ts`；
- 对应工具 schema 和输出渲染。

具体调整：

1. 比对两侧增加 `assessmentStatus` 和 `assessmentIssues`，与现有结果字段的驼峰风格一致。
2. `analysis.usable=false` 时，总体为 `not_assessed`。
3. 期望清单不可用或不完整时，总体为 `not_assessed`。
4. 期望明确有标号、实际有效识别但确实没有该标号时，仍为 `failed`。
5. 附图无任何数字标号且正文存在数字标号引用时，标号对齐为 `not_assessed`。
6. 电学案只有 `R1` 等标号、正文也无数字标号引用时，数字标号对齐为 `not_applicable`，避免误报。
7. 权项检查摘要从“权项要素图面覆盖检查通过”改为“权项标号指认检查通过”，避免把标号存在误述为技术语义覆盖。
8. 所有下游汇总和工作流门禁改读四态结果，不再以“发现数组为空”代表已完成且通过。
9. 纯函数与工具边界分别处理空输入：纯函数可以返回 `not_assessed`，工具边界继续用 `invalid_tool_input` 拒绝结构性空数组；两者的测试期望分别更新。

#### 本阶段验收

- 空期望＋空识图：`not_assessed`；
- 单图无数字标号＋正文“壳体（10）”：`not_assessed`，不得显示通过；
- 有效期望包含标号 10、有效识别不包含 10：`failed`；
- 无发现但存在未量测：`not_assessed`；
- 明确缺陷与未量测同时存在：`failed`；
- 工具收到空 `figures` 或空 `bindings`：仍报 `invalid_tool_input`。

现有测试在纯函数层固定了空输入通过（`checkFigureSetConsistency([])` 与 `checkClaimFigureCoverage([], figures)`），工具层则拒绝空数组；两处按各自语义修改，不保留旧断言再叠加新断言。

### 6.4 A2：期望清单——保证比对有完整基准

#### 代码改造

新增：

- `figure/figure-expectation.ts`，只实现 `projectExpectation(pdir, figureNumber)`；
- 各图型插件的版本化 payload、`compile()`、`projectLegacy()` 与逐字段覆盖矩阵，不新增 `expectation-extractors/`。

修改：

- `figure-input.ts`；
- `figure-output.ts`；
- 两个生成工具的结果 schema；
- `indexAnalysis()`。

实施要求：

1. 每种图型通过版本化 payload 编译进 PDIR，统一投影期望清单，不再由独立提取器返回另一套组件。
2. 流程图、框图、状态图、层级图的 payload 无损保留现有组件和连接输入。
3. 电路图 payload 保留元件及连线，投影组件与 `electrical` 关系。
4. 时序图 payload 保留参与者、消息、类型、激活标记和顺序，投影组件与有向 `message` 关系。
5. 剖视图 payload 保留零件、标签、孔、几何来源及新增装配关系；不能仅凭图面文字猜测部件。
6. 曲线图 payload 保留坐标轴、曲线、数据系列、单位、范围及必需文字；没有部件标号时允许组件项为 `not_applicable`。
7. 外观视图 payload 保留视图名称、顺序、图号与矢量来源引用，不虚构部件关系。
8. `dot.raw`／`template.generic` 只作 `escapeHatch` 兼容投影，不参与新案规划；无结构数据时标记 `unavailable`，严格交付要求补充结构化清单或可信 delivery receipt。
9. `buildOutput()` 改为消费期望清单，避免组件提取和输出组装各维护一套逻辑。
10. 生成结果的 `usable` 应反映期望提取是否有效，替换现有的 `components.length > 0` 判据。
11. 为 A4A 预留 `AnnotationTarget`：有明确部件和锚点时完整输出，无法确定时标记不完整或未评估，不虚构目标点。
12. A2 同时定义 A3 所需的关系输入字段；新增字段属于模型可见 schema，同批更新工具描述、参数校验、快照与文档。

#### 本阶段验收

- 所有含组件的结构化输入均能产出非空、正确的期望组件清单。
- 没有组件但具有其他检查对象的图型，不再被误判为“不可用”。
- 每类结构化输入分别验证组件、标号、文字和关系提取。
- `raw_dot` 无结构数据时返回 `unavailable`，不得伪装完整。
- 清单提取失败时明确输出原因，不允许静默返回空数组。
- 关系输入字段在 schema、工具描述、示例和快照中一致。

### 6.5 A3：关系比对——补技术内容的一致性

将现有 `connections` 规范化为统一的 `FigureRelation`。关系数据的来源按图型固定：

| 图型 | 关系来源 | 关系种类 |
| --- | --- | --- |
| `flowchart` | `steps[].next`（现有，含分支标签） | `data_flow` |
| `block_diagram` | `connections`（现有 `from`/`to`/`label`；A2 增加可选 `kind`） | `data_flow`、`control_flow`、`supports`、`connects` |
| `state_diagram` | `transitions`（现有） | `control_flow` |
| `component_hierarchy` | `tree` 的父子关系（现有） | `contains` |
| `circuit` | `circuit.components` 与 `circuit.connections`（现有） | `electrical` |
| `sequence_diagram` | `sequence.messages`（现有） | `message` |
| `cross_section` | 新增 `sections.relations`（可选） | `supports`、`connects`、`coaxial`、`adjacent` |
| `plot`、`appearance_view` | 无关系来源 | `not_applicable` |
| `raw_dot`、`template` | 无结构化关系 | `not_assessed` 或 `unavailable`；仅旧兼容投影 |

旧方案中的 `electrical_connection`、`connected_to`、`coaxial_with`、`relative_position` 分别作为 `electrical`、`connects`、`coaxial`、`adjacent` 的迁移别名，不再是 PDIR 权威值。

`block_diagram` 的现有 `connections` 没有 `kind` 字段，A2 增加可选 `kind`；未给时按 `data_flow` 有向关系处理，避免把既有输入判成缺失。`cross_section` 的 `sections.relations` 是本方案新增的输入字段，需在 A2 定义。没有该字段时，剖视图关系检查为 `not_assessed`，不能按“无关系”处理。

比对键为：

```text
figureNumber + source + target + kind + direction
```

新增发现类型：

- `missing-relation`；
- `unexpected-relation`；
- `reversed-relation`；
- `relation-kind-mismatch`；
- `relation-figure-mismatch`。

识图结果无法可靠判断方向或关系类型时，应返回 `not_assessed`，不能按“无关系”处理。

#### 权项检查调整

`bindings` 增加可选关系字段：

```ts
{
  claim_id: string
  feature: string
  figure_number?: number
  ref_numbers: string[]
  relation?: {
    source: string
    target: string
    kind: FigureRelationKind
    direction: 'directed' | 'undirected'
  }
}
```

分别输出：

- `referenceStatus`：标号是否存在于指定图面；
- `relationStatus`：声明关系是否存在；
- `semanticReviewStatus`：是否完成人工语义确认。

“壳体与盖板连接”只有在同一附图中存在对应连接关系时，关系检查才能通过；标号 10 在图 1、标号 20 在图 2 不再足以判定关系覆盖。

#### 本阶段验收

- 漏边、多边、反接、方向错误分别产生对应发现；
- 标号分布在不同图且没有目标关系时，关系检查不通过；
- 关系类型或方向无法识别时返回 `not_assessed`；
- 标号存在、关系存在和人工语义通过三个状态不再混为一个 `covered`；
- 没有关系来源的图型明确为 `not_applicable` 或 `not_assessed`。

### 6.6 A4：几何与严格复核——减少图面假阴性

#### 门禁返回结构化证据

将 `gateRenderedSvg()` 改为返回：

```ts
{
  status: FigureCheckStatus
  svgSha256: string
  findings: RenderCheckFinding[]
  assessmentIssues: FigureAssessmentIssue[]
}
```

`svgSha256` 是本次复核的落版 SVG 哈希；交付链上的其他哈希由 A6 记录。

新增配置：

```ts
figureRequireCompleteRenderCheck?: boolean
```

它与现有 `figureFailOnRenderFindings` 分别控制：

- 有明确缺陷是否阻断；
- 证据不完整是否阻断。

`figureRequireCompleteRenderCheck` 缺省为 `false`；正式交付档在 `cordis.yml` 显式设为 `true`，草稿档保留警告模式。读取失败、安全解析失败、轮廓解析失败和 `not-measured` 必须进入 `assessmentIssues`，不得只记录警告后跳过。

#### 轮廓叠压算法

采用“包围盒粗筛＋真实轮廓布尔相交”：

1. 包围盒不相交则直接排除。
2. 对曲线折线化后的轮廓求实际相交区域。
3. 相交面积或尺寸低于既定容差时忽略。
4. 包围盒包含且真实轮廓相交时，必须报叠压。
5. 只有期望清单中显式声明的包含关系，才按“有意嵌套”排除。
6. 未声明的真实嵌套标记为需要复核，不能自动认定合理。
7. 轮廓解析失败记为 `not_assessed`。

优先评估维护中的多边形布尔运算库，避免自行维护复杂孔洞和多轮廓算法。选型先于实现，记录许可证、维护状态、包体积与零依赖成本；没有选定库时该阶段不进入实现。

#### 字体测量统一

将 `glyph-box.ts` 与 `leader-line.ts` 的字符宽高估算收拢到一个模块；相同字体、字号和字符串必须得到相同外框。A4A-2 在此基础上继续统一标号放置和净距，后续再用实际字体轮廓校准，避免分别调整经验系数。

#### 本阶段验收

- C 形凹轮廓真实叠压必须报出；
- 显式声明的合法包含不误报；
- 读取失败、解析失败和未量测在正式交付阻断；
- 同一文字在绘图侧和复核侧得到相同外框；
- 严格门禁返回当前 SVG 哈希和完整结构化状态；
- 布尔库选型有书面记录，未选型时没有实现代码。

### 6.7 A5：工作流证据——让复核链真正可执行

为 `patent-illustrator` 补充：

- `verify_patent_figure`；
- `compare_patent_figure_analysis`；
- `check_patent_figure_consistency`。

新增硬性输出：

```text
figure-deliverable.md
figure-acceptance.json
```

其中：

- Markdown 面向人阅读；JSON 是机器可读索引，不接受制图员手写，也不接受仅在 Markdown 中填写“已核验”；
- `figure-acceptance.json` 包含 A1 四态、A2 摘要、A3 关系检查、A4 渲染证据、A4A `annotationCheck`、逐对象 `evidenceCheck` 与环境可复现检查；
- artifact 与记录分别通过内容寻址只读制品保存为 `drawing_artifact@<完整64位sha256>` 和 `figure_acceptance@<完整64位sha256>`，工作流只传递 ref；验收记录内的 artifactRef 定位唯一 artifact，既有 12 位摘要 ref 与固定 `.md` 扩展只用于旧制品；
- 人工语义复核使用宿主签发的 `ApprovalReceipt` 与外部信封。规划绑定 `planDigest`，语义在 v2 绑定 `caseSemanticDigest`、在 legacy v1 绑定 `legacySemanticDigest`，交付同时绑定 `semanticDigest + artifactDigest + deliveredSvgSha256`，用户确认绑定 `caseId + evidenceDigest`；制图员、模型和普通文件写入工具都不能签发；
- `generatedBy` 与审批自述字符串仅作展示，不构成防伪依据。`record_figure_review` 只触发宿主审批并记录 receipt ref；planDigest 排除自身与 approvalReceiptRef，receiptRef 对不含自身的 canonical ApprovalReceipt 计算。

工作流需要读取并校验 JSON：

- 扩展 `patent_worker_validate` 或提供只读检查入口，但实际制品读取经 `AcceptanceArtifactReader` 完成；
- 校验 JSON 可解析、schema 版本受支持、两级 ref 的完整内容哈希正确，并核对案件／单图摘要与交付 SVG；build 后必须读取指向新 artifactRef 的新验收版本；
- 手工改写状态、哈希或 `generatedBy` 时，后续受信能力重算必须失败；伪造 receipt、跨案件／artifact／scope 复用 receipt 必须失败；artifactDigest 不变但 deliveredSvgSha256 改变时，旧 delivery receipt 同样失败；
- 缺少验收 JSON、artifactRef、schema 不匹配、摘要不一致或审批为 `pending` 时不得通过；正式档缺能力提供方时报 `setup_required`。

最终防伪造、防过期由成文阶段的能力重算、实际文件哈希和 receipt 验证共同完成，不只校验 JSON 字段。

#### 本阶段验收

- 制图员工具契约包含三个复核入口；
- 缺少验收 JSON、JSON 无法解析或 schema 不匹配时，工作流不得通过；
- 输入摘要或 SVG 哈希不匹配时，证据失效；
- 手工改写 JSON 状态、哈希、`generatedBy` 或 `approvalSource` 时，能力重算或 receipt 验证失败；
- 自制 receipt、跨案件／artifact／scope 复用 receipt、使用短摘要 ref 均失败；
- 同一 artifactDigest 下重新生成不同 deliveredSvgSha256，即使更新验收 chain，旧 delivery receipt 也不得复用；
- planDigest 与 receiptRef 可对 canonical payload 独立重算，无自引用；验收 ref 在 build 前后分别定位唯一 artifactRef；
- `not_assessed` 和人工复核 `pending` 不会被工作流汇总为通过；
- 真实 Loader／应用入口缺少验证、制品读取或审批验证提供方时，正式档为 `setup_required`；
- A4A 的端点或净距检查未评估时，正式工作流同样不得假通过。

### 6.8 A6：成文绑定——保证最终交付没有换图或旧证据

#### 成文前验证

`patent-filing` 增加附图验收记录输入及门禁配置：

```ts
figureEvidenceGate?: 'off' | 'warning' | 'error'
```

`figureEvidenceGate` 缺省为 `warning`；正式成文档在部署配置中设为 `error`。它与 `figureCaptionGate` 的默认值调整同步规划，避免两个门禁在不同版本各自翻转。

成文前逐图验证：

- 验收 ref 与记录内 artifactRef 均通过完整内容哈希校验，图号和顺序与验收记录一致；
- 当前交付 SVG 的 SHA-256 与 `deliveredSvgSha256` 一致；
- 当前入文位图的 SHA-256 与 `rasterSha256` 一致；
- 所有必需检查均为 `passed` 或合法 `not_applicable`，并由 `FigureVerification` 重算；evidenceCheck 逐条重算 sourceIntegrity 并验证 semanticSupport 与 user-confirmed receipt；
- PDIR 已有覆盖 `caseSemanticDigest` 的语义 receipt；交付另有同时绑定 `semanticDigest + artifactDigest + deliveredSvgSha256` 的 `figure-delivery` receipt，签发者、`caseId`、scope 与 decision 均经宿主验证；
- 规则版本、配置摘要与 `environmentDigest` 符合当前交付要求；正式档只接受 artifact v2，legacy v1 只能走草稿；
- A4A 的标注目标、端点、净距和产物摘要仍然有效。

任何一项不满足，`error` 档直接拒绝成文；缺少验证、制品读取或审批验证提供方时返回 `setup_required`，不降级为字段检查。

输入是带 `<text>` 的落版 SVG 时，成文路径重跑渲染与标注检查；输入已转路径或已是位图时，v2 经原始 PDIR-G／HLR 证据重算并校验实际交付哈希，legacy v1 只使用已持久化旧输入与 HLR 且不得正式交付，证据不足即 `not_assessed`。

#### 图号精确核验

`data-dsh-caption` 从非空检查改为与预期图号、法域格式和图序精确比较：

- 错号、重号、乱序：拒绝；
- 图号与验收记录不一致：拒绝；
- `captionInImage` 从简单布尔豁免改为带原因和人工确认记录的豁免。

#### 最终文件一致性

`build_patent_filing` 写盘后必须 read-back 实际 DOCX，再生成 `filing-delivery-manifest.json`，记录：

- 源 SVG、入文位图、拼版页（如有）与 PDF（如交付）哈希；
- 实际写盘 DOCX 哈希；
- read-back 得到的 DOCX 内嵌媒体与入文位图对应关系。

如果 DOCX 构建过程没有重新编码图片，直接比较媒体字节哈希；只有发生重新编码时，才增加尺寸和像素差异检查。`annotationCheck` 必须绑定同一交付 SVG 摘要。追加交付哈希时先生成包含新 chain 的 artifact 与 artifactRef，再生成指向它、带新 `recordDigest` 和 `parentRecordDigest` 的验收版本，不原地改写旧 artifact 或旧记录。

`verify_patent_filing` 增加验收文件／完整摘要 ref 输入，沿验收 ref → artifactRef 取得最终 artifact，对最终交付路径再次核验 DOCX 与媒体，并输出内容寻址的最终交付引用；build 前的内存图片检查不能替代这一步。

#### 本阶段验收

- 复核后修改 SVG：哈希不符，拒绝成文；即使重新计算 chain，只要 deliveredSvgSha256 改变，旧 delivery receipt 仍拒绝成文；
- 错号、重号、乱序、非法豁免：拒绝；
- build 后验收 ref 不能解析到包含新 chain 的唯一 artifactRef，或仍指向旧 artifact：拒绝；
- build read-back 后替换 DOCX 内嵌图片：最终 `verify_patent_filing` 失败；
- PDF（如交付）或 DOCX 哈希被替换：最终交付引用核验失败；
- 任一必需检查为 `not_assessed`、证据哈希过期、receipt 无效或最终图片不一致：正式 DOCX 无法交付；
- 拼版页或摘要附图改变缩放后，旧净距证据失效。

## 7. A4A-1：显式锚点与端点归属校验（P0）

### 7.1 增加统一标注目标与关联契约

`AnnotationTarget` 使用总方案 §4.1 的判别联合，不在本文另建一套目标类型。部件标注通过以下绑定补充通路信息：

```ts
type ComponentAnnotationTarget =
  Omit<Extract<AnnotationTarget, { kind: 'component' }>, 'anchorId'> & {
    anchorId: AnchorId
  }

type AnnotationBinding = {
  groupId: AnnotationGroupId
  annotationId: AnnotationId
  numeral: string
  target: ComponentAnnotationTarget // viewId + componentId + anchorId
  model?: number
  targetPoint?: Point2D | Point3D
  targetKind: 'node-outline' | 'visible-material'
  anchorSource: 'explicit' | 'auto'
}
```

`CaseId`、`ComponentId`、`RelationId`、`ViewId`、`AnnotationId`、`AnnotationGroupId` 与 `AnchorId` 均复用总方案的 branded 类型。

字段语义：

- `target.componentId`：明确标号对应部件，不再只依赖文字或节点名称推断；
- `target.viewId + target.anchorId`：逐视图定位实际锚点，同一部件在不同视图不得共享可见性结论；
- `groupId`：关联同一标号、引线和辅助文字；`annotationId` 标识单个标注对象；
- `model`：FreeCAD 通路中的模型归属；
- `targetPoint`：按通路保存二维图纸或三维模型输入提示，权威二维坐标由 Solver 写入 `GeometryAnchor`；
- `targetKind`：区分框图节点轮廓与普通可见材料区域；
- `anchorSource`：区分人工显式指定与自动提案。

自动锚点与人工锚点的状态语义：

- 自动锚点经过部件归属和可见性校验后，计 `passed`，`anchorSource: 'auto'`；
- 无法从几何上确认归属或可见性时，计 `not_assessed`，要求人工复核或改用显式锚点；
- 人工复核针对 `not_assessed` 项，不对每一个自动锚点重复确认。

这样自动标号图可以正常通过几何检查，同时保留“无法确认”时的阻断。

GB/T 4458.2 的端子样式已由总方案 §7.4 立项：机械结构、装配与剖面用圆点，薄壁或涂黑剖面用箭头，流程图与框图无端子。A4A-1 仍只校验端点归属与可见性，端子几何检查在 M3 接入。

### 7.2 剖视图校验规则

1. 显式 `from` 必须提供 `viewId + componentId + anchorId`，或者能够唯一解析到这三项。
2. 普通锚点必须位于目标部件的可见材料区域；孔洞和空腔不算有效材料区域。
3. 凹形零件的自动重心无效时，应重新寻找材料内点；找不到则要求人工指定。
4. 指向其他部件、孔洞、空腔或图外的显式锚点应明确报错。
5. 引线未实际生成时，不得把该标号记为“引线标注已通过”。
6. 省略 `from` 时，该标号记为 `not_applicable`（无引线），并在报告中列出；正式交付是否接受由新增配置 `figureRequireLeaderLines`（缺省 `false`）决定。
7. 材料区域判定复用 `section-source.ts` 的 `insideRegion`；跨零件唯一归属沿用 `matchRegions` 的判定，包括孔内拒绝和跨零件重复锚点的错误文案。

显式锚点无效时，`generate_patent_figure` 返回 `invalid_tool_input`，让调用方改正输入；自动锚点无法确认时，生成继续，但该标号进入 `not_assessed`，严格交付门禁阻断。

### 7.3 DOT 校验规则

1. 取消用包围盒锚点冒充准确轮廓端点的静默回退。
2. 真实轮廓求交失败时，不再生成该引线；标号进入 `not_assessed` 并给出警告，严格交付门禁阻断。生成工具仍返回成功，便于调用方看到完整图面后修正输入。
3. 复合、多轮廓节点通过 `viewId + componentId + anchorId` 消除歧义，必要时以 `targetPoint` 作为求解提示。
4. 如果退化生成内嵌标号，应保留明确警告，且最终报告不得将其汇总为引线标注已通过。

### 7.4 FreeCAD 校验规则

1. 保留显式 `point3d` 的模型归属检查。
2. 对每个视图独立执行 HLR 可见性检查；需要一次带隐藏线的 HLR 才能判断锚点是否被遮挡。
3. 首视图选出的点如果在其他视图中被遮挡，应换用该视图的可见锚点，或者明确标记 `not_assessed`。
4. 自动锚点可以按视图独立选择，但必须在 manifest 中记录每个视图实际使用的点和选择来源。
5. 不得再把“同一个三维点属于该零件”直接推导为“所有视图中的端点均有效”。

测试缝：

- Python 侧引入可替换的 `FreeCAD`、`TechDraw` 模块，或录制 HLR 输出作为 fixture；
- 单元测试覆盖遮挡、可见、退化三种结果；
- CI 没有 `freecadcmd` 时自跳过；真实 FreeCAD 信号由独立宿主依赖 job 承担，与 `check:windows-wine` 同类。
- 没有测试缝之前，A4A-1 不宣称逐视图可见性已完成。

## 8. A4A-2：统一标号净距与证据（P1）

### 8.1 统一测量定义

标号净距的默认基准是源图毫米：

> 引出线非部件端端点，到标号实际文字框边界的最短距离。

落版与拼版后，按实际累计缩放换算为纸面毫米并报告：

```text
measuredPaperGapMm = measuredSourceGapMm × pageScale
```

报告中同时输出源图值、`pageScale` 和纸面值。`pageScale` 来自落版页、两图一页或摘要附图的真实换算，不对源图做统一假设。

如果部署要求固定纸面净距，则由拼版阶段按实际 `pageScale` 反算源图净距，并在拼版时重算引线端点。该路径需要拼版阶段具备修改引线几何的能力，先作为可选方案评估；未评估前，验收以源图净距为准，纸面值作为报告字段。

### 8.2 增加部署配置

```text
figureLeaderLabelGapMm = <未设置>
figureLeaderLabelGapToleranceMm = 0.2
```

- 缺省不设置 `figureLeaderLabelGapMm` 时，该判据为 `not_applicable`，不阻断交付；
- 部署在 `cordis.yml` 显式设置后生效；
- 建议内控起点为 `1.0 ± 0.2 mm`，先用样图确认观感与必要性；
- 默认开启会让既有图追溯失败，需要批量重出与升级指南，不在本方案默认执行。

该数值属于代理所内控起点；CNIPA 与 GB/T 没有规定固定数值，配置和报告中均应保留其内控属性。

### 8.3 统一放置算法

1. 三条出图通路共用同一文字框度量模型。
2. 先确定标号文字框，再按统一净距计算引线非部件端终点。
3. 标号因避障向外移动时，只增加引线长度，保持线端到文字框的净距不变。
4. 标号从 `1` 变为 `10`、`100` 时，只调整文字框和引线长度，不改变净距。
5. 上下左右及斜向均使用同一距离定义，不再分别依赖不同基线比例形成隐含间距。
6. 最终复核在全部缩放、平移和落版完成后重新测量，不只相信放置阶段的预估值；测量结果同时记录源图值与纸面值。

### 8.4 建立标号—引线—部件关联证据

关联标识放在文字转路径后仍保留的载体上。能直接挂在既有图元上时不新增 `<g>`；一条标注跨多个图元时才包装：

```xml
<line data-dsh-role="leader" data-annotation-id="fig1-10"
      data-dsh-annotation="fig1-leader-10" data-dsh-entity="fig1-leader-10"
      data-dsh-view="front" .../>
<text data-annotation-id="fig1-10" data-dsh-annotation="fig1-numeral-10"
      data-dsh-entity="fig1-numeral-10" data-dsh-view="front">10</text>
```

`data-annotation-id` 是共享 `groupId`，`data-dsh-entity` 是 `Geometry.owner` 的 id；`data-dsh-annotation` 只在 owner.kind 为 annotation 时从 owner.id 派生，必须与 entity 相同，Geometry 不另存 annotationId。部件目标由 artifact 中对应 Annotation 的 `viewId + componentId + anchorId` 解析，不另造 `data-component-id`／`data-view` 词汇。文字转路径会把 `<text>` 换成 `<path>`，但图元属性保留。若部署的 Inkscape 丢弃属性，则在根 `<metadata>` 写包含 owner、view、groupId 与目标部件的映射表，annotationId 同样从 owner 派生；元素属性、metadata 与 PDIR 不一致即失败。T3 只实现旧通路可确定的关联子集并标记 `@legacy`，M0 收敛到同一 owner 规则。

`figure-acceptance.json` 的 `annotationCheck` 至少记录：

```text
groupId
annotationId
numeral
viewId
componentId
anchorId
targetOwnership
targetVisibility
measuredSourceGapMm
pageScale
measuredPaperGapMm
anchorSource: explicit | auto
status: passed | failed | not_assessed
```

核验证据绑定最终产物或其内容摘要。修改目标点、部件归属、文字框、视图变换、落版缩放或拼版比例后，原证据自动失效并重新计算；产生新 artifactRef，deliveredSvgSha256 变化时重新取得 delivery receipt。

### 8.5 新增复核发现

| 检查代码 | 触发条件 | 建议处理 |
| --- | --- | --- |
| `leader-target-mismatch` | 端点不属于标号声明的目标部件 | 失败，停止把该图标为已通过 |
| `leader-target-not-visible` | 端点在指定视图中被遮挡或不可见 | 失败或要求更换锚点 |
| `leader-target-not-assessed` | 缺少足够几何信息，无法判断归属或可见性 | 明确未评估，要求人工复核 |
| `leader-label-gap` | 配置的净距超出容差 | 失败并输出源图值、缩放因子和纸面值 |
| `leader-missing` | 需要引线的标号未实际生成引线 | 失败或按 `figureRequireLeaderLines` 处理 |

## 9. 最低验收用例

### 9.1 端点准确性

- 非有限坐标、图外坐标、指向其他部件的剖视图 `from` 均被拒绝。
- 凹形零件的重心落在空腔时，不得直接通过。
- 带孔零件的重心或显式点落在孔内时，不得按有效材料锚点通过。
- 框图轮廓连接与普通材料区域分别按各自目标规则校验。
- DOT 轮廓求交失败时，不得回退出一个看似准确的包围盒端点；该标号为 `not_assessed`。
- 多轮廓节点未消除目标歧义时，不得默认判定通过。
- FreeCAD 第二视图中被遮挡的锚点不得静默通过；测试缝覆盖遮挡、可见和退化。
- 几何上可验证的自动锚点计 `passed`；无法确认的自动锚点明确显示“待人工复核”。

### 9.2 标号净距

- 设置 `figureLeaderLabelGapMm` 后，标号 `1`、`10`、`100` 的源图净距均落入配置容差。
- 上、下、左、右及斜向标号均落入同一容差。
- DOT、剖视图和 FreeCAD 三条通路使用同一测量定义。
- 避障外推后，引线长度可以变化，但线端到文字框净距不变。
- 落版缩放、两图一页和摘要附图下，报告同时给出源图净距、`pageScale` 与纸面净距。
- 修改文字框、落版比例或拼版比例后，重新量测，避免复用旧证据。
- 未设置配置时，`leader-label-gap` 为 `not_applicable`，不阻断交付。

### 9.3 证据有效性

- 每条引线可以关联到唯一标号和目标部件。
- 文字转路径后，`<g>` 或根 `<metadata>` 仍保留关联标识。
- 修改目标点、部件归属、文字框或视图变换后，原核验证据自动失效。
- 验收 JSON 由工具生成；手工改写状态、哈希或 `generatedBy` 时，受信能力重算失败；伪造或跨 scope 复用 receipt 时，宿主验证失败。
- `not_assessed` 不会被汇总为 `passed`。
- 检查报告同时输出配置阈值、实测值、坐标口径、缩放因子和检查状态。
- 零输入的行为按层验证：纯函数、工具边界、工作流门禁分别符合各自约定。

## 10. A4A 实施拆分与完成判据

### A4A-1：显式锚点＋端点归属校验

建议内容：

1. 增加 `AnnotationTarget`、`ComponentId` 和关联元数据。
2. 先实现剖视图显式点归属及材料区域校验，复用 `section-source.ts` 的 `insideRegion` 与 `matchRegions`。
3. 取消 DOT 不准确的包围盒静默回退，定义 `not_assessed` 与警告路径。
4. 增加 FreeCAD 逐视图可见性检查及可执行测试缝。
5. 明确省略 `from` 的状态与 `figureRequireLeaderLines` 配置。
6. 补充端点准确性测试和验收记录。

完成判据：无效显式点会失败；自动点无法确认时明确未评估；几何上可验证的自动点可以 `passed`；不存在“指错部件但仍被报告为规范已通过”的路径；FreeCAD 可见性有可执行测试，不以源码审查代替运行验证。

### A4A-2：统一净距＋复核证据

建议内容：

1. 统一文字框度量和标号放置器。
2. 增加 `figureLeaderLabelGapMm` 与容差配置，缺省不判定。
3. 在源图毫米坐标量测，并按实际 `pageScale` 报告纸面值。
4. 新增 `leader-label-gap` 等复核发现。
5. 关联标识放入 `<g>` 或根 `<metadata>`，保证文字转路径后仍可读。
6. 将 `annotationCheck` 纳入工具生成的验收记录，并补充跨方向、跨位数、跨通路、跨缩放测试。

完成判据：所有受控通路的标号净距按同一源图口径量测；纸面值按实际缩放报告；无法量测或未配置的项目明确标记未评估或不适用；文字转路径后仍能回答“哪条引线对应哪个标号、哪个部件”。

## 11. 综合实施顺序、测试矩阵与完成标准

### 11.1 推荐实施顺序

阶段依赖以总方案 §6.1–§6.4 为唯一权威。单线推进时按以下顺序，T2／T3 可与 T1b 并行：

1. **T1a／A1：状态语义**——先阻止假通过，可立即独立交付；
2. **T1b／A5＋A6：证据传输与审批**——只实例化 legacy artifact v1，落验收 schema、artifactRef／receiptRef、可信 receipt、三项能力与最终成文 read-back；T2/T3 前 `annotationCheck` 仍为 `not_assessed`，不得宣称正式附图可交付；
3. **T2／A4＋A4A-1：端点与严格复核**——先解决指错部件和证据不完整；
4. **T3／A4A-2：净距与关联**——复用 T2 端点结果和统一文字测量，关联属性只作 legacy 子集；
5. **M0：身份、标号事务与体例**——冻结五类 owner、SVG 关联和真实双进程标号分配，只写 legacy artifact v1，不创建空 PDIR；
6. **M1／A2：PDIR 投影**——以逐图型无损 payload 和字段覆盖矩阵生成期望清单，开始实例化影子 artifact v2，不再新建独立提取器；
7. **M2／A3：语义与关系**——统一关系词汇，分离来源完整性与语义支持，逐对象写入 evidenceCheck；
8. **M3：布局求解**——把临时锚点、净距与引线实现收敛到 Solver；
9. **M4：审计与正式门禁**——接入全部证据后才删除旧 JSON 通路，正式成文只接受 artifact v2；
10. **M5：受限标注桥**——只允许既定 patch，产生新 artifactRef 并重新审批，新增图或增删零件回规划与语义审批；M4 未完成时不正式交付。

A4A-1 的契约设计可提前准备，但状态汇总服从 A1；A5／A6 不得提前把未实现的 `annotationCheck` 默认成通过。

### 11.2 综合测试矩阵

| 层级 | 必测场景 | 预期 |
| --- | --- | --- |
| 状态聚合 | 无发现但存在未量测 | `not_assessed` |
| 状态聚合 | 明确缺陷与未量测同时存在 | `failed` |
| 状态聚合 | 全部检查不适用 | `not_applicable` |
| 图文比对 | 空期望＋空识图，来源不明 | `not_assessed` |
| 图文比对 | 有效期望有 10，有效识别无 10 | `failed` |
| 工具边界 | 空 `figures` 或空 `bindings` | `invalid_tool_input` |
| 跨图检查 | 单图无数字标号＋正文引用 10 | `not_assessed` |
| 期望清单 | 每类结构化图型分别提取 | 组件、文字、关系完整 |
| 期望清单 | `raw_dot` 无结构数据 | `unavailable`，不得伪装完整 |
| 关系比对 | 漏边、多边、反接、方向错误 | 分别报对应发现 |
| 关系比对 | 剖视图没有 `sections.relations` | `not_assessed` |
| 权项覆盖 | 标号分布在不同图且无关系 | 关系检查不通过 |
| 轮廓检查 | C 形凹轮廓真实叠压 | 必报 |
| 轮廓检查 | 显式声明的合法包含 | 不误报 |
| 严格门禁 | 读取失败、解析失败、`not-measured` | 正式交付阻断 |
| 标注端点 | 图外、孔内、空腔或错误部件锚点 | 失败，不得通过 |
| 标注端点 | 自动锚点几何可验证 | `passed`，`anchorSource: auto` |
| 标注端点 | 自动锚点无法确认 | `not_assessed`，待人工复核 |
| 标注端点 | FreeCAD 后续视图锚点被遮挡 | 换点或明确未评估，测试缝可执行 |
| 标号净距 | `1`、`10`、`100` 与各方向、各通路 | 源图净距落入配置容差 |
| 标号净距 | 两图一页、摘要附图的不同缩放 | 报告源图值、缩放因子与纸面值 |
| 关联证据 | 文字转路径后 | `<g>` 或 `<metadata>` 仍可关联标号与引线 |
| 工作流 | 制图员工具与硬性输出契约 | 三个复核工具及 JSON 均存在 |
| 工作流 | 手工改写 JSON 状态、哈希、generatedBy 或 approvalSource | 能力重算或 receipt 验证失败 |
| 工作流 | 自制 receipt、跨案件／artifact／scope 复用、旧 semanticDigest | 均不接受 |
| 工作流 | artifactDigest 不变、deliveredSvgSha256 改变并更新 chain | 旧 delivery receipt 仍失效 |
| 工作流 | planDigest／receiptRef canonical 重算 | 排除自身，结果稳定 |
| 工作流 | build 追加 DOCX／媒体哈希 | 新 artifactRef 与新验收版本可逐级解析，旧版本不变 |
| 工作流 | 真实 Loader 正式档缺少任一能力提供方 | `setup_required`，不得降级 |
| 证据 | user-confirmed receipt 跨 caseId／evidenceDigest 复用 | `ApprovalReceiptVerifier` 拒绝 |
| 证据 | 成文重读 EvidenceAssessment | 每条可从 evidenceCheck.objects[] 定位并重算 |
| 标号事务 | 两个真实进程并行分配不同部件 | 不撞号、不旧号新图；锁失败停止生成 |
| PDIR 往返 | 未映射字段、默认值／数组顺序差异、旧输入旁路 | 覆盖矩阵失败，停止 M1 |
| 语义证据 | 真实原文被挂到错误部件或关系 | sourceIntegrity 可通过，semanticSupport 不得通过 |
| 多视图锚点 | 同部件在两个视图中的可见性不同 | 各自 anchorId，不共享可见性结论 |
| 证据失效 | 复核后修改 SVG 或标注目标 | 哈希或证据不符，拒绝成文 |
| 图号 | 错号、重号、乱序、非法豁免 | 拒绝 |
| 最终成文 | build read-back 后替换 DOCX 内嵌图片 | 最终 `verify_patent_filing` 失败 |
| 最终成文 | PDF（如交付）或 DOCX 哈希变化 | 内容寻址交付引用核验失败 |

第 9 节列出的端点、净距和证据有效性用例是 A4A 的最低专项验收，不得以本汇总矩阵替代。

### 11.3 检查与完成标准

每个阶段至少执行对应聚焦测试、`typecheck`、相关 lint 和文档检查；工具描述或模型可见输出变化时，同步更新并运行 `test:snapshot -t patent`。完成最后一个阶段后，再运行 `build:artifacts` 和 `build:check`，不需要每个阶段都重复全仓测试。

涉及文档的交付项：

- 两份包 README 的配置表与工具行为说明；
- `docs/subsystems/patent-figures.md` 的检查、证据和交付链说明；
- `config-catalog` 与 `tool-catalog` 的再生成；
- 新增配置、门禁默认值变化、`captionInImage` 语义变化的升级指南；
- 工具描述、参数校验与关键快照同批更新。

最终完成标准：

- 空期望＋空识别、单图无标号＋正文引用等原始反例不再返回通过；
- 漏关系、反接和跨图标号拼凑不能被判定为技术关系完整；
- 读取、解析和量测未完成时，正式交付显示 `not_assessed` 并阻断；
- 引出线指错部件、落入孔洞或在目标视图不可见时，不得假通过；
- 标号与引出线的源图净距按统一口径量测，纸面值按实际缩放报告；
- 验收 JSON 由工具生成，手工改写、伪造审批或跨 artifact／scope 复用 receipt 在成文门禁处失败；
- 文字转路径后仍能建立标号、引线与部件的关联；
- 任一必需检查为 `not_assessed`、证据哈希过期、图号不一致或最终图片不一致时，正式 DOCX 均无法交付；
- 实际 DOCX 已 read-back，最终 `verify_patent_filing` 能发现写盘后媒体替换，并输出内容寻址交付引用。

## 12. 人工复核边界

即使全部自动检查通过，仍需人工复核：

- 标号与真实技术部件的对应关系是否符合说明书；
- 自动锚点是否落在最适合表达技术关系的位置；
- 局部放大图、剖视图和多视图之间的标记是否一致；
- 缩小到三分之二后的实际可辨性；
- 最终申请文件中是否还存在自动规则未覆盖的形式或技术表达问题。

自动检查的目标是让缺陷可见、让证据可追溯、让通过状态有明确范围；技术关系与最终图面仍由专利代理师判断。
