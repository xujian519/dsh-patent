/**
 * src/patent/workflow — 内置 manifest 数据（9 个 + 目录）。
 *
 * 纯数据常量，零执行依赖。类型契约（WorkflowManifest）来自 dsh-patent-core。
 *
 * 收口（未声明 atom）阶段一律用 `consumes` 列出其数据依赖的上游阶段：阶段描述与 guidance
 * 都不携带上游产出，未声明即读不到（如三步法第二步须看到第一步选定的最接近现有技术）。
 * 无效宣告与复审共用 `buildContestedManifest`：阶段骨架相同，程序口径（理由表、图表模式）
 * 由选项给定。
 */

import { OA_RESPONSE_DRAFT_BUDGET } from '@deepseek-ai/dsh-patent-core'
import type { ChartMode, GroundProgram, WorkflowManifest, WorkflowStage } from '@deepseek-ai/dsh-patent-core'

/** 审查意见答复正文的篇幅预算由 `patent-core` 持有，工作流与成文共用同一份定标。 */
export { OA_RESPONSE_DRAFT_BUDGET }

/** 现有技术时间基准阶段：新颖性、披露与可专利性工作流共用。 */
const TIME_BASELINE_STAGE: WorkflowStage = {
  id: 'time_baseline',
  strategy: 'chain',
  description: '确定现有技术时间基准（申请日与优先权日较早者，A22.5/A29）',
  atom: 'time-baseline',
}

/**
 * 争议粗定位阶段：放在 parse 之前，只收集候选法条与涉及权项，让后续解析带
 * 争议过滤器。确定性原子，不调用模型。
 */
const DISPUTE_FRAMING_STAGE: WorkflowStage = {
  id: 'dispute-framing',
  strategy: 'chain',
  description: '争议粗定位（确定性）：从程序文书/已解析通知书/程序理由收集候选法条与涉及权项，不判断实体结论',
  atom: 'dispute-framing',
}

/**
 * 争议定位修正阶段：时间基准或程序理由确定后标注时间依据。原子阶段直接读共享
 * state（`reference_date` / `grounds`），不声明 `consumes`；阶段顺序保证依赖已产出。
 * @returns 修正阶段定义。
 */
function disputeFramingRefineStage(): WorkflowStage {
  return {
    id: 'dispute-framing-refine',
    strategy: 'chain',
    description: '争议定位修正（确定性）：读取已确定的时间基准/程序理由，标注候选法条的时间依据，不改写已锁定的时间基准',
    atom: 'dispute-framing-refine',
  }
}

/** 可专利客体筛查阶段：披露与可专利性工作流共用。 */
const ELIGIBILITY_STAGE: WorkflowStage = {
  id: 'eligibility',
  strategy: 'chain',
  description: '可专利客体筛查（A2/A5/A25）：纯智力活动规则、疾病诊断治疗方法、动植物品种与核变换客体',
  atom: 'eligibility',
}

/** 检索关键词阶段：新颖性、创造性与可专利性的原子检索取检索词，审查意见答复取检索策略。 */
const SEARCH_KEYWORDS_STAGE: WorkflowStage = {
  id: 'generate_keywords',
  strategy: 'chain',
  description: '生成检索关键词（上位/下位/同义词）',
  atom: 'keywords',
}

/** 公开日过滤阶段：新颖性、创造性与可专利性共用。 */
const PRIOR_ART_FILTER_STAGE: WorkflowStage = {
  id: 'prior_art_filter',
  strategy: 'chain',
  description: '按公开日过滤检索结果（A22.5）；A24 宽限期内的首次公开不构成现有技术',
  atom: 'prior-art-filter',
}

/**
 * 附图分析阶段：披露与可专利性共用。sub_agent 逐图调用 `analyze_patent_figure`，
 * 输出 JSON 数组或 `[SKIP] 原因`；随后的确定性原子把文本收口到 `figure_analysis`。
 */
const FIGURE_ANALYSIS_STAGES: readonly WorkflowStage[] = [
  {
    id: 'figure_analysis',
    strategy: 'sub_agent',
    description: '逐图分析附图（调用 analyze_patent_figure），输出 {figureNumber, usable, components:[{refNumber}]} 的 JSON 数组；无附图或视觉能力不可用时只输出 [SKIP] 原因',
    guidance: [
      '读取 state.figure_files（附图路径数组）。为空时只输出 `[SKIP] 无附图`，不得编造分析结果。',
      '对每张附图调用 `analyze_patent_figure`，参数为 `image_path`；输入是 SVG 时先栅格化为 PNG 再调用。逐图记录 figureNumber（1 起）、usable 与 components[].refNumber。',
      '只输出 JSON 数组本身，不要 Markdown 代码块、解释或前后缀。',
      '工具报 model_cannot_accept_image（当前模型不支持图像输入）时，只输出 `[SKIP] 视觉能力不可用`。',
    ].join('\n'),
  },
  {
    id: 'figure_analysis_parse',
    strategy: 'chain',
    description: '附图分析结果收口（确定性）：按 JSON Schema 校验上一步的数组输出并写入 figure_analysis；schema 不匹配即降级，工作流按默认 requireAllSteps 判未完成；无附图/未产出/视觉不可用时写 figure_analysis_skipped',
    atom: 'figure-analysis',
    params: { source_key: 'figure_analysis' },
  },
]

/** 说明书草案阶段：披露与可专利性共用，为 spec-check 的 spec 模式提供五部分文本。 */
const DRAFT_SPECIFICATION_STAGE: WorkflowStage = {
  id: 'draft_specification',
  strategy: 'chain',
  description: '生成五部分说明书草案（技术领域/背景技术/发明内容/附图说明/具体实施方式，确定性）：具体实施方式按实施例标题分块，复核每块原文锚点并标注特征编号与附图标记；摘录未命中原文、有特征表却未命中特征、或有附图标记表却未命中标记的块整块丢弃，标题前的总述段除外；交底原文中已写明的三条替代抄入实施例索引，定位不到的记缺口且不补写',
  atom: 'draft-specification',
}

/** 引用真实性校验阶段：新颖性与创造性共用。 */
const CITATION_CHECK_STAGE: WorkflowStage = {
  id: 'citation_check',
  strategy: 'chain',
  description: '引用真实性校验（确定性）：结论引用的 D 标号/专利号须出现在过滤后的现有技术中',
  atom: 'citation-check',
}

/**
 * Revision of 《专利审查指南》 the built-in manifests target. Keep it equal to
 * `revision` in `packages/patent/patent-law/assets/law/cn-examination-guidelines.yaml`;
 * a deployment running a different shipped asset sets the patent-tools plugin's
 * `guidelineRevision` to that asset's revision so the mismatch fails at load.
 */
export const SHIPPED_GUIDELINE_REVISION = '2023 年修订版（2024-01-20 施行）'

/**
 * 内置：专利新颖性分析 manifest（镜像 Mady patent_novelty.yaml 与 novelty_chain 模板）。
 */
