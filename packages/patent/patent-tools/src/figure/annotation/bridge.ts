/**
 * 外部标注提示到受限补丁的桥，以及补丁的 artifact 绑定与范围校验。
 *
 * 标注器只提供 surface 像素、可选的 group／annotation 身份与目标锚点；本模块
 * 把它们换算成毫米、核对 artifact 引用与摘要，并拒绝改目标部件、跨视图复用
 * 锚点或触碰新增图与增删零件。补丁的应用只改 PDIR-S 的标注、组件名称与视图名，
 * 不写 SVG。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation/bridge
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { artifactRef } from '@deepseek-ai/dsh-patent-core'
import type {
  AnchorId,
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  AnnotationPatch,
  AnnotationPatchOp,
  AnnotationSpace,
  DrawingArtifact,
  FigureId,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
  Point,
  UnresolvedAnnotation,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import {
  createCoordinateSpace,
  pxToMm,
} from './coordinates.ts'
import type { AnnotationCoordinateSpace, MmPoint, PxPoint } from './coordinates.ts'

/** 一条外部标注提示；像素坐标相对标注器 surface。 */
export type AnnotationHint = {
  /** 标注器内的标记 id；未解析时写进补丁的 `unresolved`。 */
  readonly markId: string
  /** 标注器看到的 SVG 完整 SHA-256；用于拒绝旧图上的标注。 */
  readonly svgSha256: string
  /** 标注组 id；与 `annotationId` 至少给一个，或由像素邻近解析。 */
  readonly groupId?: string
  /** 标注对象 id；比 groupId 更精确。 */
  readonly annotationId?: string
  /** 提示声明的目标视图；必须与标注当前目标视图一致。 */
  readonly viewId?: string
  /** 提示声明的目标部件；必须与标注当前目标部件一致。 */
  readonly componentId?: string
  /** 目标部件上的锚点；给出时按锚点移动引线。 */
  readonly anchorId?: string
  /** surface 像素坐标；用于定位文字或生成位置提示。 */
  readonly px: PxPoint
}

/** 桥接错误。 */
export class AnnotationBridgeError extends Error {
  /** 稳定失败分类。 */
  readonly code:
    | 'stale-artifact'
    | 'target-unresolved'
    | 'scope-forbidden'
    | 'invalid-patch'

