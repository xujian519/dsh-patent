import { describe, expect, it } from 'vitest'
import {
  applyTargetedFacts,
  buildPfeCoreViews,
  buildPfeRelationReview,
  buildPfieCandidates,
  parseStoredTargetedFacts,
  parseTargetUnitIds,
  parseTargetedFacts,
  readTargetedFactsMode,
  requestPfeCoreViews,
  requestPfeRelationReview,
  requestPfieCandidates,
  verifyPfeSupport,
} from '../src/pfie/index.ts'
import { collectPfeModelObject } from '../src/pfie/model-call.ts'
import { parsePfeTriples, readStringArray, readText, selectPfeUnits } from '../src/pfie/model.ts'
import type { PFETriple, PfeCandidateOperator } from '../src/pfie/types.ts'
import type { PatentModelPort } from '../src/types.ts'

const SOURCE = [
  '现有换热夹套受空间限制，换热效率不足。',
  '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。',
  '螺旋路径增加了有限空间内的有效换热行程，从而提高换热效率。',
].join('\n')

const QUOTE = '本方案在夹套内设置螺旋形通道，使换热介质沿螺旋路径流动。'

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

const ROOT_TRIPLES: PFETriple[] = [
  { id: 'T1', problem: '问题一', features: [], effects: [] },
  { id: 'T2', problem: '问题二', features: [], effects: [] },
]

function candidateRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source_unit_id: 'T1',
    operator: 'extend',
    problem: '有限空间内换热效率不足',
    insight: '改变流道组织',
    features: ['设置螺旋导流叶片'],
    effects: ['提高换热效率'],
    rationale: '扩展替代结构。',
    references: [],
    support: [],
    ...overrides,
  }
}

function without(value: Record<string, unknown>, key: string): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([entryKey]) => entryKey !== key))
}

function supportedField(unitIds: string[] = ['T1']): Record<string, unknown> {
  return { status: 'supported', text: '内容', source_unit_ids: unitIds, support: [QUOTE] }
}

function coreRow(rootId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    root_id: rootId,
    core_problem: supportedField(),
    core_insight: supportedField(),
    core_solution: supportedField(),
    core_effect: supportedField(),
    ...overrides,
  }
}

function jsonModel(json: string): PatentModelPort {
  return {
    async *stream() {
      yield { type: 'delta', text: json }
      yield { type: 'done' }
    },
  }
}