export const patentNoveltyManifest: WorkflowManifest = {
  id: 'patent_novelty_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '专利新颖性分析',
  caseType: 'novelty_search',
  stages: [
    DISPUTE_FRAMING_STAGE,
    {
      id: 'parse',
      strategy: 'chain',
      description: '解析技术交底书，提取技术特征（按争议粗定位只提取相关事实）',
      consumes: ['dispute-framing'],
    },
    TIME_BASELINE_STAGE,
    disputeFramingRefineStage(),
    SEARCH_KEYWORDS_STAGE,
    {
      id: 'search',
      strategy: 'react',
      description: '检索现有技术文献',
      atom: 'search',
    },
    PRIOR_ART_FILTER_STAGE,
    {
      id: 'conflicting_application',
      strategy: 'chain',
      description: '排查抵触申请（A22.2 第二句：申请日以前提出、申请日以后公布、同样的发明或者实用新型）',
      atom: 'conflicting-application',
    },
    {
      id: 'compare',
      strategy: 'chain',
      description: '逐项对比技术特征与现有技术（单独对比原则）',
      consumes: ['dispute-framing-refine', 'parse', 'time_baseline', 'search', 'prior_art_filter'],
    },
    {
      id: 'numeric_range',
      strategy: 'chain',
      description: '数值范围专项核验（指南第二部分第三章：重叠或共同端点破坏新颖性）',
      atom: 'numeric-range',
    },
    {
      id: 'conclude',
      strategy: 'chain',
      description: '生成新颖性分析结论（附置信度）',
      consumes: ['dispute-framing-refine', 'time_baseline', 'search', 'prior_art_filter', 'compare', 'conflicting_application', 'numeric_range'],
    },
    CITATION_CHECK_STAGE,
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总：时间基准、抵触申请与新颖性结论对应法条的通过/未通过/未评估状态',
      atom: 'legal-gaps',
      params: { profile: 'novelty' },
    },
    {
      id: 'approval',
      strategy: 'chain',
      description: '人工确认分析结论',
      atom: 'approval-gate',
      params: { review_context: '新颖性分析结论需人工确认后方可交付', review_keys: ['conclude'] },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 2 },
}

/**
 * 带特征编号的实施例块的可见字符预算。披露链 `slop_clean` 按块使用，不按整篇说明书使用。
 *
 * 1500 是初版标定值，尚未按交底语料的篇幅分布调整。要改只改这里。
 */
export const EMBODIMENT_FEATURE_BLOCK_CHAR_BUDGET = 1500

/**
 * 内置：技术交底书披露分析 manifest（移植 Mady disclosure/graph.go 的 PFIE 管线）。
 */
export const patentDisclosureManifest: WorkflowManifest = {
  id: 'patent_disclosure_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '技术交底书披露分析',
  caseType: 'disclosure_analysis',
  stages: [
    { id: 'preprocess', strategy: 'chain', description: '预处理技术交底书，分段与去噪' },
    ELIGIBILITY_STAGE,
    {
      id: 'extract_problem',
      strategy: 'sub_agent',
      description: '一次性提取待解决的技术问题、对应的发明认知及其上下位归属（配对输出）',
      atom: 'extract',
      params: {
        extraction_type: '提取待解决的技术问题并提炼对应的发明认知',
        output_mode: 'problem_insight',
      },
    },
    {
      id: 'extract_features',
      strategy: 'sub_agent',
      description: '提取技术特征',
      atom: 'extract',
      params: { extraction_type: '提取技术特征（严格输出 features 数组）', output_key: 'features' },
    },
    {
      id: 'extract_effects',
      strategy: 'sub_agent',
      description: '提取技术效果',
      atom: 'extract',
      params: { extraction_type: '提取技术效果（严格输出 effects 数组）', output_key: 'effects' },
    },
    { id: 'merge', strategy: 'chain', description: '融合 PFIE 四元组（问题↔发明认知↔特征↔效果，带父子层级）', atom: 'merge' },
    {
      id: 'groundedness',
      strategy: 'chain',
      description: '评估提取特征在原文中的依据（低分特征反馈）',
      atom: 'groundedness',
    },
    {
      id: 'consistency',
      strategy: 'chain',
      description: 'PFIE 一致性检查（问题与发明认知均有本组或子组特征承接、问题表述未绑定解决手段、上位构思已提炼发明认知）',
      atom: 'pfe-consistency',
      retry: {
        whenOutputMatches: '不一致|矛盾|缺少|孤立',
        rewindTo: 'extract_problem',
        maxRetries: 1,
      },
    },
    { id: 'generate_keywords', strategy: 'chain', description: '生成检索关键词（上位/下位/同义词）', atom: 'keywords' },
    TIME_BASELINE_STAGE,
    { id: 'search', strategy: 'react', description: '检索现有技术文献（证据片段注入新颖性评估）', atom: 'search' },
    {
      id: 'prior_art_filter',
      strategy: 'chain',
      description: '按公开日过滤检索结果（A22.5；A24 宽限期内的首次公开不破坏新颖性）',
      atom: 'prior-art-filter',
    },
    {
      id: 'novelty',
      strategy: 'chain',
      description: '逐特征新颖性初判（单独对比原则 + 证据引用）',
      atom: 'novelty',
    },
    {
      id: 'citation_check',
      strategy: 'chain',
      description: '引用真实性校验（确定性）：新颖性结论引用的 D 标号/专利号须出现在检索结果中',
      atom: 'citation-check',
    },
    {
      id: 'report',
      strategy: 'chain',
      description: '生成披露分析报告（创新点/保护建议）',
      consumes: ['merge', 'novelty', 'citation_check', 'eligibility'],
    },
    {
      id: 'claim_strategy',
      strategy: 'chain',
      description: '权利要求策略：必要/可选特征与原文锚点、多路从权树、最接近现有技术编号（不进交付正文）',
      atom: 'claim-strategy',
    },
    {
      id: 'draft_claims',
      strategy: 'chain',
      description: '按策略表确定性渲染权利要求草稿（独权+多路从权），从权专员只重排或补充带可选特征编号的从权',
      atom: 'draft-claims',
    },
    ...FIGURE_ANALYSIS_STAGES,
    DRAFT_SPECIFICATION_STAGE,
    {
      id: 'spec_check',
      strategy: 'chain',
      description: '说明书与权利要求合规检查（A26.3/A26.4）：五部分章节、充分公开与权项特征支持',
      atom: 'spec-check',
      params: { mode: 'spec', text_key: 'specification', claims_key: 'claims_draft' },
    },
    {
      id: 'figure_consistency',
      strategy: 'chain',
      description: '附图标记双向一致性（确定性）：正文标号须在附图标记表登记，标记表标号须在正文出现；图号须连续、按顺序且不超出附图说明与声明的附图数量',
      atom: 'figure-consistency',
    },
    {
      id: 'enablement_report',
      strategy: 'chain',
      description: '充分公开实体判定（A26.3）：逐独权特征在说明书中定位实施例摘录，并复核原文锚点',
      atom: 'enablement-report',
    },
    {
      id: 'claim_breadth',
      strategy: 'chain',
      description: '概括范围实体判定（A26.4，warn 级）：逐条列出上位概括，复核说明书支撑摘录的原文锚点与并列下位效果',
      atom: 'claim-breadth',
    },
    {
      id: 'slop_clean',
      // 披露链的权利要求由 `draft_claims` 确定性渲染，文件格式（"其特征在于"、分号特征串）
      // 本身就会让面向意见陈述书的 directness/evidence 维度失分，回退重跑同一份策略表也
      // 不会改分；因此这里评说明书正文，未通过只报告，不阻断交付（由 rubric 的 26.3/26.4
      // 维度承担质量判定）。
      strategy: 'chain',
      description: '反套话评分门（说明书正文，warn 级：未通过只报告，确定性撰写不重跑；带特征编号的实施例块另按可见字符预算计篇幅，绝对化套话仍计入全文评分）',
      atom: 'slop-gate',
      params: { text_keys: ['specification'], embodiment_char_budget: EMBODIMENT_FEATURE_BLOCK_CHAR_BUDGET },
    },
    {
      id: 'draft_review',
      strategy: 'chain',
      description: '撰写链换位审查：只读说明书、权利要求、PFIE 特征与检索文献，按 26.3/26.4/清楚性/单一性/33 条列出争议点，可执行项按类别回退到说明书、权项或策略阶段（最多三轮，每轮逐条复核上轮未销账条目，之后交人工复核）',
      atom: 'draft-review',
      retry: {
        whenRevisionRequested: true,
        // 未命中路由的信号与新增类别回落到说明书：正文是审查发现问题时最常见的
        // 补齐位置，重做说明书也会重新生成依赖它的检查。
        rewindTo: 'draft_specification',
        routes: {
          'draft-review:enablement': 'draft_specification',
          'draft-review:support': 'draft_specification',
          'draft-review:amendment': 'draft_specification',
          'draft-review:clarity': 'draft_claims',
          'draft-review:unity': 'claim_strategy',
        },
        maxRetries: 3,
      },
    },
    {
      // 修订账本紧跟 draft_review：审查回退循环收敛（通过或穷尽）后立即对账一次，
      // 把各轮争议点按稳定 finding id 折叠成销账清单，供 legal_gaps 与人工复核引用。
      // 本阶段不调用模型，也不声明 retry——回退所有权属于 draft_review 的类别级信号。
      id: 'revision_ledger',
      strategy: 'chain',
      description: '修订逐条对账（确定性）：按稳定 finding id 折叠 draft-review 各轮争议点，输出首轮/末轮销账矩阵与仍存在、新增条目',
      atom: 'revision-ledger',
    },
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总：客体、时间基准、宽限期、新颖性、权利要求支持与充分公开对应法条的覆盖状态；33 条替代未在交底原文定位时只警告，不回退',
      atom: 'legal-gaps',
      params: { profile: 'disclosure' },
      // 未评估项反哺采集：回退到提取链重新抽取，最多一轮（legal_gaps 共执行两次）。
      // 检索覆盖度未评估是检索阶段的缺口，单独路由回 search 补检；其余缺口仍走提取链。
      retry: {
        whenRevisionRequested: true,
        rewindTo: 'extract_problem',
        routes: { 'search-coverage': 'search' },
        maxRetries: 1,
      },
    },
    {
      // 质量账本在 legal_gaps 之后、审批门之前：把五门已写出的判定折叠成矩阵与
      // 0–100 标量，人工复核时一眼看到哪些门未过或未评估。本阶段不调用模型、
      // 不声明 retry——各门的回退归各自的阶段所有者；legal_gaps 反哺回退后
      // 本阶段会随下游重跑，标量反映重跑后的判定。
      id: 'draft_quality',
      strategy: 'chain',
      description: '稿件质量账本（确定性）：形式合规、充分公开、概括支撑、修订销账、法条缺口五门逐条判定与 0–100 标量，缺信号判未评估不并入通过',
      atom: 'draft-quality-ledger',
    },
    {
      // 审批门放在反哺回路之后：legal_gaps 回退会重做报告、权利要求与说明书，
      // 门若在上游，回退就会绕过人工复核。manifest 校验禁止回退跨过审批门。
      // 复核上下文由 draft-claims 写入（含特征表、从权树与权利要求草稿），
      // 因此本阶段不用静态 params 覆盖 review_context；review_keys 只点名
      // 现场取用户决策时要展示的产出，与上下文来源无关。
      id: 'review_gate',
      strategy: 'chain',
      description: '人工复核披露分析报告、权利要求特征表/从权树、说明书草案与替代实施方式索引（中断等待确认）',
      atom: 'approval-gate',
      params: { review_keys: ['draft_claims', 'specification', 'amendment_reserve_report'] },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 2 },
}

