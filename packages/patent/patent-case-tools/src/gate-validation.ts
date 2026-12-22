/**
 * Input-bound professional validation records used as managed delivery-gate evidence.
 * A gate validation records the exact input tokens, capability versions, restriction
 * generation, and outcome of one check call without requiring a candidate.
 * @module @deepseek-ai/dsh-patent-case-tools/gate-validation
 */

import { createHash } from 'node:crypto'
import type { Digest, ValidationBody } from '@deepseek-ai/dsh-patent-case/protocol'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  invalidValidation as invalid,
  normalizeValidationConditions,
  normalizeValidationIdentity,
  normalizeValidationInputRefs,
  normalizeValidationOutputDigests,
} from './validation-normalize.ts'
import type {
  CaseToolScope,
  CaseValidationRecord,
  CaseValidationView,
  CaseValidationWrite,
} from './types.ts'

/** Professional check capabilities whose results may be used as managed gate evidence. */
export const MANAGED_RULE_CHECK_VALIDATION = Object.freeze({
  capability: 'patent.rule_check',
  implementationVersion: '1.0.0',
  ruleVersion: 'rules-1',
})

/** Professional law-verification capability whose result may be used as managed gate evidence. */
export const MANAGED_LAW_VERIFY_VALIDATION = Object.freeze({
  capability: 'patent.law_verify',
  implementationVersion: '1.0.0',
  ruleVersion: 'rules-1',
})

/** One check requirement that a managed delivery gate must find current evidence for. */
export interface GateValidationRequirement {
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
  readonly inputRefs: readonly string[]
}

/** One input-bound gate validation result to record. */
export interface GateValidationInput {
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
  readonly inputRefs: readonly string[]
  readonly outputDigests?: readonly Digest[]
  readonly outcome: ValidationBody['outcome']
  readonly conditions?: readonly string[]
}

/** Dimension on which a recorded gate validation no longer matches the required checks. */
export type GateValidationStaleReason =
  | 'implementation-version'
  | 'rule-version'
  | 'input-refs'
  | 'restriction-generation'
  | 'outcome'
  | 'conditions'

/** One recorded validation that did not satisfy a gate requirement. */
export interface GateValidationFailure {
  readonly validation: CaseValidationView
  readonly reasons: readonly GateValidationStaleReason[]
}

/** Evaluation of one gate requirement against stored validations. */
export interface GateValidationResult {
  readonly requirement: GateValidationRequirement
  readonly satisfied: boolean
  readonly validation?: CaseValidationView
  readonly failures: readonly GateValidationFailure[]
}

/** Evaluation of every required check for one delivery operation. */
export interface GateValidationCheckResult {
  readonly ready: boolean
  readonly results: readonly GateValidationResult[]
}

function normalizeRequirement(requirement: GateValidationRequirement): GateValidationRequirement {
  return {
    ...normalizeValidationIdentity(requirement),
    inputRefs: normalizeValidationInputRefs(
      requirement.inputRefs,
      '交付门禁校验必须绑定至少一个输入引用',
    ),
  }
}

function staleReasons(
  validation: ValidationBody,
  requirement: GateValidationRequirement,
  restrictionGeneration: number,
): readonly GateValidationStaleReason[] {
  const reasons: GateValidationStaleReason[] = []
  if (validation.implementationVersion !== requirement.implementationVersion) {
    reasons.push('implementation-version')
  }
  if (validation.ruleVersion !== requirement.ruleVersion) reasons.push('rule-version')
  const recorded = new Set(validation.inputRefs)
  if (requirement.inputRefs.some(ref => !recorded.has(ref))) reasons.push('input-refs')
  if (validation.restrictionGeneration !== restrictionGeneration) reasons.push('restriction-generation')
  if (validation.outcome !== 'passed') reasons.push('outcome')
  if (validation.conditions.length > 0) reasons.push('conditions')
  return reasons
}

