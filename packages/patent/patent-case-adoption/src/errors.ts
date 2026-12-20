import { HarnessError } from '@deepseek-ai/dsh-error'

/** Stable failures raised before a legacy adoption scan can produce a usable preview. */
export type AdoptionScanErrorCode =
  | 'INVALID_OPTIONS'
  | 'ROOT_INVALID'
  | 'ROOT_NOT_FOUND'
  | 'ROOT_NOT_DIRECTORY'
  | 'ROOT_UNREADABLE'
  | 'SCAN_ABORTED'

/** Structured failure for unusable scan roots or cancelled adoption scans. */
export class AdoptionScanError extends HarnessError {
  override readonly code: AdoptionScanErrorCode

  /**
   * @param code - Stable failure category.
   * @param message - Actionable reason the scan could not continue.
   * @param options - Optional chained cause.
   */
  constructor(code: AdoptionScanErrorCode, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.code = code
  }
}
