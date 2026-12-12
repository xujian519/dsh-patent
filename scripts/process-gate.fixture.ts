/** Shared console and exit-code handling for process-level gate specs. */

import { afterEach, vi, type MockInstance } from 'vitest'

/**
 * Silence a gate CLI's console output within the enclosing suite and restore `process.exitCode` after each case.
 * @returns spies on `console.error` and `console.log` for assertions on reported problems.
 */
export function captureGateOutput(): { error: MockInstance; log: MockInstance } {
  const originalExitCode = process.exitCode
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  afterEach(() => {
    process.exitCode = originalExitCode
    error.mockClear()
    log.mockClear()
  })
  return { error, log }
}
