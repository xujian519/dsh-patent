/**
 * `patent_metadata` tool: fetch Google Patents metadata by patent number via the
 * nuo scrape engine (LRU-cached). Ported from Sati's patentMetadata.ts.
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-metadata
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { InferValue, ToolDefinition } from '@deepseek-ai/dsh-tools'
import { errorMessage } from '@deepseek-ai/dsh-value'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { isDataRecord, recordList, recordText, recordValue, textList } from './internal/json-read.ts'
import { toJsonValue } from './internal/json-value.ts'
import { scrapePatent as scrapePatentImpl, validatePatentNumber } from '@deepseek-ai/nuo-patent'
import type { ScrapeResult } from '@deepseek-ai/nuo-patent'
import { CNIPR_SEARCH_PAGE_SIZE, cachedScrapePatent, mapPatentData } from '@deepseek-ai/dsh-patent-data'
import type { CachedLookup, CniprChannel, CniprSearchHit, CniprSearchResult, StructuredPatentData } from '@deepseek-ai/dsh-patent-data'
import { PatentToolError } from '../error.ts'
import { retryBounded, type RetryBoundedOutcome } from './internal/bounded-retry.ts'
import { CHANNEL_CONSULT_SCHEMA, CNIPR_CHANNEL, GOOGLE_PATENTS_CHANNEL, appendSecondChannel, renderChannelConsult, renderUpstreamFailure, throwIfAborted, upstreamFailureCode } from './internal/upstream-channel.ts'
import type { ChannelConsult } from './internal/upstream-channel.ts'
import { WARNINGS_SCHEMA, singleLine, warningSection } from './internal/tool-output.ts'

/** Input for the patent_metadata tool. */
export type PatentMetadataInput = {
  /** Patent number, e.g. "US11452699B2" (validated and normalized). */
  patent: string
  /** Request timeout in ms (default 30000). */
  timeout?: number
  /** Extract abstract (default true). */
  returnAbstract?: boolean
  /** Extract legal status (default true). */
  returnLegal?: boolean
}

/**
 * Output of the patent_metadata tool, inferred from
 * {@link PATENT_METADATA_OUTPUT_SCHEMA}. The schema is the single source: it
 * marks `data` required because every result writes it (null on failure).
 */
export type PatentMetadataOutput = InferValue<typeof PATENT_METADATA_OUTPUT_SCHEMA>

/**
 * 晚绑定的 CNIPR 检索通道。`patent-data` 的插件声明 `inject: ['subprocess']`，在只注入
 * `['tools']` 的消费方里晚一跳激活；在 `apply()` 里读取会冻结当时看到的服务。
 * @returns 具备 `search` 的通道，本部署未启用或未接线时为 undefined。
 */
export type CniprMetadataLookup = () => Pick<CniprChannel, 'search'> | undefined

/** Injected scrape function (tests override; production uses the LRU-cached nuo scrape). */
export type PatentMetadataDeps = {
  scrape?: (
    patent: string,
    opts?: { timeout?: number; returnAbstract?: boolean; returnLegal?: boolean; signal?: AbortSignal },
  ) => Promise<ScrapeResult>
  /** Retry backoff before each repeat attempt (defaults to {@link DEFAULT_SCRAPE_RETRY_DELAYS_MS}). */
  scrapeRetryDelaysMs?: readonly number[]
  /** CNIPR 第二通道（默认不接线：部署未打开该通道时只走 nuo 引擎）。 */
  cnipr?: CniprMetadataLookup
}

/**
 * Upstream Google Patents answers 503 and drops connections under load; both are
 * transient, so a bounded backoff turns them into a slower answer instead of a
 * failed lookup.
 */
const DEFAULT_SCRAPE_RETRY_DELAYS_MS: readonly number[] = [400, 1_200]

/** Scrape error codes worth another attempt: transient network-layer failures. */
const RETRYABLE_SCRAPE_ERROR_CODES: readonly ScrapeResult['errorCode'][] = ['HTTP_ERROR', 'NETWORK_ERROR']

/**
 * Compact a user-supplied patent number into the form the scrape engine
 * indexes: full-width characters fold to ASCII, case is folded up, whitespace
 * and `-`/`/`/`:` separators drop, and the CN application-number check digit
 * (the `.N` suffix, e.g. `CN202122978405.0`) drops with its separator because it
 * is bookkeeping punctuation rather than part of the number.
 * @param value - the raw patent or application number.
 * @returns the compacted number.
 */
