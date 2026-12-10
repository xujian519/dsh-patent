# 附图子系统 P2 复核（2026-12-10）

对 2026-12-08 专利域质量审阅中附图相关的 P2 条目做一次回源复核：以当前 `origin/master`（含 #1117–#1142 的修复）代码为准，不采信台账或周记录里的状态。只判断症状是否仍成立，不实施修复。

## 2026-12-10 修复批次

本分支已修 S1-1、S1-2、S1-7、S1-9、S1-10 与 S1-3、S1-4、S1-5、S1-6，以及 S1-8，共十条：prepare 计入求解能力、说明书来源写入 `document.sources`、交付复核按 `advisory` 分级、跨图证据回退显式记为借用、正式构建实跑渲染复核、重复视图名拒绝、库入口归一图型别名、库边界限根、层级环显式失败、验收记录写入交付复核与形式合规报告（未提供时记 `not_assessed`）。第 2 组的 S5-5 与 S5-11 也已修：`build_pdir_figure_artifact` 的案卷目录限制在工作目录内，`analyze_patent_figure` 的图片路径限制在工作区内并加 20 MiB 上限。第 3 组复核后只修 S2-8（多候选不再猜）；S2-2 复核不成立（`annotationIds` 的约定就是 labels、cuttingMarks），S2-3/S2-4 统一文字比例会改变全部既有图面坐标、S2-1/S2-5/S2-11 需要布局可见性、位置提示覆盖与画布覆盖口径的设计，当时均未纳入。第 4 组的 S3-1、S3-3、S3-4、S3-5、S3-7 已修：strict 不再放行 `not_assessed`、剖面线判据统一输入集、退化图元显式记未量测、两两比较加上限、单幅缩小到下限以下给出警告。第 5 组已修 S5-1、S5-9、S5-13、S5-14：未命中组件的显式标号不再占号、批量目录拒绝 centerlines、中心线坐标帧说明改正、附图分析 schema 接受自家完整输出；S5-2（显式图型下的多余输入）、S5-4（panels 校验顺序）、S5-6（`figureInputSha256` 无读取方）、S5-7（panels 进 PDIR）分别需要输入语义定义、接口取舍与多图 PDIR 通路设计，未纳入本轮。第 6 组已修 S6-1、S6-2、S6-4：图号来源合并、序号与量值不再误认成标号、全角图号归一；S6-3 的三个 state 键是工具参数而不是工作流上游产出，补齐需要跨阶段数据流设计。第 7 组已修 W2-S4-003、W2-S4-004、W2-S4-005、W2-S4-009、W2-S4-010：评估错误码改为封闭联合、空审批密钥拒绝签发与校验、两包 README 补证据链章节、媒体类型由 `pdir.ts` 单一定义（`artifact.ts` 与 payload schema 同读）、scope 与摘要字段由一张表派生；S4-08 回源后判为设计内分工（`chain` 不进 `artifactDigest`），不再列为缺陷。第 8 组按产品裁决实施：S5-03 让 PDIR 构建的布局渲染器与旧通路共用同一份 DOT 分档上限，超限直接报错；S5-06 保持零对象 `not_applicable`，补交付门禁的阻断与放行两侧反例。批次 3 的 S2-5 随后已修：`anchorHintMm` 定为文字原点，剖视布局读取它并按 `glyphBox` 换算视觉中心；未移动的标注不再写 hint，移动后的标注重解仍保持位置。S2-3/S2-4 也已修：leader 的字宽与字高改为委托 `glyph-box`，三套文字比例收敛为一套。S2-1/S2-11 也已修：锚点按后绘制的实心部件记 `occluded`；画布校验要求锚点完全在内、图元不得完全落在画布外。批次 4 修 S2-6、S5-2、S5-4、S5-6、S5-10：Graphviz 渲染失败保留安装缺失/渲染失败/取消三类并可映射到 `setup_required` 与 `tool_aborted`；显式图型拒绝本图型不使用的结构字段（含 panels 面板）；panels 在提交标号前构建全部面板 DOT，失败不占用标号；`figure_input_sha256` 由正式构建校验，文件在生成后被改动即拒绝；附图分析的空 JSON 给出警告且不再合成附图说明。批次 5 修 S5-7 与 S6-3：面板模式为每张面板写出带 `panel_suffix` 的规范化输入，正式构建用 `fig-N<suffix>` 图 id 与 `figN<suffix>` 文件主干逐面板出 artifact；`spec-check` 在状态未提供时从权利要求书派生 `claim_units`、从说明书派生 `coverage_entries`，并从与 figure-consistency 同源的标号表补入 `numeral_table`，三个 state 键同时写回阶段输出，A31.1 与 A26.4 不再因缺生产者而恒不执行。

