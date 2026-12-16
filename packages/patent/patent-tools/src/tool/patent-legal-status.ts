/**
 * `patent_legal_status` tool: batch legal-status + estimated-expiration lookup via
 * the nuo LegalStatusChecker. Ported from Sati's patentLegalStatus.ts.
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-legal-status
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { LegalStatusChecker } from '@deepseek-ai/nuo-patent'
import { PatentToolError } from '../error.ts'
import { normalizePatentNumber } from '@deepseek-ai/dsh-patent-data'
import type { CniprChannel, CniprLegalRecord, CniprLegalStatusItem } from '@deepseek-ai/dsh-patent-data'
import {
  CHANNEL_CONSULT_SCHEMA,
  CNIPR_CHANNEL,
  GOOGLE_PATENTS_CHANNEL,
  renderChannelConsult,
} from './internal/upstream-channel.ts'
import type { ChannelConsult } from './internal/upstream-channel.ts'
import { WARNINGS_SCHEMA, warningSection } from './internal/tool-output.ts'

/** Input for the patent_legal_status tool. */
export type PatentLegalStatusInput = {
  /** Patent numbers (1-20), e.g. ["US11452699B2", "US2668287A"]. */
  patents: string[]
  /** Max concurrent requests (default 4). */
  maxConcurrency?: number
}

/** One patent's legal-status result. */
export type PatentLegalStatusItem = {
  patentNumber: string
  title: string
  status: string
  ifiStatus: string
  estimatedExpiration: string
  filingDate: string
  grantDate: string
  applicant: string
  inventor: string
  /** Recent transaction/status event summaries. */
  events: Array<{ type: string; date: string; title: string }>
  url: string
  /** 服务该篇的通道名（Google Patents 或 CNIPR）；报告据此写明每条法律状态的来源。 */
  channel: string
  /** Per-patent failure description (does not affect the rest of the batch). */
  error?: string
}

/** Output of the patent_legal_status tool. */
export type PatentLegalStatusOutput = {
  results: PatentLegalStatusItem[]
  /** ISO-8601 UTC time this batch was fetched. */
  retrievedAt: string
  /** Every channel this call consulted: who served it, who was skipped, and why. */
  channelsConsulted: ChannelConsult[]
  /** Number of patent numbers over the 20-item cap that were not queried. */
  truncatedCount?: number
  /** 通道级告警（某通道被咨询过但未能服务），例如 CNIPR 登录态失效。 */
  warnings: string[]
}

/**
 * 晚绑定的 CNIPR 通道查询。`patent-data` 的插件声明 `inject: ['subprocess']`，在只注入
 * `['tools']` 的消费方里晚一跳激活；在 `apply()` 里读取会冻结当时看到的服务。
 * @returns 具备 `legalStatus` 的通道，本部署未启用或未接线时为 undefined。
 */
export type CniprLegalStatusLookup = () => Pick<CniprChannel, 'legalStatus'> | undefined

/** Injected checker (tests override; production uses the nuo LegalStatusChecker). */
export type PatentLegalStatusDeps = {
  checker?: Pick<LegalStatusChecker, 'checkBatch'>
  /** CNIPR 第二通道（默认不接线：部署未打开该通道时只走 nuo 引擎）。 */
  cnipr?: CniprLegalStatusLookup
}

const MAX_PATENTS = 20
/** 单次调用允许的上游并发上限：更大的值会把一批查询同时压到上游。 */
const MAX_CONCURRENCY = 20

