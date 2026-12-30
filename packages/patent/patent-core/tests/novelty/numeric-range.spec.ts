import { describe, expect, it } from 'vitest'
import {
  analyzeNumericRanges,
  crossCheckNumericVerdict,
  extractNumericFindings,
  findNumericRangeExpressions,
  isNumericVerdict,
  readNumericVerdict,
  type NumericRangeAnalysis,
} from '../../src/novelty/index.ts'

// 用例表按 Mady domains/novelty/numeric_range_test.go 的情形划分重写（MIT，同作者）；
// 重叠情形改用语义命名，不断言审查指南的条文编号。

const prior = (text: string): { docId: string; text: string } => ({ docId: 'prior_art_1', text })
const claim = (text: string): { id: string; text: string } => ({ id: 'claim', text })

const analyze = (claimText: string, priorText: string): NumericRangeAnalysis =>
  analyzeNumericRanges({ claims: [claim(claimText)], priorArt: [prior(priorText)] })

describe('extractNumericFindings: 数值表述提取', () => {
  it('识别区间写法（连字符/波浪号/至/到/破折号）并归一上下界', () => {
    const findings = extractNumericFindings('温度为 90-20℃，厚度 5～10mm，长度 5~10cm，宽度 5至10m，高度 5到10mm')
    expect(findings.map(f => [f.expression, f.lower, f.upper])).toEqual([
      ['90-20', 20, 90],
      ['5～10', 5, 10],
      ['5~10', 5, 10],
      ['5至10', 5, 10],
      ['5到10', 5, 10],
    ])
  })

  it('识别单边表述，长方向词优先不被截断', () => {
    const findings = extractNumericFindings('温度不低于10℃，压力大于等于 2MPa，厚度至少 5mm，速度 >10m/s，时间不超过 30min')
    expect(findings.map(f => f.expression)).toEqual(['不低于10', '大于等于 2', '至少 5', '>10', '不超过 30'])
  })

  it('带单位即强发现，单位归一化并排除非单位汉字', () => {
    const byExpression = new Map(extractNumericFindings('50-80°C 时 60℃ 与 70°C 对比，厚度 5mm，编号 3个，温度 100度')
      .map(finding => [finding.expression, finding]))
    expect(byExpression.get('50-80')?.unit).toBe('°')
    expect(byExpression.get('60')?.unit).toBe('°')
    expect(byExpression.get('70')?.unit).toBe('°')
    expect(byExpression.get('5')?.unit).toBe('mm')
    expect(byExpression.get('3')?.unit).toBe('')
    expect(byExpression.get('100')?.unit).toBe('度')
    expect(byExpression.get('3')?.strong).toBe(false)
  })

  it('大写字母不被折成小写单位（5G 不与 g 比较）', () => {
    expect(extractNumericFindings('支持5G通信')[0]?.unit).toBe('G')
    expect(extractNumericFindings('采用3D打印')[0]?.unit).toBe('D')
    expect(extractNumericFindings('3M公司')[0]?.unit).toBe('M')
    expect(extractNumericFindings('壁厚 5mm')[0]).toMatchObject({ expression: '5', unit: 'mm', strong: true })
    const analysis = analyzeNumericRanges({
      claims: [{ id: '1', text: '支持5G通信的终端' }],
      priorArt: [{ docId: 'D1', text: '催化剂用量 5-10g' }],
    })
    expect(analysis.verdict).not.toBe('overlapped')
  })

  it('无单位数值仍记录（弱发现），不参与判定', () => {
    const findings = extractNumericFindings('权利要求1-3任一项所述', { claimId: 'claim_1' })
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ expression: '1-3', unit: '', strong: false, claimId: 'claim_1' })
  })

  it('按出现位置排序，范围与单边表述混排', () => {
    const findings = extractNumericFindings('温度为 50-80°C，厚度至少 5mm，重量 1.5-2.5kg')
    expect(findings.map(f => f.expression)).toEqual(['50-80', '至少 5', '1.5-2.5'])
  })

  it('无范围/单边表述时兜底提取独立数值（数值点）', () => {
    const findings = extractNumericFindings('温度为 70℃ 时')
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ expression: '70', isPoint: true, unit: '°', strong: true })
  })

  it('对比文件侧发现带 docId', () => {
    expect(extractNumericFindings('50-80℃', { docId: 'prior_art_2' })[0]?.docId).toBe('prior_art_2')
  })
})

