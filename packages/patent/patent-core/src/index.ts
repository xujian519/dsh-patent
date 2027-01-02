/**
 * Pure TypeScript library (no ctx dependency) holding the patent-domain engines
 * ported from Sati: the atoms StageProvider/StageHandler vocabulary, the
 * ModelPort LLM adapter, the constitutional rule protocol types + text
 * utilities, the dual-track checker rule engine, the problem atomization
 * checks, the evidence closed-loop ledger/engine, the structured reasoning
 * primitives, the claim-chart engine, the claim-drafting self-checks (claim unity
 * and the claim-to-embodiment coverage matrix), the quote-anchor verifier for
 * model-authored specification excerpts, the controlled draft model
 * (SpecDraft/TemplateDraft) with its validators for the patent deliverable tools,
 * and the IPC classifier. Host and persistence adapters (session cwd, case
 * paths, JSON stores, claim-chart persistence, evidence-rule loading, IPC
 * standards lookup) live in `@deepseek-ai/dsh-patent-core-host`.
 * @module @deepseek-ai/dsh-patent-core
 */

// Patent-domain model port contract + adapter.
export type {
  ChartSourcePolicy,
  ChartSourcePolicyResult,
  ChartSourceReadResult,
  PatentModelEvent,
  PatentModelPort,
  PatentModelRequest,
  PatentModelUsage,
  StageChartSourcePort,
  StageClaimChartStore,
  StageProvider,
} from './types.ts'
export { collectPortText, createLlmModelPort } from './model-port.ts'

// LLM JSON tolerant parsing + the shared JSON-value narrowing guards.
export {
  asJsonArray,
  asJsonRecord,
  isFiniteNumber,
  isJsonRecord,
  isNonEmptyStringArray,
  isNonNegativeInteger,
  readJsonNumber,
  readJsonString,
  readNonEmptyString,
  readOptionalNonEmptyString,
  tryParseJson,
} from './llm-json.ts'

// Controlled draft model + validation: the model submits structured drafts
// (no HTML); converters generate headings and tables from the structure.
export {
  SPEC_DRAFT_SCHEMA,
  SPEC_PART_HEADINGS,
  SPEC_PART_ORDER,
  TEMPLATE_DRAFT_SCHEMA,
  findRawMarkup,
  formatTableCaption,
  numberedFigureDescriptions,
  specPartOfHeading,
  validateSpecDraft,
  validateTemplateDraft,
  draftTextsChars,
  draftTextsDigest,
  filingTextsFromDraft,
} from './draft/index.ts'
export type { RawMarkupFinding } from './draft/index.ts'
export { DraftValidationError } from './draft/index.ts'
export { sectionBodies } from './draft/index.ts'
/** @public element type of the imported sectionBodies reader; expires 2027-06-30 */
export type { SpecSectionBody } from './draft/index.ts'
export type { FilingTexts } from './draft/index.ts'
export type {
  DraftBlock,
  DraftGroundItem,
  SpecDraft,
  SpecPartId,
  TemplateDraft,
  TemplateDraftSchema,
  TemplateDraftSection,
  TemplateFieldSlot,
  TemplateSectionSlot,
} from './draft/index.ts'

// Prompt-injection isolation and per-stage writing-mode injection for LLM prompts.
export { dataBlock, withStageWritingSkills } from './prompt-hygiene.ts'

// Constitutional rule engine protocol types + text utilities.
export type {
  CitationAnalysisCheck,
  ConstitutionalRule,
  EmptySectionCheck,
  KeywordBlocklistCheck,
  LoadedRuleSet,
  PatternAnalysisCheck,
  QuoteRepetitionCheck,
  RuleAction,
  RuleCheck,
  RuleCheckType,
  RuleValidity,
  RuleEvaluation,
  RuleOutputGate,
  RuleOutputGateResult,
  RuleSet,
  RuleSetValidationIssue,
  RuleSeverity,
  RuleViolation,
  SentenceRepetitionCheck,
  StructuralAnalysisCheck,
  SynonymRequirement,
} from './rule/types.ts'
export {
  hasNegationContext,
  locateMatch,
  locationAt,
} from './rule/text-utils.ts'

// Deterministic work-product evaluation shared by the `patent_eval` tool and the
// patent-teams worker-output gate, plus the anti-slop engine behind its report
// mode. Keeping both here is what lets the team service depend on the library
// instead of the model-tool package.
export {
  ABSOLUTE_PHRASES,
  analyzeSlop,
  evaluatePatentContent,
  SLOP_PASS_LINE,
  visibleChars,
} from './quality/index.ts'
export type {
  PatentEvalDimension,
  PatentEvalMode,
  PatentEvalOutput,
  SlopAnalysis,
} from './quality/index.ts'

// Statute-citation machinery lives in dsh-law-core. This entry re-exports only
// the names a patent package imports.
export {
  ARTICLE_NUMBER_SOURCE,
  articleCitationFocus,
  CITATION_FINDING_DECISION_PROPERTIES,
  citationFindingSchema,
  citationInputProblem,
  citationReportLines,
  citationVerifyReport,
  citationVerifyToolOptions,
  countCitationDecisions,
  createOverlapIndex,
  decideArticleCitation,
  dedupeReferenceCandidates,
  expandReferenceCandidates,
  findCompetingEntries,
  formatArticleCitation,
  formatCitationNumber,
  formatCnNumber,
  formatPercent,
  missingIndexReason,
  narrowed,
  normalizeCitationText,
  parseCnNumber,
  PROPOSITION_SUPPORT_DEFAULT,
  readArticleContinuations,
  readStatuteArticleCandidates,
  renderCitationDecisionRows,
  resolveCitationDecisionPolicy,
  resolveSupportThreshold,
  scanUnrecognizedReferenceCandidates,
  STATUTE_ARTICLE_SUFFIX,
  stripBookMarks,
  supportMismatchReason,
  textOverlap,
  topicOverlap,
  transcribedText,
  trimPunctuation,
  truncateProposition,
  UNRECOGNIZED_ARTICLE_TOKEN_SOURCE,
} from '@deepseek-ai/dsh-law-core'
export type {
  ComparableEntry,
  DecisionArticle,
  OverlapIndex,
  StatuteGroups,
  UnrecognizedReferenceSummary,
  UnrecognizedReportSummary,
} from '@deepseek-ai/dsh-law-core'

