# 专利附图模块优化方案（对照 2026-11-30 审查报告）

- 日期：2026-11-30
- 上位依据：[专利制图模块审查报告](../audits/2026-11-30-patent-figure-review.md)（16 条缺陷 + 引线几何专项 L1–L5）
- 范围：`packages/patent/patent-tools/src/figure/`、`src/tool/` 附图工具族；联动的 `patent-document` / `patent-filing` 交付面
- 状态：**执行中**。PR-1 已合并（#1041）；PR-2 已合并（#1043）；PR-3 已合并（#1045）；PR-4 已合并（#1047 → #1050 回补 master，收尾见下）；PR-5 已合并（#1051）；PR-6 已合并（#1052）；2026-11-30 裁决后续附图产物不画页码（见 §5），2026-12-02 裁决字高下限仅随部署配置生效（见 §9）。
- 原则：规范判据可复算、可复现；部署可变项一律进 `Config`；规格 / 测试 / 升级指南与代码同批落地

## 0. 事实基线（执行前认这些，实现时不再重新调研）

### 0.1 规范基线

| 出处 | 位置 | 用途 |
|---|---|---|
| 《专利审查指南》第一部分第一章 4.3 | `patent-law/assets/law/cn-examination-guidelines.yaml` L978–991 | 线条、剖面线、编号、朝向、比例、词语、页码 |
| 《专利审查指南》第一部分第二章 7.3 | 同文件 L1929–1946 | 实用新型附图（禁照片、禁仅效果图、编号） |
| 《专利法实施细则》第二十一条 | `cn-implementing-regulations.yaml` L236–241 | 除必需词语外无注释 |
| GB/T 4457.2-2003（ISO 128-22） | 外部标准 | 指引线与图线夹角 > 15°、不平行、一次曲折 |
| GB/T 4458.2-2003 | 外部标准 | 序号成列、顺时针/逆时针递增、不穿剖面线平行 |

### 0.2 真实附图基线（已目视核验，截图在 `.artifacts/screenshots/`）

1. 结构图图面只有阿拉伯数字标号 + 引线，无部件名。
2. 引出线指向段均为斜向（单段斜直线 + 标号下水平短基准线，或平滑细曲线），无纯水平/纯垂直；末端无箭头无圆点。
3. 标号层级纯数字；实务亦见字母后缀（弹簧案 `1a`）。
4. 图号居每幅正下方；一页可纵拼两幅；页眉分页计数 + 页脚连续页码。
5. 纯黑白细实线，无灰度、无图框。

### 0.3 三条绘图通路与落版/检查/交付

- DOT（Graphviz/WASM）→ 引线标号 `leader-line.ts` → 落版 `submission-page.ts`
- 直绘 SVG（含 `cross_section`）→ `section-diagram.ts` → 同一落版器
- FreeCAD TechDraw 结构线稿 → `structure-svg-postprocess.ts` → 同一落版器
- 检查：`render-check-findings.ts`（11 类 finding）→ `render-check-gate.ts`；交付复核 `delivery-review.ts`（4 项）
- 交付：成文文档 `build_patent_filing` 嵌入附图页（`patent-document` 的 `stampPdfPageNumbers` 盖章）；附图**独立附件**由调用方自行命名交付，产物不画页码，分页由提交系统或文书页脚承载

### 0.4 已存在、不要重复实现的护栏

- 实用新型照片：`build_patent_filing` 已有 `filing_utility_model_photo` 拒绝（`docs/upgrade-guide/v0.2.3-alpha.2/utility-model-figure-photos`）；`delivery-review` 的 photo 检查只是补充口径，不是唯一防线。
- 页码：0.2.3-alpha.2 已把页码移交文档层，`sheet_number` 系列已弃用。**不得**回退成"图面画页码"；独立附图附件同样不画页码（2026-11-30 裁决），拼版工具只负责把图形排到同一页。
- FreeCAD 结构路径件名只进 manifest，是正确实现，可作为 `cross_section` 的对齐样板。

### 0.5 规格 / 测试 / 门禁挂载点

- 规格：`openspec/specs/patent-figure/{leader-line-numerals,submission-spec,multi-panel-continuation,wasm-rendering,two-step-analysis}/spec.md`（`### Requirement:` + `#### Scenario:`）
- 测试：`packages/patent/patent-tools/tests/figure-*.spec.ts`、`structure-figure-tool.spec.ts`、`figure-delivery.spec.ts`、`figure-render-check.spec.ts`；快照 `tests/__snapshots__/figure-render-regression.spec.ts.snap`
- 门禁：`pnpm run typecheck`、`pnpm run lint`、`pnpm run test`（聚焦文件）、`pnpm run build:check`；改文档跑 `pnpm run test:docs` / `doc-sync`
- 升级指南：外部可感知变更写 `docs/upgrade-guide/v0.2.3-alpha.3/<item>/guide.md`（中英成对）

