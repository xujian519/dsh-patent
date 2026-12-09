/**
 * 法条缺口聚合原子：把各确定性检查阶段的产出映射回法条，汇总“未通过 / 未评估”项。
 *
 * 只做覆盖汇总，不判断实体结论：某条法条对应检查通过，表示该检查已运行且未报违规，
 * 不表示权利要求或答复在实体上必然成立。没有对应检查产出的法条列为“未评估”，由人工
 * 复核；这样既不会把缺输入误当成合规，也不会因为一项检查缺失就让整个工作流失败。
 *
 * 每个案件类型（manifest）通过 `params.profile` 选定检查清单；未提供或取值未知时降级，
 * 不猜测案件类型。
 */

import {
  REVISION_SIGNALS_KEY,
  degraded,
  type Atom,
  type FigureCheckStatus,
  type PipelineState,
  type PlanSelection,
  type RetrySignal,
  type StageExecuteInput,
  type StageHandler,
} from '@deepseek-ai/dsh-patent-core'

/** 支持的法条缺口清单类型（与内置 manifest 一一对应）。 */
export const LEGAL_GAP_PROFILES = [
  'novelty',
  'disclosure',
  'inventiveness',
  'patentability',
  'oa-response',
  'invalidation',
  'reexamination',
  'infringement',
] as const

/** 法条缺口清单类型。 */
export type LegalGapProfile = (typeof LEGAL_GAP_PROFILES)[number]

/** 单条法条检查的状态：通过、未通过、未评估、本程序不适用、计划跳过。 */
export type LegalGapStatus = 'passed' | 'failed' | 'not-assessed' | 'not-applicable' | 'not-selected'

/** 缺口严重度：阻断只用于确定性检查已明示失败的项，未评估项一律提示。 */
export type LegalGapSeverity = 'block' | 'warn'

/** 单条法条检查的汇总结果。 */
export type LegalGapItem = {
  /** 稳定检查编号（如 `response-compliance`）。 */
  id: string
  /** 法条或指南节号（可复核依据）。 */
  provision: string
  /** 检查项名称。 */
  label: string
  /** 汇总状态。 */
  status: LegalGapStatus
  /** 失败时的处置等级；未评估与通过项保留声明的等级供调用方排序。 */
  severity: LegalGapSeverity
  /** 状态依据（读取了哪个状态键、失败或待核数量）。 */
  evidence: string
}

/**
 * 一条法条检查的声明：哪些状态键证明检查已运行，哪个键表示失败或待核，
 * 以及本程序是否根本不适用该法条。
 */
export type LegalGapCheckpoint = {
  id: string
  provision: string
  label: string
  severity: LegalGapSeverity
  /** 任一键有值即视为该检查已运行。 */
  assessKeys: readonly string[]
  /** 该检查对应的法定理由 id；计划跳过它时记为 not-selected。 */
  groundId?: string
  /** 该键为 `false` 时判定检查失败。 */
  failureKey?: string
  /** 失败时的证据文本覆盖；用于把缺失维度等结构化事实写进报告。 */
  failureEvidence?: (state: PipelineState) => string
  /** `failureEvidence` 读取的额外状态键；声明后由 atom 输入键派生收录。 */
  failureEvidenceKeys?: readonly string[]
  /**
   * 四态状态键：值为 `FigureCheckStatus` 时直接决定本检查状态。
   * 过渡期优先于旧的失败布尔与 notAssessed 推断；旧键仍保留，便于旧产物回读。
   */
  statusKey?: string
  /** 该键为非空数组时判定存在待核项。 */
  pendingKey?: string
  /** 返回 true 时检查虽产出报告但没有实际执行（如缺证据清单），记为未评估而非通过。 */
  notAssessed?: (state: PipelineState) => boolean
  /** 返回 true 时该法条在本程序中不适用。 */
  notApplicable?: (state: PipelineState) => boolean
  /**
   * 未评估项是否进入反哺清单；实体判断项（如概括范围）无法靠补提事实解决，
   * 置 false 以免每轮都触发无意义回退。
   */
  revisionTarget?: boolean
  /** `notApplicable` 读取的判定键；声明后由 atom 输入键派生收录。 */
  scopeKey?: string
}

/** 时间基准检查：新颖性、披露、创造性与可专利性共用。 */
const TIME_BASELINE_CHECK: LegalGapCheckpoint = {
  id: 'time-baseline',
  provision: '专利法第22条第5款',
  label: '现有技术时间基准',
  severity: 'warn',
  assessKeys: ['reference_date'],
}

