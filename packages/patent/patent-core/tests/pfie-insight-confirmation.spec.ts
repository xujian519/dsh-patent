import { describe, expect, it } from 'vitest'
import {
  approvalArtifactName,
  approvalCaseId,
  ApprovalReceiptError,
  assertApprovalReceipt,
  parseApprovalReceiptEnvelopeJson,
} from '../src/figure/approval.ts'
import type { ApprovalReceipt, ApprovalScope } from '../src/figure/approval.ts'
import { receiptRef } from '../src/figure/digest.ts'
import { pfeDigests } from '../src/pfie/digest.ts'
import {
  applyConfirmedCandidates,
  buildInsightConfirmationPayload,
  insightCandidateDigest,
  resolveConfirmedInsights,
} from '../src/pfie/insight-confirmation.ts'
import type {
  InsightCandidateAcceptance,
  InsightCandidateInput,
  InsightConfirmationPayload,
  PFETriple,
} from '../src/pfie/types.ts'

const SOURCE = '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动，从而增加有效换热行程。'
const TRIPLES: PFETriple[] = [
  { id: 'T1', problem: '有限空间内换热效率不足', features: ['夹套内设置螺旋形通道'], effects: ['提高有限空间内的换热效率'] },
  { id: 'T2', problem: '清洗不便', insight: '可拆内芯便于清洗', parentId: 'T1', features: ['可拆内芯'], effects: ['便于清洗'] },
]

type InsightReceipt = Extract<ApprovalReceipt, { scope: 'insight-confirmation' }>

function receiptOf(
  payload: InsightConfirmationPayload,
  overrides: { readonly sourceDigest?: string; readonly decision?: 'approved' | 'rejected' } = {},
): InsightReceipt {
  return {
    version: 1,
    caseId: approvalCaseId('case-1'),
    scope: 'insight-confirmation',
    decision: overrides.decision ?? 'approved',
    reviewer: 'user',
    reviewedAt: '2027-01-02T00:00:00.000Z',
    issuer: 'dsh-host',
    pfeDigest: payload.pfeDigest,
    sourceDigest: overrides.sourceDigest ?? payload.sourceDigest,
    confirmedUnits: payload.confirmedUnits,
    acceptedCandidates: payload.acceptedCandidates,
  }
}

const FILL_CANDIDATE: InsightCandidateInput = {
  candidateId: 'C1',
  sourceUnitId: 'T1',
  target: { kind: 'fill-insight', unitId: 'T1' },
  insight: '以螺旋流道组织换热介质',
  problem: '有限空间内换热效率不足',
}

const NEW_UNIT_CANDIDATE: InsightCandidateInput = {
  candidateId: 'C2',
  sourceUnitId: 'T1',
  target: { kind: 'new-unit', parentId: 'T1' },
  insight: '以可拆连接实现清洗',
  problem: '内芯难以清洗',
  features: ['螺纹可拆连接'],
  effects: ['便于拆洗'],
}

describe('buildInsightConfirmationPayload', () => {
  it('绑定 PFIE 与交底书摘要并计算候选摘要与 resultUnitId', () => {
    const result = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: ['T2'],
      candidates: [FILL_CANDIDATE, NEW_UNIT_CANDIDATE],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.scope).toBe('insight-confirmation')
    expect(result.value.pfeDigest).toBe(pfeDigests(TRIPLES, SOURCE).pfeDigest)
    expect(result.value.sourceDigest).toBe(pfeDigests(TRIPLES, SOURCE).sourceDigest)
    expect(result.value.confirmedUnits).toEqual([{ unitId: 'T2', insight: '可拆内芯便于清洗' }])
    expect(result.value.acceptedCandidates.map(candidate => candidate.target)).toEqual([
      { kind: 'fill-insight', unitId: 'T1' },
      { kind: 'new-unit', parentId: 'T1', resultUnitId: 'T3' },
    ])
    const [fill, added] = result.value.acceptedCandidates as [
      InsightCandidateAcceptance,
      InsightCandidateAcceptance,
    ]
    const { candidateDigest, ...fillBase } = fill
    expect(candidateDigest).toBe(insightCandidateDigest(fillBase))
    expect(added.candidateDigest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('没有 T 后缀 id 时从 T1 开始分配', () => {
    const triples: PFETriple[] = [{ id: 'P1', problem: '问题', features: ['f'], effects: ['e'] }]
    const result = buildInsightConfirmationPayload({
      triples,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [{ ...NEW_UNIT_CANDIDATE, sourceUnitId: 'P1', target: { kind: 'new-unit' } }],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.acceptedCandidates[0]?.target).toEqual({ kind: 'new-unit', resultUnitId: 'T1' })
    }
  })

  it('拒绝空清单、重复 id、无效目标与不存在的节点', () => {
    expect(buildInsightConfirmationPayload({ triples: TRIPLES, sourceText: SOURCE, unitIds: [] }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({ triples: TRIPLES, sourceText: SOURCE, unitIds: ['T2', 'T2'] }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({ triples: TRIPLES, sourceText: SOURCE, unitIds: ['T9'] }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: ['T1'],
    }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [{ ...FILL_CANDIDATE, target: { kind: 'fill-insight', unitId: 'T2' } }],
    }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [{ ...NEW_UNIT_CANDIDATE, target: { kind: 'new-unit', parentId: 'T9' } }],
    }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [FILL_CANDIDATE, FILL_CANDIDATE],
    }).ok).toBe(false)
    expect(buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [
        { ...FILL_CANDIDATE, candidateId: 'C1' },
        { ...FILL_CANDIDATE, candidateId: 'C2', insight: '另一种说法' },
      ],
    }).ok).toBe(false)
    const missingProblem: InsightCandidateInput = {
      candidateId: 'C3',
      sourceUnitId: 'T1',
      target: { kind: 'new-unit' },
      insight: '新节点认知',
    }
    expect(buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [missingProblem],
    }).ok).toBe(false)
  })

  it('仅采纳候选、无需确认节点也可构造凭证内容', () => {
    const result = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [FILL_CANDIDATE],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.value.confirmedUnits).toEqual([])
    expect(result.value.acceptedCandidates).toHaveLength(1)
  })
})