describe('PFIE 外部输入解析', () => {
  it('读取字符串数组与非空文本时区分类型错误', () => {
    expect(readStringArray('x', 'items')).toBe('items 不是数组')
    expect(readStringArray(['ok', 2], 'items')).toBe('items 含有非字符串项')
    expect(readText('   ', 'label')).toBeUndefined()
    expect(readText(' value ', 'label')).toBe('value')
  })

  it('拒绝结构非法的 PFIE 条目', () => {
    expect(parsePfeTriples({})).toMatchObject({ ok: false, reason: 'pfe_triples 不是数组' })
    expect(parsePfeTriples([null])).toMatchObject({ ok: false, reason: 'pfe_triples 第 1 项不是对象' })
    expect(parsePfeTriples([{ problem: '问题', features: [], effects: [] }])).toMatchObject({ ok: false })
    expect(parsePfeTriples([
      { id: 'T1', problem: '问题', features: [], effects: [] },
      { id: 'T1', problem: '问题二', features: [], effects: [] },
    ])).toMatchObject({ ok: false, reason: 'pfe_triples 的 id 重复：T1' })
    expect(parsePfeTriples([
      { id: 'T1', problem: '问题', features: 'x', effects: [] },
    ])).toMatchObject({ ok: false })
    expect(parsePfeTriples([
      { id: 'T1', problem: '问题', features: [], effects: 'x' },
    ])).toMatchObject({ ok: false })
    expect(parsePfeTriples([
      { id: 'T1', problem: '问题', insight: '   ', features: [], effects: [] },
    ])).toMatchObject({ ok: false })
    expect(parsePfeTriples([
      { id: 'T1', problem: '问题', parentId: '  ', features: [], effects: [] },
    ])).toMatchObject({ ok: false })
    expect(parsePfeTriples([
      { id: 'T1', problem: '问题', parentId: 'T9', features: [], effects: [] },
    ])).toMatchObject({ ok: false, reason: 'pfe_triples T1 引用了不存在的 parentId T9' })
  })

  it('rejects blank features/effects entries and trims valid ones', () => {
    for (const field of ['features', 'effects'] as const) {
      expect(parsePfeTriples([
        { id: 'T1', problem: '问题', features: [], effects: [], [field]: [''] },
      ])).toMatchObject({ ok: false })
      expect(parsePfeTriples([
        { id: 'T1', problem: '问题', features: [], effects: [], [field]: ['   '] },
      ])).toMatchObject({ ok: false })
    }
    const parsed = parsePfeTriples([
      { id: 'T1', problem: ' 问题 ', features: ['  特征A  ', '特征B'], effects: [' 效果 '] },
    ])
    expect(parsed).toMatchObject({ ok: true })
    if (!parsed.ok) return
    expect(parsed.value[0]).toMatchObject({
      problem: '问题',
      features: ['特征A', '特征B'],
      effects: ['效果'],
    })
  })

  it('选择审查节点时校验上限、重复与存在性', () => {
    expect(selectPfeUnits(TRIPLES, undefined, 1.5)).toMatchObject({ ok: false, reason: 'max_units 必须是正整数' })
    expect(selectPfeUnits(TRIPLES, undefined, 0)).toMatchObject({ ok: false, reason: 'max_units 必须是正整数' })
    expect(selectPfeUnits(TRIPLES, [], undefined)).toMatchObject({ ok: false, reason: 'unit_ids 不能为空数组' })
    expect(selectPfeUnits(TRIPLES, ['T1', 'T2'], 1)).toMatchObject({ ok: false, reason: 'unit_ids 的数量超过 max_units' })
    expect(selectPfeUnits(TRIPLES, ['T1', 'T1'], undefined)).toMatchObject({ ok: false, reason: 'unit_ids 含有重复项' })
    expect(selectPfeUnits(TRIPLES, ['T9'], undefined)).toMatchObject({ ok: false, reason: 'unit_ids 引用了不存在的节点 T9' })
    expect(selectPfeUnits([], undefined, undefined)).toMatchObject({ ok: false, reason: 'pfe_triples 为空，无法选择审查节点' })
  })
})

describe('PFIE 模型调用的失败与取消分类', () => {
  const options = { temperature: 0, schema: {} }

  it('保留调用方取消与上游 AbortError，并把其他失败转成原因文本', async () => {
    const providerAbort: PatentModelPort = {
      async *stream() {
        throw new DOMException('provider cancelled', 'AbortError')
      },
    }
    await expect(collectPfeModelObject(providerAbort, 'prompt', undefined, options))
      .rejects.toMatchObject({ name: 'AbortError' })

    const failing: PatentModelPort = {
      async *stream() {
        throw new Error('provider offline')
      },
    }
    await expect(collectPfeModelObject(failing, 'prompt', undefined, options))
      .resolves.toEqual({ ok: false, message: '模型调用失败：provider offline' })

    const throwingString: PatentModelPort = {
      async *stream() {
        throw 'raw failure'
      },
    }
    await expect(collectPfeModelObject(throwingString, 'prompt', undefined, options))
      .resolves.toEqual({ ok: false, message: '模型调用失败：raw failure' })
  })

  it('拒绝非 JSON 输出，并在流结束后复核取消信号', async () => {
    await expect(collectPfeModelObject(jsonModel('not-json'), 'prompt', undefined, options))
      .resolves.toEqual({ ok: false, message: '模型输出不是可解析的 JSON 对象' })

    const controller = new AbortController()
    const reason = new Error('aborted after response')
    const lateAbort: PatentModelPort = {
      async *stream() {
        controller.abort(reason)
        yield { type: 'delta', text: '{"ok":true}' }
        yield { type: 'done' }
      },
    }
    await expect(collectPfeModelObject(lateAbort, 'prompt', controller.signal, options)).rejects.toBe(reason)
  })
})

