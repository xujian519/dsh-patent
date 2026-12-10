# 附图子系统 P2 复核（2026-12-10）

对 2026-12-08 专利域质量审阅中附图相关的 P2 条目做一次回源复核：以当前 `origin/master`（含 #1117–#1142 的修复）代码为准，不采信台账或周记录里的状态。只判断症状是否仍成立，不实施修复。

## 2026-12-10 修复批次

本分支已修 S1-1、S1-2、S1-7、S1-9、S1-10 与 S1-3、S1-4、S1-5、S1-6，以及 S1-8，共十条：prepare 计入求解能力、说明书来源写入 `document.sources`、交付复核按 `advisory` 分级、跨图证据回退显式记为借用、正式构建实跑渲染复核、重复视图名拒绝、库入口归一图型别名、库边界限根、层级环显式失败、验收记录写入交付复核与形式合规报告（未提供时记 `not_assessed`）。第 2 组的 S5-5 与 S5-11 也已修：`build_pdir_figure_artifact` 的案卷目录限制在工作目录内，`analyze_patent_figure` 的图片路径限制在工作区内并加 20 MiB 上限。第 3 组复核后只修 S2-8（多候选不再猜）；S2-2 复核不成立（`annotationIds` 的约定就是 labels、cuttingMarks），S2-3/S2-4 统一文字比例会改变全部既有图面坐标、S2-1/S2-5/S2-11 需要布局可见性、位置提示覆盖与画布覆盖口径的设计，均未纳入本轮。第 4 组的 S3-1、S3-3、S3-4、S3-5、S3-7 已修：strict 不再放行 `not_assessed`、剖面线判据统一输入集、退化图元显式记未量测、两两比较加上限、单幅缩小到下限以下给出警告。第 5 组已修 S5-1、S5-9、S5-13、S5-14：未命中组件的显式标号不再占号、批量目录拒绝 centerlines、中心线坐标帧说明改正、附图分析 schema 接受自家完整输出；S5-2（显式图型下的多余输入）、S5-4（panels 校验顺序）、S5-6（`figureInputSha256` 无读取方）、S5-7（panels 进 PDIR）分别需要输入语义定义、接口取舍与多图 PDIR 通路设计，未纳入本轮。第 6 组已修 S6-1、S6-2、S6-4：图号来源合并、序号与量值不再误认成标号、全角图号归一；S6-3 的三个 state 键是工具参数而不是工作流上游产出，补齐需要跨阶段数据流设计。

## 结论

66 个附图相关工作项：**46 条仍开放、19 条已修、1 条不可复现**。

已修的 19 条集中在 Wave 4 的具名 S 系列（#1117、#1121、#1122、#1125、#1126、#1128、#1142）与 Wave 2 的判据同源批次（#1110）。仍开放的条目里，价值最高的是「声称通过但证据不成立」这一类：PDIR 的 `ready` 不预言可交付、`checkedSvgSha256` 填了未发生的复核、视图/标注证据用案件级回退冒充命中、`spec-link` 之外的三处状态语义。

## 汇总

| 组 | 条数 | fixed | open | stale |
|---|---:|---:|---:|---:|
| W2 契约与类型（带 ID） | 5 | 0 | 5 | 0 |
| W4 figure 契约与检查（带 ID） | 14 | 11 | 3 | 0 |
| W5 S1 PDIR 与 figure 外围 | 10 | 0 | 10 | 0 |
| W5 S2/S3 solver、annotation、render-check | 19 | 5 | 13 | 1 |
| W5 S5/S6 生成工具与说明书 | 18 | 3 | 15 | 0 |
| **合计** | **66** | **19** | **46** | **1** |

W4 测试轮的 6 条（`W4R2-S2-02`、`S2-03`、`S4-01`–`S4-04`）都与其源码项同条，已并入源码项的结论，不另计。

