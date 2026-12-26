/**
 * Type declarations for the patent workflow package: the durable patent/*
 * session events and the minimal agent/approval seams the plantask runner
 * consumes.
 * @module @deepseek-ai/dsh-patent-workflow/types
 */

import type { Session } from '@deepseek-ai/dsh-session'
import type {
  FilingReviewReceipt,
  PatentModelUsage,
  PlanSelection,
  WorkflowEvidenceLedger,
  WorkflowRunResult,
} from '@deepseek-ai/dsh-patent-core'
import type { PlanTask, PlanTaskState } from './plantask.ts'
import type { PlantaskRecoveryRecord } from './plantask-recovery.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Historical observation of a plantask state change. New recovery reads
     * use `patent/plantask-recovery`; this event remains so existing readers
     * and recordings can still display the transition. Log-only.
     * @param event - the plantask state snapshot appended to the session log.
     */
    'patent/plantask': PatentPlantaskEvent
    /**
     * Authoritative, required plantask recovery checkpoint. Carries the full
     * post-transition state, owner Session, generation, rounds, and operation
     * receipt so a restarted owner can resume without trusting a process-local
     * map. Deliberately non-ignorable: an older reader must refuse a Session it
     * cannot safely interpret instead of continuing from stale approval state.
     * @param event - the versioned plantask recovery record appended to the log.
     */
    'patent/plantask-recovery': PlantaskRecoveryRecord
    /**
     * A workflow run finished (completed, degraded, or interrupted). Carries
     * the per-stage results and summary the run reports to the model, so a
     * model-visible run is reconstructable from the log. Log-only.
     * @param event - the workflow run result appended to the session log.
     */
    'patent/workflow-run': PatentWorkflowRunEvent
    /**
     * A deterministic plan was compiled for a workflow run. Records which
     * analysis stages the run selected and why the others were skipped, so the
     * model-visible decision is auditable before the run finishes. Ignorable —
     * readers that do not understand the plan still reconstruct the run.
     * @param event - the compiled plan selection appended to the session log.
     */
    'patent/plan-compiled': PatentPlanCompiledEvent
    /**
     * The legal-gaps stage finished. Carries the model-visible provision-level
     * report (passed / failed / not assessed with reviewable evidence), so a
     * run's legal-gap summary is reconstructable from the log alone. Log-only.
     * @param event - the legal-gaps report appended to the session log.
     */
    'patent/legal-gaps': PatentLegalGapsEvent
    /**
     * A workflow run recorded the evidence sources it consumed. Carries one
     * receipt per source with a stable citation id (`D1`, `EV-1`, `MATERIAL`,
     * …), so citations in the run's conclusion can be traced back to a
     * document from the log alone. Log-only.
     * @param event - the evidence ledger appended to the session log.
     */
    'patent/evidence-ledger': PatentEvidenceLedgerEvent
    /**
     * A filing review run produced its content-addressed receipt. Carries the
     * evaluated receipt and its ref, so the model-visible filing-review report
     * is reconstructable from the log without replaying the stages. Ignorable.
     * @param event - the filing review receipt appended to the session log.
     */
    'patent/filing-review': PatentFilingReviewEvent
    /**
     * One model call the patent pipeline made through the harness LLM seam
     * outside the agent loop (stage closure text, claim-chart element mapping,
     * figure analysis). The loop's own calls are `request/*` + `assistant/*`
     * events; a call issued inside a tool has no such event, so without this
     * record the request is invisible to the log and the keyless replay cannot
     * rebuild the call order. Log-only; the request side stays reconstructable
     * from the tool-call arguments plus the manifest and stage state.
     * @param event - the model call appended to the session log.
     */
    'patent/model-call': PatentModelCallEvent
  }
}

/**
 * Durable record of one patent model call. A stream that fails, or a consumer
 * that stops early, still appends the text yielded so far and sets `truncated`.
 * A stream that runs to completion omits `truncated`.
 */
export interface PatentModelCallEvent {
  /** Which patent surface issued the call (e.g. `patent_workflow_run`). */
  callSite: string
  /** Manifest the call ran under, when a workflow run issued it. */
  manifestId?: string
  /** Provider route the call was sent on; absent when the port declares no route. */
  provider?: string
  /** Model the call was sent to; absent when the port declares no route. */
  model?: string
  /**
   * Visible output text yielded before the stream settled. When `truncated` is
   * set, this is a prefix, not the full response.
   */
  output: string
  /**
   * Ordinal of this call among the calls one port wrapper served, counted at
   * stream start. Records exist in completion order (each is appended after its
   * stream ends), and concurrent callers — parallel stages of one run — can
   * complete in a different order than they started; this field is what lets a
   * reader rebuild the call order. Absent on records written before the field
   * existed, whose log order is their call order.
   */
  callSequence?: number
  /** Provider-reported token usage, when the port surfaced any. */
  usage?: PatentModelUsage
  /**
   * Wall-clock milliseconds the stream took, measured from the first pull to
   * its end and rounded to a whole millisecond: `0` means it measured under
   * one, not that it went unmeasured.
   *
   * Covers provider queueing and any transport retry inside the adapter; the
   * wait for a concurrency slot before `stream()` is outside it. Absent on
   * records written before the field existed. Not model-visible, so replay
   * normalization drops it.
   */
  durationMs?: number
  /**
   * The stream settled before a normal completion: the provider threw, or the
   * consumer stopped pulling. Absent on a completed call, and on records
   * written before incomplete calls were logged.
   */
  truncated?: true
  /** Identifies exactly one call through this context's `ctx.llm.stream()`. */
  llmStreamCall: true
}

