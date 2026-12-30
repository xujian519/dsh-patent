/**
 * src/adversary/review — 换位重跑：从对立审查员视角评估最终意见陈述书。
 *
 * 与 adversary-model（评估答复计划）不同，adversary-review 评估最终产物：
 * - 输入：final_draft + reference_documents + claims + office_action
 * - 目的：评估最终意见陈述书的论证强度、遗漏驳回理由、证据完整性
 * - 信息隔离：不可访问 dispute_framing_report、claim_chart、response_plan、draft 中间版本
 *
 * 设计边界：这里始终是确定性骨架，不调用模型；关键词扫描与覆盖率判定就是本模块
 * 的最终判据。模型参与的深度论证属于另一项能力决策，本模块不预留模型分支。
 */

import type { AdversaryDispute } from './types.ts'
import { GROUND_TO_STATUTE } from './types.ts'
import { deriveClaimRefs } from '../claim-chart/runtime/claim-refs.ts'
import {
  REJECTION_LABELS,
  REJECTION_PATTERNS,
  extractCitations,
  type NoticeRejectionType,
} from '../notice/office-action.ts'

/**
 * 换位审查报告：评估最终意见陈述书的论证强度。
 *
 * 与 AdversaryReport 不同，AdversaryReviewReport 关注最终产物质量：
 * - argumentStrength：论证强度（strong/weak/insufficient）
 * - missedRejections：遗漏的驳回理由列表
 * - evidenceGaps：证据缺口列表
 */
export type AdversaryReviewReport = {
  /** 识别的争议点。 */
  disputes: AdversaryDispute[]
  /** 论证强度：strong（充分）、weak（部分不足）、insufficient（严重不足）。 */
  argumentStrength: 'strong' | 'weak' | 'insufficient'
  /** 遗漏的驳回理由（通知书中有但最终产物未回应）。 */
  missedRejections: string[]
  /** 证据缺口（论证缺少支撑证据）。 */
  evidenceGaps: string[]
  /**
   * 关键词启发式的覆盖率 [0,1]：争议点置信度加权后按论证强度折算。
   *
   * 它衡量的是关键词命中与证据缺口检查，不是对实体论证的语义评估；摘要与原子
   * 输出同时给出 `deterministic: true`，避免把该数值当成模型级置信度。
   */
  overallConfidence: number
  /** 本报告由确定性启发式产生，未调用模型；字段固定为 true。 */
  deterministic: true
  /** 可读摘要（中文）。 */
  summary: string
}

/**
 * 换位审查输入：最终产物评估所需的最小契约。
 *
 * 与 adversary-model 的输入不同：
 * - final_draft：最终意见陈述书（非 response_plan）
 * - reference_documents：对比文件原文或引用信息
 * - claims：权利要求书
 * - office_action：通知书
 */
export type AdversaryReviewInput = {
  finalDraft?: string
  referenceDocuments?: string
  claims?: string
  officeAction?: AdversaryReviewOfficeAction
}

/**
 * 通知书结构化字段（换位审查最小契约）。
 *
 * 与 AdversaryOfficeAction 一致：rejectionTypes + affectedClaims。
 */
export type AdversaryReviewOfficeAction = {
  rejectionTypes?: string[]
  affectedClaims?: number[]
  examinerArguments?: string | readonly string[]
}

/**
 * 从对立审查员视角评估最终意见陈述书的论证强度。
 *
 * 确定性骨架：检查 final_draft 是否覆盖通知书中的所有驳回理由。
 * 设计边界：只做字面覆盖判断，不调用模型；深度论证评估不在本函数职责内。
 * 无草稿或空白草稿时返回 `insufficient` 且不执行检测，避免空报告被读成「已审查且充分」。
 *
 * @param input - 换位审查输入（final_draft、reference_documents、claims、office_action）。
 * @returns 换位审查报告。
 */
