/**
 * `patent_workflow_run` tool: automatically execute a declarative patent
 * workflow (atom stages) or a domain graph. Manifest path runs
 * `runWorkflow` over a built-in manifest; graph path
 * (novelty|inventiveness|enablement) runs a full domain graph through
 * `runGraphWithCheckpoints` with approval-gate resume/approve.
 *
 * Rule-gate deviation: the manifest path's deterministic rule-gate section is
 * dropped (Sati's RuleEngine + defaultPatentRules); deterministic compliance
 * runs in `@deepseek-ai/dsh-patent-rule`'s three gates — output (tool results),
 * artifact structural (declared tool-call arguments), and delivery
 * (`rule_check` + `law_verify` before render) — and `checkSection` renders
 * empty (the carrier stays for the ported text contract). The graph path keeps
 * its internal rule_gate node; the rule evaluator is injected by the composition
 * root (`@deepseek-ai/dsh-patent-rule`'s checker adapter). See
 * `.agents/notes/implemented/architecture/2026-09-28-patent-output-gating-runs-on-the-rule-gate.md`
 * and
 * `.agents/notes/implemented/architecture/2026-10-03-patent-delivery-gate-enforces-gate-runs.md`.
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-workflow-run
 */

import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Digest } from '@deepseek-ai/dsh-patent-case'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JobId, JobOutcome, JobRegistry, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { CaseToolScope } from '@deepseek-ai/dsh-patent-case-tools'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { dataList, isDataRecord, jsonPreview, listOrEmpty, recordText, textOrEmpty } from './internal/json-read.ts'
import { toJsonArray, toJsonValue } from './internal/json-value.ts'
import {
  DOMAIN_GRAPHS,
  FILING_DRAFT_PROJECTION_VERSION,
  FILING_REVIEW_MANIFEST_ID,
  FILING_REVIEW_REPORT_SCHEMA,
  InMemoryCheckpointStore,
  SPEC_DRAFT_SCHEMA,
  StageHandlerRegistry,
  buildFilingReviewReceipt,
  canonicalJson,
  compilePlan,
  coverageForProgram,
  derivePlanSignal,
  filingDraftProjectionDigest,
  filingDraftProjectionFromDraft,
  filingReviewReceiptRef,
  globalAtomRegistry,
  globalStageHandlerRegistry,
  grantApproval,
  parseDateFlexible,
  renderFilingReviewReport,
  resolvePlanProgram,
  runGraphWithCheckpoints,
  validateSpecDraft,
  validateWorkflowManifest,
  type CheckpointStore,
  type CompiledPlan,
  type DomainGraphName,
  type FilingDraftProjection,
  type FilingReviewReport,
  type GraphCheckpoint,
  type GraphState,
  type PipelineState,
  type PlanSelection,
  type RuleEvaluator,
  type SpecDraft,
  type StageProvider,
  type WorkflowContext,
  type WorkflowManifest,
  type WorkflowRunResult,
} from '@deepseek-ai/dsh-patent-core'
import { JsonFileCheckpointStore } from '@deepseek-ai/dsh-patent-core-host'
import { filingTextsFromDraft, serializeManagedFilingDraft } from '@deepseek-ai/dsh-patent-filing'
import { errorMessage } from '@deepseek-ai/dsh-value'
import {
  appendWorkflowRunEvents,
  builtinPatentManifests,
  type PatentAgent,
} from '@deepseek-ai/dsh-patent-workflow'
import { appendFilingReviewEvent } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { PatentToolError } from '../error.ts'
import type { ManagedWorkflowScopeResolution } from '../managed-workflow.ts'
import { withLiveApprovalGate, type ApprovalFace } from './internal/approval-gate.ts'
import { CONSUME_PROJECTION_KEYS } from './internal/consume-projections.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import { loggedToolModel } from './internal/model-call-log.ts'
import {
  artifactStore,
  buildWorkflowProvider,
  buildWorkflowRunContext,
  type ArtifactResolutionReceipt,
  type SearchCoverageOptions,
  type SpecificationRunOptions,
  createChainStageExecutor,
  type ManifestRunner,
  renderWorkflowResultText,
  renderWorkflowStageLines,
  resolveCaseDir,
  resolveRunPersistTarget,
  runWorkflowWithPersist,
  writeRunArtifacts,
  type WorkflowProviderDeps,
} from './internal/workflow-helpers.ts'
import {
  resolveWorkflowArtifactInputs,
  type ResolvedWorkflowArtifacts,
  type WorkflowArtifactInput,
} from './internal/workflow-artifacts.ts'

/** The domain graphs the graph path can run. */
export type PatentWorkflowRunGraph = 'novelty' | 'inventiveness' | 'enablement' | 'citation-check'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    /** 一次后台执行的 `patent_workflow_run` manifest 运行。 */
    'patent-workflow': 'patent-workflow'
  }
}

/** The earlier invalidation decision a request may repeat. */
type PriorInvalidationDecisionInput = {
  /** Ground ids from the grounds stage vocabulary. */
  grounds: string[]
  /** Evidence ids that may be cited again. */
  evidenceIds?: string[]
}

/**
 * Tool input: manifest or graph path plus the material and approval controls.
 *
 * The six JSON-document parameters accept either a structured value or its JSON
 * text. The text form keeps calls recorded before the structured schema working;
 * new callers should send the structured value.
 */
export type PatentWorkflowRunInput = SpecificationRunOptions & {
  /** Manifest id (default patent_disclosure_v1); mutually exclusive with graph. */
  manifestId?: string
  /** Domain graph to run end-to-end (takes precedence over manifestId). */
  graph?: PatentWorkflowRunGraph
  /** Graph-mode checkpoint id from a previous interrupted run; resumes from it. */
  resumeCheckpointId?: string
  /** Graph-mode approval: grants the gate at this checkpoint then resumes past it. */
  approveCheckpointId?: string
  /** Manifest-mode approved gates; a persisted interruption resumes from its recovery point. */
  approveStageIds?: string[]
  /**
   * Continue a paused manifest run from its persisted recovery point without
   * approval grants. The gate asks again: the approval service when
   * `approveStageGates` is on, otherwise a fresh pause. Requires `caseId`;
   * cannot be combined with `approveStageIds` or `artifacts`.
   */
  resumePaused?: boolean
  /**
   * Previous-round named artifacts to inject, each `{ name, ref }` with
   * `ref = <name>@<12-hex digest>`. Requires `caseId`, rejects duplicate names,
   * and cannot be combined with `approveStageIds`.
   */
  artifacts?: WorkflowArtifactInput[]
  /** Optional case id enabling run/checkpoint persistence. */
  caseId?: string
  /** Initial material consumed by the extract atoms. */
  input: string
  /** Claims text, when supplied separately from `input` (element-level atoms read this instead). */
  claims?: string
  /** Figure-analysis entries (`{figureNumber?, usable, components:[{refNumber}]}`), or their JSON text. */
  figureAnalysis?: JsonValue[] | string
  /** Drawing file paths; the figure-analysis stage calls `analyze_patent_figure` for each. */
  figureFiles?: string[]
  /** Controlled draft for `patent_filing_review_v1`; its text and metadata are audited directly. */
  draft?: SpecDraft
  /** Managed filing review: committed draft resource id paired with draft_revision_id; legacy calls reject it. */
  draft_resource_id?: string
  /** Managed filing review: exact committed draft revision id paired with draft_resource_id. */
  draft_revision_id?: string
  /** Figure numeral table entries (`{ numeral }`), or their JSON text, for the filing review. */
  numeralTable?: JsonValue[] | string
  /** Content-addressed figure evidence refs audited by the filing review (e.g. `figure_acceptance@…`). */
  figureEvidenceRefs?: string[]
  /** Application filing date; the time-baseline stage uses it for the prior-art cutoff. */
  filingDate?: string
  /** Earliest priority date; the earlier of it and filingDate becomes the prior-art cutoff. */
  priorityDate?: string
  /**
   * claim-chart target objects (default empty), or their JSON text. Product targets with neither
   * `source_path` nor `text` inherit `input` as inline evidence.
   */
  chartTargets?: JsonValue[] | string
  /** Max prior-art search results (default 5). */
  maxResults?: number
  /** Claim-count ceiling from the drafting instruction; the claim chain renders within it and overruns fail the draft. */
  maxClaims?: number
  /**
   * Existing prior-art evidence entries as a JSON array. Entries may carry
   * `publicationDate` (the prior-art cutoff input), `a24Exception`
   * (`A24.1`–`A24.4`, an A24 grace-period disclosure), and
   * `a24DisclosureSource` (`applicant` | `derived-from-applicant` |
   * `unauthorized-disclosure`); a missing or mismatched source leaves the
   * grace-period claim unverified. Accepts the entries directly or as JSON text.
   */
  priorArt?: JsonValue[] | string
  /**
   * Conflicting-application candidates as a JSON array. Each entry carries
   * `filingDate` and `publicationDate`, optional `priorityDate`, and a
   * caller-judged `sameInvention` boolean; the conflicting-application stage
   * applies A22.2 second sentence to them. Accepts the entries directly or as JSON text.
   */
  conflictingApplications?: JsonValue[] | string
  /**
   * Evidence entries as a JSON array. The evidence-check stage reads each
   * entry's type, source, submission/publication dates, translation and
   * notarization flags, and its linked grounds/claims. Accepts the entries
   * directly or as JSON text.
   */
  evidence?: JsonValue[] | string
  /** Evidence submission deadline (parseable date); evidence-check rejects late entries without a reason. */
  evidenceDeadline?: string
  /** Delivery date of the rejection decision (parseable date); the reexamination-request period runs three months from it. */
  rejectionDecisionDeliveryDate?: string
  /** Date the reexamination request was filed (parseable date); admissibility compares it with that period. */
  requestDate?: string
  /** Whether a right-recovery procedure was filed for a late reexamination request. */
  recoveryRequested?: boolean
  /** Party filing the request; the admissibility stage compares it with `patentee`. */
  requester?: string
  /** Applicant of the rejected application (reexamination) or patentee (invalidation). */
  patentee?: string
  /**
   * Plan mode: `full` runs the base manifest; `auto` compiles a plan when the
   * deployment enables plan compilation. Defaults to the deployment's setting.
   */
  planMode?: 'full' | 'auto'
  /** Text used to identify asserted grounds; defaults to `input`. */
  groundsText?: string
  /**
   * The earlier invalidation decision this request may repeat, as JSON:
   * `{ grounds: string[], evidenceIds?: string[] }`. admissibility blocks a
   * request whose grounds and evidence both match it. Accepts the object
   * directly or as JSON text.
   */
  priorInvalidationDecision?: PriorInvalidationDecisionInput | string
  /**
   * Register the manifest run as a background job and return its id at once
   * (collect with `job_output`, stop with `job_kill`) instead of holding the
   * turn until every stage finishes. Manifest path only.
   */
  run_in_background?: boolean
}

/** Tool canonical result: manifest-mode run record or graph-mode run state. */
export type PatentWorkflowRunOutput = {
  /** Whether the run executed (false carries an unknown/validation error). */
  ok: boolean
  /** Which execution path produced this result. */
  mode: 'manifest' | 'graph'
  /** Manifest id (or the graph id patent_<graph> for graph mode). */
  manifestId: string
  /** Graph name (graph mode only). */
  graph?: string
  /** Graph superstep count (graph mode only). */
  steps?: number
  /** Whether the run completed without degraded steps/interruption. */
  completed?: boolean
  /** The run summary (manifest mode). */
  summary?: string
  /** Per-stage results (manifest mode), JSON-safe. */
  stages?: JsonValue[]
  /** Stage ids that produced no (or degraded) output (manifest mode). */
  degradedSteps?: string[]
  /** Persistence note (or the "not enabled" marker without a caseId). */
  persistNote?: string
  /** Persisted run id (manifest mode with caseId). */
  runId?: string
  /** Whether the resume path continued a recovery point or reran the whole manifest. */
  resumeNote?: string
  /** Resolved previous-round artifacts, one receipt per supplied entry. */
  artifactsResolved?: { name: string; digest: string; stageId: string }[]
  /** Artifacts not injected because the caller supplied explicit claims. */
  artifactsOverridden?: { name: string; digest: string }[]
  /** Persistence failure warning, when present. */
  persistWarning?: string
  /** Evidence sources the run consumed (manifest mode), one receipt per source. */
  evidenceLedger?: JsonValue
  /** Approval-gate interrupt note, when the run paused for human confirmation. */
  interruptNote?: string
  /** Final graph state (graph mode), JSON-safe. */
  graphState?: JsonValue
  /** Graph degradation marks (graph mode), JSON-safe. */
  graphDegraded?: JsonValue[]
  /** Last saved checkpoint id (graph mode). */
  checkpointId?: string
  /** Checkpoint note for resume (graph mode). */
  checkpointNote?: string
  /** Soft-outcome message (unknown manifest/checkpoint, validation failure). */
  error?: string
  /** Built-in manifest ids (only when the requested manifest is unknown). */
  available?: string[]
  /** Whether this call registered a background job instead of running to completion. */
  background?: boolean
  /** The background job id to collect with `job_output` (`background` only). */
  jobId?: string
  /** Compiled plan selection (auto mode), including would-be skips in shadow mode. */
  plan?: JsonValue
  /** Stable plan id when a plan was compiled. */
  planId?: string
  /** One-line plan summary rendered next to the run summary. */
  planNote?: string
  /** Whether the filing-review manifest evaluated the draft and produced a receipt. */
  evaluated?: boolean
  /** Content-addressed filing-review receipt report (`patent_filing_review_v1` only). */
  filingReview?: FilingReviewReport
  /** Whether the legal-gaps stage reported no blocking failure or blocking unassessed item. */
  legalGapsPassed?: boolean
  /** Whether the draft-quality ledger cleared every gate with zero failed and zero unassessed. */
  draftQualityPassed?: boolean
  /** Draft-quality ledger readiness level (`checks-clear`, revision-required, blocking-follow-up, undetermined). */
  draftQualityReadiness?: string
}

