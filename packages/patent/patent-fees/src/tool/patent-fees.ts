/**
 * `patent_fees` tool: price a case's official fees against the shipped index.
 *
 * The tool reports the fee items the case owes, how many units of each, and the
 * statutory basis; money appears only where the index has a transcribed amount.
 * An unrecorded amount withholds the total rather than presenting a partial
 * figure as the case price.
 * @module @deepseek-ai/dsh-patent-fees/tool/patent-fees
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { computeFees } from '../compute.ts'
import type { FeePolicy } from '../compute.ts'
import { FEE_TRIGGERS, PATENT_TYPES, RECORD_CHANGE_TYPES } from '../fees.ts'
import type {
  AmountStatus,
  FeeBasis,
  FeeLine,
  FeeQuery,
  FeeTable,
  PatentType,
  ReductionKind,
  ReductionOutcome,
} from '../types.ts'

/**
 * Thrown when the tool input cannot be priced.
 * Extends {@link HarnessError} so the code reaches `tool/result`.
 */
export class PatentFeesToolError extends HarnessError {
  /**
   * @param code - stable error code for the model and logs.
   * @param message - what is wrong with the input.
   */
  constructor(code: string, message: string) {
    super(message, code)
  }
}

/**
 * Input for the patent_fees tool. Its parameters are the case facts a fee query
 * carries, so the tool's validated arguments and the query are one type.
 */
export type PatentFeesInput = FeeQuery

/** One priced fee item as the tool reports it. Nullable fields are omitted while unrecorded. */
export type FeeLineValue = {
  id: string
  name: string
  /** How the quantity is counted. */
  basis: FeeBasis
  quantity: number
  quantityBasis: string
  unitAmount?: string
  subtotal?: string
  payable?: string
  status: AmountStatus
  reduction?: string
  legalBasis?: string
  sourceDoc?: string
  /** The fee item's own source verification date; an applied reduction rule's date is reported in notes. */
  verifiedOn?: string
  notes: string[]
}

/** A fee item the query could not price. */
export type PendingFeeValue = {
  id: string
  name: string
  requiredInput: string
  reason: string
}

/** What the reduction request resolved to, with an unrecorded ratio left out. */
type ReductionValue = {
  kind: ReductionKind
  filed: boolean
  reductionPercent?: string
  applied: boolean
  reason: string
}

/** Output of the patent_fees tool. */
export type PatentFeesOutput = {
  patentType: PatentType
  currency: string
  lines: FeeLineValue[]
  pending: PendingFeeValue[]
  total: { amount?: string; complete: boolean; unverifiedIds: string[]; uncoveredTriggers?: string[]; typeFilteredTriggers?: string[] }
  reduction?: ReductionValue
  notes: string[]
}

/** Injected collaborators: the loaded index and the deployment's policy. */
export type PatentFeesToolOptions = {
  table: FeeTable
  policy: FeePolicy
}

const DESCRIPTION = [
  '- Prices the official fees of one Chinese patent case against the fee index shipped with this deployment: the items the case owes, how many units of each, whether a fee reduction applies, the annual-fee tier of each year, and the surcharge on a late annual fee.',
  '- Report the case facts the index counts with (claims / specificationPages / priorityClaims / extensionMonths / annuityYears / lateMonths). A fact the priced items need but the call omits comes back under pending, naming the input, rather than being guessed.',
  '- A record change is priced by band: changeType "party" is a change of the inventor, applicant, or patentee; "agency" is a change of the patent agency or the agent appointment. The loaded fee index carries each band\'s amount and note. Naming record-change without changeType comes back under pending: the two bands are never added together and neither is guessed.',
  '- Announce every step of the case in triggers. A step you do not name is not priced at all, so a grant or a procedure left out reads as "no fee" — this list is the report\'s coverage, not a hint.',
  '- Money is reported only from transcribed amounts. Each line carries status: verified (the amount, any applied reduction ratio, and their verification dates are recorded), unverified (the amount or an applied reduction ratio is recorded, but a verification date is not), or unrecorded (no amount yet). Items whose tiered pricing does not fit one unit amount stay unrecorded; those lines carry no figures and withhold the total.',
  '- The total is withheld while any applicable line is not verified or any applicable item still needs a case fact from the pending list, and the ids that withhold it are listed. A trigger the index carries no item for is reported under total.uncoveredTriggers and also withholds the total; a trigger whose only items were excluded by patent type is reported under total.typeFilteredTriggers and withholds it too, because a zero that comes from the index\'s type list alone is not a confirmed zero. Never fill in a missing amount, a missing case fact, or an unindexed stage yourself, and never quote a total this tool refused: an amount that is not transcribed is unknown, not free.',
  '- annuityYears is the list of patent years to price; it comes from patent_deadlines, which owns the dates. lateMonths is the number of started months of delay, likewise from that tool. Two annual fees fall due twelve months apart, so one lateMonths describes one year: price several delayed years in separate calls, and this tool reports the surcharge as pending when a call names more than one year with lateMonths.',
  '- This is arithmetic over an index, not a fee quote: the index carries a fee item\'s structure and transcribed amount with its verification date, and each reduction programme\'s ratio with its verification date. Confirm any amount against the official announcement before invoicing a client.',
  '',
  'Usage notes:',
  '  - Read-only, offline, and makes no network request.',
  '  - An empty lines array means no indexed item matched the named triggers and patent type, or the matching items still need a case fact listed under pending.',
].join('\n')