describe('extractNumericFindings: 连接符前的单位（词表与 validate_specification 共享）', () => {
  it('「数值+单位+连接符+数值」读成一个区间，不拆成两个数值点', () => {
    const findings = extractNumericFindings('温度 20℃ 至 90℃，厚度 5mg-10mg，宽度 10mm~20mm')
    expect(findings.map(f => ({
      expression: f.expression,
      lower: f.lower,
      upper: f.upper,
      unit: f.unit,
      isPoint: f.isPoint,
    }))).toEqual([
      { expression: '20℃ 至 90', lower: 20, upper: 90, unit: '°', isPoint: false },
      { expression: '5mg-10', lower: 5, upper: 10, unit: 'mg', isPoint: false },
      { expression: '10mm~20', lower: 10, upper: 20, unit: 'mm', isPoint: false },
    ])
  })

  it('两侧都写中文单位时读成一个区间', () => {
    const findings = extractNumericFindings('温度为20毫米至90毫米')
    expect(findings).toEqual([
      expect.objectContaining({ expression: '20毫米至90', lower: 20, upper: 90, unit: '毫米', isPoint: false, strong: true }),
    ])
  })

  it('连接符集含 en dash 与「到」', () => {
    const findings = extractNumericFindings('温度 20–90℃，压力 20到30MPa')
    expect(findings.map(f => [f.lower, f.upper, f.unit])).toEqual([
      [20, 90, '°'],
      [20, 30, 'mpa'],
    ])
  })

  it('尾随单位缺席时用连接符前写的单位，不把强发现降级为弱发现', () => {
    const findings = extractNumericFindings('温度 20℃至90，成功率约 70%—75，重量比 50-80')
    expect(findings.map(f => ({ expression: f.expression, unit: f.unit, strong: f.strong }))).toEqual([
      { expression: '20℃至90', unit: '°', strong: true },
      { expression: '70%—75', unit: '%', strong: true },
      { expression: '50-80', unit: '', strong: false },
    ])
  })
})

describe('extractNumericFindings: 混合单位区间（F-PAT-363）', () => {
  it('5mm至2cm 先换算到同一表示，不再改写成 2–5cm', () => {
    const findings = extractNumericFindings('厚度为5mm至2cm')
    expect(findings).toEqual([
      expect.objectContaining({ expression: '5mm至2', lower: 0.5, upper: 2, unit: 'cm', strong: true }),
    ])
    const analysis = analyze('厚度为5mm至2cm', '对比文件公开厚度为4cm')
    expect(analysis.verdict).toBe('no_overlap')
    expect(analysis.overlaps).toEqual([])
    expect(analysis.incomparablePairs).toEqual([])
  })

  it('正序、逆序与跨量纲可换算写法均按物理量换算后取上下界', () => {
    expect(extractNumericFindings('厚度为5cm至20mm')[0]).toMatchObject({ lower: 20, upper: 50, unit: 'mm', strong: true })
    expect(extractNumericFindings('质量为500g至1kg')[0]).toMatchObject({ lower: 0.5, upper: 1, unit: 'kg', strong: true })
    expect(extractNumericFindings('质量为1kg至500g')[0]).toMatchObject({ lower: 500, upper: 1000, unit: 'g', strong: true })
    expect(extractNumericFindings('长度为30cm至1m')[0]).toMatchObject({ lower: 0.3, upper: 1, unit: 'm', strong: true })
  })

  it('相同别名单位与中文单位不丢范围', () => {
    expect(extractNumericFindings('温度为20℃至90度')[0]).toMatchObject({ lower: 20, upper: 90, unit: '度', strong: true })
    expect(extractNumericFindings('厚度为5毫米至2厘米')[0]).toMatchObject({ lower: 0.5, upper: 2, unit: '厘米', strong: true })
  })

  it('未知或跨量纲的混合单位不按裸数值比较，降级为非强发现', () => {
    expect(extractNumericFindings('参数为5mm至2kg')[0]).toMatchObject({ strong: false, unit: '' })
    expect(extractNumericFindings('参数为5cps至10poise')[0]).toMatchObject({ strong: false, unit: '' })
    expect(extractNumericFindings('温度为20℃至70°F')[0]).toMatchObject({ strong: false, unit: '' })
    expect(extractNumericFindings('参数为5Pa至2mPa')[0]).toMatchObject({ strong: false, unit: '' })
  })

  it('相同表外单位写法仍构成可比范围', () => {
    expect(extractNumericFindings('浓度为5mM至10mM')[0]).toMatchObject({
      lower: 5, upper: 10, unit: 'mM', strong: true,
    })
    expect(analyze('浓度为7mM', '对比文件公开浓度为5mM至10mM').verdict)
      .toBe('inside_without_endpoint')
  })
})

