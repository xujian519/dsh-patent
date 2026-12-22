/**
 * 证据域原子：evidence-check（无效/复审证据形式、期限与关联性审查）。
 *
 * 无效宣告与复审程序中，证据能否被采纳先于证据的证明力判断。本原子做确定性核对：
 * - 形式：证据须有可识别的名称/来源；外文证据须附中文译本；域外证据须公证、认证
 *   （公开出版物等法定免除情形由调用方以 `notarizedExempt`/`legalizedExempt` 声明）；
 *   证人证言须载明证人身份；内容哈希与原文摘录可对应时校验完整性。同一份证据可同时
 *   命中多项形式（例如域外外文对比文件），各项检查独立运行，不按单一分类短路。
 * - 期限：`submittedAt` 晚于举证期限且没有正当理由的，列为阻断项；有理由的降为提示，
 *   由合议组决定是否采纳。举证期限由调用方显式给出，本原子不从程序文书推断。
 * - 关联性：证据须说明所依据的无效/复审理由或关联的权利要求，否则列为提示项。
 *
 * 公开日检查只针对类型为现有技术的证据：公开日不早于现有技术截止日（申请日与
 * 优先权日中较早者）的，不构成现有技术。A24 宽限期标注不在本原子判断，标注后
 * 只降为提示并转交时间基准/检索过滤处理。
 *
 * 证据真实性、证明力与公开内容的实质比对不属于确定性核对范围，报告末尾固定写明
 * 这一限制。未提供证据清单时报告“未执行”并放行，避免把“没有输入”误当成“证据合格”。
 *
 * 字段读取与形式识别在 evidence-check-fields.ts，期限与现有技术截止日解析在
 * evidence-check-time.ts，逐条核对与完整性校验在 evidence-check-entry.ts；本模块保留
 * 既有导出路径，只做报告渲染与执行器编排。
 */

import { type Atom } from '../../atom.ts'
import { type PipelineState, type StageExecuteInput, type StageHandler } from '../../handler.ts'
import { degraded } from './llm.ts'
import { isRecord, resolveTrimmedKey } from './state-keys.ts'
import {
  classifyForms,
  displayName,
  firstText,
  type EvidenceForms,
} from './evidence-check-fields.ts'
import {
  checkDeadline,
  checkEntry,
  type EntryContext,
  type EntryResult,
  type EvidenceCheckPending,
} from './evidence-check-entry.ts'
import {
  resolveDeadline,
  resolveReference,
  type ResolvedDeadline,
  type ResolvedReference,
} from './evidence-check-time.ts'

export type {
  EvidenceCheckSeverity,
  EvidenceCheckViolation,
  EvidenceCheckPending,
} from './evidence-check-entry.ts'

/** 证据清单默认所在的状态键。 */
export const DEFAULT_EVIDENCE_KEY = 'evidence'

/** 举证期限默认所在的状态键。 */
export const DEFAULT_EVIDENCE_DEADLINE_KEY = 'evidence_deadline'

/** 现有技术截止日默认所在的状态键（time-baseline 的产出）。 */
export const DEFAULT_EVIDENCE_REFERENCE_DATE_KEY = 'reference_date'

/** 申请日默认所在的状态键。 */
export const DEFAULT_EVIDENCE_FILING_DATE_KEY = 'filing_date'

/** 优先权日默认所在的状态键。 */
export const DEFAULT_EVIDENCE_PRIORITY_DATE_KEY = 'priority_date'

/** evidence-check 原子：核对无效/复审证据的形式、期限与关联性。 */
export const evidenceCheckAtom: Atom = {
  name: 'evidence-check',
  description:
    '无效/复审证据审查：证据形式（名称/来源、外文译本、域外公证认证、证人身份、内容完整性）、举证期限与争点关联性；缺证据清单时报告未执行',
  category: 'gate',
  inputSchema: [
    DEFAULT_EVIDENCE_KEY,
    DEFAULT_EVIDENCE_DEADLINE_KEY,
    DEFAULT_EVIDENCE_REFERENCE_DATE_KEY,
    DEFAULT_EVIDENCE_FILING_DATE_KEY,
    DEFAULT_EVIDENCE_PRIORITY_DATE_KEY,
  ],
  outputSchema: [
    'evidence_check_report',
    'evidence_check_passed',
    'evidence_check_violations',
    'evidence_check_pending',
  ],
}

