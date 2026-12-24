/**
 * Pure view-model helpers for the read-only patent figure workbench.
 * @module @deepseek-ai/dsh-client-ui-patent-workbench/client/workbench-model
 */

import type {
  AnnotationGroupId,
  AnnotationId,
  AnnotationPatchOp,
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  ComponentId,
  FigureCaseSnapshot,
  FigureIssue,
  ProjectAnnotationPatchRequest,
  ProjectAnnotationPatchResult,
  ProjectCaseSummary,
  ProjectFigureCaseSnapshot,
  ProjectRef,
  ProjectRevisionApprovalRequest,
  ProjectWorkbenchCatalog,
  ProjectWorkbenchFigureMediaPayload,
  ProjectWorkbenchFigureVersion,
  ProjectWorkbenchSpecificationParagraph,
  RevisionApprovalRequest,
  ViewId,
  WorkbenchCapabilityName,
  WorkbenchError,
  WorkbenchErrorCode,
  WorkbenchFigureChecks,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from '@deepseek-ai/dsh-patent-workbench/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PatentWorkbenchKey } from './locales.ts'

/** Translate function for this plugin's namespace. */
export type WorkbenchTranslate = PropsLocale<'patentWorkbench'>['t']

/** Client error vocabulary: workbench domain codes plus transport/client failures. */
export type WorkbenchClientErrorCode = WorkbenchErrorCode | 'TIMEOUT' | 'NETWORK'

/** One client-side workbench failure. */
export type WorkbenchClientError = {
  readonly code: WorkbenchClientErrorCode
  readonly message: string
  readonly details?: WorkbenchError['details']
}

/**
 * Build a cache key for one figure resource inside one stable case.
 * @param caseId - Stable case identity; never a display title or directory path.
 * @param figureId - Stable figure resource id.
 * @returns Collision-safe cache key.
 */
export function figureResourceKey(caseId: string, figureId: string): string {
  return JSON.stringify([caseId, figureId])
}

/**
 * Build a cache key for one immutable figure version, including its semantic digest.
 * @param snapshot - Loaded immutable figure snapshot.
 * @param project - Optional explicit project selection; omitted keys the shared compatibility projection.
 * @returns Collision-safe version key.
 */
export function figureVersionKey(snapshot: FigureCaseSnapshot, project?: ProjectRef): string {
  return JSON.stringify([
    ...(project === undefined ? [] : ['project', String(project.matterId), String(project.projectId)]),
    snapshot.caseId,
    snapshot.figureId,
    snapshot.artifactRef,
    snapshot.artifactDigest,
    snapshot.svgSha256,
    snapshot.pdir.semanticDigest,
  ])
}

/**
 * Build the key for one snapshot/media load attempt.
 * @param input - Stable case, resource, optional version, and reload generations.
 * @returns Collision-safe load key.
 */
export function figureSnapshotLoadKey(input: {
  readonly caseId: string
  readonly figureId: string
  readonly artifactRef?: string
  readonly refreshKey: number
  readonly retryKey: number
  readonly requireVersionRef: boolean
  readonly project?: ProjectRef
}): string {
  return JSON.stringify([
    input.project?.matterId ?? null,
    input.project?.projectId ?? null,
    input.caseId,
    input.figureId,
    input.artifactRef ?? null,
    input.refreshKey,
    input.retryKey,
    input.requireVersionRef,
  ])
}

/** Result branch used by every injected workbench call. */
export type WorkbenchApiResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: WorkbenchClientError }

type ArgsCall<Args extends readonly unknown[], T> = (
  ...args: [...Args, AbortSignal?]
) => Promise<WorkbenchApiResult<T>>

