/**
 * Structured failures for the managed patent-writing service.
 * @module @deepseek-ai/dsh-patent-writing/errors
 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { WritingErrorCode } from './types.ts'

/** Domain failure carrying one stable writing error code. */
export class PatentWritingError extends HarnessError {
  /** Stable writing error code. */
  override readonly code: WritingErrorCode

  /**
   * @param code - Stable writing error code.
   * @param message - Actionable diagnostic.
   * @param options - Optional failure cause.
   */
  constructor(code: WritingErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
