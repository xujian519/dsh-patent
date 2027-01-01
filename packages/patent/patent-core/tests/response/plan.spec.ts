import { describe, expect, it } from 'vitest'
import { parseOfficeAction } from '../../src/notice/office-action.ts'
import { buildResponsePlan, detectIndependentClaims, formatResponsePlan } from '../../src/response/plan.ts'

// 逐权项修改对照表取自 Mady domains/workflows/patent/oa_response.go:120-200（MIT，同作者）；
// 偏离项：逐权项出行（上游只按最靠前的权项编号判动作）、修改对象不明时报缺口、无理由时不造骨架。

/** 创造性 + 不清楚的混合通知书。 */
const MIXED = '审查员认为，权利要求1不具备创造性，不符合专利法第22条第3款的规定；'
  + '权利要求2的保护范围不清楚，不符合专利法第26条第4款的规定。'

describe('buildResponsePlan', () => {
  it('逐理由给出策略与必答段落', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), { independentClaims: [1] })
    expect(plan.strategySummary).toBe('创造性→争辩、不清楚→修改')
    expect(plan.sections).toEqual([
      {
        ground: 'inventiveness',
        strategy: 'argument',
        sections: ['最接近的现有技术', '区别技术特征与实际解决的技术问题', '技术启示（非显而易见）'],
      },
      {
        ground: 'clarity',
        strategy: 'amendment',
        sections: ['修改内容与理由', '修改后用语含义唯一确定'],
      },
    ])
  })

  it('修改对照表逐权项出行并按独立/从属取动作', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), { independentClaims: [1] })
    expect(plan.amendmentRows).toEqual([
      {
        claim: 1,
        kind: 'independent',
        ground: 'clarity',
        action: 'clarify',
        basis: '专利法第26条第4款（清楚）',
      },
      {
        claim: 2,
        kind: 'dependent',
        ground: 'clarity',
        action: 'adjust-reference',
        basis: '专利法第26条第4款（清楚）',
      },
    ])
    expect(plan.claimsToAmend).toEqual([1, 2])
    expect(plan.claimsMentioned).toEqual([1, 2])
    expect(plan.gaps).toEqual([])
  })

  it('争辩型理由不产生修改行', () => {
    const plan = buildResponsePlan(parseOfficeAction('权利要求1不具备新颖性，不符合专利法第22条第2款'), {
      independentClaims: [1],
    })
    expect(plan.amendmentRows).toEqual([])
    expect(plan.claimsToAmend).toEqual([])
    expect(plan.claimsMentioned).toEqual([1])
    // 只有争辩型理由时不报"修改对象不明"与"缺独立权利要求"。
    expect(plan.gaps).toEqual([])
  })

  it('未识别到条款时报缺口且不产出段落', () => {
    const plan = buildResponsePlan(parseOfficeAction('本通知书随文送达，请核实。'), { independentClaims: [1] })
    expect(plan.sections).toEqual([])
    expect(plan.amendmentRows).toEqual([])
    expect(plan.strategySummary).toBe('综合答复')
    expect(plan.gaps).toEqual([
      {
        kind: 'no-ground-detected',
        ground: null,
        detail: '通知书未识别到具体驳回条款（rejectionType=other），答复依据须人工判读',
      },
    ])
  })

  it('修改类理由未抽出权项时报缺口而不兜底权利要求1', () => {
    const plan = buildResponsePlan(
      parseOfficeAction('修改超出原说明书和权利要求书记载的范围，不符合专利法第33条的规定。'),
      { independentClaims: [1] },
    )
    expect(plan.amendmentRows).toEqual([])
    expect(plan.gaps).toEqual([
      {
        kind: 'amendment-ground-without-claims',
        ground: 'scope',
        detail: '修改超范围须修改权利要求，但通知书未抽出权项编号，修改对象须人工确认',
      },
    ])
  })

  it('涉及权项中没有独立权利要求时报缺口', () => {
    const plan = buildResponsePlan(parseOfficeAction('权利要求2和权利要求3的保护范围不清楚'), {
      independentClaims: [1],
    })
    expect(plan.claimsToAmend).toEqual([2, 3])
    expect(plan.gaps).toEqual([
      {
        kind: 'independent-claim-absent',
        ground: null,
        detail: '修改类驳回涉及的权项（2、3）中没有独立权利要求被点出，'
          + '修改动作按从属权利要求取值，请确认独立权利要求是否也需要修改',
      },
    ])
  })

  it('未给出独立权利要求编号时全部按从属处理并报缺口', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), { independentClaims: [] })
    expect(plan.amendmentRows.map(row => row.kind)).toEqual(['dependent', 'dependent'])
    expect(plan.gaps.map(gap => gap.kind)).toEqual(['independent-claim-absent'])
  })

  it('多理由命中同一权项时逐理由出行', () => {
    const notice = parseOfficeAction(
      '权利要求1不具备创造性，不符合专利法第22条第3款；权利要求1的保护范围不清楚，不符合专利法第26条第4款。',
    )
    const plan = buildResponsePlan(notice, { independentClaims: [1] })
    expect(plan.amendmentRows.map(row => row.ground)).toEqual(['clarity'])
    expect(plan.sections.map(section => section.ground)).toEqual(['inventiveness', 'clarity'])
  })
})