/** Tool dependencies: model port + search (inherited) plus cwd and handlers. */
export interface PatentWorkflowRunDeps extends WorkflowProviderDeps {
  /** Deployment search-coverage knobs injected as workflow state keys. */
  searchCoverage?: SearchCoverageOptions
  /** Working directory (default process.cwd()). */
  cwd?: string
  /** Per-call working-directory resolver; the composition uses the session directory. */
  resolveCwd?: ToolCwdResolver
  /** Deployment's `workbenchCaseRoot`; confines the case id to a single directory name when set. */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
  /** Stage-handler registry (default: the global registry). */
  handlers?: StageHandlerRegistry
  /**
   * Rule-gate evaluator for graph mode. The composition root injects the
   * checker adapter from `@deepseek-ai/dsh-patent-rule`; without it a graph
   * run fails loud at graph build instead of silently skipping the rule gate.
   */
  ruleEvaluator?: RuleEvaluator
  /**
   * Read the background job registry (`ctx.jobs`) at call time. Lazy because
   * this plugin may load before or after the registry; absent (or undefined
   * when read) means `run_in_background` fails loud instead of silently
   * blocking the turn.
   */
  jobs?: () => WorkflowRunJobRegistry | undefined
  /**
   * Read the deployment approval service at gate time. A foreground run asks it
   * before continuing past an `approval-gate` stage; an absent service leaves the
   * gate as a pause. When `approveStageGates` is on, `approveStageIds` is refused
   * on every run, including a background one.
   */
  approval?: () => ApprovalFace | undefined
  /**
   * Ask that service at each manifest approval gate. Deployment opt-in: off
   * keeps the pause-and-`approveStageIds` contract, so an existing composition
   * never starts blocking on a prompt it did not configure. On, `approveStageIds`
   * is refused on every run so a background job cannot self-approve the gate.
   */
  approveStageGates?: boolean
  /**
   * Read `ctx.patentWorkflow` at run time. When present, the manifest runs through
   * the service, which records the run's session events; absent (tests, a
   * composition without the plugin) falls back to the library executor and the
   * tool records them itself.
   */
  workflow?: () => PlanWorkflowSeam | undefined
  /** Resolve one managed workflow call before any stage, model, or persistence side effect. */
  resolveManagedScope?: (exec: ToolRunContext, input: PatentWorkflowRunInput) => Promise<ManagedWorkflowScopeResolution | undefined>
}

/** The workflow-service face this tool consumes. */
type PlanWorkflowSeam = {
  runWorkflow: ManifestRunner
  /** Records the compiled plan on the calling agent's session. */
  appendPlanCompiledEvent(
    agent: PatentAgent | undefined,
    selection: PlanSelection,
    runId?: string,
  ): void
  /** Present on the real service; a seam without it keeps plan compilation off. */
  config?: { planCompilation: 'off' | 'shadow' | 'enforce' }
}

/**
 * The `ctx.jobs` face this tool uses: registering a job and listing this
 * caller's live ones. Narrowed to the consumed methods so the tool cannot
 * depend on registry operations it does not call; the real service satisfies it.
 */
export type WorkflowRunJobRegistry = Pick<JobRegistry, 'start' | 'list'>

const DESCRIPTION = [
  'Automatically execute a declarative patent workflow (atom stages) or a domain graph.',
  'Manifest path: 9 built-in manifests — patent_disclosure_v1 (PFE extraction → prior-art search → per-feature novelty → claim strategy → deterministic claims → specification and form checks → examiner review with per-category rewinds → legal gaps → approval gate), patent_novelty_v1, patent_inventiveness_v1 (three-step method), patent_patentability_v1, patent_oa_response_v1 (office-action parsing → claim chart → response plan → draft → tighten to the length budget → slop gate → adversarial review → response check → approval), patent_invalidation_v1 (invalidation grounds → claim chart → novelty + inventiveness), patent_reexamination_v1 (rejection grounds → claim chart → novelty + inventiveness), patent_infringement_v1 (claim chart → all-elements/equivalence check → report), patent_filing_review_v1 (fixed 8-stage filing preflight: spec check → figure consistency → enablement → claim breadth → draft review → revision ledger → filing legal gaps → quality ledger; no rewinds; produces a content-addressed filing_review receipt).',
  'Graph path (graph=novelty|inventiveness|enablement|citation-check): runs a full domain graph (LLM nodes + patent search + deterministic rule gate) in one call; citation-check is a deterministic pure-function graph that verifies every `D<id>`/patent-number citation in the conclusion (inventiveness_conclusion/novelty_report/text) appears in priorArt (pass the entries as an array).',
  'Provide the material as the input argument; pass the claims text separately as claims when it should not be mixed into that material.',
  'For the specification stages, pass title/abstract/patentType/hasDrawings/figureAnalysis/figureFiles/drawingCount/abstractFigureNumber; a utility model without drawings fails the form check, an unfinished draft (placeholder sections) fails spec-check, and omitted items appear in spec_not_assessed.',
  'Pass conflictingApplications (an array) to run the A22.2 second-sentence conflicting-application check; entries need filingDate/publicationDate and a caller-judged sameInvention boolean. Conflicting applications are filed before but published on or after the target date, so the prior-art search cannot find them.',
  'Pass evidence (an array) and evidenceDeadline to run the invalidation/reexamination evidence-check stage; it reports form defects, late submissions without a justification, prior-art dates at or after the cutoff, and evidence not linked to a ground or claim.',
  'Pass rejectionDecisionDeliveryDate and requestDate to run the reexamination admissibility period check, recoveryRequested when a right-recovery procedure was filed, requester and patentee to run its party check, and priorInvalidationDecision (`{grounds, evidenceIds}`) to run the res-judicata check on an invalidation manifest.',
  'A manifest approval gate either asks the deployment\'s approval service and continues when the user allows it (deployments with approveStageGates on; approveStageIds is refused there on every run, including a background one, so the decision cannot be self-declared), or — with the switch off — pauses the run for a later re-invoke with approveStageIds (with caseId and a saved recovery point, execution resumes at the gate and reuses earlier stages; otherwise the whole manifest reruns); a refusal pauses the run with the decision named. A paused run can also be continued with resumePaused: with caseId it reuses the earlier stages but asks the gate again instead of granting it. With the switch on, a background run pauses at the gate because the approval service only answers inside an open turn; rerun it in the foreground so the gate can ask. Graph runs pause at their checkpoint and continue with resumeCheckpointId; with approveStageGates on, a graph approval gate asks the approval service in a foreground call and approveCheckpointId is refused, because the decision cannot be self-declared there either. When caseId is provided, run results, the Mermaid diagram, and graph checkpoints are persisted under `<caseDir>/workflow-runs/`. Relative paths resolve against the session working directory (the same directory read/write use); the case directory may be named `<case number>_<title>`, and a bare case number matches it uniquely. Requires a model port.',
  'Pass artifacts (`[{ name, ref }]`, `ref = <name>@<12-hex digest>`) to inject a previous round\'s named products from `<caseDir>/artifacts/`; it requires caseId, rejects duplicate names and two names mapping to the same state key, fails when a ref is missing or its digest mismatches (there is no fallback to the newest version), and is rejected only when the run actually resumes from a saved recovery point (a fresh run may combine it with approveStageIds; an artifact fully overridden by an explicit `claims` writes no state key and does not block a resume); in an `oa_response` manifest, `oa_previous_claims` also requires an explicit `claims` argument. `claims_draft` maps to `claims`; outside an `oa_response` manifest, `oa_previous_claims` supplies `previous_claims` for the response plan and, when no explicit `claims` is given, also `claims`. An explicit `claims` argument wins for `claims` and a fully skipped `claims_draft` is reported in artifactsOverridden. `spec_draft` maps to `previous_specification`, `claim_strategy`/`oa_previous_claim_strategy` to `previous_claim_strategy`, `feature_table` to `previous_feature_table`, `search_summary` to `previous_search_summary`, and `response_plan` to `previous_response_plan`; the result reports artifactsResolved. Manifest path only.',
  'For patent_filing_review_v1 pass caseId and draft (SpecDraft); pass figureAnalysis, numeralTable and figureEvidenceRefs for structural audit inputs. The manifest runs the eight gates without rewinding, writes a content-addressed filing_review receipt under <caseDir>/artifacts/, and reports evaluated, filingReview, per-gate verdicts, failed/unassessed counts, degradedSteps, revision ledger state and readiness. review quality failures do not replace the receipt; a later draft requires a new run and digest. Managed case sessions only adapt the foreground patent_filing_review_v1 run: omit draft and use the committed patent.filing.draft revision (optionally locked by draft_resource_id with draft_revision_id); the receipt is stored as managed case evidence with a registered candidate instead of writing the legacy case directory, while other manifests, graphs, artifacts injection, inline drafts and background runs are rejected there.',
  'A manifest run holds the turn until it finishes or pauses at an approval gate, so pass run_in_background: true to get a job id at once and keep working (collect with job_output; job_kill stops it at the next stage boundary); graph runs are foreground-only.',
].join(' ')
/** Rule-gate status from the structured `rule_gate` state entry. */
function ruleGateStatus(graphState: GraphState | undefined): string {
  const gate = graphState?.rule_gate
  if (typeof gate !== 'object' || gate === null) return '（未启用）'
  const status = (gate as { status?: unknown }).status
  return typeof status === 'string' ? status : '（未启用）'
}

/** Render the graph-mode result into model-facing prose. */
function degradationLine(mark: unknown): string {
  return `- ${recordText(mark, 'severity')} [${recordText(mark, 'reason')}] ${recordText(mark, 'message')}`
}

function renderGraphRun(value: PatentWorkflowRunOutput): string {
  const graphState = isDataRecord(value.graphState) ? value.graphState : undefined
  const degradedMarks = dataList(value.graphDegraded).map(degradationLine)
  const completion = value.completed ? 'completed' : 'incomplete'
  const keyLines = Object.entries(graphState ?? {})
    // The structured rule-gate result has its own dedicated line.
    .filter(([key]) => !key.startsWith('_') && !key.endsWith('__degradation') && key !== 'rule_gate')
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, v]) => {
      const text = jsonPreview(v)
      const preview = text.length > 0 ? `${text.slice(0, 80)}${text.length > 80 ? '…' : ''}` : '(空)'
      return `- ${key}: ${preview}`
    })
  return [
    `patent_workflow_run(graph=${value.graph}): 图引擎执行 ${value.steps ?? 0} 超步，完成状态: ${completion}`,
    ...keyLines,
    ...(degradedMarks.length > 0 ? ['', '⚠️ 降级标记:', ...degradedMarks] : ['', '✅ 无降级']),
    `规则门 status: ${ruleGateStatus(graphState)}`,
    value.checkpointNote ?? '检查点: 无',
    value.persistNote ?? '',
    ...(value.interruptNote !== undefined ? [value.interruptNote] : []),
  ].join('\n')
}

/**
 * Render the canonical run value into model-facing prose.
 * @param value - the run result.
 * @returns the multi-line result, or the soft-outcome message.
 */
