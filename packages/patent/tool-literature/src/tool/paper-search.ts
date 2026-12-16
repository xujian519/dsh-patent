/**
 * `paper_search` tool: search academic papers through the literature Connector registry.
 *
 * Pairs with `paper_list_sources` (discover `db` ids first). Source errors (rate limiting,
 * unavailability) surface as a structured failure with actionable guidance, distinct from a
 * genuine zero-hit result.
 * @module @deepseek-ai/dsh-tool-literature/tool/paper-search
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { toJsonValue } from '@deepseek-ai/dsh-util-values'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ConnectorHit } from '../protocol/types.ts'
import type { ConnectorRegistry } from '../runtime/connector-registry.ts'
import { LiteratureToolError } from '../error.ts'
import { clampLimit } from '../runtime/shared/text.ts'
import { describeSourceError, unknownDatabaseError } from './source-error.ts'

/** Input for the paper_search tool. */
export type PaperSearchInput = {
  /** Database id (from paper_list_sources, e.g. "arxiv", "openalex"). */
  db: string
  /** Search query in the database's native syntax. */
  query: string
  /** Max hits (1-50, default 10). */
  limit?: number
}

/** Output of the paper_search tool. */
export type PaperSearchOutput = {
  db: string
  query: string
  hits: ConnectorHit[]
}

const DESCRIPTION = [
  '- Searches scholarly literature databases (arXiv, OpenAlex, Semantic Scholar, Crossref) — free, no API key required',
  '- Pass a `db` id (from `paper_list_sources`) and a `query`',
  '- Returns normalized hits: id, title, summary, and URL',
  '- Use for academic papers, preprints, DOI metadata, and research literature',
  '',
  'Usage notes:',
  '  - Call `paper_list_sources` first to discover available `db` ids',
  '  - Fielded queries are supported by arXiv (e.g. `ti:transformer AND cat:cs.LG`); other sources take free-text queries',
  '  - This tool is read-only and does not modify files',
].join('\n')

/** Render the canonical search value into model-facing prose. */
function renderSearch(value: PaperSearchOutput): string {
  const { db, query, hits } = value
  if (hits.length === 0) {
    return `No results for "${query}" in ${db}.`
  }
  const rows = hits.map((h) => {
    const lines = [`## ${h.title}`, `**id**: ${h.id}${h.score !== undefined ? ` · score: ${h.score}` : ''}`]
    if (h.url) lines.push(`**url**: ${h.url}`)
    // Sources disagree on the extra key: arXiv adds `pdf`, the others `pdf_url`.
    const pdf =
      typeof h.extra?.pdf === 'string'
        ? h.extra.pdf
        : typeof h.extra?.pdf_url === 'string'
          ? h.extra.pdf_url
          : undefined
    if (pdf) lines.push(`**pdf**: ${pdf}`)
    if (h.summary) lines.push(h.summary)
    return lines.join('\n')
  })
  return [`**${db}** — ${hits.length} result(s):`, '', rows.join('\n\n---\n\n')].join('\n')
}

/** Narrow an open tool result to the search payload the renderer reads. */
function isSearchOutput(value: unknown): value is PaperSearchOutput {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  if (!('db' in value) || typeof value.db !== 'string') return false
  if (!('query' in value) || typeof value.query !== 'string') return false
  if (!('hits' in value) || !Array.isArray(value.hits)) return false
  return value.hits.every((hit: unknown) =>
    typeof hit === 'object' && hit !== null && !Array.isArray(hit)
    && 'id' in hit && typeof hit.id === 'string'
    && 'title' in hit && typeof hit.title === 'string')
}

/**
 * Build the `paper_search` tool over a given connector registry.
 * @param registry - the literature connector registry to search.
 * @returns a registry-ready tool definition.
 */
export function createPaperSearchTool(registry: ConnectorRegistry): ToolDefinition {
  return defineTool({
    name: 'paper_search',
    description: DESCRIPTION,
    parameters: {
      db: {
        type: 'string',
        required: true,
        description: "Database id to search (from paper_list_sources, e.g. 'arxiv', 'openalex', 'semantic-scholar', 'crossref')",
      },
      query: {
        type: 'string',
        required: true,
        description: 'Search query. A leading arXiv field prefix (`ti:`, `au:`, `abs:`, `cat:`, …) is sent as native fielded syntax; any other query is sent as one quoted `all:` phrase, so punctuation is literal. Other sources take free text.',
      },
      limit: {
        type: 'number',
        description: 'Max results (1-50, default 10)',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          db: { type: 'string', required: true },
          query: { type: 'string', required: true },
          hits: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                summary: { type: 'string' },
                url: { type: 'string' },
                score: { type: 'number' },
                extra: { type: 'json' },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        if (!isSearchOutput(value)) throw new Error('paper_search returned an unexpected result')
        return [{ type: 'text', text: renderSearch(value) }]
      },
    },
    execute: async (args, exec) => {
      const connector = registry.get(args.db)
      if (!connector) throw unknownDatabaseError(registry, args.db, 'paper_search')

      const query = args.query.trim()
      if (query === '') {
        throw new LiteratureToolError('invalid_tool_input', 'query must be non-empty.', { tool: 'paper_search' })
      }

      const limit = clampLimit(args.limit)
      let hits: ConnectorHit[]
      try {
        hits = await connector.search(query, { limit, signal: exec.signal })
      } catch (err) {
        // Source errors differ from zero hits: surface a structured failure with actionable
        // guidance instead of an empty result the model misreads as "no such paper". Caller
        // cancellation propagates unchanged.
        if (exec.signal.aborted) throw err
        throw new LiteratureToolError('tool_execution_failed', describeSourceError(connector, err), {
          tool: 'paper_search',
          db: connector.id,
        })
      }

      const hitsJson = hits.map(hit => ({
        id: hit.id,
        title: hit.title,
        ...(hit.summary === undefined ? {} : { summary: hit.summary }),
        ...(hit.url === undefined ? {} : { url: hit.url }),
        ...(hit.score === undefined ? {} : { score: hit.score }),
        ...(hit.extra === undefined ? {} : { extra: toJsonValue(hit.extra) }),
      }))
      return { db: args.db, query, hits: hitsJson }
    },
  })
}