describe('buildResponsePlan 上一轮权项', () => {
  const PREVIOUS = [
    '1. 一种装置，包括壳体。',
    '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。',
  ].join('\n')

  it('两轮一致时清空修改动作并标注未修改', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), {
      independentClaims: [1],
      previousClaims: PREVIOUS,
      currentClaims: PREVIOUS,
    })
    expect(plan.claimsChanged).toBe(false)
    expect(plan.claimDiff?.changed).toBe(false)
    expect(plan.amendmentRows).toEqual([])
    expect(plan.artifactsMissing).toEqual([])
    expect(formatResponsePlan(plan)).toContain('上一轮与本轮权项一致，本次未修改权利要求。')
  })

  it('上一轮已核实未修改时不再报缺独立权项', () => {
    const plan = buildResponsePlan(parseOfficeAction('权利要求2的保护范围不清楚'), {
      independentClaims: [1],
      previousClaims: PREVIOUS,
      currentClaims: PREVIOUS,
    })
    expect(plan.amendmentRows).toEqual([])
    // 修改动作已被"本轮未修改"清空，缺独立权项的缺口不能残留成自相矛盾的提示。
    expect(plan.gaps).toEqual([])
  })

  it('有变化时在计划里给出真实的修改前后文本', () => {
    const current = PREVIOUS.replace('还包括弹簧', '还包括螺旋弹簧')
    const plan = buildResponsePlan(parseOfficeAction(MIXED), {
      independentClaims: [1],
      previousClaims: PREVIOUS,
      currentClaims: current,
    })
    expect(plan.claimsChanged).toBe(true)
    expect(plan.claimDiff?.amended).toBe(1)
    expect(plan.artifactsMissing).toEqual([])
    const text = formatResponsePlan(plan)
    expect(text).toContain('权利要求 2：修改')
    expect(text).toContain('还包括弹簧')
    expect(text).toContain('还包括螺旋弹簧')
  })

  it('缺上一轮权项时输出 artifacts_missing 且不编造修改事实', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), {
      independentClaims: [1],
      currentClaims: PREVIOUS,
    })
    expect(plan.claimDiff).toBeUndefined()
    expect(plan.artifactsMissing).toEqual(['oa_previous_claims'])
    const text = formatResponsePlan(plan)
    expect(text).toContain('缺少上一轮交付物（oa_previous_claims），修改事实未核对')
    expect(text).not.toContain('上一轮与本轮权项一致')
  })

  it('上一轮无法解析时按缺失处理并报缺口', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), {
      independentClaims: [1],
      previousClaims: '上一轮没有行首编号',
      currentClaims: PREVIOUS,
    })
    expect(plan.claimDiff).toBeUndefined()
    expect(plan.artifactsMissing).toEqual(['oa_previous_claims'])
    expect(plan.gaps.map(gap => gap.kind)).toContain('previous-claims-unparseable')
  })

  it('缺本轮权项时输出 claims 缺失', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), {
      independentClaims: [1],
      previousClaims: PREVIOUS,
    })
    expect(plan.claimDiff).toBeUndefined()
    expect(plan.artifactsMissing).toEqual(['claims'])
    expect(formatResponsePlan(plan)).toContain('本轮权项文本缺失或无法解析')
  })

  it('本轮无法解析时按缺失处理并报缺口', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), {
      independentClaims: [1],
      previousClaims: PREVIOUS,
      currentClaims: '本轮没有行首编号',
    })
    expect(plan.claimDiff).toBeUndefined()
    expect(plan.artifactsMissing).toEqual(['claims'])
    expect(plan.gaps.map(gap => gap.kind)).toContain('current-claims-unparseable')
  })
})

