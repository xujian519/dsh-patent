/**
 * 答复域原子：response-ledger（答复合规账本）。
 *
 * 把答复链上四个确定性检查的 finding 折叠成一本可销账的矩阵：答复规范检查（合规与
 * 表达质量两个通道）、换位审查、修改依据检查、权项形式检查。此前每个检查各写各的
 * 报告键，交付前没人能回答「这一轮还剩几条硬性缺陷没销」。
 *
 * 四个源都已是结构化数组，本模块只做字段映射与稳定 id 生成，**不做文本解析**——靠正则
 * 读中文报告会在规则改名或措辞调整时静默少算。读不到数组时该源记为「未提供结构化
 * 结果」并出现在 `sourcesMissing`，不当作「无问题」。
 *
 * `office_action` 的解析冲突是可选源：通知书结构化解析会显式列出同一字段取值不一致之处，
 * 它是可核对的观测而非新检查，缺失或没有冲突都不影响 `passed`。
 *
 * 跨轮销账需要上一轮制品，制品存储由块 D 提供；`__artifacts.previous_ledger` 缺失时按
 * 单轮处理，本模块不依赖块 D。
 */

import {
  degraded,
  type Atom,
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
} from '@deepseek-ai/dsh-patent-core'
import { asRecord } from '@deepseek-ai/dsh-value'

/** 账本收录的检查源；`parse-conflict` 是可选源。 */
export type ResponseLedgerSource =
  | 'response-check'
  | 'adversary-review'
  | 'amendment-basis'
  | 'claim-lint'
  | 'parse-conflict'

/** `office_action` 里的一处解析冲突；本模块只读取这三个字段。 */
type NoticeParseConflict = {
  /** 冲突源（字段与对象）。 */
  source: string
  /** 正文出现过的候选取值。 */
  candidates: string[]
  /** 采用的取值与依据。 */
  basis: string
}

/** 必需检查源；只有它们缺失才让账本不算通过。 */
const REQUIRED_SOURCES: readonly ResponseLedgerSource[] = [
  'response-check',
  'adversary-review',
  'amendment-basis',
  'claim-lint',
]

/** 一条来自某个检查源的 finding，已归一为账本条目。 */
export type ResponseLedgerFinding = {
  /** 稳定标识：跨轮折叠按它对齐，不随措辞变化。 */
  findingId: string
  /** 产生该 finding 的检查源。 */
  source: ResponseLedgerSource
  /** 法条或规范依据。 */
  provision?: string
  /** 定位（权项号、行号或法条编号）。 */
  locator?: string
  /** 面向代理师的可读说明。 */
  detail: string
  /** 是否阻断交付。 */
  severity: 'block' | 'warn'
}

/** 一条账本条目的跨轮状态。 */
export type ResponseLedgerEntry = ResponseLedgerFinding & {
  /** 首次出现的轮次。 */
  firstRound: number
  /** 最近一次出现的轮次。 */
  lastSeenRound: number
  /** 上一轮出现过且本轮仍在。 */
  persisting: boolean
}

/** 账本汇总。 */
export type ResponseLedgerSummary = {
  /** 参与折叠的答复轮次：有上一轮制品时大于 1，否则为 1。 */
  roundCount: number
  /** 本轮全部条目。 */
  entries: ResponseLedgerEntry[]
  /** 上一轮有、本轮没有的条数（`roundCount > 1` 时有意义）。 */
  resolved: number
  /** 上一轮有、本轮仍有的条数。 */
  persisting: number
  /** 本轮新增的条数。 */
  introduced: number
  /** 仍未销账的 block 级条数。 */
  blockingOpen: number
  /** `blockingOpen === 0` 且四个必需源都提供了结构化结果；可选源缺失不影响。 */
  passed: boolean
  /** 未提供结构化结果、因而未参与折叠的源，必需源与可选源都在内。 */
  sourcesMissing: ResponseLedgerSource[]
  /** 提供了结构化结果但含无法识别条目、未完整折叠的源。 */
  sourcesIncomplete: ResponseLedgerSource[]
}

/** 一个检查源的结构化结果状态。 */
type SourceState = 'missing' | 'provided' | 'incomplete'