/** 宽限期检查：新颖性、披露、创造性与可专利性共用。 */
const GRACE_PERIOD_CHECK: LegalGapCheckpoint = {
  id: 'grace-period',
  provision: '专利法第24条',
  label: '宽限期公开',
  severity: 'warn',
  assessKeys: ['prior_art_filter_report'],
}

/**
 * 检索覆盖度：search 原子按四维判定的结果。未达门槛只告警，不阻断交付；
 * `revisionTarget` 保持默认 true，覆盖度未评估（检索未产出报告）时回退补检。
 * 覆盖度是检索质量指标，不单独构成法条依据。
 */
const SEARCH_COVERAGE_CHECK: LegalGapCheckpoint = {
  id: 'search-coverage',
  provision: '检索充分性（现有技术检索的覆盖质量，不单独构成法条依据）',
  label: '现有技术检索覆盖度（关键词族、来源多样性、时间跨度、申请人）',
  severity: 'warn',
  assessKeys: ['search_coverage_report'],
  failureKey: 'search_coverage_passed',
  // search 在门槛未配置时写 assessed=false：这是部署选择，不是缺口，记为不适用。
  notApplicable: state => state['search_coverage_assessed'] === false,
  scopeKey: 'search_coverage_assessed',
  failureEvidence: (state) => {
    const missing = Array.isArray(state['search_coverage_missing'])
      ? state['search_coverage_missing'].filter((item): item is string => typeof item === 'string')
      : []
    return missing.length > 0
      ? `state.search_coverage_passed = false；缺失维度：${missing.join('、')}`
      : 'state.search_coverage_passed = false'
  },
  failureEvidenceKeys: ['search_coverage_missing'],
}

/**
 * 附图检查作用域的两个状态值；前一个拼写由当前原子写入，后一个供过渡期的旧运行记录回读。
 */
const FIGURE_SCOPE_NOT_ASSESSED = ['not_assessed', 'unassessed'] as const
const FIGURE_SCOPE_NOT_APPLICABLE = ['not_applicable', 'not-applicable'] as const

/** 附图检查作用域是否为给定状态值之一。 */
function figureScopeIs(state: PipelineState, values: readonly string[]): boolean {
  const scope = state['figure_consistency_scope']
  return typeof scope === 'string' && values.includes(scope)
}

/**
 * 附图标记双向一致性：figure-consistency 原子读取标号表后的判定。未达门槛只告警；
 * 未评估（找不到作用域、标号表为空或标号不可用）供人工复核，不触发回退：回退只重跑
 * 说明书，不会生成标号表。开关关闭与无附图由原子记为不适用。
 */
const FIGURE_CONSISTENCY_CHECK: LegalGapCheckpoint = {
  id: 'figure-consistency',
  provision: '专利法实施细则第二十一条第二款（说明书与附图的附图标记双向一致）、第一款（图号顺序编号）',
  label: '附图标记与说明书正文的双向一致',
  severity: 'warn',
  assessKeys: ['figure_consistency_report'],
  statusKey: 'figure_consistency_status',
  failureKey: 'figure_consistency_passed',
  // 开关关闭与无附图是部署或案件事实，原子写 not_applicable；找不到作用域或标号表不可用
  // 是待人工复核的缺口，原子写 not_assessed。两者的旧拼写供旧运行记录回读一个发布周期。
  notApplicable: state => figureScopeIs(state, FIGURE_SCOPE_NOT_APPLICABLE),
  notAssessed: state => figureScopeIs(state, FIGURE_SCOPE_NOT_ASSESSED),
  scopeKey: 'figure_consistency_scope',
  revisionTarget: false,
  failureEvidence: (state) => {
    const findings = Array.isArray(state['figure_consistency_findings'])
      ? state['figure_consistency_findings']
      : []
    return findings.length > 0
      ? `state.figure_consistency_passed = false；${findings.length} 项发现`
      : 'state.figure_consistency_passed = false'
  },
  failureEvidenceKeys: ['figure_consistency_findings'],
}

/** 可专利客体检查：披露与可专利性共用。 */
const ELIGIBILITY_CHECK: LegalGapCheckpoint = {
  id: 'eligibility',
  provision: '专利法第2条第2款、第5条、第25条',
  label: '可专利客体',
  severity: 'block',
  assessKeys: ['eligibility_report'],
  failureKey: 'eligibility_passed',
  pendingKey: 'eligibility_pending',
  // needs-review 是「需要人工复核」，不是通过；只写 warn 违规时 pending 为空，
  // 若只看 failureKey，聚合门禁会把这类未决结论读成通过。
  notAssessed: state => state['eligibility_verdict'] === 'needs-review',
}