## 1. 工作分解总览

| 工作流 | 内容 | 对应缺陷 | 批次 | 风险 |
|---|---|---|---|---|
| B0 | 标号词法单源件、引线几何工具、Config 增项 | P1-4 前置、L1–L3 前置 | B0 | 低 |
| W1 | 图面语义：剖视标号、标号词法、实用新型判据 | P1-1、P1-4、P1-6 | B1 | 中（P1-1 行为变更） |
| W2 | 朝向与落版几何：旋转、横放、structure 旋转 | P1-2、P2-7 部分 | B1 | 低 |
| W3 | 引线几何：斜向优先、角度检查、单次曲折、基准线 | L1–L4 | B2 | 高（快照面大） |
| W4 | 检查管线：剖面线×引线、字高、视图名、中心线、字体 | P1-3/P2-3/P2-4/P2-5/P2-6 | B2 | 中 |
| W5 | 交付件附图集：拼版 + 摘要附图（不画页码） | P2-1、P2-2 | B3 | 中高（新工具面） |
| P3 | 引据与自洽清理 | P3-1、P3-2、P3-3 | 随批 | 低 |

不变项：阶梯剖 / 旋转剖的**几何**支持（P2-4 前半）不在本轮落地，只出设计结论与文档明示（见 §10）。

## 2. B0 跨批基础件

### B0-1 标号词法单源模块 `src/figure/numeral-token.ts`

现状 8 处口径互不一致：`\d{1,3}`（`figure-set-consistency.ts:32、42、129`）、`\d{1,4}`（`delivery-review.ts:91`、`spec-figure-marks.ts:445`）、`^\d+$`（`spec-figure-marks.ts:169、279`、`wording-rules.ts:112`、`analyze-patent-figure.ts:308`）、`\d{1,3}`（`spec-style.ts:55、194`、`spec-abstract.ts:35`）。

决策（已裁决）：**生成侧只认 1–4 位纯阿拉伯数字**（`1a` 报 `invalid_tool_input`）；**检查侧抽取保持宽松**，仍识别可选单字母后缀，使真实文书里的 `1a` 以「图中无此号」报出，而不是静默消失。全角数字先做 NFKC 归一。

拒绝边界只覆盖「以数字开头却不是纯数字」的写法。字母前缀的占位标号（`S101`、`U1`）保持原行为：按原样标注，由 `wording-rules` 的图面用语检查提示「附图标记应当使用阿拉伯数字」。既有快照与产品行为依赖这条，收紧会误伤。

四位标号放宽后需负控制：检查侧抽取遇到 1900–2099 且前文 12 字符内命中日期语境词（申请/公开/公告/授权/优先权/专利/受理/提交/年/月/日）时按年份排除，避免把 `申请日(2023)` 当成标号。

新增模块导出：

| 导出 | 契约 |
|---|---|
| `NUMERAL_TOKEN_SOURCE` | `\\d{1,4}`，生成侧判据 |
| `NUMERAL_REF_SOURCE` | `\\d{1,4}[A-Za-z]?`，检查侧抽取 |
| `isNumeralToken(text)` | 去空白 + 归一后整体匹配 `NUMERAL_TOKEN_SOURCE` |
| `normalizeNumeral(raw)` | 归一失败返回 `undefined` |
| `numeralOrder(token)` | 数字基值排序键，后缀按字母序 |
| `compareNumerals(left, right)` | `sort` 用比较器，按 `numeralOrder` 比较 |
| `createBracketedRefPattern()` | 每次新建 `(?<![\dA-Za-z])[（(]\s*REF\s*[)）](?![\dA-Za-z])` 全局正则 |
| `createBareRefPattern()` | 汉字直连式全局正则，后接列举分隔符或行尾 |
| `capturedNumeral(match)` | 匹配的捕获组文本，NFKC 归一；替代 `match[1] ?? ''` 的死分支 |
| `extractBracketedRefs(text, limit)` | 括号形抽取，去重并归一到半角，返回 `string[]` |
| `extractBareRefs(text, limit)` | 汉字直连式抽取，返回 `string[]` |

**不变量**：所有检查、抽取、排序、比对只经本模块，源码内不再出现裸 `\\d{1,[34]}` 标号判据。

### B0-2 引线几何工具 `src/figure/leader-geometry.ts`

为 L1–L3 提供共享纯函数：`angleFromHorizontal(segment)`、`isNearParallel(a, b, toleranceDeg)`、`offsetSegment(segment, distance)`、`oneBendPath(from, to, elbow)`。落点：`leader-line.ts` 与 `render-check-findings.ts` 共用，避免角度判据两处各写一遍。

