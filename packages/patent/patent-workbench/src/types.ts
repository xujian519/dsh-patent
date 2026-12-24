/**
 * Client-safe vocabulary of the patent figure workbench Remote API.
 *
 * The versioned case, figure, patch, and approval payloads come from patent-core's
 * frozen workbench DTO; this module adds media, version, specification, and
 * revision-approval payloads that the browser renders without filesystem paths.
 * @module @deepseek-ai/dsh-patent-workbench/types
 */

import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  ApplicationType,
  CadGeometryFact,
  CadGeometryObservation,
  CadReviewThread,
  CaseId,
  CaseSummary,
  FigureCaseSnapshot,
  FigureId,
  ProjectId,
  ProjectRef,
  SourceContentRef,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import type {
  WorkbenchDtoVersion,
  WorkbenchError,
} from '@deepseek-ai/dsh-patent-core/workbench-types'

export type {
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  AnnotationPatch,
  AnnotationPatchOp,
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  ComponentId,
  FigureCaseSnapshot,
  FigureIssue,
  FigureIssueLocation,
  MatterId,
  PdirGeometry,
  PdirSemantic,
  ProjectId,
  ProjectRef,
  RelationId,
  ViewId,
  WorkbenchCapability,
  WorkbenchCapabilityName,
  WorkbenchCurrentVersion,
  WorkbenchDtoVersion,
  WorkbenchError,
  WorkbenchErrorCode,
  WorkbenchFigureChecks,
  WorkbenchFigureMedia,
  WorkbenchSourceDigest,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import type { ComponentId, RelationId, ViewId } from '@deepseek-ai/dsh-patent-core/workbench-types'

/** Case summary read through an explicit project selection. */
export type ProjectCaseSummary = CaseSummary & {
  readonly projectId: ProjectId
}

/** Figure snapshot bound to one explicit project selection. */
export type ProjectFigureCaseSnapshot = FigureCaseSnapshot & {
  readonly projectId: ProjectId
}

/** One explicitly selectable managed project exposed to the workbench UI. */
export type ProjectWorkbenchOption = {
  readonly ref: ProjectRef
  readonly title?: string
  readonly applicationType?: ApplicationType
}

/** Managed project choices available to the current caller; unsupported hosts return an empty legacy catalog. */
export type ProjectWorkbenchCatalog = {
  readonly supported: boolean
  readonly projects: readonly ProjectWorkbenchOption[]
}

/** Restricted annotation patch bound to one explicit matter and project. */
export type ProjectAnnotationPatchRequest = Omit<AnnotationPatchRequest, 'caseId'> & {
  readonly project: ProjectRef
}

/** Project-scoped patch result with a snapshot carrying the same project identity. */
export type ProjectAnnotationPatchResult = Omit<AnnotationPatchResult, 'snapshot'> & {
  readonly projectId: ProjectId
  readonly snapshot?: ProjectFigureCaseSnapshot
}

/** SVG media of one immutable figure version; bytes equal the artifact delivery chain hash. */
export type WorkbenchFigureMediaPayload = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly svgSha256: string
  readonly mediaType: 'image/svg+xml'
  readonly svgText: string
  readonly bytes: number
}

/** SVG media bound to one explicit project selection. */
export type ProjectWorkbenchFigureMediaPayload = WorkbenchFigureMediaPayload & {
  readonly projectId: ProjectId
}

/** One immutable drawing artifact version reachable under the case directory. */
export type WorkbenchFigureVersion = {
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly evidenceGrade: 'pdir'
  readonly current: boolean
}

/** Immutable figure version read through an explicit project selection. */
export type ProjectWorkbenchFigureVersion = WorkbenchFigureVersion & {
  readonly projectId: ProjectId
}

/** One resolved specification paragraph; `found` is false when the source or locator is absent. */
export type WorkbenchSpecificationParagraph = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly paragraphRef: string
  readonly found: boolean
  readonly text?: string
}

/** Specification paragraph resolved through an explicit project selection. */
export type ProjectWorkbenchSpecificationParagraph = WorkbenchSpecificationParagraph & {
  readonly projectId: ProjectId
}

/** A claimed original-disclosure quote supplied with a version review request. */
export type VersionReviewClaimedOriginalInput = {
  readonly subject: 'component' | 'relation'
  readonly id: string
  readonly quote: string
}

/** An old receipt whose binding is checked against the current version. */
export type VersionReviewPreviousReceiptInput = {
  readonly receiptRef: string
  readonly scope?: string
  readonly semanticDigest?: string
  readonly artifactDigest?: string
}

/** Version review request comparing two immutable figure artifacts. */
export type FigureVersionReviewRequest = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly figureId: FigureId
  /** Original filing-date version artifact ref (`drawing_artifact@<sha256>`). */
  readonly originalRef: string
  /** Current or historical comparison ref; omitted means the current version. */
  readonly currentRef?: string
  /** Claimed original-disclosure quotes to verify against the original specification. */
  readonly claimedOriginal?: readonly VersionReviewClaimedOriginalInput[]
  /** Old receipt to test; omitted checks the original artifact's semantic confirmation. */
  readonly previousReceipt?: VersionReviewPreviousReceiptInput
}

