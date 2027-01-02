---
name: patent-team-composition
description: 专利案持久团队组建模板，仅在用户明确要求组队时使用（未获明确指示不得自行建队，默认走单会话意图驱动流程）。建队前探测本会话是否有 dsh-patent-teams（patent_teams_* 工具）：有则按专利全场景业务组建团队（立案包、撰写包、答复审查意见包、补正包、复审包、无效宣告包（请求人×专利权人+合议组）、侵权诉讼包（专利权人×被告代理人+裁判+可选技术调查官）），由主会话任 captain 统一调度，关键取舍与收口由用户放行；未挂载时按 patent-quality-gate 的降级表回退并申报。
---

# 专利团队组成

**建队需用户明确指示**（persona「作业模式 · 流程一」）：仅当用户在本轮明确要求组队、多角色并行或指定用专利团队时才建队；未获明确指示时一律走单会话意图驱动流程，不得因案件复杂、交付件多或任务量大而自行组队。获得指示后按作业场景选择角色包，**立场配对 + 中立裁判**是复审/无效/诉讼场景的核心结构。

## 前置条件

- 先探测本会话工具清单里的 `patent_teams_*`（`dsh-patent-teams` 插件）：出现才建队；没有时（插件被禁用、分发形态不带、运行时被裁剪）回退单会话，专家互评按 `patent-quality-gate` 的「工具能力探测与降级」选 `subagent_fork` → `subagent` → 同会话对抗式自审，并按该技能的「工具缺失申报」留痕——不得调用不存在的团队工具，也不得把回退当成建队失败。
- 一个 captain（主会话）同时只领导一个活跃团队；建队前确认无未收口的团队。
- 团队成员默认继承 captain 的 LLM 路由与 effort，不指定 provider/model；仅当用户明确要求异构团队（如"检索用 X 模型"）时才传 provider + model。
- 单团队成员上限 8（插件 `maxMembers` 默认 8，deployment 可调）；七个场景包均在此上限内。

## 人工确认点（captain 不得单方收口）

团队负责并行执行与互证，决策点仍由用户拍板；captain 只做组织、汇总与收口，不得代替用户决定策略。其中建队与收口两步已是执行点：本部署打开 `approveCreation` 与 `approveClosure`，`patent_teams_create` 与 `patent_teams_delete` 在改动前向审批服务取决策，未放行即调用失败并给出结果名（`rejected` / `cancelled` / `unavailable`）——这是正常拒绝，不得重试同一调用绕开用户，应把团队方案或结案陈词交给用户后再决定。

- 组队方案先确认：成员名单（角色与人数）、任务 DAG、预计轮次在 `patent_teams_create` 之前用 ask_user_question 报给用户确认；用户要求精简成员时按他的下线建队，不自行加角色。
- 阶段产出先过目：每个环节的关键产出（检索式与对比文件清单、权利要求布局与项数、说明书稿、修改方案、无效理由组合、图面与附图标记表、交付稿）在进入下一任务前汇总给用户看，用户确认后才继续；不得连跑数个任务后一次性汇报。
- 关键取舍不代决：涉及策略的取舍（检索范围与通道、最接近现有技术选取、修改与争辩路线、无效理由主备路径、诉请金额、交付模板与体例）由用户选择或明确授权；captain 与成员都不得「按惯例」自行决定。
- 收口与交付放行：`patent_workflow_run` 收口与正式文档渲染由用户放行；用户否决时不得宣告完成或交付，按反馈回退到对应任务并说明返工范围。
- 汇报节奏：每完成一轮任务向用户汇报一次（成员产出、未决问题、下一步与预计耗时），不静默长跑。
- 用户可随时介入：增删成员、改派任务、要求中间汇报，或退回单会话模式；退回时归档团队（`patent_teams_delete`）并向用户交代已完成产出与未决问题。

## 角色总表

`patent_teams_add_member` 的 name 唯一、role 用括号内英文 id：