/**
 * 内置：专利创造性分析 manifest（专利法 A22.3，三步法）。
 */
export const patentInventivenessManifest: WorkflowManifest = {
  id: 'patent_inventiveness_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '专利创造性分析',
  caseType: 'inventiveness_analysis',
  stages: [
    DISPUTE_FRAMING_STAGE,
    {
      id: 'parse',
      strategy: 'chain',
      description: '解析权利要求/技术方案，构建所属领域技术人员画像，确定申请日/优先权日时间基准（按争议粗定位只提取相关事实）',
      consumes: ['dispute-framing'],
    },
    TIME_BASELINE_STAGE,
    disputeFramingRefineStage(),
    SEARCH_KEYWORDS_STAGE,
    {
      id: 'search',
      strategy: 'react',
      description: '检索现有技术文献，筛选最接近现有技术候选（技术领域→技术问题→发明构思）',
      atom: 'search',
    },
    PRIOR_ART_FILTER_STAGE,
    {
      id: 'closest',
      strategy: 'chain',
      description: '三步法 Step1：确定最接近的现有技术（候选多时逐个试判）',
      consumes: ['dispute-framing-refine', 'parse', 'time_baseline', 'search', 'prior_art_filter'],
      guidance:
        '边界条件：现有技术证据缺失时，基于技术领域与权利要求主题推断合理的最接近现有技术作为对比基准，并明示其公开了哪些特征；不得仅凭方案复杂或参数特殊直接断定具备创造性——已知手段的简单变体且无预料不到效果时，倾向不具备创造性。',
    },
    {
      id: 'claim-chart',
      strategy: 'chain',
      description: '权利要求要素级映射到检索得到的对比文件（mode=patentability；目标自动取过滤后的检索命中）',
      atom: 'claim-chart',
      params: { chart_mode: 'patentability' },
    },
    {
      id: 'diff',
      strategy: 'chain',
      description: '三步法 Step2：实质对比确定区别技术特征，客观确定实际解决的技术问题（不得包含解决手段）',
      consumes: ['closest', 'claim-chart#rows'],
      guidance: [
        '实际解决的技术问题基于区别特征的客观作用重新确定，区别于说明书记载的发明目的；技术问题不得是区别特征本身，也不得包含对该特征的指引。',
        '区别特征以 claim-chart 的要素映射结论行为起点：在最接近现有技术（closest 阶段点名的那一篇）上 mapping 为 not-found 或 partial 的要素是区别特征的候选；对照表判为 literal 或 anticipation 的要素不得再写成区别特征。needs-evidence 行先补证据，不得据缺口直接认定区别特征。',
      ].join('\n'),
    },
    {
      id: 'problem_check',
      strategy: 'chain',
      description: '校验实际解决的技术问题（A22.3 第二步：不得写成区别特征自身或包含解决手段）',
      atom: 'problem-check',
    },
    {
      id: 'hint',
      strategy: 'chain',
      description: '三步法 Step3：技术启示判断（改进动机/结合启示/公知常识/发明构思/逻辑推理与有限试验）',
      consumes: ['diff', 'problem_check'],
      guidance:
        '边界条件：①软件/算法/网络方案——区别特征仅为已知逻辑或流程的简单重组且无显著技术效果，或对标准协议的非标准修改但未克服技术障碍时，倾向不具备创造性；不得把非标准或看似复杂的配置误认为创造性特征。②组合方案——依次判断：区别特征是否属于公知常识、本领域技术人员是否有动机将其结合到最接近现有技术、是否存在阻止结合的相反教导；存在相反教导或结合并非显而易见时，倾向具备创造性。',
    },
    {
      id: 'secondary',
      strategy: 'chain',
      description: '辅助判断因素复核（预料不到的技术效果/长期渴望难题/克服技术偏见/商业成功）',
      consumes: ['diff'],
    },
    {
      id: 'conclude',
      strategy: 'chain',
      description: '生成创造性结论（高/中/低/无，附置信度）+ 反事后诸葛亮自检',
      consumes: ['dispute-framing-refine', 'diff', 'problem_check', 'hint', 'secondary', 'prior_art_filter'],
    },
    CITATION_CHECK_STAGE,
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总：技术问题确定与创造性结论对应法条的通过/未通过/未评估状态',
      atom: 'legal-gaps',
      params: { profile: 'inventiveness' },
    },
    {
      id: 'approval',
      strategy: 'chain',
      description: '人工确认分析结论（HITL）',
      atom: 'approval-gate',
      params: { review_context: '创造性分析结论需人工确认后方可交付', review_keys: ['conclude'] },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 2 },
}

