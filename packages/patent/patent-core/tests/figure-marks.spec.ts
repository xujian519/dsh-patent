import { describe, expect, it } from 'vitest'
import { extractNameNumeralPairMatches, extractNameNumeralPairs, hasNumeralPrefix } from '../src/figure-marks.ts'

describe('hasNumeralPrefix', () => {
  it('专用编号词与图示引用词都判为编号', () => {
    expect(hasNumeralPrefix('参见公式')).toBe(true)
    expect(hasNumeralPrefix('如图')).toBe(true)
    expect(hasNumeralPrefix('大约')).toBe(true)
    expect(hasNumeralPrefix('见条')).toBe(true)
  })

  it('常见元件名结尾不误判', () => {
    expect(hasNumeralPrefix('所述壳体')).toBe(false)
    expect(hasNumeralPrefix('所述密封条')).toBe(false)
    expect(hasNumeralPrefix('连接方式')).toBe(false)
    expect(hasNumeralPrefix('')).toBe(false)
  })
})

describe('extractNameNumeralPairs', () => {
  it('括号形与裸形都抽取，名称去掉引入词', () => {
    expect(extractNameNumeralPairs('包括壳体（1）与底座(2)连接。')).toEqual([
      { name: '壳体', numeral: '1', form: 'bracketed' },
      { name: '底座', numeral: '2', form: 'bracketed' },
    ])
    expect(extractNameNumeralPairs('所述壳体1的顶部与底座2连接。')).toEqual([
      { name: '壳体', numeral: '1', form: 'bare' },
      { name: '底座', numeral: '2', form: 'bare' },
    ])
    expect(extractNameNumeralPairs('一种壳体1，其特征在于，所述壳体1为方形。')).toEqual([
      { name: '壳体', numeral: '1', form: 'bare' },
      { name: '壳体', numeral: '1', form: 'bare' },
    ])
  })

  it('裸形接受汉字、标点、斜线与行尾作为右边界', () => {
    expect(extractNameNumeralPairs('壳体1/壳体2')).toEqual([
      { name: '壳体', numeral: '1', form: 'bare' },
      { name: '壳体', numeral: '2', form: 'bare' },
    ])
    expect(extractNameNumeralPairs('壳体1，底座2。')).toHaveLength(2)
    expect(extractNameNumeralPairs('壳体1')).toEqual([{ name: '壳体', numeral: '1', form: 'bare' }])
  })

  it('数值、单位、小数与范围不当作标号', () => {
    for (const text of [
      '压力为5 MPa。',
      '含量为100%。',
      '温度为80 ℃。',
      '转速为3000r/min。',
      '长度为10mm。',
      '厚度2.5mm。',
      '厚度10毫米。',
      '重量5克。',
      '时长3分钟。',
      '电压220伏特。',
      '数量1,000件。',
      '壳体1-2。',
    ]) {
      expect(extractNameNumeralPairs(text), text).toEqual([])
    }
  })

  it('实施例、图、步骤、权利要求与公式等编号不当作标号', () => {
    for (const text of [
      '实施例1提供一种装置。',
      '如图2所示。',
      '步骤S1：采集数据。',
      '步骤1：采集数据。',
      '权利要求1所述的装置。',
      '权项2引用权项1。',
      '参见公式3。',
      '第2个壳体。',
      '约5个。',
    ]) {
      expect(extractNameNumeralPairs(text), text).toEqual([])
    }
  })

  it('数量词与标准件件号不当作标号', () => {
    expect(extractNameNumeralPairs('两个壳体1')).toEqual([])
    expect(extractNameNumeralPairs('轴承6205')).toEqual([])
    // 标准件的普通附图标记仍是标号。
    expect(extractNameNumeralPairs('轴承1的滚道')).toEqual([{ name: '轴承', numeral: '1', form: 'bare' }])
  })

  it('程序性名称与只剩连接词的名称被跳过', () => {
    expect(extractNameNumeralPairs('技术方案1与实施例2。')).toEqual([])
    expect(extractNameNumeralPairs('实施例（1）与实施例（2）。')).toEqual([])
    expect(extractNameNumeralPairs('与壳1连接。')).toEqual([])
    expect(extractNameNumeralPairs('壳体（）与壳体（1）。')).toEqual([{ name: '壳体', numeral: '1', form: 'bracketed' }])
  })

  it('空文本返回空数组', () => {
    expect(extractNameNumeralPairs('')).toEqual([])
  })
})