  /**
   * @param code - 稳定失败分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: AnnotationBridgeError['code'], message: string) {
    super(message)
    this.name = 'AnnotationBridgeError'
    this.code = code
  }
}

/** 桥接输入：artifact、其 PDIR-G、提示与坐标空间。 */
export type AnnotationBridgeInput = {
  readonly artifact: DrawingArtifact
  readonly geometry: PdirGeometry
  readonly hints: readonly AnnotationHint[]
  readonly space: AnnotationSpace
}

/** 提示解析后的目标；未解析时带原因。 */
type ResolvedHint =
  | { readonly ok: true; readonly annotation: Annotation; readonly op: AnnotationPatchOp }
  | { readonly ok: false; readonly unresolved: UnresolvedAnnotation }

/** 文字近似命中半径（毫米）：标注器点击文字框内时仍能解析到该标号。 */
const HINT_HIT_RADIUS_MM = 6

/**
 * 把外部标注提示转换成受限补丁。
 *
 * 每条提示单独解析；解析失败写入 `unresolved`，不伪造目标。成功项生成
 * `move-annotation`，并保持原标注的部件与视图不变。
 * @param input - artifact、PDIR-G、提示与坐标空间。
 * @returns 绑定 artifactRef 与 artifactDigest 的补丁。
 * @throws AnnotationBridgeError SVG 哈希与 artifact 不符、坐标空间非法或提示重复。
 */
export function bridgeAnnotationHints(input: AnnotationBridgeInput): AnnotationPatch {
  assertSvgHash(input.artifact, input.hints[0]?.svgSha256)
  const space = createCoordinateSpace(input.space)
  const figure = requireFigure(input.artifact.pdir, input.artifact.figureId)
  const resolved: ResolvedHint[] = []
  const seen = new Set<string>()
  for (const hint of input.hints) {
    assertHintSvgHash(input.artifact, hint)
    const entry = resolveHint(hint, figure, input.geometry, space)
    if (!entry.ok) {
      resolved.push(entry)
      continue
    }
    if (seen.has(entry.annotation.id)) {
      resolved.push({
        ok: false,
        unresolved: { markId: hint.markId, reason: 'target-ambiguous' },
      })
      continue
    }
    seen.add(entry.annotation.id)
    resolved.push(entry)
  }
  return {
    version: 1,
    artifactRef: artifactRef(input.artifact),
    artifactDigest: input.artifact.digests.artifactDigest,
    ops: resolved.flatMap(entry => entry.ok ? [entry.op] : []),
    unresolved: resolved.flatMap(entry => entry.ok ? [] : [entry.unresolved]),
  }
}

/**
 * 校验补丁与 artifact、图及 PDIR-G 的绑定和范围。
 *
 * 只接受四类操作；移动必须保持目标部件与视图不变，锚点必须属于该部件且可见；
 * 删除必须以现存标注组为单位；改名对象必须在图中登记。
 * @param patch - 待校验补丁。
 * @param artifact - 被修改的 v2 artifact。
 * @param geometry - artifact 的 PDIR-G。
 * @throws AnnotationBridgeError 补丁形状、绑定或范围不合法时。
 */
export function assertAnnotationPatch(
  patch: AnnotationPatch,
  artifact: DrawingArtifact,
  geometry: PdirGeometry,
): void {
  if (patch.artifactRef !== artifactRef(artifact)) {
    throw new AnnotationBridgeError('stale-artifact', '补丁绑定的 artifactRef 与当前 artifact 不符')
  }
  if (patch.artifactDigest !== artifact.digests.artifactDigest) {
    throw new AnnotationBridgeError('stale-artifact', '补丁绑定的 artifactDigest 与当前 artifact 不符')
  }
  const figure = requireFigure(artifact.pdir, artifact.figureId)
  const seen = new Set<string>()
  for (const op of patch.ops) {
    const key = opKey(op)
    if (seen.has(key)) {
      throw new AnnotationBridgeError('invalid-patch', `补丁包含重复操作：${key}`)
    }
    seen.add(key)
    assertOp(op, figure, geometry)
  }
}

/**
 * 把补丁应用到 PDIR-S；任何实际修改都会清除旧的语义确认。
 * @param pdir - 原案件级 PDIR-S。
 * @param figureId - 被修改的图 id。
 * @param patch - 已校验补丁。
 * @returns 新 PDIR-S；没有操作时返回原对象。
 * @throws AnnotationBridgeError 目标不存在或改名内容为空时。
 */
export function applyAnnotationPatch(
  pdir: PdirSemantic,
  figureId: FigureId,
  patch: AnnotationPatch,
): PdirSemantic {
  if (patch.ops.length === 0) return pdir
  const figure = requireFigure(pdir, figureId)
  let document = pdir.document
  let nextFigure = figure
  for (const op of patch.ops) {
    switch (op.op) {
      case 'move-annotation':
        nextFigure = moveAnnotation(nextFigure, op)
        break
      case 'relabel': {
        const component = document.components.find(candidate => candidate.id === op.componentId)
        if (component === undefined) {
          throw new AnnotationBridgeError('scope-forbidden', `部件 ${op.componentId} 不在案件 PDIR 中`)
        }
        document = {
          ...document,
          components: document.components.map(candidate =>
            candidate.id === op.componentId ? { ...candidate, name: requireText(op.name, 'relabel.name') } : candidate),
        }
        break
      }
      case 'remove-numeral':
        nextFigure = removeGroup(nextFigure, op.groupId)
        break
      case 'set-view-name':
        nextFigure = setViewName(nextFigure, op.viewId, requireText(op.name, 'set-view-name.name'))
        break
    }
  }
  const { semanticConfirmation: _confirmation, ...withoutConfirmation } = document
  return {
    document: withoutConfirmation,
    figures: pdir.figures.map(candidate => candidate.id === figureId ? nextFigure : candidate),
  }
}

/** 校验 SVG 哈希；提示未给出时跳过（调用方可能只给空提示数组）。 */
function assertSvgHash(artifact: DrawingArtifact, sha256: string | undefined): void {
  if (sha256 === undefined) return
  if (sha256 !== artifact.chain.checkedSvgSha256 && sha256 !== artifact.chain.deliveredSvgSha256) {
    throw new AnnotationBridgeError('stale-artifact', '标注所依据的 SVG 哈希与 artifact 的 checked/delivered 哈希不符')
  }
}

/** 逐条校验提示声明的 SVG 哈希。 */
function assertHintSvgHash(artifact: DrawingArtifact, hint: AnnotationHint): void {
  assertSvgHash(artifact, hint.svgSha256)
}

/** 解析一条提示；失败只返回原因，不抛错。 */
function resolveHint(
  hint: AnnotationHint,
  figure: PdirFigure,
  geometry: PdirGeometry,
  space: AnnotationCoordinateSpace,
): ResolvedHint {
  const found = findHintedAnnotation(hint, figure, geometry, space)
  if (found.kind !== 'found') {
    return {
      ok: false,
      unresolved: {
        markId: hint.markId,
        reason: found.kind === 'ambiguous' ? 'target-ambiguous' : 'group-missing',
      },
    }
  }
  const annotation = found.annotation
  const target = annotation.target
  if (target.kind === 'figure') {
    return { ok: false, unresolved: { markId: hint.markId, reason: 'anchor-unresolved' } }
  }
  if (target.kind === 'relation') {
    return { ok: false, unresolved: { markId: hint.markId, reason: 'target-ambiguous' } }
  }
  if (hint.viewId !== undefined && hint.viewId !== target.viewId) {
    return { ok: false, unresolved: { markId: hint.markId, reason: 'target-ambiguous' } }
  }
  const componentId = target.kind === 'component' ? target.componentId : undefined
  if (hint.componentId !== undefined && hint.componentId !== componentId) {
    return { ok: false, unresolved: { markId: hint.markId, reason: 'target-ambiguous' } }
  }
  if (hint.anchorId !== undefined) {
    if (componentId === undefined) {
      return { ok: false, unresolved: { markId: hint.markId, reason: 'anchor-unresolved' } }
    }
    const anchor = geometry.anchors.find(candidate => candidate.id === hint.anchorId)
    if (anchor === undefined || anchor.viewId !== target.viewId
      || anchor.componentId !== componentId) {
      return { ok: false, unresolved: { markId: hint.markId, reason: 'anchor-unresolved' } }
    }
    if (anchor.visibility !== 'visible') {
      return { ok: false, unresolved: { markId: hint.markId, reason: 'anchor-unresolved' } }
    }
    return {
      ok: true,
      annotation,
      op: {
        op: 'move-annotation',
        annotationId: annotation.id,
        to: {
          viewId: target.viewId,
          anchorId: anchor.id,
        },
      },
    }
  }
  const point = pxToMm(space, hint.px)
  return {
    ok: true,
    annotation,
    op: {
      op: 'move-annotation',
      annotationId: annotation.id,
      to: {
        viewId: target.viewId,
        positionHintMm: mmPoint(point),
      },
    },
  }
}

/** 按显式身份或像素邻近找标注的结果。 */
type HintedAnnotation =
  | { readonly kind: 'found'; readonly annotation: Annotation }
  | { readonly kind: 'missing' }
  | { readonly kind: 'ambiguous' }

/** 按显式身份或像素邻近找标注。 */
function findHintedAnnotation(
  hint: AnnotationHint,
  figure: PdirFigure,
  geometry: PdirGeometry,
  space: AnnotationCoordinateSpace,
): HintedAnnotation {
  if (hint.annotationId !== undefined) {
    const found = figure.annotations.find(candidate => candidate.id === hint.annotationId)
    return found === undefined ? { kind: 'missing' } : { kind: 'found', annotation: found }
  }
  if (hint.groupId !== undefined) {
    const matches = figure.annotations.filter(candidate => candidate.groupId === hint.groupId)
    const only = matches[0]
    if (matches.length === 0) return { kind: 'missing' }
    return matches.length === 1 && only !== undefined
      ? { kind: 'found', annotation: only }
      : { kind: 'ambiguous' }
  }
  const point = pxToMm(space, hint.px)
  // 半径内命中多个标号时不猜：标注器给出的是落点，不是身份；按最近距离挑一个
  // 会在相邻标号间静默改错目标。调用方改用 annotationId 或 groupId 精确指定。
  const candidates: Annotation[] = []
  for (const annotation of figure.annotations) {
    const text = geometry.elements.find(element =>
      element.owner.kind === 'annotation' && element.owner.id === annotation.id && element.shape.kind === 'text')
    if (text === undefined || text.shape.kind !== 'text') continue
    const distance = Math.hypot(text.shape.origin.xMm - point.xMm, text.shape.origin.yMm - point.yMm)
    if (distance <= HINT_HIT_RADIUS_MM) candidates.push(annotation)
  }
  const only = candidates[0]
  if (candidates.length === 0) return { kind: 'missing' }
  return candidates.length === 1 && only !== undefined
    ? { kind: 'found', annotation: only }
    : { kind: 'ambiguous' }
}

/** 校验单个操作；分开保留每类操作的具体拒绝原因。 */
function assertOp(op: AnnotationPatchOp, figure: PdirFigure, geometry: PdirGeometry): void {
  switch (op.op) {
    case 'move-annotation': {
      const annotation = figure.annotations.find(candidate => candidate.id === op.annotationId)
      if (annotation === undefined) {
        throw new AnnotationBridgeError('scope-forbidden', `标注 ${op.annotationId} 不在图 ${figure.id} 中`)
      }
      const target = annotation.target
      if (target.kind === 'figure' || target.kind === 'relation') {
        throw new AnnotationBridgeError('scope-forbidden', `标注 ${annotation.id} 没有可移动的部件目标`)
      }
      if (op.to.viewId !== target.viewId) {
        throw new AnnotationBridgeError('scope-forbidden', `标注 ${annotation.id} 不能改到其他视图 ${op.to.viewId}`)
      }
      if (op.to.anchorId !== undefined && op.to.positionHintMm !== undefined) {
        throw new AnnotationBridgeError('invalid-patch', '移动标注只能给出 anchorId 或 positionHintMm 之一')
      }
      if (op.to.anchorId !== undefined) {
        if (target.kind !== 'component') {
          throw new AnnotationBridgeError('scope-forbidden', `标注 ${annotation.id} 没有部件目标，不能按部件锚点移动`)
        }
        const anchor = geometry.anchors.find(candidate => candidate.id === op.to.anchorId)
        if (anchor === undefined) {
          throw new AnnotationBridgeError('scope-forbidden', `锚点 ${op.to.anchorId} 不在图的 PDIR-G 中`)
        }
        if (anchor.viewId !== target.viewId) {
          throw new AnnotationBridgeError('scope-forbidden', `锚点 ${anchor.id} 属于其他视图；跨视图不得复用`)
        }
        if (anchor.componentId !== target.componentId) {
          throw new AnnotationBridgeError('scope-forbidden', `锚点 ${anchor.id} 不属于目标部件 ${target.componentId}`)
        }
        if (anchor.visibility !== 'visible') {
          throw new AnnotationBridgeError('scope-forbidden', `锚点 ${anchor.id} 在目标视图中不可见`)
        }
      } else if (op.to.positionHintMm === undefined) {
        throw new AnnotationBridgeError('invalid-patch', '移动标注必须给出 anchorId 或 positionHintMm')
      } else {
        assertFinitePoint(op.to.positionHintMm, 'positionHintMm')
        // 位置提示就是标号落点：越出画布的坐标会在落版时被裁掉，等于把标号移丢。
        const { xMm, yMm } = op.to.positionHintMm
        if (xMm < 0 || yMm < 0 || xMm > geometry.widthMm || yMm > geometry.heightMm) {
          throw new AnnotationBridgeError(
            'invalid-patch',
            `positionHintMm 越出画布（${String(geometry.widthMm)}×${String(geometry.heightMm)} 毫米）：${String(xMm)}, ${String(yMm)}`,
          )
        }
      }
      return
    }
    case 'relabel':
      if (!figure.components.includes(op.componentId)) {
        throw new AnnotationBridgeError('scope-forbidden', `部件 ${op.componentId} 不在图 ${figure.id} 中`)
      }
      requireText(op.name, 'relabel.name')
      return
    case 'remove-numeral':
      if (!figure.annotations.some(annotation => annotation.groupId === op.groupId)) {
        throw new AnnotationBridgeError('scope-forbidden', `标注组 ${op.groupId} 不在图 ${figure.id} 中`)
      }
      return
    case 'set-view-name':
      if (!figure.views.some(view => view.id === op.viewId)) {
        throw new AnnotationBridgeError('scope-forbidden', `视图 ${op.viewId} 不在图 ${figure.id} 中`)
      }
      assertViewNameIdAvailable(figure, op.viewId)
      requireText(op.name, 'set-view-name.name')
      return
  }
}

/** 移动标注：只改目标锚点提示，保持部件与视图。 */
function moveAnnotation(figure: PdirFigure, op: Extract<AnnotationPatchOp, { op: 'move-annotation' }>): PdirFigure {
  return {
    ...figure,
    annotations: figure.annotations.map((annotation) => {
      if (annotation.id !== op.annotationId) return annotation
      const target = annotation.target
      if (target.kind === 'component') {
        const anchorId = op.to.anchorId === undefined ? undefined : brandString<AnchorId>(op.to.anchorId)
        const { anchorHintMm: _previousHint, ...withoutHint } = annotation
        return {
          ...withoutHint,
          target: {
            kind: 'component',
            viewId: target.viewId,
            componentId: target.componentId,
            // 位置提示是标号落点：它取代旧目标锚点，而不是与旧锚点同时生效。
            ...(op.to.positionHintMm !== undefined || anchorId === undefined ? {} : { anchorId }),
          },
          ...(op.to.positionHintMm === undefined ? {} : { anchorHintMm: op.to.positionHintMm }),
        }
      }
      if (target.kind === 'view' && op.to.positionHintMm !== undefined) {
        return { ...annotation, anchorHintMm: op.to.positionHintMm }
      }
      return annotation
    }),
  }
}

/** 删除一个标注组的全部标注对象。 */
function removeGroup(figure: PdirFigure, groupId: AnnotationGroupId): PdirFigure {
  return {
    ...figure,
    annotations: figure.annotations.filter(annotation => annotation.groupId !== groupId),
  }
}

/** 视图名标注 id；与编译器 `viewAnnotations` 使用同一生成规则。 */
function viewNameIdFor(figureId: FigureId, viewId: ViewId): AnnotationId {
  return brandString<AnnotationId>(`annotation:${figureId}:view-name:${viewId}`)
}

/** 拒绝生成与现有其他标注冲突的视图名标注 id。 */
function assertViewNameIdAvailable(figure: PdirFigure, viewId: ViewId): void {
  const id = viewNameIdFor(figure.id, viewId)
  const existing = figure.annotations.find(annotation => annotation.id === id)
  if (existing === undefined
    || (existing.kind === 'view-name' && existing.target.kind === 'view' && existing.target.viewId === viewId)) return
  throw new AnnotationBridgeError('invalid-patch', `视图名标注 id ${id} 已被其他标注占用`)
}

/** 改视图名；同步已有的 view-name 标注，没有时补一条。 */
function setViewName(figure: PdirFigure, viewId: ViewId, name: string): PdirFigure {
  assertViewNameIdAvailable(figure, viewId)
  const views = figure.views.map(view => view.id === viewId ? { ...view, name } : view)
  const existing = figure.annotations.find(annotation =>
    annotation.kind === 'view-name' && annotation.target.kind === 'view' && annotation.target.viewId === viewId)
  const annotations = existing !== undefined
    ? figure.annotations.map(annotation => annotation.id === existing.id ? { ...annotation, text: name } : annotation)
    : [
      ...figure.annotations,
      {
        id: viewNameIdFor(figure.id, viewId),
        groupId: brandString<AnnotationGroupId>(`annotation-group:${figure.id}:view-name:${viewId}`),
        kind: 'view-name' as const,
        target: { kind: 'view' as const, viewId },
        text: name,
        evidence: [],
      },
    ]
  return { ...figure, views, annotations }
}

/** 操作去重键。 */
function opKey(op: AnnotationPatchOp): string {
  switch (op.op) {
    case 'move-annotation':
      return `move:${op.annotationId}`
    case 'relabel':
      return `relabel:${op.componentId}`
    case 'remove-numeral':
      return `remove:${op.groupId}`
    case 'set-view-name':
      return `view:${op.viewId}`
  }
}

/** 点坐标校验。 */
function assertFinitePoint(point: Point, what: string): void {
  if (Number.isFinite(point.xMm) && Number.isFinite(point.yMm)) return
  throw new AnnotationBridgeError('invalid-patch', `${what} 必须是有限毫米坐标`)
}

/** 毫米点转 PDIR 点。 */
function mmPoint(point: MmPoint): Point {
  return { xMm: point.xMm, yMm: point.yMm }
}

/** 取非空文本。 */
function requireText(value: string, what: string): string {
  const trimmed = value.trim()
  if (trimmed === '') throw new AnnotationBridgeError('invalid-patch', `${what} 不能为空`)
  return trimmed
}

/** 取图；artifact 校验已保证存在。 */
function requireFigure(pdir: PdirSemantic, figureId: FigureId): PdirFigure {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  /* v8 ignore next -- artifact 校验已保证图存在；缺失是运行时缺陷。 */
  if (figure === undefined) throw new AnnotationBridgeError('scope-forbidden', `PDIR 中没有图 ${figureId}`)
  return figure
}
