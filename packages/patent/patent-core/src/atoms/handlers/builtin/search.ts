/**
 * 检索域原子：search（现有技术检索）+ keywords（检索关键词生成）。
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { type Atom } from '../../atom.ts'
import {
  type PipelineState,
  type StageExecuteInput,
  type StageHandler,
  StageCancelledError,
  getStateArray,
  getStateString,
  isStageCancelledError,
} from '../../handler.ts'
import { dataBlock } from '../../../prompt-hygiene.ts'
import { parseJsonStringArray } from '../../../llm-json.ts'
import {
  assessCoverage,
  formatSearchCoverage,
  type SearchCoverageReport,
  type SearchCoverageRound,
} from '../../../search/coverage.ts'
import type { StageSearchHit } from '../../../types.ts'
import { callLlm, degraded, isSignalAborted, parseLlmJson, requireLlm, resolveInputText } from './llm.ts'
import { readAtomTunables } from '../../tunables.ts'
import { isRecord } from './state-keys.ts'

// ---------------------------------------------------------------------------
// search —— 检索现有技术
// ---------------------------------------------------------------------------

/** 摘要中单条命中的摘要片段上限：完整条目仍在 `prior_art` 中。 */
const SEARCH_SNIPPET_LIMIT = 300

/** 检索条数缺省值：`max_results` 缺失或非法时使用。 */
const DEFAULT_MAX_RESULTS = 5

/** 检索轮次缺省值：1 表示单次检索，行为与引入多轮前一致。 */
const DEFAULT_SEARCH_ROUNDS = 1

/** 覆盖度门槛缺省值：0 表示不判定，行为与引入覆盖度前一致。 */
const DEFAULT_COVERAGE_THRESHOLD = 0

/** 末尾残留的布尔运算符，去掉基础查询末词后可能出现。 */
const TRAILING_OPERATOR = /[\s(（]*(?:AND|OR|NOT|and|or|not)[\s)）]*$/

/**
 * 解析整数型 state 值：接受数字或数字字符串并向下取整；小于下限或非有限数回退缺省值。
 * @param value - 模型/工具 JSON 边界上的原始值。
 * @param fallback - 非法或缺失时的回退值。
 * @param min - 允许的最小值（含）。
 * @returns 收窄后的整数。
 */
function resolveInteger(value: unknown, fallback: number, min: number): number {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim().length > 0
      ? Number(value)
      : Number.NaN
  const floored = Math.floor(parsed)
  return Number.isFinite(floored) && floored >= min ? floored : fallback
}

/**
 * 解析检索条数上限：非有限正数回退缺省值。
 * @param value - `state.max_results` 的原始值（模型/工具 JSON 边界，需运行时收窄）。
 * @returns 正整数条数上限。
 */
function resolveMaxResults(value: unknown): number {
  return resolveInteger(value, DEFAULT_MAX_RESULTS, 1)
}

/** 读取检索词数组；字符串形态兼容旧调用方，按空白与中英文逗号/顿号切分。 */
function readKeywords(state: PipelineState): string[] {
  if (Array.isArray(state['keywords'])) {
    return getStateArray(state, 'keywords')
      .flatMap(item => (typeof item === 'string' && item.trim().length > 0 ? [item.trim()] : []))
  }
  const raw = state['keywords']
  return typeof raw === 'string'
    ? raw.split(/[\s,，、;；]+/).map(item => item.trim()).filter(Boolean)
    : []
}

/**
 * 生成后续轮次的查询候选：先用 `keywords` 中的同义/上下位词，再逐步去掉基础查询
 * 末尾的词或子句（上位化）。分类号维度不可得，故不生成分类邻近查询。
 * @param base - 首轮查询串。
 * @param keywords - `keywords` 原子产出的检索词。
 * @returns 去重后的候选查询，按尝试顺序排列。
 */
