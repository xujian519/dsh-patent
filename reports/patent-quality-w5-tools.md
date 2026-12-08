# W5 审阅记录：`patent-tools` 后半

基线 `c55fe9e214`。范围与派单口径见 `reports/patent-quality-w5-scope.md`。
源码轮 135 文件 / 43,492 行（7 槽），测试轮 102 文件 / 41,032 行（7 槽）。

## 1. 总览

| 槽 | 范围 | 文件 | 行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| S1 | `pdir` + figure 外围 | 25 | 7,442 | 1 | 2 | 10 | 10 | 23 |
| S2 | `solver` + `annotation` | 26 | 5,112 | 1 | 6 | 11 | 11 | 29 |
| S3 | 图种 + 提交页 + `render-check-*` | 12 | 7,194 | 0 | 1 | 8 | 9 | 18 |
| S4 | 工作流与图交付工具 | 17 | 6,578 | 1 | 3 | 11 | 8 | 23 |
| S5 | figure 生成与结构图工具 | 13 | 6,346 | 1 | 2 | 14 | 13 | 30 |
| S6 | 说明书与权利要求工具 | 18 | 4,357 | 0 | 7 | 11 | 11 | 29 |
| S7 | 法律、数据与知识工具 | 24 | 6,463 | 0 | 3 | 10 | 11 | 24 |
| **源码轮合计** | | **135** | **43,492** | **4** | **24** | **75** | **73** | **176** |

> 行数按逐文件 `wc -l` 实测：S6 为 4,357（派单表 4,583 是求和错误），S7 为 6,463（含 `claim-chart-build`，不含 `spec-prohibitions`）。合计 43,492 与全量实测一致。

## 2. 四条 P0 与修复

### P0-1 `PdirIssue.severity: 'blocking'` 无人执行（S1-01）

- 症状：`buildPdirFigureArtifact` 只挡 `missing`，把 blocking 事项在工具输出里降级为「提示」。说明书里「标号 1 同时指称壳体和底座」这类矛盾仍会出图并交付。
- 修复：`figure/pdir/artifact-build.ts` 在缺失检查后拒绝 blocking issues；`tool/build-pdir-figure-artifact.ts` 的 `ready` 同时要求无 blocking 事项。
- 验证：新增「证据齐全但标号冲突 → prepare.ready=false，build 抛阻断级」用例；`patent-tools` 185 文件 / 3,730 用例通过。

### P0-2 外观设计走 PDIR 只产出空框（S2-01）

- 症状：`VectorLayout` 的 `raw` 图元在 `providers/common.ts:270-278` 只映射为外框；`renderPdirGeometry` 只序列化几何，不读 `sourceContent`。`appearance.view` 经 `build_pdir_figure_artifact` 得到「结构合法、内容为空」的交付图。
- 修复：`preparePdirFigure` 对 `appearance.view` 直接抛 `invalid_tool_input`，提示改用 `generate_patent_figure` 矢量通路。
- 验证：新增「appearance prepare 被拒绝」用例。
- 后续（P1）：若要恢复 PDIR 外观通路，需要给 `Shape` 增加不透明嵌入变体并让渲染器消费 `sourceContent`；登记为功能缺口。

### P0-3 工作流的案号仍有两条未接线（S4-01）

- 症状：W4 的 `confinedCaseRoot` 只接到 manifest 运行；`patent_workflow`（recap）没有 `workRoot` 字段，graph 模式有 deps 但调用未传。模型给含分隔符的 `caseId` 可在 `workbenchCaseRoot` 之外创建 `workflow-runs/`。
- 修复：`PatentWorkflowToolDeps` 增加 `workRoot`；recap 与 graph 两处 `resolveRunPersistTarget` 都传 `deps.workRoot`；`wiring.ts` 注入 `config.workbenchCaseRoot`。
- 验证：recap 与 graph 各新增一条工作根拒绝用例。

### P0-4 panels 恒跳过渲染复核（S5-01）

- 症状：`figure-panels.ts:265` 固定 `check:false`，单图路径为 `check: format === 'svg'`。部署开启 `failOnRenderFindings` 时单图失败、面板放行，`checkedSvgs` 恒空。
- 修复：改为 `check: format === 'svg'`。
- 验证：panels 用例断言两张面板都留下 `checkedSvgs`；dot-panels baseline 重新录制（新增 13 行）。
- 验证范围：`patent-tools` 185 文件 / 3,730 用例通过；`pnpm run typecheck` 5 gates 通过。

## 3. P1 清单（24 条，待 W7 重排）