export function compactPatentNumber(value: string): string {
  const folded = value
    .replace(/[\uFF01-\uFF5E]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[\s\u3000]/g, '')
    .toUpperCase()
  const withCheckDigit = /^(CN)?(\d{12})\.\d$/.exec(folded)
  if (withCheckDigit) return `${withCheckDigit[1] ?? ''}${withCheckDigit[2]}`
  return folded.replace(/[-:/]/g, '')
}

/** Whether a settled scrape is worth another attempt: transient network-layer failures. */
function scrapeRetryable(result: ScrapeResult): boolean {
  return RETRYABLE_SCRAPE_ERROR_CODES.includes(result.errorCode)
}

const RETRYABLE_SCRAPE_ERROR_PATTERN = new RegExp([
  'fetch failed', 'socket hang up', 'network', 'ECONN', 'ETIMEDOUT', 'ENOTFOUND',
  'EAI_AGAIN', 'timeout', 'timed out', 'HTTP (?:429|503)',
].join('|'), 'i')

/** Direct scrape rejections matching transient upstream failure signatures are retried. */
function retryableScrapeError(error: unknown): boolean {
  if (error instanceof PatentToolError) return false
  return RETRYABLE_SCRAPE_ERROR_PATTERN.test(errorMessage(error))
}

/**
 * 只有中国公开(公告)号才咨询 CNIPR：该通道按号检索，结果行以同一个公开(公告)号发布，
 * 命中因此能按号精确对齐。中国申请号没有种类码，检索结果给的是公开号，按号对齐不了。
 */
const CNIPR_METADATA_NUMBER = /^CN\d{7,13}[A-Z]$/u

/** 第一通道是否已给出可用答案；校验失败不咨询第二通道，原因属于号码本身。 */
function firstChannelAnswered(result: ScrapeResult): boolean {
  return (result.success && result.data !== null) || result.errorCode === 'VALIDATION_ERROR'
}

/**
 * CNIPR 命中映射成结构化数据：该通道只发布标题、申请人、公开日与摘要，其余字段留空。
 * 返回值声明为 JSON 值，`satisfies` 仍按 {@link StructuredPatentData} 的字段集校验完整性。
 * @param hit - 与请求号完全一致的结果行。
 * @param patent - 请求的公开(公告)号。
 * @param returnAbstract - 是否保留摘要。
 * @returns 与引擎路径同字段面、多数为空的结构化数据。
 */
function cniprStructuredData(hit: CniprSearchHit, patent: string, returnAbstract: boolean): JsonValue {
  return {
    patent,
    url: '',
    title: hit.title,
    applicationNumber: '',
    inventors: [],
    assigneesOriginal: [],
    assigneesCurrent: hit.assignee === '' ? [] : [hit.assignee],
    pubDate: hit.publicationDate,
    filingDate: '',
    priorityDate: '',
    grantDate: '',
    expirationDate: '',
    legalStatus: '',
    ifiStatus: '',
    estimatedExpiration: '',
    pdfUrl: '',
    classifications: [],
    backwardCites: [],
    forwardCites: [],
    abstractText: returnAbstract ? hit.abstract : '',
  } satisfies Record<keyof StructuredPatentData, JsonValue>
}

/** 第二通道服务这次查询的结果：命中、零命中、失败，或未被咨询。 */
type CniprMetadataAttempt =
  | { outcome: 'served'; data: JsonValue; warnings: string[] }
  | { outcome: 'empty' | 'failed' | 'skipped'; reason: string; warnings: string[] }

/**
 * 用 CNIPR 第二通道按号查询中国公开(公告)号。
 *
 * 只在前一通道没有可用答案时调用。命中必须与请求的号完全相同：通道按号检索，但结果里
 * 可能混入同族的其他公开号。通道级失败不抛给调用方，而是进 warnings——「第二个通道不可用」
 * 必须在调用记录里看得见，否则会被读成「不需要它」。
 * @param lookup - 晚绑定的通道查询；未接线时按跳过返回。
 * @param patent - 已归一的中国公开(公告)号。
 * @param returnAbstract - 是否保留摘要（调用方关闭摘要时该字段留空）。
 * @param signal - 调用方取消信号。
 * @returns 命中数据及其告警，或未服务时的结局与原因。
 */