// Atoms: the StageProvider/StageHandler vocabulary and the builtin handlers.
export type {
  Atom,
  AtomCategory,
  PipelineState,
  StageExecuteInput,
  StageHandler,
  GroundProgram,
} from './atoms/index.ts'
export {
  APPROVAL_GRANTED_KEY,
  APPROVAL_GRANTED_OUTPUT,
  ApprovalGateHandler,
  AtomRegistry,
  ClaimChartHandler,
  DEGRADED_CODE_KEY,
  DEGRADED_ERROR_KEY,
  DEGRADED_RETRYABLE_KEY,
  REVISION_SIGNALS_KEY,
  ExtractHandler,
  InterruptStageError,
  LookupStageHandler,
  StageCancelledError,
  StageHandlerRegistry,
  EnablementReportHandler,
  ClaimBreadthHandler,
  AdversaryModelHandler,
  OaParseHandler,
  ResponsePlanHandler,
  degraded,
  extractAtom,
  globalAtomRegistry,
  globalStageHandlerRegistry,
  isApprovalGateHandler,
  isInterruptStageError,
  isStageCancelledError,
  registerBuiltinAtoms,
} from './atoms/index.ts'

// LLM stage helpers: the provider check / call / JSON-fallback skeleton shared by
// every model-backed handler. Exported so a downstream package (e.g. patent-tools'
// `tighten`) can implement a model stage with the same cancel and retry semantics
// instead of re-deriving them.
export { callLlm, parseLlmJson, requireLlm } from './atoms/handlers/builtin/llm.ts'

// PFIE sidecar model requests consumed by the optional patent-tools review tools.
export { parsePfeTriples } from './pfie/model.ts'
export { requestPfeRelationReview } from './pfie/relation-review.ts'
export { requestPfeCoreViews } from './pfie/core-views.ts'
export {
  evaluatePfeRelationPilot,
  parsePfePilotSheetInput,
  parsePfePilotInput,
  renderPfePilotReviewSheet,
  renderPfeRelationPilotEvaluation,
} from './pfie/evaluation.ts'
export { requestPfieCandidates } from './pfie/candidates.ts'
export {
  applyConfirmedCandidates,
  buildInsightConfirmationPayload,
} from './pfie/insight-confirmation.ts'
export type {
  InsightCandidateInput,
  InsightCandidateInputTarget,
  InsightConfirmationPayload,
  PFETriple,
  PfeCoreField,
} from './pfie/types.ts'

// Claim-chart engine (element validation / mapping / gap / pin-cite / rendering).
export type {
  InvalidityConclusion,
  ChartMode,
  ChartTarget,
  ClaimChart,
  GapKind,
  // patent-tools invalidity JSON readback consumes these protocol types.
  ClaimAlternative,
  ClaimNoveltyCoverage,
  ClaimRefIssue,
  DependentClaimPathIssue,
} from './claim-chart/index.ts'
export {
  CHART_MODES,
  CLAIM_TYPES,
  DRAFT_NOTICE,
  ELEMENT_KINDS,
  GAP_KINDS,
  MAPPINGS,
  TARGET_KINDS,
  deriveClaimRefs,
  renderChartMarkdown,
  renderInvalidityConclusion,
  splitClaimSegments,
} from './claim-chart/index.ts'

// Claim-drafting self-checks: claim unity (A31.1) and the claim-to-embodiment coverage matrix.
export type { UnityClaim } from './claim-coverage/index.ts'
export {
  checkClaimUnity,
  checkEmbodimentCoverage,
} from './claim-coverage/index.ts'

// Deterministic claim drafting: feature table → independent claim → dependent
// tree, plus formal validation. Shared by the workflow atom and the tool layer.
export type {
  TechDomain,
  PatentType,
  ClaimSubject,
  SubjectClaimGroup,
  DependentClaimNode,
  DraftClaimsInput,
  DraftedClaim,
  ClaimViolation,
  DraftClaimsOutput,
} from './claim-draft/index.ts'
export {
  CLAIM_SOURCE_EXCLUSIVE_MESSAGE,
  DOMAIN_KEYWORDS,
  PARENT_SCHEMA,
  draftClaims,
  inferClaimSubjects,
  renderParents,
  resolveDomain,
  validateClaims,
} from './claim-draft/index.ts'

export {
  extractHeadingSection,
  extractTechnicalSolution,
  resolveInventionTitle,
} from './disclosure-text.ts'

// Claim-set formal lint: numbering, references, antecedent basis, subject names, wording.
export type {
  ClaimLintFinding,
  ClaimLintReport,
} from './claim-lint/index.ts'
export {
  CHARACTERIZING_MARKER_RE,
  lintClaimText,
  matchClaimHeading,
  parseClaimDocument,
  parseClaimHeadingNumber,
  parseClaimReferenceRange,
  parseSafeClaimNumber,
} from './claim-lint/index.ts'

// Claim-set diff across response rounds: added / removed / amended / renumbered / unchanged.
export {
  diffClaims,
  formatClaimDiffReport,
} from './claim-diff/index.ts'
export type { ClaimDiffReport } from './claim-diff/index.ts'

// Claim-section extraction shared by the amendment-basis atom and the response
// benchmark runner; the heading grammar lives in amendment-basis-text.ts and
// stays re-exported from the atom's module.
export {
  extractClaimsSection,
} from './atoms/handlers/builtin/amendment-basis.ts'

