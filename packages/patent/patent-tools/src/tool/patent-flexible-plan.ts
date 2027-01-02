/**
 * `flexible_plan` tool: flexible plan for patent cases (stage-level HITL):
 * create → atomic run → per-stage confirm/rollback, plus runtime
 * add/remove/reorder and complete/abandon. Wires the dsh-patent-workflow
 * flexible-plan state machine with persistence keyed by caseId, and executes
 * unconfirmed stages through runWorkflow exactly like patent_workflow_run.
 * @module @deepseek-ai/dsh-patent-tools/tool/patent-flexible-plan
 */

import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ParameterSchemaSpec, ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { isDataRecord, recordChild, recordFlag, recordList, recordString, recordText } from './internal/json-read.ts'
import { toJsonValue } from './internal/json-value.ts'
import {
  approvalCaseId,
  globalAtomRegistry,
  globalStageHandlerRegistry,
  parsePfeTriples,
  resolveApprovalSignerSettings,
  type ApprovalExpectation,
  type ApprovalReceipt,
  type ApprovalReceiptEnvelope,
  type PFETriple,
  type StageHandlerRegistry,
  type WorkflowRunResult,
} from '@deepseek-ai/dsh-patent-core'
import {
  bindArtifactStore,
  readApprovalReceiptFromStore,
  verifyApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { errorMessage } from '@deepseek-ai/dsh-value'
import {
  FlexiblePlanError,
  JsonFileFlexiblePlanStore,
  abandon,
  addStage,
  complete,
  confirmStage,
  createFlexiblePlan,
  removeStage,
  reorderStages,
  rollbackStage,
  toManifest,
  type FlexiblePlanState,
  type FlexiblePlanStore,
  type FlexibleStage,
} from '@deepseek-ai/dsh-patent-workflow'
import { PatentToolError } from '../error.ts'
import { withLiveApprovalGate, type ApprovalFace } from './internal/approval-gate.ts'
import { loggedToolModel } from './internal/model-call-log.ts'
import { callCwd, type ToolCwdResolver } from './internal/cwd.ts'
import {
  artifactStore,
  buildWorkflowProvider,
  buildWorkflowRunContext,
  createChainStageExecutor,
  renderWorkflowResultText,
  renderWorkflowStageLines,
  resolveCaseDir,
  resolveWorkflowRunsDir,
  runWorkflowWithPersist,
  writeRunArtifacts,
  type SearchCoverageOptions,
  type WorkflowProviderDeps,
} from './internal/workflow-helpers.ts'

/** The flexible-plan operations. */
export type FlexiblePlanAction =
  | 'create'
  | 'get'
  | 'run'
  | 'confirm'
  | 'rollback'
  | 'add'
  | 'remove'
  | 'reorder'
  | 'complete'
  | 'abandon'

/** A stage definition as supplied by the caller (status/artifacts are filled in). */
export type FlexiblePlanStageInput = {
  /** Unique stage id. */
  id: string
  /** Human-readable stage name. */
  name: string
  /** The stage's goal (becomes the manifest stage description). */
  goal: string
  /** Execution strategy. */
  strategy: 'chain' | 'react' | 'sub_agent'
  /** Optional atom to auto-execute this stage on run. */
  atom?: string
  /** Optional static params passed to the stage handler. */
  params?: Record<string, unknown>
  /** Optional upstream stage ids or projection refs consumed by this stage. */
  consumes?: string[]
  /** Optional artifact list (default empty). */
  artifacts?: string[]
  /** Optional fact-blackboard constraint ids. */
  constraintIds?: string[]
  /** Optional fact-blackboard article-judgment ids. */
  articleJudgments?: string[]
}

/** Tool input: the operation plus its arguments. */
export type FlexiblePlanToolInput = {
  /** Operation to perform. */
  action: FlexiblePlanAction
  /** Plan key (required for every operation; persists by this id). */
  caseId?: string
  /** Orchestration type (create). */
  caseType?: string
  /** Case input text (create persists it for later runs; run can override it). */
  inputText?: string
  /** Explicit technical field (create; else inferred from inputText). */
  technicalField?: string
  /** Stage definitions (create / add as a list for create). */
  stages?: FlexiblePlanStageInput[]
  /** Single stage definition (add). */
  stage?: FlexiblePlanStageInput
  /** Target stage id (confirm / rollback / remove). */
  stageId?: string
  /** New stage order (reorder, must include all ids). */
  stageIds?: string[]
  /** Abandon reason, kept for audit (abandon). */
  reason?: string
  /** Rollback reason, kept in the RevisionRecord (rollback). */
  rationale?: string
  /** Digest or short summary of the output being replaced (rollback). */
  before?: string
  /** Max prior-art search results for run (default 5). */
  maxResults?: number
  /** Approval-gate stage ids this run grants; resumes a persisted pause and continues past those gates. */
  approveStageIds?: string[]
  /** When true, run confirms all successful (non-degraded) stages at the end. */
  autoConfirm?: boolean
  /** run 时的 PFIE 快照种子；校验后写入状态键 pfe_triples。 */
  pfeTriples?: unknown[] | undefined
  /** run 时的发明认知确认凭证引用（insight_confirmation@<64hex>）；校验后写入状态键 insight_confirmations。 */
  insightConfirmations?: string[] | undefined
}

/** Tool canonical result: the plan state, and the run result for run. */
export type FlexiblePlanOutput = {
  /** The operation echoed back. */
  action: FlexiblePlanAction
  /** The plan key. */
  caseId: string
  /** The plan state after the operation (create/get/mutations/run). */
  plan?: FlexiblePlanState
  /** The workflow run result (run only). */
  run?: WorkflowRunResult
  /** Persistence note (run only). */
  persistNote?: string
}

/** Tool dependencies: model port + search (inherited) plus handlers/store/cwd/clock. */
export interface FlexiblePlanToolDeps extends WorkflowProviderDeps {
  /** Deployment search-coverage knobs injected as workflow state keys. */
  searchCoverage?: SearchCoverageOptions
  /** Stage-handler registry (default: the global registry). */
  handlers?: StageHandlerRegistry
  /** Plan store (default: JsonFileFlexiblePlanStore under `<caseDir>/workflow-runs/flexible-plans/`). */
  store?: FlexiblePlanStore
  /** Working directory (default process.cwd()). */
  cwd?: string
  /** Per-call working-directory resolver; the composition uses the session directory. */
  resolveCwd?: ToolCwdResolver
  /** Deployment's `workbenchCaseRoot`; confines the case id to a single directory name when set. */
  workRoot?: string
  /** 是否允许案号携带路径形式；缺省 false。 */
  allowCasePath?: boolean
  /** 部署的 `approveStageGates` 开关；开启时审批门询问 approval 服务并拒绝 `approveStageIds`。 */
  approveStageGates?: boolean
  /** 审批服务惰性查询；仅 `approveStageGates` 开启时使用。 */
  approval?: () => ApprovalFace | undefined
  /** 发明认知确认凭证的可信签发方；校验 `insightConfirmations` 引用时使用。 */
  insightConfirmationIssuer?: string
  /** 发明认知确认凭证的签名密钥；给出时要求凭证签名有效。 */
  insightConfirmationKey?: string
  /** Injectable clock (tests). */
  now?: () => string
}

/** run 阶段的显式状态种子；校验在任何阶段执行前完成。 */
type FlexiblePlanRunSeeds = {
  readonly pfeTriples?: readonly PFETriple[]
  readonly insightConfirmations?: readonly ApprovalReceipt[]
}

/**
 * 校验 run 的 PFIE 快照种子与发明认知确认凭证引用。
 * @param deps - 签发方与签名密钥配置。
 * @param input - 工具入参。
 * @param caseId - 已校验非空的案件 id。
 * @param cwd - 工作目录。
 * @returns 通过校验的种子；未给出时对应字段缺席。
 * @throws PatentToolError 种子非法、凭证不可用、签发方未配置或凭证校验失败。
 */
async function prepareRunSeeds(
  deps: FlexiblePlanToolDeps,
  input: FlexiblePlanToolInput,
  caseId: string,
  cwd: string,
): Promise<FlexiblePlanRunSeeds> {
  let pfeTriples: readonly PFETriple[] | undefined
  if (input.pfeTriples !== undefined) {
    const parsed = parsePfeTriples(input.pfeTriples)
    if (!parsed.ok) {
      throw new PatentToolError('invalid_tool_input', `flexible_plan: pfeTriples 不合法：${parsed.reason}`)
    }
    pfeTriples = parsed.value
  }
  let insightConfirmations: readonly ApprovalReceipt[] | undefined
  if (input.insightConfirmations !== undefined) {
    if (input.insightConfirmations.length === 0) {
      insightConfirmations = []
    } else {
      const signerResult = resolveApprovalSignerSettings({
        issuer: deps.insightConfirmationIssuer,
        signingKey: deps.insightConfirmationKey,
      })
      if (signerResult.kind !== 'configured') {
        throw new PatentToolError(
          'setup_required',
          'flexible_plan: 未配置发明认知确认签发方或签名密钥（Config.pfieInsightConfirmationIssuer / Config.pfieInsightConfirmationKey），无法校验确认凭证引用。',
        )
      }
      const { issuer, signingKey } = signerResult.signer
      const caseDir = resolveCaseDir(caseId, cwd, deps.workRoot, deps.allowCasePath === true)
      const artifacts = bindArtifactStore(artifactStore(cwd, deps.workRoot, deps.allowCasePath === true), caseDir)
      const receipts: ApprovalReceipt[] = []
      for (const ref of input.insightConfirmations) {
        let envelope: ApprovalReceiptEnvelope
        try {
          envelope = await readApprovalReceiptFromStore(artifacts, ref, signingKey, 'insight_confirmation')
        } catch (error) {
          throw new PatentToolError('invalid_tool_input', `flexible_plan: 确认凭证 ${ref} 不可用：${errorMessage(error)}`)
        }
        const receipt = envelope.receipt
        if (receipt.scope !== 'insight-confirmation') {
          throw new PatentToolError('invalid_tool_input', `flexible_plan: 确认凭证 ${ref} 的 scope 不是 insight-confirmation`)
        }
        const expected: ApprovalExpectation = {
          scope: 'insight-confirmation',
          pfeDigest: receipt.pfeDigest,
          sourceDigest: receipt.sourceDigest,
          confirmedUnits: receipt.confirmedUnits,
          acceptedCandidates: receipt.acceptedCandidates,
        }
        try {
          verifyApprovalReceipt(
            { trustedIssuers: [issuer], signatureKey: signingKey },
            { caseId: approvalCaseId(caseId), envelope, expected },
          )
        } catch (error) {
          throw new PatentToolError('invalid_tool_input', `flexible_plan: 确认凭证 ${ref} 校验失败：${errorMessage(error)}`)
        }
        receipts.push(receipt)
      }
      insightConfirmations = receipts
    }
  }
  return {
    ...(pfeTriples === undefined ? {} : { pfeTriples }),
    ...(insightConfirmations === undefined ? {} : { insightConfirmations }),
  }
}

/**
 * `atom` parameter description: the atoms this build can execute, with the params
 * each one reads. Atoms declared here but absent from the registry fall back to
 * the caller's executor, so the list is the model's only view of what a plan can
 * automate; the registration spec asserts it covers every registered atom.
 */
export const ATOM_PARAM_DESCRIPTION = [
  'Atom name to auto-execute this stage. Available atoms:',
  'approval-gate (params.review_context), claim-chart (params.chart_mode: infringement|invalidity|oa-response|reexamination|patentability),',
  'compare, coverage, dispute-framing, dispute-framing-refine, draft-claims, draft-specification (reads claims_draft; copies disclosure-labeled alternatives into an embodiment index and does not invent missing text), extract (params.extraction_type, output_key, output_mode: problem_insight), groundedness, pfe-consistency,',
  'grounds (params.ground_program: invalidation|reexamination|design), keywords, merge, novelty, oa-parse, reasoning, response-plan, search,',
  'amendment-basis (params.amended_text_keys, original_text_keys), claim-lint (params: none; reads the amended claims or the 修改后权利要求 section of the response body, writes claim_lint_passed and claim_lint_report for legal-gaps), slop-gate (params.text_keys, char_budget, embodiment_char_budget), tighten (params.text_key, plan_key, char_budget), figure-analysis (params.source_key), figure-consistency (params: none; reads specification, has_drawings, figure_analysis, figure_files, drawing_count and the configured figure numerals table, writes figure_consistency_status/passed/report/findings/scope for legal-gaps and figure_consistency_coverage for body-reference and figure-mark coverage), spec-check (params.mode: spec|claims, text_key, claims_key), citation-check (params.ref_text_keys, prior_art_key), time-baseline (params.filing_date_key, priority_date_key), prior-art-filter (params.publication_date_key, a24_exception_key), conflicting-application (params.conflicting_applications_key, target_date_key, target_filing_date_key), evidence-check (params.evidence_key, deadline_key, reference_date_key, filing_date_key, priority_date_key), eligibility (params.claims_key, text_key), numeric-range (params.claim_text_keys, prior_art_key), problem-check (params.diff_text_keys, feature_keys), response-check (params.response_key, office_action_key, notice_key).',
  'response-ledger (params: none; folds response_check_violations, response_concision_violations, adversary_review_disputes, amendment_basis_violations and claim_lint_findings into one ledger by stable finding id, and lists any office_action parse conflicts as optional warnings that do not affect passed; writes response_ledger_passed for legal-gaps), legal-gaps (params.profile: novelty|disclosure|inventiveness|patentability|oa-response|invalidation|reexamination|infringement), admissibility (params.case_type: invalidation|reexamination; reads grounds, rejection_decision_delivery_date, request_date, recovery_requested, prior_invalidation_decision, requester, patentee, evidence).',
  'adversary-model (params: none; reads office_action, claims, response_plan, response_plan_summary and calls the model), adversary-review (params: none; deterministic re-check of draft_tightened (falls back to draft), reference_documents or office_action.citations, claims, office_action; writes adversary_review_passed for legal-gaps).',
  'enablement-report (params: none; reads specification, claims_draft and tech_domain, then calls the model to quote embodiments for each independent-claim feature and re-checks the quotes against the specification).',
  'claim-breadth (params: none; reads specification, claims_draft and tech_domain, then calls the model for one record per upper-level generalization and re-checks each quote against the specification).',
  'claim-strategy (params: none; reads pfe_triples/merge_result/novelty_conclusion/prior_art/source_text/tech_domain, or confirmed_features when the caller supplies the table; writes anchor-checked claim_strategy and claim_strategy_report).',
  'draft-claims (params: none; reads claim_strategy, renders the independent claim and dependent tree deterministically, lets a dependent-claim specialist only reorder or supplement dependents, and vetoes the draft on any claim_lint error).',
  'draft-review (params: none; reads specification, claims_draft, pfe_triples/features and prior_art, then calls the model for examiner-perspective disputes across A26.3/A26.4/unity/A33 and re-checks every quoted anchor against the specification or claims).',
  'revision-ledger (params: none; folds the `_revision_ledger_rounds` draft-review appends each round into a per-finding resolved/dismissed/unclassified/persisting/introduced matrix without calling the model; only model-confirmed fixes clear the ledger).',
  'draft-quality-ledger (params: none; folds spec_check_passed, enablement_passed, claim_breadth_passed, the revision-ledger matrix and legal_gaps_passed into a per-gate quality matrix with a 0-100 scalar and a four-level readiness; missing signals read as unassessed, `slop_score` is an info line).',
].join(' ')

/** Stage JSON schema shared by create's stages list and add's single stage. */
const STAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    name: { type: 'string', required: true },
    goal: { type: 'string', required: true },
    strategy: { type: 'string', required: true, enum: ['chain', 'react', 'sub_agent'] },
    atom: { type: 'string', description: ATOM_PARAM_DESCRIPTION },
    params: { type: 'object', additionalProperties: true, description: 'Static params passed to the stage handler.' },
    consumes: { type: 'array', items: { type: 'string' }, description: 'Upstream stage ids (or projection refs) consumed by this stage; must reference earlier stages.' },
    artifacts: { type: 'array', items: { type: 'string' } },
    constraintIds: { type: 'array', items: { type: 'string' } },
    articleJudgments: { type: 'array', items: { type: 'string' } },
  },
} as const

