/**
 * Shared workflow assembly for the ported patent workflow tools: case
 * persistence-path resolution, atomic artifact writes, workflow-result text
 * assembly, the workflow-run context mapping, and StageProvider assembly from an
 * injected model port + search function. Shared by `patent_workflow_run` and
 * `flexible_plan` so the two do not drift.
 *
 * Rule-gate note: Sati's `runRuleGate` helper (RuleEngine + defaultPatentRules)
 * is deliberately NOT ported. The dsh rule engine lives in
 * `@deepseek-ai/dsh-patent-rule`, which carries deterministic compliance
 * through its three gates: the output gate (tool results, post-execute), the
 * artifact structural gate (declared tool-call arguments, pre-execute), and the
 * delivery gate (`rule_check` + `law_verify` before render). The workflow tools
 * render an empty `checkSection`; the carrier stays for the ported text
 * contract. See
 * `.agents/notes/implemented/architecture/2026-09-28-patent-output-gating-runs-on-the-rule-gate.md`
 * and
 * `.agents/notes/implemented/architecture/2026-10-03-patent-delivery-gate-enforces-gate-runs.md`.
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/workflow-helpers
 */

import { mkdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { recordFlag, recordString, recordText } from './json-read.ts'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { errorMessage } from '@deepseek-ai/dsh-value'
import {
  assertDeliverableName,
  collectPortText,
  dataBlock,
  getStateString,
  parseConsumeRef,
  withStageWritingSkills,
  type AtomRegistry,
  type PatentModelPort,
  type PatentPlanId,
  type PipelineState,
  type PlanSelection,
  type StageExecutor,
  type StageHandlerRegistry,
  type StageProvider,
  type WorkflowContext,
  type WorkflowManifest,
  type WorkflowRunOptions,
  type WorkflowRunResult,
  type WorkflowStage,
  type WorkflowStageResult,
} from '@deepseek-ai/dsh-patent-core'
import { caseWorkflowRunsDir, chartSourcePort, claimChartStore } from '@deepseek-ai/dsh-patent-core-host'
import { JsonFileWorkflowRunStore, runWorkflow, workflowManifestToMermaid } from '@deepseek-ai/dsh-patent-workflow'
import {
  backfillArtifacts,
  createArtifactCollector,
  createArtifactStore,
  createUnconfinedArtifactStore,
  type ArtifactStore,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import type { PatentAgent } from '@deepseek-ai/dsh-patent-workflow'
import { createNuoSearchProvider } from '@deepseek-ai/dsh-patent-data'
import { PatentToolError } from '../../error.ts'
import { projectConsumedOutput } from './consume-projections.ts'

/** Stage-output preview limit for stages the caller's executor produced. */
const EXECUTOR_OUTPUT_PREVIEW_LIMIT = 80

/**
 * Stage-output preview limit for atom stages. Parsed documents and coverage
 * verdicts are compact (kilobytes at most), but the limit still bounds a run's
 * model-visible text when an atom emits a large chart or search result.
 */
const ATOM_OUTPUT_PREVIEW_LIMIT = 2000

/**
 * Prompt cap for one consumed upstream stage output. Stage outputs are model
 * text of unbounded length; a chain of consuming stages would otherwise carry
 * every earlier stage's full text.
 */
const CONSUMED_OUTPUT_LIMIT = 4000

/** Prompt cap for the workflow material and the separately supplied claims. */
const MATERIAL_PROMPT_LIMIT = 12000

/** Header introducing the claims material block in the chain-stage prompt. */
const CLAIMS_MATERIAL_HEADER = '## 权利要求书（本次调用的 claims 参数）'

/**
 * Header introducing the previous round's review hint in the chain-stage prompt.
 *
 * 反套话门（`slop-gate`）未通过时产出 `slop_revision_hint` 并把控制权回退到本阶段；
 * 收口阶段若不读该键，回退就只是「用同一段提示再问一遍」，模型看不到上一轮评审
 * 意见，回路等于空转。键名与该门约定一致，见 `patent-tools/atoms/slop-gate.ts`。
 */
const REVISION_HINT_HEADER = '## 上一轮评审意见（须逐条处理，不得忽略）'

/** Prompt cap for the previous round's review hint. */
const REVISION_HINT_LIMIT = 2000

/**
 * Cap a text block spliced into a prompt and mark the cut. An unmarked cut
 * reads to the model as the whole document.
 * @param text - the block text.
 * @param limit - the maximum number of characters kept.
 * @returns the block, with a truncation note appended when it was cut.
 */
function capPromptBlock(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}\n（截断，完整内容见 run 记录）` : text
}

/**
 * Resolve the case root under a configured work root.
 *
 * A configured `workbenchCaseRoot` makes the case id a single directory name:
 * `../`, an absolute path or a separator would write workflow runs, outputs and
 * artifacts outside the case root, and `caseId` is model-supplied. The same
 * rule as `patent-filing`'s `resolveCaseDir` keeps the two trees from diverging.
 * @param caseId - the model-supplied case identity.
 * @param cwd - the working directory a relative work root resolves against.
 * @param workRoot - the deployment's `workbenchCaseRoot`; absent falls back to `data/cases/<caseId>`.
 * @param allowCasePath - whether the case id may carry a path form; false means a single segment.
 * @returns the absolute case root.
 */
function confinedCaseRoot(
  caseId: string,
  cwd: string,
  workRoot: string | undefined,
  allowCasePath: boolean,
): string {
  if (allowCasePath && (isAbsolute(caseId) || caseId.includes('/') || caseId.includes('\\'))) {
    return isAbsolute(caseId) ? caseId : resolve(cwd, caseId)
  }
  const root = workRoot?.trim()
  if (root === undefined || root === '') {
    assertDeliverableName(caseId, '案号', message => new PatentToolError('invalid_tool_input', message, {}))
    return dirname(join(cwd, caseWorkflowRunsDir(caseId)))
  }
  assertDeliverableName(caseId, '案号', message => new PatentToolError('invalid_tool_input', message, {}))
  // `workbenchCaseRoot` 允许绝对路径；`join` 会把绝对根拼到 cwd 下，`resolve` 不会。
  return resolve(cwd, root, caseId)
}

/**
 * Build the artifact store for one tool call.
 *
 * Mirrors {@link confinedCaseRoot}: a configured work root confines cases to
 * `<workRoot>/<caseId>`; without one the conventional `data/cases/<caseId>`
 * tree lives under `cwd`. `allowCasePath` lets the case id carry a path form,
 * so those deployments get the explicitly unconfined store.
 * @param cwd - the working directory a relative work root resolves against.
 * @param workRoot - the deployment's `workbenchCaseRoot`.
 * @param allowCasePath - whether the deployment allows path-form case ids.
 * @returns the store bound to the case root.
 */
export function artifactStore(
  cwd: string,
  workRoot: string | undefined,
  allowCasePath = false,
): ArtifactStore {
  if (allowCasePath) return createUnconfinedArtifactStore()
  const root = workRoot?.trim()
  return createArtifactStore(root === undefined || root === '' ? cwd : resolve(cwd, root))
}

/**
 * Resolve the workflow-runs directory for a case id, mirroring Sati's
 * `caseWorkflowRunsDir` convention: an absolute path maps to
 * `<caseId>/workflow-runs`; a relative path containing a separator maps to
 * `<cwd>/<caseId>/workflow-runs`; a plain id maps to
 * `<cwd>/data/cases/<caseId>/workflow-runs`.
 *
 * With a configured work root a single-segment case id resolves to
 * `<cwd>/<workRoot>/<caseId>/workflow-runs`; `allowCasePath` lets a path-form id
 * resolve as given.
 * @param caseId - the case identity; a single directory name unless allowCasePath is set.
 * @param cwd - the working directory the relative paths resolve against.
 * @param workRoot - the deployment's `workbenchCaseRoot`; absent falls back to `data/cases/<caseId>`.
 * @param allowCasePath - whether the case id may carry a path form; blank and false mean a single segment.
 * @returns the absolute workflow-runs directory.
 */
export function resolveWorkflowRunsDir(caseId: string, cwd: string, workRoot?: string, allowCasePath = false): string {
  return join(confinedCaseRoot(caseId, cwd, workRoot, allowCasePath), 'workflow-runs')
}

/**
 * Resolve the case root holding `workflow-runs/`, `outputs/`, and `artifacts/`
 * with the same path conventions as {@link resolveWorkflowRunsDir}.
 * @param caseId - the case identity; a single directory name unless allowCasePath is set.
 * @param cwd - the working directory the relative paths resolve against.
 * @param workRoot - the deployment's `workbenchCaseRoot`; absent falls back to `data/cases/<caseId>`.
 * @param allowCasePath - whether the case id may carry a path form; blank and false mean a single segment.
 * @returns the absolute case root.
 */
export function resolveCaseDir(caseId: string, cwd: string, workRoot?: string, allowCasePath = false): string {
  return dirname(resolveWorkflowRunsDir(caseId, cwd, workRoot, allowCasePath))
}

/**
 * Resolve the case `outputs` directory with the same path conventions as
 * {@link resolveWorkflowRunsDir}.
 * @param caseId - the case identity; a single directory name unless allowCasePath is set.
 * @param cwd - the working directory the relative paths resolve against.
 * @param workRoot - the deployment's `workbenchCaseRoot`; absent falls back to `data/cases/<caseId>`.
 * @param allowCasePath - whether the case id may carry a path form; blank and false mean a single segment.
 * @returns the absolute case outputs directory.
 */
function resolveCaseOutputsDir(caseId: string, cwd: string, workRoot?: string, allowCasePath = false): string {
  return join(confinedCaseRoot(caseId, cwd, workRoot, allowCasePath), 'outputs')
}

function caseKeyOf(caseId: string): string {
  if (isAbsolute(caseId) || caseId.includes('/') || caseId.includes('\\')) {
    return basename(caseId)
  }
  return caseId
}

/** Resolved persistence destination for one workflow run. */
interface WorkflowRunPersistTarget {
  /** Directory the run JSON and Mermaid diagram land in. */
  runsDir: string
  /** Case outputs directory receiving the plan selection. */
  outputsDir: string
  /** Case root: parent of `workflow-runs/`, holding the case-level `artifacts/` store. */
  caseDir: string
  /** Filesystem-safe run key (<caseKey>__<manifestId>). */
  runId: string
}

/** Artifact collection bound to one resolved case target. */
interface WorkflowRunArtifacts {
  /** Case persistence target the collector writes under. */
  target: WorkflowRunPersistTarget
  /** Store the collector and backfill write through. */
  store: ArtifactStore
  /** Collector whose callback receives every completed stage. */
  collector: ReturnType<typeof createArtifactCollector>
}

/**
 * Resolve the persistence target for one run; no case id means no persistence.
 * @param caseId - optional case identity keying the run.
 * @param manifestId - the manifest id used in the run key.
 * @param cwd - the working directory.
 * @param planId - compiled-plan identity; its digest suffix distinguishes plan variants.
 * @param workRoot - the deployment's `workbenchCaseRoot`; confines the case id when set.
 * @param allowCasePath - whether the case id may carry a path form; blank and false mean a single segment.
 * @returns the target, or undefined when caseId is absent.
 */
export function resolveRunPersistTarget(
  caseId: string | undefined,
  manifestId: string,
  cwd: string,
  planId?: PatentPlanId,
  workRoot?: string,
  allowCasePath = false,
): WorkflowRunPersistTarget | undefined {
  if (caseId === undefined) return undefined
  const base = `${caseKeyOf(caseId)}__${manifestId}`
  const runsDir = resolveWorkflowRunsDir(caseId, cwd, workRoot, allowCasePath)
  return {
    runsDir,
    outputsDir: resolveCaseOutputsDir(caseId, cwd, workRoot, allowCasePath),
    caseDir: resolveCaseDir(caseId, cwd, workRoot, allowCasePath),
    runId: planId === undefined ? base : `${base}__${planId.slice(-12)}`,
  }
}

/** Artifact receipts written beside a run so a later reader can verify injection. */
export type ArtifactResolutionReceipt = {
  /** Resolved references, in input order. */
  resolved: readonly { name: string; digest: string; stageId: string }[]
  /** Artifacts skipped because explicit claims won. */
  overridden: readonly { name: string; digest: string }[]
}

/**
 * Write the Mermaid plan diagram, the compiled plan selection, and the artifact
 * receipt sidecar after a run, and return the persistence note. The run JSON is
 * saved inside runWorkflow via the persist option; the selection lands in the
 * case `outputs` directory so the shadow report can aggregate it without
 * reading session logs. The receipt lives in `<runsDir>/receipts/<runId>.json`;
 * it exists only when the call injected artifacts. A missing receipt means "no
 * injection" for a call that supplied none, but a reader that expected
 * injection must treat a missing receipt as a failure.
 * @param target - the resolved persistence destination.
 * @param manifest - the manifest whose diagram is rendered.
 * @param result - the run result carrying any persist warning.
 * @param plan - the compiled plan selection, when the run compiled one.
 * @param receipts - resolved artifact receipts, when the call injected artifacts.
 * @returns the model-facing persistence note (never throws).
 */
export async function writeRunArtifacts(
  target: WorkflowRunPersistTarget,
  manifest: WorkflowManifest,
  result: WorkflowRunResult,
  plan?: PlanSelection,
  receipts?: ArtifactResolutionReceipt,
): Promise<string> {
  try {
    await writeFileAtomic(join(target.runsDir, `${target.runId}.mmd`), workflowManifestToMermaid(manifest), { mode: 0o644 })
    const planPath = join(target.outputsDir, 'plan-selection.json')
    if (plan !== undefined) {
      await writeFileAtomic(planPath, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o644 })
    }
    if (receipts !== undefined) {
      const receiptDir = join(target.runsDir, 'receipts')
      const receiptPath = join(receiptDir, `${target.runId}.json`)
      const document = {
        version: 1,
        runId: target.runId,
        manifestId: manifest.id,
        resolved: receipts.resolved.map(({ name, digest, stageId }) => ({
          name,
          ref: `${name}@${digest}`,
          digest,
          stageId,
        })),
        overridden: receipts.overridden.map(({ name, digest }) => ({ name, digest })),
      }
      await mkdir(receiptDir, { recursive: true })
      await writeFileAtomic(receiptPath, `${JSON.stringify(document, null, 2)}\n`, { mode: 0o644 })
    }
    const note = `持久化: ${join(target.runsDir, `${target.runId}.json`)} + ${join(target.runsDir, `${target.runId}.mmd`)}${plan === undefined ? '' : ` + ${planPath}`}`
    /* v8 ignore next -- the built-in run stores surface no persist warning in this build. */
    return result.persistWarning ? `${note}\n${result.persistWarning}` : note
  } catch (err) {
    /* v8 ignore next -- writeFileAtomic only rejects with Error values. */
    return `持久化失败: ${errorMessage(err)}`
  }
}

/**
 * One manifest execution entry: the library executor's signature, or the
 * `ctx.patentWorkflow` method, which appends the run's session events itself.
 */
export type ManifestRunner = (
  manifest: WorkflowManifest,
  ctx: WorkflowContext,
  executor: StageExecutor,
  options: WorkflowRunOptions,
  agent?: PatentAgent,
) => Promise<WorkflowRunResult>

/** Options for executing a manifest via runWorkflow with optional persistence. */
interface RunWorkflowWithPersistOptions {
  /** Stage-handler registry (default: the global registry). */
  handlers: StageHandlerRegistry
  /** Atom registry resolving atom.outputSchema[0] (default: the global registry). */
  atoms: AtomRegistry
  /** The assembled StageProvider. */
  provider: StageProvider
  /** Cancellation signal propagated to stage boundaries. */
  signal?: AbortSignal
  /** Stage-advance notification forwarded to the workflow engine. */
  onStage?: (stageId: string, index: number, total: number) => void
  /** Case identity keying the run persistence; undefined disables persistence. */
  caseId: string | undefined
  /** Working directory the relative run paths resolve against. */
  cwd: string
  /** Deployment's `workbenchCaseRoot`; confines the case id to a single directory name when set. */
  workRoot?: string
  /** Whether the case id may carry a path form; blank and false mean a single segment. */
  allowCasePath?: boolean
  /** Already-approved approval-gate stage ids; a persisted pause resumes automatically. */
  approvalGrants?: string[]
  /**
   * Continue a persisted pause without carrying approval grants. The gate asks
   * again instead of being skipped, so a caller can resume a paused run in a
   * deployment that refuses `approveStageIds`.
   */
  resumePaused?: boolean
  /**
   * Whether this call writes at least one resolved artifact state key. A real
   * resume from a saved recovery point cannot also inject artifacts: backfill
   * and injection contend for the same state keys, so that combination fails
   * before any stage runs. An artifact fully overridden by an explicit claims
   * argument writes no state key and therefore does not block a resume.
   */
  artifactInjection?: boolean
  /** Executor to use instead of the library function; the service path also records session events. */
  run?: ManifestRunner
  /** Calling agent, forwarded to a service executor that records the run. */
  agent?: PatentAgent
  /** Plan identity; when set, the run key includes a short plan suffix. */
  planId?: PatentPlanId
  /** End-of-run hook receiving the final result and shared state. */
  onComplete?: WorkflowRunOptions['onComplete']
}

/** Automatic resume source for a persisted workflow run. */
type WorkflowRunResume = {
  /** Interrupted run whose recovery point was reused. */
  fromRunId: string
  /** Zero-based stage index at which execution continued. */
  nextStageIndex: number
}

/** Result of a persisted workflow run (the persist target feeds the artifact writes). */
type PersistedWorkflowRun = {
  result: WorkflowRunResult
  /** Resolved persistence target; undefined when caseId is absent. */
  persistTarget: WorkflowRunPersistTarget | undefined
  /** Present only when this call continued a persisted interruption. */
  resume?: WorkflowRunResume
}

/**
 * Allocate the first unused resume id without overwriting the paused record.
 * @param store - run store containing earlier attempts.
 * @param baseRunId - deterministic case-and-manifest run id.
 * @returns an unused `<base>__resume-<n>` id.
 */
async function allocateResumeRunId(store: JsonFileWorkflowRunStore, baseRunId: string): Promise<string> {
  const occupied = new Set(await store.listRuns())
  let sequence = 1
  while (occupied.has(`${baseRunId}__resume-${sequence}`)) sequence += 1
  return `${baseRunId}__resume-${sequence}`
}

/**
 * Execute a manifest with the shared option wiring (handlers/atoms/provider/
 * signal + optional JsonFileWorkflowRunStore persistence). Shared by
 * patent_workflow_run and flexible_plan(run) so the two do not drift.
 * @param manifest - the manifest to run.
 * @param ctx - the workflow context.
 * @param executor - the chain-stage executor for atom-less stages.
 * @param opts - the run options.
 * @returns the run result plus the resolved persistence target and resume source.
 */
export async function runWorkflowWithPersist(
  manifest: WorkflowManifest,
  ctx: WorkflowContext,
  executor: StageExecutor,
  opts: RunWorkflowWithPersistOptions,
): Promise<PersistedWorkflowRun> {
  const baseTarget = resolveRunPersistTarget(opts.caseId, manifest.id, opts.cwd, opts.planId, opts.workRoot, opts.allowCasePath === true)
  const store = baseTarget === undefined ? undefined : new JsonFileWorkflowRunStore(baseTarget.runsDir)
  let persistTarget = baseTarget
  let resumeFrom: WorkflowRunResult | undefined
  let resume: WorkflowRunResume | undefined
  if (baseTarget !== undefined
    && store !== undefined
    && (opts.resumePaused === true || (opts.approvalGrants !== undefined && opts.approvalGrants.length > 0))) {
    const previous = await store.loadRun(baseTarget.runId)
    if (previous?.interrupted !== undefined && previous.recovery !== undefined) {
      if (opts.artifactInjection === true) {
        throw new PatentToolError(
          'invalid_tool_input',
          `patent_workflow_run: 案卷 ${baseTarget.runId} 有可恢复的中断记录，本次又带显式 artifacts；续跑会从恢复点补采阶段产出，显式注入会与补采争同一批 state 键。换一个 caseId，或清掉该案卷的 workflow-runs/ 中断记录后整次重跑。`,
          { tool: 'patent_workflow_run' },
        )
      }
      resumeFrom = previous
      resume = { fromRunId: baseTarget.runId, nextStageIndex: previous.recovery.nextStageIndex }
      persistTarget = { ...baseTarget, runId: await allocateResumeRunId(store, baseTarget.runId) }
    }
  }
  let artifactState: WorkflowRunArtifacts | undefined
  if (persistTarget !== undefined) {
    const store = artifactStore(opts.cwd, opts.workRoot, opts.allowCasePath === true)
    artifactState = {
      target: persistTarget,
      store,
      collector: createArtifactCollector({
        caseDir: persistTarget.caseDir,
        store,
        manifestId: manifest.id,
        runId: persistTarget.runId,
        caseType: manifest.caseType,
      }),
    }
  }
  const options: WorkflowRunOptions = {
    handlers: opts.handlers,
    atoms: opts.atoms,
    provider: opts.provider,
    /* v8 ignore next -- every caller passes an AbortSignal through. */
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.onStage !== undefined ? { onStage: opts.onStage } : {}),
    ...(artifactState !== undefined ? { onStageOutput: artifactState.collector.onStageOutput } : {}),
    ...(persistTarget !== undefined && store !== undefined
      ? { persist: store, runId: persistTarget.runId }
      : {}),
    ...(opts.approvalGrants !== undefined && opts.approvalGrants.length > 0
      ? { approvalGrants: opts.approvalGrants }
      : {}),
    ...(opts.planId !== undefined ? { planId: opts.planId } : {}),
    ...(opts.onComplete !== undefined ? { onComplete: opts.onComplete } : {}),
    ...(resumeFrom !== undefined ? { resumeFrom } : {}),
  }
  const result = opts.run === undefined
    ? await runWorkflow(manifest, ctx, executor, options)
    : await opts.run(manifest, ctx, executor, options, opts.agent)
  const warnings = await flushRunArtifacts(artifactState, manifest.id, resumeFrom, resume, result.completed)
  if (warnings.length > 0) {
    result.warnings = [...(result.warnings ?? []), ...warnings]
  }
  return { result, persistTarget, ...(resume !== undefined ? { resume } : {}) }
}

/**
 * Flush queued artifact writes and backfill stages skipped by a resumed run.
 * @param artifacts - collector bound to the resolved case target; undefined without a case id.
 * @param manifestId - manifest id written into backfilled artifact metadata.
 * @param resumeFrom - previous interrupted run when this run resumed.
 * @param resume - resume source identity when this run resumed.
 * @param completed - whether the run finished its stages (false skips response closeout).
 * @returns non-fatal warnings; empty when every write succeeded or no collector exists.
 */
async function flushRunArtifacts(
  artifacts: WorkflowRunArtifacts | undefined,
  manifestId: string,
  resumeFrom: WorkflowRunResult | undefined,
  resume: WorkflowRunResume | undefined,
  completed: boolean,
): Promise<string[]> {
  if (artifacts === undefined) return []
  const warnings = await artifacts.collector.flush({ completed })
  if (resumeFrom !== undefined && resume !== undefined) {
    warnings.push(...await backfillArtifacts({
      caseDir: artifacts.target.caseDir,
      store: artifacts.store,
      manifestId,
      sourceRunId: resume.fromRunId,
      resumeFrom,
    }))
  }
  return warnings
}

/** Options for assembling the tail text of a workflow-run result. */
interface RenderWorkflowResultTextOptions {
  /** Tool label prefixing the summary line. */
  toolName: string
  /** The run result whose summary and completion drive the text. */
  result: { manifestId: string; summary: string; completed: boolean | undefined }
  /** Per-stage lines already formatted by the caller. */
  stageLines: string[]
  /** Persistence note line. */
  persistNote: string
  /** Resume or full-rerun explanation after approveStageIds was supplied. */
  resumeNote?: string
  /** Artifact resolution receipt, when the call supplied artifacts. */
  artifactNote?: string
  /** One-line compiled-plan summary, when a plan was compiled. */
  planNote?: string
  /** Deterministic rule-gate section (kept empty in this port). */
  checkSection: string
  /** Optional approval-gate interrupt note. */
  interruptNote?: string
  /** Optional filing-review receipt lines. */
  filingReviewLines?: string[]
}

/**
 * Assemble the shared workflow-run tail text: summary, stage lines, interrupt
 * note, completion, persistence note, and (empty) rule-gate section.
 * @param opts - the assembly options.
 * @returns the multi-line model-facing text.
 */
export function renderWorkflowResultText(opts: RenderWorkflowResultTextOptions): string {
  const completion = opts.result.completed === true ? 'completed' : 'incomplete'
  /* v8 ignore next -- every caller renders an empty rule-gate section in this build. */
  const checkLines = opts.checkSection !== '' ? [opts.checkSection] : []
  return [
    `${opts.toolName}(${opts.result.manifestId}): ${opts.result.summary}`,
    ...(opts.planNote !== undefined ? [opts.planNote] : []),
    ...(opts.artifactNote !== undefined ? [opts.artifactNote] : []),
    ...opts.stageLines,
    ...(opts.filingReviewLines ?? []),
    ...(opts.interruptNote !== undefined ? [opts.interruptNote] : []),
    ...(opts.resumeNote !== undefined ? [opts.resumeNote] : []),
    `完成状态: ${completion}`,
    opts.persistNote,
    ...checkLines,
  ].join('\n')
}

/** Specification inputs shared by the run tool and the context mapper. */
export interface SpecificationRunOptions {
  /** Invention title, read by the specification drafting and checking stages. */
  title?: string
  /** Abstract text, read by the specification checker. */
  abstract?: string
  /** Background-technique text, read by the specification drafting stage. */
  background?: string
  /** Patent type, read by the specification drafting and checking stages. */
  patentType?: 'invention' | 'utility_model'
  /** Whether the application has drawings; the specification checker infers it when absent. */
  hasDrawings?: boolean
  /** Declared drawing count, compared with the drawing-description entries. */
  drawingCount?: number
  /** Abstract figure number from the request form. */
  abstractFigureNumber?: number
}

/**
 * Deployment search-coverage knobs (from the plugin Config). The core atoms
 * have no Config channel, so the workflow context carries them as state keys.
 */
export interface SearchCoverageOptions {
  /** Max search rounds inside the `search` atom; `1` keeps single-call behavior. */
  maxSearchRounds?: number
  /** Satisfied-dimension threshold; `0` disables coverage assessment. */
  coverageThreshold?: number
  /** Per-round hit cap; unset keeps the run's `max_results`. */
  maxResultsPerRound?: number
}

/** Options mapping a tool's input into the workflow context the atoms read. */
interface BuildWorkflowRunContextOptions extends SpecificationRunOptions, SearchCoverageOptions {
  /** Case identity (may contain a {caseId} placeholder). */
  caseId?: string
  /** Initial material consumed by the extract atoms. */
  input: string
  /**
   * Claims text, when the caller supplies it separately from the initial
   * material (e.g. an office action as `input` plus the claims under review).
   */
  claims?: string
  /** Specification text for the specification checker (e.g. derived from a controlled draft). */
  specification?: string
  /** Claims draft text for the specification checker and review atoms. */
  claimsDraft?: string
  /** Figure-analysis entries, mapped to the state the specification checker reads. */
  figureAnalysis?: unknown[]
  /** Figure numeral table entries read by the specification checker. */
  numeralTable?: unknown[]
  /** Content-addressed figure evidence refs audited by the filing review. */
  figureEvidenceRefs?: string[]
  /** Drawing file paths, read by the figure-analysis stage before drafting. */
  figureFiles?: string[]
  /** Application filing date, read by the time-baseline atom. */
  filingDate?: string
  /** Earliest priority date, read by the time-baseline atom. */
  priorityDate?: string
  /** Max prior-art search results (default 5). */
  maxResults?: number
  /** Claim-count ceiling from the drafting instruction; read by claim-strategy and draft-claims. */
  maxClaims?: number
  /** claim-chart target objects JSON (default empty). */
  chartTargets?: string
  /** Existing prior-art evidence entries (mapped to the prior_art state the search/filter/citation-check stages read). */
  priorArt?: unknown[]
  /**
   * Conflicting-application candidates (mapped to the conflicting_applications
   * state the conflicting-application stage reads).
   */
  conflictingApplications?: unknown[]
  /**
   * Evidence entries (mapped to the evidence state the evidence-check stage
   * reads).
   */
  evidence?: unknown[]
  /** Evidence submission deadline (mapped to evidence_deadline). */
  evidenceDeadline?: string
  /** Delivery date of the rejection decision (mapped to rejection_decision_delivery_date); the request period starts here. */
  rejectionDecisionDeliveryDate?: string
  /** Date the reexamination request was filed (mapped to request_date). */
  requestDate?: string
  /** Whether a right-recovery procedure was filed (mapped to recovery_requested). */
  recoveryRequested?: boolean
  /** The earlier invalidation decision the current request may repeat (mapped to prior_invalidation_decision). */
  priorInvalidationDecision?: unknown
  /** Party filing the request (mapped to requester; read by the admissibility party check). */
  requester?: string
  /** Applicant of the rejected application or patentee (mapped to patentee). */
  patentee?: string
  /** Text used to identify asserted grounds (mapped to grounds_text; the grounds atom prefers it over `input`). */
  groundsText?: string
}

/**
 * Attach the run's initial material as inline evidence to product targets that
 * carry neither a source path nor inline text.
 *
 * The infringement manifest passes the accused-product description as `input`
 * and chart targets with only an id and title. A claim-chart coverage row needs
 * verifiable evidence text, so handing product targets the material the run
 * already holds keeps them mappable without a file. Comparison-document targets
 * are untouched: their text comes from `source_path`, and borrowing the office
 * action would verify quotes against the wrong document. Malformed target JSON
 * is returned unchanged so the atom reports it.
 * @param chartTargets - the caller's target JSON text.
 * @param input - the run's initial material.
 * @returns the target JSON text, with product targets carrying `text` when it applies.
 */
function withProductEvidence(chartTargets: string, input: string): string {
  if (chartTargets.trim() === '' || input.trim() === '') return chartTargets
  let parsed: unknown
  try {
    parsed = JSON.parse(chartTargets)
  } catch {
    // Malformed JSON stays as written: the atom degrades with its own actionable error.
    return chartTargets
  }
  if (!Array.isArray(parsed)) return chartTargets
  const rawEntries: unknown[] = parsed
  const entries: unknown[] = []
  let attached = false
  for (const entry of rawEntries) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      entries.push(entry)
      continue
    }
    const record = entry as Record<string, unknown>
    if (record.kind !== 'product' && record.kind !== 'accused-product') {
      entries.push(entry)
      continue
    }
    if (record.source_path !== undefined || record.sourcePath !== undefined || record.text !== undefined) {
      entries.push(entry)
      continue
    }
    attached = true
    entries.push({ ...record, text: input })
  }
  return attached ? JSON.stringify(entries) : chartTargets
}

/**
 * Map a tool's input into the workflow context, in two material roles:
 * `text`/`source_text`/`extraction_input`/`input` all point at the initial
 * material, and `claim`/`claim_text`/`claims` at the claims text — the first two
 * are the keys the element-level atoms read, `claims` is the key the chain
 * executor labels its claims block with. Without a separate claims input both
 * roles point at the same material, so a single-blob caller behaves as before.
 * Supplied dates map to the `filing_date`/`priority_date` state keys the
 * time-baseline atom reads; supplied prior art, conflicting applications, and
 * evidence map to the `prior_art`, `conflicting_applications`, and `evidence`
 * keys their stages read. The search-coverage knobs map to
 * `search_max_rounds`, `coverage_threshold`, and `max_results_per_round`;
 * their defaults (1 / 0 / unset) keep the single-round behavior.
 * Shared by patent_workflow_run (manifest + graph) and flexible_plan (run).
 * Product chart targets that carry neither `source_path` nor `text` inherit the
 * run's initial material as inline evidence, so accused-product coverage rows
 * stay verifiable without a file.
 * @param opts - the mapping options.
 * @returns the workflow context.
 */
export function buildWorkflowRunContext(opts: BuildWorkflowRunContextOptions): WorkflowContext {
  const claims = opts.claims !== undefined && opts.claims.trim().length > 0 ? opts.claims : undefined
  const claimText = claims ?? opts.input
  return {
    ...(opts.caseId !== undefined ? { caseId: opts.caseId } : {}),
    input: opts.input,
    ...(opts.groundsText !== undefined ? { grounds_text: opts.groundsText } : {}),
    text: opts.input,
    source_text: opts.input,
    extraction_input: opts.input,
    claim: claimText,
    claim_text: claimText,
    ...(claims !== undefined ? { claims } : {}),
    ...(opts.title !== undefined ? { title: opts.title } : {}),
    ...(opts.abstract !== undefined ? { abstract: opts.abstract } : {}),
    ...(opts.background !== undefined ? { background: opts.background } : {}),
    ...(opts.patentType !== undefined ? { patent_type: opts.patentType } : {}),
    ...(opts.hasDrawings !== undefined ? { has_drawings: opts.hasDrawings } : {}),
    ...(opts.specification !== undefined ? { specification: opts.specification } : {}),
    ...(opts.claimsDraft !== undefined ? { claims_draft: opts.claimsDraft } : {}),
    ...(opts.figureAnalysis !== undefined ? { figure_analysis: opts.figureAnalysis } : {}),
    ...(opts.numeralTable !== undefined ? { numeral_table: opts.numeralTable } : {}),
    ...(opts.figureEvidenceRefs !== undefined ? { figure_evidence_refs: opts.figureEvidenceRefs } : {}),
    ...(opts.figureFiles !== undefined ? { figure_files: opts.figureFiles } : {}),
    ...(opts.drawingCount !== undefined ? { drawing_count: opts.drawingCount } : {}),
    ...(opts.abstractFigureNumber !== undefined ? { abstract_figure_number: opts.abstractFigureNumber } : {}),
    ...(opts.filingDate !== undefined ? { filing_date: opts.filingDate } : {}),
    ...(opts.priorityDate !== undefined ? { priority_date: opts.priorityDate } : {}),
    chart_targets: withProductEvidence(opts.chartTargets ?? '', opts.input),
    ...(opts.maxClaims === undefined ? {} : { max_claims: opts.maxClaims }),
    max_results: String(opts.maxResults ?? 5),
    search_max_rounds: String(opts.maxSearchRounds ?? 1),
    coverage_threshold: String(opts.coverageThreshold ?? 0),
    ...(opts.maxResultsPerRound !== undefined ? { max_results_per_round: String(opts.maxResultsPerRound) } : {}),
    ...(opts.priorArt !== undefined ? { prior_art: opts.priorArt } : {}),
    ...(opts.conflictingApplications !== undefined
      ? { conflicting_applications: opts.conflictingApplications }
      : {}),
    ...(opts.evidence !== undefined ? { evidence: opts.evidence } : {}),
    ...(opts.evidenceDeadline !== undefined ? { evidence_deadline: opts.evidenceDeadline } : {}),
    ...(opts.rejectionDecisionDeliveryDate !== undefined
      ? { rejection_decision_delivery_date: opts.rejectionDecisionDeliveryDate }
      : {}),
    ...(opts.requestDate !== undefined ? { request_date: opts.requestDate } : {}),
    ...(opts.recoveryRequested !== undefined ? { recovery_requested: opts.recoveryRequested } : {}),
    ...(opts.priorInvalidationDecision !== undefined
      ? { prior_invalidation_decision: opts.priorInvalidationDecision }
      : {}),
    ...(opts.requester !== undefined ? { requester: opts.requester } : {}),
    ...(opts.patentee !== undefined ? { patentee: opts.patentee } : {}),
  }
}

/** Model + search dependencies the workflow provider is assembled from. */
export interface WorkflowProviderDeps {
  /** Streaming patent-domain model port the atoms bridge into string calls. */
  model?: PatentModelPort
  /** Prior-art search function (default: the nuo-patent provider). */
  search?: StageProvider['search']
  /**
   * Late-bound search function, read once per provider build. The composition
   * uses it to resolve `ctx.patentData` after that plugin activates.
   */
  searchProvider?: () => StageProvider['search'] | undefined
  /**
   * Compiled writing skills for one workflow stage. Copied onto the provider
   * so model-calling atoms can append them. Absent leaves those prompts unchanged.
   */
  writingSkillsForStage?: StageProvider['writingSkillsForStage']
}

/** Context the workflow provider reads (case identity, propagated to atoms). */
interface WorkflowProviderContext {
  /** Case identity propagated to atoms that persist or merge by case. */
  caseId?: string
}

/**
 * Assemble a StageProvider from the injected model port + search function. The
 * atoms bridge `provider.llm` into their string LLM calls; search defaults to
 * the nuo-patent provider when not injected. Returns undefined when no model is
 * available so callers can report a clear setup error instead of degrading.
 * @param deps - model + search dependencies.
 * @param context - optional case identity.
 * @returns the provider, or undefined without a model.
 */
export function buildWorkflowProvider(
  deps: WorkflowProviderDeps,
  context: WorkflowProviderContext = {},
): StageProvider | undefined {
  const model = deps.model
  if (!model) return undefined
  // callLLM bridges the port into the string seam the graph LLM nodes use;
  // llm feeds the atoms' builtin/llm bridge (which also prefers callLLM).
  const search: StageProvider['search'] = deps.search ?? deps.searchProvider?.() ?? createNuoSearchProvider().search
  return {
    callLLM: async (prompt, opts, signal) =>
      collectPortText(model, prompt, signal, {
        /* v8 ignore next -- every callLLM caller passes an explicit temperature. */
        ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}),
        ...(opts?.jsonSchema !== undefined ? { schema: opts.jsonSchema } : {}),
      }),
    llm: model,
    /* v8 ignore next -- deps.search ?? createNuoSearchProvider().search is never undefined. */
    ...(search === undefined ? {} : { search }),
    caseId: context.caseId ?? '',
    claimCharts: claimChartStore,
    chartSources: chartSourcePort,
    ...(deps.writingSkillsForStage !== undefined ? { writingSkillsForStage: deps.writingSkillsForStage } : {}),
  }
}

/**
 * Build a chain-stage executor for atom-less (收口) stages: calls the provider
 * LLM with the stage description as the instruction, the workflow material, and
 * the upstream stage outputs the stage declares in `consumes`. Without a usable
 * call seam it fails loud — an echo stub would silently "complete" every stage
 * with the input text.
 *
 * Untrusted text (material, claims, upstream stage outputs) goes through
 * `dataBlock`; only the description, guidance and stage ids are spliced into the
 * instruction area.
 * @param provider - the assembled StageProvider (must exist — callers check first).
 * @param toolLabel - tool name for the setup_required diagnostic.
 * @returns a StageExecutor for atom-less stages.
 */
export function createChainStageExecutor(
  provider: StageProvider,
  toolLabel: string,
): StageExecutor {
  const call = provider.callLLM
  return async (stage, ctx, state, signal) => {
    /* v8 ignore next 2 -- buildWorkflowProvider always wires callLLM. */
    if (!call) {
      throw new PatentToolError('setup_required', `${toolLabel}: 模型端口不可用，无法执行收口阶段。`, {})
    }
    /* v8 ignore next -- buildWorkflowRunContext always sets input. */
    const material = ctx.input ?? ''
    const claims = getStateString(state, 'claims')
    const revisionHint = getStateString(state, 'slop_revision_hint')
    const prompt = withStageWritingSkills([
      '你是资深专利代理师。请完成当前工作流阶段，输出阶段成果文本：',
      stage.description,
      // 阶段法律指引（法条操作框架/输出要求）紧跟阶段描述，先于材料注入。
      ...(stage.guidance !== undefined ? [stage.guidance] : []),
      dataBlock(capPromptBlock(material, MATERIAL_PROMPT_LIMIT)),
      ...(claims.trim().length > 0
        ? [CLAIMS_MATERIAL_HEADER, dataBlock(capPromptBlock(claims, MATERIAL_PROMPT_LIMIT))]
        : []),
      ...consumedStageBlocks(stage, state),
      // 回退重跑时把上一轮评审意见接在材料之后：它是对本阶段产出的具体修订要求，
      // 不是上游数据，故不进 consumes。
      ...(revisionHint.trim().length > 0
        ? [REVISION_HINT_HEADER, dataBlock(capPromptBlock(revisionHint, REVISION_HINT_LIMIT))]
        : []),
    ].join('\n'), provider, stage.id)
    // 取消信号透传到模型调用：阶段内的取消不必等调用返回才生效。
    return await call(prompt, { temperature: 0.3 }, signal)
  }
}

/**
 * Render the upstream stage outputs a stage declares in `consumes`, in
 * declaration order and each under its own header. A declared stage that
 * produced nothing renders an explicit marker: dropping it silently would let
 * the stage answer as if the upstream artifact did not exist.
 *
 * An entry may name a projection (`'claim-chart#rows'`): the projector decides
 * what part of that artifact the prompt gets. Unknown projections throw — the
 * manifest is data, and a typo must not silently restore full-text injection.
 * @param stage - the stage whose declared dependencies are rendered.
 * @param state - the accumulated run state (holds `state[stageId]` outputs).
 * @returns header + data-block line pairs, empty without declared dependencies.
 */
function consumedStageBlocks(stage: WorkflowStage, state: PipelineState): string[] {
  return (stage.consumes ?? []).flatMap((entry) => {
    const { stageId } = parseConsumeRef(entry)
    const text = getStateString(state, stageId)
    if (text.trim().length === 0) return [`## 上游阶段产出: ${stageId}`, '（该阶段无产出）']
    const projected = projectConsumedOutput(entry, text, state)
    return [`## 上游阶段产出: ${stageId}`, dataBlock(capPromptBlock(projected, CONSUMED_OUTPUT_LIMIT))]
  })
}

