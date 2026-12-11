/**
 * TRIZ 两个阶段共用的模型调用：收集文本、解析 JSON 对象，并把失败折成原因。
 *
 * 端口故障与不可解析输出都返回失败结果而不抛错，让阶段调用方决定是整体失败还是降级。
 * 调用方取消是例外：以 {@link StageCancelledError} 原样抛出，不折成失败结果。
 * @module @deepseek-ai/dsh-patent-core/triz/model-call
 */

import { isAbortError } from '@deepseek-ai/dsh-value'
import { StageCancelledError, isStageCancelledError } from '../atoms/handler.ts'
import { tryParseJson } from '../llm-json.ts'
import { collectPortText } from '../model-port.ts'
import type { PatentModelPort } from '../types.ts'

/** 模型调用结果：成功携带解析后的 JSON 对象，失败携带原因。 */
export type TrizModelCallOutcome =
  | { readonly ok: true; readonly value: Record<string, unknown> }
  | { readonly ok: false; readonly message: string }

/**
 * 调用模型并解析 JSON 对象。
 * @param port - 专利域模型端口。
 * @param prompt - 提示文本。
 * @param signal - 调用方取消信号。
 * @param options - 温度、提示级 schema 与取消诊断用的阶段 id。
 * @returns 解析结果或失败原因。
 * @throws {StageCancelledError} 调用方取消时。
 */
export async function callTrizModel(
  port: PatentModelPort,
  prompt: string,
  signal: AbortSignal | undefined,
  options: { temperature: number; schema: unknown; stageId: string },
): Promise<TrizModelCallOutcome> {
  let raw: string
  try {
    raw = await collectPortText(port, prompt, signal, {
      temperature: options.temperature,
      schema: options.schema,
    })
  } catch (error) {
    if (isStageCancelledError(error)) throw error
    if (signal?.aborted === true || isAbortError(error)) throw new StageCancelledError(options.stageId)
    const message = error instanceof Error ? error.message : String(error)
    return { ok: false, message: `模型调用失败: ${message}` }
  }
  const parsed = tryParseJson(raw)
  if (parsed === undefined) return { ok: false, message: '模型输出不是可解析的 JSON 对象' }
  return { ok: true, value: parsed }
}