/** Reject self-declared approval grants when the deployment asks the approval service instead. */
function assertCanGrantApprovals(deps: FlexiblePlanToolDeps, input: FlexiblePlanToolInput): void {
  if (deps.approveStageGates === true && input.approveStageIds !== undefined && input.approveStageIds.length > 0) {
    throw new PatentToolError(
      'invalid_tool_input',
      'flexible_plan: 本部署的审批门直接询问 approval 服务（approveStageGates），approveStageIds 不再作为放行依据；去掉该参数后重跑，让每个审批门自行取用户决策。关闭 approveStageGates 才接受该参数。',
      { tool: 'flexible_plan' },
    )
  }
}

/** Build the run handler registry, substituting the live approval gate when the deployment opted in. */
function resolveRunHandlers(deps: FlexiblePlanToolDeps, exec: ToolRunContext, manifestId: string): StageHandlerRegistry {
  const base = deps.handlers ?? globalStageHandlerRegistry
  const approval = deps.approval
  const agent = exec.agent
  if (deps.approveStageGates !== true || approval === undefined || agent === undefined || approval() === undefined) {
    return base
  }
  return withLiveApprovalGate(base, {
    agent,
    callId: exec.callId,
    manifestId,
    service: approval,
    signal: exec.signal,
  })
}