/** Version review request bound to one explicit project selection. */
export type ProjectFigureVersionReviewRequest = {
  readonly version: WorkbenchDtoVersion
  readonly project: ProjectRef
  readonly figureId: FigureId
  readonly originalRef: string
  readonly currentRef?: string
  readonly claimedOriginal?: readonly VersionReviewClaimedOriginalInput[]
  readonly previousReceipt?: VersionReviewPreviousReceiptInput
}

/** Original disclosure location found for a version difference. */
export type VersionReviewOriginalDisclosureLocation = {
  readonly found: boolean
  readonly sourceRef?: string
  readonly paragraph?: string
  readonly quote?: string
  readonly range?: { readonly start: number; readonly end: number }
}

/** One difference between two immutable figure versions. */
export type VersionReviewDifference = {
  readonly category:
    | 'layout'
    | 'numerals'
    | 'component-added'
    | 'component-removed'
    | 'component-changed'
    | 'relation-added'
    | 'relation-removed'
    | 'relation-changed'
    | 'geometry-changed'
  readonly code: string
  readonly message: string
  readonly subjectKind: 'component' | 'relation' | 'geometry' | 'numeral' | 'layout'
  readonly subjectId?: string
  readonly originalValue?: string
  readonly currentValue?: string
  readonly originalDisclosure?: VersionReviewOriginalDisclosureLocation
  readonly requiresProfessionalReview: boolean
}

/** Verification result for a claimed original-disclosure basis. */
export type VersionReviewClaimedOriginalFinding = {
  readonly subject: 'component' | 'relation'
  readonly id: string
  readonly quote: string
  readonly status: 'located' | 'not-found' | 'unverified'
  readonly location?: VersionReviewOriginalDisclosureLocation
  readonly message: string
}

/** Whether an old receipt can approve the current version. */
export type VersionReviewPreviousReceipt = {
  readonly receiptRef: string
  readonly status: 'valid' | 'stale'
  readonly boundToCurrent: boolean
  readonly reason: string
}

/** Version summary pinned to one immutable artifact. */
export type VersionReviewSummary = {
  readonly artifactRef?: string
  readonly artifactDigest: string
  readonly semanticDigest: string
  readonly svgSha256?: string
}

/** Side-by-side version and correction review result. */
export type FigureVersionReviewResult = {
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly original: VersionReviewSummary
  readonly current: VersionReviewSummary
  readonly differences: readonly VersionReviewDifference[]
  readonly claimedOriginalFindings: readonly VersionReviewClaimedOriginalFinding[]
  readonly previousReceipt?: VersionReviewPreviousReceipt
  readonly technicalChanged: boolean
  readonly layoutOnly: boolean
  readonly requiresProfessionalReview: boolean
  readonly status: 'unchanged' | 'layout-only' | 'requires-professional-review' | 'contradiction'
  readonly summary: string
}

/** Version review result carrying the selected project identity. */
export type ProjectFigureVersionReviewResult = FigureVersionReviewResult & {
  readonly projectId: ProjectId
}

/** Coverage-matrix feature input accepted by the workbench API. */
export type FigureCoverageFeature = {
  readonly claimId: string
  readonly feature: string
  readonly figureNeeded?: boolean
  readonly refNumbers?: readonly string[]
  readonly relation?: {
    readonly source: string
    readonly target: string
    readonly kind?: string
    readonly direction?: 'directed' | 'undirected'
  }
  readonly geometryFactRefs?: readonly SourceContentRef[]
}

/** Resolved immutable geometry fact supplied alongside a feature's reference. */
export type FigureCoverageGeometryFact = {
  readonly ref: SourceContentRef
  readonly fact: CadGeometryFact
}

/** Geometry fact observation summary returned on one coverage row. */
export type FigureCoverageGeometryFactSummary = {
  readonly ref: SourceContentRef
  readonly factSha256: string
  readonly kind?: CadGeometryFact['kind']
  readonly observation: CadGeometryObservation
  readonly providerId?: string
}

/** Customer-drawing original region input accepted by the workbench API. */
export type FigureCoverageOriginalRegion = {
  readonly figureNumber: number
  readonly componentRef?: string
  readonly region: {
    readonly xMm: number
    readonly yMm: number
    readonly widthMm: number
    readonly heightMm: number
  }
  readonly confirmed: boolean
  readonly sourceQuote?: string
}

/** Request to build the technical-feature coverage matrix for one figure. */
export type FigureCoverageMatrixRequest = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly features: readonly FigureCoverageFeature[]
  readonly customerFigureNumbers?: readonly number[]
  readonly originalRegions?: readonly FigureCoverageOriginalRegion[]
  readonly geometryFacts?: readonly FigureCoverageGeometryFact[]
}

