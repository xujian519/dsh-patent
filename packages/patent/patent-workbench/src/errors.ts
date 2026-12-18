/**
 * Structured failures for the read-only workbench reader.
 * @module @deepseek-ai/dsh-patent-workbench/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { WorkbenchError, WorkbenchErrorCode } from './types.ts'

/** Domain failure carrying one stable workbench error code and optional JSON details. */
export class WorkbenchReadError extends HarnessError {
  /** Public structured error returned on the Remote failure branch. */
  readonly workbenchError: WorkbenchError

  /**
   * @param code - Stable workbench error code.
   * @param message - Actionable diagnostic.
   * @param details - Optional JSON-safe context fields.
   */
  constructor(
    code: WorkbenchErrorCode,
    message: string,
    details?: Readonly<Record<string, string | number | boolean | null>>,
  ) {
    super(message, code)
    this.name = 'WorkbenchReadError'
    this.workbenchError = { code, message, ...(details === undefined ? {} : { details }) }
  }
}

/**
 * Convert an arbitrary thrown value at the Remote boundary into a WorkbenchError.
 * @param error - Caught value from the reader.
 * @returns the structured workbench error.
 */
export function workbenchErrorOf(error: unknown): WorkbenchError {
  if (error instanceof WorkbenchReadError) return error.workbenchError
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'ARTIFACT_UNREADABLE', message }
}
