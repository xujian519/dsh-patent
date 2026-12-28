/**
 * 申请文件提交前审核的固定八门判定。
 *
 * 判定只读各门原子写入共享 state 的结论键，不解析模型报告文本；
 * 阶段降级、信号缺失或类型不符一律记为未评估，不能按“通过”处理。
 * 这是 `patent_filing_review_v1` 的 receipt 与 filing 质量账本共用的唯一判定口径。
 * @module @deepseek-ai/dsh-patent-core/filing-review/gates
 */

import { isRecord } from '@deepseek-ai/dsh-value'

/** 提交前审核的固定阶段与门 id（顺序即阶段顺序）。 */
export const FILING_REVIEW_GATES = [
  'spec_check',
  'figure_consistency',
  'enablement_report',
  'claim_breadth',
  'draft_review',
  'revision_ledger',
  'legal_gaps',
  'draft_quality',
] as const

/** 提交前审核门 id。 */
export type FilingReviewGate = (typeof FILING_REVIEW_GATES)[number]

/** 单门判定状态；未评估不等于通过。 */
export type FilingReviewGateStatus = 'passed' | 'failed' | 'unassessed'

/** 门级处置严重级。 */
export type FilingReviewSeverity = 'blocking' | 'revision'

/** 门级处置结论。 */
export type FilingReviewReadiness =
  | 'checks-clear'
  | 'revision-required'
  | 'blocking-follow-up'
  | 'undetermined'

/** 单门判定。 */
export type FilingReviewGateVerdict = {
  /** 门 id。 */
  readonly gate: FilingReviewGate
  /** 通过、未过或未评估。 */
  readonly status: FilingReviewGateStatus
  /** 判定依据（状态键、计数或降级原因）。 */
  readonly evidence: string
}

/** 门的展示标签、法条依据与处置严重级。 */
export type FilingReviewGateMeta = {
  /** 面向模型的门名称。 */
  readonly label: string
  /** 法条或来源判定依据。 */
  readonly provision: string
  /** 门失败的处置级别；`draft_quality` 是聚合门，按修订级计。 */
  readonly severity: FilingReviewSeverity
}

/** 固定八门的元数据。 */
export const FILING_REVIEW_GATE_META: Readonly<Record<FilingReviewGate, FilingReviewGateMeta>> = {
  spec_check: {
    label: '说明书与权利要求形式合规',
    provision: 'A26.3/A26.4 与细则形式要求（spec-check）',
    severity: 'blocking',
  },
  figure_consistency: {
    label: '附图标记双向一致性',
    provision: '专利法实施细则第二十一条（figure-consistency）',
    severity: 'blocking',
  },
  enablement_report: {
    label: '充分公开',
    provision: '专利法第26条第3款（enablement-report）',
    severity: 'revision',
  },
  claim_breadth: {
    label: '权利要求概括范围',
    provision: '专利法第26条第4款（claim-breadth）',
    severity: 'revision',
  },
  draft_review: {
    label: '撰写链换位审查',
    provision: '专利法第26条第3款、第26条第4款、第31条第1款、第33条（draft-review）',
    severity: 'revision',
  },
  revision_ledger: {
    label: '修订逐条销账',
    provision: 'draft-review 修订账本（revision-ledger）',
    severity: 'revision',
  },
  legal_gaps: {
    label: '法条缺口无阻断项',
    provision: '申请文件撰写质量法条汇总（legal-gaps filing）',
    severity: 'blocking',
  },
  draft_quality: {
    label: '稿件质量账本',
    provision: '七门综合判定（draft-quality-ledger）',
    severity: 'revision',
  },
}

/** 修订账本状态汇总。 */
export type FilingReviewRevisionLedger = {
  readonly status: 'cleared' | 'uncleared' | 'unassessed'
  readonly roundCount: number
  readonly persisting: number
  readonly dismissed: number
  readonly unclassified: number
}

/** 把布尔判定键折叠成一门结论。 */
function booleanGate(
  gate: FilingReviewGate,
  key: string,
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[],
): FilingReviewGateVerdict {
  if (degradedSteps.includes(gate)) {
    return { gate, status: 'unassessed', evidence: `阶段 ${gate} 降级，未产出判定` }
  }
  const value = state[key]
  if (typeof value === 'boolean') {
    return { gate, status: value ? 'passed' : 'failed', evidence: `state.${key} = ${String(value)}` }
  }
  return { gate, status: 'unassessed', evidence: `缺少 state.${key} 的布尔判定` }
}