## W2 契约与类型

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| W2-S4-003 | `FigureAssessmentIssue.code` 是裸 `string` | `patent-core/src/figure/status.ts:34` | open | 错误分类不可穷举，消费方无法按判别符分支 |
| W2-S4-004 | 审批签名接受空密钥 | `patent-core/src/figure/approval.ts:191-217` | open | `signApprovalReceipt`/`verifyApprovalReceiptSignature` 不拒绝空 key；工具层由 W1-20 的 `setup_required` 兜底，库函数本身仍可被误用 |
| W2-S4-005 | README 无 figure 证据链章节 | `patent-core/README.md`、`patent-tools/README.md` | open | 两包 README 均无证据链/复核流程章节 |
| W2-S4-009 | 媒体类型两处定义 | `patent-core/src/figure/pdir.ts:70-77`、`figure/artifact.ts:22-30` | open | 值集已一致（6 值），但类型联合与运行时 `ReadonlySet` 各存一份，改一处不会触发另一处 |
| W2-S4-010 | scope 到摘要字段的映射四份 | `patent-core/src/figure/approval.ts:34-44, 145-180, 295-305` | open | 声明、校验、预期摘要与 switch 分支各自列出同一组 scope |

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
| S4-08 | v1 摘要组合双写 | `patent-core/src/figure/artifact.ts:73-92` | open | `digests` 与 `chain` 的摘要集合仍有重叠语义，未做单一组合点 |
| S5-01 | 括号剥离吞掉 `(RS485)` | `figure/` 标号解析 | fixed | 只剥生成侧括号（#1128） |
| S5-02 | 标号按子串首命中 | `figure/` 标号匹配 | fixed | 改为最长命中（#1121） |
| S5-03 | 布局入口无规模分档 | `figure/solver/providers/graphviz.ts` | open | 无节点/边上限或引擎切换，800 节点仍同步卡死；属产品裁决 |
| S5-04 | FreeCAD 固定临时名 | `figure/render/freecad` | fixed | 临时名随机化（#1126） |
| S5-05 | 写盘与复核净距判据不同源 | `figure/verification.ts:198` | fixed | v1 复核读记录值，0 与非负值已接受（#1142） |
| S5-06 | `evidence-check` 零对象判 `not_applicable` | `figure/evidence/check.ts:214` | open | 空 PDIR 仍得到 `not_applicable`，交付门禁不阻断；与 W4R2-S2-03 同条 |

## W5 S1 PDIR 与 figure 外围

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| S1-1 | `ready` 不预言可交付 | `pdir/artifact-build.ts:236-250`；`tool/build-pdir-figure-artifact.ts:327` | open | `mechanical.structure` 无布局 provider、无 Graphviz 来源，prepare 仍 `ready: true`，build 必抛「没有 PDIR 求解器」 |
| S1-2 | 证据供给不更新 `document.sources` | `pdir/evidence-supply.ts:133-136`；`pdir/compile.ts:314-334` | open | 只返回 components/relations，`document.sources` 不含说明书来源 |
| S1-3 | `mechanical.structure` 视图 id 不去重 | `pdir/electrical-mechanical.ts:764-767, 847-862` | open | `views: ['front','front']` 生成两个同 id 视图，编译期无重复校验 |
| S1-4 | 制品层裸 map 不接受类型别名 | `pdir/artifact-build.ts:236,359-360`；`solver/providers/index.ts:41-50` | open | `layoutProviderFor`/`graphvizLayoutSourceFor`/`drawingTypeDefaults` 只认规范 id；库输入传别名走「没有求解器」 |
| S1-5 | 库边界 `sourceRef`/`filename` 未限根 | `pdir/artifact-build.ts:288-291` | open | 库函数直接 `join(caseDir, sourceRef)`；限根只在工具层 |
| S1-6 | hierarchy 环上节点被静默丢弃 | `pdir/software-system.ts:486-503` | open | `childrenOf(undefined)` 只遍历连根节点，成环组件永不被访问且不报错；该投影目前只有往返测试消费 |
| S1-7 | `delivery-review` 的 `advisory` 无执行者 | `review/figure-findings.ts:94-99, 108-131` | open | `DELIVERY_CHECK_RULES` 固定全部 `warning`，不读 `evidence.advisory` |
| S1-8 | 验收记录不含交付/合规结论 | `figure/acceptance.ts:87-102, 115-123` | open | 验收 `checks` 只有五项 FigureChecks，无交付复核与合规核算字段 |
| S1-9 | 视图/标注证据用案件级回退冒充命中 | `pdir/evidence-supply.ts:161-173, 176-193` | open | 找不到目标时返回 case 级 `fallback` 并写入 `evidence`，不标 borrowed |
| S1-10 | `chain.checkedSvgSha256` 填了未发生的复核 | `pdir/artifact-build.ts:327` | open | build 路径从不调用 `checkFigureRendering`，却把 checked 与 delivered 写成同一摘要 |

