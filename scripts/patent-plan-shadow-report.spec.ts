import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  collectShadowSummary,
  main,
  parseSelection,
  renderShadowReport,
  selectionFiles,
  summarizeSelections,
  type ShadowSelection,
} from './patent-plan-shadow-report.ts'

const valid: ShadowSelection = {
  planId: 'plan-1',
  mode: 'enforce',
  applied: true,
  executed: ['novelty'],
  skipped: [{ reasonCode: 'not-selected', groundIds: ['inventiveness'] }],
  grounds: [{ disposition: 'analyzed' }, { disposition: 'unknown' }],
  fallback: 'none',
  signalSource: 'grounds_text',
}

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'patent-plan-shadow-'))
}

function writeSelection(root: string, caseId: string, value: unknown): void {
  const dir = join(root, caseId, 'outputs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plan-selection.json'), typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
}

describe('parseSelection', () => {
  it('accepts a complete selection and rejects missing or mistyped fields', () => {
    expect(parseSelection(valid)).toEqual(valid)
    expect(parseSelection(null)).toBeUndefined()
    expect(parseSelection({ ...valid, planId: '' })).toBeUndefined()
    expect(parseSelection({ ...valid, mode: 'other' })).toBeUndefined()
    expect(parseSelection({ ...valid, executed: [1] })).toBeUndefined()
    expect(parseSelection({ ...valid, skipped: [{ reasonCode: 'x' }] })).toBeUndefined()
    expect(parseSelection({ ...valid, grounds: [{ disposition: 'bad' }] })).toBeUndefined()
    expect(parseSelection({ ...valid, fallback: 'bad' })).toBeUndefined()
    expect(parseSelection({ ...valid, signalSource: 'bad' })).toBeUndefined()
  })
})

describe('summarizeSelections', () => {
  it('aggregates fallbacks, modes, dispositions and skip reasons', () => {
    const selections: ShadowSelection[] = [
      valid,
      {
        ...valid,
        planId: 'plan-2',
        mode: 'shadow',
        executed: [],
        skipped: [],
        grounds: [{ disposition: 'not-analyzed' }, { disposition: 'handled-by-draft' }],
        fallback: 'all-unknown-ground',
        signalSource: 'input',
      },
      {
        ...valid,
        planId: 'plan-3',
        skipped: [],
        grounds: [],
        fallback: 'empty-signal',
      },
    ]
    const summary = summarizeSelections(selections)
    expect(summary).toMatchObject({
      plans: 3,
      wouldSkip: 1,
      skippedStages: 1,
      noAnalyzedGround: 2,
      unknownGrounds: 1,
      unknownCases: 1,
      fallbacks: { none: 1, 'all-unknown-ground': 1, 'empty-signal': 1 },
      modes: { enforce: 2, shadow: 1 },
      signalSources: { grounds_text: 2, input: 1 },
      skipReasons: { 'not-selected': 1 },
      dispositions: {
        analyzed: 1,
        'not-analyzed': 1,
        'handled-by-draft': 1,
        'handled-by-deterministic': 0,
        unknown: 1,
      },
    })
    const text = renderShadowReport(summary, '/tmp/cases')
    expect(text).toContain('patent-plan-shadow-report: 3 个计划记录')
    expect(text).toContain('回退: 2 (66.7%)')
    expect(text).toContain('跳过原因: not-selected=1')
    expect(text).toContain('模式: shadow=1, enforce=2')
  })
})

describe('shadow report CLI', () => {
  it('prints valid JSON for a non-empty case root and reports invalid files', () => {
    const root = scratch()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      writeSelection(root, 'case-a', valid)
      writeSelection(root, 'case-b', { ...valid, planId: 'plan-b' })
      expect(selectionFiles(root)).toHaveLength(2)
      expect(main([root, '--json'])).toBe(0)
      const parsed = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as { plans: number; invalid: number }
      expect(parsed).toMatchObject({ plans: 2, invalid: 0 })
      writeSelection(root, 'case-c', '{ truncated')
      expect(main([root, '--json'])).toBe(1)
      expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({ plans: 2, invalid: 1 })
      expect(collectShadowSummary(root).invalid).toBe(1)
      expect(error.mock.calls.flat().join('\n')).toBe('')
    } finally {
      log.mockRestore()
      error.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('exits non-zero on an empty or missing case root and keeps JSON stdout parseable', () => {
    const root = scratch()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(main([root, '--json'])).toBe(1)
      expect(() => {
        const parsed: unknown = JSON.parse(String(log.mock.calls.at(-1)?.[0]))
        expect(parsed).toBeDefined()
      }).not.toThrow()
      expect(error.mock.calls.flat().join('\n')).toContain('没有计划记录')
      const missing = join(root, 'absent')
      expect(main([missing])).toBe(1)
      expect(error.mock.calls.flat().join('\n')).toContain('case 根不存在')
      expect(main(['--unknown', root])).toBe(1)
      expect(main([root, root])).toBe(1)
    } finally {
      log.mockRestore()
      error.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  })
})
