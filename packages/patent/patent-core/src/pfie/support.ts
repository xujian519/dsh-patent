/**
 * PFIE 旁路结果的原文引用校验。
 * @module @deepseek-ai/dsh-patent-core/pfie/support
 */

import { locateQuote } from '../anchor/index.ts'
import type { PfeSourceQuote } from './types.ts'

/** 被拒绝的原文引用。 */
export type RejectedPfeSupport = {
  readonly quote: string
  readonly reason: string
}

/** 一组引用的校验结果；接受项与拒绝项同时保留。 */
export type PfeSupportCheck = {
  readonly accepted: readonly PfeSourceQuote[]
  readonly rejected: readonly RejectedPfeSupport[]
}

/**
 * 逐条验证模型给出的支持摘录。
 * @param quotes - 模型给出的摘录。
 * @param sourceText - 交底书或技术方案原文。
 * @returns 可定位的引用及其原文区间，以及未能定位的引用。
 */
export function verifyPfeSupport(
  quotes: readonly string[],
  sourceText: string,
): PfeSupportCheck {
  const accepted: PfeSourceQuote[] = []
  const rejected: RejectedPfeSupport[] = []
  for (const raw of quotes) {
    const quote = raw.trim()
    const located = locateQuote(quote, sourceText)
    if (!located.matched || located.range === undefined) {
      rejected.push({ quote, reason: located.reason })
      continue
    }
    accepted.push({
      quote,
      start: located.range.start,
      end: located.range.end,
      match: located.reason === 'normalized' ? 'normalized' : 'exact',
    })
  }
  return { accepted, rejected }
}