function queryVariants(base: string, keywords: readonly string[]): string[] {
  const baseKey = base.trim().toLowerCase()
  const seen = new Set<string>()
  const variants: string[] = []
  const push = (candidate: string): void => {
    const cleaned = candidate.replace(TRAILING_OPERATOR, '').trim()
    const key = cleaned.toLowerCase()
    if (cleaned.length === 0 || key === baseKey || seen.has(key)) return
    seen.add(key)
    variants.push(cleaned)
  }
  for (const keyword of keywords) push(keyword)
  const tokens = base.trim().split(/\s+/).filter(Boolean)
  for (let end = tokens.length - 1; end >= 1; end -= 1) push(tokens.slice(0, end).join(' '))
  for (const separator of ['；', ';', '，', ',', '、']) {
    const clauses = base.split(separator)
    for (let end = clauses.length - 1; end >= 1; end -= 1) push(clauses.slice(0, end).join(separator))
  }
  return variants
}

/**
 * 追加命中去重集合，返回新增条数。无 URL/标题的条目没有稳定去重键，按独立条目保留。
 * @param seen - 已见条目键。
 * @param target - 累计命中数组。
 * @param hits - 本轮命中。
 * @returns 实际追加的条数。
 */
function appendHits(seen: Set<string>, target: StageSearchHit[], hits: readonly StageSearchHit[]): number {
  let added = 0
  for (const hit of hits) {
    const key = docKey(hit)
    if (key !== undefined) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    target.push(hit)
    added += 1
  }
  return added
}

/**
 * 把一条检索结果渲染成摘要行。收口阶段只能读到主输出文本，命中详情必须进入
 * `search_summary`，否则它只看到“检索到 N 篇”而无法逐项对比。
 * @param doc - 检索命中或调用方提供的证据条目。
 * @param index - 条目在最终数组中的位次，用于 D 标号。
 * @returns 标题行加上可选的摘要片段行。
 */
function renderHit(doc: unknown, index: number): string[] {
  if (!isRecord(doc)) return [`- D${index + 1} ${String(doc).slice(0, SEARCH_SNIPPET_LIMIT)}`]
  const title = typeof doc.title === 'string' && doc.title.trim().length > 0 ? doc.title.trim() : `#${index + 1}`
  const rawLabel = typeof doc.dLabel === 'string' ? doc.dLabel.trim() : ''
  const label = /^D\d+$/.test(rawLabel) ? rawLabel : `D${index + 1}`
  const publicationDate = typeof doc.publicationDate === 'string' ? doc.publicationDate.trim() : ''
  const url = typeof doc.url === 'string' ? doc.url.trim() : ''
  const meta = [
    publicationDate.length > 0 ? `公开日 ${publicationDate}` : undefined,
    url.length > 0 ? url : undefined,
  ].filter((part): part is string => part !== undefined)
  const headline = `- ${label} ${title}${meta.length > 0 ? `｜${meta.join('｜')}` : ''}`
  const snippet = typeof doc.snippet === 'string' ? doc.snippet.trim() : ''
  if (snippet.length === 0) return [headline]
  const capped = snippet.length > SEARCH_SNIPPET_LIMIT ? `${snippet.slice(0, SEARCH_SNIPPET_LIMIT)}…` : snippet
  return [headline, `  ${capped}`]
}

/** 条目去重键：URL 优先，其次标题；两者都没有时无法去重。 */
function docKey(doc: unknown): string | undefined {
  if (!isRecord(doc)) return undefined
  for (const key of ['url', 'title'] as const) {
    const value = doc[key]
    if (typeof value === 'string' && value.trim().length > 0) return `${key}:${value.trim().toLowerCase()}`
  }
  return undefined
}

/**
 * 合并调用方提供的证据与本次检索命中。调用方传入的 `prior_art` 是已核实的
 * 现有技术，检索原子不能把它覆盖掉；同一文献按 URL/标题去重。
 * @param existing - 调用方提供的条目（非数组视为未提供）。
 * @param hits - 本次检索命中。
 * @returns 合并后的条目，调用方条目在前。
 */