export function reviewFinalDraft(input: AdversaryReviewInput): AdversaryReviewReport {
  const { finalDraft, referenceDocuments, claims, officeAction } = input

  // 没有草稿就没有可审查的论证；空报告会被下游读成「已审查且充分」。
  if (finalDraft === undefined || finalDraft.trim().length === 0) {
    return {
      disputes: [],
      argumentStrength: 'insufficient',
      missedRejections: [],
      evidenceGaps: [],
      overallConfidence: 0,
      deterministic: true,
      summary: '论证强度：未评估（未提供最终草稿）；换位审查未执行，关键词覆盖率：0.0%（确定性启发式，非实体论证评估）',
    }
  }

  // 步骤 1：识别遗漏的驳回理由
  const missedRejections = detectMissedRejections(finalDraft, officeAction)

  // 步骤 2：识别证据缺口
  const evidenceGaps = detectEvidenceGaps(finalDraft, referenceDocuments ?? '', officeAction)

  // 步骤 2b：检查权利要求覆盖度（claims 消费点）
  if (claims !== undefined && claims.trim().length > 0) {
    const claimsCoverage = detectClaimsCoverage(finalDraft, claims)
    evidenceGaps.push(...claimsCoverage)
  }

  // 步骤 3：识别争议点（从最终产物角度）
  const disputes = identifyReviewDisputes(officeAction, missedRejections, evidenceGaps)

  // 步骤 4：评估论证强度
  const argumentStrength = assessArgumentStrength(missedRejections, evidenceGaps, disputes)

  // 步骤 5：计算关键词覆盖率（确定性启发式，不是实体论证置信度）
  const overallConfidence = computeReviewConfidence(disputes, argumentStrength)

  // 步骤 6：生成摘要
  const summary = buildReviewSummary(missedRejections, evidenceGaps, argumentStrength, overallConfidence)

  return {
    disputes,
    argumentStrength,
    missedRejections,
    evidenceGaps,
    overallConfidence,
    deterministic: true,
    summary,
  }
}

/**
 * 检测遗漏的驳回理由：通知书中有但最终产物未回应的驳回类型。
 *
 * 确定性检查：扫描 final_draft 文本是否包含各驳回类型对应的关键词。
 * 设计边界：同义词与语义等价不在本函数的判据内，未命中按字面未回应处理。
 *
 * @param finalDraft - 最终意见陈述书文本。
 * @param officeAction - 通知书结构化字段。
 * @returns 遗漏的驳回理由列表。
 */
export function detectMissedRejections(
  finalDraft: string,
  officeAction?: AdversaryReviewOfficeAction,
): string[] {
  if (officeAction?.rejectionTypes === undefined || officeAction.rejectionTypes.length === 0) {
    return []
  }

  const missedRejections: string[] = []

  for (const ground of officeAction.rejectionTypes) {
    const key = groundKey(ground)
    // `other` 未识别到具体条款，没有可核对的中文关键词，交由证据缺口的未评估项报告。
    if (key === 'other') continue
    // 字面判据：已知驳回类型检查其关键词表；未知 ground 无法验证，按未回应报告。
    const keywords = rejectionKeywordsFor(ground)
    const hasResponse = keywords !== undefined && keywords.some(kw => finalDraft.includes(kw))
    if (!hasResponse) {
      missedRejections.push(typeof ground === 'string' ? ground : String(ground))
    }
  }

  return missedRejections
}

/**
 * 检测证据缺口：论证缺少支撑证据。
 *
 * 确定性骨架：检查 final_draft 是否引用了 reference_documents 中的内容。
 * 设计边界：只检查字面引用，不评估证据的证明力。
 *
 * @param finalDraft - 最终意见陈述书文本。
 * @param referenceDocuments - 对比文件原文或引用信息。
 * @param officeAction - 通知书结构化字段。
 * @returns 证据缺口列表。
 */