describe('extractNumericFindings: 单位大小写别名（F-PAT-364）', () => {
  it('mM 保留为未知单位，不与 mm 重叠', () => {
    expect(extractNumericFindings('浓度为5mM')[0]).toMatchObject({ unit: 'mM', strong: true })
    expect(extractNumericFindings('厚度为5mm')[0]).toMatchObject({ unit: 'mm', strong: true })
    const analysis = analyze('浓度为5mM', '厚度为5mm')
    expect(analysis.verdict).toBe('inconclusive')
    expect(analysis.overlaps).toEqual([])
    expect(analysis.incomparablePairs[0]?.reason).toBe('unknown-unit')
  })

  it('mPa 保留为未知单位，不与 MPa 重叠', () => {
    expect(extractNumericFindings('黏度为5mPa')[0]).toMatchObject({ unit: 'mPa', strong: true })
    expect(extractNumericFindings('压力为5MPa')[0]).toMatchObject({ unit: 'mpa', strong: true })
    const analysis = analyze('黏度为5mPa', '压力为5MPa')
    expect(analysis.verdict).toBe('inconclusive')
    expect(analysis.overlaps).toEqual([])
  })

  it('表内大小写别名仍按同一单位换算', () => {
    expect(extractNumericFindings('体积为5mL')[0]?.unit).toBe('ml')
    expect(extractNumericFindings('体积为5ml')[0]?.unit).toBe('ml')
    expect(analyze('体积为5mL', '对比文件公开体积为5ml').verdict).toBe('overlapped')
    expect(analyze('压力为5MPa', '对比文件公开压力为5000kPa').verdict).toBe('overlapped')
    expect(analyze('压力为5Pa', '对比文件公开压力为5mPa').verdict).toBe('inconclusive')
  })

  it('表外多字母单位保留原始大小写，仅完全相同写法可比', () => {
    expect(extractNumericFindings('黏度为5mS')[0]?.unit).toBe('mS')
    expect(extractNumericFindings('电流为5mA')[0]?.unit).toBe('mA')
    expect(extractNumericFindings('血压为5mmHg')[0]?.unit).toBe('mmHg')
    expect(analyze('黏度为5mS', '对比文件公开黏度为5mS').verdict).toBe('overlapped')
    expect(analyze('黏度为5mS', '对比文件公开黏度为5ms').verdict).toBe('inconclusive')
  })
})

