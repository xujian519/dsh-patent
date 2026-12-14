/**
 * base 层与 patent 层的重复规则必须保持同一载荷：副本可以存在，但不能各写各的。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'

import { captureGateOutput } from './process-gate.fixture.ts'
import { compareOverlaps, main, rulePackOverlapProblems } from './verify-patent-rule-pack-overlaps.ts'

const BASE = 'packages/patent/patent-rule/assets/rules/base'
const PATENT = 'packages/patent/patent-rule/assets/rules/patent'
const CHECK = '{ type: citation_analysis, statutes: { 专利法: {}, 专利法实施细则: {} } }'

const shared = { id: 'PAT-RISK-001', name: '风险', action: 'warn', check: { type: 'keyword_blocklist' } }
const citation = {
  id: 'BASE-CITE-001',
  name: '法条引用范围核验',
  severity: 'major',
  check: { type: 'citation_analysis', statutes: { 专利法: {}, 专利法实施细则: {} } },
}

describe('rule pack overlaps', () => {
  it('passes on the packaged assets', () => {
    expect(rulePackOverlapProblems()).toEqual([])
  })

  it('passes when the same-id copies agree', () => {
    expect(compareOverlaps(
      { shared },
      { shared: { ...shared }, renamed: { ...citation, id: 'PAT-CITE-001' } },
      { citation },
    )).toEqual([])
  })

  it('rejects a same-id copy whose payload drifted', () => {
    expect(compareOverlaps(
      { shared },
      { shared: { ...shared, action: 'block' }, renamed: { ...citation, id: 'PAT-CITE-001' } },
      { citation },
    ).some(problem => problem.includes('PAT-RISK-001'))).toBe(true)
  })

  it('rejects a renamed counterpart whose payload drifted', () => {
    expect(compareOverlaps(
      { shared },
      {
        shared,
        renamed: {
          ...citation,
          id: 'PAT-CITE-001',
          check: { type: 'citation_analysis', statutes: { 专利法: {}, 专利法实施细则: {}, 民法典: {} } },
        },
      },
      { citation },
    ).some(problem => problem.includes('BASE-CITE-001'))).toBe(true)
  })

  it('rejects a renamed counterpart with one side missing', () => {
    expect(compareOverlaps({ shared }, { shared }, {})).toEqual([
      expect.stringContaining('BASE-CITE-001'),
    ])
  })
})

describe('rule pack overlap gate main', () => {
  beforeEach(() => {
    process.exitCode = 0
  })

  /** Build a repository root with the three rule files the gate reads. */
  function withPacks(files: { baseCompliance?: string; patentCompliance?: string; baseCitation?: string }): string {
    const root = mkdtempSync(join(tmpdir(), 'dsh-rule-overlaps-'))
    mkdirSync(join(root, BASE), { recursive: true })
    mkdirSync(join(root, PATENT), { recursive: true })
    const write = (dir: string, file: string, body: string | undefined): void => {
      if (body !== undefined) writeFileSync(join(root, dir, file), body)
    }
    write(BASE, 'compliance.yaml', files.baseCompliance)
    write(PATENT, 'compliance.yaml', files.patentCompliance)
    write(BASE, 'citation.yaml', files.baseCitation)
    return root
  }

  it('exits non-zero when the renamed counterpart is missing', () => {
    const root = withPacks({
      baseCompliance: 'rules: {}\n',
      patentCompliance: 'rules: {}\n',
      baseCitation: 'rules: {}\n',
    })
    const { error } = captureGateOutput()
    try {
      main(root)
      expect(process.exitCode).toBe(1)
      expect(error.mock.calls.flat().join('\n')).toContain('缺一侧')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exits zero when the renamed pair agrees', () => {
    const root = withPacks({
      baseCompliance: 'rules: {}\n',
      patentCompliance: `rules:\n  cite:\n    id: PAT-CITE-001\n    name: 引用\n    severity: major\n    check: ${CHECK}\n`,
      baseCitation: `rules:\n  cite:\n    id: BASE-CITE-001\n    name: 引用\n    severity: major\n    check: ${CHECK}\n`,
    })
    captureGateOutput()
    try {
      expect(rulePackOverlapProblems(root)).toEqual([])
      main(root)
      expect(process.exitCode).toBe(0)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails loudly when an asset file is missing', () => {
    const root = withPacks({ baseCompliance: 'rules: {}\n' })
    captureGateOutput()
    try {
      expect(() => { main(root) }).toThrow(/ENOENT|no such file/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