/**
 * Compute a stage's flag and output preview for the run renderer.
 *
 * Atom stages get the wider limit: their output is program-produced (parsed
 * documents, coverage verdicts, chart gaps) and appears nowhere else the model
 * can read, while an executor stage's text was written by the model itself and
 * a summary line suffices. Full outputs always stay in the result's `stages`
 * field and in the persisted run record.
 * @param stage - the stage result.
 * @returns the degraded flag and the truncated output preview.
 */
export function stageFlagAndPreview(stage: WorkflowStageResult): { flag: string; preview: string } {
  const flag = stage.degraded ? '⚠️ 降级' : '✅'
  const limit = stage.atom !== undefined ? ATOM_OUTPUT_PREVIEW_LIMIT : EXECUTOR_OUTPUT_PREVIEW_LIMIT
  const preview = stage.output.length > 0
    ? `${stage.output.slice(0, limit)}${stage.output.length > limit ? '…（截断，完整内容见 run 记录）' : ''}`
    : '(无输出)'
  return { flag, preview }
}

/**
 * Map raw stage records to per-stage flag/preview lines. The flag/preview pair
 * comes from `stageFlagAndPreview`; the caller formats each line so the run
 * renderer can show its own stage notes without duplicating the flag computation.
 * @param stages - raw stage records.
 * @param formatLine - renders one line from the stage record, flag, preview and atom note.
 * @returns one line per executed stage.
 */
export function workflowStageFlagLines(
  stages: readonly unknown[],
  formatLine: (stage: unknown, flag: string, preview: string, atom: string | undefined) => string,
): string[] {
  return stages.map((stage) => {
    const atom = recordString(stage, 'atom')
    const { flag, preview } = stageFlagAndPreview({
      stageId: recordText(stage, 'stageId'),
      strategy: 'chain',
      output: recordText(stage, 'output'),
      degraded: recordFlag(stage, 'degraded'),
      retries: 0,
      ...(atom !== undefined ? { atom } : {}),
    })
    return formatLine(stage, flag, preview, atom)
  })
}

/**
 * Format a run's stage results into the shared per-stage lines (flag + stage id
 * + atom note + output preview). Shared by patent_workflow_run and
 * flexible_plan(run).
 * @param result - the run result.
 * @returns one line per executed stage.
 */
export function renderWorkflowStageLines(result: { stages: readonly unknown[] }): string[] {
  return workflowStageFlagLines(result.stages, (stage, flag, preview, atom) =>
    `- ${flag} ${recordText(stage, 'stageId')}${atom !== undefined ? ` [atom:${atom}]` : ''}: ${preview}`)
}