### B0-3 Config 增项（`src/config.ts`）

| 字段 | 类型 / 缺省 | 用途 |
|---|---|---|
| `figureLeaderGeometry` | `'diagonal-first' \| 'orthogonal-first'`，缺省 `diagonal-first` | L1 候选顺序 |
| `figureLeaderClearanceMm` | number，缺省 `0.6` | P1-3 剖面线避让带 |
| `figureMinCharHeightMm` | number，缺省不设 | P2-3 中国法域字高提示阈值 |
| `figureHiddenLineStyle` | `'hidden' \| 'solid'`，缺省 `'hidden'` | P2-5 TechDraw 隐藏线 |
| `figureTextToPath` | 缺省 `false` → **改为 `true`** | P2-6 交付字体 |

所有字段进 schemastery schema 并写 JSDoc；缺省值变更走升级指南（B0-4）。

### B0-4 升级指南骨架

`docs/upgrade-guide/v0.2.3-alpha.3/` 先建三个条目骨架，随 B1 起填充：

1. `patent-figure-numeral-tokens`（后缀标号进入全链路、超 4 位标号被拒）
2. `patent-figure-rotation-orientation`（cnipa 下 90/180 警告、schema 推荐 270）
3. `patent-figure-text-to-path-default`（`figureTextToPath` 缺省改 true）

## 3. B1：行为缺陷（P1 前三项 + 旋转）

### W1-1 剖视图图面只画标号（P1-1）

- 现状：`parts[].label` 语义为「零件名」，`section-diagram.ts:839-848` 原样落图。
- 决策：`parts[].label` 改为**标号槽位**。图面落点只接受 `isNumeralToken`；非标号文本不落图。
- 改动：
  1. `tool/figure-input.ts` 新增 `normalizeSectionPartLabels(sections, warnings)`，在模型 JSON 边界把非标号 `label` 从图面数据中剔除并产出警告（文案引用实施细则第二十一条 + 结构附图只标号）。输入归一化在 `generate-patent-figure.ts:420` 前后各调用一次（source 展开前后）。
  2. `section-diagram.ts` 保留原渲染路径（入参已是标号），JSDoc 与 `figure-tool-schemas.ts:137` 描述同步改。
  3. 多轮廓零件仍用 `labels[]`（`:865-880`），不改。
- 测试：`figure-section-diagram.spec.ts` 增「中文 label 不落图 + 警告」两例；`figure-generate-tool.spec.ts` 增工具层警告断言。
- 实现差异（已落地）：`12a` 不落图——生成侧词法在 PR-1 已把后缀标号定为非法，本项按同一口径剔除并点名提示，不再讨论「落图」；同一零件的多轮廓重复标号提示文案由「零件名」改为「标号」。
- 验收：`label:'壳体'` 的剖视图 SVG 无任何 CJK `<text>`；返回 warnings 含定位到该零件的提示。

### W1-2 标号词法全线收敛（P1-4）

- 决策：B0-1 模块替换 8 处判据；`extractClaimNumeralRefs` 返回 `string[]`（保留后缀，供「图中无此号」报出）。
- 落地面：`missingRefs` 由 `number[]` 改为 `string[]`，属外部可感知的 wire 变更，升级指南条目名定为 `figure-numeral-lexicon`（原计划的 `numeral-tokens`）。
- 改动：
  - `figure-set-consistency.ts`：`extractClaimNumeralRefs` 签名变更、`:129` 改 `isNumeralToken`；`numericComponents` 的键改为归一后的标号字符串；跨图名称冲突比较按 `numeralOrder` 排序输出。
  - `spec-figure-marks.ts:169、279、445`、`delivery-review.ts:91`、`wording-rules.ts:112`、`analyze-patent-figure.ts:308`、`spec-style.ts:55、194`、`spec-abstract.ts:35` 全部改调本模块。
  - 生成侧：`figure-input.ts` 的 `readNumerals` 对以数字开头却非 `isNumeralToken` 的文本报 `invalid_tool_input`，提示「标号须为纯阿拉伯数字」；字母前缀占位标号仍按原样写入并由用语检查提示。
  - `numeral-store.ts` 与索引存储按同一词法归一：只写纯数字；读到历史数据里的后缀标号时保留原文并给提示，不静默改写。
- 规格：`leader-line-numerals` 新增 Requirement「参考标号词法与跨图一致性口径唯一」。
- 测试：`figure-set-consistency.spec.ts` 增 `1a` 抽取、四位标号、日期语境年份排除（含 `0300`/`3000` 越界正负控制）；`figure-generate-tool.spec.ts` 增 `10a` 报 `invalid_tool_input`、全角归一、`S101` 保留三例；新建 `numeral-token.spec.ts` 盖模块级词法与排序。
- 验收：四位标号参与全部三条链路比对；后缀标号在生成侧被拒、在检查侧以未匹配报出，不存在静默跳过。

