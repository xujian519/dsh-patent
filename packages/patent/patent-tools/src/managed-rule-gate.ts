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
import { patentCaseDomains } from '@deepseek-ai/dsh-patent-rule'
import type { PatentRuleManagedGate } from '@deepseek-ai/dsh-patent-rule'
import { patentRuleScopeCovers, patentRulesApplyToDomains } from './rule-scope.ts'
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

/** Rule_check scope whose evaluated rule domains cover a managed filing draft. */
export const MANAGED_FILING_RULE_CHECK_SCOPE = 'patent-drafting'

/** Rule domains the filing-drafting scope evaluates; undefined when the scope is not registered. */
const FILING_DRAFTING_DOMAINS = patentCaseDomains(MANAGED_FILING_RULE_CHECK_SCOPE)

function ruleCheckScope(args: Record<string, unknown>): string {
  return typeof args['scope'] === 'string' ? args['scope'] : 'patent'
}

/**
 * Determine whether a rule_check scope evaluates every domain in the filing-drafting scope.
 * Full-asset scopes (`patent-full` and every domain-pack scope) and case scopes whose
 * evaluated domains include the drafting domains qualify; the default `patent` scope,
 * `pack`, and unknown names do not.
 * @param scope - Effective rule_check scope name (argument value or the `patent` default).
 * @returns True when the scope's rule domains cover the drafting rule set.
 */
export function ruleCheckScopeCoversFilingDrafting(scope: string): boolean {
  return patentRuleScopeCovers(scope, MANAGED_FILING_RULE_CHECK_SCOPE)
}

/**
 * Build input tokens for one managed rule_check call.
 * The effective scope token is always recorded; scopes that cover the filing-drafting
 * rule domains also record the drafting scope token so they can satisfy a filing gate.
 * @param args - Parsed rule_check arguments.
 * @returns Gate input tokens for the evaluated text, optional notice, and rule scope.
 */
export function ruleCheckInputRefs(args: Record<string, unknown>): readonly string[] {
  if (typeof args['text'] !== 'string') return []
  const refs = [textGateInputRef('text', args['text'])]
  if (typeof args['notice'] === 'string' && args['notice'].trim().length > 0) {
    refs.push(textGateInputRef('notice', args['notice']))
  }
  const scope = ruleCheckScope(args)
  refs.push(textGateInputRef('scope', scope))
  if (scope !== MANAGED_FILING_RULE_CHECK_SCOPE && ruleCheckScopeCoversFilingDrafting(scope)) {
    refs.push(textGateInputRef('scope', MANAGED_FILING_RULE_CHECK_SCOPE))
  }
  return refs
}

/** Classification of one managed rule_check result against the filing gate. */
export interface RuleCheckGateOutcome {
  readonly outcome: 'passed' | 'failed' | 'not_assessed'
  readonly conditions: readonly string[]
}

function dualInputAffectsFiling(skippedRuleIds: readonly string[], noticeIssue: boolean): boolean {
  if (skippedRuleIds.length === 0) return noticeIssue
  return patentRulesApplyToDomains(skippedRuleIds, FILING_DRAFTING_DOMAINS)
}

/**
 * Classify one rule_check result for the managed filing gate.
 * A blocked result is failed. An unblocked result is passed only when its scope covers the
 * filing-drafting rule domains and no dual-input rule that applies to those domains is
 * unassessed; skipping dual-input rules whose declared domain is outside the drafting domains
 * leaves a covering scope passed. A notice issue without skipped rule ids counts as unassessed
 * because no skipped rule id can place it outside the drafting domains.
 * @param value - Canonical rule_check result value.
 * @param scope - Effective rule_check scope name.
 * @returns Gate outcome and the conditions that prevented a pass.
 */
export function ruleCheckGateOutcome(value: Record<string, unknown>, scope: string): RuleCheckGateOutcome {
  if (value['blocked'] === true) return { outcome: 'failed', conditions: ['blocked'] }
  const skippedRuleIds = Array.isArray(value['dualInputSkipped'])
    ? value['dualInputSkipped'].filter((item): item is string => typeof item === 'string')
    : []
  const noticeIssue = typeof value['dualInputNoticeIssue'] === 'string'
    && value['dualInputNoticeIssue'].trim().length > 0
  const conditions: string[] = []
  if (dualInputAffectsFiling(skippedRuleIds, noticeIssue)) conditions.push('dual-input-unassessed')
  if (!ruleCheckScopeCoversFilingDrafting(scope)) conditions.push('insufficient-scope')
  if (conditions.length === 0) return { outcome: 'passed', conditions: [] }
  return { outcome: 'not_assessed', conditions }
}

/**
 * Resolve a managed `law_verify` result. Zero verified citations, unrecognized
 * citation fragments, missing fields, or any finding whose decision is not
 * `valid` (unverified, not-indexed, unmatched, mismatch, out-of-range) are not
 * an assessment and cannot satisfy the managed filing gate.
 * @param value - Canonicalized law_verify tool result value.
 * @returns passed, failed, or not_assessed with the conditions that prevented a pass.
 */
export function lawVerifyGateOutcome(value: Record<string, unknown>): RuleCheckGateOutcome {
  if (value['blocked'] === true) return { outcome: 'failed', conditions: ['blocked'] }
  const findings = Array.isArray(value['findings']) ? value['findings'] : undefined
  const unrecognized = Array.isArray(value['unrecognized']) ? value['unrecognized'] : undefined
  const conditions: string[] = []
  if (findings === undefined || findings.length === 0) conditions.push('no-verified-citations')
  if (unrecognized === undefined || unrecognized.length > 0) conditions.push('unrecognized-citations')
  if (findings !== undefined && findings.some((finding) => {
    if (!isRecord(finding) || typeof finding['decision'] !== 'string') return true
    return finding['decision'] !== 'valid'
  })) {
    conditions.push('non-valid-citations')
  }
  if (conditions.length === 0) return { outcome: 'passed', conditions: [] }
  return { outcome: 'not_assessed', conditions }
}

/** Resolve the stored validation outcome for one managed prerequisite tool result. */
function gateValidationOutcome(
  toolName: string,
  args: Record<string, unknown>,
  value: Record<string, unknown>,
): RuleCheckGateOutcome {
  if (toolName === 'rule_check') return ruleCheckGateOutcome(value, ruleCheckScope(args))
  return lawVerifyGateOutcome(value)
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
 * An unblocked rule_check result is stored as passed only when its scope covers the
 * filing-drafting rule domains and every dual-input rule that applies to those domains was
 * assessed; skipped dual-input rules in domains outside the drafting set (such as the
 * office-action response rules) do not prevent a pass. Blocked results are stored as failed
 * and unassessed results as not_assessed with conditions so neither can satisfy a delivery
 * gate. A law_verify result is stored as failed when blocked, not_assessed for
 * zero findings, unrecognized fragments, missing fields, or any non-valid
 * finding decision, and passed otherwise.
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
  const outcome = gateValidationOutcome(exec.name, exec.arguments, value)
  await putGateValidation(scope, {
    ...requirement,
    inputRefs,
    outcome: outcome.outcome,
    conditions: outcome.conditions,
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
