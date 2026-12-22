/**
 * Input-bound joint professional validation over managed patent-case scopes.
 * A joint validation binds exact resource revisions, referenced inputs, rule and
 * implementation versions, restriction generation, output digests, and outcome.
 * Any bound revision, version, generation, or expected output change makes the
 * stored record stale and unusable for a new operation.
 * @module @deepseek-ai/dsh-patent-case-tools/joint-validation
 */

import type {
  Digest,
  ValidationBody,
  ValidationRevisionRef,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import type {
  CaseToolScope,
  CaseValidationRecord,
  CaseValidationView,
  CaseValidationWrite,
} from './types.ts'

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u
const VALIDATION_ID_PATTERN = /^validation_[0-9a-f]{32}$/u

/** Exact revisions, inputs, and rules that one joint validation result must bind. */
export interface JointValidationBinding {
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
  readonly inputRefs: readonly string[]
  readonly revisionRefs: readonly ValidationRevisionRef[]
  readonly restrictionGeneration: number
}

/** Professional outcome, unmet conditions, and output digests for one joint validation. */
export interface JointValidationDecision {
  readonly outcome: ValidationBody['outcome']
  readonly conditions?: readonly string[]
  readonly outputDigests: readonly Digest[]
}

/** Dimension on which a stored joint validation no longer matches current inputs. */
export type JointValidationStaleReason =
  | 'capability'
  | 'implementation-version'
  | 'rule-version'
  | 'input-refs'
  | 'revision-refs'
  | 'integration-mode'
  | 'restriction-generation'
  | 'output-digests'
  | 'outcome'
  | 'conditions'

/** Stored joint validation together with the reasons it no longer matches. */
export interface JointValidationStaleRecord {
  readonly record: CaseValidationView
  readonly reasons: readonly JointValidationStaleReason[]
}

/** Current and stale stored validations relevant to one capability binding. */
export interface JointValidationQueryResult {
  readonly current: readonly CaseValidationView[]
  readonly stale: readonly JointValidationStaleRecord[]
}

interface PreparedJointValidation extends JointValidationBinding {
  readonly outputDigests: readonly Digest[]
  readonly outcome: ValidationBody['outcome']
  readonly conditions: readonly string[]
}

function invalid(message: string): never {
  throw new PatentCaseProtocolError('RECORD_INVALID', message)
}

function normalizeInputRefs(refs: readonly string[]): readonly string[] {
  const values = refs.map((ref) => {
    if (ref.trim().length === 0) invalid('inputRefs 不得包含空字符串')
    return ref
  })
  if (values.length === 0) invalid('joint 联合校验必须绑定至少一个输入引用')
  return [...new Set(values)].sort()
}

function revisionSortKey(ref: ValidationRevisionRef): string {
  return `${String(ref.resourceId)}\u0000${String(ref.revisionId)}\u0000${String(ref.snapshotDigest)}`
}

function compareRevisionRefs(left: ValidationRevisionRef, right: ValidationRevisionRef): number {
  return revisionSortKey(left).localeCompare(revisionSortKey(right))
}

function normalizeRevisionRefs(refs: readonly ValidationRevisionRef[]): readonly ValidationRevisionRef[] {
  const seen = new Set<string>()
  const values = refs.map((ref) => {
    const resourceId = String(ref.resourceId)
    if (resourceId.trim().length === 0) invalid('revisionRef.resourceId 不能为空')
    const revisionId = String(ref.revisionId)
    if (revisionId.trim().length === 0) invalid('revisionRef.revisionId 不能为空')
    if (!DIGEST_PATTERN.test(String(ref.snapshotDigest))) invalid('revisionRef.snapshotDigest 必须是 sha256 摘要')
    const key = `${resourceId}\u0000${revisionId}`
    if (seen.has(key)) invalid(`revisionRefs 重复绑定资源版本 ${resourceId}@${revisionId}`)
    seen.add(key)
    return {
      resourceId: ref.resourceId,
      revisionId: ref.revisionId,
      snapshotDigest: ref.snapshotDigest,
    }
  })
  if (values.length === 0) invalid('joint 联合校验必须绑定至少一个资源版本')
  return values.sort(compareRevisionRefs)
}

function normalizeOutputDigests(digests: readonly Digest[]): readonly Digest[] {
  const seen = new Set<string>()
  const values = digests.map((digest) => {
    const text = String(digest)
    if (!DIGEST_PATTERN.test(text)) invalid('outputDigests 包含非法摘要')
    if (seen.has(text)) invalid('outputDigests 不得重复')
    seen.add(text)
    return digest
  })
  return values.sort((left, right) => String(left).localeCompare(String(right)))
}

function normalizeConditions(conditions: readonly string[]): readonly string[] {
  const values = conditions.map((condition) => {
    if (condition.trim().length === 0) invalid('conditions 不得包含空字符串')
    return condition
  })
  return [...new Set(values)].sort()
}

function normalizeBinding(binding: JointValidationBinding): JointValidationBinding {
  if (!Number.isInteger(binding.restrictionGeneration) || binding.restrictionGeneration < 0) {
    invalid('restrictionGeneration 必须是非负整数')
  }
  if (binding.capability.trim().length === 0) invalid('capability 不能为空')
  if (binding.implementationVersion.trim().length === 0) invalid('implementationVersion 不能为空')
  if (binding.ruleVersion.trim().length === 0) invalid('ruleVersion 不能为空')
  return {
    capability: binding.capability,
    implementationVersion: binding.implementationVersion,
    ruleVersion: binding.ruleVersion,
    inputRefs: normalizeInputRefs(binding.inputRefs),
    revisionRefs: normalizeRevisionRefs(binding.revisionRefs),
    restrictionGeneration: binding.restrictionGeneration,
  }
}

function prepareJointValidation(
  binding: JointValidationBinding,
  decision: JointValidationDecision,
): PreparedJointValidation {
  const normalized = normalizeBinding(binding)
  const conditions = normalizeConditions(decision.conditions ?? [])
  const outputDigests = normalizeOutputDigests(decision.outputDigests)
  if (decision.outcome === 'passed' && conditions.length > 0) {
    invalid('outcome=passed 的联合校验不能保留未满足条件')
  }
  return {
    ...normalized,
    outputDigests,
    outcome: decision.outcome,
    conditions,
  }
}

function validationFields(prepared: PreparedJointValidation) {
  return {
    capability: prepared.capability,
    implementationVersion: prepared.implementationVersion,
    ruleVersion: prepared.ruleVersion,
    inputRefs: [...prepared.inputRefs],
    outputDigests: [...prepared.outputDigests],
    outcome: prepared.outcome,
    conditions: [...prepared.conditions],
  }
}

function integrationOf(prepared: PreparedJointValidation) {
  return {
    mode: 'joint' as const,
    revisionRefs: prepared.revisionRefs.map(ref => ({ ...ref })),
  }
}

function bodyOf(validationId: string, prepared: PreparedJointValidation): ValidationBody {
  return {
    validationId,
    ...validationFields(prepared),
    restrictionGeneration: prepared.restrictionGeneration,
    integration: integrationOf(prepared),
  }
}

function revisionKeys(refs: readonly ValidationRevisionRef[]): string {
  return refs
    .map(ref => `${String(ref.resourceId)}\u0000${String(ref.revisionId)}\u0000${String(ref.snapshotDigest)}`)
    .sort()
    .join('\u0001')
}

function staleReasonsFor(
  validation: ValidationBody,
  current: JointValidationBinding,
  expectedOutputDigests: readonly Digest[] | undefined,
): readonly JointValidationStaleReason[] {
  const reasons: JointValidationStaleReason[] = []
  if (validation.capability !== current.capability) reasons.push('capability')
  if (validation.implementationVersion !== current.implementationVersion) reasons.push('implementation-version')
  if (validation.ruleVersion !== current.ruleVersion) reasons.push('rule-version')
  if ([...new Set(validation.inputRefs)].sort().join('\u0000') !== current.inputRefs.join('\u0000')) {
    reasons.push('input-refs')
  }
  if (validation.integration === undefined) {
    reasons.push('integration-mode', 'revision-refs')
  } else {
    if (validation.integration.mode !== 'joint') reasons.push('integration-mode')
    if (revisionKeys(validation.integration.revisionRefs) !== revisionKeys(current.revisionRefs)) {
      reasons.push('revision-refs')
    }
  }
  if (validation.restrictionGeneration !== current.restrictionGeneration) reasons.push('restriction-generation')
  if (expectedOutputDigests !== undefined) {
    const storedOutputs = [...new Set(validation.outputDigests)].sort()
    if (storedOutputs.join('\u0000') !== expectedOutputDigests.join('\u0000')) reasons.push('output-digests')
  }
  if (validation.outcome !== 'passed') reasons.push('outcome')
  if (validation.conditions.length > 0) reasons.push('conditions')
  return reasons
}

/**
 * Build one canonical `case.validation` body with joint integration evidence.
 * @param validationId - Host-generated `validation_<32 hex>` identity.
 * @param binding - Exact inputs, revisions, versions, and restriction generation.
 * @param decision - Professional outcome, conditions, and output digests.
 * @returns A core-valid joint validation body.
 */
export function createJointValidationBody(
  validationId: string,
  binding: JointValidationBinding,
  decision: JointValidationDecision,
): ValidationBody {
  if (!VALIDATION_ID_PATTERN.test(validationId)) invalid('validationId 必须是 validation_<32 位小写十六进制>')
  return bodyOf(validationId, prepareJointValidation(binding, decision))
}

/**
 * Build a scoped validation write for a joint validation result.
 * @param scope - Current operation scope whose restriction generation must match the binding.
 * @param binding - Exact inputs, revisions, versions, and restriction generation.
 * @param decision - Professional outcome, conditions, and output digests.
 * @param validationId - Optional host-generated validation identity.
 * @returns A case-tool validation write carrying joint integration evidence.
 */
export function createJointValidationWrite(
  scope: Pick<CaseToolScope, 'restrictionGeneration'>,
  binding: JointValidationBinding,
  decision: JointValidationDecision,
  validationId?: string,
): CaseValidationWrite {
  const prepared = prepareJointValidation(binding, decision)
  if (prepared.restrictionGeneration !== scope.restrictionGeneration) {
    throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '联合校验绑定的限制代次与当前操作不一致')
  }
  if (validationId !== undefined && !VALIDATION_ID_PATTERN.test(validationId)) {
    invalid('validationId 必须是 validation_<32 位小写十六进制>')
  }
  return {
    ...(validationId === undefined ? {} : { validationId }),
    ...validationFields(prepared),
    integration: integrationOf(prepared),
  }
}