/** 读取 figure-consistency 四态状态并折叠为一门结论。 */
function figureConsistencyGate(
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[],
): FilingReviewGateVerdict {
  if (degradedSteps.includes('figure_consistency')) {
    return { gate: 'figure_consistency', status: 'unassessed', evidence: '阶段 figure_consistency 降级，未产出判定' }
  }
  const status = state['figure_consistency_status']
  if (status === 'passed') {
    return { gate: 'figure_consistency', status: 'passed', evidence: 'state.figure_consistency_status = passed' }
  }
  if (status === 'not_applicable') {
    return {
      gate: 'figure_consistency',
      status: 'passed',
      evidence: 'state.figure_consistency_status = not_applicable（无附图或不适用）',
    }
  }
  if (status === 'failed') {
    const findings = Array.isArray(state['figure_consistency_findings'])
      ? state['figure_consistency_findings'].length
      : 0
    return {
      gate: 'figure_consistency',
      status: 'failed',
      evidence: `state.figure_consistency_status = failed（${String(findings)} 项发现）`,
    }
  }
  if (status === 'not_assessed') {
    return { gate: 'figure_consistency', status: 'unassessed', evidence: 'state.figure_consistency_status = not_assessed' }
  }
  return { gate: 'figure_consistency', status: 'unassessed', evidence: '缺少 figure_consistency_status 四态状态' }
}

/**
 * 读取修订账本状态；与 `revision-ledger`/质量账本同一清账口径。
 * @param state - 共享执行态（读 `revision_ledger_reconciliation`）。
 * @returns 账本状态与计数；字段缺失或类型不符记为未评估。
 */
export function readFilingRevisionLedger(state: Readonly<Record<string, unknown>>): FilingReviewRevisionLedger {
  const raw = state['revision_ledger_reconciliation']
  if (!isRecord(raw)) {
    return { status: 'unassessed', roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0 }
  }
  if (typeof raw['persisting'] !== 'number' || typeof raw['roundCount'] !== 'number'
    || (raw['dismissed'] !== undefined && typeof raw['dismissed'] !== 'number')
    || (raw['unclassified'] !== undefined && typeof raw['unclassified'] !== 'number')) {
    return { status: 'unassessed', roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0 }
  }
  const roundCount = raw['roundCount']
  const persisting = raw['persisting']
  const dismissed = raw['dismissed'] ?? 0
  const unclassified = raw['unclassified'] ?? 0
  if (roundCount === 0) {
    return { status: 'unassessed', roundCount, persisting, dismissed, unclassified }
  }
  const cleared = persisting === 0 && dismissed === 0 && unclassified === 0
  return { status: cleared ? 'cleared' : 'uncleared', roundCount, persisting, dismissed, unclassified }
}

/**
 * 读取 receipt 与门判定共用的有效修订账本：阶段降级时返回中性未评估账本，
 * 不沿用 state 中可能陈旧的已清账计数。
 * @param state - 共享执行态。
 * @param degradedSteps - 运行结果中的降级阶段 id。
 * @returns 有效修订账本。
 */
export function effectiveFilingRevisionLedger(
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[],
): FilingReviewRevisionLedger {
  if (degradedSteps.includes('revision_ledger')) {
    return { status: 'unassessed', roundCount: 0, persisting: 0, dismissed: 0, unclassified: 0 }
  }
  return readFilingRevisionLedger(state)
}

/** 修订账本门结论。 */
function revisionLedgerGate(
  degradedSteps: readonly string[],
  ledger: FilingReviewRevisionLedger,
): FilingReviewGateVerdict {
  if (degradedSteps.includes('revision_ledger')) {
    return { gate: 'revision_ledger', status: 'unassessed', evidence: '阶段 revision_ledger 降级，未产出判定' }
  }
  if (ledger.status === 'cleared') {
    return { gate: 'revision_ledger', status: 'passed', evidence: `revision_ledger_reconciliation：${String(ledger.roundCount)} 轮已清账` }
  }
  if (ledger.status === 'uncleared') {
    return {
      gate: 'revision_ledger',
      status: 'failed',
      evidence: `revision_ledger_reconciliation 未清账：persisting=${String(ledger.persisting)} dismissed=${String(ledger.dismissed)} unclassified=${String(ledger.unclassified)}`,
    }
  }
  return { gate: 'revision_ledger', status: 'unassessed', evidence: '缺少可用的 revision_ledger_reconciliation' }
}