/**
 * 取缺失的必需源。
 *
 * @param summary - 账本汇总。
 * @returns 缺失的必需源，按 `sourcesMissing` 顺序。
 */
function requiredMissingOf(summary: ResponseLedgerSummary): ResponseLedgerSource[] {
  return summary.sourcesMissing.filter(source => REQUIRED_SOURCES.includes(source))
}

/**
 * 取结构化结果不完整的必需源。
 *
 * @param summary - 账本汇总。
 * @returns 必需源中条目不可读的源，按 `sourcesIncomplete` 顺序。
 */
function requiredIncompleteOf(summary: ResponseLedgerSummary): ResponseLedgerSource[] {
  return summary.sourcesIncomplete.filter(source => REQUIRED_SOURCES.includes(source))
}

/** 读取一个状态键的数组值；不是数组（含缺失）时返回 undefined。 */
function readArray(state: PipelineState, key: string): unknown[] | undefined {
  const value = state[key]
  return Array.isArray(value) ? value : undefined
}

/** 读取值为对象时的字段。 */
function field(record: Record<string, unknown>, key: string): unknown {
  return record[key]
}

/** 把未知值读成字符串；非字符串或空串时返回 undefined。 */
function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 把未知值读成字符串数组，供 locator 拼接；权项号在源数据里是数字，一并转成文本。 */
function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap(entry => (
      typeof entry === 'string' ? [entry] : typeof entry === 'number' ? [String(entry)] : []
    ))
    : []
}

/** 把一组结构化条目折叠成 finding，并记录是否存在无法识别的条目。 */
function foldRecords(
  entries: readonly unknown[],
  classify: (record: Record<string, unknown>) => ResponseLedgerFinding | 'malformed' | 'skip',
): { findings: ResponseLedgerFinding[]; malformed: boolean } {
  const findings: ResponseLedgerFinding[] = []
  let malformed = false
  for (const entry of entries) {
    const record = asRecord(entry)
    if (record === null) { malformed = true; continue }
    const outcome = classify(record)
    if (outcome === 'malformed') malformed = true
    else if (outcome !== 'skip') findings.push(outcome)
  }
  return { findings, malformed }
}

/**
 * 把一个违规数组映射为 finding。
 *
 * 合规与表达质量两个通道的条目字段相同，只有定级不同，故由调用方给出 severity。
 * @param entries - 违规数组。
 * @param severity - 该通道的定级。
 * @returns 归一后的 finding。
 */
function violationFindings(
  entries: readonly unknown[],
  severity: ResponseLedgerFinding['severity'],
): { findings: ResponseLedgerFinding[]; malformed: boolean } {
  return foldRecords(entries, (record) => {
    const ruleId = text(field(record, 'ruleId'))
    if (ruleId === undefined) return 'malformed'
    const legalBasis = text(field(record, 'legalBasis'))
    return {
      findingId: `oa:${ruleId}`,
      source: 'response-check',
      ...(legalBasis === undefined ? {} : { provision: legalBasis }),
      detail: text(field(record, 'message')) ?? `${ruleId} 违规`,
      severity,
    }
  })
}

/**
 * 读取答复规范检查的两类违规。
 *
 * 合规通道的违规阻断交付，表达质量通道只提示——`response-check` 已按通道分开写出两个
 * 键，本模块据此定级，不重新判定通道归属。
 * @param state - 阶段执行态。
 * @returns 两类 finding，以及该源的结构化结果状态。
 */
function fromResponseCheck(state: PipelineState): {
  findings: ResponseLedgerFinding[]
  state: SourceState
} {
  const compliance = readArray(state, 'response_check_violations')
  if (compliance === undefined) return { findings: [], state: 'missing' }
  const rawConcision = state['response_concision_violations']
  const concision = readArray(state, 'response_concision_violations')
  const block = violationFindings(compliance, 'block')
  const warn = violationFindings(concision ?? [], 'warn')
  const incomplete = block.malformed || warn.malformed || (rawConcision !== undefined && concision === undefined)
  return { findings: [...block.findings, ...warn.findings], state: incomplete ? 'incomplete' : 'provided' }
}

/**
 * 把结构化条目数组折叠成 finding，并记录是否存在无法识别的条目。
 * @param state - 阶段执行态。
 * @param key - 阶段执行态中的结果数组键。
 * @param classify - 把单个对象条目映射为 finding、畸形标记或跳过标记。
 * @returns 归一后的 finding 与源状态。
 */