describe('extractNameNumeralPairMatches', () => {
  it('returns each match with its source offset sorted by position across both forms', () => {
    const text = '壳体1与底座（2）连接，转轴3位于壳体1。'
    const matches = extractNameNumeralPairMatches(text)
    expect(matches.map(({ name, numeral, form }) => ({ name, numeral, form }))).toEqual([
      { name: '壳体', numeral: '1', form: 'bare' },
      { name: '底座', numeral: '2', form: 'bracketed' },
      { name: '转轴', numeral: '3', form: 'bare' },
      { name: '壳体', numeral: '1', form: 'bare' },
    ])
    expect(matches[0]?.offset).toBe(0)
    expect(matches[1]!.offset).toBeGreaterThan(matches[0]!.offset)
    expect(matches[2]!.offset).toBeGreaterThan(matches[1]!.offset)
    expect(matches[3]!.offset).toBeGreaterThan(matches[2]!.offset)
    expect(extractNameNumeralPairMatches('')).toEqual([])
  })
})

describe('关系谓词前的部件名称（F-PAT-390）', () => {
  it('剥离紧邻上一标号的关系动词而不制造冲突', () => {
    expect(extractNameNumeralPairs('壳体1支撑底座2。').map(pair => pair.name)).toEqual(['壳体', '底座'])
    expect(extractNameNumeralPairs('电机3驱动转轴4旋转。').map(pair => pair.name)).toEqual(['电机', '转轴'])
    expect(extractNameNumeralPairs('壳体1连接底座2。').map(pair => pair.name)).toEqual(['壳体', '底座'])
    expect(extractNameNumeralPairs('夹持部5夹持盖板6。').map(pair => pair.name)).toEqual(['夹持部', '盖板'])
    expect(extractNameNumeralPairs('壳体1与底座2固定连接。').map(pair => pair.name)).toEqual(['壳体', '底座'])
  })

  it('保留以动词词根开头的合法名称', () => {
    expect(extractNameNumeralPairs('支撑座2。').map(pair => pair.name)).toEqual(['支撑座'])
    expect(extractNameNumeralPairs('连接座2。').map(pair => pair.name)).toEqual(['连接座'])
    expect(extractNameNumeralPairs('驱动轴2。').map(pair => pair.name)).toEqual(['驱动轴'])
    expect(extractNameNumeralPairs('旋转轴2。').map(pair => pair.name)).toEqual(['旋转轴'])
    expect(extractNameNumeralPairs('壳体1与支撑座2连接。').map(pair => pair.name)).toEqual(['壳体', '支撑座'])
  })

  it('处理被动、否定与副词修饰的前缀而不误伤其他名称', () => {
    expect(extractNameNumeralPairs('底座2由电机3驱动。').map(pair => pair.name)).toEqual(['底座', '电机'])
    expect(extractNameNumeralPairs('壳体1受控制器5控制。').map(pair => pair.name)).toEqual(['壳体', '控制器'])
    expect(extractNameNumeralPairs('底座2不支撑壳体1。').map(pair => pair.name)).toEqual(['底座', '壳体'])
    expect(extractNameNumeralPairs('壳体1不可拆卸地连接底座2。').map(pair => pair.name)).toEqual(['壳体', '底座'])
    expect(extractNameNumeralPairs('壳体1驱动所述转轴4旋转。').map(pair => pair.name)).toEqual(['壳体', '转轴'])
  })
})

describe('全角标号', () => {
  it('括号形与裸形都认全角数字，标号归一为半角', () => {
    expect(extractNameNumeralPairs('壳体１０与底座20连接，阀门（３０）固定。')).toEqual([
      { name: '阀门', numeral: '30', form: 'bracketed' },
      { name: '壳体', numeral: '10', form: 'bare' },
      { name: '底座', numeral: '20', form: 'bare' },
    ])
  })

  it('全角与半角得到同一结果', () => {
    expect(extractNameNumeralPairs('壳体１０与底座20连接，阀门（３０）固定。'))
      .toEqual(extractNameNumeralPairs('壳体10与底座20连接，阀门（30）固定。'))
  })

  it('偏移仍指向原文', () => {
    const text = '壳体１０与底座20连接。'
    const matches = extractNameNumeralPairMatches(text)
    expect(matches[0]?.offset).toBe(0)
    expect(text.slice(matches[1]?.offset ?? 0)).toMatch(/^与底座20/u)
  })

  it('全角数字后的小数与更多全角数字不算标号', () => {
    expect(extractNameNumeralPairs('壳体１０.５')).toEqual([])
    expect(extractNameNumeralPairs('壳体1０５００')).toEqual([])
  })
})