describe('PFIE 原文引用校验', () => {
  it('归一化标点后命中的引用标记为 normalized', () => {
    const source = '所述装置，包括：壳体（1）与盖体（2）；其特征在于。'
    const quote = '所述装置,包括:壳体(1)与盖体(2);其特征在于.'
    const checked = verifyPfeSupport([quote], source)
    expect(checked.accepted).toEqual([expect.objectContaining({ match: 'normalized' })])
    expect(checked.rejected).toEqual([])
  })
})

describe('PFIE 探索候选校验', () => {
  it('拒绝缺失或非法的候选字段', () => {
    expect(buildPfieCandidates(null, TRIPLES, SOURCE)).toMatchObject({ ok: false })
    expect(buildPfieCandidates({}, TRIPLES, SOURCE)).toMatchObject({ ok: false, reason: '模型结果缺少 candidates 数组' })
    expect(buildPfieCandidates({ candidates: [null] }, TRIPLES, SOURCE)).toMatchObject({ ok: false, reason: 'candidates 第 1 项不是对象' })
    expect(buildPfieCandidates({ candidates: [without(candidateRow(), 'source_unit_id')] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '候选来源节点不存在：' })
    expect(buildPfieCandidates({ candidates: [without(candidateRow(), 'operator')] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '未知探索操作符：' })
    expect(buildPfieCandidates({ candidates: [candidateRow({ operator: 'bogus' })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '未知探索操作符：bogus' })
    expect(buildPfieCandidates({ candidates: [without(candidateRow(), 'rationale')] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '候选 1 缺少 rationale' })
    expect(buildPfieCandidates({ candidates: [candidateRow({ references: 'T2' })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false })
    expect(buildPfieCandidates({ candidates: [candidateRow({ support: 'x' })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false })
    expect(buildPfieCandidates({ candidates: [candidateRow({ features: 'x' })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false })
    expect(buildPfieCandidates({ candidates: [candidateRow({ effects: 'x' })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false })
  })

  it('只保留模型实际给出的内容字段，并允许缺省 references 或 support', () => {
    const minimal = without(without(candidateRow({ insight: undefined }), 'problem'), 'references')
    const insightOnly = without(without(without(without(without(
      candidateRow({ insight: '机制认知' }),
      'problem'), 'features'), 'effects'), 'references'), 'support')
    const result = buildPfieCandidates({ candidates: [minimal, insightOnly] }, TRIPLES, SOURCE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.candidates).toHaveLength(2)
    expect(result.candidates[0]).not.toHaveProperty('insight')
    expect(result.candidates[0]?.references).toEqual([])
    expect(result.candidates[0]?.support).toEqual([])
  })

  it('按 problem、insight、features、effects 的任意组合判断候选是否有内容', () => {
    const base = without(without(without(without(candidateRow(), 'problem'), 'insight'), 'features'), 'effects')
    const cases: Array<Record<string, unknown>> = [
      { ...base, problem: '问题' },
      { ...base, insight: '认知' },
      { ...base, features: ['特征'] },
      { ...base, features: [], effects: ['效果'] },
      { ...base, features: ['特征'], effects: ['效果'] },
    ]
    for (const row of cases) {
      expect(buildPfieCandidates({ candidates: [row] }, TRIPLES, SOURCE).ok).toBe(true)
    }
    expect(buildPfieCandidates({ candidates: [base] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '候选 1 没有可确认的 PFIE 内容' })
    expect(buildPfieCandidates({ candidates: [without(candidateRow(), 'effects')] }, TRIPLES, SOURCE).ok).toBe(true)
    expect(buildPfieCandidates({ candidates: [{ ...base, features: [], effects: [] }] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '候选 1 没有可确认的 PFIE 内容' })
  })

  it('请求前校验操作符与来源节点', async () => {
    const model = jsonModel(JSON.stringify({ candidates: [candidateRow()] }))
    const badOperator = JSON.parse('"bogus"') as PfeCandidateOperator
    await expect(requestPfieCandidates(model, TRIPLES, SOURCE, { sourceUnitId: 'T1', operator: badOperator }))
      .resolves.toEqual({ ok: false, message: '未知探索操作符：bogus' })
    await expect(requestPfieCandidates(model, TRIPLES, SOURCE, { sourceUnitId: 'T9', operator: 'clarify' }))
      .resolves.toEqual({ ok: false, message: '探索来源节点不存在：T9' })
  })

  it('把模型、结构与来源不匹配的失败传回调用方', async () => {
    await expect(requestPfieCandidates(jsonModel('not-json'), TRIPLES, SOURCE, { sourceUnitId: 'T1', operator: 'clarify' }))
      .resolves.toEqual({ ok: false, message: '模型输出不是可解析的 JSON 对象' })
    await expect(requestPfieCandidates(jsonModel(JSON.stringify({ candidates: 'bad' })), TRIPLES, SOURCE, { sourceUnitId: 'T1', operator: 'clarify' }))
      .resolves.toEqual({ ok: false, message: '模型结果缺少 candidates 数组' })
    const otherSource = JSON.stringify({ candidates: [candidateRow({ source_unit_id: 'T2' })] })
    await expect(requestPfieCandidates(jsonModel(otherSource), TRIPLES, SOURCE, { sourceUnitId: 'T1', operator: 'clarify' }))
      .resolves.toEqual({ ok: false, message: '候选没有全部指向本次选定的 PFIE 节点' })
  })
})

describe('PFIE 核心摘要校验', () => {
  it('拒绝空 PFIE、缺失 cores 与非法条目', () => {
    expect(buildPfeCoreViews({}, [], SOURCE)).toMatchObject({ ok: false })
    expect(buildPfeCoreViews({}, TRIPLES, SOURCE)).toMatchObject({ ok: false, reason: '模型结果缺少 cores 数组' })
    expect(buildPfeCoreViews({ cores: [null] }, TRIPLES, SOURCE)).toMatchObject({ ok: false, reason: 'cores 第 1 项不是对象' })
    expect(buildPfeCoreViews({ cores: [without(coreRow('T1'), 'root_id')] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'cores 第 1 项引用了不存在的根 ' })
    expect(buildPfeCoreViews({ cores: [coreRow('T9')] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'cores 第 1 项引用了不存在的根 T9' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1'), coreRow('T1')] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '根 T1 出现多份核心摘要' })
  })

  it('校验核心字段的状态、建议、文本、来源与原文支持', () => {
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: null })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的问题 不是对象' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { status: 'bad' } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的问题 的 status 必须是 supported 或 uncertain' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { status: 'uncertain', suggestion: '  ' } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的问题 的 suggestion 不是非空字符串' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { status: 'supported' } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的问题 的 supported 内容缺少非空 text' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { ...supportedField(), source_unit_ids: 'T1' } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { ...supportedField(), source_unit_ids: [] } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的问题 必须至少引用一个来源节点' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { ...supportedField(), source_unit_ids: ['T1', 'T1'] } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的问题 的 source_unit_ids 含有重复项' })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_problem: { ...supportedField(), support: 'x' } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false })
    expect(buildPfeCoreViews({ cores: [coreRow('T1', { core_effect: { status: 'bad' } })] }, TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: 'T1 的效果 的 status 必须是 supported 或 uncertain' })
  })

  it('接受不带建议的 uncertain 字段，并按根顺序返回多根摘要', () => {
    const uncertain = buildPfeCoreViews({
      cores: [coreRow('T1', { core_insight: { status: 'uncertain' } })],
    }, TRIPLES, SOURCE)
    expect(uncertain.ok).toBe(true)
    if (!uncertain.ok) return
    expect(uncertain.views[0]?.coreInsight).toEqual({ status: 'uncertain' })

    const multi = buildPfeCoreViews({
      cores: [
        coreRow('T2', {
          core_problem: supportedField(['T2']),
          core_insight: supportedField(['T2']),
          core_solution: supportedField(['T2']),
          core_effect: supportedField(['T2']),
        }),
        coreRow('T1'),
      ],
    }, ROOT_TRIPLES, SOURCE)
    expect(multi.ok).toBe(true)
    if (!multi.ok) return
    expect(multi.views.map(view => view.rootId)).toEqual(['T1', 'T2'])
  })

  it('要求每个根各自有一份摘要，并在重复子节点下终止遍历', () => {
    expect(buildPfeCoreViews({ cores: [coreRow('T1')] }, ROOT_TRIPLES, SOURCE))
      .toMatchObject({ ok: false, reason: '根 T2 缺少核心摘要' })

    const duplicated = [
      TRIPLES[0]!,
      TRIPLES[1]!,
      { ...TRIPLES[1]! },
    ]
    const result = buildPfeCoreViews({ cores: [coreRow('T1')] }, duplicated, SOURCE)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.views[0]?.derivedFromUnitIds).toEqual(['T1', 'T2', 'T2'])
  })

  it('把模型调用与结构校验失败传回调用方', async () => {
    await expect(requestPfeCoreViews(jsonModel('not-json'), TRIPLES, SOURCE))
      .resolves.toMatchObject({ ok: false })
    await expect(requestPfeCoreViews(jsonModel(JSON.stringify({ cores: [] })), TRIPLES, SOURCE))
      .resolves.toMatchObject({ ok: false, message: '根 T1 缺少核心摘要' })
    await expect(requestPfeCoreViews(jsonModel(JSON.stringify({ cores: [coreRow('T1')] })), TRIPLES, SOURCE, { temperature: 0.4 }))
      .resolves.toMatchObject({ ok: true })
  })
})

describe('PFIE 关系审查校验', () => {
  it('拒绝非法审查结构与模型返回外的节点', () => {
    expect(buildPfeRelationReview(null, TRIPLES, SOURCE, ['T1'])).toMatchObject({ ok: false, reason: '模型结果不是 JSON 对象' })
    expect(buildPfeRelationReview({ findings: 'x' }, TRIPLES, SOURCE, ['T1'])).toMatchObject({ ok: false, reason: '模型结果的 findings 不是数组' })
    expect(buildPfeRelationReview({ findings: [null] }, TRIPLES, SOURCE, ['T1'])).toMatchObject({ ok: false, reason: 'findings 第 1 项不是对象' })
    expect(buildPfeRelationReview({ findings: [{ unit_id: 'T1' }] }, TRIPLES, SOURCE, ['T1']))
      .toMatchObject({ ok: false, reason: 'findings 第 1 项缺少非空必填字段' })
    expect(buildPfeRelationReview({
      findings: [{
        unit_id: 'T1', relation: 'insight-realizes-solution', verdict: 'maybe', reason: 'r', support: [],
      }],
    }, TRIPLES, SOURCE, ['T1'])).toMatchObject({ ok: false, reason: '未知关系状态：maybe' })
    expect(buildPfeRelationReview({
      findings: [{
        unit_id: 'T1', relation: 'insight-realizes-solution', verdict: 'supported', reason: 'r', support: 'x',
      }],
    }, TRIPLES, SOURCE, ['T1'])).toMatchObject({ ok: false })
    expect(buildPfeRelationReview({
      findings: [
        { unit_id: 'T1', relation: 'insight-realizes-solution', verdict: 'uncertain', reason: 'a', support: [] },
        { unit_id: 'T1', relation: 'insight-realizes-solution', verdict: 'uncertain', reason: 'b', support: [] },
      ],
    }, TRIPLES, SOURCE, ['T1'])).toMatchObject({ ok: false, reason: '关系重复：T1 / insight-realizes-solution' })
    expect(buildPfeRelationReview({ findings: [] }, [], SOURCE)).toMatchObject({ ok: false })
  })

  it('请求前校验选择范围，并把模型结构失败传回调用方', async () => {
    await expect(requestPfeRelationReview(jsonModel('{}'), TRIPLES, SOURCE, { unitIds: [] }))
      .resolves.toEqual({ ok: false, message: 'unit_ids 不能为空数组' })
    await expect(requestPfeRelationReview(jsonModel('not-json'), TRIPLES, SOURCE))
      .resolves.toEqual({ ok: false, message: '模型输出不是可解析的 JSON 对象' })
    const invalidFinding = JSON.stringify({
      findings: [{
        unit_id: 'T1', relation: 'made-up', verdict: 'supported', reason: 'r', support: [],
      }],
    })
    await expect(requestPfeRelationReview(jsonModel(invalidFinding), TRIPLES, SOURCE))
      .resolves.toEqual({ ok: false, message: '未知关系：made-up' })
    await expect(requestPfeRelationReview(jsonModel(JSON.stringify({ findings: [] })), TRIPLES, SOURCE, { temperature: 0.4 }))
      .resolves.toMatchObject({ ok: true })
  })
})

describe('带目标 id 的 PFIE 事实解析', () => {
  it('读取输出模式与目标节点列表并拒绝非法取值', () => {
    expect(readTargetedFactsMode(undefined)).toEqual({ ok: true, value: undefined })
    expect(readTargetedFactsMode('problem_insight')).toEqual({ ok: true, value: undefined })
    expect(readTargetedFactsMode('targeted_features')).toEqual({ ok: true, value: 'targeted_features' })
    expect(readTargetedFactsMode('targeted_effects')).toEqual({ ok: true, value: 'targeted_effects' })
    expect(readTargetedFactsMode(42)).toMatchObject({ ok: false })
    expect(readTargetedFactsMode('other')).toMatchObject({ ok: false })

    expect(parseTargetUnitIds('T1')).toMatchObject({ ok: false })
    expect(parseTargetUnitIds([])).toEqual({ ok: false, reason: 'target_unit_ids 不能为空' })
    expect(parseTargetUnitIds(['  '])).toEqual({ ok: false, reason: 'target_unit_ids 含有空 id' })
    expect(parseTargetUnitIds(['T1', 'T1'])).toEqual({ ok: false, reason: 'target_unit_ids 含有重复 id' })
    expect(parseTargetUnitIds([' T1 '])).toEqual({ ok: true, value: ['T1'] })
  })

  it('拒绝结构非法的目标事实数组与条目', () => {
    expect(parseTargetedFacts('x', ['T1'], 'targeted_features')).toMatchObject({ ok: false })
    expect(parseTargetedFacts([null], ['T1'], 'targeted_features')).toMatchObject({ ok: false })
    expect(parseTargetedFacts([{ value: '特征' }], ['T1'], 'targeted_features')).toMatchObject({ ok: false })
    expect(parseTargetedFacts([{ target_id: 'T1' }], ['T1'], 'targeted_features')).toMatchObject({ ok: false })
    expect(parseStoredTargetedFacts([{ target_id: 'T1', value: '特征' }], ['T1'], 'targeted_features')).toMatchObject({ ok: false })
    expect(parseStoredTargetedFacts([{ targetId: 'T1', value: ' 特征 ' }], ['T1'], 'targeted_features'))
      .toEqual({ ok: true, values: [{ targetId: 'T1', value: '特征' }] })
  })

  it('应用目标事实时拒绝未知目标与空值，并支持只给效果', () => {
    expect(applyTargetedFacts(TRIPLES, { features: [{ targetId: 'T9', value: '特征' }] }))
      .toEqual({ ok: false, reason: 'features 引用了未知目标节点 T9' })
    expect(applyTargetedFacts(TRIPLES, { effects: [{ targetId: 'T1', value: '   ' }] }))
      .toEqual({ ok: false, reason: 'effects 含有空值' })
    const effectsOnly = applyTargetedFacts(TRIPLES, { effects: [{ targetId: 'T1', value: ' 效果 ' }] })
    expect(effectsOnly.ok).toBe(true)
    if (!effectsOnly.ok) return
    expect(effectsOnly.triples.map(item => item.effects)).toEqual([
      ['提高有限空间内的换热效率', '效果'],
      ['进一步提高换热效率'],
    ])
    expect(effectsOnly.triples.map(item => item.features)).toEqual([['夹套内设置螺旋形通道'], ['在通道内设置扰流结构']])
  })
})