export function detectEvidenceGaps(
  finalDraft: string,
  referenceDocuments: string,
  officeAction?: AdversaryReviewOfficeAction,
): string[] {
  const gaps: string[] = []

  // 检查 1：有对比文件但最终产物未引用可定位的文献标识；无可定位标识时保留未评估。
  if (referenceDocuments.trim().length > 0 && finalDraft.trim().length > 0) {
    const refKeywords = extractReferenceKeywords(referenceDocuments)
    const cited = refKeywords.some(keyword => referenceTokenPattern(keyword).test(finalDraft))
    if (!cited && refKeywords.length > 0) {
      gaps.push('最终产物未引用对比文件内容')
    }
  }

  // 检查 2：通知书提到创造性问题但最终产物未充分论证。
  // 驳回类型既可能是规范化的英文键，也可能是中文原文，两者都要识别。
  const raisesInventiveness = (officeAction?.rejectionTypes ?? []).some(
    ground => rejectionKeywordsFor(ground)?.includes('创造性') ?? false,
  )
  if (raisesInventiveness) {
    const hasInventivenessArgument = finalDraft.includes('创造性') || finalDraft.includes('A22.3')
    if (!hasInventivenessArgument) {
      gaps.push('通知书指出创造性问题但最终产物未论证')
    }
  }

  const raisesOther = (officeAction?.rejectionTypes ?? []).some(
    ground => groundKey(ground) === 'other',
  )
  if (raisesOther) {
    gaps.push('通知书含未识别到具体条款的驳回理由（other），关键词换位复核未评估')
  }

  return gaps
}

/**
 * 检测最终产物对权利要求的覆盖度。
 *
 * 确定性骨架：检查 finalDraft 是否引用了 claims 中的关键编号（权项号）。
 * 如果权利要求书包含编号权项（“权利要求 1”“权 1”等）但最终产物未提及任何
 * 编号，则报告覆盖缺口。
 * 设计边界：只检查权项编号是否被引用；是否实质回应每项权利要求由审查员判断。
 *
 * @param finalDraft - 最终意见陈述书文本。
 * @param claims - 权利要求书文本。
 * @returns 覆盖缺口列表。
 */
export function detectClaimsCoverage(finalDraft: string, claims: string): string[] {
  const gaps: string[] = []
  // Read standard numbered claims first, then keep inline "权利要求 N/权 N"
  // markers so both numbered claim documents and prose references are covered.
  const structured = deriveClaimRefs(claims).map(ref => ref.claimNo)
  const markers = [...claims.matchAll(/(?:权利要求|权)\s*(\d+)/gu)].map(match => Number(match[1]))
  const numbers = [...new Set([...structured, ...markers])].filter(value => Number.isSafeInteger(value) && value > 0)
  if (numbers.length === 0) return gaps
  const normalizedDraft = finalDraft.normalize('NFKC').replace(/\s+/gu, '')
  const cited = numbers.filter(number => new RegExp(`(?:权利要求|权)${String(number)}(?!\\d)|第${String(number)}项`, 'u').test(normalizedDraft))
  if (cited.length === 0) {
    gaps.push(`最终产物未引用任何权利要求编号（共 ${String(numbers.length)} 项权项标记未覆盖）`)
  }
  return gaps
}

/**
 * 关键词未命中驳回理由的启发式置信度。
 *
 * 低于 0.9：确定性骨架只做字面扫描，不能当高置信度实体判断。
 */
export const MISSED_REJECTION_HEURISTIC_CONFIDENCE = 0.6

/** 对比文件引用缺口的启发式置信度。 */
export const CITATION_GAP_HEURISTIC_CONFIDENCE = 0.75

/** 创造性论证缺口的启发式置信度。 */
export const INVENTIVENESS_GAP_HEURISTIC_CONFIDENCE = 0.7

/** 权利要求覆盖缺口的启发式置信度。 */
export const CLAIMS_COVERAGE_GAP_HEURISTIC_CONFIDENCE = 0.65

/**
 * 按证据缺口文案与通知书驳回类型归因法条；无可靠来源时返回 `unknown`，不默认 A22.3。
 *
 * @param gap - 证据缺口文案。
 * @param officeAction - 通知书结构化字段。
 * @returns 规范化法条编号或 `unknown`。
 */
