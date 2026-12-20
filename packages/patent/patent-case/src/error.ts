import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable failure categories exposed by the patent-case protocol. */
export type PatentCaseProtocolErrorCode =
  | 'AUTHORIZATION_DENIED'
  | 'WORKSPACE_CONFLICT'
  | 'FORMAT_UNSUPPORTED'
  | 'RECORD_INVALID'
  | 'DIGEST_MISMATCH'
  | 'REFERENCE_MISSING'
  | 'CONTENT_WAITING'
  | 'CONTENT_CORRUPT'
  | 'CONTENT_CLEARED'
  | 'REVISION_STALE'
  | 'DEPENDENCY_STALE'
  | 'RESTRICTION_CHANGED'
  | 'POLICY_DENIED'
  | 'CONCURRENT_WRITE'
  | 'SERVICE_UNAVAILABLE'
  | 'BACKUP_INCOMPLETE'
  | 'RESTORE_CONFLICT'
  | 'OPERATION_ID_CONFLICT'
  | 'OPERATION_OUTCOME_UNKNOWN'

/** Structured failure raised before an unreadable value becomes a case record. */
export class PatentCaseProtocolError extends HarnessError {
  override readonly code: PatentCaseProtocolErrorCode

  /**
   * @param code - Stable protocol failure category.
   * @param message - Actionable validation or integrity diagnostic.
   * @param options - Optional chained cause.
   */
  constructor(code: PatentCaseProtocolErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