export function renderWorkflowRun(value: PatentWorkflowRunOutput): string {
  if (!value.ok) return `patent_workflow_run: ${value.error ?? '失败'}`
  if (value.background === true && value.jobId !== undefined) {
    return `patent_workflow_run(${value.manifestId}): 已在后台启动 job ${value.jobId}——用 job_output 收集结果，job_kill 停止。`
  }
  if (value.mode === 'graph') return renderGraphRun(value)
  return renderWorkflowResultText({
    toolName: 'patent_workflow_run',
    result: {
      manifestId: value.manifestId,
      summary: textOrEmpty(value.summary),
      completed: value.completed,
    },
    stageLines: renderWorkflowStageLines({ stages: listOrEmpty(value.stages) }),
    ...(value.filingReview === undefined ? {} : { filingReviewLines: renderFilingReviewReport(value.filingReview) }),
    ...(value.artifactsResolved !== undefined
      ? {
        artifactNote: artifactReceiptNote({
          resolved: value.artifactsResolved,
          overridden: value.artifactsOverridden ?? [],
        }),
      }
      : {}),
    ...(value.planNote !== undefined ? { planNote: value.planNote } : {}),
    persistNote: value.persistNote ?? '',
    checkSection: '',
    ...(value.interruptNote !== undefined ? { interruptNote: value.interruptNote } : {}),
    ...(value.resumeNote !== undefined ? { resumeNote: value.resumeNote } : {}),
  })
}

/** Figure-analysis entry: a usable figure and its reference numbers. */
const FIGURE_ANALYSIS_ENTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    figureNumber: { type: 'integer', description: 'Figure number (positive).' },
    usable: { type: 'boolean', required: true, description: 'Whether the figure is usable.' },
    components: {
      type: 'array',
      required: true,
      description: 'Reference numbers visible in the figure.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          refNumber: { type: 'string', required: true, description: 'Reference number as printed in the figure.' },
        },
      },
    },
  },
} as const

/** Structured form of the figure-analysis list; a JSON string stays accepted for recorded calls. */
const FIGURE_ANALYSIS_PARAMETER = {
  oneOf: [
    { type: 'array', items: FIGURE_ANALYSIS_ENTRY_SCHEMA },
    { type: 'string' },
  ],
} as const

/** The earlier invalidation decision a request may repeat. */
const PRIOR_INVALIDATION_DECISION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    grounds: {
      type: 'array',
      required: true,
      description: 'Ground ids from the grounds stage vocabulary (novelty, inventiveness, disclosure, claim-clarity, amendment, utility-model-subject-matter).',
      items: { type: 'string' },
    },
    evidenceIds: {
      type: 'array',
      description: 'Evidence ids the earlier decision relied on.',
      items: { type: 'string' },
    },
  },
} as const

const PRIOR_INVALIDATION_DECISION_PARAMETER = {
  oneOf: [PRIOR_INVALIDATION_DECISION_SCHEMA, { type: 'string' }],
} as const

/**
 * Array-of-object parameter with a JSON-text fallback. The fallback preserves
 * calls recorded before the structured schema; new callers send the array.
 */
const OBJECT_ARRAY_PARAMETER = {
  oneOf: [
    { type: 'array', items: { type: 'object', additionalProperties: true } },
    { type: 'string' },
  ],
} as const

/**
 * Inputs of the contested-program (invalidation / reexamination) stages, grouped
 * so the request-period and res judicata inputs stay beside each other.
 */
const ADMISSIBILITY_PARAMETERS = {
  rejectionDecisionDeliveryDate: { type: 'string', description: 'Delivery date of the rejection decision (parseable date), i.e. the date the applicant received it. For electronic delivery, use the date the decision entered the electronic system. The 15-day presumed receipt for a mailed decision is not added by this tool; pass the date it was deemed received. The admissibility stage measures the three-month reexamination-request period from it.' },
  requestDate: { type: 'string', description: 'Date the reexamination request was filed (parseable date). admissibility reports a request filed after the period as blocking, or as a warning when recoveryRequested is true.' },
  recoveryRequested: { type: 'boolean', description: 'Whether a right-recovery procedure was filed for a late reexamination request.' },
  priorInvalidationDecision: {
    ...PRIOR_INVALIDATION_DECISION_PARAMETER,
    description: 'The earlier invalidation decision this request may repeat, as `{ grounds: string[], evidenceIds?: string[] }`; ground ids are the grounds stage vocabulary (novelty, inventiveness, disclosure, claim-clarity, amendment, utility-model-subject-matter), and evidenceIds use each evidence entry id (id, evidenceId, publication number, patent number, title, or name, in that order). admissibility blocks a request whose grounds and evidence both match it, and warns when only one side matches.',
  },
  requester: { type: 'string', description: 'Party filing the request. admissibility compares it with patentee on a reexamination manifest and warns when they differ (复审请求应由被驳回申请的申请人提出).' },
  patentee: { type: 'string', description: 'Applicant of the rejected application (复审) or patentee (无效). admissibility compares it with requester.' },
} as const

/**
 * Build the `patent_workflow_run` tool.
 * @param deps - model port, search, working directory, and handler registry.
 * @returns a registry-ready tool definition.
 */