export function statuteForEvidenceGap(
  gap: string,
  officeAction: AdversaryReviewOfficeAction | undefined,
): string {
  if (gap.includes('创造性')) return 'A22.3'
  if (gap.includes('权利要求')) return 'A26.4'
  if (gap.includes('对比文件')) {
    for (const ground of officeAction?.rejectionTypes ?? []) {
      const statute = GROUND_TO_STATUTE.get(ground)
      if (statute !== undefined) return statute
    }
    return 'unknown'
  }
  return 'unknown'
}

/**
 * 按证据缺口类型给出启发式置信度分档。
 * @param gap - 证据缺口文案。
 * @returns 置信度 [0,1]。
 */
export function confidenceForEvidenceGap(gap: string): number {
  if (gap.includes('对比文件')) return CITATION_GAP_HEURISTIC_CONFIDENCE
  if (gap.includes('创造性')) return INVENTIVENESS_GAP_HEURISTIC_CONFIDENCE
  if (gap.includes('权利要求')) return CLAIMS_COVERAGE_GAP_HEURISTIC_CONFIDENCE
  return INVENTIVENESS_GAP_HEURISTIC_CONFIDENCE
}

/**
 * 识别争议点：从最终产物角度识别需要关注的争议。
 *
 * @param officeAction - 通知书结构化字段。
 * @param missedRejections - 遗漏的驳回理由。
 * @param evidenceGaps - 证据缺口。
 * @returns 争议点列表。
 */
export function identifyReviewDisputes(
  officeAction: AdversaryReviewOfficeAction | undefined,
  missedRejections: string[],
  evidenceGaps: string[],
): AdversaryDispute[] {
  const disputes: AdversaryDispute[] = []

  // 从遗漏的驳回理由生成争议点
  for (const ground of missedRejections) {
    const statute = GROUND_TO_STATUTE.get(ground) ?? 'unknown'
    disputes.push({
      statute,
      claims: officeAction?.affectedClaims ?? [],
      point: `遗漏驳回理由：${ground}`,
      relation: 'missed_by_baseline',
      confidence: MISSED_REJECTION_HEURISTIC_CONFIDENCE,
      tag: 'heuristic',
    })
  }

  // 从证据缺口生成争议点：法条随缺口来源归因，不一律写 A22.3。
  for (const gap of evidenceGaps) {
    disputes.push({
      statute: statuteForEvidenceGap(gap, officeAction),
      claims: officeAction?.affectedClaims ?? [],
      point: `证据缺口：${gap}`,
      relation: 'disagreement',
      confidence: confidenceForEvidenceGap(gap),
      tag: 'heuristic',
    })
  }

  return disputes
}

/**
 * 评估论证强度。
 *
 * @param missedRejections - 遗漏的驳回理由。
 * @param evidenceGaps - 证据缺口。
 * @param disputes - 争议点。
 * @returns 论证强度评级。
 */
export function assessArgumentStrength(
  missedRejections: string[],
  evidenceGaps: string[],
  disputes: AdversaryDispute[],
): 'strong' | 'weak' | 'insufficient' {
  // 有遗漏的驳回理由 → insufficient
  if (missedRejections.length > 0) {
    return 'insufficient'
  }

  // 有多个证据缺口 → weak
  if (evidenceGaps.length >= 2) {
    return 'weak'
  }

  // 有高置信度争议点 → weak
  const highConfidenceDisputes = disputes.filter(d => d.confidence >= 0.8)
  if (highConfidenceDisputes.length > 0) {
    return 'weak'
  }

  // 否则 → strong
  return 'strong'
}

/**
 * 计算换位审查的关键词覆盖率（确定性启发式）。
 *
 * 该数值只反映关键词命中与争议点权重，**不是**对实体论证的置信度；摘要把它
 * 写成「关键词覆盖率」，报告同时带 `deterministic: true`。
 *
 * 公式：
 *   1. 无争议点时：strong → 0.8，否则 → 0.5（基线覆盖率）。
 *   2. 有争议点时：按置信度加权平均（权重 = 各争议点自身置信度），
 *      即 weightedAvg = Σ(confidence²) / Σ(confidence)，
 *      高置信度争议点对结果影响更大。
 *   3. 论证强度调整：strong × 1.0 / weak × 0.7 / insufficient × 0.4，
 *      结果裁剪到 [0, 1]。
 *
 * @param disputes - 争议点列表。
 * @param argumentStrength - 论证强度。
 * @returns 关键词覆盖率 [0,1]。
 */
