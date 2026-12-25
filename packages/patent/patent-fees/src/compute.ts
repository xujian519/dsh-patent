/**
 * Price a case against the fee index.
 *
 * Applicability is structural and always reported: which items the case owes,
 * how many units of each, and the statutory basis. Money is not: a line carries
 * a status, and a line whose amount is not recorded contributes nothing to a
 * total. The shipped index transcribes most amounts; the items whose tiered
 * pricing does not fit one unit amount stay unrecorded, and the report withholds
 * the total instead of presenting a partial figure as the case price.
 * @module @deepseek-ai/dsh-patent-fees/compute
 */

import { applyPercent, checkedMultiply, formatFen, parseYuan, sumFen } from './money.ts'
import type {
  AmountStatus,
  AnnuityTier,
  FeeBasis,
  FeeItem,
  FeeLine,
  FeeQuery,
  FeeReport,
  FeeTable,
  FeeTotal,
  PendingFee,
  RecordChangeType,
  ReductionOutcome,
  ReductionRequest,
  ReductionRule,
} from './types.ts'

/** Deployment policy of the tool. */
export type FeePolicy = {
  /**
   * Refuse to state a total while any applicable line lacks a verified payable
   * amount. A partial sum that reads as the price is the failure this exists to
   * prevent; a deployment that has transcribed every amount it relies on can
   * leave it on.
   */
  failOnUnverified: boolean
}

/** The shipped policy: no total while any applicable amount is unverified. */
export const DEFAULT_FEE_POLICY: FeePolicy = { failOnUnverified: true }

/** Options of one computation. */
export type ComputeOptions = {
  policy: FeePolicy
}

/** The reduction a case asked for, resolved against the table. */
type ReductionContext = {
  request: ReductionRequest
  rule: ReductionRule | undefined
  /** Reason the request cannot be honored, or null when it can. */
  blocked: string | null
}

/** One line's payable after reduction, the display label, and the structured outcome behind it. */
type ReducedPayable = {
  payableFen: number | null
  label: string | null
  /** False only when a reduced payable was computed from a reduction rule with no verification date. */
  ruleVerified: boolean
  /** True when the item's reduction scope is not recorded (`reducible: null`). */
  scopeUnrecorded: boolean
  /** The reduction's year cap when this line's year falls beyond it, otherwise null. */
  yearCappedAt: number | null
}

/** A priced line, with its payable amount kept in 分 for the total. */
type ComputedLine = ReducedPayable & {
  line: FeeLine
}

/** Line label used when an item's reduction scope is not recorded. */
const UNRECORDED_SCOPE_LABEL = '未减缴（适用范围未登记）'

/**
 * Record a line priced without a reduction, stating why when a reduction was requested.
 * @param payableFen - The line's payable amount in 分, or null when unrecorded.
 * @param label - Display label stating why the reduction did not apply, or null.
 * @param flags - Structured line facts the outcome reads instead of matching labels.
 * @returns The line's reduction record.
 */
function unreducedPayable(
  payableFen: number | null,
  label: string | null,
  flags: { scopeUnrecorded?: boolean; yearCappedAt?: number } = {},
): ReducedPayable {
  return {
    payableFen,
    label,
    ruleVerified: true,
    scopeUnrecorded: flags.scopeUnrecorded === true,
    yearCappedAt: flags.yearCappedAt ?? null,
  }
}

/**
 * Note that a reduced payable was computed from a reduction rule without a verification date.
 * @param percent - Applied reduction percentage.
 * @returns The shared unverified-reduction note.
 */
function unverifiedRuleNote(percent: number): string {
  return `减缴比例未核验：减缴 ${String(percent)}% 未记录核验日期，减缴后金额未核验。`
}

/**
 * Prefix of the note naming the items filtered out by patent type. The result
 * renderer keys its empty-table wording on it: a trigger whose only item is
 * inapplicable to this patent type is a settled zero, not an unchecked one.
 */
export const TYPE_FILTER_NOTE_PREFIX = '已按专利类型过滤'

/** How an item's quantity was counted, or which input it is waiting for. */
type Counted =
  | { quantity: number; quantityBasis: string }
  | { missing: PendingFee }

/** Whether an item applies to a patent type; a null list applies to every type. */
function admitsType(item: FeeItem, patentType: FeeQuery['patentType']): boolean {
  return item.patentTypes === null || item.patentTypes.includes(patentType)
}

