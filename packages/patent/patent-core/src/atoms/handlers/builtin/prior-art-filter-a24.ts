/**
 * prior-art-filter 的 A24 宽限期判定。
 *
 * A24 四种首次公开情形以最早的有效优先权日（无优先权时申请日）为基准：
 * 公开来源须与情形匹配（A24.1–A24.3 限申请人一侧，A24.4 限未经同意泄露），
 * 公开日落在基准日前六个月内（含起点、不含基准日）才认定不破坏新颖性。
 * 主张优先权但日期不可解析时不回退到申请日；来源未知或日期无法判定一律
 * 标为未判定，由执行器把文献按现有技术保留并单列说明。
 *
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/prior-art-filter-a24
 */

import {
  isMonthOnlyDate,
  parseDateFlexible,
} from '../../../evidence/date.ts'
import { isRecord } from './state-keys.ts'

/** A24 四种不丧失新颖性的首次公开情形。 */
export const A24_EXCEPTION_LABELS = {
  'A24.1': '国家出现紧急状态或者非常情况时，为公共利益目的首次公开',
  'A24.2': '在中国政府主办或者承认的国际展览会上首次展出',
  'A24.3': '在规定的学术会议或者技术会议上首次发表',
  'A24.4': '他人未经申请人同意而泄露其内容',
} as const

/** A24 情形的枚举值。 */
export type A24Exception = keyof typeof A24_EXCEPTION_LABELS

/**
 * A24 公开来源：申请人自己公开、他人从申请人处得知、他人未经同意的泄露，或未标注。
 *
 * A24.1–A24.3 只适用于申请人一侧的首次公开，A24.4 只适用于他人未经同意的泄露；
 * 来源与情形不匹配或来源未知时不认定宽限期。
 */
export type A24DisclosureSource =
  | 'applicant'
  | 'derived-from-applicant'
  | 'unauthorized-disclosure'
  | 'unknown'

/** 每种 A24 情形允许的公开来源。 */
const A24_ALLOWED_SOURCES: Record<A24Exception, readonly A24DisclosureSource[]> = {
  'A24.1': ['applicant', 'derived-from-applicant'],
  'A24.2': ['applicant', 'derived-from-applicant'],
  'A24.3': ['applicant', 'derived-from-applicant'],
  'A24.4': ['unauthorized-disclosure'],
}

/** A24 宽限期基准：可判定的日期与来源，或不可判定的原因。 */
export type GraceBaseline =
  | { status: 'resolved'; date: string; basis: 'priority-date' | 'filing-date' }
  | { status: 'unverifiable'; reason: string }

/** 单条 A24 标注的判定结果。 */
export type GraceAssessment = {
  index: number
  label: string
  title: string
  publicationDate?: string
  a24Exception: A24Exception
  disclosureSource: A24DisclosureSource
} & (
  | { status: 'within-period' }
  | { status: 'outside-period'; reason: string }
  | { status: 'unverifiable'; reason: string }
)

/**
 * 读取 A24 标注。
 * @param doc - 检索条目。
 * @param key - A24 标注字段名。
 * @returns 标注值；字段缺失时为空，非法时返回错误原因。
 */
export function resolveA24Exception(doc: unknown, key: string): { value?: A24Exception; error?: string } {
  if (!isRecord(doc)) return {}
  const raw = doc[key]
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { error: `${key} 必须是非空字符串（A24.1..A24.4）` }
  }
  const value = raw.trim()
  if (!(value in A24_EXCEPTION_LABELS)) {
    return { error: `${key} 不是 A24.1..A24.4：${value}` }
  }
  return { value: value as A24Exception }
}

/** 优先权日读取结果：可用日期列表，或需要降级/标为未判定的原因。 */
export type PriorityDatesResolution =
  | { status: 'ok'; dates: string[] }
  | { status: 'malformed'; reason: string }
  | { status: 'unverifiable'; reason: string }

/**
 * 读取优先权日列表。
 *
 * 字符串数组的每一项都可解析才视为可用；任一项仅精确到月或无法解析时，最早的优先权日
 * 不可确定，整组标为未判定，不回退到申请日。
 * @param raw - 状态中的优先权日值。
 * @param key - 优先权日所在的状态键。
 * @returns 可用的日期列表或问题。
 */
export function resolvePriorityDates(raw: unknown, key: string): PriorityDatesResolution {
  if (raw === undefined || raw === null) return { status: 'ok', dates: [] }
  const entries = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw : undefined
  if (entries === undefined) return { status: 'malformed', reason: `${key} 必须是字符串或字符串数组` }
  const dates: string[] = []
  for (const entry of entries) {
    if (typeof entry !== 'string') return { status: 'malformed', reason: `${key} 的每一项必须是字符串` }
    const trimmed = entry.trim()
    if (trimmed === '') continue
    if (isMonthOnlyDate(trimmed)) {
      return { status: 'unverifiable', reason: `${key} 含仅精确到月的优先权日：${trimmed}` }
    }
    if (parseDateFlexible(trimmed) === null) {
      return { status: 'unverifiable', reason: `${key} 含无法解析的优先权日：${trimmed}` }
    }
    dates.push(trimmed)
  }
  return { status: 'ok', dates }
}

/**
 * 计算 A24 宽限期基准：最早的有效优先权日；无优先权时用申请日。
 * @param filingDate - 已解析的申请日。
 * @param filingText - 申请日原文。
 * @param priority - 优先权日读取结果。
 * @returns 可判定的基准，或不可判定的原因。
 */
