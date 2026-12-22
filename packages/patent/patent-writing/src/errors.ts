/**
 * Remote failure mapping for the managed patent-writing service.
 * @module @deepseek-ai/dsh-patent-writing/errors
 */

import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case'
import type { WritingErrorCode } from './types.ts'

/**
 * Construct one writing Remote failure for a local validation or storage refusal.
 * @param code - Stable writing failure code.
 * @param message - Actionable diagnostic.
 * @param options - Optional chained cause.
 * @returns Remote failure in the writing domain vocabulary.
 */
export function writingError(code: WritingErrorCode, message: string, options?: ErrorOptions): RemoteError<WritingErrorCode> {
  return new RemoteError(code, message, {}, options)
}

function mapped(code: WritingErrorCode, error: PatentCaseProtocolError): RemoteError<WritingErrorCode> {
  return new RemoteError(code, error.message, { patentCaseCode: error.code }, { cause: error })
}

/**
 * Classify one public patent-case failure into the stable writing Remote vocabulary.
 * @param error - Protocol failure raised by a case operation.
 * @returns Remote failure carrying the writing category and the original protocol code.
 */
export function caseFailureOf(error: PatentCaseProtocolError): RemoteError<WritingErrorCode> {
  switch (error.code) {
    case 'AUTHENTICATION_REQUIRED':
    case 'AUTHORIZATION_DENIED':
    case 'CASE_READ_ONLY':
    case 'POLICY_DENIED':
    case 'TOOL_NOT_ADAPTED':
      return mapped('writing/operation-not-allowed', error)
    case 'CASE_NOT_ADOPTED':
      return mapped('writing/case-not-adopted', error)
    case 'RESTRICTION_CHANGED':
      return mapped('writing/restriction-changed', error)
    case 'REVISION_STALE':
    case 'DEPENDENCY_STALE':
      return mapped('writing/revision-stale', error)
    case 'CONTENT_WAITING':
      return mapped('writing/content-waiting', error)
    case 'OPERATION_ID_CONFLICT':
    case 'CONCURRENT_WRITE':
      return mapped('writing/document-conflict', error)
    case 'OPERATION_OUTCOME_UNKNOWN':
      return mapped('writing/operation-outcome-unknown', error)
    case 'SERVICE_UNAVAILABLE':
      return mapped('writing/service-unavailable', error)
    default:
      return mapped('writing/case-unreadable', error)
  }
}