/**
 * Price a case.
 * @param table - the loaded fee index.
 * @param query - the case facts.
 * @param options - deployment policy for totals.
 * @returns the report: priced lines, still-unpriceable items, and the total.
 */
export function computeFees(table: FeeTable, query: FeeQuery, options: ComputeOptions): FeeReport {
  const notes: string[] = []
  const reduction = resolveReduction(table, query.reduction, notes)
  const lines: ComputedLine[] = []
  const pending: PendingFee[] = []
  const excludedByType: string[] = []
  const applicableTriggers = new Set<string>()
  const excludedTriggers = new Set<string>()

  for (const item of table.items) {
    if (!query.triggers.includes(item.trigger)) continue
    if (!admitsType(item, query.patentType)) {
      excludedByType.push(item.name)
      excludedTriggers.add(item.trigger)
      continue
    }
    applicableTriggers.add(item.trigger)
    if (item.changeType !== undefined) {
      if (query.changeType === undefined) {
        // The bands carry different amounts, so an unnamed band is unknown, not 200.
        if (!pending.some(entry => entry.id === RECORD_CHANGE_PENDING_ID)) pending.push(missingChangeType())
        continue
      }
      if (item.changeType !== query.changeType) continue
    }
    if (item.basis === 'per-annuity-year') {
      const years = annuityYearsOf(query)
      // Twelve months separate two annual fees, so one delay describes one year.
      const lateMonths = years.length > 1 ? undefined : query.lateMonths
      lines.push(...annuityLines(item, years, lateMonths, reduction))
      if (lateMonths === undefined && (query.lateMonths ?? 0) > 0) {
        pending.push({
          id: `${item.id}-late-payment`,
          name: `${item.name}滞纳金`,
          requiredInput: 'lateMonths（逐年度）',
          reason: `一次给出 ${String(years.length)} 个年度时，单一的 lateMonths 无法表达各年度不同的超期月数：`
            + '请按年度分别调用，每次只给一个 annuityYears 元素与该年度的 lateMonths。',
        })
      }
      if (query.annuityYears === undefined || query.annuityYears.length === 0) {
        pending.push({
          id: item.id,
          name: item.name,
          requiredInput: 'annuityYears',
          reason: '未给出要计算年费的专利年度：年度序号由 patent_deadlines 的年费条目给出，本工具不自行推算。',
        })
      }
      continue
    }
    const counted = countUnits(item, item.basis, query)
    if ('missing' in counted) {
      pending.push(counted.missing)
      continue
    }
    lines.push(pricedLine(item, item.id, item.name, counted.quantity, counted.quantityBasis, item.amount, reduction))
  }

  if (excludedByType.length > 0) {
    notes.push(`${TYPE_FILTER_NOTE_PREFIX}：${excludedByType.join('、')} 不适用本次类型，未列入本报告。`)
  }
  // 一个阶段只有被类型排除的条目时，「零」来自索引的类型清单，而不是已确认本类型不收费：
  // 清单漏掉本类型的条目就会静默变成 0 元合计，因此扣留合计并单列。
  const typeOnlyTriggers = [...excludedTriggers].filter(trigger => !applicableTriggers.has(trigger))
  if (typeOnlyTriggers.length > 0) {
    notes.push(
      `以下收费阶段只有按专利类型排除的条目，无法确认本类型不收费：${typeOnlyTriggers.join('、')}；本次合计不予给出。`,
    )
  }
  // A band the query named but this index has no item for is unknown, not zero.
  const recordChangeItems = table.items.filter(item => item.trigger === 'record-change'
    && admitsType(item, query.patentType))
  if (query.triggers.includes('record-change')
    && query.changeType !== undefined
    && recordChangeItems.length > 0
    && !recordChangeItems.some(item => item.changeType === query.changeType)) {
    pending.push(notIndexedChangeType(query.changeType))
  }
  // 已点名但索引没有任何条目的阶段是未知，不是零：保留在 total 里并扣留合计。
  // 被类型排除的条目不算「未收录」——该阶段对本类型本来就不收费，是确定的零。
  const indexedTriggers = new Set(table.items.map(item => item.trigger))
  const uncoveredTriggers = [...new Set(query.triggers.filter(trigger => !indexedTriggers.has(trigger)))]
  if (uncoveredTriggers.length > 0) {
    notes.push(`索引未收录以下收费阶段：${uncoveredTriggers.join('、')}；本次合计不予给出。`)
  }
  return {
    currency: table.currency,
    lines: lines.map(computed => computed.line),
    pending,
    reduction: reduction === null ? null : reductionOutcome(reduction, lines),
    total: totalOf(lines, options.policy, uncoveredTriggers, pending.map(entry => entry.id), typeOnlyTriggers),
    notes,
  }
}