| ID | 位置 | 症状 | 建议 | 工作量 |
|---|---|---|---|---|
| S1-02 | `pdir/electrical-mechanical.ts:391,507,294` ↔ `payload-electrical-mechanical.ts:306,420,290` | 编译期 reader 宽、payload schema 严；`spacingMm`/`teeth`/`tickCount` 被编译接受后投影拒绝，负间距还会进求解器 | 统一判定函数，范围前移 | S |
| S1-03 | `pdir/appearance-escape.ts:155,266-273,343` | `first_angle:false`（第三角）只记 advisory，PDIR 硬写 `first-angle`，交付镜向错误的视图 | 不可表达即拒绝（`invalid-input`） | S |
| S2-02 | `solver/providers/common.ts:377-383` | `terminalFindings`（端子压轮廓、箭头反向）在 PDIR 映射时整体丢弃，同一输入旧通路有警告、PDIR 无 | `FigureLayout` 增加 findings 并接入 pdir-checks | M |
| S2-03 | `figure/annotation-check.ts:273-296,305-313` | 隐式最近锚点被遮挡不产生 blocking，`status` 仍 `passed` | 与声明锚点同档，或 `not_assessed` | S |
| S2-04 | `annotation/bridge.ts:275-287` ↔ `solver/annotation.ts:120-133` | `positionHintMm` 按文字位置写入、求解器按引线起点使用；带引线的标注整组偏移 | 明确指代并共用 helper | M |
| S2-05 | `annotation/bridge.ts:409-427` | `set-view-name` 固定 id，一次补丁改两个视图会追加同 id 标注 | id 带 viewId + 唯一性断言 | S |
| S2-06 | `solver/providers/graphviz.ts:77-97` | 贝塞尔剩余 1 个控制点时输出 4 参数 `C`（SVG 需 6），该边从所有量测中消失 | 按剩余点数降级为 L/Q/C | S |
| S2-07 | `solver/providers/{circuit,plot,sequence,appearance,graphviz}.ts` | 非剖视图型 `annotationIds: []`，`view_name` 标注被 `buildAnnotationCheck` 判 blocking，带图名的流程图/状态图必然验收失败 | 为 view-name 发文字图元 | L |
| S3-01 | `section-diagram.ts:532-533` | 剖面线循环次数由 `spacingMm` 决定且无下界/总量上限/取消检查，`1e-6` 可产生 1e8 次迭代 | 下限 + 总量上限 | S |
| S4-02 | `patent-workflow-run.ts:1405-1424` | 恢复检查点不校验 `graphId`，跨图恢复可注入外来状态并得到 `completed` | 在引擎/工具比较 `graphId` | S |
| S4-03 | `patent-workflow-run.ts:929-948` | 取消导致运行记录与恢复点丢失，裸 `WorkflowError` 逃出；graph 取消不回传 checkpointId | 取消转成带阶段的结果 | M |
| S4-04 | `patent-workflow.ts:231-244` | recap 用空 handler 注册表，审批门退化为普通阶段；模型自报文本即可 `completed`，与 `patent-workflow-run` 的「换运行方式绕门」防护相反 | 默认拒绝带门 manifest 或显式 `recapAcknowledgedGates` | S（近 P0，待裁决） |
| S5-02 | `figure-panels.ts:303,310` | 面板合并标号表不去重，共享组件在「图中」重复列举 | 复用 `structure-render.ts:327` 去重 | S |
| S5-03 | `generate-structure-figure.ts:315-344` | 结构线稿复用键漏 `rotate_deg`、`figure_count`，命中返回旧布局，FIG.1 缺图号 | 键内补字段并评估版本升级 | S |
| S7-01 | `matter-log-append.ts:241-254,397,301-308` | 空白/`—` 产物路径通过校验，写出的条目解析器看不见；取代链与计数静默断链 | 规范化后非空校验 | S |
| S7-02 | `patent-search.ts:401-410`、`patent-metadata.ts:458-464`、`patent-legal-status.ts:287-331` | 取消未映射 `tool_aborted`；legal-status 把已取消批次写成逐篇 `UNKNOWN` | 三处统一判 abort | S |
| S7-03 | `response-diff.ts:47,124-127`、`amendment-reserve.ts:233-275` | A33 的两条报告者都不进判定通道；答复正文缺「修改后权利要求」段时 A33 记「不适用→通过」 | 接线或明示不进入判定 | M |
| S6-01 | `spec-chemical.ts:54,117-126` | 「制备/制造/合成 + 治疗…方法」被误判为疾病治疗方法 error；同文件药物主题已有豁免 | 方法规则补制备类豁免 | S |
| S6-02 | `spec-figure-marks.ts:58,96-134,372-403` | `图1、图2分别为…` 图1 名称为空；`图1和图2…` 只识别 1 项并连锁报错 | 并列图号共享描述，`和/与/及` 纳入分隔 | S |
| S6-03 | `spec-numeric.ts:76-94` + `validate-specification.ts:258-280` | 端点检查对全文生效，背景技术引用的现有技术范围也要求端点，且固定标「具体实施方式」 | 限定章节并修正定位 | M |
| S6-04 | `spec-claim-coverage.ts:15-16,50-96` + `validate-specification.ts:350-361` | 特征只抽「所述X」；本包 draft_claims 的独权特征无「所述」，total 通常为 1，A26.4 覆盖**永不触发**（门禁失效，修复 M 超时间盒） | 从权要正文解析特征或由 draft 产出 coverage_entries | M |
| S6-05 | `spec-blocks.ts:68,121-124` + `draft-specification.ts:150-195` | draft 原样搬运 Markdown 标题，validate 的 heading_set 判其为规定外标题，draft→validate 往返失败 | 渲染时剥离标题标记 | S |
| S6-06 | `spec-figure-marks.ts:166-173,211-222` | 悬空标号只看识图结果，不读权威标号表；漏识即 error | 以标号表为准或求并集 | M |
| S6-07 | `draft-specification.ts:219-227` + `spec-abstract.ts:36-44` | 交底书裸标号进入摘要，触发 abstract_mark_parentheses error，摘要自身打失败说明书门禁 | 组摘要时转换或删除裸标号 | S |