/** 说明书形式检查：结构、标题、摘要、附图、禁止性条款；披露与可专利性共用。 */
const SPEC_FORM_CHECK: LegalGapCheckpoint = {
  id: 'spec-form',
  provision: '专利法实施细则第20条、第21条；审查指南第二部分第二章2.2.2–2.2.7',
  label: '说明书形式要求',
  severity: 'block',
  assessKeys: ['spec_form_check_report'],
  failureKey: 'spec_form_check_passed',
}

/** 权利要求特征覆盖与单一性检查：披露与可专利性共用。 */
const CLAIM_SUPPORT_CHECK: LegalGapCheckpoint = {
  id: 'claim-support',
  provision: '专利法第26条第4款、第31条第1款',
  label: '权利要求特征覆盖与单一性',
  severity: 'block',
  assessKeys: ['spec_claims_check_report'],
  failureKey: 'spec_claims_check_passed',
}

/** 充分公开检查：确定性形式检查不能证明“能够实现”，只有实体报告才判通过。 */
const ENABLEMENT_CHECK: LegalGapCheckpoint = {
  id: 'enablement',
  provision: '专利法第26条第3款',
  label: '充分公开',
  severity: 'warn',
  assessKeys: ['enablement_report'],
  failureKey: 'enablement_passed',
}

/** 权利要求概括范围：由 claim-breadth 原子做实体判断；warn 级不阻断交付。 */
const CLAIM_SUPPORT_BREADTH_CHECK: LegalGapCheckpoint = {
  id: 'claim-support-breadth',
  provision: '专利法第26条第4款',
  label: '权利要求概括范围的支持',
  severity: 'warn',
  assessKeys: ['claim_breadth_report'],
  failureKey: 'claim_breadth_passed',
  revisionTarget: false,
}

/**
 * 撰写链换位审查：模型按 26.3/26.4/清楚性/单一性/33 条列出争议点；warn 级不阻断交付。
 * `revisionTarget: false`：争议点由专项原子自己发出路由信号，采集阶段补提事实解决不了。
 */
const DRAFT_REVIEW_CHECK: LegalGapCheckpoint = {
  id: 'draft-review',
  provision: '专利法第26条第3款、第26条第4款、第31条第1款、第33条',
  label: '撰写链换位审查',
  severity: 'warn',
  assessKeys: ['draft_review_report'],
  failureKey: 'draft_review_passed',
  revisionTarget: false,
}

/**
 * 33 条替代预埋：独权的三条替代必须已经写在交底原文里。
 * 缺项不能靠回退采集补写，否则会把说明书里没有的方案写进原始申请文件。
 */
const AMENDMENT_RESERVE_CHECK: LegalGapCheckpoint = {
  id: 'amendment-reserve',
  provision: '专利法第33条',
  label: '替代实施方式预埋',
  severity: 'warn',
  assessKeys: ['amendment_reserve_report'],
  failureKey: 'amendment_reserve_passed',
  revisionTarget: false,
}

/** 证据审查：无效与复审共用。 */
const EVIDENCE_CHECK: LegalGapCheckpoint = {
  id: 'evidence',
  provision: '审查指南第四部分第三章4.3.1、4.3.2、4.3.3',
  label: '证据形式、举证期限与关联性',
  severity: 'block',
  assessKeys: ['evidence_check_report'],
  failureKey: 'evidence_check_passed',
  pendingKey: 'evidence_check_pending',
  notAssessed: (state) => {
    const report = state['evidence_check_report']
    return typeof report === 'string' && report.includes('未执行')
  },
}

/**
 * 受理条件：无效与复审共用。程序事实（期限、理由援引、一事不再理、主体资格）
 * 由 admissibility 原子核对；采集阶段补提事实解决不了，故不作反哺目标。
 */
const ADMISSIBILITY_CHECK: LegalGapCheckpoint = {
  id: 'admissibility',
  provision: '专利法第41条第1款、实施细则第69条第2款；审查指南第四部分第三章2.1、3.3',
  label: '程序受理条件（期限、理由援引、一事不再理、主体资格）',
  severity: 'block',
  assessKeys: ['admissibility_report'],
  failureKey: 'admissibility_passed',
  pendingKey: 'admissibility_pending',
  notAssessed: (state) => {
    const report = state['admissibility_report']
    return typeof report === 'string' && report.includes('未执行')
  },
  revisionTarget: false,
}