// Search coverage: four deterministic dimensions over one or more search rounds.
/** @public search-coverage API documented in the v0.2.3-alpha.3 patent-search-coverage guide; expires 2027-06-30 */
export {
  SEARCH_DIMENSIONS,
  assessCoverage,
  formatSearchCoverage,
} from './search/coverage.ts'
/** @public report and round types of the documented search-coverage API; expires 2027-06-30 */
export type {
  SearchCoverageReport,
  SearchCoverageRound,
  SearchDimension,
} from './search/coverage.ts'

// Quote anchoring: model-authored specification excerpts must occur in the
// source; the result carries the hit interval in original-text coordinates.
export { locateQuote } from './anchor/index.ts'
export type { AnchorReason } from './anchor/index.ts'

// Adversary model + review: opposing-examiner evaluation of plans and final drafts.
// `adversary/index.ts` owns the runtime values; the package root republishes only
// the one its API needs, so that module stays the single runtime entry.
export type { AdversaryDispute } from './adversary/index.ts'
export {
  GROUND_TO_STATUTE,
} from './adversary/index.ts'

// Draft-chain review: examiner-perspective disputes over the drafted specification
// and claims, with strict quote anchoring and per-category rewind routes. The
// cross-rewind ledger key and its record types are published so a stage handler
// registered in another package reads the same record instead of restating the key.
export { REVISION_LEDGER_ROUNDS_KEY } from './draft-review/findings.ts'
export type { DraftReviewLedgerRound, DraftReviewLedgerSummary } from './draft-review/findings.ts'

// Patent analysis product contract + deterministic aggregator (Athena-inspired report).
export type {
  PatentAnalysisReport,
  QualityDomain,
  SearchStrategy,
} from './analysis-report/index.ts'
export {
  buildAnalysisReport,
} from './analysis-report/index.ts'

// Dual-track deterministic checker (novelty/inventiveness/infringement/...).
export type {
  CheckRule,
  RuleCheckResult,
  RuleEvaluator,
} from './checker/index.ts'
export {
  DIM_CLARITY,
  DIM_CONSISTENCY,
  DIM_ESSENTIAL,
  DIM_SUPPORT,
  DOMAIN_AMENDMENT,
  DOMAIN_CLAIMS,
  DOMAIN_DESIGN,
  DOMAIN_DISCLOSURE,
  DOMAIN_EXAMINATION,
  DOMAIN_INFRINGEMENT,
  DOMAIN_INVALIDATION,
  DOMAIN_INVENTIVENESS,
  DOMAIN_NOVELTY,
  DOMAIN_REEXAMINATION,
  DOMAIN_SPEC,
  LevelMust,
  LevelQuality,
  LevelShould,
  RuleEngine,
  SPEC_COMMERCIAL_BAN_PHRASES,
  SPEC_SCOPE_BAN_PHRASES,
  SPEC_SECTION_TERMS,
  TERM_CAN_USE,
  TERM_CLOSEST_PRIOR_ART,
  TERM_CLOSEST_PRIOR_ART_FULL,
  TERM_COMBINATION_HINT,
  TERM_COMBINATION_MOTIVATION,
  TERM_COMMON_KNOWLEDGE,
  TERM_DESIGN_PATENT,
  TERM_DIFF_FEATURES,
  TERM_DISTINGUISHING_FEATURES,
  TERM_ENABLE,
  TERM_ENABLEMENT,
  TERM_EXP_DATA,
  TERM_FILING_DATE,
  TERM_FUNCTIONAL_LIMIT,
  TERM_INTERNET_DISCLOSURE,
  TERM_INVENTIVENESS,
  TERM_MENTAL_ACTIVITY,
  TERM_NATURAL_LAW,
  TERM_NOVELTY,
  TERM_OBVIOUS,
  TERM_OVERALL_VISUAL,
  TERM_PERSON_SKILLED,
  TERM_PRIORITY,
  TERM_PRIORITY_DATE,
  TERM_PRIOR_ART,
  TERM_PRIOR_ART_DOC,
  TERM_PRODUCT_CATEGORY,
  TERM_PROTECTION_SCOPE,
  TERM_SCI_DISCOVERY,
  TERM_SUFFICIENT_DISCLOSURE,
  TERM_TECH_EFFECT,
  TERM_TECH_FEATURE,
  TERM_TECH_HINT,
  TERM_TECH_SOLUTION,
  TERM_USE_LIMIT,
  aggregate,
  matchKeyword,
} from './checker/index.ts'

// Atomic technical-problem checks (creative-analysis three-step step 2).
export {
  technicalProblemCheck,
} from './problem/index.ts'

// TRIZ contradiction analysis for the inventor side: disclosure gaps, candidate
// solution directions, and the unconfirmed PFIE units folded from them. Never a
// three-step-step-2 problem statement. `buildTrizCandidateUnits` is published,
// so its return type and the `status` value a caller compares against ship with
// it; without them a caller can only infer both.
export type {
  /** @public return type of the imported buildTrizCandidateUnits; expires 2027-06-30 */
  TrizCandidateBuild,
  /** @public skipped entry type of the imported buildTrizCandidateUnits result; expires 2027-06-30 */
  TrizCandidateSkip,
  /** @public status field type of the imported TrizCandidateUnit; expires 2027-06-30 */
  TrizCandidateStatus,
  /** @public unit entry type of the imported buildTrizCandidateUnits result; expires 2027-06-30 */
  TrizCandidateUnit,
  TrizContradictionAnalysis,
  /** @public return type of the imported applyTrizDirections; expires 2027-06-30 */
  TrizDirectionApplication,
  /** @public extraction input type of the imported applyTrizDirections; expires 2027-06-30 */
  TrizDirectionExtraction,
  /** @public return type of the imported extractTrizDirections; expires 2027-06-30 */
  TrizDirectionOutcome,
  /** @public physical-contradiction entry type of the imported TrizContradictionAnalysis; expires 2027-06-30 */
  TrizPhysicalContradiction,
  /** @public solution-direction entry type of the imported TrizContradictionAnalysis; expires 2027-06-30 */
  TrizPhysicalDirection,
  /** @public separation entry type of the imported TrizContradictionAnalysis; expires 2027-06-30 */
  TrizSeparationRef,
  TrizSeparationView,
} from './triz/index.ts'
export {
  applyTrizDirections,
  buildTrizAnalysis,
  buildTrizCandidateUnits,
  extractTrizContradictions,
  extractTrizDirections,
  separationView,
  /** @public status constant typed by TrizCandidateUnit.status for callers of imported buildTrizCandidateUnits; expires 2027-06-30 */
  TRIZ_CANDIDATE_STATUS,
} from './triz/index.ts'