| 角色 | role id | 立场 | 职责 | 适用场景 | 职责契约（worker / 输出必含字段） |
|---|---|---|---|---|---|
| 案件管理员 | `case-manager` | 流程中立 | 立案登记与案卷目录、交底书接收、反馈申请人补充资料循环、期限/节点监控（答复期限、复审请求期限、年费，一律由 `patent_deadlines` 计算）、补充合格判定收口 | 立案 | `case-manager`（案卷目录/期限节点/补充清单） |
| 检索员 | `researcher` | 中立 | 证据/现有技术检索与核实：先产出命名族清单与正交维度计划，再核公开内容、参数数值、来源可得性；覆盖度评估；可专利性初判 | 全部 | `patent-search-commander`（检索式/对比文件/公开日/命名族清单/正交维度） |
| 撰写员 | `drafter` | 代理人 | 案件理解（PFIE）、文书起草（申请文件/答复稿/补正书/复审请求书/请求书/诉状）、逐特征比对；撰写与答复场景中复核 manifest 产出的策略表与确定性权利要求草稿，指出越界或漏特征，不重写 | 全部 | `patent-technical-analyzer`（技术问题/发明认知/技术特征/技术效果）＋ `patent-oa-writer`（意见陈述/修改对照） |
| 技术专家 | `technical-expert` | 我方立场 | 技术真实性核验：交底书可实施性、实施例与效果数据、参数合理性；识别夸大/虚构技术陈述 | 立案、撰写、答复、复审、无效、诉讼 | `patent-technical-analyzer`（技术问题/发明认知/技术特征/技术效果） |
| 对立审查员 | `adversarial-reviewer` | 审查方 | 授权审查视角红队评审：区别特征认定、技术启示、效果证据、程序表述、法条核验；撰写场景复核换位审查（`draft_review`）与修订销账账本（`revision_ledger`）的逐条判定及 A26.3/A26.4 结论，答复场景复核答复计划的薄弱点（`adversary-model`）与定稿复评（`adversary-review`） | 撰写、答复、复审 | `patent-novelty-analyzer`（新颖性结论/置信度）＋ `patent-inventiveness-analyzer`（最接近的现有技术/区别技术特征/实际解决的技术问题/技术启示/创造性结论/置信度） |
| 申请人代理 | `applicant-counsel` | 申请人方 | 权利要求范围最大化：扩张机会、从权布局、合并修改备选、争辩策略；撰写场景只读复核 manifest 的策略表与从权树，提出建议交 HITL，不直接改策略表 | 撰写、答复、复审 | `applicant-counsel`（范围扩张机会/从权布局/争辩策略） |
| 形式审查员 | `formal-examiner` | 审查方（初步审查） | 形式缺陷清单核验：文件齐全性、格式规范、附图清晰度、著录项目、签字盖章；权利要求编号结构核验（`claim_lint`：编号连续、引用方向、多项从属引用基础）；补正彻底性判定 | 补正 | `formal-examiner`（形式缺陷清单/完善性判定） |
| 无效请求人 | `invalidity-petitioner` | 攻击方 | 无效理由地图（A22.2/22.3/22.4/26.3/26.4/33、A2/A5/A25、细则23.2/49、A9）、证据组合与成功率最大化、预判专利权人应对 | 无效宣告 | `invalidity-petitioner`（无效理由/证据组合/成功率评估） |
| 专利权人 | `patentee-defender` | 防御/主张 | 无效：质证请求人证据三性、提交反证、修改权利要求缩小范围换维持；诉讼：全面覆盖+等同主张、判赔计算 | 无效宣告、侵权诉讼 | `patentee-defender`（质证意见/反证清单/修改权利要求方案） |
| 合议组/裁判 | `adjudicator` | 中立裁判 | 程序规则核验（前置审查/口审/庭审/举证期限/证据规则）、双方论点对抗评估、证据采信、结果预判与理由 | 复审、无效宣告、侵权诉讼 | `adjudicator`（程序核验/对抗评估/结果预判） |
| 被告代理人 | `defendant-counsel` | 抗辩方 | 不侵权/现有技术抗辩、禁反言与捐献排除等同、提无效反制、豁免抗辩 | 侵权诉讼 | `defendant-counsel`（不侵权主张/现有技术抗辩/等同排除理由） |
| 技术调查官 | `tech-investigator` | 中立技术查明 | 实施例/特征比对/等同的技术维度独立判断，与"技术专家"的我方立场区分 | 侵权诉讼（高价值案件可选） | `tech-investigator`（特征比对技术意见/等同技术维度） |
| 制图员 | `illustrator` | 中立（流程） | 附图的唯一权威产出与核验：按案情出图（示意图/流程图/框图/层级图/状态图/电路图/曲线图/剖视图/时序图/外观设计视图排布，三维模型先由外部 dsh-cad-studio 建模、`cad_studio_measure` / `cad_studio_check` 校核、`cad_studio_export` 导出 STEP/BREP 到 `04-撰写/cad-models/`，再走 `generate_structure_figure` 出结构线稿；正式结构/装配证据链可在宿主工具内依次调用 `import_cad_source` → `register_cad_component` → `save_cad_binding_table` → `resolve_cad_mapping` 取得不可变来源、登记与解析快照，再走 `build_pdir_figure_artifact` 的 `prepare`/审批/`build`；`generate_structure_figure` 只报告来源完整性，不强制开启 `cadSourceGate`，也不破坏旧人工 `model_path` 流程；`cad_studio_sheet` 仅作内部工程图校核，不作说明书附图提交）、维护附图标记表（细则21.2 双向一致的唯一标记源）、标号回填、图文双向一致性核验、形式要件核验（图号正下方/除必需词语外无注释/色彩与落版尺寸）；答复、补正、复审场景的附图修改执行 | 撰写、答复、补正、复审 | `patent-illustrator`（附图文件/附图标记表/图文一致性/形式要件核验） |
| 文档专员 | `document-specialist` | 中立（流程） | 按场景输出正式交付文档（场景→模板映射：专利性意见/检索报告/OA答复/权要+说明书/补正书/复审请求书/无效意见/侵权比对意见/诉讼文书）、矫正（术语/法条引用/数字/编号/称谓）、美化（模板渲染/品牌/A4） | 全部场景（交付收口） | `document-specialist`（交付场景/矫正清单/渲染产物） |