async function lookupThroughCnipr(
  lookup: CniprMetadataLookup | undefined,
  patent: string,
  returnAbstract: boolean,
  signal: AbortSignal,
): Promise<CniprMetadataAttempt> {
  const cnipr = lookup?.()
  if (cnipr === undefined) return { outcome: 'skipped', reason: '本部署未启用该通道', warnings: [] }
  let result: CniprSearchResult
  try {
    result = await cnipr.search(patent, { limit: CNIPR_SEARCH_PAGE_SIZE, signal })
  } catch (error) {
    const detail = errorMessage(error)
    return {
      outcome: 'failed',
      reason: detail,
      warnings: [`${CNIPR_CHANNEL}不可用（${detail}），本次结果只有 ${GOOGLE_PATENTS_CHANNEL} 的`],
    }
  }
  const hit = result.hits.find(candidate => compactPatentNumber(candidate.patent) === patent)
  if (hit === undefined) {
    return {
      outcome: 'empty',
      reason: '未检索到该公开(公告)号',
      warnings: [`${CNIPR_CHANNEL}也未检索到该公开(公告)号`],
    }
  }
  return { outcome: 'served', data: cniprStructuredData(hit, patent, returnAbstract), warnings: [] }
}

/**
 * Map one nuo ScrapeResult into the tool output, throwing on runtime-class failures.
 * @param result - the settled scrape result.
 * @param attempts - total scrape attempts made, reported when an upstream failure outlived the retries.
 * @param retrieval - the call's retrieval facts: channel record, warnings, fetch time, cache flag.
 * @returns the tool output for a completed or not-found lookup.
 */
function mapScrapeResult(
  result: ScrapeResult,
  attempts: number,
  retrieval: { warnings: readonly string[]; retrievedAt: string; cached: boolean; channelsConsulted: ChannelConsult[] },
): PatentMetadataOutput {
  const { warnings } = retrieval
  if (result.success && result.data) {
    return {
      success: true,
      patent: result.patent,
      channel: GOOGLE_PATENTS_CHANNEL,
      url: result.url,
      data: toJsonValue(mapPatentData(result.data, result.patent, result.url)),
      errorCode: '',
      errorMessage: '',
      retrievedAt: retrieval.retrievedAt,
      cached: retrieval.cached,
      channelsConsulted: retrieval.channelsConsulted,
      warnings: [...warnings],
      parseWarnings: result.parseWarnings,
    }
  }
  const failureDetails = {
    tool: 'patent_metadata',
    patent: result.patent,
    attempts,
    channelsConsulted: retrieval.channelsConsulted,
  }
  switch (result.errorCode) {
    case 'VALIDATION_ERROR':
      throw new PatentToolError('invalid_tool_input', result.errorMessage, failureDetails)
    case 'TIMEOUT':
      throw new PatentToolError('tool_timeout', appendSecondChannel(result.errorMessage, warnings), failureDetails)
    case 'NOT_FOUND':
      return {
        success: false,
        patent: result.patent,
        channel: GOOGLE_PATENTS_CHANNEL,
        url: result.url,
        data: null,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        retrievedAt: retrieval.retrievedAt,
        cached: retrieval.cached,
        channelsConsulted: retrieval.channelsConsulted,
        warnings: [...warnings],
        parseWarnings: result.parseWarnings,
      }
    default:
      throw new PatentToolError('tool_execution_failed', appendSecondChannel(renderUpstreamFailure(result.errorMessage, attempts), warnings), {
        ...failureDetails,
        errorCode: result.errorCode,
      })
  }
}

const DESCRIPTION = [
  '- Fetches patent metadata from Google Patents by patent number (e.g. US11452699B2)',
  '- Returns structured data: title, inventors, assignees, dates, legal status, estimated expiration, abstract, PDF URL, classifications, citations',
  '- Validates and normalizes the patent number automatically; a CN application number keeps its 12-digit form (CN202122978405.0 → CN202122978405) and full-width characters, whitespace, and - / : separators fold away',
  '- Use for patent due diligence, prior-art detail lookup, legal status checks',
  '',
  'Usage notes:',
  '  - Read-only; makes one network request per patent',
  '  - One call names the channel that served it, the time that record was fetched (retrievedAt; a cache hit keeps the original fetch time), and whether it came from cache, so a report cites when and from where the facts came',
  '  - channelsConsulted records every channel this call queried, skipped, or failed on, with the reason; a failure names the channel it failed on',
  '  - 中国公开(公告)号（如 CN218483312U）在 Google Patents 通道失败、抛错或查不到时，部署启用 CNIPR 通道会再按号检索一次；CNIPR 只发布标题、申请人、公开日与摘要，其余字段为空，被咨询过但未能服务的通道写在 warnings 里',
  '  - A country code is required; a bare application number (202122978405) is rejected — prepend CN or use the publication number',
  "  - A 'not found' result (patent does not exist) is returned as data with success:false — not an error",
  '  - A transient upstream failure (HTTP 503, dropped connection) is retried twice; a failure that outlives the retries names the channel, the upstream error, and the attempts made',
  '  - Non-fatal parse warnings (fields the page structure left empty) are listed under 警告 in the rendered result',
].join('\n')

