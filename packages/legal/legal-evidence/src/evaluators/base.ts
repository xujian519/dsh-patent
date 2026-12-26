/**
 * 证据判定器接口与基线评分辅助。
 *
 * 每类法定证据实现 `LegalEvidenceEvaluator` 接口，返回各维度的评分与理由。
 * 引擎按证据类型分派到对应的判定器。
 */

import type { LegalEvidenceDimensionJudgment, LegalEvidenceFinding, LegalEvidenceInput } from '../types.ts'

/** 证据判定器接口。 */
export interface LegalEvidenceEvaluator {
  /** 评估关联性。 */
  evaluateRelevance(input: LegalEvidenceInput): LegalEvidenceDimensionJudgment
  /** 评估合法性。 */
  evaluateLegality(input: LegalEvidenceInput): LegalEvidenceDimensionJudgment
  /** 评估真实性。 */
  evaluateAuthenticity(input: LegalEvidenceInput): LegalEvidenceDimensionJudgment
  /** 类型特定检查（返回发现列表）。 */
  checkFindings(input: LegalEvidenceInput): LegalEvidenceFinding[]
}

/** 单个维度的评估函数。 */
type LegalEvidenceAssessor = (input: LegalEvidenceInput) => LegalEvidenceDimensionJudgment

/**
 * 组装一个证据判定器。
 *
 * 关联性对所有法定证据类型采用同一套评分；合法性缺省也走通用评分，
 * 只有类型特有的合法性要点才单独提供。
 * @param parts - 真实性评估、可选合法性评估与类型特有检查。
 * @returns 完整的三性判定器。
 */
export function createEvaluator(parts: {
  assessAuthenticity: LegalEvidenceAssessor
  assessLegality?: LegalEvidenceAssessor
  checkFindings: (input: LegalEvidenceInput) => LegalEvidenceFinding[]
}): LegalEvidenceEvaluator {
  return {
    evaluateRelevance: evaluateGenericRelevance,
    evaluateLegality: parts.assessLegality ?? evaluateGenericLegality,
    evaluateAuthenticity: parts.assessAuthenticity,
    checkFindings: parts.checkFindings,
  }
}

/** 三性评分基线：证据记录本身的完备度起点。 */
export const TRIPLE_ATTRIBUTE_BASE = 0.5

/**
 * 字段是否填写了非空白内容。
 * @param value - 待检查的字段值。
 * @returns 是否包含非空白内容。
 */
export function hasText(value: string | undefined | null): boolean {
  return value !== undefined && value !== null && value.trim() !== ''
}

/** 可选布尔字段的三态规则投影参数。 */
export type TriStateFindingSpec = {
  /** 调用方声明的布尔值；undefined 表示未提供。 */
  value: boolean | undefined
  /** 规则 id。 */
  ruleId: string
  /** 失败或未评估时写入的严重度。 */
  severity: 'critical' | 'warning' | 'info'
  /** 显式为 true 时的理由。 */
  passedReason: string
  /** 显式为 false 时的理由。 */
  failedReason: string
  /** 未提供时的理由。 */
  unassessedReason: string
  /** 为 true 时通过态也产出 finding；默认通过态不产出发现。 */
  emitPassed?: boolean
  /** 通过态的严重度，默认 info。 */
  passedSeverity?: 'critical' | 'warning' | 'info'
}

/**
 * 把可选布尔字段投影成三态规则发现。
 *
 * `undefined` 不得写成否定事实，而是 `passed:false, notAssessed:true`；`false` 才是
 * 明确失败；`true` 仅有声明 `emitPassed` 的规则产出通过发现。
 * @param spec - 三态投影参数。
 * @returns 规则发现，或通过态不产出时返回 null。
 */
export function triStateFinding(spec: TriStateFindingSpec): LegalEvidenceFinding | null {
  if (spec.value === undefined) {
    return {
      ruleId: spec.ruleId,
      passed: false,
      notAssessed: true,
      reason: spec.unassessedReason,
      severity: spec.severity,
    }
  }
  if (!spec.value) {
    return {
      ruleId: spec.ruleId,
      passed: false,
      reason: spec.failedReason,
      severity: spec.severity,
    }
  }
  if (spec.emitPassed !== true) return null
  return {
    ruleId: spec.ruleId,
    passed: true,
    reason: spec.passedReason,
    severity: spec.passedSeverity ?? 'info',
  }
}

