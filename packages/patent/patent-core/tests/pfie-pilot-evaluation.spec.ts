import { describe, expect, it } from 'vitest'
import {
  evaluatePfeRelationPilot,
  parsePfePilotSheetInput,
  parsePfePilotInput,
  renderPfePilotReviewSheet,
  renderPfeRelationPilotEvaluation,
} from '@deepseek-ai/dsh-patent-core'
import { pfeDigests } from '../src/pfie/digest.ts'

const TRIPLES = [{
  id: 'T1',
  problem: '现有方案难以在低温环境下保持稳定。',
  insight: '通过相变材料吸收温度波动。',
  features: ['相变材料层'],
  effects: ['低温下温度波动减小'],
}]

const SOURCE = '现有方案难以在低温环境下保持稳定。通过相变材料吸收温度波动。相变材料层使低温下温度波动减小。'

function finding(unitId: string, relation: string, verdict: string) {
  return {
    unitId,
    relation,
    verdict,
    reason: '判断理由',
    support: verdict === 'uncertain'
      ? []
      : [{ quote: SOURCE, start: 0, end: SOURCE.length, match: 'exact' }],
  }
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
  pfeDigest?: string
  sourceDigest?: string
  totalUnits?: number
  requestedUnitIds?: string[]
  reviewedUnitIds?: string[]
} = {}) {
  const digests = pfeDigests(TRIPLES, SOURCE)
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
      source_text: SOURCE,
      pfe_triples: TRIPLES,
      review: {
        schema_version: 1,
        pfe_digest: overrides.pfeDigest ?? digests.pfeDigest,
        source_digest: overrides.sourceDigest ?? digests.sourceDigest,
        findings: overrides.findings ?? [
          finding('T1', 'insight-realizes-solution', 'supported'),
          finding('T1', 'solution-addresses-problem', 'gap'),
          finding('T1', 'solution-produces-effect', 'uncertain'),
        ],
        coverage: {
          totalUnits: overrides.totalUnits ?? 1,
          requestedUnits: overrides.requestedUnits ?? 1,
          reviewedUnits: overrides.reviewedUnits ?? 1,
          requestedUnitIds: overrides.requestedUnitIds ?? ['T1'],
          reviewedUnitIds: overrides.reviewedUnitIds ?? ['T1'],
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
    const partial = parsePfePilotInput(pilotInput({
      reviewedUnits: 0,
      reviewedUnitIds: [],
      invalidSupportCount: 1,
    }))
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

  it('拒绝与当前 PFIE 或原文不匹配的旧审查', () => {
    const stalePfe = parsePfePilotInput(pilotInput({ pfeDigest: 'a'.repeat(64) }))
    expect(stalePfe).toMatchObject({ ok: false })
    const staleSource = parsePfePilotInput(pilotInput({ sourceDigest: 'b'.repeat(64) }))
    expect(staleSource).toMatchObject({ ok: false })
  })

  it('拒绝自报覆盖范围与节点列表不一致的审查', () => {
    expect(parsePfePilotInput(pilotInput({ totalUnits: 2 }))).toMatchObject({ ok: false })
    expect(parsePfePilotInput(pilotInput({ requestedUnits: 2 }))).toMatchObject({ ok: false })
    expect(parsePfePilotInput(pilotInput({ reviewedUnitIds: ['T9'] }))).toMatchObject({ ok: false })
  })

  it('拒绝针对当前 PFIE 之外节点的人工标签', () => {
    expect(parsePfePilotInput(pilotInput({
      labels: [label('T9', 'insight-realizes-solution', 'supported')],
    }))).toMatchObject({ ok: false })
  })

  it('拒绝缺少有效原文支持或伪造原文引用的 supported 与 gap 判断', () => {
    expect(parsePfePilotInput(pilotInput({
      findings: [
        { unitId: 'T1', relation: 'insight-realizes-solution', verdict: 'supported', reason: '判断理由', support: [] },
        finding('T1', 'solution-addresses-problem', 'gap'),
        finding('T1', 'solution-produces-effect', 'uncertain'),
      ],
    }))).toMatchObject({ ok: false })
    expect(parsePfePilotInput(pilotInput({
      findings: [
        finding('T1', 'insight-realizes-solution', 'supported'),
        {
          ...finding('T1', 'solution-addresses-problem', 'gap'),
          support: [{ quote: '原文中不存在的引用', start: 0, end: 9, match: 'exact' }],
        },
        finding('T1', 'solution-produces-effect', 'uncertain'),
      ],
    }))).toMatchObject({ ok: false })
  })

  it('生成不泄露模型判断的盲评表', () => {
    const parsed = parsePfePilotSheetInput({
      cases: [{
        caseId: 'case-1',
        source_text: SOURCE,
        pfe_triples: TRIPLES,
        review: { findings: [{ reason: 'MODEL_ONLY_REASON' }] },
      }],
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const sheet = renderPfePilotReviewSheet(parsed.value)
    expect(sheet).toContain('case-1')
    expect(sheet).toContain('现有方案难以在低温环境下保持稳定。')
    expect(sheet).toContain('相变材料层')
    expect(sheet).toContain('| T1 | insight-realizes-solution |')
    expect(sheet).toContain('| T1 | solution-addresses-problem |')
    expect(sheet).toContain('| T1 | solution-produces-effect |')
    expect(sheet).not.toContain('MODEL_ONLY_REASON')
  })
})