## 4. 各槽 P2 / P3

### 4.1 S1 `pdir` 与 figure 外围（23 条）

P2：`artifact-build` 的 `ready` 不预言可交付（structure 无求解器仍 ready）；证据供给不更新 `document.sources`；`mechanical.structure` 视图 id 不去重；制品层裸 map 查找不接受类型别名；库边界 `sourceRef`/`filename` 未限根；hierarchy 环上节点被静默丢弃；`delivery-review` 的 `advisory` 无执行者；验收记录不含交付/合规结论；视图/标注证据用案件级回退冒充命中；`chain.checkedSvgSha256` 填了从未发生的复核哈希（W4 `check-failed` 不同条）。
P3：`projectCircuit`/`projectSection` 用长度代替集合相等；`appendFigureAcceptanceVersion` 不校验父摘要；`template.generic.sourceContent` 幽灵字段；legacy 投影族约 900 行无生产消费者；`caseSourceDigest` 内联重复 `addSourceRef`；`readFigureInputJson` 无字节上限；模块注释「失败不产生部分制品」与实现不符；`assemblePdir` 拒绝零图案件；证据整体替换丢 CAD 证据；`mechanical.structure` 忽略 `numerals`；`figure/index.ts` 漏导出交付/合规门。

### 4.2 S2 `solver` 与 `annotation`（29 条）

P2：直绘锚点恒 `visible`；section `annotationIds` 用 kind 反推顺序；leader 左右候选文本框比文字高 0.315×字号；leader 与 `glyph-box` 两套文字比例；移动标注不重跑放置、不校验画布；Graphviz 失败统一 `layout-invalid`；`annotation/artifact` JSDoc 承诺未实现；无显式身份时 6mm 最近标号可能误选；`spec-link` 同标号后者覆盖；`spec-link` 只比首次出现且严格相等；`validate` 不校验覆盖与画布包含。
P3：leader NaN 输入未拦截（导出面）；候选数组无上限；`terminal` 重复校验 style；`thicknessMm=0` 选中 thinWall；边界扫描重复；`shapeStart`/`leaderStart` 重复；annotation group 不允许 path；`panPx` 语义未文档化；`requireFigure` 五处实现；Graphviz 重复审批；`图1A` 命中 `图1`。

### 4.3 S3 图种、提交页与 `render-check`（18 条）

P2：strict 门禁对 `not_assessed` 放行且状态不入账；剖面线分组按参数值派生，相邻同参数可跳过碰撞判据；`hatchSegments` 与 `hatchCollisions` 输入集不同、中心线未排除；`geometryOf` 静默丢弃不可解析元素；`outlineOverlaps`/`hatchCollisions` 无 O(n²) 上限；plot 不校验数据落在显式轴范围；单幅落版缩得过小无警告；`paperGapMinMm` 与 gate 的 `pageScale` 分支无生产调用方。
P3：circuit `!(x>0)` 放行 `Infinity`；circuit 空 id/纯空白标号；时序/电路标签间距与净距阈值仅差 0.08–0.14mm；三处 JSDoc 错位与引线量测条件未写明；`buildSubmissionPage` 不检查输入已带图号；13 项净距表两份；plot 纵轴标目未量测刻度宽；关联表长度不校验；gate `maxBytes` 设为文件自身大小。

