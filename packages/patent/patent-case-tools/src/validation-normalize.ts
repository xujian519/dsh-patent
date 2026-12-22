/** Shared normalization helpers for input-bound professional validation records. */

import type { Digest } from '@deepseek-ai/dsh-patent-case/protocol'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'

/** Canonical SHA-256 digest format accepted by validation records. */
export const VALIDATION_DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u

/**
 * Reject one malformed validation value with the protocol's record-invalid code.
 * @param message - Actionable diagnostic naming the invalid field.
 * @returns Never returns; always throws.
 */
export function invalidValidation(message: string): never {
  throw new PatentCaseProtocolError('RECORD_INVALID', message)
}

/**
 * Normalize validation input refs into a non-empty sorted unique list.
 * @param refs - Declared input references.
 * @param emptyMessage - Diagnostic used when no non-empty reference exists.
 * @returns Sorted unique input references.
 */
export function normalizeValidationInputRefs(
  refs: readonly string[],
  emptyMessage: string,
): readonly string[] {
  const values = refs.map((ref) => {
    if (ref.trim().length === 0) invalidValidation('inputRefs 不得包含空字符串')
    return ref
  })
  if (values.length === 0) invalidValidation(emptyMessage)
  return [...new Set(values)].sort()
}

/**
 * Validate and sort unique validation output digests.
 * @param digests - Declared output digests.
 * @returns Sorted unique digests.
 */
export function normalizeValidationOutputDigests(digests: readonly Digest[]): readonly Digest[] {
  const seen = new Set<string>()
  const values = digests.map((digest) => {
    const text = String(digest)
    if (!VALIDATION_DIGEST_PATTERN.test(text)) invalidValidation('outputDigests 包含非法摘要')
    if (seen.has(text)) invalidValidation('outputDigests 不得重复')
    seen.add(text)
    return digest
  })
  return values.sort()
}

/**
 * Validate and sort unique validation conditions.
 * @param conditions - Declared unmet conditions.
 * @returns Sorted unique conditions.
 */
export function normalizeValidationConditions(conditions: readonly string[]): readonly string[] {
  const values = conditions.map((condition) => {
    if (condition.trim().length === 0) invalidValidation('conditions 不得包含空字符串')
    return condition
  })
  return [...new Set(values)].sort()
}

/**
 * Validate the identifying capability and version fields shared by validation records.
 * @param value - Declared capability, implementation version, and rule version.
 * @returns The unchanged validated identity fields.
 */
export function normalizeValidationIdentity<T extends {
  readonly capability: string
  readonly implementationVersion: string
  readonly ruleVersion: string
}>(value: T): Pick<T, 'capability' | 'implementationVersion' | 'ruleVersion'> {
  if (value.capability.trim().length === 0) invalidValidation('capability 不能为空')
  if (value.implementationVersion.trim().length === 0) invalidValidation('implementationVersion 不能为空')
  if (value.ruleVersion.trim().length === 0) invalidValidation('ruleVersion 不能为空')
  return {
    capability: value.capability,
    implementationVersion: value.implementationVersion,
    ruleVersion: value.ruleVersion,
  }
}