const DESCRIPTION = [
  '- Queries patent legal status (Active / Expired / Abandoned) and estimated expiration from Google Patents',
  '- Batch: pass 1-20 patent numbers (normalized to upper case with spaces, dashes and colons removed; a batch with no non-blank number is rejected with invalid_tool_input); individual failures are reported per-patent without aborting the batch',
  '- Returns title, status, estimated expiration, filing/grant dates, applicant, inventor, and status event history',
  '',
  'Usage notes:',
  '  - Read-only; makes one network request per patent (concurrency 4 by default, 1-20)',
  '  - retrievedAt is when this batch was fetched, and channelsConsulted records every channel this call queried, skipped, or failed on, so a report states when and from where the statuses came',
  '  - 每个结果点名服务它的 channel。中国申请号/公开(公告)号在 Google Patents 通道查不到时，部署启用 CNIPR 通道重查一次：该通道只出法律状态公告记录（announce_date / status / status_info）；重查成后保留首通道已有的标题、申请人、日期等元数据，只替换 status、events 与 channel，status 取其中公告日最新的一条',
  '  - 通道失败不是整批失败：失败的号保留 nuo 通道的原因，被咨询过但未能服务的通道写在 warnings 里',
].join('\n')

/** Render the canonical legal-status list into model-facing prose. */
function renderLegalStatus(value: PatentLegalStatusOutput): string {
  const lines = value.results.map((item) => {
    const flag = item.error ? '❌' : item.status === 'UNKNOWN' ? '⚠️' : '✅'
    const exp = item.estimatedExpiration ? ` · expires ${item.estimatedExpiration}` : ''
    // CNIPR 条目没有标题，只有法律状态记录：标题缺席时退到状态，避免把「有状态」写成「未知状态」。
    const label = item.error ?? (item.title || item.status || '未知状态')
    return `- ${flag} ${item.patentNumber}: ${label} (${item.status || 'UNKNOWN'})${exp} · 通道：${item.channel}`
  })
  const truncation = value.truncatedCount !== undefined && value.truncatedCount > 0
    ? `\n⚠️ ${value.truncatedCount} 个专利号超出 20 条上限被截断，未查询。`
    : ''
  const warningLines = warningSection(value.warnings, '通道告警')
  return [
    `patent_legal_status: ${value.results.length} result(s)`,
    renderChannelConsult(value.channelsConsulted),
    `取数：${value.retrievedAt}`,
    '',
    lines.join('\n') + truncation,
    ...warningLines,
  ].join('\n')
}

/** 一条 CNIPR 记录映射成通道无关的状态事件（该通道只出这四段）。 */
function cniprEvent(record: CniprLegalRecord): { type: string; date: string; title: string } {
  return { type: '法律状态公告', date: record.announce_date, title: record.status_info || record.status }
}

/**
 * 取公告日最新的一条记录：页面按公告日倒序，但同一申请号可能有多轮公告，按日期取最大更稳。
 * @param records - 该号的全部记录。
 * @returns 最新记录，无记录时为 undefined。
 */
function latestCniprRecord(records: readonly CniprLegalRecord[]): CniprLegalRecord | undefined {
  let latest: CniprLegalRecord | undefined
  for (const record of records) {
    if (latest === undefined || record.announce_date > latest.announce_date) latest = record
  }
  return latest
}

/** CNIPR 通道能服务的那一篇：只覆盖法律状态与事件，保留第一通道已有的元数据。 */
function mergeCniprLegalStatus(
  original: PatentLegalStatusItem,
  patentNumber: string,
  records: readonly CniprLegalRecord[],
): PatentLegalStatusItem {
  const latest = latestCniprRecord(records)
  const { error: _error, ...metadata } = original
  void _error
  return {
    ...metadata,
    patentNumber,
    /* v8 ignore next -- callers only build this item from a non-empty record list */
    status: latest?.status ?? original.status,
    events: records.map(cniprEvent),
    channel: CNIPR_CHANNEL,
  }
}

/** 该篇是否需要 CNIPR 重查：nuo 通道给了失败原因，或没有给出可用状态。 */
function needsCniprRetry(item: PatentLegalStatusItem): boolean {
  return item.error !== undefined || item.status === '' || item.status === 'UNKNOWN'
}

/** CNIPR 只按中国申请号/公开(公告)号检索；其他国别不咨询该通道。 */
const CNIPR_LEGAL_NUMBER = /^CN/iu

