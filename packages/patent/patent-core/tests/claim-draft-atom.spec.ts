import { describe, expect, it } from 'vitest'
import type { DraftedClaim, PipelineState, StageProvider } from '@deepseek-ai/dsh-patent-core'
import { resolveDomain, validateClaims } from '@deepseek-ai/dsh-patent-core'
import { ClaimDraftError, draftClaims } from '../src/claim-draft/index.ts'
import { DraftClaimsHandler } from '../src/atoms/handlers/builtin/draft.ts'

/** 一份可渲染的策略表 JSON。 */
function strategy(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    invention_name: '灌溉装置',
    tech_domain: 'mechanical',
    essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块', anchor_reason: 'exact' }],
    optional_features: [
      { id: 'F2', text: '图像采集模块', anchor: '图像采集模块', anchor_reason: 'exact' },
      { id: 'F3', text: '无线通信模块', anchor: '无线通信模块', anchor_reason: 'exact' },
    ],
    dependent_tree: [
      { number: 2, parent: 1, feature_id: 'F2' },
      { number: 3, parent: [1, 2], feature_id: 'F3' },
    ],
    prior_art_ref: null,
    prior_art_text: '',
    ...overrides,
  })
}

/**
 * 执行 draft-claims。
 * @param raw - 策略表 JSON。
 * @param rawModel - 从权专员输出；省略时不提供 provider。
 * @param extra - 附加状态。
 * @returns 阶段输出。
 */
async function run(
  raw: string,
  rawModel?: string,
  extra: Record<string, unknown> = {},
): Promise<PipelineState> {
  const provider: StageProvider | undefined = rawModel === undefined ? undefined : { callLLM: async () => rawModel }
  return await new DraftClaimsHandler().execute({
    state: { claim_strategy: raw, ...extra },
    ...(provider !== undefined ? { provider } : {}),
  })
}

/**
 * 断言阶段因给定原因降级且不写 claims_draft。
 * @param raw - 策略表 JSON。
 * @param reason - 期望的原因片段。
 */
async function expectDegraded(raw: string, reason: RegExp): Promise<void> {
  const out = await run(raw)
  expect(String(out._error)).toMatch(reason)
  expect(out.claims_draft).toBeUndefined()
}

