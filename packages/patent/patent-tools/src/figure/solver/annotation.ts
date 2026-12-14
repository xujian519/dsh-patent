/**
 * 标注补丁的再求解：复用已求解的非标注图元，只重算补丁涉及的标号与引线。
 *
 * 渲染层不得直接改 SVG；本模块接收补丁与旧 PDIR-G，在 Solver 内移动或删除
 * 标注图元，并用 `assertFigureLayout` 校验归属、视图与锚点。非标注图元按原
 * 对象复制，因此逐字节不变。
 * @module @deepseek-ai/dsh-patent-tools/figure/solver/annotation
 */

import type {
  AnnotationPatch,
  AnnotationPatchOp,
  FigureId,
  Geometry,
  GeometryAnchor,
  PdirGeometry,
  PdirSemantic,
  Point,
  Shape,
} from '@deepseek-ai/dsh-patent-core'
import { FigureSolverError } from './contracts.ts'
import { assertFigureLayout } from './validate.ts'

/** 再求解失败。 */
export class AnnotationSolveError extends Error {
  /** 稳定失败分类。 */
  readonly code: 'target-missing' | 'geometry-unsupported'

  /**
   * @param code - 稳定失败分类。
   * @param message - 面向调用方的具体原因。
   */
  constructor(code: AnnotationSolveError['code'], message: string) {
    super(message)
    this.name = 'AnnotationSolveError'
    this.code = code
  }
}

/** 再求解输入：补丁应用前后的 PDIR、旧 PDIR-G 与补丁本身。 */
export type AnnotationSolveInput = {
  /** 应用补丁前的 PDIR-S；用于保留被删除标注组的身份。 */
  readonly sourcePdir: PdirSemantic
  /** 应用补丁后的 PDIR-S；用于读取新文字与新目标。 */
  readonly pdir: PdirSemantic
  readonly figureId: FigureId
  /** 旧 PDIR-G；非标注图元原样保留。 */
  readonly base: PdirGeometry
  readonly patch: AnnotationPatch
}

/**
 * 按补丁再求解标注图元。
 * @param input - 前后 PDIR、旧 PDIR-G 与补丁。
 * @returns 新 PDIR-G；非标注图元保持同一对象与顺序。
 * @throws AnnotationSolveError 目标锚点缺失或标注图元形状不可平移时。
 * @throws FigureSolverError 再求解结果违反布局不变量时。
 */
export function solveAnnotationPatch(input: AnnotationSolveInput): PdirGeometry {
  const targetFigure = input.pdir.figures.find(candidate => candidate.id === input.figureId)
  /* v8 ignore next -- 调用方已按 artifact 校验图存在；缺失是运行时缺陷。 */
  if (targetFigure === undefined) {
    throw new FigureSolverError('figure-missing', `PDIR 中没有图 ${input.figureId}`)
  }
  const sourceFigure = input.sourcePdir.figures.find(candidate => candidate.id === input.figureId)
  /* v8 ignore next -- sourcePdir 与 pdir 来自同一 artifact；缺失是运行时缺陷。 */
  if (sourceFigure === undefined) {
    throw new FigureSolverError('figure-missing', `源 PDIR 中没有图 ${input.figureId}`)
  }
  const removed = new Set<string>()
  for (const op of input.patch.ops) {
    if (op.op !== 'remove-numeral') continue
    for (const annotation of sourceFigure.annotations) {
      if (annotation.groupId === op.groupId) removed.add(annotation.id)
    }
  }
  let elements = input.base.elements.filter(element =>
    !(element.owner.kind === 'annotation' && removed.has(element.owner.id)))
  for (const op of input.patch.ops) {
    if (op.op === 'move-annotation') {
      elements = moveAnnotationElements(elements, op, targetFigure.annotations, input.base.anchors)
    }
  }
  elements = syncAnnotationText(elements, targetFigure.annotations)
  const layout = {
    widthMm: input.base.widthMm,
    heightMm: input.base.heightMm,
    elements,
    anchors: input.base.anchors,
  }
  assertFigureLayout(targetFigure, layout)
  return { ...input.base, elements }
}