/**
 * Count an item's units, or report the case input it needs. A year-indexed item
 * is priced by {@link annuityLines} before this runs, so its basis is not a case
 * here.
 */
function countUnits(item: FeeItem, basis: Exclude<FeeBasis, 'per-annuity-year'>, query: FeeQuery): Counted {
  const freeUnits = item.freeUnits ?? 0
  switch (basis) {
    case 'per-case':
      return { quantity: 1, quantityBasis: '每件' }
    case 'per-claim-beyond':
      if (query.claims === undefined) return { missing: missingInput(item, 'claims', '未给出权利要求总项数。') }
      return {
        quantity: Math.max(0, query.claims - freeUnits),
        quantityBasis: `权利要求 ${String(query.claims)} 项 − 免费基数 ${String(freeUnits)} 项`,
      }
    case 'per-page-beyond':
      if (query.specificationPages === undefined) {
        return { missing: missingInput(item, 'specificationPages', '未给出说明书总页数。') }
      }
      return {
        quantity: Math.max(0, query.specificationPages - freeUnits),
        quantityBasis: `说明书 ${String(query.specificationPages)} 页 − 免费基数 ${String(freeUnits)} 页`,
      }
    case 'per-priority':
      if (query.priorityClaims === undefined) {
        return { missing: missingInput(item, 'priorityClaims', '未给出优先权要求项数。') }
      }
      return { quantity: query.priorityClaims, quantityBasis: `${String(query.priorityClaims)} 项优先权要求` }
    case 'per-month':
      if (query.extensionMonths === undefined) {
        return { missing: missingInput(item, 'extensionMonths', '未给出请求延长的月数。') }
      }
      return { quantity: query.extensionMonths, quantityBasis: `${String(query.extensionMonths)} 个月` }
  }
}

/** A pending entry naming the input an item waits for. */
function missingInput(item: FeeItem, requiredInput: string, reason: string): PendingFee {
  return { id: item.id, name: item.name, requiredInput, reason }
}

/** Id the report uses when the record-change band itself is what is missing. */
const RECORD_CHANGE_PENDING_ID = 'record-change-fee'

/** The pending entry for a record change whose band the query did not name. */
function missingChangeType(): PendingFee {
  return {
    id: RECORD_CHANGE_PENDING_ID,
    name: '著录项目变更费',
    requiredInput: 'changeType',
    reason: '当事人（发明人、申请人、专利权人）变更收 200 元；专利代理机构、代理人委托关系变更自 2018-08-01 起停征（0 元）。'
      + '两档金额不同，本工具不猜档，请给出 changeType（party / agency）。',
  }
}

/** The pending entry for a band the index carries no item for. */
function notIndexedChangeType(changeType: RecordChangeType): PendingFee {
  return {
    id: RECORD_CHANGE_PENDING_ID,
    name: '著录项目变更费',
    requiredInput: 'changeType',
    reason: `费用索引未收录变更类型 ${changeType} 的档位：本工具不按其他档位计价。`,
  }
}

/** Price one item, from the quantity already counted for it. */
function pricedLine(
  item: FeeItem,
  id: string,
  name: string,
  quantity: number,
  quantityBasis: string,
  amount: string | null,
  reduction: ReductionContext | null,
  year?: number,
): ComputedLine {
  const notes: string[] = []
  if (item.note !== null) notes.push(item.note)
  const unitFen = amountFen(amount)
  const subtotalFen = unitFen === null ? null : checkedMultiply(unitFen, quantity)
  const reduced = applyReduction({
    item,
    subtotalFen,
    notes,
    reduction,
    ...(year === undefined ? {} : { year }),
  })
  return {
    ...reduced,
    line: {
      id,
      name,
      basis: item.basis,
      quantity,
      quantityBasis,
      unitAmount: amount,
      subtotal: subtotalFen === null ? null : formatFen(subtotalFen),
      payable: reduced.payableFen === null ? null : formatFen(reduced.payableFen),
      status: statusOf(amount !== null, item.verifiedOn !== null && reduced.ruleVerified),
      reduction: reduced.label,
      legalBasis: item.legalBasis,
      valueSource: valueSourceOf(item),
      notes,
    },
  }
}

