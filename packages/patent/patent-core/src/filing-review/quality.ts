/**
 * 提交前审核（filing）专用的稿件质量账本折叠。
 *
 * 与通用披露链的五门目录不同，filing 账本按固定七门（前七个审核阶段）
 * 折叠；第八门 `draft_quality` 自身由本账本产出，不重复入表。
 * 判定直接复用 {@link evaluateFilingGateSignals}，与 receipt 口径同源。
 * @module @deepseek-ai/dsh-patent-core/filing-review/quality
 */

import type {
  DraftQualityReadiness,
  DraftQualitySummary,
  DraftQualityVerdict,
} from '../quality/ledger.ts'
import {
  evaluateFilingGateSignals,
  FILING_REVIEW_GATE_META,
  resolveFilingReviewReadiness,
  type FilingReviewGate,
  type FilingReviewGateVerdict,
} from './gates.ts'

/** filing 质量账本的七门行 id，与门顺序一一对应。 */
const FILING_QUALITY_KEYS = [
  'spec_check_passed',
  'figure_consistency_status',
  'enablement_passed',
  'claim_breadth_passed',
  'draft_review_passed',
  'revision_ledger_cleared',
  'legal_gaps_passed',
] as const

/** filing 质量账本行对应的审核门。 */
const FILING_QUALITY_GATES: readonly FilingReviewGate[] = [
  'spec_check',
  'figure_consistency',
  'enablement_report',
  'claim_breadth',
  'draft_review',
  'revision_ledger',
  'legal_gaps',
]

/** 把一门判定转换为质量账本行。 */
function toVerdict(gate: FilingReviewGateVerdict, index: number): DraftQualityVerdict {
  const key = FILING_QUALITY_KEYS[index]
  /* v8 ignore next -- 两数组同长且按固定门顺序映射 */
  if (key === undefined) throw /* plain-error: 固定七门表与质量键表在构造上等长，此守卫只满足索引检查 */ new Error('filing quality key missing')
  const meta = FILING_REVIEW_GATE_META[gate.gate]
  return {
    key,
    label: meta.label,
    provision: meta.provision,
    status: gate.status,
    ...(gate.status === 'unassessed' ? { reason: gate.evidence } : {}),
  }
}

/**
 * 折叠 filing 提交前审核的前七门为质量账本汇总。
 * @param state - 共享执行态（各门原子写入的判定键）。
 * @param degradedSteps - 运行结果中的降级阶段 id。
 * @returns 七门质量账本汇总；未评估行不并入通过。
 */
export function reconcileFilingDraftQuality(
  state: Readonly<Record<string, unknown>>,
  degradedSteps: readonly string[] = [],
): DraftQualitySummary {
  const gateVerdicts = evaluateFilingGateSignals(state, degradedSteps)
  const verdicts = gateVerdicts.map(toVerdict)
  const passed = verdicts.filter(verdict => verdict.status === 'passed').length
  const failed = verdicts.filter(verdict => verdict.status === 'failed').length
  const unassessed = verdicts.filter(verdict => verdict.status === 'unassessed').length
  const assessed = passed + failed
  const readiness: DraftQualityReadiness = resolveFilingReviewReadiness(gateVerdicts)
  return {
    verdicts,
    passed,
    failed,
    unassessed,
    assessed,
    score: assessed === 0 ? 0 : Math.round((passed / assessed) * 100),
    passedAll: assessed > 0 && failed === 0 && unassessed === 0,
    readiness,
  }
}

/** filing 质量账本对应的门 id 列表，供渲染确定行顺序。 */
export { FILING_QUALITY_GATES }