const ACTIONS_LABEL = 'create / get / run / confirm / rollback / add / remove / reorder / complete / abandon'
const DESCRIPTION = [
  'Flexible plan for patent cases (stage-level HITL). create: build a plan (optional IPC technical-field inference from the disclosure text). run: execute unconfirmed stages (pending + rolled_back) via the atom registry with LLM + prior-art search, exactly like patent_workflow_run; approveStageIds grants already-approved approval-gate stage ids for that run, and is refused when this deployment\'s approveStageGates is on because the gate asks the approval service instead. confirm / rollback: freeze or redo one stage; add / remove / reorder: edit stages at runtime; complete / abandon: finish the plan. Plans persist by caseId across calls (unlike patent_plan_task, which is stateless). confirmed stages are frozen, so confirm fixes the output; autoConfirm=true confirms all successful stages at the end of a run.',
].join('\n')
const RESERVED_STAGE_PARAM_KEYS: ReadonlySet<string> = new Set(['insight_confirmations'])

/**
 * 去掉阶段静态参数中的运行种子保留键；旧版本接受该键且无效果，静默忽略。
 * @param params - 阶段 params（可为缺省）。
 * @returns 去掉保留键后的参数；未含保留键时返回原值。
 */
function withoutReservedStageParams(params: unknown): Record<string, unknown> | undefined {
  if (!isDataRecord(params)) return undefined
  const keys = Object.keys(params)
  if (!keys.some(key => RESERVED_STAGE_PARAM_KEYS.has(key))) return params
  const filtered: Record<string, unknown> = {}
  for (const key of keys) {
    if (!RESERVED_STAGE_PARAM_KEYS.has(key)) filtered[key] = params[key]
  }
  return filtered
}

