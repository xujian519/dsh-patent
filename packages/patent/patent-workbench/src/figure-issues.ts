/**
 * Builds browser-facing issue rows from recomputed figure checks.
 *
 * Every issue carries the measured value, rule source, and a location derived
 * from PDIR-S/PDIR-G. Missing geometry, deleted components, duplicate figure
 * numbers, and missing specification text are reported as explicit location
 * limits instead of being guessed.
 * @module @deepseek-ai/dsh-patent-workbench/figure-issues
 */

import { WORKBENCH_DTO_V1 } from '@deepseek-ai/dsh-patent-core'
import { resolveSpecificationParagraph } from '@deepseek-ai/dsh-patent-tools/figure/checks'
import type {
  Annotation,
  AnnotationId,
  CaseId,
  ComponentId,
  FigureCheckReport,
  FigureFinding,
  FigureId,
  FigureIssue,
  FigureIssueLocation,
  FigureSeverity,
  FigureCheckStatus,
  PdirFigure,
  PdirGeometry,
  PdirIssue,
  PdirSemantic,
  Point,
  Shape,
  ViewId,
} from '@deepseek-ai/dsh-patent-core'

/** Input needed to turn recomputed checks into workbench issues. */
export type FigureIssueBuildInput = {
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly figureNumbers: readonly number[]
  readonly semantic: PdirSemantic
  readonly geometry?: PdirGeometry
  readonly checks: {
    readonly renderCheck: FigureCheckReport
    readonly annotationCheck: FigureCheckReport
    readonly analysisComparison: FigureCheckReport
    readonly reproducibilityCheck: FigureCheckReport
    readonly evidenceCheck: FigureCheckReport
    readonly deliveryReview?: FigureCheckReport
    readonly compliance?: FigureCheckReport
  }
  readonly ruleVersion: string
  readonly specificationText?: string
}

/** Location hint assembled from a finding, issue, or message mention. */
type LocationHint = {
  readonly figureNumber?: number
  readonly numeral?: string
  readonly view?: string
  readonly paragraph?: string
  readonly componentId?: ComponentId
  readonly annotationId?: AnnotationId
  readonly message?: string
  readonly textHint?: string
}

/** Resolved location plus explicit non-locatable reason. */
type ResolvedLocation = {
  readonly location: FigureIssueLocation
  readonly locatable: boolean
  readonly locationProblem?: string
}

/**
 * Convert recomputed reports and PDIR figure issues into workbench issue rows.
 * @param input - Figure identity, PDIR, checks, and optional specification text.
 * @returns issue rows in stable report order.
 */
export function buildFigureIssues(input: FigureIssueBuildInput): FigureIssue[] {
  const figure = input.semantic.figures.find(candidate => candidate.id === input.figureId)
  const context: IssueContext = {
    input,
    ...(figure === undefined ? {} : { figure }),
    duplicateFigureNumber: input.figureNumbers.filter(number => number === input.figureNumber).length > 1,
  }
  const issues: FigureIssue[] = []
  const reports: readonly (readonly [string, FigureCheckReport | undefined])[] = [
    ['renderCheck', input.checks.renderCheck],
    ['annotationCheck', input.checks.annotationCheck],
    ['analysisComparison', input.checks.analysisComparison],
    ['reproducibilityCheck', input.checks.reproducibilityCheck],
    ['evidenceCheck', input.checks.evidenceCheck],
    ['deliveryReview', input.checks.deliveryReview],
    ['compliance', input.checks.compliance],
  ]
  for (const [reportName, report] of reports) {
    if (report === undefined) continue
    for (const finding of report.findings) {
      issues.push(issueFromFinding(context, reportName, report.status, finding))
    }
    for (const assessment of report.assessmentIssues) {
      issues.push(issueFromAssessment(context, reportName, assessment.code, assessment.message))
    }
  }
  for (const pdirIssue of figure?.issues ?? []) {
    issues.push(issueFromPdir(context, pdirIssue))
  }
  return issues
}