/**
 * Create the `patent_fees` tool over a loaded fee index.
 * @param options - the loaded index and the total policy.
 * @returns the tool definition.
 */
export function createPatentFeesTool(options: PatentFeesToolOptions): ToolDefinition {
  const { table, policy } = options
  return defineTool({
    name: 'patent_fees',
    description: DESCRIPTION,
    parameters: {
      patentType: {
        type: 'string',
        required: true,
        enum: [...PATENT_TYPES],
        description: 'Patent type of the case',
      },
      triggers: {
        type: 'array',
        required: true,
        items: {
          type: 'string',
          enum: [...FEE_TRIGGERS],
        },
        description: 'Steps of this case, e.g. ["filing","substantive-examination"]',
      },
      claims: { type: 'number', description: 'Total claim count, for the claim-count surcharge' },
      specificationPages: { type: 'number', description: 'Specification page count, for the page-count surcharge' },
      priorityClaims: { type: 'number', description: 'Number of priority claims made' },
      annuityYears: {
        type: 'array',
        items: { type: 'number' },
        description: 'Patent years to price, 1-based, taken from patent_deadlines',
      },
      extensionMonths: { type: 'number', description: 'Months of extension requested' },
      lateMonths: { type: 'number', description: 'Started months of delay on one annual-fee year; price each delayed year in its own call' },
      changeType: {
        type: 'string',
        enum: [...RECORD_CHANGE_TYPES],
        description: 'Record-change band: party = inventor/applicant/patentee change, agency = patent agency or agent appointment change; the loaded index supplies the amount and suspension note for each band. Give it whenever triggers includes record-change.',
      },
      reduction: REDUCTION_SCHEMA,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          patentType: { type: 'string', required: true, enum: [...PATENT_TYPES] },
          currency: { type: 'string', required: true },
          lines: { type: 'array', required: true, items: LINE_SCHEMA },
          pending: { type: 'array', required: true, items: PENDING_SCHEMA },
          total: {
            type: 'object',
            required: true,
            additionalProperties: false,
            properties: {
              amount: { type: 'string' },
              complete: { type: 'boolean', required: true },
              unverifiedIds: { type: 'array', required: true, items: { type: 'string' } },
              uncoveredTriggers: { type: 'array', items: { type: 'string' } },
              typeFilteredTriggers: { type: 'array', items: { type: 'string' } },
            },
          },
          reduction: {
            ...REDUCTION_SCHEMA,
            properties: {
              ...REDUCTION_SCHEMA.properties,
              reductionPercent: { type: 'string' },
              applied: { type: 'boolean', required: true },
              reason: { type: 'string', required: true },
            },
          },
          notes: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderFeeReport(value) }],
    },
    execute(args) {
      const report = computeFees(table, toQuery(args), { policy })
      return Promise.resolve({
        patentType: args.patentType,
        currency: report.currency,
        lines: report.lines.map(toLineValue),
        pending: report.pending,
        total: {
          ...(report.total.amount === null ? {} : { amount: report.total.amount }),
          complete: report.total.complete,
          unverifiedIds: report.total.unverifiedIds,
          ...report.total.uncoveredTriggers === undefined
            ? {}
            : { uncoveredTriggers: report.total.uncoveredTriggers },
          ...report.total.typeFilteredTriggers === undefined
            ? {}
            : { typeFilteredTriggers: report.total.typeFilteredTriggers },
        },
        ...(report.reduction === null ? {} : { reduction: toReductionValue(report.reduction) }),
        notes: report.notes,
      })
    },
  })
}