/**
 * 内置：可专利性检索与布局 manifest（撰写场景）。
 */
export const patentPatentabilityManifest: WorkflowManifest = {
  id: 'patent_patentability_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '可专利性检索与权利要求布局',
  caseType: 'novelty_search',
  stages: [
    DISPUTE_FRAMING_STAGE,
    {
      id: 'parse',
      strategy: 'chain',
      description: '解析技术方案与权利要求（按争议粗定位只提取相关事实）',
      consumes: ['dispute-framing'],
    },
    TIME_BASELINE_STAGE,
    disputeFramingRefineStage(),
    ELIGIBILITY_STAGE,
    SEARCH_KEYWORDS_STAGE,
    {
      id: 'search',
      strategy: 'react',
      description: '检索现有技术文献（为 claim chart 提供对比文件）',
      atom: 'search',
    },
    PRIOR_ART_FILTER_STAGE,
    {
      id: 'claim-chart',
      strategy: 'chain',
      description: '权利要求要素级映射到最接近现有技术（mode=patentability；未显式传 chart_targets 时取过滤后的 prior_art，派生目标无正文，只能判 not-found/needs-evidence）',
      atom: 'claim-chart',
      params: { chart_mode: 'patentability' },
    },
    {
      id: 'draft',
      strategy: 'chain',
      description: '基于区别特征布局权利要求（规避 D1）（原子路径不支持，收口模式）',
      consumes: ['dispute-framing-refine', 'parse', 'time_baseline', 'eligibility', 'prior_art_filter', 'claim-chart'],
    },
    ...FIGURE_ANALYSIS_STAGES,
    DRAFT_SPECIFICATION_STAGE,
    {
      id: 'spec_check',
      strategy: 'chain',
      description: '说明书与权利要求合规检查（A26.3/A26.4）：五部分章节、充分公开与布局后的权项特征支持',
      atom: 'spec-check',
      params: { mode: 'spec', text_key: 'specification', claims_key: 'draft' },
    },
    {
      id: 'figure_consistency',
      strategy: 'chain',
      description: '附图标记双向一致性（确定性）：正文标号须在附图标记表登记，标记表标号须在正文出现；图号须连续、按顺序且不超出附图说明与声明的附图数量',
      atom: 'figure-consistency',
    },
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总：客体、时间基准、宽限期与权利要求支持对应法条的通过/未通过/未评估状态',
      atom: 'legal-gaps',
      params: { profile: 'patentability' },
    },
    {
      id: 'approval',
      strategy: 'chain',
      description: '人工确认权利要求布局',
      atom: 'approval-gate',
      params: { review_context: '权利要求布局需人工确认后方可交付', review_keys: ['draft', 'specification'] },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 2 },
}

/**
 * 内置：审查意见答复 manifest（OA 答复场景）。
 */
