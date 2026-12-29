import { describe, expect, it } from 'vitest'
import {
  NUMERIC_ANY_UNIT_ALTERNATION,
  NUMERIC_UNIT_TOKEN_ALTERNATION,
  canonicalNumericUnit,
  convertNumericValue,
  normalizeNumericUnit,
  parseNumericValue,
} from '../../src/novelty/index.ts'

describe('canonicalNumericUnit', () => {
  it('把同一单位的不同写法归到同一个键', () => {
    expect(canonicalNumericUnit('毫米')).toBe('mm')
    expect(canonicalNumericUnit('℃')).toBe('°')
    expect(canonicalNumericUnit('°c')).toBe('°')
    expect(canonicalNumericUnit('度')).toBe('°')
    expect(canonicalNumericUnit('％')).toBe('%')
    expect(canonicalNumericUnit(' 千帕 ')).toBe('kpa')
    expect(canonicalNumericUnit('mL')).toBe('ml')
    expect(canonicalNumericUnit('MPa')).toBe('mpa')
  })

  it('不把大小不同的单位合并，表外写法原样返回', () => {
    expect(canonicalNumericUnit('米')).toBe('m')
    expect(canonicalNumericUnit('毫米')).toBe('mm')
    expect(canonicalNumericUnit('rpm')).toBe('rpm')
    expect(canonicalNumericUnit('MM')).toBe('MM')
    expect(canonicalNumericUnit('mM')).toBe('mM')
    expect(canonicalNumericUnit('mPa')).toBe('mPa')
  })
})

describe('NUMERIC_ANY_UNIT_ALTERNATION', () => {
  it('同时接受中文与拉丁单位写法', () => {
    const pattern = new RegExp(`^(${NUMERIC_ANY_UNIT_ALTERNATION})$`)
    expect(pattern.test('毫米')).toBe(true)
    expect(pattern.test('mm')).toBe(true)
    expect(pattern.test('度')).toBe(true)
  })
})

describe('parseNumericValue', () => {
  it('把三种负号写法与正号解析成同一个数值，缺席片段为 NaN', () => {
    expect(parseNumericValue('-5')).toBe(-5)
    expect(parseNumericValue('−5')).toBe(-5)
    expect(parseNumericValue('－5')).toBe(-5)
    expect(parseNumericValue('+5')).toBe(5)
    expect(parseNumericValue('-0.5')).toBe(-0.5)
    expect(parseNumericValue(undefined)).toBeNaN()
  })
})

describe('normalizeNumericUnit', () => {
  it('把摄氏与全角百分号写法归一成展示写法，其余原样返回', () => {
    expect(normalizeNumericUnit('℃')).toBe('°')
    expect(normalizeNumericUnit('°C')).toBe('°')
    expect(normalizeNumericUnit('°c')).toBe('°')
    expect(normalizeNumericUnit('％')).toBe('%')
    expect(normalizeNumericUnit('mm')).toBe('mm')
    expect(normalizeNumericUnit('°F')).toBe('°F')
  })
})

describe('convertNumericValue', () => {
  it('同量纲按换算比例换算，量纲不同或写法未知时不可换算', () => {
    expect(convertNumericValue(1, 'm', 'mm')).toBeCloseTo(1000, 9)
    expect(convertNumericValue(700, 'mg', 'g')).toBeCloseTo(0.7, 12)
    expect(convertNumericValue(5, '毫米', 'mm')).toBe(5)
    expect(convertNumericValue(5, 'mm', 's')).toBeUndefined()
    expect(convertNumericValue(5, 'mm', 'mM')).toBeUndefined()
  })
})

describe('完整单位 token（F-PAT-365 / F-PAT-370）', () => {
  it('复合单位与三字汉字单位整体成立，不被截成更简单的单位', () => {
    const pattern = new RegExp(`^(${NUMERIC_UNIT_TOKEN_ALTERNATION})$`)
    for (const unit of ['mol/L', 'mg/kg', 'mPa·s', 'g/cm^3', 'mm²', '°F', 'mmHg', '℉', '摄氏度']) {
      expect(pattern.test(unit), unit).toBe(true)
    }
    for (const notUnit of ['任一', '公开', '华氏度']) {
      expect(pattern.test(notUnit), notUnit).toBe(false)
    }
  })

  it('摄氏度与 ℃、度 归一到同一个规范键，与华氏写法不可换算', () => {
    expect(canonicalNumericUnit('摄氏度')).toBe('°')
    expect(convertNumericValue(20, '摄氏度', '℃')).toBe(20)
    expect(convertNumericValue(20, '摄氏度', '度')).toBe(20)
    expect(convertNumericValue(20, '摄氏度', '°F')).toBeUndefined()
    expect(convertNumericValue(20, '摄氏度', '℉')).toBeUndefined()
    expect(convertNumericValue(20, '摄氏度', '华氏度')).toBeUndefined()
  })
})