### W1-3 实用新型「仅效果/性能附图」判据（P1-6）

- 改动 `tool/spec-description-extras.ts:220-235`：
  - 非结构词表扩为 `现有技术|对比文件|性能|效果|特性|曲线|变化图|关系图|(?:温度|湿度|压力|流量|浓度|转速)(?:变化|分布|关系|曲线|图)`：物理量只在后缀「变化/分布/关系/曲线/图」时才算非结构名，避免「压力容器结构图」「温度传感器安装图」这类结构图名被误判；
  - 判据由全称改为**存在性**：`names.some(name => !NON_STRUCTURAL.test(name))` 成立即放过，全部命中才报。
- 测试：`spec-description-extras` 所在 spec 增「温度变化曲线图 + 一个结构图名 → 不报」「仅曲线类 → 报」。
- 实现差异（已落地）：词表收窄为「物理量 + 变化/分布/关系/曲线/图」，裸物理量不再判非结构；混合用例取「温度变化曲线图 + 压力容器结构图」。
- 验收：指南 7.3(10) 点名的示例在单独出现与混合出现两种情形下判定均正确。

### W2-1 横放旋转方向（P1-2）

- 决策：保持 `rotateDeg` 顺时针语义不变（落版实现与快照不动），修正**引导与拦截**：
  1. `submission-page.ts` 新增 `submissionRotationWarnings(profile, rotateDeg): string[]`：cnipa 下 90 → 「顺时针 90° 使图顶朝右，中国指南 4.3 要求横放时图顶朝左，应用 270」；180 → 「图形倒置」；pct/uspto 不提示。
  2. `figure-submission.ts` 的 `applySubmission` 与 `structure-render.ts` 落版后并入 warnings。
  3. `generate-patent-figure.ts:601` 描述改为「顺时针角度；横长图形配竖向版心时用 270（= 逆时针 90°，图顶朝左）」。
- 测试：`figure-submission.spec.ts` 增 cnipa 90/180 警告、pct 无警告；`figure-generate-tool.spec.ts` 增 schema 文案之外的落版警告断言。
- 验收：cnipa + `rotate_deg:90` 的调用返回可操作警告，产物仍按请求生成（不静默改角度）。

### W2-2 横放指引与照片口径（P2-7）

- `delivery-review.ts:70` 文案改「附图应竖向绘制；确需横放时图顶朝左（《专利审查指南》第一部分第一章 4.3）」。
- `checkFigureDelivery(svg)` 增可选参数 `{ office?: TargetOffice; patentType?: PatentType }`；photo 检查在 `utility_model` 下升为 blocking finding（发明保持 warning）。`verify-patent-figure.ts:235` 传入参数（新增同名工具入参）。
- 测试：`delivery-review.spec.ts` 增实用新型照片为 blocking、发明为 advisory，以及 cnipa/pct 横向分级四例；`figure-verify-tool.spec.ts` 增工具层 advisory 透出断言。
- 实现差异（已落地）：横向发现也按法域分级——cnipa（缺省）阻断并写「图顶朝左（指南 4.3）」，pct/uspto 降为 advisory 且不引中国指南；`advisory` 收进三工具共用的 `FINDING_FIELDS`，发现条目按需带 `advisory: true`（undefined 即阻断级），渲染时对提示级追加「提示级：报告但不阻断交付」。
- 验收：同一张含 `<image>` 的图，在两种 patent_type 下 finding 级别不同。

### W2-3 structure 通路旋转能力（新增，P2）

- 现状：`generate_structure_figure` 无旋转入参，横长结构视图只能靠调用方外部旋转。
- 决策：加 `rotate_deg`（语义同 generate_patent_figure），复用落版器；同样接入 W2-1 的警告。
- 测试：`structure-figure-tool.spec.ts` 增 270 落版断言（placed 宽高交换、文件含 `rotate(270)`）与 90 警告断言。
- 实现差异（已落地）：`StructureRun.rotateDeg` 由 `readRotation(input.rotate_deg, 'generate_structure_figure')` 解析，非法值报 `invalid_tool_input` 并点名具体工具；落版警告与 `generate_patent_figure` 同文。

## 4. B2：图面质量与检查管线

### W3-1 引线斜向优先（L1）