export const patentOaResponseManifest: WorkflowManifest = {
  id: 'patent_oa_response_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '审查意见答复',
  caseType: 'oa_response',
  stages: [
    DISPUTE_FRAMING_STAGE,
    {
      id: 'parse',
      strategy: 'chain',
      description: '解析审查意见通知书（确定性）：驳回类型、引用文献、涉及权项、审查员论点',
      atom: 'oa-parse',
    },
    disputeFramingRefineStage(),
    {
      id: 'claim-chart',
      strategy: 'chain',
      description: '权利要求要素级映射到审查员引用对比文件（mode=oa-response；目标由解析产出自动派生，无正文，只能判 not-found/needs-evidence）',
      atom: 'claim-chart',
      params: { chart_mode: 'oa-response' },
    },
    {
      id: 'response-plan',
      strategy: 'chain',
      description: '答复计划骨架（逐理由策略与必答段落、逐权项修改对照、缺口；确定性）',
      atom: 'response-plan',
    },
    {
      id: 'adversary-model',
      strategy: 'chain',
      description: '对立审查员模型：独立评估答复计划的薄弱环节（确定性骨架，完整版调用模型）',
      atom: 'adversary-model',
    },
    SEARCH_KEYWORDS_STAGE,
    {
      id: 'draft',
      strategy: 'chain',
      description: '撰写意见陈述书（新颖性陈述 + 三步法，消费解析摘要、对照表结论行、答复计划、对立检验报告与检索关键词）',
      // 结构化上游只取投影：对照表的格式化 JSON 有四千多字，要素原文与结论行才是撰写
      // 需要的部分，逐行引用与 pin-cite 留在 run 记录里按要素编号回指；解析结果同理，
      // 取它自己产出的中文摘要。其余四个上游是短文本，全文注入。
      consumes: ['dispute-framing-refine', 'parse#oa-summary', 'claim-chart#rows', 'response-plan', 'adversary-model', 'generate_keywords'],
      guidance: [
        '驳回类型对照表（先按解析结果定主策略，再逐类处理；多种类型并存时以最核心的驳回理由确定主策略）：',
        '- A-充分公开（专利法26.3）：说明书未清楚完整说明 → 举证实施例、实验数据与本领域可实现性',
        '- B-不清楚/不支持（26.4）：权利要求不清楚或得不到说明书支持 → 从说明书中找对应记载做支持性论证',
        '- C-新颖性（22.2）：被单篇对比文件公开 → 找出未公开的区别特征，坚持单篇单独对比',
        '- D-创造性（22.3）：现有技术组合显而易见 → 走三步法论证非显而易见性',
        '- E-修改超范围（33 条）：修改超出原说明书与权利要求书记载的范围 → 说明修改依据与直接毫无疑义的确定',
        '- F-形式缺陷：形式/格式/书写/明显错误 → 逐项更正并在答复中说明',
        '- G-未识别条款：解析未命中具体条款时不替文书定条款，按正文人工归类后答复；正文提到解析器不单列类型的理由（实用性 22.4、不授权客体 25 条或第 5 条）时同样按正文归类（实用性 → 举证工业化实施可能性；客体 → 论证构成技术方案并产生技术效果）',
        '',
        '答复方向四选一并说明理由：①纯争辩（不修改）——事实认定有误/结合无技术启示/区别特征认定错误；②修改+争辩——将从属特征并入独权即可克服；③混合策略——重写权利要求（增补区别特征/重新划界）并争辩剩余争议；④放弃答复——缺陷无法克服（如公开不充分涉及全部实施例），须明示当事人。',
        '层级说明：上游 response-plan 产出的策略表是逐项理由的机器默认——争辩／修改／未识别条款时的争辩+修改；四选一是本案层面的方向判断，两者不一致时以本案判断为准，并在意见陈述中说明理由。',
        '修订轮的权威输入：上一轮权项只能来自调用方传入的 artifacts 制品引用（形如 oa_previous_claims@digest）；有该引用才引用，禁止猜测上一轮的内容。',
        '- 有 oa_previous_claims@digest：按 response-plan 的 diff 结果陈述修改事实，逐处列出修改前文本、修改后文本与原说明书或原权利要求书的记载依据，并给出修改后（或删除无依据修改后恢复的）权利要求 1 全文；说明不了依据的修改处应当删除。',
        '- 本轮是首次答复（任务文本是第一次审查意见，不含「再审查意见」或「第…次审查意见通知书」）：按首次答复正常撰写；需要修改时依据原说明书或原权利要求书逐处写明记载位置，不因为缺少上一轮制品而放弃有依据的修改。',
        '- 本轮是修订轮（任务文本含「再审查意见」或「第…次审查意见通知书」）但没有 oa_previous_claims@digest：按「本次未修改权利要求」陈述并给出权利要求 1 全文，正文末尾单列一行「缺少上一轮交付物，修改事实未核对」；不得写「删除前次答复中的进一步限定（如有）」这类附条件表述，不得据 claims 参数的行首编号推断修改，不虚构上一轮权利要求的内容。',
        '- 不得用「如审查员认为……」把修改与不修改两种情形写进同一份答复；确实无法从材料判断时，按未修改陈述并请审查员指明具体修改处，不虚构修改内容。',
        '三步法争辩：第一步锁定最接近现有技术；第二步逐条列出区别特征，按其客观作用确定实际解决的技术问题（不得包含区别特征自身的指引）；第三步反驳结合启示与公知常识认定，强调预料不到的技术效果。',
        '检索策略：把 generate_keywords 阶段产出的关键词落到「证据与引用」一节，写成可执行的检索方案——逐组列出关键词（含上位、下位与同义词）、拟用的 IPC/CPC 分类号、拟检索的数据库，并说明每组检索要核验什么（区别特征是否属公知常识、对比文件之间是否存在结合启示）。本节只陈述检索方案，不冒充已完成的检索：未实际检索到的文献不得写成对比文件，不得编造文献号与公开日。',
        '撰写规范：论证按「事实 → 规则 → 论证」三层组织、按争点分节（新颖性／创造性／其他争点），不以通知书审查意见项号铺陈；事实只陈述、逐项编号（F1…／P1…）并注明出处（权项号／说明书节次／对比文件段落），评价一律归入论证；修改时在答复书中列出修改后权利要求全文且不得超出原记载范围（A33）；禁止编造实验数据，禁止无逻辑链的空泛断言。',
        '输出顺序：总体立场 → 本次修改（修改对照表＋修改后独立权利要求全文；未修改时写不修改的理由＋权利要求全文）→ 本案事实 → 适用规则 → 意见陈述 → 其他缺陷的处理 → 证据与引用 → 结论与请求（与 oa-response 模板八节一致）。',
        '',
        `篇幅预算（正文总量 ≤ ${OA_RESPONSE_DRAFT_BUDGET.total} 字，不含表格与权利要求全文；超预算时删内容，不是把句子压短）：`,
        `- 一、总体立场 ≤ ${OA_RESPONSE_DRAFT_BUDGET.position} 字：只说争什么、改不改、请求什么，不在此铺陈理由。`,
        `- 三、本案事实：3.1 与 3.2 各 ≤ ${OA_RESPONSE_DRAFT_BUDGET.factItems} 项，每项 ≤ ${OA_RESPONSE_DRAFT_BUDGET.factSentences} 句，只留与争点相关的特征。`,
        `- 四、适用规则：R 条 ≤ ${OA_RESPONSE_DRAFT_BUDGET.ruleItems} 条，一条一句话，只列本案论证实际用到的规则。`,
        `- 五、意见陈述：5.1 ≤ ${OA_RESPONSE_DRAFT_BUDGET.argumentNovelty} 字，5.2 ≤ ${OA_RESPONSE_DRAFT_BUDGET.argumentInventiveness} 字；5.3 ≤ ${OA_RESPONSE_DRAFT_BUDGET.otherIssues} 条，无其他争点则整节留空，不写「无」。`,
        '- 七、证据与引用：证据清单与检索方案各用表格或逐行检索式，一组一行，不逐篇复述对比文件内容。',
        `- 八、结论与请求 ≤ ${OA_RESPONSE_DRAFT_BUDGET.conclusion} 字：只写请求与依据条款，不重复论证过程。`,
        '删减三禁令：',
        '- 不复述上游产物：要素对照表的逐特征比对、答复计划的逐理由策略、对立模型的弱点清单一律不进正文；只写由它们得出的结论，需要时以「见对照表 F2」「按答复计划第 3 项」回指。',
        '- 同一结论不在三处改写：「总体立场」「论证末句」「结论与请求」各出现一次为限，后两处只写结论与请求，不换词重述理由。',
        '- 同一段原文只整段引用一次：其后以「见前述引文」或事实编号（P3、D1 段 [0042]）指代，不再重复引述。',
        '审查意见未提出的争点不设节：写一句「审查意见未就新颖性提出异议」即可，不展开、不设小节标题，对应槽位置空（例如 5.1 或第六节整节）——置空的槽位由模板折叠，不会在成品里留下空标题。',
      ].join('\n'),
    },
    {
      id: 'tighten',
      strategy: 'chain',
      description: '删减阶段（模型）：按篇幅预算删除复述、重复与无关事实，产出删减后正文与逐条删除清单；仍超预算即降级',
      atom: 'tighten',
      // 原子阶段不声明 consumes（那是链式执行器的提示词投影，原子自己读 state）；
      // 只读范围由原子契约的 inputSchema 记录：draft 与答复计划的决策段。
      params: { text_key: 'draft', plan_key: 'response-plan', char_budget: OA_RESPONSE_DRAFT_BUDGET.total },
    },
    {
      id: 'slop_gate',
      strategy: 'chain',
      description: '反套话评分门（答复正文：套话表述、结构性问题与相对篇幅预算的精简度；未通过自动带证据提示回退重写）',
      atom: 'slop-gate',
      // 判删减后的正文：门要判的是交付稿，不是删减前的原稿。回退目标仍是 draft
      // ——套话与结构问题只能靠重写解决，删减阶段只会删，改不了开头套话。
      params: { text_keys: ['draft_tightened'], char_budget: OA_RESPONSE_DRAFT_BUDGET.total },
      retry: {
        whenOutputMatches: '需修订',
        rewindTo: 'draft',
        maxRetries: 1,
      },
    },
    {
      id: 'adversary-review',
      strategy: 'chain',
      description: '换位重跑：从对立审查员视角评估最终意见陈述书的论证强度（确定性，不调用模型）',
      atom: 'adversary-review',
    },
    {
      id: 'response_check',
      strategy: 'chain',
      description: '答复合规检查（PR-OA-007/008/009：26.3 判准落位、驳回理由覆盖、未提条款引用）',
      atom: 'response-check',
      // 检的是删减后的正文：删减可能删掉驳回理由的回应，必须按交付稿判。
      // 原子读不到 `draft_tightened` 时回落到 `draft`——删减阶段降级（仍超预算）时
      // 检查不能跟着失效，否则一份超预算但漏答理由的答复会安静通过。
      params: { response_key: 'draft_tightened' },
    },
    {
      id: 'amendment_basis',
      strategy: 'chain',
      description: '修改依据检查（A33：修改后权利要求的新增技术特征须记载于原说明书或原权利要求书）',
      atom: 'amendment-basis',
    },
    {
      id: 'claim_lint',
      strategy: 'chain',
      description: '修改后权利要求形式审查（确定性）：编号连续、引用方向、多项从属引用基础；未修改权项的答复标注检查对象来源',
      atom: 'claim-lint',
    },
    {
      id: 'response_ledger',
      strategy: 'chain',
      description: '答复合规账本（确定性）：多源 finding 折叠成销账矩阵，block 级仍存在条数作为交付前检查',
      atom: 'response-ledger',
    },
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总：答复规范检查与修改依据检查对应法条的通过/未通过/未评估状态',
      atom: 'legal-gaps',
      params: { profile: 'oa-response' },
    },
    {
      id: 'approval',
      strategy: 'chain',
      description: '人工确认答复书',
      atom: 'approval-gate',
      params: { review_context: '答复书需人工确认后方可交付', review_keys: ['draft'] },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 2 },
}

