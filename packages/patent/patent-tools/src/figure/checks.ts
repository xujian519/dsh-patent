/**
 * Review face of the patent figure subsystem: render measurement, hierarchy,
 * cross-figure consistency, claim coverage, evidence, analysis comparison,
 * acceptance records, and verification.
 *
 * New code imports this subpath to review a figure. The combined `./figure`
 * barrel stays for existing consumers; the production half lives at
 * `./figure/engine`.
 *
 * @module @deepseek-ai/dsh-patent-tools/figure/checks
 */

export { checkImageCapability, resolveImageInputModalities } from './image-capability.ts'
export type { ImageCapabilityDecision, ModelInfoQuery } from './image-capability.ts'
export { compareFigureAnalysis } from './figure-comparison.ts'
export type { FigureComparisonFinding, FigureComparisonInput, FigureComparisonReport, FigureMark } from './figure-comparison.ts'
export { checkFigureSetConsistency, extractClaimNumeralRefs, hasNumeralPrefix } from './figure-set-consistency.ts'
export type { FigureSetEntry, FigureSetConflict, FigureSetReport } from './figure-set-consistency.ts'
export type {
  ClaimFeatureBinding,
  FigureMarkEntry,
  ClaimFigureCoverageFinding,
  ClaimFigureCoverageReport,
} from './claim-figure-coverage.ts'
export { checkFigureRendering } from './render-check.ts'
export type { LabelGapMeasurement, RenderCheckFinding, RenderCheckKind, RenderCheckReport } from './render-check.ts'
export {
  buildReducedCopySamples,
  REDUCED_COPY_ABSTRACT_HEIGHT_MM,
  REDUCED_COPY_ABSTRACT_WIDTH_MM,
  REDUCED_COPY_DEFAULT_DPI,
  REDUCED_COPY_LINEAR_SCALE,
  REDUCED_COPY_SAMPLE_KINDS,
  REDUCED_COPY_SAMPLE_VERSION,
} from './reduced-copy.ts'
export type {
  FigureMeasurementState,
  ReducedCopyAssessmentIssue,
  ReducedCopyFinding,
  ReducedCopyFindingCode,
  ReducedCopyLocator,
  ReducedCopyMeasurement,
  ReducedCopyRenderResolution,
  ReducedCopySample,
  ReducedCopySampleInput,
  ReducedCopySampleKind,
  ReducedCopySampleSet,
  ReducedCopyThresholdBasis,
  ReducedCopyThresholds,
} from './reduced-copy.ts'
export {
  createReducedCopyConfirmation,
  reducedCopyCheckReport,
  reducedCopyConfirmationIssues,
} from './reduced-copy-review.ts'
export type {
  ReducedCopyConfirmation,
  ReducedCopyConfirmationInput,
  ReducedCopyConfirmationIssue,
  ReducedCopyConfirmationIssueCode,
} from './reduced-copy-review.ts'
export { createTwoStepAnalysisEngine } from './analysis-engine.ts'
export type { FigureAnalysisEngine, FigureAnalysisRequest } from './analysis-engine.ts'
export { judgePaperLabelGaps, paperLabelGapMeasurements } from './submission-sheet.ts'
export type { PaperGapCheck, PaperGapFinding, PaperLabelGap, SheetPaperLabelGap } from './submission-sheet.ts'
export { resolveSpecificationParagraph, verifyEvidenceSource } from './evidence/source-integrity.ts'
export type {
  SourceContentReader,
  SourceIntegrityFinding,
  SourceIntegrityFindingCode,
  SourceIntegrityReport,
} from './evidence/source-integrity.ts'
export { buildEvidenceCheck, listEvidenceObjects } from './evidence/check.ts'
export type {
  EvidenceCheckInput,
  EvidenceObjectEntry,
  EvidenceSemanticAssessment,
  EvidenceSemanticAssessor,
} from './evidence/check.ts'
export {
  appendFigureAcceptanceVersion,
  applyApprovalReceipt,
  assertFigureAcceptanceChain,
  assertFigureAcceptanceFile,
  buildFigureAcceptanceFile,
  buildLegacyFigureChecks,
  evidenceDigest,
  FigureAcceptanceRecordError,
  parseFigureAcceptanceJson,
  writeFigureAcceptanceFile,
} from './acceptance.ts'
export type { FigureAcceptanceBuildInput, FigureApprovalApplication } from './acceptance.ts'
export { buildAnalysisComparison, buildAnnotationCheck } from './annotation-check.ts'
export type { AnalysisComparisonInput, AnnotationCheckInput } from './annotation-check.ts'
export { checkDiagramSpecialty, DIAGRAM_SPECIALTY_PROFILES } from './diagram-specialist-checks.ts'
export type {
  DiagramSpecialtyCheck,
  DiagramSpecialtyFinding,
  DiagramSpecialtyInput,
  DiagramSpecialtyProfile,
  DiagramSpecialtyReport,
} from './diagram-specialist-checks.ts'
export { buildFeatureCoverageMatrix } from './feature-coverage-matrix.ts'
export type {
  FeatureCoverageEvidence,
  FeatureCoverageFeature,
  FeatureCoverageFigureLink,
  FeatureCoverageGeometryFact,
  FeatureCoverageGeometryFactSummary,
  FeatureCoverageIssue,
  FeatureCoverageMatrix,
  FeatureCoverageMatrixInput,
  FeatureCoverageOriginalRegion,
  FeatureCoverageRow,
  FeatureCoverageStatus,
} from './feature-coverage-matrix.ts'
export { reviewFigureVersion } from './version-review.ts'
export { verifyCadClaimConfirmation } from './cad-claim-confirmation.ts'
export type {
  CadClaimConfirmationCurrent,
  CadClaimConfirmationResult,
  CadClaimConfirmationStatus,
  CadClaimConclusionResult,
} from './cad-claim-confirmation.ts'
export type {
  ClaimedOriginalBasis,
  ClaimedOriginalFinding,
  OriginalDisclosureLocation,
  PreviousReceipt,
  PreviousReceiptStatus,
  PreviousReceiptVerification,
  VersionReviewCategory,
  VersionReviewDifference,
  VersionReviewInput,
  VersionReviewResult,
  VersionReviewSnapshot,
  VersionSummary,
} from './version-review.ts'
export {
  assertGeometryMatchesPdir,
  parsePdirGeometryJson,
  PdirGeometryError,
} from './pdir/geometry.ts'
export { readManagedFigureSource } from './scope-source.ts'
export { buildPdirFigureChecks } from './pdir-checks.ts'
export type { PdirFigureChecksInput } from './pdir-checks.ts'
export { createFigureVerification } from './verification.ts'
export type { FigureVerificationOptions } from './verification.ts'
export type {
  ApprovalDecision,
  ApprovalExpectation,
  ApprovalReceipt,
  ApprovalReceiptBase,
  ApprovalReceiptEnvelope,
  ApprovalReceiptVersion,
  ApprovalScope,
  CaseAcceptanceRecord,
  CaseCheckName,
  EvidenceAssessment,
  EvidenceCheckReport,
  EvidenceObject,
  EvidenceObjectAssessment,
  FigureAcceptanceFile,
  FigureAcceptanceRecord,
  FigureAcceptanceVersion,
  FigureCheckName,
  FigureChecks,
} from '@deepseek-ai/dsh-patent-core'
export type {
  FigureAssessmentIssue,
  FigureCheckOutcome,
  FigureCheckReport,
  FigureCheckStatus,
  FigureFinding,
  FigureSeverity,
} from '@deepseek-ai/dsh-patent-core'