### 4.4 S4 工作流与图交付工具（23 条）

P2：`approveStageGates` 的防护在 graph 路径不成立；`patent-flexible-plan` 计划存储不传 `workRoot`；flexible-plan 宣传 `approval-gate` 但没有放行入口；`verify-patent-figure` 自写路径限制比共享实现宽；交付审批问题只有 12 位摘要；后台运行唯一性只查 owner；`caseRoot` 包含性检查恒真；matter-log 启发式不处理否定词；`add-patent-figure-references` 可写到工作区外；family 追加项计入请求数；子串匹配非最长优先导致错号。
P3：计划编译异常被吞；graph 静默忽略 `approveStageIds`；recap 未知 stageId 静默丢弃；`in_progress` 被压成 `pending`；三处裸 `writeFile`；审批先于案号校验；`ok` 恒真；`figure_analysis` 手写校验与 atom schema 漂移。

### 4.5 S5 figure 生成与结构图工具（30 条）

P2：`numerals` 未命中组件变保留号；显式 `figure_type` 时多余结构输入不拒不用；`figure_family` 读索引字段可抛裸 `TypeError`；panels 参数校验先于标号分配且错误类型不同；`build-pdir` 案号绝对路径放行；`figureInputSha256` 无读取方；panels 无法进 PDIR 通路；四视图只返回最后一个 `layout`；批量结构图放行 centerlines；`analyze` 空 JSON 零警告 + 合成附图说明；`image_path` 无工作区约束/大小上限；件号无词法/唯一性校验；`centerlines` 文档与帧事实相反；`figure-schemas` 窄化（W4 续）。
P3：JSDoc 错位；两处 `v8 ignore` 可达性断言错误；拼版不清理旧页；manifest `view.path` 未限根；panels 顶层 `figure_type` 静默忽略；跨面板同 id 标号覆盖；符号开头标号绕过词法；`figure_number` 无上界；`kind` 恒 `structure`；输出目录回退 `'.'`；`figureInputPath` 契约与实现不符；矢量图与 panels 无规模上限。

### 4.6 S6 说明书与权利要求工具（29 条）

P1 见第 3 节。P2：实施例计数不认「实施方式」；`knownFigureNumbers` 有任一分析结果就忽略附图说明；`mentionedAsToken` 边界把「第1步」「10℃」认成标号引用；`numeral_table`/`claim_units`/`coverage_entries` 三个 state 键无生产者，A31.1 与权项-实施例矩阵永不运行；化学百分比不识别 en/em dash；附图说明标号未做 NFKC 归一；实施例编号把交叉引用当重复；`invention_name: '一种装置'` 变成「一种一种装置」；覆盖矩阵用 `claim_units.length` 当权项总数；占位符只有 4 词 deny-list；未传 enablement/claim-breadth 报告时不列 not_assessed。
P3：`figure_analysis` 两种类型投影并存；`usable:true, components:[]` 静默通过；给了摘要附图号但无分析结果时不进 not_assessed；`checkSmilesValidity` 空实现与不可达 deps；中文缩写名词表过窄；组合物入口 text 侧漏「重量份」；纯度百分比被当组分份额；空附图描述生成「图N为」；空锚点源写 `anchor_reason:'exact'`；背景技术图号被判有附图；`图中：1 壳体` 形式不入 listedMarks。

### 4.7 S7 法律、数据与知识工具（24 条）

P2：`evaluate_evidence.language` 死参；四个检索工具 `total` 语义不一致；`court`+`case` 组合静默零命中；`level` 对 guideline 也透传；检索异常一律 `setup_required`；家族去重发生在截断之后；`patents: []` 伪造通道失败；legal-status 不规范化号码；CNIPR 重查整条替换丢元数据；`domain_check.passed` 忽略 manual。
P3：空 `snippet` 可评；空 `claims` 仍打分；非侵权模式丢弃 `risk`；`targets[].id` 不去重且 `JSON.parse` 裸错；码点与 UTF-16 计数不一致；note 保存 check-then-act；`VALIDATION_ERROR` 算「已答」；`✅` 与失效状态冲突；CNIPR 忽略 `includeAbstract`；`law-search` 两个死标签；`reserves`/`ipc`/`keywords` 无消费者。

## 5. 横向模式