/** 无效宣告与复审答复共用的阶段骨架选项。 */
type ContestedManifestOptions = {
  /** manifest id。 */
  id: string
  /** manifest 名称（进 run 摘要）。 */
  name: string
  /** 案由。 */
  caseType: string
  /** 程序中称（无效宣告 / 复审），进阶段描述与人工确认提示。 */
  label: string
  /** 理由表口径：无效宣告用无效理由表，复审用复审理由表（多一项实用新型客体缺陷）。 */
  program: GroundProgram
  /** 图表模式：决定提示词里的场景模式与落盘 chartId（同案不同模式互不覆盖）。 */
  chartMode: ChartMode
  /** `grounds` 阶段描述：两种程序的理由表不同，描述须各自点名。 */
  groundsDescription: string
  /** legal-gaps 清单：与程序一一对应，新增程序时须显式给出。 */
  legalGapProfile: 'invalidation' | 'reexamination'
  /** `draft` 阶段描述：请求书正文的文体（复审请求书／无效宣告请求书）。 */
  draftDescription: string
  /** `draft` 阶段的写作结构：两种程序的请求书骨架不同，各自给全。 */
  draftGuidance: string
}

/**
 * 构建无效宣告/复审 manifest：两种程序的阶段骨架相同，差异只在确定性阶段的程序口径。
 *
 * 共用一处阶段列表，避免两份清单各自漂移（如补了 `consumes` 只补一边）。
 * @param options - 程序口径（id、名称、案由、程序中称、理由表、图表模式、理由阶段描述）。
 * @returns 该程序的 manifest。
 */