/**
 * Render the canonical metadata value into model-facing Markdown.
 *
 * Warnings render on both outcomes: a failed lookup still carries the warnings
 * the scrape collected before it gave up, and the description promises the model
 * sees them.
 * @param value - metadata lookup result (success flag, patent number, channel and data).
 * @returns model-facing Markdown.
 */
export function renderMetadata(value: PatentMetadataOutput): string {
  const lines = value.success && isDataRecord(value.data)
    ? metadataBodyLines(value.data, value.channel)
    : [`patent_metadata(${value.patent}) · channel: ${value.channel}: ${value.errorMessage}`]
  lines.push(
    renderChannelConsult(value.channelsConsulted),
    `取数：${value.retrievedAt}${value.cached ? '（缓存）' : ''}`,
  )
  lines.push(...warningSection(value.warnings, '通道告警'))
  if (value.parseWarnings.length > 0) {
    lines.push('', '## 警告', ...value.parseWarnings.map(w => `- ${w.field}: ${w.message}`))
  }
  return lines.join('\n')
}

/** Maximum citation rows listed per direction before an explicit truncation note. */
const MAX_RENDERED_CITATIONS = 10

function metadataFieldOrNA(data: unknown, key: string): string {
  const value = recordText(data, key)
  return value === '' ? 'N/A' : singleLine(value)
}

function citationItemLine(citation: unknown): string {
  const number = recordText(citation, 'patent_number')
  const pubDate = recordText(citation, 'pub_date')
  const priorityDate = recordText(citation, 'priority_date')
  return `  - ${number === '' ? 'N/A' : singleLine(number)}`
    + ` · pub ${pubDate === '' ? 'N/A' : singleLine(pubDate)}`
    + ` · priority ${priorityDate === '' ? 'N/A' : singleLine(priorityDate)}`
}

function citationGroupLines(label: string, citations: readonly unknown[]): string[] {
  if (citations.length === 0) return [`- ${label} 引证: 0 条`]
  const shown = citations.slice(0, MAX_RENDERED_CITATIONS)
  const heading = citations.length > shown.length
    ? `- ${label} 引证（共 ${citations.length} 条，仅列前 ${shown.length} 条）:`
    : `- ${label} 引证（共 ${citations.length} 条）:`
  return [heading, ...shown.map(citationItemLine)]
}

function citationLines(data: unknown, channel: string): string[] {
  const backward = recordList(data, 'backwardCites')
  const forward = recordList(data, 'forwardCites')
  if (channel === CNIPR_CHANNEL && backward.length === 0 && forward.length === 0) {
    return [`**citations**: 未提供（${CNIPR_CHANNEL}不返回引证明细）`]
  }
  return [
    `**citations**: ${backward.length} backward · ${forward.length} forward`,
    ...citationGroupLines('backward', backward),
    ...citationGroupLines('forward', forward),
  ]
}

/**
 * Render the metadata fields of a successful lookup.
 * @param d - the mapped structured patent data.
 * @param channel - the channel the lookup read from.
 * @returns the field lines, before the warning sections are appended.
 */