/**
 * Record one input-bound joint validation through the supplied scoped handle.
 * @param scope - Current operation scope providing restriction generation and validation writes.
 * @param binding - Exact inputs, revisions, versions, and restriction generation.
 * @param decision - Professional outcome, conditions, and output digests.
 * @param validationId - Optional host-generated validation identity.
 * @returns The recorded or replayed immutable validation identity.
 */
export async function putJointValidation(
  scope: Pick<CaseToolScope, 'restrictionGeneration' | 'putValidation'>,
  binding: JointValidationBinding,
  decision: JointValidationDecision,
  validationId?: string,
): Promise<CaseValidationRecord> {
  const write = createJointValidationWrite(scope, binding, decision, validationId)
  return scope.putValidation(write)
}

/**
 * List every dimension on which a stored validation no longer matches current inputs.
 * @param validation - Stored `case.validation` body.
 * @param current - Current exact inputs, revisions, versions, and restriction generation.
 * @param options - Optional expected output digests that the stored result must cover exactly.
 * @returns Deterministic stale reasons; an empty list means the record is current.
 */
export function jointValidationStaleReasons(
  validation: ValidationBody,
  current: JointValidationBinding,
  options: { readonly outputDigests?: readonly Digest[] } = {},
): readonly JointValidationStaleReason[] {
  const normalized = normalizeBinding(current)
  const expectedOutputDigests = options.outputDigests === undefined
    ? undefined
    : normalizeOutputDigests(options.outputDigests)
  return staleReasonsFor(validation, normalized, expectedOutputDigests)
}