function buildContestedManifest(options: ContestedManifestOptions): WorkflowManifest {
  return {
    id: options.id,
    guidelineRevision: SHIPPED_GUIDELINE_REVISION,
    name: options.name,
    caseType: options.caseType,
    stages: [
      DISPUTE_FRAMING_STAGE,
      {
        id: 'parse',
        strategy: 'chain',
        description: `解析${options.label}程序文书与权利要求（按争议粗定位只提取相关事实）`,
        consumes: ['dispute-framing'],
      },
      {
        id: 'grounds',
        strategy: 'chain',
        description: options.groundsDescription,
        atom: 'grounds',
        params: { ground_program: options.program },
      },
      {
        // 受理条件只依赖理由识别产出与工具入参（evidence/日期/在先决定），不依赖后续
        // 分析，因此排在 grounds 之后：根本不该受理的请求在两轮模型分析之前就被拦下，
        // 也让 citation-check 的失败不至于掩盖更根本的受理缺陷。
        id: 'admissibility',
        strategy: 'chain',
        description: `核对受理条件（确定性，${options.label}程序）：请求期限、法定理由是否被实质援引、一事不再理、主体资格`,
        atom: 'admissibility',
        // 程序口径由 program 派生，不另设参数类型：理由表与图表模式已按同一口径分派。
        params: { case_type: options.program },
      },
      disputeFramingRefineStage(),
      {
        id: 'claim-chart',
        strategy: 'chain',
        description: `权利要求要素级映射到证据组合（mode=${options.chartMode}）`,
        atom: 'claim-chart',
        params: { chart_mode: options.chartMode },
      },
      {
        id: 'novelty',
        strategy: 'chain',
        selection: { kind: 'analysis', requiresGrounds: ['novelty'] },
        description: '新颖性单独对比（单篇全覆盖）',
        consumes: ['dispute-framing-refine', 'grounds', 'claim-chart'],
        guidance: [
          '单独对比原则：一项权利要求的新颖性只能由**一篇**现有技术单独否定，不得把两篇（或多篇）的内容拼合起来认定"已公开"。',
          '判定对象是该权利要求的全部技术特征；从属权利要求的全部技术特征 = 所引用权利要求的全部技术特征 + 本权项的附加技术特征。要素级映射用 claim_chart_build（mode=invalidity / reexamination）：它的 invalidity_conclusion 按引用链并入所引用权项的全部要素后给出逐权项"单篇全覆盖成立／未全覆盖"，直接采用该结论，不得与它相反。',
          '不得以"附加技术特征已被该篇公开"为由认定从属权利要求不具备新颖性：所引用权利要求相对同一篇未全覆盖时，从属权利要求（含其全部特征）相对该篇同样未全覆盖；invalidity_conclusion 的 dependentClaimIssues 报出该形态时必须先改法条路径或补足证据。',
          '只有判定为全覆盖时才写"不具备新颖性"；未全覆盖的写"具备新颖性"并列出缺项要素，不得改写成"公开不充分""前景有限"一类己方评估。',
          '缺项要素即三步法第二步骤的区别技术特征输入，与 invalidity_conclusion 的 distinguishing 清单保持一致。',
        ].join('\n'),
      },
      {
        id: 'inventiveness',
        strategy: 'chain',
        selection: { kind: 'analysis', requiresGrounds: ['inventiveness'] },
        description: '三步法创造性分析',
        consumes: ['dispute-framing-refine', 'grounds', 'claim-chart'],
        guidance: [
          '三步法：第一步确定最接近的现有技术（以 invalidity_conclusion 的 primaryTargetId 为基准，不得中途换基准而不说明）；第二步以 distinguishing 列出的区别技术特征为输入，按该区别特征在要求保护的发明中的客观作用确定实际解决的技术问题——技术问题不得是区别特征本身，也不得包含指向该区别特征的手段；第三步判断现有技术整体上是否给出将该区别特征应用到最接近现有技术以解决其技术问题的启示（结合启示、公知常识、有限试验、逻辑推理）。',
          '区别特征只在主对比文件上提取；换用另一篇作最接近现有技术时须重跑 claim_chart_build 或说明，不得沿用上一基准的区别特征清单。',
          '从属权利要求与所引用的权利要求使用同一法条路径：所引用权利要求以 A22.3 主张的，从属权利要求以 A22.3 承接，结论写"在引用权利要求不具备创造性的基础上，权利要求 X 不具有创造性"，不得替换成以附加技术特征单独评价的另一条路径。',
          'invalidity_conclusion 检出的"仅附加特征被覆盖"形态必须在本阶段处理：或把主张改写到所引用权利要求的同一路径，或补足该篇对所引用权利要求全部特征的公开，不得回避。',
          '发明构思与公知常识的论证按"事实 → 规则 → 论证"三层组织；不以"本领域常规技术选择"这类无事实支撑的断言代替论证。',
        ].join('\n'),
      },
      {
        id: 'evidence-check',
        strategy: 'chain',
        description:
          '证据审查（形式/期限/关联性）：举证期限内提交、外文/域外证据形式完备、公开日早于现有技术截止日、与理由或权项关联',
        atom: 'evidence-check',
      },
      {
        id: 'citation-check',
        strategy: 'chain',
        description: '引用真实性校验（确定性）：新颖性/创造性结论引用的 D 标号与专利号须在证据清单中接地',
        atom: 'citation-check',
        selection: { kind: 'dependent', requiresStages: ['novelty', 'inventiveness'] },
        params: { ref_text_keys: ['novelty', 'inventiveness'] },
      },
      {
        id: 'draft',
        strategy: 'chain',
        description: options.draftDescription,
        // 结构化上游只取投影：对照表全文四千余字，撰写需要的是结论行与要素原文。
        consumes: ['dispute-framing-refine', 'parse', 'grounds', 'claim-chart#rows', 'novelty', 'inventiveness'],
        guidance: options.draftGuidance,
      },
      // 复审的 A33 修改依据检查不在本链：amendment-basis 从答复正文里提取修改后权项，
      // 而请求书正文同时承载理由与修改对照表，实测会把「权利要求 3 删除」这类程序表述
      // 读成新增技术特征、报出不存在的超范围。等有结构化的修改后权利要求输入再接。
      {
        id: 'slop_gate',
        strategy: 'chain',
        description: '反套话评分门（请求书正文；未通过只报告，不回退——请求书重写成本高于答复）',
        atom: 'slop-gate',
        params: { text_keys: ['draft'] },
      },
      {
        id: 'legal_gaps',
        strategy: 'chain',
        description: '法条缺口汇总：证据审查、新颖性与创造性理由对应法条的通过/未通过/未评估状态',
        atom: 'legal-gaps',
        params: { profile: options.legalGapProfile },
      },
      {
        id: 'approval',
        strategy: 'chain',
        description: '人工确认分析结论',
        atom: 'approval-gate',
        params: {
          review_context: `${options.label}分析结论需人工确认后方可交付`,
          review_keys: ['novelty', 'inventiveness'],
        },
      },
    ],
    validation: { requireAllSteps: true, maxRetries: 2 },
  }
}

/** 内置：无效宣告分析 manifest（请求人侧的无效理由组合或专利权人侧的答复）。 */
export const patentInvalidationManifest: WorkflowManifest = buildContestedManifest({
  id: 'patent_invalidation_v1',
  name: '无效宣告分析',
  caseType: 'invalidation_analysis',
  label: '无效宣告',
  program: 'invalidation',
  chartMode: 'invalidity',
  groundsDescription: '识别请求援引的法定理由（确定性，无效理由表）',
  legalGapProfile: 'invalidation',
  draftDescription: '撰写无效宣告请求书正文（模型）：逐项理由的四段式论证、证据结合方式与请求事项，只写实际主张的理由',
  draftGuidance: [
    '请求书结构：请求人信息与涉案专利著录项 → 无效宣告请求的范围（逐项列明被主张的权利要求、理由与证据）→ 逐项无效理由 → 证据清单与结合方式说明 → 请求事项 → 落款。',
    '每项理由必须指明所依据的证据；以结合对比主张的，须指明最接近的对比文件与结合方式（专利审查指南第四部分第三章3.3）。未被主张的理由不写入本件。',
    '逐项理由按四段式组织：法条与理由 → 被主张的权项 → 事实认定 → 证据分析 → 结论。事实只陈述并注明出处，证据分析按要素对应到对照表结论行，不复述整张对照表。',
    '证据用清单标识（D1…），正文引用与清单编号一致并逐处 pin-cite；不得编造文献号、公开日或公开内容。',
    '创造性理由按三步法组织：第二步的实际解决的技术问题不得包含指向区别技术特征本身的指引；从属权利要求与所引用权利要求使用同一法条路径，结论写「在引用权利要求不具备创造性的基础上」。',
    '结论只写逐项请求（请求宣告哪几项权利要求无效），不复述论证过程；不写入内部评估结论、风险等级、成功率分档或缺口披露。',
  ].join('\n'),
})

/**
 * 内置：复审答复 manifest（驳回复审）。
 *
 * 与无效宣告同骨架、程序口径不同：理由表取复审表（多一项实用新型客体缺陷，《专利法》
 * 第 2 条第 3 款），`grounds` 另输出专利权类型；图表模式取 `reexamination`。实用新型是否
 * 判创造性见 `notice/grounds.ts` 的口径——保留命中的创造性理由、专利权类型单独输出。
 */