export function resolveGraceBaseline(
  filingDate: Date | undefined,
  filingText: string,
  priority: PriorityDatesResolution,
): GraceBaseline {
  if (priority.status === 'unverifiable') return { status: 'unverifiable', reason: priority.reason }
  /* v8 ignore next -- malformed priority values degrade before this point. */
  if (priority.status === 'malformed') return { status: 'unverifiable', reason: priority.reason }
  const candidates: { date: string; time: number; basis: 'priority-date' | 'filing-date' }[] = []
  if (filingDate !== undefined) {
    candidates.push({ date: filingText, time: filingDate.getTime(), basis: 'filing-date' })
  }
  for (const date of priority.dates) {
    const parsed = parseDateFlexible(date)
    /* v8 ignore next -- resolvePriorityDates only returns parseable dates. */
    if (parsed === null) continue
    candidates.push({ date, time: parsed.getTime(), basis: 'priority-date' })
  }
  if (candidates.length === 0) {
    return { status: 'unverifiable', reason: '缺少申请日与优先权日，A24 宽限期无法起算' }
  }
  const earliest = candidates.reduce((best, candidate) => (candidate.time < best.time ? candidate : best))
  return { status: 'resolved', date: earliest.date, basis: earliest.basis }
}

/**
 * 读取 A24 公开来源。
 * @param doc - 检索条目。
 * @param key - 公开来源字段名。
 * @returns 来源；字段缺失时为空（unknown），非法时返回错误原因。
 */
export function resolveA24DisclosureSource(doc: unknown, key: string): { value: A24DisclosureSource; error?: string } {
  if (!isRecord(doc)) return { value: 'unknown' }
  const raw = doc[key]
  if (raw === undefined || raw === null) return { value: 'unknown' }
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return {
      value: 'unknown',
      error: `${key} 必须是非空字符串（applicant|derived-from-applicant|unauthorized-disclosure|unknown）`,
    }
  }
  const value = raw.trim()
  if (value === 'unknown') return { value: 'unknown' }
  if (value !== 'applicant' && value !== 'derived-from-applicant' && value !== 'unauthorized-disclosure') {
    return { value: 'unknown', error: `${key} 不是已知来源：${value}` }
  }
  return { value }
}

/** 申请日前六个月对应的日历日；月末日期收敛到目标月最后一天。 */
function monthsBefore(date: Date, months: number): Date {
  const targetYear = date.getUTCFullYear()
  const targetMonth = date.getUTCMonth() - months
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate()
  return new Date(Date.UTC(targetYear, targetMonth, Math.min(date.getUTCDate(), lastDay)))
}

/** 判断公开日是否落在基准日前六个月（含起点、不含基准日；全程 UTC）。 */
function withinGracePeriod(publicationDate: string, baselineDate: Date): boolean {
  const publication = parseDateFlexible(publicationDate)
  /* v8 ignore next -- determinePublicationDate only emits parseable dates. */
  if (publication === null) return false
  const start = monthsBefore(baselineDate, 6)
  return publication.getTime() >= start.getTime() && publication.getTime() < baselineDate.getTime()
}

/**
 * 判定一条 A24 标注：公开日、基准日与公开来源都可用时才给出期内/期外结论。
 * @param entry - 条目的位次、标号、标题与公开日。
 * @param exception - A24 情形。
 * @param disclosureSource - 公开来源。
 * @param baseline - 宽限期基准。
 * @returns 判定结果。
 */
export function assessGrace(
  entry: { index: number; label: string; title: string; publicationDate: string | undefined },
  exception: A24Exception,
  disclosureSource: A24DisclosureSource,
  baseline: GraceBaseline,
): GraceAssessment {
  const base = {
    index: entry.index,
    label: entry.label,
    title: entry.title,
    a24Exception: exception,
    disclosureSource,
  }
  if (entry.publicationDate === undefined) {
    return { ...base, status: 'unverifiable', reason: '公开日未知' }
  }
  if (baseline.status === 'unverifiable') {
    return { ...base, publicationDate: entry.publicationDate, status: 'unverifiable', reason: baseline.reason }
  }
  if (!A24_ALLOWED_SOURCES[exception].includes(disclosureSource)) {
    return {
      ...base,
      publicationDate: entry.publicationDate,
      status: 'unverifiable',
      reason: `公开来源 ${disclosureSource} 不属于 ${exception} 允许的来源`,
    }
  }
  const baselineDate = parseDateFlexible(baseline.date)
  /* v8 ignore next -- resolveGraceBaseline only returns parseable dates. */
  if (baselineDate === null) {
    return {
      ...base,
      publicationDate: entry.publicationDate,
      status: 'unverifiable',
      reason: '基准日无法解析',
    }
  }
  if (withinGracePeriod(entry.publicationDate, baselineDate)) {
    return { ...base, publicationDate: entry.publicationDate, status: 'within-period' }
  }
  return {
    ...base,
    publicationDate: entry.publicationDate,
    status: 'outside-period',
    reason: `公开日 ${entry.publicationDate} 在宽限期外（基准日 ${baseline.date} 前 6 个月内）`,
  }
}

/**
 * 生成 A24 判定的报告说明。
 * @param assessment - 判定结果。
 * @returns 一行说明。
 */
export function graceNote(assessment: Exclude<GraceAssessment, { status: 'within-period' }>): string {
  const prefix = `${assessment.label} 标注 ${assessment.a24Exception}`
  if (assessment.status === 'unverifiable') {
    return `${prefix}，但${assessment.reason}，A24 未判定（暂按现有技术保留）`
  }
  return `${prefix}，但${assessment.reason}，A24 不适用`
}