describe('detectIndependentClaims', () => {
  it('按行首编号切分，含引用措辞的条按从属处理', () => {
    const text = [
      '1. 一种过滤装置，包括壳体和滤芯。',
      '2. 根据权利要求1所述的过滤装置，其特征在于所述滤芯含有活性炭。',
      '3. 根据权利要求1或2所述的过滤装置，其特征在于所述壳体为圆柱形。',
      '4. 一种制造过滤装置的方法，包括提供壳体与滤芯的步骤。',
    ].join('\n')
    expect(detectIndependentClaims(text)).toEqual([1, 4])
  })

  it('忽略编号小于 1 的标题', () => {
    expect(detectIndependentClaims('0. 一种装置。\n1. 一种方法。')).toEqual([1])
  })

  it('ignores unsafe claim numbers that cannot be represented exactly', () => {
    expect(detectIndependentClaims('9007199254740992. 一种装置。')).toEqual([])
    expect(detectIndependentClaims('1. 一种装置。\n9007199254740992. 一种方法。')).toEqual([1])
  })

  it('无法切分时不作判定（返回空数组，由缺口提示人工确认）', () => {
    expect(detectIndependentClaims('')).toEqual([])
    expect(detectIndependentClaims('权利要求1不具备创造性。')).toEqual([])
  })

  it('F-PAT-405：2.1 子项与 1）子项不当作新权项，全角编号与真正 10. 权项正常识别', () => {
    const text = [
      '1. 一种装置，包括壳体。',
      '2. 根据权利要求1所述的装置，其特征在于：',
      '2.1 所述壳体为金属；',
      '2.2 所述壳体设置有孔；',
      '1）所述孔为圆孔。',
      '10. 根据权利要求2所述的装置，其特征在于，还包括滤芯。',
      '１１．一种方法，包括步骤。',
    ].join('\n')
    expect(detectIndependentClaims(text)).toEqual([1, 11])
  })

  it('F-PAT-405：裸引用与带前缀的任意一项、之一均判从属', () => {
    const text = [
      '1. 一种装置。',
      '2. 根据权利要求1至1中任意一项所述的装置。',
      '3. 根据权利要求1至2中任何一项所述的装置。',
      '4. 根据权利要求1至3中任一项所述的装置。',
      '5. 根据权利要求1至4之一所述的装置。',
      '6. 根据前述权利要求中任一项所述的装置。',
      '7. 如上述权利要求之一所述的装置。',
      '8. 一种方法。',
    ].join('\n')
    expect(detectIndependentClaims(text)).toEqual([1, 8])
  })

  it('F-PAT-405：超过权项标题上限的编号不进入独立权项或答复计划', () => {
    expect(detectIndependentClaims('10001. 一种装置。\n1e21. 一种方法。')).toEqual([])
    const independent = detectIndependentClaims('1. 一种装置。\n2. 根据前述权利要求中任一项所述的装置。\n3. 一种方法。')
    expect(independent).toEqual([1, 3])
    const plan = buildResponsePlan(
      parseOfficeAction('权利要求2的保护范围不清楚，不符合专利法第26条第4款的规定。'),
      { independentClaims: independent },
    )
    expect(plan.amendmentRows).toEqual([
      expect.objectContaining({ claim: 2, kind: 'dependent', action: 'adjust-reference' }),
    ])
  })

  it('F-PAT-405 复核：依据、同与 en dash 引用判为从属', () => {
    const text = [
      '1. 一种装置。',
      '2. 依据权利要求1所述的装置。',
      '3. 依据前述权利要求中任一项所述的装置。',
      '4. 同权利要求1所述的装置。',
      '5. 根据权利要求1–2所述的装置。',
      '6. 一种方法。',
    ].join('\n')
    expect(detectIndependentClaims(text)).toEqual([1, 6])
  })
})

describe('formatResponsePlan', () => {
  it('渲染策略摘要、必答段落、逐权项修改对照与修改权项', () => {
    const plan = buildResponsePlan(parseOfficeAction(MIXED), { independentClaims: [1] })
    const text = formatResponsePlan(plan)
    expect(text).toContain('【答复计划（机器骨架；逐项落实，不作法律结论）】')
    expect(text).toContain('策略摘要：创造性→争辩、不清楚→修改')
    expect(text).toContain('- 创造性（争辩）：最接近的现有技术；区别技术特征与实际解决的技术问题；技术启示（非显而易见）')
    expect(text).toContain('- 权利要求1（独立）：澄清限定（依据：专利法第26条第4款（清楚））')
    expect(text).toContain('- 权利要求2（从属）：从属引用调整')
    expect(text).toContain('拟修改权项：1、2')
  })

  it('无驳回理由时明示段落须人工判读并带缺口', () => {
    const plan = buildResponsePlan(parseOfficeAction('本通知书随文送达，请核实。'), { independentClaims: [1] })
    const text = formatResponsePlan(plan)
    expect(text).toContain('- （未识别到具体驳回条款，段落须人工判读）')
    expect(text).toContain('缺口（须人工确认）：')
  })
})