/**
 * 用 CNIPR 第二通道重查 nuo 通道没给出状态的中国号，就地把成功的重查替换进 `items`。
 *
 * 只重查「nuo 没给出状态且号以 CN 开头」的条目：有状态的条目保持原样，避免用第二通道
 * 覆盖第一通道的答案；该通道只按中国号检索，其他国别的失败不咨询它。通道级失败不是
 * 整批失败——条目保留 nuo 通道的原因，失败本身进 warnings，让「第二个通道不可用」在
 * 调用记录里看得见（否则会被读成「不需要它」）。
 * @param deps - 工具依赖；`cnipr` 缺省或本部署未启用时不重查。
 * @param items - 本次调用的条目，成功的重查原地替换对应项。
 * @param signal - 调用方取消信号。
 * @returns 模型可见的通道告警，以及该通道这次调用里的结局。
 */
async function retryThroughCnipr(
  deps: PatentLegalStatusDeps,
  items: PatentLegalStatusItem[],
  signal: AbortSignal | undefined,
): Promise<{ warnings: string[]; consult: ChannelConsult }> {
  const cnipr = deps.cnipr?.()
  const retry = items
    .filter(item => needsCniprRetry(item) && CNIPR_LEGAL_NUMBER.test(item.patentNumber))
    .map(item => item.patentNumber)
  if (retry.length === 0) {
    return {
      warnings: [],
      consult: {
        name: CNIPR_CHANNEL,
        outcome: 'skipped',
        reason: cnipr === undefined ? '本部署未启用该通道' : '没有需要重查的中国申请号/公开(公告)号',
      },
    }
  }
  if (cnipr === undefined) {
    return { warnings: [], consult: { name: CNIPR_CHANNEL, outcome: 'skipped', reason: '本部署未启用该通道' } }
  }
  let reported: CniprLegalStatusItem[]
  try {
    /* v8 ignore next -- exec.signal is always present on the tool execution context */
    reported = await cnipr.legalStatus(retry, { ...(signal === undefined ? {} : { signal }) })
  } catch (error) {
    const detail = errorMessage(error)
    return {
      warnings: [`${CNIPR_CHANNEL}不可用（${detail}），${retry.length} 个号只有 ${GOOGLE_PATENTS_CHANNEL} 的结果`],
      consult: { name: CNIPR_CHANNEL, outcome: 'failed', reason: detail },
    }
  }
  let served = 0
  for (const item of reported) {
    if (item.records.length === 0) continue
    const normalized = normalizePatentNumber(item.number)
    const index = items.findIndex(existing => normalizePatentNumber(existing.patentNumber) === normalized)
    if (index >= 0) {
      const original = items[index] as PatentLegalStatusItem
      items[index] = mergeCniprLegalStatus(original, original.patentNumber, item.records)
      served += 1
    }
  }
  return {
    warnings: [],
    consult: served > 0
      ? { name: CNIPR_CHANNEL, outcome: 'served' }
      : { name: CNIPR_CHANNEL, outcome: 'empty', reason: '重查的号均未返回状态记录' },
  }
}

const EVENT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    type: { type: 'string', required: true },
    date: { type: 'string', required: true },
    title: { type: 'string', required: true },
  },
} as const

/**
 * Build the `patent_legal_status` tool over an injectable checker.
 * @param deps - optional checker injection (defaults to the nuo LegalStatusChecker).
 * @returns a registry-ready tool definition.
 */