/** The id and name every reported fee value carries. */
const NAMED_VALUE_PROPERTIES = {
  id: { type: 'string', required: true },
  name: { type: 'string', required: true },
} as const

/** The reduction the case asks for, as a tool parameter and in the output. */
const REDUCTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: 'The fee reduction the case qualifies for',
  properties: {
    kind: { type: 'string', required: true, enum: ['individual', 'enterprise'] },
    filed: { type: 'boolean', required: true, description: 'Whether the reduction record was filed' },
  },
} as const

const LINE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...NAMED_VALUE_PROPERTIES,
    basis: { type: 'string', required: true },
    quantity: { type: 'number', required: true },
    quantityBasis: { type: 'string', required: true },
    unitAmount: { type: 'string' },
    subtotal: { type: 'string' },
    payable: { type: 'string' },
    status: { type: 'string', required: true, enum: ['verified', 'unverified', 'unrecorded'] },
    reduction: { type: 'string' },
    legalBasis: { type: 'string' },
    sourceDoc: { type: 'string' },
    verifiedOn: { type: 'string' },
    notes: { type: 'array', required: true, items: { type: 'string' } },
  },
} as const

const PENDING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ...NAMED_VALUE_PROPERTIES,
    requiredInput: { type: 'string', required: true },
    reason: { type: 'string', required: true },
  },
} as const

/** Turn the validated arguments into a fee query, rejecting what cannot be priced. */
function toQuery(args: PatentFeesInput): FeeQuery {
  if (args.triggers.length === 0) {
    throw new PatentFeesToolError(
      'no_triggers',
      'triggers 不能为空：未指定环节时本工具不会报告任何费用，那不等于本案无费用。请列出本案涉及的环节，如 ["filing"]。',
    )
  }
  return {
    patentType: args.patentType,
    triggers: args.triggers,
    ...(args.claims === undefined ? {} : { claims: count(args.claims, 'claims') }),
    ...(args.specificationPages === undefined
      ? {}
      : { specificationPages: count(args.specificationPages, 'specificationPages') }),
    ...(args.priorityClaims === undefined ? {} : { priorityClaims: count(args.priorityClaims, 'priorityClaims') }),
    ...(args.extensionMonths === undefined ? {} : { extensionMonths: count(args.extensionMonths, 'extensionMonths') }),
    ...(args.lateMonths === undefined ? {} : { lateMonths: count(args.lateMonths, 'lateMonths') }),
    ...(args.changeType === undefined ? {} : { changeType: args.changeType }),
    ...(args.annuityYears === undefined ? {} : { annuityYears: annuityYears(args.annuityYears) }),
    ...(args.reduction === undefined ? {} : { reduction: args.reduction }),
  }
}

/** Check a count argument, which must be a non-negative integer. */
function count(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new PatentFeesToolError('invalid_count', `${label} 必须是非负整数，得到：${String(value)}`)
  }
  return value
}

/** Validate the annual-fee year list. */
function annuityYears(years: readonly number[]): number[] {
  for (const year of years) {
    if (!Number.isInteger(year) || year < 1) {
      throw new PatentFeesToolError('invalid_annuity_year', `annuityYears 只能是正整数专利年度，得到：${String(year)}`)
    }
  }
  return [...years]
}

/** Project one priced line: fields that are not recorded are left out. */
function toLineValue(line: FeeLine): FeeLineValue {
  return {
    id: line.id,
    name: line.name,
    basis: line.basis,
    quantity: line.quantity,
    quantityBasis: line.quantityBasis,
    ...(line.unitAmount === null ? {} : { unitAmount: line.unitAmount }),
    ...(line.subtotal === null ? {} : { subtotal: line.subtotal }),
    ...(line.payable === null ? {} : { payable: line.payable }),
    status: line.status,
    ...(line.reduction === null ? {} : { reduction: line.reduction }),
    ...(line.legalBasis === null ? {} : { legalBasis: line.legalBasis }),
    ...(line.valueSource.sourceDoc === null ? {} : { sourceDoc: line.valueSource.sourceDoc }),
    ...(line.valueSource.verifiedOn === null ? {} : { verifiedOn: line.valueSource.verifiedOn }),
    notes: line.notes,
  }
}