/**
 * 去掉已加载计划各阶段参数中的保留键，防止旧快照或参数写入绕过凭证校验。
 * @param plan - 从存储读取的计划。
 * @returns 清理后的计划。
 */
function sanitizePlanStageParams(plan: FlexiblePlanState): FlexiblePlanState {
  const stages = plan.stages.map((stage) => {
    const params = withoutReservedStageParams(stage.params)
    if (params === stage.params) return stage
    return { ...stage, ...(params === undefined ? {} : { params }) }
  })
  return { ...plan, stages }
}

/** Convert a caller-supplied stage into the state-machine stage (status pending). */
function toFlexibleStage(stage: {
  id: string
  name: string
  goal: string
  strategy: 'chain' | 'react' | 'sub_agent'
  atom?: string
  params?: object
  consumes?: readonly string[]
  artifacts?: readonly string[]
  constraintIds?: readonly string[]
  articleJudgments?: readonly string[]
}): FlexibleStage {
  const params = withoutReservedStageParams(stage.params)
  return {
    id: stage.id,
    name: stage.name,
    goal: stage.goal,
    strategy: stage.strategy,
    ...(stage.atom !== undefined ? { atom: stage.atom } : {}),
    ...(params !== undefined ? { params } : {}),
    ...(stage.consumes !== undefined ? { consumes: [...stage.consumes] } : {}),
    status: 'pending',
    artifacts: [...(stage.artifacts ?? [])],
    constraintIds: [...(stage.constraintIds ?? [])],
    articleJudgments: [...(stage.articleJudgments ?? [])],
  }
}

