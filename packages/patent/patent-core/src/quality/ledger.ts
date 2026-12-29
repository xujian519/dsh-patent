/**
 * src/quality/ledger — draft-quality-ledger 用的确定性判定目录与折叠。
 *
 * 撰写链的下游门（spec-check、enablement-report、claim-breadth、legal-gaps、
 * revision-ledger）各自把布尔判定写进共享 state，但没有任何一处把它们合成一个
 * 可比较的质量标量。本模块按固定目录折叠这些既有输出：每行判定为通过、未过或
 * 未评估（上游阶段没跑、或原子降级没写键），只有已判定行参与标量计数，未评估行
 * 原样列出，避免把「没查」混进「查了没过」或「全过」。反套话分数（`slop_score`）
 * 是数值指标，通过线归 patent-tools 的 slop-gate 所有，这里只作信息行展示。
 */

import { assertNever } from '@deepseek-ai/dsh-util-values'
import { isRecord } from '@deepseek-ai/dsh-value'

/** 质量账本行 id：通用五门与 filing 七门共用同一类型。 */
export type DraftQualitySignalKey =
  | 'spec_check_passed'
  | 'enablement_passed'
  | 'claim_breadth_passed'
  | 'revision_ledger_cleared'
  | 'legal_gaps_passed'
  | 'figure_consistency_status'
  | 'draft_review_passed'

/** 门级处置严重级；不是单条缺陷的法律严重度。 */
export type DraftQualitySeverity = 'blocking' | 'revision'

/** 报告的门级处置结论。 */
export type DraftQualityReadiness =
  | 'checks-clear'
  | 'revision-required'
  | 'blocking-follow-up'
  | 'undetermined'

/** 单行质量判定。 */
export type DraftQualityVerdict = {
  /** state 键，也是行 id。 */
  key: DraftQualitySignalKey
  /** 面向报告的行标签。 */
  label: string
  /** 判定依据（法条或来源原子）。 */
  provision: string
  /** 通过 / 未过 / 未评估。 */
  status: 'passed' | 'failed' | 'unassessed'
  /** 未评估的原因（信号缺失或类型不符）。 */
  reason?: string
}

/** 质量标量汇总。 */
export type DraftQualitySummary = {
  /** 目录中的全部判定行，按目录顺序。 */
  verdicts: DraftQualityVerdict[]
  /** 通过行数。 */
  passed: number
  /** 未过行数。 */
  failed: number
  /** 未评估行数。 */
  unassessed: number
  /** 已判定行数（通过 + 未过）。 */
  assessed: number
  /** 0–100 的整数标量：通过 / 已判定；无已判定行时为 0。 */
  score: number
  /** 全部门判定通过且无未评估行时为 true。 */
  passedAll: boolean
  /** 门级处置结论；不是可提交的法律结论。 */
  readiness: DraftQualityReadiness
}

/** 判定目录条目：`key` 为 state 键，`label`/`provision` 供报告渲染。 */
type DraftQualitySignal = { readonly key: DraftQualitySignalKey; readonly label: string; readonly provision: string }

/**
 * 默认严重级映射；与 `legal-gaps` 的 block/warn 对齐，首版不开放 policy 参数。
 *
 * `enablement_passed` 是 `warn`，不是 `blocking`：`legal-gaps` 的
 * `ENABLEMENT_CHECK.severity` 为 `warn`，本模块不自行升级。
 */
const DRAFT_QUALITY_SEVERITY: Readonly<Record<DraftQualitySignalKey, DraftQualitySeverity>> = {
  spec_check_passed: 'blocking',
  enablement_passed: 'revision',
  claim_breadth_passed: 'revision',
  revision_ledger_cleared: 'revision',
  legal_gaps_passed: 'blocking',
  figure_consistency_status: 'blocking',
  draft_review_passed: 'revision',
}

const SPEC_CHECK_SIGNAL: DraftQualitySignal = { key: 'spec_check_passed', label: '说明书/权利要求形式合规', provision: 'A26.3/A26.4（spec-check）' }
const ENABLEMENT_SIGNAL: DraftQualitySignal = { key: 'enablement_passed', label: '充分公开实施例锚点', provision: 'A26.3（enablement-report）' }
const CLAIM_BREADTH_SIGNAL: DraftQualitySignal = { key: 'claim_breadth_passed', label: '上位概括锚点支撑', provision: 'A26.4（claim-breadth）' }
const REVISION_LEDGER_SIGNAL: DraftQualitySignal = { key: 'revision_ledger_cleared', label: '修订逐条销账', provision: 'draft-review 账本（revision-ledger）' }
const LEGAL_GAPS_SIGNAL: DraftQualitySignal = { key: 'legal_gaps_passed', label: '法条缺口无阻断项', provision: 'legal-gaps 汇总' }

