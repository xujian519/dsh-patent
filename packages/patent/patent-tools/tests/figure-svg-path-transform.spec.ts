import { describe, expect, it } from 'vitest'
import {
  SvgPathTransformError,
  translateSvgPathData,
} from '../src/figure/svg-path-transform.ts'

describe('svg path translation', () => {
  it('translates absolute pairs, single-axis and arc endpoint commands', () => {
    expect(translateSvgPathData('M 0 0 L 10 0', 5, -2)).toBe('M 5 -2 L 15 -2')
    expect(translateSvgPathData('M 0 0 5 5 6 6', 1, 2)).toBe('M 1 2 L 6 7 L 7 8')
    expect(translateSvgPathData('M 0 0 H 10 V 20', 1, 2)).toBe('M 1 2 H 11 V 22')
    expect(translateSvgPathData('M 0 0 C 1 2 3 4 5 6', 1, 2)).toBe('M 1 2 C 2 4 4 6 6 8')
    expect(translateSvgPathData('M 0 0 S 1 2 3 4 Q 5 6 7 8 T 9 10', 1, 2))
      .toBe('M 1 2 S 2 4 4 6 Q 6 8 8 10 T 10 12')
    expect(translateSvgPathData('M 0 0 A 10 5 30 0 1 20 30', 1, 2))
      .toBe('M 1 2 A 10 5 30 0 1 21 32')
    expect(translateSvgPathData('M 0 0 Z L 1 1 z', 1, 2)).toBe('M 1 2 Z L 2 3 z')
  })

  it('keeps relative commands unchanged except a leading relative moveto', () => {
    expect(translateSvgPathData('m 1 2 3 4 l 5 6 h 7 v 8 c 1 2 3 4 5 6 a 1 2 3 4 5 6 7', 10, 20))
      .toBe('m 11 22 l 3 4 l 5 6 h 7 v 8 c 1 2 3 4 5 6 a 1 2 3 4 5 6 7')
    expect(translateSvgPathData('l 1 2 m 3 4', 10, 20)).toBe('l 1 2 m 3 4')
  })

  it('returns empty or whitespace paths unchanged and rejects malformed input loudly', () => {
    expect(translateSvgPathData('', 1, 2)).toBe('')
    expect(translateSvgPathData('   ', 1, 2)).toBe('   ')
    expect(() => translateSvgPathData('M 0 0', Number.NaN, 0)).toThrow(SvgPathTransformError)
    expect(() => translateSvgPathData('M 0 0', 0, Number.POSITIVE_INFINITY)).toThrow(/有限数/u)
    expect(() => translateSvgPathData('X 0 0', 1, 2)).toThrow(/不支持的 SVG path 命令/u)
    expect(() => translateSvgPathData('0 0', 1, 2)).toThrow(/缺少命令/u)
    expect(() => translateSvgPathData('M 0', 1, 2)).toThrow(/参数不足/u)
    expect(() => translateSvgPathData('M 0 0 L 1', 1, 2)).toThrow(/参数不足/u)
  })
})
