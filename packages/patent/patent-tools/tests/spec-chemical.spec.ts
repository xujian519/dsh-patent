import { describe, expect, it } from 'vitest'
import { checkChemicalClaimSubjectMatter, checkChemicalDisclosure } from '../src/tool/spec-chemical.ts'

/** Wrap a claim body as claim 1. */
function claim(body: string): string {
  return `1. ${body}`
}

/** The rule ids a violation list reports. */
function rulesOf(violations: Array<{ rule: string }>): string[] {
  return violations.map(violation => violation.rule)
}

describe('checkChemicalClaimSubjectMatter', () => {
  it('非化学域、缺权项、空白权项与取不到主题的权项都不检查', () => {
    expect(checkChemicalClaimSubjectMatter(claim('一种药物组合物'), 'software')).toEqual([])
    expect(checkChemicalClaimSubjectMatter(undefined, 'chemical')).toEqual([])
    expect(checkChemicalClaimSubjectMatter('   ', 'chemical')).toEqual([])
    expect(checkChemicalClaimSubjectMatter('1. ，其特征在于，向患者给药。', 'chemical')).toEqual([])
  })

  it('治疗/诊断方法主题报 error，未写「一种」的权项同样检查', () => {
    const violations = checkChemicalClaimSubjectMatter(claim('一种治疗糖尿病的方法，其特征在于，向患者给予化合物 A。'), 'chemical')
    expect(rulesOf(violations)).toEqual(['chem_medical_use_method'])
    expect(violations[0]?.severity).toBe('error')
    expect(violations[0]?.message).toContain('第二十五条第一款第三项')

    const withoutYizhong = checkChemicalClaimSubjectMatter(claim('治疗糖尿病的方法，其特征在于，向患者给予化合物 A。'), 'chemical')
    expect(rulesOf(withoutYizhong)).toEqual(['chem_medical_use_method'])
  })

  it('制备/制造/合成治疗用药物的方法不是疾病治疗方法', () => {
    const prepared = checkChemicalClaimSubjectMatter(
      claim('一种制备治疗糖尿病的药物的方法，其特征在于，将化合物 A 与辅料混合。'),
      'chemical',
    )
    expect(rulesOf(prepared)).not.toContain('chem_medical_use_method')

    const synthesized = checkChemicalClaimSubjectMatter(
      claim('一种合成治疗肿瘤药物的方法，其特征在于，在碱性条件下反应。'),
      'chemical',
    )
    expect(rulesOf(synthesized)).not.toContain('chem_medical_use_method')
  })

  it('用途权项未写成制备药物用途时报 warning，Swiss 型不报', () => {
    const bare = checkChemicalClaimSubjectMatter(claim('一种化合物 A 在治疗糖尿病中的用途，其特征在于，口服给药。'), 'chemical')
    expect(rulesOf(bare)).toContain('chem_second_use_form')

    const swiss = checkChemicalClaimSubjectMatter(claim('一种化合物 A 在制备治疗糖尿病的药物中的用途，其特征在于，所述药物为片剂。'), 'chemical')
    expect(rulesOf(swiss)).not.toContain('chem_second_use_form')
  })

  it('独立权项中的相对表述报 warning', () => {
    const violations = checkChemicalClaimSubjectMatter(claim('一种催化剂，其特征在于，反应温度为较高的 80 ℃。'), 'chemical')
    expect(rulesOf(violations)).toEqual(['chem_relative_term'])
    expect(violations[0]?.message).toContain('较高')
  })

  it('马库什「任选取代」未限定取代基时报 warning，给出「选自」后不报', () => {
    const undefinedSubstituent = checkChemicalClaimSubjectMatter(claim('一种通式（I）所示的化合物，其特征在于，R1 任选取代。'), 'chemical')
    expect(rulesOf(undefinedSubstituent)).toContain('chem_markush_optional_undefined')

    const defined = checkChemicalClaimSubjectMatter(claim('一种通式（I）所示的化合物，其特征在于，R1 选自氢、C1–C6 烷基。'), 'chemical')
    expect(rulesOf(defined)).not.toContain('chem_markush_optional_undefined')
  })

  it('组合物下限合计超过 100% 时报 warning，范围上限超过 100% 不报', () => {
    const impossible = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60-80% 和组分 B 50-70%。'), 'chemical')
    expect(rulesOf(impossible)).toEqual(['chem_composition_total'])
    expect(impossible[0]?.message).toContain('下限合计 110%')

    const percentForm = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60%-80% 和组分 B 50%-70%。'), 'chemical')
    expect(percentForm[0]?.message).toContain('下限合计 110%')

    const overlapping = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 10-60% 和组分 B 40-80%。'), 'chemical')
    expect(rulesOf(overlapping)).not.toContain('chem_composition_total')

    const enDash = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 10–60% 和组分 B 50–80%。'), 'chemical')
    expect(rulesOf(enDash)).not.toContain('chem_composition_total')
    const emDashImpossible = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60—80% 和组分 B 50—70%。'), 'chemical')
    expect(emDashImpossible[0]?.message).toContain('下限合计 110%')
  })

  it('封闭式组合物上限合计不足 100% 时报 warning，开放式组合物不报', () => {
    const closed = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20% 和组分 B 20-30% 组成。'), 'chemical')
    expect(rulesOf(closed)).toEqual(['chem_composition_total'])
    expect(closed[0]?.message).toContain('上限合计 50%')

    const open = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 10-20% 和组分 B 20-30%。'), 'chemical')
    expect(rulesOf(open)).not.toContain('chem_composition_total')
  })

  it('组合物写明「余量」、只有一个百分数或不是组合物时不报', () => {
    const balance = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60-80% 和组分 B 30-50%，余量为辅料。'), 'chemical')
    expect(rulesOf(balance)).not.toContain('chem_composition_total')

    const single = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60%。'), 'chemical')
    expect(rulesOf(single)).not.toContain('chem_composition_total')

    const compound = checkChemicalClaimSubjectMatter(claim('一种化合物，其特征在于，包含 60% 的 A 和 50% 的 B。'), 'chemical')
    expect(rulesOf(compound)).not.toContain('chem_composition_total')
  })

  it('药物权项未限定适应症时报 warning，制备方法权项不报', () => {
    const missing = checkChemicalClaimSubjectMatter(claim('一种药物组合物，其特征在于，包含化合物 A 和辅料。'), 'chemical')
    expect(rulesOf(missing)).toContain('chem_indication_missing')

    const preparation = checkChemicalClaimSubjectMatter(claim('一种药物组合物的制备方法，其特征在于，包括混合步骤。'), 'chemical')
    expect(rulesOf(preparation)).not.toContain('chem_indication_missing')
  })
})

