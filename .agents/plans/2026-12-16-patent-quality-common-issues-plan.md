# 专利撰写质量共性问题治理方案（v3）

- 日期：2026-12-16（Asia/Shanghai）
- 状态：修订完成，可批准实施；批准不等于已完成代码变更
- 代码核验基线：方案评审基线为原目标 worktree；Q0 复核基线为 PR #1209–#1211 合并后的 master（复核记录见 `reports/patent-quality-q0-baseline.md`）；首个实施 PR 前须在最新主分支重新核对本方案列出的代码事实、冲突和测试所有权
- 输入依据：`/Users/xujian/Documents/工作/01-专利/2026-12-16_专利质量审查_最近评审统计与共性问题.md`（方案记载 16 件、228 项；本次方案评审未独立复核外部统计与案卷）
- 范围：`packages/patent/patent-core`、`patent-tools`、`patent-rule`、`patent-filing`、`patent-document`、`patent-workflow`、`packages/bundle/web-app`（preset 与 skills）、相关快照与测试
- 边界：不改法条或审查指南口径；不放宽现有安全门禁；不为撰写阶段新建请求书或著录项生成器；本方案修订只改计划文件，批准后的实施才修改产品代码

## 一、执行摘要

本批问题对应三处结构缺口：

1. **口径与代码相反**：`spec-abstract.ts` 提示添加关键词行，`draft-specification.ts` 的 `composeAbstract()` 强制拼接关键词行；评审口径要求删除关键词行，并按名称、技术领域、技术问题、方案要点、主要用途组织摘要。
2. **实质闭合没有可校验产物**：权项特征、说明书段落、实施例、附图标记、技术问题、效果、参数与引证之间，主要依赖子串启发式或锚点型模型检查，缺少绑定当前交付稿的闭合记录。
3. **交付执行点不完整且受控路径会被绕开**：`build_patent_filing` 与 claims-spec 渲染的 workflow 要求不对称；成文预检只阻断五个形式族且不传图面分析和标号表；附图统一按 14.5 cm 嵌入；严格 PDIR 证据拒绝后存在改用 claims-spec 或自写脚本成文的先例。

v3 坚持以下顺序：**先补回归证据和只读度量，先恢复 basic 受控路径，再准备规则级阻断与独立审核 receipt，最后一次性开放 formal 档。** 不得在 formal 已开放后才补签认、质量 verdict 或产物内验收。

披露链继续维持 30 阶段、14 个模型阶段；新增交付前审核 manifest 单列，最多 8 阶段、4 个模型阶段，不向披露链增加阶段。

## 二、已核实的代码前提

| 事实 | 代码依据 |
|---|---|
| 摘要规则与生成器均保留关键词行，且测试锁定旧行为 | `patent-tools/src/tool/spec-abstract.ts`、`draft-specification.ts` 及摘要、说明书、atom、filing artifact 测试 |
| `build_patent_filing` 不要求 workflow，claims-spec 渲染要求完整披露 workflow；`validate_specification` 证据当前不要求 `passed=true` | `packages/bundle/web-app/presets/patent.patch.yml` |
| 成文预检只阻断 `structure/figures/abstract/prohibitions/title`，同步 `auditFilingDraft()` 未接收 `figure_analysis`、`numeral_table` | `patent-tools/src/tool/internal/filing-form-audit.ts` |
| 摘要附图与说明书附图共用 `figure_width_cm=14.5`，没有节级图宽或落版字高度量 | `patent-filing/assets/spec/申请文件.json`、`assets/engine/build.py` |
| 文字转路径后，当前字高和净距检查只读取 `scan.texts`；`textCount=0` 不自动产生 `not-measured` | `patent-tools/src/figure/render-check-findings.ts`、Inkscape wiring |
| error 档图证据要求正式 PDIR artifact、五项检查、人工审批、源图与交付媒体一致 | `patent-filing/src/filing/figure-evidence.ts`、`delivery-verification.ts` |
| `acceptanceRef` 是内容寻址字符串；验收文件和 figure delivery manifest 都是版本化结构，当前没有 `evidenceGrade` | `patent-core/src/figure/acceptance.ts`、`patent-filing/src/filing/delivery-manifest.ts` |
| `verify_deliverable` 读取已经存在的交付件，比较字节、mtime 和 HTML 合规；不能直接在本次成文前验证尚不存在的输出 | `patent-document/src/tool/verify-deliverable.ts` |
| `buildFiling` 已写盘后运行 `verifyFiling`，但 figure delivery 记录当前先于该验收写入 | `patent-filing/src/filing/engine.ts` |
| `patent_workflow_run.completed` 表示执行完成且无降级/中断，不表示质量门通过 | `patent-tools/src/tool/patent-workflow-run.ts` |
| `draft-quality-ledger` 固定读取 `legal_gaps_passed`；缺信号为未评估，存在未评估即不能 `passedAll` | `patent-core/src/quality/ledger.ts`、`draft-quality-ledger.ts` |
| 申请人、发明人、请求书等著录信息不进入当前成文 docx；claims-spec 默认带密级、免责声明和落款 | `filing/fromDraft.ts`、`patent-document/assets/templates/patent/claims-spec` |

