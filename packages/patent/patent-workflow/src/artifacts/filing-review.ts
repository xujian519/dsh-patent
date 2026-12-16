/**
 * 申请文件提交前审核 receipt 的可信存储读取与校验。
 *
 * 只按 `filing_review@<64 位摘要>` 从 `<caseDir>/artifacts/` 重读并逐字节核对
 * 内容摘要；随后校验 receipt 结构、自洽性以及案件、投影版本与当前草案摘要，
 * 不信任调用方传入的 `completed` 或报告文本。
 * @module @deepseek-ai/dsh-patent-workflow/artifacts/filing-review
 */

import {
  FilingReviewReceiptError,
  FigureCapabilityError,
  assertFilingReviewReceiptExpectation,
  filingReviewReceiptRef,
  parseFilingReviewReceiptJson,
} from '@deepseek-ai/dsh-patent-core'
import type {
  FilingReviewReceipt,
  FilingReviewReceiptVerifier,
  FilingReviewReport,
  FilingReviewVerificationRequest,
} from '@deepseek-ai/dsh-patent-core'
import { ArtifactError, getArtifact, parseArtifactRef } from './store.ts'

/** 把 receipt 解析/核对错误映射为稳定的能力错误码。 */
function receiptFailure(error: unknown): FigureCapabilityError {
  /* v8 ignore else -- receipt helpers only throw FilingReviewReceiptError */
  if (error instanceof FilingReviewReceiptError) {
    const code = error.code === 'receipt-ref-mismatch'
      ? 'receipt-ref-mismatch'
      : error.code === 'case-mismatch'
        ? 'case-mismatch'
        : error.code === 'draft-digest-mismatch' || error.code === 'projection-version-mismatch'
          ? 'digest-mismatch'
          : 'invalid-input'
    return new FigureCapabilityError(code, `申请文件审核 receipt 不可用：${error.message}`)
  }
  /* v8 ignore next -- receipt helpers only throw FilingReviewReceiptError */
  return new FigureCapabilityError('invalid-input', String(error))
}

/** 把制品读取错误映射为稳定的能力错误码。 */
function artifactFailure(ref: string, error: unknown): FigureCapabilityError {
  if (error instanceof ArtifactError) {
    const code = error.code === 'digest-mismatch'
      ? 'content-mismatch'
      : error.code === 'missing-artifact'
        ? 'artifact-unreadable'
        : 'receipt-ref-mismatch'
    return new FigureCapabilityError(code, `申请文件审核 receipt ${ref} 不可读：${error.message}`)
  }
  /* v8 ignore next -- artifact store only throws ArtifactError values */
  return new FigureCapabilityError('artifact-unreadable', `申请文件审核 receipt ${ref} 不可读：${String(error)}`)
}

/**
 * 按内容寻址引用读取并校验一份提交前审核 receipt。
 * @param request - 案卷目录、receipt 引用、案件身份与当前草案摘要。
 * @returns 通过校验的 receipt 报告。
 * @throws FigureCapabilityError 引用、内容摘要、结构、案件或草案摘要不匹配。
 */
export async function verifyFilingReviewReceipt(
  request: FilingReviewVerificationRequest,
): Promise<FilingReviewReport> {
  let parsed: { name: string; digest: string }
  try {
    parsed = parseArtifactRef(request.receiptRef)
  } catch (error) {
    throw artifactFailure(request.receiptRef, error)
  }
  if (parsed.name !== 'filing_review') {
    throw new FigureCapabilityError(
      'receipt-ref-mismatch',
      `申请文件审核 receipt 引用必须以 filing_review 开头：${request.receiptRef}`,
    )
  }
  let text: string
  try {
    text = (await getArtifact(request.caseDir, request.receiptRef)).text
  } catch (error) {
    throw artifactFailure(request.receiptRef, error)
  }
  let receipt: FilingReviewReceipt
  try {
    receipt = parseFilingReviewReceiptJson(text)
    const expectedRef = filingReviewReceiptRef(receipt)
    if (expectedRef !== request.receiptRef) {
      throw new FilingReviewReceiptError(
        'receipt-ref-mismatch',
        `申请文件审核 receipt 存储引用 ${request.receiptRef} 与内容摘要 ${expectedRef} 不一致`,
      )
    }
    assertFilingReviewReceiptExpectation(receipt, {
      caseId: request.caseId,
      draftDigest: request.draftDigest,
      projectionVersion: request.projectionVersion,
    })
  } catch (error) {
    throw receiptFailure(error)
  }
  return { receiptRef: request.receiptRef, receipt }
}

/**
 * 创建提交前审核 receipt 校验器。
 * @returns 可经 `patentFigureCapabilities.filingReview` 发布的校验器。
 */
export function createFilingReviewReceiptVerifier(): FilingReviewReceiptVerifier {
  return { verify: verifyFilingReviewReceipt }
}
