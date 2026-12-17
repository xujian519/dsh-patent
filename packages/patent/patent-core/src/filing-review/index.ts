/**
 * 申请文件提交前审核域：版本化草案投影、固定八门判定、质量账本与 receipt。
 * @module @deepseek-ai/dsh-patent-core/filing-review
 */

export {
  FILING_DRAFT_PROJECTION_VERSION,
  buildFilingDraftProjection,
  filingDraftDigest,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
} from './projection.ts'
export type {
  FilingDraftFigureAnalysis,
  FilingDraftNumeral,
  FilingDraftProjection,
  FilingDraftProjectionInput,
} from './projection.ts'
export {
  FILING_REVIEW_GATES,
  FILING_REVIEW_GATE_META,
  evaluateDraftQualityGate,
  evaluateFilingGateSignals,
  evaluateFilingReviewGates,
  readFilingRevisionLedger,
  resolveFilingReviewReadiness,
} from './gates.ts'
export type {
  FilingReviewGate,
  FilingReviewGateMeta,
  FilingReviewGateStatus,
  FilingReviewGateVerdict,
  FilingReviewReadiness,
  FilingReviewRevisionLedger,
  FilingReviewSeverity,
} from './gates.ts'
export {
  FILING_REVIEW_MANIFEST_ID,
  FILING_REVIEW_RECEIPT_VERSION,
  FilingReviewReceiptError,
  assertFilingReviewReceiptExpectation,
  buildFilingReviewReceipt,
  filingReviewReceiptRef,
  parseFilingReviewReceiptJson,
  validateFilingReviewReceipt,
} from './receipt.ts'
export type {
  FilingReviewReceipt,
  FilingReviewReceiptBuildInput,
  FilingReviewReceiptErrorCode,
  FilingReviewReceiptExpectation,
} from './receipt.ts'
export { reconcileFilingDraftQuality } from './quality.ts'
export { FILING_REVIEW_RECEIPT_SCHEMA, FILING_REVIEW_REPORT_SCHEMA } from './schema.ts'
export { renderFilingReviewReport } from './render.ts'
export type {
  FilingReviewReceiptVerifier,
  FilingReviewReport,
  FilingReviewVerificationRequest,
} from './verification.ts'
