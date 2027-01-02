import { describe, expect, it } from 'vitest'
import type { PipelineState, StageProvider } from '@deepseek-ai/dsh-patent-core'
import { ClaimStrategyHandler } from '../src/atoms/handlers/builtin/claim-strategy.ts'
import { approvalCaseId } from '../src/figure/approval.ts'
import { buildInsightConfirmationPayload } from '../src/pfie/insight-confirmation.ts'

const SOURCE = '一种灌溉装置，包括控制模块、图像采集模块和无线通信模块。'
const NOVELTY = 'D1 公开了一种灌溉装置，区别特征为图像采集模块。'
const PRIOR_ART = [{ title: 'CN123456A 一种灌溉装置', snippet: '土壤湿度传感器' }]

/** 一份可复核的模型输出；`overrides` 覆写顶层字段。 */
function modelStrategy(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块', source_feature_id: 'f1' }],
    optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '图像采集模块', kind: 'preferred' }],
    dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
    prior_art_ref: null,
    ...overrides,
  })
}

/**
 * 执行 claim-strategy。
 * @param state - 附加状态。
 * @param raw - 模型输出；省略时不提供 provider（confirmed 路径）。
 * @returns 阶段输出。
 */
async function run(state: Record<string, unknown>, raw?: string): Promise<PipelineState> {
  const provider: StageProvider | undefined = raw === undefined ? undefined : { callLLM: async () => raw }
  return await new ClaimStrategyHandler().execute({
    state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART, ...state },
    ...(provider !== undefined ? { provider } : {}),
  })
}

/**
 * 断言阶段因给定原因降级。
 * @param state - 附加状态。
 * @param raw - 模型输出。
 * @param reason - 期望的原因片段。
 */
async function expectDegraded(state: Record<string, unknown>, raw: string, reason: RegExp): Promise<void> {
  const out = await run(state, raw)
  expect(String(out._error)).toMatch(reason)
  expect(out.claim_strategy).toBeUndefined()
}