/** 修改依据检查：答复链与复审链共用；未检测到修改后权利要求时记不适用。 */
const AMENDMENT_BASIS_CHECK: LegalGapCheckpoint = {
  id: 'amendment-basis',
  provision: '专利法第33条',
  label: '修改依据（修改不得超出原说明书和权利要求书记载的范围）',
  severity: 'block',
  assessKeys: ['amendment_basis_report'],
  failureKey: 'amendment_basis_passed',
  notApplicable: state => state['amendment_basis_scope'] === '未检测到修改后权利要求',
  notAssessed: (state) => {
    const report = state['amendment_basis_report']
    return typeof report === 'string' && report.includes('未执行')
  },
  scopeKey: 'amendment_basis_scope',
}

/**
 * 权利要求书形式审查。
 *
 * severity 记 warn：形式缺陷是「该改稿」，首期先报告不拦交付，带一个答复周期的存量
 * 回归后再评估是否升 block。反哺目标关掉——形式缺陷靠重写权项解决，不是补提事实。
 */
const CLAIM_LINT_CHECK: LegalGapCheckpoint = {
  id: 'claim-lint',
  provision: '专利法实施细则第二十二条第二款（编号）、第二十三条第三款（从属限定）、第二十五条第二款（引用方向与多项从属择一引用）、《专利审查指南》第二部分第二章 3.3.2（多项从属引用基础）',
  label: '权利要求书形式审查（编号连续、引用方向、多项从属引用基础）',
  severity: 'warn',
  assessKeys: ['claim_lint_report'],
  failureKey: 'claim_lint_passed',
  revisionTarget: false,
}

/**
 * 答复合规账本。
 *
 * severity 记 warn：账本把各检查的 finding 汇总成销账矩阵，首期只报告残余阻断项，
 * 不翻转 `legal_gaps_passed`。反哺目标关掉——残余项要靠改稿消化，不是补提事实。
 */
const RESPONSE_LEDGER_CHECK: LegalGapCheckpoint = {
  id: 'response-ledger',
  provision: '答复撰写规范：多源检查的销账与残余阻断项',
  label: '答复账本：block 级 finding 是否仍有未销账项',
  severity: 'warn',
  assessKeys: ['response_ledger_report'],
  failureKey: 'response_ledger_passed',
  revisionTarget: false,
}