describe('extractNumericFindings: 带符号数值与后缀单边表述', () => {
  it('负值区间保留符号并归一上下界', () => {
    const findings = extractNumericFindings('温度为-5至-10℃，厚度-1.5到-2.5mm')
    expect(findings.map(f => ({ expression: f.expression, lower: f.lower, upper: f.upper, unit: f.unit }))).toEqual([
      { expression: '-5至-10', lower: -10, upper: -5, unit: '°' },
      { expression: '-1.5到-2.5', lower: -2.5, upper: -1.5, unit: 'mm' },
    ])
  })

  it('Unicode 减号与全角减号按负号处理', () => {
    const findings = extractNumericFindings('温度为−5℃、－10℃')
    expect(findings.map(f => [f.expression, f.lower])).toEqual([['−5', -5], ['－10', -10]])
  })

  it('后缀式下界与上界', () => {
    const findings = extractNumericFindings('温度为 70℃以上，湿度 80%以下，压力不大于 2MPa')
    expect(findings.map(f => ({ expression: f.expression, lower: f.lower, upper: f.upper, unit: f.unit }))).toEqual([
      { expression: '70℃以上', lower: 70, upper: Infinity, unit: '°' },
      { expression: '80%以下', lower: -Infinity, upper: 80, unit: '%' },
      { expression: '不大于 2', lower: -Infinity, upper: 2, unit: 'mpa' },
    ])
  })

  it('方向词后的负数不被读成正数', () => {
    const findings = extractNumericFindings('温度不低于-5℃')
    expect(findings[0]).toMatchObject({ expression: '不低于-5', lower: -5, upper: Infinity, unit: '°' })
  })

  it('后缀未写单位 → 弱发现，不参与判定', () => {
    const findings = extractNumericFindings('温度为 70 以上')
    expect(findings).toEqual([
      expect.objectContaining({ expression: '70 以上', lower: 70, upper: Infinity, unit: '', strong: false }),
    ])
  })

  it('汉字单位后紧跟普通词时只取首字单位', () => {
    const findings = extractNumericFindings('长度为 50 米的装置')
    expect(findings[0]).toMatchObject({ expression: '50', unit: '米', strong: true })
  })
})

describe('findNumericRangeExpressions: 面向模型的片段清单', () => {
  it('只保留范围与单边表述，去重且按位置排序', () => {
    expect(findNumericRangeExpressions('温度范围为 50-80°C，厚度至少 5mm，速度大于 10m/s，压力 ≤ 2MPa，重量 1.5-2.5kg'))
      .toEqual(['50-80', '至少 5', '大于 10', '≤ 2', '1.5-2.5'])
    expect(findNumericRangeExpressions('温度为 70℃')).toEqual([])
    expect(findNumericRangeExpressions('50-80℃ 与 50-80℃')).toEqual(['50-80'])
    expect(findNumericRangeExpressions('无任何数值')).toEqual([])
  })
})

