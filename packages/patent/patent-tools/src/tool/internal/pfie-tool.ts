/** Shared boundary handling for optional PFIE review tools. */

import type { PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import { parsePfeTriples } from '@deepseek-ai/dsh-patent-core'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { PatentToolError } from '../../error.ts'
import { loggedToolModel } from './model-call-log.ts'

/** Validated PFIE tool dependencies. */
export type PfieToolRequest = {
  readonly model: PatentModelPort
  readonly triples: Extract<ReturnType<typeof parsePfeTriples>, { ok: true }>['value']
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