/** Shared state for issue construction. */
type IssueContext = {
  readonly input: FigureIssueBuildInput
  readonly figure?: PdirFigure
  readonly duplicateFigureNumber: boolean
}

/** Build one issue from a blocking/advisory finding. */
function issueFromFinding(
  context: IssueContext,
  reportName: string,
  status: FigureCheckStatus,
  finding: FigureFinding,
): FigureIssue {
  const locator = finding.locator
  const resolved = resolveLocation(context, {
    ...(locator?.figureNumber === undefined ? {} : { figureNumber: locator.figureNumber }),
    ...(locator?.numeral === undefined ? {} : { numeral: locator.numeral }),
    ...(locator?.view === undefined ? {} : { view: locator.view }),
    ...(locator?.paragraph === undefined ? {} : { paragraph: locator.paragraph }),
    message: finding.message,
  })
  const severity = finding.severity
  const measured = extractMeasurement(finding.message)
  const citation = extractCitation(finding.message)
  return {
    version: WORKBENCH_DTO_V1,
    check: finding.check === '' ? reportName : finding.check,
    severity,
    status,
    message: finding.message,
    ...(measured === undefined ? {} : { measured }),
    ruleSource: { ruleId: finding.check === '' ? reportName : finding.check, version: context.input.ruleVersion, ...(citation === undefined ? {} : { citation }) },
    location: resolved.location,
    locatable: resolved.locatable,
    ...(resolved.locationProblem === undefined ? {} : { locationProblem: resolved.locationProblem }),
  }
}

/** Build one not-assessed issue from a report's assessment gap. */
function issueFromAssessment(
  context: IssueContext,
  reportName: string,
  code: string,
  message: string,
): FigureIssue {
  const resolved = resolveLocation(context, { message })
  return {
    version: WORKBENCH_DTO_V1,
    check: reportName === 'evidenceCheck' ? 'evidence-check' : reportName,
    severity: 'manual',
    status: 'not_assessed',
    message,
    ruleSource: { ruleId: code, version: context.input.ruleVersion },
    location: resolved.location,
    locatable: resolved.locatable,
    ...(resolved.locationProblem === undefined ? {} : { locationProblem: resolved.locationProblem }),
  }
}

/** Build one issue from a compile-time PDIR issue. */
function issueFromPdir(context: IssueContext, issue: PdirIssue): FigureIssue {
  const resolved = resolveLocation(context, {
    ...(issue.componentId === undefined ? {} : { componentId: issue.componentId }),
    message: issue.message,
  })
  const severity: FigureSeverity = issue.severity === 'blocking' ? 'blocking' : 'advisory'
  const status: FigureCheckStatus = issue.severity === 'blocking' ? 'failed' : 'not_assessed'
  return {
    version: WORKBENCH_DTO_V1,
    check: issue.code,
    severity,
    status,
    message: issue.message,
    ruleSource: { ruleId: issue.code, version: context.input.ruleVersion },
    location: resolved.location,
    locatable: resolved.locatable,
    ...(resolved.locationProblem === undefined ? {} : { locationProblem: resolved.locationProblem }),
  }
}

