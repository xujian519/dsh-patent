/**
 * Public surface of the patent figure engine: rendering backends, geometry
 * checks, cross-figure consistency, index stores, and the analysis engine.
 *
 * The model-facing figure tools live in the package entry; this subpath ships
 * the engine they compose so library consumers can use it without importing
 * the tool registry plugin.
 *
 * @module @deepseek-ai/dsh-patent-tools/figure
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
export { expandSectionSource, SectionSourceError, SECTION_SOURCE_SIZE_TOLERANCE } from './section-source.ts'
export type { SectionSourcePorts, SectionSourceOptions, SectionSourceExpansion, SectionSourceErrorCode } from './section-source.ts'
export { insideRegion, locateMaterialRegion, matchRegions } from './material-region.ts'
export type {
  MaterialRegion,
  MaterialRegionLocation,
  RegionMatchFailure,
  RegionMatchResult,
  RegionShape,
} from './material-region.ts'
export { DRAWING_TYPE_IDS, drawingTypeDefaults, MECHANICAL_TERMINAL_RULE } from './drawing-type.ts'
export type { BuiltinDrawingTypeId, DrawingTypeDefaults } from './drawing-type.ts'
export {
  APPLICATION_TYPES,
  DRAWING_TYPE_REGISTRY_VERSION,
  drawingRuleSet,
  figureRuleVerdict,
  isApplicationType,
  listDrawingTypes,
  resolveDrawingType,
} from './registry.ts'
export type {
  DrawingRuleSet,
  DrawingTypeEntry,
  DrawingTypeResolution,
  DrawingTypeResolveOptions,
  FigureRuleId,
  FigureRuleVerdict,
} from './registry.ts'
export { findFreeCadCmd, probeFreeCad, renderStructureViews, freecadInstallMessage, FREECAD_CMD_CANDIDATES } from './freecad-renderer.ts'
export type {
  FreeCadProbeResult,
  FreeCadProbeOptions,
  FreeCadRenderOptions,
  StructureRenderOutcome,
  StructureRenderSpec,
  StructureRenderErrorCode,
  StructureAnchorVisibility,
  StructureVisibilityQuery,
  StructureVisibilityProbe,
} from './freecad-renderer.ts'
export { DEFAULT_FREECAD_RENDER_TIMEOUT_MS, DEFAULT_FREECAD_PROBE_TIMEOUT_MS } from './freecad-renderer.ts'
export {
  buildStructureScript,
  STRUCTURE_VIEWS,
  DEFAULT_STRUCTURE_VIEWS,
  STRUCTURE_VIEW_DIRECTIONS,
  structureSvgFilename,
  STRUCTURE_MANIFEST_FILENAME,
} from './freecad-structure-script.ts'
export type { StructureViewName, StructureCallout, StructureScriptParams } from './freecad-structure-script.ts'
export { checkFigureRendering } from './render-check.ts'
export type { LabelGapMeasurement, RenderCheckFinding, RenderCheckKind, RenderCheckReport } from './render-check.ts'
export { figureIndexStore, FIGURE_INDEX_VERSION, DEFAULT_FIGURE_INDEX_RELATIVE_PATH } from './index-store.ts'
export type { FigureIndexEntry, LoadFigureIndexResult } from './index-store.ts'
export { findDot, probeGraphviz, renderWithGraphviz, sanitizeDotFilename, graphvizInstallMessage, DOT_CANDIDATES } from './graphviz-renderer.ts'
export { findInkscape, outlineSvgText, exportWithInkscape, inkscapeInstallMessage, INKSCAPE_CANDIDATES, DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS } from './inkscape-renderer.ts'
export type { ExportFigurePort, InkscapeExportFormat, InkscapeExportSpec, InkscapeOutlineOutcome, InkscapeOutlineSpec } from './inkscape-renderer.ts'
export { createTwoStepAnalysisEngine } from './analysis-engine.ts'
export type { FigureAnalysisEngine, FigureAnalysisRequest } from './analysis-engine.ts'
export {
  buildAbstractFigure,
  buildFigureSheet,
  judgePaperLabelGaps,
  layoutArtifact,
  paperLabelGapMeasurements,
  ABSTRACT_FIGURE_WIDTH_MM,
  ABSTRACT_FIGURE_HEIGHT_MM,
  MAX_FIGURES_PER_SHEET,
} from './submission-sheet.ts'
export type {
  AbstractFigureInput,
  AbstractFigureResult,
  FigureLayoutKind,
  FigureSheetInput,
  FigureSheetResult,
  LayoutArtifact,
  PaperGapCheck,
  PaperGapFinding,
  PaperLabelGap,
  SheetFigureInput,
  SheetFigureMetrics,
  SheetPaperLabelGap,
} from './submission-sheet.ts'
export type {
  GraphvizProbeResult,
  GraphvizProbeOptions,
  GraphvizRenderOptions,
  GraphvizRenderOutcome,
  GraphvizRenderSpec,
  GraphvizRenderErrorCode,
} from './graphviz-renderer.ts'
export { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS, DEFAULT_GRAPHVIZ_PROBE_TIMEOUT_MS } from './graphviz-renderer.ts'
export { renderWithVizWasm, vizLoadFailureMessage } from './viz-wasm-renderer.ts'
export { pickRenderer } from './render-selector.ts'
export type { FigureRendererMode } from './render-selector.ts'
export type * from './pdir.ts'
export * from './pdir/index.ts'
export * from './annotation/index.ts'
export { extractFigureSemantics } from './semantics/extract.ts'
export type { FigureSemanticsExtraction, FigureSemanticsSource } from './semantics/extract.ts'
export { verifyEvidenceSource } from './evidence/source-integrity.ts'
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
export { enforceFigureEvidence, figureInputPathway } from './evidence/enforce.ts'
export type {
  FigureEvidenceEnforceInput,
  FigureEvidenceEnforcement,
  FigureEvidenceObject,
  FigureInputPathway,
  FigurePlanningMode,
} from './evidence/enforce.ts'
export {
  createFigurePlan,
  FigurePlanError,
  figurePlanDigest,
  readFigurePlan,
  readFigurePlanDraft,
} from './plan.ts'
export type {
  FigurePlan,
  FigurePlanDraft,
  FigurePlanErrorCode,
  FigurePlanExclusion,
  FigurePlanItem,
  FigurePlanView,
} from './plan.ts'
export {
  approveSemanticPdir,
  assertSemanticApproved,
  findSemanticApprovalProblem,
  SemanticApprovalError,
  verifySemanticApproval,
} from './semantics/approval.ts'
export type {
  SemanticApprovalErrorCode,
  SemanticApprovalRequest,
  SemanticConfirmation,
} from './semantics/approval.ts'
export {
  anchorId,
  AnnotationSolveError,
  APPEARANCE_LAYOUT_PROVIDER,
  APPEARANCE_TYPE_ID,
  assertFigureLayout,
  BLOCK_LAYOUT_SOURCE,
  BLOCK_TYPE_ID,
  buildViewAnchors,
  captureGraphvizLayout,
  CIRCUIT_LAYOUT_PROVIDER,
  CIRCUIT_TYPE_ID,
  FigureSolverError,
  FLOWCHART_LAYOUT_SOURCE,
  FLOWCHART_TYPE_ID,
  freeCadViewAnchors,
  graphvizLayoutSourceFor,
  GRAPHVIZ_LAYOUT_SOURCES,
  GraphvizLayoutError,
  HIERARCHY_LAYOUT_SOURCE,
  HIERARCHY_TYPE_ID,
  layoutProviderFor,
  LeaderSolveError,
  leaderTextRect,
  leaderTextWidth,
  materialThicknessMm,
  parseGraphvizLayout,
  PLOT_LAYOUT_PROVIDER,
  PLOT_TYPE_ID,
  SECTION_LAYOUT_PROVIDER,
  SECTION_TYPE_ID,
  selectVisibleAnchor,
  SEQUENCE_LAYOUT_PROVIDER,
  SEQUENCE_TYPE_ID,
  solveAnnotationPatch,
  solveFigure,
  solveGraphvizFigure,
  solveLeaderPlacements,
  solveTerminal,
  STATE_LAYOUT_SOURCE,
  STATE_TYPE_ID,
  VECTOR_LAYOUT_PROVIDERS,
} from './solver/index.ts'
export type {
  AnchorVisibility,
  AnnotationSolveInput,
  FigureLayout,
  FigureLayoutProvider,
  FigureLayoutRequest,
  FigureSolverErrorCode,
  FreeCadAnchorFact,
  FreeCadAnchorRefs,
  FreeCadViewFacts,
  GraphvizBounds,
  GraphvizEdge,
  GraphvizFigureOptions,
  GraphvizLayout,
  GraphvizLayoutRenderer,
  GraphvizLayoutSource,
  GraphvizNode,
  GraphvizOutline,
  GraphvizPoint,
  GraphvizText,
  GraphvizTextAlign,
  LeaderGeometry,
  LeaderObstacles,
  LeaderOutline,
  LeaderPlacement,
  LeaderPoint,
  LeaderRect,
  LeaderSegment,
  LeaderSolveErrorCode,
  LeaderSolveOptions,
  LeaderSolvePhase,
  LeaderSolveResult,
  LeaderTarget,
  LeaderTextAnchor,
  TerminalDirection,
  TerminalFinding,
  TerminalFindingCode,
  TerminalGeometry,
  TerminalMaterial,
  TerminalRect,
  TerminalRequest,
  TerminalResult,
  TerminalSegment,
  ViewAnchorCandidate,
  ViewAnchorSelection,
} from './solver/index.ts'
export { DEFAULT_TERMINAL_METRICS } from './drawing-style.ts'
export type { DrawingStyle, ResolvedStyle, TerminalMetrics, TerminalRule, TerminalStyle } from './drawing-style.ts'
export { resolveDrawingStyle, StyleError } from './style.ts'
export type { DrawingStyleRequest, StyleErrorCode, StyleLayer } from './style.ts'
export {
  appendArtifactChain,
  assertDrawingArtifactV2,
  assertLegacyArtifact,
  buildApprovedDrawingArtifactV2,
  buildDrawingArtifactV2,
  buildLegacyDrawingArtifact,
  drawingArtifactRef,
  environmentDigest,
  fontDigestState,
  isShadowDrawingArtifact,
  LegacyArtifactError,
  legacyArtifactRef,
  parseLegacyArtifactJson,
  recomputeDrawingArtifactDigest,
  recomputeLegacyArtifactDigest,
  serializeDrawingArtifactV2,
  serializeLegacyArtifact,
} from './artifact.ts'
export type {
  DrawingArtifactChainAddition,
  DrawingArtifactV2BuildInput,
  FontDigestState,
  LegacyArtifactBuildInput,
  LegacyArtifactNumeral,
} from './artifact.ts'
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
export {
  assertGeometryMatchesPdir,
  parsePdirGeometryJson,
  PdirGeometryError,
} from './pdir/geometry.ts'
export { buildPdirFigureChecks } from './pdir-checks.ts'
export type { PdirFigureChecksInput } from './pdir-checks.ts'
export { createFigureVerification } from './verification.ts'
export type { FigureVerificationOptions } from './verification.ts'
export { createFigureCapabilityProviders, createFigureDeliveryRecorder } from './capabilities.ts'
export type { FigureCapabilityProviderOptions } from './capabilities.ts'
export type {
  AnnotationMoveTarget,
  AnnotationPatch,
  AnnotationPatchOp,
  AnnotationSpace,
  SpecLinkFinding,
  UnresolvedAnnotation,
  ApprovalDecision,
  ApprovalExpectation,
  ApprovalReceipt,
  ApprovalReceiptBase,
  ApprovalReceiptEnvelope,
  ApprovalReceiptVersion,
  ApprovalScope,
  CaseAcceptanceRecord,
  CaseCheckName,
  DrawingArtifact,
  DrawingArtifactChain,
  DrawingArtifactDigests,
  DrawingArtifactEngine,
  DrawingArtifactVersion,
  DrawingStyleRef,
  DrawingTypeRef,
  EvidenceAssessment,
  EvidenceCheckReport,
  EvidenceObject,
  EvidenceObjectAssessment,
  FigureAcceptanceFile,
  FigureAcceptanceRecord,
  FigureAcceptanceVersion,
  FigureCheckName,
  FigureChecks,
  FigureExpectationComponent,
  FigureExpectationManifest,
  FigureExpectationRelation,
  LegacyDrawingArtifact,
  LegacyDrawingArtifactDigests,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
export type {
  FigureAssessmentIssue,
  FigureCheckOutcome,
  FigureCheckReport,
  FigureCheckStatus,
  FigureFinding,
  FigureSeverity,
} from '@deepseek-ai/dsh-patent-core'
