/**
 * Session recording for a compiled plan.
 *
 * The plan decides which analysis stages the run executes, so it is a
 * model-visible input; recording it before the run keeps the decision auditable
 * even when the run later fails.
 *
 * @module @deepseek-ai/dsh-patent-workflow/plan/event
 */

import type { PlanSelection } from '@deepseek-ai/dsh-patent-core'
import type { PatentAgent, PatentPlanCompiledEvent } from '../types.ts'

/**
 * Append one compiled plan to an agent session as an ignorable record.
 * @param agent - session-owning agent; when absent nothing is logged.
 * @param selection - the compiled plan selection.
 * @param runId - caller-supplied run identity, when any.
 */
export function appendPlanCompiledEvent(
  agent: PatentAgent | undefined,
  selection: PlanSelection,
  runId?: string,
): void {
  if (agent === undefined) return
  const event: PatentPlanCompiledEvent = {
    ...selection,
    ...(runId !== undefined ? { runId } : {}),
  }
  agent.session.append('patent/plan-compiled', event, { ignorable: true })
}
