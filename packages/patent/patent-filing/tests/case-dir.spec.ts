import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { MATTER_LOG_FILENAME } from '@deepseek-ai/dsh-patent-core-host'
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

  it('accepts an absolute case id without a work root only when paths are allowed', () => {
    expect(resolveCaseDir({ caseId: '/abs/case-1' }, undefined, '/tmp', true)).toBe('/abs/case-1')
  })

  it('rejects an absolute case id without a work root by default', () => {
    expect(() => resolveCaseDir({ caseId: '/abs/case-1' }, undefined, '/tmp')).toThrow(/案号 .* 不可用/)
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

  it('recognises the workflow tools’ data/cases tree for a bare case id', () => {
    // 工作流工具（patent_workflow_run 等）把裸案号解析为 <cwd>/data/cases/<id>；
    // 交付读取端要认同一棵已存在的树，否则同一案号在两组工具里落到两处。
    const dir = mkdtempSync(join(tmpdir(), 'dsh-case-dir-'))
    try {
      const caseRoot = join(dir, 'data', 'cases', 'CN-1')
      expect(resolveCaseDir({ caseId: 'CN-1' }, undefined, dir)).toBeUndefined()
      mkdirSync(join(caseRoot, 'workflow-runs'), { recursive: true })
      expect(resolveCaseDir({ caseId: 'CN-1' }, undefined, dir)).toBe(caseRoot)
      // 只认真正带着案卷证据的目录；其它裸案号仍不猜路径。
      expect(resolveCaseDir({ caseId: 'CN-2' }, undefined, dir)).toBeUndefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