/** 各案件类型的法条检查清单；顺序即报告顺序。 */
export const LEGAL_GAP_CHECKS: Record<LegalGapProfile, readonly LegalGapCheckpoint[]> = {
  novelty: [
    TIME_BASELINE_CHECK,
    GRACE_PERIOD_CHECK,
    {
      id: 'conflicting-application',
      provision: '专利法第22条第2款',
      label: '抵触申请',
      severity: 'warn',
      assessKeys: ['conflicting_application_report'],
      pendingKey: 'conflicting_application_unknown',
    },
    {
      id: 'novelty',
      provision: '专利法第22条第2款',
      label: '新颖性单独对比',
      severity: 'warn',
      assessKeys: ['novelty_conclusion', 'compare', 'conclude'],
    },
  ],
  disclosure: [
    ELIGIBILITY_CHECK,
    TIME_BASELINE_CHECK,
    GRACE_PERIOD_CHECK,
    SEARCH_COVERAGE_CHECK,
    FIGURE_CONSISTENCY_CHECK,
    {
      id: 'novelty',
      provision: '专利法第22条第2款',
      label: '新颖性单独对比',
      severity: 'warn',
      assessKeys: ['novelty_conclusion', 'novelty_result'],
    },
    SPEC_FORM_CHECK,
    CLAIM_SUPPORT_CHECK,
    CLAIM_SUPPORT_BREADTH_CHECK,
    ENABLEMENT_CHECK,
    DRAFT_REVIEW_CHECK,
    AMENDMENT_RESERVE_CHECK,
  ],
  inventiveness: [
    {
      id: 'problem',
      provision: '专利法第22条第3款',
      label: '三步法技术问题的确定',
      severity: 'block',
      assessKeys: ['problem_check_report'],
      failureKey: 'problem_check_passed',
      // 未提取到技术问题时检查没有判定对象：报告写明未执行，不能按通过计入。
      notAssessed: (state) => {
        const report = state['problem_check_report']
        return typeof report === 'string' && report.includes('未提取到实际解决的技术问题')
      },
    },
    {
      id: 'inventiveness',
      provision: '专利法第22条第3款',
      label: '创造性结论',
      severity: 'warn',
      assessKeys: ['inventiveness_conclusion', 'conclude'],
    },
    TIME_BASELINE_CHECK,
    GRACE_PERIOD_CHECK,
  ],
  patentability: [
    ELIGIBILITY_CHECK,
    TIME_BASELINE_CHECK,
    GRACE_PERIOD_CHECK,
    SEARCH_COVERAGE_CHECK,
    FIGURE_CONSISTENCY_CHECK,
    SPEC_FORM_CHECK,
    CLAIM_SUPPORT_CHECK,
    CLAIM_SUPPORT_BREADTH_CHECK,
    ENABLEMENT_CHECK,
  ],
  'oa-response': [
    {
      id: 'response-compliance',
      provision: '专利法第26条第3款、第26条第4款、第22条第2款、第22条第3款',
      label: '答复规范检查（PR-OA-007/008/009：26.3 判准落位、驳回理由覆盖、条款引用）',
      severity: 'block',
      assessKeys: ['response_check_report'],
      failureKey: 'response_check_passed',
      pendingKey: 'response_check_unevaluated',
    },
    {
      // 表达质量与合规分列：命中说明该改稿，不说明文书不满足法定要求，故 severity
      // 记 warn——`legal_gaps_passed` 只在 block 级失败时翻转，篇幅纪律不会拦交付。
      id: 'response-concision',
      provision: '答复撰写规范：篇幅与论证密度',
      label: '答复表达质量（PR-OA-005/006/010/011：计数式论证、重复引证、空节、结论重复）',
      severity: 'warn',
      assessKeys: ['response_concision_report'],
      failureKey: 'response_concision_passed',
      // 未评估时不给反哺清单：表达质量没跑起来该重跑检查，不是让模型补提事实。
      revisionTarget: false,
    },
    AMENDMENT_BASIS_CHECK,
    CLAIM_LINT_CHECK,
    RESPONSE_LEDGER_CHECK,
    {
      // 换位审查：确定性骨架可假阳性，故 severity 记 warn——不翻转 legal_gaps_passed，
      // 但失败会出现在汇总里，避免「gate 从不拒绝」的空跑。反哺目标关掉：关键词缺口
      // 不是采集阶段能补提的事实。
      id: 'adversary-review',
      provision: '换位审查（对立审查员视角的论证强度）',
      label: '换位审查：遗漏驳回理由与证据缺口',
      severity: 'warn',
      assessKeys: ['adversary_review_report'],
      failureKey: 'adversary_review_passed',
      revisionTarget: false,
    },
  ],
  invalidation: [
    ADMISSIBILITY_CHECK,
    EVIDENCE_CHECK,
    {
      id: 'novelty',
      provision: '专利法第22条第2款',
      label: '新颖性无效理由',
      severity: 'warn',
      assessKeys: ['novelty'],
      groundId: 'novelty',
    },
    {
      id: 'inventiveness',
      provision: '专利法第22条第3款',
      label: '创造性无效理由',
      severity: 'warn',
      assessKeys: ['inventiveness'],
      groundId: 'inventiveness',
    },
  ],
  reexamination: [
    ADMISSIBILITY_CHECK,
    EVIDENCE_CHECK,
    {
      id: 'novelty',
      provision: '专利法第22条第2款',
      label: '新颖性复审理由',
      severity: 'warn',
      assessKeys: ['novelty'],
      groundId: 'novelty',
    },
    {
      id: 'inventiveness',
      provision: '专利法第22条第3款',
      label: '创造性复审理由',
      severity: 'warn',
      assessKeys: ['inventiveness'],
      groundId: 'inventiveness',
    },
  ],
  infringement: [
    {
      id: 'protection-scope',
      provision: '专利法第64条',
      label: '保护范围与全面覆盖',
      severity: 'warn',
      assessKeys: ['claim_chart_doc', 'coverage_report'],
    },
    {
      id: 'prior-art-defense',
      provision: '专利法第67条',
      label: '现有技术抗辩',
      severity: 'warn',
      assessKeys: ['prior_art_defense_report'],
    },
  ],
}

/** 各案件类型在报告标题中的中文名称。 */
const PROFILE_LABELS: Record<LegalGapProfile, string> = {
  novelty: '新颖性分析',
  disclosure: '披露分析',
  inventiveness: '创造性分析',
  patentability: '可专利性分析',
  'oa-response': '审查意见答复',
  invalidation: '无效宣告',
  reexamination: '复审',
  infringement: '侵权比对',
}