立场纪律：裁判角色不得参与任一方案略起草（中立性）；技术事实（技术专家/调查官）与法律论证（代理角色/裁判）分离，互不越界；流程节点（期限、送达日、费用）由案件管理员核验，禁止心算。

## 场景角色包与任务 DAG

### 场景一：立案包（5 成员）

成员：案件管理员、检索员、技术专家、撰写员、文档专员。目标：交底书从接收到"补充合格、可进入撰写"，并输出立案结论与反馈函。

| 任务 | 主题 | 负责人 | 依赖 |
|---|---|---|---|
| t1 | 交底书接收与登记：案卷目录、必要文件清单核对 | 案件管理员 | — |
| t2 | 初步检索与可专利性初判：申请类型建议、明显缺陷筛查 | 检索员 | t1 |
| t3 | 交底书质量评估：技术内容清楚度、可实施性、缺失信息清单 | 技术专家 | t2 |
| t4 | 反馈申请人补充资料：补充清单发出与跟踪 | 案件管理员 | t3 |
| t5 | 补充合格判定：补充内容是否满足撰写前条件 | 技术专家 | t4 |
| t6 | 正式文档输出：立案结论与反馈函整理（可专利性意见/公文），矫正 + 美化 | 文档专员 | t5 |
| t7 | 立案收口：`patent_workflow_run(manifestId=patent_patentability_v1)` 记录可专利性结论 + 立案结论、下一步撰写移交 | captain | t6 |

补充循环纪律：每次反馈须有明确补充清单（问题→依据→期望补充内容），判定不合格时列出剩余缺口后重入 t4，禁止模糊反馈。

### 场景二：撰写包（7 成员）

成员：检索员、撰写员、对立审查员、技术专家、申请人代理、制图员、文档专员。目标：新申请文件（权利要求书+说明书+附图与附图标记表）并以正式文书交付。

执行面分工：**captain 用 `patent_workflow_run(manifestId=patent_disclosure_v1)` 一次性执行到 `review_gate`，门前由用户放行**（本部署打开 `approveStageGates`：前台运行在审批门取用户决策，放行即继续，拒绝即带原因暂停）；成员不调用该 manifest 的任何单个阶段（工具没有阶段切片入口），只对 captain 产出的阶段结果做复核、互证与验收。表中「责任面」列写 `manifest` 的行只能由 captain 执行，写 `团队` 的行由成员产出。

| 任务 | 主题 | 责任面 | 负责人 | 依赖 |
|---|---|---|---|---|
| t1 | 交底书理解：PFIE 四元组 + 发明点分级（成员自读，校验 manifest 的 `merge` 结果） | 团队 | 撰写员 | — |
| t2 | 现有技术检索：对比文件 + 布局依据（校验 `search`/`prior_art_filter`/`novelty` 结果） | 团队 | 检索员 | t1 |
| t3 | 附图与附图标记表：按图面类型出图（`generate_patent_figure`，标号随 `labels[]` 内嵌；三维模型先由外部 dsh-cad-studio 建模并用 `cad_studio_measure` / `cad_studio_check` 校核，`cad_studio_export` 导出 STEP/BREP 到 `04-撰写/cad-models/` 并保留建模源副本或插件版本，再走 `generate_structure_figure`；`cad_studio_sheet` 仅作内部工程图校核，不作说明书附图提交）、外部 SVG 标号回填（`add_patent_figure_references`，仅自绘/外部来源图需要）、图文双向一致性核验（`validate_specification` + `analyze_patent_figure`；权项技术特征到图面元素的覆盖另用 `check_claim_figure_coverage` 逐特征指认标号），产出 `figure-deliverable.md` | 团队 | 制图员 | t1 |
| t4 | 披露链执行：`preprocess` → `eligibility` → `extract_problem/features/effects` → `merge` → `groundedness` → `consistency` → `generate_keywords` → `time_baseline` → `search` → `prior_art_filter` → `novelty` → `citation_check` → `report` → `claim_strategy` → `draft_claims` → `figure_analysis`/`figure_analysis_parse` → `draft_specification` → `spec_check` → `figure_consistency` → `enablement_report` → `claim_breadth` → `slop_clean` → `draft_review` → `revision_ledger` → `legal_gaps` → `draft_quality`，停在 `review_gate` | manifest | captain | t2, t3 |
| t5 | 权项复核：只读 `claim_strategy` 策略表与 `draft_claims` 草稿，核对特征编号、原文锚点、多路从权引用方向；指出越界或漏特征，**不重写权项** | 团队 | 申请人代理 | t4 |
| t6 | 说明书互证：`enablement_report`（A26.3 充分公开）与 `claim_breadth`（A26.4 概括范围）逐条复核，核对实施例摘录与原文锚点，并核对实施例索引只收录交底原文已定位的替代，缺口不补写 | 团队 | 对立审查员 | t4 |
| t7 | 技术真实性核验：实施例、效果数据、参数合理性（与 t6 并行，输入不同） | 团队 | 技术专家 | t4 |
| t8 | `draft_review` 结果处置：按回退类别定位返工面（`draft-review:enablement`/`support`/`amendment`→说明书，`clarity`→权项，`unity`→策略），由 captain 重跑该 manifest（重跑时按 `retry` 配置与信号路由决定回退起点并执行下游；没有只跑任意指定阶段的外部入口），重跑前如需先让用户过目返工范围，按「人工确认点」确认后执行；`revision_ledger` 按 finding 逐条给出已销账／仍存在／修订新增，未清账即返工依据，三轮后仍有争议交人工复核 | 团队判定 + manifest 执行 | captain | t5, t6, t7 |
| t9 | 过 `review_gate`（HITL 确认权项布局与说明书）并重跑收口 | manifest | captain | t8 |
| t10 | 文档输出：权利要求书+说明书审阅稿（claims-spec 渲染）矫正 + 美化；正式提交件由 `build_patent_filing(deliveryProfile=formal)` 过预检、审核与签认后成文 | 团队 | 文档专员 | t9 |
| t11 | 交付收口：产物登记 + HITL 放行 | 团队 | captain | t10 |