/** Render a plan summary (status/technical field/current stage + stage list). */
function renderPlan(plan: unknown): string {
  const lines = recordList(plan, 'stages').map((stage) => {
    const status = recordText(stage, 'status')
    const flag = status === 'confirmed' ? '✅' : status === 'rolled_back' ? '↩️' : '⏳'
    const atom = recordString(stage, 'atom')
    const artifacts = recordList(stage, 'artifacts')
    const atomNote = atom !== undefined ? ` [atom:${atom}]` : ''
    const artifactNote = artifacts.length > 0 ? `（产物: ${artifacts.length} 项）` : ''
    return `- ${flag} ${recordText(stage, 'id')}${atomNote}（${recordText(stage, 'strategy')}）: ${recordText(stage, 'goal')}${artifactNote}`
  })
  const parts = [`flexible_plan(caseId=${recordText(plan, 'caseId')}, caseType=${recordText(plan, 'caseType')}, status=${recordText(plan, 'status')})`]
  const technicalField = recordString(plan, 'technicalField')
  if (technicalField !== undefined) parts.push(`技术领域: ${technicalField}`)
  const currentStageId = recordString(plan, 'currentStageId')
  parts.push(`当前阶段: ${currentStageId ?? '（无待执行阶段）'}`, ...lines)
  return parts.join('\n')
}

/** Load a plan, throwing FlexiblePlanError when it does not exist. */
async function loadPlan(store: FlexiblePlanStore, caseId: string): Promise<FlexiblePlanState> {
  const plan = await store.loadPlan(caseId)
  if (plan === undefined) throw new FlexiblePlanError(`计划 "${caseId}" 不存在（先用 action=create 创建）`)
  return sanitizePlanStageParams(plan)
}