/** 状态的中文标签。 */
const STATUS_LABELS: Record<LegalGapStatus, string> = {
  passed: '通过',
  failed: '未通过',
  'not-assessed': '未评估',
  'not-applicable': '不适用',
  'not-selected': '计划跳过',
}

/** 四态状态键到法条缺口状态的映射；命名差异只在这里存在。 */
const FIGURE_STATUS_TO_LEGAL_GAP: Record<FigureCheckStatus, LegalGapStatus> = {
  passed: 'passed',
  failed: 'failed',
  not_assessed: 'not-assessed',
  not_applicable: 'not-applicable',
}

/** 读取四态状态键；值不属于四态时返回 undefined，交给旧键回退。 */
function readFigureStatus(value: unknown): FigureCheckStatus | undefined {
  return value === 'passed' || value === 'failed' || value === 'not_assessed' || value === 'not_applicable'
    ? value
    : undefined
}

/**
 * 四态状态键的证据文本。
 * @param state - 共享执行态。
 * @param statusKey - 状态键名。
 * @param status - 四态状态。
 * @param failureEvidence - 检查声明的失败证据；失败时优先使用。
 * @returns 可复核的证据文本。
 */
function figureStatusEvidence(
  state: PipelineState,
  statusKey: string,
  status: FigureCheckStatus,
  failureEvidence: ((state: PipelineState) => string) | undefined,
): string {
  if (status !== 'failed') return `state.${statusKey} = ${status}`
  /* v8 ignore next -- 当前声明 statusKey 的检查都提供 failureEvidence，缺省文案是类型兜底 */
  return failureEvidence?.(state) ?? `state.${statusKey} = failed`
}

/** 计划跳过的理由 id（来自 state.plan_selection；写入方是本工具的计划编译路径）。 */
function skippedGrounds(state: PipelineState): ReadonlySet<string> {
  const selection = state['plan_selection'] as PlanSelection | undefined
  return new Set(selection?.skipped.flatMap(item => item.groundIds) ?? [])
}

/** 原子输入键：`profile` 加各检查声明的评估、失败、待核与适用范围键，去重并保持声明顺序。 */
function deriveInputKeys(): string[] {
  const keys = ['profile', 'plan_selection']
  for (const checks of Object.values(LEGAL_GAP_CHECKS)) {
    for (const check of checks) {
      keys.push(
        ...check.assessKeys,
        ...(check.failureKey === undefined ? [] : [check.failureKey]),
        ...(check.statusKey === undefined ? [] : [check.statusKey]),
        ...(check.pendingKey === undefined ? [] : [check.pendingKey]),
        ...(check.scopeKey === undefined ? [] : [check.scopeKey]),
        ...(check.failureEvidenceKeys ?? []),
      )
    }
  }
  return [...new Set(keys)]
}

/** 单次反哺最多带上的缺口数；采集阶段按此收敛，避免把整张报告糊进提示词。 */
const MAX_REVISION_TARGETS = 8

/** 反哺给采集阶段的目标：哪条检查、哪条法条、需要补什么。 */
type LegalGapRevisionTarget = {
  /** 检查编号（与 `LegalGapItem.id` 一致）。 */
  checkId: string
  /** 法条或指南节号。 */
  provision: string
  /** 检查项名称。 */
  label: string
}

/**
 * legal-gaps 原子：按案件类型汇总确定性检查的法条覆盖情况。
 *
 * 未评估项同时以三个阶段产物输出：`revision_targets` 供回退后的采集阶段读取，
 * `_revision_signals` 供工作流的结构化回退触发。`revision_targets` 刻意不列入
 * `outputSchema`：回退清理会删除已声明输出键，而这份清单必须跨回退保留到采集阶段。
 */
export const legalGapsAtom: Atom = {
  name: 'legal-gaps',
  description:
    '法条缺口聚合：按案件类型把确定性检查产出映射回法条（说明书形式、权项覆盖与单一性、充分公开分开判定），汇总未通过、未评估与不适用项并给可复核依据',
  category: 'gate',
  inputSchema: deriveInputKeys(),
  outputSchema: [
    'legal_gaps_report',
    'legal_gaps_passed',
    'legal_gaps_items',
    'legal_gaps_unassessed',
  ],
}

/** 状态键是否有值（非空字符串、非空数组或显式布尔/对象）；降级标记不算已评估。 */
function hasValue(value: unknown): boolean {
  if (typeof value === 'string') {
    const text = value.trim()
    return text.length > 0 && !text.startsWith('[WORKFLOW_DEGRADED]')
  }
  if (Array.isArray(value)) return value.length > 0
  return value !== undefined && value !== null
}