function foldEntries(
  state: PipelineState,
  key: string,
  classify: (record: Record<string, unknown>) => ResponseLedgerFinding | 'malformed' | 'skip',
): { findings: ResponseLedgerFinding[]; state: SourceState } {
  const entries = readArray(state, key)
  if (entries === undefined) return { findings: [], state: 'missing' }
  const folded = foldRecords(entries, classify)
  return { findings: folded.findings, state: folded.malformed ? 'incomplete' : 'provided' }
}

/**
 * 读取换位审查的争议点。
 *
 * 只收分歧与基线遗漏两类：`agreement` 表示对立审查员认可该争点的处理，不是缺陷。
 * @param state - 阶段执行态。
 * @returns 归一后的 finding 与源状态。
 */
function fromAdversaryReview(state: PipelineState): { findings: ResponseLedgerFinding[]; state: SourceState } {
  return foldEntries(state, 'adversary_review_disputes', (record) => {
    const relation = text(field(record, 'relation'))
    if (relation === undefined) return 'malformed'
    if (relation === 'agreement') return 'skip'
    const statute = text(field(record, 'statute'))
    const claims = textList(field(record, 'claims'))
    const point = text(field(record, 'point')) ?? '对立审查员提出未处理的争点'
    const locator = claims.length === 0 ? undefined : `权利要求 ${claims.join('、')}`
    return {
      findingId: `adv:${statute ?? 'unknown'}@${claims.join(',') || 'document'}`,
      source: 'adversary-review',
      ...(statute === undefined ? {} : { provision: statute }),
      ...(locator === undefined ? {} : { locator }),
      detail: point,
      severity: 'warn',
    }
  })
}

/**
 * 读取修改依据检查的违规。
 * @param state - 阶段执行态。
 * @returns 归一后的 finding 与源状态。
 */
function fromAmendmentBasis(state: PipelineState): { findings: ResponseLedgerFinding[]; state: SourceState } {
  return foldEntries(state, 'amendment_basis_violations', (record) => {
    const claimNo = text(field(record, 'claimNo'))
    return {
      findingId: `amend:${claimNo ?? 'document'}`,
      source: 'amendment-basis',
      provision: '专利法第33条',
      ...(claimNo === undefined ? {} : { locator: `权利要求 ${claimNo}` }),
      detail: text(field(record, 'detail')) ?? '修改后权项的新增特征未记载于原申请文件',
      severity: 'block',
    }
  })
}

/**
 * 读取权项形式检查的发现。
 *
 * 首期 severity 记 warn，与 `legal_gaps` 的该项口径一致。
 * @param state - 阶段执行态。
 * @returns 归一后的 finding 与源状态。
 */
function fromClaimLint(state: PipelineState): { findings: ResponseLedgerFinding[]; state: SourceState } {
  return foldEntries(state, 'claim_lint_findings', (record) => {
    const rule = text(field(record, 'rule'))
    if (rule === undefined) return 'malformed'
    const claim = field(record, 'claim')
    const claimText = typeof claim === 'number' ? String(claim) : undefined
    const severity = text(field(record, 'severity'))
    const basis = text(field(record, 'basis'))
    return {
      findingId: `lint:${rule}@${claimText ?? 'document'}`,
      source: 'claim-lint',
      ...(basis === undefined ? {} : { provision: basis }),
      ...(claimText === undefined ? {} : { locator: `权利要求 ${claimText}` }),
      detail: text(field(record, 'message')) ?? `${rule} 形式缺陷`,
      severity: severity === 'error' ? 'block' : 'warn',
    }
  })
}

/**
 * 读取通知书解析冲突。
 *
 * `office_action` 在文件边界是 JSON 字符串，也兼收已解析对象。JSON 无效或没有
 * `parseConflicts` 数组时按可选源缺失观测——把读不懂的通知书说成「没有冲突」会掩盖核对点。
 *
 * @param state - 阶段执行态。
 * @returns 冲突列表；该可选源未提供时为 `undefined`。
 */