## W5 S2/S3 solver、annotation、render-check

| 编号 | 条目 | 当前定位 | 结论 | 证据 |
|---|---|---|---|---|
| S2-1 | 直绘锚点恒 `visible` | `solver/providers/common.ts:364` | open | 布局锚点固定 `visibility: 'visible'`，未按实际遮挡观测 |
| S2-2 | section `annotationIds` 用 kind 反推顺序 | `solver/providers/section.ts:85-88`；`section-diagram.ts:1287` | stale | `annotationIds` 的约定是「依次为 labels、cuttingMarks」；numeral/text 分组正是该约定的实现，改成声明顺序反而依赖生成顺序 |
| S2-3 | leader 文本框比文字高 0.315×字号 | `solver/leader.ts:151-160, 195-205` | open | 框高 1.05×fontSize，与 glyph-box、numeral 共三套比例 |
| S2-4 | leader 与 `glyph-box` 两套文字比例 | `solver/leader.ts:174-177`；`glyph-box.ts:78-87` | open | 字宽 0.55/1.0 与 0.6/0.75/1.0 两套，全角判定也不同 |
| S2-5 | 移动标注不重跑放置 | `annotation/bridge.ts:353-360, 385-407` | open | 画布校验已加；`anchorHintMm` 仍无求解读取方，位置提示不驱动重新放置 |
| S2-6 | Graphviz 失败统一 `layout-invalid` | `solver/graphviz.ts:70-73` | open | `not_installed`/`render_failed`/`aborted` 均被包成 `layout-invalid` |
| S2-7 | `annotation/artifact` JSDoc 承诺未实现 | `annotation/artifact.ts:1-10, 96-104` | stale | 当前 JSDoc 与实现一致，原缺口不可复现 |
| S2-8 | 无显式身份时 6mm 最近标号误选 | `annotation/bridge.ts:90, 305-330` | fixed | 半径内命中多个标号时不再按最近距离猜，记 `target-ambiguous`；精确指定改用 `annotationId`/`groupId` |
| S2-9 | `spec-link` 同标号后者覆盖 | `annotation/spec-link.ts:55-70` | fixed | 重复标号报 `numeral-duplicate-in-figure` |
| S2-10 | `spec-link` 只比首次出现且严格相等 | `annotation/spec-link.ts:75-90, 118-130` | fixed | 逐段逐处比对，标号先归一 |
| S2-11 | `validate` 不校验覆盖与画布包含 | `solver/validate.ts:219-224` | open | 只校验画布为正，不校验图元/锚点落在画布内 |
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
| S5-2 | 显式 `figure_type` 时多余结构输入不拒不用 | `tool/generate-patent-figure.ts:386-397` | open | `figure_type ?? inferFigureType(input)`，其余结构输入原样保留 |
| S5-3 | `figure_family` 读索引字段抛裸 `TypeError` | `figure/index-store.ts:84-85` | fixed | `validateEntry` 要求 `figureFamily` 缺省或为字符串 |
| S5-4 | panels 参数校验先于标号分配 | `tool/figure-panels.ts:61-79` | open | `assertPanelInput` 仍在分配前；错误类型已统一，原「类型不同」不成立 |
| S5-5 | `build-pdir` 案号绝对路径放行 | `patent-core/src/paths.ts:130-131`；`tool/build-pdir-figure-artifact.ts:164-180` | open | 无 workRoot 时 `isAbsolute(caseId)` 直接返回该路径，`resolveCase` 无包含性校验 |
| S5-6 | `figureInputSha256` 无读取方 | `tool/generate-patent-figure.ts:286, 667` | open | 只写入结果与 schema，源码与测试均无读取 |
| S5-7 | panels 无法进 PDIR 通路 | `tool/figure-panels.ts:295-343` | open | 合并不写 `figN.figure-input.json`，`build_pdir` 只接受单图 JSON |
| S5-8 | 四视图只返回最后一个 `layout` | `tool/generate-structure-figure.ts:238, 287, 495` | fixed | 改为 `layouts` 数组逐项输出 |
| S5-9 | 批量结构图放行 centerlines | `tool/structure-render.ts:126-130`；`generate-structure-figure.ts:154, 179` | fixed | 目录批量与 `callouts`/`details` 一样拒绝 `centerlines`，描述同步 |
| S5-10 | `analyze` 空 JSON 零警告 + 合成附图说明 | `tool/analyze-patent-figure.ts:480-500` | open | `{}` 可解析即无警告，空描述时调用 `buildFigureDescription` 合成 |
| S5-11 | `image_path` 无工作区约束/大小上限 | `tool/analyze-patent-figure.ts:659-664` | open | `resolve(cwd, image_path)` 接受绝对路径，读取前无 stat/上限 |
| S5-12 | 件号无词法/唯一性校验 | `tool/figure-input.ts:692-724`；`figure/dot-builder.ts:225-228` | fixed | 键与值按 1–4 位纯数字或字母前缀校验，同号重复占用被拒绝 |
| S5-13 | `centerlines` 文档与帧事实相反 | `generate-structure-figure.ts:142` | fixed | 说明改为视图 SVG 自身坐标（与 `assembly.viewBounds` 同帧，不是 manifest 的模型 bbox） |
| S5-14 | `figure-schemas` 窄化 | `tool/internal/figure-schemas.ts:42-110` | fixed | 接受 `analyze_patent_figure` 的完整输出（组件名称/类型/描述、连接、置信度等），调用方不必手工裁剪 |
| S6-1 | `knownFigureNumbers` 有分析结果即忽略附图说明 | `tool/spec-figure-marks.ts:466-480` | fixed | 两个来源始终合并，分析只覆盖读过的图，附图说明是作者声明的完整图号表 |
| S6-2 | `mentionedAsToken` 把「第1步」「10℃」认成标号 | `tool/spec-figure-marks.ts:469-500` | fixed | 排除「第 N 步」序号与紧跟 ℃/°/%/‰ 的量值；两侧文本先 NFKC 归一 |
| S6-3 | 三个 state 键无生产者 | `atoms/spec-check.ts:149-194`；`tool/validate-specification.ts:467-497` | open | 三键是 `validate_specification` 的工具参数，工作流阶段没有上游写入；补齐需要跨阶段数据流设计 |
| S6-4 | 附图说明标号未做 NFKC 归一 | `tool/spec-figure-marks.ts:13-16, 25-31` | fixed | 图号词法接受全角数字，`parseFigureNumber` 先 NFKC 归一 |