1. **「成功返回」=「已检查」**：`PdirIssue.blocking`（已修）、`domain_check.passed`、`legal_status` 的 `UNKNOWN`、`matter_log_append` 的成功计数、`checkedSvgs` 为空仍算复核——同一族。
2. **两态门禁字段**：`rule_check.blocked`、`review.passed`、`domain_check.passed`、`legal_gaps_passed` 都把三态压成两态，字段名暗示「通过」。
3. **有正确实现但没接线**：`workRoot`（已修两条）、`resolveCaseDir`（verify 自写）、`terminalFindings`、`annotationIds`、`paperGapMinMm`、`advisory`、`severity`（已修）、`positionHintMm`。
4. **取消不是一等公民**：search/metadata/legal-status 不映射 `tool_aborted`；workflow 取消丢记录；panels/graph 不回传恢复点。
5. **宽松 reader → 严格末端拒绝**：pdir reader vs payload schema、别名 vs `layoutProviderFor`、`figure-input` vs `figure-tool-schemas`。
6. **重复实现**：`leader` vs `glyph-box` 文字框、`shapeStart` vs `leaderStart`、`requireFigure` ×5、净距表两份、`addSourceRef` 内联、`figure_analysis` 校验两份。
7. **死代码/死参数**：legacy 投影族、`language`、`reserves`、`ipc|keywords`、两个效力标签、`sourceContent` 幽灵字段、`ok/error`。
8. **平行的第二套 spec 规则**：`patent-rule/src/checker/core-rules.ts:221-310` 的 `specRules()` 与 `validate_specification` 口径矛盾（必要章节、广告词表、摘要标题），`patent-core/src/checker/constants.ts:115` 还引用了已不存在的 `REQUIRED_SECTIONS`；该域当前无生产图节点请求，属潜在漂移。
9. **诊断报告被当成交付物**：`patent-rule/src/index.ts:403-409` 的输出门禁会评估 `validate_specification` 的报告文本，一份已报告违规的结果会被再次命中，可能阻断或触发审批。
10. **规模上限只做一半**：`STRUCTURAL_MAX_ITEMS` 只覆盖 DOT；`LEADER_CROSSING_LIMIT` 只覆盖引线交叉；剖面线/轮廓/点数无上限。

## 6. 负向发现

- `pdir` 跨图合并、引用完整性、schema 白名单校验扎实；`compile` 强制至少一张附图。
- `solver/solve` 先校验后构造，失败不留部分几何；`assertSemanticApproved` 不可绕过。
- `annotation/coordinates` 正逆变换严格互逆；`renderPdirGeometry` 的 XML 转义与体例绑定正确。
- `render-check-gate` 不读 `consistent`，W4 的 `check-failed` 未被绕过；`aggregateFigureStatus` 对空输入返回 `not_assessed`。
- 提交页与拼版页图号同源、页码为空，无双页码；`appearance-view-sheet` 不是提交页的重复实现。
- `patent-workflow-run` 的阶段失败不会被当作成功；续跑不绕过 manifest 审批门；`approveStageGates` 下 manifest 门拒绝自报放行。
- 图交付审批 envelope 的三摘要校验 fail-closed；`add-patent-figure-references` 的 label/componentId 合并按 label 回退对齐。
- 检索工具无 SQL 注入（`court`/`level` 均参数绑定）；`claim_chart_build.source_path` 有 realpath + 允许根 + 大小上限。
- `matter_log_append` 的读改写有跨进程文件锁；知识 note 写入原子。
- `patent_wiki_search` 的 `setup_required` 接线仍在位；`patent_eval` 空内容不给通过。
- 本槽未发现 `.only`、跳过符、禁用类型检查或未处理 Promise。

## 7. 待裁决 / 未确认

1. **S4-04**：recap 模式的审批门语义（默认拒绝带门 manifest / 显式承认 / 仅加标记）需产品裁决；当前记 P1，近 P0。
2. **S3-02**：strict 门禁是否应在 `not_assessed` 时失败（`failOnNotAssessed`），需门禁口径裁决。
3. **S1-03**：第三角投影是拒绝还是实现回放，需产品裁决。
4. **S2-01**：外观设计 PDIR 通路是补齐嵌入图元还是永久只走矢量通路，需功能排期。
5. **S5-15**：`analyze_patent_figure` 读工作区外图片是否为有意的参考图能力。
6. **S7-03**：A33 判定是否接受 `response_diff` 作为输入，跨包接线。
7. **S2-06**：Graphviz 是否实际产出 ≡2 (mod 3) 的贝塞尔点数，需一条真实样本确认。
8. **S3-06**：O(n²) 判据的上层是否有超时兜底，未核验。
9. **S4-10**：`JobRegistry.list()` 在无 owner 时的可见范围未读实现。
10. **S5-11**：是否有其他工具预生成 panels 输入 JSON 绕过 `build_pdir`。

## 8. 测试轮（102 文件，基线 41,032 行）

