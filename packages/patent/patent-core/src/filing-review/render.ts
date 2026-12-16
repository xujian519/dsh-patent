/**
 * 申请文件提交前审核 receipt 的模型可读渲染（成文与工作流工具共用）。
 * @module @deepseek-ai/dsh-patent-core/filing-review/render
 */

import { FILING_REVIEW_GATE_META } from './gates.ts'
import type { FilingReviewReport } from './verification.ts'

/**
 * 把审核 receipt 渲染为多行模型可读文本。
 * @param report - 已通过校验的 receipt 报告。
 * @returns 首行摘要、降级与修订账本行、逐门 verdict 行。
 */
export function renderFilingReviewReport(report: FilingReviewReport): string[] {
  const receipt = report.receipt
  const lines = [
    `申请文件审核：${report.receiptRef} · draft ${receipt.draftDigest.slice(0, 23)}… · 处置 ${receipt.readiness} · 未过 ${String(receipt.failed)} 项 · 未评估 ${String(receipt.unassessed)} 项`,
    ...(receipt.degradedSteps.length > 0 ? [`  降级阶段：${receipt.degradedSteps.join('、')}`] : []),
    `  修订账本：${receipt.revisionLedger.status}（${String(receipt.revisionLedger.roundCount)} 轮，仍存在 ${String(receipt.revisionLedger.persisting)}）`,
    ...receipt.verdicts.map(verdict => (
      `  - ${FILING_REVIEW_GATE_META[verdict.gate].label}（${verdict.gate}）: ${verdict.status}（${verdict.evidence}）`
    )),
  ]
  return lines
}