## 结论

66 个附图相关工作项：**63 条已修、0 条仍开放、3 条不可复现**。

已修的 63 条分布在 Wave 4 的具名 S 系列（#1117、#1121、#1122、#1125、#1126、#1128、#1142）、Wave 2 的判据同源批次（#1110）、本分支的八组修复与批次 3/4/5 的 S2-1、S2-3、S2-4、S2-5、S2-6、S2-11、S5-2、S5-4、S5-6、S5-7、S5-10、S6-3。

## 汇总

| 组 | 条数 | fixed | open | stale |
|---|---:|---:|---:|---:|
| W2 契约与类型（带 ID） | 5 | 5 | 0 | 0 |
| W4 figure 契约与检查（带 ID） | 14 | 13 | 0 | 1 |
| W5 S1 PDIR 与 figure 外围 | 10 | 10 | 0 | 0 |
| W5 S2/S3 solver、annotation、render-check | 19 | 17 | 0 | 2 |
| W5 S5/S6 生成工具与说明书 | 18 | 18 | 0 | 0 |
| **合计** | **66** | **63** | **0** | **3** |

W4 测试轮的 6 条（`W4R2-S2-02`、`S2-03`、`S4-01`–`S4-04`）都与其源码项同条，已并入源码项的结论，不另计。

## W2 契约与类型

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| W2-S4-003 | `FigureAssessmentIssue.code` 是裸 `string` | `patent-core/src/figure/status.ts:31-45` | fixed | 新增封闭联合 `FigureAssessmentCode`，八个既有取值逐个列入；消费方可按判别符分支 |
| W2-S4-004 | 审批签名接受空密钥 | `patent-core/src/figure/approval.ts:185-236` | fixed | 签名、签发与校验共用 `assertSignatureKey`，空密钥抛 `signature-invalid`；校验先于「无签名返回 false」，空密钥不会静默降级 |
| W2-S4-005 | README 无 figure 证据链章节 | `patent-core/README.md`、`patent-tools/README.md` | fixed | `patent-core` 增加记录与摘要重算规则，`patent-tools` 增加五步交付链与门禁口径 |
| W2-S4-009 | 媒体类型两处定义 | `patent-core/src/figure/pdir.ts:58-83` | fixed | `SOURCE_MEDIA_TYPES` 只在 `pdir.ts` 定义并派生 `SourceMediaType`；`artifact.ts` 的运行时校验与 `patent-tools` 的 payload schema 都读同一份，类型从 6 值联合派生 |
| W2-S4-010 | scope 到摘要字段的映射四份 | `patent-core/src/figure/approval.ts:15-45, 89-95` | fixed | scope 名数组派生 `ApprovalScope`，`ApprovalScopeDigest` 由 receipt 与校验期望共用，校验按 scope→摘要字段表遍历，不再有 switch 副本 |