/** Project the resolved reduction, leaving out a ratio that is not recorded. */
function toReductionValue(reduction: ReductionOutcome): ReductionValue {
  return {
    kind: reduction.kind,
    filed: reduction.filed,
    ...(reduction.reductionPercent === null ? {} : { reductionPercent: reduction.reductionPercent }),
    applied: reduction.applied,
    reason: reduction.reason,
  }
}

const STATUS_LABELS: Record<AmountStatus, string> = {
  verified: '已核验',
  unverified: '未核验',
  unrecorded: '金额未转录',
}

/** Report fields read by the renderers; the schema-derived value widens `basis` to string. */
type RenderableFeeReport = Omit<PatentFeesOutput, 'lines'> & {
  lines: readonly Omit<FeeLineValue, 'basis'>[]
}

/** Render the report: the priced items, what still has to be supplied, and the total. */
function renderFeeReport(report: RenderableFeeReport): string {
  const lines: string[] = [renderFeeTable(report)]
  lines.push('', renderTotal(report))
  if (report.reduction !== undefined) {
    lines.push('', `**费用减缴**：${report.reduction.reason}`)
  }
  if (report.pending.length > 0) {
    lines.push('', '**待补输入**（本工具不自行推算）：')
    for (const item of report.pending) {
      lines.push(`- ${item.name}（${item.id}）：需要 ${item.requiredInput}——${item.reason}`)
    }
  }
  const notes = [...report.notes, ...report.lines.flatMap(line => line.notes.map(note => `${line.name}：${note}`))]
  if (notes.length > 0) {
    lines.push('', '**说明**：')
    for (const note of notes) lines.push(`- ${note}`)
  }
  return lines.join('\n')
}

/** The priced items as a Markdown table. */
function renderFeeTable(report: RenderableFeeReport): string {
  if (report.lines.length === 0) {
    // 有待补输入时，空表是「还没法计价」，不是「没有匹配项」。
    if (report.pending.length > 0) {
      return '本次没有可计价的费用条目：有待补输入的费用项（见下方「待补输入」）。这不等于本案没有费用。'
    }
    // 点名的阶段全被类型排除时，零来自索引的类型清单，不能当确定结论。
    if ((report.total.typeFilteredTriggers ?? []).length > 0) {
      return '本次没有可计价的费用条目：点名的收费阶段只有按专利类型排除的条目，无法确认本类型不收费。这不等于本案没有费用。'
    }
    return '本次没有可计价的费用条目：所给 triggers 与专利类型在索引中没有匹配项。这不等于本案没有费用——请核对 triggers 是否漏了环节。'
  }
  const rows = report.lines.map((line) => {
    const money = line.unitAmount === undefined ? '—' : line.unitAmount
    const subtotal = line.subtotal === undefined ? '—' : line.subtotal
    const payable = line.payable === undefined ? '—' : line.payable
    return `| ${line.name} | ${line.quantityBasis} | ${String(line.quantity)} | ${money} | ${subtotal} | ${payable} | ${STATUS_LABELS[line.status]} | ${line.legalBasis ?? '—'} |`
  })
  return [
    `| 费用项 | 计数依据 | 数量 | 单价(${report.currency}) | 小计 | 应付 | 金额状态 | 依据 |`,
    '|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n')
}

/** The total line, stating the refusal when it applies. */
function renderTotal(report: RenderableFeeReport): string {
  const uncovered = report.total.uncoveredTriggers ?? []
  if (uncovered.length > 0) {
    return `**本次未给出合计**：索引未收录收费阶段 ${uncovered.join('、')}。未收录的阶段是未知，不是零；须先补录该阶段的费项再核价。`
  }
  const typeFiltered = report.total.typeFilteredTriggers ?? []
  if (typeFiltered.length > 0) {
    return `**本次未给出合计**：收费阶段 ${typeFiltered.join('、')} 只有按专利类型排除的条目，无法确认本类型不收费；类型清单漏项会静默变成零。请核对索引的类型归属后再核价。`
  }
  if (report.total.complete && report.total.amount !== undefined) {
    return `**合计（全部已核验）**：${report.total.amount} ${report.currency}`
  }
  const withheld = report.total.unverifiedIds.join('、')
  return report.total.amount === undefined
    ? `**本次未给出合计**：${String(report.total.unverifiedIds.length)} 项适用费用没有已核验金额（${withheld}）。缺少的金额或案件事实是未知，不是零；请补齐待补输入，或按官方收费标准公告补录金额后再核价。`
    : `**部分合计**：${report.total.amount} ${report.currency}（仅含已核验项；${withheld} 未计入）`
}