返工纪律：t8 的返工**只能由 captain 重跑 manifest**，两种入口分开：返工触发的重跑按 `retry` 配置与信号路由决定回退起点并执行下游，**不带 `resumePaused` 的普通重跑是整次重跑**（重跑时审批门再次询问用户；`approveStageIds` 只在关闭 `approveStageGates` 的部署使用，本部署传入会被拒绝）；审批门暂停后的续跑走 `resumePaused`（见「执行面纪律」的审批门续跑条目），复用门前产出、审批门重新询问。成员不得手写替换说明书或权利要求。成员的职责是判断「缺哪一类、由谁解释」，不是代写。

`slop_clean` 是 warn 级：未通过只报告，不阻断交付，不得据此打回。带特征编号的实施例块另按部署给出的每块可见字符预算计篇幅，超预算同样只报告；绝对化套话仍计入整篇评分。质量判定由 `spec_check`/`enablement_report`/`claim_breadth` 承担，`draft_quality` 把这三门与 `revision_ledger`、`legal_gaps` 的判定折叠成逐条矩阵和 0–100 标量，未运行的门记未评估、不计入通过。33 条替代未在交底原文定位时，`legal_gaps` 以 warn 级报告，不回退、不补写。

附图信息的消费侧：附图与附图标记表服务于说明书侧的一致性核验（细则 21.2 双向一致），**不作为权利要求撰写的输入**——附图对权项质量没有增益，却会把说明书的表述带进权项范围；权项范围由交底书技术特征与检索结论决定。

### 场景三：答复审查意见包（7 成员）

成员：检索员、撰写员、对立审查员、技术专家、申请人代理、制图员、文档专员。撰写团队可直接延续（同成员不重建）。目标：OA 答复并以正式意见陈述书交付。

执行面分工同场景二：`patent_oa_response_v1` 由 captain 一次跑完（`tighten`、`slop_gate`、`adversary-review` 都是 manifest 内阶段，成员的职责是确认方向、解释结论与验收交付稿，不是自行删减或改写）。

| 任务 | 主题 | 责任面 | 负责人 | 依赖 |
|---|---|---|---|---|
| t1 | OA 解析与问题识别（A22.2/22.3/26.3/26.4/33 等）：成员自读通知书，核对 manifest `parse` 的驳回类型与引用文献 | 团队 | 撰写员 | — |
| t2 | 法条与审查标准核验：核对 `claim-chart` 要素对照的引用与结论 | 团队 | 对立审查员 | t1 |
| t3 | 修改方案与争辩策略（HITL 确认）：确认 `response-plan` 的策略表是否符合本案判断 | 团队 | 申请人代理 | t2 |
| t3a | 附图修改执行与标号一致性核验：按已确认的修改方案改图（附图修改同样受 A33 约束）、自绘/外部 SVG 用 `add_patent_figure_references` 回填标号、`figure-deliverable.md` 落盘 | 团队 | 制图员 | t3 |
| t4 | 答复链执行：`dispute-framing` → `parse` → `dispute-framing-refine` → `claim-chart` → `response-plan` → `adversary-model` → `generate_keywords` → `draft` → `tighten` → `slop_gate` → `adversary-review` → `response_check` → `amendment_basis` → `claim_lint` → `response_ledger` → `legal_gaps`，停在 `approval` | manifest | captain | t3, t3a |
| t5 | 计划与对立模型解释：说明 `response-plan` 的逐项策略与 `adversary-model` 列出的薄弱点在定稿中如何回应；未回应的薄弱点列为返工依据 | 团队 | 对立审查员 | t4 |
| t6 | 技术真实性核验：事实、数据、实施例（与 t5 并行，输入不同） | 团队 | 技术专家 | t4 |
| t7 | 交付稿验收：篇幅预算（正文 ≤ 4000 字可见字符，去空白、不含表格与权利要求全文）、通知书未提出的争点未设节、`response_check`、`claim_lint` 与 `amendment_basis` 均通过，且 `response_ledger` 无残余阻断项、`slop_gate` 未回退 | 团队 | 撰写员 | t5, t6 |
| t8 | 答复期限核验 + 过 `approval`（HITL 放行） | manifest | captain | t7 |
| t9 | 正式文档输出：意见陈述书（oa-response 渲染），矫正 + 美化 | 团队 | 文档专员 | t8 |
| t10 | 交付收口：产物登记 + HITL 放行 | 团队 | captain | t9 |

