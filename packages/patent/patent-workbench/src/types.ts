/**
 * Client-safe vocabulary of the patent figure workbench Remote API.
 *
 * The versioned case, figure, patch, and approval payloads come from patent-core's
 * frozen workbench DTO; this module adds media, version, specification, and
 * revision-approval payloads that the browser renders without filesystem paths.
 * @module @deepseek-ai/dsh-patent-workbench/types
 */

import type { CaseId, FigureId } from '@deepseek-ai/dsh-patent-core/workbench-types'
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
  PdirGeometry,
  PdirSemantic,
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

/** One immutable drawing artifact version reachable under the case directory. */
export type WorkbenchFigureVersion = {
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly evidenceGrade: 'pdir'
  readonly current: boolean
}

/** One resolved specification paragraph; `found` is false when the source or locator is absent. */
export type WorkbenchSpecificationParagraph = {
  readonly version: WorkbenchDtoVersion
  readonly caseId: CaseId
  readonly paragraphRef: string
  readonly found: boolean
  readonly text?: string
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

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Workbench request failed with a stable {@link WorkbenchError}. */
    'workbench/request-failed': { readonly workbenchError: WorkbenchError }
  }
}
