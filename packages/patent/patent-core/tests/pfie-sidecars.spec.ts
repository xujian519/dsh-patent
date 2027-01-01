import { describe, expect, it } from 'vitest'
import { LookupStageHandler, registerBuiltinAtoms } from '@deepseek-ai/dsh-patent-core'
import {
  buildPfeCoreViews,
  buildPfeRelationReview,
  buildPfieCandidates,
  isPfeCoreViewsCurrent,
  isPfeRelationReviewCurrent,
  parsePfeTriples,
  pfeDigests,
  requestPfieCandidates,
  requestPfeCoreViews,
  requestPfeRelationReview,
  verifyPfeSupport,
} from '../src/pfie/index.ts'
import type { PatentModelPort } from '../src/types.ts'
import type { PFETriple } from '../src/pfie/types.ts'

registerBuiltinAtoms()

const SOURCE = [
  '现有换热夹套受空间限制，换热效率不足。',
  '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。',
  '螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。',
].join('\n')

const TRIPLES: PFETriple[] = [
  {
    id: 'T1',
    problem: '有限空间内换热效率不足',
    insight: '用螺旋路径组织换热介质流动',
    features: ['夹套内设置螺旋形通道'],
    effects: ['提高有限空间内的换热效率'],
  },
  {
    id: 'T2',
    problem: '普通螺旋通道的换热行程仍有限',
    parentId: 'T1',
    features: ['在通道内设置扰流结构'],
    effects: ['进一步提高换热效率'],
  },
]

function relationRaw() {
  return {
    findings: [
      {
        unit_id: 'T1',
        relation: 'insight-realizes-solution',
        verdict: 'supported',
        reason: '螺旋路径由螺旋形通道实现。',
        support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
      },
      {
        unit_id: 'T1',
        relation: 'solution-addresses-problem',
        verdict: 'supported',
        reason: '通道布置针对有限空间内的换热问题。',
        support: ['原文中不存在的伪造摘录'],
      },
      {
        unit_id: 'T1',
        relation: 'solution-produces-effect',
        verdict: 'supported',
        reason: '螺旋通道增加有效换热行程。',
        support: ['螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。'],
      },
    ],
  }
}

type RawCoreField = {
  status: string
  text?: string
  source_unit_ids?: string[]
  support?: string[]
  suggestion?: string
}

function coreRaw(): {
  cores: Array<{
    root_id: string
    core_problem: RawCoreField
    core_insight: RawCoreField
    core_solution: RawCoreField
    core_effect: RawCoreField
  }>
} {
  return {
    cores: [{
      root_id: 'T1',
      core_problem: {
        status: 'supported',
        text: '有限空间内换热效率不足',
        source_unit_ids: ['T1'],
        support: ['现有换热夹套受空间限制，换热效率不足。'],
      },
      core_insight: {
        status: 'supported',
        text: '用螺旋路径组织流动',
        source_unit_ids: ['T1'],
        support: ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'],
      },
      core_solution: {
        status: 'supported',
        text: '设置螺旋形通道及下位扰流结构',
        source_unit_ids: ['T1', 'T2'],
        support: ['螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。'],
      },
      core_effect: {
        status: 'supported',
        text: '提高换热效率',
        source_unit_ids: ['T1', 'T2'],
        support: ['螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。'],
      },
    }],
  }
}

function candidateRaw() {
  return {
    candidates: [
      {
        source_unit_id: 'T1',
        operator: 'extend',
        problem: '有限空间内换热效率不足',
        insight: '改变流道组织以延长有效路径',
        features: ['设置螺旋导流叶片'],
        effects: ['提高换热效率'],
        rationale: '将已有的流动路径组织原理扩展到替代结构。',
        references: ['T2'],
        support: [] as string[],
      },
    ],
  }
}

