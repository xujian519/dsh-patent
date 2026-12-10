/**
 * 修订域原子：revision-ledger（修订逐条对账，纯函数）。
 *
 * 读 draft-review 每轮追加的账本记录（`_revision_ledger_rounds`，跨回退保留），
 * 把各轮可执行争议点按稳定 finding id 折叠，逐条判定已销账、仍存在还是修订过程
 * 中新出现。首轮审查没有对账对象，报告为首轮基线。本原子只读账本，不重新调用
 * 审查模型，也不发出回退信号——回退由 draft-review 自己的类别级信号决定。
 */

import { type Atom } from '../../atom.ts'
import { type PipelineState, type StageExecuteInput, type StageHandler } from '../../handler.ts'
import {
  DRAFT_REVIEW_DISMISSAL_REASON_LABELS,
  REVISION_LEDGER_ROUNDS_KEY,
  readLedgerRounds,
  reconcileDraftReviewLedger,
  type DraftReviewLedgerEntry,
  type DraftReviewLedgerSummary,
} from '../../../draft-review/index.ts'

/** revision-ledger 原子：修订轮次的逐条销账对账。 */
export const revisionLedgerAtom: Atom = {
  name: 'revision-ledger',
  description: '修订逐条对账：按稳定 finding id 折叠 draft-review 各轮争议点，区分模型确认修复、模型驳回、未分类销账、仍存在与新增；只有模型确认修复才清账（纯函数，不调用模型）',
  category: 'gate',
  inputSchema: [REVISION_LEDGER_ROUNDS_KEY],
  outputSchema: ['revision_ledger_summary', 'revision_ledger_report', 'revision_ledger_reconciliation'],
}

/**
 * 组装对账结论文本。
 *
 * 本原子不发回退信号，文本不参与 `whenOutputMatches` 判定，因此不受
 * 「信号词须在首个句界前」约束；首行仍是总计数，方便日志一眼读。
 * 清账与否按末轮仍存在的条数判，不按曾标记条数判：全部销账就是已清账。
 * @param summary - 折叠后的对账汇总。
 * @returns 面向模型与日志的对账结论。
 */
function summarize(summary: DraftReviewLedgerSummary): string {
  const flagged = summary.entries.length
  if (flagged === 0) {
    return `修订对账通过（${summary.roundCount} 轮审查）：draft-review 未留下可执行争议点，无待销账条目。`
  }
  const counts = `模型确认修复 ${String(summary.fixed)} 项、模型驳回 ${String(summary.dismissed)} 项、未分类销账 ${String(summary.unclassified)} 项`
  if (summary.persisting === 0 && summary.dismissed === 0 && summary.unclassified === 0) {
    return `修订对账通过（${summary.roundCount} 轮审查）：曾标记 ${String(flagged)} 项；模型确认修复 ${String(summary.fixed)} 项。`
  }
  if (summary.persisting === 0) {
    return `修订对账待人工确认（${summary.roundCount} 轮审查）：曾标记 ${String(flagged)} 项；${counts}。`
  }
  const parts: string[] = [`共 ${String(flagged)} 项曾标记`, counts, `仍存在 ${String(summary.persisting)} 项`]
  parts.push(summary.introduced > 0 ? `其中本轮新增 ${String(summary.introduced)} 项` : '本轮新增 0 项')
  const reproductions = summary.entries.flatMap(entry => (
    entry.persisting && entry.lastDismissal !== undefined
      ? [{ findingId: entry.findingId, round: entry.lastDismissal.round }]
      : []
  ))
  if (reproductions.length > 0) {
    const shown = reproductions.slice(0, 3).map(entry => `${entry.findingId} 曾在第 ${String(entry.round)} 轮被模型驳回`)
    const more = reproductions.length > 3 ? `；等 ${String(reproductions.length)} 项` : ''
    parts.push(`复现 ${String(reproductions.length)} 项（${shown.join('；')}${more}）`)
  }
  return `修订对账未清账（${summary.roundCount} 轮审查）：${parts.join('，')}。`
}

/** 渲染单条 finding 的对账行。 */
function renderEntry(entry: DraftReviewLedgerEntry, lastRound: number): string {
  if (entry.persisting) {
    const status = entry.firstRound === lastRound
      ? `本轮新增（第 ${String(entry.firstRound)} 轮标记，仍存在）`
      : `仍存在（第 ${String(entry.firstRound)} 轮标记，末轮仍未解决）`
    const dismissal = entry.lastDismissal
    const reproduced = dismissal === undefined
      ? ''
      : `；曾在第 ${String(dismissal.round)} 轮被模型驳回，后复现`
    return `- ${entry.findingId}（${entry.provision}，${entry.locator}）：${status}${reproduced}`
  }
  const clearance = entry.clearance
  /* v8 ignore next -- fold assigns a clearance to every non-persisting entry. */
  if (clearance === undefined) {
    return `- ${entry.findingId}（${entry.provision}，${entry.locator}）：已销账（未记录处置）`
  }
  const note = clearance.note === undefined ? '' : `；说明：${clearance.note}`
  if (clearance.outcome === 'resolved') {
    return `- ${entry.findingId}（${entry.provision}，${entry.locator}）：已修复（模型确认，第 ${String(clearance.round)} 轮）${note}`
  }
  if (clearance.outcome === 'dismissed') {
    const reason = clearance.reason === undefined ? '未注明' : DRAFT_REVIEW_DISMISSAL_REASON_LABELS[clearance.reason]
    return `- ${entry.findingId}（${entry.provision}，${entry.locator}）：已驳回（模型判定，第 ${String(clearance.round)} 轮；理由：${reason}）${note}`
  }
  return `- ${entry.findingId}（${entry.provision}，${entry.locator}）：未分类销账（第 ${String(clearance.round)} 轮起未再出现，未声明原因）`
}

/**
 * 渲染逐条对账报告。
 * @param summary - 折叠后的对账汇总。
 * @returns 中文报告；首轮无记录时给出说明。
 */
function renderLedgerReport(summary: DraftReviewLedgerSummary): string {
  const lines: string[] = []
  if (summary.roundCount === 0) {
    return '修订对账：无 draft-review 轮次记录，未执行修订闭环。'
  }
  lines.push(`修订对账（${summary.roundCount} 轮审查）：`)
  lines.push(summarize(summary))
  if (summary.entries.length === 0) {
    lines.push('- 首轮审查即通过，无争议点需要销账。')
    return lines.join('\n')
  }
  for (const entry of summary.entries) {
    lines.push(renderEntry(entry, summary.lastRound))
  }
  lines.push('说明：定位（权项/特征）相同视为同一条问题；锚点措辞变化不影响销账判定；模型处置不等于人工复核。')
  return lines.join('\n')
}

/** revision-ledger 执行器：折叠账本并输出对账报告与结构化明细。 */
export class RevisionLedgerHandler implements StageHandler {
  readonly name = 'revision-ledger'
  readonly category = 'gate' as const

  /**
   * 对账 draft-review 的各轮争议点。
   * @param input - 阶段执行输入（state 携带 `_revision_ledger_rounds`）。
   * @returns `revision_ledger_summary`、`revision_ledger_report` 与结构化明细，或降级片段。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const rounds = readLedgerRounds(input.state[REVISION_LEDGER_ROUNDS_KEY])
    const summary = reconcileDraftReviewLedger(rounds)
    return {
      revision_ledger_summary: summarize(summary),
      revision_ledger_report: renderLedgerReport(summary),
      revision_ledger_reconciliation: summary,
    }
  }
}
