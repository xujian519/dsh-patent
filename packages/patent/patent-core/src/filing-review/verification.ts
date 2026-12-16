/**
 * 提交前审核 receipt 的跨包校验 seam。
 *
 * `patent-core` 只声明请求、结果与错误码约定；实现由 `patent-workflow` 的制品存储
 * 提供，按内容寻址引用重读 receipt 并校验案件、投影版本与草案摘要。
 * @module @deepseek-ai/dsh-patent-core/filing-review/verification
 */

import type { FilingReviewReceipt } from './receipt.ts'

/** 按内容寻址引用读取并校验收据的请求。 */
export type FilingReviewVerificationRequest = {
  /** 案卷目录；receipt 位于 `<caseDir>/artifacts/`。 */
  readonly caseDir: string
  /** `filing_review@<64 位摘要>`。 */
  readonly receiptRef: string
  /** 调用方确认的案件身份。 */
  readonly caseId: string
  /** 当前草案的版本化投影摘要。 */
  readonly draftDigest: string
  /** 当前草案投影版本。 */
  readonly projectionVersion: number
}

/** 通过校验的 receipt 与其引用。 */
export type FilingReviewReport = {
  /** 调用方给出的内容寻址引用。 */
  readonly receiptRef: string
  /** 已重读并通过校验的 receipt。 */
  readonly receipt: FilingReviewReceipt
}

/**
 * 申请文件提交前审核 receipt 的只读校验器。
 *
 * 实现必须从可信案卷存储按引用重读 JSON，重算内容寻址引用，校验 receipt 结构、
 * 计数与处置结论一致性，并核对案件身份、投影版本与当前草案摘要；不得信任调用方
 * 传入的 `completed` 或摘要文本。
 */
export interface FilingReviewReceiptVerifier {
  /**
   * @param request - 案卷目录、receipt 引用、案件身份与当前草案摘要。
   * @returns 通过校验的 receipt 元数据。
   * @throws Error 实现以稳定错误码拒绝不可读、伪造或不匹配的 receipt。
   */
  verify(request: FilingReviewVerificationRequest): Promise<FilingReviewReport>
}