/**
 * Build one input-derived token binding a gate validation to exact text.
 * @param label - Stable input label such as `text` or `notice`.
 * @param text - Exact text evaluated by the check.
 * @returns Gate input token containing the SHA-256 digest of the UTF-8 text.
 */
export function textGateInputRef(label: string, text: string): string {
  if (label.trim().length === 0) invalid('门禁输入引用标签不能为空')
  const digest = createHash('sha256').update(text, 'utf8').digest('hex')
  return `${label}:sha256:${digest}`
}

/**
 * Build one input-derived token binding a gate validation to exact canonical JSON.
 * @param label - Stable input label such as `references`.
 * @param value - Exact JSON-serializable input evaluated by the check.
 * @returns Gate input token containing the canonical JSON digest.
 */
export function canonicalGateInputRef(label: string, value: unknown): string {
  if (label.trim().length === 0) invalid('门禁输入引用标签不能为空')
  return `${label}:${canonicalDigest(value)}`
}

/**
 * Build a scoped validation write for one input-bound gate check result.
 * @param scope - Current operation scope supplying the restriction generation.
 * @param input - Check capability, versions, exact inputs, outcome, and conditions.
 * @returns Validation write accepted by {@link CaseToolScope.putValidation}.
 */
export function createGateValidationWrite(
  scope: Pick<CaseToolScope, 'restrictionGeneration'>,
  input: GateValidationInput,
): CaseValidationWrite {
  const identity = normalizeValidationIdentity(input)
  const inputRefs = normalizeValidationInputRefs(
    input.inputRefs,
    '交付门禁校验必须绑定至少一个输入引用',
  )
  const conditions = normalizeValidationConditions(input.conditions ?? [])
  const outputDigests = normalizeValidationOutputDigests(input.outputDigests ?? [])
  if (input.outcome === 'passed' && conditions.length > 0) {
    invalid('outcome=passed 的门禁校验不能保留未满足条件')
  }
  if (!Number.isInteger(scope.restrictionGeneration) || scope.restrictionGeneration < 0) {
    invalid('restrictionGeneration 必须是非负整数')
  }
  return {
    ...identity,
    inputRefs,
    outputDigests,
    outcome: input.outcome,
    conditions,
  }
}

/**
 * Record one input-bound gate check validation through the supplied scope.
 * @param scope - Operation scope providing restriction generation and validation writes.
 * @param input - Check capability, versions, exact inputs, outcome, and conditions.
 * @returns The recorded immutable validation identity.
 */
export async function putGateValidation(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'putValidation'>,
  input: GateValidationInput,
): Promise<CaseValidationRecord> {
  return scope.putValidation(createGateValidationWrite(scope, input))
}

/**
 * Evaluate stored gate validations for every required check.
 * Each requirement is satisfied only by a passed, unconditional validation from the
 * current restriction generation whose input tokens include all required inputs.
 * @param scope - Operation scope providing restriction generation and gate validation reads.
 * @param requirements - Required checks in deterministic order.
 * @returns Readiness and per-requirement evidence or stale failure reasons.
 */
export async function checkGateValidations(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'readGateValidations'>,
  requirements: readonly GateValidationRequirement[],
): Promise<GateValidationCheckResult> {
  const normalized = requirements.map(normalizeRequirement)
  const validations = await scope.readGateValidations()
  const sorted = [...validations].sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt)
    || String(left.recordId).localeCompare(String(right.recordId)))
  const results = normalized.map((requirement): GateValidationResult => {
    const matching = sorted.filter(validation => validation.body.capability === requirement.capability)
    const current = matching.find(validation =>
      staleReasons(validation.body, requirement, scope.restrictionGeneration).length === 0)
    if (current !== undefined) {
      return { requirement, satisfied: true, validation: current, failures: [] }
    }
    const failures = matching.map(validation => ({
      validation,
      reasons: staleReasons(validation.body, requirement, scope.restrictionGeneration),
    }))
    return { requirement, satisfied: false, failures }
  })
  return { ready: results.every(result => result.satisfied), results }
}