外部案卷中的具体 EMU、SVG 元素数量和绕行经过，实施时通过 Q0 只读夹具复核；未复核前不得把方案记载当成独立测试结果。

## 三、实施决策

### D1 交付档与唯一 formal 入口

- `build_patent_filing` 增加 `deliveryProfile: 'review' | 'formal'`，默认 `review`。claims-spec 不增加 formal 档。
- review 允许迭代成文，文件名、元数据和交付报告必须标明“待确认稿，非提交件”；review 不强制运行模型审核，不得以审核未运行冒充质量通过。
- formal 只能由 `build_patent_filing` 产生，必须同时具有：当前 draft 的审核 receipt、质量通过结论、签认 receipt、产物内验收通过记录和正式交付记录。
- 签认 receipt 由审批服务验证，至少绑定 `caseId`、当前 `draftDigest`、`deliveryProfile=formal`、审批人与批准决定；模型传入的布尔值或文字声明不构成签认。
- formal 入口、签认、质量审核和产物内验收在 Q2 同一个 PR 开放。依赖尚未就绪时不得提前接受 `deliveryProfile=formal`。
- 申请人、发明人、申请日、请求书、事务所或代理机构等可缺省或使用 `待补录`/`____`；formal 不因此拒绝，只在报告标为待补录。明确填写的值才参与一致性校验。
- 答复审查意见、复审、无效等程序继续按各自工具要求明确日期；撰写阶段不得猜填申请日、公开日或优先权日。

### D2 摘要附图版心与可读性阈值

- 摘要附图节使用 4×6 cm 版心内等比适配，其余节保持模板声明的图宽；不得拉伸改变宽高比。
- 区分两个指标：`paperFontSizeMm` 由生成侧字号乘落版比例得到；`paperCharHeightMm` 只能来自文字或路径轮廓的实际测量。二者不得混称或互相替代。
- 首期阈值使用 `figureAbstractMinFontSizeMm`，默认 1.0 mm，仅作为部署内控值。1.0–1.5 mm 为 warning 区间；这些值不是法条结论。
- Q3a 只输出 shadow 度量，不拒绝成文；Q3b 在真实夹具和打印样张校准后才允许 formal enforce。部署阈值通过 Config 修改，不在插件中硬编码。
- raster、无生成侧元数据且无法从文字或路径测量时，必须输出 `not-measured`；formal 不得把量不到当作通过。

### D3 轻量审核与质量通过语义