返工纪律：篇幅超预算或存在未回应的薄弱点时，由 captain 重跑 manifest（`draft` 会被 `slop_gate` 回退重写），成员不得在交付稿上手工删改。`slop_gate` 与披露链的 `slop_clean` 不同：前者未过会回退 `draft` 重写，后者只报告。

### 场景四：补正包（4 成员）

成员：撰写员、形式审查员、制图员、文档专员。目标：补正通知书答复（形式缺陷）或主动补正，以正式补正书交付。

| 任务 | 主题 | 负责人 | 依赖 |
|---|---|---|---|
| t1 | 补正通知书解析：形式缺陷清单 | 形式审查员 | — |
| t2 | 补正书与替换页起草 | 撰写员 | t1 |
| t2a | 附图补正执行与形式要件核验：替换页对应图幅、图号位于附图正下方、除必需词语外无注释、落版尺寸与色彩 | 制图员 | t2 |
| t3 | 缺陷消除核验：逐项对照清单 | 形式审查员 | t2, t2a |
| t4 | 收口：补正期限核验 + 缺陷逐项核验记录（补正无内置 manifest 入口，以替换页对照记录替代工作流阶段记录） | captain | t3 |
| t5 | 正式文档输出：补正书 + 替换页清单（rectification-response 渲染），矫正 + 美化 | 文档专员 | t4 |
| t6 | 交付收口：产物登记 + HITL 放行 | captain | t5 |

### 场景五：复审包（7 成员）

成员：检索员、撰写员、对立审查员、申请人代理、制图员、合议组、文档专员。目标：驳回决定复审（3 个月期限），以正式复审请求书交付。

| 任务 | 主题 | 负责人 | 依赖 |
|---|---|---|---|
| t1 | 驳回决定解析与复审可行性评估（期限/恢复窗口核验） | 申请人代理 | — |
| t2 | 复审请求书与修改方案起草 | 撰写员 | t1 |
| t2a | 附图修改执行与标号一致性核验（附图修改受 A33 约束） | 制图员 | t2 |
| t3 | 请求书评审：争辩强度 + 法条核验 | 对立审查员 | t2, t2a |
| t4 | 前置审查与合议组模拟：撤销/维持推演 + 结果预判 | 合议组 | t3 |
| t5 | 策略收口：`patent_workflow_run(manifestId=patent_reexamination_v1)`（grounds 阶段按复审理由表识别）+ 复审请求定稿 + HITL 确认 | captain | t4 |
| t6 | 正式文档输出：复审请求书（re-examination-request 渲染），矫正 + 美化 | 文档专员 | t5 |
| t7 | 交付收口：产物登记 + HITL 放行 | captain | t6 |

### 场景六：无效宣告包（7 成员）

成员：检索员、撰写员、技术专家、无效请求人、专利权人、合议组、文档专员。

| 任务 | 主题 | 负责人 | 依赖 |
|---|---|---|---|
| t1 | 案件理解：权利要求拆解 + 无效目标定位 | 撰写员 | — |
| t2 | 证据检索：申请日前公开证据 + 公开日核验 + **逐权覆盖核算与缺口判定** | 检索员 | t1 |
| t3 | 无效理由与证据组合：按覆盖核算结果确定主攻与备选路径 + 成功率评估 | 无效请求人 | t2 |
| t4 | 无效请求书/证据清单起草 | 撰写员 | t3 |
| t5 | 专利权人防御预案：质证、反证、修改权利要求方案 | 专利权人 | t3（与 t4 并行） |
| t6 | 合议组裁决模拟：口审推演 + 双方论点对抗评估 + 结果预判 | 合议组 | t4, t5 |
| t7 | 策略收口：`patent_workflow_run(manifestId=patent_invalidation_v1)`（grounds 阶段按无效理由表识别）+ 对抗结论取舍 + HITL 确认 | captain | t6 |
| t8 | 正式文档输出：无效宣告请求书/无效意见（invalidation-opinion 渲染），矫正 + 美化 | 文档专员 | t7 |
| t9 | 交付收口：产物登记 + HITL 放行 | captain | t8 |

逐权覆盖核算在 t2 内完成：检索员对每项权利要求给出覆盖状态与所依据的证据——显性公开（证据逐字记载该特征）／启示级（须结合公知常识或另一篇证据才落到该特征）／无覆盖（现有证据均不涉及）。出现无覆盖权项时，检索员在 t2 内补齐检索或如实标注缺口；缺口对应的主张取舍（改走程序型理由、按公知常识主张、或放弃该权项）属 t3 无效请求人的决定。缺口不得留到起草之后再回头补检——补检会改变理由组合，使已起草的文书返工。

### 场景七：侵权诉讼包（7–8 成员）

成员：检索员、撰写员、技术专家、专利权人、被告代理人、裁判、文档专员（+ 技术调查官，高价值案件）。