/**
 * Classify stored validations for one joint capability binding into current and stale records.
 * @param scope - Scope handle that reads valid `case.validation` records for the current matter.
 * @param current - Current exact inputs, revisions, versions, and restriction generation.
 * @param options - Optional expected output digests that a current result must cover exactly.
 * @returns Current and stale matching-capability records in deterministic order.
 */
export async function queryJointValidations(
  scope: Pick<CaseToolScope, 'readValidations'>,
  current: JointValidationBinding,
  options: { readonly outputDigests?: readonly Digest[] } = {},
): Promise<JointValidationQueryResult> {
  const normalized = normalizeBinding(current)
  const expectedOutputDigests = options.outputDigests === undefined
    ? undefined
    : normalizeOutputDigests(options.outputDigests)
  const records = await scope.readValidations()
  const currentRecords: CaseValidationView[] = []
  const staleRecords: JointValidationStaleRecord[] = []
  for (const record of records) {
    if (record.body.capability !== normalized.capability) continue
    const reasons = staleReasonsFor(record.body, normalized, expectedOutputDigests)
    if (reasons.length === 0) currentRecords.push(record)
    else staleRecords.push({ record, reasons })
  }
  const compareRecords = (left: CaseValidationView, right: CaseValidationView): number =>
    left.createdAt.localeCompare(right.createdAt)
    || String(left.recordId).localeCompare(String(right.recordId))
  currentRecords.sort(compareRecords)
  staleRecords.sort((left, right) => compareRecords(left.record, right.record))
  return { current: currentRecords, stale: staleRecords }
}