- 现状：`leader-line.ts:674-704` 正交四向先试，`:1079-1098` 仅正交全失败才试 45°。
- 决策：`candidatePlacements` 输出顺序由 `Config.figureLeaderGeometry` 决定；`diagonal-first` 下每个 push 步长先给 4 个斜向候选（45°），再给正交四向；正交候选被选中时记一次 `leaderGeometryFellBack` 计数，结束时汇总一条 warning。
- 影响面：所有 DOT 图 SVG 变化 → `figure-render-regression.spec.ts.snap`、`figure-dot-builder.spec.ts`、`figure-leader-line.spec.ts` 预期更新。
- 测试：新用例「矩形框节点在斜向可用时产出非水平/非垂直引线」；「斜向不可用回退正交且带 warning」。
- 验收：默认配置下，无遮挡的框图节点引线与水平方向夹角 ≥ 15°。

### W3-2 引线角度与平行检查（L2）

- 新增 `RenderCheckKind = 'leader-angle'`（advisory）：对有 `data-dsh-role="leader"` 的线段，夹角 < 15°（相对水平或垂直）→ 提示；与最近 3mm 内图线方向差 < 3° → 提示近平行。
- 落点：`render-check-findings.ts` 引线段循环（与 `leader-crossing :832-853` 同源扫描）；阈值 15° 为 GB 常量，不做成配置。
- 测试：`figure-render-check.spec.ts` 增水平引线、45° 引线、近剖面线平行三例；负控制：合规图零 finding。
- 验收：人工构造的水平引线 SVG 必报，`leader-crossing` 不回归。

### W3-3 单次曲折（L3）

- 决策：`AnchorPlacement.line` 升级为 `points: readonly Point[]`（1 段或 2 段），`leaderLineFragment` 依段数输出 `<line>` 或 `<polyline>`；斜向与正交候选都追加「一次锐角折弯」变体，仅在直线候选全被占位时启用。
- 风险：`isFree`、走廊占用、`leader-crossing` 扫描均按单段实现，需同步支持多段（按段遍历）。
- 测试：`figure-leader-line.spec.ts` 增折线产物与占用不重叠断言；`figure-render-check.spec.ts` 折线不被误判相交。
- 验收：密集图不再直接退化为内嵌标号，而是先尝试一次折弯。

### W3-4 基准线与成列排布（L4，可选）

- 决策：`Config.figureLeaderBaseline`（缺省 `false`）开启时，标号下方画水平短基准线，并把同侧标号对齐到同一列间距。只影响观感，不设检查判据。
- 只在 W3-1/W3-3 稳定后单独 PR。

### W4-1 剖面线不得妨碍引线与主线条（P1-3 + L5）

- 生成侧（`section-diagram.ts`）：标号与引线排布完成后，对引线走廊 ±`figureLeaderClearanceMm` 内的 `hatches` 线段做裁剪（复用 `clipHatchSegments` 思路，改为按线段距离剔除），保证剖面线不穿引线。
- 检查侧（`render-check-findings.ts`）：新增 `leader-over-hatch`（advisory）。复用 `hatch-orientation-collision` 已有的剖面线识别（`:614-662`），判定引线是否与剖面线段相交或近平行；`text-clearance` 对引线的整体豁免（`:369`）保持不变，避免重复报。
- 测试：`figure-section-diagram.spec.ts` 增「引线经过剖面线区域时该区域无剖面线」；`figure-render-check.spec.ts` 增人为未避让的负控制。
- 验收：人工把引线穿过 45° 剖面线区域的 SVG 必报；生成侧产物默认不触发该 finding。

### W4-2 字高按图内最小实测字号核算（P2-3）

- `submission-page.ts` 新增 `measureMinFontSizeMm(inner, userUnitToMmY)`（扫 `<text font-size>`，忽略 caption / view-name 角色），落版时取 `min(实测, bodyFontSize)`；无 `<text>` 时沿用 `bodyFontSize`。
- `structure-render.ts:350-353` 传入件号字号，消掉缺省。
- `compliance.ts` 的 `char-height` 判据在 `Config.figureMinCharHeightMm` 设置时对 cnipa 也判定（此前仅 pct/uspto）。
- 测试：`figure-submission.spec.ts` 增「9pt 边标签按 9pt 核算」（落版段）与 cnipa 阈值命中 / 未设置两个分支（compliance 段，现位于同文件 `:479`）。
- 验收：DOT 边标签场景的 `charHeightMm` 不再按 10pt 高估。

### W4-3 剖视图名上图（P2-4 后半）

- 现状：`view_name` 只改标题与附图说明（`generate-patent-figure.ts:569-572`）。
- 决策：`cross_section`（及显式给 `view_name` 的其他图型）在绘图区上方居中添加 `<text data-dsh-role="view-name">A-A</text>`，字高与图号一致；`delivery-review` 的用语检查把该角色按"必需词语"豁免。
- 测试：`figure-generate-tool.spec.ts` 增视图名上图断言；`figure-delivery.spec.ts` 增 view-name 不被报注释。
- 验收：剖视 SVG 顶部出现 `A-A`，且不进入 wording 警告。