## W4 figure 契约与检查

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| S4-01 | 标号唯一性（显式/preferred/reserved/跨部件） | `figure/numeral-store.ts:407-444` | fixed | 显式号占 `reserved` 拒绝；合并时保留已有归属 |
| S4-02 | 附图说明硬编码「本发明实施例提供的」 | `figure/figure-description.ts:27` | fixed | 改为按指南 2.2.5 的「图N是……的……」句式 |
| S4-03 | 权项序号被读成层级声明 | `figure/hierarchy-check.ts:52-56` | fixed | `CLAIM_REFERENCE_PREFIX` 排除「权利要求1或2」后的编号 |
| S4-04 | 复用键漏 `rotate_deg`/`figure_count` | `figure/reuse-key.ts` | fixed | 键已含旋转角与图号总数（#1126） |
| S4-05 | `style.types` 键不校验图型 id | `figure/` 体例校验 | fixed | 已按体例图型 id 校验（#1117） |
| S4-06 | 附图索引不校验嵌套元素 | `tool/build-patent-figure-index.ts` 等 | fixed | 嵌套元素校验（#1122） |
| S4-07 | `svg-viewport` 正则命中 `stroke-width` | `figure/` 视口解析 | fixed | 属性正则已收窄（#1117） |
| S4-08 | v1 摘要组合双写 | `patent-core/src/figure/artifact.ts:63-83` | stale | 复核后是设计内分工：`artifactDigest` 明确排除 `chain`（`recomputeDrawingArtifactDigest` 与 `recomputeLegacyArtifactDigest` 都不读链），追加链只换 `chain` 并保持摘要；两版本的重算函数共用 `environmentDigest` 与 `engineDigestInput`，未找到同一事实的两份来源 |
| S5-01 | 括号剥离吞掉 `(RS485)` | `figure/` 标号解析 | fixed | 只剥生成侧括号（#1128） |
| S5-02 | 标号按子串首命中 | `figure/` 标号匹配 | fixed | 改为最长命中（#1121） |
| S5-03 | 布局入口无规模分档 | `figure/viz-wasm-renderer.ts`、`figure/render-selector.ts` | fixed | 旧生成通路已有 DOT 长度分档；本轮把同一份 `synchronousDotLimit` 用于 PDIR 构建的 `json` 布局渲染器，超过 20k（强制导向）/64k（分层类）字符直接报可操作错误，不再占用事件循环 |
| S5-04 | FreeCAD 固定临时名 | `figure/render/freecad` | fixed | 临时名随机化（#1126） |
| S5-05 | 写盘与复核净距判据不同源 | `figure/verification.ts:198` | fixed | v1 复核读记录值，0 与非负值已接受（#1142） |
| S5-06 | `evidence-check` 零对象判 `not_applicable` | `figure/evidence/check.ts:213-215` | fixed | 裁决为零对象保持 `not_applicable`（整案无图，无对象可举证）；补交付门禁反例：`evidenceCheck` 为 `not_assessed` 时正式门禁拒绝，`not_applicable` 时放行，两种口径都有用例 |

## W5 S1 PDIR 与 figure 外围

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| S1-1 | `ready` 不预言可交付 | `pdir/artifact-build.ts`、`tool/build-pdir-figure-artifact.ts` | fixed | prepare 先解析求解能力，无 PDIR 求解器或 Graphviz 缺宿主渲染器时 `ready: false` 并在 `issues` 说明原因 |
| S1-2 | 证据供给不更新 `document.sources` | `pdir/evidence-supply.ts` | fixed | 挂回说明书证据时合并到 `document.sources`；同一引用出现不同摘要或媒体类型仍 fail loud |
| S1-3 | `mechanical.structure` 视图 id 不去重 | `pdir/electrical-mechanical.ts` | fixed | 重复视图名报 `invalid_tool_input`，不再编译出同 id 视图 |
| S1-4 | 制品层裸 map 不接受类型别名 | `pdir/artifact-build.ts`、`solver/providers/index.ts` | fixed | `preparePdirFigure` 用 `resolveDrawingType` 归一图型别名，与编译使用同一规范 id |
| S1-5 | 库边界 `sourceRef`/`filename` 未限根 | `pdir/artifact-build.ts` | fixed | `confinement` 把说明书来源与交付文件名限制在各自根目录内，越界报 `invalid_tool_input` |
| S1-6 | hierarchy 环上节点被静默丢弃 | `pdir/software-system.ts` | fixed | 连不到根节点的组件报 `invalid-pdir`，不再投影成空树 |
| S1-7 | `delivery-review` 的 `advisory` 无执行者 | `review/figure-findings.ts` | fixed | `DELIVERY_CHECK_RULES` 阻断项记 `error`，`FigureCheckEvidence.advisory` 的执行结果降为 `info` |
| S1-8 | 验收记录不含交付/合规结论 | `figure/acceptance.ts`、`tool/verify-patent-figure.ts` | fixed | `FigureChecks` 增加可选 `deliveryReview` 与 `compliance`；工具写盘时两者必写，未提供证据记 `not_assessed` |
| S1-9 | 视图/标注证据用案件级回退冒充命中 | `pdir/evidence-supply.ts` | fixed | 跨图回退保留但记 `advisory` 借用事项，不再冒充对象自身的原文命中 |
| S1-10 | `chain.checkedSvgSha256` 填了未发生的复核 | `pdir/artifact-build.ts` | fixed | 写出 v2 artifact 前实跑 `checkFigureRendering`，`checkedSvgSha256` 指向真正被复核的字节 |