function mergePriorArt(existing: unknown, hits: StageSearchHit[]): unknown[] {
  const base: unknown[] = []
  if (Array.isArray(existing)) {
    for (const item of existing) base.push(item)
  }
  const seen = new Set(base.map(docKey).filter((key): key is string => key !== undefined))
  for (const hit of hits) {
    const key = docKey(hit)
    if (key !== undefined) {
      if (seen.has(key)) continue
      seen.add(key)
    }
    base.push(hit)
  }
  return base
}

/** search 原子：检索现有技术文献。 */
export const searchAtom: Atom = {
  name: 'search',
  description: '按查询条件检索现有技术文献，产出文档列表与摘要；配置覆盖度门槛时可在原子内换查询重跑并报告四维覆盖度',
  category: 'search',
  // prior_art：调用方已核实的证据，检索结果与它合并而不是覆盖。
  inputSchema: ['query', 'keywords', 'prior_art', 'max_results', 'search_max_rounds', 'coverage_threshold', 'max_results_per_round'],
  // 主输出键（outputSchema[0]）为可读文本 search_summary；prior_art 供后续阶段消费。
  outputSchema: [
    'search_summary',
    'prior_art',
    'search_coverage_report',
    'search_coverage_passed',
    'search_coverage_assessed',
    'search_coverage_missing',
    'search_rounds',
  ],
}

/** search 执行器：检索现有技术并产出文档列表与摘要。 */
export class SearchHandler implements StageHandler {
  readonly name = 'search'
  readonly category = 'search' as const

