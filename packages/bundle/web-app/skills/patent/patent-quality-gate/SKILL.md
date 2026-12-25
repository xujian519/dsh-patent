---
name: patent-quality-gate
description: 输出前质量门禁：免责声明、法条核验、检索证据链、数字计算、检查清单、附图与标号、对立审查员互评，任何一项不满足即打回补证；工具缺失时按能力探测与降级表申报，不得静默跳过。交付专利分析或撰写产物前使用。
---

# 质量门禁

输出前必查。任何一项不满足即把产出打回补证，检查不过不得交付。

## 检查清单

1. 免责声明在场：面向用户的专利分析输出必须含免责声明。
2. 法条核验：先用 `law_verify` 过一遍交付物里的每条引用（判定含义与后续动作见 patent-fact-check）；判为「未核验」或「索引中不存在」的，继续用 cnlaw MCP 的 `mcp__cnlaw__*`，或 `patent_case_search` / `web_fetch` 打开原文 / `99-知识库/` 基线核验并记录渠道；判为「与所引命题不符」或「条号超出有效范围」的改写或删除。引用时核一遍、输出前再核一遍；走 REST 兜底时须说明原因。
3. 检索证据链：新颖性/创造性结论有检索报告支撑，每个对比文件已打开验证，公开日早于申请日/优先权日。
4. 数字计算：期限/日期用 `patent_deadlines`、官费与年费金额用 `patent_fees`，命中数与页码以工具返回为准，禁止心算。`patent_fees` 未给出合计时（说明书附加费、延长期限请求费两项按分档收费、索引未记金额），必须按官方收费标准公告逐项核价，不得自行补数或用"约 X 元"表述。
5. 检查清单对照：撰写产物对照权利要求/说明书缺陷检查清单（清楚、支持、充分公开、单一性、修改超范围）。撰写与答复场景的实体判定以 `patent_workflow_run` 的阶段记录为准：`spec_check`（五部分与形式）、`enablement_report`（A26.3 充分公开）、`claim_breadth`（A26.4 概括范围）、`revision_ledger`（draft-review 逐条销账）、`draft_quality`（上述判定折叠成的逐条矩阵与 0–100 标量，未运行的门记未评估，未评估不等于通过）、`response_check`（驳回理由覆盖）、`amendment_basis`（A33 修改依据）；这些阶段未通过即不得交付。`completed: true` 只说明工作流运行完，不代表上述实体阶段通过；必须逐项核对阶段结果或 `draft_quality` 矩阵，未运行或未评估不算通过。权利要求编号结构另跑 `claim_lint`：编号连续、从权只引用在先权项、多项从属择一引用且不作另一多项从属的引用基础。申请文件提交前审核用 `patent_workflow_run(manifestId=patent_filing_review_v1)`（传 `caseId`、`draft` 与需要的 `figureAnalysis`/`numeralTable`/`figureEvidenceRefs`）跑固定八门并产出内容寻址 `filing_review@<digest>` receipt：receipt 记录各门 verdict、`failed`/`unassessed` 计数、`degradedSteps`、修订账本状态与 `readiness`；`completed: true` 不等于质量通过，改稿后必须重新运行取得新 digest。给 `build_patent_filing` 传 `filing_review_ref` 会重读并校验当前草案 digest；缺省 review 档输出「（待确认稿，非提交件）」且不强制审核，formal 档还必须提供 `signing_receipt_ref`（`record_figure_review` scope=`filing-formal` 签发）、通过 strict 预检且 receipt 为 `checks-clear`，并在交付记录写出 `deliveryProfile`/`draftDigest`/审核与签认引用；claims-spec 永远只是审阅稿·非提交件。申请文件交付前的 `validate_specification` 调用与本次 draft 同源：text 按「### 部分标题＋空行＋正文段」摊平说明书五部分，claims / abstract / title 逐字取自 draft——交付前置门禁按这些投影的 digest 核对检查读过的是否就是交付的稿（title 投影当前只观测、不强制）；摘要不得写关键词行，行首「关键词：」「关键字：」报 error；摘要五要素（发明名称、所属技术领域、技术问题、技术方案要点、主要用途）由 validate_specification 的 abstract_five_elements warning 提示，缺显式字段 technical_field/main_use 来源时不从 tech_domain 或效果句推断补写。 受管案件中，`rule_check` 与 `law_verify` 的结果须绑定到当前草案全文投影；`rule_check` 还须以覆盖成文规则域的 scope 运行（`patent-drafting`，或 `patent-full`、领域 scope 等；默认 `patent` 只有四条通用合规规则，`pack` 不保证覆盖），双输入规则按所属域判定，域外的答复双输入跳过不影响成文域通过；输入、规则版本或限制代次变化后旧记录失效，成文工具以 `DEPENDENCY_STALE` 拒绝并需对当前草案重跑两项检查。
6. 领域缺陷清单：机械、软件/AI 与化学领域案件的撰写、答复交付前跑 `domain_check`（机械 `domain=mechanical` 30 项、软件 `domain=software` 28 项、化学 `domain=chemical` 33 项），它按该域缺陷清单汇总 `claim_lint` 与 `validate_specification` 的结论并逐项标 `pass`／`hit`／`manual`；`manual` 项不得当作通过，须在交付报告逐条说明处置（复核、确认不适用，或按工具提示修改后重跑），传 claims、摘要与附图分析结果能让更多项真正核过。软件域的客体项（SOFT-DC-006/007/008/010）由 software_* 规则决定，`domain_check(domain=software)` 已自动按 `tech_domain=software` 运行它们；单独跑 `validate_specification` 时要显式传 `tech_domain=software`，否则这些规则不运行（工具会把该情形列进 not_assessed）。规则检查用领域 scope：机械 `rule_check(scope='patent-mechanical')`（MECH-INV-001）、软件 `rule_check(scope='patent-software')`（SOFT-INV-001）、化学 `rule_check(scope='patent-chemical')`（Markush 创造性论证与生物保藏完整性）、医疗器械 `rule_check(scope='patent-medical')`（MED-INV-001）；默认 scope 不含域规则包。
7. 反套话与篇幅：披露链 `slop_clean` 是 warn 级——未通过只报告，不阻断交付，不得据此打回；带特征编号的实施例块按部署给出的每块可见字符预算另计，超预算同样只报告，绝对化套话仍计入整篇评分。答复链 `slop_gate` 未通过会回退 `draft` 重写，交付稿须为回退后的版本，且正文 ≤ 4000 字可见字符（去空白、不含表格与权利要求全文）。
8. 附图与标号：有附图时，附图标记表在场且与图面、说明书、权利要求逐号一致（《专利法实施细则》第二十一条第二款双向一致：说明书文字部分未提及的标记不得在附图中出现，附图中未出现的标记不得在说明书文字部分中提及，同一组成部分的标记应当一致）；图号位于附图正下方；图面除必需词语外无注释；色彩与落版尺寸符合目标法域（CNIPA / PCT / USPTO）；建队时由制图员角色（`illustrator`）产出并核验，单会话模式下由本会话按同一纪律执行；三维模型图先由外部 dsh-cad-studio 建模：用 `cad_studio_measure` 与 `cad_studio_check` 校核尺寸和几何，再用 `cad_studio_export` 把 STEP/BREP 导出到案卷 `04-撰写/cad-models/`（同时保留建模源副本或记录插件版本），然后由 `generate_structure_figure` 出结构线稿、件号、局部放大、中心线与落版；正式结构/装配证据链可在宿主工具内依次调用 `import_cad_source` → `register_cad_component` → `save_cad_binding_table` → `resolve_cad_mapping` 取得不可变来源、登记与解析快照，再走 `build_pdir_figure_artifact` 的 `prepare`/审批/`build`；`generate_structure_figure` 只报告来源完整性，不强制开启 `cadSourceGate`，也不破坏旧人工 `model_path` 流程（正式结构/装配 PDIR 构建沿用现有求解器，将模型摘要写入 `PdirDocument.sources` 与 `figureSourceDigest`，`auto_centerlines` 随 PDIR 载荷字段与审批、制品摘要绑定）；`cad_studio_sheet` 仅作内部工程图校核，其图框、标题栏、尺寸、BOM、球标与文字标注不符合《专利审查指南》第一部分第一章 4.3 的要求，不得作为说明书附图提交；无论哪种模式都禁止用临时脚本代替 `generate_patent_figure` / `analyze_patent_figure`，自绘或外部 SVG 需要补标号时同样用 `add_patent_figure_references` 而非脚本（脚本产物不进附图索引、不可复查）。**生成后建议先用 `preview_patent_figure` 栅格化为预览 PNG 目检**（当前模型声明图片输入时预览图随结果返回；否则按返回路径打开 PNG，模型不支持图像时仍落盘并给出查看指引），确认图面可读后再走下面的复核；**交付前的图面复核走 `verify_patent_figure`**：它逐处判标号是否被线条贯穿、点划线是否被实线覆盖、两个图元是否叠压、相邻零件剖面线是否可区分、内容是否越界、字高是否低于本部署下限，以及引线是否交叉、引线角度是否过小、引线是否穿过剖面线（判据全集以工具报告项为准）——这些缺陷只在画面上看得见，属性表看不出来。调用时传 min_font_mm 与 delivery_review=true（本部署已配 `figureMinFontMm`：不传即按该下限判定，要收紧再显式传更严的值）（不传则图面词语、位图/照片、整幅框线、横向摆放这交付四项不查），并传 target_office 与 patent_type（实用新型案传 utility_model，否则照片按发明只提示、不阻断）。成文附图附件与摘要附图的拼版用 `assemble_patent_figures`（验收引用为案件级，figures 按落版顺序给出路径与图号，摘要图号给图序）。字高下限与图面字号取本部署 `patent-tools` 的 `figureMinFontMm` / `figureFontMm`（本所体例：附图页内图内文字为小四或四号；生成时按配置出图，复核按同一下限逐处判定，落版缩放后仍低于下限的图须减字或分图）。
9. 证据附录完整：法条来源（含 law_verify 的判定表与各引用的查证渠道）、对比文件路径、检索式与日期、数字计算依据、检索未覆盖领域显式列出。
10. 对立审查：需要时按「工具能力探测与降级」选路径——团队已建时交给对立审查员；否则用 `subagent_fork` 或 `subagent` 以审查员视角对交付稿攻击性评审（不清楚、不支持、超范围、缺必要技术特征）；两个子代理工具都不可用时在本会话换审查员视角自审，并按「工具缺失申报」写明独立复核未做、替代方案与结论强度。
11. HITL 放行：交付放行前用 ask_user_question 向用户确认；权利要求布局已在 plan-mode 获批（L3 强制确认点）。
12. 正式文档交付：交付文书按 patent-document-polish 走场景→模板映射，矫正（术语/法条引用/数字/编号/称谓）与美化（模板/品牌/A4）已完成、渲染成功（PDF 失败时 HTML 存在并如实说明）；docx 交付额外确认由 md 起草转换而来、修订以 tracked changes 呈现、输入原件未被改动。
13. 放行去重：文档专员的交付放行与收口确认合并为一次 ask_user_question，不重复打扰。
14. 产物与推理分离：交付件里不出现推理过程痕迹——逐步自我推演（"首先…然后…因此"式的判断过程）、内部权衡中否决且与交付无关的思路、对自身结论的复述。中间判断留在工作稿；权利要求与意见陈述直接给结论与论证，不要求"先写出推理再产出定稿"。说明书依实施细则记载的替代实施方式不属此列，按公开充分的要求照常写入。

