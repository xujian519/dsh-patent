/**
 * Orchestration host for managed delivery-gate checks. The rule gate calls
 * this port instead of aggregating case, policy, and gate-validation packages
 * itself; patent-tools publishes it as `patentRuleManagedGate`.
 * @module @deepseek-ai/dsh-patent-tools/managed-rule-gate
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-patent-case'
import type {} from '@deepseek-ai/dsh-patent-case-policy'
import type { PatentRuleManagedGate } from '@deepseek-ai/dsh-patent-rule'
import {
  canonicalGateInputRef,
  createCaseToolScope,
  MANAGED_LAW_VERIFY_VALIDATION,
  MANAGED_RULE_CHECK_VALIDATION,
  putGateValidation,
  textGateInputRef,
} from '@deepseek-ai/dsh-patent-case-tools'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import { APPLICATION_CASE_CAPABILITIES } from '@deepseek-ai/dsh-patent-core'

const GATE_PRODUCER: CaseToolProducer = {
  id: 'patent-rule',
  version: '0.3.0',
  actorName: 'patent-rule',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Determine whether one tool execution belongs to a bound managed Session.
 * @param ctx - Context carrying optional case policy and case services.
 * @param exec - Tool execution carrying the trusted caller Agent.
 * @returns True only when the Session resolves to a managed case binding.
 */
export async function isManagedExecution(ctx: Context, exec: Readonly<ToolExecution>): Promise<boolean> {
  if (exec.agent === undefined) return false
  const policy = ctx.get('patentCasePolicy')
  if (policy === undefined) return false
  try {
    return (await policy.resolveManagedToolBinding(exec, undefined)) !== undefined
  } catch (_policyDenied) {
    return false
  }
}

/**
 * Build input tokens for one managed rule_check call.
 * @param args - Parsed rule_check arguments.
 * @returns Gate input tokens for the evaluated text and optional notice.
 */
export function ruleCheckInputRefs(args: Record<string, unknown>): readonly string[] {
  if (typeof args['text'] !== 'string') return []
  const refs = [textGateInputRef('text', args['text'])]
  if (typeof args['notice'] === 'string' && args['notice'].trim().length > 0) {
    refs.push(textGateInputRef('notice', args['notice']))
  }
  return refs
}

/**
 * Build input tokens for one managed law_verify call.
 * @param args - Parsed law_verify arguments.
 * @returns Gate input tokens for the evaluated text, references, and proposition.
 */
export function lawVerifyInputRefs(args: Record<string, unknown>): readonly string[] {
  const refs: string[] = []
  if (typeof args['text'] === 'string' && args['text'].trim().length > 0) {
    refs.push(textGateInputRef('text', args['text']))
  }
  if (Array.isArray(args['references']) && args['references'].every(item => typeof item === 'string')) {
    refs.push(canonicalGateInputRef('references', args['references']))
  }
  if (typeof args['proposition'] === 'string' && args['proposition'].trim().length > 0) {
    refs.push(textGateInputRef('proposition', args['proposition']))
  }
  return refs
}

/**
 * Record one managed prerequisite check result as an input-bound case validation.
 * A successful, unblocked result is stored as passed; a blocked result is stored
 * as failed with a condition so it cannot satisfy a delivery gate.
 * @param ctx - Context carrying live policy and case services.
 * @param exec - Completed tool execution naming a managed prerequisite tool.
 * @param value - Canonical tool result value.
 */
export async function recordManagedGateValidation(
  ctx: Context,
  exec: Readonly<ToolExecution>,
  value: unknown,
): Promise<void> {
  if (exec.name !== 'rule_check' && exec.name !== 'law_verify') return
  if (!isRecord(exec.arguments) || !isRecord(value)) return
  const inputRefs = exec.name === 'rule_check'
    ? ruleCheckInputRefs(exec.arguments)
    : lawVerifyInputRefs(exec.arguments)
  if (inputRefs.length === 0) {
    throw /* plain-error: 受管门禁只登记已通过工具 schema 校验的调用，缺失输入说明调用方绕过 schema。 */ new Error(`受管 ${exec.name} 调用缺少可绑定的输入`)
  }
  const policy = ctx.get('patentCasePolicy')
  const patentCase = ctx.get('patentCase')
  if (policy === undefined || patentCase === undefined) {
    throw /* plain-error: 服务卸载后无法登记门禁校验，必须显式失败以免静默放过。 */ new Error('受管案件策略或案件服务已卸载，无法登记交付门禁校验')
  }
  const prepared = await policy.resolveManagedToolOperation(exec, {
    action: exec.name === 'rule_check' ? 'gate.rule_check' : 'gate.law_verify',
    caseLevel: true,
    request: {
      tool: exec.name,
      arguments: exec.arguments,
    },
  })
  if (prepared === undefined) {
    throw /* plain-error: 已绑定 Session 的门禁调用必须解析出案件操作，否则拒绝放行。 */ new Error('受管交付门禁校验缺少已绑定的案件操作')
  }
  const scope = await createCaseToolScope(patentCase, {
    operation: prepared.operation,
    workspaceRoot: prepared.workspaceRoot,
    producer: GATE_PRODUCER,
    capabilities: [...APPLICATION_CASE_CAPABILITIES],
  })
  await policy.assertOperationAllowed({
    context: scope.context,
    workspaceRoot: prepared.workspaceRoot,
    request: prepared.admission,
  })
  const requirement = exec.name === 'rule_check'
    ? MANAGED_RULE_CHECK_VALIDATION
    : MANAGED_LAW_VERIFY_VALIDATION
  const blocked = value['blocked'] === true
  await putGateValidation(scope, {
    ...requirement,
    inputRefs,
    outcome: blocked ? 'failed' : 'passed',
    conditions: blocked ? ['blocked'] : [],
  })
}

/**
 * Build the managed rule-gate port published by the patent-tools composition.
 * @param ctx - Context carrying live policy and case services.
 * @returns Port combining managed-execution detection and validation recording.
 */
export function createPatentRuleManagedGate(ctx: Context): PatentRuleManagedGate {
  return {
    isManagedExecution: exec => isManagedExecution(ctx, exec),
    recordValidation: (exec, value) => recordManagedGateValidation(ctx, exec, value),
  }
}