### W4-4 结构路径中心线与隐藏线（P2-5）

- `structure-types.ts` 增可选 `centerlines`（每视图 mm 坐标），postprocess 画细点划线（复用 `dashDotSegments`）。
- TechDraw 脚本隐藏线样式按 `Config.figureHiddenLineStyle`：`hidden` 保持虚线，`solid` 现行行为。
- 测试：`structure-figure-tool.spec.ts` 增中心线图元与样式断言。
- 验收：轴类件可声明中心线；隐藏线样式可配置。

### W4-5 字体声明与转路径缺省（P2-6）

- `leader-line.ts:807-808` 的 `<text>` 增 `font-family`（取 `Config.dotFont` 解析结果）。
- `Config.figureTextToPath` 缺省改 `true`；`inkscape-renderer.ts` 的"未开启"提示保留给显式关闭者。
- Linux 字体探测：`wiring.ts:242-258` 增加可用性探测，缺失时 warning（不阻断）。
- 测试：`figure-leader-line.spec.ts` 断言 font-family；`figure-inkscape-renderer.spec.ts` 增缺省开启分支。
- 验收：默认部署导出的 PDF 不依赖阅读端中文字体。

## 5. B3：交付件附图集（P1-5 / P2-1 / P2-2）

### W5-1 附图集拼版 `src/figure/submission-sheet.ts`

- 纯函数 `buildFigureSheet({ profile, figures })`：把 1–2 幅图形按纵向堆叠落到同一 A4 页，图号居各自正下方；**不写页脚、不写 `data-dsh-role="sheet-number"`、不调用任何页码函数**。2026-11-30 裁决：生成的 SVG/PNG/PDF 图内不加页码，页码与分页由文档层或提交系统承载。
- 与 0.2.3-alpha.2「图面不再画页码」的边界：单个附图文件与拼版后的附图附件页都零页码，只有成文文档 `build_patent_filing` 的文书页脚有页码。
- 单幅过高时按比例缩到可绘图区，低于最小缩放比时警告。
- 测试：新 `figure-submission-sheet.spec.ts`：一页两图、方向不一致报错、页内无页码文本、溢出缩放下限。

### W5-2 附图集工具 `src/tool/assemble-patent-figures.ts`

- 输入：已落版的附图文件列表（按图号顺序）、`target_office`、可选 `abstract_figure` 图号、`figures_per_sheet`。
- 输出：按顺序命名的分页文件（每页一个）、可选合成 PDF（复用 Inkscape 导出端口）、`摘要附图.svg`（40×60mm 版心内的整幅缩略，供请求书）。文件名可以带顺序号，图内不写页码。
- 拼版策略：默认 1 幅/页（与真实附图页一致），`figures_per_sheet: 2` 时纵向拼两幅。
- 摘要附图：按 40×60mm 等比缩放，落版后跑 `compliance` 的可辨量测，低于阈值 warning。
- 测试：`figure-delivery.spec.ts` 或新 spec：两图一案拼版顺序、摘要附图尺寸、缺图号时报错、产物无页码文本。
- 验收：单条命令产出「按图号顺序拼版的附图附件 + 摘要附图」，覆盖 P2-1、P2-2；P1-5 不再以图内页码方式实现（见 §10）。

### W5-3 文档口径

- `patent-tools/README(.zh).md` 与 `patent-document/README.zh.md`「无附图页与图片嵌入」一节补两句：成文文档路径已由文档层盖章；独立附件必须用 `assemble_patent_figures` 产出。
- 升级指南补 `patent-figure-attachment-sheets` 条目。

## 6. P3 清理（随批附带）

| 项 | 改动 |
|---|---|
| P3-1 | `office-profile.ts:9-10` 引据改为 7.3(3)（实用新型无条件编号），与 `:78-79`、`:107` 注释一致 |
| P3-2 | `dot-builder.ts:646-648`、`svg-annotate.ts:223` 内嵌标号去圆括号，改空格分隔；`figureWordingWarnings` 增可选第三参数 `{ office }`（5 处调用点：`generate-patent-figure.ts:277`、`generate-structure-figure.ts:207`、`figure-panels.ts:314`、`delivery-review.ts:92`、`add-patent-figure-references.ts:167`），`office:'cnipa'` 时跳过括号判据，未传时保持现状 |
| P3-3 | `office-profile.ts:128-129` 注释改厘米；`dot-builder.ts:592-599` semantic 浅填充在 cnipa 下 warning |

## 7. 规格与文档同步清单

