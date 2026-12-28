/**
 * 证据日期认定（移植自 Mady domains/evidence/date.go）。
 *
 * 专利实践中"现有技术时间基准"的确定性判定：解析多格式日期、
 * 月级日期推定到月末、Wayback Machine 存档日期提取、与申请日比较。
 * 纯函数，无外部依赖。
 */

import type { DateDetermination, PriorArtBasis, ReferenceBasis } from './types.ts'

/** 支持的日期格式（对齐 Go dateFormats）。
 * 英文月份名（Jan 2, 2023 / September 2, 2023）由 parseDateFlexible 的
 * fallback 正则处理（格式模板无法表达月份名 → 数字解构），不列入本表。 */
const DATE_FORMATS: readonly string[] = [
  'yyyy-MM-dd',
  'yyyy/MM/dd',
  'yyyy.MM.dd',
  'yyyyMMdd',
  'yyyy-MM',
  'yyyy/MM',
  'yyyy年M月d日',
  'yyyy年MM月dd日',
  'yyyy年M月',
]

/**
 * Build one UTC calendar date without Date.UTC's 0–99 → 1900–1999 year remap,
 * and reject calendar overflow (for example February 30 rolling into March).
 */
function utcCalendarDate(year: number, month: number, day: number): Date | null {
  if (!Number.isInteger(year) || year < 1 || year > 9999) return null
  if (!Number.isInteger(month) || month < 1 || month > 12) return null
  if (!Number.isInteger(day) || day < 1 || day > 31) return null
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(year, month - 1, day)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return date
}

/** 解析指定格式的日期字符串；失败返回 null。 */
function parseWithFormat(text: string, format: string): Date | null {
  const match = formatToRegex(format).exec(text)
  if (match === null) return null
  const [, year, month, day] = match
  /* v8 ignore next -- every declared format provides year and month groups on match */
  if (year === undefined || month === undefined) return null
  const y = Number(year)
  const mo = Number(month)
  return utcCalendarDate(y, mo, day === undefined ? 1 : Number(day))
}

/** 把格式模板转成正则（仅支持本项目声明的格式）。 */
function formatToRegex(format: string): RegExp {
  switch (format) {
    case 'yyyy-MM-dd':
      return /^(\d{4})-(\d{1,2})-(\d{1,2})$/
    case 'yyyy/MM/dd':
      return /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/
    case 'yyyy.MM.dd':
      return /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/
    case 'yyyyMMdd':
      return /^(\d{4})(\d{2})(\d{2})$/
    case 'yyyy-MM':
      return /^(\d{4})-(\d{1,2})$/
    case 'yyyy/MM':
      return /^(\d{4})\/(\d{1,2})$/
    case 'yyyy年M月d日':
      return /^(\d{4})年(\d{1,2})月(\d{1,2})日$/
    case 'yyyy年MM月dd日':
      return /^(\d{4})年(\d{2})月(\d{2})日$/
    case 'yyyy年M月':
      return /^(\d{4})年(\d{1,2})月$/
    /* v8 ignore next 2 -- callers only pass the declared DATE_FORMATS */
    default:
      return /$a/ // 永不匹配
  }
}

/**
 * 解析出的现有技术截止日及其来源。
 *
 * 现有技术指申请日以前公开的技术，有优先权的指优先权日（专利法第22条第5款）。两个日期
 * 都提供时取较早者作为截止日；早于截止日公开才构成现有技术。
 */
export type PriorArtReference = {
  /** 截止日（可被 {@link parseDateFlexible} 解析的字符串）。 */
  date: string
  /** 截止日来自申请日还是优先权日。 */
  basis: ReferenceBasis
}

/**
 * 解析现有技术的时间基准。
 * @param basis - 申请日与优先权日。
 * @returns 较早的可解析日期及其来源；两者都无法解析时返回 undefined。
 */