/** The requested patent years, deduplicated and ascending. */
function annuityYearsOf(query: FeeQuery): number[] {
  return [...new Set(query.annuityYears ?? [])].sort((left, right) => left - right)
}

/**
 * Price the requested patent years of an annual-fee item.
 * @param item - the per-annuity-year item.
 * @param years - the patent years to price.
 * @param lateMonths - started months of delay on the year being priced, when the case has one.
 * @param reduction - the reduction the case qualifies for, when resolved.
 * @returns one annual-fee line per year, each followed by its surcharge line.
 */
function annuityLines(
  item: FeeItem,
  years: readonly number[],
  lateMonths: number | undefined,
  reduction: ReductionContext | null,
): ComputedLine[] {
  return years.flatMap(year => [
    annuityLine(item, year, reduction),
    ...latePaymentLine(item, year, lateMonths),
  ])
}

/** Price one patent year's annual fee from the tier that covers it. */
function annuityLine(item: FeeItem, year: number, reduction: ReductionContext | null): ComputedLine {
  const tier = annualFeeTier(item, year)
  const line = pricedLine(
    item,
    `${item.id}-${String(year)}`,
    `${item.name}（第 ${String(year)} 年度）`,
    1,
    `第 ${String(year)} 年度`,
    annualFeeAmount(item, year),
    reduction,
    year,
  )
  if (item.tiers.length > 0 && tier === undefined) {
    line.line.notes.push(`第 ${String(year)} 年度未落在已转录的分档内（已转录 ${String(item.tiers.length)} 档）。`)
  }
  return line
}

/** Price the surcharge on a late annual fee, when the case reports a delay. */
function latePaymentLine(item: FeeItem, year: number, lateMonths: number | undefined): ComputedLine[] {
  const rule = item.latePayment
  if (lateMonths === undefined || lateMonths <= 0) return []
  // A delay the index carries no surcharge rule for is unpriced, not free: report
  // the line without a figure so the total is withheld rather than omitting it.
  if (rule === undefined) {
    return [{
      ...unreducedPayable(null, null),
      line: {
        ...latePaymentBase(item, year, lateMonths, `超期 ${String(lateMonths)} 个月，每月加收比例未登记`),
        unitAmount: null,
        subtotal: null,
        payable: null,
        status: 'unrecorded',
        reduction: null,
        legalBasis: null,
        valueSource: valueSourceOf(item),
        notes: ['费用索引未登记该年费条目的滞纳金规则：每月加收比例未知，本次不给滞纳金金额。'],
      },
    }]
  }
  const notes: string[] = []
  const amount = amountFen(annualFeeAmount(item, year))
  if (lateMonths > rule.maxMonths) {
    notes.push(`超期 ${String(lateMonths)} 个月已超出 ${String(rule.maxMonths)} 个月的补缴窗口：本项不再可缴，专利权自应当缴纳年费期满之日起终止。`)
  }
  const monthly = amount === null ? null : applyPercent(amount, rule.monthlyPercent)
  const withinWindow = lateMonths <= rule.maxMonths
  const surchargeFen = monthly === null || !withinWindow ? null : checkedMultiply(monthly, lateMonths)
  return [{
    ...unreducedPayable(surchargeFen, null),
    line: {
      ...latePaymentBase(item, year, lateMonths, `超期 ${String(lateMonths)} 个月，每月加收当年全额年费的 ${String(rule.monthlyPercent)}%`),
      unitAmount: monthly === null ? null : formatFen(monthly),
      subtotal: surchargeFen === null ? null : formatFen(surchargeFen),
      payable: surchargeFen === null ? null : formatFen(surchargeFen),
      status: statusOf(amount !== null, item.verifiedOn !== null && rule.verifiedOn !== null),
      reduction: null,
      legalBasis: rule.legalBasis,
      valueSource: {
        sourceDoc: rule.sourceDoc ?? item.sourceDoc,
        effectiveFrom: rule.effectiveFrom ?? item.effectiveFrom,
        verifiedOn: rule.verifiedOn ?? item.verifiedOn,
      },
      notes,
    },
  }]
}

