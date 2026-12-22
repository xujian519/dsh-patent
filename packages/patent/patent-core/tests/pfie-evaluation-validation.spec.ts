import { describe, expect, it } from 'vitest'
import {
  evaluatePfeRelationPilot,
  parsePfePilotInput,
  parsePfePilotSheetInput,
  renderPfePilotReviewSheet,
  renderPfeRelationPilotEvaluation,
} from '@deepseek-ai/dsh-patent-core'
import { pfeDigests } from '../src/pfie/digest.ts'
import type { PfePilotCase, PfePilotThresholds } from '../src/pfie/evaluation.ts'

const TRIPLES = [{
  id: 'T1',
  problem: '现有方案难以在低温环境下保持稳定。',
  insight: '通过相变材料吸收温度波动。',
  features: ['相变材料层'],
  effects: ['低温下温度波动减小'],
}]

const SOURCE = '现有方案难以在低温环境下保持稳定。通过相变材料吸收温度波动。相变材料层使低温下温度波动减小。'

function finding(unitId: string, relation: string, verdict: string): Record<string, unknown> {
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

function label(unitId: string, relation: string, verdict: string): Record<string, unknown> {
  return { unitId, relation, verdict }
}

const DEFAULT_THRESHOLDS = {
  minimumCoverageRate: 1,
  minimumSupportedPrecision: 0.9,
  minimumGapRecall: 0.6,
  maximumInvalidSupportCount: 0,
  maximumDangerousFalseSupported: 0,
}

function defaultCoverage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    totalUnits: 1,
    requestedUnits: 1,
    reviewedUnits: 1,
    requestedUnitIds: ['T1'],
    reviewedUnitIds: ['T1'],
    invalidSupportCount: 0,
    ...overrides,
  }
}

function defaultReview(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const digests = pfeDigests(TRIPLES, SOURCE)
  return {
    schema_version: 1,
    pfe_digest: digests.pfeDigest,
    source_digest: digests.sourceDigest,
    findings: [
      finding('T1', 'insight-realizes-solution', 'supported'),
      finding('T1', 'solution-addresses-problem', 'gap'),
      finding('T1', 'solution-produces-effect', 'uncertain'),
    ],
    coverage: defaultCoverage(),
    ...overrides,
  }
}

function pilotInput(options: {
  cases?: unknown[]
  thresholds?: unknown
} = {}): Record<string, unknown> {
  const digests = pfeDigests(TRIPLES, SOURCE)
  return {
    thresholds: 'thresholds' in options ? options.thresholds : DEFAULT_THRESHOLDS,
    cases: options.cases ?? [casePayload({}, digests)],
  }
}

function casePayload(overrides: Record<string, unknown>, digests = pfeDigests(TRIPLES, SOURCE)): Record<string, unknown> {
  return {
    caseId: 'case-1',
    source_text: SOURCE,
    pfe_triples: TRIPLES,
    review: {
      schema_version: 1,
      pfe_digest: digests.pfeDigest,
      source_digest: digests.sourceDigest,
      findings: [
        finding('T1', 'insight-realizes-solution', 'supported'),
        finding('T1', 'solution-addresses-problem', 'gap'),
        finding('T1', 'solution-produces-effect', 'uncertain'),
      ],
      coverage: {
        totalUnits: 1,
        requestedUnits: 1,
        reviewedUnits: 1,
        requestedUnitIds: ['T1'],
        reviewedUnitIds: ['T1'],
        invalidSupportCount: 0,
      },
    },
    labels: [
      label('T1', 'insight-realizes-solution', 'supported'),
      label('T1', 'solution-addresses-problem', 'gap'),
      label('T1', 'solution-produces-effect', 'supported'),
    ],
    ...overrides,
  }
}

function parsedCase(): { caseItem: PfePilotCase; thresholds: PfePilotThresholds } {
  const parsed = parsePfePilotInput(pilotInput())
  expect(parsed.ok).toBe(true)
  if (!parsed.ok) throw new Error('fixture must parse')
  return { caseItem: parsed.value.cases[0]!, thresholds: parsed.value.thresholds }
}

function expectReject(input: unknown, fragment?: string): void {
  const result = parsePfePilotInput(input)
  expect(result.ok).toBe(false)
  if (result.ok || fragment === undefined) return
  expect(result.reason).toContain(fragment)
}