describe('ClaimStrategyHandler', () => {
  it('把模型决策固化为带锚点与从权树的策略表', async () => {
    const out = await run({ title: '灌溉装置', tech_domain: 'mechanical' }, modelStrategy({ prior_art_ref: 'D1' }))
    const strategy = JSON.parse(String(out.claim_strategy)) as Record<string, unknown>
    expect(strategy).toMatchObject({
      invention_name: '灌溉装置',
      tech_domain: 'mechanical',
      prior_art_ref: 'D1',
    })
    expect((strategy.essential_features as unknown[]).length).toBe(1)
    expect((strategy.optional_features as unknown[]).length).toBe(1)
    expect(strategy.dependent_tree).toEqual([{ number: 2, parent: 1, feature_id: 'F2' }])
    expect(String(out.claim_strategy_report)).toContain('权利要求2 → 引用1（F2）')
    expect(String(out.claim_strategy_report)).toContain('最接近现有技术：D1')
    // 下游读独立键；它与策略表里的领域一致，且不与输入键同名。
    expect(out.resolved_tech_domain).toBe('mechanical')
  })

  it('提示词点名每个特征项的字段,不只依赖响应 schema', async () => {
    let prompt = ''
    const provider: StageProvider = {
      callLLM: async (text) => {
        prompt = text
        return modelStrategy()
      },
    }
    await new ClaimStrategyHandler().execute({
      state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART },
      provider,
    })
    expect(prompt).toContain('必须含 id（如 F1、F2，全表唯一）、text、anchor')
    expect(prompt).toContain('feature_id 必须引用上面给出的 id')
  })

  it('从权编号与引用写成数字字符串时仍可解析', async () => {
    const out = await run({}, JSON.stringify({
      essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '图像采集模块' }],
      dependent_tree: [{ number: '2', parent: '1', feature_id: 'F2' }],
      prior_art_ref: null,
    }))
    const strategy = JSON.parse(String(out.claim_strategy)) as { dependent_tree: unknown[] }
    expect(strategy.dependent_tree).toEqual([{ number: 2, parent: 1, feature_id: 'F2' }])
  })

  it('没有从权树时按可选特征顺序生成线性链', async () => {
    const out = await run({
      source_text: '一种装置，包括控制模块和图像采集模块。',
    }, JSON.stringify({
      essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      optional_features: [
        { id: 'F2', text: '图像采集模块', anchor: '图像采集模块' },
        { id: 'F3', text: '无线通信模块', anchor: '一种装置' },
      ],
      prior_art_ref: null,
    }))
    const strategy = JSON.parse(String(out.claim_strategy)) as { dependent_tree: unknown[] }
    expect(strategy.dependent_tree).toEqual([
      { number: 2, parent: 1, feature_id: 'F2' },
      { number: 3, parent: 2, feature_id: 'F3' },
    ])
  })

  it('父项数组表示择一引用', async () => {
    const out = await run({}, modelStrategy({
      dependent_tree: [{ number: 2, parent: [1], feature_id: 'F2' }],
    }))
    const strategy = JSON.parse(String(out.claim_strategy)) as { dependent_tree: unknown[] }
    expect(strategy.dependent_tree).toEqual([{ number: 2, parent: [1], feature_id: 'F2' }])
    expect(String(out.claim_strategy_report)).toContain('权利要求2 → 引用1（F2）')
  })

  it('调用方 confirmed_features 存在时按同一校验读取且不调用模型', async () => {
    const confirmed = {
      essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '图像采集模块' }],
      dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
    }
    const out = await run({ confirmed_features: confirmed })
    expect(String(out.claim_strategy)).toContain('"F1"')
    expect(out._error).toBeUndefined()
  })

  it('confirmed_features 也接受 JSON 字符串', async () => {
    const out = await run({
      title: '灌溉装置',
      confirmed_features: JSON.stringify({
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      }),
    })
    const strategy = JSON.parse(String(out.claim_strategy)) as Record<string, unknown>
    expect(strategy.invention_name).toBe('灌溉装置')
    expect(strategy.dependent_tree).toEqual([])
  })

  it('confirmed_features 类型或 JSON 非法即降级', async () => {
    const wrongType = await run({ confirmed_features: 42 })
    expect(String(wrongType._error)).toMatch(/既不是对象也不是 JSON 字符串/)
    const badJson = await run({ confirmed_features: '{oops' })
    expect(String(badJson._error)).toMatch(/不是 JSON 对象/)
  })

  it('把权项上限写进提示词，约束从权树规模', async () => {
    let prompt = ''
    const provider: StageProvider = {
      callLLM: async (text) => {
        prompt = text
        return modelStrategy()
      },
    }
    const out = await new ClaimStrategyHandler().execute({
      state: {
        source_text: SOURCE,
        novelty_conclusion: NOVELTY,
        prior_art: PRIOR_ART,
        max_claims: 3,
      },
      provider,
    })
    expect(prompt).toContain('权项上限为 3 项')
    expect(prompt).toContain('至多 2 项从权')
    expect(out.resolved_tech_domain).toBeDefined()
  })

  it('标题与领域：显式标题优先，过长首行退回技术方案，领域从状态读取', async () => {
    const titled = await run({
      title: '灌溉装置',
      tech_domain: 'software',
      confirmed_features: {
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      },
    })
    const titledStrategy = JSON.parse(String(titled.claim_strategy)) as Record<string, unknown>
    expect(titledStrategy.invention_name).toBe('灌溉装置')
    expect(titledStrategy.tech_domain).toBe('software')
    expect(titled.resolved_tech_domain).toBe('software')

    const long = await run({
      source_text: '这是一个非常长的技术交底书首行标题用于测试退回兜底名称'.repeat(2),
      confirmed_features: {
        essential_features: [{
          id: 'F1',
          text: '控制模块',
          anchor: '这是一个非常长的技术交底书首行标题用于测试退回兜底名称',
        }],
      },
    })
    const longStrategy = JSON.parse(String(long.claim_strategy)) as Record<string, unknown>
    expect(longStrategy.invention_name).toBe('技术方案')
  })

  it('多行交底书取首行作为发明名称', async () => {
    const out = await run({
      source_text: '灌溉控制方法\n控制模块根据土壤湿度生成灌溉策略。',
      confirmed_features: {
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      },
    })
    const strategy = JSON.parse(String(out.claim_strategy)) as Record<string, unknown>
    expect(strategy.invention_name).toBe('灌溉控制方法')
  })

  it('缺少交底书原文即降级', async () => {
    const out = await new ClaimStrategyHandler().execute({ state: { source_text: '   ' } })
    expect(String(out._error)).toMatch(/state.source_text 缺失/)
  })

  it('调参非法、无 LLM、模型失败或非 JSON 均降级', async () => {
    const tuned = await run({ temperature: 9 }, modelStrategy())
    expect(String(tuned._error)).toMatch(/temperature/)
    const noLlm = await new ClaimStrategyHandler().execute({ state: { source_text: SOURCE }, provider: {} })
    expect(String(noLlm._error)).toMatch(/未配置 LLM/)
    const failing = await new ClaimStrategyHandler().execute({
      state: { source_text: SOURCE },
      provider: { callLLM: async () => { throw new Error('upstream') } },
    })
    expect(String(failing._error)).toMatch(/LLM 调用失败/)
    await expectDegraded({}, 'not json', /模型输出不是 JSON 对象/)
  })

  it('必要特征为空、数组/字段类型非法均降级', async () => {
    await expectDegraded({}, modelStrategy({ essential_features: [] }), /essential_features 为空/)
    await expectDegraded({}, modelStrategy({ essential_features: 'x' }), /essential_features 不是数组/)
    await expectDegraded({}, modelStrategy({ essential_features: [null] }), /第 1 项不是对象/)
    await expectDegraded({}, modelStrategy({ essential_features: [{ text: '控制模块', anchor: '控制模块' }] }), /缺少非空 id/)
    await expectDegraded({}, modelStrategy({ essential_features: [{ id: 'F1', anchor: '控制模块' }] }), /缺少非空 text/)
    await expectDegraded({}, modelStrategy({ essential_features: [{ id: 'F1', text: '控制模块' }] }), /缺少非空 anchor/)
    await expectDegraded({}, modelStrategy({ optional_features: 'x' }), /optional_features 不是数组/)
    await expectDegraded({}, modelStrategy({ optional_features: [null] }), /optional_features 第 1 项不是对象/)
    await expectDegraded({}, modelStrategy({
      optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '图像采集模块', kind: 'other' }],
    }), /kind 不是 fallback\/preferred\/range/)
  })

  it('特征编号重复即降级', async () => {
    await expectDegraded({}, modelStrategy({
      essential_features: [
        { id: 'F1', text: '控制模块', anchor: '控制模块' },
        { id: 'F1', text: '图像采集模块', anchor: '图像采集模块' },
      ],
    }), /特征编号重复：F1/)
    await expectDegraded({}, modelStrategy({
      optional_features: [{ id: 'F1', text: '图像采集模块', anchor: '图像采集模块' }],
    }), /特征编号重复：F1/)
  })

  it('锚点为空或未命中原文即降级', async () => {
    await expectDegraded({}, modelStrategy({
      essential_features: [{ id: 'F1', text: '控制模块', anchor: '未公开的特征' }],
    }), /必要特征 F1 摘录未在交底书原文中命中/)
    await expectDegraded({}, modelStrategy({
      optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '未公开的特征' }],
    }), /可选特征 F2 摘录未在交底书原文中命中/)
  })

  it('PFIE 四元组与特征数组分别作为模型参考输入', async () => {
    const prompts: string[] = []
    const capture = async (state: Record<string, unknown>, raw = modelStrategy()): Promise<PipelineState> =>
      await new ClaimStrategyHandler().execute({
        state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART, ...state },
        provider: {
          callLLM: async (prompt) => {
            prompts.push(prompt)
            return raw
          },
        },
      })

    const withTriples = await capture({
      pfe_triples: [{ id: 'T1', problem: '加热不均', features: ['螺旋通道'], effects: ['均匀加热'] }],
      features: ['不应进入提示词的特性数组'],
    })
    expect(withTriples._error).toBeUndefined()
    expect(String(withTriples.claim_strategy)).toContain('"F1"')
    expect(prompts[0]).toContain('【PFIE 参考】')
    expect(prompts[0]).toContain('\\"problem\\": \\"加热不均\\"')
    expect(prompts[0]).not.toContain('不应进入提示词的特性数组')

    const withFeatures = await capture({ features: ['特有四元组外特征'] })
    expect(withFeatures._error).toBeUndefined()
    expect(String(withFeatures.claim_strategy)).toContain('"F1"')
    expect(prompts[1]).toContain('【PFIE 参考】')
    expect(prompts[1]).toContain('特有四元组外特征')
    expect(prompts[1]).not.toContain('\\"problem\\"')

    const optionalSourceId = await capture({}, modelStrategy({
      optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '图像采集模块', source_feature_id: 'f2' }],
    }))
    expect(String(optionalSourceId.claim_strategy)).toContain('"source_feature_id":"f2"')
  })

  it('从权树结构非法即降级', async () => {
    const tree = (value: unknown): string => modelStrategy({ dependent_tree: value })
    await expectDegraded({}, tree('x'), /dependent_tree 不是数组/)
    await expectDegraded({}, tree([null]), /第 1 项不是对象/)
    await expectDegraded({}, tree([{ number: 2.5, parent: 1, feature_id: 'F2' }]), /number 不是整数/)
    await expectDegraded({}, tree([{ number: null, parent: 1, feature_id: 'F2' }]), /number 不是整数/)
    await expectDegraded({}, tree([{ number: 2, parent: [], feature_id: 'F2' }]), /parent 非法/)
    await expectDegraded({}, tree([{ number: 2, parent: null, feature_id: 'F2' }]), /parent 非法/)
    await expectDegraded({}, tree([{ number: 2, parent: [1, 'x'], feature_id: 'F2' }]), /parent 非法/)
    await expectDegraded({}, tree([{ number: 2, parent: 1 }]), /缺少 feature_id/)
    await expectDegraded({}, tree([{ number: 1, parent: 1, feature_id: 'F2' }]), /从权编号 1 小于 2/)
    await expectDegraded({}, tree([
      { number: 2, parent: 1, feature_id: 'F2' },
      { number: 2, parent: 1, feature_id: 'F2' },
    ]), /从权编号重复：2/)
    await expectDegraded({}, tree([{ number: 2, parent: 1, feature_id: 'F9' }]), /feature_id F9 不在 optional_features/)
    await expectDegraded({}, tree([{ number: 2, parent: 2, feature_id: 'F2' }]), /引用了自身/)
    await expectDegraded({}, tree([{ number: 2, parent: 3, feature_id: 'F2' }]), /引用了在后的权 3/)
    await expectDegraded({}, tree([
      { number: 4, parent: 3, feature_id: 'F2' },
      { number: 2, parent: 1, feature_id: 'F2' },
    ]), /引用了不存在的权 3/)
  })

  it('把「无单篇覆盖」按未点名处理，不降级整条链', async () => {
    const out = await run({}, modelStrategy({ prior_art_ref: '无单篇覆盖' }))
    expect(out._error).toBeUndefined()
    const strategy = JSON.parse(String(out.claim_strategy)) as Record<string, unknown>
    expect(strategy.prior_art_ref).toBeNull()
    expect(strategy.prior_art_normalized).toBe('无单篇覆盖')
    expect(String(out.claim_strategy_report)).toContain('按未点名处理（null）')
  })

  it('按构词识别其他无引用说法，同时保留以「无」开头的真实标题', async () => {
    const absent = await run({}, modelStrategy({ prior_art_ref: '无任何单篇文献能够覆盖' }))
    expect(absent._error).toBeUndefined()
    const absentStrategy = JSON.parse(String(absent.claim_strategy)) as Record<string, unknown>
    expect(absentStrategy['prior_art_ref']).toBeNull()
    const titled = await run(
      { novelty_conclusion: '最接近的现有技术为无线通信文献管理方法' },
      modelStrategy({ prior_art_ref: '无线通信文献管理方法' }),
    )
    expect(titled._error).toBeUndefined()
    const titledStrategy = JSON.parse(String(titled.claim_strategy)) as Record<string, unknown>
    expect(titledStrategy['prior_art_ref']).toBe('无线通信文献管理方法')
    const compound = await run(
      { novelty_conclusion: '最接近的现有技术为无覆盖层导电膜' },
      modelStrategy({ prior_art_ref: '无覆盖层导电膜' }),
    )
    expect(compound._error).toBeUndefined()
    const compoundStrategy = JSON.parse(String(compound.claim_strategy)) as Record<string, unknown>
    expect(compoundStrategy['prior_art_ref']).toBe('无覆盖层导电膜')
  })

  it('prior_art_ref 只接受结论或已过滤文献中出现的编号', async () => {
    const strategy = (ref: unknown): string => modelStrategy({ prior_art_ref: ref })
    await expectDegraded({}, strategy(1), /既不是字符串也不是 null/)
    await expectDegraded({}, strategy('D9'), /不得编造文献编号/)
    await expectDegraded({ novelty_conclusion: 'D10 公开了' }, strategy('D1'), /不得编造文献编号/)

    const fromNovelty = await run({}, strategy('D1'))
    expect(String(fromNovelty.claim_strategy)).toContain('"prior_art_ref":"D1"')

    const fromPriorArt = await run({ novelty_conclusion: '' }, strategy('CN123456A'))
    const parsed = JSON.parse(String(fromPriorArt.claim_strategy)) as Record<string, unknown>
    expect(parsed.prior_art_text).toBe('CN123456A 一种灌溉装置')

    const withNonObjectEntry = await run({
      prior_art: [null, { title: 'CN123456A 一种灌溉装置' }],
    }, strategy('CN123456A'))
    const nonObjectParsed = JSON.parse(String(withNonObjectEntry.claim_strategy)) as Record<string, unknown>
    expect(nonObjectParsed.prior_art_text).toBe('CN123456A 一种灌溉装置')
  })

  it('从权编号必须从 2 起连续，空树保持为空', async () => {
    await expectDegraded({}, modelStrategy({
      dependent_tree: [
        { number: 2, parent: 1, feature_id: 'F2' },
        { number: 4, parent: 2, feature_id: 'F2' },
      ],
    }), /必须从 2 起连续/)
    const empty = await run({}, modelStrategy({ optional_features: [], dependent_tree: [] }))
    const parsed = JSON.parse(String(empty.claim_strategy)) as { dependent_tree: unknown[] }
    expect(parsed.dependent_tree).toEqual([])
  })

  it('已声明阶段的写作模式进入提示词，未声明的不进入', async () => {
    let prompt = ''
    const declared = '<writing_skills><skill id="wp-claim-software-trio">软件三件套</skill><skill id="wp-claim-dependent-layering">从权分层</skill></writing_skills>'
    const provider: StageProvider = {
      callLLM: async (text) => {
        prompt = text
        return modelStrategy()
      },
      writingSkillsForStage: stageId => stageId === 'claim_strategy'
        ? declared
        : '<writing_skills><skill id="wp-claim-utility-model">实用新型</skill></writing_skills>',
    }
    const out = await new ClaimStrategyHandler().execute({
      state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART },
      provider,
    })
    expect(out._error).toBeUndefined()
    expect(prompt).toContain('wp-claim-software-trio')
    expect(prompt).toContain('wp-claim-dependent-layering')
    expect(prompt).not.toContain('wp-claim-utility-model')

    prompt = ''
    await new ClaimStrategyHandler().execute({
      state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART },
      provider: {
        callLLM: async (text) => {
          prompt = text
          return modelStrategy()
        },
        writingSkillsForStage: () => '   ',
      },
    })
    expect(prompt).not.toContain('本阶段写作模式')
    expect(prompt).not.toContain('writing_skills')
  })

  it('null 现有技术编号写成 null 且不渲染现有技术描述', async () => {
    const out = await run({}, modelStrategy({ prior_art_ref: null }))
    const parsed = JSON.parse(String(out.claim_strategy)) as Record<string, unknown>
    expect(parsed.prior_art_ref).toBeNull()
    expect(parsed.prior_art_text).toBe('')
    expect(String(out.claim_strategy_report)).toContain('未点名')
  })

  it('PFIE 层级读数进入报告，多组顶层附单一性提示', async () => {
    const report = (roots: number, maxDepth: number) =>
      JSON.stringify({ passed: true, roots, maxDepth, violations: [] })
    const single = await run({ pfe_consistency_report: report(1, 2) }, modelStrategy())
    expect(String(single.claim_strategy_report)).toContain('PFIE 层级：顶层构思 1 组，最长链 2 层')
    expect(String(single.claim_strategy_report)).not.toContain('单一性提示')

    const multi = await run({ pfe_consistency_report: report(2, 3) }, modelStrategy())
    expect(String(multi.claim_strategy_report)).toContain('PFIE 层级：顶层构思 2 组，最长链 3 层')
    expect(String(multi.claim_strategy_report)).toContain('单一性提示：顶层构思多于一组')
  })

  it('单层或未跑 consistency 时不渲染层级段', async () => {
    const flat = await run(
      { pfe_consistency_report: JSON.stringify({ passed: true, roots: 2, maxDepth: 1, violations: [] }) },
      modelStrategy(),
    )
    expect(String(flat.claim_strategy_report)).not.toContain('PFIE 层级')

    const noReport = await run({}, modelStrategy())
    expect(String(noReport.claim_strategy_report)).not.toContain('PFIE 层级')
  })

  it('层级读数不可读时退回无层级，不降级', async () => {
    for (const raw of ['not json', '{}', '[]', '{"roots":0,"maxDepth":2}', '{"roots":"2","maxDepth":2}', '   ']) {
      const out = await run({ pfe_consistency_report: raw }, modelStrategy())
      expect(out._error).toBeUndefined()
      expect(String(out.claim_strategy_report)).not.toContain('PFIE 层级')
    }
  })

  it('提示词点名 parentId 的层级分层与单一性规则', async () => {
    let prompt = ''
    await new ClaimStrategyHandler().execute({
      state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART },
      provider: {
        callLLM: async (text) => {
          prompt = text
          return modelStrategy()
        },
      },
    })
    expect(prompt).toContain('带 parentId 时表示它是该上位条目的下位拆解')
    expect(prompt).toContain('每一个顶层条目（无 parentId）')
    expect(prompt).toContain('先判断它们是否共享同一特定技术特征（第31条第1款）')
  })

  it('未确认节点的发明认知被剔除，已确认节点保留', async () => {
    const triples = [
      { id: 'T1', problem: '加热不均', insight: '螺旋流道组织介质流动', features: ['螺旋通道'], effects: ['均匀加热'] },
      { id: 'T2', problem: '清洗不便', insight: '可拆内芯便于清洗', features: ['可拆内芯'], effects: ['便于清洗'] },
    ]
    const built = buildInsightConfirmationPayload({ triples, sourceText: SOURCE, unitIds: ['T1'] })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const receipt = {
      version: 1 as const,
      caseId: approvalCaseId('case-1'),
      decision: 'approved' as const,
      reviewer: 'user',
      reviewedAt: '2027-01-02T00:00:00.000Z',
      issuer: 'dsh-host',
      ...built.value,
    }
    let prompt = ''
    const out = await new ClaimStrategyHandler().execute({
      state: {
        source_text: SOURCE,
        novelty_conclusion: NOVELTY,
        prior_art: PRIOR_ART,
        pfe_triples: triples,
        insight_confirmations: [receipt],
      },
      provider: {
        callLLM: async (text) => {
          prompt = text
          return modelStrategy()
        },
      },
    })
    expect(out._error).toBeUndefined()
    expect(prompt).toContain('螺旋流道组织介质流动')
    expect(prompt).not.toContain('可拆内芯便于清洗')
    expect(prompt).toContain('只有已确认的发明认知可视为发明人陈述')
    let unconfirmedPrompt = ''
    await new ClaimStrategyHandler().execute({
      state: { source_text: SOURCE, novelty_conclusion: NOVELTY, prior_art: PRIOR_ART, pfe_triples: triples },
      provider: {
        callLLM: async (text) => {
          unconfirmedPrompt = text
          return modelStrategy()
        },
      },
    })
    expect(unconfirmedPrompt).not.toContain('螺旋流道组织介质流动')
    expect(unconfirmedPrompt).not.toContain('可拆内芯便于清洗')
    expect(unconfirmedPrompt).toContain('加热不均')
    let malformedPrompt = ''
    await new ClaimStrategyHandler().execute({
      state: {
        source_text: SOURCE,
        novelty_conclusion: NOVELTY,
        prior_art: PRIOR_ART,
        pfe_triples: [{ id: 'T1', problem: '', insight: '泄漏的发明认知' }],
        features: ['回退特征'],
      },
      provider: {
        callLLM: async (text) => {
          malformedPrompt = text
          return modelStrategy()
        },
      },
    })
    expect(malformedPrompt).not.toContain('泄漏的发明认知')
    expect(malformedPrompt).toContain('回退特征')
  })
})