/** The identity and count every late-payment line shares. */
function latePaymentBase(
  item: FeeItem,
  year: number,
  lateMonths: number,
  quantityBasis: string,
): Pick<FeeLine, 'id' | 'name' | 'basis' | 'quantity' | 'quantityBasis'> {
  return {
    id: `${item.id}-${String(year)}-late-payment`,
    name: `年费滞纳金（第 ${String(year)} 年度）`,
    basis: 'per-month',
    quantity: lateMonths,
    quantityBasis,
  }
}

/** The annual-fee tier covering one patent year. */
function annualFeeTier(item: FeeItem, year: number): AnnuityTier | undefined {
  return item.tiers.find(entry => year >= entry.fromYear && year <= entry.toYear)
}

/** The amount an annual-fee item charges for one year. */
function annualFeeAmount(item: FeeItem, year: number): string | null {
  const tier = annualFeeTier(item, year)
  if (tier !== undefined) return tier.amount
  return item.tiers.length === 0 ? item.amount : null
}

/** Apply the requested reduction to one line's subtotal. */
function applyReduction(args: {
  item: FeeItem
  subtotalFen: number | null
  notes: string[]
  reduction: ReductionContext | null
  year?: number
}): ReducedPayable {
  const { item, subtotalFen, notes, reduction, year } = args
  if (reduction === null) return unreducedPayable(subtotalFen, null)
  const { request, rule } = reduction
  if (item.reducible === false) {
    notes.push('本项不属于费用减缴范围：按全额计。')
    return unreducedPayable(subtotalFen, '未减缴（不适用）')
  }
  if (item.reducible !== true) {
    notes.push('减缴适用范围未登记：本项按全额计。')
    return unreducedPayable(subtotalFen, UNRECORDED_SCOPE_LABEL, { scopeUnrecorded: true })
  }
  const maxYears = item.reductionMaxYears
  if (year !== undefined && maxYears !== undefined && year > maxYears) {
    notes.push(`减缴只覆盖第 ${String(maxYears)} 年度及以前：本年度按全额计。`)
    return unreducedPayable(subtotalFen, `未减缴（仅前 ${String(maxYears)} 年适用）`, { yearCappedAt: maxYears })
  }
  if (rule === undefined) {
    notes.push('费用索引没有登记该减缴：无法给出减缴后金额。')
    return unreducedPayable(null, '减缴未登记')
  }
  if (rule.reductionPercent === null) {
    notes.push('减缴比例未转录：无法给出减缴后金额。')
    return unreducedPayable(null, '减缴比例未转录')
  }
  if (rule.requiresFiling && !request.filed) {
    notes.push('未办理费减备案：不得按减缴计算，本项按全额计。')
    return unreducedPayable(subtotalFen, '未减缴（未备案）')
  }
  const percent = rule.reductionPercent
  const label = `减缴 ${String(percent)}%`
  if (subtotalFen === null) return unreducedPayable(null, label)
  const ruleVerified = rule.verifiedOn !== null
  if (!ruleVerified) notes.push(unverifiedRuleNote(percent))
  return {
    payableFen: applyPercent(subtotalFen, 100 - percent),
    label,
    ruleVerified,
    scopeUnrecorded: false,
    yearCappedAt: null,
  }
}

/** Resolve the case's reduction request against the table. */
function resolveReduction(
  table: FeeTable,
  request: ReductionRequest | undefined,
  notes: string[],
): ReductionContext | null {
  if (request === undefined) return null
  const rule = table.reductions.find(entry => entry.kind === request.kind)
  if (rule === undefined) {
    notes.push(`费用索引没有登记「${request.kind}」减缴：本次不按减缴计算。`)
  }
  if (rule !== undefined && rule.requiresFiling && !request.filed) {
    notes.push('本次减缴请求未办理费减备案。')
  }
  return { request, rule, blocked: rule === undefined ? `未登记 ${request.kind} 减缴` : null }
}

/** What the priced lines show about the requested reduction. */
type ReductionLineSummary = {
  applied: boolean
  pendingAmount: boolean
  scopeUnrecorded: boolean
  yearCappedAt: number | null
}