/** Coverage-matrix request bound to one explicit project selection. */
export type ProjectFigureCoverageMatrixRequest = {
  readonly version: WorkbenchDtoVersion
  readonly project: ProjectRef
  readonly figureId: FigureId
  readonly features: readonly FigureCoverageFeature[]
  readonly customerFigureNumbers?: readonly number[]
  readonly originalRegions?: readonly FigureCoverageOriginalRegion[]
  readonly geometryFacts?: readonly FigureCoverageGeometryFact[]
}

/** One issue reported by the coverage matrix. */
export type FigureCoverageIssue = {
  readonly code: string
  readonly severity: 'blocking' | 'advisory'
  readonly message: string
}

/** One row of the coverage matrix. */
export type FigureCoverageRow = {
  readonly claimId: string
  readonly feature: string
  readonly status: 'no_figure_needed' | 'shown' | 'text_only' | 'pending_verification' | 'contradiction'
  readonly reason: string
  readonly specification?: { readonly paragraph: string; readonly quote: string }
  readonly figures: readonly {
    readonly figureNumber: number
    readonly figureId: FigureId
    readonly viewIds: readonly ViewId[]
    readonly components: readonly ComponentId[]
    readonly relations: readonly RelationId[]
  }[]
  readonly evidence: readonly {
    readonly objectKind: 'component' | 'relation' | 'view'
    readonly objectId: string
    readonly source: string
    readonly quote: string
    readonly paragraph?: string
    readonly locator?: string
  }[]
  readonly originalRegions?: readonly FigureCoverageOriginalRegion[]
  readonly geometryFacts?: readonly FigureCoverageGeometryFactSummary[]
  readonly issues: readonly FigureCoverageIssue[]
}

/** Technical-feature coverage matrix returned by the workbench. */
export type FigureCoverageMatrixResult = {
  readonly caseId: CaseId
  readonly rows: readonly FigureCoverageRow[]
  readonly counts: Readonly<Record<
    'no_figure_needed' | 'shown' | 'text_only' | 'pending_verification' | 'contradiction',
    number
  >>
  readonly degraded: readonly string[]
  readonly complete: boolean
  readonly summary: string
}

/** Coverage-matrix result carrying the selected project identity. */
export type ProjectFigureCoverageMatrixResult = FigureCoverageMatrixResult & {
  readonly projectId: ProjectId
}

/** Read-only CAD review-thread request for one current figure. */
export type CadSourceReviewThreadsRequest = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly figureId: FigureId
}

/** Project-scoped CAD review-thread request. */
export type ProjectCadSourceReviewThreadsRequest = {
  readonly version: WorkbenchDtoVersion
  readonly project: ProjectRef
  readonly figureId: FigureId
}

/** One projected review location in PDIR shared millimetres. */
export type CadSourceReviewProjectionView = {
  readonly viewId: ViewId
  readonly viewName?: string
  readonly pointSharedMm?: { readonly xMm: number; readonly yMm: number }
  readonly visibility: 'visible' | 'occluded' | 'not_assessed'
  readonly coordinateSpace: 'pdir-shared-mm' | 'unlocalized'
  readonly canvasConversion: 'not-required' | 'view-offset-applied' | 'offset-required' | 'unavailable'
  readonly reason?: string
}

/** Projected thread locations for one figure. */
export type CadSourceReviewProjection = {
  readonly threadId: string
  readonly componentId: string
  readonly ruleId: string
  readonly views: readonly CadSourceReviewProjectionView[]
  readonly unlocatedReason?: 'component-not-in-pdir' | 'component-anchor-missing'
}

/** One immutable review-thread version with current source/mapping status and figure projection. */
export type CadSourceReviewThreadView = {
  readonly ref: string
  readonly thread: CadReviewThread
  readonly sourceStatus: 'current' | 'stale' | 'not_assessed'
  readonly mappingStatus: 'current' | 'stale' | 'not_applicable' | 'not_assessed'
  readonly invalidatedScopes: readonly string[]
  readonly projections: readonly CadSourceReviewProjection[]
}

/** Read-only CAD review-thread list for one current figure. */
export type CadSourceReviewThreadsResult = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly threads: readonly CadSourceReviewThreadView[]
}

/** Project-scoped review-thread result carrying the selected project identity. */
export type ProjectCadSourceReviewThreadsResult = CadSourceReviewThreadsResult & {
  readonly projectId: ProjectId
}

/** Restricted revision approval request bound to one pending immutable artifact. */
export type RevisionApprovalRequest = {
  readonly version: WorkbenchDtoVersion
  readonly requestId: string
  readonly caseId: CaseId
  readonly figureId: FigureId
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly semanticDigest: string
  /** Reviewer display name recorded in the issued receipt; defaults to `workbench`. */
  readonly reviewer?: string
}

/** Restricted revision approval bound to one explicit matter and project. */
export type ProjectRevisionApprovalRequest = Omit<RevisionApprovalRequest, 'caseId'> & {
  readonly project: ProjectRef
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Workbench request failed with a stable {@link WorkbenchError}. */
    'workbench/request-failed': { readonly workbenchError: WorkbenchError }
  }
}