/** 一组多保护客体的模型输出。 */
function groupStrategy(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    subject_groups: [
      {
        subject: 'product',
        claim_name: '一种灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
        optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '图像采集模块', kind: 'preferred' }],
        dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
      },
      {
        subject: 'method',
        claim_name: '一种灌溉装置的灌溉方法',
        essential_features: [{ id: 'F3', text: '无线通信模块', anchor: '无线通信模块' }],
        optional_features: [],
        dependent_tree: [],
      },
    ],
    prior_art_ref: null,
    ...overrides,
  })
}

describe('ClaimStrategyHandler subject groups', () => {
  it('records one group per protection subject and reports them', async () => {
    const out = await run({ title: '灌溉装置' }, groupStrategy())
    const strategy = JSON.parse(String(out.claim_strategy)) as Record<string, unknown>
    const groups = strategy.subject_groups as Array<Record<string, unknown>>
    expect(groups).toHaveLength(2)
    expect(groups.map(group => group.subject)).toEqual(['product', 'method'])
    expect(groups[1]?.claim_name).toBe('一种灌溉装置的灌溉方法')
    expect(String(out.claim_strategy_report)).toContain('保护客体 2 组')
    expect(String(out.claim_strategy_report)).toContain('method「一种灌溉装置的灌溉方法」')
  })

  it('rejects an unknown protection subject', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{
        subject: 'widget',
        claim_name: '一种灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      }],
    }), /subject/)
  })

  it('rejects a feature id reused across groups', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [
        {
          subject: 'product',
          claim_name: '一种灌溉装置',
          essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
          optional_features: [],
          dependent_tree: [],
        },
        {
          subject: 'method',
          claim_name: '一种灌溉方法',
          essential_features: [{ id: 'F1', text: '无线通信模块', anchor: '无线通信模块' }],
          optional_features: [],
          dependent_tree: [],
        },
      ],
    }), /特征编号重复/)
  })

  it('normalizes Chinese and device subject labels', async () => {
    const out = await run({ title: '灌溉装置' }, groupStrategy({
      subject_groups: [
        { subject: '产品', claim_name: '灌溉装置', essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }] },
        { subject: 'process', claim_name: '灌溉装置的灌溉方法', essential_features: [{ id: 'F3', text: '无线通信模块', anchor: '无线通信模块' }] },
      ],
    }))
    const strategy = JSON.parse(String(out.claim_strategy)) as { subject_groups: Array<{ subject: string }> }
    expect(strategy.subject_groups.map(group => group.subject)).toEqual(['product', 'method'])
  })

  it('rejects a group that is not an object', async () => {
    await expectDegraded({}, groupStrategy({ subject_groups: ['product'] }), /不是对象/)
  })

  it('rejects a non-string protection subject', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{ subject: 5, claim_name: '灌溉装置', essential_features: [] }],
    }), /不是 product/)
  })

  it('rejects a group without a claim name', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{
        subject: 'product',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      }],
    }), /缺少非空 claim_name/)
  })

  it('rejects a group whose feature list is not an array', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{ subject: 'product', claim_name: '灌溉装置', essential_features: 'F1' }],
    }), /essential_features 不是数组/)
  })

  it('rejects a group with no essential feature', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{ subject: 'product', claim_name: '灌溉装置', essential_features: [] }],
    }), /essential_features 为空/)
  })

  it('rejects a group whose optional feature list is invalid', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
        optional_features: 'F2',
      }],
    }), /optional_features 不是数组/)
  })

  it('rejects a group whose dependent tree is invalid', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
        dependent_tree: 'F2',
      }],
    }), /dependent_tree 不是数组/)
  })

  it('rejects a group whose optional anchor misses the disclosure', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
        optional_features: [{ id: 'F2', text: '图像采集模块', anchor: '不存在的原文' }],
      }],
    }), /可选特征 F2 摘录未在交底书原文中命中/)
  })

  it('rejects a group tree that references a missing optional feature', async () => {
    await expectDegraded({}, groupStrategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
        optional_features: [],
        dependent_tree: [{ number: 2, parent: 1, feature_id: 'F9' }],
      }],
    }), /不在 optional_features 中/)
  })
})