describe('checkChemicalDisclosure', () => {
  it('非化学域与空文本都不检查', () => {
    expect(checkChemicalDisclosure('温度为 80，', undefined, 'mechanical')).toEqual([])
    expect(checkChemicalDisclosure('   ', undefined, 'chemical')).toEqual([])
  })

  it('参数缺单位时报 warning，带单位或在范围内时不报', () => {
    const missing = checkChemicalDisclosure('反应温度为 80，反应时间为 2 h。', undefined, 'chemical')
    expect(rulesOf(missing)).toEqual(['chem_unit_missing'])
    expect(missing[0]?.message).toContain('温度为 80')
    expect(missing[0]?.line).toBe(1)

    expect(rulesOf(checkChemicalDisclosure('反应温度为 80 ℃。', undefined, 'chemical'))).toEqual([])
    expect(rulesOf(checkChemicalDisclosure('反应温度为 80-100 ℃。', undefined, 'chemical'))).toEqual([])
  })

  it('参数缺单位时负值同样报 warning，负值区间与带单位写法不报（F-PAT-358）', () => {
    const missing = checkChemicalDisclosure('反应温度为 -80，反应时间为 2 h。', undefined, 'chemical')
    expect(rulesOf(missing)).toEqual(['chem_unit_missing'])
    expect(missing[0]?.message).toContain('温度为 -80')
    expect(rulesOf(checkChemicalDisclosure('反应温度为 −80，', undefined, 'chemical'))).toEqual(['chem_unit_missing'])
    expect(rulesOf(checkChemicalDisclosure('反应温度为 －80，', undefined, 'chemical'))).toEqual(['chem_unit_missing'])

    expect(rulesOf(checkChemicalDisclosure('反应温度为 -80 ℃。', undefined, 'chemical'))).toEqual([])
    expect(rulesOf(checkChemicalDisclosure('反应温度为 -80 至 -20 ℃。', undefined, 'chemical'))).toEqual([])
    expect(rulesOf(checkChemicalDisclosure('反应温度为 80 至 -20 ℃。', undefined, 'chemical'))).toEqual([])
  })

  it('至多列出三处缺单位表述', () => {
    const text = '温度为 80，压力为 5，时间为 3，浓度为 20，'
    const violations = checkChemicalDisclosure(text, undefined, 'chemical')
    expect(violations[0]?.message).toContain('温度为 80')
    expect(violations[0]?.message).not.toContain('浓度为 20')
  })

  it('实施例编号重复或断裂时报 warning', () => {
    const duplicate = checkChemicalDisclosure('实施例1：方案甲。实施例1：方案乙。', undefined, 'chemical')
    expect(rulesOf(duplicate)).toEqual(['chem_embodiment_numbering'])
    expect(duplicate[0]?.message).toContain('重复')

    const gap = checkChemicalDisclosure('实施例1：方案甲。实施例3：方案乙。', undefined, 'chemical')
    expect(gap[0]?.message).toContain('缺号：2')

    const chinese = checkChemicalDisclosure('实施例一：方案甲。实施例三：方案乙。', undefined, 'chemical')
    expect(chinese[0]?.message).toContain('缺号：2')

    const duplicateWithGap = checkChemicalDisclosure('实施例1：甲。实施例2：乙。实施例4：丙。实施例2：丁。', undefined, 'chemical')
    expect(duplicateWithGap[0]?.message).toContain('缺号：3')

    const sequential = checkChemicalDisclosure('实施例1：方案甲。实施例2：方案乙。', undefined, 'chemical')
    expect(sequential).toEqual([])

    const single = checkChemicalDisclosure('实施例1：方案甲。', undefined, 'chemical')
    expect(single).toEqual([])

    const crossReference = checkChemicalDisclosure('实施例1：方案甲。如实施例1所述，方案甲可行。', undefined, 'chemical')
    expect(crossReference).toEqual([])

    const markdownGap = checkChemicalDisclosure('实施例1：方案甲。\n### 实施例3\n方案丙。', undefined, 'chemical')
    expect(markdownGap[0]?.message).toContain('缺号：2')

    const colonlessGap = checkChemicalDisclosure('实施例1 方案甲。\n实施方式三 方案乙。', undefined, 'chemical')
    expect(colonlessGap[0]?.message).toContain('缺号：2')

    const colonlessSequential = checkChemicalDisclosure('## 实施例 1\n方案甲。\n## 实施例 2\n方案乙。', undefined, 'chemical')
    expect(colonlessSequential).toEqual([])
  })

  it('中文编号支持十位，无法解析或不在 1–99 的编号不检查', () => {
    const tens = checkChemicalDisclosure('实施例十：方案甲。实施例十二：方案乙。', undefined, 'chemical')
    expect(tens[0]?.message).toContain('缺号：11')

    const twenties = checkChemicalDisclosure('实施例二十：方案甲。实施例二十二：方案乙。', undefined, 'chemical')
    expect(twenties[0]?.message).toContain('缺号：21')

    expect(checkChemicalDisclosure('实施例甲：方案。实施例乙：方案。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('实施例一百：方案。实施例一百零一：方案。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('实施例十百：方案。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('实施例百十：方案。', undefined, 'chemical')).toEqual([])
  })

  it('说明书声明任选取代但未限定取代基时报 warning', () => {
    const violations = checkChemicalDisclosure('本发明公开通式（I）化合物，其中 R1 任选取代。', undefined, 'chemical')
    expect(rulesOf(violations)).toEqual(['chem_markush_optional_undefined'])

    expect(checkChemicalDisclosure('本发明公开通式（I）化合物，其中 R1 任选取代，取代基选自氢、C1–C6 烷基。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明公开通式（I）化合物，其中 R1 选自氢、C1–C6 烷基。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明公开一种化合物。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明公开通式（I）化合物。', undefined, 'chemical')).toEqual([])
  })

  it('中药处方缺基源时报 warning，给出拉丁学名后不报', () => {
    const missing = checkChemicalDisclosure('中药处方：黄芪 30 g，当归 15 g。', undefined, 'chemical')
    expect(rulesOf(missing)).toEqual(['chem_herb_source'])

    const sourced = checkChemicalDisclosure('中药处方：黄芪（Astragalus membranaceus）30 g。', undefined, 'chemical')
    expect(sourced).toEqual([])

    const taxonomic = checkChemicalDisclosure('中药处方：黄芪 30 g。黄芪为豆科黄芪属植物 Astragalus membranaceus 的干燥根。', undefined, 'chemical')
    expect(taxonomic).toEqual([])

    const reagent = checkChemicalDisclosure('中药处方：黄芪 30 g，另含 Sodium chloride 5 g。', undefined, 'chemical')
    expect(rulesOf(reagent)).toEqual(['chem_herb_source'])

    expect(checkChemicalDisclosure('处方：黄芪，当归。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明涉及一种中药组合物。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('一种化合物 30 g。', undefined, 'chemical')).toEqual([])
  })

  it('生物材料缺保藏信息时报 warning，有保藏编号后不报', () => {
    const missing = checkChemicalDisclosure('本发明使用大肠杆菌菌株。', undefined, 'chemical')
    expect(rulesOf(missing)).toEqual(['chem_biological_deposit'])
    expect(missing[0]?.section).toBe('具体实施方式')
    expect(missing[0]?.line).toBe(1)

    const deposited = checkChemicalDisclosure('本发明使用大肠杆菌菌株，保藏编号 CCTCC NO: C2024123。', undefined, 'chemical')
    expect(deposited).toEqual([])

    expect(checkChemicalDisclosure('一种化合物。', undefined, 'chemical')).toEqual([])
  })

  it('生物材料只出现在权项时也检查', () => {
    const violations = checkChemicalDisclosure('本发明涉及一种发酵方法。', claim('一种工程菌，其特征在于，过表达基因 X。'), 'chemical')
    expect(rulesOf(violations)).toEqual(['chem_biological_deposit'])
    expect(violations[0]?.section).toBe('权利要求书')
  })

  it('主张协同但无对比例时报 warning', () => {
    const missing = checkChemicalDisclosure('两者复配具有协同增效作用。', undefined, 'chemical')
    expect(rulesOf(missing)).toEqual(['chem_comparative_example_missing'])

    expect(checkChemicalDisclosure('两者复配，对比例1显示协同增效作用。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('两者混合使用。', undefined, 'chemical')).toEqual([])
  })
})

describe('组合物总和与余量（F-PAT-359）', () => {
  it('写明余量时下限合计超过 100% 仍报 warning，合计不超过 100% 不报', () => {
    const balance = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60-80% 和组分 B 50-70%，余量为辅料。'), 'chemical')
    expect(rulesOf(balance)).toEqual(['chem_composition_total'])
    expect(balance[0]?.message).toContain('下限合计 110%')

    const closed = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 60-80%、组分 B 50-70% 和余量辅料组成。'), 'chemical')
    expect(closed[0]?.message).toContain('下限合计 110%')

    const exactlyHundred = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 50-70% 和组分 B 50-70%，余量为辅料。'), 'chemical')
    expect(rulesOf(exactlyHundred)).not.toContain('chem_composition_total')

    const overHundred = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 50-70% 和组分 B 51-70%，余量为辅料。'), 'chemical')
    expect(overHundred[0]?.message).toContain('下限合计 101%')
  })

  it('封闭式组合物上限不足但确有余量组分时不报 warning，无关的「余下」「补足」不豁免', () => {
    const balanced = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20%、组分 B 20-30% 和余量辅料组成。'), 'chemical')
    expect(rulesOf(balanced)).not.toContain('chem_composition_total')

    const topped = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20%、组分 B 20-30% 和补足至 100% 的溶剂组成。'), 'chemical')
    expect(rulesOf(topped)).not.toContain('chem_composition_total')

    const unrelatedRemainder = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20% 和组分 B 20-30% 组成，余下内容另行说明。'), 'chemical')
    expect(rulesOf(unrelatedRemainder)).toEqual(['chem_composition_total'])
    expect(unrelatedRemainder[0]?.message).toContain('上限合计 50%')

    const unrelatedTopUp = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20% 和组分 B 20-30% 组成，补足材料清单见附件。'), 'chemical')
    expect(rulesOf(unrelatedTopUp)).toEqual(['chem_composition_total'])
  })

  it('单个百分数或开放式组合物写明余量时不报 warning', () => {
    const single = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 60%，余量为辅料。'), 'chemical')
    expect(rulesOf(single)).not.toContain('chem_composition_total')

    const open = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包含组分 A 10-20% 和组分 B 20-30%。'), 'chemical')
    expect(rulesOf(open)).not.toContain('chem_composition_total')
  })
})

describe('组合物总和只计组分含量（F-PAT-360）', () => {
  it('耐热性提升、收率与平均粒径降幅不计入组分合计', () => {
    const heat = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60% 和组分 B 30%，相对于现有技术，耐热性提高了 20% 至 30%。'), 'chemical')
    expect(rulesOf(heat)).not.toContain('chem_composition_total')

    const yieldRate = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60%、组分 B 20%，收率 85%。'), 'chemical')
    expect(rulesOf(yieldRate)).not.toContain('chem_composition_total')

    const size = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60% 和组分 B 30%，平均粒径降低 40%。'), 'chemical')
    expect(rulesOf(size)).not.toContain('chem_composition_total')

    const multiple = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60% 和组分 B 30%，纯度提高 15%，收率 90%。'), 'chemical')
    expect(rulesOf(multiple)).not.toContain('chem_composition_total')
  })

  it('效果百分比不掩盖真实的组分下限超限', () => {
    const impossible = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60% 和组分 B 50%，耐热性提高 20%。'), 'chemical')
    expect(rulesOf(impossible)).toEqual(['chem_composition_total'])
    expect(impossible[0]?.message).toContain('下限合计 110%')
  })

  it('同一分句内的效果描述被排除，其后的组分仍计入', () => {
    const mixed = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60% 和耐热性提高 20% 的组分 B 30%。'), 'chemical')
    expect(rulesOf(mixed)).not.toContain('chem_composition_total')

    const stillImpossible = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，包括组分 A 60% 和耐热性提高 20% 的组分 B 50%。'), 'chemical')
    expect(stillImpossible[0]?.message).toContain('下限合计 110%')
  })

  it('封闭式组合物的上限不把效果百分比算进去', () => {
    const closed = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20% 和组分 B 20-30% 组成，收率 95%。'), 'chemical')
    expect(rulesOf(closed)).toEqual(['chem_composition_total'])
    expect(closed[0]?.message).toContain('上限合计 50%')

    const largeEffect = checkChemicalClaimSubjectMatter(claim('一种组合物，其特征在于，由组分 A 10-20% 和组分 B 20-30% 组成，耐热性提高 150%。'), 'chemical')
    expect(largeEffect[0]?.message).toContain('上限合计 50%')
  })
})

describe('生物材料保藏证据（F-PAT-361）', () => {
  it('只写保存条件或保存位置不算保藏信息', () => {
    expect(rulesOf(checkChemicalDisclosure('使用大肠杆菌菌株，样品于4℃保藏。', undefined, 'chemical'))).toEqual(['chem_biological_deposit'])
    expect(rulesOf(checkChemicalDisclosure('使用大肠杆菌菌株，菌种低温保藏。', undefined, 'chemical'))).toEqual(['chem_biological_deposit'])
    expect(rulesOf(checkChemicalDisclosure('本发明使用大肠杆菌菌株；菌种保藏于本实验室。', undefined, 'chemical'))).toEqual(['chem_biological_deposit'])
    expect(rulesOf(checkChemicalDisclosure('使用大肠杆菌菌株，保藏。', undefined, 'chemical'))).toEqual(['chem_biological_deposit'])
  })

  it('只有保藏单位没有编号或日期不算完整保藏信息', () => {
    expect(rulesOf(checkChemicalDisclosure('使用大肠杆菌菌株，保藏于 CCTCC。', undefined, 'chemical'))).toEqual(['chem_biological_deposit'])
  })

  it('保藏单位加编号或日期视为完整证据', () => {
    expect(checkChemicalDisclosure('使用大肠杆菌菌株，保藏于中国典型培养物保藏中心，保藏日期 2024年1月10日，保藏编号 CGMCC No. 12345。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('使用大肠杆菌菌株 CCTCC C2024123。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明使用大肠杆菌菌株 ATCC 25922。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('大肠杆菌菌株（保藏编号 CCTCC NO: C2024123）用于发酵。', undefined, 'chemical')).toEqual([])
  })

  it('多种生物材料中只有一种有保藏信息时仍报 warning', () => {
    const other = checkChemicalDisclosure('本发明使用大肠杆菌菌株，保藏编号 CCTCC NO: C2024123，同时使用酿酒酵母菌株。', undefined, 'chemical')
    expect(rulesOf(other)).toEqual(['chem_biological_deposit'])

    const otherSentence = checkChemicalDisclosure('本发明使用大肠杆菌菌株，保藏编号 CCTCC NO: C2024123。另使用酿酒酵母菌株。', undefined, 'chemical')
    expect(rulesOf(otherSentence)).toEqual(['chem_biological_deposit'])

    const bothDeposited = checkChemicalDisclosure('本发明使用大肠杆菌菌株，保藏编号 CCTCC NO: C2024123；另使用酿酒酵母菌株，保藏编号 CGMCC No. 12345。', undefined, 'chemical')
    expect(bothDeposited).toEqual([])
  })

  it('保藏信息只出现在权项时也不报 warning', () => {
    const deposited = checkChemicalDisclosure('本发明涉及一种发酵方法。', claim('一种工程菌，保藏编号 CCTCC NO: C2024123。'), 'chemical')
    expect(deposited).toEqual([])
  })
})

describe('实施例编号边界（F-PAT-366）', () => {
  it('三位中文编号不排除其余可解析编号的检查', () => {
    const chinese = checkChemicalDisclosure('实施例1：甲。实施例3：乙。实施例一百：丙。', undefined, 'chemical')
    expect(rulesOf(chinese)).toEqual(['chem_embodiment_numbering'])
    expect(chinese[0]?.message).toContain('缺号：2')

    const duplicate = checkChemicalDisclosure('实施例1：甲。实施例一百：乙。实施例1：丙。', undefined, 'chemical')
    expect(duplicate[0]?.message).toContain('重复：1')
  })

  it('三位与越界的阿拉伯编号不生成缺号', () => {
    const hundred = checkChemicalDisclosure('实施例1：甲。实施例3：乙。实施例100：丙。', undefined, 'chemical')
    expect(hundred[0]?.message).toContain('缺号：2')
    expect(hundred[0]?.message).not.toContain('99')

    const hundredOne = checkChemicalDisclosure('实施例1：甲。实施例101：乙。', undefined, 'chemical')
    expect(hundredOne).toEqual([])

    const zero = checkChemicalDisclosure('实施例0：甲。实施例2：乙。', undefined, 'chemical')
    expect(zero).toEqual([])
  })

  it('仅一项可解析时不报 warning，1–99 的连续编号不报 warning', () => {
    expect(checkChemicalDisclosure('实施例一百：甲。实施例3：乙。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('实施例98：甲。实施例99：乙。', undefined, 'chemical')).toEqual([])
  })
})

describe('中药基源检查只针对药材用量（F-PAT-367）', () => {
  it('设备重量、辅料与包装规格不触发基源检查', () => {
    expect(checkChemicalDisclosure('本发明涉及一种中药提取设备，所述设备重500 kg，采用不锈钢制成。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明涉及一种中药组合物，加入乳糖 30 g 作为辅料。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明涉及一种中药组合物。包装规格：每袋 10 g。', undefined, 'chemical')).toEqual([])
    expect(checkChemicalDisclosure('本发明涉及一种中药组合物，每袋装量 10 g。', undefined, 'chemical')).toEqual([])
  })

  it('药材名称与用量同处一句时报 warning，写明拉丁学名后不报', () => {
    const prescription = checkChemicalDisclosure('本发明提供一种中药组合物，包含黄芪 30 g 和当归 15 g。', undefined, 'chemical')
    expect(rulesOf(prescription)).toEqual(['chem_herb_source'])

    const partial = checkChemicalDisclosure('中药处方：黄芪（Astragalus membranaceus）30 g，当归 15 g。', undefined, 'chemical')
    expect(partial).toEqual([])

    const bracket = checkChemicalDisclosure('一种中药组合物，由黄芪(30 g)和当归(15 g)制成。', undefined, 'chemical')
    expect(rulesOf(bracket)).toEqual(['chem_herb_source'])
  })
})
