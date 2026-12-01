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
export { findFreeCadCmd, probeFreeCad, renderStructureViews, freecadInstallMessage, FREECAD_CMD_CANDIDATES } from './freecad-renderer.ts'
export type {
  FreeCadProbeResult,
  FreeCadProbeOptions,
  FreeCadRenderOptions,
  StructureRenderOutcome,
  StructureRenderSpec,
  StructureRenderErrorCode,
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
export type { RenderCheckFinding, RenderCheckKind, RenderCheckReport } from './render-check.ts'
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
  ABSTRACT_FIGURE_WIDTH_MM,
  ABSTRACT_FIGURE_HEIGHT_MM,
  MAX_FIGURES_PER_SHEET,
} from './submission-sheet.ts'
export type {
  AbstractFigureInput,
  AbstractFigureResult,
  FigureSheetInput,
  FigureSheetResult,
  SheetFigureInput,
  SheetFigureMetrics,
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
