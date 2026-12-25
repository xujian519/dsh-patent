# 专利作业流水线方法论

本文档从 DeepSeek Harness `packages/patent/patent-workflow` 的 8 个内置 workflow 清单（manifests.ts）提炼，把每条流水线的阶段编排转写为可手工执行的分析步骤。原流水线的自动化能力（状态机、HITL 审批、证据台账、规则门禁）在 Kimi Work 中以「人工按阶段执行 + 质量闸门自查」方式落地。

通用原则（源自原平台证据与规则引擎约定）：

- 每个对比文件引用必须落到具体段落、附图或实施例，并说明该处技术手段的实际作用。
- 检索阶段产出证据片段（evidence ledger），后续结论必须能回指到证据来源。
- 产出前过质量闸门（见 SKILL.md 第 4 节）；A33 修改超范围、A26.3 充分公开、A26.4 清楚/支持、A31.1 单一性是四大常驻检查项。
- 分析报告末尾列出 legal gaps（法律缺口清单），明确哪些结论依赖未核实假设。

## 1. 新颖性分析（patent_novelty_v1，专利新颖性分析）

阶段链：`parse → search → conflicting_application → compare → numeric_range → conclude → legal_gaps → 人工复核`

1. **parse**：解析权利要求书，拆分特征编号（用 scripts/claim_chart.py 生成 `1a/1b/…` 骨架）。
2. **search**：用关键词（上位/下位/同义词）检索现有技术，固化证据片段。
3. **conflicting_application**：排查抵触申请（申请在先公开在后的中国申请）。
4. **compare**：逐特征单独比对（范式 06：单独对比原则），每个特征判定公开/未公开，落证据位置。
5. **numeric_range**：数值范围特征专项——数值重叠即破坏新颖性。
6. **conclude**：权利要求逐项给出新颖性结论；只有全部特征被单篇现有技术公开才丧失新颖性。

## 2. 创造性分析（patent_inventiveness_v1，专利创造性分析）

阶段链：`parse → search → closest → diff → problem_check → hint → secondary → conclude → legal_gaps → 人工复核`

1. **closest**：确定最接近的现有技术（通常与审查员认定一致，可争议）。
2. **diff**：找区别特征（必须是权利要求明确记载的特征）。
3. **problem_check**：基于区别特征的技术效果，重新确定**实际解决的技术问题**（可与申请文件声称不同，审查指南允许）。
4. **hint**：技术启示判断——三种情形：公知常识；同一对比文件其他部分且作用相同；另一对比文件且作用相同。**比较的是技术手段的实际作用，不是文件声称的目的**。
5. **secondary**：辅助判断因素（预料不到的技术效果、商业成功），只补强三步法结论，不替代三步法；同时避免事后诸葛亮。
6. **conclude**：按范式 05 的三步法 + 补强结构成文。

## 3. 技术交底书披露分析（patent_disclosure_v1，撰写主流程）

阶段链：`preprocess → extract_problem / extract_features / extract_effects（并行）→ merge（PFIE 四元组：问题↔发明认知↔特征↔效果，带父子层级）→ groundedness → consistency → generate_keywords → search → prior_art_filter → novelty → citation_check → report → claim_strategy → draft_claims → spec_check → enablement_report → claim_breadth → slop_clean → draft_review → revision_ledger → legal_gaps → draft_quality → 人工复核`

要点：