/** Injected read-only workbench API consumed by the view. */
export type WorkbenchApi = {
  readonly listCases: ArgsCall<[], readonly CaseSummary[]>
  readonly readCaseSummary: ArgsCall<[caseId: string], CaseSummary>
  readonly listFigureVersions: ArgsCall<[caseId: string, figureId: string], readonly WorkbenchFigureVersion[]>
  readonly readFigureSnapshot: ArgsCall<[caseId: string, figureId: string], FigureCaseSnapshot>
  readonly readFigureVersionSnapshot: ArgsCall<[caseId: string, figureId: string, artifactRef: string], FigureCaseSnapshot>
  readonly readFigureMedia: ArgsCall<[caseId: string, figureId: string], WorkbenchFigureMediaPayload>
  readonly readFigureVersionMedia: ArgsCall<[caseId: string, figureId: string, artifactRef: string], WorkbenchFigureMediaPayload>
  readonly readSpecificationParagraph: ArgsCall<[caseId: string, paragraphRef: string], WorkbenchSpecificationParagraph>
  readonly applyAnnotationPatch: ArgsCall<[request: AnnotationPatchRequest], AnnotationPatchResult>
  readonly approveRevision: ArgsCall<[request: RevisionApprovalRequest], AnnotationPatchResult>
  readonly listProjects: ArgsCall<[], ProjectWorkbenchCatalog>
  readonly readProjectCaseSummary: ArgsCall<[project: ProjectRef], ProjectCaseSummary>
  readonly listProjectFigureVersions: ArgsCall<[project: ProjectRef, figureId: string], readonly ProjectWorkbenchFigureVersion[]>
  readonly readProjectFigureSnapshot: ArgsCall<[project: ProjectRef, figureId: string], ProjectFigureCaseSnapshot>
  readonly readProjectFigureVersionSnapshot: ArgsCall<
    [project: ProjectRef, figureId: string, artifactRef: string], ProjectFigureCaseSnapshot
  >
  readonly readProjectFigureMedia: ArgsCall<[project: ProjectRef, figureId: string], ProjectWorkbenchFigureMediaPayload>
  readonly readProjectFigureVersionMedia: ArgsCall<
    [project: ProjectRef, figureId: string, artifactRef: string], ProjectWorkbenchFigureMediaPayload
  >
  readonly readProjectSpecificationParagraph: ArgsCall<
    [project: ProjectRef, paragraphRef: string], ProjectWorkbenchSpecificationParagraph
  >
  readonly applyProjectAnnotationPatch: ArgsCall<
    [request: ProjectAnnotationPatchRequest], ProjectAnnotationPatchResult
  >
  readonly approveProjectRevision: ArgsCall<
    [request: ProjectRevisionApprovalRequest], ProjectAnnotationPatchResult
  >
}

/** Component type reachable through the workbench DTO without a Host import. */
export type WorkbenchComponent = FigureCaseSnapshot['pdir']['semantic']['document']['components'][number]

/** Relation type reachable through the workbench DTO without a Host import. */
export type WorkbenchRelation = FigureCaseSnapshot['pdir']['semantic']['document']['relations'][number]

/** Geometry type reachable through the workbench DTO. */
export type WorkbenchGeometry = NonNullable<FigureCaseSnapshot['pdir']['geometry']>

/** Figure node shape reachable through the workbench DTO. */
export type WorkbenchFigure = FigureCaseSnapshot['pdir']['semantic']['figures'][number]

/** View shape reachable through the workbench DTO. */
export type WorkbenchFigureView = WorkbenchFigure['views'][number]

/** One numeral annotation selectable for restricted editing. */
export type EditableAnnotation = {
  readonly id: AnnotationId
  readonly groupId: AnnotationGroupId
  readonly text: string
  readonly label: string
  readonly viewId: ViewId
  readonly componentId: ComponentId
}

/** One visible anchor target for a selected annotation. */
export type EditableAnchor = {
  readonly id: string
  readonly label: string
  readonly xMm: number
  readonly yMm: number
}

/** Feedback shown after one revision command returns. */
export type RevisionFeedback = {
  readonly status: AnnotationPatchResult['status']
  readonly artifactDigest?: string
}

/**
 * Resolve the localized edit error text key from one client error.
 * @param error - Client error returned by an apply or approval call.
 * @returns Locale key for edit feedback.
 */
export function revisionErrorKey(error: WorkbenchClientError): PatentWorkbenchKey {
  const protocolKey = protocolErrorCopyKey(error)
  if (protocolKey !== undefined) return protocolKey
  switch (error.code) {
    case 'STALE_VERSION':
      return 'edit.error.stale'
    case 'CONFLICT':
      return 'edit.error.conflict'
    case 'INVALID_ANCHOR':
      return 'edit.error.invalidAnchor'
    case 'ANCHOR_NOT_VISIBLE':
      return 'edit.error.anchorNotVisible'
    case 'EMPTY_NAME':
      return 'edit.error.emptyName'
    case 'OPERATION_NOT_ALLOWED':
      return 'edit.error.operationNotAllowed'
    case 'APPROVAL_REQUIRED':
      return 'edit.error.approvalRequired'
    case 'TIMEOUT':
      return 'error.timeout'
    case 'NETWORK':
      return 'error.network'
    default:
      return errorCopyKey(error)
  }
}

