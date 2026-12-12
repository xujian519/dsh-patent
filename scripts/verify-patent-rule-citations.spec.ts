import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPackagedRuleCitations, exemptionProblems, main, suggestBasisKind } from './verify-patent-rule-citations.ts'

describe('exemption register', () => {
  const complete = { reason: '随包索引未收录该规范', approvedBy: '专利代理师', expiresOn: '2027-12-31' }

  it('accepts a complete, unexpired exemption', () => {
    expect(exemptionProblems(new Map([['X-1', complete]]), '2026-12-10')).toEqual([])
  })

  it('rejects an exemption without an approver or an expiry date', () => {
    const { approvedBy: _approvedBy, ...withoutApprover } = complete
    const { expiresOn: _expiresOn, ...withoutExpiry } = complete
    expect(exemptionProblems(new Map([['X-1', withoutApprover]]), '2026-12-10').some(problem => problem.includes('approvedBy'))).toBe(true)
    expect(exemptionProblems(new Map([['X-1', withoutExpiry]]), '2026-12-10').some(problem => problem.includes('expiresOn'))).toBe(true)
  })

  it('rejects an exemption without a reason', () => {
    expect(exemptionProblems(new Map([['X-1', { ...complete, reason: '' }]]), '2026-12-10')).toEqual([
      'X-1: 豁免缺少 reason（理由）',
    ])
  })

  it('rejects an expired exemption', () => {
    expect(exemptionProblems(new Map([['X-1', { ...complete, expiresOn: '2026-12-09' }]]), '2026-12-10')).toEqual([
      'X-1: 豁免已于 2026-12-09 过期，需重新审批',
    ])
  })
})

describe('suggestBasisKind', () => {
  it('classifies a statute, a guideline, a judgment, and a practice note', () => {
    expect(suggestBasisKind('专利法第二十二条第三款')).toBe('statute')
    expect(suggestBasisKind('专利审查指南第二部分第四章3.2.1.1')).toBe('guideline')
    expect(suggestBasisKind('（2023）最高法知民终844号')).toBe('judgment')
    expect(suggestBasisKind('执业规范：AI 输出不构成正式法律意见')).toBe('practice-note')
    expect(suggestBasisKind(undefined)).toBe('practice-note')
  })

  it('prefers a statute citation over a case number in the same basis', () => {
    expect(suggestBasisKind('专利法第七十一条第一款；司法实践总结（2022）最高法知民终2920号')).toBe('statute')
  })
})

describe('packaged rule citations', () => {
  it('accepts every shipped rule', () => {
    expect(checkPackagedRuleCitations()).toEqual([])
  })
})

describe('verify-patent-rule-citations main', () => {
  const originalExitCode = process.exitCode
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

  afterEach(() => {
    process.exitCode = originalExitCode
    errorSpy.mockClear()
    logSpy.mockClear()
  })

  /** Write a repository with one packaged rule and an empty exemption register. */
  const fixtureRoot = (basisKind: string | undefined): string => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-rule-citations-'))
    const rules = join(root, 'packages/patent/patent-rule/assets/rules')
    const patent = join(rules, 'patent')
    mkdirSync(patent, { recursive: true })
    writeFileSync(join(rules, 'citation-exemptions.yaml'), 'exemptions: []\n')
    writeFileSync(join(patent, 'evidence-rules.yaml'), 'rules:\n')
    writeFileSync(join(patent, 'probe-rules.yaml'), [
      'version: "1.0"',
      'rules:',
      '  probe_rule:',
      '    id: T-1',
      '    name: 测试规则',
      '    domain: patent',
      '    phase: 输出',
      '    severity: major',
      '    action: warn',
      '    legalBasis: 专利法第二十二条第三款',
      ...(basisKind === undefined ? [] : [`    basisKind: ${basisKind}`]),
      '    check:',
      '      type: keyword_blocklist',
      '      keywords: ["测试词"]',
      '',
    ].join('\n'))
    return root
  }

  const run = (basisKind: string | undefined): string => {
    const root = fixtureRoot(basisKind)
    try {
      process.exitCode = 0
      main(root)
      return errorSpy.mock.calls.flat().join('\n')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('exits non-zero when a packaged rule has no basisKind', () => {
    const output = run(undefined)
    expect(process.exitCode).toBe(1)
    expect(output).toContain('T-1: 缺少 basisKind')
  })

  it('leaves the exit code alone when the basisKind matches the citation', () => {
    run('statute')
    expect(process.exitCode).toBe(0)
  })
})