// Evidence closed-loop: receipt ledger, spans, binding, conflict, judgment engine.
export type {
  EvidenceDirection,
  WorkflowEvidenceLedger,
  WorkflowEvidenceReceipt,
  EvidenceExternalInputs,
  EvidenceType,
  CaseType,
} from './evidence/index.ts'
export {
  EvidenceEngine,
  buildWorkflowEvidenceLedger,
  contentHash,
  createSpan,
  isChineseEvidenceLanguage,
  isMonthOnlyDate,
  isWorkflowEvidenceSource,
  normalizeCaseType,
  parseDateFlexible,
} from './evidence/index.ts'

// Structured reasoning primitives: fact blackboard + syllogism.
export type { ArticleJudgment } from './reasoning/index.ts'
export {
  FactBlackboard,
} from './reasoning/index.ts'
// Safety-name checks for path segments and deliverable file stems (single home).
export { assertDeliverableName, assertPathSegment } from './safe-path.ts'
export { assertCadSourceScope, assertImmutableJsonRef, requireCadObjectFields } from './figure/cad-field-validation.ts'
export { extractNameNumeralPairMatches, extractNameNumeralPairs, hasNumeralPrefix, isNumeralMeasurementSuffix } from './figure-marks.ts'
/** @public return types of the imported extractNameNumeralPairs and extractNameNumeralPairMatches; expires 2027-06-30 */
export type { NameNumeralPair, NameNumeralPairMatch } from './figure-marks.ts'

// 标记文本的词法扫描与元素配对：注释、CDATA、处理指令与声明不产生元素，标签的结束位置按引号状态确定。
export { findUnquotedChar, parseMarkupElements, scanMarkup, textWithoutMarkup } from './markup-scan.ts'
export type { MarkupElement } from './markup-scan.ts'

// Subprocess deadline shared by the domain's four spawn sites.
export { startSpawnDeadline } from './subprocess-deadline.ts'
export type { SpawnDeadline } from './subprocess-deadline.ts'

// Shared conventions of the two PDF download tools (body verification + dated output dir).
export {
  datedOutputDir,
  inspectPdfBody,
  isHtmlContentType,
} from './pdf-download.ts'
export type { PdfBodyFault } from './pdf-download.ts'

// IPC classification; the standards loader lives in dsh-patent-core-host.
export {
  HIGH_CONFIDENCE_THRESHOLD,
  classifyIpc,
  classifyIpcTop,
  getIpcDomain,
} from './ipc/ipc-classifier.ts'
export type { IpcClassification, IpcStandardCard } from './ipc/types.ts'
// Graph engine (Pregel-style superstep) + the three patentability subgraphs.
export type {
  ManifestToGraphDeps,
  RuleGateState,
  DomainGraphName,
  GraphState,
  GraphCheckpoint,
  CheckpointStore,
} from './graph/index.ts'
export {
  CompiledGraph,
  DOMAIN_GRAPHS,
  GRAPH_CHECKPOINT_SCHEMA_VERSION,
  InMemoryCheckpointStore,
  grantApproval,
  manifestToGraph,
  ruleGateNode,
  runGraphWithCheckpoints,
  sortGraphCheckpointsForResume,
} from './graph/index.ts'

// Deterministic numeric-range novelty check, run beside the LLM semantic track.
export {
  NUMERIC_RANGE_SEPARATOR_CLASS,
  NUMERIC_SIGNED_NUMBER_PATTERN,
  NUMERIC_UNIT_TOKEN_ALTERNATION,
  canonicalNumericUnit,
  convertNumericValue,
  extractNumericFindings,
  normalizeNumericUnit,
  numericValuesApproximatelyEqual,
  parseNumericValue,
} from './novelty/index.ts'

// Deterministic parsers for procedure documents (office action, invalidation /
// reexamination / design grounds).
export type {
  /** @public key type of the published DESIGN_COVERAGE table; expires 2027-06-30 */
  DesignInvalidationGround,
  /** @public ground-finding record documented in the v0.2.1-rc.2 patent-grounds-negation guide; expires 2027-06-30 */
  GroundFinding,
  /** @public key type of the published INVALIDATION_COVERAGE table; expires 2027-06-30 */
  InvalidationGround,
  NoticeRejectionGround,
  ParsedOfficeAction,
  /** @public patent_subject field of the grounds builtin output, per the v0.2.1-rc.2 patent-grounds-negation guide; expires 2027-06-30 */
  PatentSubject,
  /** @public key type of the published REEXAMINATION_COVERAGE table; expires 2027-06-30 */
  ReexaminationGround,
  /** @public shared base union of InvalidationGround and ReexaminationGround; expires 2027-06-30 */
  SharedGround,
} from './notice/index.ts'
export {
  REJECTION_ORDER,
  REJECTION_SHORT_LABELS,
  formatOfficeActionSummary,
  parseOfficeAction,
} from './notice/index.ts'