describe('analyzeNumericRanges: 区间重叠判定', () => {
  it('区间重叠 → overlapped', () => {
    const analysis = analyze('温度为 50-80℃', 'D1 公开温度为 60-90℃')
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.overlaps).toHaveLength(1)
    expect(analysis.overlaps[0]?.kind).toBe('overlapped')
    expect(analysis.overlaps[0]?.note).toContain('破坏新颖性')
    expect(analysis.summary).toContain('权利要求 1 处数值表述（强 1）')
  })

  it('数值点落在对比文件范围内且无共同端点 → inside_without_endpoint', () => {
    const analysis = analyze('温度为 70℃', 'D1 公开温度为 60-90℃')
    expect(analysis.verdict).toBe('inside_without_endpoint')
    expect(analysis.overlaps[0]?.kind).toBe('inside_without_endpoint')
    expect(analysis.overlaps[0]?.note).toContain('不破坏新颖性')
  })

  it('数值点与对比文件范围共有端点 → 仍为破坏性重叠', () => {
    const analysis = analyze('温度为 60℃', 'D1 公开温度为 60-90℃')
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.overlaps[0]?.kind).toBe('overlapped')
  })

  it('区间不相交 → no_overlap', () => {
    const analysis = analyze('温度为 50-80℃', 'D1 公开温度为 100-200℃')
    expect(analysis.verdict).toBe('no_overlap')
    expect(analysis.overlaps).toEqual([])
    expect(analysis.summary).toContain('未发现数值范围重叠')
  })

  it('量纲不同的单位不可比 → inconclusive 且记录不可比对', () => {
    const analysis = analyze('长度为 50-80mm', 'D1 公开温度为 50-80℃')
    expect(analysis.verdict).toBe('inconclusive')
    expect(analysis.overlaps).toEqual([])
    expect(analysis.incomparablePairs).toHaveLength(1)
    expect(analysis.incomparablePairs[0]?.reason).toBe('dimension-mismatch')
    expect(analysis.reason).toContain('单位量纲不同')
    expect(analysis.summary).toContain('不可比 1 对')
  })

  it('单边表述按 ±Infinity 参与区间相交', () => {
    expect(analyze('温度不低于 70℃', 'D1 公开温度为 100-200℃').verdict).toBe('overlapped')
    expect(analyze('温度不超过 80℃', 'D1 公开温度为 100-200℃').verdict).toBe('no_overlap')
  })

  it('任一强发现缺失 → inconclusive', () => {
    expect(analyze('温度为 50-80', 'D1 公开温度为 60-90℃').verdict).toBe('inconclusive')
    expect(analyze('温度为 50-80℃', 'D1 公开了加热装置').verdict).toBe('inconclusive')
    expect(analyze('温度为 50-80℃', '').verdict).toBe('inconclusive')
    expect(analyze('温度为 50-80', 'D1 公开温度为 60-90').verdict).toBe('inconclusive')
    expect(analyzeNumericRanges({ claims: [], priorArt: [] }).verdict).toBe('inconclusive')
  })

  it('同时存在破坏性与提示性重叠 → 取破坏性结论并列出全部重叠对', () => {
    const analysis = analyze('温度为 50-80℃，湿度为 70%', 'D1 公开温度为 60-90℃，湿度为 50-90%')
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.overlaps).toHaveLength(2)
    expect(analysis.summary).toContain('[claim × prior_art_1]')
    expect(analysis.summary).toContain('（inside_without_endpoint）')
  })

  it('inconclusive 的摘要说明无法判定', () => {
    expect(analyze('温度为 50-80', '').summary).toContain('未提取到足够的带单位数值表述，无法判定')
  })
})