## W5 S2/S3 solver、annotation、render-check

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| S2-1 | 直绘锚点恒 `visible` | `solver/providers/common.ts:355-395` | fixed | `toAnchors` 按绘制顺序检查后绘制的实心闭合部件；锚点落在其中记 `occluded`，`fill="none"`/`transparent` 不遮挡 |
| S2-2 | section `annotationIds` 用 kind 反推顺序 | `solver/providers/section.ts:85-88`；`section-diagram.ts:1287` | stale | `annotationIds` 的约定是「依次为 labels、cuttingMarks」；numeral/text 分组正是该约定的实现，改成声明顺序反而依赖生成顺序 |
| S2-3 | leader 文本框比文字高 0.315×字号 | `solver/leader.ts:353-356` | fixed | 标号框高改取 `GLYPH_ASCENT_RATIO + GLYPH_DESCENT_RATIO`，与 `glyph-box` 同一组比例；历史放置顺序与基线位置不变 |
| S2-4 | leader 与 `glyph-box` 两套文字比例 | `solver/leader.ts:156-179`；`glyph-box.ts:78-87` | fixed | `leaderTextWidth`/`leaderTextRect` 直接委托 `textWidthMm`/`glyphBox`，字宽与全角判定只剩一处定义 |
| S2-5 | 移动标注不重跑放置 | `annotation/bridge.ts:353-360, 385-407`；`solver/providers/section.ts:58`；`section-diagram.ts:1218-1230` | fixed | `anchorHintMm` 定为文字原点，只有标注补丁写入；剖视布局读取它并按 `glyphBox` 换算视觉中心，移动后的标注重解仍保持位置。新标注不再写 hint，未移动的图面坐标不变 |
| S2-6 | Graphviz 失败统一 `layout-invalid` | `solver/graphviz.ts:70-73` | fixed | 渲染器注入端口新增 `GraphvizLayoutRenderError`（not-installed/render-failed/aborted）；求解器映射为 `renderer-not-installed`/`render-failed`/`aborted`，正式构建再映射到 `setup_required`/`tool_execution_failed`/`tool_aborted` |
| S2-7 | `annotation/artifact` JSDoc 承诺未实现 | `annotation/artifact.ts:1-10, 96-104` | stale | 当前 JSDoc 与实现一致，原缺口不可复现 |
| S2-8 | 无显式身份时 6mm 最近标号误选 | `annotation/bridge.ts:90, 305-330` | fixed | 半径内命中多个标号时不再按最近距离猜，记 `target-ambiguous`；精确指定改用 `annotationId`/`groupId` |
| S2-9 | `spec-link` 同标号后者覆盖 | `annotation/spec-link.ts:55-70` | fixed | 重复标号报 `numeral-duplicate-in-figure` |
| S2-10 | `spec-link` 只比首次出现且严格相等 | `annotation/spec-link.ts:75-90, 118-130` | fixed | 逐段逐处比对，标号先归一 |
| S2-11 | `validate` 不校验覆盖与画布包含 | `solver/validate.ts:270-360` | fixed | 锚点必须完全在画布内；图元完全落在画布外即拒绝，部分越界保留（Graphviz 的既有裁剪），容差 0.001 毫米 |
| S3-1 | strict 门禁对 `not_assessed` 放行 | `render-check-gate.ts:119, 157-170` | fixed | strict 下 `failed` 与 `not_assessed` 都拒绝交付，错误文案区分「未通过」与「未能评估」 |
| S3-2 | 剖面线分组按参数值派生 | `render-check-findings.ts:1226` | fixed | 分组取绘图侧 `shape.hatchGroup` |
| S3-3 | 两处剖面线输入集不同 | `render-check-findings.ts:1275` | fixed | 剖面线碰撞改用与引线角度判据同一份 `hatchLines`，引线与中心线不再混入 |
| S3-4 | `geometryOf` 静默丢弃不可解析元素 | `render-check-element.ts:660-705` | fixed | line/polyline/polygon/rect/circle/ellipse 缺必需属性时写未量测原因，与 path 一致 |
| S3-5 | `outlineOverlaps`/`hatchCollisions` 无 O(n²) 上限 | `render-check-findings.ts:800, 1276` | fixed | 闭合轮廓超过 200 个时整组跳过并报未量测，与 `LEADER_CROSSING_LIMIT` 同口径 |
| S3-6 | plot 不校验数据落在显式轴范围 | `plot-diagram.ts:176-200` | fixed | `assertRangeCovers` 越界抛 `invalid_input` |
| S3-7 | 单幅落版缩得过小无警告 | `submission-page.ts:352-364` | fixed | `MIN_SHEET_SCALE` 移到单幅页并导出，单幅缩小到 25% 以下时给出不可辨警告 |
| S3-8 | `paperGapMinMm` 与 `pageScale` 分支无调用方 | `wiring.ts:798`；`submission-sheet.ts:278-394` | fixed | 拼版按目标法域解析并产生纸面净距判定 |