describe('PFIE 旁路基础', () => {
  it('摘要随 PFIE 或原文变化，过期结果可以被识别', () => {
    const first = pfeDigests(TRIPLES, SOURCE)
    const second = pfeDigests(TRIPLES, `${SOURCE}\n新增内容`)
    expect(first.pfeDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(first.sourceDigest).not.toBe(second.sourceDigest)
  })

  it('拒绝把非法 problem 静默改写成空字符串', () => {
    expect(parsePfeTriples([
      { id: 'T1', problem: 123, features: [], effects: [] },
    ])).toMatchObject({ ok: false })
    expect(parsePfeTriples([
      { id: 'T1', problem: '   ', features: [], effects: [] },
    ])).toMatchObject({ ok: false })
  })

  it('接受深层父子链并拒绝父子引用成环', () => {
    const chain = Array.from({ length: 500 }, (_, index) => ({
      id: `T${index + 1}`,
      problem: `问题 ${index + 1}`,
      ...(index === 0 ? {} : { parentId: `T${index}` }),
      features: [],
      effects: [],
    }))
    expect(parsePfeTriples(chain)).toMatchObject({ ok: true })
    const cyclic = parsePfeTriples([
      { id: 'T1', problem: '问题 1', parentId: 'T2', features: [], effects: [] },
      { id: 'T2', problem: '问题 2', parentId: 'T1', features: [], effects: [] },
    ])
    expect(cyclic.ok).toBe(false)
    if (cyclic.ok) return
    expect(cyclic.reason).toContain('父子引用成环')
  })

  it('原文校验记录命中区间，伪造引用不进入有效支持', () => {
    const result = verifyPfeSupport(
      ['本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。', '原文中不存在的伪造摘录'],
      SOURCE,
    )
    expect(result.accepted).toHaveLength(1)
    expect(result.accepted[0]?.match).toBe('exact')
    expect(result.accepted[0]?.start).toBeGreaterThanOrEqual(0)
    expect(result.rejected).toEqual([
      expect.objectContaining({ quote: '原文中不存在的伪造摘录', reason: 'not-found' }),
    ])
  })
})

describe('PFIE 语义关系审查', () => {
  it('保留三态结果，将无效引用降为 uncertain，并补齐缺失关系', () => {
    const raw = relationRaw()
    raw.findings = raw.findings.filter(item => item.relation !== 'solution-produces-effect')
    const result = buildPfeRelationReview(raw, TRIPLES, SOURCE, ['T1'])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const findings = new Map(result.review.findings.map(item => [item.relation, item]))
    expect(findings.get('insight-realizes-solution')?.verdict).toBe('supported')
    expect(findings.get('solution-addresses-problem')).toMatchObject({
      verdict: 'uncertain',
      support: [],
    })
    expect(findings.get('solution-produces-effect')?.verdict).toBe('uncertain')
    expect(result.review.coverage).toMatchObject({
      totalUnits: 2,
      requestedUnits: 1,
      reviewedUnits: 0,
      invalidSupportCount: 1,
    })
    expect(result.review.coverage.requestedUnitIds).toEqual(['T1'])
  })

  it('关系审查绑定输入版本；PFIE 改变后旧结果过期', () => {
    const result = buildPfeRelationReview({ findings: relationRaw().findings }, TRIPLES, SOURCE, ['T1'])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(isPfeRelationReviewCurrent(result.review, TRIPLES, SOURCE)).toBe(true)
    const changed = TRIPLES.map(item => item.id === 'T1' ? { ...item, effects: ['提高传热系数'] } : item)
    expect(isPfeRelationReviewCurrent(result.review, changed, SOURCE)).toBe(false)
  })

  it('拒绝未请求节点和未知关系，避免审查结果悄然扩大范围', () => {
    const unknownRelation = relationRaw()
    unknownRelation.findings[0] = { ...unknownRelation.findings[0]!, relation: 'made-up' }
    expect(buildPfeRelationReview(unknownRelation, TRIPLES, SOURCE, ['T1']).ok).toBe(false)

    const extra = relationRaw()
    extra.findings.push({
      unit_id: 'T2',
      relation: 'solution-addresses-problem',
      verdict: 'uncertain',
      reason: '未请求。',
      support: [],
    })
    expect(buildPfeRelationReview(extra, TRIPLES, SOURCE, ['T1']).ok).toBe(false)
  })
})

describe('每个根的派生核心摘要', () => {
  it('对每个根生成一份摘要，并由程序计算整棵子树的来源节点', () => {
    const result = buildPfeCoreViews(coreRaw(), TRIPLES, SOURCE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.views).toHaveLength(1)
    expect(result.views[0]).toMatchObject({
      rootId: 'T1',
      derivedFromUnitIds: ['T1', 'T2'],
    })
    expect(result.views[0]?.coreSolutionPrinciple).toMatchObject({
      status: 'supported',
      sourceUnitIds: ['T1', 'T2'],
    })
    expect(isPfeCoreViewsCurrent(result.views, TRIPLES, SOURCE)).toBe(true)
  })

  it('没有依据的核心认知保持 uncertain，模型建议不成为事实字段', () => {
    const raw = coreRaw()
    raw.cores[0]!.core_insight = {
      status: 'uncertain',
      suggestion: '模型推测存在另一种流动机制',
    }
    const result = buildPfeCoreViews(raw, TRIPLES, SOURCE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.views[0]?.coreInsight).toEqual({
      status: 'uncertain',
      suggestion: '模型推测存在另一种流动机制',
    })
  })

  it('拒绝核心字段引用该根子树之外的节点', () => {
    const multi = TRIPLES.map((item) => {
      if (item.parentId === undefined) return item
      const { parentId: _parentId, ...root } = item
      return root
    })
    const raw = coreRaw()
    raw.cores[0]!.core_problem.source_unit_ids = ['T2']
    expect(buildPfeCoreViews(raw, multi, SOURCE)).toMatchObject({ ok: false })
  })

  it('拒绝没有字段级原文证据的 supported 核心字段', () => {
    const raw = coreRaw()
    raw.cores[0]!.core_insight.support = []
    expect(buildPfeCoreViews(raw, TRIPLES, SOURCE)).toMatchObject({ ok: false })
  })

  it('多根必须分别有摘要，不能用一份全局摘要覆盖全部根', () => {
    const multi = TRIPLES.map((item) => {
      if (item.parentId === undefined) return item
      const { parentId: _parentId, ...root } = item
      return root
    })
    const result = buildPfeCoreViews(coreRaw(), multi, SOURCE)
    expect(result.ok).toBe(false)
  })
})

describe('隔离探索候选', () => {
  it('程序分配候选 id 并强制待确认状态，允许无原文支持的模型建议', () => {
    const result = buildPfieCandidates(candidateRaw(), TRIPLES, SOURCE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.candidates).toEqual([
      expect.objectContaining({
        id: 'C1',
        sourceUnitId: 'T1',
        operator: 'extend',
        status: 'pending-inventor-confirmation',
        support: [],
      }),
    ])
  })

  it('拒绝不存在的来源或引用节点，错误原文引用不能被标记为已验证', () => {
    const badSource = candidateRaw()
    badSource.candidates[0] = { ...badSource.candidates[0]!, source_unit_id: 'T9' }
    expect(buildPfieCandidates(badSource, TRIPLES, SOURCE).ok).toBe(false)

    const badReference = candidateRaw()
    badReference.candidates[0] = { ...badReference.candidates[0]!, references: ['T9'] }
    expect(buildPfieCandidates(badReference, TRIPLES, SOURCE).ok).toBe(false)

    const badQuote = candidateRaw()
    badQuote.candidates[0] = { ...badQuote.candidates[0]!, support: ['伪造原文'] }
    expect(buildPfieCandidates(badQuote, TRIPLES, SOURCE).ok).toBe(false)
  })

  it('rejects blank candidate feature/effect entries and trims valid values', () => {
    const blankFeature = candidateRaw()
    blankFeature.candidates[0]!.features = ['   ']
    const blankFeatureResult = buildPfieCandidates(blankFeature, TRIPLES, SOURCE)
    expect(blankFeatureResult.ok).toBe(false)
    if (!blankFeatureResult.ok) expect(blankFeatureResult.reason).toContain('features')
    const blankEffectOnly = candidateRaw()
    blankEffectOnly.candidates[0]!.features = []
    blankEffectOnly.candidates[0]!.effects = ['  ']
    expect(buildPfieCandidates(blankEffectOnly, TRIPLES, SOURCE).ok).toBe(false)
    const trimmed = candidateRaw()
    trimmed.candidates[0]!.features = ['  设置螺旋导流叶片  ']
    trimmed.candidates[0]!.effects = [' 提高换热效率 ']
    const result = buildPfieCandidates(trimmed, TRIPLES, SOURCE)
    expect(result).toMatchObject({
      ok: true,
      candidates: [{ features: ['设置螺旋导流叶片'], effects: ['提高换热效率'] }],
    })
  })

  it('模型请求携带选定来源和操作符，结果仍由程序隔离为待确认候选', async () => {
    const prompts: string[] = []
    const model: PatentModelPort = {
      async *stream(request) {
        prompts.push(request.messages.map(message => message.content).join('\n'))
        yield { type: 'delta', text: JSON.stringify(candidateRaw()) }
        yield { type: 'done' }
      },
    }
    const outcome = await requestPfieCandidates(model, TRIPLES, SOURCE, {
      sourceUnitId: 'T1',
      operator: 'extend',
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.candidates[0]).toMatchObject({
      sourceUnitId: 'T1',
      operator: 'extend',
      status: 'pending-inventor-confirmation',
    })
    expect(prompts[0]).toContain('WHAT NEXT：')
    expect(prompts[0]).toContain('不得修改 pfe_triples')
  })

  it.each([
    ['relation', (model: PatentModelPort, signal: AbortSignal) => requestPfeRelationReview(model, TRIPLES, SOURCE, { signal })],
    ['core', (model: PatentModelPort, signal: AbortSignal) => requestPfeCoreViews(model, TRIPLES, SOURCE, { signal })],
    ['candidate', (model: PatentModelPort, signal: AbortSignal) => requestPfieCandidates(model, TRIPLES, SOURCE, { sourceUnitId: 'T1', operator: 'clarify', signal })],
  ])('%s 请求保留调用方取消原因', async (_label, request) => {
    const reason = new DOMException('cancelled', 'AbortError')
    const controller = new AbortController()
    const model: PatentModelPort = {
      async *stream(_request, signal) {
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => { resolve() }, { once: true })
        })
        throw signal?.reason
      },
    }
    const pending = request(model, controller.signal)
    controller.abort(reason)
    await expect(pending).rejects.toBe(reason)
  })
})

describe('merge 结构报告', () => {
  it('两种配对路径都报告配对方式和多余项，既有四元组保持不变', async () => {
    const handler = LookupStageHandler('merge')!
    const modern = await handler.execute({
      state: {
        problem_insight: [
          { id: 'P1', problem: '问题一', insight: '认知一' },
          { id: 'P2', problem: '问题二', parent: 'P1' },
        ],
        features: ['特征一', '特征二', '多余特征'],
        effects: ['效果一'],
      },
    })
    expect(modern.pfe_merge_report).toEqual({
      pairing: 'problem_insight',
      tripleCount: 2,
      hierarchy: { roots: 1, maxDepth: 2 },
      surplus: { features: 1, effects: 0, insights: 0 },
    })
    expect(Array.isArray(modern.pfe_triples)).toBe(true)

    const legacy = await handler.execute({
      state: {
        problems: ['问题一'],
        insight: ['认知一'],
        features: ['特征一'],
        effects: ['效果一'],
      },
    })
    expect(legacy.pfe_merge_report).toEqual({
      pairing: 'index',
      tripleCount: 1,
      surplus: { features: 0, effects: 0, insights: 0 },
    })
  })
})