describe('analyzeNumericRanges: 带符号数值与单位换算', () => {
  it('负值区间重叠 → overlapped', () => {
    expect(analyze('温度为-5至-10℃', 'D1 公开温度为-8至-6℃').verdict).toBe('overlapped')
  })

  it('负值数值点落入对比文件范围 → inside_without_endpoint', () => {
    expect(analyze('温度为-5℃', 'D1 公开温度为-10至-1℃').verdict).toBe('inside_without_endpoint')
  })

  it('跨零区间重叠 → overlapped', () => {
    expect(analyze('温度为-5至5℃', 'D1 公开温度为-3至3℃').verdict).toBe('overlapped')
  })

  it('同量纲不同单位换算后比较', () => {
    const analysis = analyze('加入量为 5-10mg', 'D1 公开加入量为 0.005-0.01g')
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.incomparablePairs).toEqual([])
    expect(analysis.overlaps).toHaveLength(1)
  })

  it('中文单位与拉丁单位同量纲可比', () => {
    expect(analyze('厚度 5-10毫米', 'D1 公开厚度 0.5-1cm').verdict).toBe('overlapped')
  })

  it('两侧中文单位区间按范围判定而非拆成数值点', () => {
    const analysis = analyze('厚度为20毫米至90毫米', '对比文件公开厚度为25毫米至30毫米')
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.claimRanges).toHaveLength(1)
    expect(analysis.priorRanges).toHaveLength(1)
    expect(analysis.overlaps).toHaveLength(1)
  })

  it('时间单位换算后比较', () => {
    expect(analyze('加热 1-2h', 'D1 公开加热 60-90min').verdict).toBe('overlapped')
  })

  it('摄氏度与「度」按同一温标比较', () => {
    expect(analyze('温度为 20℃', 'D1 公开温度为 20度').verdict).toBe('overlapped')
  })

  it('表外单位写法相同仍可比', () => {
    expect(analyze('粘度为 5-10cps', 'D1 公开粘度为 8-12cps').verdict).toBe('overlapped')
  })

  it('表外单位写法不同 → inconclusive', () => {
    const analysis = analyze('粘度为 5-10cps', 'D1 公开粘度为 5-10cp')
    expect(analysis.verdict).toBe('inconclusive')
    expect(analysis.incomparablePairs[0]?.reason).toBe('unknown-unit')
    expect(analysis.summary).toContain('单位不在可比词表中')
  })

  it('存在破坏性重叠时不可比对不改变结论', () => {
    const analysis = analyze(
      '温度为 50-80℃，加入量 5-10mg',
      'D1 公开温度为 60-90℃，加热时间 5-10s',
    )
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.incomparablePairs).toHaveLength(3)
    expect(analysis.reason).toContain('5-10')
  })

  it('无重叠但存在不可比对 → inconclusive', () => {
    expect(analyze(
      '温度为 50-80℃，加入量 5-10mg',
      'D1 公开温度为 100-200℃，加热时间 5-10s',
    ).verdict).toBe('inconclusive')
  })

  it('后缀下界与对比文件区间相交 → overlapped', () => {
    expect(analyze('温度在 70℃以上', 'D1 公开温度为 100-200℃').verdict).toBe('overlapped')
  })

  it('后缀上界与对比文件区间不相交 → no_overlap', () => {
    expect(analyze('温度在 80℃以下', 'D1 公开温度为 100-200℃').verdict).toBe('no_overlap')
  })

  it('全角百分号与半角百分号同单位', () => {
    expect(analyze('湿度为 70％', 'D1 公开湿度为 50-90%').verdict).toBe('inside_without_endpoint')
  })

  it('换算后的共同端点受浮点误差容差保护', () => {
    // 700 × 0.001 落在 0.7 的相邻 ulp 上，严格比较会把它误判为落在区间内部。
    const analysis = analyze('加入量为 700mg', 'D1 公开加入量为 0.7-1g')
    expect(analysis.verdict).toBe('overlapped')
    expect(analysis.overlaps[0]?.kind).toBe('overlapped')
  })

  it('换算溢出为 Infinity 时不误报重叠', () => {
    const huge = `1${'0'.repeat(308)}`
    const analysis = analyze(`温度为 ${huge}km`, 'D1 公开温度为 100-200km')
    expect(analysis.verdict).toBe('no_overlap')
    expect(analysis.overlaps).toEqual([])
  })
})

describe('crossCheckNumericVerdict: 与语义轨对照', () => {
  it('结论相同 → agree', () => {
    const analysis = analyze('温度为 50-80℃', 'D1 公开温度为 60-90℃')
    expect(crossCheckNumericVerdict(analysis, 'overlapped').llmAgreement).toBe('agree')
  })

  it('具体结论不同 → disagree 且在摘要中提示复核', () => {
    const analysis = analyze('温度为 50-80℃', 'D1 公开温度为 60-90℃')
    const checked = crossCheckNumericVerdict(analysis, 'no_overlap')
    expect(checked.llmAgreement).toBe('disagree')
    expect(checked.summary).toContain('与语义轨结论不一致，请重点复核')
    expect(checked.verdict).toBe('overlapped')
  })

  it('确定性结论无法判定或 LLM 结论缺失 → n_a', () => {
    const inconclusive = analyze('温度为 50-80', '')
    expect(crossCheckNumericVerdict(inconclusive, 'overlapped').llmAgreement).toBe('n_a')
    const determinate = analyze('温度为 50-80℃', 'D1 公开温度为 60-90℃')
    expect(crossCheckNumericVerdict(determinate, undefined).llmAgreement).toBe('n_a')
    expect(crossCheckNumericVerdict(determinate, 'bogus').llmAgreement).toBe('n_a')
    expect(crossCheckNumericVerdict(determinate, undefined).summary).not.toContain('与语义轨')
  })
})