function metadataBodyLines(data: unknown, channel: string): string[] {
  const urlText = recordText(data, 'url')
  const url = urlText === '' ? '' : ` · **url**: ${singleLine(urlText)}`
  const expiration = recordText(data, 'estimatedExpiration')
  const priority = recordText(data, 'priorityDate')
  let priorityLabel = 'N/A'
  if (priority !== '') priorityLabel = singleLine(priority)
  else if (channel === CNIPR_CHANNEL) priorityLabel = '未提供'
  const lines = [
    `## ${singleLine(recordText(data, 'title'))}`,
    `**patent**: ${singleLine(recordText(data, 'patent'))}${url} · **channel**: ${channel}`,
    `**application**: ${metadataFieldOrNA(data, 'applicationNumber')}`,
    `**inventors**: ${textList(recordValue(data, 'inventors')).map(singleLine).join(', ') || 'N/A'}`,
    `**assignees**: current ${textList(recordValue(data, 'assigneesCurrent')).map(singleLine).join(', ') || 'N/A'}`
      + ` · original ${textList(recordValue(data, 'assigneesOriginal')).map(singleLine).join(', ') || 'N/A'}`,
    `**dates**: filing ${metadataFieldOrNA(data, 'filingDate')} · priority ${priorityLabel}`
      + ` · grant ${metadataFieldOrNA(data, 'grantDate')} · pub ${metadataFieldOrNA(data, 'pubDate')}`
      + ` · expiration ${metadataFieldOrNA(data, 'expirationDate')}`,
    `**legal status**: ${metadataFieldOrNA(data, 'legalStatus')} · **IFI status**: ${metadataFieldOrNA(data, 'ifiStatus')}`
      + (expiration ? ` · est. expiration ${singleLine(expiration)}` : ''),
    `**classifications**: ${textList(recordValue(data, 'classifications')).map(singleLine).join(', ') || 'N/A'}`,
    ...citationLines(data, channel),
  ]
  const pdfUrl = recordText(data, 'pdfUrl')
  if (pdfUrl) lines.push(`**pdf**: ${singleLine(pdfUrl)}`)
  const abstractText = recordText(data, 'abstractText')
  if (abstractText) lines.push('', singleLine(abstractText))
  return lines
}

const WARNING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    field: { type: 'string', required: true },
    message: { type: 'string', required: true },
  },
} as const

/** Output schema of `patent_metadata`; the exported output type is inferred from it. */
const PATENT_METADATA_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    success: { type: 'boolean', required: true },
    patent: { type: 'string', required: true },
    /** Channel this lookup read from; a report cites it as the fact's source. */
    channel: { type: 'string', required: true },
    url: { type: 'string', required: true },
    /** Structured patent data on success (JSON-string fields parsed); null on failure, so required. */
    data: { type: 'json', required: true },
    errorCode: { type: 'string', required: true },
    errorMessage: { type: 'string', required: true },
    /** ISO-8601 UTC time the serving channel fetched this record (cache-hit time on a cache hit). */
    retrievedAt: { type: 'string', required: true },
    /** True when the scrape engine answered from its LRU cache. */
    cached: { type: 'boolean', required: true },
    /** Every channel this call consulted: who served it, who was skipped, and why. */
    channelsConsulted: { type: 'array', required: true, items: CHANNEL_CONSULT_SCHEMA },
    /** 通道级告警（CNIPR 被咨询过但未能服务时点名它）。 */
    warnings: WARNINGS_SCHEMA,
    /** Non-fatal parse warnings (field gaps from page-structure changes). */
    parseWarnings: { type: 'array', required: true, items: WARNING_SCHEMA },
  },
} as const

/**
 * Build the `patent_metadata` tool over an injectable nuo scrape function.
 * @param deps - optional scrape-function injection (defaults to the LRU-cached nuo scrape).
 * @returns a registry-ready tool definition.
 */