describe('DraftClaimsHandler', () => {
  it('按策略表渲染多路从权并写入复核上下文', async () => {
    const out = await run(strategy())
    const text = String(out.claims_draft)
    expect(text).toMatch(/^1\. 一种灌溉装置，其特征在于，包括：控制模块。/)
    expect(text).toContain('2. 根据权利要求1所述的灌溉装置，其特征在于，还包括：图像采集模块。')
    expect(text).toContain('3. 根据权利要求1或2所述的灌溉装置，其特征在于，还包括：无线通信模块。')
    expect(String(out.review_context)).toContain('披露分析报告、权利要求与说明书草案需人工复核')
    expect(String(out.review_context)).toContain('【权利要求策略表】')
    expect(String(out.review_context)).toContain('【权利要求草稿】')
    expect(String(out.draft_claims_result)).toContain('"specialist":"skipped"')
    expect(String(out.draft_claims_result)).toContain('"specialist_reason":"未配置 LLM，保留确定性从权"')
  })

  it('名称自带「一种」时不在权项模板里重复', async () => {
    const out = await run(strategy({ invention_name: '一种灌溉装置' }))
    const text = String(out.claims_draft)
    expect(text).toMatch(/^1\. 一种灌溉装置，其特征在于，包括：控制模块。/)
    expect(text).not.toContain('一种一种')
    expect(text).toContain('2. 根据权利要求1所述的灌溉装置，其特征在于，还包括：图像采集模块。')
  })

  it('最接近现有技术编号写进独立权利要求前序部分', async () => {
    const out = await run(strategy({ prior_art_ref: 'D1', prior_art_text: 'D1 一种灌溉装置' }))
    expect(String(out.claims_draft)).toContain('一种灌溉装置，包括：D1 一种灌溉装置；其特征在于，还包括：控制模块。')
  })

  it('项数上限与形式违规否决本轮草稿', async () => {
    const out = await new DraftClaimsHandler().execute({
      state: { claim_strategy: strategy(), max_claims: 1 },
    })
    expect(String(out._error)).toMatch(/claim_count_cap/)
  })

  it('策略表缺失或不可解析即降级', async () => {
    const missing = await new DraftClaimsHandler().execute({ state: {} })
    expect(String(missing._error)).toMatch(/claim_strategy 缺失/)
    await expectDegraded('not json', /state.claim_strategy 不是 JSON 对象/)
    await expectDegraded(JSON.stringify({ essential_features: [] }), /缺少 invention_name/)
    await expectDegraded(JSON.stringify({ invention_name: '装置', essential_features: [] }), /essential_features 为空/)
    await expectDegraded(JSON.stringify({ invention_name: '装置', essential_features: [null] }), /含非对象项/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: '', text: '控制模块' }],
    }), /essential_features 的 id\/text 非法/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: 'x',
    }), /optional_features 不是数组/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [null],
    }), /optional_features 含非对象项/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [{ id: 'F2', text: '' }],
    }), /optional_features 的 id\/text 非法/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [],
      dependent_tree: 'x',
    }), /dependent_tree 不是数组/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [],
      dependent_tree: [null],
    }), /dependent_tree 含非对象项/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [],
      dependent_tree: [{ number: 2, parent: [], feature_id: 'F2' }],
    }), /number\/parent\/feature_id 非法/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [],
      dependent_tree: [{ number: 2, parent: [1, 'x'], feature_id: 'F2' }],
    }), /number\/parent\/feature_id 非法/)
    await expectDegraded(JSON.stringify({
      invention_name: '装置',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [{ id: 'F2', text: '图像采集模块' }],
      dependent_tree: [{ number: 2, parent: 1, feature_id: 'F9' }],
    }), /feature_id F9 不在策略表中/)
  })

  it('非法技术领域退回 general，忽略非字符串的现有技术描述', async () => {
    const out = await run(JSON.stringify({
      invention_name: '装置',
      tech_domain: 'unknown',
      essential_features: [{ id: 'F1', text: '控制模块' }],
      optional_features: [],
      dependent_tree: [],
      prior_art_text: 42,
    }))
    const parsed = JSON.parse(String(out.draft_claims_result)) as Record<string, unknown>
    expect(parsed.strategy).toMatchObject({ essential: ['F1'], optional: [], dependent_tree: [] })
    expect(String(out.claims_draft)).toMatch(/^1\. 一种装置/)
  })

  it('从权专员提示词只带本阶段声明的写作模式', async () => {
    let prompt = ''
    const out = await new DraftClaimsHandler().execute({
      state: { claim_strategy: strategy() },
      provider: {
        callLLM: async (text) => {
          prompt = text
          return JSON.stringify({
            dependents: [{ number: 2, parent: 1, feature_id: 'F2', text: '周期性拍摄' }],
          })
        },
        writingSkillsForStage: stageId => stageId === 'draft_claims'
          ? '<writing_skills><skill id="wp-claim-dependent-layering">从权分层</skill></writing_skills>'
          : '<writing_skills><skill id="wp-claim-utility-model">实用新型</skill></writing_skills>',
      },
    })
    expect(String(out.draft_claims_result)).toContain('"specialist":"applied"')
    expect(prompt).toContain('wp-claim-dependent-layering')
    expect(prompt).not.toContain('wp-claim-utility-model')
  })

  it('从权专员重排/补充从权时独权文本保持确定性渲染', async () => {
    let prompt = ''
    const provider: StageProvider = {
      callLLM: async (text) => {
        prompt = text
        return JSON.stringify({
          dependents: [
            { number: 3, parent: [1, 2], feature_id: 'F3', text: '按灌溉区域分别控制' },
            { number: 2, parent: 1, feature_id: 'F2', text: '周期性拍摄' },
          ],
          notes: '重排从权',
        })
      },
    }
    const out = await new DraftClaimsHandler().execute({
      state: { claim_strategy: strategy(), slop_revision_hint: '删除填充词「进一步地」' },
      provider,
    })
    const text = String(out.claims_draft)
    expect(text).toMatch(/^1\. 一种灌溉装置，其特征在于，包括：控制模块。/)
    expect(text).toContain('2. 根据权利要求1所述的灌溉装置，其特征在于，还包括：周期性拍摄。')
    expect(text).toContain('3. 根据权利要求1或2所述的灌溉装置，其特征在于，还包括：按灌溉区域分别控制。')
    expect(String(out.draft_claims_result)).toContain('"specialist":"applied"')
    const applied = JSON.parse(String(out.draft_claims_result)) as {
      strategy: { dependent_tree: unknown; effective_tree: unknown }
    }
    expect(applied.strategy.dependent_tree).toEqual([
      { number: 2, parent: 1, feature_id: 'F2' },
      { number: 3, parent: [1, 2], feature_id: 'F3' },
    ])
    expect(applied.strategy.effective_tree).toEqual([
      { number: 2, parent: 1, feature_id: 'F2', text: '周期性拍摄。' },
      { number: 3, parent: [1, 2], feature_id: 'F3', text: '按灌溉区域分别控制。' },
    ])
    expect(prompt).toContain('【反套话修订提示】')
    expect(prompt).toContain('进一步地')
  })

  it('可选特征用途与项数上限进入渲染路径', async () => {
    const withKind = await run(strategy({
      optional_features: [
        { id: 'F2', text: '图像采集模块', kind: 'preferred' },
        { id: 'F3', text: '无线通信模块' },
      ],
      dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
    }), JSON.stringify({
      dependents: [{ number: 2, parent: 1, feature_id: 'F2', text: '周期性拍摄' }],
    }))
    expect(String(withKind.claims_draft)).toContain('周期性拍摄。')

    const withoutFeatureId = await run(strategy({
      optional_features: [{ id: 'F2', text: '图像采集模块' }],
      dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
    }), JSON.stringify({
      dependents: [{ number: 2, parent: 1, text: '周期性拍摄。' }],
    }))
    expect(String(withoutFeatureId.draft_claims_result)).toContain('"specialist":"skipped"')
    expect(String(withoutFeatureId.draft_claims_result)).toMatch(/缺少 feature_id/)
    expect(String(withoutFeatureId.claims_draft)).toContain('图像采集模块。')
    expect(String(withoutFeatureId.claims_draft)).not.toContain('周期性拍摄')
    expect(String(withoutFeatureId.draft_claims_result)).not.toContain('effective_tree')

    const withinCap = await run(strategy(), undefined, { max_claims: 3 })
    expect(withinCap._error).toBeUndefined()
  })

  it('调参非法即降级', async () => {
    const out = await run(strategy(), undefined, { temperature: 9 })
    expect(String(out._error)).toMatch(/temperature/)
  })

  it('没有从权时跳过从权专员', async () => {
    const out = await run(strategy({
      optional_features: [],
      dependent_tree: [],
    }), '{"dependents":[]}')
    expect(String(out.draft_claims_result)).toContain('"specialist":"skipped"')
    expect(String(out.draft_claims_result)).toContain('没有从属权利要求')
  })

  it('从权专员调用失败或输出非法时保留确定性从权', async () => {
    const failing = await new DraftClaimsHandler().execute({
      state: { claim_strategy: strategy() },
      provider: { callLLM: async () => { throw new Error('upstream') } },
    })
    expect(String(failing.draft_claims_result)).toContain('从权专员调用失败')

    const cases: Array<[string, RegExp]> = [
      ['not json', /不是 JSON 对象/],
      ['{"dependents":"x"}', /缺少 dependents 数组/],
      ['{"dependents":[null]}', /第 1 项不是对象/],
      ['{"dependents":[{"number":2.5,"parent":1,"text":"x"}]}', /number 不是整数/],
      ['{"dependents":[{"number":2,"parent":[],"text":"x"}]}', /parent 非法/],
      ['{"dependents":[{"number":2,"parent":1,"text":"  "}]}', /缺少 text/],
      ['{"dependents":[{"number":2,"parent":1,"text":"x","feature_id":"F9"}]}', /feature_id 不在可选特征表中/],
      ['{"dependents":[]}', /没有返回任何从权/],
      ['{"dependents":[{"number":2,"parent":1,"text":"x","feature_id":""}]}', /缺少 feature_id/],
      ['{"dependents":[{"number":2,"parent":1,"text":"x","feature_id":1}]}', /缺少 feature_id/],
      ['{"dependents":[{"number":3,"parent":1,"text":"x","feature_id":"F2"}]}', /必须从 2 起连续/],
      ['{"dependents":[{"number":2,"parent":5,"text":"x","feature_id":"F2"}]}', /引用了非在先权 5/],
      ['{"dependents":[{"number":2,"parent":3,"text":"x","feature_id":"F2"}]}', /引用了非在先权 3/],
    ]
    for (const [raw, reason] of cases) {
      const out = await run(strategy(), raw)
      const result = String(out.draft_claims_result)
      expect(result).toContain('"specialist":"skipped"')
      expect(result).toMatch(reason)
      expect(String(out.claims_draft)).toContain('2. 根据权利要求1所述的灌溉装置')
    }
  })

  it('claim_lint 否决时降级且不覆盖已有草稿', async () => {
    const out = await run(strategy({
      optional_features: [{ id: 'F2', text: '所述壳体', anchor: '控制模块' }],
      dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
    }), undefined, { claims_draft: '1. 一种灌溉装置，其特征在于，包括：控制模块。' })
    expect(String(out._error)).toMatch(/claim_lint 否决/)
    expect(out.claims_draft).toBeUndefined()
  })
})