/** 判定目录：目录顺序即报告行顺序。 */
export const DRAFT_QUALITY_SIGNALS: readonly DraftQualitySignal[] = [
  SPEC_CHECK_SIGNAL,
  ENABLEMENT_SIGNAL,
  CLAIM_BREADTH_SIGNAL,
  REVISION_LEDGER_SIGNAL,
  LEGAL_GAPS_SIGNAL,
]

/**
 * 折叠布尔判定键。
 * @param state - 共享执行态。
 * @param entry - 目录条目。
 * @returns 判定行；键缺失或非布尔时判未评估并写明原因。
 */
function readBooleanVerdict(state: Record<string, unknown>, entry: DraftQualitySignal): DraftQualityVerdict {
  const value = state[entry.key]
  if (value === undefined) {
    return { ...entry, status: 'unassessed', reason: '信号缺失：上游阶段未运行或已降级' }
  }
  if (typeof value !== 'boolean') {
    return { ...entry, status: 'unassessed', reason: `信号类型不是布尔（${typeof value}）` }
  }
  return { ...entry, status: value ? 'passed' : 'failed' }
}

/**
 * 把修订账本折叠成一行判定。
 * @param state - 共享执行态（读 `revision_ledger_reconciliation`）。
 * @returns 判定行；账本缺失或字段畸形时判未评估。
 */
export function revisionLedgerVerdict(state: Record<string, unknown>): DraftQualityVerdict {
  const raw = state.revision_ledger_reconciliation
  if (!isRecord(raw)) {
    return { ...REVISION_LEDGER_SIGNAL, status: 'unassessed', reason: '账本缺失：revision-ledger 阶段未运行或已降级' }
  }
  if (typeof raw.persisting !== 'number' || typeof raw.roundCount !== 'number') {
    return { ...REVISION_LEDGER_SIGNAL, status: 'unassessed', reason: '账本字段类型不符（persisting/roundCount 非数值）' }
  }
  if (raw.dismissed !== undefined && typeof raw.dismissed !== 'number') {
    return { ...REVISION_LEDGER_SIGNAL, status: 'unassessed', reason: '账本字段类型不符（dismissed 非数值）' }
  }
  if (raw.unclassified !== undefined && typeof raw.unclassified !== 'number') {
    return { ...REVISION_LEDGER_SIGNAL, status: 'unassessed', reason: '账本字段类型不符（unclassified 非数值）' }
  }
  if (raw.roundCount === 0) {
    return { ...REVISION_LEDGER_SIGNAL, status: 'unassessed', reason: '无审查轮次记录：draft-review 未执行修订闭环' }
  }
  const cleared = raw.persisting === 0 && (raw.dismissed ?? 0) === 0 && (raw.unclassified ?? 0) === 0
  return { ...REVISION_LEDGER_SIGNAL, status: cleared ? 'passed' : 'failed' }
}

/**
 * 按严重级折叠门级处置结论。
 *
 * 失败优先于未评估；剩余情况只要存在未评估行或没有已判定行，结论保持未定。
 * @param verdicts - 目录顺序的判定行。
 * @returns 四档之一。
 */
function resolveReadiness(verdicts: readonly DraftQualityVerdict[]): DraftQualityReadiness {
  const failed = verdicts.filter(verdict => verdict.status === 'failed')
  if (failed.some(verdict => DRAFT_QUALITY_SEVERITY[verdict.key] === 'blocking')) return 'blocking-follow-up'
  if (failed.some(verdict => DRAFT_QUALITY_SEVERITY[verdict.key] === 'revision')) return 'revision-required'
  const assessed = verdicts.filter(verdict => verdict.status !== 'unassessed').length
  if (assessed === 0 || verdicts.some(verdict => verdict.status === 'unassessed')) return 'undetermined'
  return 'checks-clear'
}

/**
 * 折叠全部质量信号。
 * @param state - 共享执行态（各门原子的输出键）。
 * @returns 标量汇总；目录顺序固定，与信号是否在场无关。
 */
export function reconcileDraftQuality(state: Record<string, unknown>): DraftQualitySummary {
  const verdicts = DRAFT_QUALITY_SIGNALS.map(signal =>
    signal === REVISION_LEDGER_SIGNAL ? revisionLedgerVerdict(state) : readBooleanVerdict(state, signal),
  )
  return summarizeDraftQuality(verdicts, resolveReadiness(verdicts))
}