/** 原件/原物与其缺失说明的统一规则发现参数。 */
export type OriginalPresenceFindingSpec = {
  /** 是否提供原件/原物；undefined 表示未评估。 */
  hasOriginal: boolean | undefined
  /** 未提供时的说明。 */
  absenceReason: string | undefined
  /** 规则 id。 */
  ruleId: string
  /** 未提供且未说明原因时的严重度。 */
  missingSeverity: 'critical' | 'warning' | 'info'
  /** 原件或原物的名称。 */
  subject: '原件' | '原物'
}

/**
 * 原件/原物规则发现：区分已提供、已解释缺失、未解释缺失与未核实四种状态。
 *
 * 已说明缺失原因时保留说明并给出已解释状态，不把“已解释”写成“未说明原因”。
 * @param spec - 原始件状态与文案参数。
 * @returns 对应规则发现。
 */
export function originalPresenceFinding(spec: OriginalPresenceFindingSpec): LegalEvidenceFinding {
  if (spec.hasOriginal === undefined) {
    return {
      ruleId: spec.ruleId,
      passed: false,
      notAssessed: true,
      reason: `是否提供${spec.subject}未核实（hasOriginal 未填写）`,
      severity: spec.missingSeverity,
    }
  }
  if (spec.hasOriginal) {
    return {
      ruleId: spec.ruleId,
      passed: true,
      reason: `已提供${spec.subject}`,
      severity: 'info',
    }
  }
  if (hasText(spec.absenceReason)) {
    return {
      ruleId: spec.ruleId,
      passed: true,
      reason: `未提供${spec.subject}，但已说明原因：${spec.absenceReason}`,
      severity: 'info',
    }
  }
  return {
    ruleId: spec.ruleId,
    passed: false,
    reason: `未提供${spec.subject}且未说明原因`,
    severity: spec.missingSeverity,
  }
}

/**
 * 评分等级映射。
 * @param score - 0–1 的评分。
 * @returns 评分等级。
 */
export function levelFor(score: number): string {
  if (score >= 0.85) return 'high'
  if (score >= 0.65) return 'medium_high'
  if (score >= 0.45) return 'medium'
  return 'low'
}

/**
 * 组装一个维度的判定：评分夹紧到 `[0,1]`、推导等级、拼接理由或基础评分文案。
 *
 * 各证据类型的判定器共用同一尾部，改夹紧范围或兜底文案只需改这里。
 * @param dimension - 维度标识。
 * @param score - 未夹紧的评分。
 * @param reasons - 已命中的理由。
 * @param label - 判定标签（如「关联性」「书证真实性」）。
 * @returns 该维度的判定。
 */
export function dimensionJudgment(
  dimension: LegalEvidenceDimensionJudgment['dimension'],
  score: number,
  reasons: readonly string[],
  label: string,
): LegalEvidenceDimensionJudgment {
  const clamped = Math.max(0, Math.min(score, 1.0))
  return {
    dimension,
    score: clamped,
    level: levelFor(clamped),
    reasoning: reasons.length > 0 ? `${label}评估：${reasons.join('；')}` : `${label}评估：基础评分`,
  }
}

/**
 * 通用关联性评估：基于待证事实的明确性与证据内容的相关度。
 * @param input - 证据输入。
 * @returns 关联性判定。
 */
export function evaluateGenericRelevance(input: LegalEvidenceInput): LegalEvidenceDimensionJudgment {
  let score = TRIPLE_ATTRIBUTE_BASE
  const reasons: string[] = []
  if (hasText(input.factToProve)) {
    score += 0.15
    reasons.push('已明确待证事实')
  }
  if (hasText(input.content)) {
    score += 0.15
    reasons.push('已提供证据内容')
  }
  if (hasText(input.source)) {
    score += 0.1
    reasons.push('已记录证据来源')
  }
  return dimensionJudgment('relevance', score, reasons, '关联性')
}

/**
 * 通用合法性评估：基于收集合法性与形式合法性。
 * @param input - 证据输入。
 * @returns 合法性判定。
 */
export function evaluateGenericLegality(input: LegalEvidenceInput): LegalEvidenceDimensionJudgment {
  let score = TRIPLE_ATTRIBUTE_BASE
  const reasons: string[] = []
  if (input.collectionLegal === true) {
    score += 0.25
    reasons.push('证据收集合法')
  } else if (input.collectionLegal === false) {
    score -= 0.2
    reasons.push('证据收集合法性存疑')
  }
  if (input.formLegal === true) {
    score += 0.2
    reasons.push('证据形式合法')
  } else if (input.formLegal === false) {
    score -= 0.15
    reasons.push('证据形式合法性存疑')
  }
  if (hasText(input.source)) {
    score += 0.05
    reasons.push('已记录证据来源')
  }
  return dimensionJudgment('legality', score, reasons, '合法性')
}