export const patentReexaminationManifest: WorkflowManifest = buildContestedManifest({
  id: 'patent_reexamination_v1',
  name: '复审答复',
  caseType: 'reexamination_analysis',
  label: '复审',
  program: 'reexamination',
  chartMode: 'reexamination',
  groundsDescription: '识别驳回决定援引的理由（确定性，复审理由表含实用新型客体缺陷）',
  legalGapProfile: 'reexamination',
  draftDescription: '撰写复审请求书正文（模型）：逐条回应驳回理由、修改对照与依据、法律依据与请求事项',
  draftGuidance: [
    '请求书结构：请求人信息 → 复审请求的理由（逐条：驳回决定的理由 → 请求人的意见 → 依据）→ 修改对照表（未修改的写明未修改）→ 法律依据 → 请求事项 → 落款。',
    '复审理由必须逐条对应驳回决定援引的理由：一条驳回理由对应一节，不得合并或挑选；未针对的理由须在结论中写明保留意见并说明理由。',
    '修改应针对驳回决定指出的缺陷（专利审查指南第四部分第二章）：修改后权利要求全文写入修改对照表，并在意见中说明修改依据（法条或原申请文件的记载）；不得引入原申请文件没有记载的内容。',
    '论证按「事实 → 规则 → 论证」三层组织；事实只陈述并注明出处（权项号／说明书节次／对比文件段落），不复述对照表逐行内容。',
    '引用对比文件用证据清单的 D 标号，不得编造文献号或公开日；结论与请求事项呼应，不重复论证过程。',
  ].join('\n'),
})

/**
 * 内置：侵权比对 manifest（侵权场景）。
 */
export const patentInfringementManifest: WorkflowManifest = {
  id: 'patent_infringement_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '侵权比对分析',
  caseType: 'infringement_analysis',
  stages: [
    DISPUTE_FRAMING_STAGE,
    {
      id: 'parse',
      strategy: 'chain',
      description: '解析权利要求与被控产品材料（按争议粗定位只提取相关事实）',
      consumes: ['dispute-framing'],
    },
    disputeFramingRefineStage(),
    {
      id: 'claim-chart',
      strategy: 'chain',
      description: '权利要求要素级映射到被控产品（mode=infringement，支持等同 doe 行）',
      atom: 'claim-chart',
      params: { chart_mode: 'infringement' },
    },
    {
      id: 'coverage',
      strategy: 'chain',
      description: '全面覆盖与等同一致性核验（确定性）：逐被控产品逐权项判定、整体取覆盖最佳权项 + 等同未认定清单',
      atom: 'coverage',
    },
    {
      id: 'report',
      strategy: 'chain',
      description: '生成侵权比对报告（全面覆盖 + 等同 + 现有技术抗辩）',
      consumes: ['dispute-framing-refine', 'parse', 'claim-chart', 'coverage'],
      guidance: [
        '报告结构：权利要求解释与保护范围界定 → 逐项特征比对表 → 全面覆盖判断 → 等同分析（仅在有差异特征时）→ 结论。',
        '等同按手段-功能-效果三要素逐项检验，并核查三项限制：①禁止反悔——审查历史中放弃的内容不得以等同重新纳入；②捐献规则——说明书有记载但未写入权利要求的方案视为捐献；③现有技术抗辩成立时不构成侵权。',
        '方法专利从严：步骤顺序变化或触发条件不同往往导致手段或效果实质不同；省略特征致技术效果实质变化的不认定等同。',
        '结论必须包含风险等级（高/中/低）与置信度；风险等级只能引用确定性结论（coverage 阶段的全面覆盖/等同矛盾、claim_chart_build 的 risk 评分），本 run 的输入没有评分事实时写明"未计算风险等级"，不得自行编造等级。',
      ].join('\n'),
    },
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总：保护范围、全面覆盖与现有技术抗辩对应法条的通过/未通过/未评估状态',
      atom: 'legal-gaps',
      params: { profile: 'infringement' },
    },
    {
      id: 'approval',
      strategy: 'chain',
      description: '人工确认比对结论',
      atom: 'approval-gate',
      params: { review_context: '侵权比对结论需人工确认后方可交付', review_keys: ['report'] },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 2 },
}

/**
 * 内置：申请文件提交前审核 manifest（轻量审核：只接收当前草案与审核所需结构）。
 *
 * 阶段固定为八步，不做回退改写；draft_review 只留下争议点，由 revision_ledger
 * 对账后交人工处理。`legal_gaps` 使用 filing 专用 profile，只汇总实际覆盖的
 * 撰写质量义务。最终由工具层按运行结束时的状态生成 `filing_review@<digest>` receipt。
 */
export const patentFilingReviewManifest: WorkflowManifest = {
  id: 'patent_filing_review_v1',
  guidelineRevision: SHIPPED_GUIDELINE_REVISION,
  name: '申请文件提交前审核',
  caseType: 'filing_review',
  stages: [
    {
      id: 'spec_check',
      strategy: 'chain',
      description: '说明书与权利要求合规检查（A26.3/A26.4）：五部分章节、充分公开与权项特征支持',
      atom: 'spec-check',
      params: { mode: 'spec', text_key: 'specification', claims_key: 'claims_draft' },
    },
    {
      id: 'figure_consistency',
      strategy: 'chain',
      description: '附图标记双向一致性（确定性）：正文标号须在附图标记表登记，标记表标号须在正文出现；图号须连续、按顺序且不超出附图说明与声明的附图数量',
      atom: 'figure-consistency',
    },
    {
      id: 'enablement_report',
      strategy: 'chain',
      description: '充分公开实体判定（A26.3）：逐独权特征在说明书中定位实施例摘录，并复核原文锚点',
      atom: 'enablement-report',
    },
    {
      id: 'claim_breadth',
      strategy: 'chain',
      description: '概括范围实体判定（A26.4）：逐条列出上位概括，复核说明书支撑摘录的原文锚点与并列下位效果',
      atom: 'claim-breadth',
    },
    {
      id: 'draft_review',
      strategy: 'chain',
      description: '撰写链换位审查：只读说明书、权利要求、PFIE 特征与检索文献，按 26.3/26.4/清楚性/单一性/33 条列出争议点；本 manifest 不做回退改写，由修订账本对账后交人工复核',
      atom: 'draft-review',
    },
    {
      id: 'revision_ledger',
      strategy: 'chain',
      description: '修订逐条对账（确定性）：按稳定 finding id 折叠 draft-review 争议点，输出仍存在、新增与清账状态',
      atom: 'revision-ledger',
    },
    {
      id: 'legal_gaps',
      strategy: 'chain',
      description: '法条缺口汇总（filing profile）：只汇总本次审核实际覆盖的撰写质量义务，缺少必需输入记未评估；不冒充已完成检索、新颖性或程序期限审核',
      atom: 'legal-gaps',
      params: { profile: 'filing' },
    },
    {
      id: 'draft_quality',
      strategy: 'chain',
      description: '提交前审核质量账本（确定性）：按七门逐条判定与 0–100 标量，并给出四档处置结论',
      atom: 'draft-quality-ledger',
      params: { profile: 'filing' },
    },
  ],
  validation: { requireAllSteps: true, maxRetries: 0 },
}

/** 内置 patent workflow manifest 实例清单（单一数据源）。 */
export const builtinPatentManifests: readonly WorkflowManifest[] = [
  patentNoveltyManifest,
  patentDisclosureManifest,
  patentInventivenessManifest,
  patentPatentabilityManifest,
  patentOaResponseManifest,
  patentInvalidationManifest,
  patentReexaminationManifest,
  patentInfringementManifest,
  patentFilingReviewManifest,
]