export function createPatentWorkflowRunTool(deps: PatentWorkflowRunDeps = {}): ToolDefinition {
  const manifests = new Map(builtinPatentManifests.map(manifest => [manifest.id, manifest]))
  /** Live background runs keyed by resolved case directory and manifest id, owned by this tool instance. */
  const liveBackgroundRuns = new Map<string, JobId>()

  return defineTool({
    name: 'patent_workflow_run',
    description: DESCRIPTION,
    parameters: {
      manifestId: { type: 'string', description: "Workflow manifest id. Defaults to 'patent_disclosure_v1'." },
      graph: {
        type: 'string',
        enum: ['novelty', 'inventiveness', 'enablement', 'citation-check'],
        description: 'Domain graph to run end-to-end (takes precedence over manifestId).',
      },
      resumeCheckpointId: { type: 'string', description: 'Graph checkpoint id from a previous interrupted run; resumes from it.' },
      approveCheckpointId: { type: 'string', description: 'Graph checkpoint id to grant and resume past (approves the gate).' },
      approveStageIds: {
        type: 'array',
        items: { type: 'string' },
        description: "Manifest stage ids of already-approved approval gates (e.g. ['review_gate']). With caseId and a saved interruption, resumes at the gate and reuses earlier outputs; otherwise reruns the whole manifest. Refused when this deployment's approveStageGates is on, because the gate asks the approval service instead.",
      },
      resumePaused: {
        type: 'boolean',
        description: 'Continue a paused manifest run from its persisted recovery point without approval grants; the gate asks again (approval service when approveStageGates is on, otherwise it pauses). Requires caseId and cannot be combined with approveStageIds or artifacts. Manifest path only.',
      },
      artifacts: {
        type: 'array',
        description: 'Previous-round named artifacts to inject, each `{ name, ref }`. `ref` is `<name>@<12-hex sha256 digest>` from `<caseDir>/artifacts/`. Requires caseId; duplicate names and two names mapping to the same state key are rejected; a missing ref or a digest mismatch fails the call instead of falling back to the newest version; refused only when the run actually resumes from a saved recovery point, while a fresh run accepts both. An artifact fully overridden by an explicit `claims` writes no state key and does not block a resume. In an `oa_response` manifest, `oa_previous_claims` requires an explicit `claims` argument. `claims_draft` maps to `claims`; outside an `oa_response` manifest, `oa_previous_claims` supplies `previous_claims` and, without an explicit `claims` argument, also `claims`. Manifest path only.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: {
              type: 'string',
              required: true,
              description: 'Artifact name: claims_draft, spec_draft, claim_strategy, feature_table, search_summary, response_plan, oa_previous_claims, or oa_previous_claim_strategy.',
            },
            ref: {
              type: 'string',
              required: true,
              description: '`<name>@<12-hex digest>` reference to a stored artifact.',
            },
          },
        },
      },
      caseId: { type: 'string', description: 'Optional case id enabling run/checkpoint persistence.' },
      input: { type: 'string', required: true, description: 'Initial material consumed by the extract atoms.' },
      claims: { type: 'string', description: 'Claims text, when supplied separately from `input` (e.g. the office action as input plus the claims under review); element-level atoms then read the claims instead of the initial material.' },
      title: { type: 'string', description: 'Invention title for the drafted specification; passed to the specification checker as the title field.' },
      abstract: { type: 'string', description: 'Abstract text; the specification checker validates its length, keywords, claim references, reference-mark parentheses, and advertising words.' },
      background: { type: 'string', description: 'Background-technique text; the specification drafting stage writes it into 背景技术 instead of leaving a drafting placeholder.' },
      patentType: { type: 'string', enum: ['invention', 'utility_model'], description: 'Patent type; a utility model must have drawings, and an omitted type is checked as an invention with a warning.' },
      hasDrawings: { type: 'boolean', description: 'Whether the application has drawings; the specification checker infers it from figure numbers and figure analysis when omitted.' },
      figureAnalysis: {
        ...FIGURE_ANALYSIS_PARAMETER,
        description: 'Figure-analysis entries `{figureNumber?, usable, components:[{refNumber}]}`. Enables drawing-mark consistency checks.',
      },
      figureFiles: { type: 'array', items: { type: 'string' }, description: 'Drawing file paths (optional): the figure-analysis stage runs analyze_patent_figure on each; empty means no drawings and the stage skips explicitly.' },
      drawingCount: { type: 'integer', description: 'Declared drawing count; compared with the drawing-description entries.' },
      abstractFigureNumber: { type: 'integer', description: 'Abstract figure number from the request form; checked against the existing figure numbers.' },
      draft: {
        ...SPEC_DRAFT_SCHEMA,
        description: 'Controlled SpecDraft for patent_filing_review_v1. Text, title, patentType, figureFiles count and abstractFigure are derived from the draft and audited directly; do not also pass claims/title/abstract/patentType/hasDrawings/figureFiles/drawingCount/abstractFigureNumber. Managed calls omit draft and use the committed managed draft revision.',
      },
      draft_resource_id: {
        type: 'string',
        description: 'Managed filing review only: committed patent.filing.draft resource id paired with draft_revision_id; omitted together to use the unique current draft head. Non-managed calls reject it.',
      },
      draft_revision_id: {
        type: 'string',
        description: 'Managed filing review only: exact committed draft revision id paired with draft_resource_id.',
      },
      numeralTable: {
        oneOf: [
          {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                numeral: { type: 'string', required: true, description: 'Registered figure reference number.' },
              },
            },
          },
          { type: 'string' },
        ],
        description: 'Figure numeral table entries `{ numeral }` for patent_filing_review_v1, or their JSON text. Missing entries leave figure checks unassessed.',
      },
      figureEvidenceRefs: {
        type: 'array',
        items: { type: 'string' },
        description: 'Content-addressed figure evidence refs audited by patent_filing_review_v1 (e.g. `figure_acceptance@<64 hex>`); included in the versioned draft digest.',
      },
      filingDate: { type: 'string', description: 'Application filing date (e.g. 2024-06-01 or 2024年6月1日). The time-baseline stage uses it for the prior-art cutoff; without it or priorityDate that stage degrades.' },
      priorityDate: { type: 'string', description: 'Earliest priority date. The earlier of it and filingDate becomes the prior-art cutoff.' },
      chartTargets: {
        ...OBJECT_ARRAY_PARAMETER,
        description: 'claim-chart target objects (default empty). Each entry is `{ id, kind, title?, source_path?, text? }`; a product target with neither source_path nor text inherits input as inline evidence, so its coverage rows stay verifiable.',
      },
      maxResults: { type: 'number', description: 'Max prior-art search results (default 5).' },
      maxClaims: { type: 'integer', description: 'Claim-count ceiling from the drafting instruction (optional). claim-strategy builds the dependent tree within it; a rendered draft that still exceeds it fails with claim-count instead of silently dropping claims.' },
      priorArt: {
        ...OBJECT_ARRAY_PARAMETER,
        description: 'Existing prior-art evidence entries as an array. citation-check grounds citations against these; prior-art-filter reads publicationDate (yyyy-MM-dd), a24Exception (A24.1–A24.4), and a24DisclosureSource (applicant|derived-from-applicant|unauthorized-disclosure) when the entries reach its stage, and measures the grace period from the earliest priorityDate.' },
      conflictingApplications: {
        ...OBJECT_ARRAY_PARAMETER,
        description: 'Conflicting-application candidates as an array. Each entry carries filingDate and publicationDate (yyyy-MM-dd), optional priorityDate, and sameInvention (boolean, judged by the caller). The conflicting-application stage applies A22.2 second sentence: filed before the target date, published on or after it, same invention.' },
      evidence: {
        ...OBJECT_ARRAY_PARAMETER,
        description: 'Evidence entries as an array for the invalidation/reexamination evidence-check stage. Entries may carry title/name, type (现有技术/外文证据/域外证据/证人证言...), sourceUri, submittedAt, publicationDate, translated, notarized, legalized, witness, grounds/claimRefs, contentHash+snippet. Late entries without lateJustification are blocking findings.' },
      evidenceDeadline: { type: 'string', description: 'Evidence submission deadline (parseable date). evidence-check compares each entry submittedAt against it and reports late entries without a justification as blocking.' },
      ...ADMISSIBILITY_PARAMETERS,
      planMode: { type: 'string', enum: ['full', 'auto'], description: 'Manifest path only: full runs the base manifest; auto compiles a plan when the deployment enables plan compilation. Defaults to the deployment setting.' },
      groundsText: { type: 'string', description: 'Text used to identify asserted grounds for plan compilation; defaults to input. Pass the program document that cites the grounds when input is a response or another party document.' },
      run_in_background: { type: 'boolean', description: 'Manifest path only: register the run as a background job and return its id immediately (collect with job_output, stop with job_kill) instead of holding the turn until every stage finishes. Defaults to false.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          mode: { type: 'string', required: true, enum: ['manifest', 'graph'] },
          manifestId: { type: 'string', required: true },
          graph: { type: 'string' },
          steps: { type: 'integer' },
          completed: { type: 'boolean' },
          summary: { type: 'string' },
          stages: { type: 'array' },
          degradedSteps: { type: 'array', items: { type: 'string' } },
          persistNote: { type: 'string' },
          runId: { type: 'string' },
          resumeNote: { type: 'string' },
          artifactsResolved: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                digest: { type: 'string', required: true },
                stageId: { type: 'string', required: true },
              },
            },
          },
          artifactsOverridden: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                name: { type: 'string', required: true },
                digest: { type: 'string', required: true },
              },
            },
          },
          persistWarning: { type: 'string' },
          evidenceLedger: { type: 'json' },
          interruptNote: { type: 'string' },
          graphState: { type: 'json' },
          graphDegraded: { type: 'array' },
          checkpointId: { type: 'string' },
          checkpointNote: { type: 'string' },
          error: { type: 'string' },
          available: { type: 'array', items: { type: 'string' } },
          background: { type: 'boolean' },
          jobId: { type: 'string' },
          plan: { type: 'json' },
          planId: { type: 'string' },
          planNote: { type: 'string' },
          evaluated: { type: 'boolean' },
          filingReview: FILING_REVIEW_REPORT_SCHEMA,
          legalGapsPassed: { type: 'boolean' },
          draftQualityPassed: { type: 'boolean' },
          draftQualityReadiness: { type: 'string' },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderWorkflowRun(value) }],
    },
    async execute(input, exec) {
      const cwd = await callCwd(deps, exec)
      assertResumePausedInput(input)
      const draftResourceId = input.draft_resource_id
      const draftRevisionId = input.draft_revision_id
      if ((draftResourceId === undefined) !== (draftRevisionId === undefined)) {
        throw new PatentToolError(
          'invalid_tool_input',
          'patent_workflow_run: draft_resource_id 与 draft_revision_id 必须同时给出，或同时省略以使用当前草案头',
          { tool: 'patent_workflow_run' },
        )
      }
      const managedResolution = deps.resolveManagedScope === undefined
        ? undefined
        : await deps.resolveManagedScope(exec, input)
      if (managedResolution?.kind === 'unsupported') {
        throw new PatentToolError(
          'unsupported_tool',
          'patent_workflow_run: 受管案件当前仅适配 patent_filing_review_v1 的前台执行；其他 manifest、graph、后台运行与 artifacts 注入尚未适配受管案件',
          { tool: 'patent_workflow_run' },
        )
      }
      let managedRun: ManagedWorkflowRun | undefined
      let effectiveInput = input
      if (managedResolution !== undefined) {
        assertManagedWorkflowInput(input)
        const scope = managedResolution.scope
        const [base] = scope.baseRevisions
        if (scope.baseRevisions.length !== 1 || base === undefined || base.revisionId === null) {
          throw new PatentToolError(
            'invalid_tool_input',
            '受管提交前审核需要唯一的已提交草案基准版本',
            { tool: 'patent_workflow_run' },
          )
        }
        const revision = await scope.readRevision(base.resourceId, base.revisionId)
        const parsedDraft = decodeManagedDraft(revision.bytes)
        const { figureContents, ...draftFields } = parsedDraft
        const draft = figureContents === undefined
          ? draftFields
          : { ...draftFields, figureContents: figureContents.map(item => ({ ...item })) }
        const matterId = String(scope.matterId)
        managedRun = {
          scope,
          runId: `${matterId}__${FILING_REVIEW_MANIFEST_ID}__${scope.context.operationId}`,
          draftRef: `filing-draft:${base.resourceId}@${base.revisionId}:${revision.snapshotDigest}`,
        }
        effectiveInput = { ...input, caseId: matterId, draft }
      }
      if (draftResourceId !== undefined && managedRun === undefined) {
        throw new PatentToolError(
          'invalid_tool_input',
          'patent_workflow_run: draft_resource_id/draft_revision_id 仅用于受管案件提交前审核；当前调用不是受管案件',
          { tool: 'patent_workflow_run' },
        )
      }
      if (effectiveInput.graph !== undefined) {
        assertGraphRunInput(effectiveInput, deps)
        return executeGraphRun(effectiveInput, deps, cwd, exec)
      }

      const manifestId = effectiveInput.manifestId ?? 'patent_disclosure_v1'
      const manifest: WorkflowManifest | undefined = manifests.get(manifestId)
      if (!manifest) {
        const available = [...manifests.keys()]
        return {
          ok: false,
          mode: 'manifest' as const,
          manifestId,
          error: `未知 manifest "${manifestId}"（可用: ${available.join(', ')}）`,
          available,
        }
      }
      try {
        validateWorkflowManifest(manifest)
      } catch (err) {
        /* v8 ignore next 6 -- every built-in manifest validates; kept as a fail-safe for future catalog edits. */
        return {
          ok: false,
          mode: 'manifest' as const,
          manifestId,
          error: `manifest 校验失败: ${err instanceof Error ? err.message : String(err)}`,
        }
      }

      assertManifestInput(manifest, effectiveInput)
      const filing = manifest.id === FILING_REVIEW_MANIFEST_ID ? prepareFilingInputs(effectiveInput) : undefined

      if (deps.approveStageGates === true
        && input.approveStageIds !== undefined
        && input.approveStageIds.length > 0) {
        // 部署已选择由审批服务取用户决策：模型自报的放行列表一律不作为依据，
        // 后台运行同样如此，否则换个运行方式就能绕开审批门。
        throw new PatentToolError(
          'invalid_tool_input',
          'patent_workflow_run: 本部署的审批门直接询问 approval 服务（approveStageGates），approveStageIds 不再作为放行依据；去掉该参数后重跑，让每个审批门自行取用户决策。关闭 approveStageGates 才接受该参数。',
          { tool: 'patent_workflow_run' },
        )
      }
      const provider = buildManifestProvider(deps, exec, manifestId, effectiveInput.caseId)
      const resolvedArtifacts = managedRun === undefined
        ? await resolveManifestArtifacts(effectiveInput, manifest, deps, cwd)
        : undefined
      // Input parsing happens here, not inside the run: malformed arguments must
      // fail the call, never register a job that then reports its own failure.
      const runInput: ManifestRunInput = {
        manifest,
        deps,
        provider,
        ctx: buildRunContext(effectiveInput, resolvedArtifacts, deps.searchCoverage, filing),
        input: effectiveInput,
        cwd,
        callId: exec.callId,
        ...(filing !== undefined ? { filing } : {}),
        ...(resolvedArtifacts !== undefined ? { artifacts: resolvedArtifacts } : {}),
        ...(exec.agent !== undefined ? { agent: exec.agent } : {}),
        ...(managedRun !== undefined ? { managed: managedRun } : {}),
      }
      if (effectiveInput.run_in_background !== true) {
        return await runManifest(runInput, exec.signal)
      }
      const jobs = deps.jobs?.()
      if (jobs === undefined) {
        throw new PatentToolError(
          'setup_required',
          'patent_workflow_run: 本会话未启用后台任务，run_in_background 不可用；去掉该参数前台执行。',
          { tool: 'patent_workflow_run' },
        )
      }
      return startBackgroundManifestRun(jobs, exec.agent?.id, runInput, liveBackgroundRuns)
    },
  })
}

/** 拒绝与 resumePaused 语义冲突的参数组合。 */
function assertResumePausedInput(input: PatentWorkflowRunInput): void {
  if (input.resumePaused !== true) return
  if (input.graph !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: resumePaused 仅支持 manifest 路径；graph 路径用 resumeCheckpointId 续跑。去掉 resumePaused 或改用 manifest 路径。',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.caseId === undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: resumePaused 需要 caseId 才能定位已保存的中断记录；补上 caseId 或去掉 resumePaused。',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.approveStageIds !== undefined && input.approveStageIds.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: resumePaused 与 approveStageIds 不能同时使用；resumePaused 让门重新询问，approveStageIds 直接放行，两者语义相反。只保留一项。',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.artifacts !== undefined && input.artifacts.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: resumePaused 与 artifacts 不能同时使用；续跑会从恢复点补采阶段产出，显式注入会与补采争同一批 state 键。去掉其中一项后重试。',
      { tool: 'patent_workflow_run' },
    )
  }
}

/** 拒绝 graph 路径不支持的 manifest 参数与审批开关组合。 */
function assertGraphRunInput(input: PatentWorkflowRunInput, deps: PatentWorkflowRunDeps): void {
  if (input.draft !== undefined || input.numeralTable !== undefined || input.figureEvidenceRefs !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: draft / numeralTable / figureEvidenceRefs 仅支持 patent_filing_review_v1 manifest；graph 路径不能使用。',
      { tool: 'patent_workflow_run' },
    )
  }
  if (deps.approveStageGates === true && input.approveCheckpointId !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: 本部署的审批门直接询问 approval 服务（approveStageGates），approveCheckpointId 不再作为放行依据；去掉该参数后重跑，让审批门自行取用户决策。关闭 approveStageGates 才接受该参数。',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.artifacts !== undefined && input.artifacts.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: artifacts 仅支持 manifest 路径；graph 路径没有 manifest 阶段与制品 state 键。去掉 artifacts 或改用 manifest 路径。',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.run_in_background === true) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: run_in_background 仅支持 manifest 路径，graph 路径只有前台执行一种方式；需要后台化时改用 manifest 路径。',
      { tool: 'patent_workflow_run' },
    )
  }
}

/** 拒绝 filing 专用字段与 manifest 错配或向 filing manifest 传入续跑参数。 */
function assertManifestInput(manifest: WorkflowManifest, input: PatentWorkflowRunInput): void {
  if (manifest.id === FILING_REVIEW_MANIFEST_ID) {
    if (input.caseId === undefined) {
      throw new PatentToolError(
        'invalid_tool_input',
        'patent_workflow_run: patent_filing_review_v1 需要 caseId：审核 receipt 写入 <caseDir>/artifacts/，供成文按内容寻址引用重读。',
        { tool: 'patent_workflow_run' },
      )
    }
    if (input.resumePaused === true || (input.approveStageIds !== undefined && input.approveStageIds.length > 0)) {
      throw new PatentToolError(
        'invalid_tool_input',
        'patent_workflow_run: patent_filing_review_v1 不做回退改写或续跑；修改草案后请用新 run 与新 draftDigest 重跑，不要带 resumePaused / approveStageIds。',
        { tool: 'patent_workflow_run' },
      )
    }
  } else if (input.draft !== undefined || input.numeralTable !== undefined || input.figureEvidenceRefs !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: draft / numeralTable / figureEvidenceRefs 仅支持 patent_filing_review_v1 manifest；其他 manifest 请使用对应的 claims/title/abstract/figureAnalysis 参数。',
      { tool: 'patent_workflow_run' },
    )
  }
}

