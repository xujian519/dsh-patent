import { describe, expect, it } from 'vitest'
import {
  PatentCaseProtocolError,
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  parseCaseJson,
} from '../src/protocol.ts'

const vectors = [
  {
    input: { z: 'x', b: [true, null, '专利'], a: 1 },
    canonical: '{"a":1,"b":[true,null,"专利"],"z":"x"}',
    digest: 'sha256:25ff3c554da549ed49ce93138d3515644803c4018f4d988442f629c00547c64f',
  },
  {
    input: { '！': 1, '𐀀': 2 },
    canonical: '{"𐀀":2,"！":1}',
    digest: 'sha256:6709f3ebd8ee8ba53a1f2367f071b0bea6d120592f3d0906f2a2740db35c05b3',
  },
  {
    input: { b: 1e30, a: 0, c: 0.000001, d: 1e-7 },
    canonical: '{"a":0,"b":1e+30,"c":0.000001,"d":1e-7}',
    digest: 'sha256:6d53e2028ac3c1388a5230f433ec3045ca382611090efbeea7fbcdbc80095a78',
  },
  {
    input: { quote: '"', slash: '/', control: '\u000f', line: '\n' },
    canonical: '{"control":"\\u000f","line":"\\n","quote":"\\\"","slash":"/"}',
    digest: 'sha256:e95cb83b2781a179a7b33195eacbecb9eb6128b7270450b4f5e04bbf4178a8f2',
  },
] as const

describe('canonical JSON', () => {
  it.each(vectors)('matches the protocol golden vector', ({ input, canonical, digest }) => {
    expect(canonicalizeJson(input)).toBe(canonical)
    expect(canonicalDigest(input)).toBe(digest)
    expect(parseCaseJson(canonical)).toEqual(input)
  })

  it('canonicalizes negative zero and keeps array order', () => {
    expect(canonicalizeJson({ array: [2, 1], zero: -0, nested: { z: true, a: null } }))
      .toBe('{"array":[2,1],"nested":{"a":null,"z":true},"zero":0}')
    expect(canonicalizeJson(false)).toBe('false')
    expect(canonicalizeJson({ z: 1, a: 2 })).toBe('{"a":2,"z":1}')
  })

  it('hashes exact object bytes independently from canonical JSON', () => {
    expect(contentDigest(new TextEncoder().encode('专利\n')))
      .toBe('sha256:da4a5d585138ee3416c2506903fa8c9a8d3da16e020ba2a2766e7da71c3a7841')
  })

  it.each([
    { label: 'undefined', value: undefined },
    { label: 'NaN', value: Number.NaN },
    { label: 'Infinity', value: Number.POSITIVE_INFINITY },
    { label: 'bigint', value: 1n },
    { label: 'function', value: () => 1 },
    { label: 'Date', value: new Date() },
    { label: 'Map', value: new Map() },
    { label: 'undefined object property', value: { value: undefined } },
    { label: 'undefined array element', value: [1, undefined] },
    { label: 'high surrogate', value: '\ud800' },
    { label: 'low surrogate key', value: { '\udc00': 1 } },
  ])('rejects values outside I-JSON: $label', ({ value }) => {
    expect(() => canonicalizeJson(value)).toThrow(PatentCaseProtocolError)
  })

  it('rejects cycles without rejecting reused non-cyclic values', () => {
    const cyclic: { self?: unknown } = {}
    cyclic.self = cyclic
    expect(() => canonicalizeJson(cyclic)).toThrow(/循环引用/)
    const shared = { x: 1 }
    expect(canonicalizeJson({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}')
    const cyclicArray: unknown[] = []
    cyclicArray.push(cyclicArray)
    expect(() => canonicalizeJson(cyclicArray)).toThrow(/循环引用/)
  })

  it('rejects non-enumerable, symbol and accessor properties instead of silently dropping them', () => {
    const hidden = {}
    Object.defineProperty(hidden, 'hidden', { value: 1, enumerable: false })
    const accessor = { get value(): number { return 1 } }
    expect(() => canonicalizeJson(hidden)).toThrow(/可枚举数据属性/)
    expect(() => canonicalizeJson(accessor)).toThrow(/必须是数据属性/)
    expect(() => canonicalizeJson({ [Symbol('x')]: 1 })).toThrow(/可枚举数据属性/)
  })

  it('rejects arrays with accessors, extra properties or holes', () => {
    const accessor: unknown[] = []
    Object.defineProperty(accessor, '0', { get: () => 1, enumerable: true })
    accessor.length = 1
    expect(() => canonicalizeJson(accessor)).toThrow(/数组元素/)

    const extra: unknown[] = []
    Object.defineProperty(extra, 'extra', { value: 1, enumerable: true })
    expect(() => canonicalizeJson(extra)).toThrow(/数组只允许/)

    const hole: unknown[] = []
    hole.length = 1
    expect(() => canonicalizeJson(hole)).toThrow(/稀疏槽位/)

    const nonEnumerable: unknown[] = [1]
    Object.defineProperty(nonEnumerable, '0', { value: 1, enumerable: false, configurable: true })
    expect(() => canonicalizeJson(nonEnumerable)).toThrow(/数组元素/)
  })
})

describe('strict JSON parsing', () => {
  it('rejects duplicate decoded keys, including escaped spellings', () => {
    expect(() => parseCaseJson('{"a":1,"a":2}')).toThrow(/重复键/)
    expect(() => parseCaseJson('{"a":1,"\\u0061":2}')).toThrow(/重复键/)
  })

  it('rejects invalid JSON, non-finite overflow, control characters and lone surrogates', () => {
    for (const text of [
      '',
      '{"a":1} trailing',
      '{a:1}',
      '{"a" 1}',
      '{"a":1 "b":2}',
      '[1 2]',
      '[1,]',
      '1e400',
      '-',
      '"line\nbreak"',
      '"\\ud800"',
      '"\\u12G4"',
      '"\\x41"',
      '"unterminated',
    ]) {
      expect(() => parseCaseJson(text)).toThrow(PatentCaseProtocolError)
    }
  })

  it('parses empty containers and every JSON literal', () => {
    expect(parseCaseJson(' \r\n\t{}')).toEqual({})
    expect(parseCaseJson('[]')).toEqual([])
    expect(parseCaseJson('false')).toBe(false)
    expect(parseCaseJson('null')).toBeNull()
  })

  it('preserves __proto__ as data and canonicalizes parsed values', () => {
    const parsed = parseCaseJson('{"__proto__":{"polluted":true},"b":1,"a":2}')
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(true)
    expect(canonicalizeJson(parsed)).toBe('{"__proto__":{"polluted":true},"a":2,"b":1}')
  })

  it('enforces a nesting bound', () => {
    const deep = '['.repeat(257) + '0' + ']'.repeat(257)
    expect(() => parseCaseJson(deep)).toThrow(/嵌套层数/)
  })
})