## 工具能力探测与降级

本技能的检查项多数落在会话工具上，但工具集随部署组合、分发形态（web / desktop / app）与运行时裁剪变化；同一份技能文本按**本会话工具清单**（系统提示声明的工具）选路径，不假设某个工具一定存在。

| 工具 | 用于 | 本会话没有时 |
|---|---|---|
| `patent_teams_*` | 团队角色互评与派工 | 退回单会话，独立复核走下一行 |
| `subagent_fork` | 继承本会话上下文的对立审查 | 改用 `subagent`，把交付稿路径、待审命题与审查员视角写进它的任务文本（它不继承本会话） |
| `subagent` | 全新上下文的独立复核 | 两个子代理工具都没有时，在本会话换审查员视角逐条攻击（不清楚、不支持、超范围、缺必要技术特征），并按「工具缺失申报」留痕 |
| `present` | 客户端文件交付卡片 | 本模式默认不挂载：在答复里直接给交付件路径、校验结论与要点；正式件仍走 `render_patent_document` / `build_patent_filing`，不以缺卡片为由拒绝交付 |
| cnlaw MCP（`mcp__cnlaw__*`） | 法条核验的第二通道（检查项 2） | 退回 `patent_case_search` / `web_fetch` 打开原文或 `99-知识库/` 基线核验并记录渠道；按「工具缺失申报」写明未用 cnlaw 核验 |