describe('PFIE 试点输入校验', () => {
  it('拒绝非法案件条目、编号与事实层', () => {
    expectReject(null, '试点输入不是对象')
    expectReject(pilotInput({ cases: [] }), 'cases 必须是非空数组')
    expectReject(pilotInput({ cases: [null] }), 'cases 第 1 项不是对象')
    expectReject(pilotInput({ cases: [{ pfe_triples: TRIPLES, source_text: SOURCE }] }), '缺少 caseId')
    expectReject(pilotInput({
      cases: [casePayload({}), casePayload({})],
    }), 'caseId 重复：case-1')
    expectReject(pilotInput({ cases: [casePayload({ pfe_triples: {} })] }), 'pfe_triples 不是数组')
    expectReject(pilotInput({ cases: [casePayload({ pfe_triples: [] })] }), 'pfe_triples 不能为空')
    expectReject(pilotInput({ cases: [casePayload({ source_text: '  ' })] }), 'source_text 必须是非空字符串')
    expectReject(pilotInput({ cases: [casePayload({ source_text: 42 })] }), 'source_text 必须是非空字符串')
  })

  it('校验显式阈值对象与各项取值范围', () => {
    expectReject(pilotInput({ thresholds: null }), 'thresholds 不是对象')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 'x',
        minimumSupportedPrecision: 0.9,
        minimumGapRecall: 0.6,
        maximumInvalidSupportCount: 0,
        maximumDangerousFalseSupported: 0,
      },
    }), 'minimumCoverageRate 必须是 0 到 1 之间的有限数字')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 1,
        minimumSupportedPrecision: Number.POSITIVE_INFINITY,
        minimumGapRecall: 0.6,
        maximumInvalidSupportCount: 0,
        maximumDangerousFalseSupported: 0,
      },
    }), 'minimumSupportedPrecision 必须是 0 到 1 之间的有限数字')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 1,
        minimumSupportedPrecision: 0.9,
        minimumGapRecall: -0.1,
        maximumInvalidSupportCount: 0,
        maximumDangerousFalseSupported: 0,
      },
    }), 'minimumGapRecall 必须是 0 到 1 之间的有限数字')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 1,
        minimumSupportedPrecision: 0.9,
        minimumGapRecall: 1.1,
        maximumInvalidSupportCount: 0,
        maximumDangerousFalseSupported: 0,
      },
    }), 'minimumGapRecall 必须是 0 到 1 之间的有限数字')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 1,
        minimumSupportedPrecision: 0.9,
        minimumGapRecall: 0.6,
        maximumInvalidSupportCount: 1.5,
        maximumDangerousFalseSupported: 0,
      },
    }), 'maximumInvalidSupportCount 必须是非负整数')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 1,
        minimumSupportedPrecision: 0.9,
        minimumGapRecall: 0.6,
        maximumInvalidSupportCount: 0,
        maximumDangerousFalseSupported: 'x',
      },
    }), 'maximumDangerousFalseSupported 必须是非负整数')
    expectReject(pilotInput({
      thresholds: {
        minimumCoverageRate: 1,
        minimumSupportedPrecision: 0.9,
        minimumGapRecall: 0.6,
        maximumInvalidSupportCount: 0,
        maximumDangerousFalseSupported: -1,
      },
    }), 'maximumDangerousFalseSupported 必须是非负整数')
  })

  it('拒绝非法人工标签', () => {
    expectReject(pilotInput({ cases: [casePayload({ labels: 'x' })] }), 'labels 不是数组')
    expectReject(pilotInput({ cases: [casePayload({ labels: [null] })] }), '标签第 1 项不是对象')
    expectReject(pilotInput({ cases: [casePayload({ labels: [{ unitId: 'T1' }] })] }), '缺少必填字段')
    expectReject(pilotInput({ cases: [casePayload({ labels: [label('T9', 'insight-realizes-solution', 'supported')] })] }), '引用了不存在的节点 T9')
    expectReject(pilotInput({ cases: [casePayload({ labels: [label('T1', 'made-up', 'supported')] })] }), '有未知关系 made-up')
    expectReject(pilotInput({ cases: [casePayload({ labels: [label('T1', 'insight-realizes-solution', 'guess')] })] }), '有未知标签状态 guess')
  })

  it('拒绝非法审查结构、引用与版本摘要', () => {
    expectReject(pilotInput({ cases: [casePayload({ review: null })] }), 'review 不是对象')
    expectReject(pilotInput({ cases: [casePayload({ review: { schema_version: 2 } })] }), 'review 版本不是 1')
    expectReject(pilotInput({
      cases: [casePayload({ review: { schema_version: 1, findings: [], coverage: {} } })],
    }), '缺少版本摘要')
    expectReject(pilotInput({ cases: [casePayload({ review: defaultReview({ findings: 'x' }) })] }), 'findings 不是数组')
    expectReject(pilotInput({ cases: [casePayload({ review: defaultReview({ findings: [null] }) })] }), '判断第 1 项不是对象')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ findings: [{ unitId: 'T1' }] }) })],
    }), '缺少必填字段')
    const badRelation = finding('T1', 'insight-realizes-solution', 'supported')
    badRelation['relation'] = 'made-up'
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ findings: [badRelation] }) })],
    }), '有未知关系 made-up')
    const badVerdict = finding('T1', 'insight-realizes-solution', 'supported')
    badVerdict['verdict'] = 'guess'
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ findings: [badVerdict] }) })],
    }), '有未知判断状态 guess')
    const badSupport = finding('T1', 'insight-realizes-solution', 'supported')
    badSupport['support'] = 'x'
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ findings: [badSupport] }) })],
    }), 'support 不是数组')
    const missingQuote = finding('T1', 'insight-realizes-solution', 'supported')
    missingQuote['support'] = [null]
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ findings: [missingQuote] }) })],
    }), '缺少 quote')
    const missingQuoteField = finding('T1', 'insight-realizes-solution', 'supported')
    missingQuoteField['support'] = [{}]
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ findings: [missingQuoteField] }) })],
    }), '缺少 quote')
    expectReject(pilotInput({
      cases: [casePayload({
        review: defaultReview({
          findings: [
            finding('T1', 'insight-realizes-solution', 'supported'),
            finding('T1', 'insight-realizes-solution', 'supported'),
          ],
        }),
      })],
    }), '存在重复判断')
  })

  it('校验审查覆盖范围与摘要一致性', () => {
    expectReject(pilotInput({ cases: [casePayload({ review: defaultReview({ coverage: null }) })] }), 'coverage 不是对象')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ coverage: defaultCoverage({ totalUnits: 'x' }) }) })],
    }), 'totalUnits 必须是非负整数')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ coverage: defaultCoverage({ requestedUnits: 'x' }) }) })],
    }), 'requestedUnits 必须是非负整数')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ coverage: defaultCoverage({ reviewedUnits: 'x' }) }) })],
    }), 'reviewedUnits 必须是非负整数')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ coverage: defaultCoverage({ invalidSupportCount: 'x' }) }) })],
    }), 'invalidSupportCount 必须是非负整数')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ coverage: defaultCoverage({ requestedUnitIds: 'x' }) }) })],
    }), 'requestedUnitIds 不是数组')
    expectReject(pilotInput({
      cases: [casePayload({ review: defaultReview({ coverage: defaultCoverage({ reviewedUnitIds: 'x' }) }) })],
    }), 'reviewedUnitIds 不是数组')
    expectReject(pilotInput({
      cases: [casePayload({
        review: defaultReview({
          coverage: defaultCoverage({ requestedUnits: 2, requestedUnitIds: ['T1', 'T1'] }),
        }),
      })],
    }), 'requestedUnitIds 含有重复项')
    expectReject(pilotInput({
      cases: [casePayload({
        review: defaultReview({
          coverage: defaultCoverage({ reviewedUnits: 2, reviewedUnitIds: ['T1', 'T1'] }),
        }),
      })],
    }), 'reviewedUnitIds 含有重复项')
    expectReject(pilotInput({
      cases: [casePayload({
        review: defaultReview({
          coverage: defaultCoverage({ requestedUnitIds: ['T9'], reviewedUnits: 0, reviewedUnitIds: [] }),
        }),
      })],
    }), '引用了不存在的节点 T9')
    expectReject(pilotInput({
      cases: [casePayload({
        review: defaultReview({
          findings: [finding('T2', 'insight-realizes-solution', 'supported')],
        }),
      })],
    }), 'findings 超出了请求范围：T2')
    expectReject(pilotInput({
      cases: [{ ...casePayload({}), pfe_triples: [TRIPLES[0], { ...TRIPLES[0], id: 'T2' }] }],
    }), '审查结果已过期')
    const twoTriples = [TRIPLES[0]!, { ...TRIPLES[0]!, id: 'T2' }]
    const twoDigests = pfeDigests(twoTriples, SOURCE)
    expectReject(pilotInput({
      cases: [casePayload({
        pfe_triples: twoTriples,
        review: {
          schema_version: 1,
          pfe_digest: twoDigests.pfeDigest,
          source_digest: twoDigests.sourceDigest,
          findings: [
            finding('T1', 'insight-realizes-solution', 'supported'),
            finding('T1', 'solution-addresses-problem', 'gap'),
            finding('T1', 'solution-produces-effect', 'uncertain'),
          ],
          coverage: {
            totalUnits: 2,
            requestedUnits: 2,
            reviewedUnits: 1,
            requestedUnitIds: ['T1', 'T2'],
            reviewedUnitIds: ['T1'],
            invalidSupportCount: 0,
          },
        },
      })],
    }), '缺少 T2 / insight-realizes-solution 的审查结果')
  })

  it('拒绝非法盲评表输入并转义原文与表格字符', () => {
    expect(parsePfePilotSheetInput(null)).toMatchObject({ ok: false, reason: '盲评表输入不是对象' })
    expect(parsePfePilotSheetInput({ cases: [] })).toMatchObject({ ok: false, reason: 'cases 必须是非空数组' })
    expect(parsePfePilotSheetInput({ cases: [casePayload({ pfe_triples: [] })] })).toMatchObject({ ok: false })
    expect(parsePfePilotSheetInput({ cases: [null] })).toMatchObject({ ok: false, reason: 'cases 第 1 项不是对象' })
    const sheet = renderPfePilotReviewSheet([{
      caseId: 'case-2',
      sourceText: '```a|b\nc```',
      pfeTriples: [{ id: 'T1', problem: '', features: [], effects: [] }],
    }])
    expect(sheet).toContain('````')
    expect(sheet).toContain('- 问题：（未提供）')
    expect(sheet).toContain('- 发明认知：（未提供）')
    expect(sheet).toContain('  - （未提供）')
  })
})