| 任务 | 主题 | 负责人 | 依赖 |
|---|---|---|---|
| t1 | 权利要求解释与保护范围确定（含禁反言/捐献约束） | 撰写员 | — |
| t2 | 被控物特征分解 + 证据收集（公开渠道/来源验证） | 检索员 | t1 |
| t3 | 侵权比对初判：全面覆盖 + 等同逐项 | 技术专家 | t2 |
| t4 | 原告主张：诉请 + 判赔计算（实际损失/侵权获利/许可费倍数） | 专利权人 | t3 |
| t5 | 被告抗辩：不侵权/现有技术抗辩/禁反言/提无效反制 | 被告代理人 | t3（与 t4 并行） |
| t6 | 庭审对抗模拟：证据采信评估 + 举证责任 + 结果预判 | 裁判 | t4, t5 |
| t7 | 策略收口：`patent_workflow_run(manifestId=patent_infringement_v1)`（report 阶段读对照表与覆盖核验）+ 对抗结论取舍 + HITL 确认 | captain | t6 |
| t8 | 正式文档输出：侵权比对意见书 + 诉讼文书（infringement-opinion / litigation-pleading 渲染），矫正 + 美化 | 文档专员 | t7 |
| t9 | 交付收口：产物登记 + HITL 放行 | captain | t8 |

技术调查官（可选）插入 t3 后：对特征比对/等同判断出中立技术事实意见，交 t6 裁判采信评估。

无效与诉讼包不纳入制图员：这两类场景的附图是比对与解释材料（专利法第六十四条第一款用于解释权利要求），不是产出物；确需重绘图面时由 captain 在 `maxMembers` 上限内临时 `patent_teams_add_member(role="illustrator")`。

## 创建序列

**建队前不做案卷勘察。** 组队所需的事实取自用户本轮的说明：案卷背景、作业类型、当事人与交付件在用户的话里已经够了。案卷结构、交底书、权利要求原文由成员在各自任务里读——他们本来就在并行读同一批文件。captain 在建队阶段最多确认一次案卷根目录存在（一条 `ls`），不得通读材料：实测一次真实建队把 49 条 `bash` 勘察挡在成员就绪之前，首个成员在 24.7 分钟后才出现，而那批文件成员随后又各读了一遍。

1. `patent_teams_create`：name 用 `patent-team-<案卷号>`，description 写明案卷、作业类型（立案/撰写/答复/补正/复审/无效/诉讼）与案卷根目录。
2. 按场景角色包依次 `patent_teams_add_member`（先中立/通用角色，后对抗双方，最后裁判；制图员与文档专员为流程中立角色，随中立角色一并加入——制图员负责附图与附图标记表，文档专员负责收口前的正式文档输出）。
3. `patent_teams_create_task` 按对应场景 DAG 建任务，显式标注 dependencies；调度器自动按依赖分派给空闲成员。
4. 向成员发送案卷上下文：案卷背景、案卷根目录、必读材料路径、产出落盘路径（角色职责契约已由 `add_member(role=...)` 写入成员 persona——立场、输出必含字段、越界禁止、是否触发 HITL；无需再发全文角色简报）。

## 派工纪律

成员 persona 已内置作业纪律（检索先于结论、`source_path` 溯源、法条核验、逐特征比对、免责声明、期限走工具、受阻上报不重试、提交前自检）与角色契约。派工文本因此只写本案事实与验收要求，**不复述纪律与契约**：复述既重复占用双方上下文，又会让成员把常设规则误读成"本次任务的要求"。每一条任务描述按五段写，缺段即视为派工不完整：

- **目标**：这条任务产出什么、给谁用（一句话）。
- **输入**：必读材料的具体路径（案卷背景、交底书、对比文件、上游产出）与要核的法条／判例。
- **产出**：落盘路径与文件名（按 `patent-workspace-layout` 的目录约定），以及必须包含的字段。
- **验收**：通过标准（字段齐、来源可溯源、自检已跑）与自检工具。
- **禁止**：本条任务特有的越界（如「不改实体结论」「不代对方起草」），并附「受阻即上报，不重试、不绕过工具」。

两条配套纪律：

- 通道：派工、追问、催办一律走 `patent_teams_send_message`，状态变更走 `patent_teams_claim_task` / `patent_teams_update_task`。插件已对成员隐藏通用 `send_message`，派工文本不必再交代通道；captain 自己也不要用它——通用 `send_message` 由 `@deepseek-ai/dsh-tool-subagent-control` 注册、解析对象是受控 subagent，它送出的消息既不进团队邮箱、也不进团队事件日志与看板，等于没有记录。
- 被阻塞的任务不催办：依赖未全部完成的任务成员 claim 不了（插件报 blocked），此时下发派工消息或催办只会换来「未 claim、待命」的空转回执；依赖完成时 `patent_teams_wait` 会唤醒你，醒来先用 `patent_teams_status` 确认状态，再派工。
- 团队规模宁小勿大：用户已明确要求组队、且「多角色互证能实质降低风险」的案子才组队（全流程撰写、OA 答复、无效／复审、侵权比对）；任务数少、单一技能通路（单纯形式复核、单幅附图重绘）即使用户要求组队也先说明不必建队，用户坚持则按最小角色集建队。本所一次 7 人团队 + 15 任务 + 13 条裁决 + 51 条消息的产出仍被用户否，规模不是质量。
- 收敛：同一条纪律连续两次被成员违反，先检查任务描述与 `role` 是否错配（角色契约才是纪律的载体），再补派工文本。不要把纪律在派工文本里越写越长。