- 新增 `patent_filing_review_v1`，直接接收当前草案及审核所需结构，不重跑完整披露链，不自动改写草案。
- 阶段固定为：`spec_check` → `figure_consistency` → `enablement_report` → `claim_breadth` → `draft_review` → `revision_ledger` → `legal_gaps` → `draft_quality`。
- `legal_gaps` 增加 filing 专用 profile，只汇总该审核实际覆盖的撰写质量义务；不得伪称已完成检索、新颖性或程序期限审核。缺少其必需输入时必须未评估，不能省略该阶段。
- 新 manifest 不做回退改写。draft-review 留下未清账项时 formal 拒绝；修改草案后必须以新 run、新 digest 重跑，不得用旧 run 的 resume 记录为新稿背书。
- 输出 `evaluated` 和内容寻址 `filing_review@<digest>` receipt，包含版本化 `draftDigest`、各门 verdict、`failed/unassessed` 计数、`degradedSteps`、revision ledger 状态和 `readiness`。
- formal 必须满足 `completed=true`、`degradedSteps=[]`、`failed=0`、`unassessed=0`、revision ledger 已清、`readiness=checks-clear`，并重新读取 receipt 验证当前 draft digest。`ok=true, completed=true` 单独不构成放行依据。
- review 成文不强制该 manifest；若调用方提供 review receipt，则必须校验 digest 并在报告展示其结果。

### D4 图证据分级与版本化记录

- 新增版本化 `FigureAcceptanceFile`/`FigureAcceptanceRecord` v2，在逐图记录中写入 `evidenceGrade: 'pdir' | 'basic'`；保留 v1 读取兼容。v1 只有在通过既有完整 PDIR 校验时才按 pdir 处理，缺失等级不得默认解释为 basic。
- `acceptanceRef` 仍是内容寻址字符串，不附加调用方自报等级。等级由被引用的验收记录给出，并参与 record digest 与 artifact 绑定。
- pdir 保持现有完整检查。basic 至少需要 `renderCheck` 通过、`deliveryReview` 通过、人工审批 approved 且 approval receipt 可验证；缺件、拒绝、未评估或摘要变化均失败。
- 两档都必须绑定 case、artifactRef、artifactDigest、源图摘要、检查一致性和审批 receipt。basic 不是关闭 fail-closed，也不是跳过最终 DOCX/媒体核验。
- Q6 先在持久化验收记录和 build 结构化输出的 `figureEvidenceSummaries` 中公开等级；Q2 的正式交付记录再完整保存 profile、等级和审核/签认引用。

### D5 claims-spec 定位

- `render_patent_document(template=claims-spec)` 固定为审阅稿/内部稿，页面显著标注“审阅稿·非提交件”。
- 不增加 claims-spec formal 分支，不通过移除免责声明把该模板升级为正式申请文件。
- skills、persona、conventions、checklist 和交付报告同步规定：正式申请文件只认 `build_patent_filing` 的 formal receipt；claims-spec HTML/PDF 和自写脚本输出不得列为 formal 申请文件。

### D6 产物内验收与原子提交

- `verify_deliverable` 保持交付后的独立复核工具，不作为 render/build 的前置证据，不引入 prepare/finalize 伪调用。
- render/build 在操作内部生成同目录临时文件，读取实际 HTML/PDF/DOCX 和媒体完成验证；review 全部通过后再原子替换目标文件。formal 成品使用包含 draft digest 的版本化文件名或内容寻址路径，不覆盖上一份 formal 成品。
- formal 的 delivery manifest 在所有成品验证成功后最后原子写入，作为唯一提交点；提交前失败或崩溃只能留下不可被认定为 formal 的临时/未引用文件，不得留下有效 formal receipt。清理临时文件不得影响旧成品和旧 receipt。
- `buildFiling` 调整当前“先写 figure delivery 记录、后 verifyFiling”的顺序；只有实际产物验收通过才能提交 delivery manifest 和内容寻址交付引用。
- 权威放行判定在成文操作内部执行。preset deliveryGate/tools.guard 只提供组合层证据约束，不能替代操作内部重算，也不能信任模型自报路径或结论。
- 新增 filing delivery manifest v3，保存 `deliveryProfile`、`draftDigest`、逐图 `evidenceGrade`、实际 DOCX/PDF/媒体摘要、filing review receipt、签认 receipt（formal）和验证结果摘要；保留 v1/v2 读取兼容，不把旧记录自动升级为 formal。

## 四、实施任务

### Q0 基线复核与回归夹具（所有后续 PR 的前置）

