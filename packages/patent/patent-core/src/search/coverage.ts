/**
 * 检索覆盖度：对一组检索命中做四维确定性判定，供 `search` 原子与
 * `legal_gaps` 判断现有技术检索是否充分。
 *
 * 四个维度都只用命中自带的字段（标题/摘要、URL、公开日、申请人），不读网络、
 * 不调模型；同一输入总得到同一结果。判定口径写死在下面各维度的函数注释里，
 * 调用方不得把它当成法律结论：覆盖度不足只说明检索证据面窄，不等于检索结论错误。
 * @module @deepseek-ai/dsh-patent-core/search/coverage
 */

import type { StageSearchHit } from '../types.ts'

/** 可计算的检索覆盖维度；分类号与引证不在其中（检索命中不携带这两项）。 */
export const SEARCH_DIMENSIONS = [
  'keyword-family',
  'source-diversity',
  'time-spread',
  'assignee',
] as const

/** 检索覆盖维度。 */
export type SearchDimension = (typeof SEARCH_DIMENSIONS)[number]

/** 一次覆盖度判定：已满足、已判定但缺失、无法判定（不计入分母）三类。 */
export type SearchCoverageReport = {
  /** 已达到覆盖条件的维度。 */
  satisfied: SearchDimension[]
  /** 有足够字段判定、但未达到覆盖条件的维度。 */
  missing: SearchDimension[]
  /** 命中缺少该维度的判定字段，未计入得分分母。 */
  notAssessed: SearchDimension[]
  /** `satisfied / (satisfied + missing)`；没有可判定维度时为 0。 */
  score: number
}

/** 一轮检索的日志：查询、命中数与该轮结束后的覆盖度。 */
export type SearchCoverageRound = {
  /** 从 1 开始的轮次。 */
  round: number
  /** 本轮实际使用的查询串。 */
  query: string
  /** 本轮返回的原始命中数。 */
  hits: number
  /** 去重后新增的命中数。 */
  newHits: number
  /** 本轮结束后的已满足维度。 */
  satisfied: SearchDimension[]
  /** 本轮结束后的缺失维度。 */
  missing: SearchDimension[]
  /** 本轮结束后的未评估维度。 */
  notAssessed: SearchDimension[]
  /** 本轮结束后的覆盖得分。 */
  score: number
  /** 本轮检索失败时的错误信息；成功时缺省。 */
  error?: string
}

/** 维度中文标签，报告与测试共用。 */
const DIMENSION_LABELS: Record<SearchDimension, string> = {
  'keyword-family': '关键词族',
  'source-diversity': '来源多样性',
  'time-spread': '时间跨度',
  assignee: '申请人',
}

/** 布尔运算符与查询语法噪声：不参与关键词族判定。 */
const BOOLEAN_OPERATOR = /\b(?:AND|OR|NOT|and|or|not)\b/g

/** 查询串分隔符（含中英文标点与括号）。 */
const QUERY_SEPARATOR = /[\s,，、;；()（）[\]【】{}]+/

/**
 * 把查询串拆成可判定的关键词：去掉引号与布尔运算符后按标点/空白切分，
 * 丢弃长度小于 2 的片段（单字词信息量过低，不能证明关键词族覆盖）。
 * @param query - 检索查询串。
 * @returns 去重后的关键词，保持出现顺序。
 */