function readParseConflicts(state: PipelineState): {
  conflicts: NoticeParseConflict[]
  state: SourceState
} {
  const raw = state['office_action']
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw)
    } catch {
      // JSON.parse 只抛 SyntaxError：通知书不是 JSON 时该可选源按缺失观测。
      return { conflicts: [], state: 'missing' }
    }
  }
  const record = asRecord(parsed)
  if (record === null) return { conflicts: [], state: 'missing' }
  const conflicts = record['parseConflicts']
  if (!Array.isArray(conflicts)) return { conflicts: [], state: 'missing' }
  let malformed = false
  const valid: NoticeParseConflict[] = []
  for (const entry of conflicts) {
    const item = asRecord(entry)
    if (item === null) { malformed = true; continue }
    const source = text(field(item, 'source'))
    const basis = text(field(item, 'basis'))
    const candidates = item['candidates']
    if (source === undefined || basis === undefined || !Array.isArray(candidates)) {
      malformed = true
      continue
    }
    const values = candidates.filter((candidate): candidate is string => typeof candidate === 'string')
    if (values.length === 0) { malformed = true; continue }
    valid.push({ source, candidates: values, basis })
  }
  return { conflicts: valid, state: malformed ? 'incomplete' : 'provided' }
}

/**
 * 把通知书解析冲突映射为 finding。
 *
 * 全部定级 warn：解析器已按确定性规则继续处理，列出冲突是让人核对，不是判决。同一
 * `source` 与候选取值只算一条；`findingId` 取内容本身，不含数组序号。
 *
 * @param conflicts - 解析冲突列表。
 * @returns 去重后的 finding。
 */
function fromParseConflicts(conflicts: readonly NoticeParseConflict[]): ResponseLedgerFinding[] {
  const seen = new Set<string>()
  const findings: ResponseLedgerFinding[] = []
  for (const conflict of conflicts) {
    const key = `${conflict.source}|${conflict.candidates.join(',')}|${conflict.basis}`
    if (seen.has(key)) continue
    seen.add(key)
    findings.push({
      findingId: `parse-conflict:${conflict.source}@${conflict.candidates.join(',')}`,
      source: 'parse-conflict',
      locator: conflict.source,
      // 依据文本本身已说明「解析不裁定冲突，须人工核对」；再补一句会重复同一要求。
      detail: `候选 ${conflict.candidates.join('、')}；采用 ${conflict.basis}`,
      severity: 'warn',
    })
  }
  return findings
}

/**
 * 把四个必需源与可选的解析冲突源折叠成一份账本。
 * @param state - 阶段执行态。
 * @returns 汇总；跨轮字段在单轮时为 1/0。
 */
export function foldResponseLedger(state: PipelineState): ResponseLedgerSummary {
  const sourcesMissing: ResponseLedgerSource[] = []
  const sourcesIncomplete: ResponseLedgerSource[] = []
  const recordState = (source: ResponseLedgerSource, status: SourceState): void => {
    if (status === 'missing') sourcesMissing.push(source)
    else if (status === 'incomplete') sourcesIncomplete.push(source)
  }
  const responseCheck = fromResponseCheck(state)
  recordState('response-check', responseCheck.state)
  const adversaryReview = fromAdversaryReview(state)
  recordState('adversary-review', adversaryReview.state)
  const amendmentBasis = fromAmendmentBasis(state)
  recordState('amendment-basis', amendmentBasis.state)
  const claimLint = fromClaimLint(state)
  recordState('claim-lint', claimLint.state)
  const parseConflicts = readParseConflicts(state)
  recordState('parse-conflict', parseConflicts.state)

  const findings = [
    ...responseCheck.findings,
    ...adversaryReview.findings,
    ...amendmentBasis.findings,
    ...claimLint.findings,
    ...fromParseConflicts(parseConflicts.conflicts),
  ]
  const entries: ResponseLedgerEntry[] = findings.map(finding => ({
    ...finding,
    firstRound: 1,
    lastSeenRound: 1,
    persisting: false,
  }))
  const blockingOpen = entries.filter(entry => entry.severity === 'block').length
  return {
    roundCount: 1,
    entries,
    resolved: 0,
    persisting: 0,
    introduced: entries.length,
    blockingOpen,
    // 必需源未参与折叠时账本只覆盖了部分检查面：没有阻断项不等于通过。
    passed: blockingOpen === 0 && REQUIRED_SOURCES.every(source =>
      !sourcesMissing.includes(source) && !sourcesIncomplete.includes(source)),
    sourcesMissing,
    sourcesIncomplete,
  }
}