/**
 * Normalize a failed patch/approval result into a client error.
 * @param result - Structured command result with a non-success status.
 * @returns Client error suitable for localized edit feedback.
 */
export function revisionResultError(result: AnnotationPatchResult): WorkbenchClientError {
  if (result.error !== undefined) {
    return {
      code: result.error.code,
      message: result.error.message,
      ...(result.error.details === undefined ? {} : { details: result.error.details }),
    }
  }
  if (result.status === 'stale') return { code: 'STALE_VERSION', message: '' }
  if (result.status === 'conflict') return { code: 'CONFLICT', message: '' }
  return { code: 'INVALID_INPUT', message: '' }
}

/** Monotonic request id sequence for patch and approval commands. */
let revisionRequestSequence = 0

/**
 * Build one client request id accepted by the Host validation.
 * @param prefix - Short command prefix.
 * @returns Unique request id.
 */
export function nextRevisionRequestId(prefix: string): string {
  revisionRequestSequence += 1
  return `${prefix}-${Date.now().toString(36)}-${String(revisionRequestSequence)}`
}

/**
 * Build the snapshot-bound fields shared by legacy and project annotation patch requests.
 * @param snapshot - Current snapshot shown in the view.
 * @param ops - Restricted patch operations to apply.
 * @param mode - Optional patch mode; omitted uses full mode.
 * @returns Patch identity and payload fields without case or project identity.
 */
export function annotationPatchFields(
  snapshot: Pick<AnnotationPatchRequest, 'figureId' | 'artifactRef' | 'artifactDigest' | 'svgSha256'>,
  ops: readonly AnnotationPatchOp[],
  mode?: 'full' | 'narrow',
): {
  readonly figureId: AnnotationPatchRequest['figureId']
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly svgSha256: string
  readonly patch: AnnotationPatchRequest['patch']
  readonly mode?: 'full' | 'narrow'
} {
  return {
    figureId: snapshot.figureId,
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    svgSha256: snapshot.svgSha256,
    patch: {
      version: 1,
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      ops: [...ops],
      unresolved: [],
    },
    ...(mode === undefined ? {} : { mode }),
  }
}

/**
 * Build a patch request bound to the selected snapshot's immutable identity.
 * @param snapshot - Current snapshot shown in the view.
 * @param ops - Restricted patch operations to apply.
 * @param requestId - Unique command request id.
 * @param mode - Optional patch mode; defaults to full.
 * @returns Versioned patch request.
 */
export function buildAnnotationPatchRequest(
  snapshot: FigureCaseSnapshot,
  ops: readonly AnnotationPatchOp[],
  requestId: string,
  mode?: 'full' | 'narrow',
): AnnotationPatchRequest {
  return {
    version: snapshot.version,
    requestId,
    caseId: snapshot.caseId,
    ...annotationPatchFields(snapshot, ops, mode),
  }
}

/**
 * Build an approval request bound to the pending snapshot's immutable identity.
 * @param snapshot - Pending shadow snapshot shown in the view.
 * @param requestId - Unique command request id.
 * @returns Versioned approval request.
 */
export function buildRevisionApprovalRequest(
  snapshot: FigureCaseSnapshot,
  requestId: string,
): RevisionApprovalRequest {
  return {
    version: snapshot.version,
    requestId,
    caseId: snapshot.caseId,
    figureId: snapshot.figureId,
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    semanticDigest: snapshot.pdir.semanticDigest,
  }
}

/**
 * Whether the snapshot lacks a current semantic approval confirmation.
 * @param snapshot - Figure snapshot.
 * @returns True for a shadow or otherwise pending revision.
 */
export function isSnapshotAwaitingApproval(snapshot: FigureCaseSnapshot): boolean {
  return snapshot.pdir.semantic.document.semanticConfirmation === undefined
}

/**
 * List numeral annotations targeting components in the figure.
 * @param snapshot - Figure snapshot.
 * @returns Selectable annotations with localized component labels.
 */
