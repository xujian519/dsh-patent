/**
 * arXiv 连接器（Atom XML 查询 API，免费无 key）。
 *
 * 设计引入自 OpenScience connectors/literature/arxiv.ts：
 *   - 限速 1 req/3s（arXiv 官方要求，per-host 由 http 层强制）；
 *   - fielded 查询（ti:/au:/cat:...）透传，自由文本整体加引号后以 `all:` 包裹；
 *   - 防御式解析：非 Atom body、arXiv 的 200+Error 假条目都按错误处理，
 *     绝不当作命中（源错误 ≠ 无结果）。
 * `fetch` 用 `id_list` 形式精确取记录。
 */
import type { Connector, ConnectorHit } from '../../protocol/types.ts'
import type { LiteratureFetchOptions, LiteratureHttpClient } from '../http.ts'
import { connectorHttp, type ConnectorHttpOptions } from './connector-http.ts'
import { clampLimit, formatAuthors, nonEmpty, snippet } from '../shared/text.ts'
import { xmlAttr, xmlBlocks, xmlSelfClosing, xmlText } from '../shared/xml.ts'

const BASE = 'https://export.arxiv.org/api/query'
const RATE_LIMIT = { minIntervalMs: 3000 }

/** arXiv 认识的查询字段前缀；命中即视为已 fielded，透传不包裹。 */
const FIELDED = /^(ti|au|abs|co|jr|cat|rn|id|all):/i

/** 创建 arXiv 连接器的选项（fetch/限速/预算注入）。 */
type CreateArxivConnectorOptions = ConnectorHttpOptions

interface Entry {
  id: string
  title?: string | undefined
  summary?: string | undefined
  published?: string | undefined
  authors: string[]
  primaryCategory?: string | undefined
  pdf?: string | undefined
  raw: string
}

function bareId(idUrl: string): string {
  return idUrl.replace(/^https?:\/\/arxiv\.org\/abs\//i, '').trim()
}

/** 真正的 Atom feed 以 `<feed …>` 开头；HTML 错误页 / 空 body 不是。 */
function isAtomFeed(xml: string): boolean {
  return /<feed[\s>]/i.test(xml)
}

/** arXiv 对畸形查询/ id 返回 200 + 单个 id 指向 …/api/errors、标题为 "Error" 的条目。 */
function isErrorEntry(e: Entry): boolean {
  return e.id.startsWith('http://arxiv.org/api/errors') || e.title === 'Error'
}

/**
 * A feed worth caching: a real Atom document that is not an error entry.
 * arXiv answers a throttled or malformed query with 200 + an error entry inside
 * a well-formed `<feed>`, so the plain root check would cache the failure for
 * the whole TTL and every retry would read it back.
 * @param xml - the response body.
 * @returns whether the body is a usable feed.
 */
function isUsableFeed(xml: string): boolean {
  if (!isAtomFeed(xml)) return false
  return !/arxiv\.org\/api\/errors/i.test(xml) && !/<title>\s*Error\s*<\/title>/i.test(xml)
}

/**
 * 裸查询作为 `all:` 短语整体加引号，嵌入的冒号、引号与布尔词按字面处理；
 * 已 fielded 的查询原样透传。
 */
function searchExpr(query: string): string {
  const q = query.trim()
  if (FIELDED.test(q)) return q
  const freeText = q.replace(/\s+/gu, ' ').replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')
  return `all:"${freeText}"`
}

function parse(xml: string): Entry[] {
  return xmlBlocks(xml, 'entry').map((block) => {
    const id = xmlText(block, 'id') ?? ''
    const authors = xmlBlocks(block, 'author')
      .map(a => xmlText(a, 'name'))
      .filter((n): n is string => !!n)
    // arXiv 的 PDF 链接是自闭合的 `<link title="pdf" href="…" …/>`，没有
    // `</link>` 配对标签，配对的 block helper 看不见它——用 xmlSelfClosing。
    const pdf = xmlSelfClosing(block, 'link').find(l => (l.attrs.title || '').toLowerCase() === 'pdf')?.attrs.href
    return {
      id,
      title: xmlText(block, 'title'),
      summary: xmlText(block, 'summary'),
      published: xmlText(block, 'published'),
      authors,
      primaryCategory: xmlAttr(block, 'arxiv:primary_category', 'term'),
      pdf,
      raw: block,
    }
  })
}

/**
 * 拉取并校验一次 arXiv Atom 响应。非 Atom body 与 arXiv 错误条目一律抛错
 * （而非返回 `[]`），让工具层能区分"源错误"与"真零结果"。
 */
async function feed(client: LiteratureHttpClient, url: string, http: LiteratureFetchOptions): Promise<Entry[]> {
  // rateLimit/retry/fetchImpl 已在连接器构造时并入 http；signal 每次调用可变。
  const xml = await client.getText(url, { ...http, looksValid: isUsableFeed })
  if (!isAtomFeed(xml)) {
    throw new Error('arXiv returned a non-Atom response (likely rate-limited or unavailable); retry shortly.')
  }
  const entries = parse(xml)
  const bad = entries.find(isErrorEntry)
  if (bad) throw new Error(`arXiv rejected the query: ${bad.summary ?? bad.title ?? 'malformed request'}`)
  return entries
}

function toHit(e: Entry): ConnectorHit {
  const id = bareId(e.id)
  const who = formatAuthors(e.authors)
  const meta = [who, e.primaryCategory, e.published?.slice(0, 10)].filter(Boolean).join('. ')
  return {
    id,
    title: snippet(e.title, 300) ?? id,
    summary: snippet(e.summary) ?? nonEmpty(meta),
    url: e.id || `https://arxiv.org/abs/${id}`,
    extra: e.pdf === undefined ? {} : { pdf: e.pdf },
  }
}

/**
 * 创建 arXiv Atom 查询连接器。
 * @param options - 连接器选项（fetch/限速/重试注入）。
 * @returns arXiv 连接器。
 */
export function createArxivConnector(options: CreateArxivConnectorOptions = {}): Connector {
  const { client, http } = connectorHttp(options, RATE_LIMIT)
  return {
    id: 'arxiv',
    name: 'arXiv',
    domain: 'literature',
    description: 'Open-access preprints in physics, math, CS, quantitative biology, and more.',
    homepage: 'https://arxiv.org',
    async search(query, opts) {
      const max = clampLimit(opts?.limit)
      const url = `${BASE}?search_query=${encodeURIComponent(searchExpr(query))}&start=0&max_results=${max}&sortBy=relevance`
      const entries = await feed(client, url, { ...http, signal: opts?.signal })
      return entries.map(toHit)
    },
    async fetch(id, opts) {
      const clean = bareId(id)
      const entries = await feed(client, `${BASE}?id_list=${encodeURIComponent(clean)}&max_results=1`, {
        ...http,
        signal: opts?.signal,
      })
      return entries[0] ?? null
    },
  }
}
