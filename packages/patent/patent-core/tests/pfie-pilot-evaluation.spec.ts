import { describe, expect, it } from 'vitest'
import {
  evaluatePfeRelationPilot,
  parsePfePilotInput,
  renderPfeRelationPilotEvaluation,
} from '@deepseek-ai/dsh-patent-core'

function finding(unitId: string, relation: string, verdict: string) {
  return { unitId, relation, verdict, reason: '判断理由', support: [] }
}

function label(unitId: string, relation: string, verdict: string) {
  return { unitId, relation, verdict }
}

function pilotInput(overrides: {
  findings?: unknown[]
  labels?: unknown[]
  reviewedUnits?: number
  requestedUnits?: number
  invalidSupportCount?: number
} = {}) {
  return {
    thresholds: {
      minimumCoverageRate: 1,
      minimumSupportedPrecision: 0.9,
      minimumGapRecall: 0.6,
      maximumInvalidSupportCount: 0,
      maximumDangerousFalseSupported: 0,
    },
    cases: [{
      caseId: 'case-1',
      review: {
        schema_version: 1,
        pfe_digest: 'a'.repeat(64),
        source_digest: 'b'.repeat(64),
        findings: overrides.findings ?? [
          finding('T1', 'insight-realizes-solution', 'supported'),
          finding('T1', 'solution-addresses-problem', 'gap'),
          finding('T1', 'solution-produces-effect', 'uncertain'),
        ],
        coverage: {
          totalUnits: 1,
          requestedUnits: overrides.requestedUnits ?? 1,
          reviewedUnits: overrides.reviewedUnits ?? 1,
          requestedUnitIds: ['T1'],
          reviewedUnitIds: ['T1'],
          invalidSupportCount: overrides.invalidSupportCount ?? 0,
        },
      },
      labels: overrides.labels ?? [
        label('T1', 'insight-realizes-solution', 'supported'),
        label('T1', 'solution-addresses-problem', 'gap'),
        label('T1', 'solution-produces-effect', 'supported'),
      ],
    }],
  }
}

describe('PFIE 试点评测', () => {
  it('汇总三态判断、覆盖与危险误判，达到显式门槛才通过', () => {
    const parsed = parsePfePilotInput(pilotInput())
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const result = evaluatePfeRelationPilot(parsed.value.cases, parsed.value.thresholds)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report).toMatchObject({
      passed: true,
      metrics: {
        labeledPairs: 3,
        coverageRate: 1,
        supportedPrecision: 1,
        gapRecall: 1,
        dangerousFalseSupported: 0,
      },
    })
    expect(renderPfeRelationPilotEvaluation(result.report)).toContain('放量判定：通过')
  })

  it('把人工缺口判成 supported 计为危险误判并拒绝放量', () => {
    const parsed = parsePfePilotInput(pilotInput({
      labels: [
        label('T1', 'insight-realizes-solution', 'gap'),
        label('T1', 'solution-addresses-problem', 'gap'),
        label('T1', 'solution-produces-effect', 'supported'),
      ],
    }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const result = evaluatePfeRelationPilot(parsed.value.cases, parsed.value.thresholds)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.metrics.dangerousFalseSupported).toBe(1)
    expect(result.report.passed).toBe(false)
    expect(result.report.checks.find(check => check.id === 'dangerous-false-supported')?.passed).toBe(false)
  })

  it('部分覆盖或无效引用存在时，即使判断准确也不能通过', () => {
    const partial = parsePfePilotInput(pilotInput({ reviewedUnits: 0, invalidSupportCount: 1 }))
    expect(partial.ok).toBe(true)
    if (!partial.ok) return
    const result = evaluatePfeRelationPilot(partial.value.cases, partial.value.thresholds)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.metrics.coverageRate).toBe(0)
    expect(result.report.passed).toBe(false)
    expect(result.report.checks.find(check => check.id === 'coverage')?.passed).toBe(false)
    expect(result.report.checks.find(check => check.id === 'invalid-support')?.passed).toBe(false)
  })

  it('拒绝重复标签和未标注的模型判断，避免以不完整人工集计算高通过率', () => {
    expect(parsePfePilotInput(pilotInput({
      labels: [
        label('T1', 'insight-realizes-solution', 'supported'),
        label('T1', 'insight-realizes-solution', 'gap'),
      ],
    })).ok).toBe(false)

    const parsed = parsePfePilotInput(pilotInput({ labels: [] }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const result = evaluatePfeRelationPilot(parsed.value.cases, parsed.value.thresholds)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.metrics.unlabeledPredictions).toBe(3)
    expect(result.report.passed).toBe(false)
  })
})