describe('applyConfirmedCandidates', () => {
  it('补既有节点认知、追加新节点，且不修改输入', () => {
    const built = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: ['T2'],
      candidates: [FILL_CANDIDATE, NEW_UNIT_CANDIDATE],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const applied = applyConfirmedCandidates(TRIPLES, built.value.acceptedCandidates)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    expect(applied.value[0]?.insight).toBe('以螺旋流道组织换热介质')
    expect(applied.value).toHaveLength(3)
    expect(applied.value[2]).toEqual({
      id: 'T3',
      problem: '内芯难以清洗',
      insight: '以可拆连接实现清洗',
      parentId: 'T1',
      features: ['螺纹可拆连接'],
      effects: ['便于拆洗'],
    })
    expect(TRIPLES[0]?.insight).toBeUndefined()
    expect(TRIPLES).toHaveLength(2)
  })

  it('重复应用同一候选是幂等的，不同内容则失败', () => {
    const built = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [FILL_CANDIDATE, NEW_UNIT_CANDIDATE],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const first = applyConfirmedCandidates(TRIPLES, built.value.acceptedCandidates)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const replay = applyConfirmedCandidates(first.value, built.value.acceptedCandidates)
    expect(replay.ok).toBe(true)
    if (!replay.ok) return
    expect(replay.value).toEqual(first.value)
    const [fill] = built.value.acceptedCandidates as [InsightCandidateAcceptance, InsightCandidateAcceptance]
    const tamperedBase = { ...fill, insight: '另一个不同的认知' }
    const tampered = { ...tamperedBase, candidateDigest: insightCandidateDigest(tamperedBase) }
    expect(applyConfirmedCandidates(first.value, [tampered]).ok).toBe(false)
  })

  it('拒绝缺失目标、摘要不符与未知 parentId', () => {
    const built = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [FILL_CANDIDATE, NEW_UNIT_CANDIDATE],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const [fill, added] = built.value.acceptedCandidates as [
      InsightCandidateAcceptance,
      InsightCandidateAcceptance,
    ]
    expect(applyConfirmedCandidates(TRIPLES, [{ ...fill, candidateDigest: '0'.repeat(64) }]).ok).toBe(false)
    const missingFill = { ...fill, target: { kind: 'fill-insight' as const, unitId: 'T9' } }
    const missingFillContent = {
      candidateId: missingFill.candidateId,
      sourceUnitId: missingFill.sourceUnitId,
      target: missingFill.target,
      insight: missingFill.insight,
      ...(missingFill.problem === undefined ? {} : { problem: missingFill.problem }),
      ...(missingFill.features === undefined ? {} : { features: missingFill.features }),
      ...(missingFill.effects === undefined ? {} : { effects: missingFill.effects }),
    }
    expect(applyConfirmedCandidates(TRIPLES, [{
      ...missingFill,
      candidateDigest: insightCandidateDigest(missingFillContent),
    }]).ok).toBe(false)
    const orphanTarget = { ...added, target: { kind: 'new-unit' as const, parentId: 'T9', resultUnitId: 'T3' } }
    expect(applyConfirmedCandidates(TRIPLES, [{
      ...orphanTarget,
      candidateDigest: insightCandidateDigest({
        candidateId: orphanTarget.candidateId,
        sourceUnitId: orphanTarget.sourceUnitId,
        target: orphanTarget.target,
        insight: orphanTarget.insight,
        ...(orphanTarget.problem === undefined ? {} : { problem: orphanTarget.problem }),
        ...(orphanTarget.features === undefined ? {} : { features: orphanTarget.features }),
        ...(orphanTarget.effects === undefined ? {} : { effects: orphanTarget.effects }),
      }),
    }]).ok).toBe(false)
    const noProblemBase = {
      candidateId: added.candidateId,
      sourceUnitId: added.sourceUnitId,
      target: added.target,
      insight: added.insight,
    }
    expect(applyConfirmedCandidates(TRIPLES, [{
      ...noProblemBase,
      candidateDigest: insightCandidateDigest(noProblemBase),
    }]).ok).toBe(false)
  })
})