// Deterministic infringement kernel: all-elements coverage, equivalence
// consistency, weighted risk grading.
export type {
  InfringementConclusionInput,
  AllElementsOutcome,
  EquivalenceContradictionKind,
  EquivalenceTriplet,
  DefenseViability,
} from './infringement/index.ts'
export {
  deriveInfringementConclusion,
} from './infringement/index.ts'

// The atoms barrel and the graph barrel both export these readers. This entry
// publishes the atoms copies.
export { getStateString, getStateArray } from './atoms/handler.ts'

// Stage-state text and key-list readers: the single home for how a handler reads
// another stage's text. Packages that register their own atoms import these
// instead of restating the semantics.
export {
  readStateText,
  resolveKeyList,
} from './atoms/handlers/builtin/state-keys.ts'

// Knowledge-search primitives live in dsh-knowledge-core. This entry re-exports
// only resolveResultLimit, the helper a patent package imports.
export {
  resolveResultLimit,
} from '@deepseek-ai/dsh-knowledge-core'

// Workflow manifest contract, pre-positioned so the graph adapter (manifestToGraph)
// has no dependency on the P3.1 workflow executor. The runWorkflow executor and
// builtin manifests land in dsh-patent-workflow and re-import these from here.
export { validateWorkflowManifest, assertWorkflowRetryLimit } from './workflow/manifest.ts'
export { parseConsumeRef } from './workflow/consume-ref.ts'
export { hasNestedQuantifier } from './workflow/regex-safety.ts'
export { countWorkflowLlmStages, validateWorkflowBudget } from './workflow/budget.ts'
export { compileSignal, digestText, parseRetrySignals, signalMatches } from './workflow/signal.ts'
export { clearStageOutputs } from './workflow/stage-outputs.ts'
export { WorkflowError, isWorkflowStrategy } from './workflow/types.ts'
export { validateRevisionLog } from './workflow/revision-log.ts'
export {
  coverageForProgram,
  /** @public design coverage table returned by the imported coverageForProgram; expires 2027-06-30 */
  DESIGN_COVERAGE,
  /** @public invalidation coverage table returned by the imported coverageForProgram; expires 2027-06-30 */
  INVALIDATION_COVERAGE,
  /** @public reexamination coverage table returned by the imported coverageForProgram; expires 2027-06-30 */
  REEXAMINATION_COVERAGE,
} from './workflow/plan-coverage.ts'
export { compilePlan } from './workflow/plan-compiler.ts'
export {
  makePlanId,
  parsePlanId,
} from './workflow/plan-digest.ts'
/** @public error thrown by the imported compilePlan on invalid manifests or selections; expires 2027-06-30 */
export { PlanCompilationError } from './workflow/plan-types.ts'
export type {
  CompiledPlan,
  /** @public options parameter type of the imported compilePlan; expires 2027-06-30 */
  CompilePlanOptions,
  /** @public coverage value type of the imported coverageForProgram and compilePlan; expires 2027-06-30 */
  GroundCoverage,
  PatentPlanId,
  /** @public fallback field type of the imported PlanSelection; expires 2027-06-30 */
  PlanFallback,
  /** @public disposition field type of PlanGroundRecord inside the imported PlanSelection; expires 2027-06-30 */
  PlanGroundDisposition,
  /** @public grounds entry type of the imported PlanSelection; expires 2027-06-30 */
  PlanGroundRecord,
  PlanSelection,
  PlanSignal,
  /** @public grounds entry type of the imported PlanSignal; expires 2027-06-30 */
  PlanSignalEntry,
  /** @public reasonCode field type of PlanSkippedStage inside the imported PlanSelection; expires 2027-06-30 */
  PlanSkipReason,
  /** @public skipped entry type of the imported PlanSelection; expires 2027-06-30 */
  PlanSkippedStage,
} from './workflow/plan-types.ts'
export { derivePlanSignal, resolvePlanProgram } from './workflow/plan-signal.ts'
export type { PlanProgram } from './workflow/plan-coverage.ts'
/** @public selection field type of the imported WorkflowStage; expires 2027-06-30 */
export type { StageSelection } from './workflow/types.ts'
export type {
  RetrySignal,
  RevisionRecord,
  StageExecutor,
  WorkflowContext,
  WorkflowInterrupt,
  WorkflowManifest,
  WorkflowMaterialSummary,
  WorkflowOperationJournal,
  WorkflowOperationRecord,
  WorkflowOperationStateChanges,
  WorkflowRunOptions,
  WorkflowRunRecovery,
  WorkflowRunResult,
  WorkflowRunStore,
  WorkflowStage,
  WorkflowStageResult,
  WorkflowStrategy,
} from './workflow/types.ts'

// PDIR-S／PDIR-G 纯类型：案件级语义、全毫米几何与图型载荷扩展点。无运行时行为。
export type {
  AnchorId,
  Annotation,
  AnnotationGroupId,
  AnnotationId,
  /** @public target field type of the imported Annotation; expires 2027-06-30 */
  AnnotationTarget,
  /** @public appearance field type of the imported Geometry; expires 2027-06-30 */
  AppearanceRef,
  ApplicationType,
  CaseId,
  Component,
  ComponentId,
  /** @public constraints entry type of the imported PdirFigure; expires 2027-06-30 */
  Constraint,
  DrawingTypeId,
  DrawingView,
  EvidenceBase,
  EvidenceRef,
  FigureContentIdentity,
  FigureContentKind,
  FigureId,
  FigureSourceKind,
  FigureTypePayload,
  FigureTypePayloadFor,
  /** @public map behind the imported FigureTypePayload and FigureTypePayloadFor types; expires 2027-06-30 */
  FigureTypePayloadMap,
  Geometry,
  GeometryAnchor,
  GeometryFill,
  GeometryFillRule,
  GeometryLineStyle,
  GeometryOwner,
  GeometryTextAnchor,
  GeometryTextDirection,
  GeometryVisibility,
  PdirDocument,
  PdirFigure,
  PdirGeometry,
  PdirGeometryVersion,
  PdirIssue,
  PdirSemantic,
  Point,
  Relation,
  RelationId,
  RelationKind,
  RendererAdapterId,
  Shape,
  SourceContentRef,
  SourceMediaType,
  ViewId,
} from './figure/pdir.ts'
export { SOURCE_MEDIA_TYPES } from './figure/pdir.ts'

