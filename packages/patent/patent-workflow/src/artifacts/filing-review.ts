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
import type { PatentAgent } from '../types.ts'
import {
  ArtifactError,
  bindArtifactStore,
  createUnconfinedArtifactStore,
  parseArtifactRef,
  type ScopedArtifactStore,
} from './store.ts'

/** 把 receipt 解析/核对错误映射为稳定的能力错误码。 */
function receiptFailure(error: unknown): FigureCapabilityError {
  /* v8 ignore else -- receipt helpers only throw FilingReviewReceiptError */
  if (error instanceof FilingReviewReceiptError) {
    if (error.code === 'receipt-ref-mismatch') {
      return new FigureCapabilityError('receipt-ref-mismatch', `申请文件审核 receipt 不可用：${error.message}`)
    }
    if (error.code === 'case-mismatch') {
      return new FigureCapabilityError('case-mismatch', `申请文件审核 receipt 不可用：${error.message}`)
    }
    if (error.code === 'draft-digest-mismatch' || error.code === 'projection-version-mismatch') {
      return new FigureCapabilityError('digest-mismatch', `申请文件审核 receipt 不可用：${error.message}`)
    }
    return new FigureCapabilityError('invalid-input', `申请文件审核 receipt 不可用：${error.message}`)
  }
  /* v8 ignore next -- receipt helpers only throw FilingReviewReceiptError */
  return new FigureCapabilityError('invalid-input', String(error))
}

/** 把制品读取错误映射为稳定的能力错误码。 */
function artifactFailure(ref: string, error: unknown): FigureCapabilityError {
  if (error instanceof ArtifactError) {
    if (error.code === 'digest-mismatch') {
      return new FigureCapabilityError('content-mismatch', `申请文件审核 receipt ${ref} 不可读：${error.message}`)
    }
    if (error.code === 'missing-artifact') {
      return new FigureCapabilityError('artifact-unreadable', `申请文件审核 receipt ${ref} 不可读：${error.message}`)
    }
    return new FigureCapabilityError('receipt-ref-mismatch', `申请文件审核 receipt ${ref} 不可读：${error.message}`)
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
  return verifyFilingReviewReceiptFromStore(
    bindArtifactStore(createUnconfinedArtifactStore(), request.caseDir),
    request,
  )
}

/**
 * 从受限制品端口按内容寻址引用读取并校验提交前审核 receipt。
 * @param artifacts - 已绑定案件的受限制品端口。
 * @param request - receipt 引用、案件身份与当前草案摘要。
 * @returns 通过校验的 receipt 报告。
 * @throws FigureCapabilityError 引用、内容摘要、结构、案件或草案摘要不匹配。
 */
export async function verifyFilingReviewReceiptFromStore(
  artifacts: ScopedArtifactStore,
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
    text = (await artifacts.getArtifact(request.receiptRef)).text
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

/**
 * 创建绑定受限制品端口的提交前审核 receipt 校验器。
 * @param artifacts - 已绑定案件的受限制品端口。
 * @returns 可经 `patentFigureCapabilities.filingReview` 发布的校验器。
 */
export function createScopedFilingReviewReceiptVerifier(
  artifacts: ScopedArtifactStore,
): FilingReviewReceiptVerifier {
  return { verify: request => verifyFilingReviewReceiptFromStore(artifacts, request) }
}

/**
 * Append one filing-review receipt to an agent session as an ignorable record.
 * @param agent - session-owning agent; when absent nothing is logged.
 * @param report - verified receipt report with its content-addressed ref.
 * @param runId - caller-supplied run identity, when any.
 */
export function appendFilingReviewEvent(
  agent: PatentAgent | undefined,
  report: FilingReviewReport,
  runId?: string,
): void {
  if (agent === undefined) return
  agent.session.append('patent/filing-review', {
    manifestId: report.receipt.manifestId,
    ...(runId !== undefined ? { runId } : {}),
    receiptRef: report.receiptRef,
    receipt: report.receipt,
  }, { ignorable: true })
}