describe('resolveConfirmedInsights', () => {
  it('解析已确认节点与晋升后候选，并统计陈旧凭证与忽略条目', () => {
    const built = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: ['T2'],
      candidates: [FILL_CANDIDATE],
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const receipt = receiptOf(built.value)
    expect(() => { assertApprovalReceipt(receipt) }).not.toThrow()
    const beforePromotion = resolveConfirmedInsights([receipt], TRIPLES, SOURCE)
    expect(beforePromotion.confirmed.map(view => view.unitId)).toEqual(['T2'])
    expect(beforePromotion.confirmed[0]?.receiptRef).toBe(receiptRef(receipt, 'insight_confirmation'))
    expect(beforePromotion.ignoredEntryCount).toBe(1)
    const applied = applyConfirmedCandidates(TRIPLES, built.value.acceptedCandidates)
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    const afterPromotion = resolveConfirmedInsights([receipt], applied.value, SOURCE)
    expect(afterPromotion.confirmed.map(view => view.unitId).sort()).toEqual(['T1', 'T2'])
    expect(afterPromotion.ignoredEntryCount).toBe(0)
    expect(afterPromotion.staleReceiptCount).toBe(0)
    const stale = resolveConfirmedInsights([receipt], applied.value, `${SOURCE}\n补充内容`)
    expect(stale.confirmed).toEqual([])
    expect(stale.staleReceiptCount).toBe(1)
    expect(stale.ignoredEntryCount).toBe(0)
  })

  it('文本不符与摘要篡改不产生确认', () => {
    const built = buildInsightConfirmationPayload({ triples: TRIPLES, sourceText: SOURCE, unitIds: ['T2'] })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const receipt = receiptOf(built.value)
    const changed: PFETriple[] = [{ ...TRIPLES[0] as PFETriple }, { ...TRIPLES[1] as PFETriple, insight: '改了认知' }]
    const unresolved = resolveConfirmedInsights([receipt], changed, SOURCE)
    expect(unresolved.confirmed).toEqual([])
    expect(unresolved.ignoredEntryCount).toBe(1)
    const builtCandidate = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: [],
      candidates: [NEW_UNIT_CANDIDATE],
    })
    expect(builtCandidate.ok).toBe(true)
    if (!builtCandidate.ok) return
    const candidateReceipt = receiptOf(builtCandidate.value)
    const [candidate] = candidateReceipt.acceptedCandidates as [InsightCandidateAcceptance]
    const applied = applyConfirmedCandidates(TRIPLES, [candidate])
    expect(applied.ok).toBe(true)
    if (!applied.ok) return
    const tamperedReceipt: InsightReceipt = {
      ...candidateReceipt,
      acceptedCandidates: [{ ...candidate, candidateDigest: '0'.repeat(64) }],
    }
    const tampered = resolveConfirmedInsights([tamperedReceipt], applied.value, SOURCE)
    expect(tampered.confirmed).toEqual([])
    expect(tampered.ignoredEntryCount).toBe(1)
  })
})