/** Static labels one tool call attaches to every model call it issues. */
export interface PatentModelCallContext {
  /** Patent surface name recorded on each call (`patent_workflow_run`, `claim_chart_build`, …). */
  callSite: string
  /** Manifest id recorded on each call, when the surface runs a workflow. */
  manifestId?: string
}

/**
 * Durable plantask state snapshot appended to the session log. state is the
 * PlanTaskState machine position; tasks is the full ordered task list whose
 * per-task status reconstructs execution progress.
 */
export interface PatentPlantaskEvent {
  caseId: string
  state: PlanTaskState
  tasks?: PlanTask[]
  /** Rejection feedback driving a replanning transition. */
  feedback?: string
}

/** Versioned plantask recovery facts persisted as a required Session event. */
export type PatentPlantaskRecoveryEvent = PlantaskRecoveryRecord

/** Durable workflow-run result appended to the session log (runId distinguishes repeated runs). */
export interface PatentWorkflowRunEvent extends WorkflowRunResult {
  runId?: string
}

/** Durable compiled-plan record appended before the run starts. */
export interface PatentPlanCompiledEvent extends PlanSelection {
  /** Run identity when the caller supplied one. */
  runId?: string
}

/** Durable evidence ledger of one workflow run. */
export interface PatentEvidenceLedgerEvent {
  /** Manifest whose run produced the ledger. */
  manifestId: string
  /** Run identity when the caller supplied one. */
  runId?: string
  /** One receipt per evidence source the run consumed. */
  ledger: WorkflowEvidenceLedger
}

/** Durable filing-review receipt appended to the session log. */
export interface PatentFilingReviewEvent {
  /** Manifest whose run produced the receipt. */
  manifestId: string
  /** Run identity when the caller supplied one. */
  runId?: string
  /** Content-addressed reference `filing_review@<64 hex>`. */
  receiptRef: string
  /** Evaluated receipt with gate verdicts, counts, and readiness. */
  receipt: FilingReviewReceipt
}

/** Durable legal-gaps report appended to the session log. */
export interface PatentLegalGapsEvent {
  /** Manifest whose run produced the report. */
  manifestId: string
  /** Run identity when the caller supplied one. */
  runId?: string
  /** Provision-level report: status, legal basis, and the state key it read. */
  report: string
}

/** Minimal agent face the plantask runner needs: the session owning the durable log. */
export interface PatentAgent {
  session: Session
  /**
   * Live model choice when the caller is a full Agent. Session-only callers
   * (library use, unit tests) omit it, leaving each port's own route.
   */
  model?: {
    /**
     * Resolve the Agent's current provider/model choice.
     * @returns the current route, or undefined when no source names both fields.
     */
    current(): Readonly<{ provider: string; model: string }> | undefined
  }
}

/** The closed approval-outcome vocabulary (mirrors dsh-user-approval). */
export type PatentApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

/** The approval request the plantask runner issues for its awaiting_approval gate. */
export interface PatentApprovalRequest {
  agent: PatentAgent
  toolName: string
  reason?: string | undefined
  signal?: AbortSignal
}

/**
 * The approval seam the plantask runner consumes. dsh-user-approval's
 * ApprovalService.request satisfies it; the package holds no compile-time
 * dependency on dsh-user-approval, so approval stays an optional
 * ctx.get('approval') composition.
 */
export interface PatentApprovalSeam {
  request(req: PatentApprovalRequest): Promise<PatentApprovalOutcome>
}

/** Options for one plantask run through its HITL gate. */
export interface PlantaskRunOptions {
  /** When false, leave the plan pending for an out-of-band approve/reject. Default true. */
  autoApprove?: boolean
  /** Human-readable reason given to the approval answerer. */
  approvalReason?: string
  /** Canonical workspace identity supplied by a host; omission derives it from the Session cwd. */
  workspaceId?: string
}

/** Expected durable state when approving one parked plantask. */
export interface PlantaskApprovalDecision {
  /** Generation returned when the caller reviewed the parked plan; stale values fail with a conflict. */
  expectedGeneration: number
  /** Canonical workspace identity when the owner Session has the same case in multiple workspaces. */
  workspaceId?: string
}

/** Expected durable state and optional feedback when rejecting one parked plantask. */
export interface PlantaskRejectionDecision extends PlantaskApprovalDecision {
  /** Human feedback that drives the next planning round. */
  feedback?: string
}

/** Result of driving a plantask plan through its HITL gate. */
export interface PlantaskRunResult {
  caseId: string
  state: PlanTaskState
  tasks: PlanTask[]
  toRun: string[]
  approvalOutcome?: PatentApprovalOutcome
  feedback?: string
  /**
   * The plan reached a terminal state because the case's planning rounds hit
   * `Config.maxRounds`: the feedback could not drive another replanning round.
   * Absent on every other outcome.
   */
  roundCapExhausted?: boolean
  /** Durable recovery identity and any non-fatal rebuildable-index lag. */
  recovery?: {
    /** Monotonic per-matter generation written by this operation. */
    generation: number
    /** Versioned plantask checkpoint identity written by this operation. */
    checkpointId: string
    /** True when a prior started approval request had no durable outcome before this explicit decision. */
    recoveredOutcomeUnknown?: true
    /** Present when the Session log committed but rebuilding its storage index failed. */
    indexWarning?: string
  }
}