| 规格 | 变更 |
|---|---|
| `openspec/specs/patent-figure/leader-line-numerals/spec.md` | 新增：标号词法与跨图口径唯一；引线斜向优先与角度判据；单次曲折；剖视标号槽位 |
| `openspec/specs/patent-figure/submission-spec/spec.md` | 新增：旋转朝向约束、横放指引、字高最小实测、structure 旋转 |
| `openspec/specs/patent-figure/multi-panel-continuation/spec.md` | 新增：一页多幅拼版且图内不画页码（新能力，或另立 `figure-attachment` 能力） |
| 新能力 `openspec/changes/<date>-patent-figure-conformance/` | proposal + design + tasks：本方案的 breaking 清单与迁移计划 |
| README / JSDoc | 三个工具描述、`office-profile`、`submission-page`、`leader-line` 模块注释同步 |
| 升级指南 | `numeral-tokens`、`rotation-orientation`、`text-to-path-default`、`attachment-sheets` 四条（中英） |

## 8. PR 切分与顺序

依赖顺序：B0 → (W1 ∥ W2) → (W3 ∥ W4) → W5 → P3。

| PR | 内容 | 依赖 | 预估改动 |
|---|---|---|---|
| PR-1 | B0 基础件 + W1-2 标号词法收敛 | — | 10–14 文件，含 3 份 spec |
| PR-2 | W1-1 剖视标号、W1-3 实用新型判据、W2-1/W2-2/W2-3 朝向与照片口径 | PR-1 | 8–10 文件 |
| PR-3 | W3-1 斜向优先 + W3-2 角度检查（快照重录） | PR-1 | 6–8 文件 + 快照 |
| PR-4 | W4-1 剖面线避让、W4-2 字高、W4-3 视图名 | PR-2 | 7–9 文件 |
| PR-5 | W4-4 中心线、W4-5 字体 | PR-2 | 5–7 文件 |
| PR-6 | W5 附图集工具 | PR-2、PR-4 | 6–8 文件 + 新 spec |
| PR-7 | W3-3 曲折、W3-4 基准线、P3 清理 | PR-3 | 5–7 文件 |

每个 PR 内：先改/加测试描述目标行为 → 实现 → 聚焦测试 → `typecheck` → `build:check`；涉及文档的加 `test:docs`。

**PR-1 状态：已合并（#1041）。** 门禁证据：`tsc -p packages/patent/patent-tools --noEmit` 通过；oxlint 16 文件 0 错；13 个聚焦 spec 277 例通过，`numeral-token.ts`/`figure-set-consistency.ts`/`wording-rules.ts` 均为 100% 行/分支/函数覆盖；`test:docs` 28 通过。

**PR-2 状态：已合并（#1043）。** 内容为 W1-1、W1-3、W2-1/W2-2/W2-3。

**PR-3 状态：已合并（#1045）。** 内容为 W3-1 斜向优先 + W3-2 引线角度检查；`Config.figureLeaderGeometry` 缺省 `diagonal-first`，斜向全占用时回退正交并汇总提示；`verify_patent_figure` 新增提示级 `leader-angle`。门禁：`tsc -p packages/patent/patent-tools --noEmit`、`pnpm run typecheck`、`pnpm run lint`、`pnpm run build`、`pnpm run test:docs` 均通过；patent-tools 134 文件 2645 用例通过；`figure-render-regression` 快照重录。

**PR-4 状态：已合并（#1047，合入 PR-3 分支；#1050 已回补 master）。** 内容为 W4-1 剖面线避让、W4-2 最小实测字高、W4-3 视图名上图；剖视图在引线排布后按 `figureLeaderClearanceMm` 剔除走廊内剖面线段，`verify_patent_figure` 新增提示级 `leader-over-hatch`；落版按「声明字号与图内最小实测字号的较小值」核算，`Config.figureMinCharHeightMm` 为中国档案补字高下限，结构线稿传入件号字号；直绘图型的显式 `view_name` 画在绘图区上方（`data-dsh-role="view-name"`，交付复核按必需词语豁免）。门禁：patent-tools 136 文件 2663 用例通过；`pnpm run typecheck`、`pnpm run lint`、`pnpm run build`、`pnpm run test:docs`、`pnpm run duplication` 通过；改动文件按 per-file 100% 覆盖率复核（`submission-page`、`render-check-findings`、`section-diagram`、`vector-figure`、`vector-figure-build`）。

**PR-4 收尾（2026-12-02，对应 issue #1046 剩余项）。** 结构线稿此前只判 `strokeWidthWarning`，`Config.figureMinCharHeightMm` 在 `generate_structure_figure` 路径上不生效；现把字高判定抽成 `charHeightWarning`，`generate_patent_figure`、`assemble_patent_figures` 与结构线稿共用同一口径（`wiring.ts` 注入 `minCharHeightMm`，`structure-render.ts` 落版后判定）。同时在 `verify_patent_figure` 的 `leader-over-hatch` 描述、两份 README 与 `submission-spec`／`leader-line-numerals` 规格里写明：剖面线妨碍非引线主线条不进自动判定，由交付前人工复核承担。新增升级指南 `patent-figure-view-name-drawn`（显式 `view_name` 上图改变 SVG 尺寸与图元位置）。门禁：3 个聚焦 spec 263 例通过；`pnpm run typecheck`、`oxlint` 通过；改动文件 per-file 100% 行/分支/函数覆盖。**已合并（#1061，2026-12-02）。**

