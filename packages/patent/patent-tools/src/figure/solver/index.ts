/**
 * 布局求解器入口：PDIR-S 到 PDIR-G 的唯一通路。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver
 */

export { FigureSolverError, GraphvizLayoutRenderError } from './contracts.ts'
export type {
  FigureLayout,
  FigureLayoutProvider,
  FigureLayoutRequest,
  FigureSolverErrorCode,
} from './contracts.ts'
export { solveFigure } from './solve.ts'
export type { SolvedFigure } from './solve.ts'
export { AnnotationSolveError, solveAnnotationPatch } from './annotation.ts'
export type { AnnotationSolveInput } from './annotation.ts'
export { solveGraphvizFigure } from './graphviz.ts'
export type { GraphvizLayoutRenderer } from './graphviz.ts'
export { LeaderSolveError, leaderTextRect, leaderTextWidth, solveLeaderPlacements } from './leader.ts'
export type {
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
} from './leader.ts'
export {
  anchorId,
  buildViewAnchors,
  selectVisibleAnchor,
} from './anchors.ts'
export type {
  AnchorVisibility,
  ViewAnchorCandidate,
  ViewAnchorSelection,
} from './anchors.ts'
export { freeCadViewAnchors } from './providers/freecad.ts'
export type {
  FreeCadAnchorFact,
  FreeCadAnchorRefs,
  FreeCadViewFacts,
} from './providers/freecad.ts'
export { materialThicknessMm, solveTerminal } from './terminal.ts'
export type {
  TerminalDirection,
  TerminalFinding,
  TerminalFindingCode,
  TerminalGeometry,
  TerminalMaterial,
  TerminalRect,
  TerminalRequest,
  TerminalResult,
  TerminalSegment,
} from './terminal.ts'
export { assertFigureLayout } from './validate.ts'
export { GraphvizLayoutError, parseGraphvizLayout } from '../primitives/graphviz-layout.ts'
export type {
  GraphvizBounds,
  GraphvizEdge,
  GraphvizLayout,
  GraphvizNode,
  GraphvizOutline,
  GraphvizPoint,
  GraphvizText,
  GraphvizTextAlign,
} from '../primitives/graphviz-layout.ts'
export {
  BLOCK_LAYOUT_SOURCE,
  BLOCK_TYPE_ID,
  captureGraphvizLayout,
  FLOWCHART_LAYOUT_SOURCE,
  FLOWCHART_TYPE_ID,
  graphvizLayoutSourceFor,
  GRAPHVIZ_LAYOUT_SOURCES,
  HIERARCHY_LAYOUT_SOURCE,
  HIERARCHY_TYPE_ID,
  STATE_LAYOUT_SOURCE,
  STATE_TYPE_ID,
} from './providers/graphviz.ts'
export type { GraphvizLayoutSource } from './providers/graphviz.ts'
export type { GraphvizFigureOptions } from './providers/graphviz-dot.ts'
export {
  APPEARANCE_LAYOUT_PROVIDER,
  APPEARANCE_TYPE_ID,
  CIRCUIT_LAYOUT_PROVIDER,
  CIRCUIT_TYPE_ID,
  layoutProviderFor,
  PLOT_LAYOUT_PROVIDER,
  PLOT_TYPE_ID,
  SECTION_LAYOUT_PROVIDER,
  SECTION_TYPE_ID,
  SEQUENCE_LAYOUT_PROVIDER,
  SEQUENCE_TYPE_ID,
  VECTOR_LAYOUT_PROVIDERS,
} from './providers/index.ts'