export function computeReviewConfidence(
  disputes: AdversaryDispute[],
  argumentStrength: 'strong' | 'weak' | 'insufficient',
): number {
  if (disputes.length === 0) {
    return argumentStrength === 'strong' ? 0.8 : 0.5
  }

  // 基于争议点的加权平均
  const totalWeight = disputes.reduce((sum, d) => sum + d.confidence, 0)
  if (totalWeight === 0) return 0

  const weightedAvg = disputes.reduce((sum, d) => sum + d.confidence * d.confidence, 0) / totalWeight

  // 论证强度调整
  const strengthFactor = argumentStrength === 'strong' ? 1.0 : argumentStrength === 'weak' ? 0.7 : 0.4

  return Math.min(1, Math.max(0, weightedAvg * strengthFactor))
}

/**
 * 生成换位审查摘要。
 *
 * 摘要必须把确定性来源写出来：`overallConfidence` 是关键词覆盖率，不是模型级
 * 置信度；省略这层限定会让读者把启发式命中率当成实体论证评估。
 * @param missedRejections - 遗漏的驳回理由。
 * @param evidenceGaps - 证据缺口。
 * @param argumentStrength - 论证强度。
 * @param overallConfidence - 关键词覆盖率。
 * @returns 可读摘要（中文）。
 */
export function buildReviewSummary(
  missedRejections: string[],
  evidenceGaps: string[],
  argumentStrength: 'strong' | 'weak' | 'insufficient',
  overallConfidence: number,
): string {
  const parts: string[] = []

  parts.push(`论证强度：${argumentStrength === 'strong' ? '充分' : argumentStrength === 'weak' ? '部分不足' : '严重不足'}`)

  if (missedRejections.length > 0) {
    parts.push(`遗漏 ${missedRejections.length} 项驳回理由：${missedRejections.join('、')}`)
  }

  if (evidenceGaps.length > 0) {
    parts.push(`存在 ${evidenceGaps.length} 处证据缺口`)
  }

  parts.push(`关键词覆盖率：${(overallConfidence * 100).toFixed(1)}%（确定性启发式，非实体论证评估）`)

  return parts.join('；')
}

/** 换位复核除通知书驳回类型外仍接受的程序理由标签。 */
type LegacyRejectionGround =
  | 'utility'
  | 'claim-clarity'
  | 'necessary-features'
  | 'amendment'
  | 'utility-model-subject-matter'

/** 换位复核认识的驳回类型集合。 */
type ReviewRejectionGround = NoticeRejectionType | LegacyRejectionGround

/**
 * 驳回类型到中文关键词的完整闭集表（字面覆盖判据）。
 *
 * 通知书驳回类型的标签与词表取自 `notice/office-action.ts`，避免解析与复核两处漂移。
 * `other` 没有可核对的具体条款，空表表示未评估；关键词表不做同义词扩展或语义匹配。
 */
const REJECTION_KEYWORDS = {
  inventiveness: [...REJECTION_PATTERNS.inventiveness, '创造性', 'A22.3', '第二十二条第三款', '三步法'],
  novelty: [...REJECTION_PATTERNS.novelty, '新颖性', 'A22.2', '第二十二条第二款'],
  clarity: [...REJECTION_PATTERNS.clarity, '权利要求不清楚', 'A26.4', '第二十六条第四款'],
  support: [...REJECTION_PATTERNS.support, '说明书支持', 'A26.4', '第二十六条第四款'],
  disclosure: [...REJECTION_PATTERNS.disclosure, '说明不充分', 'A26.3', '第二十六条第三款'],
  scope: [...REJECTION_PATTERNS.scope, '修改超范围', 'A33', '第三十三条'],
  formal: [...REJECTION_PATTERNS.formal, REJECTION_LABELS.formal, '形式问题'],
  other: [],
  utility: ['实用性', 'A22.4', '第二十二条第四款'],
  'claim-clarity': ['权利要求不清楚', '不清楚', 'A26.4', '第二十六条第四款'],
  'necessary-features': ['必要技术特征', 'A26.4', '第二十六条第四款'],
  amendment: ['修改超范围', 'A33', '第三十三条'],
  'utility-model-subject-matter': ['不属于实用新型', '实用新型客体', '第2条第3款', '专利法第2条第3款', '客体'],
} satisfies Record<ReviewRejectionGround, readonly string[]>