/**
 * 按判定行折叠标量汇总；只有已判定行参与计数，未评估行原样列出。
 * @param verdicts - 目录顺序的判定行。
 * @param readiness - 门级处置结论，由调用方按各自口径折叠。
 * @returns 标量汇总。
 */
export function summarizeDraftQuality(
  verdicts: readonly DraftQualityVerdict[],
  readiness: DraftQualityReadiness,
): DraftQualitySummary {
  const passed = verdicts.filter(verdict => verdict.status === 'passed').length
  const failed = verdicts.filter(verdict => verdict.status === 'failed').length
  const unassessed = verdicts.filter(verdict => verdict.status === 'unassessed').length
  const assessed = passed + failed
  return {
    verdicts: [...verdicts],
    passed,
    failed,
    unassessed,
    assessed,
    score: assessed === 0 ? 0 : Math.round((passed / assessed) * 100),
    passedAll: assessed > 0 && failed === 0 && unassessed === 0,
    readiness,
  }
}

const STATUS_ICON: Record<DraftQualityVerdict['status'], string> = {
  passed: '✅ 通过',
  failed: '⚠️ 未过',
  unassessed: '◻️ 未评估',
}

/**
 * 渲染质量标量首行。
 * @param summary - 折叠后的汇总。
 * @returns 一行结论，含标量与三类计数。
 */
export function renderDraftQualityHeadline(summary: DraftQualitySummary): string {
  if (summary.assessed === 0) {
    return `稿件质量标量 0/100（已判定 0/${String(summary.verdicts.length)} 项）：无可用质量信号，全部未评估。`
  }
  const verdict = summary.passedAll ? '全部通过' : summary.failed > 0 ? `未过 ${String(summary.failed)} 项` : `未评估 ${String(summary.unassessed)} 项`
  return `稿件质量标量 ${String(summary.score)}/100（已判定 ${String(summary.assessed)}/${String(summary.verdicts.length)} 项）：通过 ${String(summary.passed)} 项，${verdict}。`
}

/**
 * 渲染门级处置结论。
 *
 * `checks-clear` 使用固定判词，明确不等于可提交的法律结论。有失败且另有
 * 未评估行时，结论保留失败档位并写明未评估数。
 * @param summary - 折叠后的汇总。
 * @returns 一行处置结论。
 */
export function renderDraftQualityReadiness(summary: DraftQualitySummary): string {
  const unassessed = summary.unassessed > 0 ? `；另有 ${String(summary.unassessed)} 项未评估` : ''
  switch (summary.readiness) {
    case 'checks-clear':
      return '处置结论：全部检查通过（不代表已满足全部法定提交条件）。'
    case 'revision-required':
      return `处置结论：存在修订级门未过，需进入修订${unassessed}。`
    case 'blocking-follow-up':
      return `处置结论：存在阻断级门未过，先处理阻断项${unassessed}。`
    case 'undetermined':
      return `处置结论：已判定 ${String(summary.assessed)}/${String(summary.verdicts.length)} 项，未评估 ${String(summary.unassessed)} 项，结论未定；不得当作通过。`
    /* v8 ignore next -- closed DraftQualityReadiness union; assertNever checks exhaustiveness at compile time. */
    default:
      return assertNever(summary.readiness, 'DraftQualityReadiness')
  }
}

/**
 * 渲染逐条质量矩阵报告。
 * @param state - 共享执行态（同时读 `slop_score` 作信息行）。
 * @param summary - 折叠后的汇总。
 * @returns 中文报告：首行标量，随后逐条判定与信息行。
 */
export function renderDraftQualityReport(
  state: Record<string, unknown>,
  summary: DraftQualitySummary,
  heading = '稿件质量账本（确定性汇总，不调用模型）：',
): string {
  const lines: string[] = [
    heading,
    renderDraftQualityHeadline(summary),
    renderDraftQualityReadiness(summary),
  ]
  for (const verdict of summary.verdicts) {
    const detail = verdict.status === 'unassessed' ? `——${verdict.reason ?? '未挂接任何质量信号'}` : ''
    lines.push(`- ${verdict.label}（${verdict.provision}）：${STATUS_ICON[verdict.status]}${detail}`)
  }
  const slopScore = state.slop_score
  if (typeof slopScore === 'number') {
    lines.push(`- 反套话评分（slop-gate，信息行不计入标量）：${String(slopScore)}`)
  } else {
    lines.push('- 反套话评分（slop-gate，信息行不计入标量）：◻️ 未评估——`slop_score` 缺失')
  }
  lines.push('说明：标量只统计已判定行；未评估行需人工复核或在报告里明示，不得当作通过。')
  return lines.join('\n')
}
