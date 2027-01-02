/** PFIE 旁路能力：版本摘要、关系审查、核心摘要与隔离候选。 */

export { pfeDigests, isPfeVersionCurrent } from './digest.ts'
export { verifyPfeSupport, type PfeSupportCheck, type RejectedPfeSupport } from './support.ts'
export { parsePfeTriples, selectPfeUnits } from './model.ts'
export {
  buildPfeRelationReview,
  isPfeRelationReviewCurrent,
  requestPfeRelationReview,
  type PfeRelationReviewOptions,
  type PfeRelationReviewOutcome,
} from './relation-review.ts'
export {
  buildPfeCoreViews,
  isPfeCoreViewsCurrent,
  requestPfeCoreViews,
  type PfeCoreViewsOutcome,
} from './core-views.ts'
export {
  buildPfieCandidates,
  requestPfieCandidates,
  type PfieCandidateRequestOptions,
  type PfieCandidatesOutcome,
} from './candidates.ts'
export {
  TARGETED_EFFECTS_MODE,
  TARGETED_FEATURES_MODE,
  applyTargetedFacts,
  parseStoredTargetedFacts,
  parseTargetUnitIds,
  parseTargetedFacts,
  readTargetedFactsMode,
  type TargetedFact,
  type TargetedFactsInput,
  type TargetedFactsMode,
} from './targeted-facts.ts'
export {
  PFE_CANDIDATE_OPERATORS,
  PFE_CANDIDATE_STATUS,
  PFE_RELATION_KINDS,
  PFE_RELATION_VERDICTS,
} from './types.ts'
export {
  applyConfirmedCandidates,
  buildInsightConfirmationPayload,
  insightCandidateDigest,
  resolveConfirmedInsights,
  type ConfirmedInsightView,
  type InsightConfirmationResolution,
} from './insight-confirmation.ts'
export type {
  ConfirmedInsightEntry,
  InsightCandidateAcceptance,
  InsightCandidateInput,
  InsightCandidateInputTarget,
  InsightCandidateTarget,
  InsightConfirmationPayload,
  PFETriple,
  PfeCandidateOperator,
  PfeCandidateStatus,
  PfeCoreField,
  PfeCoreView,
  PfeDigests,
  PfeRelationCoverage,
  PfeRelationFinding,
  PfeRelationKind,
  PfeRelationReview,
  PfeRelationVerdict,
  PfeSourceQuote,
  PfieCandidate,
} from './types.ts'
