import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { MATTER_LOG_FILENAME } from '@deepseek-ai/dsh-patent-core'
import { resolveCaseDir } from '../src/filing/case-dir.ts'

describe('resolveCaseDir', () => {
  it('returns undefined without a case id', () => {
    expect(resolveCaseDir({}, undefined, '/tmp')).toBeUndefined()
  })

  it('joins a single-segment case id under the work root', () => {
    expect(resolveCaseDir({ caseId: 'CN-1' }, '/work', '/tmp')).toBe('/work/CN-1')
  })

  it('rejects a traversing case id when a work root is configured', () => {
    expect(() => resolveCaseDir({ caseId: '../escape' }, '/work', '/tmp')).toThrow(/案号 .* 不可用/)
    expect(() => resolveCaseDir({ caseId: '/etc' }, '/work', '/tmp')).toThrow(/案号 .* 不可用/)
  })

  it('accepts an absolute case id without a work root', () => {
    expect(resolveCaseDir({ caseId: '/abs/case-1' }, undefined, '/tmp')).toBe('/abs/case-1')
  })

  it('treats a cwd carrying the matter log as the case dir', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-case-dir-'))
    try {
      writeFileSync(join(dir, MATTER_LOG_FILENAME), '')
      expect(resolveCaseDir({ caseId: basename(dir) }, undefined, dir)).toBe(dir)
      expect(resolveCaseDir({ caseId: 'other' }, undefined, dir)).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
