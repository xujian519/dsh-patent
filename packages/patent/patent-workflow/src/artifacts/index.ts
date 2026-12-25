/**
 * Case-level workflow artifact store and collector.
 *
 * The plugin entry intentionally exposes only the values the Cordis Loader
 * reads; callers import this module through the
 * `@deepseek-ai/dsh-patent-workflow/artifacts` subpath.
 * @module @deepseek-ai/dsh-patent-workflow/artifacts
 */

/** Version of the artifact subpath API; bump when its exported names or semantics change. */
export const ARTIFACT_API_VERSION = 9

export {
  ARTIFACT_NAMES,
  ArtifactError,
  artifactDigest,
  artifactDigestFull,
  artifactRef,
  bindArtifactStore,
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
  ScopedArtifactStore,
} from './store.ts'
export {
  CAD_RESOURCE_MEDIA_TYPE,
  CAD_RESOURCE_NAMES,
  CadResourceError,
  cadResourceRef,
  listCadResources,
  parseCadResourceRef,
  putCadResource,
  readCadResource,
} from './cad-resources.ts'
export type {
  CadResourceErrorCode,
  CadResourceMeta,
  CadResourceName,
  LoadedCadResource,
} from './cad-resources.ts'
export {
  backfillArtifacts,
  collectStageArtifacts,
  createArtifactCollector,
} from './collect.ts'
export {
  createAcceptanceArtifactReader,
  createScopedAcceptanceArtifactReader,
  readFigureAcceptanceFile,
  readFigureAcceptanceFileFromStore,
} from './acceptance-reader.ts'
export type { AcceptanceSourceReader } from './acceptance-reader.ts'
export {
  appendFilingReviewEvent,
  createFilingReviewReceiptVerifier,
  createScopedFilingReviewReceiptVerifier,
  verifyFilingReviewReceipt,
  verifyFilingReviewReceiptFromStore,
} from './filing-review.ts'
export {
  createApprovalReceiptVerifier,
  createScopedApprovalReceiptVerifier,
  putApprovalReceipt,
  putApprovalReceiptInStore,
  readApprovalReceipt,
  readApprovalReceiptFromStore,
  verifyApprovalReceipt,
} from './review.ts'
export type { ApprovalReceiptVerifierOptions, StoredApprovalVerification } from './review.ts'
export type {
  ArtifactCollector,
  ArtifactCollectorOptions,
  BackfillArtifactsOptions,
  CollectedArtifact,
} from './collect.ts'
