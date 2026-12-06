/**
 * 标注桥的公共面：坐标换算、提示桥接、补丁再渲染、新 artifact 与说明书联动。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation
 */

export {
  createCoordinateSpace,
  mmToPx,
  mmToUserUnit,
  pxToMm,
  pxToUserUnit,
  userUnitToMm,
  userUnitToPx,
  AnnotationCoordinateError,
} from './coordinates.ts'
export type {
  AnnotationCoordinateSpace,
  MmPoint,
  PxPoint,
  UserUnitPoint,
} from './coordinates.ts'
export {
  AnnotationBridgeError,
  applyAnnotationPatch,
  assertAnnotationPatch,
  bridgeAnnotationHints,
} from './bridge.ts'
export type { AnnotationBridgeInput, AnnotationHint } from './bridge.ts'
export {
  AnnotationRenderError,
  renderAnnotatedFigure,
  renderPdirGeometry,
} from './render.ts'
export type {
  AnnotationPatchMode,
  AnnotationRenderInput,
  AnnotationRenderResult,
} from './render.ts'
export {
  buildApprovedPatchedArtifact,
  buildPatchedDrawingArtifact,
  PatchedArtifactError,
  patchedArtifactRef,
} from './artifact.ts'
export type { PatchedArtifactInput } from './artifact.ts'
export { findSpecLinkFindings } from './spec-link.ts'
export type { SpecLinkInput } from './spec-link.ts'