**PR-5 状态：已合并（#1051）。** `generate_structure_figure` 新增 `centerlines`（视图 mm 坐标、细点划线）与部署默认 `Config.figureHiddenLineStyle`；直绘/引线标号的 `<text>` 声明 `font-family`；`Config.figureTextToPath` 缺省改为开启（缺 Inkscape 或 subprocess 时跳过、显式 `true` 仍 fail loud），并新增升级指南 `patent-figure-text-to-path-default`。门禁：patent-tools 全量、`typecheck`、`lint`、`build`、`test:docs`、`duplication` 与改动文件覆盖率见推送前的本地证据。

**PR-6 状态：已合并（#1052，2026-12-01）。** 内容为 W5-1 附图集拼版、W5-2 `assemble_patent_figures` 工具与 W5-3 文档口径：默认一页一幅、`figures_per_sheet: 2` 纵向拼两幅，图号按法域落在各自图形正下方，所有产物不画页码；已带图号的输入不重复标注；竖向与横向混拼拒绝；`abstract_figure` 另出 40×60 毫米摘要附图并可按 `body_font_size` 核算缩略字高；`export_pdf` 经 Inkscape 端口逐页导出。制图员 worker 工具清单加入新工具，新增升级指南 `patent-figure-attachment-sheets`。门禁：patent-tools 与 patent-workflow 165 文件 3053 例通过；`typecheck`、`lint`、`build`、`doc-sync`、`duplication` 通过；新文件与改动文件按 per-file 100% 覆盖率复核。

## 9. 风险与回滚

| 风险 | 触发面 | 处置 |
|---|---|---|
| 斜向优先生成大量重叠或越界 | DOT 图整体 | 保留 `figureLeaderGeometry: 'orthogonal-first'` 一键回退；斜向候选失败仍回退正交并告警 |
| 标号词法改宽后误把年份/公式当标号 | 权项、说明书抽取 | 负控制用例固定「2023」「(1)」「图2」不产出；`hasNumeralPrefix` 继续拦截 |
| 剖视 `label` 语义变更让既有调用丢标注 | 模型/既有快照 | 提示文案给出改法（用 `labels[]`）；升级指南列迁移步骤 |
| 字高改按实测后大量图报小字 | cnipa 阈值 | 阈值默认不设，只有部署显式配置才判定；`patent.patch.yml` 因此不配 `figureMinCharHeightMm`，本所口径要生效须在该 patch 里显式给毫米数 |
| 附图集工具与成文文档重复承载附图 | 交付面 | 文档明确：CNIPA 电子申请用附件；成文文档路径保持不变 |

## 10. 已裁决事项与明确不做

**已裁决（本方案按此实现）**

1. 后缀标号：生成侧直接拒绝（`1a` 报 `invalid_tool_input`），检查侧抽取保持宽松并以「图中无此号」报出（见 B0-1、W1-2）。拒绝条件限于数字开头；`S101`、`U1` 这类字母前缀占位标号照常标注并由用语检查提示。
2. 引线斜向优先：全法域默认开启，部署可用 `figureLeaderGeometry` 回退（见 W3-1）。
3. 附图集拼版：默认一页一幅，`figures_per_sheet: 2` 显式开启纵向拼两幅（见 W5-1 ）。
4. 字高下限默认不设：`Config.figureMinCharHeightMm` 缺省不入判定，随部署 patch 显式配置生效；结构线稿与直绘图型同一口径（见 §9）。
5. 剖面线妨碍主线条：只对引线做自动判据（`leader-over-hatch`）与走廊剔除，其余主线条由交付前人工复核，自动检查不报（见 W4-1）。

**本轮明确不做**

- 阶梯剖 / 旋转剖的几何切分与符号：需 FreeCAD 多平面切割能力验证，单独立项调研；本轮只在 README 与工具描述写明限制。
- 摘要把"图面照片"彻底判定：位图语义识别超出确定性检查范围，维持现有 filng 门禁 + 交付提示。
- 标号成列排布的全自动优化（L4）只做列对齐开关，不做全局最优布局。
- 附图产物页码（P1-5）：不再在生成的 SVG/PNG/PDF 内加页码。页码与分页留在成文文档的文书页脚或提交系统；`assemble_patent_figures` 只拼版与出摘要附图（2026-11-30 裁决）。