/** Default plan store: `<caseDir>/workflow-runs/flexible-plans/`. */
function defaultPlanStore(caseId: string, cwd: string, workRoot?: string, allowCasePath = false): FlexiblePlanStore {
  const runsDir = resolveWorkflowRunsDir(caseId, cwd, workRoot, allowCasePath)
  return new JsonFileFlexiblePlanStore(join(runsDir, 'flexible-plans'))
}

/** One mutation's validation + state-machine transform. */
type MutationSpec = {
  /** Pre-validation: returns a missing-argument message, or undefined to pass. */
  require?: (input: FlexiblePlanToolInput) => string | undefined
  /** The state-machine mutation (applied after loadPlan). */
  apply: (state: FlexiblePlanState, input: FlexiblePlanToolInput) => FlexiblePlanState
}

const MUTATIONS: Partial<Record<Exclude<FlexiblePlanAction, 'create' | 'get' | 'run'>, MutationSpec>> = {
  confirm: {
    require: i => (i.stageId === undefined ? 'confirm 需要 stageId' : undefined),
    // require 已保证 stageId 存在，apply 不再重查。
    apply: (s, i) => confirmStage(s, i.stageId as string),
  },
  rollback: {
    require: i => (i.stageId === undefined ? 'rollback 需要 stageId' : undefined),
    apply: (s, i) => rollbackStage(s, i.stageId as string, {
      ...(i.rationale !== undefined ? { rationale: i.rationale } : {}),
      ...(i.before !== undefined ? { before: i.before } : {}),
    }),
  },
  add: {
    require: i => (i.stage === undefined ? 'add 需要 stage' : undefined),
    apply: (s, i) => {
      /* v8 ignore next -- require() already rejected a missing stage. */
      if (i.stage === undefined) throw new PatentToolError('invalid_tool_input', 'flexible_plan: add 需要 stage')
      return addStage(s, toFlexibleStage(i.stage))
    },
  },
  remove: {
    require: i => (i.stageId === undefined ? 'remove 需要 stageId' : undefined),
    apply: (s, i) => removeStage(s, i.stageId as string),
  },
  reorder: {
    require: i => (i.stageIds === undefined ? 'reorder 需要 stageIds（含全部阶段 id）' : undefined),
    apply: (s, i) => reorderStages(s, i.stageIds as string[]),
  },
  complete: {
    apply: s => complete(s),
  },
  abandon: {
    require: i => (i.reason !== undefined && i.reason.trim() !== '' ? undefined : 'abandon 需要 reason（审计留痕）'),
    apply: (s, i) => abandon(s, i.reason as string),
  },
}

/** The appended mutation message for a mutation action. */
function mutationMessage(action: FlexiblePlanAction, input: { stageId?: string; stage?: { id?: string } }): string {
  switch (action) {
    case 'confirm':
      return `已确认阶段 "${input.stageId}"。`
    case 'rollback':
      return `已回退到阶段 "${input.stageId}"（其及后续已确认阶段置 rolled_back 保留审计）。`
    case 'add':
      return `已追加阶段 "${input.stage?.id}"。`
    case 'remove':
      return `已删除阶段 "${input.stageId}"。`
    case 'reorder':
      return '已重排阶段顺序。'
    case 'complete':
      return '计划已完成（status=completed）。'
    case 'abandon':
      return '计划已放弃（status=abandoned）。'
    /* v8 ignore next 2 -- every mutation action has a message case above. */
    default:
      return ''
  }
}

/**
 * Render the canonical plan/run value into model-facing prose.
 * @param args - the tool input (for mutation messages).
 * @param value - the plan/run result.
 * @returns the multi-line plan summary or run result.
 */
export function renderFlexiblePlan(
  args: FlexiblePlanToolInput | { action: FlexiblePlanAction; stageId?: string; stage?: { id?: string }; caseId?: string },
  value: FlexiblePlanOutput | { action: FlexiblePlanAction; caseId: string; plan?: unknown; run?: unknown; persistNote?: string },
): string {
  const plan = value.plan
  /* v8 ignore next 3 -- every execute return path carries a plan. */
  if (plan === undefined) {
    // 不可达：execute 的每个返回路径都携带 plan。
    return ''
  }
  const run = value.run
  switch (value.action) {
    case 'create':
      return `${renderPlan(plan)}\n已创建并持久化（action=run 执行未确认阶段）。`
    case 'get':
      return renderPlan(plan)
    case 'run': {
      /* v8 ignore next 3 -- every action=run return path carries the run result. */
      if (run === undefined) {
        // 不可达：action=run 的返回恒携带 run。
        return ''
      }
      const interrupted = recordChild(run, 'interrupted')
      const interruptNote = interrupted === undefined
        ? undefined
        : `⏸ 审批门暂停: "${recordText(interrupted, 'stageId')}"（${recordText(interrupted, 'message')}）——等待人工确认，后续阶段未执行`
      return renderWorkflowResultText({
        toolName: 'flexible_plan(run)',
        result: {
          manifestId: recordText(run, 'manifestId'),
          summary: recordText(run, 'summary'),
          completed: recordFlag(run, 'completed'),
        },
        stageLines: renderWorkflowStageLines({ stages: recordList(run, 'stages') }),
        persistNote: value.persistNote ?? '持久化: 未启用',
        checkSection: '',
        ...(interruptNote !== undefined ? { interruptNote } : {}),
      })
    }
    default:
      return `${renderPlan(plan)}\n${mutationMessage(value.action, args)}`
  }
}

