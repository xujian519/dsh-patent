/**
 * Case-level workflow artifact store and collector.
 *
 * The plugin entry intentionally exposes only the values the Cordis Loader
 * reads; callers import this module through the
 * `@deepseek-ai/dsh-patent-workflow/artifacts` subpath.
 * @module @deepseek-ai/dsh-patent-workflow/artifacts
 */

/** Version of the artifact subpath API; bump when its exported names or semantics change. */
export const ARTIFACT_API_VERSION = 7

export {
  ARTIFACT_NAMES,
  ArtifactError,
  artifactDigest,
  artifactDigestFull,
  artifactRef,
  createArtifactStore,
  createUnconfinedArtifactStore,
  getArtifact,
  listArtifacts,
  parseArtifactRef,
  putArtifact,
  putContentAddressed,
} from './store.ts'
export type {
  ArtifactErrorCode,
  ArtifactMeta,
  ArtifactName,
  ArtifactStore,
  ArtifactWrite,
  LoadedArtifact,
} from './store.ts'
export {
  backfillArtifacts,
  collectStageArtifacts,
  createArtifactCollector,
} from './collect.ts'
export { createAcceptanceArtifactReader, readFigureAcceptanceFile } from './acceptance-reader.ts'
export { appendFilingReviewEvent, createFilingReviewReceiptVerifier, verifyFilingReviewReceipt } from './filing-review.ts'
export {
  createApprovalReceiptVerifier,
  putApprovalReceipt,
  readApprovalReceipt,
  verifyApprovalReceipt,
} from './review.ts'
export type { ApprovalReceiptVerifierOptions, StoredApprovalVerification } from './review.ts'
export type {
  ArtifactCollector,
  ArtifactCollectorOptions,
  BackfillArtifactsOptions,
  CollectedArtifact,
} from './collect.ts'