/** 把账本渲染成可读报告。 */
function renderLedger(summary: ResponseLedgerSummary): string {
  const requiredMissing = requiredMissingOf(summary)
  const requiredIncomplete = requiredIncompleteOf(summary)
  const optionalMissing = summary.sourcesMissing.filter(source => !REQUIRED_SOURCES.includes(source))
  const optionalIncomplete = summary.sourcesIncomplete.filter(source => !REQUIRED_SOURCES.includes(source))
  let headline: string
  if (summary.blockingOpen > 0) {
    headline = `答复账本：${String(summary.blockingOpen)} 条阻断项未销账（共 ${String(summary.entries.length)} 条）`
  } else if (requiredMissing.length > 0) {
    headline = `答复账本：已折叠的 ${String(summary.entries.length)} 条无阻断项，但 ${String(requiredMissing.length)} 个检查源未提供结果，本轮不算通过`
  } else if (requiredIncomplete.length > 0) {
    headline = `答复账本：已折叠的 ${String(summary.entries.length)} 条无阻断项，但 ${String(requiredIncomplete.length)} 个检查源的结构化结果含无法识别条目，本轮不算通过`
  } else {
    headline = `答复账本：无阻断项（共 ${String(summary.entries.length)} 条，其中 warning ${String(summary.entries.length - summary.blockingOpen)} 条）`
  }
  const lines = [headline]
  for (const entry of summary.entries) {
    const where = entry.locator === undefined ? '' : `${entry.locator}｜`
    lines.push(`- [${entry.severity}] ${entry.source}｜${where}${entry.findingId}：${entry.detail}`)
  }
  if (requiredMissing.length > 0) {
    lines.push(`- 未提供结构化结果、未参与折叠：${requiredMissing.join('、')}`)
  }
  if (requiredIncomplete.length > 0) {
    lines.push(`- 结构化结果含无法识别条目、未完整折叠：${requiredIncomplete.join('、')}`)
  }
  if (optionalMissing.length > 0) {
    lines.push(`- 可选源未提供、未参与折叠（不影响通过判定）：${optionalMissing.join('、')}`)
  }
  if (optionalIncomplete.length > 0) {
    lines.push(`- 可选源结构化结果含无法识别条目（不影响通过判定）：${optionalIncomplete.join('、')}`)
  }
  return lines.join('\n')
}

/** response-ledger 原子：多源 finding 的销账矩阵（确定性，不调用模型）。 */
export const responseLedgerAtom: Atom = {
  name: 'response-ledger',
  description: '答复合规账本（确定性）：把答复规范检查、换位审查、修改依据检查与权项形式检查的 finding 按稳定 id 折叠成销账矩阵，给出仍未销账的 block 级条数；office_action 里的解析冲突作为可选源一并列出',
  category: 'gate',
  inputSchema: [
    'response_check_violations',
    'response_concision_violations',
    'adversary_review_disputes',
    'amendment_basis_violations',
    'claim_lint_findings',
    'office_action',
  ],
  outputSchema: ['response_ledger_report', 'response_ledger_passed', 'response_ledger_matrix'],
}

/** response-ledger 阶段处理器：折叠四个检查源的 finding。 */
export class ResponseLedgerHandler implements StageHandler {
  readonly name = 'response-ledger'
  readonly category = 'gate' as const

  /**
   * 折叠检查源（含可选的解析冲突）的 finding。
   * @param input - 阶段执行输入；`state` 携带各源的输出键。
   * @returns `response_ledger_report`（主输出）、`response_ledger_passed` 与账本矩阵。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const summary = foldResponseLedger(input.state)
    if (requiredMissingOf(summary).length === REQUIRED_SOURCES.length) {
      return degraded('response-ledger', '四个检查源都没有结构化结果；账本无从折叠，本轮不产出判定')
    }
    return {
      response_ledger_report: renderLedger(summary),
      response_ledger_passed: summary.passed,
      response_ledger_matrix: summary,
    }
  }
}
