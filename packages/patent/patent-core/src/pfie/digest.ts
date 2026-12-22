/**
 * PFIE 旁路结果的版本摘要与过期判断。
 * @module @deepseek-ai/dsh-patent-core/pfie/digest
 */

import { contentDigest } from '../figure/digest.ts'
import type { PFETriple, PfeDigests } from './types.ts'

/**
 * 计算 PFIE 事实和原始交底书的版本摘要。
 * @param triples - 当前 PFIE 条目。
 * @param sourceText - 当前交底书或技术方案原文。
 * @returns 两个独立的内容摘要。
 */
export function pfeDigests(triples: readonly PFETriple[], sourceText: string): PfeDigests {
  return {
    pfeDigest: contentDigest(triples),
    sourceDigest: contentDigest(sourceText),
  }
}

/**
 * 判断一个绑定 PFIE 版本的结果是否仍适用于当前输入。
 * @param result - 携带两个摘要的旁路结果。
 * @param triples - 当前 PFIE 条目。
 * @param sourceText - 当前原文。
 * @returns PFIE 与原文均未改变时为 true。
 */
export function isPfeVersionCurrent(
  result: { readonly pfeDigest: string; readonly sourceDigest: string },
  triples: readonly PFETriple[],
  sourceText: string,
): boolean {
  const current = pfeDigests(triples, sourceText)
  return result.pfeDigest === current.pfeDigest && result.sourceDigest === current.sourceDigest
}