/**
 * 渲染证据审查报告。
 * @param params - 证据条数、期限、截止日、逐条结果与清单级待核项。
 * @returns 面向模型与人工复核的报告。
 */
function renderReport(params: {
  count: number
  deadline: ResolvedDeadline
  reference: ResolvedReference
  entries: Array<{ ctx: EntryContext; result: EntryResult }>
  listPending: EvidenceCheckPending[]
}): string {
  const violations = params.entries.flatMap(entry => entry.result.violations)
  const blocks = violations.filter(item => item.severity === 'block').length
  const warns = violations.length - blocks
  const pendingCount =
    params.entries.flatMap(entry => entry.result.pending).length + params.listPending.length
  const verdict = blocks > 0 ? '未通过' : '通过'

  const deadlineText =
    'missing' in params.deadline
      ? '举证期限：未提供（期限检查未评估）'
      : `举证期限：${params.deadline.text}`
  const referenceText =
    'missing' in params.reference
      ? '现有技术截止日：未提供（公开日检查未评估）'
      : `现有技术截止日：${params.reference.text}（${
        params.reference.basis === 'priority-date'
          ? '优先权日'
          : params.reference.basis === 'reference-date'
            ? '指定截止日'
            : '申请日'
      }）`

  const lines = [
    `证据审查（无效/复审）：${verdict}（阻断 ${blocks} 项，提示 ${warns} 项，待核 ${pendingCount} 项）`,
    `- 证据 ${params.count} 条；${deadlineText}；${referenceText}`,
  ]

  for (const { ctx, result } of params.entries) {
    const name = displayName(ctx.record, ctx.index)
    const kindLabel = formLabel(ctx.forms)
    if (result.violations.length === 0 && result.pending.length === 0) {
      lines.push(`- ${ctx.label}《${name}》${kindLabel}：通过`)
      continue
    }
    lines.push(`- ${ctx.label}《${name}》${kindLabel}：`)
    for (const item of result.violations) {
      const flag = item.severity === 'block' ? '阻断' : '提示'
      lines.push(`  - [${flag}] ${item.code}：${item.message}`)
    }
    for (const item of result.pending) {
      lines.push(`  - [待核] ${item.code}：${item.message}`)
    }
  }

  if (params.listPending.length > 0) {
    lines.push('- 清单级待核：')
    for (const item of params.listPending) {
      lines.push(`  - ${item.code}：${item.message}`)
    }
  }

  lines.push(
    '限制说明：本原子只核对形式、举证期限与关联性；证据真实性、证明力以及公开内容的实质比对仍需人工复核。',
  )
  return lines.join('\n')
}

/**
 * 证据形式属性对应的报告标签，按固定顺序拼接。
 * @param forms - 证据形式属性集合。
 * @returns 形如 `[现有技术/外文证据]` 的标签；全部未命中时为空串。
 */
function formLabel(forms: EvidenceForms): string {
  const labels: string[] = []
  if (forms.priorArt) labels.push('现有技术')
  if (forms.foreignLanguage) labels.push('外文证据')
  if (forms.overseas) labels.push('域外证据')
  if (forms.witness) labels.push('证人证言')
  if (forms.electronic) labels.push('电子数据')
  return labels.length > 0 ? `[${labels.join('/')}]` : ''
}

/** evidence-check 执行器：逐条核对证据的形式、期限与关联性。 */
export class EvidenceCheckHandler implements StageHandler {
  readonly name = 'evidence-check'
  readonly category = 'gate' as const