// CAD 建模源清单：纯字段校验与规范化序列化，不读写文件或调用 CAD。
export {
  assertCadSourceBundle,
  CadSourceError,
  parseCadSourceBundleJson,
  serializeCadSourceBundle,
} from './figure/cad-source.ts'
export {
  assertCadComponentRegistry,
  /** @public error, code, and migration field of the imported CAD component registry API; expires 2027-06-30 */
  CadComponentRegistryError,
  createEmptyCadComponentRegistry,
  parseCadComponentRegistryJson,
  serializeCadComponentRegistry,
} from './figure/cad-component-registry.ts'
export type {
  /** @public error, code, and migration field of the imported CAD component registry API; expires 2027-06-30 */
  CadComponentMigration,
  CadComponentRecord,
  CadComponentRegistry,
  /** @public error, code, and migration field of the imported CAD component registry API; expires 2027-06-30 */
  CadComponentRegistryErrorCode,
  CadComponentStatus,
} from './figure/cad-component-registry.ts'
export {
  assertCadBindingTable,
  /** @public error, code, and row fields of the imported CAD binding-table API; expires 2027-06-30 */
  CadBindingError,
  parseCadBindingTableJson,
  serializeCadBindingTable,
} from './figure/cad-binding.ts'
export type {
  /** @public error, code, and row fields of the imported CAD binding-table API; expires 2027-06-30 */
  CadAnchorRule,
  /** @public error, code, and row fields of the imported CAD binding-table API; expires 2027-06-30 */
  CadBindingErrorCode,
  /** @public error, code, and row fields of the imported CAD binding-table API; expires 2027-06-30 */
  CadBindingResolution,
  /** @public error, code, and row fields of the imported CAD binding-table API; expires 2027-06-30 */
  CadBindingResolutionStatus,
  /** @public error, code, and row fields of the imported CAD binding-table API; expires 2027-06-30 */
  CadBindingRole,
  CadBindingRow,
  CadBindingTable,
} from './figure/cad-binding.ts'
export type {
  CadSourceErrorCode,
  CadSourceBundle,
  CadSourceEvidenceLevel,
  CadSourceScope,
  CadSourceProvider,
  CadSourceFile,
  CadExportFormat,
  CadExportFile,
  CadGeometryIdentity,
} from './figure/cad-source.ts'
export {
  /** @public guard, error, and code of the imported CAD state-manifest API; expires 2027-06-30 */
  assertCadStateManifest,
  /** @public guard, error, and code of the imported CAD state-manifest API; expires 2027-06-30 */
  CadStateError,
  parseCadStateManifestJson,
  serializeCadStateManifest,
} from './figure/cad-state.ts'
export type {
  /** @public guard, error, and code of the imported CAD state-manifest API; expires 2027-06-30 */
  CadStateErrorCode,
  CadStateManifest,
  CadStateType,
} from './figure/cad-state.ts'
export {
  assertCadGeometryFact,
  /** @public error, code, and serializer completing the imported CAD geometry-fact API; expires 2027-06-30 */
  CadGeometryFactError,
  cadGeometryFactDigest,
  parseCadGeometryFactJson,
  serializeCadGeometryFact,
} from './figure/cad-geometry-fact.ts'
export type {
  CadGeometryFact,
  /** @public error, code, and serializer completing the imported CAD geometry-fact API; expires 2027-06-30 */
  CadGeometryFactErrorCode,
  /** @public observation type completing the imported CAD geometry-fact API; expires 2027-06-30 */
  CadGeometryObservation,
} from './figure/cad-geometry-fact.ts'
export {
  assertCadClaimConfirmation,
  /** @public error, code, and JSON helpers completing the imported CAD confirmation API; expires 2027-06-30 */
  CadClaimConfirmationError,
  cadClaimConfirmationDigest,
  /** @public error, code, and JSON helpers completing the imported CAD confirmation API; expires 2027-06-30 */
  parseCadClaimConfirmationJson,
  /** @public error, code, and JSON helpers completing the imported CAD confirmation API; expires 2027-06-30 */
  serializeCadClaimConfirmation,
} from './figure/cad-geometry-confirmation.ts'
export type {
  CadClaimConclusion,
  CadClaimConfirmation,
  /** @public error, code, and JSON helpers completing the imported CAD confirmation API; expires 2027-06-30 */
  CadClaimConfirmationErrorCode,
  CadClaimDecision,
} from './figure/cad-geometry-confirmation.ts'
export {
  assertCadReviewThread,
  /** @public error, code, and record fields of the imported CAD review-thread API; expires 2027-06-30 */
  CadReviewThreadError,
  cadReviewThreadDigest,
  parseCadReviewThreadJson,
  serializeCadReviewThread,
} from './figure/cad-review-thread.ts'
export type {
  CadReviewLocationHint,
  /** @public error, code, and record fields of the imported CAD review-thread API; expires 2027-06-30 */
  CadReviewMessage,
  /** @public error, code, and record fields of the imported CAD review-thread API; expires 2027-06-30 */
  CadReviewMessageRole,
  CadReviewThread,
  /** @public error, code, and record fields of the imported CAD review-thread API; expires 2027-06-30 */
  CadReviewThreadErrorCode,
  /** @public error, code, and record fields of the imported CAD review-thread API; expires 2027-06-30 */
  CadReviewThreadStatus,
} from './figure/cad-review-thread.ts'
export {
  assertCadAdmissionWaiver,
  /** @public error, code, and record fields of the imported CAD waiver API; expires 2027-06-30 */
  CadWaiverError,
  cadAdmissionWaiverDigest,
  cadAdmissionWaiverRef,
  parseCadAdmissionWaiverJson,
  serializeCadAdmissionWaiver,
} from './figure/cad-waiver.ts'
export type {
  CadAdmissionWaiver,
  /** @public error, code, and record fields of the imported CAD waiver API; expires 2027-06-30 */
  CadAdmissionWaiverEntry,
  /** @public error, code, and record fields of the imported CAD waiver API; expires 2027-06-30 */
  CadAdmissionWaiverTarget,
  /** @public error, code, and record fields of the imported CAD waiver API; expires 2027-06-30 */
  CadWaiverErrorCode,
} from './figure/cad-waiver.ts'

