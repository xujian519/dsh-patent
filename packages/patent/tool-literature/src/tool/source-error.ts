/**
 * Shared model-facing failures for the literature tools: a connector failure maps
 * to actionable guidance, and an unknown database id names the registered ids.
 * Both tools report these the same way, so the prose and the error codes agree.
 * @module @deepseek-ai/dsh-tool-literature/tool/source-error
 */

import type { Connector } from '../protocol/types.ts'
import type { ConnectorRegistry } from '../runtime/connector-registry.ts'
import { LiteratureToolError } from '../error.ts'

/** The connector fields the guidance needs. */
type SourceIdentity = Pick<Connector, 'id' | 'name'>

/** Messages carrying these status codes (or the words "rate limit") mean throttling. */
const RATE_LIMIT_PATTERN = /\b(429|503|408)\b/
const RATE_LIMIT_WORD = /rate.?limit/i

/**
 * Describe a connector failure as guidance the model can act on.
 * @param source - the connector that failed (routing id and display name).
 * @param error - the thrown value; non-Error values are stringified.
 * @returns guidance text distinguishing throttling from other failures.
 */
export function describeSourceError(source: SourceIdentity, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const rateLimited = RATE_LIMIT_PATTERN.test(message) || RATE_LIMIT_WORD.test(message)
  if (!rateLimited) return `${source.name} returned an error: ${message}`
  const hint = source.id === 'arxiv' ? ' (arXiv allows ~1 request every 3s)' : ''
  return `${source.name} is rate limiting requests. Wait a few seconds, then retry${hint}.`
}

/**
 * Build the invalid-input failure for an unknown database id. Both literature tools
 * report it the same way: name the registered ids and point at `paper_list_sources`.
 * @param registry - the literature connector registry.
 * @param db - the requested database id.
 * @param tool - the tool reporting the failure.
 * @returns the error to throw.
 */
export function unknownDatabaseError(registry: ConnectorRegistry, db: string, tool: string): LiteratureToolError {
  const available = registry.catalog().map(entry => entry.id).join(', ')
  return new LiteratureToolError(
    'invalid_tool_input',
    `No database "${db}". Available: ${available || '(none registered)'}. Use paper_list_sources.`,
    { tool },
  )
}
