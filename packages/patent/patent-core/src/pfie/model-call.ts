/**
 * PFIE 旁路模型的共享调用与取消处理。
 * @module @deepseek-ai/dsh-patent-core/pfie/model-call
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { tryParseJson } from '../llm-json.ts'
import { collectPortText, type ModelJsonCallOptions, type ModelJsonCallResult } from '../model-port.ts'
import type { PatentModelPort } from '../types.ts'

/** PFIE 旁路模型返回的 JSON 对象。 */
export type PfeModelObjectResult = ModelJsonCallResult

/**
 * 调用 PFIE 旁路模型并解析顶层 JSON 对象。
 * @param port - 专利域模型端口。
 * @param prompt - 完整提示词。
 * @param signal - 可选取消信号。
 * @param options - 温度和结构化输出 schema。
 * @returns 解析后的 JSON 对象，或模型与解析失败说明。
 * @throws 调用方取消时原样抛出取消原因或 AbortError。
 */
export async function collectPfeModelObject(
  port: PatentModelPort,
  prompt: string,
  signal: AbortSignal | undefined,
  options: ModelJsonCallOptions,
): Promise<PfeModelObjectResult> {
  let raw: string
  try {
    raw = await collectPortText(port, prompt, signal, options)
  } catch (error) {
    if (signal?.aborted === true) throw signal.reason
    if (isAbortError(error)) throw error
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `模型调用失败：${message}` }
  }
  if (signal?.aborted === true) throw signal.reason
  const value = tryParseJson(raw)
  if (value === undefined) return { ok: false, message: '模型输出不是可解析的 JSON 对象' }
  return { ok: true, value }
}