export function priorArtReference(basis: PriorArtBasis): PriorArtReference | undefined {
  const filing = usableDate(basis.filingDate)
  const priority = usableDate(basis.priorityDate)
  if (filing === undefined) return priority === undefined ? undefined : { date: priority, basis: 'priority-date' }
  if (priority === undefined) return { date: filing, basis: 'filing-date' }
  const filingTime = parseDateFlexible(filing)
  const priorityTime = parseDateFlexible(priority)
  /* v8 ignore next -- both dates above passed parseDateFlexible, so neither re-parse is null */
  if (filingTime === null || priorityTime === null) return { date: filing, basis: 'filing-date' }
  return priorityTime.getTime() <= filingTime.getTime()
    ? { date: priority, basis: 'priority-date' }
    : { date: filing, basis: 'filing-date' }
}

/** 非空且精确到日的日期字符串；月级或不可解析返回 undefined。 */
function usableDate(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  return isPreciseDate(value) ? value : undefined
}

const MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

const ENGLISH_MONTH_PATTERN = Object.keys(MONTHS)
  .sort((left, right) => right.length - left.length)
  .join('|')
const ENGLISH_DATE_PATTERN = new RegExp(
  `\\b(?:${ENGLISH_MONTH_PATTERN})\\s+\\d{1,2},\\s+\\d{4}\\b`,
  'gi',
)

/**
 * 多格式日期解析；失败返回 null。
 * @param text - 待解析的日期字符串。
 * @returns 解析出的 Date，失败返回 null。
 */
export function parseDateFlexible(text: string): Date | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  for (const format of DATE_FORMATS) {
    const parsed = parseWithFormat(trimmed, format)
    if (parsed !== null) return parsed
  }
  // 英文月份名（Jan 2, 2006 / January 2, 2006 / Sept 2, 2023——含 Sept 变体）
  const m = trimmed.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),\s+(\d{4})$/)
  if (m) {
    const monthName = m[1]
    /* v8 ignore next -- the English-date regex always captures group 1 */
    if (monthName !== undefined) {
      const month = MONTHS[monthName.toLowerCase()]
      if (month !== undefined) return utcCalendarDate(Number(m[3]), month, Number(m[2]))
    }
  }
  return null
}

/**
 * 是否精确到日（含英文月份格式："Jan 15, 2023" 是精确日期，不得截为年-月）。
 * @param dateStr - 日期字符串。
 * @returns 是否精确到日。
 */
export function isPreciseDate(dateStr: string): boolean {
  const trimmed = dateStr.trim()
  return parseDateFlexible(trimmed) !== null && !isMonthOnlyDate(trimmed)
}

/**
 * 是否仅到年月。
 * @param dateStr - 日期字符串。
 * @returns 是否仅到年月。
 */
export function isMonthOnlyDate(dateStr: string): boolean {
  return ['yyyy-MM', 'yyyy/MM', 'yyyy年M月'].some(format => parseWithFormat(dateStr.trim(), format) !== null)
}

/**
 * 月级日期推定到当月最后一天（专利实践惯例，保守推定）。
 * @param date - 月级日期（或其当月初日）。
 * @returns ISO 格式的当月最后一天（yyyy-MM-dd）。
 */
export function inferredMonthEnd(date: Date): string {
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0))
  return formatIsoDate(lastDay)
}

/**
 * 把日期格式化为 UTC 日历日（`yyyy-MM-dd`）。
 * @param date - 待格式化的日期。
 * @returns UTC 日历日。
 */
export function formatIsoDate(date: Date): string {
  const y = `${date.getUTCFullYear()}`.padStart(4, '0')
  const mo = `${date.getUTCMonth() + 1}`.padStart(2, '0')
  const day = `${date.getUTCDate()}`.padStart(2, '0')
  return `${y}-${mo}-${day}`
}

/**
 * 清理证据 URI 的自定义 scheme 前缀（web_pub: / http_archive: / patent: 等）。
 * @param uri - 原始证据 URI。
 * @returns 去掉自定义 scheme 前缀后的 URI。
 */
export function cleanEvidenceURI(uri: string): string {
  const prefixes = [
    'web_pub:',
    'http_archive:',
    'web:',
    'pub_use:',
    'public_use:',
    'witness:',
    'patent:',
    'prior_art:',
  ]
  for (const prefix of prefixes) {
    if (uri.startsWith(prefix)) return uri.slice(prefix.length)
  }
  return uri
}