function queryTerms(query: string): string[] {
  const cleaned = query
    .replace(/["“”'‘’]/g, ' ')
    .replace(BOOLEAN_OPERATOR, ' ')
  const terms: string[] = []
  const seen = new Set<string>()
  for (const raw of cleaned.split(QUERY_SEPARATOR)) {
    const term = raw.trim()
    if (term.length < 2 || seen.has(term.toLowerCase())) continue
    seen.add(term.toLowerCase())
    terms.push(term)
  }
  return terms
}

/** 命中可检索文本：标题与摘要拼接，大小写不敏感。 */
function hitText(hit: StageSearchHit): string {
  return `${hit.title} ${hit.snippet ?? ''}`.toLowerCase()
}

/**
 * 关键词族：查询关键词中至少 `min(2, 关键词数)` 个出现在任一命中的标题或摘要。
 * 查询无法拆出关键词时记未评估。
 * @param hits - 全部检索命中。
 * @param query - 基础查询串。
 * @returns 该维度是否满足，或 undefined 表示未评估。
 */
function assessKeywordFamily(hits: readonly StageSearchHit[], query: string): boolean | undefined {
  const terms = queryTerms(query)
  if (terms.length === 0) return undefined
  const texts = hits.map(hitText)
  const covered = terms.filter(term => texts.some(text => text.includes(term.toLowerCase()))).length
  return covered >= Math.min(2, terms.length)
}

/**
 * 公开来源：优先取专利号的国家/地区前缀（`US11452699B2` → `US`），
 * 其次取 URL 主机；两者都没有时无法判断来源。统一来源（同一专利局或同一站点）
 * 不算多样性。
 * @param hit - 一条检索命中。
 * @returns 来源标识；无法判断时为 undefined。
 */
function hitSource(hit: StageSearchHit): string | undefined {
  const url = hit.url?.trim() ?? ''
  const fromUrl = /\/patent\/([A-Z]{2})\d/.exec(url)?.[1]
  if (fromUrl !== undefined) return fromUrl
  const fromTitle = /^([A-Z]{2})\d/.exec(hit.title.trim())?.[1]
  if (fromTitle !== undefined) return fromTitle
  if (url.length === 0) return undefined
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return undefined
  }
}

/**
 * 来源多样性：命中去重后来自至少 2 个不同来源。所有命中都没有来源标识时记未评估。
 * @param hits - 全部检索命中。
 * @returns 该维度是否满足，或 undefined 表示未评估。
 */
function assessSourceDiversity(hits: readonly StageSearchHit[]): boolean | undefined {
  const sources = new Set<string>()
  for (const hit of hits) {
    const source = hitSource(hit)
    if (source !== undefined) sources.add(source)
  }
  return sources.size === 0 ? undefined : sources.size >= 2
}

/**
 * 公开年份：从 `publicationDate` 中取第一个四位年份。
 * @param date - 命中自带的公开日文本。
 * @returns 年份；无法解析时为 undefined。
 */
function publicationYear(date: string | undefined): number | undefined {
  const match = /(?:19|20)\d{2}/.exec(date ?? '')
  return match === null ? undefined : Number(match[0])
}

/**
 * 时间跨度：命中公开日覆盖至少 2 个不同年份。所有命中都没有可解析公开日时记未评估。
 * @param hits - 全部检索命中。
 * @returns 该维度是否满足，或 undefined 表示未评估。
 */
function assessTimeSpread(hits: readonly StageSearchHit[]): boolean | undefined {
  const years = new Set<number>()
  for (const hit of hits) {
    const year = publicationYear(hit.publicationDate)
    if (year !== undefined) years.add(year)
  }
  return years.size === 0 ? undefined : years.size >= 2
}

/**
 * 申请人：命中申请人去重后至少 2 个。所有命中都没有申请人时记未评估。
 * @param hits - 全部检索命中。
 * @returns 该维度是否满足，或 undefined 表示未评估。
 */
function assessAssignee(hits: readonly StageSearchHit[]): boolean | undefined {
  const assignees = new Set<string>()
  for (const hit of hits) {
    const assignee = hit.assignee?.trim().toLowerCase() ?? ''
    if (assignee.length > 0) assignees.add(assignee)
  }
  return assignees.size === 0 ? undefined : assignees.size >= 2
}

/**
 * 判定四维覆盖度。
 *
 * 得分只除以可判定维度（`satisfied + missing`）：命中没有申请人时，申请人维度记
 * `notAssessed`，不把得分拉低，也不把“没有数据”读成“已满足”。
 * @param hits - 一次或多次检索累计的命中（调用方先去重）。
 * @param query - 基础查询串，用于关键词族判定。
 * @returns 四维覆盖度报告。
 */
export function assessCoverage(hits: readonly StageSearchHit[], query: string): SearchCoverageReport {
  const outcomes: ReadonlyArray<[SearchDimension, boolean | undefined]> = [
    ['keyword-family', assessKeywordFamily(hits, query)],
    ['source-diversity', assessSourceDiversity(hits)],
    ['time-spread', assessTimeSpread(hits)],
    ['assignee', assessAssignee(hits)],
  ]
  const satisfied: SearchDimension[] = []
  const missing: SearchDimension[] = []
  const notAssessed: SearchDimension[] = []
  for (const [dimension, covered] of outcomes) {
    if (covered === undefined) notAssessed.push(dimension)
    else if (covered) satisfied.push(dimension)
    else missing.push(dimension)
  }
  const assessed = satisfied.length + missing.length
  return {
    satisfied,
    missing,
    notAssessed,
    score: assessed === 0 ? 0 : satisfied.length / assessed,
  }
}

/**
 * 渲染维度列表；空列表返回“无”。
 * @param dimensions - 维度数组。
 * @returns 中文顿号分隔的标签。
 */
function renderDimensions(dimensions: readonly SearchDimension[]): string {
  return dimensions.length === 0 ? '无' : dimensions.map(dimension => DIMENSION_LABELS[dimension]).join('、')
}

/**
 * 渲染覆盖度报告与逐轮日志。门槛为 0 或 `assessed` 为 false 时明确写“未判定”，
 * 不把关闭状态写成通过。
 * @param report - 覆盖度报告。
 * @param options - 门槛、逐轮日志与是否启用了判定。
 * @returns 模型可读的中文报告。
 */
export function formatSearchCoverage(
  report: SearchCoverageReport,
  options: {
    /** 覆盖度门槛（达标维度数）；缺省不打印。 */
    threshold?: number
    /** 逐轮检索日志。 */
    rounds?: readonly SearchCoverageRound[]
    /** false 表示本次未启用覆盖度门槛。 */
    assessed?: boolean
  } = {},
): string {
  if (options.assessed === false) {
    return '检索覆盖度：本程序未启用覆盖度门槛（threshold 0），未作判定。'
  }
  const assessed = report.satisfied.length + report.missing.length
  const threshold = options.threshold ?? 0
  const header = [
    `检索覆盖度：${report.satisfied.length}/${assessed} 维达标`,
    threshold > 0 ? `门槛 ${threshold}` : undefined,
    `得分 ${report.score.toFixed(2)}`,
  ].filter((part): part is string => part !== undefined).join('；')
  const lines = [
    header,
    `- 已覆盖：${renderDimensions(report.satisfied)}`,
    `- 缺失：${renderDimensions(report.missing)}`,
  ]
  if (report.notAssessed.length > 0) lines.push(`- 未评估：${renderDimensions(report.notAssessed)}`)
  for (const round of options.rounds ?? []) {
    const query = round.query.length > 80 ? `${round.query.slice(0, 80)}…` : round.query
    const failure = round.error === undefined ? '' : `，检索失败：${round.error}`
    lines.push(
      `- 第 ${round.round} 轮：${query} → ${round.hits} 篇（新增 ${round.newHits}）${failure}`,
    )
  }
  return lines.join('\n')
}