/** Summarize how the reduction request was handled. */
function reductionOutcome(reduction: ReductionContext, lines: ComputedLine[]): ReductionOutcome {
  // 标签是「减缴 X%」但 payable 为 null 时并没有给出减缴后金额，不能报 applied。
  const applied = lines.some(line =>
    line.line.reduction?.startsWith('减缴 ') === true && line.payableFen !== null)
  const pendingAmount = lines.some(line =>
    line.line.reduction?.startsWith('减缴 ') === true && line.payableFen === null)
  const scopeUnrecorded = lines.some(line => line.scopeUnrecorded)
  const capped = lines.find(line => line.yearCappedAt !== null)
  const percent = reduction.rule?.reductionPercent
  return {
    kind: reduction.request.kind,
    filed: reduction.request.filed,
    reductionPercent: percent === undefined || percent === null ? null : String(percent),
    applied,
    reason: reductionReason(reduction, {
      applied,
      pendingAmount,
      scopeUnrecorded,
      yearCappedAt: capped?.yearCappedAt ?? null,
    }),
  }
}

/** State why the reduction was or was not applied. */
function reductionReason(reduction: ReductionContext, summary: ReductionLineSummary): string {
  if (reduction.blocked !== null) return reduction.blocked
  if (reduction.rule?.reductionPercent === null || reduction.rule?.reductionPercent === undefined) {
    return '减缴比例未转录：本次不给减缴后金额。'
  }
  if (!reduction.request.filed && reduction.rule.requiresFiling) {
    return '未办理费减备案：仅对不以此为前提的费种适用。'
  }
  if (summary.pendingAmount) return '减缴适用费种缺少金额：本次不给减缴后金额。'
  if (summary.applied) {
    if (reduction.rule.verifiedOn === null) return unverifiedRuleNote(reduction.rule.reductionPercent)
    return `已按减缴 ${String(reduction.rule.reductionPercent)}% 计算适用费种。`
  }
  if (summary.scopeUnrecorded) return '减缴适用范围未登记：本次不按减缴计算。'
  if (summary.yearCappedAt !== null) {
    return `减缴仅覆盖前 ${String(summary.yearCappedAt)} 年，本年度不按减缴计算。`
  }
  return '本案没有落在减缴范围内的费用项。'
}

/**
 * Sum the verified payable amounts, or refuse when one is missing, an item is pending, a named stage is unindexed,
 * or a named stage only carries items excluded by patent type.
 */
function totalOf(
  lines: ComputedLine[],
  policy: FeePolicy,
  uncoveredTriggers: readonly string[],
  pendingIds: readonly string[],
  typeOnlyTriggers: readonly string[],
): FeeTotal {
  // A zero-quantity line owes nothing, so an unrecorded unit price for it cannot
  // make the case total incomplete (specification pages ≤ 30, claims ≤ 10).
  const incomplete = lines.filter(line =>
    line.line.quantity > 0 && (line.line.status !== 'verified' || line.payableFen === null))
  const verified = lines.filter((line): line is ComputedLine & { payableFen: number } =>
    line.line.status === 'verified' && line.payableFen !== null)
  const verifiedFen = sumFen(verified.map(line => line.payableFen))
  // An applicable item waiting for a case input is unpriced for the same reason an
  // unverified line is: the sum would read as the price of the case without it.
  const complete = incomplete.length === 0
    && pendingIds.length === 0
    && uncoveredTriggers.length === 0
    && typeOnlyTriggers.length === 0
  const withheld = uncoveredTriggers.length > 0 || typeOnlyTriggers.length > 0
  let amount: string | null
  if (withheld) amount = null
  else if (complete) amount = formatFen(verifiedFen)
  else if (policy.failOnUnverified || verified.length === 0) amount = null
  else amount = formatFen(verifiedFen)
  return {
    amount,
    complete,
    unverifiedIds: [...incomplete.map(line => line.line.id), ...pendingIds],
    ...uncoveredTriggers.length === 0 ? {} : { uncoveredTriggers: [...uncoveredTriggers] },
    ...typeOnlyTriggers.length === 0 ? {} : { typeFilteredTriggers: [...typeOnlyTriggers] },
  }
}

/** The amount's status: recorded and verified, recorded only, or absent. */
function statusOf(amountRecorded: boolean, verified: boolean): AmountStatus {
  if (!amountRecorded) return 'unrecorded'
  return verified ? 'verified' : 'unverified'
}

/** Copy an item's recorded source into a line. */
function valueSourceOf(item: FeeItem): FeeLine['valueSource'] {
  return { sourceDoc: item.sourceDoc, effectiveFrom: item.effectiveFrom, verifiedOn: item.verifiedOn }
}

/** Parse a nullable yuan amount into 分. */
function amountFen(amount: string | null): number | null {
  return amount === null ? null : parseYuan(amount)
}