  /**
   * 执行证据审查。
   * @param input - 阶段执行输入（证据清单、举证期限与时间基准）。
   * @returns 报告（主输出）、是否通过、违规项与待核项。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const state = input.state
    const evidenceKey = resolveTrimmedKey(state, 'evidence_key', DEFAULT_EVIDENCE_KEY)
    if (evidenceKey === undefined) return degraded('evidence-check', 'params.evidence_key 必须是非空字符串')
    const deadlineKey = resolveTrimmedKey(state, 'deadline_key', DEFAULT_EVIDENCE_DEADLINE_KEY)
    if (deadlineKey === undefined) return degraded('evidence-check', 'params.deadline_key 必须是非空字符串')
    const referenceKey = resolveTrimmedKey(state, 'reference_date_key', DEFAULT_EVIDENCE_REFERENCE_DATE_KEY)
    if (referenceKey === undefined) return degraded('evidence-check', 'params.reference_date_key 必须是非空字符串')
    const filingKey = resolveTrimmedKey(state, 'filing_date_key', DEFAULT_EVIDENCE_FILING_DATE_KEY)
    if (filingKey === undefined) return degraded('evidence-check', 'params.filing_date_key 必须是非空字符串')
    const priorityKey = resolveTrimmedKey(state, 'priority_date_key', DEFAULT_EVIDENCE_PRIORITY_DATE_KEY)
    if (priorityKey === undefined) return degraded('evidence-check', 'params.priority_date_key 必须是非空字符串')

    const rawList = state[evidenceKey]
    if (rawList === undefined) {
      return {
        evidence_check_report: [
          '证据审查（无效/复审）：未执行（未提供证据清单）',
          `- 未找到 state.${evidenceKey}；本阶段未核对证据形式、举证期限与关联性`,
          '限制说明：本原子只核对形式、举证期限与关联性；证据真实性、证明力以及公开内容的实质比对仍需人工复核。',
        ].join('\n'),
        // 未执行必须落成待核项：只读过 passed 的下游会把它读成「已评估且无违规」。
        evidence_check_passed: true,
        evidence_check_violations: [],
        evidence_check_pending: [{
          code: 'EVID-NOT-RUN',
          label: '-',
          message: `未提供证据清单（state.${evidenceKey}），证据形式、举证期限与关联性均未评估`,
        }],
      }
    }
    if (!Array.isArray(rawList)) {
      return degraded('evidence-check', `state.${evidenceKey} 不是数组（证据清单）`)
    }

    const deadline = resolveDeadline(state, deadlineKey)
    if ('error' in deadline) return degraded('evidence-check', deadline.error)
    const reference = resolveReference(state, referenceKey, filingKey, priorityKey)
    if ('error' in reference) return degraded('evidence-check', reference.error)
    const listPending: EvidenceCheckPending[] = []
    if ('missing' in deadline) {
      listPending.push({
        code: 'EVID-TIME-DEADLINE',
        label: '-',
        message: `未提供举证期限（state.${deadlineKey}），期限检查未评估`,
      })
    }

    const entries: Array<{ ctx: EntryContext; result: EntryResult }> = []
    for (const [index, raw] of rawList.entries()) {
      const label = `证据${index + 1}`
      if (!isRecord(raw)) return degraded('evidence-check', `${label} 条目不是对象`)
      const forms = classifyForms(firstText(raw, ['type', 'evidenceType', 'kind']))
      const ctx: EntryContext = { record: raw, label, index, forms }

      const entryResult = checkEntry(ctx, reference)
      if (entryResult.error !== undefined) return degraded('evidence-check', `${label} ${entryResult.error}`)
      const deadlineResult = checkDeadline(ctx, deadline)
      if (deadlineResult.error !== undefined) return degraded('evidence-check', `${label} ${deadlineResult.error}`)
      entries.push({
        ctx,
        result: {
          violations: [...entryResult.violations, ...deadlineResult.violations],
          pending: [...entryResult.pending, ...deadlineResult.pending],
        },
      })
    }

    const allViolations = entries.flatMap(entry => entry.result.violations)
    const passed = !allViolations.some(item => item.severity === 'block')
    return {
      evidence_check_report: renderReport({
        count: rawList.length,
        deadline,
        reference,
        entries,
        listPending,
      }),
      evidence_check_passed: passed,
      evidence_check_violations: allViolations,
      evidence_check_pending: [...entries.flatMap(entry => entry.result.pending), ...listPending],
    }
  }
}