/** 读取待核项数量；非数组或缺失按 0 处理。 */
function pendingCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}

/**
 * 读取反哺轮次补提到的事实数（extract 的 `revision_coverage`）。只用于把「补提过
 * 但仍未覆盖」如实写进证据，不改变检查状态。
 * @param state - 共享执行态。
 * @returns checkId → 补提事实数。
 */
function revisionCoverageCounts(state: PipelineState): Map<string, number> {
  const counts = new Map<string, number>()
  const raw = state['revision_coverage']
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return counts
  for (const [key, value] of Object.entries(raw)) {
    if (Array.isArray(value) && value.length > 0) counts.set(key, value.length)
  }
  return counts
}

/**
 * 评估一条法条检查。
 * @param state - 共享执行态。
 * @param checkpoint - 检查声明。
 * @param coverage - 反哺轮次补提到的事实数。
 * @returns 汇总项（含状态与可复核依据）。
 */
function evaluateCheckpoint(
  state: PipelineState,
  checkpoint: LegalGapCheckpoint,
  coverage: ReadonlyMap<string, number>,
): LegalGapItem {
  const base = {
    id: checkpoint.id,
    provision: checkpoint.provision,
    label: checkpoint.label,
    severity: checkpoint.severity,
  }
  const supplemented = (evidence: string): string => {
    const count = coverage.get(checkpoint.id) ?? 0
    return count > 0 ? `${evidence}；反哺轮次补提 ${count} 条事实后仍未覆盖` : evidence
  }
  if (checkpoint.notApplicable?.(state) === true) {
    return { ...base, status: 'not-applicable', evidence: '本程序未触发该法条' }
  }
  if (checkpoint.groundId !== undefined && skippedGrounds(state).has(checkpoint.groundId)) {
    return { ...base, status: 'not-selected', evidence: '本次运行未主张该理由，计划未执行对应分析' }
  }
  if (checkpoint.statusKey !== undefined) {
    const status = readFigureStatus(state[checkpoint.statusKey])
    if (status !== undefined) {
      return {
        ...base,
        status: FIGURE_STATUS_TO_LEGAL_GAP[status],
        evidence: figureStatusEvidence(state, checkpoint.statusKey, status, checkpoint.failureEvidence),
      }
    }
  }
  // 「报告说未执行」先于失败判定：没有判定对象的检查不能算实体失败，否则缺输入会被
  // 读成检出违规。两条既有检查（证据、受理）的 notAssessed 也依赖这一顺序。
  if (checkpoint.notAssessed?.(state) === true) {
    const keys = checkpoint.assessKeys.join(' / ')
    return {
      ...base,
      status: 'not-assessed',
      // 声明了 notAssessed 的检查同时声明评估键：报告存在但本次未执行时，键名可复核。
      evidence: supplemented(`${keys} 报告本次未执行`),
    }
  }
  if (checkpoint.failureKey !== undefined && state[checkpoint.failureKey] === false) {
    return {
      ...base,
      status: 'failed',
      evidence: checkpoint.failureEvidence?.(state) ?? `state.${checkpoint.failureKey} = false`,
    }
  }
  if (checkpoint.pendingKey !== undefined) {
    const pending = pendingCount(state[checkpoint.pendingKey])
    if (pending > 0) {
      return {
        ...base,
        status: 'not-assessed',
        evidence: supplemented(`state.${checkpoint.pendingKey} 有 ${pending} 项待核`),
      }
    }
  }
  const assessedKey = checkpoint.assessKeys.find(key => hasValue(state[key]))
  if (assessedKey !== undefined) {
    // 报告存在不等于有判定：声明了判定键的检查必须写明布尔结论，否则不能判通过。
    if (checkpoint.failureKey !== undefined && state[checkpoint.failureKey] !== true) {
      return {
        ...base,
        status: 'not-assessed',
        evidence: supplemented(
          `已由 state.${assessedKey} 产出报告，但缺少 state.${checkpoint.failureKey} 的布尔判定`,
        ),
      }
    }
    return { ...base, status: 'passed', evidence: `已由 state.${assessedKey} 评估` }
  }
  return {
    ...base,
    status: 'not-assessed',
    evidence: supplemented(`未找到 ${checkpoint.assessKeys.join(' / ')}（该法条未被任何确定性阶段覆盖）`),
  }
}