/** Resolve one location hint into structured location fields. */
function resolveLocation(context: IssueContext, hint: LocationHint): ResolvedLocation {
  const primaryNumber = context.input.figureNumber
  const figureNumber = hint.figureNumber ?? primaryNumber
  const figureId = figureNumber === primaryNumber ? context.input.figureId : undefined
  const location: FigureIssueLocation = {
    figureNumber,
    ...(figureId === undefined ? {} : { figureId }),
    ...(hint.numeral === undefined ? {} : { numeral: hint.numeral }),
    ...(hint.view === undefined ? {} : { viewId: hint.view as ViewId }),
    ...(hint.componentId === undefined ? {} : { componentId: hint.componentId }),
    ...(hint.annotationId === undefined ? {} : { annotationId: hint.annotationId }),
  }
  if (context.duplicateFigureNumber) {
    return {
      location,
      locatable: false,
      locationProblem: '存在同号图，无法唯一定位',
    }
  }
  if (figureNumber !== primaryNumber) {
    return { location, locatable: false, locationProblem: '问题图号与当前快照不一致' }
  }
  const semantic = context.input.semantic
  const figure = context.figure
  let componentId = hint.componentId
  let annotationId = hint.annotationId
  let viewId = hint.view === undefined ? undefined : findViewId(figure, hint.view)
  if (componentId !== undefined) {
    const component = semantic.document.components.find(candidate => candidate.id === componentId)
    if (component === undefined) {
      return {
        location,
        locatable: false,
        locationProblem: '部件已删除，问题可能过期',
      }
    }
  }
  if (annotationId !== undefined && figure?.annotations.some(candidate => candidate.id === annotationId) !== true) {
    return { location, locatable: false, locationProblem: '标注已删除，问题可能过期' }
  }
  if (componentId === undefined && annotationId === undefined) {
    const numeral = hint.numeral?.trim()
    if (numeral !== undefined && numeral !== '') {
      const component = componentByNumeral(context, numeral)
      if (component !== undefined) componentId = component.id
      else {
        const annotation = annotationByText(figure, numeral)
        if (annotation !== undefined) annotationId = annotation.id
      }
    }
  }
  const mention = componentId === undefined && annotationId === undefined && viewId === undefined
    ? mentionedObject(context, hint.message ?? '')
    : undefined
  if (mention !== undefined) {
    if (mention.kind === 'component') {
      if (mention.missingFromFigure) {
        return {
          location: { ...location, componentId: mention.id },
          locatable: false,
          locationProblem: '部件已删除，问题可能过期',
        }
      }
      componentId = mention.id
    } else if (mention.kind === 'annotation') {
      annotationId = mention.id
    } else {
      viewId = mention.id
    }
  }
  if (componentId === undefined && annotationId === undefined && viewId === undefined && hint.textHint === undefined) {
    const named = namedComponent(context, hint.message ?? '')
    if (named !== undefined) componentId = named.id
  }
  if (componentId !== undefined) {
    const component = semantic.document.components.find(candidate => candidate.id === componentId)
    if (component !== undefined && figure !== undefined && !figure.components.includes(componentId)) {
      return {
        location: { ...location, componentId },
        locatable: false,
        locationProblem: '部件已删除，问题可能过期',
      }
    }
  }
  const annotation = annotationId === undefined ? undefined : figure?.annotations.find(candidate => candidate.id === annotationId)
  if (viewId === undefined && annotation !== undefined && annotation.target.kind !== 'figure') {
    viewId = annotation.target.viewId
  }
  if (viewId === undefined) viewId = findViewIdByComponent(context, componentId)
  if (viewId === undefined) viewId = figure?.views[0]?.id
  const paragraphRef = hint.paragraph ?? paragraphFromEvidence(context, componentId, annotationId, viewId)
  const specificationText = context.input.specificationText
  const resolvedParagraph = paragraphRef === undefined || specificationText === undefined
    ? undefined
    : resolveSpecificationParagraph(specificationText, paragraphRef)
  const region = regionFor(context, componentId, annotationId, viewId)
  const mergedLocation: FigureIssueLocation = {
    figureNumber,
    ...(figureId === undefined ? {} : { figureId }),
    ...(hint.numeral === undefined ? {} : { numeral: hint.numeral }),
    ...(viewId === undefined ? {} : { viewId }),
    ...(componentId === undefined ? {} : { componentId }),
    ...(annotationId === undefined ? {} : { annotationId }),
    ...(resolvedParagraph === undefined ? {} : { specParagraph: paragraphRef as string }),
    ...(region === undefined ? {} : { region }),
  }
  return {
    location: mergedLocation,
    locatable: true,
  }
}

/** Find a view id by exact id or displayed name. */
function findViewId(figure: PdirFigure | undefined, view: string): ViewId | undefined {
  if (figure === undefined) return undefined
  return figure.views.find(candidate => candidate.id === view)?.id
    ?? figure.views.find(candidate => candidate.name === view)?.id
}