describe('DraftClaimsHandler subject groups', () => {
  it('renders one independent claim per group and keeps deterministic dependents', async () => {
    const raw = JSON.stringify({
      invention_name: '灌溉装置',
      tech_domain: 'mechanical',
      essential_features: [{ id: 'F1', text: '控制模块', anchor: '控制模块' }],
      optional_features: [],
      dependent_tree: [],
      prior_art_ref: null,
      prior_art_text: '',
      subject_groups: [
        {
          subject: 'product',
          claim_name: '一种灌溉装置',
          essential_features: [{ id: 'F1', text: '控制模块' }],
          optional_features: [{ id: 'F2', text: '图像采集模块' }],
          dependent_tree: [{ number: 2, parent: 1, feature_id: 'F2' }],
        },
        {
          subject: 'method',
          claim_name: '一种灌溉装置的灌溉方法',
          essential_features: [{ id: 'F3', text: '无线通信模块' }],
          optional_features: [],
          dependent_tree: [],
        },
      ],
    })
    const out = await run(raw)
    expect(out._error).toBeUndefined()
    const claims = String(out.claims_draft)
    expect(claims).toContain('1. 一种灌溉装置')
    expect(claims).toContain('2. 根据权利要求1所述的')
    expect(claims).toContain('3. 一种灌溉装置的灌溉方法')
  })

  it('degrades when subject_groups is not a non-empty array', async () => {
    await expectDegraded(strategy({ subject_groups: 'product' }), /subject_groups 不是非空数组/)
    await expectDegraded(strategy({ subject_groups: [] }), /subject_groups 不是非空数组/)
  })

  it('degrades when a group is not an object', async () => {
    await expectDegraded(strategy({ subject_groups: ['product'] }), /第 1 项不是对象/)
  })

  it('degrades when a group subject is outside the four categories', async () => {
    await expectDegraded(strategy({
      subject_groups: [{ subject: 'widget', claim_name: '一种灌溉装置', essential_features: [{ id: 'F1', text: '控制模块' }] }],
    }), /subject 非法/)
  })

  it('degrades when a group lacks a claim name', async () => {
    await expectDegraded(strategy({
      subject_groups: [{ subject: 'product', essential_features: [{ id: 'F1', text: '控制模块' }] }],
    }), /缺少 claim_name/)
  })

  it('degrades on a group feature or tree that is not an array', async () => {
    const essential = strategy({
      subject_groups: [{ subject: 'product', claim_name: '一种灌溉装置', essential_features: 'F1' }],
    })
    await expectDegraded(essential, /essential_features 不是数组/)
    const optional = strategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '一种灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块' }],
        optional_features: 'F2',
      }],
    })
    await expectDegraded(optional, /optional_features 不是数组/)
    const tree = strategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '一种灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块' }],
        dependent_tree: 'F2',
      }],
    })
    await expectDegraded(tree, /dependent_tree 不是数组/)
  })

  it('degrades when a group has no essential feature', async () => {
    await expectDegraded(strategy({
      subject_groups: [{ subject: 'product', claim_name: '一种灌溉装置', essential_features: [] }],
    }), /essential_features 为空/)
  })

  it('degrades when a group tree names a feature outside the group', async () => {
    await expectDegraded(strategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '一种灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块' }],
        optional_features: [],
        dependent_tree: [{ number: 2, parent: 1, feature_id: 'F9' }],
      }],
    }), /不在策略表中/)
  })

  it('renders system and use groups and defaults their optional sources', async () => {
    const raw = strategy({
      subject_groups: [
        { subject: 'system', claim_name: '一种灌溉系统', essential_features: [{ id: 'F1', text: '调度模块' }] },
        { subject: 'use', claim_name: '灌溉系统的用途', essential_features: [{ id: 'F4', text: '用于灌溉' }] },
      ],
    })
    const out = await run(raw)
    expect(out._error).toBeUndefined()
    const claims = String(out.claims_draft)
    expect(claims).toContain('1. 一种灌溉系统')
    expect(claims).toContain('2. 一种灌溉系统的用途')
  })

  it('defaults omitted optional features and dependent trees', async () => {
    const withoutSources = await run(strategy({ optional_features: undefined, dependent_tree: undefined }))
    expect(withoutSources._error).toBeUndefined()
    expect(String(withoutSources.claims_draft)).not.toContain('根据权利要求')
  })

  it('renders a group linear chain from its optional features', async () => {
    const raw = strategy({
      subject_groups: [{
        subject: 'product',
        claim_name: '一种灌溉装置',
        essential_features: [{ id: 'F1', text: '控制模块' }],
        optional_features: [{ id: 'F2', text: '图像采集模块' }],
      }],
    })
    const out = await run(raw)
    expect(out._error).toBeUndefined()
    expect(String(out.claims_draft)).toContain('2. 根据权利要求1所述的灌溉装置，其特征在于，还包括：图像采集模块。')
  })
})

