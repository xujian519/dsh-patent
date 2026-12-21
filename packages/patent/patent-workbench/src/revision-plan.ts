/** Pure plan and artifact construction for restricted figure annotation revisions. */

import type {
  AnnotationPatchRequest,
  DrawingArtifact,
  PdirSemantic,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core'
import { sha256Hex } from '@deepseek-ai/dsh-patent-core'
import {
  AnnotationBridgeError,
  AnnotationRenderError,
  AnnotationSolveError,
  buildPatchedDrawingArtifact,
  renderAnnotatedFigure,
  resolveDrawingStyle,
} from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { checkFigureRendering } from '@deepseek-ai/dsh-patent-tools/figure/checks'
import type { WorkbenchRevisionContext } from './case-reader.ts'
import { WorkbenchReadError } from './errors.ts'
import { errorMessage } from './validation.ts'

/** Rendered geometry and SVG that a revision writer may persist through its storage port. */
export type FigureAnnotationPlan = {
  readonly pdir: PdirSemantic
  readonly geometryText: string
  readonly svgText: string
  readonly geometrySha256: string
  readonly svgSha256: string
  readonly deliveryEligible: boolean
}

/** Source refs supplied by the storage adapter when constructing the shadow artifact. */
export type FigureAnnotationSourceRefs = {
  readonly geometryRef: string
  readonly svgRef: string
}

/**
 * Derive the target office from an artifact's style chain, keeping built-in baselines editable.
 * @param styleRef - Artifact style reference.
 * @returns Target office for style resolution.
 */
export function officeForStyle(styleRef: DrawingArtifact['styleRef']): 'cnipa' | 'pct' | 'uspto' {
  const baseId = styleRef.chain[0]?.id ?? styleRef.id
  if (baseId.startsWith('pct')) return 'pct'
  if (baseId.startsWith('uspto')) return 'uspto'
  return 'cnipa'
}

/**
 * Map one patch/render failure onto a stable workbench error.
 * @param error - Annotation bridge, solver, or renderer failure.
 * @returns Typed workbench error suitable for the revision command result.
 */
export function mapPatchError(error: unknown): WorkbenchReadError {
  if (error instanceof WorkbenchReadError) return error
  const message = errorMessage(error)
  if (error instanceof AnnotationBridgeError) {
    if (error.code === 'stale-artifact') return new WorkbenchReadError('STALE_VERSION', message)
    if (message.includes('不能为空')) return new WorkbenchReadError('EMPTY_NAME', message)
    if (message.includes('不可见')) return new WorkbenchReadError('ANCHOR_NOT_VISIBLE', message)
    if (message.includes('锚点')) return new WorkbenchReadError('INVALID_ANCHOR', message)
    if (error.code === 'invalid-patch') return new WorkbenchReadError('INVALID_INPUT', message)
    return new WorkbenchReadError('OPERATION_NOT_ALLOWED', message)
  }
  if (error instanceof AnnotationSolveError) {
    if (message.includes('不可见')) return new WorkbenchReadError('ANCHOR_NOT_VISIBLE', message)
    if (message.includes('锚点')) return new WorkbenchReadError('INVALID_ANCHOR', message)
    return new WorkbenchReadError('OPERATION_NOT_ALLOWED', message)
  }
  if (error instanceof AnnotationRenderError) {
    return new WorkbenchReadError(error.code === 'stale-style' ? 'STALE_VERSION' : 'INVALID_INPUT', message)
  }
  return new WorkbenchReadError('INVALID_INPUT', message)
}

/**
 * Render and validate one restricted annotation patch without writing any files.
 * @param current - Verified current artifact and source bytes.
 * @param request - Patch bound to the exact current artifact and SVG digest.
 * @returns New PDIR, canonical geometry, rendered SVG, and delivery eligibility.
 */
export function planFigureAnnotationPatch(
  current: WorkbenchRevisionContext,
  request: AnnotationPatchRequest,
): FigureAnnotationPlan {
  const { artifact, geometry } = current
  const figure = artifact.pdir.figures.find(candidate => candidate.id === artifact.figureId)
  if (figure === undefined) {
    throw new WorkbenchReadError('ARTIFACT_UNREADABLE', `PDIR 中没有图 ${artifact.figureId}`)
  }
  const style = resolveDrawingStyle({ office: officeForStyle(artifact.styleRef), typeId: figure.typeId })
  if (style.digest !== artifact.styleRef.digest) {
    throw new WorkbenchReadError('INVALID_INPUT', '体例摘要与制品不一致；无法按原体例重算')
  }
  let rendered: ReturnType<typeof renderAnnotatedFigure>
  try {
    rendered = renderAnnotatedFigure({
      artifact,
      base: geometry,
      patch: request.patch,
      style,
      ...(request.mode === undefined ? {} : { mode: request.mode }),
    })
    checkFigureRendering(rendered.svgText)
  } catch (error: unknown) {
    throw mapPatchError(error)
  }
  return {
    pdir: rendered.pdir,
    geometryText: rendered.geometryText,
    svgText: rendered.svgText,
    geometrySha256: sha256Hex(rendered.geometryText),
    svgSha256: rendered.svgSha256,
    deliveryEligible: rendered.deliveryReceiptEligible,
  }
}

/**
 * Build the shadow drawing artifact after a storage adapter chooses source refs.
 * @param sourceArtifact - Current artifact copied into the new revision.
 * @param plan - Pure rendered plan produced by {@link planFigureAnnotationPatch}.
 * @param refs - Adapter-owned geometry and SVG refs matching the plan digests.
 * @returns Shadow artifact awaiting semantic approval.
 */
export function buildShadowFigureArtifact(
  sourceArtifact: DrawingArtifact,
  plan: FigureAnnotationPlan,
  refs: FigureAnnotationSourceRefs,
): DrawingArtifact {
  const supportingEvidence: SourceContentRef[] = [
    ...sourceArtifact.supportingEvidence.filter(source => source.mediaType !== 'image/svg+xml'),
    { ref: refs.svgRef, sha256: plan.svgSha256, mediaType: 'image/svg+xml' },
  ]
  try {
    return buildPatchedDrawingArtifact({
      source: sourceArtifact,
      pdir: plan.pdir,
      geometryText: plan.geometryText,
      geometryContent: { ref: refs.geometryRef, sha256: plan.geometrySha256, mediaType: 'application/json' },
      supportingEvidence,
      checkedSvgSha256: plan.svgSha256,
      deliveredSvgSha256: plan.svgSha256,
    })
  } catch (error: unknown) {
    throw new WorkbenchReadError('INVALID_INPUT', `构造修订制品失败：${errorMessage(error)}`)
  }
}
