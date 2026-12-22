/** Shared boundary handling for optional PFIE review tools. */

import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import { asJsonArray, asJsonRecord, parsePfeTriples, readJsonString } from '@deepseek-ai/dsh-patent-core'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { isAbortError } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../../error.ts'
import { loggedToolModel } from './model-call-log.ts'

/** Validated PFIE tool dependencies. */
export type PfieToolRequest = {
  readonly model: PatentModelPort
  readonly triples: Extract<ReturnType<typeof parsePfeTriples>, { ok: true }>['value']
}

type PfieCollectionSchema<Property extends 'views' | 'candidates'> = {
  readonly type: 'object'
  readonly additionalProperties: false
  readonly properties: { readonly schema_version: { readonly type: 'integer'; readonly required: true } }
    & Record<Property, { readonly type: 'array'; readonly required: true; readonly items: { readonly type: 'json' } }>
}

/**
 * Build the shared canonical output schema for a PFIE collection tool.
 * @param property - collection property name.
 * @returns schema with schema_version and one required JSON array.
 */
export function pfieCollectionSchema<Property extends 'views' | 'candidates'>(
  property: Property,
): PfieCollectionSchema<Property> {
  return {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      schema_version: { type: 'integer' as const, required: true },
      [property]: { type: 'array' as const, required: true, items: { type: 'json' as const } },
    },
  } as PfieCollectionSchema<Property>
}

/**
 * Read string items from a rendered JSON array, dropping non-string entries.
 * @param value - rendered JSON array value.
 * @returns valid string entries in source order.
 */
export function readPfieStringArray(value: unknown): string[] {
  return asJsonArray(value)
    .map(item => readJsonString(item))
    .filter((item): item is string => item !== undefined)
}

/**
 * Read the verbatim quote from each rendered support entry.
 * @param value - rendered support array.
 * @returns available quote texts in source order.
 */
export function readPfieQuoteTexts(value: unknown): string[] {
  return asJsonArray(value).flatMap((entry) => {
    const quote = asJsonRecord(entry)
    const text = quote === undefined ? undefined : readJsonString(quote['quote'])
    return text === undefined ? [] : [text]
  })
}

/**
 * Validate source text and PFIE input, then bind the logging model.
 * @param tool - tool name for stable error context.
 * @param text - source disclosure text.
 * @param rawTriples - external PFIE input.
 * @param exec - tool execution context.
 * @param depsModel - injected model port.
 * @returns validated triples and the logging-bound model.
 */
export function preparePfieToolRequest(
  tool: string,
  text: string,
  rawTriples: unknown,
  exec: ToolRunContext,
  depsModel: PatentModelPort | undefined,
): PfieToolRequest {
  if (text.trim().length === 0) {
    throw new PatentToolError('invalid_tool_input', 'text 为空（须为交底书或技术方案原文）', { tool })
  }
  const parsed = parsePfeTriples(rawTriples)
  if (!parsed.ok) throw new PatentToolError('invalid_tool_input', parsed.reason, { tool })
  const model = loggedToolModel(exec, depsModel, { callSite: tool })
  if (model === undefined) {
    throw new PatentToolError('setup_required', '未配置 LLM，无法执行 PFIE 旁路分析', { tool })
  }
  return { model, triples: parsed.value }
}

/**
 * Preserve caller cancellation for ToolRuntime and classify an upstream AbortError as a tool abort.
 * @param exec - tool execution context.
 * @param tool - stable tool name for error context.
 * @param request - model request to execute.
 * @returns the successful model outcome.
 * @throws {PatentToolError} when the model aborts without caller cancellation or returns a failure outcome.
 */
export async function runPfieModelRequest<
  T extends { readonly ok: true } | { readonly ok: false; readonly message: string },
>(
  exec: Pick<ToolRunContext, 'signal'>,
  tool: string,
  request: () => Promise<T>,
): Promise<Extract<T, { readonly ok: true }>> {
  let outcome: T
  try {
    outcome = await request()
  } catch (error) {
    if (exec.signal.aborted) throw error
    if (isAbortError(error)) {
      throw new PatentToolError('tool_aborted', `${tool} aborted`, { tool })
    }
    throw error
  }
  if (!outcome.ok) {
    throw new PatentToolError('tool_execution_failed', outcome.message, { tool })
  }
  return outcome as Extract<T, { readonly ok: true }>
}
