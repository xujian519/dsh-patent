import { describe, expect, it } from 'vitest'
import { extractNameNumeralPairs } from '@deepseek-ai/dsh-patent-core'
import {
  compareNumerals,
  extractBareRefs,
  extractBracketedRefs,
  isNumeralToken,
  normalizeNumeral,
  normalizeNumeralInput,
  numeralOrder,
} from '../src/figure/numeral-token.ts'

/** 标号词法：生成侧的纯数字判据与检查侧的宽松抽取共用这一份定义。 */

describe('isNumeralToken', () => {
  it('接受 1–4 位阿拉伯数字，含首尾空白与全角写法', () => {
    expect(isNumeralToken('10')).toBe(true)
    expect(isNumeralToken('1000')).toBe(true)
    expect(isNumeralToken(' 20 ')).toBe(true)
    expect(isNumeralToken('１０')).toBe(true)
  })

  it('拒绝四位以上、字母后缀与数值写法', () => {
    expect(isNumeralToken('10000')).toBe(false)
    expect(isNumeralToken('1a')).toBe(false)
    expect(isNumeralToken('10-1')).toBe(false)
    expect(isNumeralToken('1.5')).toBe(false)
    expect(isNumeralToken('')).toBe(false)
    expect(isNumeralToken('S101')).toBe(false)
  })
})

describe('normalizeNumeral', () => {
  it('归一空白与全角数字，字母后缀保留', () => {
    expect(normalizeNumeral(' 10 ')).toBe('10')
    expect(normalizeNumeral('１０')).toBe('10')
    expect(normalizeNumeral('1a')).toBe('1a')
    expect(normalizeNumeral('1A')).toBe('1A')
  })

  it('不属于检查侧词法时返回 undefined', () => {
    expect(normalizeNumeral('10-1')).toBeUndefined()
    expect(normalizeNumeral('S101')).toBeUndefined()
    expect(normalizeNumeral('(10)')).toBeUndefined()
    expect(normalizeNumeral('')).toBeUndefined()
  })
})

describe('numeralOrder', () => {
  it('先按数字基值，再按后缀字母', () => {
    expect(numeralOrder('10')).toBe(1000)
    expect(numeralOrder('10a')).toBe(1001)
    expect(numeralOrder('10b')).toBe(1002)
    expect(numeralOrder('2')).toBe(200)
  })

  it('无法解析时按 0 处理', () => {
    expect(numeralOrder('壳体')).toBe(0)
  })
})

describe('compareNumerals', () => {
  it('数字序而非字典序', () => {
    expect(['10b', '2', '10a'].sort(compareNumerals)).toEqual(['2', '10a', '10b'])
  })
})

describe('extractBracketedRefs', () => {
  it('两种括号宽度都认，去重并保持首次出现顺序', () => {
    expect(extractBracketedRefs('壳体(10)与盖板（20）连接，卡扣(10)')).toEqual(['10', '20'])
  })

  it('保留字母后缀，让真实标号进入比对', () => {
    expect(extractBracketedRefs('阀座(1a)与壳体(10)')).toEqual(['1a', '10'])
  })

  it('达到上限时停止收集', () => {
    expect(extractBracketedRefs('壳体(10)盖板(20)转轴(30)', 2)).toEqual(['10', '20'])
  })

  it('没有引用时返回空数组', () => {
    expect(extractBracketedRefs('壳体与盖板连接')).toEqual([])
  })
})

describe('extractBareRefs', () => {
  it('只认后接列举分隔符或行尾的裸标号', () => {
    expect(extractBareRefs('壳体10，盖板20，转轴30，')).toEqual(['10', '20', '30'])
    expect(extractBareRefs('壳体10个')).toEqual([])
  })

  it('去重并保持首次出现顺序', () => {
    expect(extractBareRefs('壳体10，盖板20，卡扣10，')).toEqual(['10', '20'])
  })

  it('达到上限时停止收集', () => {
    expect(extractBareRefs('壳体10，盖板20，转轴30，', 2)).toEqual(['10', '20'])
  })
})

describe('全角标号抽取', () => {
  it('括号形与直连形都认全角数字、混合宽度与全角字母后缀', () => {
    expect(extractBracketedRefs('壳体(10)与盖板（２０）连接')).toEqual(['10', '20'])
    expect(extractBracketedRefs('壳体（１０）')).toEqual(['10'])
    expect(extractBracketedRefs('阀座（１ａ）')).toEqual(['1a'])
    expect(extractBareRefs('壳体１０，盖板20，')).toEqual(['10', '20'])
    expect(extractBareRefs('壳体1０，盖板２０，')).toEqual(['10', '20'])
  })

  it('全角与半角得到同一集合', () => {
    expect(extractBracketedRefs('壳体（１０）与盖板（20）')).toEqual(extractBracketedRefs('壳体(10)与盖板(20)'))
    expect(extractBareRefs('壳体１０，盖板２０，')).toEqual(extractBareRefs('壳体10，盖板20，'))
  })

  it('与 patent-core 的名称标号抽取对拍同一字符集', () => {
    const text = '壳体１０，盖板20，阀门（３０）。'
    expect(new Set(extractNameNumeralPairs(text).map(pair => pair.numeral)))
      .toEqual(new Set([...extractBracketedRefs(text), ...extractBareRefs(text)]))
  })
})

describe('normalizeNumeralInput', () => {
  it('标量转文本、去空白并归一全角', () => {
    expect(normalizeNumeralInput(' １０ ')).toBe('10')
    expect(normalizeNumeralInput(10)).toBe('10')
    expect(normalizeNumeralInput('9999')).toBe('9999')
    expect(normalizeNumeralInput('Ａ１')).toBe('A1')
    expect(normalizeNumeralInput('')).toBe('')
  })

  it('以数字开头但不是 1–4 位纯数字时返回 undefined', () => {
    expect(normalizeNumeralInput('1.5')).toBeUndefined()
    expect(normalizeNumeralInput('1a')).toBeUndefined()
    expect(normalizeNumeralInput(100.5)).toBeUndefined()
    expect(normalizeNumeralInput('10000')).toBeUndefined()
  })
})
