import { describe, expect, it } from 'vitest'

import { evaluateClaimCharting, scoreCase } from './claim-charting.ts'
import type { ClaimChartingRecord, PredictedFeature } from './claim-charting.ts'

const exact = { mode: 'exact', threshold: 1 } as const

const record: ClaimChartingRecord = {
  data_id: 'case-1',
  claim: '一种表带，包括表扣。',
  target_paragraph: '',
  compare_paragraph: '',
  feature_res: [
    { claim_num: 'claim_1', target_feature: '一种表带', compare_feature: '本实用新型表带10', is_public: 1 },
    { claim_num: 'claim_1', target_feature: '一种表扣', compare_feature: '表扣20', is_public: 0 },
  ],
}

const featureA: PredictedFeature = { claim_num: '1', target_feature: '一种表带', compare_feature: '本实用新型表带10', is_public: 1 }
const featureB: PredictedFeature = { claim_num: '1', target_feature: '一种表扣', compare_feature: '表扣20', is_public: 0 }
const perfect: PredictedFeature[] = [featureA, featureB]

describe('claim charting scoring', () => {
  it('scores a perfect prediction at 1 for all three metrics', () => {
    const scores = scoreCase(record, perfect, exact)
    expect(scores.spF1).toBe(1)
    expect(scores.cpF1).toBe(1)
    expect(scores.pbAccuracy).toBe(1)
  })

  it('halves recall and precision when one of two features is predicted', () => {
    const scores = scoreCase(record, [featureA], exact)
    expect(scores.spF1).toBeCloseTo(2 / 3, 5)
    expect(scores.cpF1).toBeCloseTo(2 / 3, 5)
    expect(scores.pbAccuracy).toBe(0.5)
  })

  it('treats a wrong disclosure judgment as incorrect', () => {
    const wrong = [{ ...featureA, is_public: 0 }, featureB]
    expect(scoreCase(record, wrong, exact).pbAccuracy).toBe(0.5)
  })

  it('excludes non-binary disclosure labels from PB-AC', () => {
    const withUndefined: ClaimChartingRecord = {
      ...record,
      feature_res: [
        ...record.feature_res,
        { claim_num: 'claim_1', target_feature: '一种卡扣', compare_feature: '卡扣30', is_public: -1 },
      ],
    }
    const scores = scoreCase(withUndefined, record.feature_res.map(item => ({
      claim_num: '1',
      target_feature: item.target_feature,
      compare_feature: item.compare_feature,
      is_public: item.is_public,
    })), exact)
    expect(scores.pbAccuracy).toBe(1)
  })

  it('matches claim numbers by their digit run', () => {
    const scores = scoreCase(record, perfect, exact)
    expect(scores.spF1).toBe(1)
    const otherClaim = perfect.map(item => ({ ...item, claim_num: '2' }))
    expect(scoreCase(record, otherClaim, exact).spF1).toBe(0)
  })

  it('counts a prediction without evidence as a CP false positive', () => {
    const noEvidence = [{ claim_num: '1', target_feature: '一种表带', is_public: 1 }]
    const scores = scoreCase(record, noEvidence, exact)
    expect(scores.spF1).toBeCloseTo(2 / 3, 5)
    expect(scores.cpF1).toBe(0)
  })

  it('matches paraphrases only above the token threshold', () => {
    const paraphrase = [{ claim_num: '1', target_feature: '表带结构', compare_feature: '本实用新型表带10', is_public: 1 }]
    const loose = scoreCase(record, paraphrase, { mode: 'token', threshold: 0.3 })
    const strict = scoreCase(record, paraphrase, { mode: 'token', threshold: 0.5 })
    expect(loose.spF1).toBeGreaterThan(0)
    expect(strict.spF1).toBe(0)
  })
})

describe('claim charting aggregation', () => {
  it('scores a missing case as 0 in strict mode', () => {
    const result = evaluateClaimCharting([record], {}, exact, true)
    expect(result.samplesMissing).toBe(1)
    expect(result.samplesScored).toBe(1)
    expect(result.metrics.find(metric => metric.name === 'CP-F1')?.value).toBe(0)
  })

  it('skips a missing case in partial mode', () => {
    const result = evaluateClaimCharting([record], {}, exact, false)
    expect(result.samplesMissing).toBe(1)
    expect(result.samplesScored).toBe(0)
  })

  it('reports macro averages on the 0-100 scale', () => {
    const result = evaluateClaimCharting([record], { 'case-1': perfect }, exact, true)
    expect(result.metrics).toEqual([
      { name: 'SP-F1', value: 100 },
      { name: 'CP-F1', value: 100 },
      { name: 'PB-AC', value: 100 },
    ])
  })
})
