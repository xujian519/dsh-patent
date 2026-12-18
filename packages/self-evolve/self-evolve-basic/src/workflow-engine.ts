/**
 * Minimal workflow-engine face for the optional L3 workflow smoke run. A workflow bundle provides
 * `ctx.workflowEngine`; the self-evolve candidate runs a smoke script through it when present.
 * @module @deepseek-ai/dsh-self-evolve-basic/workflow-engine
 */
import type { Agent } from '@deepseek-ai/dsh-agent'

/** Arguments for starting one workflow smoke run. */
export interface WorkflowSmokeStartRequest {
  /** The plain-JS workflow script body. */
  script: string
  /** Workflow identity block validated by the engine. */
  meta: { name: string; description: string }
  /** Parent Agent of every child the script starts. */
  parent: Agent
  /** Cancels the run when aborted. */
  signal: AbortSignal
}

/** Outcome one workflow smoke run settles with. */
export interface WorkflowSmokeResult {
  /** Why the run ended; `completed` marks a clean settlement. */
  stopReason?: string
  /** Number of child agents the run started. */
  agentsStarted: number
}

/** A started workflow run. */
export interface WorkflowSmokeRun {
  /** Settles with the run outcome. */
  result: Promise<WorkflowSmokeResult>
  /** Cancels and waits for script and child cleanup. */
  dispose(): Promise<void>
}

/** Minimal workflow engine seam needed by the L3 workflow smoke run. */
export interface WorkflowSmokeEngine {
  /**
   * Start one workflow run.
   * @param request - script, identity, parent Agent, and cancellation signal.
   * @returns the live run handle.
   */
  start(request: WorkflowSmokeStartRequest): WorkflowSmokeRun
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Optional workflow engine; present while a workflow plugin is enabled. */
    workflowEngine: WorkflowSmokeEngine
  }
}
