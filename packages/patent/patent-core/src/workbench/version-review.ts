/**
 * Client-safe version-review DTO vocabulary shared by the figure engine and
 * workbench API.
 * @module @deepseek-ai/dsh-patent-core/workbench/version-review
 */

import type { CaseId, FigureId } from '../figure/pdir.ts'

/** Version-difference category. */
export type VersionReviewCategory =
  | 'layout'
  | 'numerals'
  | 'component-added'
  | 'component-removed'
  | 'component-changed'
  | 'relation-added'
  | 'relation-removed'
  | 'relation-changed'
  | 'geometry-changed'

/** Original-disclosure location found for one version difference. */
export type VersionReviewOriginalDisclosureLocation = {
  readonly found: boolean
  readonly sourceRef?: string
  readonly paragraph?: string
  readonly quote?: string
  readonly range?: { readonly start: number; readonly end: number }
}

/** One difference between two immutable figure versions. */
export type VersionReviewDifference = {
  readonly category: VersionReviewCategory
  readonly code: string
  readonly message: string
  readonly subjectKind: 'component' | 'relation' | 'geometry' | 'numeral' | 'layout'
  readonly subjectId?: string
  readonly originalValue?: string
  readonly currentValue?: string
  readonly originalDisclosure?: VersionReviewOriginalDisclosureLocation
  readonly requiresProfessionalReview: boolean
}

/** Finding for one claimed original-disclosure basis. */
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
  readonly status: 'verified' | 'stale' | 'unverified'
  readonly verified: boolean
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