## W5 S5/S6 生成工具与说明书

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| S5-1 | `numerals` 未命中组件变保留号 | `figure/dot-builder.ts:222-236` | fixed | 只登记本图组件上的显式标号，未命中 id 不再占用自动分配序列 |
| S5-2 | 显式 `figure_type` 时多余结构输入不拒不用 | `tool/generate-patent-figure.ts:386-397` | fixed | 新增 `assertInputsMatchFigureType`：显式图型下出现本图型不使用的结构/矢量字段（含 connections/transitions）即报 `invalid_tool_input`；单图与 panels 面板共用 |
| S5-3 | `figure_family` 读索引字段抛裸 `TypeError` | `figure/index-store.ts:84-85` | fixed | `validateEntry` 要求 `figureFamily` 缺省或为字符串 |
| S5-4 | panels 参数校验先于标号分配 | `tool/figure-panels.ts:61-79` | fixed | 分配前先用顺序占位标号构建每个面板的 DOT，图面结构错误在标号提交前暴露；标号冲突仍由 `allocateFigureNumerals` 在提交阶段原子判定，失败调用不占用标号 |
| S5-5 | `build-pdir` 案号绝对路径放行 | `tool/build-pdir-figure-artifact.ts` | fixed | `resolveCase` 把解析后的目录限制在工作目录或 `workbenchCaseRoot` 内，越界报 `invalid_tool_input` |
| S5-6 | `figureInputSha256` 无读取方 | `tool/generate-patent-figure.ts:286, 667` | fixed | `build_pdir_figure_artifact` 新增可选 `figure_input_sha256`；`readFigureInputJson` 校验文件字节摘要，生成后被改动即拒绝 |
| S5-7 | panels 无法进 PDIR 通路 | `tool/figure-panels.ts:295-343` | fixed | 面板模式为每张面板写 `figN<suffix>.figure-input.json`，带 `figure_number`、`panel_suffix` 与本次分配的标号；`build_pdir_figure_artifact` 读取后按 `fig-N<suffix>` 建 PDIR 图、按 `figN<suffix>` 写 `figure-sources/*` 与交付 SVG，逐面板各出一份 artifact 与语义 receipt。共享图号不需放宽 PDIR 的图号唯一性，因为每次构建只编译该面板一张图 |
| S5-8 | 四视图只返回最后一个 `layout` | `tool/generate-structure-figure.ts:238, 287, 495` | fixed | 改为 `layouts` 数组逐项输出 |
| S5-9 | 批量结构图放行 centerlines | `tool/structure-render.ts:126-130`；`generate-structure-figure.ts:154, 179` | fixed | 目录批量与 `callouts`/`details` 一样拒绝 `centerlines`，描述同步 |
| S5-10 | `analyze` 空 JSON 零警告 + 合成附图说明 | `tool/analyze-patent-figure.ts:480-500` | fixed | 输出 JSON 不含任何可识别附图字段时记警告；无可描述内容（无组件、无整体描述、图型 unknown）时不再合成附图说明 |
| S5-11 | `image_path` 无工作区约束/大小上限 | `tool/analyze-patent-figure.ts` | fixed | 相对 `sandboxPolicy.workspaceRoot`（缺省 `cwd`）解析并限根；非普通文件与超过 20 MiB 都拒绝 |
| S5-12 | 件号无词法/唯一性校验 | `tool/figure-input.ts:692-724`；`figure/dot-builder.ts:225-228` | fixed | 键与值按 1–4 位纯数字或字母前缀校验，同号重复占用被拒绝 |
| S5-13 | `centerlines` 文档与帧事实相反 | `generate-structure-figure.ts:142` | fixed | 说明改为视图 SVG 自身坐标（与 `assembly.viewBounds` 同帧，不是 manifest 的模型 bbox） |
| S5-14 | `figure-schemas` 窄化 | `tool/internal/figure-schemas.ts:42-110` | fixed | 接受 `analyze_patent_figure` 的完整输出（组件名称/类型/描述、连接、置信度等），调用方不必手工裁剪 |
| S6-1 | `knownFigureNumbers` 有分析结果即忽略附图说明 | `tool/spec-figure-marks.ts:466-480` | fixed | 两个来源始终合并，分析只覆盖读过的图，附图说明是作者声明的完整图号表 |
| S6-2 | `mentionedAsToken` 把「第1步」「10℃」认成标号 | `tool/spec-figure-marks.ts:469-500` | fixed | 排除「第 N 步」序号与紧跟 ℃/°/%/‰ 的量值；两侧文本先 NFKC 归一 |
| S6-3 | 三个 state 键无生产者 | `atoms/spec-check.ts:149-194`；`tool/validate-specification.ts:467-497` | fixed | `spec-check` 在状态未给出 `claim_units` 时按权项编号切分权利要求书（独立/从属、前序/特征部分），未给出 `coverage_entries` 时逐权项抽特征并以具体实施方式为实施例出处；两者写回阶段输出。`numeral_table` 在状态未给出且存在附图分析时，经注入的标号表读取器按案件作用域补入。A31.1 与 A26.4 在无上游写入时也会执行，派生失败写 `spec_check_warnings` |
| S6-4 | 附图说明标号未做 NFKC 归一 | `tool/spec-figure-marks.ts:13-16, 25-31` | fixed | 图号词法接受全角数字，`parseFigureNumber` 先 NFKC 归一 |