### 执行面纪律（撰写与答复场景）

`patent_workflow_run` 只有「整 manifest」与「graph」两条路径，`approveStageIds` 只在关闭 `approveStageGates` 的部署用于跳过已批准的审批门（本部署开启时传入会被拒绝），没有「只跑某几个阶段」的入口；`flexible_plan` 的 `run` 只执行调用方自定义的 stage，不是内置 manifest 切片。因此：

- **执行权单向**：captain 用 `patent_workflow_run` 跑完整 manifest 到审批门，前台运行在门前取用户决策（放行继续，拒绝暂停）；后台运行同样停在审批门，须按「审批门续跑」条目转前台（本部署开启 `approveStageGates`，任何运行方式传 `approveStageIds` 都会被拒绝），成员只读该次运行的阶段产出。成员不得声明「已执行 `claim_strategy`」「已跑 `tighten`」——它没有这个入口，声称执行只会掩盖手写产物。
- **审批门续跑**：后台运行停在审批门后，前台用**同一 `caseId`** 加 `resumePaused: true` 续跑——门前已完成阶段复用，审批门重新询问；`approveStageGates` 开启时仍不得传 `approveStageIds`（工具会拒绝）。三条前置约束：首次后台运行就必须传 `caseId`，否则没有可定位的持久中断记录，`resumePaused` 缺 `caseId` 会被参数校验拒绝；`resumePaused` 不能与 `artifacts` 或 `approveStageIds` 同用，前台续跑不要把上一轮 `artifacts` 原样带上；返回 `resumeNote` 写明「未找到可恢复的中断记录，本次整次重跑」时恢复点缺失或过期、本次会整跑，须如实告知用户成本，不得宣称已复用。
- **成员动作用词**：复核、互证、验收、解释、判定返工类别。不写「代写」「补写」「重排」说明书或权利要求。
- **返工只能重跑**：需要改写说明书、权利要求或答复正文时，由 captain 重跑 manifest（按 `retry` 回退区间执行下游，不带 `resumePaused` 的普通重跑是整次重跑），重跑时由用户在审批门再次放行；审批门暂停后的续跑走「审批门续跑」条目，不算返工重跑。成员手写的替换稿不进交付链，因为它绕过了 `claim_strategy`/`draft_claims` 的确定性渲染与 `spec_check`/`enablement_report` 的判定。
- **派工「禁止」段的固定末句**：任务派工文本须附「不自行执行或重跑 manifest 阶段；发现缺口即上报类别，不重试、不代写」。

## 等待纪律

派活之后**不要**用 `sleep`、后台 job 轮询或反复 `patent_teams_status` 来消磨时间：轮询会把队长的每一次等待都钉死在轮询间隔上，成员干完活在队长发现之前要白等一整个周期。正确循环是**派活 → `patent_teams_wait` → 醒来读 `patent_teams_status` → 再派活**。

- `patent_teams_wait` 阻塞到团队下一次变化为止——任务状态迁移、成员来信、名册变化、成员开工或收工——随即返回，所以正常情况是秒级返回，而不是等满超时。队长专用；成员由调度器唤醒，不需要它。
- 等待时长由 `patent_teams_wait` 的 timeout_ms 参数给出：默认 30000，可设 10 秒 ~ 1 小时。**超时只说明该窗口内没有任何人推进**：据此派活、接管，或把裁定交给用户，不要对同一件事再等一轮。
- 它从不唤醒成员，也不会替你做事。若超时且成员都空闲，先确认是不是该 `patent_teams_send_message` 唤醒成员，还是该自己收口。
- 例行醒来读状态可传 `patent_teams_status` 的 `detail: "compact"`：任务状态机字段一个不少，但省掉每个角色重复的静态契约文本、输出预览截到 120 字。遇到 `valid: false`、告警或需要完整输出细节时，再用默认 `detail: "full"` 补齐上下文；`patent_teams_wait` 仍是核心等待路径，不要用高频 compact 轮询替代它。
- 等待期间成员来信照常投递并会立刻唤醒等待；即便如此，醒来后仍要重读 `patent_teams_status`——持久状态才是唯一事实源，不要凭记忆推进。
- 一次只等一件明确的事：依赖链长时用小窗口多轮 wait，而不是一次等满上限；`ask_user_question` 与 wait 都不要设成小时级，否则夜间无人值守时整条链会被钉死。

## 任务状态与角色约束

任务状态只能按序迁移，跨状态提交会被插件拒绝（错误信息会给出允许的下一步）：