/** 解析 manifest 路径的显式制品输入并校验答复轮权项覆盖约束。 */
async function resolveManifestArtifacts(
  input: PatentWorkflowRunInput,
  manifest: WorkflowManifest,
  deps: PatentWorkflowRunDeps,
  cwd: string,
): Promise<ResolvedWorkflowArtifacts | undefined> {
  const artifactInputs = input.artifacts ?? []
  if (artifactInputs.length === 0) return undefined
  if (input.caseId === undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: artifacts 需要 caseId 才能定位案件级制品目录 <caseDir>/artifacts/；补上 caseId 或去掉 artifacts。',
      { tool: 'patent_workflow_run' },
    )
  }
  const artifactCaseDir = resolveCaseDir(
    input.caseId,
    cwd,
    deps.workRoot,
    deps.allowCasePath === true,
  )
  const resolvedArtifacts = await resolveWorkflowArtifactInputs(artifactCaseDir, artifactInputs, {
    claimsProvided: input.claims !== undefined && input.claims.trim().length > 0,
    store: artifactStore(cwd, deps.workRoot, deps.allowCasePath === true),
  })
  if (manifest.caseType === 'oa_response'
    && resolvedArtifacts.resolved.some(artifact => artifact.name === 'oa_previous_claims')
    && (input.claims === undefined || input.claims.trim().length === 0)) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: 答复轮注入 oa_previous_claims 时必须同时传本轮 claims；否则该制品会同时填 previous_claims 与 claims，形成自身与自身的 diff。补上 claims，或去掉 oa_previous_claims。',
      { tool: 'patent_workflow_run' },
    )
  }
  return resolvedArtifacts
}

/** 一次 manifest 运行的全部输入；前台调用与后台 job 走同一条执行路径。 */
interface ManifestRunInput {
  /** The manifest to run. */
  manifest: WorkflowManifest
  /** Tool dependencies carrying the handler registry. */
  deps: PatentWorkflowRunDeps
  /** The assembled stage provider (built before a background job registers, so a missing model fails the call, not the job). */
  provider: StageProvider
  /** The workflow context mapped from the parsed arguments. */
  ctx: WorkflowContext
  /** The tool call arguments. */
  input: PatentWorkflowRunInput
  /** Prepared filing-review draft inputs and digest projection (`patent_filing_review_v1` only). */
  filing?: PreparedFilingInputs
  /** Resolved previous-round artifacts injected into the run context, when supplied. */
  artifacts?: ResolvedWorkflowArtifacts
  /** Working directory the run paths resolve against. */
  cwd: string
  /** The calling tool call, so a gate approval attaches to the same call. */
  callId: ToolCallId
  /** Calling agent whose session records the run's evidence ledger, when present. */
  agent?: NonNullable<ToolRunContext['agent']>
  /** Managed filing-review operation state; absent for legacy runs. */
  managed?: ManagedWorkflowRun
}

/** Managed operation state carried from scope resolution through receipt registration. */
interface ManagedWorkflowRun {
  /** Guarded per-call managed operation scope. */
  readonly scope: CaseToolScope
  /** Deterministic run identity recorded in the filing-review receipt. */
  readonly runId: string
  /** Exact draft revision reference recorded on the receipt candidate. */
  readonly draftRef: string
}

const managedDraftDecoder = new TextDecoder('utf-8', { fatal: true })

/** Reject managed request forms that would bypass the committed draft or write legacy artifacts. */
function assertManagedWorkflowInput(input: PatentWorkflowRunInput): void {
  if (input.draft !== undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: 受管 patent_filing_review_v1 不接受内联 draft：草案必须来自已提交的受管专利成文草案资源版本，请省略 draft 并使用 draft_resource_id/draft_revision_id 或唯一当前草案头',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.run_in_background === true) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: 受管 patent_filing_review_v1 当前只支持前台执行，请去掉 run_in_background',
      { tool: 'patent_workflow_run' },
    )
  }
  if (input.artifacts !== undefined && input.artifacts.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: 受管 patent_filing_review_v1 不接受 artifacts 注入，请去掉 artifacts 后重试',
      { tool: 'patent_workflow_run' },
    )
  }
}

/** Decode committed managed draft bytes into the validated controlled draft. */
function decodeManagedDraft(bytes: Uint8Array): SpecDraft {
  let raw: unknown
  try {
    raw = JSON.parse(managedDraftDecoder.decode(bytes))
  } catch (error) {
    throw new PatentToolError(
      'invalid_tool_input',
      `patent_workflow_run: 受管草案版本不是有效 JSON：${errorMessage(error)}`,
      { tool: 'patent_workflow_run' },
    )
  }
  try {
    return serializeManagedFilingDraft(raw).draft
  } catch (error) {
    throw new PatentToolError(
      'invalid_tool_input',
      errorMessage(error),
      { tool: 'patent_workflow_run' },
    )
  }
}

/**
 * Assemble the manifest path's StageProvider. Fails loud without a model
 * client: an echo stub would silently "complete" every stage.
 * @param deps - tool dependencies carrying the model port.
 * @param exec - the calling tool context (the model port resolves against its agent).
 * @param manifestId - manifest id for the call-site log entry.
 * @param caseId - optional case identity propagated to the atoms.
 * @returns the provider.
 */
function buildManifestProvider(
  deps: PatentWorkflowRunDeps,
  exec: Pick<ToolRunContext, 'agent'>,
  manifestId: string,
  caseId: string | undefined,
): StageProvider {
  const provider = buildWorkflowProvider(
    bindModel(deps, exec, manifestId),
    { ...(caseId !== undefined ? { caseId } : {}) },
  )
  if (!provider) {
    throw new PatentToolError(
      'setup_required',
      'patent_workflow_run: 未提供模型客户端（deps.model 缺失），无法执行原子阶段。请在有模型会话中调用。',
    )
  }
  return provider
}

/**
 * Resolve the live-gate participants for this call: the deployment opted in,
 * the approval lookup is wired and resolves a service, a calling agent exists
 * to attribute the question, and the run stays in the caller's turn (a
 * background job outlives it, and the service only answers inside an open
 * turn). A deployment that opted in without a mounted service leaves the gate
 * as a pause; `approveStageIds` is still refused because the opt-in was
 * declared.
 * @param deps - tool dependencies carrying the opt-in and the approval lookup.
 * @param input - the tool call arguments.
 * @param agent - the calling agent, when the call has one.
 * @returns the approval lookup and agent, or undefined when gates stay pauses.
 */
function liveGateTarget(
  deps: PatentWorkflowRunDeps,
  input: PatentWorkflowRunInput,
  agent: ToolRunContext['agent'],
): { lookup: () => ApprovalFace | undefined; agent: NonNullable<ToolRunContext['agent']> } | undefined {
  const lookup = deps.approval
  if (deps.approveStageGates !== true
    || lookup === undefined
    || agent === undefined
    || input.run_in_background === true
    || lookup() === undefined) {
    return undefined
  }
  return { lookup, agent }
}

/**
 * Build the stage-handler registry for one run.
 *
 * A foreground call in a deployment that opted into `approveStageGates` swaps
 * the default `approval-gate` for the live one, so the gate asks the deployment
 * instead of trusting the caller's `approveStageIds`. A background job keeps
 * the default gate: the approval service only answers inside an open turn, and
 * the job outlives the turn that started it.
 * @param run - the run inputs carrying the agent, call id, and approval lookup.
 * @param signal - the run's cancellation, forwarded to the approval question.
 * @returns the base registry or a private copy with the live gate registered.
 */
function runHandlerRegistry(run: ManifestRunInput, signal: AbortSignal): StageHandlerRegistry {
  const base = run.deps.handlers ?? globalStageHandlerRegistry
  const target = liveGateTarget(run.deps, run.input, run.agent)
  if (target === undefined) return base
  return withLiveApprovalGate(base, {
    agent: target.agent,
    callId: run.callId,
    manifestId: run.manifest.id,
    service: target.lookup,
    signal,
  })
}

/**
 * Compile a deterministic plan when the deployment enables it.
 * @param run - the run inputs.
 * @param workflow - the patent workflow service, when mounted.
 * @returns the compiled plan, or undefined when compilation is off or fails open.
 */
function compileRunPlan(
  run: ManifestRunInput,
  workflow: PlanWorkflowSeam | undefined,
): CompiledPlan | undefined {
  if (workflow === undefined) return undefined
  const configured = workflow.config?.planCompilation ?? 'off'
  const mode = run.input.planMode ?? (configured === 'off' ? 'full' : 'auto')
  if (mode !== 'auto' || configured === 'off') return undefined
  const program = resolvePlanProgram(run.manifest)
  if (program === undefined) return undefined
  const signal = derivePlanSignal(
    program,
    run.input.groundsText ?? run.input.input,
    run.input.groundsText !== undefined ? 'grounds_text' : 'input',
  )
  try {
    return compilePlan(run.manifest, signal, coverageForProgram(program), {
      mode: configured,
      atomNames: new Set(globalAtomRegistry.list().map(atom => atom.name)),
      projections: CONSUME_PROJECTION_KEYS,
    })
  } catch {
    /* v8 ignore next -- built-in manifests compile; this is the fail-open safety net. */
    return undefined
  }
}

/** Artifact receipts rendered into one model-facing line. */
type ArtifactReceipts = ArtifactResolutionReceipt

/** Render the artifact resolution receipt as one model-facing line. */
function artifactReceiptNote(receipts: ArtifactReceipts): string {
  const resolved = receipts.resolved.map(item => `${item.name}@${item.digest}（${item.stageId}）`).join('、')
  if (receipts.overridden.length === 0) return `制品: 已解析 ${resolved}`
  const overridden = receipts.overridden.map(item => `${item.name}@${item.digest}`).join('、')
  return `制品: 已解析 ${resolved}；显式 claims 优先，未注入 ${overridden}`
}

/** Render the compiled plan as one model-facing line. */
function renderPlanNote(plan: CompiledPlan): string {
  const selection = plan.selection
  const skipped = selection.skipped.length === 0
    ? '无跳过阶段'
    : `跳过 ${String(selection.skipped.length)} 个（${selection.skipped.map(item => `${item.stageId}: ${item.detail}`).join('；')}）`
  return `计划${selection.applied ? '' : '（影子，未生效）'}: 执行 ${String(selection.executed.length)} 个阶段；${skipped}`
}

/**
 * 中断（审批门或调用方取消）面向模型的一行说明。
 * @param result - 本次运行结果。
 * @param totalStages - 本次 manifest 的阶段总数。
 * @returns 说明文字；运行未中断时为 undefined。
 */
function renderInterruptNote(result: WorkflowRunResult, totalStages: number): string | undefined {
  const interrupted = result.interrupted
  if (interrupted === undefined) return undefined
  if (interrupted.data['cancelled'] === true) {
    return `⏹ 已取消: 已执行 ${String(result.stages.length)}/${String(totalStages)} 阶段，运行记录与恢复点已保留——带 resumePaused 重跑可从 "${interrupted.stageId}" 继续`
  }
  const outcome = interrupted.data['outcome']
  if (typeof outcome === 'string') {
    return `⏸ 审批门未放行（${outcome}）: "${interrupted.stageId}"（${interrupted.message}）——后续阶段未执行；不要用 approveStageIds 绕过本次决定`
  }
  return `⏸ 审批门暂停: "${interrupted.stageId}"（${interrupted.message}）——等待人工确认；带 resumePaused 重跑可从本阶段继续并让门重新询问（开关关闭时也可带 approveStageIds 放行）`
}

/**
 * Render the model-facing line for a paused graph run.
 * @param interrupted - graph interrupt node, message, and handler data.
 * @param approveStageGates - whether the deployment refuses self-declared checkpoint grants.
 * @returns the interrupt note.
 */
function renderGraphInterruptNote(
  interrupted: { node: string; message: string; data: Record<string, unknown> },
  approveStageGates: boolean,
): string {
  const outcome = interrupted.data['outcome']
  if (approveStageGates) {
    const heading = typeof outcome === 'string' ? `审批门未放行（${outcome}）` : '审批门暂停'
    return `⏸ ${heading}: "${interrupted.node}"（${interrupted.message}）——本部署的审批门直接询问 approval 服务（approveStageGates），approveCheckpointId 已被拒绝；重新前台运行或用 resumeCheckpointId 续跑可让审批门再次询问`
  }
  return `⏸ 审批门暂停: "${interrupted.node}"（${interrupted.message}）——用 approveCheckpointId 授权并续跑（resumeCheckpointId 不授权）`
}