- 在最新主分支复核 §二事实、目标文件位置、配置字段和现有测试；过期事实随首个 PR 修正，不照搬旧行号。
- 将 03 姜、UM-005、泓江 01 的可授权草稿、SVG、draft JSON 和必要 matter-log 片段整理为只读最小夹具；敏感信息先脱敏，不复制无关案卷。
- 每个缺陷至少有一个命中用例和一个干净对照；已有 `patent-defect-corpus` 优先扩展，不另建平行评分体系。
- 建立最终 DOCX/PDF 独立断言辅助：重新打开实际文件，检查文本、媒体、摘要和记录，不以工具返回成功或模型自述代替文件验证。

### Q1a 摘要关键词行止血

- 删除 `abstract_keywords` 添加关键词提示，新增 `abstract_keyword_line`：行首 `关键词/关键字[:：]` 为 error。
- `composeAbstract()` 不再拼接关键词行；DESCRIPTION、输出 schema、模板和 skills 同步删除旧口径。
- 更新全部锁定旧行为的测试与必要快照；关键词行命中、普通摘要放行、300 字边界必须有双向用例。

### Q1b 五要素输入与摘要组成

- 在不新增模型阶段的前提下，为技术领域和主要用途增加显式可选输入，或从已有结构化草案的明确字段读取；不得从枚举标签或效果句猜造事实。
- 五要素检查首期 warning；缺少可靠来源时标 warning/not_assessed，不得为了满足模板编造内容。
- 300 字预算先压缩可选效果与修饰，不在句中硬截断；必要输入本身超限时返回可操作的 validation error，不以删除必要要素换取长度通过。
- 验收分别覆盖五要素齐全、缺少技术领域、缺少主要用途和超长输入；齐全时输出无关键词、无权利要求编号且不超过 300 字。

### Q3a 节级落版与 shadow 度量

- `build.py` 支持节级 figure box；摘要附图在 4×6 cm 内等比适配，其他节保持模板宽度。
- 读取源视口/位图尺寸和实际入文尺寸，输出 `placedScale`、placed width/height、来源摘要及度量来源。
- 优先从生成侧元数据计算 `paperFontSizeMm`；只有实际测量文字/路径轮廓时才输出 `paperCharHeightMm`。无法测量时输出 `not-measured`，本任务只记录，不新增 formal 阻断。
- `verify_patent_figure` 对 `textCount=0` 且没有可用元数据/路径度量的情况补充未量测发现；Q3a 的 shadow 未量测发现只能 advisory，不参与 pdir/basic 聚合阻断。review 的指标从 artifact/度量派生，不信任调用方填写值。
- 用真实 SVG 和合成边界样本输出 shadow 报告，为 Q3b 校准提供分布、误报和打印样张依据。

### Q3b 可读性阈值校准后启用

- 前置：Q3a 报告、真实夹具回归和打印样张评审均完成；未满足不得合并 enforce。
- formal 按部署配置执行 `figureAbstractMinFontSizeMm`；review 保留 warning/info。若未来启用 `paperCharHeightMm` 阈值，必须另有实际轮廓测量与独立校准。
- 覆盖低于 1.0、1.0–1.5、至少 1.5、raster、无元数据、转路径和混合来源用例；低于下限的 formal 拒绝必须写明实际值、阈值和度量来源。

### Q4 规则级阻断与成文预检数据

- 在 `buildFiling` 内先异步解析同案、同 artifact digest 的 `figure_analysis` 和 `numeral_table`，再调用保持纯函数/同步的 `auditFilingDraft()`；不得让 facade 或 preset 代替操作内部取得输入。
- 运行 `checkFigureMarkConsistency` 和 `checkNumeralTableCoverage`。数据缺失在 strict/formal 预检中为 `not_assessed` 阻断；review 可显示原因并继续生成非提交件。
- 为校验结果增加规则级 `blocking` 元数据和 `formalBlockingPassed` 摘要。先纳入确定项，如正文占位、明确图号/标号不一致、数值端点错误和实用新型必备项；不得直接用总体 `passed=true` 代替逐规则校准。
- `validate_specification` 的 evaluated 证据同步携带 draft digest 和 `formalBlockingPassed`；preset 可要求该证据，但 build 内仍重新计算权威结论。
- 本 PR 可先增加 strict 判定和 review 警告，不提前开放 formal。每个升级规则必须带已知坏例命中和合法稿放行证据。