/** The provider deps with the model port bound to the calling agent's session. */
function bindModel(
  deps: FlexiblePlanToolDeps,
  exec: Pick<ToolRunContext, 'agent'>,
  manifestId: string,
): FlexiblePlanToolDeps {
  const model = loggedToolModel(exec, deps.model, { callSite: 'flexible_plan', manifestId })
  return model === undefined ? deps : { ...deps, model }
}

/** `flexible_plan` 的入参 schema。 */
const PARAMETERS = {
  action: {
    type: 'string',
    required: true,
    enum: ['create', 'get', 'run', 'confirm', 'rollback', 'add', 'remove', 'reorder', 'complete', 'abandon'],
    description: 'Operation: create | get | run | confirm | rollback | add | remove | reorder | complete | abandon.',
  },
  caseId: { type: 'string', required: true, description: 'Plan key (required for every operation; persists by this id).' },
  caseType: { type: 'string', description: 'Orchestration type, e.g. invalidation / infringement / drafting (create).' },
  inputText: { type: 'string', description: 'Case input text (create persists it for later runs; run can override it).' },
  technicalField: { type: 'string', description: 'Explicit technical field (create; else inferred from inputText).' },
  stages: { type: 'array', items: STAGE_SCHEMA, description: 'Stage definitions (create).' },
  stage: { description: 'Single stage definition (add).', ...STAGE_SCHEMA },
  stageId: { type: 'string', description: 'Target stage id (confirm / rollback / remove).' },
  stageIds: { type: 'array', items: { type: 'string' }, description: 'New stage order (reorder, must include all ids).' },
  reason: { type: 'string', description: 'Abandon reason, kept for audit (abandon).' },
  rationale: { type: 'string', description: 'Rollback reason, kept in the revision record (rollback).' },
  before: { type: 'string', description: 'Digest or short summary of the output being replaced (rollback).' },
  maxResults: { type: 'number', description: 'Max prior-art search results for run (default 5).' },
  approveStageIds: { type: 'array', items: { type: 'string' }, description: 'Manifest stage ids of already-approved approval gates for this run; resumes a persisted pause and continues past those gates. Refused when this deployment\'s approveStageGates is on, because the gate asks the approval service instead.' },
  autoConfirm: { type: 'boolean', description: 'When true, run confirms all successful (non-degraded) stages at the end.' },
  pfeTriples: { type: 'array', items: { type: 'json' }, description: 'run: PFIE snapshot seeded as state key pfe_triples; validated by parsePfeTriples before any stage runs.' },
  insightConfirmations: { type: 'array', items: { type: 'string' }, description: 'run: insight-confirmation receipt refs (insight_confirmation@<64hex>); verified for the case and seeded as insight_confirmations before any stage runs.' },
} as const satisfies ParameterSchemaSpec

/**
 * Build the `flexible_plan` tool.
 * @param deps - model port, search, handler registry, plan store, cwd, clock.
 * @returns a registry-ready tool definition.
 */