describe('approval receipt insight-confirmation scope', () => {
  function validPayload(): InsightConfirmationPayload {
    const built = buildInsightConfirmationPayload({
      triples: TRIPLES,
      sourceText: SOURCE,
      unitIds: ['T2'],
      candidates: [FILL_CANDIDATE],
    })
    if (!built.ok) throw new Error(built.reason)
    return built.value
  }

  it('使用 insight_confirmation 前缀且制品名按 scope 区分', () => {
    const receipt = receiptOf(validPayload())
    expect(approvalArtifactName('insight-confirmation')).toBe('insight_confirmation')
    expect(approvalArtifactName('figure-plan')).toBe('figure_review')
    expect(receiptRef(receipt, 'insight_confirmation')).toMatch(/^insight_confirmation@[0-9a-f]{64}$/)
    const envelope = {
      version: 1,
      receiptRef: receiptRef(receipt, 'insight_confirmation'),
      receipt,
    }
    expect(parseApprovalReceiptEnvelopeJson(JSON.stringify(envelope))).toEqual(envelope)
    const wrongPrefix = { ...envelope, receiptRef: receiptRef(receipt, 'figure_review') }
    expect(() => parseApprovalReceiptEnvelopeJson(JSON.stringify(wrongPrefix))).toThrow(ApprovalReceiptError)
  })

  it('拒绝缺失字段、重复节点与形状非法的候选', () => {
    const base = {
      version: 1,
      caseId: 'case-1',
      scope: 'insight-confirmation' satisfies ApprovalScope,
      decision: 'approved',
      reviewer: 'user',
      reviewedAt: '2027-01-02T00:00:00.000Z',
      issuer: 'dsh-host',
      pfeDigest: '1'.repeat(64),
      sourceDigest: '2'.repeat(64),
      confirmedUnits: [{ unitId: 'T1', insight: '机制' }],
      acceptedCandidates: [],
    }
    const reject = (overrides: Record<string, unknown>): void => {
      const candidate = { ...base, ...overrides }
      const envelope = {
        version: 1,
        receiptRef: receiptRef(candidate, 'insight_confirmation'),
        receipt: candidate,
      }
      expect(() => parseApprovalReceiptEnvelopeJson(JSON.stringify(envelope))).toThrow(ApprovalReceiptError)
    }
    reject({ pfeDigest: 'not-a-digest' })
    reject({ confirmedUnits: [] })
    reject({
      confirmedUnits: [],
      acceptedCandidates: [
        {
          candidateId: 'C1',
          sourceUnitId: 'T1',
          candidateDigest: 'a'.repeat(64),
          target: { kind: 'fill-insight', unitId: 'T1' },
          insight: '机制',
        },
        {
          candidateId: 'C2',
          sourceUnitId: 'T1',
          candidateDigest: 'b'.repeat(64),
          target: { kind: 'fill-insight', unitId: 'T1' },
          insight: '机制2',
        },
      ],
    })
    const candidateOnly = {
      ...base,
      confirmedUnits: [],
      acceptedCandidates: [{
        candidateId: 'C1',
        sourceUnitId: 'T1',
        candidateDigest: 'a'.repeat(64),
        target: { kind: 'fill-insight', unitId: 'T1' },
        insight: '机制',
      }],
    }
    expect(() => parseApprovalReceiptEnvelopeJson(JSON.stringify({
      version: 1,
      receiptRef: receiptRef(candidateOnly, 'insight_confirmation'),
      receipt: candidateOnly,
    }))).not.toThrow()
    reject({
      confirmedUnits: [],
      acceptedCandidates: [{
        candidateId: 'C1',
        sourceUnitId: 'T1',
        candidateDigest: 'a'.repeat(64),
        target: { kind: 'new-unit', resultUnitId: 'T3' },
        insight: '机制',
      }],
    })
    reject({ confirmedUnits: [{ unitId: 'T1', insight: '机制' }, { unitId: 'T1', insight: '机制2' }] })
    reject({ confirmedUnits: [{ unitId: 'T1', insight: '' }] })
    reject({
      acceptedCandidates: [{
        candidateId: 'C1',
        sourceUnitId: 'T1',
        candidateDigest: 'not-a-digest',
        target: { kind: 'fill-insight', unitId: 'T1' },
        insight: '机制',
      }],
    })
    reject({
      acceptedCandidates: [{
        candidateId: 'C1',
        sourceUnitId: 'T1',
        candidateDigest: 'a'.repeat(64),
        target: { kind: 'new-unit' },
        insight: '机制',
      }],
    })
    reject({
      acceptedCandidates: [
        {
          candidateId: 'C1',
          sourceUnitId: 'T1',
          candidateDigest: 'a'.repeat(64),
          target: { kind: 'new-unit', resultUnitId: 'T3' },
          insight: '机制',
        },
        {
          candidateId: 'C1',
          sourceUnitId: 'T1',
          candidateDigest: 'b'.repeat(64),
          target: { kind: 'new-unit', resultUnitId: 'T4' },
          insight: '机制2',
        },
      ],
    })
  })
})