/**
 * 渲染法条缺口报告。
 * @param profile - 案件类型。
 * @param items - 汇总项。
 * @returns 模型可读的中文报告。
 */
function renderReport(profile: LegalGapProfile, items: readonly LegalGapItem[]): string {
  const failed = items.filter(item => item.status === 'failed')
  const blocking = failed.filter(item => item.severity === 'block').length
  const blockingUnassessed = items.filter(item => item.status === 'not-assessed' && item.severity === 'block').length
  const unassessed = items.filter(item => item.status === 'not-assessed').length
  const notSelected = items.filter(item => item.status === 'not-selected').length
  const evaluated = items.filter(item => item.status !== 'not-applicable').length
  const skippedSegment = notSelected > 0 ? `，${notSelected} 项计划跳过` : ''
  let header: string
  if (blocking > 0) {
    header = `法条缺口汇总（${PROFILE_LABELS[profile]}）：未通过（${blocking} 项阻断，${unassessed} 项未评估${skippedSegment}，共 ${evaluated} 项）`
  } else if (blockingUnassessed > 0) {
    header = `法条缺口汇总（${PROFILE_LABELS[profile]}）：未通过（${blockingUnassessed} 项阻断级检查未评估${skippedSegment}，共 ${evaluated} 项）`
  } else {
    header = `法条缺口汇总（${PROFILE_LABELS[profile]}）：无阻断项（${failed.length} 项未通过，${unassessed} 项未评估${skippedSegment}，共 ${evaluated} 项）`
  }
  return [
    header,
    ...items.map(item => `- [${STATUS_LABELS[item.status]}] ${item.provision} — ${item.label}\n  依据：${item.evidence}`),
    '限制说明：本原子只汇总确定性检查是否覆盖相应法条，不判断实体结论是否成立，也不替代审查意见；未评估项需人工复核。',
  ].join('\n')
}

/** 解析案件类型：`params.profile` 必须是已知取值。 */
function resolveProfile(state: PipelineState): LegalGapProfile | undefined {
  const raw = state['profile']
  if (typeof raw !== 'string') return undefined
  return (LEGAL_GAP_PROFILES as readonly string[]).includes(raw) ? (raw as LegalGapProfile) : undefined
}

/** legal-gaps 执行器：按案件类型汇总各确定性检查的法条覆盖情况。 */
export class LegalGapsHandler implements StageHandler {
  readonly name = 'legal-gaps'
  readonly category = 'gate' as const

  /**
   * 执行法条缺口汇总。
   * @param input - 阶段执行输入（state 携带 `profile` 与各检查产出）。
   * @returns `legal_gaps_report`（主输出）、`legal_gaps_passed`（无 block 级失败且无 block 级未评估）、`legal_gaps_items` 与 `legal_gaps_unassessed`。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const profile = resolveProfile(input.state)
    if (profile === undefined) {
      return degraded('legal-gaps', `params.profile 必须是 ${LEGAL_GAP_PROFILES.join(' / ')} 之一`)
    }
    const coverage = revisionCoverageCounts(input.state)
    const items = LEGAL_GAP_CHECKS[profile].map(checkpoint => evaluateCheckpoint(input.state, checkpoint, coverage))
    const passed = !items.some(item =>
      item.severity === 'block' && (item.status === 'failed' || item.status === 'not-assessed'))
    const unassessed = items.filter(item => item.status === 'not-assessed')
    const targets: LegalGapRevisionTarget[] = unassessed
      .filter(item => LEGAL_GAP_CHECKS[profile].find(check => check.id === item.id)?.revisionTarget !== false)
      .slice(0, MAX_REVISION_TARGETS)
      .map(item => ({
        checkId: item.id,
        provision: item.provision,
        label: item.label,
      }))
    const signals: RetrySignal[] = targets.map(target => ({
      gapId: target.checkId,
      rationale: `${target.provision} — ${target.label}：上一轮确定性检查未覆盖`,
      evidence: `state.legal_gaps_unassessed[${target.checkId}]`,
    }))
    return {
      legal_gaps_report: renderReport(profile, items),
      // block 级未评估与失败同等对待：缺输入不能读成「没有阻断项」。
      legal_gaps_passed: passed,
      legal_gaps_items: items,
      legal_gaps_unassessed: unassessed.map(item => item.id),
      // 未评估项为空时写空数组，覆盖上一轮的清单，避免采集阶段继续消费过期目标。
      revision_targets: targets,
      ...(signals.length > 0 ? { [REVISION_SIGNALS_KEY]: signals } : {}),
    }
  }
}