/** 移动一条标注的图元；按锚点或位置提示平移整组。 */
function moveAnnotationElements(
  elements: readonly Geometry[],
  op: Extract<AnnotationPatchOp, { op: 'move-annotation' }>,
  annotations: PdirSemantic['figures'][number]['annotations'],
  anchors: readonly GeometryAnchor[],
): Geometry[] {
  const annotation = annotations.find(candidate => candidate.id === op.annotationId)
  if (annotation === undefined) {
    throw new AnnotationSolveError('target-missing', `补丁引用的标注 ${op.annotationId} 不在新 PDIR 中`)
  }
  const owned = elements.filter(element => element.owner.kind === 'annotation' && element.owner.id === annotation.id)
  if (owned.length === 0) {
    throw new AnnotationSolveError('target-missing', `标注 ${annotation.id} 在旧 PDIR-G 中没有图元`)
  }
  const anchorId = annotation.target.kind === 'component' ? annotation.target.anchorId : undefined
  // 位置提示优先：调用方给了落点，就不再按旧锚点定位（旧记录可能仍带 anchorId）。
  const destination = op.to.positionHintMm !== undefined || anchorId === undefined
    ? undefined
    : anchors.find(candidate => candidate.id === anchorId)
  if (anchorId !== undefined && op.to.positionHintMm === undefined && destination === undefined) {
    throw new AnnotationSolveError('target-missing', `标注 ${annotation.id} 的目标锚点 ${anchorId} 不在 PDIR-G 中`)
  }
  if (destination !== undefined && destination.visibility !== 'visible') {
    throw new AnnotationSolveError('target-missing', `标注 ${annotation.id} 的目标锚点不可见`)
  }
  // 锚点移动让引线起点落到部件锚点；位置提示是标号自身的落点，以文字原点对齐。
  const origin = destination !== undefined ? placementOrigin(owned) : placementTextOrigin(owned)
  if (origin === undefined) {
    throw new AnnotationSolveError('geometry-unsupported', `标注 ${annotation.id} 的图元没有可平移的原点`)
  }
  const to = destination?.point ?? op.to.positionHintMm
  if (to === undefined) {
    throw new AnnotationSolveError('target-missing', `标注 ${annotation.id} 没有锚点或位置提示`)
  }
  const delta = { xMm: to.xMm - origin.xMm, yMm: to.yMm - origin.yMm }
  return elements.map(element =>
    element.owner.kind === 'annotation' && element.owner.id === annotation.id
      ? { ...element, shape: translateShape(element.shape, delta) }
      : element)
}

/** 位置提示是标号落点：以文字原点平移整组；没有文字时退回引线起点。 */
function placementTextOrigin(elements: readonly Geometry[]): Point | undefined {
  const text = elements.find(element => element.shape.kind === 'text')
  return text?.shape.kind === 'text' ? text.shape.origin : placementOrigin(elements)
}

/** 组内用于定位的原点：引线起点优先，否则文字原点。 */
function placementOrigin(elements: readonly Geometry[]): Point | undefined {
  const leader = elements.find(element => element.role === 'leader')
  if (leader !== undefined) {
    const start = shapeStart(leader.shape)
    if (start !== undefined) return start
  }
  const text = elements.find(element => element.shape.kind === 'text')
  return text?.shape.kind === 'text' ? text.shape.origin : undefined
}

/** 取引线起点。 */
function shapeStart(shape: Shape): Point | undefined {
  if (shape.kind === 'line') return shape.from
  if (shape.kind === 'polyline') return shape.points[0]
  return undefined
}

/** 平移一种形状；标注组只允许文字、线段与折线。 */
function translateShape(shape: Shape, delta: Point): Shape {
  switch (shape.kind) {
    case 'line':
      return {
        kind: 'line',
        from: translatePoint(shape.from, delta),
        to: translatePoint(shape.to, delta),
      }
    case 'polyline':
      return {
        ...shape,
        points: shape.points.map(point => translatePoint(point, delta)),
      }
    case 'circle':
      return { ...shape, center: translatePoint(shape.center, delta) }
    case 'text':
      return { ...shape, origin: translatePoint(shape.origin, delta) }
    case 'path':
      throw new AnnotationSolveError('geometry-unsupported', '标注图元不能是 path；请让 Solver 输出线段或文字')
    case 'raw':
      throw new AnnotationSolveError('geometry-unsupported', '标注图元不能是不透明 SVG 片段')
  }
}

/** 平移一个点。 */
function translatePoint(point: Point, delta: Point): Point {
  return { xMm: point.xMm + delta.xMm, yMm: point.yMm + delta.yMm }
}

/** 用新 PDIR 的标注文字同步标注图元的文字内容。 */
function syncAnnotationText(
  elements: readonly Geometry[],
  annotations: PdirSemantic['figures'][number]['annotations'],
): Geometry[] {
  const byId = new Map(annotations.map(annotation => [annotation.id as string, annotation]))
  return elements.map((element) => {
    if (element.owner.kind !== 'annotation') return element
    const annotation = byId.get(element.owner.id)
    if (annotation === undefined || annotation.text === undefined) return element
    if (element.shape.kind !== 'text') return element
    return element.shape.text === annotation.text
      ? element
      : { ...element, shape: { ...element.shape, text: annotation.text } }
  })
}