### 8.1 总览

| 槽 | 范围 | 文件 | 评审时行数 | P0 | P1 | P2 | P3 | 合计 |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| U1 | `figure-pdir-*` | 12 | 5,257 | 0 | 2 | 4 | 3 | 9 |
| U2 | `figure-solver-*`、`figure-terminal`、`figure-annotation-*` | 8 | 4,552 | 0 | 4 | 7 | 8 | 19 |
| U3 | 图种、提交页、`render-check-gate`、figure 外围 | 20 | 6,396 | 0 | 3 | 7 | 6 | 16 |
| U4 | figure 工具（generate / verify / review / vector / structure） | 8 | 7,683 | 0 | 4 | 5 | 11 | 20 |
| U5 | 工作流与装配 | 10 | 5,680 | 0 | 2 | 11 | 8 | 21 |
| U6 | 说明书、起草与数据 | 12 | 5,559 | 0 | 2 | 9 | 8 | 19 |
| U7 | 法律、知识、基础设施 | 32 | 5,989 | 0 | 2 | 5 | 18 | 25 |
| **合计** | | **102** | **41,116** | **0** | **19** | **48** | **62** | **129** |

> 行数偏差来自 W5 修复新增的测试：U1 `artifact-tool` +65、U4 `figure-generate-tool` +4、U5 `patent-workflow-run` +15；其余与基线 41,032 一致。评审后收尾又补 3 条防线（panels strict、graph 工作根正向、manifest 工作根正向，共 +70 行），当前约 41,186 行。

### 8.2 测试轮 P1（19 条）

| ID | 位置 | 症状 | 关系 |
|---|---|---|---|
| U1-01 | `figure-pdir-electrical-mechanical.spec.ts:532,828` | 负向表第三列期望文本被当 `expect` 提示传入，29 行只断言错误类 | 新发现 |
| U1-02 | `figure-pdir-evidence-supply.spec.ts:151-152` | 证据回退被断言成 `missing=[]`，把 S1-12 钉成「齐全」 | S1-12 固化 |
| U2-01 | `figure-solver-providers.spec.ts:382-396` | 剖视端子失败在 solver/PDIR 层零断言，`terminalFindings` 丢弃不可见 | S2-02 缺口 |
| U2-02 | `figure-annotation-bridge.spec.ts:453-476` | `view_name` 标注无图元被断言成功，从不调用 `buildAnnotationCheck` | S2-07 缺口 |
| U2-03 | `figure-solver-graphviz.spec.ts:565-584` | 5 点贝塞尔只断言 `.not.toThrow()`，实际产出 4 参数非法 `C` | S2-06 固化 |
| U2-04 | `figure-annotation-bridge.spec.ts:89-140,246-290` | move 夹具是手搓 component-target，当前编译器不产出；核心移动路径在真实 artifact 上不可达 | 新发现 |
| U3-01 | `render-check-gate.spec.ts:74-85,148-166` | `not_assessed` 仍返回 `checkedSvgSha256`、strict 不阻断被钉成期望 | S3-02 固化 |
| U3-02 | `figure-submission.spec.ts:284-296` | 重复落版只断言 metadata 一枚，双可见「图1」被当通过 | S3-14 缺口 |
| U3-03 | `figure-submission-sheet.spec.ts:293-345` | `paperGapMinMm` 无生产调用方，却被 4 条用例与 README 测成已生效 | S3-09 固化 |
| U4-01 | `figure-generate-tool.spec.ts:1194-1298` | panels 无 strict 阻断用例；只证明「记录了复核」 | W5 P0-4 缺口（已补） |
| U4-02 | `figure-generate-tool.spec.ts:1203-1238` | 跨面板共享组件 id 零覆盖，合并标号不去重不可见 | S5-02 缺口 |
| U4-03 | `structure-figure-tool.spec.ts:1823-2074` | 复用失效集绕开 `rotate_deg`/`figure_count` | S5-03 缺口 |
| U4-04 | `figure-generate-tool.spec.ts:1718,1751,1909` | 全链成功/回退的 `checkedSvgs` 语义无断言 | S5 修复缺口 |
| U5-01 | `patent-workflow-run.spec.ts`（无对应用例） | 跨图恢复零用例，`graphId` 不校验无防线 | S4-02 缺口 |
| U5-02 | `patent-workflow-run.spec.ts:555-569` | 取消用例把「killed ⇒ 无 result」写成契约，不查运行记录 | S4-03 固化 |
| U6-01 | `validate-specification.spec.ts:186-192,635-649` | `draftClaims()` 产物从未进入 `validateSpecification`，A26.4 失效不可见 | S6-04 缺口 |
| U6-02 | `spec-abstract.spec.ts` + `drafting-engine.spec.ts` | `composeAbstract` 与 `checkAbstract` 从不组合，摘要往返无证据 | S6-07 缺口 |
| U7-01 | `loader-composition.spec.ts:250-269` | 用 `patents: []` 参数校验冒充「PDF 通道已接线」，死断言 | S7-P2 证据 |
| U7-02 | `matter-log-append.spec.ts:134-154` | 空白产物路径无反例，S7-01 断链零回归保护 | S7-01 缺口 |

