/**
 * PFIE 旁路模型的共享调用与取消处理。
 * @module @deepseek-ai/dsh-patent-core/pfie/model-call
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { collectPortText } from '../model-port.ts'
import type { PatentModelPort } from '../types.ts'

/** PFIE 旁路模型调用结果。 */
export type PfeModelCallResult =
  | { readonly ok: true; readonly raw: string }
  | { readonly ok: false; readonly message: string }

/**
 * 调用 PFIE 旁路模型，并保留调用方取消原因供工具运行时分类。
 * @param port - 专利域模型端口。
 * @param prompt - 完整提示词。
 * @param signal - 可选取消信号。
 * @param options - 温度和结构化输出 schema。
 * @returns 模型原文，或模型失败说明。
 * @throws 调用方取消时原样抛出取消原因或 AbortError。
 */
export async function collectPfeModelText(
  port: PatentModelPort,
  prompt: string,
  signal: AbortSignal | undefined,
  options: { readonly temperature: number; readonly schema: unknown },
): Promise<PfeModelCallResult> {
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
  return { ok: true, raw }
}