## 建议批次

按证据强度与改动面聚合，每批可独立成 PR：

1. **PDIR 可交付性与证据账本**（S1-1、S1-2、S1-7、S1-8、S1-9、S1-10）：都是「声称通过但证据不成立」，应一起改，否则单项修复会被其它假通过掩盖。
2. **输入边界与路径**（S1-5、S5-5、S5-11、S1-3）：安全面；前三条是库边界限根，第四条是标识符去重。
3. **标注放置与几何校验**（S2-1、S2-2、S2-3、S2-4、S2-5、S2-8、S2-11）：已全部修复。
4. **渲染检查**（S3-1、S3-3、S3-4、S3-5、S3-7）：strict 语义、剖面线输入集、几何静默丢弃与规模上限。
5. **工具契约与图型**（S1-4、S5-1、S5-2、S5-4、S5-6、S5-7、S5-9、S5-13、S5-14）：类型别名归一、显式图型与结构输入、panels 入 PDIR；已全部修复。
6. **说明书与标号**（S6-1–S6-4、S5-1）：附图说明读取优先级、标号词法与 NFKC；A31.1/A26.4 的权项与覆盖输入由 `spec-check` 派生后已全部修复。
7. **契约文档与类型**（W2-S4-003/004/005/009/010、S4-08）：错误码、空密钥、README 证据链、媒体类型与 scope 单源。
8. **产品裁决**（S5-03、S5-06）：布局规模阈值、空证据是否阻断交付；已按仓库负责人裁决实施——超限报错、零对象不阻断但补双侧门禁用例。
9. **面板与跨阶段数据**（S5-7、S6-3）：面板按 `panel_suffix` 逐张进入 PDIR；权项单元、覆盖条目与标号表由 `spec-check` 在缺失时派生并写回状态。

## 复核局限

- 结论来自静态阅读与定向 grep，没有逐条运行复现；本轮已回源核查 S4-08 与 W2-S4-009，批次 4 的 S2-6、S5-2、S5-4、S5-6、S5-10 与批次 5 的 S5-7、S6-3 由新增用例覆盖，其余条目的置信度仍低于运行复现。
- S1-6 的受影响投影目前无生产调用方，影响限于往返测试与未来复用。
- 复核基线不含未合并的 #1135。