### 8.3 P2 / P3 索引

**U1（4 P2 / 3 P3）**：P2 = `electrical-mechanical` 三处 reader/schema 边界零覆盖；`artifact-build` 3 个临时目录与 2 个固定 `/tmp` 路径未清理；`expectation` 排序/去重只断格式；`digest` 13 处摘要无冻结值。P3 = 用例名承诺 build 拒绝但只跑 prepare；`/…/` 断言截断点；geometry 15 条 owner 组合只断错误类。

**U2（7 P2 / 8 P3）**：P2 = positionHint 无端到端几何断言且旧 anchorId 时被忽略；positionHint 参照点两套语义；隐式锚点遮挡无用例；view-target + anchorId 语义分裂；provider 锚点坐标零断言；坐标只测往返不测绝对方向；`set-view-name` 同 id 冲突无用例。P3 = 泛化 `toThrow`、计数等价、别名同义反复；NaN 经 JSON 变 null；薄壁阈值边界；narrow 模式半边；leader 无混合成败；spec-link 边界；XML 转义；跨视图重复 anchor id。

**U3（7 P2 / 6 P3）**：P2 = 剖面线同参数分组被钉成材料分组；四态优先级无用例；plot 越界无用例；单页缩放过小无提示；spacing 下界不可写测试；四处基于「实例不保留 code」的整模块 mock；baseline `not_applicable` 静默 skip。P3 = `process.chdir`；Context 不 dispose；自指恒等式；容差通过侧弱断言；格式；跨层页码无组合。

**U4（5 P2 / 11 P3）**：P2 = 200 元素边界只测 199/201；`ENOENT` 裸码被钉成契约；v2 审批 fake 从未被调用；Windows `/` 断言；generate 错误码断言口径分裂。P3 = v2 夹具双份；`minFontMm > 1` 过松；全局 `JSON.parse` spy；复核无正向证据；15 处临时目录在 try 前；DXF 工具级零覆盖；`figureInput*` 字段零断言；`missing-mark` 无用例；callId 重复；格式；自指计数。

**U5（11 P2 / 8 P3）**：P2 = 审批门无 signal 用例；工作根无正向对照（已补）；硬编码 checkpoint id；`autoConfirm` 恒真；唯一「跑完」用例不断言 `completed` 且必降级；`searchCoverage` 只断 `ok`；畸形字典被当「拒绝」；固定 tmpdir 不清理；`rule_gate` 失败零覆盖；默认磁盘 store 不读回；提示词子串路由不记命中。P3 = `graphDegraded` 只断数量；裸 `rejects.toThrow`；`analyze` 名实不符；plan 渲染只断标题；assemble 绝对路径；teardown 无兜底；manifest/graph 覆盖缺口。

**U6（9 P2 / 8 P3）**：P2 = 治疗方法无误杀反例；并列图号无反例；背景数值范围无反例；「实施方式」无正例；`claim_units`/`coverage_entries` 无生产者却测成生效；`data-knowledge` 错误码只断 `isError`；`setup_required` 两例只断 `isError`；limit 钳制未观测；`revisionTarget:false` 分支恒不执行。P3 = 别名去重只断 `CASE_1`；period 用例名相反；`process.chdir`；note id 自证；证据引擎桩；RDKit no-op 固定；25/40/300 边界；`data-tools` 错误文案名实不符。

**U7（5 P2 / 18 P3）**：P2 = dispose 只覆盖 8/11 atom；`law-search` 把 `setup_required` 塌缩钉成契约；`level` 只断回显；`domain-check.passed` 忽略 manual 被固化；`court`+`case`、`total` 零断言。P3 = loader 父目录泄漏；filing-form 5/6 不 dispose；约 100 个 Context 不释放；注册失败残留；token 语义；注释计数冲突；`sandboxPolicy` 宽化；错误码只断文本；matter-log 锁与并发；TZ 改写；optional-chain 空断言；`patent_kg_query` 分支；`as unknown as`；时序预算；mega-test；retry 边界；比较器全序。

### 8.4 已知缺陷的防线矩阵