export function createPatentLegalStatusTool(deps: PatentLegalStatusDeps = {}): ToolDefinition {
  const checker = deps.checker ?? new LegalStatusChecker()
  return defineTool({
    name: 'patent_legal_status',
    description: DESCRIPTION,
    parameters: {
      patents: { type: 'array', required: true, items: { type: 'string' }, description: "Patent numbers (1-20), e.g. ['US11452699B2', 'US2668287A']" },
      maxConcurrency: { type: 'number', description: 'Max concurrent requests (default 4, 1-20)' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          results: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                patentNumber: { type: 'string', required: true },
                title: { type: 'string', required: true },
                status: { type: 'string', required: true },
                ifiStatus: { type: 'string', required: true },
                estimatedExpiration: { type: 'string', required: true },
                filingDate: { type: 'string', required: true },
                grantDate: { type: 'string', required: true },
                applicant: { type: 'string', required: true },
                inventor: { type: 'string', required: true },
                events: { type: 'array', required: true, items: EVENT_SCHEMA },
                url: { type: 'string', required: true },
                channel: { type: 'string', required: true },
                error: { type: 'string' },
              },
            },
          },
          retrievedAt: { type: 'string', required: true },
          channelsConsulted: { type: 'array', required: true, items: CHANNEL_CONSULT_SCHEMA },
          truncatedCount: { type: 'number', description: '超出 20 条上限被截断未查询的专利号数量' },
          warnings: WARNINGS_SCHEMA,
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderLegalStatus(value) }],
    },
    async execute(args, exec) {
      const normalized = args.patents.map(normalizePatentNumber).filter(value => value.length > 0)
      if (normalized.length === 0) {
        throw new PatentToolError('invalid_tool_input', 'patents 至少需要一个非空专利号', { tool: 'patent_legal_status' })
      }
      const dropped = normalized.length - Math.min(normalized.length, MAX_PATENTS)
      const patents = normalized.slice(0, MAX_PATENTS)
      const maxConcurrency = Math.min(Math.max(Math.floor(args.maxConcurrency ?? 4), 1), MAX_CONCURRENCY)
      const results = await checker.checkBatch(patents, {
        signal: exec.signal,
        maxConcurrency,
      }).catch((error: unknown) => {
        if (exec.signal.aborted) {
          throw new PatentToolError('tool_aborted', 'patent_legal_status aborted', { tool: 'patent_legal_status' })
        }
        throw error
      })
      // 取消后 checkBatch 可能返回缺项；缺项不能写成逐篇 UNKNOWN 的成功结果。
      if (exec.signal.aborted) {
        throw new PatentToolError('tool_aborted', 'patent_legal_status aborted', { tool: 'patent_legal_status' })
      }
      const items: PatentLegalStatusItem[] = patents.map((pn) => {
        const r = results[pn]
        if (!r) {
          return {
            patentNumber: pn, title: '', status: 'UNKNOWN', ifiStatus: '', estimatedExpiration: '',
            filingDate: '', grantDate: '', applicant: '', inventor: '', events: [], url: '',
            channel: GOOGLE_PATENTS_CHANNEL, error: '查询结果缺失',
          }
        }
        return {
          patentNumber: r.patent_number,
          title: r.title,
          status: r.status,
          ifiStatus: r.ifi_status,
          estimatedExpiration: r.estimated_expiration,
          filingDate: r.filing_date,
          grantDate: r.grant_date,
          applicant: r.applicant,
          inventor: r.inventor,
          events: r.events_summary,
          url: r.url,
          channel: GOOGLE_PATENTS_CHANNEL,
          ...(r.error !== undefined ? { error: r.error } : {}),
        }
      })
      // 第一通道的结局按重查前的条目判定：重查只覆盖没给出状态的号，不能把它的成功算到第一通道头上。
      const googleAnswered = items.some(item => item.error === undefined && item.status !== '' && item.status !== 'UNKNOWN')
      const { warnings, consult } = await retryThroughCnipr(deps, items, exec.signal)
      const channelsConsulted: ChannelConsult[] = [
        googleAnswered
          ? { name: GOOGLE_PATENTS_CHANNEL, outcome: 'served' }
          : { name: GOOGLE_PATENTS_CHANNEL, outcome: 'failed', reason: `全部 ${items.length} 个号未返回状态` },
        consult,
      ]
      return {
        results: items,
        retrievedAt: new Date().toISOString(),
        channelsConsulted,
        warnings,
        ...(dropped > 0 ? { truncatedCount: dropped } : {}),
      }
    },
  })
}
