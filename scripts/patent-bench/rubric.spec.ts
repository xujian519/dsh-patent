import { describe, expect, it } from 'vitest'

import { scoreDraftingCase, scoreOarCase, summarize } from './rubric.ts'
import type { CaseScores, DraftCriterion, OarCriterion } from './rubric.ts'

const drafting: DraftCriterion[] = [
  { name: '客体', weight: 1 },
  { name: '清楚', weight: 3 },
]

const foundation = ['G1', 'G2', 'G7', 'G8', 'G9', 'G10', 'G11']
const amendment = ['G3', 'G4', 'G5']
const argument = ['G6.1.1', 'G6.1.2', 'G6.1.3', 'G6.1.4', 'G6.2', 'G6.3', 'G6.4', 'G6.5', 'G6.6']

const oar: OarCriterion[] = [
  ...foundation.map(metricId => ({ metricId, group: 'foundation' as const })),
  ...amendment.map(metricId => ({ metricId, group: 'amendment' as const })),
  ...argument.map(metricId => ({ metricId, group: 'argument' as const })),
]

function uniform(value: 0 | 0.5 | 1 | null, criteria: readonly { metricId?: string; name?: string }[]): CaseScores {
  const out: Record<string, 0 | 0.5 | 1 | null> = {}
  for (const criterion of criteria) out[(criterion.metricId ?? criterion.name) ?? ''] = value
  return out
}

describe('drafting aggregation', () => {
  it('weights criteria by their published weight', () => {
    const result = scoreDraftingCase(drafting, { 客体: 1, 清楚: 0 })
    expect(result.quality).toBe(25)
  })

  it('drops a not-applicable criterion from the denominator', () => {
    const result = scoreDraftingCase(drafting, { 客体: 1, 清楚: null })
    expect(result.quality).toBe(100)
  })

  it('refuses to score a case with a missing criterion', () => {
    const result = scoreDraftingCase(drafting, { 客体: 1 })
    expect(result.quality).toBeNull()
    expect(result.reason).toContain('清楚')
  })

  it('reports no score when every criterion is not applicable', () => {
    expect(scoreDraftingCase(drafting, { 客体: null, 清楚: null }).reason).toBe('no applicable criteria')
  })
})

describe('OAR aggregation', () => {
  it('weights the three pools 25/20/55', () => {
    const scores: CaseScores = {
      ...uniform(0.5, foundation.map(metricId => ({ metricId }))),
      ...uniform(1, amendment.map(metricId => ({ metricId }))),
      ...uniform(1, argument.map(metricId => ({ metricId }))),
    }
    expect(scoreOarCase(oar, scores).quality).toBe(87.5)
  })

  it('scores a fully satisfied case at 100', () => {
    expect(scoreOarCase(oar, uniform(1, oar)).quality).toBe(100)
  })

  it('redistributes an inapplicable pool across the remaining pools', () => {
    const scores: CaseScores = {
      ...uniform(0.5, foundation.map(metricId => ({ metricId }))),
      ...uniform(null, amendment.map(metricId => ({ metricId }))),
      ...uniform(1, argument.map(metricId => ({ metricId }))),
    }
    expect(scoreOarCase(oar, scores).quality).toBe(84.4)
  })

  it('redistributes an inapplicable objection type across the remaining types', () => {
    const scores: CaseScores = {
      ...uniform(1, foundation.map(metricId => ({ metricId }))),
      ...uniform(1, amendment.map(metricId => ({ metricId }))),
      ...uniform(1, argument.filter(id => !id.startsWith('G6.1.')).map(metricId => ({ metricId }))),
      ...uniform(null, argument.filter(id => id.startsWith('G6.1.')).map(metricId => ({ metricId }))),
    }
    expect(scoreOarCase(oar, scores).quality).toBe(100)
  })

  it('refuses to score a case with a missing criterion', () => {
    const scores = uniform(1, oar)
    const { G1: _dropped, ...rest } = scores
    expect(scoreOarCase(oar, rest).reason).toContain('G1')
  })
})

describe('aggregation summary', () => {
  it('counts an unscored case as not passing', () => {
    const { metrics } = summarize([
      { caseId: 'a', quality: 90 },
      { caseId: 'b', quality: null },
    ], 80)
    expect(metrics).toContainEqual({ name: 'pass rate', value: 50 })
    expect(metrics).toContainEqual({ name: 'mean quality', value: 90 })
  })

  it('omits pass rate when no threshold is supplied', () => {
    const { metrics } = summarize([{ caseId: 'a', quality: 90 }], undefined)
    expect(metrics.map(metric => metric.name)).toEqual(['mean quality'])
  })
})