| 源码条目 | 测试侧状态 | 证据 |
|---|---|---|
| W5 P0-1 blocking 拒绝 | **有真负向**，回退撞红 | U1：`artifact-tool:157/165` |
| W5 P0-2 appearance 拒绝 | **有真负向** | U1：`artifact-tool:193` |
| W5 P0-3 工作根限制 | 拒绝侧有；**正向落点收尾已补** | U5-04；新增 `writes a legal case under the configured work root` |
| W5 P0-4 panels 复核 | `checkedSvgs` 有；**strict 阻断收尾已补** | U4-01；新增 `strict 对面板同样阻断` |
| S1-12 证据回退 | **被钉成「齐全」** | U1-02 |
| S2-02 terminal findings | 无防线 | U2-01 |
| S2-06 非法贝塞尔 | **被 `.not.toThrow()` 钉住** | U2-03 |
| S2-07 view_name 无图元 | **被断言成功** | U2-02 |
| S3-02 not_assessed 放行 | **被钉成期望** | U3-01 |
| S3-09 paperGap 死配置 | **被测试成已生效** | U3-03 |
| S4-02 跨图恢复 | 无防线 | U5-01 |
| S4-03 取消丢记录 | **被钉成「无 result」** | U5-02 |
| S5-02 面板标号去重 | 无防线 | U4-02 |
| S5-03 结构复用键 | 无防线 | U4-03 |
| S6-04 A26.4 永不触发 | 无防线 | U6-01 |
| S6-07 摘要裸标号 | 无防线 | U6-02 |
| S7-01 空白产物 | 无防线 | U7-02 |
| S7-02 取消语义 | 仅 3 个模型调用工具有用例 | U7 问题② |

### 8.5 测试轮横向模式

1. **「已知缺陷的字段恰好不在用例集里」**：面板同 id、`rotate_deg`/`figure_count`、`claim_units`、空白产物路径——失效矩阵按参数直觉铺，未对着源码缺陷清单点名。
2. **negation-only 断言**：`toEqual([])`/`not.toContain` 在「检查没执行」时同样通过；需成对补正向证据（`checkedSvgs`、发现数）。
3. **生成器与校验器从不组合**：`composeAbstract`↔`checkAbstract`、`draftClaims`↔`claim_coverage`、`draftSpecification`↔`validateSpecification` 三条缝正好对应 S6 的三条往返失败。
4. **标题强于断言**：`maps X to Y`、`clamps into [a,b]`、`200 元素通过` 等 10+ 处只断 `isError`/格式/199。
5. **错误码断言口径分裂**：structure 45 处 `code`，generate 15 处中文文本，law-search/matter-log 只断消息子串。
6. **纯函数契约被当成功能已生效**：`paperGapMinMm`、`judgePaperLabelGaps`、`stripCaptionMetadata` 的用例全绿，但生产调用点不存在。
7. **进程级状态未 owner**：Context 约 100 个不 dispose、`process.chdir`、`process.env.TZ`、固定 tmpdir——依赖 fork 隔离兜底。
8. **真实 seam 执行良好**：真实 Graphviz WASM、真实 `runWorkflow`/checkpoint store、真实 artifact/receipt、真实 `ToolRuntime`；替身基本落在注入端口。

### 8.6 测试轮负向发现

- 无 `.only`/`.skip`/`.todo`（仅平台门控与 baseline `not_applicable`）；无 `expect(true)`。
- 无网络、无 sleep、无 fake timer；重试通过注入空 backoff 数组实现确定性。
- 主要临时目录清理到位；U1/U4 有少量 setup 前创建或固定路径例外。
- `delivery-closure` 真跑 `PatentRule` 与拒绝型子进程；`filing-*` 真跑 render/build/内容寻址。
- 拒绝路径密度高：审批门 6 条 fail-closed、solver 26 个非法布局、structure 30+ 反例。

## 9. 验证记录

- `pnpm run typecheck`：5 gates 通过。
- `pnpm exec vitest run packages/patent/patent-tools`：185 文件 / 3,730 用例通过（6 跳过）。
- 新增用例：panels `checkedSvgs`、panels strict 阻断、pdir blocking 拒绝、appearance 拒绝、recap/graph 工作根拒绝、graph/manifest 工作根正向落点。
- 分片覆盖率：6 个改动源文件语句/分支/函数/行均 100%（747 语句、723 分支、200 函数、679 行）。
- `pnpm run duplication`：0 克隆。
- baseline：`dot-panels` 重新录制，`expected.json` 新增 `checkedSvgs` 13 行；两条 baseline 回放通过。
- 收尾复跑：`pnpm exec vitest run packages/patent` 与 `pnpm run duplication` 见提交说明。
