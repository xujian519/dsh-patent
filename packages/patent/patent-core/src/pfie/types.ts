/**
 * PFIE 事实及旁路结果的公共数据类型。
 *
 * PFIE 事实层沿用 `pfe_triples`；关系审查、核心摘要和探索候选使用独立类型，
 * 不能被当作新的技术特征直接写入事实层。
 * @module @deepseek-ai/dsh-patent-core/pfie/types
 */

/** 一个问题条目及对应的发明认知、技术特征与技术效果。 */
export type PFETriple = {
  id: string
  problem: string
  /** 发明认知：使本组特征得以奏效的机制层认知；缺省表示本组未提炼。 */
  insight?: string
  /** 上位四元组的 id；缺省表示本组即顶层构思。 */
  parentId?: string
  features: string[]
  effects: string[]
}

/** PFIE 事实与原始交底书的版本摘要。 */
export type PfeDigests = {
  readonly pfeDigest: string
  readonly sourceDigest: string
}

/** 经原文定位校验的引用。 */
export type PfeSourceQuote = {
  readonly quote: string
  /** 原文中的起始下标。 */
  readonly start: number
  /** 原文中的结束下标（开区间）。 */
  readonly end: number
  /** 原文定位采用的匹配方式。 */
  readonly match: 'exact' | 'normalized'
}

/** 论文 PISE 对应到 PFIE 后需要审查的三类语义关系。 */
export const PFE_RELATION_KINDS = [
  'insight-realizes-solution',
  'solution-addresses-problem',
  'solution-produces-effect',
] as const

/** 关系审查类型。 */
export type PfeRelationKind = (typeof PFE_RELATION_KINDS)[number]

/** 关系审查状态：支持、缺口或无法判断。 */
export const PFE_RELATION_VERDICTS = ['supported', 'gap', 'uncertain'] as const

/** 关系审查状态。 */
export type PfeRelationVerdict = (typeof PFE_RELATION_VERDICTS)[number]

/** 对一条 PFIE 单元的一类语义关系的判断。 */
export type PfeRelationFinding = {
  readonly unitId: string
  readonly relation: PfeRelationKind
  readonly verdict: PfeRelationVerdict
  readonly reason: string
  readonly support: readonly PfeSourceQuote[]
}

/** 关系审查的覆盖信息；部分覆盖不得显示成整体通过。 */
export type PfeRelationCoverage = {
  readonly totalUnits: number
  readonly requestedUnits: number
  readonly reviewedUnits: number
  readonly requestedUnitIds: readonly string[]
  readonly reviewedUnitIds: readonly string[]
  readonly invalidSupportCount: number
}

/** 一次只读 PFIE 关系审查结果。 */
export type PfeRelationReview = {
  readonly schemaVersion: 1
  readonly pfeDigest: string
  readonly sourceDigest: string
  readonly findings: readonly PfeRelationFinding[]
  readonly coverage: PfeRelationCoverage
}

/** 核心摘要中的一个字段及其可核对依据。 */
export type PfeCoreField =
  | {
    readonly status: 'supported'
    readonly text: string
    readonly sourceUnitIds: readonly string[]
    readonly support: readonly PfeSourceQuote[]
  }
  | {
    readonly status: 'uncertain'
    readonly suggestion?: string
  }

/** 一个顶层构思的派生核心摘要。 */
export type PfeCoreView = {
  readonly rootId: string
  readonly derivedFromUnitIds: readonly string[]
  readonly coreProblem: PfeCoreField
  readonly coreInsight: PfeCoreField
  readonly coreSolutionPrinciple: PfeCoreField
  readonly coreEffect: PfeCoreField
  readonly pfeDigest: string
  readonly sourceDigest: string
}

/** 探索工具允许的四种操作。 */
export const PFE_CANDIDATE_OPERATORS = ['clarify', 'decompose', 'evaluate', 'extend'] as const

/** 探索操作符。 */
export type PfeCandidateOperator = (typeof PFE_CANDIDATE_OPERATORS)[number]

/** 探索候选唯一的初始状态。 */
export const PFE_CANDIDATE_STATUS = 'pending-inventor-confirmation' as const

/** 探索候选确认状态。 */
export type PfeCandidateStatus = typeof PFE_CANDIDATE_STATUS

/** 与事实层隔离的一条探索候选。 */
export type PfieCandidate = {
  readonly id: string
  readonly sourceUnitId: string
  readonly operator: PfeCandidateOperator
  readonly status: PfeCandidateStatus
  readonly problem?: string
  readonly insight?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
  readonly rationale: string
  readonly references: readonly string[]
  readonly support: readonly PfeSourceQuote[]
  readonly pfeDigest: string
  readonly sourceDigest: string
}

/** 发明人确认的一条既有节点发明认知。 */
export type ConfirmedInsightEntry = {
  readonly unitId: string
  readonly insight: string
}

/** 采纳候选要写入的目标：补既有节点发明认知，或晋升为新节点。 */
export type InsightCandidateTarget =
  | { readonly kind: 'fill-insight'; readonly unitId: string }
  | { readonly kind: 'new-unit'; readonly parentId?: string; readonly resultUnitId: string }

/** 调用方给出的候选目标；`resultUnitId` 由程序分配。 */
export type InsightCandidateInputTarget =
  | { readonly kind: 'fill-insight'; readonly unitId: string }
  | { readonly kind: 'new-unit'; readonly parentId?: string }

/** 一次确认凭证里被采纳的候选及其内容。 */
export type InsightCandidateAcceptance = {
  readonly candidateId: string
  readonly sourceUnitId: string
  readonly candidateDigest: string
  readonly target: InsightCandidateTarget
  readonly insight: string
  readonly problem?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
}

/** 调用方提交的候选内容；摘要与 `resultUnitId` 尚未计算。 */
export type InsightCandidateInput = {
  readonly candidateId: string
  readonly sourceUnitId: string
  readonly target: InsightCandidateInputTarget
  readonly insight: string
  readonly problem?: string
  readonly features?: readonly string[]
  readonly effects?: readonly string[]
}

/** 发明认知确认凭证绑定的内容。 */
export type InsightConfirmationPayload = {
  readonly scope: 'insight-confirmation'
  readonly pfeDigest: string
  readonly sourceDigest: string
  readonly confirmedUnits: readonly ConfirmedInsightEntry[]
  readonly acceptedCandidates: readonly InsightCandidateAcceptance[]
}
