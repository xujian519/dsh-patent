import type { CaseSummary, FigureCaseSnapshot } from '@deepseek-ai/dsh-patent-core'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CadSourceReviewThreadsRequest,
  CadSourceReviewThreadsResult,
  FigureCoverageMatrixRequest,
  FigureCoverageMatrixResult,
  FigureVersionReviewResult,
  VersionReviewClaimedOriginalInput,
  VersionReviewPreviousReceiptInput,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
  RevisionApprovalRequest,
} from './types.ts'

/**
 * Read-only case source consumed by the Remote workbench service.
 * Implementations are either the legacy confined directory reader or the
 * managed reader backed by the public patent-case service.
 */
export interface WorkbenchCaseSource {
  /**
   * List visible case summaries in deterministic order.
   * @param signal - Optional cancellation signal.
   * @returns Read-only case summaries.
   */
  listCaseSummaries(signal?: AbortSignal): Promise<readonly CaseSummary[]>
  /**
   * Read one case summary.
   * @param caseId - Stable case identifier for this source.
   * @param signal - Optional cancellation signal.
   * @returns Case summary and current figure pointers.
   */
  readCaseSummary(caseId: string, signal?: AbortSignal): Promise<CaseSummary>
  /**
   * Read one immutable figure snapshot.
   * @param caseId - Stable case identifier for this source.
   * @param figureId - Figure identity.
   * @param signal - Optional cancellation signal.
   * @returns Versioned snapshot with recomputed checks and issues.
   */
  readFigureSnapshot(caseId: string, figureId: string, signal?: AbortSignal): Promise<FigureCaseSnapshot>
  /**
   * Read one historical immutable snapshot by artifact ref.
   * @param caseId - Stable case identifier for this source.
   * @param figureId - Figure identity bound by the artifact.
   * @param ref - Immutable drawing artifact reference.
   * @param signal - Optional cancellation signal.
   * @returns Versioned snapshot for that artifact.
   */
  readFigureVersionSnapshot(caseId: string, figureId: string, ref: string, signal?: AbortSignal): Promise<FigureCaseSnapshot>
  /**
   * List immutable versions of one figure.
   * @param caseId - Stable case identifier for this source.
   * @param figureId - Figure identity.
   * @returns Current version first, then historical versions.
   */
  listFigureVersions(caseId: string, figureId: string): Promise<readonly WorkbenchFigureVersion[]>
  /**
   * Read current SVG media for one figure.
   * @param caseId - Stable case identifier for this source.
   * @param figureId - Figure identity.
   * @param signal - Optional cancellation signal.
   * @returns SVG media bound to the artifact delivery hash.
   */
  readFigureMedia(caseId: string, figureId: string, signal?: AbortSignal): Promise<WorkbenchFigureMediaPayload>
  /**
   * Read SVG media for one historical artifact.
   * @param caseId - Stable case identifier for this source.
   * @param figureId - Figure identity bound by the artifact.
   * @param ref - Immutable drawing artifact reference.
   * @param signal - Optional cancellation signal.
   * @returns SVG media bound to that artifact delivery hash.
   */
  readFigureVersionMedia(caseId: string, figureId: string, ref: string, signal?: AbortSignal): Promise<WorkbenchFigureMediaPayload>
  /**
   * Build the D4 technical-feature coverage matrix for one figure.
   * @param request - Case, figure, features, and optional customer regions.
   * @param signal - Optional cancellation signal.
   * @returns Coverage rows with explicit degraded reasons.
   */
  readCoverageMatrix(request: FigureCoverageMatrixRequest, signal?: AbortSignal): Promise<FigureCoverageMatrixResult>
  /**
   * List immutable CAD review threads with current source/mapping status and figure projection.
   * @param request - Case, current figure and DTO version.
   * @param signal - Optional cancellation signal.
   * @returns Read-only review thread views.
   */
  listCadSourceReviewThreads(
    request: CadSourceReviewThreadsRequest,
    signal?: AbortSignal,
  ): Promise<CadSourceReviewThreadsResult>
  /**
   * Compare two immutable figure versions.
   * @param caseId - Stable case identifier for this source.
   * @param figureId - Figure identity.
   * @param originalRef - Earlier immutable artifact reference.
   * @param currentRef - Comparison ref; omitted uses the current version.
   * @param signal - Optional cancellation signal.
   * @param options - Optional claimed original quotes and previous receipt.
   * @returns Side-by-side version review.
   */
  compareFigureVersions(
    caseId: string,
    figureId: string,
    originalRef: string,
    currentRef?: string,
    signal?: AbortSignal,
    options?: {
      readonly claimedOriginal?: readonly VersionReviewClaimedOriginalInput[]
      readonly previousReceipt?: VersionReviewPreviousReceiptInput
    },
  ): Promise<FigureVersionReviewResult>
  /**
   * Resolve one specification paragraph locator.
   * @param caseId - Stable case identifier for this source.
   * @param paragraphRef - `章节#序号` or `[0012]` locator.
   * @returns Found flag and resolved paragraph text.
   */
  readSpecificationParagraph(caseId: string, paragraphRef: string): Promise<WorkbenchSpecificationParagraph>
}

/**
 * Restricted revision commands implemented by both legacy and managed workbench adapters.
 * Both adapters validate requests, enforce the deployment restricted-edit switch,
 * serialize writes per case figure, and return structured results.
 */
export interface WorkbenchRevisionCommands {
  /**
   * Apply one restricted annotation patch.
   * @param request - Patch bound to the current immutable artifact and SVG digest.
   * @param signal - Optional carrier cancellation signal.
   * @returns Structured applied, awaiting, rejected, stale, or conflict result.
   */
  applyAnnotationPatch(request: AnnotationPatchRequest, signal?: AbortSignal): Promise<AnnotationPatchResult>
  /**
   * Approve one shadow revision with a signed semantic receipt.
   * @param request - Approval request bound to the pending artifact and semantic digest.
   * @param signal - Optional carrier cancellation signal.
   * @returns Structured applied, rejected, stale, or conflict result.
   */
  approveRevision(request: RevisionApprovalRequest, signal?: AbortSignal): Promise<AnnotationPatchResult>
}