/**
 * Execute one manifest run and map its result into the tool's canonical value.
 * Foreground calls pass the tool-call signal; a background job passes its own,
 * because the run outlives the call that started it.
 * @param run - the run inputs (manifest, provider, arguments, cwd).
 * @param signal - cancellation signal for this run.
 * @param onStage - stage-advance notification, when the caller reports progress.
 * @returns the canonical run output.
 */
async function runManifest(
  run: ManifestRunInput,
  signal: AbortSignal,
  onStage?: (stageId: string, index: number, total: number) => void,
): Promise<PatentWorkflowRunOutput> {
  const { manifest, provider, ctx: workflowCtx, input, cwd } = run
  const executor = createChainStageExecutor(provider, 'patent_workflow_run')
  const workflow = run.deps.workflow?.()
  const plan = compileRunPlan(run, workflow)
  if (plan !== undefined) {
    workflow?.appendPlanCompiledEvent(run.agent, plan.selection, input.caseId)
    if (plan.selection.applied) workflowCtx.plan_selection = plan.selection
  }
  const effectiveManifest = plan?.selection.applied === true ? plan.manifest : manifest
  let finalState: Readonly<PipelineState> = {}
  const { result, persistTarget, resume } = await runWorkflowWithPersist(effectiveManifest, workflowCtx, executor, {
    onComplete: ({ state }) => { finalState = state },
    handlers: runHandlerRegistry(run, signal),
    atoms: globalAtomRegistry,
    provider,
    signal,
    ...(onStage !== undefined ? { onStage } : {}),
    caseId: run.managed === undefined ? input.caseId : undefined,
    cwd,
    ...(run.deps.workRoot === undefined ? {} : { workRoot: run.deps.workRoot }),
    allowCasePath: run.deps.allowCasePath === true,
    ...(input.approveStageIds !== undefined && input.approveStageIds.length > 0
      ? { approvalGrants: input.approveStageIds }
      : {}),
    ...(input.resumePaused === true ? { resumePaused: true } : {}),
    // Only actual state writes contend with resume backfill; an artifact fully
    // overridden by an explicit claims argument does not.
    artifactInjection: run.artifacts !== undefined && Object.keys(run.artifacts.state).length > 0,
    ...(plan?.selection.applied === true ? { planId: plan.selection.planId } : {}),
    ...(workflow !== undefined
      ? {
        run: (m, c, e, o, agent) => workflow.runWorkflow(m, c, e, o, agent),
        agent: run.agent,
      }
      : {}),
  })

  let persistNote: string
  if (run.managed !== undefined) {
    persistNote = `持久化: 受管案件操作 ${run.managed.runId}（未写旧案卷目录）`
  } else if (persistTarget !== undefined) {
    persistNote = await writeRunArtifacts(persistTarget, effectiveManifest, result, plan?.selection, run.artifacts)
  } else {
    persistNote = '持久化: 未启用（未提供 caseId）'
  }
  const wantsResume = input.resumePaused === true
    || (input.approveStageIds !== undefined && input.approveStageIds.length > 0)
  let resumeNote: string | undefined
  if (wantsResume) {
    if (resume === undefined) {
      resumeNote = '续跑: 未找到可恢复的中断记录，本次整次重跑'
    } else {
      resumeNote = `续跑: 复用 ${resume.fromRunId} 的门前产出，从第 ${resume.nextStageIndex + 1} 个阶段继续；原中断记录保留${input.resumePaused === true ? '；审批门会重新询问' : ''}`
    }
  }
  const interruptNote = renderInterruptNote(result, effectiveManifest.stages.length)
  // The service records the run's events on its own path; the library path has
  // no session side effect, so the tool appends them there.
  const eventRunId = run.managed?.runId ?? persistTarget?.runId
  if (workflow === undefined) appendWorkflowRunEvents(run.agent, result, eventRunId)
  const filingReview = await persistFilingReviewReceipt(run, result, finalState, persistTarget)
  if (filingReview !== undefined) appendFilingReviewEvent(run.agent, filingReview, eventRunId)
  const persistedRunId = run.managed !== undefined ? run.managed.runId : persistTarget?.runId
  const legalGapsPassed = typeof finalState.legal_gaps_passed === 'boolean' ? finalState.legal_gaps_passed : undefined
  const rawQuality = finalState.draft_quality_matrix
  const quality = typeof rawQuality === 'object' && rawQuality !== null
    ? rawQuality as Record<string, unknown>
    : undefined
  const draftQualityReadiness = typeof quality?.['readiness'] === 'string'
    ? quality['readiness']
    : undefined
  const draftQualityPassed = quality === undefined
    ? undefined
    : quality['passedAll'] === true
      && quality['failed'] === 0
      && quality['unassessed'] === 0
      && draftQualityReadiness === 'checks-clear'

  return {
    ok: true,
    mode: 'manifest',
    manifestId: manifest.id,
    completed: result.completed,
    summary: result.summary,
    stages: toJsonArray(result.stages),
    degradedSteps: result.degradedSteps,
    persistNote,
    ...(persistedRunId === undefined ? {} : { runId: persistedRunId }),
    ...(resumeNote !== undefined ? { resumeNote } : {}),
    ...(run.artifacts !== undefined
      ? {
        artifactsResolved: run.artifacts.resolved,
        ...(run.artifacts.overridden.length > 0 ? { artifactsOverridden: run.artifacts.overridden } : {}),
      }
      : {}),
    /* v8 ignore next -- the run always records its non-empty input as a MATERIAL receipt */
    ...(result.evidenceLedger !== undefined ? { evidenceLedger: result.evidenceLedger } : {}),
    ...(interruptNote !== undefined ? { interruptNote } : {}),
    /* v8 ignore next -- the built-in run stores surface no persist warning in this build. */
    ...(result.persistWarning !== undefined ? { persistWarning: result.persistWarning } : {}),
    ...(plan !== undefined
      ? {
        plan: toJsonValue(plan.selection),
        planId: plan.selection.planId,
        planNote: renderPlanNote(plan),
      }
      : {}),
    ...(filingReview === undefined ? {} : { evaluated: filingReview.receipt.evaluated, filingReview }),
    ...(legalGapsPassed === undefined ? {} : { legalGapsPassed }),
    ...(draftQualityPassed === undefined ? {} : { draftQualityPassed }),
    ...(draftQualityReadiness === undefined ? {} : { draftQualityReadiness }),
  }
}

/** 构建、内容寻址写入并返回申请文件审核 receipt；非 filing manifest 返回 undefined。 */
async function persistFilingReviewReceipt(
  run: ManifestRunInput,
  result: WorkflowRunResult,
  finalState: Readonly<PipelineState>,
  persistTarget: Awaited<ReturnType<typeof runWorkflowWithPersist>>['persistTarget'],
): Promise<FilingReviewReport | undefined> {
  if (run.manifest.id !== FILING_REVIEW_MANIFEST_ID) return undefined
  if (result.interrupted !== undefined) return undefined
  const managed = run.managed
  const caseId = managed === undefined ? run.input.caseId : String(managed.scope.matterId)
  const runId = managed === undefined ? persistTarget?.runId : managed.runId
  /* v8 ignore next 4 -- execute requires a case id and run identity before reaching receipt persistence */
  if (run.filing === undefined || caseId === undefined || runId === undefined) {
    throw new PatentToolError('invalid_tool_input', 'patent_workflow_run: patent_filing_review_v1 需要 caseId 与 draft 才能生成 receipt', { tool: 'patent_workflow_run' })
  }
  const receipt = buildFilingReviewReceipt({
    caseId,
    runId,
    draftDigest: filingDraftProjectionDigest(run.filing.projection),
    projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    completed: result.completed,
    degradedSteps: result.degradedSteps,
    state: finalState,
  })
  const expectedRef = filingReviewReceiptRef(receipt)
  if (managed !== undefined) {
    try {
      const stored = await managed.scope.artifacts.putContentAddressed('filing_review', canonicalJson(receipt))
      if (stored.ref !== expectedRef) {
        throw new PatentToolError(
          'tool_execution_failed',
          `内容寻址存储返回引用 ${stored.ref}，与 receipt 内容摘要 ${expectedRef} 不一致`,
          { tool: 'patent_workflow_run' },
        )
      }
      await managed.scope.registerCandidate({
        artifactDigests: [brandString<Digest>(`sha256:${stored.digest}`)],
        inputRefs: [
          stored.ref,
          managed.draftRef,
          ...(run.filing.figureEvidenceRefs ?? []),
        ],
      })
      return { receiptRef: stored.ref, receipt }
    } catch (error) {
      if (error instanceof HarnessError) throw error
      throw new PatentToolError(
        'tool_execution_failed',
        `patent_workflow_run: 申请文件审核 receipt ${expectedRef} 写入失败：${errorMessage(error)}`,
        { tool: 'patent_workflow_run' },
      )
    }
  }
  /* v8 ignore next 3 -- legacy filing review requires caseId and therefore produces a persist target */
  if (persistTarget === undefined) {
    throw new PatentToolError('invalid_tool_input', 'patent_workflow_run: patent_filing_review_v1 需要 caseId 才能定位 receipt 存储', { tool: 'patent_workflow_run' })
  }
  try {
    const stored = await artifactStore(run.cwd, run.deps.workRoot, run.deps.allowCasePath === true)
      .putContentAddressed(persistTarget.caseDir, 'filing_review', canonicalJson(receipt))
    if (stored.ref !== expectedRef) {
      throw new PatentToolError(
        'tool_execution_failed',
        `内容寻址存储返回引用 ${stored.ref}，与 receipt 内容摘要 ${expectedRef} 不一致`,
        { tool: 'patent_workflow_run' },
      )
    }
    return { receiptRef: stored.ref, receipt }
  } catch (error) {
    throw new PatentToolError(
      'tool_execution_failed',
      `patent_workflow_run: 申请文件审核 receipt ${expectedRef} 写入失败：${errorMessage(error)}`,
      { tool: 'patent_workflow_run' },
    )
  }
}

/**
 * Register a manifest run as a background job and return its id at once. The
 * run owns its own AbortController: once the tool call returns, the caller's
 * signal no longer speaks for this run, so `job_kill` and owner teardown are
 * what cancel it. The settled job carries the same rendered text a foreground
 * call returns, handed to the model's first `job_output` read.
 *
 * A case run writes to one deterministic artifact path per case and manifest,
 * so a second live run for the same pair would overwrite the first one's
 * record when it settles. That is refused here rather than reported after the
 * loss; runs without a case write no artifacts and are not constrained.
 * @param jobs - the job registry face.
 * @param owner - the calling agent's session, when the call has one.
 * @param run - the run inputs.
 * @returns the canonical output carrying the job id.
 * @throws PatentToolError `file_conflict` when a live run already holds this case and manifest.
 */
function startBackgroundManifestRun(
  jobs: WorkflowRunJobRegistry,
  owner: JobSpec['owner'],
  run: ManifestRunInput,
  liveBackgroundRuns: Map<string, JobId>,
): PatentWorkflowRunOutput {
  const label = `${run.manifest.id}${run.input.caseId !== undefined ? ` (${run.input.caseId})` : ''}`
  const conflictBefore = (jobId: string, crossOwner: boolean): never => {
    const next = crossOwner
      ? '它在启动它的会话中运行，当前调用无法读取或停止它；等待它结束后再启动新的。'
      : '先 job_output 收集它、或 job_kill 停止它，再启动新的。'
    throw new PatentToolError(
      'file_conflict',
      `patent_workflow_run: 案卷 ${run.input.caseId} 的 ${run.manifest.id} 已有一个后台运行（job ${jobId}）在跑，两者会写同一份运行记录与图；${next}`,
      { tool: 'patent_workflow_run', jobId },
    )
  }
  const caseKey = run.input.caseId === undefined
    ? undefined
    : `${resolveCaseDir(run.input.caseId, run.cwd, run.deps.workRoot, run.deps.allowCasePath === true)}\0${run.manifest.id}`
  if (caseKey !== undefined) {
    const live = jobs.list(owner).find(job => job.kind === 'patent-workflow'
      && job.label === label
      && (job.status === 'running' || job.status === 'stopping'))
    if (live !== undefined) conflictBefore(live.id, false)
    const active = liveBackgroundRuns.get(caseKey)
    if (active !== undefined) conflictBefore(active, true)
  }
  const startedId = jobs.start({
    kind: 'patent-workflow',
    label,
    ...(owner !== undefined ? { owner } : {}),
    run: (job) => {
      const controller = new AbortController()
      const done = (async (): Promise<JobOutcome> => {
        try {
          const value = await runManifest(run, controller.signal, (stageId, index, total) => {
            job.updateProgress(`${index + 1}/${total} ${stageId}`)
          })
          return {
            // A job cancelled by its owner still settles its run record and
            // recovery point; only the job status reports the kill.
            status: controller.signal.aborted ? 'killed' : 'completed',
            // The run either finished its stages or paused at an approval gate;
            // degraded stages are reported in the rendered result, not here.
            detail: value.interruptNote !== undefined ? 'interrupted' : 'completed',
            result: renderWorkflowRun(value),
          }
        } catch (error: unknown) {
          // 调用方取消在阶段边界收敛成可续跑的结果，不经过这里；走到这里的
          // 都是真正的失败。
          return {
            status: 'failed',
            /* v8 ignore next -- a failed run surfaces Error values; stage failures are degraded rather than thrown */
            detail: error instanceof Error ? error.message : String(error),
          }
        } finally {
          if (caseKey !== undefined) liveBackgroundRuns.delete(caseKey)
        }
      })()
      return {
        cancel: (reason?: string) => { controller.abort(reason ?? 'patent_workflow_run background job killed') },
        done,
      }
    },
  })
  if (caseKey !== undefined) liveBackgroundRuns.set(caseKey, startedId)
  return { ok: true, mode: 'manifest', manifestId: run.manifest.id, background: true, jobId: startedId }
}

