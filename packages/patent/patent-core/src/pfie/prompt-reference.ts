/**
 * 提示词 PFIE 参考块的确认过滤。
 *
 * 只有经宿主审批签发且与当前 PFIE 和原文匹配的发明认知进入模型提示词；未确认
 * 节点保留问题、特征与效果但剔除 `insight`。`pfe_triples` 非法时回退到特性数组
 * 或融合摘要，不原样输出可能带有未确认发明认知的原始条目。
 * @module @deepseek-ai/dsh-patent-core/pfie/prompt-reference
 */

import { asRecord } from '@deepseek-ai/dsh-value'
import type { ApprovalReceipt } from '../figure/approval.ts'
import { ApprovalReceiptError, assertApprovalReceipt } from '../figure/approval.ts'
import { resolveConfirmedInsights } from './insight-confirmation.ts'
import { parsePfeTriples } from './model.ts'
import type { PFETriple } from './types.ts'

/** 状态里的已批准发明认知确认凭证。 */
type InsightConfirmationReceipt = Extract<ApprovalReceipt, { scope: 'insight-confirmation' }>

/**
 * 判断状态里的值是否为完整合法且已批准的发明认知确认凭证。
 * @param value - 状态数组中的一项。
 * @returns 完整形状校验通过且范围与结论匹配时为 true。
 */
function isInsightConfirmationReceipt(value: unknown): value is InsightConfirmationReceipt {
  const record = asRecord(value)
  if (record === null || record['scope'] !== 'insight-confirmation' || record['decision'] !== 'approved') {
    return false
  }
  try {
    assertApprovalReceipt(value as ApprovalReceipt)
    return true
  } catch (error) {
    if (error instanceof ApprovalReceiptError) return false
    throw error
  }
}

/**
 * 剔除未确认节点的发明认知，保留问题、特征与效果。
 * @param triple - 当前 PFIE 条目。
 * @param confirmed - 当前已确认的节点 id 集合。
 * @returns 未被确认时去掉 insight 字段的副本，否则原条目。
 */
function stripUnconfirmedInsight(triple: PFETriple, confirmed: ReadonlySet<string>): PFETriple {
  if (confirmed.has(triple.id) || triple.insight === undefined) return triple
  const copy = { ...triple }
  delete copy.insight
  return copy
}

/**
 * 构造提示词中的 PFIE 参考块：只有已确认节点保留发明认知。
 * @param rawTriples - 状态中的 `pfe_triples`。
 * @param source - 交底书原文（与确认凭证的 `sourceDigest` 对应）。
 * @param rawConfirmations - 状态中的 `insight_confirmations`。
 * @param mergeResult - 无 PFIE 与特征时的融合摘要回退。
 * @param pfeFeatures - 状态中的 `features` 回退。
 * @returns 供提示词使用的 PFIE 文本。
 */
export function buildPfeReference(
  rawTriples: unknown[],
  source: string,
  rawConfirmations: unknown[],
  mergeResult: string,
  pfeFeatures: unknown[],
): string {
  if (rawTriples.length > 0) {
    const parsed = parsePfeTriples(rawTriples)
    if (parsed.ok) {
      const receipts = rawConfirmations.filter(isInsightConfirmationReceipt)
      const confirmed = new Set(
        resolveConfirmedInsights(receipts, parsed.value, source).confirmed.map(view => view.unitId),
      )
      return JSON.stringify(parsed.value.map(triple => stripUnconfirmedInsight(triple, confirmed)), null, 2)
    }
  }
  return pfeFeatures.length > 0
    ? JSON.stringify(pfeFeatures, null, 2)
    : mergeResult
}
