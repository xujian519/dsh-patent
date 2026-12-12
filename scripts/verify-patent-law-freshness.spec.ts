/**
 * Process-level checks for the law-freshness gate: an empty packaged index
 * must exit non-zero instead of passing the currency invariant.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { main } from './verify-patent-law-freshness.ts'

vi.mock('@deepseek-ai/dsh-patent-law', () => ({
  loadLawBaselines: () => new Map(),
}))

describe('verify-patent-law-freshness main', () => {
  const originalExitCode = process.exitCode
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

  afterEach(() => {
    process.exitCode = originalExitCode
    errorSpy.mockClear()
  })

  it('exits non-zero when the packaged index has no guideline baseline', () => {
    process.exitCode = 0
    main()
    expect(process.exitCode).toBe(1)
    expect(errorSpy).toHaveBeenCalled()
  })
})