export function createPatentMetadataTool(deps: PatentMetadataDeps = {}): ToolDefinition {
  const injected = deps.scrape
  const cachedScrape = cachedScrapePatent(scrapePatentImpl)
  const scrape = injected === undefined
    ? cachedScrape
    : async (
      patent: string,
      opts?: { timeout?: number; returnAbstract?: boolean; returnLegal?: boolean; signal?: AbortSignal },
    ): Promise<CachedLookup<ScrapeResult>> =>
      ({ value: await injected(patent, opts), cached: false, retrievedAt: new Date().toISOString() })
  const retryDelaysMs = deps.scrapeRetryDelaysMs ?? DEFAULT_SCRAPE_RETRY_DELAYS_MS
  return defineTool({
    name: 'patent_metadata',
    description: DESCRIPTION,
    parameters: {
      patent: { type: 'string', required: true, description: "Patent number, e.g. 'US11452699B2'. Validated and normalized (uppercase, no spaces, no - / : separators; a CN application check digit is dropped)." },
      timeout: { type: 'number', description: 'Request timeout in ms (default 30000)' },
      returnAbstract: { type: 'boolean', description: 'Include abstract (default true)' },
      returnLegal: { type: 'boolean', description: 'Include legal status (default true)' },
    },
    output: {
      schema: PATENT_METADATA_OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderMetadata(value) }],
    },
    async execute(args, exec) {
      const compacted = compactPatentNumber(args.patent)
      const validation = validatePatentNumber(compacted)
      if (!validation.valid) {
        /* v8 ignore next -- the vendored validator always supplies a reason for invalid numbers. */
        const reason = validation.reason ?? `Invalid patent number: ${args.patent}`
        throw new PatentToolError('invalid_tool_input', `${reason}；中国专利可补国家码（如 CN202122978405），或改用公开号（如 CN218483312U）`, {
          tool: 'patent_metadata',
          patent: args.patent,
        })
      }
      /* v8 ignore next -- the vendored validator always normalizes valid numbers. */
      const patent = validation.normalized ?? compacted
      // 引擎的上游失败写在结果里，但也可能直接抛错（网络栈或引擎自身）。两种都算
      // 「第一通道没有可用答案」，都值得一次第二通道的机会；它也不成时原错误照旧抛出。
      const settled: RetryBoundedOutcome<CachedLookup<ScrapeResult>> = await retryBounded(
        () => scrape(patent, {
          timeout: args.timeout ?? 30000,
          returnAbstract: args.returnAbstract ?? true,
          returnLegal: args.returnLegal ?? true,
          signal: exec.signal,
        }),
        lookup => scrapeRetryable(lookup.value),
        retryDelaysMs,
        exec.signal,
        retryableScrapeError,
      )

      // 调用方取消不是「第一通道失败」：不触发第二通道，也不把取消当普通失败返回。
      throwIfAborted(exec.signal, 'patent_metadata', 'patent_metadata aborted', { patent })

      const firstResult = settled.ok ? settled.result.value : undefined
      const answered = firstResult !== undefined && firstChannelAnswered(firstResult)
      let attempt: CniprMetadataAttempt
      if (answered) {
        attempt = { outcome: 'skipped', reason: '第一通道已给出可用答案，未咨询', warnings: [] }
      } else if (!CNIPR_METADATA_NUMBER.test(patent)) {
        attempt = { outcome: 'skipped', reason: '非中国公开(公告)号，该通道按号对齐不了', warnings: [] }
      } else {
        attempt = await lookupThroughCnipr(deps.cnipr, patent, args.returnAbstract ?? true, exec.signal)
      }
      throwIfAborted(exec.signal, 'patent_metadata', 'patent_metadata aborted', { patent })

      let googleConsult: ChannelConsult
      if (!settled.ok) {
        googleConsult = { name: GOOGLE_PATENTS_CHANNEL, outcome: 'failed', reason: errorMessage(settled.error) }
      } else if (firstResult?.success === true && firstResult.data !== null) {
        googleConsult = { name: GOOGLE_PATENTS_CHANNEL, outcome: 'served' }
      } else if (firstResult?.errorCode === 'NOT_FOUND') {
        googleConsult = { name: GOOGLE_PATENTS_CHANNEL, outcome: 'empty', reason: '未查到该号' }
      } else {
        googleConsult = {
          name: GOOGLE_PATENTS_CHANNEL,
          outcome: 'failed',
          reason: firstResult?.errorMessage || firstResult?.errorCode || '未知失败',
        }
      }
      const cniprConsult: ChannelConsult = attempt.outcome === 'served'
        ? { name: CNIPR_CHANNEL, outcome: 'served' }
        : { name: CNIPR_CHANNEL, outcome: attempt.outcome, reason: attempt.reason }
      const channelsConsulted = [googleConsult, cniprConsult]

      if (attempt.outcome === 'served') {
        return {
          success: true,
          patent,
          channel: CNIPR_CHANNEL,
          url: '',
          data: attempt.data,
          errorCode: '',
          errorMessage: '',
          retrievedAt: new Date().toISOString(),
          cached: false,
          channelsConsulted,
          warnings: attempt.warnings,
          parseWarnings: [],
        }
      }
      const warnings = attempt.warnings

      if (!settled.ok) {
        const detail = errorMessage(settled.error)
        throw new PatentToolError(
          upstreamFailureCode(detail, settled.error),
          appendSecondChannel(renderUpstreamFailure(detail, settled.attempts), warnings),
          { tool: 'patent_metadata', patent, attempts: settled.attempts, channelsConsulted },
          { cause: settled.error },
        )
      }
      return mapScrapeResult(settled.result.value, settled.attempts, {
        warnings,
        retrievedAt: settled.result.retrievedAt,
        cached: settled.result.cached,
        channelsConsulted,
      })
    },
  })
}
