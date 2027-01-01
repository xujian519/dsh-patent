/**
 * Engine face of the patent figure subsystem: drawing types and style
 * resolution, PDIR compilation, geometry solving, rendering backends,
 * artifacts, annotation, planning, and submission layout.
 *
 * New code imports this subpath to produce a figure. The combined `./figure`
 * barrel stays for existing consumers; the review half lives at
 * `./figure/checks`.
 *
 * @module @deepseek-ai/dsh-patent-tools/figure/engine
 */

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
  cadAdmissionDisposition,
  DEFAULT_CAD_ADMISSION_CONFIG,
  evaluateCadAdmission,
  resolveCadAdmissionConfig,
} from './cad-admission.ts'
export type {
  CadAdmissionAnchorEvidence,
  CadAdmissionConfig,
  CadAdmissionDisposition,
  CadAdmissionGateMode,
  CadAdmissionInput,
  CadAdmissionMappingEvidence,
  CadAdmissionPurpose,
  CadAdmissionReport,
  CadGeometryEvidence,
  CadGeometryEvidenceSource,
  ResolvedCadAdmissionConfig,
} from './cad-admission.ts'
export { verifyAndApplyCadAdmissionWaiver } from './cad-waiver.ts'
export type {
  CadAdmissionWaivedReport,
  CadAdmissionWaiverApplication,
  CadWaiverCurrentIdentity,
  CadWaiverFinding,
  CadWaiverInvalidReason,
} from './cad-waiver.ts'
export {
  buildCadSourceImpactReport,
  createLegacyCadSourceImpactReader,
  generateCadSourceImpactReport,
} from './cad-source-impact.ts'
export type {
  CadSourceImpactChange,
  CadSourceImpactCurrentArtifact,
  CadSourceImpactFigure,
  CadSourceImpactReader,
  CadSourceImpactReport,
  GeneratedCadSourceImpactReport,
} from './cad-source-impact.ts'
export {
  CAD_PRECHECK_ALGORITHM_NAME,
  CAD_PRECHECK_ALGORITHM_VERSION,
  CAD_PRECHECK_FILENAME,
  buildCadPrecheckScript,
} from './freecad-cad-precheck-script.ts'
export { parseCadPrecheckReportJson, precheckCadModels } from './cad-precheck.ts'
export type {
  CadPrecheckInput,
  CadPrecheckModel,
  CadPrecheckModelResult,
  CadPrecheckReport,
  CadPrecheckResult,
} from './cad-precheck.ts'
export {
  buildStructureScript,
  STRUCTURE_VIEWS,
  DEFAULT_STRUCTURE_VIEWS,
  STRUCTURE_VIEW_DIRECTIONS,
  structureSvgFilename,
  STRUCTURE_MANIFEST_FILENAME,
} from './freecad-structure-script.ts'
export type { StructureViewName, StructureCallout, StructureScriptParams } from './freecad-structure-script.ts'
export {
  applyStructureEdgePolicy,
  normalizeStructureEdgePolicy,
  STRUCTURE_EDGE_KINDS,
  STRUCTURE_NON_TECHNICAL_EDGE_KINDS,
  StructureEdgePolicyError,
} from './structure-edge-policy.ts'
export type {
  StructureEdgeKind,
  StructureEdgePolicy,
  StructureEdgePolicyResult,
  StructureNonTechnicalEdgeKind,
} from './structure-edge-policy.ts'
export { figureIndexStore, FIGURE_INDEX_VERSION, DEFAULT_FIGURE_INDEX_RELATIVE_PATH } from './index-store.ts'
export type { FigureIndexEntry, LoadFigureIndexResult } from './index-store.ts'
export { findDot, probeGraphviz, renderWithGraphviz, sanitizeDotFilename, graphvizInstallMessage, DOT_CANDIDATES } from './graphviz-renderer.ts'
export type {
  GraphvizProbeResult,
  GraphvizProbeOptions,
  GraphvizRenderOptions,
  GraphvizRenderOutcome,
  GraphvizRenderSpec,
  GraphvizRenderErrorCode,
} from './graphviz-renderer.ts'
export { DEFAULT_GRAPHVIZ_RENDER_TIMEOUT_MS, DEFAULT_GRAPHVIZ_PROBE_TIMEOUT_MS } from './graphviz-renderer.ts'
export { findInkscape, outlineSvgText, exportWithInkscape, inkscapeInstallMessage, INKSCAPE_CANDIDATES, DEFAULT_INKSCAPE_RENDER_TIMEOUT_MS } from './inkscape-renderer.ts'
export type { ExportFigurePort, InkscapeExportFormat, InkscapeExportSpec, InkscapeOutlineOutcome, InkscapeOutlineSpec } from './inkscape-renderer.ts'
export {
  buildAbstractFigure,
  buildFigureSheet,
  layoutArtifact,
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
  SheetFigureInput,
  SheetFigureMetrics,
} from './submission-sheet.ts'
export {
  assertFigureBodyInput,
  detectLaidOutFigure,
  fitFigureInArea,
  summarizeFigureLayout,
} from './figure-layout.ts'
export type {
  FigureCaptionRole,
  FigureFit,
  FigureFitInput,
  FigureLayoutFields,
  FigureLayoutRole,
  FigureLayoutSummary,
  FigurePagePolicy,
} from './figure-layout.ts'
export { renderWithVizWasm, vizLoadFailureMessage } from './viz-wasm-renderer.ts'
export { pickRenderer } from './render-selector.ts'
export type { FigureRendererMode } from './render-selector.ts'
export type * from './pdir.ts'
export * from './pdir/index.ts'
export { renderFigureCapabilityReport, reportFigureCapabilities } from './capability-preflight.ts'
export {
  createLegacyCadSourceImportPort,
  createManagedCadSourceImport,
  createPatentCadSourceFacade,
  importCadSource,
} from './cad-source-service.ts'
export type {
  CadExportImportInput,
  CadObjectAnchorRule,
  CadObjectResolution,
  CadObjectResolutionRequest,
  CadSourceImportInput,
  CadSourceImportPort,
  CadSourceImportRequest,
  CadSourceImportResult,
  CadSourceProviderCapability,
  ManagedCadSourceImport,
  PatentCadSourceProvider,
  PatentCadSources,
} from './cad-source-service.ts'
export type {
  FigureCapabilityBlocker,
  FigureCapabilityBlockerId,
  FigureCapabilityLevel,
  FigureCapabilityReport,
  FigureCapabilityRequest,
  FigureDeploymentCapability,
} from './capability-preflight.ts'
export * from './annotation/index.ts'
export {
  loadCadReviewThread,
  loadScopedCadReviewThread,
  saveCadReviewThread,
  saveScopedCadReviewThread,
  verifyCadReviewThreadAttachments,
} from './cad-review-thread-store.ts'
export type { StoredCadReviewThread } from './cad-review-thread-store.ts'
export {
  appendAgentNote,
  closeReviewThread,
  relocateThreadsForSource,
} from './cad-review-thread-service.ts'
export type {
  CadReviewAgentNoteInput,
  CadReviewRelocationResult,
} from './cad-review-thread-service.ts'
export { projectCadReviewThreads } from './cad-review-projection.ts'
export type {
  CadReviewProjection,
  CadReviewProjectionOpinion,
  CadReviewViewMapping,
  CadReviewViewProjection,
  CadReviewVisibilityEvidence,
} from './cad-review-projection.ts'
export { extractFigureSemantics } from './semantics/extract.ts'
export type { FigureSemanticsExtraction, FigureSemanticsSource } from './semantics/extract.ts'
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
  createFigureDraft,
  FIGURE_DRAFT_VERSION,
  FigureDraftError,
  finalizeFigureDraft,
  readFigureDraft,
  reviseFigureDraft,
} from './draft.ts'
export type {
  FigureDraft,
  FigureDraftErrorCode,
  FigureDraftFinalizeChange,
  FigureDraftFinding,
  FigureDraftFrozenRevision,
  FigureDraftInit,
  FigureDraftInput,
  FigureDraftRender,
  FigureDraftRevisionChange,
  FigureDraftStatus,
} from './draft.ts'
export { FIGURE_DRAFTS_DIR, figureDraftPath, publishFigureDraft, readFigureDraftFile } from './draft-store.ts'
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
  GraphvizLayoutRenderError,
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
  LeaderBaselineStrategy,
  LeaderBendStrategy,
  LeaderGeometry,
  LeaderObstacles,
  LeaderOutline,
  LeaderPath,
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
  SolvedFigure,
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
  createFigureCapabilityProviders,
  createFigureDeliveryRecorder,
  createScopedFigureCapabilityProviders,
  createScopedFigureDeliveryRecorder,
} from './capabilities.ts'
export type { FigureCapabilityProviderOptions } from './capabilities.ts'
export type {
  AnnotationMoveTarget,
  AnnotationPatch,
  AnnotationPatchOp,
  AnnotationSpace,
  DrawingArtifact,
  DrawingArtifactChain,
  DrawingArtifactDigests,
  DrawingArtifactEngine,
  DrawingArtifactVersion,
  DrawingStyleRef,
  DrawingTypeRef,
  FigureExpectationComponent,
  FigureExpectationManifest,
  FigureExpectationRelation,
  LegacyDrawingArtifact,
  LegacyDrawingArtifactDigests,
  SpecLinkFinding,
  UnresolvedAnnotation,
  VersionedDrawingArtifact,
} from '@deepseek-ai/dsh-patent-core'