### Q5 独立 filing 审核 manifest 与 receipt

- 实现 D3 的 8 阶段 manifest、filing 专用 legal-gaps profile、版本化 draft 投影和 `filing_review@<digest>` receipt；本 PR 不提前修改 build 的 formal 放行条件。
- draft digest 使用稳定 canonicalization，至少覆盖实际审核的 claims、specification、abstract、figureAnalysis、numeralTable 及必要图证据引用；投影带版本，算法或字段变化不得复用旧 digest。
- receipt 持久化后可供 build 通过内容寻址引用重读；不得仅信任 `patent_workflow_run` 返回文本中的 completed 或 summary。
- 新模型可见输入必须有 Session 事件并可由日志重建；涉及 `SessionEventMap` 或投影时，同步 TypeScript/Python SDK expected outputs 与 recorded-session 支持。
- 测试覆盖质量失败但 completed=true、缺 legal_gaps 导致 unassessed、降级阶段、revision 未清账、改稿后旧 receipt、跨案 receipt 和伪造 receipt。

### Q6 basic 图证据先行恢复受控路径

- 实现 D4 的验收记录 v2、逐图 evidenceGrade、v1 兼容读取和 pdir/basic 分流；不得把等级放在 acceptanceRef 字符串或由调用方自报。
- basic 重算 renderCheck、deliveryReview、人工审批 receipt、case/artifact/源图绑定和检查一致性；pdir 全量路径保持原行为。
- build 的结构化结果和持久化验收记录公开等级。此 PR 合并前，不得合入任何会进一步收紧现有 build 的 Q2/Q4 阻断行为。
- 最终 DOCX/媒体核验继续验证源图、准备位图、实际内嵌媒体和交付引用；替换 media、跨案 approval、缺 deliveryReview、pending/rejected approval 和 not_assessed 必须拒绝。
- 真实案卷同构 SVG 的 basic 路径可以成文并明确显示 basic；pdir 与既有 v1 记录均有不回归测试。

### Q2 一次性开放 formal：内容卫生、签认、质量接线与原子交付

- 前置：Q4、Q5、Q6 已合并。此 PR 完成前只提供 review；此 PR 合并时才接受 formal。
- 在 `build_patent_filing` 增加默认 review 的 deliveryProfile；formal 同时验证 Q4 strict 预检、Q5 filing review receipt、D1 签认 receipt 和当前 draft digest。claims-spec 按 D5 固定 review。
- 按 D6 改造 render/build 的临时文件、实际产物验证、原子替换和 delivery manifest v3；删除任何“verify_deliverable 必须先于本次成文运行”的设计。
- 内容卫生分为内部痕迹、正文占位、著录项允许占位和 provenance 提示四类。TS 与 Python 共用版本化策略：默认清单放在共享 JSON，部署覆盖经 Config 验证；build 将解析后的策略及 digest 传给 `verify.py`，不维护第二份手写词表。
- formal 禁止内部痕迹和未允许的正文占位；著录项允许占位按 D1 处理。`未试制/未仿真/估算/须另行核定` 等不是全局禁词，作为 provenance 信号交 Q7b 判断，不能全局 substring 拒绝。
- `verify.py` 的 forbid_text 消费同一策略；只有实际 DOCX/PDF 验收通过才写正式交付记录。review 输出必须醒目标识非提交件。
- `verify_deliverable` 保留交付后的独立字节、mtime、HTML 合规和证据文件核对；正式件身份由 build formal receipt 决定，不由模型是否调用过该工具决定。
- 验收覆盖：formal 缺签认/缺审核/审核失败/摘要不符均拒绝；review 可迭代且标识清楚；formal 无内部痕迹；著录项待补录放行；provenance 合法表述不被误杀；验证失败不产生新 formal 文件或 receipt，旧交付件保持完整。