探测只决定走哪条路径，不降低判定标准：走同会话自审的门禁项，仍要给出与独立复核相同的逐条结论。依赖第二人复核的纪律同样走本表：误报驳回与图面争议找不到第二人时，不得记为已复核，按「工具缺失申报」登记该条未复核并交用户裁决，其余 findings 仍须逐条处置。

### 工具缺失申报

门禁项因工具缺失未做时，交付报告必须逐项写明，不得删除该项、不得写成已通过：

`未做：<门禁项>｜原因：工具缺失 <tool>｜替代：<实际执行的核对>｜结论强度：<强/中/弱与理由>`

例：`未做：第二人独立复核｜原因：工具缺失 subagent_fork、subagent｜替代：同会话换审查员视角逐条重审（记录见「对立审查」节）｜结论强度：中，单人复核`

`rule_check`、`law_verify`、`patent_workflow_run` 与渲染前置门禁是 fail-closed 执行点：工具缺失不是绕过理由，按其自身的回退通道补证；补不上就停止交付并报告缺哪一步。

## 流程

按顺序逐项核查 → 记录不满足项 → 打回补证 → 补证后重新过门禁 → 放行前 ask_user_question 确认 → 用户确认才交付。法条/证据/数字项已由 patent-fact-check 执行时，此处仅核对结论与留痕，不重复执行。工具缺失按「工具能力探测与降级」执行并申报，不得静默跳过。

## 免责声明模板

"本分析由 AI 辅助生成，不构成正式法律意见。专利申请和专利性判断应由具备资质的专利代理人或专利律师确认。"