export function editableAnnotations(snapshot: FigureCaseSnapshot): readonly EditableAnnotation[] {
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  if (figure === undefined) return []
  const result: EditableAnnotation[] = []
  for (const annotation of figure.annotations) {
    if (annotation.kind !== 'numeral' || annotation.target.kind !== 'component') continue
    const target = annotation.target
    const targetComponent = snapshot.pdir.semantic.document.components.find(candidate => candidate.id === target.componentId)
    const componentLabel = componentDisplayLabel(targetComponent)
    const numeral = annotation.text ?? ''
    const label = componentLabel === '?' ? numeral : componentLabel
    result.push({
      id: annotation.id,
      groupId: annotation.groupId,
      text: numeral,
      label,
      viewId: target.viewId,
      componentId: target.componentId,
    })
  }
  return result
}

/**
 * List visible anchors valid for one selected annotation.
 * @param snapshot - Figure snapshot with PDIR-G.
 * @param annotationId - Selected numeral annotation id.
 * @returns Visible anchors matching the annotation's view and component.
 */
export function editableAnchors(snapshot: FigureCaseSnapshot, annotationId: string): readonly EditableAnchor[] {
  const geometry = snapshot.pdir.geometry
  if (geometry === undefined) return []
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  const annotation = figure?.annotations.find(candidate => String(candidate.id) === annotationId)
  if (annotation === undefined || annotation.target.kind !== 'component') return []
  const target = annotation.target
  return geometry.anchors
    .filter(anchor => anchor.visibility === 'visible'
      && String(anchor.viewId) === String(target.viewId)
      && String(anchor.componentId) === String(target.componentId))
    .map(anchor => ({
      id: String(anchor.id),
      label: `${anchor.point.xMm.toFixed(1)} / ${anchor.point.yMm.toFixed(1)} mm`,
      xMm: anchor.point.xMm,
      yMm: anchor.point.yMm,
    }))
}

/**
 * List components included in the selected figure.
 * @param snapshot - Figure snapshot.
 * @returns Figure-scoped components in document order.
 */
export function editableComponents(snapshot: FigureCaseSnapshot): readonly WorkbenchComponent[] {
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  if (figure === undefined) return []
  const included = new Set(figure.components)
  return snapshot.pdir.semantic.document.components.filter(component => included.has(component.id))
}

/**
 * List views included in the selected figure.
 * @param snapshot - Figure snapshot.
 * @returns Figure views in declaration order.
 */
export function editableViews(snapshot: FigureCaseSnapshot): readonly WorkbenchFigureView[] {
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  return figure?.views ?? []
}

/**
 * Find the current numeral text origin for one annotation.
 * @param snapshot - Figure snapshot with PDIR-G.
 * @param annotationId - Selected numeral annotation id.
 * @returns Millimetre origin when a numeral text element exists.
 */
export function annotationPosition(
  snapshot: FigureCaseSnapshot,
  annotationId: string,
): { readonly xMm: number; readonly yMm: number } | undefined {
  const element = snapshot.pdir.geometry?.elements.find(candidate =>
    candidate.owner.kind === 'annotation'
    && String(candidate.owner.id) === annotationId
    && candidate.shape.kind === 'text')
  if (element?.shape.kind !== 'text') return undefined
  return {
    xMm: Math.round(element.shape.origin.xMm * 10) / 10,
    yMm: Math.round(element.shape.origin.yMm * 10) / 10,
  }
}

/** One component tree node in the figure-scoped PDIR-S tree. */
export type PdirTreeNode = {
  readonly component: WorkbenchComponent
  readonly children: readonly PdirTreeNode[]
}

/**
 * Map a client failure to its localized message key.
 * @param error - Client workbench failure.
 * @returns Locale dictionary key for the error copy.
 */
export function errorCopyKey(error: WorkbenchClientError): PatentWorkbenchKey {
  const protocolKey = protocolErrorCopyKey(error)
  if (protocolKey !== undefined) return protocolKey
  switch (error.code) {
    case 'TIMEOUT':
      return 'error.timeout'
    case 'NETWORK':
      return 'error.network'
    case 'CASE_NOT_FOUND':
      return 'error.caseNotFound'
    case 'FIGURE_NOT_FOUND':
      return 'error.figureNotFound'
    case 'PROJECT_REQUIRED':
      return 'error.projectRequired'
    case 'PROJECT_AMBIGUOUS':
      return 'error.projectAmbiguous'
    case 'PROJECT_NOT_FOUND':
      return 'error.projectNotFound'
    case 'INVALID_CASE_ID':
    case 'INVALID_FIGURE_ID':
    case 'PATH_NOT_ALLOWED':
    case 'CROSS_CASE_REFERENCE':
    case 'INVALID_INPUT':
    case 'INVALID_ANCHOR':
    case 'ANCHOR_NOT_VISIBLE':
    case 'EMPTY_NAME':
    case 'OPERATION_NOT_ALLOWED':
    case 'APPROVAL_REQUIRED':
      return 'error.invalidRequest'
    case 'ARTIFACT_UNREADABLE':
    case 'SVG_HASH_MISMATCH':
      return 'error.artifactCorrupt'
    case 'STALE_VERSION':
    case 'CONFLICT':
      return 'error.versionMismatch'
    default:
      return 'error.generic'
  }
}

