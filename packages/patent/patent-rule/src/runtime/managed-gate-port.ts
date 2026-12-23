/**
 * Optional host port for managed delivery-gate checks. The patent-tools
 * composition publishes the orchestration implementation as
 * `patentRuleManagedGate`; the rule plugin reads the port lazily so mounting
 * order stays independent.
 * @module @deepseek-ai/dsh-patent-rule/runtime/managed-gate-port
 */

import type { ToolExecution } from '@deepseek-ai/dsh-tools'

/** Orchestration surface that classifies managed executions and stores gate validations. */
export interface PatentRuleManagedGate {
  /**
   * Determine whether one tool execution belongs to a bound managed Session.
   * @param exec - Tool execution carrying the trusted caller Agent.
   * @returns True when the execution follows the managed delivery-gate path.
   */
  isManagedExecution(exec: Readonly<ToolExecution>): Promise<boolean>
  /**
   * Record one managed prerequisite check result as an input-bound case validation.
   * @param exec - Completed tool execution naming a managed prerequisite tool.
   * @param value - Canonical tool result value.
   * @returns Resolves once the validation is stored; rejects when recording fails.
   */
  recordValidation(exec: Readonly<ToolExecution>, value: unknown): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Managed delivery-gate host bridge provided by the patent-tools composition. */
    patentRuleManagedGate?: PatentRuleManagedGate
  }
}
