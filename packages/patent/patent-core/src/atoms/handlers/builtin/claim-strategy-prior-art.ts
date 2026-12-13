/**
 * 最接近现有技术编号的解析与复核。
 *
 * `claim-strategy` 只接受新颖性结论或已过滤文献中出现过的编号；模型用自然语言
 * 表示「没有单篇覆盖」时按未点名处理，既不编造编号，也不让一个短语使整条链降级。
 * @module @deepseek-ai/dsh-patent-core/atoms/handlers/builtin/claim-strategy-prior-art
 */

import { escapeRegExp } from '@deepseek-ai/dsh-value'
import { readJsonString } from '../../../llm-json.ts'
import { isRecord } from './state-keys.ts'

/** D 类文献编号（如 `D1`）；其余文献号按普通子串比对。 */
const D_REFERENCE = /^D\d+$/i

/**
 * 否定词直接落在覆盖/文献类名词上的短语。只认这种构词，避免把「无线通信文献管理方法」
 * 这类以「无」开头的真实标题当成无引用。
 */
const NO_REFERENCE_SHAPE = /^(?:无|未|没有)[^，。；,;]{0,20}(?:覆盖|命中)(?:$|[，。；,;、\s])|^(?:无|未|没有)[^，。；,;]{0,20}(?:文献|对比文件|现有技术)(?:$|[，。；,;、\s])/u

/** 表示「没有单篇文献覆盖」的常见措辞；它们的语义是 null，不是文献编号。 */
const NO_REFERENCE_PHRASES: ReadonlySet<string> = new Set([
  '无',
  '无单篇覆盖',
  '未发现',
  '未发现单篇覆盖',
  '未检索到',
  '没有',
  'none',
  'null',
  'n/a',
  'not found',
])

/**
 * 判断编号是否在文本中被点名；D 类编号要求词边界，避免 `D1` 命中 `D10`。
 * @param text - 检索文本。
 * @param reference - 待查编号。
 * @returns 是否出现。
 */
function mentionsReference(text: string, reference: string): boolean {
  const needle = reference.trim()
  if (D_REFERENCE.test(needle)) {
    return new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(needle)}(?![0-9])`, 'i').test(text)
  }
  return text.toLowerCase().includes(needle.toLowerCase())
}

/**
 * 找到编号对应的文献描述，供独立权利要求前序部分引用。
 * @param reference - 文献编号。
 * @param priorArt - 已过滤文献数组。
 * @returns 命中条目的标题；未命中时返回编号本身。
 */
function resolvePriorArtText(reference: string, priorArt: unknown[]): string {
  for (const entry of priorArt) {
    if (!isRecord(entry)) continue
    const title = readJsonString(entry['title'])
    if (title !== undefined && mentionsReference(title, reference)) return title
  }
  return reference
}

/**
 * 解析并复核最接近现有技术编号。
 * @param raw - 策略对象。
 * @param novelty - 新颖性结论。
 * @param priorArt - 已过滤文献。
 * @returns 编号与描述，或失败原因。
 */
export function resolvePriorArtReference(
  raw: Record<string, unknown>,
  novelty: string,
  priorArt: unknown[],
): { ok: true; ref: string | null; text: string; normalizedFrom?: string } | { ok: false; reason: string } {
  const priorArtValue = raw['prior_art_ref']
  if (priorArtValue !== null && priorArtValue !== undefined && typeof priorArtValue !== 'string') {
    return { ok: false, reason: 'prior_art_ref 既不是字符串也不是 null' }
  }
  const priorArtRef = typeof priorArtValue === 'string' ? priorArtValue.trim() : ''
  if (priorArtRef.length === 0) return { ok: true, ref: null, text: '' }
  if (NO_REFERENCE_PHRASES.has(priorArtRef.toLowerCase()) || NO_REFERENCE_SHAPE.test(priorArtRef)) {
    // 语义就是「没有单篇覆盖」；按未点名处理，既不编造编号，也不让一个短语毁掉整条链。
    return { ok: true, ref: null, text: '', normalizedFrom: priorArtRef }
  }
  const priorArtText = JSON.stringify(priorArt)
  if (!mentionsReference(novelty, priorArtRef) && !mentionsReference(priorArtText, priorArtRef)) {
    return {
      ok: false,
      reason: `prior_art_ref ${priorArtRef} 不在 novelty_conclusion 或已过滤文献中：不得编造文献编号`,
    }
  }
  return { ok: true, ref: priorArtRef, text: resolvePriorArtText(priorArtRef, priorArt) }
}
