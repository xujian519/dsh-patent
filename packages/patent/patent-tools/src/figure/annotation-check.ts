/**
 * v2 标注几何检查与分析比对。
 *
 * 标注检查从 PDIR-G 的元素归属与 PDIR-S 的 `AnnotationTarget` 重算：标号文字是否
 * 真正落图、引线端点是否落在声明目标部件的材料内、目标锚点是否可见。分析比对把
 * PDIR-S 的期望标号清单与图面文字里的标号逐一对照。两项都只读 artifact 与已
 * 持久化的 PDIR-G，不信任验收记录中的 `status`。
 * @module @deepseek-ai/dsh-patent-tools/figure/annotation-check
 */

import { aggregateFigureStatus } from '@deepseek-ai/dsh-patent-core'
import type {
  Annotation,
  AnnotationCheckEntry,
  AnnotationCheckReport,
  ComponentId,
  FigureAssessmentIssue,
  FigureCheckStatus,
  FigureFinding,
  FigureId,
  FigureCheckReport,
  PdirFigure,
  PdirGeometry,
  PdirSemantic,
  Point,
  Shape,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { pointInPolygon } from './freecad-section-geometry.ts'
import { normalizeNumeral } from './numeral-token.ts'

/** 引线端点与锚点坐标的匹配容差（毫米）。 */
const ANCHOR_MATCH_MM = 0.01

/** 标注检查的输入。 */
export type AnnotationCheckInput = {
  readonly pdir: PdirSemantic
  readonly figureId: FigureId
  readonly geometry: PdirGeometry
}

/** 分析比对的输入。 */
export type AnalysisComparisonInput = AnnotationCheckInput

/** 一条标注的局部判定，合并为报告前使用。 */
type AnnotationEvaluation = {
  readonly entry: AnnotationCheckEntry
  readonly findings: readonly FigureFinding[]
  readonly issues: readonly FigureAssessmentIssue[]
}

/**
 * 重算一张图的标注几何检查。
 * @param input - PDIR-S、图 id 与 PDIR-G。
 * @returns 带逐条标注明细的四态报告；图没有标注时为 `not_applicable`。
 */
export function buildAnnotationCheck(input: AnnotationCheckInput): AnnotationCheckReport {
  const figure = requireFigure(input.pdir, input.figureId)
  if (figure.annotations.length === 0) {
    return {
      status: 'not_applicable',
      findings: [],
      assessmentIssues: [],
      annotations: [],
      summary: '本图没有标注，标注几何检查不适用。',
    }
  }
  const elements = input.geometry.elements
  const anchors = input.geometry.anchors
  const evaluations = figure.annotations.map(annotation =>
    evaluateAnnotation(annotation, figure, input.pdir, elements, anchors))
  const findings = evaluations.flatMap(evaluation => evaluation.findings)
  const assessmentIssues = evaluations.flatMap(evaluation => evaluation.issues)
  const entries = evaluations.map(evaluation => evaluation.entry)
  const failed = evaluations.filter(evaluation => evaluation.entry.status === 'failed').length
  const unassessed = evaluations.filter(evaluation => evaluation.entry.status === 'not_assessed').length
  const passed = evaluations.length - failed - unassessed
  const base = failed > 0 ? 'failed' : unassessed > 0 ? 'not_assessed' : 'passed'
  return {
    status: aggregateFigureStatus([{ check: 'annotation-check', status: base }], findings),
    findings,
    assessmentIssues,
    annotations: entries,
    summary: `标注检查：${String(evaluations.length)} 个标注，${String(passed)} 个通过、`
      + `${String(failed)} 个失败、${String(unassessed)} 个未评估。`,
  }
}

/**
 * 按期望标号与实际图面标号重算分析比对。
 *
 * 期望取 PDIR-S 图中部件的 `numeral`；实际取 PDIR-G 中归属部件或标注的文字。
 * 两侧都为空时记 `not_assessed`，避免把「没有可比对内容」当作通过。
 * @param input - PDIR-S、图 id 与 PDIR-G。
 * @returns 分析比对报告。
 */
export function buildAnalysisComparison(input: AnalysisComparisonInput): FigureCheckReport {
  const figure = requireFigure(input.pdir, input.figureId)
  const expected = new Map<string, string>()
  for (const id of figure.components) {
    const component = input.pdir.document.components.find(candidate => candidate.id === id)
    if (component === undefined || component.numeral === undefined) continue
    const numeral = normalizeNumeral(component.numeral)
    if (numeral !== undefined) expected.set(numeral, component.name)
  }
  const actual = new Set<string>()
  for (const element of input.geometry.elements) {
    if (element.shape.kind !== 'text') continue
    if (element.owner.kind !== 'component' && element.owner.kind !== 'annotation') continue
    const numeral = normalizeNumeral(element.shape.text)
    if (numeral !== undefined) actual.add(numeral)
  }
  const findings: FigureFinding[] = []
  if (expected.size === 0) {
    return {
      status: 'not_assessed',
      findings,
      assessmentIssues: [{
        code: 'not-assessed',
        check: 'analysis-comparison',
        message: 'PDIR 没有期望标号清单，无法判断图面标号是否完整或多余。',
      }],
      summary: `分析比对：期望清单为空、图面 ${String(actual.size)} 个标号，未评估。`,
    }
  }
  for (const [numeral, name] of expected) {
    if (!actual.has(numeral)) {
      findings.push({
        check: 'missing-mark',
        severity: 'blocking',
        message: `标号 ${numeral}${name === '' ? '' : `（${name}）`} 在期望中出现，但图面没有对应文字`,
        locator: { figureNumber: figure.number, numeral },
      })
    }
  }
  for (const numeral of actual) {
    if (!expected.has(numeral)) {
      findings.push({
        check: 'unexpected-mark',
        severity: 'blocking',
        message: `图面标号 ${numeral} 不在图 ${String(figure.number)} 的期望标号清单中`,
        locator: { figureNumber: figure.number, numeral },
      })
    }
  }
  return {
    status: aggregateFigureStatus(
      [{ check: 'analysis-comparison', status: findings.length > 0 ? 'failed' : 'passed' }],
      findings,
    ),
    findings: [...findings],
    assessmentIssues: [],
    summary: `分析比对：期望 ${String(expected.size)} 个标号、图面 ${String(actual.size)} 个标号，`
      + `${String(findings.length)} 条差异。`,
  }
}

/**
 * 评估一条标注的文字、引线与目标锚点。
 * @param annotation - PDIR-S 标注。
 * @param figure - 本图。
 * @param pdir - PDIR-S，用于取目标部件标号。
 * @param elements - PDIR-G 全部图元。
 * @param anchors - PDIR-G 全部锚点。
 * @returns 局部判定。
 */
function evaluateAnnotation(
  annotation: Annotation,
  figure: PdirFigure,
  pdir: PdirSemantic,
  elements: PdirGeometry['elements'],
  anchors: PdirGeometry['anchors'],
): AnnotationEvaluation {
  const target = annotation.target
  const componentId = target.kind === 'component' ? target.componentId : undefined
  const viewId = target.kind === 'figure' ? undefined : target.viewId
  const anchorId = target.kind === 'component' ? target.anchorId : undefined
  const expectedText = expectedAnnotationText(annotation, pdir)
  const owned = elements.filter(element => element.owner.kind === 'annotation' && element.owner.id === annotation.id)
  const findings: FigureFinding[] = []
  const issues: FigureAssessmentIssue[] = []
  const locator = {
    figureNumber: figure.number,
    ...(viewId === undefined ? {} : { view: viewId }),
    ...(expectedText === undefined ? {} : { numeral: expectedText }),
  }

  if (owned.length === 0) {
    issues.push({
      code: 'annotation-geometry-missing',
      check: 'annotation-check',
      message: `标注 ${annotation.id} 在 PDIR-G 中没有图元，无法核对落图结果。`,
    })
    return {
      entry: entryFor(annotation, expectedText, { componentId, viewId, anchorId }, {
        ownership: componentId === undefined ? 'not_applicable' : 'not_assessed',
        visibility: componentId === undefined ? 'not_applicable' : 'not_assessed',
        status: 'not_assessed',
      }),
      findings,
      issues,
    }
  }

  const texts = owned.filter((element): element is typeof element & { shape: Extract<Shape, { kind: 'text' }> } =>
    element.shape.kind === 'text')
  if (expectedText !== undefined) {
    if (texts.length === 0) {
      findings.push({
        check: 'annotation-text-missing',
        severity: 'blocking',
        message: `标注 ${annotation.id} 声明文字「${expectedText}」，但 PDIR-G 没有文字图元。`,
        locator,
      })
    } else if (!texts.some(element => element.shape.text === expectedText)) {
      findings.push({
        check: 'annotation-text-mismatch',
        severity: 'blocking',
        message: `标注 ${annotation.id} 声明文字「${expectedText}」，图面文字为「${texts.map(text => text.shape.text).join('、')}」。`,
        locator,
      })
    }
  }

  let ownership: AnnotationCheckEntry['targetOwnership'] = 'not_applicable'
  let visibility: AnnotationCheckEntry['targetVisibility'] = componentId === undefined ? 'not_applicable' : 'not_assessed'
  let anchorSource: AnnotationCheckEntry['anchorSource']
  const leaders = owned.filter(element => element.role === 'leader')

  if (componentId !== undefined) {
    const targetAnchors = anchors.filter(anchor =>
      anchor.componentId === componentId && (viewId === undefined || anchor.viewId === viewId))
    const declared = anchorId === undefined ? undefined : targetAnchors.find(anchor => anchor.id === anchorId)
    if (anchorId !== undefined && declared === undefined) {
      findings.push({
        check: 'annotation-anchor-missing',
        severity: 'blocking',
        message: `标注 ${annotation.id} 声明的锚点 ${anchorId} 不在图 ${String(figure.number)} 的 PDIR-G 中。`,
        locator,
      })
      ownership = 'failed'
    }
    if (declared !== undefined) {
      anchorSource = declared.source
      visibility = declared.visibility
      if (declared.visibility === 'not_assessed') {
        issues.push({
          code: 'annotation-visibility-not-assessed',
          check: 'annotation-check',
          message: `标注 ${annotation.id} 的目标锚点 ${declared.id} 可见性未评估。`,
        })
      } else if (declared.visibility === 'occluded') {
        findings.push({
          check: 'leader-target-not-visible',
          severity: 'blocking',
          message: `标注 ${annotation.id} 的目标锚点 ${declared.id} 在图 ${String(figure.number)} 中被遮挡。`,
          locator,
        })
      }
    }

    for (const leader of leaders) {
      const start = leaderStart(leader.shape)
      if (start === undefined) {
        findings.push({
          check: 'leader-geometry-invalid',
          severity: 'blocking',
          message: `标注 ${annotation.id} 的引线图元 ${leader.id} 不是线段或折线。`,
          locator,
        })
        continue
      }
      const matchedAnchor = declared ?? nearestAnchor(start, targetAnchors)
      if (matchedAnchor !== undefined) {
        anchorSource = matchedAnchor.source
        if (declared === undefined) visibility = matchedAnchor.visibility
      }
      if (matchedAnchor !== undefined && distanceMm(start, matchedAnchor.point) <= ANCHOR_MATCH_MM) {
        ownership = 'passed'
        continue
      }
      if (pointInComponent(start, componentId, elements)) {
        ownership = 'passed'
        continue
      }
      findings.push({
        check: 'leader-target-mismatch',
        severity: 'blocking',
        message: matchedAnchor === undefined
          ? `标注 ${annotation.id} 的引线端点不在目标部件 ${componentId} 的材料内。`
          : `标注 ${annotation.id} 的引线端点不在目标部件 ${componentId} 的材料内，距最近锚点 ${distanceMm(start, matchedAnchor.point).toFixed(2)} 毫米。`,
        locator,
      })
      ownership = 'failed'
    }
    if (leaders.length > 0 && declared === undefined && visibility === 'occluded') {
      findings.push({
        check: 'leader-target-not-visible',
        severity: 'blocking',
        message: `标注 ${annotation.id} 由引线端点匹配到的目标锚点在图 ${String(figure.number)} 中被遮挡。`,
        locator,
      })
    }
    if (leaders.length > 0 && visibility === 'not_assessed' && anchorId === undefined) {
      issues.push({
        code: 'annotation-anchor-unbound',
        check: 'annotation-check',
        message: `标注 ${annotation.id} 的部件目标没有可认定为引线起点的锚点，无法核对可见性。`,
      })
    }
  }

  const failed = findings.length > 0
  const unassessed = !failed && issues.length > 0
  return {
    entry: entryFor(annotation, expectedText, { componentId, viewId, anchorId }, {
      ownership,
      visibility,
      ...(anchorSource === undefined ? {} : { anchorSource }),
      status: failed ? 'failed' : unassessed ? 'not_assessed' : 'passed',
    }),
    findings,
    issues,
  }
}

/**
 * 构造逐条标注明细。
 * @param annotation - PDIR-S 标注。
 * @param target - 目标身份字段。
 * @param assessment - 归属、可见性与状态。
 * @returns 标注明细。
 */
function entryFor(
  annotation: Annotation,
  expectedText: string | undefined,
  target: {
    readonly componentId: ComponentId | undefined
    readonly viewId: ViewId | undefined
    readonly anchorId: string | undefined
  },
  assessment: {
    readonly ownership: AnnotationCheckEntry['targetOwnership']
    readonly visibility: AnnotationCheckEntry['targetVisibility']
    readonly anchorSource?: AnnotationCheckEntry['anchorSource']
    readonly status: FigureCheckStatus
  },
): AnnotationCheckEntry {
  return {
    groupId: annotation.groupId,
    annotationId: annotation.id,
    ...(expectedText === undefined ? {} : { numeral: expectedText }),
    ...(target.viewId === undefined ? {} : { viewId: target.viewId }),
    ...(target.componentId === undefined ? {} : { componentId: target.componentId }),
    ...(target.anchorId === undefined ? {} : { anchorId: target.anchorId }),
    targetOwnership: assessment.ownership,
    targetVisibility: assessment.visibility,
    ...(assessment.anchorSource === undefined ? {} : { anchorSource: assessment.anchorSource }),
    status: assessment.status,
  }
}

/**
 * 取标注的期望文字：优先使用标注自身文字，其次使用目标部件标号。
 * @param annotation - PDIR-S 标注。
 * @param pdir - PDIR-S。
 * @returns 期望文字；没有时 undefined。
 */
function expectedAnnotationText(annotation: Annotation, pdir: PdirSemantic): string | undefined {
  if (annotation.text !== undefined) return annotation.text
  const target = annotation.target
  if (target.kind !== 'component') return undefined
  return pdir.document.components.find(component => component.id === target.componentId)?.numeral
}

/**
 * 取引线的部件端起点。
 * @param shape - 图元形状。
 * @returns 起点；不是线段或折线时 undefined。
 */
function leaderStart(shape: Shape): Point | undefined {
  if (shape.kind === 'line') return shape.from
  if (shape.kind === 'polyline') return shape.points[0]
  return undefined
}

/**
 * 取与给定点最近的锚点；没有锚点时 undefined。
 * @param point - 引线起点。
 * @param anchors - 候选锚点。
 * @returns 最近锚点。
 */
function nearestAnchor(
  point: Point,
  anchors: PdirGeometry['anchors'],
): PdirGeometry['anchors'][number] | undefined {
  let nearest: PdirGeometry['anchors'][number] | undefined
  let nearestDistance = Number.POSITIVE_INFINITY
  for (const anchor of anchors) {
    const distance = distanceMm(point, anchor.point)
    if (distance < nearestDistance) {
      nearest = anchor
      nearestDistance = distance
    }
  }
  return nearest
}

/**
 * 两点距离（毫米）。
 * @param left - 左侧点。
 * @param right - 右侧点。
 * @returns 欧氏距离。
 */
function distanceMm(left: Point, right: Point): number {
  return Math.hypot(left.xMm - right.xMm, left.yMm - right.yMm)
}

/**
 * 点是否落在部件的闭合轮廓内。
 *
 * 闭合折线按多边形判定；圆按圆心距判定。PDIR-G 没有孔环标记，孔与材料共用同一
 * owner，因此这里只能确认「属于该部件的轮廓」，不能区分孔洞。
 * @param point - 待判定点。
 * @param componentId - 目标部件。
 * @param elements - PDIR-G 图元。
 * @returns 落在任一闭合轮廓内时为 true。
 */
function pointInComponent(
  point: Point,
  componentId: string,
  elements: PdirGeometry['elements'],
): boolean {
  for (const element of elements) {
    if (element.owner.kind !== 'component' || element.owner.id !== componentId) continue
    const shape = element.shape
    if (shape.kind === 'polyline' && shape.closed && shape.points.length >= 3) {
      if (pointInPolygon([point.xMm, point.yMm], shape.points.map(vertex => [vertex.xMm, vertex.yMm] as const))) {
        return true
      }
    } else if (shape.kind === 'circle') {
      if (distanceMm(point, shape.center) <= shape.radiusMm) return true
    }
  }
  return false
}

/**
 * 从 PDIR-S 取指定图。
 * @param pdir - PDIR-S。
 * @param figureId - 图 id。
 * @returns 图节点。
 * @throws Error 图不存在；调用方已校验 artifact 与 PDIR 的一致性。
 */
function requireFigure(pdir: PdirSemantic, figureId: FigureId): PdirFigure {
  const figure = pdir.figures.find(candidate => candidate.id === figureId)
  /* v8 ignore next -- artifact 校验已保证图存在；缺失是运行时缺陷。 */
  if (figure === undefined) throw new Error(`PDIR 中没有附图 ${figureId}`)
  return figure
}
