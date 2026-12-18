/**
 * 检索域原子：prior-art-filter（现有技术时间过滤）。
 *
 * 包装 `evidence/date.ts` 的公开日认定与截止日比较，按 A22.5 只保留截止日前公开的
 * 文献；A24 的四种首次公开情形在宽限期内发生时，标注为不破坏新颖性并从 `prior_art`
 * 中排除。宽限期基准取最早的有效优先权日，无优先权时才用申请日；主张优先权但日期
 * 无法解析时不回退到申请日，而是标为未判定。A24 还要求公开来源与情形匹配（申请人
 * 自己公开、他人从申请人处得知，或 A24.4 的未经同意泄露），来源未知同样不认定。
 * 截止日与申请日必须是具体日期：月级输入无法确定边界，降级而不是按月初或月末猜测。
 * 缺少公开日或宽限期无法判定的文献保留并单列，避免把未知状态误判为非现有技术。
 *
 * 过滤后的每篇文献保留原始检索位次 `dLabel`（D1、D2……），供 citation-check 在
 * 数组缩短后仍按原标号校验引用；未标注 A24 或标注落在宽限期外的公开仍作为现有技术。
 */

import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  getStateString,
} from '../../handler.ts'
import {
  determinePublicationDate,
  isBeforeReferenceDate,
  isMonthOnlyDate,
  parseDateFlexible,
  type PriorArtReference,
} from '../../../evidence/date.ts'
import { degraded } from './llm.ts'
import { isRecord, resolveConfiguredKey } from './state-keys.ts'
import {
  A24_EXCEPTION_LABELS,
  assessGrace,
  graceNote,
  resolveA24DisclosureSource,
  resolveA24Exception,
  resolveGraceBaseline,
  resolvePriorityDates,
  type A24DisclosureSource,
  type A24Exception,
  type GraceAssessment,
  type GraceBaseline,
} from './prior-art-filter-a24.ts'

// A24 情形枚举与标签定义于 prior-art-filter-a24.ts，此处保留本模块的既有导出路径。
export { A24_EXCEPTION_LABELS, type A24Exception } from './prior-art-filter-a24.ts'

/** 检索条目中公开日的默认字段名。 */
export const DEFAULT_PRIOR_ART_PUBLICATION_DATE_KEY = 'publicationDate'

/** 检索条目中 A24 标注的默认字段名。 */
export const DEFAULT_PRIOR_ART_A24_EXCEPTION_KEY = 'a24Exception'

/** 状态中优先权日的默认键；值可以是单个日期字符串或日期字符串数组。 */
const DEFAULT_PRIORITY_DATE_KEY = 'priority_date'

/** 检索条目中 A24 公开来源的默认字段名。 */
const DEFAULT_A24_DISCLOSURE_SOURCE_KEY = 'a24DisclosureSource'

/** prior-art-filter 原子：按截止日与 A24 宽限期过滤检索结果。 */
export const priorArtFilterAtom: Atom = {
  name: 'prior-art-filter',
  description:
    '现有技术时间过滤：只保留截止日前公开的文献；A24 四种首次公开以最早优先权日（无则申请日）为基准，来源未知或日期不可解析时不认定；未知公开日保留待核实',
  category: 'search',
  inputSchema: ['prior_art', 'reference_date', 'reference_basis', 'filing_date', 'priority_date'],
  outputSchema: [
    'prior_art_filter_report',
    'prior_art',
    'prior_art_excluded',
    'prior_art_undated',
    'a24_grace',
    'prior_art_grace',
  ],
}

/** 被排除的条目：保留原始位次与判定依据。 */
type ExcludedEntry = {
  index: number
  label: string
  title: string
  publicationDate: string
  reason: 'not-prior-art' | 'a24-grace-period'
  a24Exception?: A24Exception
  disclosureSource?: A24DisclosureSource
}

/** 无法确定公开日但保留下来的条目。 */
type UndatedEntry = {
  index: number
  label: string
  title: string
  reason: string
}

