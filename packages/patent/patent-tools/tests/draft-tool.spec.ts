import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PatentToolError } from '../src/error.ts'
import { FigureDraftError } from '../src/figure/draft.ts'
import {
  mapFigureDraftError,
  readFigureDraftForTool,
  requireFigureNumber,
  resolveFigureDraftCaseDir,
} from '../src/tool/internal/draft-tool.ts'

/** 草稿工具共用辅助：错误映射、图号校验与案卷目录解析。 */

function patentCode(run: () => unknown): string | undefined {
  try {
    run()
  } catch (error) {
    if (error instanceof PatentToolError) return error.code
    throw error
  }
  return undefined
}

describe('draft tool helpers', () => {
  it('maps draft error codes and preserves foreign errors', () => {
    const foreign = new Error('foreign')
    expect(mapFigureDraftError(foreign, 't')).toBe(foreign)
    expect(mapFigureDraftError(new FigureDraftError('stale-revision', 'stale'), 't')).toMatchObject({
      code: 'file_stale_version',
    })
    expect(mapFigureDraftError(new FigureDraftError('conflict', 'conflict'), 't')).toMatchObject({ code: 'file_conflict' })
    expect(mapFigureDraftError(new FigureDraftError('invalid-transition', 'invalid'), 't')).toMatchObject({ code: 'file_conflict' })
    expect(mapFigureDraftError(new FigureDraftError('io-failed', 'io'), 't')).toMatchObject({ code: 'tool_execution_failed' })
  })

  it('requires a positive integer figure number', () => {
    expect(requireFigureNumber(1, 't')).toBe(1)
    expect(patentCode(() => requireFigureNumber(0, 't'))).toBe('invalid_tool_input')
    expect(patentCode(() => requireFigureNumber(1.5, 't'))).toBe('invalid_tool_input')
  })

  it('resolves case directories under the configured root, cwd, or explicit path', () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    try {
      expect(resolveFigureDraftCaseDir({ caseId: 'case-1', cwd: root, workRoot: root, tool: 't' }))
        .toBe(join(root, 'case-1'))
      expect(resolveFigureDraftCaseDir({ caseId: 'other/case-2', cwd: root, workRoot: root, allowCasePath: true, tool: 't' }))
        .toBe(join(root, 'other/case-2'))
      expect(patentCode(() => resolveFigureDraftCaseDir({ caseId: '../bad', cwd: root, workRoot: root, tool: 't' })))
        .toBe('invalid_tool_input')
      expect(patentCode(() => resolveFigureDraftCaseDir({ caseId: 'missing', cwd: root, tool: 't' })))
        .toBe('invalid_tool_input')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reads missing or corrupt draft files through the tool error mapping', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    try {
      expect(await readFigureDraftForTool(join(root, 'case-1'), 1, 't')).toBeUndefined()
      const dir = join(root, 'case-1', 'figure-drafts')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'fig-1.json'), '{')
      await expect(readFigureDraftForTool(join(root, 'case-1'), 1, 't')).rejects.toMatchObject({
        code: 'tool_execution_failed',
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
