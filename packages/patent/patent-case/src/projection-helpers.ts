import type { CandidateProjection, CommitProjection, ProjectionIssue } from './types.ts'

/** Unique-record lookup result shared by projection and semantics passes. */
export type Lookup<T> =
  | { readonly kind: 'found'; readonly value: T }
  | { readonly kind: 'missing' }
  | { readonly kind: 'ambiguous' }

/**
 * Look up the sole indexed value for one entity identity.
 * @param index - Identity-to-values index.
 * @param id - Entity identity to resolve.
 * @returns Found, missing, or ambiguous lookup result.
 */
export function lookup<T>(index: ReadonlyMap<string, T[]>, id: string): Lookup<T> {
  const values = index.get(id)
  if (values === undefined) return { kind: 'missing' }
  if (values.length !== 1) return { kind: 'ambiguous' }
  return { kind: 'found', value: values[0] as T }
}

/**
 * Append one value under an entity identity used by later uniqueness checks.
 * @param index - Identity-to-values index.
 * @param id - Entity identity key.
 * @param value - Value to record under that identity.
 */
export function appendIndex<T>(index: Map<string, T[]>, id: string, value: T): void {
  const values = index.get(id)
  if (values === undefined) index.set(id, [value])
  else values.push(value)
}

/**
 * Construct one structured projection issue.
 * @param code - Stable failure category.
 * @param message - Actionable diagnostic.
 * @param ref - Referenced record or field identity.
 * @returns Projection issue record.
 */
export function issue(code: ProjectionIssue['code'], message: string, ref: string): ProjectionIssue {
  return { code, message, ref }
}

/** Candidate availability assigned to each projection issue code. */
export const ISSUE_STATUS_BY_CODE: Readonly<Record<ProjectionIssue['code'], CandidateProjection['availability']>> = {
  AUTHENTICATION_REQUIRED: 'invalid',
  AUTHORIZATION_DENIED: 'invalid',
  CASE_NOT_ADOPTED: 'waiting',
  CASE_READ_ONLY: 'invalid',
  WORKSPACE_CONFLICT: 'invalid',
  FORMAT_UNSUPPORTED: 'unsupported',
  RECORD_INVALID: 'invalid',
  DIGEST_MISMATCH: 'invalid',
  POLICY_DENIED: 'invalid',
  CONCURRENT_WRITE: 'waiting',
  SERVICE_UNAVAILABLE: 'unsupported',
  BACKUP_INCOMPLETE: 'invalid',
  RESTORE_CONFLICT: 'invalid',
  OPERATION_ID_CONFLICT: 'invalid',
  OPERATION_OUTCOME_UNKNOWN: 'invalid',
  CONTENT_CORRUPT: 'blocked',
  CONTENT_CLEARED: 'blocked',
  REVISION_STALE: 'stale',
  DEPENDENCY_STALE: 'stale',
  RESTRICTION_CHANGED: 'stale',
  TOOL_NOT_ADAPTED: 'unsupported',
  CONTENT_WAITING: 'waiting',
  REFERENCE_MISSING: 'waiting',
}

/**
 * Map one projection issue to commit status, where stale dependencies wait for resolution.
 * @param code - Stable projection issue code.
 * @returns Commit projection status.
 */
export function commitStatusOf(code: ProjectionIssue['code']): CommitProjection['status'] {
  const status = ISSUE_STATUS_BY_CODE[code]
  return status === 'stale' ? 'waiting' : status
}