/** Find a figure component by its numeral. */
function componentByNumeral(context: IssueContext, numeral: string) {
  const figure = context.figure
  if (figure === undefined) return undefined
  return context.input.semantic.document.components.find(component =>
    figure.components.includes(component.id) && component.numeral?.trim() === numeral)
}

/** Find an annotation whose text equals the numeral. */
function annotationByText(figure: PdirFigure | undefined, text: string): Annotation | undefined {
  return figure?.annotations.find(annotation => annotation.text?.trim() === text)
}

/** Find a view id from one geometry owner or the first view for a component. */
function findViewIdByComponent(context: IssueContext, componentId: ComponentId | undefined): ViewId | undefined {
  if (componentId === undefined) return undefined
  const elements = context.input.geometry?.elements ?? []
  const elementView = elements.find(element => element.owner.kind === 'component' && element.owner.id === componentId && element.viewId !== undefined)?.viewId
  if (elementView !== undefined) return elementView
  const anchorView = context.input.geometry?.anchors.find(anchor => anchor.componentId === componentId)?.viewId
  if (anchorView !== undefined) return anchorView
  return context.figure?.views[0]?.id
}

/** Find an object id or name mentioned in a diagnostic message. */
function mentionedObject(context: IssueContext, message: string):
  | { readonly kind: 'component'; readonly id: ComponentId; readonly missingFromFigure: boolean }
  | { readonly kind: 'annotation'; readonly id: AnnotationId }
  | { readonly kind: 'view'; readonly id: ViewId }
  | undefined {
  const figure = context.figure
  const semantic = context.input.semantic
  const annotations = [...(figure?.annotations ?? [])]
    .sort((left, right) => String(right.id).length - String(left.id).length)
  for (const annotation of annotations) {
    if (message.includes(String(annotation.id))) return { kind: 'annotation', id: annotation.id }
  }
  const views = [...(figure?.views ?? [])].sort((left, right) => String(right.id).length - String(left.id).length)
  for (const view of views) {
    if (message.includes(String(view.id))) return { kind: 'view', id: view.id }
  }
  const components = [...semantic.document.components]
    .sort((left, right) => String(right.id).length - String(left.id).length)
  for (const component of components) {
    if (!message.includes(String(component.id))) continue
    const inFigure = figure?.components.includes(component.id) === true
    return { kind: 'component', id: component.id, missingFromFigure: !inFigure }
  }
  return undefined
}

/** Find a figure component named verbatim in a diagnostic message. */
function namedComponent(context: IssueContext, message: string) {
  const figure = context.figure
  if (figure === undefined) return undefined
  const matches = context.input.semantic.document.components
    .filter(component => figure.components.includes(component.id)
      && component.name.trim().length > 0
      && message.includes(component.name.trim()))
    .sort((left, right) => right.name.length - left.name.length)
  return matches[0]
}

/** Pick a specification paragraph from the located object's evidence. */
function paragraphFromEvidence(
  context: IssueContext,
  componentId: ComponentId | undefined,
  annotationId: AnnotationId | undefined,
  viewId: ViewId | undefined,
): string | undefined {
  const semantic = context.input.semantic
  const figure = context.figure
  const candidates = [
    ...(componentId === undefined ? [] : semantic.document.components.filter(component => component.id === componentId)),
    ...(annotationId === undefined ? [] : (figure?.annotations ?? []).filter(annotation => annotation.id === annotationId)),
    ...(viewId === undefined ? [] : (figure?.views ?? []).filter(view => view.id === viewId)),
  ]
  for (const candidate of candidates) {
    for (const evidence of candidate.evidence) {
      if (evidence.source !== 'specification') continue
      const specificationText = context.input.specificationText
      if (specificationText !== undefined && resolveSpecificationParagraph(specificationText, evidence.paragraph) !== undefined) {
        return evidence.paragraph
      }
    }
  }
  return undefined
}