describe('validateClaims: 多项从属的引用基础', () => {
  const claim = (number: number, type: DraftedClaim['type'], refersTo?: number | number[]): DraftedClaim => ({
    number,
    type,
    ...(refersTo !== undefined ? { refersTo } : {}),
    text: `${number}. 一种装置。`,
  })

  it('重复父项报 duplicate_reference', () => {
    const violations = validateClaims([claim(1, 'independent'), claim(2, 'dependent', [1, 1])])
    expect(violations.map(violation => violation.rule)).toContain('duplicate_reference')
  })

  it('多项从属引用另一项多项从属报 multiple_dependent_basis', () => {
    const violations = validateClaims([
      claim(1, 'independent'),
      claim(2, 'independent'),
      claim(3, 'dependent', [1, 2]),
      claim(4, 'dependent', [2, 3]),
    ])
    const basis = violations.filter(violation => violation.rule === 'multiple_dependent_basis')
    expect(basis.map(violation => violation.claimNumber)).toEqual([4])
  })

  it('单项从属引用多项从属合法，不报 multiple_dependent_basis', () => {
    const violations = validateClaims([
      claim(1, 'independent'),
      claim(2, 'independent'),
      claim(3, 'dependent', [1, 2]),
      claim(4, 'dependent', 3),
    ])
    expect(violations).toEqual([])
  })
})