describe('readNumericVerdict / isNumericVerdict', () => {
  it('读取 JSON 结论，容忍代码围栏', () => {
    expect(readNumericVerdict('{"verdict":"overlapped","assessments":[]}')).toBe('overlapped')
    expect(readNumericVerdict('```json\n{"verdict":"no_overlap"}\n```')).toBe('no_overlap')
  })

  it('无法识别时返回 undefined', () => {
    expect(readNumericVerdict('')).toBeUndefined()
    expect(readNumericVerdict('不是 JSON')).toBeUndefined()
    expect(readNumericVerdict('[1,2]')).toBeUndefined()
    expect(readNumericVerdict('{"verdict":"maybe"}')).toBeUndefined()
    expect(readNumericVerdict('{"assessments":[]}')).toBeUndefined()
  })

  it('类型守卫只接受四个枚举值', () => {
    expect(isNumericVerdict('inside_without_endpoint')).toBe(true)
    expect(isNumericVerdict('inconclusive')).toBe(true)
    expect(isNumericVerdict('overlapped ')).toBe(false)
    expect(isNumericVerdict(undefined)).toBe(false)
  })
})

describe('extractNumericFindings: 复合单位与摄氏度（F-PAT-365 / F-PAT-370）', () => {
  it('复合单位整体读出，不截成更简单的单位', () => {
    for (const [text, unit] of [
      ['浓度为1-5mol/L', 'mol/L'],
      ['剂量为5-10mg/kg', 'mg/kg'],
      ['黏度为1-5mPa·s', 'mPa·s'],
      ['面积为10-20mm²', 'mm²'],
    ] as const) {
      const findings = extractNumericFindings(text)
      expect(findings, text).toHaveLength(1)
      expect(findings[0], text).toMatchObject({ unit, strong: true, isPoint: false })
    }
    const withExponent = extractNumericFindings('密度为1-5g/cm^3').find(finding => !finding.isPoint)
    expect(withExponent).toMatchObject({ unit: 'g/cm^3', strong: true, lower: 1, upper: 5 })
  })

  it('摄氏度读成温度单位，不再降为两个弱数值点', () => {
    const findings = extractNumericFindings('温度为20摄氏度至90摄氏度')
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ lower: 20, upper: 90, unit: '摄氏度', strong: true, isPoint: false })
  })

  it('汉字单位读取优先三字单位，普通词后缀与华氏写法不误读', () => {
    expect(extractNumericFindings('厚度为20毫米厚的壳体')[0]).toMatchObject({ unit: '毫米', strong: true })
    expect(extractNumericFindings('权利要求1-3任一项所述')[0]).toMatchObject({ unit: '', strong: false })
    expect(extractNumericFindings('温度为20华氏度')[0]).toMatchObject({ unit: '', strong: false })
  })

  it('复合单位与简单单位不可比，同写法复合单位可比', () => {
    expect(analyze('浓度为1-5mol/L', '物质的量为3mol').verdict).toBe('inconclusive')
    expect(analyze('剂量为5-10mg/kg', '质量为7mg').verdict).toBe('inconclusive')
    expect(analyze('浓度为1-5mol/L', '浓度为3mg/L').verdict).toBe('inconclusive')
    expect(analyze('浓度为1-5mol/L', '浓度为3mol/mL').verdict).toBe('inconclusive')
    expect(analyze('浓度为1-5mol/L', '浓度为3mol/L').verdict).toBe('overlapped')
    expect(analyze('浓度为1-5mol/L', '浓度为3-7mol/L').verdict).toBe('overlapped')
  })

  it('摄氏度范围与 ℃、度 写法可比，与华氏写法不可比', () => {
    expect(analyze('温度为50摄氏度至80摄氏度', '温度为60℃至90℃').verdict).toBe('overlapped')
    expect(analyze('温度为50摄氏度至80摄氏度', '温度为60度至90度').verdict).toBe('overlapped')
    expect(analyze('温度为50摄氏度至80摄氏度', '温度为60华氏度至90华氏度').verdict).toBe('inconclusive')
    expect(analyze('温度为50摄氏度至80摄氏度', '温度为60°F至90°F').verdict).toBe('inconclusive')
  })
})