## 五、P1/P2 后续工作

### Q7a FeatureClosure 台账（只读先行）

以 `review_patent_application` 可选结构化输入或独立只读工具实现 `{claimNo, featureId, quote, anchor, embodimentId, figureMarks, problemRef, effectRef}`；模型抽取后用 `locateQuote` 复核，确定性检查覆盖、悬空、术语和标号对应。验证误报后再决定是否进入正式 SpecDraft/workflow 状态或审批。

### Q7b 效果数据 provenance

扩展 `enablement-report` 的结构化记录：来源 measured/simulated/design/estimated、方法、条件、样本和原文锚点。只有关键效果缺乏必要方法与支撑时进入修订或阻断；不得把 estimated 等来源标签本身当成正文禁词。化学对比例复算纳入现有化学检查。

### Q7c 引证台账

在检索/报告阶段生成 `citation_receipt`，记录公开号、号型、公开日/授权公告日、原文逐字锚点、来源与检索日期；背景引证和 citation-check 消费 receipt，成文时只核对存在性、digest 和原文一致性，不临时联网。

### Q7d 术语表一致性

从权项、说明书和摘要抽取规范名、变体、标号与单位，检查同概念多名称、同名异物和单位写法；与标号表使用同一来源，不新增模型阶段。

### Q7e 独立复核与审查类别

扩展 `internal-contradiction`、`impossible-embodiment`、`parameter-inconsistency`、`figure-spec-contradiction` 及回退路由；记录 reviewer 模型、身份和 draft digest。同会话、同 provider 的复核必须标为受限独立性，不得表述为独立外部法律复核。

### Q8 参数复算与长期基准

Q8 只保留参数/几何/热工/流量约束复算子集，不再与签认回执捆绑。先做跨段冲突、单位换算、端点和总述—实施例一致性，领域公式逐类加入；撰写链创造性分析复用现有 inventiveness manifest，不塞入 30 阶段披露链。

## 六、PR 顺序、依赖与估算

| 顺序 | PR | 内容 | 依赖 | 估时 | 合并前关键验收 |
|---|---|---|---|---|---|
| 0 | Q0 | 基线复核、真实/干净夹具、最终文件断言辅助 | — | 1d | 夹具可重放；坏例/好例都有独立断言 |
| 1 | Q3a | 节级图框、shadow 度量、not-measured | Q0 | 2d | 真实 SVG 有度量报告；未量测只 advisory，不新增阻断 |
| 2 | Q6 | 验收记录 v2、basic/pdir、等级留痕 | Q0+Q3a | 3d | basic 可通行；替换媒体/伪造审批拒绝；pdir/v1 不回归 |
| 3 | Q1a | 禁关键词行 | Q0+Q6 | 0.5–1d | 旧关键词行为测试全部更新；普通摘要不误伤 |
| 4 | Q4 | 图面/标号预检、规则级 formalBlockingPassed | Q6 | 3d | strict 坏例拒绝、合法稿放行；不开放 formal |
| 5 | Q5 | 8 阶段审核 manifest、legal-gaps filing profile、质量 receipt | Q4 | 5d | completed 但质量失败不能通过；缺信号/旧 digest/跨案均拒绝 |
| 6 | Q2 | deliveryProfile、签认、质量接线、内容卫生、原子交付、manifest v3 | Q4+Q5+Q6 | 4–5d | formal 的预检、质量、签认、digest 和产物验收全部满足才放行；失败无 formal 提交；claims-spec 永远 review |
| 7 | Q1b | 五要素显式输入与组成长度策略 | Q1a | 1d | 缺来源不编造；齐全与超长边界通过 |
| 8 | Q3b | 校准后的 formal 字体阈值 | Q2+Q3a 校准报告 | 1–1.5d | 三档、raster、无元数据、转路径用例通过 |

P0/P0.5 合计约 **20–24 人日**，不含外部案卷授权、打印样张评审和真实模型审核成本。Q7 合计另估 17–20 人日；Q8 按领域公式范围另估。若 Q2/Q5/Q6 的持久化兼容或 Session 支持超出估算，先拆分提交但保持上述激活顺序，不得通过降低验收条件追赶估时。

