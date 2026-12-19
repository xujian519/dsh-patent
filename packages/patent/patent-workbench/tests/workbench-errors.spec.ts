import { describe, expect, it } from 'vitest'
import { WorkbenchReadError, workbenchErrorOf } from '../src/errors.ts'

describe('workbench Error conversion', () => {
  it('keeps structured errors with optional details and wraps foreign failures', () => {
    const withDetails = new WorkbenchReadError('CASE_NOT_FOUND', '找不到案件', { caseId: 'case-a', count: 2 })
    expect(withDetails.workbenchError).toEqual({
      code: 'CASE_NOT_FOUND',
      message: '找不到案件',
      details: { caseId: 'case-a', count: 2 },
    })
    expect(workbenchErrorOf(withDetails)).toBe(withDetails.workbenchError)
    expect(workbenchErrorOf(new WorkbenchReadError('INVALID_INPUT', '参数不合法'))).toEqual({
      code: 'INVALID_INPUT',
      message: '参数不合法',
    })
    expect(workbenchErrorOf(new Error('底层失败'))).toEqual({
      code: 'ARTIFACT_UNREADABLE',
      message: '底层失败',
    })
    expect(workbenchErrorOf('纯文本失败')).toEqual({
      code: 'ARTIFACT_UNREADABLE',
      message: '纯文本失败',
    })
  })
})