/** 单篇文献的公开日读取结果：认定成功带日期，否则带原因。 */
type PublicationDateResolution =
  | { date: string; reason?: undefined }
  | { date?: undefined; reason: string }

/** 条目的可读名称：标题 > 专利号 > URL > 位次。 */
function entryTitle(doc: unknown, index: number): string {
  if (!isRecord(doc)) return `#${index + 1}`
  for (const key of ['title', 'patent', 'url']) {
    const value = doc[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return `#${index + 1}`
}

/** 为保留条目补上原始检索位次；已有标注时不覆盖。 */
function withDLabel(doc: unknown, label: string): unknown {
  if (!isRecord(doc)) return doc
  return typeof doc.dLabel === 'string' && doc.dLabel.trim().length > 0 ? doc : { ...doc, dLabel: label }
}

/**
 * 读取并认定条目的公开日。
 * @param doc - 检索条目。
 * @param key - 公开日字段名。
 * @param reference - 截止日。
 * @returns 认定后的公开日，或无法认定的原因。
 */
function resolvePublicationDate(
  doc: unknown,
  key: string,
  reference: PriorArtReference,
): PublicationDateResolution {
  if (!isRecord(doc)) return { reason: '条目不是对象，无法读取公开日' }
  const raw = doc[key]
  if (raw !== undefined && raw !== null && typeof raw !== 'string') {
    return { reason: `${key} 不是字符串` }
  }
  const claimed = typeof raw === 'string' ? raw.trim() : ''
  const url = typeof doc.url === 'string' ? doc.url : undefined
  const determination = determinePublicationDate(claimed, url, reference)
  if (determination.determined === '' || determination.determined === 'unknown') {
    return { reason: claimed.length > 0 ? `公开日无法解析：${claimed}` : '缺少公开日' }
  }
  return { date: determination.determined }
}

/** 过滤报告的输入：保留/排除计数、A24 基准与逐条原因。 */
type FilterReportInput = {
  kept: number
  excluded: readonly ExcludedEntry[]
  undated: readonly UndatedEntry[]
  notes: readonly string[]
  referenceDate: string
  basisLabel: string
  graceBaseline: GraceBaseline
  total: number
}

/**
 * 渲染过滤报告。
 * @param report - 计数、排除与待核实条目、说明、截止日与 A24 基准。
 * @returns 供 `prior_art_filter_report` 输出的多行文本。
 */
function renderFilterReport(report: FilterReportInput): string {
  const lines = [
    `现有技术过滤：保留 ${report.kept} 篇，排除 ${report.excluded.length} 篇（截止日 ${report.referenceDate}，${report.basisLabel}；A22.5）`,
    report.graceBaseline.status === 'resolved'
      ? `A24 宽限期基准：${report.graceBaseline.date}（${report.graceBaseline.basis === 'priority-date' ? '优先权日' : '申请日'}）`
      : `A24 宽限期基准：未判定（${report.graceBaseline.reason}）`,
  ]
  for (const entry of report.excluded) {
    const reason =
      entry.reason === 'a24-grace-period' && entry.a24Exception !== undefined
        ? `A24 宽限期（${entry.a24Exception}：${A24_EXCEPTION_LABELS[entry.a24Exception]}），不破坏新颖性`
        : '公开日不早于截止日，不属于现有技术'
    lines.push(`- ${entry.label} ${entry.title}：公开日 ${entry.publicationDate}，${reason}`)
  }
  for (const entry of report.undated) {
    lines.push(`- ${entry.label} ${entry.title}：${entry.reason}，保留待人工核实`)
  }
  for (const note of report.notes) {
    lines.push(`- 注意：${note}`)
  }
  if (report.total === 0) {
    lines.push('- 检索结果为空，无需过滤')
  }
  return lines.join('\n')
}

/** 阶段读取的状态键与条目字段名。 */
type FilterKeys = {
  priorArt: string
  reference: string
  filing: string
  priority: string
  publication: string
  exception: string
  source: string
}

/** 参数键解析结果：全部合法，或首个非法参数的原因。 */
type FilterKeysResolution =
  | { status: 'ok'; keys: FilterKeys }
  | { status: 'error'; reason: string }

/**
 * 解析阶段参数中可配置的状态键与字段名。
 * @param state - 阶段执行态（`params` 携带覆盖值）。
 * @returns 全部键，或首个非法参数的原因。
 */
function resolveFilterKeys(state: PipelineState): FilterKeysResolution {
  const priorArt = resolveConfiguredKey(state, 'prior_art_key', 'prior_art')
  if (priorArt === undefined) return { status: 'error', reason: 'params.prior_art_key 必须是非空字符串' }
  const reference = resolveConfiguredKey(state, 'reference_date_key', 'reference_date')
  if (reference === undefined) return { status: 'error', reason: 'params.reference_date_key 必须是非空字符串' }
  const filing = resolveConfiguredKey(state, 'filing_date_key', 'filing_date')
  if (filing === undefined) return { status: 'error', reason: 'params.filing_date_key 必须是非空字符串' }
  const priority = resolveConfiguredKey(state, 'priority_date_key', DEFAULT_PRIORITY_DATE_KEY)
  if (priority === undefined) return { status: 'error', reason: 'params.priority_date_key 必须是非空字符串' }
  const publication = resolveConfiguredKey(
    state,
    'publication_date_key',
    DEFAULT_PRIOR_ART_PUBLICATION_DATE_KEY,
  )
  if (publication === undefined) return { status: 'error', reason: 'params.publication_date_key 必须是非空字符串' }
  const exception = resolveConfiguredKey(state, 'a24_exception_key', DEFAULT_PRIOR_ART_A24_EXCEPTION_KEY)
  if (exception === undefined) return { status: 'error', reason: 'params.a24_exception_key 必须是非空字符串' }
  const source = resolveConfiguredKey(state, 'a24_disclosure_source_key', DEFAULT_A24_DISCLOSURE_SOURCE_KEY)
  if (source === undefined) return { status: 'error', reason: 'params.a24_disclosure_source_key 必须是非空字符串' }
  return { status: 'ok', keys: { priorArt, reference, filing, priority, publication, exception, source } }
}

/** prior-art-filter 执行器：按截止日与 A24 宽限期过滤检索结果。 */
export class PriorArtFilterHandler implements StageHandler {
  readonly name = 'prior-art-filter'
  readonly category = 'search' as const

  /**
   * 执行现有技术过滤。
   * @param input - 阶段执行输入（state 携带检索结果、截止日、申请日与优先权日）。
   * @returns `prior_art_filter_report`（主输出）、过滤后的 `prior_art`、被排除与待核实条目，
   * 以及 A24 基准与逐条判定结果。
   */
  // oxlint-disable-next-line typescript/require-await -- StageHandler contract requires async execute
  async execute(input: StageExecuteInput): Promise<PipelineState> {
    const { state } = input
    const keyResolution = resolveFilterKeys(state)
    if (keyResolution.status === 'error') return degraded('prior-art-filter', keyResolution.reason)
    const {
      priorArt: priorArtKey,
      reference: referenceKey,
      filing: filingKey,
      priority: priorityKey,
      publication: publicationKey,
      exception: exceptionKey,
      source: sourceKey,
    } = keyResolution.keys

    const rawDocs = state[priorArtKey]
    if (!Array.isArray(rawDocs)) {
      return degraded('prior-art-filter', `state.${priorArtKey} 不是数组（检索阶段未产出）`)
    }

    const referenceDate = getStateString(state, referenceKey).trim()
    if (referenceDate === '') {
      return degraded('prior-art-filter', `缺少现有技术截止日（state.${referenceKey}）`)
    }
    if (isMonthOnlyDate(referenceDate)) {
      return degraded(
        'prior-art-filter',
        `现有技术截止日（state.${referenceKey}）仅精确到月，需要具体日期（yyyy-MM-dd）：${referenceDate}`,
      )
    }
    if (parseDateFlexible(referenceDate) === null) {
      return degraded('prior-art-filter', `现有技术截止日（state.${referenceKey}）无法解析：${referenceDate}`)
    }

    const filingDateText = getStateString(state, filingKey).trim()
    if (filingDateText !== '' && isMonthOnlyDate(filingDateText)) {
      return degraded(
        'prior-art-filter',
        `申请日（state.${filingKey}）仅精确到月，A24 宽限期判定需要具体日期（yyyy-MM-dd）：${filingDateText}`,
      )
    }
    const filingDate = filingDateText === '' ? undefined : (parseDateFlexible(filingDateText) ?? undefined)
    if (filingDateText !== '' && filingDate === undefined) {
      return degraded('prior-art-filter', `申请日（state.${filingKey}）无法解析：${filingDateText}`)
    }

    const priority = resolvePriorityDates(state[priorityKey], priorityKey)
    if (priority.status === 'malformed') return degraded('prior-art-filter', priority.reason)
    const graceBaseline = resolveGraceBaseline(filingDate, filingDateText, priority)

    const basis = getStateString(state, 'reference_basis') === 'priority-date' ? 'priority-date' : 'filing-date'
    const reference: PriorArtReference = { date: referenceDate, basis }
    const kept: unknown[] = []
    const excluded: ExcludedEntry[] = []
    const undated: UndatedEntry[] = []
    const graceAssessments: GraceAssessment[] = []
    const notes: string[] = []

    for (const [index, doc] of rawDocs.entries()) {
      const label = `D${index + 1}`
      const title = entryTitle(doc, index)
      const exception = resolveA24Exception(doc, exceptionKey)
      if (exception.error !== undefined) {
        return degraded('prior-art-filter', `${label} ${exception.error}`)
      }
      const source = resolveA24DisclosureSource(doc, sourceKey)
      if (source.error !== undefined) {
        return degraded('prior-art-filter', `${label} ${source.error}`)
      }

      const publication = resolvePublicationDate(doc, publicationKey, reference)
      let assessment: GraceAssessment | undefined
      if (exception.value !== undefined) {
        assessment = assessGrace(
          { index, label, title, publicationDate: publication.date },
          exception.value,
          source.value,
          graceBaseline,
        )
        graceAssessments.push(assessment)
      }
      if (publication.date === undefined) {
        kept.push(withDLabel(doc, label))
        undated.push({
          index,
          label,
          title,
          reason: publication.reason,
        })
        if (assessment !== undefined) {
          notes.push(`${label} 标注 ${assessment.a24Exception}，但公开日未知，A24 未判定`)
        }
        continue
      }

      if (assessment !== undefined) {
        if (assessment.status === 'within-period') {
          excluded.push({
            index,
            label,
            title,
            publicationDate: publication.date,
            reason: 'a24-grace-period',
            a24Exception: assessment.a24Exception,
            disclosureSource: assessment.disclosureSource,
          })
          continue
        }
        notes.push(graceNote(assessment))
      }

      if (isBeforeReferenceDate(publication.date, referenceDate)) {
        kept.push(withDLabel(doc, label))
        continue
      }

      excluded.push({
        index,
        label,
        title,
        publicationDate: publication.date,
        reason: 'not-prior-art',
      })
    }

    const basisLabel = basis === 'priority-date' ? '优先权日' : '申请日'
    return {
      prior_art_filter_report: renderFilterReport({
        kept: kept.length,
        excluded,
        undated,
        notes,
        referenceDate,
        basisLabel,
        graceBaseline,
        total: rawDocs.length,
      }),
      prior_art: kept,
      prior_art_excluded: excluded,
      prior_art_undated: undated,
      a24_grace: graceBaseline,
      prior_art_grace: graceAssessments,
    }
  }
}