describe('PFIE 试点评测边界', () => {
  it('拒绝空案件集与重复标签或判断', () => {
    const { caseItem, thresholds } = parsedCase()
    expect(evaluatePfeRelationPilot([], thresholds)).toEqual({ ok: false, reason: '至少需要一个评测案件' })
    const duplicateLabels: PfePilotCase = {
      ...caseItem,
      labels: [...caseItem.labels, caseItem.labels[0]!],
    }
    expect(evaluatePfeRelationPilot([duplicateLabels], thresholds))
      .toEqual({ ok: false, reason: '案件 case-1 存在重复标签' })
    const duplicateFindings: PfePilotCase = {
      ...caseItem,
      review: {
        ...caseItem.review,
        findings: [...caseItem.review.findings, caseItem.review.findings[0]!],
      },
    }
    expect(evaluatePfeRelationPilot([duplicateFindings], thresholds))
      .toEqual({ ok: false, reason: '案件 case-1 存在重复判断' })
  })

  it('统计缺失预测并渲染未通过报告', () => {
    const { caseItem, thresholds } = parsedCase()
    const missingFinding: PfePilotCase = {
      ...caseItem,
      review: { ...caseItem.review, findings: caseItem.review.findings.slice(0, 2) },
    }
    const missing = evaluatePfeRelationPilot([missingFinding], thresholds)
    expect(missing.ok).toBe(true)
    if (!missing.ok) return
    expect(missing.report.metrics.missingPredictions).toBe(1)
    expect(missing.report.passed).toBe(false)
    const reportText = renderPfeRelationPilotEvaluation(missing.report)
    expect(reportText).toContain('放量判定：不通过')
    expect(reportText).toContain('未通过项')
    expect(reportText).toContain('missing-predictions：实际 1，门槛 0')
  })

  it('覆盖率与召回率无样本时报告未评估，并渲染空指标', () => {
    const { caseItem, thresholds } = parsedCase()
    const emptyCoverage: PfePilotCase = {
      ...caseItem,
      labels: [],
      review: {
        ...caseItem.review,
        findings: [],
        coverage: {
          ...caseItem.review.coverage,
          requestedUnits: 0,
          requestedUnitIds: [],
          reviewedUnits: 0,
          reviewedUnitIds: [],
        },
      },
    }
    const result = evaluatePfeRelationPilot([emptyCoverage], thresholds)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.report.metrics.coverageRate).toBeNull()
    expect(result.report.metrics.supportedPrecision).toBeNull()
    expect(result.report.metrics.gapRecall).toBeNull()
    expect(result.report.passed).toBe(false)
    const rendered = renderPfeRelationPilotEvaluation(result.report)
    expect(rendered).toContain('覆盖 未评估')
    expect(rendered).toContain('coverage：实际 未评估，门槛 1')

    const zeroCoverage: PfePilotCase = {
      ...caseItem,
      labels: [],
      review: {
        ...caseItem.review,
        findings: [],
        coverage: { ...caseItem.review.coverage, reviewedUnits: 0, reviewedUnitIds: [] },
      },
    }
    const zero = evaluatePfeRelationPilot([zeroCoverage], thresholds)
    expect(zero.ok).toBe(true)
    if (!zero.ok) return
    expect(zero.report.metrics.coverageRate).toBe(0)
    const zeroText = renderPfeRelationPilotEvaluation(zero.report)
    expect(zeroText).toContain('coverage：实际 0，门槛 1')
  })
})
