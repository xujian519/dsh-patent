/**
 * Process-level checks for the law-coverage gate: a missing packaged extent
 * must fail loudly instead of reporting an empty corpus as covered.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { main } from './verify-patent-law-coverage.ts'

describe('verify-patent-law-coverage main', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    process.exitCode = originalExitCode
  })

  it('throws when the packaged extent is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-law-coverage-'))
    try {
      expect(() => { main(root) }).toThrow(/ENOENT|no such file/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