  /**
   * 执行 search 阶段（在先技术检索），返回下一管线状态。
   * @param execInput - 阶段执行输入（state 与 LLM provider）。
   * @returns 下一管线状态（可能带降级标记）。
   */
  async execute(execInput: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = execInput
    // 已取消的检索不再发起请求：取消是控制流，不是可重试的检索失败。
    if (isSignalAborted(signal)) throw new StageCancelledError('search')
    // 查询词：显式 query/search_query 优先；其次 keywords 键——KeywordsHandler
    // 产出的是字符串数组，需 join 为查询串（此前 getStateString 对数组返回空，
    // 导致 disclosure 管线的 search 阶段在原子执行下恒降级）。
    const explicit = resolveInputText(state, ['query', 'search_query'], '')
    const query =
      explicit ||
      getStateArray(state, 'keywords').map(String).filter(Boolean).join(' ') ||
      getStateString(state, 'keywords')
    if (!provider?.search) {
      return degraded('search', '未配置检索器（provider.search 缺失）')
    }
    if (query.trim().length === 0) {
      return degraded('search', '查询条件为空')
    }

    const roundLimit = resolveInteger(state['search_max_rounds'], DEFAULT_SEARCH_ROUNDS, 1)
    const threshold = resolveInteger(state['coverage_threshold'], DEFAULT_COVERAGE_THRESHOLD, 0)
    const perRound = state['max_results_per_round']
    const maxResults = perRound === undefined
      ? resolveMaxResults(state['max_results'])
      : resolveMaxResults(perRound)
    const coverageEnabled = threshold > 0
    const multiRound = coverageEnabled && roundLimit > 1
    const variants = multiRound ? queryVariants(query, readKeywords(state)) : []
    const rounds: SearchCoverageRound[] = []
    const seen = new Set<string>()
    const allHits: StageSearchHit[] = []
    let totalHits = 0
    let coverage: SearchCoverageReport | undefined
    let failure: string | undefined
    let currentQuery = query
    const limit = multiRound ? roundLimit : 1

    for (let round = 1; round <= limit; round += 1) {
      if (isSignalAborted(signal)) throw new StageCancelledError('search')
      if (round > 1) {
        const next = variants.shift()
        if (next === undefined) break
        currentQuery = next
      }
      try {
        const hits = await provider.search(currentQuery, { maxResults })
        totalHits += hits.length
        const newHits = appendHits(seen, allHits, hits)
        coverage = assessCoverage(allHits, query)
        rounds.push({ round, query: currentQuery, hits: hits.length, newHits, ...coverage })
        if (coverage.satisfied.length >= threshold) break
      } catch (err) {
        // 取消以类型化错误穿透执行器与图引擎：不重试、不降级。
        if (isStageCancelledError(err)) throw err
        if (isSignalAborted(signal) || isAbortError(err)) throw new StageCancelledError('search')
        const message = err instanceof Error ? err.message : String(err)
        // 首轮失败沿用单轮检索的降级契约；后续轮失败保留已有命中，不让整段检索降级。
        if (round === 1) {
          return degraded('search', `检索失败: ${message}`, { retryable: true })
        }
        failure = message
        coverage = assessCoverage(allHits, query)
        rounds.push({
          round,
          query: currentQuery,
          hits: 0,
          newHits: 0,
          ...coverage,
          error: message,
        })
        break
      }
    }

    const existing = Array.isArray(state['prior_art']) ? state['prior_art'] : []
    const docs = mergePriorArt(state['prior_art'], allHits)
    const supplied = existing.length > 0 ? `；连同调用方提供的 ${existing.length} 篇，共 ${docs.length} 篇` : ''
    const header =
      totalHits > 0
        ? `检索到 ${totalHits} 篇相关文献（查询: ${query.slice(0, 80)}${query.length > 80 ? '…' : ''}）${supplied}`
        : `未检索到相关文献（查询: ${query.slice(0, 80)}${query.length > 80 ? '…' : ''}）${supplied}`
    /* v8 ignore next -- 首轮成功即赋值、首轮失败已降级、取消已抛出，循环后不可能仍为 undefined。 */
    const finalCoverage = coverage ?? assessCoverage(allHits, query)
    const passed = threshold <= 0 || finalCoverage.satisfied.length >= threshold
    const sections = [header]
    if (coverageEnabled) {
      sections.push(formatSearchCoverage(finalCoverage, { threshold, rounds }))
      if (failure !== undefined) {
        sections.push(`第 ${rounds.length} 轮检索失败，保留已有 ${allHits.length} 篇命中。`)
      }
    }
    sections.push(...docs.flatMap((doc, index) => renderHit(doc, index)))
    return {
      prior_art: docs,
      search_summary: sections.join('\n'),
      search_coverage_report: formatSearchCoverage(finalCoverage, {
        threshold,
        rounds,
        assessed: coverageEnabled,
      }),
      search_coverage_passed: passed,
      search_coverage_assessed: coverageEnabled,
      search_coverage_missing: finalCoverage.missing,
      search_rounds: rounds,
    }
  }
}

// ---------------------------------------------------------------------------
// keywords —— 检索关键词生成（移植 Mady disclosure/keywords.go）
// ---------------------------------------------------------------------------

/** keywords 原子：生成专利检索关键词。 */
export const keywordsAtom: Atom = {
  name: 'keywords',
  description: '基于 PFIE 融合结果生成专利检索关键词（5-15 个，含上下位与同义词）',
  category: 'search',
  inputSchema: ['pfe_triples', 'extraction_result', 'source_text', 'text', 'input'],
  outputSchema: ['keywords'],
  usesModel: true,
}

/**
 * 渲染单个 PFIE 字段：数组项以「；」连接并丢弃空白项，字符串去首尾空白，
 * 其他类型视为未提供。
 * @param value - 四元组中的原始字段值。
 * @returns 可写入提示词的文本；无可用内容时为空字符串。
 */
