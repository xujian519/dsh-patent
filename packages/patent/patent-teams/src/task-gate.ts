/**
 * Completion gate for contract-backed team tasks.
 *
 * The gate is the only worker-level check on a free-text work product: it
 * compares the completed output with the worker contract's hard fields, adds a
 * content-sufficiency signal, and lets the optional patent-rule gate require
 * human confirmation. A task may override the literal field list when its
 * deliverable is intentionally not the worker's canonical product.
 * @module dsh-patent-teams/task-gate
 */

import type { Context } from '@deepseek-ai/cordis'
import { evaluatePatentContent } from '@deepseek-ai/dsh-patent-core'
import type {} from '@deepseek-ai/dsh-patent-rule'
import { validateWorkerOutput, workerContract } from '@deepseek-ai/dsh-patent-workflow'
import { PatentTeamsError, type TaskContractValidation, type TaskGateFeedback } from './types.ts'

/**
 * Resolve one worker contract, or fail with a stable error code.
 * @param workerName - the catalog worker the task was created with.
 * @returns the registered worker contract.
 * @throws PatentTeamsError with `WORKER_CONTRACT_UNKNOWN` when the name is not
 * registered (possible only in a hand-edited or older team record).
 */
function requireWorkerContract(workerName: string): NonNullable<ReturnType<typeof workerContract>> {
  const worker = workerContract(workerName)
  if (worker === undefined) {
    throw new PatentTeamsError('WORKER_CONTRACT_UNKNOWN', `worker contract "${workerName}" is not registered; the task cannot be validated`)
  }
  return worker
}

/**
 * Resolve the effective hard fields for one task, using the shared field-declaration check
 * for both the worker contract and task-level overrides.
 * @param workerName - the catalog worker the task was created with.
 * @param output - the completed output to validate.
 * @param contractFields - task-level override of the worker's hard fields.
 * @returns effective hard fields missing from the output.
 */
function missingContractFields(
  workerName: string,
  output: string,
  contractFields?: readonly string[],
): string[] {
  return validateWorkerOutput(requireWorkerContract(workerName), output, undefined, contractFields).missingHardFields
}

/**
 * Validate one task's completed output against its worker contract (soft, never blocks).
 * @param workerName - the catalog worker the task was created with.
 * @param output - the completed output to validate.
 * @param contractFields - task-level override of the worker's hard fields.
 * @returns the recorded contract verdict.
 * @throws PatentTeamsError with `WORKER_CONTRACT_UNKNOWN` when the recorded
 * worker is not in the catalog.
 */
export function validateTaskContract(
  workerName: string,
  output: string,
  contractFields?: readonly string[],
): TaskContractValidation {
  const missingHardFields = missingContractFields(workerName, output, contractFields)
  return {
    worker: workerName,
    valid: missingHardFields.length === 0,
    missingHardFields,
    degraded: missingHardFields.length > 0,
  }
}

/**
 * Run the composite completion gate over one contract-backed task's output.
 *
 * Bounce criteria are the signals that apply to a single work-product segment:
 * worker-contract hard fields, content sufficiency (a segment must not be an
 * empty shell), and the optional patent-rule gate. The
 * `comprehensive` score is retained as an advisory value (it is reported in the
 * feedback and the `TaskGateFeedback.score`) but is never the sole reason to
 * bounce: its structure/workflow dimensions penalize short work products that
 * the worker contract already obliges. `passThreshold` therefore lowers the
 * threshold at which the advisory composite score is called out in the feedback,
 * not the bounce decision.
 *
 * A gate failure is reported in the returned verdict; only an unknown worker
 * contract throws.
 * @param ctx - the plugin context (reads the optional `patentRuleGate` service).
 * @param workerName - the catalog worker the task was created with.
 * @param output - the submitted completion to gate.
 * @param passThreshold - score below which the advisory line is appended.
 * @param contractFields - task-level override of the worker's hard fields.
 * @returns the gate verdict recorded on the task.
 * @throws PatentTeamsError with `WORKER_CONTRACT_UNKNOWN` when the recorded
 * worker is not in the catalog.
 */
export function runQualityGate(
  ctx: Context,
  workerName: string,
  output: string,
  passThreshold: number,
  contractFields?: readonly string[],
): TaskGateFeedback {
  const failures: string[] = []
  const missingHardFields = missingContractFields(workerName, output, contractFields)
  if (missingHardFields.length > 0) {
    failures.push(`契约缺字段:${missingHardFields.join('、')}（${workerName}）`)
  }
  const evaluation = evaluatePatentContent('comprehensive', output, [])
  const sufficiency = evaluation.details['内容充分性']
  if (sufficiency !== undefined && !sufficiency.passed) {
    failures.push(`内容充分性:${sufficiency.score.toFixed(2)}/1.0 未达及格线`)
  }
  // The rule gate is an optional contribution from patent-rule; without it the rule dimension is skipped.
  const ruleGate = ctx.get('patentRuleGate')
  if (ruleGate !== undefined) {
    const gateResult = ruleGate.process(output)
    if (gateResult.needsApproval) {
      const rules = [...gateResult.reviewHits, ...gateResult.blockHits].join('、')
      failures.push(`规则需要人工确认:${rules}`)
    }
    if (gateResult.assetWarnings !== undefined && gateResult.assetWarnings.length > 0) {
      failures.push(`规则资产降级:${gateResult.assetWarnings.join('；')}`)
    }
  }
  const lines = failures.map(f => `- ${f}`)
  if (evaluation.score < passThreshold) {
    lines.push(`- 综合评分偏低(${evaluation.score.toFixed(2)}/1.0)，建议完善论证与引用（不以此单独打回）`)
  }
  const feedback = lines.length === 0
    ? ''
    : `未过质量门禁，请修订后重新提交 completed:\n${lines.join('\n')}`
  return { score: evaluation.score, satisfied: failures.length === 0, failures, feedback }
}