## 建议批次

按证据强度与改动面聚合，每批可独立成 PR：

1. **PDIR 可交付性与证据账本**（S1-1、S1-2、S1-7、S1-8、S1-9、S1-10）：都是「声称通过但证据不成立」，应一起改，否则单项修复会被其它假通过掩盖。
2. **输入边界与路径**（S1-5、S5-5、S5-11、S1-3）：安全面；前三条是库边界限根，第四条是标识符去重。
3. **标注放置与几何校验**（S2-1、S2-2、S2-3、S2-4、S2-5、S2-8、S2-11）：集中改写放置与校验判据，先让 `anchorHintMm` 有读取方。
4. **渲染检查**（S3-1、S3-3、S3-4、S3-5、S3-7）：strict 语义、剖面线输入集、几何静默丢弃与规模上限。
5. **工具契约与图型**（S1-4、S5-1、S5-2、S5-4、S5-6、S5-7、S5-9、S5-13、S5-14）：类型别名归一、显式图型与结构输入、panels 入 PDIR。
6. **说明书与标号**（S6-1–S6-4、S5-1）：附图说明读取优先级、标号词法与 NFKC。
7. **契约文档与类型**（W2-S4-003/004/005/009/010、S4-08）：错误码、空密钥、README 证据链、媒体类型与 scope 单源。
8. **产品裁决**（S5-03、S5-06）：布局规模阈值、空证据是否阻断交付；需要仓库负责人决定后再动代码。

## 复核局限

- 结论来自静态阅读与定向 grep，没有逐条运行复现；S4-08 与 W2-S4-009 的「双写/两份定义」按代码结构判定，置信度低于其余条目。
- S1-6 的受影响投影目前无生产调用方，影响限于往返测试与未来复用。
- 复核基线不含未合并的 #1135。