## 七、测试、文档与发布门槛

- 每个 PR 自带规则单测、真实组合测试和必要快照，不把回归语料推迟到 P2。测试范围按实际触及面收窄，不默认运行全仓套件。
- 产品可见插件必须经过真实 Loader/app/process 组合测试；手搭 `ctx.plugin()` 不能证明装配、inject 或公开 Loader 出口有效。
- Q2/Q5/Q6 必须重新打开最终 DOCX/PDF，独立断言正文、内嵌媒体、摘要、deliveryProfile、evidenceGrade 和 receipt；workspace 变异使用独立 `workspace.expected` 或等效文件断言，模型自述不算文件证据。
- 工具 schema、提示词、阶段数、输出和 Session 内容变化更新 keyless recorded-session 快照；新增模型可见输入必须能从 Session 日志重建。新增 Session 事件时同步双 SDK expected outputs。
- 改 preset 跑 `pnpm run verify-cordis-config`；改文档/技能跑 `pnpm run test:docs`；按触及面运行 `pnpm run typecheck`、`pnpm run lint`、相关 Vitest、`patent-defect-eval:check` 和必要快照。完成实现声明前按仓库要求运行最新 `build:artifacts` 后的 `build:check` 或 `build`。
- 所有公开工具行为、配置、JSDoc、README、skills/persona 同步更新；外部可感知的不兼容变更按仓库规则增加升级指南。新增版本化持久化结构必须保留旧版本读取，不覆盖或重解释既有记录。
- 每个新增 formal 阻断规则都附 shadow/误报证据；缺陷评测通过只表示与当前规则和预期一致，不代表规则正确、法律充分或生产准确率。

## 八、发布不变量与风险处置

1. **basic 先行**：Q6 未合并前，不得发布新的 build 收紧行为。
2. **formal 不提前开放**：Q4/Q5/Q6、签认、产物内验收和原子提交未同时就绪时，build 只接受 review。
3. **完成不等于通过**：任何代码或 preset 只检查 `ok/completed` 而忽略质量 verdict，均视为实现缺陷。
4. **量不到不等于通过**：Q3a 可以 shadow 记录；formal enforce 后，必需指标为 not-measured 时拒绝并写明补证路径。
5. **正式件只认工具 receipt**：无法禁止 shell 写文件，但交付报告和交付核对不得把无 build formal receipt 的 HTML/PDF/DOCX 认定为正式申请文件。
6. **不制造新绕行**：若真实 basic 案卷仍被受控路径拒绝，优先修复证据绑定或明确补件要求，不得建议 claims-spec 或自写脚本替代 formal。
7. **外部数据未独立复核**：16 件统计只用于选择回归样本，不作为自动验收分数；上线判定以可重放夹具、真实成品和审批记录为准。

## 九、v3 相对 v2 的关键修订

- 消除 `verify_deliverable` 前置验收循环，改为操作内部实际产物验证与原子提交。
- formal 不再由 claims-spec 提供；formal 的签认、质量审核和交付记录在 Q2 同步开放。
- 将 Q4/Q5 放到 Q2 前，避免 formal 已开放而质量审核尚未接入的空窗。
- 为 filing manifest 补上 legal-gaps filing profile，并以质量 verdict 替代 completed-only 放行。
- 明确验收记录 v2、delivery manifest v3、逐图 evidenceGrade 和旧版本读取兼容。
- 将 Q6 提前到所有新增收紧行为之前，消除中间版本绕行。
- 将摘要禁关键词与五要素补全拆分；五要素缺来源时不得编造。
- 将 provenance 词从全局禁词移至实质审核；著录项允许占位保持字段级例外。
- 区分纸面字号与实际字符高度，阈值先 shadow、校准后再 enforce。
- 把真实夹具、真实 Loader、最终文件断言和必要快照前移为每个 PR 的合并条件，并将 P0 估算调整为 20–24 人日。