/** 解析工具输入的 JSON 数组（校验失败在输入边界报错，不静默降级）。 */
function parseJsonArray(raw: string, field: string, label: string): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    /* v8 ignore next -- JSON.parse only rejects with Error values. */
    const detail = err instanceof Error ? err.message : String(err)
    throw new PatentToolError(
      'invalid_tool_input',
      `${field} 必须是 JSON 数组（${label}）: ${detail}`,
      { tool: 'patent_workflow_run' },
    )
  }
  if (!Array.isArray(parsed)) {
    throw new PatentToolError('invalid_tool_input', `${field} 必须是 JSON 数组（${label}）。`, {
      tool: 'patent_workflow_run',
    })
  }
  return parsed
}

/**
 * Require every entry of a list to be a plain object.
 * The structured schema enforces this for array arguments; the JSON-text
 * compatibility branch goes through the same check here.
 * @param entries - parsed list.
 * @param field - parameter name used in the failure message.
 * @param label - human-readable entry label.
 * @returns the entries.
 */
function requireObjectEntries(entries: unknown[], field: string, label: string): unknown[] {
  entries.forEach((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PatentToolError('invalid_tool_input', `${field}[${index}] 必须是对象（${label}）。`, {
        tool: 'patent_workflow_run',
      })
    }
  })
  return entries
}

/** 解析 JSON 文本形式的对象数组，并按结构化 schema 的条目形状校验。 */
function parseJsonObjectArray(raw: string, field: string, label: string): unknown[] {
  return requireObjectEntries(parseJsonArray(raw, field, label), field, label)
}

/** 解析工具输入的 priorArt：结构化数组直接使用，JSON 文本走兼容解析。 */
function parsePriorArt(raw: JsonValue[] | string): unknown[] {
  return typeof raw === 'string' ? parseJsonObjectArray(raw, 'priorArt', '现有技术证据条目') : raw
}

/** 解析工具输入的 conflictingApplications：结构化数组直接使用，JSON 文本走兼容解析。 */
function parseConflictingApplications(raw: JsonValue[] | string): unknown[] {
  return typeof raw === 'string' ? parseJsonObjectArray(raw, 'conflictingApplications', '抵触申请候选条目') : raw
}

/** 解析工具输入的 evidence：结构化数组直接使用，JSON 文本走兼容解析。 */
function parseEvidence(raw: JsonValue[] | string): unknown[] {
  return typeof raw === 'string' ? parseJsonObjectArray(raw, 'evidence', '无效/复审证据条目') : raw
}

/**
 * Validate claim-chart targets and return the JSON-text state value the atom reads.
 * Structured targets are serialized; text targets stay as written after validation.
 * @param raw - structured targets or their JSON text.
 * @returns the JSON-text form.
 */
function chartTargetsStateValue(raw: JsonValue[] | string): string {
  const entries = typeof raw === 'string'
    ? parseJsonArray(raw, 'chartTargets', 'claim-chart 目标对象')
    : raw
  requireObjectEntries(entries, 'chartTargets', 'claim-chart 目标对象')
  return typeof raw === 'string' ? raw : JSON.stringify(entries)
}

/**
 * 解析工具输入的在先无效宣告审查决定。
 *
 * 只做形状校验：`grounds` 必填、`evidenceIds` 可选，二者都须为字符串数组。
 * 判定不了「实质相同」，那部分留给 admissibility 输出提示。
 * @param raw - 工具输入的对象或 JSON 文本。
 * @returns 解析出的在先决定。
 */
function parsePriorInvalidationDecision(
  raw: PriorInvalidationDecisionInput | string,
): PriorInvalidationDecisionInput {
  if (typeof raw !== 'string') return raw
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new PatentToolError('invalid_tool_input', 'priorInvalidationDecision 必须是合法 JSON。', {
      tool: 'patent_workflow_run',
    })
  }
  const isStringArray = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(item => typeof item === 'string')
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new PatentToolError('invalid_tool_input', 'priorInvalidationDecision 必须是 JSON 对象。', {
      tool: 'patent_workflow_run',
    })
  }
  const record = parsed as Record<string, unknown>
  if (!isStringArray(record['grounds'])) {
    throw new PatentToolError('invalid_tool_input', 'priorInvalidationDecision.grounds 必须是字符串数组。', {
      tool: 'patent_workflow_run',
    })
  }
  const evidenceIds = record['evidenceIds']
  if (evidenceIds !== undefined && !isStringArray(evidenceIds)) {
    throw new PatentToolError('invalid_tool_input', 'priorInvalidationDecision.evidenceIds 必须是字符串数组。', {
      tool: 'patent_workflow_run',
    })
  }
  return {
    grounds: record['grounds'],
    ...(evidenceIds === undefined ? {} : { evidenceIds }),
  }
}

/** 空串与「未提供」同义；结构化对象即使为空也按已提供处理。 */
function isEmptyPriorInvalidationDecision(value: PriorInvalidationDecisionInput | string): boolean {
  return typeof value === 'string' && value.trim() === ''
}

/**
 * Validate figure-analysis entries at the tool input boundary. The state is read
 * by the specification checker as typed entries, so a malformed entry must fail
 * the call instead of reaching the checker as a bare value.
 * @param raw - the figure-analysis array or its JSON text.
 * @returns the validated entries.
 */
type ParsedFigureAnalysis = { usable: boolean; components: { refNumber: string }[]; figureNumber?: number }

function parseFigureAnalysis(raw: JsonValue[] | string): ParsedFigureAnalysis[] {
  const entries = typeof raw === 'string' ? parseJsonArray(raw, 'figureAnalysis', '附图分析条目') : raw
  return entries.map((entry, index) => {
    const field = `figureAnalysis[${index}]`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PatentToolError('invalid_tool_input', `${field} 必须是对象`, { tool: 'patent_workflow_run' })
    }
    const record = entry as Record<string, unknown>
    if (typeof record['usable'] !== 'boolean') {
      throw new PatentToolError('invalid_tool_input', `${field}.usable 必须是布尔值`, { tool: 'patent_workflow_run' })
    }
    const figureNumber = record['figureNumber']
    if (figureNumber !== undefined && !isPositiveInteger(figureNumber)) {
      throw new PatentToolError('invalid_tool_input', `${field}.figureNumber 必须是正整数`, { tool: 'patent_workflow_run' })
    }
    if (!Array.isArray(record['components'])) {
      throw new PatentToolError('invalid_tool_input', `${field}.components 必须是数组`, { tool: 'patent_workflow_run' })
    }
    const components = record['components'].map((component, componentIndex) => {
      const componentField = `${field}.components[${componentIndex}]`
      if (component === null || typeof component !== 'object' || Array.isArray(component)) {
        throw new PatentToolError('invalid_tool_input', `${componentField} 必须是对象`, { tool: 'patent_workflow_run' })
      }
      const refNumber = (component as Record<string, unknown>)['refNumber']
      if (typeof refNumber !== 'string') {
        throw new PatentToolError('invalid_tool_input', `${componentField}.refNumber 必须是字符串`, { tool: 'patent_workflow_run' })
      }
      return { refNumber }
    })
    return {
      usable: record['usable'],
      components,
      ...(figureNumber === undefined ? {} : { figureNumber: figureNumber as number }),
    }
  })
}

/**
 * Whether a tool argument is a positive integer.
 * @param value - the argument value.
 * @returns true for a positive integer.
 */
function isPositiveInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** The provider deps with the model port bound to the calling agent's session. */
function bindModel(
  deps: PatentWorkflowRunDeps,
  exec: Pick<ToolRunContext, 'agent'>,
  manifestId: string,
): PatentWorkflowRunDeps {
  const model = loggedToolModel(exec, deps.model, { callSite: 'patent_workflow_run', manifestId })
  return model === undefined ? deps : { ...deps, model }
}

/** Validate a caller-supplied date at the tool input boundary; blank dates count as absent. */
function parseOptionalDate(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed === '') return undefined
  if (parseDateFlexible(trimmed) === null) {
    throw new PatentToolError('invalid_tool_input', `${field} 不是可识别的日期: ${value}`, {
      tool: 'patent_workflow_run',
    })
  }
  return trimmed
}

/**
 * Validate a positive-integer tool argument.
 * @param value - the argument value.
 * @param field - argument name used in the diagnostic.
 * @returns the value.
 */
function positiveInteger(value: number, field: string): number {
  if (!isPositiveInteger(value)) {
    throw new PatentToolError('invalid_tool_input', `${field} 必须是正整数: ${value}`, { tool: 'patent_workflow_run' })
  }
  return value
}

/** 解析附图标记表条目（结构化或 JSON 文本）。 */
function parseNumeralTable(raw: JsonValue[] | string): { numeral: string }[] {
  const entries = typeof raw === 'string' ? parseJsonArray(raw, 'numeralTable', '附图标记表条目') : raw
  return entries.map((entry, index) => {
    const field = `numeralTable[${index}]`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PatentToolError('invalid_tool_input', `${field} 必须是对象`, { tool: 'patent_workflow_run' })
    }
    const numeral = (entry as Record<string, unknown>)['numeral']
    if (typeof numeral !== 'string' || numeral.trim() === '') {
      throw new PatentToolError('invalid_tool_input', `${field}.numeral 必须是非空字符串`, { tool: 'patent_workflow_run' })
    }
    return { numeral: numeral.trim() }
  })
}

/** 图证据引用必须是 `<name>@<64 位小写十六进制摘要>` 的内容寻址引用。 */
const FIGURE_EVIDENCE_REF_PATTERN = /^[a-z][a-z0-9_]*@[0-9a-f]{64}$/

/** 校验图证据引用列表：拒绝空项与非内容寻址格式；去重、排序由投影负责。 */
function parseFigureEvidenceRefs(raw: string[]): string[] {
  return raw.map((ref, index) => {
    if (typeof ref !== 'string' || ref.trim() === '') {
      throw new PatentToolError('invalid_tool_input', `figureEvidenceRefs[${index}] 必须是非空字符串`, { tool: 'patent_workflow_run' })
    }
    const trimmed = ref.trim()
    if (!FIGURE_EVIDENCE_REF_PATTERN.test(trimmed)) {
      throw new PatentToolError(
        'invalid_tool_input',
        `figureEvidenceRefs[${index}] 必须是 <name>@<64 位小写十六进制摘要> 的内容寻址引用`,
        { tool: 'patent_workflow_run' },
      )
    }
    return trimmed
  })
}

/** 申请文件提交前审核在工具边界准备好的草案与结构化输入。 */
type PreparedFilingInputs = {
  draft: SpecDraft
  texts: { text: string; claims: string; abstract: string }
  figureAnalysis?: ParsedFigureAnalysis[]
  numeralTable?: { numeral: string }[]
  figureEvidenceRefs?: string[]
  projection: FilingDraftProjection
}