/** Compute a highlight rectangle in millimetres from PDIR-G elements or anchors. */
function regionFor(
  context: IssueContext,
  componentId: ComponentId | undefined,
  annotationId: AnnotationId | undefined,
  viewId: ViewId | undefined,
): FigureIssueLocation['region'] | undefined {
  const geometry = context.input.geometry
  if (geometry === undefined) return undefined
  const points: Point[] = []
  if (componentId !== undefined) {
    const owned = geometry.elements.filter(element =>
      element.owner.kind === 'component'
      && element.owner.id === componentId
      && (viewId === undefined || element.viewId === undefined || element.viewId === viewId))
    const visible = owned.filter(element => element.role !== 'leader' && element.role !== 'numeral')
    for (const element of visible.length > 0 ? visible : owned) points.push(...shapePoints(element.shape))
    for (const anchor of geometry.anchors) {
      if (anchor.componentId === componentId && (viewId === undefined || anchor.viewId === viewId)) points.push(anchor.point)
    }
  } else if (annotationId !== undefined) {
    const owned = geometry.elements.filter(element => element.owner.kind === 'annotation' && element.owner.id === annotationId)
    for (const element of owned) points.push(...shapePoints(element.shape))
  } else if (viewId !== undefined) {
    for (const element of geometry.elements) {
      if (element.viewId === viewId) points.push(...shapePoints(element.shape))
    }
  }
  return boundsRegion(points, geometry.widthMm, geometry.heightMm)
}

/** Convert collected points into a clamped rectangle, returning undefined when no points exist. */
function boundsRegion(points: readonly Point[], widthMm: number, heightMm: number): FigureIssueLocation['region'] | undefined {
  if (points.length === 0) return undefined
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const point of points) {
    minX = Math.min(minX, point.xMm)
    minY = Math.min(minY, point.yMm)
    maxX = Math.max(maxX, point.xMm)
    maxY = Math.max(maxY, point.yMm)
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return undefined
  const pad = 1.5
  const xMm = Math.max(0, minX - pad)
  const yMm = Math.max(0, minY - pad)
  const right = Math.min(widthMm, maxX + pad)
  const bottom = Math.min(heightMm, maxY + pad)
  return {
    xMm: roundMm(xMm),
    yMm: roundMm(yMm),
    widthMm: roundMm(Math.max(0.5, right - xMm)),
    heightMm: roundMm(Math.max(0.5, bottom - yMm)),
  }
}

/** Round millimetre coordinates for stable DTO serialization. */
function roundMm(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** Extract points describing a geometry shape for bounding boxes. */
function shapePoints(shape: Shape): Point[] {
  switch (shape.kind) {
    case 'line':
      return [shape.from, shape.to]
    case 'polyline':
      return [...shape.points]
    case 'circle':
      return [
        { xMm: shape.center.xMm - shape.radiusMm, yMm: shape.center.yMm - shape.radiusMm },
        { xMm: shape.center.xMm + shape.radiusMm, yMm: shape.center.yMm + shape.radiusMm },
      ]
    case 'text':
      return [shape.origin]
    case 'path':
    case 'raw':
      return []
    default:
      return []
  }
}

/**
 * Extract the first millimetre or degree measurement stated in a check message.
 * @param message - Check finding or assessment message.
 * @returns Measured value with unit, when the message states one.
 */
export function extractMeasurement(message: string): FigureIssue['measured'] | undefined {
  const mm = message.match(/([0-9]+(?:\.[0-9]+)?)\s*毫米/u)
  if (mm !== null) return { value: Number(mm[1]), unit: 'mm' }
  const deg = message.match(/([0-9]+(?:\.[0-9]+)?)\s*°/u)
  if (deg !== null) return { value: Number(deg[1]), unit: '°' }
  return undefined
}

/** Extract a parenthesised standard citation such as `GB/T 4457.2-2003` from a message. */
function extractCitation(message: string): string | undefined {
  const match = message.match(/（([A-Z]{2,}(?:\/T)?\s*\d+[^）]*)）/u)
  return match?.[1]?.trim()
}