describe('resolveDomain', () => {
  it('keeps the earlier domain on a keyword-count tie', () => {
    expect(resolveDomain(undefined, '装置', ['控制模块', '传感器'])).toBe('electrical')
  })

  it('falls back to general without a hint or keyword', () => {
    expect(resolveDomain(undefined, '装置', ['连接关系'])).toBe('general')
  })
})

describe('draftClaims subject group local dependent tree numbering', () => {
  const draftWithLocalNumber = (number: number) => draftClaims({
    invention_name: '灌溉装置',
    subject_groups: [{
      subject: 'product',
      claim_name: '一种灌溉装置',
      technical_features: ['控制模块'],
      dependent_tree: [{ number, parent: 1, text: '还包括过滤网' }],
    }],
  })

  it('rejects a non-integer local claim number', () => {
    expect(() => draftWithLocalNumber(2.5)).toThrow(ClaimDraftError)
    expect(() => draftWithLocalNumber(2.5)).toThrow(/局部编号 2\.5 非法/)
  })

  it('rejects a local claim number below 2', () => {
    expect(() => draftWithLocalNumber(1)).toThrow(ClaimDraftError)
    expect(() => draftWithLocalNumber(1)).toThrow(/局部编号 1 非法（应从 2 开始）/)
  })
})