export function createFlexiblePlanTool(deps: FlexiblePlanToolDeps = {}): ToolDefinition {
  return defineTool({
    name: 'flexible_plan',
    description: DESCRIPTION,
    parameters: { ...PARAMETERS },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true, enum: ['create', 'get', 'run', 'confirm', 'rollback', 'add', 'remove', 'reorder', 'complete', 'abandon'] },
          caseId: { type: 'string', required: true },
          plan: { type: 'json' },
          run: { type: 'json' },
          persistNote: { type: 'string' },
        },
      },
      render: (args, value) => [
        { type: 'text', text: renderFlexiblePlan(args, value) },
      ],
    },
    async execute(input, exec) {
      const cwd = await callCwd(deps, exec)
      if (input.caseId.trim() === '') {
        throw new PatentToolError('invalid_tool_input', 'flexible_plan: caseId 不能为空（计划按 caseId 持久化，跨调用状态）')
      }
      assertCanGrantApprovals(deps, input)
      const store = deps.store ?? defaultPlanStore(input.caseId, cwd, deps.workRoot, deps.allowCasePath === true)
      try {
        const mutation = MUTATIONS[input.action as keyof typeof MUTATIONS]
        if (mutation !== undefined) {
          const missing = mutation.require?.(input)
          if (missing !== undefined) throw new PatentToolError('invalid_tool_input', `flexible_plan: ${missing}`)
          const plan = await loadPlan(store, input.caseId)
          const updated = mutation.apply(plan, input)
          await store.savePlan(updated)
          return { action: input.action, caseId: input.caseId, plan: toJsonValue(updated) }
        }

        switch (input.action) {
          case 'create': {
            if (input.caseType === undefined || input.caseType.trim() === '') {
              throw new PatentToolError('invalid_tool_input', 'flexible_plan: create 需要 caseType')
            }
            const plan = createFlexiblePlan(input.caseId, input.caseType, {
              ...(input.inputText !== undefined ? { inputText: input.inputText } : {}),
              ...(input.technicalField !== undefined ? { technicalField: input.technicalField } : {}),
              stages: (input.stages ?? []).map(toFlexibleStage),
              ...(deps.now !== undefined ? { now: deps.now } : {}),
            })
            await store.savePlan(plan)
            return { action: 'create' as const, caseId: input.caseId, plan: toJsonValue(plan) }
          }
          case 'get': {
            const plan = await loadPlan(store, input.caseId)
            return { action: 'get' as const, caseId: input.caseId, plan: toJsonValue(plan) }
          }
          case 'run': {
            const plan = await loadPlan(store, input.caseId)
            const manifest = toManifest(plan)
            const seeds = await prepareRunSeeds(deps, input, input.caseId, cwd)
            const provider = buildWorkflowProvider(
              bindModel(deps, exec, manifest.id),
              { caseId: input.caseId },
            )
            if (!provider) {
              throw new PatentToolError(
                'setup_required',
                'flexible_plan: 未提供模型客户端（deps.model 缺失），无法执行原子阶段。请在有模型会话中调用。',
              )
            }
            const sourceText = input.inputText ?? plan.inputText ?? ''
            const workflowCtx = {
              ...buildWorkflowRunContext({
                caseId: input.caseId,
                input: sourceText,
                ...(input.maxResults !== undefined ? { maxResults: input.maxResults } : {}),
                ...(deps.searchCoverage ?? {}),
              }),
              ...(seeds.pfeTriples === undefined ? {} : { pfe_triples: [...seeds.pfeTriples] }),
              ...(seeds.insightConfirmations === undefined ? {} : { insight_confirmations: [...seeds.insightConfirmations] }),
            }
            const executor = createChainStageExecutor(provider, 'flexible_plan')
            const handlers = resolveRunHandlers(deps, exec, manifest.id)
            const { result, persistTarget } = await runWorkflowWithPersist(manifest, workflowCtx, executor, {
              handlers,
              atoms: globalAtomRegistry,
              provider,
              signal: exec.signal,
              caseId: input.caseId,
              cwd,
              ...(deps.workRoot === undefined ? {} : { workRoot: deps.workRoot }),
              allowCasePath: deps.allowCasePath === true,
              ...(input.approveStageIds !== undefined && input.approveStageIds.length > 0
                ? { approvalGrants: input.approveStageIds }
                : {}),
            })

            let updated = plan
            if (input.autoConfirm === true) {
              for (const stage of result.stages) {
                /* v8 ignore next -- the chain executor never degrades a stage in this build. */
                if (!stage.degraded) updated = confirmStage(updated, stage.stageId)
              }
              await store.savePlan(updated)
            }
            /* v8 ignore next -- the caseId schema field is required, so run always persists. */
            const persistNote = persistTarget !== undefined
              ? await writeRunArtifacts(persistTarget, manifest, result)
              : '持久化: 未启用'
            return {
              action: 'run' as const,
              caseId: input.caseId,
              plan: toJsonValue(updated),
              run: toJsonValue(result),
              persistNote,
            }
          }
          /* v8 ignore next 5 -- the action schema enum already rejects unknown actions. */
          default:
            throw new PatentToolError(
              'invalid_tool_input',
              `flexible_plan: 未知操作 "${input.action}"（可选: ${ACTIONS_LABEL}）`,
            )
        }
      } catch (err) {
        if (err instanceof PatentToolError) throw err
        throw new PatentToolError('tool_execution_failed', `flexible_plan: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
  })
}