- **PFIE 提取**：先从交底书提取问题、特征、效果三类要素并融合成带层级的四元组；groundedness 检查每个要素有交底书原文锚点，consistency 检查特征-效果因果自洽。
- **claim_strategy 先于撰写**：每个必要/可选特征都挂交底书原文摘录（锚点核验）；从属树从权利要求 2 起连续编号；prior_art_ref 必须已出现在新颖性结论或过滤后的现有技术中。锚点缺失或文档编号虚构即失败。
- **draft_claims**：独权 + 从属树分层（范式 02）；从属权项只能重排或补充命名了可选特征编号的特征；任何 lint 错误（引用基础错误、多项引用多项等）否决整轮。
- **draft_specification**（说明书撰写）：交底书有的句子才能写，没有的句子一律不写；每个引用交底书特征的实施例块控制在约 1500 字可见字符内。
- **draft_review**：审查员视角复核，只读说明书、权利要求草稿、PFIE 与现有技术，按 A26.3、A26.4（支持/清楚）、A31.1、A33 出结构化争议项；可执行争议回修对应阶段（充分公开/支持回 draft_specification，清楚回 draft_claims，单一性回 claim_strategy），最多三轮。
- **A33 修改余地**：独权缺少交底书支撑的结构等同、步骤替换或数值上下界替代方案时记警告（范式 13）。

## 4. 可专利性检索与权利要求布局（patent_patentability_v1）

阶段链：`parse → search → claim-chart → draft → spec_check → legal_gaps → 人工复核`

在检索基础上直接产出权利要求布局草稿 + 支持性检查，适合「交底书 → 申请策略」的一站式评估。

## 5. 审查意见答复（patent_oa_response_v1）

阶段链：`parse → claim-chart → response-plan → adversary-model → draft → tighten → slop_gate → adversary-review → response_check → amendment_basis → claim_lint → response_ledger → legal_gaps → 人工复核`

1. **parse + claim-chart**：解析通知书，按驳回理由重建审查逻辑，对涉及的权利要求做特征对照表。
2. **response-plan**：逐条答复策略——陈述意见 / 修改 / 组合，修改必须挂 A33 依据（amendment_basis 专项核查）。
3. **adversary-model**：模拟审查员对答复再攻击，先自我压力测试再成文。
4. **draft**：起草意见陈述书（体例见 examples/意见陈述书-一通答复-弹簧案.md）；创造性用范式 05，新颖性用范式 06，清楚性/支持用范式 07。
5. **tighten → slop_gate**：压缩套话，去除无信息量的官样文字。
6. **adversary-review + response_check**：第二轮对立审查 + 答复自检（是否真回应了通知书每一项、引用是否落位）。
7. **claim_lint**：修改后的权利要求书过引用基础等 lint。

## 6. 无效宣告分析（patent_invalidation_v1）

阶段链：`parse → grounds → admissibility → claim-chart → novelty → inventiveness → evidence-check → citation-check → draft → slop_gate → legal_gaps → 人工复核`

- **grounds**：理无效理由表（法条 × 证据 × 特征范围）。
- **admissibility**：受理门槛自查——请求期限、理由引用规范、一事不再理、主体资格。
- **novelty / inventiveness**：按权利要求逐项做新颖性、创造性分析（同流水线 1、2 的方法，立场反过来用）。
- **evidence-check / citation-check**：证据链与引用落位核验。
- **draft**：撰写无效请求书正文（理由 + 证据清单 + 特征对照表一体）。

## 7. 复审答复（patent_reexamination_v1）

与无效共用阶段构建，差异点：理由表用复审理由表（多一项专利法第 2 条第 3 款实用新型客体驳回理由，发明/实用新型主体分开报告），特征对照表用复审模式；前置程序 admissibility 同样先于请求文本。A33 核查需要把修改后权利要求作为独立输入（程序性表述如「删除权利要求 3」不能被读成新技术特征）。

## 8. 侵权比对分析（patent_infringement_v1）

阶段链：`parse → claim-chart → coverage → report → legal_gaps → 人工复核`

- **claim-chart**：专利权利要求特征拆分（`1a/1b/…`），被控产品/方法按相同编号逐项比对，判定相同/等同/缺失。
- **coverage**：逐项覆盖结论汇总；全面覆盖原则 + 等同原则（手段-功能-效果三一致）逐项论证。
- **report**：侵权分析报告，含权利要求对照表 + 覆盖结论 + 法律缺口清单。

特征对照表的具体格式规范见 references/claim-chart-guide.md。
