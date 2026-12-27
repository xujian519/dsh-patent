/**
 * 质量域原子：draft-quality-ledger（稿件质量账本，纯函数）。
 *
 * 按固定目录折叠 spec-check、enablement-report、claim-breadth、revision-ledger、
 * legal-gaps 已写入 state 的判定，合成逐条矩阵与 0–100 标量；`slop_score` 只作
 * 信息行（通过线归 slop-gate 所有）。缺信号判未评估并写明原因，不并入通过。
 * 本原子不调用模型，也不发出回退信号——各门的回退归各自的阶段所有者。
 */

import { type Atom } from '../../atom.ts'
import { getStateString, type PipelineState, type StageExecuteInput, type StageHandler } from '../../handler.ts'
import {
  reconcileDraftQuality,
  renderDraftQualityHeadline,
  renderDraftQualityReadiness,
  renderDraftQualityReport,
} from '../../../quality/index.ts'
import { reconcileFilingDraftQuality } from '../../../filing-review/quality.ts'

/** filing 审核前七门的阶段 id，顺序与审核门一致。 */
const FILING_GATE_STAGE_IDS = [
  'spec_check',
  'figure_consistency',
  'enablement_report',
  'claim_breadth',
  'draft_review',
  'revision_ledger',
  'legal_gaps',
] as const

/**
 * 从前七门的阶段输出识别降级阶段。执行器把降级阶段输出记为
 * `[WORKFLOW_DEGRADED] …`，即使 handler 同时写入了判定键，也从账本里剔除该门。
 * @param state - 共享执行态。
 * @returns 降级阶段 id 列表。
 */
function degradedFilingStages(state: Readonly<PipelineState>): string[] {
  return FILING_GATE_STAGE_IDS.filter((stageId) => {
    const output = state[stageId]
    return typeof output === 'string' && output.startsWith('[WORKFLOW_DEGRADED]')
  })
}

/** Stage output key -> draft quality signal keys that stage can populate. */
const STAGE_SIGNAL_KEYS: Readonly<Record<string, readonly string[]>> = {
  spec_check: ['spec_check_passed'],
  figure_consistency: ['figure_consistency_status'],
  enablement_report: ['enablement_passed'],
  claim_breadth: ['claim_breadth_passed'],
  draft_review: ['draft_review_passed'],
  revision_ledger: ['revision_ledger_reconciliation'],
  legal_gaps: ['legal_gaps_passed'],
}

/**
 * Remove signal keys whose source stage explicitly degraded, even when the
 * stage still wrote a boolean verdict. The generic (non-filing) ledger folds
 * those as unassessed instead of counting a degraded run as passed.
 * @param state - Shared execution state.
 * @returns A detached state with degraded stage signals removed.
 */
function stateWithoutDegradedSignals(state: Readonly<PipelineState>): PipelineState {
  const cleaned: PipelineState = { ...state }
  for (const [stageId, signalKeys] of Object.entries(STAGE_SIGNAL_KEYS)) {
    const output = state[stageId]
    if (typeof output !== 'string' || !output.startsWith('[WORKFLOW_DEGRADED]')) continue
    for (const key of signalKeys) cleaned[key] = undefined
  }
  return cleaned
}

/** draft-quality-ledger 原子：下游门判定的确定性合成。 */
export const draftQualityLedgerAtom: Atom = {
  name: 'draft-quality-ledger',
  description: '稿件质量账本：折叠形式合规、充分公开、概括支撑、修订销账、法条缺口五门判定为逐条矩阵与 0–100 标量，并给出四档处置结论；profile=filing 时按提交前审核七门折叠；反套话分作信息行（纯函数，不调用模型）',
  category: 'gate',
  inputSchema: [
    'profile',
    'spec_check_passed',
    'figure_consistency_status',
    'enablement_passed',
    'claim_breadth_passed',
    'draft_review_passed',
    'revision_ledger_reconciliation',
    'legal_gaps_passed',
    'slop_score',
  ],
  outputSchema: ['draft_quality_summary', 'draft_quality_report', 'draft_quality_matrix'],
}

/** draft-quality-ledger 执行器：折叠质量信号并输出矩阵、标量与报告。 */
export class DraftQualityLedgerHandler implements StageHandler {
  readonly name = 'draft-quality-ledger'
  readonly category = 'gate' as const

  /**
   * 合成稿件质量账本。
   * @param input - 阶段执行输入（state 携带各门判定键；缺键判未评估，不降级）。
   * @returns `draft_quality_summary`（首行标量结论与第二行处置结论）、`draft_quality_report` 与结构化矩阵。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const filing = getStateString(input.state, 'profile', '') === 'filing'
    const foldedState = filing ? input.state : stateWithoutDegradedSignals(input.state)
    const summary = filing
      ? reconcileFilingDraftQuality(input.state, degradedFilingStages(input.state))
      : reconcileDraftQuality(foldedState)
    return {
      draft_quality_summary: `${renderDraftQualityHeadline(summary)}\n${renderDraftQualityReadiness(summary)}`,
      draft_quality_report: renderDraftQualityReport(
        foldedState,
        summary,
        filing ? '申请文件提交前审核质量账本（确定性汇总，不调用模型）：' : undefined,
      ),
      draft_quality_matrix: summary,
    }
  }
}
