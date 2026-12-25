/**
 * M1 图型插件的运行时入口：软件与系统图型、电气与机械图型、外观与 escape
 * hatch 图型、payload schema 与编译错误。
 * @module @deepseek-ai/dsh-patent-tools/figure/pdir/index
 */

export {
  APPEARANCE_ESCAPE_PLUGINS,
  APPEARANCE_PLUGIN,
  DOT_RAW_PLUGIN,
  ESCAPE_HATCH_PLUGINS,
  INLINE_SVG_DATA_URL_PREFIX,
  TEMPLATE_GENERIC_PLUGIN,
} from './appearance-escape.ts'
export {
  assemblePdir,
  compilePdir,
  compilePdirFigure,
  PDIR_FIGURE_PLUGINS,
  requirePdirPlugin,
  resolveDrawingTypeId,
} from './compile.ts'
export type {
  PdirAssemblyRequest,
  PdirCompileRequest,
  PdirFigureCompileRequest,
  PdirNumeralAssignment,
} from './compile.ts'
export {
  caseSemanticDigest,
  caseSourceDigest,
  figurePayloadSchemaForVersion,
  figureSourceDigest,
  figureTypeRef,
  figureTypeRefForVersion,
  projectExpectation,
} from './expectation.ts'
export {
  LEGACY_RESTORED_FIELDS,
  projectPdirFigure,
  projectPdirInput,
  projectPdirNumerals,
} from './project.ts'
export type { PdirLegacyRestore } from './project.ts'
export {
  APPEARANCE_PAYLOAD_SCHEMA,
} from './payload-appearance.ts'
export type {
  AppearancePayload,
  AppearanceViewGeometry,
} from './payload-appearance.ts'
export {
  DOT_RAW_PAYLOAD_SCHEMA,
  TEMPLATE_GENERIC_PAYLOAD_SCHEMA,
} from './payload-escape-hatch.ts'
export {
  ASSEMBLY_PAYLOAD_SCHEMA,
  CIRCUIT_PAYLOAD_SCHEMA,
  CUTTING_MARK_ARROWS,
  PLOT_MARKERS,
  PLOT_PAYLOAD_SCHEMA,
  SECTION_BREAK_STYLES,
  SECTION_HATCH_DIRECTIONS,
  SECTION_PAYLOAD_SCHEMA,
  SECTION_PAYLOAD_SCHEMA_V1,
  SECTION_SOURCE_MEDIA_TYPES,
  STRUCTURE_HIDDEN_LINE_STYLES,
  STRUCTURE_PAYLOAD_SCHEMA,
} from './payload-electrical-mechanical.ts'
export type {
  AssemblyPayload,
  CircuitPayload,
  PlotMarker,
  PlotPayload,
  PlotSeriesPayload,
  SectionHatch,
  SectionHatchDirection,
  SectionPartPayload,
  SectionPayload,
  SectionPoint,
  SectionSegmentPayload,
  SectionSourceMediaType,
  SectionSourcePayload,
  ProjectionPayloadSemantics,
  StructureCalloutPayload,
  StructureCenterlinePayload,
  StructureDetailPayload,
  StructurePayload,
} from './payload-electrical-mechanical.ts'
export {
  ELECTRICAL_CIRCUIT_PLUGIN,
  ELECTRICAL_MECHANICAL_PLUGINS,
  MECHANICAL_ASSEMBLY_PLUGIN,
  MECHANICAL_PLOT_PLUGIN,
  MECHANICAL_SECTION_PLUGIN,
  MECHANICAL_STRUCTURE_PLUGIN,
} from './electrical-mechanical.ts'
export {
  BLOCK_DIAGRAM_PAYLOAD_SCHEMA,
  BLOCK_KINDS,
  COMPONENT_HIERARCHY_PAYLOAD_SCHEMA,
  FLOWCHART_PAYLOAD_SCHEMA,
  FLOWCHART_SHAPES,
  SEQUENCE_DIAGRAM_PAYLOAD_SCHEMA,
  SEQUENCE_MESSAGE_KINDS,
  STATE_DIAGRAM_PAYLOAD_SCHEMA,
  STATE_KINDS,
} from './payload.ts'
export type {
  BlockDiagramPayload,
  BlockKind,
  ComponentHierarchyPayload,
  FlowchartPayload,
  FlowchartShape,
  SequenceDiagramPayload,
  SequenceMessageKind,
  StateDiagramPayload,
  StateKind,
} from './payload.ts'
export { assertPayloadMatchesSchema, PdirPayloadSchemaError } from './schema.ts'
export {
  PdirCompileError,
  type PdirCompileErrorCode,
} from './shared.ts'
export {
  createLegacyCadByteStore,
  createManagedCadByteStore,
} from './cad-binary-cas.ts'
export type {
  CadBinaryDescriptor,
  CadBinaryFormat,
  CadByteStore,
} from './cad-binary-cas.ts'
export {
  createLegacyCadSourceCasReader,
  createManagedCadSourceCasReader,
  loadVerifiedCadSource,
} from './cad-source-store.ts'
export type {
  CadSourceCasReader,
  VerifiedCadSource,
} from './cad-source-store.ts'
export {
  bindCadStateFigureInput,
  createLegacyCadStateStore,
  createManagedCadStateStore,
  loadVerifiedCadState,
  mergeCadStateIntoPdir,
  persistCadState,
  resolveCadStateProjection,
} from './cad-state-store.ts'
export type {
  CadStateBinding,
  CadStateStore,
  PersistCadStateInput,
  PersistedCadState,
  VerifiedCadState,
} from './cad-state-store.ts'
export {
  loadCadAdmissionWaiver,
  persistCadAdmissionWaiver,
} from './cad-waiver-store.ts'
export { mergeCadSourceIntoPdir } from './cad-source-merge.ts'
export {
  attachSpecificationEvidence,
} from './evidence-supply.ts'
export type {
  EvidenceSupplyResult,
  MissingEvidenceObject,
} from './evidence-supply.ts'
export {
  buildPdirFigureArtifact,
  PDIR_ARTIFACT_ENGINE_VERSION,
  preparePdirFigure,
  readFigureInputJson,
  resolveFigureInputType,
  specificationSourceRef,
} from './artifact-build.ts'
export type {
  BuildPdirFigureArtifactInput,
  BuiltPdirFigureArtifact,
  PreparedPdirFigure,
  PreparePdirFigureInput,
} from './artifact-build.ts'
export {
  currentPointerPath,
  publishCurrentPointer,
  readCurrentFigurePointer,
  readCurrentFigurePointerFile,
  writeImmutableSource,
} from './source-store.ts'
export type {
  FigureSourceCurrentPointer,
  FigureSourcePointerRef,
} from './source-store.ts'
export {
  SOFTWARE_FLOW_PLUGIN,
  SOFTWARE_SEQUENCE_PLUGIN,
  SOFTWARE_STATE_PLUGIN,
  SOFTWARE_SYSTEM_PLUGINS,
  SYSTEM_BLOCK_PLUGIN,
  SYSTEM_HIERARCHY_PLUGIN,
} from './software-system.ts'