/** 解析并校验 filing review 的 draft 与结构输入，构建与 receipt 同源的投影。 */
function prepareFilingInputs(input: PatentWorkflowRunInput): PreparedFilingInputs {
  if (input.draft === undefined) {
    throw new PatentToolError(
      'invalid_tool_input',
      'patent_workflow_run: patent_filing_review_v1 需要 draft 受控草案（SpecDraft）；不能只传文本参数。',
      { tool: 'patent_workflow_run' },
    )
  }
  const conflicts = (['claims', 'title', 'abstract', 'patentType', 'hasDrawings', 'figureFiles', 'drawingCount', 'abstractFigureNumber'] as const)
    .filter(key => input[key] !== undefined)
  if (conflicts.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      `patent_workflow_run: patent_filing_review_v1 的 draft 与 ${conflicts.join('、')} 不能同时提供；文本、附图数量、摘要附图号与专利类型以 draft 为准，去掉冲突参数。`,
      { tool: 'patent_workflow_run' },
    )
  }
  const draft = validateSpecDraft(input.draft)
  const texts = filingTextsFromDraft(draft)
  const figureAnalysis = input.figureAnalysis === undefined ? undefined : parseFigureAnalysis(input.figureAnalysis)
  const numeralTable = input.numeralTable === undefined ? undefined : parseNumeralTable(input.numeralTable)
  const figureEvidenceRefs = input.figureEvidenceRefs === undefined ? undefined : parseFigureEvidenceRefs(input.figureEvidenceRefs)
  const projection = filingDraftProjectionFromDraft(draft, texts, {
    ...(figureAnalysis === undefined ? {} : { figureAnalysis }),
    ...(numeralTable === undefined ? {} : { numeralTable }),
    ...(figureEvidenceRefs === undefined ? {} : { figureEvidenceRefs }),
  })
  return {
    draft,
    texts,
    ...(figureAnalysis === undefined ? {} : { figureAnalysis }),
    ...(numeralTable === undefined ? {} : { numeralTable }),
    ...(figureEvidenceRefs === undefined ? {} : { figureEvidenceRefs }),
    projection,
  }
}

/** 装配工作流上下文（manifest 与 graph 两条路径共用同一输入映射）。 */
function buildRunContext(
  input: PatentWorkflowRunInput,
  artifacts?: ResolvedWorkflowArtifacts,
  searchCoverage?: SearchCoverageOptions,
  filing?: PreparedFilingInputs,
): WorkflowContext {
  const filingDate = parseOptionalDate(input.filingDate, 'filingDate')
  const priorityDate = parseOptionalDate(input.priorityDate, 'priorityDate')
  const evidenceDeadline = parseOptionalDate(input.evidenceDeadline, 'evidenceDeadline')
  const rejectionDecisionDeliveryDate = parseOptionalDate(input.rejectionDecisionDeliveryDate, 'rejectionDecisionDeliveryDate')
  const requestDate = parseOptionalDate(input.requestDate, 'requestDate')
  // The claim-chart atom reads targets from a JSON state key; both the
  // structured and text forms are validated before they reach that key.
  const chartTargets = input.chartTargets === undefined
    ? undefined
    : chartTargetsStateValue(input.chartTargets)
  const title = filing === undefined ? input.title : filing.draft.meta.title
  const claims = filing === undefined ? input.claims : filing.texts.claims
  const abstract = filing === undefined ? input.abstract : filing.texts.abstract
  const patentType = filing === undefined ? input.patentType : filing.draft.patentType
  const hasDrawings = filing === undefined ? input.hasDrawings : filing.draft.figureFiles.length > 0
  let figureAnalysis: ParsedFigureAnalysis[] | undefined
  if (filing !== undefined) figureAnalysis = filing.figureAnalysis
  else if (input.figureAnalysis !== undefined) figureAnalysis = parseFigureAnalysis(input.figureAnalysis)
  const figureFiles = filing === undefined ? input.figureFiles : [...filing.draft.figureFiles]
  let drawingCount: number | undefined
  if (filing !== undefined) drawingCount = filing.draft.figureFiles.length
  else if (input.drawingCount !== undefined) drawingCount = positiveInteger(input.drawingCount, 'drawingCount')
  let abstractFigureNumber: number | undefined
  if (filing !== undefined) {
    if (filing.draft.abstractFigure !== undefined) abstractFigureNumber = Number(filing.draft.abstractFigure)
  } else if (input.abstractFigureNumber !== undefined) {
    abstractFigureNumber = positiveInteger(input.abstractFigureNumber, 'abstractFigureNumber')
  }
  const ctx = buildWorkflowRunContext({
    ...(input.caseId !== undefined ? { caseId: input.caseId } : {}),
    input: input.input,
    ...(input.groundsText !== undefined ? { groundsText: input.groundsText } : {}),
    ...(claims !== undefined ? { claims } : {}),
    ...(filing === undefined ? {} : { claimsDraft: filing.texts.claims, specification: filing.texts.text }),
    ...(title !== undefined ? { title } : {}),
    ...(abstract !== undefined ? { abstract } : {}),
    ...(input.background !== undefined ? { background: input.background } : {}),
    ...(patentType !== undefined ? { patentType } : {}),
    ...(hasDrawings !== undefined ? { hasDrawings } : {}),
    ...(figureAnalysis !== undefined ? { figureAnalysis } : {}),
    ...(filing?.numeralTable === undefined ? {} : { numeralTable: filing.numeralTable }),
    ...(filing?.figureEvidenceRefs === undefined ? {} : { figureEvidenceRefs: filing.figureEvidenceRefs }),
    ...(figureFiles !== undefined ? { figureFiles } : {}),
    ...(drawingCount !== undefined ? { drawingCount } : {}),
    ...(abstractFigureNumber !== undefined ? { abstractFigureNumber } : {}),
    ...(filingDate !== undefined ? { filingDate } : {}),
    ...(priorityDate !== undefined ? { priorityDate } : {}),
    ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
    ...(input.maxClaims !== undefined ? { maxClaims: positiveInteger(input.maxClaims, 'maxClaims') } : {}),
    ...(searchCoverage?.maxSearchRounds !== undefined
      ? { maxSearchRounds: searchCoverage.maxSearchRounds }
      : {}),
    ...(searchCoverage?.coverageThreshold !== undefined
      ? { coverageThreshold: searchCoverage.coverageThreshold }
      : {}),
    ...(searchCoverage?.maxResultsPerRound !== undefined
      ? { maxResultsPerRound: searchCoverage.maxResultsPerRound }
      : {}),
    ...(chartTargets !== undefined ? { chartTargets } : {}),
    ...(input.priorArt !== undefined ? { priorArt: parsePriorArt(input.priorArt) } : {}),
    ...(input.conflictingApplications !== undefined
      ? { conflictingApplications: parseConflictingApplications(input.conflictingApplications) }
      : {}),
    ...(input.evidence !== undefined ? { evidence: parseEvidence(input.evidence) } : {}),
    ...(evidenceDeadline !== undefined ? { evidenceDeadline } : {}),
    ...(rejectionDecisionDeliveryDate !== undefined ? { rejectionDecisionDeliveryDate } : {}),
    ...(requestDate !== undefined ? { requestDate } : {}),
    ...(input.recoveryRequested !== undefined ? { recoveryRequested: input.recoveryRequested } : {}),
    // 空串按「未提供」处理，与 admissibility 原子自身的解析一致；两者的权威解析
    // 都在原子侧，这里只拦形状错误，让调用方尽早拿到 invalid_tool_input。
    ...(input.priorInvalidationDecision !== undefined && !isEmptyPriorInvalidationDecision(input.priorInvalidationDecision)
      ? { priorInvalidationDecision: parsePriorInvalidationDecision(input.priorInvalidationDecision) }
      : {}),
    ...(input.requester !== undefined ? { requester: input.requester } : {}),
    ...(input.patentee !== undefined ? { patentee: input.patentee } : {}),
  })
  if (artifacts === undefined || Object.keys(artifacts.state).length === 0) return ctx
  return { ...ctx, ...artifacts.state }
}

/** Load the checkpoint a resume spec names, routing grant specs through grant approval. */
async function loadResumeCheckpoint(
  store: CheckpointStore,
  spec: { checkpointId: string; grant: boolean },
): Promise<GraphCheckpoint | undefined> {
  return spec.grant
    ? await grantApproval(store, spec.checkpointId)
    : await store.load(spec.checkpointId)
}

/** Graph-mode execution: build the subgraph, assemble the provider, run with checkpoints. */
async function executeGraphRun(
  input: PatentWorkflowRunInput,
  deps: PatentWorkflowRunDeps,
  cwd: string,
  exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>,
): Promise<PatentWorkflowRunOutput> {
  const graphName = input.graph as DomainGraphName
  const def = DOMAIN_GRAPHS[graphName]
  const graphId = `patent_${graphName}`
  const provider = buildWorkflowProvider(
    bindModel(deps, exec, graphId),
    { ...(input.caseId !== undefined ? { caseId: input.caseId } : {}) },
  )
  if (!provider) {
    throw new PatentToolError(
      'setup_required',
      `patent_workflow_run: 未提供模型客户端（deps.model 缺失），无法执行图 ${graphName}。请在有模型会话中调用。`,
    )
  }

  const workflowCtx = buildRunContext(input, undefined, deps.searchCoverage)
  const baseHandlers = deps.handlers ?? globalStageHandlerRegistry
  const liveGate = liveGateTarget(deps, input, exec.agent)
  const handlers = liveGate === undefined
    ? baseHandlers
    : withLiveApprovalGate(baseHandlers, {
      agent: liveGate.agent,
      callId: exec.callId,
      manifestId: graphId,
      service: liveGate.lookup,
      signal: exec.signal,
    })

  const graph = def.build({
    handlers,
    ...(deps.ruleEvaluator !== undefined ? { ruleEvaluator: deps.ruleEvaluator } : {}),
  }).compile(def.entry)
  let store: CheckpointStore | undefined
  let persistNote = '持久化: 未启用（未提供 caseId）'
  if (input.caseId !== undefined) {
    const persistTarget = resolveRunPersistTarget(input.caseId, graphId, cwd, undefined, deps.workRoot, deps.allowCasePath === true)
    /* v8 ignore next -- resolveRunPersistTarget is only undefined when caseId is, which the branch above excludes. */
    if (persistTarget !== undefined) {
      store = new JsonFileCheckpointStore(join(persistTarget.runsDir, 'checkpoints'))
      persistNote = `持久化: checkpoints 目录 ${join(persistTarget.runsDir, 'checkpoints')}`
    }
  }
  store ??= new InMemoryCheckpointStore()

  let resumeSpec: { checkpointId: string; grant: boolean } | undefined = undefined
  if (input.approveCheckpointId !== undefined) {
    resumeSpec = { checkpointId: input.approveCheckpointId, grant: true }
  } else if (input.resumeCheckpointId !== undefined) {
    resumeSpec = { checkpointId: input.resumeCheckpointId, grant: false }
  }
  let resumeFrom: GraphCheckpoint | undefined
  if (resumeSpec !== undefined) {
    resumeFrom = await loadResumeCheckpoint(store, resumeSpec)
    if (resumeFrom === undefined) {
      return {
        ok: false,
        mode: 'graph',
        manifestId: graphId,
        graph: graphName,
        error: `检查点 "${resumeSpec.checkpointId}" 不存在（可用 checkpoints 目录下的 id）。`,
      }
    }
  }

  const { result, checkpointId } = await runGraphWithCheckpoints(graph, workflowCtx, {
    store,
    graphId,
    provider,
    signal: exec.signal,
    ...(resumeFrom !== undefined ? { resumeFrom } : {}),
  })

  const checkpointNote = checkpointId
    ? `检查点: ${checkpointId}${result.interrupted !== undefined ? '（中断可续跑）' : ''}`
    : /* v8 ignore next -- every graph run starts at least one superstep, so a checkpoint id is always produced. */ '检查点: 无'
  const interruptNote = result.interrupted === undefined
    ? undefined
    : renderGraphInterruptNote(result.interrupted, deps.approveStageGates === true)
  // A degraded node left a missing output behind, exactly like a degraded
  // manifest stage; the manifest path reports such a run as incomplete, so the
  // graph path must not call it completed just because the last edge was reached.
  const graphDegraded = result.degraded

  return {
    ok: true,
    mode: 'graph',
    manifestId: graphId,
    graph: graphName,
    steps: result.steps,
    completed: result.completed && graphDegraded.length === 0,
    summary: '',
    stages: [],
    degradedSteps: [],
    persistNote,
    ...(interruptNote !== undefined ? { interruptNote } : {}),
    graphState: toJsonValue(result.state),
    graphDegraded,
    /* v8 ignore next -- every graph run starts at least one superstep, so a checkpoint id is always produced. */
    ...(checkpointId !== undefined ? { checkpointId } : {}),
    checkpointNote,
  }
}
