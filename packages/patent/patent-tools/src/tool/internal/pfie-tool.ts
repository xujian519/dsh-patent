/** Shared boundary handling for optional PFIE review tools. */

import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import { parsePfeTriples } from '@deepseek-ai/dsh-patent-core'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { isAbortError } from '@deepseek-ai/dsh-value'
import { PatentToolError } from '../../error.ts'
import { loggedToolModel } from './model-call-log.ts'

/** Validated PFIE tool dependencies. */
export type PfieToolRequest = {
  readonly model: PatentModelPort
  readonly triples: Extract<ReturnType<typeof parsePfeTriples>, { ok: true }>['value']
}

/**
 * Build the shared canonical output schema for a PFIE collection tool.
 * @param property - collection property name.
 * @returns schema with schema_version and one required JSON array.
 */
export function pfieCollectionSchema(property: 'views'): {
  readonly type: 'object'
  readonly additionalProperties: false
  readonly properties: {
    readonly schema_version: { readonly type: 'integer'; readonly required: true }
    readonly views: { readonly type: 'array'; readonly required: true; readonly items: { readonly type: 'json' } }
  }
}
/**
 * Build the shared canonical output schema for a PFIE collection tool.
 * @param property - collection property name.
 * @returns schema with schema_version and one required JSON array.
 */
export function pfieCollectionSchema(property: 'candidates'): {
  readonly type: 'object'
  readonly additionalProperties: false
  readonly properties: {
    readonly schema_version: { readonly type: 'integer'; readonly required: true }
    readonly candidates: { readonly type: 'array'; readonly required: true; readonly items: { readonly type: 'json' } }
  }
}
/**
 * Build the shared canonical output schema for a PFIE collection tool.
 * @param property - collection property name.
 * @returns schema with schema_version and one required JSON array.
 */
export function pfieCollectionSchema(property: 'views' | 'candidates') {
  return {
    type: 'object' as const,
    additionalProperties: false,
    properties: {
      schema_version: { type: 'integer' as const, required: true },
      [property]: { type: 'array' as const, required: true, items: { type: 'json' as const } },
    },
  } as const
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
 * @returns the request outcome when it is not cancelled.
 * @throws {PatentToolError} when the model aborts without caller cancellation.
 */
export async function runPfieModelRequest<T>(
  exec: Pick<ToolRunContext, 'signal'>,
  tool: string,
  request: () => Promise<T>,
): Promise<T> {
  try {
    return await request()
  } catch (error) {
    if (exec.signal.aborted) throw error
    if (isAbortError(error)) {
      throw new PatentToolError('tool_aborted', `${tool} aborted`, { tool })
    }
    throw error
  }
}