// 标注桥的受限补丁与说明书联动建议；只描述操作，不包含正文改写。
export type {
  AnnotationMoveTarget,
  AnnotationPatch,
  AnnotationPatchOp,
  AnnotationSpace,
  SpecLinkFinding,
  UnresolvedAnnotation,
} from './figure/annotation-patch.ts'

// 附图证据链的 canonical JSON 与内容摘要；读取方必须能从内容重算同一摘要。
export {
  artifactRef,
  canonicalJson,
  /** @public error thrown by the imported canonicalJson and contentDigest; expires 2027-06-30 */
  CanonicalJsonError,
  contentDigest,
  figureAcceptanceRef,
  receiptRef,
  recordDigest,
  sha256Hex,
} from './figure/digest.ts'
/** @public options parameter type of the imported canonicalJson and contentDigest; expires 2027-06-30 */
export type { CanonicalJsonOptions } from './figure/digest.ts'

// 版本化附图 artifact：v2 PDIR 通路与 T1b–M3 的 v1 legacy 通路。
export {
  assertDrawingArtifact,
  assertLegacyArtifact,
  environmentDigest,
  FigureArtifactError,
  fontDigestState,
  /** @public narrowing guard to the imported DrawingArtifact for a VersionedDrawingArtifact; expires 2027-06-30 */
  isDrawingArtifactV2,
  /** @public narrowing guard to the imported LegacyDrawingArtifact for a VersionedDrawingArtifact; expires 2027-06-30 */
  isLegacyDrawingArtifact,
  LegacyArtifactError,
  legacySemanticDigest,
  parseDrawingArtifactJson,
  parseLegacyArtifactJson,
  readDrawingArtifactVersion,
  recomputeDrawingArtifactDigest,
  recomputeLegacyArtifactDigest,
} from './figure/artifact.ts'
export type {
  DrawingArtifact,
  DrawingArtifactChain,
  DrawingArtifactDigests,
  DrawingArtifactEngine,
  DrawingArtifactVersion,
  DrawingStyleRef,
  DrawingTypeRef,
  FontDigestState,
  LegacyDrawingArtifact,
  LegacyDrawingArtifactDigests,
  VersionedDrawingArtifact,
} from './figure/artifact.ts'

// 验收文件的纯类型与版本读取；记录不是权威，成文前必须重算。
export {
  assertFigureAcceptanceChain,
  assertFigureAcceptanceFile,
  evidenceDigest,
  figureAcceptanceEvidenceGrade,
  FigureAcceptanceError,
  FigureAcceptanceRecordError,
  parseFigureAcceptanceJson,
} from './figure/acceptance.ts'
export type {
  AnnotationCheckEntry,
  AnnotationCheckReport,
  CaseAcceptanceRecord,
  CaseAcceptanceRecordV1,
  CaseAcceptanceRecordV2,
  CaseCheckName,
  CaseClaimBinding,
  CaseClaimRelationBinding,
  EvidenceAssessment,
  EvidenceCheckReport,
  EvidenceObject,
  EvidenceObjectAssessment,
  FigureAcceptanceFile,
  FigureAcceptanceFileV1,
  FigureAcceptanceFileV2,
  FigureAcceptanceRecord,
  FigureAcceptanceRecordV1,
  FigureAcceptanceRecordV2,
  FigureAcceptanceVersion,
  FigureCheckName,
  FigureChecks,
  FigureEvidenceGrade,
  FigureReviewCriteria,
} from './figure/acceptance.ts'

// SVG 文本可见性扫描：图号证据与落版检查共用同一可见性事实源。
export { parseSvgAttributes, scanSvgVisibleTexts } from './figure/svg-visibility.ts'

// 审批凭证：由宿主签发，普通 JSON 字段不能替代；解析与校验拒绝未发布版本与伪造引用。
export {
  approvalArtifactName,
  approvalCaseId,
  /** @public signature helper named in the v0.2.3-alpha.4 patent-approval-receipt-key guide; expires 2027-06-30 */
  approvalReceiptSignature,
  ApprovalReceiptError,
  assertApprovalReceipt,
  assertApprovalReceiptEnvelope,
  /** @public JSON parse entry for the imported ApprovalReceiptEnvelope; expires 2027-06-30 */
  parseApprovalReceiptEnvelopeJson,
  resolveApprovalSignerSettings,
  signApprovalReceipt,
  /** @public signature helper named in the v0.2.3-alpha.4 patent-approval-receipt-key guide; expires 2027-06-30 */
  verifyApprovalReceiptSignature,
} from './figure/approval.ts'
export type {
  ApprovalDecision,
  ApprovalExpectation,
  ApprovalReceipt,
  ApprovalReceiptBase,
  ApprovalReceiptEnvelope,
  ApprovalReceiptVersion,
  ApprovalScope,
  SignedApprovalReceipt,
} from './figure/approval.ts'