function protocolErrorCopyKey(error: WorkbenchClientError): PatentWorkbenchKey | undefined {
  const code = error.details?.['patentCaseCode']
  if (typeof code !== 'string') return undefined
  switch (code) {
    case 'SERVICE_UNAVAILABLE':
      return 'error.serviceUnavailable'
    case 'AUTHORIZATION_DENIED':
    case 'AUTHENTICATION_REQUIRED':
      return 'error.accessDenied'
    case 'CASE_NOT_ADOPTED':
      return 'error.caseNotAdopted'
    case 'CONTENT_WAITING':
      return 'error.contentWaiting'
    case 'FORMAT_UNSUPPORTED':
      return 'error.formatUnsupported'
    case 'TOOL_NOT_ADAPTED':
      return 'error.toolNotAdapted'
    default:
      return undefined
  }
}

/**
 * Convert SVG text into a safe image data URL without inline HTML or script execution.
 * @param svgText - SVG source text.
 * @returns Data URL safe for an image element.
 */
export function svgDataUrl(svgText: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`
}

/**
 * Check whether a media payload belongs to the exact artifact version in the snapshot.
 * @param snapshot - Loaded figure snapshot.
 * @param media - Loaded media payload.
 * @returns True when artifact ref, digest, and SVG digest all match.
 */
export function mediaMatchesSnapshot(snapshot: FigureCaseSnapshot, media: WorkbenchFigureMediaPayload): boolean {
  return media.artifactRef === snapshot.artifactRef
    && media.artifactDigest === snapshot.artifactDigest
    && media.svgSha256 === snapshot.svgSha256
}

/** Percentage-position style of a highlight rectangle over the rendered SVG. */
export type HighlightBox = {
  readonly leftPercent: number
  readonly topPercent: number
  readonly widthPercent: number
  readonly heightPercent: number
}

/**
 * Convert a millimetre region into geometry-relative percentages, clamped to the canvas.
 * @param region - Issue region in millimetres.
 * @param geometry - Figure geometry with canvas dimensions.
 * @returns Percentage highlight box, or undefined for an empty or invalid region.
 */
export function highlightBox(region: NonNullable<FigureIssue['location']['region']>, geometry: WorkbenchGeometry): HighlightBox | undefined {
  if (geometry.widthMm <= 0 || geometry.heightMm <= 0) return undefined
  const left = Math.max(0, Math.min(geometry.widthMm, region.xMm))
  const top = Math.max(0, Math.min(geometry.heightMm, region.yMm))
  const right = Math.max(left, Math.min(geometry.widthMm, region.xMm + region.widthMm))
  const bottom = Math.max(top, Math.min(geometry.heightMm, region.yMm + region.heightMm))
  if (right - left <= 0 || bottom - top <= 0) return undefined
  return {
    leftPercent: (left / geometry.widthMm) * 100,
    topPercent: (top / geometry.heightMm) * 100,
    widthPercent: ((right - left) / geometry.widthMm) * 100,
    heightPercent: ((bottom - top) / geometry.heightMm) * 100,
  }
}

/**
 * Resolve the localized label key for a capability name.
 * @param name - Workbench capability name.
 * @returns Locale dictionary key.
 */
export function capabilityLabelKey(name: WorkbenchCapabilityName): PatentWorkbenchKey {
  switch (name) {
    case 'read-only':
      return 'capability.read-only'
    case 'cad-source-review-threads':
      return 'capability.cad-source-review-threads'
    case 'restricted-edit':
      return 'capability.restricted-edit'
    case 'b3-reduced-copy-review':
      return 'capability.b3-reduced-copy-review'
    case 'b4-finished-document-review':
      return 'capability.b4-finished-document-review'
    case 'd4-coverage-matrix':
      return 'capability.d4-coverage-matrix'
    case 'mechanical-structure':
      return 'capability.mechanical-structure'
    case 'mechanical-assembly':
      return 'capability.mechanical-assembly'
    case 'electronic-delivery':
      return 'capability.electronic-delivery'
    case 'native-xml-delivery':
      return 'capability.native-xml-delivery'
    default:
      return 'capability.reason.other'
  }
}

/**
 * Resolve the localized reason key for an unavailable capability.
 * @param name - Workbench capability name.
 * @returns Locale dictionary key.
 */
export function capabilityReasonKey(name: WorkbenchCapabilityName): PatentWorkbenchKey {
  switch (name) {
    case 'restricted-edit':
      return 'capability.reason.restricted-edit'
    case 'b3-reduced-copy-review':
      return 'capability.reason.b3'
    case 'b4-finished-document-review':
      return 'capability.reason.b4'
    case 'd4-coverage-matrix':
      return 'capability.reason.d4'
    case 'mechanical-structure':
      return 'capability.reason.mechanical-structure'
    case 'mechanical-assembly':
      return 'capability.reason.mechanical-assembly'
    default:
      return 'capability.reason.other'
  }
}

/** Ordered check rows rendered in the right panel. */
export const CHECK_ROWS: readonly (readonly [keyof WorkbenchFigureChecks, PatentWorkbenchKey])[] = [
  ['renderCheck', 'checks.renderCheck'],
  ['annotationCheck', 'checks.annotationCheck'],
  ['analysisComparison', 'checks.analysisComparison'],
  ['reproducibilityCheck', 'checks.reproducibilityCheck'],
  ['evidenceCheck', 'checks.evidenceCheck'],
  ['deliveryReview', 'checks.deliveryReview'],
  ['compliance', 'checks.compliance'],
]

/**
 * Resolve the localized label key for a four-state status.
 * @param status - Check status or explicit not-recorded marker.
 * @returns Locale dictionary key.
 */
export function statusLabelKey(status: FigureCaseSnapshot['checks']['renderCheck']['status'] | 'not_recorded'): PatentWorkbenchKey {
  switch (status) {
    case 'passed':
      return 'status.passed'
    case 'failed':
      return 'status.failed'
    case 'not_assessed':
      return 'status.not_assessed'
    case 'not_applicable':
      return 'status.not_applicable'
    default:
      return 'status.notRecorded'
  }
}

/**
 * Build the figure-scoped component tree from PDIR-S, keeping cycles finite.
 * @param snapshot - Figure snapshot with PDIR-S.
 * @returns Root component nodes in stable numeral order.
 */
export function pdirComponentTree(snapshot: FigureCaseSnapshot): readonly PdirTreeNode[] {
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  if (figure === undefined) return []
  const included = new Set(figure.components)
  const components = snapshot.pdir.semantic.document.components.filter(component => included.has(component.id))
  const byId = new Map(components.map(component => [component.id, component]))
  const children = new Map<string, WorkbenchComponent[]>()
  const roots: WorkbenchComponent[] = []
  for (const component of components) {
    if (component.parent !== undefined && byId.has(component.parent) && component.parent !== component.id) {
      const list = children.get(String(component.parent)) ?? []
      list.push(component)
      children.set(String(component.parent), list)
    } else {
      roots.push(component)
    }
  }
  const build = (component: WorkbenchComponent, seen: ReadonlySet<string>): PdirTreeNode => {
    const nextSeen = new Set(seen)
    nextSeen.add(String(component.id))
    const kids = (children.get(String(component.id)) ?? [])
      .filter(child => !nextSeen.has(String(child.id)))
      .sort(compareComponents)
      .map(child => build(child, nextSeen))
    return { component, children: kids }
  }
  return roots.sort(compareComponents).map(root => build(root, new Set()))
}

/**
 * List relations belonging to the snapshot's figure.
 * @param snapshot - Figure snapshot with PDIR-S.
 * @returns Relations referenced by the figure.
 */
export function pdirFigureRelations(snapshot: FigureCaseSnapshot): readonly WorkbenchRelation[] {
  const figure = snapshot.pdir.semantic.figures.find(candidate => candidate.id === snapshot.figureId)
  if (figure === undefined) return []
  const included = new Set(figure.relations)
  return snapshot.pdir.semantic.document.relations.filter(relation => included.has(relation.id))
}

/** Stable component order: numeral then name. */
function compareComponents(left: WorkbenchComponent, right: WorkbenchComponent): number {
  const leftNumeral = left.numeral ?? ''
  const rightNumeral = right.numeral ?? ''
  if (leftNumeral !== rightNumeral) return leftNumeral.localeCompare(rightNumeral, undefined, { numeric: true })
  return left.name.localeCompare(right.name)
}

/**
 * Build a display label for a relation from endpoint numerals and names.
 * @param snapshot - Figure snapshot with PDIR-S.
 * @param relation - Relation to label.
 * @returns Human-readable endpoint label.
 */
export function relationLabel(snapshot: FigureCaseSnapshot, relation: WorkbenchRelation): string {
  const source = snapshot.pdir.semantic.document.components.find(component => component.id === relation.source)
  const target = snapshot.pdir.semantic.document.components.find(component => component.id === relation.target)
  return `${componentDisplayLabel(source)} → ${componentDisplayLabel(target)} (${relation.kind})`
}

/**
 * Build a display label for one PDIR component using its numeral and name.
 * @param component - Component to label, when present.
 * @returns Numeral-prefixed name, or `?` for a missing component.
 */
export function componentDisplayLabel(component: WorkbenchComponent | undefined): string {
  if (component === undefined) return '?'
  if (component.numeral === undefined) return component.name
  return `${component.numeral} ${component.name}`.trim()
}

/**
 * Resolve the display label key for an application type.
 * @param applicationType - Case application type.
 * @returns Locale dictionary key.
 */
export function applicationLabelKey(applicationType: CaseSummary['applicationType']): PatentWorkbenchKey {
  return applicationType === 'utility_model' ? 'application.utility_model' : 'application.invention'
}

/**
 * Compute a highlight box for one PDIR component from PDIR-G geometry and anchors.
 * @param snapshot - Figure snapshot with PDIR-G.
 * @param componentId - Component identifier.
 * @returns Percentage highlight box, or undefined when geometry lacks the component.
 */
export function componentHighlightBox(snapshot: FigureCaseSnapshot, componentId: string): HighlightBox | undefined {
  const geometry = snapshot.pdir.geometry
  if (geometry === undefined) return undefined
  const points: { readonly xMm: number; readonly yMm: number }[] = []
  const owned = geometry.elements.filter(element =>
    element.owner.kind === 'component' && String(element.owner.id) === componentId)
  const visible = owned.filter(element => element.role !== 'leader' && element.role !== 'numeral')
  for (const element of visible.length > 0 ? visible : owned) points.push(...shapePoints(element.shape))
  for (const anchor of geometry.anchors) {
    if (String(anchor.componentId) === componentId) points.push(anchor.point)
  }
  if (points.length === 0) return undefined
  const bounds = points.reduce((current, point) => ({
    minX: Math.min(current.minX, point.xMm),
    minY: Math.min(current.minY, point.yMm),
    maxX: Math.max(current.maxX, point.xMm),
    maxY: Math.max(current.maxY, point.yMm),
  }), { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity })
  if (!Number.isFinite(bounds.minX) || !Number.isFinite(bounds.minY)
    || !Number.isFinite(bounds.maxX) || !Number.isFinite(bounds.maxY)) return undefined
  const pad = 1.5
  return highlightBox({
    xMm: Math.max(0, bounds.minX - pad),
    yMm: Math.max(0, bounds.minY - pad),
    widthMm: Math.max(0.5, Math.min(geometry.widthMm, bounds.maxX + pad) - Math.max(0, bounds.minX - pad)),
    heightMm: Math.max(0.5, Math.min(geometry.heightMm, bounds.maxY + pad) - Math.max(0, bounds.minY - pad)),
  }, geometry)
}

/** Extract points for a geometry shape for bounding boxes. */
function shapePoints(shape: WorkbenchGeometry['elements'][number]['shape']): { readonly xMm: number; readonly yMm: number }[] {
  if (shape.kind === 'line') return [shape.from, shape.to]
  if (shape.kind === 'polyline') return [...shape.points]
  if (shape.kind === 'text') return [shape.origin]
  if (shape.kind === 'circle') {
    const { xMm, yMm } = shape.center
    return [{ xMm: xMm - shape.radiusMm, yMm: yMm - shape.radiusMm }, { xMm: xMm + shape.radiusMm, yMm: yMm + shape.radiusMm }]
  }
  return []
}