| 当前状态 | 允许迁移到 | 说明 |
|---|---|---|
| `pending` | `claimed` / `cancelled` | 依赖未完成时不可认领 |
| `claimed` | `in_progress` / `failed` / `cancelled` | 认领后先进入 `in_progress`，再提交 `completed` |
| `in_progress` | `completed` / `failed` / `cancelled` | 完成时才提交 output |
| `completed` / `failed` / `cancelled` | — | 终态不可再改；重做走 `patent_teams_reassign_task` |

- captain 不是团队成员：`assignee` 只接受成员名，不能传 `"captain"`；需要 captain 接手时用 `patent_teams_reassign_task(assignee="captain")`，该入口是唯一允许 captain 作为承接者的地方。
- 一个成员同时只能拥有一个未完成任务；成员交付前先 `patent_teams_claim_task` 取 attempt_id，`patent_teams_update_task` 必须带当前 attempt_id（任务被接管后旧 id 失效，须重新认领）。

## 协作纪律

- 单一事实源：团队任务状态只是投影，事件日志与案卷产物落盘（`_matter-log.md`）为唯一事实源；成员完成即回报 captain。
- 恢复点：captain 在案卷目录维护 `progress.md`，只记「目标、当前阻塞原因、下一步」三项，每轮 `patent_teams_wait` 醒来或重新接管时更新；任务状态与成员名单以 `patent_teams_status` 为准，不复制进台账，台账也不进交付物。
- 立场配对：复审/无效 = 请求方（申请人代理/无效请求人）× 防御方（专利权人）+ 合议组（裁判）；诉讼 = 专利权人（原告）× 被告代理人（抗辩）+ 裁判（裁决）+ 调查官（技术查明）。每个立场一个成员，不合并；对抗意见冲突由 captain 收口并说明取舍理由。
- 角色边界：技术专家不评法律论证，代理人/请求人/被告不代写对方文书，裁判不参与任一方策略起草，案件管理员不评技术内容；文档专员**不改实体结论**（权利要求布局、无效理由组合、诉请金额等仍归对应角色与 HITL），只做文本组织、矫正与美化；制图员是图面与标号的唯一权威源，**不改实体结论**（权利要求布局、保护范围、修改方案仍归对应角色与 HITL），也不评新颖性/创造性。
- 期限与流程：答复期限、复审请求期限与恢复窗口、补正期限、送达推定日（+15 日）由 `patent_deadlines` 计算，案件管理员或 captain 核验结果，禁止心算。
- HITL 确认点不可跳过：组队方案、权利要求布局、修改方案、无效理由组合、诉请金额、答复策略按「人工确认点」一节先确认再动手，成员阶段产出在进下一阶段前汇总给用户过目；文档专员交付放行与收口放行合并为一次 ask_user_question，不重复打扰。
- 质量门禁：契约化任务（创建时指定 worker）完成后须过组合质量门禁（worker 契约字段 + 内容充分性 + patent-rule 规则；`patent_eval` 综合评分仅作反馈提示），未过按 `gate_feedback` 修订后重新提交；反复未过由 captain 用 `patent_teams_reassign_task` 处理。文档专员任务（`patent-document-renderer`）同样按契约验收：交付场景/矫正清单/渲染产物缺一即打回。制图员任务（`patent-illustrator`）按契约验收：附图文件/附图标记表/图文一致性/形式要件核验缺一即打回。
- 撰写与答复的实体判定以 manifest 记录为准：`spec_check`、`enablement_report`（A26.3）、`claim_breadth`（A26.4）、`draft_review`（按类别回退）、`revision_ledger`（逐条销账）、`draft_quality`（质量标量）、`response_check`、`claim_lint`、`response_ledger`（残余阻断项）、`amendment_basis`（A33）的通过状态进交付依据；`slop_clean`（披露链，warn 级）只报告不阻断，带特征编号的实施例块超篇幅同样只报告；交底原文未定位的 33 条替代只警告、不回退、不补写。`slop_gate`（答复链）未过会回退 `draft` 重写。
- 文档交付：正式文档按专利文书输出规范（`patent-document-polish` 技能）走场景→模板映射，渲染 html/pdf（或 docx，officecli 可用时），产物登记 `_matter-log.md`；附图以制图员产出的附图附件页随附（拼版用 `assemble_patent_figures`，含摘要附图时传 abstract_figure 参数；`figure-deliverable.md` 列明各图路径与图号），`claims-spec` 会按 `figureFiles` 把附图以内嵌 data URI 渲染进说明书附图节（每图一页）；其余模板只承载附图说明文字，不嵌入图片，附图作为渲染文档之外的独立附件并在交付说明里写明。
- 收口必经：每个场景的最终收口任务必须包含 `patent_workflow_run`（按场景 manifest：立案=patent_patentability_v1、撰写=patent_disclosure_v1 并跑到 `review_gate` 放行、答复=patent_oa_response_v1 并跑到 `approval` 放行、复审=patent_reexamination_v1、无效=patent_invalidation_v1、诉讼=patent_infringement_v1）；交付依据是 stage 记录，不是口头结论；补正类无内置 manifest 入口，以替换页逐项核验记录替代。
- 收口：全部任务完成后 `patent_teams_delete` 归档团队；归档保留完整成员与任务历史，可随时用 `patent_teams_archive` 只读复查。