/**
 * 计算前七门的判定（不含 `draft_quality` 聚合门）。
 * @param state - 共享执行态。
 * @param degradedSteps - 运行结果中的降级阶段 id。
 * @returns 前七门判定，顺序与 {@link FILING_REVIEW_GATES} 一致。
 */
export function evaluateFilingGateSignals(
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[],
): FilingReviewGateVerdict[] {
  const ledger = effectiveFilingRevisionLedger(state, degradedSteps)
  return [
    booleanGate('spec_check', 'spec_check_passed', state, degradedSteps),
    figureConsistencyGate(state, degradedSteps),
    booleanGate('enablement_report', 'enablement_passed', state, degradedSteps),
    booleanGate('claim_breadth', 'claim_breadth_passed', state, degradedSteps),
    booleanGate('draft_review', 'draft_review_passed', state, degradedSteps),
    revisionLedgerGate(degradedSteps, ledger),
    booleanGate('legal_gaps', 'legal_gaps_passed', state, degradedSteps),
  ]
}

/**
 * 由前七门判定聚合 `draft_quality` 门结论；不信任 state 里的质量矩阵快照。
 * @param verdicts - 前七门判定。
 * @param degradedSteps - 运行结果中的降级阶段 id。
 * @returns 聚合门判定。
 */
function aggregateDraftQualityGate(
  verdicts: readonly FilingReviewGateVerdict[],
  degradedSteps: readonly string[],
): FilingReviewGateVerdict {
  if (degradedSteps.includes('draft_quality')) {
    return { gate: 'draft_quality', status: 'unassessed', evidence: '阶段 draft_quality 降级，未产出判定' }
  }
  const failed = verdicts.filter(verdict => verdict.status === 'failed').length
  const unassessed = verdicts.filter(verdict => verdict.status === 'unassessed').length
  const passed = verdicts.filter(verdict => verdict.status === 'passed').length
  const evidence = `七门聚合：passed=${String(passed)} failed=${String(failed)} unassessed=${String(unassessed)}`
  if (failed > 0) return { gate: 'draft_quality', status: 'failed', evidence }
  if (unassessed > 0) return { gate: 'draft_quality', status: 'unassessed', evidence }
  return { gate: 'draft_quality', status: 'passed', evidence }
}

/**
 * 计算 `draft_quality` 聚合门判定：由前七门状态重新聚合，不使用可陈旧或伪造的质量矩阵。
 * @param state - 共享执行态（读前七门信号）。
 * @param degradedSteps - 运行结果中的降级阶段 id。
 * @returns 聚合门判定；前七门有失败则失败，有未评估则未评估，全部通过才通过。
 */
export function evaluateDraftQualityGate(
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[],
): FilingReviewGateVerdict {
  return aggregateDraftQualityGate(evaluateFilingGateSignals(state, degradedSteps), degradedSteps)
}

/**
 * 计算固定八门的全部判定。
 * @param state - 共享执行态。
 * @param degradedSteps - 运行结果中的降级阶段 id。
 * @returns 八门判定，顺序固定。
 */
export function evaluateFilingReviewGates(
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[],
): FilingReviewGateVerdict[] {
  const gates = evaluateFilingGateSignals(state, degradedSteps)
  return [...gates, aggregateDraftQualityGate(gates, degradedSteps)]
}

/**
 * 按门级严重级折叠处置结论。
 * @param verdicts - 门判定列表。
 * @returns 四档处置结论；失败优先于未评估。
 */
export function resolveFilingReviewReadiness(verdicts: readonly FilingReviewGateVerdict[]): FilingReviewReadiness {
  const failed = verdicts.filter(verdict => verdict.status === 'failed')
  if (failed.some(verdict => FILING_REVIEW_GATE_META[verdict.gate].severity === 'blocking')) {
    return 'blocking-follow-up'
  }
  if (failed.some(verdict => FILING_REVIEW_GATE_META[verdict.gate].severity === 'revision')) {
    return 'revision-required'
  }
  if (verdicts.length === 0 || verdicts.some(verdict => verdict.status === 'unassessed')) {
    return 'undetermined'
  }
  return 'checks-clear'
}