/**
 * 从 Wayback Machine URL 提取存档日期（/web/YYYYMMDDhhmmss/... 含 id_ 后缀变体）。
 * @param rawURL - 原始 URL。
 * @returns ISO 格式存档日期（yyyy-MM-dd），失败返回空串。
 */
export function extractWaybackMachineDate(rawURL: string): string {
  let parsed: URL
  try {
    parsed = new URL(cleanEvidenceURI(rawURL))
  } catch {
    return ''
  }
  // 严格匹配 archive.org 域（web.archive.org / archive.org），
  // 防 "web.archive.org.evil.com" 之类伪造域名通过 includes 误匹配。
  const hostname = parsed.hostname.toLowerCase()
  if (hostname !== 'web.archive.org' && hostname !== 'archive.org' && !hostname.endsWith('.web.archive.org')) {
    return ''
  }
  const parts = parsed.pathname.replace(/^\/web\//, '').split('/')
  /* v8 ignore next -- split always yields at least one element */
  const timestamp = (parts[0] ?? '').replace(/\D.*$/, '') // 剥离 "20230615093000id_" 的 id_ 后缀
  if (timestamp.length >= 8) {
    const formatted = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`
    if (parseDateFlexible(formatted) !== null) return formatted
  }
  return ''
}

/**
 * 确定证据的公开日期（页面标注日期 > Wayback Machine 存档日期）。
 * 月级日期推定到月末，可靠度分级。返回 DateDetermination。
 * @param claimedDate - 页面标注的日期（可空）。
 * @param urlStr - 证据 URL（可空，供 Wayback Machine 存档日期提取）。
 * @param reference - 现有技术截止日（可选，用于判断是否构成现有技术）。
 * @returns 日期认定结果。
 */
export function determinePublicationDate(
  claimedDate: string | undefined,
  urlStr: string | undefined,
  reference?: PriorArtReference,
): DateDetermination {
  const result: DateDetermination = {
    sourceDate: claimedDate ?? '',
    determined: 'unknown',
    method: 'internet_publication',
    isPriorArt: false,
    ...(reference !== undefined ? { referenceDate: reference.date, referenceBasis: reference.basis } : {}),
    reliability: 'low',
    sourceType: 'inferred',
  }
  const parsed = claimedDate === undefined || claimedDate === '' ? null : parseDateFlexible(claimedDate)
  if (claimedDate !== undefined && claimedDate !== '' && parsed !== null) {
    if (isPreciseDate(claimedDate)) {
      result.determined = formatIsoDate(parsed)
      result.reliability = 'high'
      result.sourceType = 'exact_page_date'
    } else {
      result.determined = inferredMonthEnd(parsed)
      result.reliability = 'medium'
      result.sourceType = 'claimed_date'
    }
    result.isPriorArt = isBeforeReferenceDate(result.determined, reference?.date)
    return result
  }

  // 标注日期缺失或不可解析：回退 Wayback 存档日期。存档时间是页面在该时刻存在过的
  // 独立证据，标注日期写成「未知」不影响它；`sourceDate` 仍保留原始标注。
  if (urlStr === undefined || urlStr === '') return result
  const wmDate = extractWaybackMachineDate(urlStr)
  if (wmDate === '') return result
  result.determined = wmDate
  result.isPriorArt = isBeforeReferenceDate(wmDate, reference?.date)
  result.reliability = 'medium'
  result.sourceType = 'wayback_machine'
  return result
}

/**
 * 判断公开日是否早于现有技术截止日（无法解析时返回 false）。
 * @param pubDate - 公开日期字符串。
 * @param referenceDate - 截止日（申请日与优先权日中较早者）。
 * @returns 公开日是否早于截止日。
 */
export function isBeforeReferenceDate(pubDate: string | undefined, referenceDate: string | undefined): boolean {
  if (pubDate === undefined || pubDate === '' || referenceDate === undefined || referenceDate === '') return false
  const pub = parseDateFlexible(pubDate)
  const reference = parseDateFlexible(referenceDate)
  if (pub === null || reference === null) return false
  return pub.getTime() < reference.getTime()
}

/**
 * 日期文本的读取结果，把「缺失、仅到月、不可解析、精确到日」分开报告。
 *
 * 月级日期给出月末推定与 ISO 文本；需要精确到日的调用方（现有技术截止日、抵触申请）
 * 按 `status` 自行拒绝，不需要另写一套月度策略。
 */
export type DateTextReading =
  | { status: 'missing' }
  | { status: 'month-only'; date: Date; text: string }
  | { status: 'unparsable'; text: string }
  | { status: 'resolved'; date: Date; text: string }

/**
 * 读取并分类一个日期文本。截止日、证据日期、抵触申请日期共用这一处分类，
 * 差异只在调用方如何对待 `month-only`。
 * @param raw - 日期文本（可空；首尾空白忽略）。
 * @returns 分类结果；`month-only` 与 `resolved` 的 `text` 为规范化后的日期文本。
 */
export function readDateText(raw: string | undefined): DateTextReading {
  const text = (raw ?? '').trim()
  if (text === '') return { status: 'missing' }
  const parsed = parseDateFlexible(text)
  if (parsed === null) return { status: 'unparsable', text }
  if (isMonthOnlyDate(text)) {
    const monthEnd = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth() + 1, 0))
    return { status: 'month-only', date: monthEnd, text: inferredMonthEnd(parsed) }
  }
  return { status: 'resolved', date: parsed, text: formatIsoDate(parsed) }
}

/**
 * 已确认非空文本的日期分类结果：不含 `missing`。
 */
export type PresentDateTextReading = Exclude<DateTextReading, { status: 'missing' }>

/**
 * 读取已确认非空的日期文本。调用方先用 `firstText`/`readStateString` 之类过滤空串时用它，
 * 结果不必再处理 `missing`。
 * @param raw - 已确认非空的日期文本。
 * @returns 月级、不可解析或已解析的日期。
 */
export function readPresentDateText(raw: string): PresentDateTextReading {
  const reading = readDateText(raw)
  /* v8 ignore next 2 -- 调用方已过滤空串；此处按不可解析兜底，避免把空串当日期。 */
  if (reading.status === 'missing') return { status: 'unparsable', text: '' }
  return reading
}

/**
 * 必须精确到日的日期读取结果。
 */
export type StrictDateReading = { date: Date; text: string } | { error: string }

/** 严格日期按状态给出的拒绝说明，调用方带上状态键与用途。 */
export type StrictDateLabels = {
  /** 月级日期的拒绝说明（参数为原文）。 */
  monthOnly: (text: string) => string
  /** 不可解析文本的拒绝说明（参数为原文）。 */
  unparsable: (text: string) => string
}

/**
 * 读取必须精确到日的日期文本：月级与不可解析都按调用方给的说明拒绝。
 * @param raw - 已确认非空的日期文本。
 * @param labels - 两类拒绝说明。
 * @returns 精确日期或错误原因。
 */
export function readStrictDateText(raw: string, labels: StrictDateLabels): StrictDateReading {
  const reading = readPresentDateText(raw)
  if (reading.status === 'resolved') return { date: reading.date, text: reading.text }
  return {
    error: reading.status === 'month-only' ? labels.monthOnly(reading.text) : labels.unparsable(reading.text),
  }
}

/**
 * 按日期认定口径规范化已认定的公开日：精确日期原样保留，月级日期推定到月末。
 * 不可解析的输入原样返回，调用方按日期缺失处理。
 * @param determined - 已认定的公开日。
 * @returns 可与截止日比较的日期字符串。
 */
export function normalizeDeterminedDate(determined: string): string {
  const parsed = parseDateFlexible(determined)
  if (parsed === null || isPreciseDate(determined)) return determined
  return inferredMonthEnd(parsed)
}

type DateCandidate = {
  readonly text: string
  readonly start: number
  readonly end: number
  readonly time: number
  readonly kind: number
}

const PUBLIC_USE_CUES = [
  '销售', '出售', '售卖', '购买', '公开', '展出', '展览', '展示', '演示', '使用', '实施', '制造', '生产', '发布', '发表',
  'sold', 'sale', 'sell', 'offered', 'exhibit', 'display', 'demonstrat', 'used', 'manufactur', 'produc', 'publish', 'release', 'post', 'available',
]

const NON_PUBLIC_USE_CUES = [
  '检索报告', '报告', '检索', '取证', '公证', '申请', '提交', '出具', '存档', '登记', '备案', '审查',
  'report', 'retriev', 'notar', 'filing', 'filed', 'application', 'issued', 'submitted', 'recorded', 'receipt', 'archived',
]

const CLAUSE_SEPARATORS = /[。；;！？!?\n，,]/u

/** Collect every valid date expression with its source span. */
function collectDateCandidates(text: string): DateCandidate[] {
  const candidates: DateCandidate[] = []
  const add = (match: RegExpMatchArray, kind: number): void => {
    const raw = match[0]
    const parsed = parseDateFlexible(raw)
    if (parsed === null || match.index === undefined) return
    candidates.push({ text: raw, start: match.index, end: match.index + raw.length, time: parsed.getTime(), kind })
  }
  for (const match of text.matchAll(/(\d{4})年(\d{1,2})月(\d{1,2})日/g)) add(match, 0)
  for (const match of text.matchAll(/(\d{4})年(\d{1,2})月/g)) add(match, 1)
  for (const match of text.matchAll(/\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|(?<!\d)\d{8}(?!\d)/g)) add(match, 2)
  for (const match of text.matchAll(ENGLISH_DATE_PATTERN)) add(match, 3)
  const kept: DateCandidate[] = []
  for (const candidate of candidates.sort((left, right) => left.start - right.start || right.end - left.end)) {
    if (kept.some(existing => candidate.start < existing.end && candidate.end > existing.start)) continue
    kept.push(candidate)
  }
  return kept
}

/** Classify a date by the nearest public-use or administrative cue in its clause. */
function dateCueKind(text: string, candidate: DateCandidate): 'public' | 'other' | undefined {
  const lower = text.toLowerCase()
  let clauseStart = 0
  for (let index = candidate.start - 1; index >= 0; index -= 1) {
    if (CLAUSE_SEPARATORS.test(lower.charAt(index))) {
      clauseStart = index + 1
      break
    }
  }
  let clauseEnd = text.length
  for (let index = candidate.end; index < text.length; index += 1) {
    if (CLAUSE_SEPARATORS.test(lower.charAt(index))) {
      clauseEnd = index
      break
    }
  }
  const relativeStart = candidate.start - clauseStart
  const relativeEnd = candidate.end - clauseStart
  let best: { distance: number; kind: 'public' | 'other' } | undefined
  for (const [kind, cues] of [['public', PUBLIC_USE_CUES], ['other', NON_PUBLIC_USE_CUES]] as const) {
    for (const rawCue of cues) {
      const cue = rawCue.toLowerCase()
      let from = 0
      for (;;) {
        const index = lower.indexOf(cue, clauseStart + from)
        if (index < 0 || index >= clauseEnd) break
        const cueEnd = index + cue.length
        const distance = cueEnd <= candidate.start
          ? relativeStart - (cueEnd - clauseStart)
          : index - clauseStart - relativeEnd
        if (best === undefined || distance < best.distance) best = { distance, kind }
        from = index - clauseStart + cue.length
      }
    }
  }
  return best?.kind
}

/**
 * 从描述文本中提取日期；优先选择与公开使用/销售/展出等行为绑定的日期，
 * 报告、检索、申请、公证等行政角色日期只在没有行为日期时回退。
 * 返回原文中的日期表达；未找到返回空串。
 * @param text - 待提取日期的描述文本。
 * @returns 提取到的日期表达，未找到返回空串。
 */
export function extractDateFromText(text: string): string {
  if (text === '') return ''
  const candidates = collectDateCandidates(text)
  if (candidates.length === 0) return ''
  const publicUses = candidates.filter(candidate => dateCueKind(text, candidate) === 'public')
  if (publicUses.length > 0) {
    publicUses.sort((left, right) => left.time - right.time)
    return (publicUses[0] as DateCandidate).text
  }
  candidates.sort((left, right) => left.kind - right.kind || left.start - right.start)
  return (candidates[0] as DateCandidate).text
}