// 成文复核的三项能力 seam 与错误分类。
export { FigureCapabilityError } from './figure/verification.ts'
export type {
  AcceptanceArtifactReader,
  AcceptanceArtifactRequest,
  AcceptanceArtifactResult,
  ApprovalReceiptVerifier,
  ApprovalVerificationRequest,
  ApprovalVerificationResult,
  /** @public code union of the imported FigureCapabilityError and FigureVerificationIssue; expires 2027-06-30 */
  FigureCapabilityErrorCode,
  FigureCapabilityProviders,
  FigureDeliveryRecord,
  FigureDeliveryRecordRequest,
  FigureDeliveryRecorder,
  FigureVerification,
  FigureVerificationIssue,
  FigureVerificationRequest,
  FigureVerificationResult,
} from './figure/verification.ts'
export type {
  FilingPreflightAuditRequest,
  FilingPreflightFigureAnalysis,
  FilingPreflightFigureContent,
  FilingPreflightInputs,
  FilingPreflightMissingInput,
  FilingPreflightNotAssessed,
  FilingPreflightNumeral,
  FilingPreflightProvider,
  FilingPreflightReport,
  FilingPreflightResolveRequest,
  FilingPreflightViolation,
} from './figure/filing-preflight.ts'

// 申请文件提交前审核：版本化草案投影与 receipt 的跨包消费面。
export {
  FILING_DRAFT_PROJECTION_VERSION,
  FILING_REVIEW_MANIFEST_ID,
  FILING_REVIEW_REPORT_SCHEMA,
  FilingReviewReceiptError,
  assertFilingReviewReceiptExpectation,
  buildFilingReviewReceipt,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  filingReviewReceiptRef,
  parseFilingReviewReceiptJson,
  renderFilingReviewReport,
  validateFilingReviewReceipt,
} from './filing-review/index.ts'
export type {
  FilingDraftProjection,
  FilingReviewReceipt,
  FilingReviewReport,
  FilingReviewReceiptVerifier,
  FilingReviewVerificationRequest,
} from './filing-review/index.ts'

// 期望图面清单：PDIR-S 的检查视图，不维护第二份语义事实源。
export type {
  FigureExpectationComponent,
  FigureExpectationManifest,
  FigureExpectationRelation,
} from './figure/expectation.ts'

// Application-project and figure-workbench handoff contracts.
export {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  APPLICATION_CASE_CAPABILITIES,
  APPLICATION_PROJECT_CAPABILITY,
  APPLICATION_PROJECT_RECORD_TYPE,
  FIGURE_COMPATIBILITY_CAPABILITY,
  FIGURE_COMPATIBILITY_RECORD_TYPE,
  FIGURE_HANDOFF_CAPABILITY,
  FIGURE_HANDOFF_RECORD_TYPE,
  FIGURE_RETURN_CAPABILITY,
  FIGURE_RETURN_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  FigureHandoffError,
  FigureHandoffContractError,
  validateApplicationProject,
  validateCaseResourceRevisionRef,
  validateFigureCompatibility,
  validateFigureWorkbenchHandoff,
  validateFigureWorkbenchReturn,
} from './application/handoff.ts'
export type {
  ApplicationDraftRole,
  ApplicationProject,
  CaseResourceRevisionRef,
  FigureCaseCompatibility,
  FigureDraftSnapshot,
  FigureHandoffArtifact,
  FigureHandoffSources,
  FigureWorkbenchReturn,
  ProjectRef,
} from './application/handoff.ts'

// 附图检查的四态、三档与聚合函数；工作流、成文与评审共用同一状态口径。
export { aggregateFigureStatus, isNotMeasuredOnlyReport } from './figure/status.ts'
export type {
  FigureAssessmentIssue,
  FigureCheckOutcome,
  FigureCheckReport,
  FigureCheckStatus,
  FigureFinding,
  FigureSeverity,
} from './figure/status.ts'

// 专利制图工作台的版本化 DTO：只读快照与受限补丁命令。
/** @public historical vocabulary retained by the released workbench DTO v2 guide; expires 2027-06-30 */
export { WORKBENCH_DTO_V1 } from './workbench/version.ts'
export { WORKBENCH_DTO_V2 } from './workbench/version.ts'
export type {
  /** @public published workbench DTO version contract; expires 2027-06-30 */
  WorkbenchDtoVersion,
} from './workbench/version.ts'
export type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  FigureCaseSnapshot,
  FigureIssue,
  FigureIssueLocation,
  WorkbenchCapability,
  /** @public published workbench capability vocabulary; expires 2027-06-30 */
  WorkbenchCapabilityName,
  WorkbenchCurrentVersion,
  WorkbenchError,
  WorkbenchErrorCode,
  WorkbenchFigureChecks,
  /** @public published workbench media summary; expires 2027-06-30 */
  WorkbenchFigureMedia,
  WorkbenchSourceDigest,
} from './workbench/dto.ts'

// 审查意见答复的篇幅预算：工作流 draft 指引与成文槽位配额共用同一份定标。
export { OA_RESPONSE_DRAFT_BUDGET } from './oa-response-budget.ts'
export { KeyedSerialQueue } from './runtime/keyed-serial-queue.ts'
// 网络取回的共享原语（超时、重试、Retry-After 退避）：PDF 下载与文献连接器共用同一实现。
export {
  isRetryableNetworkCode,
  NetworkFetchError,
  networkFetch,
  normalizeNetworkError,
  parseRetryAfterHeader,
  resolveNetworkRetryDelay,
  shouldRetryNetworkStatus,
} from './network-fetch.ts'
export type { NetworkErrorCode, NetworkFetchOptions, NetworkRetryOptions } from './network-fetch.ts'