function formatPfeField(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(String).filter(item => item.trim().length > 0).join('；')
  }
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 把 PFIE 四元组渲染为提示词文本：每条一行「问题 / 发明认知 / 特征 / 效果」，
 * 省略空字段，条间空行；非对象条目与所有字段都为空的条目跳过。
 * @param triples - `state.pfe_triples` 的原始值。
 * @returns 可嵌入提示词的文本；没有可渲染条目时为空字符串。
 */
function formatPfeTriples(triples: unknown[]): string {
  const entries: string[] = []
  for (const triple of triples) {
    if (!isRecord(triple)) continue
    const fields: [string, string][] = [
      ['问题', formatPfeField(triple.problem)],
      ['发明认知', formatPfeField(triple.insight)],
      ['特征', formatPfeField(triple.features)],
      ['效果', formatPfeField(triple.effects)],
    ]
    const rendered = fields
      .filter(([, value]) => value.length > 0)
      .map(([label, value]) => `${label}：${value}`)
    if (rendered.length > 0) entries.push(rendered.join(' / '))
  }
  return entries.join('\n\n')
}

const KEYWORDS_SCHEMA = {
  type: 'object',
  properties: {
    keywords: { type: 'array', items: { type: 'string' }, description: '检索关键词列表' },
  },
  required: ['keywords'],
} as const

/** keywords 执行器：生成检索关键词列表。 */
export class KeywordsHandler implements StageHandler {
  readonly name = 'keywords'
  readonly category = 'search' as const

  /**
   * 执行 keywords 阶段（关键词抽取），返回下一管线状态。
   * @param execInput - 阶段执行输入（state 与 LLM provider）。
   * @returns 下一管线状态（可能带降级标记）。
   */
  async execute(execInput: StageExecuteInput): Promise<PipelineState> {
    const { state, provider, signal } = execInput
    const tuned = readAtomTunables(state, { temperature: 0, promptLimit: 8000 })
    if (!tuned.ok) return degraded('keywords', tuned.reason)
    const { temperature, promptLimit } = tuned.tunables
    const missing = requireLlm(provider, 'keywords')
    if (missing) return missing
    // 优先 PFIE 融合结果：并行提取时各阶段主键 extraction_result 会被隔离删除，
    // 只剩最后一轮原文；按融合结果取输入才能让提示词不随并行度变化。
    const pfie = formatPfeTriples(getStateArray(state, 'pfe_triples'))
    const input =
      pfie ||
      getStateString(state, 'extraction_result') ||
      getStateString(state, 'source_text') ||
      getStateString(state, 'text') ||
      getStateString(state, 'input')
    if (input.trim().length === 0) {
      return degraded('keywords', '输入为空（state.pfe_triples / extraction_result / source_text / text / input）')
    }
    const prompt = [
      '你是一个专利检索关键词生成助手。根据技术交底书分析摘要，生成检索关键词。',
      '要求：',
      '- 生成 5-15 个关键词，覆盖技术问题、技术特征、技术效果的核心概念',
      '- 关键词应包含上位概念和下位概念',
      '- 适当包含同义词和近义词以扩大检索覆盖面',
      '- 每个关键词应当简洁（2-8 个字）',
      '- 避免过于宽泛的常规词汇',
      '',
      pfie.length > 0 ? '【PFIE 分析结果】' : '【分析结果】',
      dataBlock(input.slice(0, promptLimit)),
      '',
      '请严格输出 JSON：{ "keywords": ["关键词1", "关键词2", ...] }',
    ].join('\n')
    const res = await callLlm(
      provider,
      'keywords',
      prompt,
      { schema: KEYWORDS_SCHEMA, temperature },
      signal,
    )
    if (!res.ok) return res.error
    return parseLlmJson(
      res.raw,
      (parsed) => {
        const result = parseJsonStringArray(parsed.keywords, 'keywords')
        if (!result.ok) return degraded('keywords', result.reason)
        return { keywords: result.values }
      },
      () => degraded('keywords', '关键词 JSON 解析失败'),
    )
  }
}