/** 按小写类型键索引的关键词表。 */
const REJECTION_KEYWORD_MAP: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(REJECTION_KEYWORDS))

/**
 * 归一化驳回类型键；非字符串运行时值返回空串，避免在公开函数入口抛出 TypeError。
 * @param ground - 驳回类型键或中文关键词原文。
 * @returns 小写去空白后的键；不可用时为空串。
 */
function groundKey(ground: unknown): string {
  return typeof ground === 'string' ? ground.trim().toLowerCase() : ''
}

/**
 * 获取驳回类型对应的关键词（字面覆盖判据）。
 * @param ground - 驳回类型键或中文关键词原文。
 * @returns 关键词列表；未知类型返回 undefined，不能按英文字面判已回应。
 */
function rejectionKeywordsFor(ground: unknown): readonly string[] | undefined {
  const normalized = groundKey(ground)
  if (normalized.length === 0) return undefined
  const direct = REJECTION_KEYWORD_MAP.get(normalized)
  if (direct !== undefined) return direct
  for (const keywords of REJECTION_KEYWORD_MAP.values()) {
    if (keywords.some(keyword => keyword.toLowerCase() === normalized)) return keywords
  }
  return undefined
}

/** 对比文件标识提取上限。 */
const REFERENCE_TOKEN_LIMIT = 5

/** 单篇对比文件在终稿中可接受的引用标识：专利公开号或 D/对比文件 序号。 */
const D_LABEL = /^D\d+$/u

/**
 * 从对比文件文本提取可定位的引用标识：专利公开号、`D1` / `对比文件 N` 标号。
 *
 * 年份、日期、段落号与普通数字没有文献身份，不进入候选；没有可靠标识时返回空表，
 * 由调用方保留为未评估。
 * @param referenceDocuments - 对比文件原文或引用信息。
 * @returns 规范化后的引用标识列表（最多 5 个）。
 */
function extractReferenceKeywords(referenceDocuments: string): string[] {
  const tokens = extractCitations(referenceDocuments).map(citation => citation.documentNumber)
  for (const match of referenceDocuments.matchAll(/(?<![a-z0-9])D[\s\-]*(\d+)(?![a-z0-9])/giu)) {
    tokens.push(`D${match[1]}`)
  }
  for (const match of referenceDocuments.matchAll(/对比文件[\s\-]*(\d+)/gu)) {
    tokens.push(`D${match[1]}`)
  }
  return [...new Set(tokens)].slice(0, REFERENCE_TOKEN_LIMIT)
}

/**
 * 把引用标识编译为完整 token 边界的匹配式：允许排版空格/连字符与大小写差异，
 * 并要求前后不是字母或数字，避免编号子串误命中；D 标号同时接受「对比文件 N」写法。
 * @param token - 规范化的引用标识。
 * @returns 忽略大小写的匹配式。
 */
function referenceTokenPattern(token: string): RegExp {
  if (D_LABEL.test(token)) {
    const number = token.slice(1)
    return new RegExp(
      `(?:(?<![a-z0-9])D[\\s\\-]*${number}|对比文件[\\s\\-]*${number})(?![a-z0-9])`,
      'iu',
    )
  }
  const body = token.split('')
    .map(char => char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
    .join('[\\s\\-]*')
  return new RegExp(`(?<![a-z0-9])${body}(?![a-z0-9])`, 'iu')
}
