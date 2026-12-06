import { describe, expect, it } from 'vitest'
import {
  artifactRef,
  canonicalJson,
  CanonicalJsonError,
  contentDigest,
  figureAcceptanceRef,
  receiptRef,
  recordDigest,
  sha256Hex,
} from '../src/figure/digest.ts'

/** canonical JSON 固定键序与数值格式；摘要字段只从顶层排除。 */

describe('canonicalJson', () => {
  it('对象键递归排序，输入书写顺序不影响结果', () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } }))
      .toBe('{"a":{"c":3,"d":4},"b":1}')
    expect(canonicalJson({ a: { c: 3, d: 4 }, b: 1 }))
      .toBe('{"a":{"c":3,"d":4},"b":1}')
  })

  it('数组保持原顺序', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]')
    expect(canonicalJson([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]')
  })

  it('对象中的 undefined 键省略，数组中的 undefined 拒绝', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}')
    expect(() => canonicalJson([1, undefined])).toThrow(CanonicalJsonError)
  })

  it('数值格式稳定并拒绝非有限值', () => {
    expect(canonicalJson({ a: -0, b: 1.5, c: 1e21 })).toBe('{"a":0,"b":1.5,"c":1e+21}')
    expect(() => canonicalJson({ a: Number.NaN })).toThrow('非有限数值')
    expect(() => canonicalJson({ a: Number.POSITIVE_INFINITY })).toThrow('非有限数值')
  })

  it('拒绝 bigint、函数与循环引用', () => {
    expect(() => canonicalJson({ a: 1n })).toThrow(CanonicalJsonError)
    expect(() => canonicalJson({ a: () => 1 })).toThrow(CanonicalJsonError)
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic['self'] = cyclic
    expect(() => canonicalJson(cyclic)).toThrow('循环引用')
    const cyclicArray: unknown[] = []
    cyclicArray.push(cyclicArray)
    expect(() => canonicalJson(cyclicArray)).toThrow('循环引用')
  })

  it('只排除顶层指定字段', () => {
    expect(canonicalJson({ keep: { drop: 1 }, drop: 2 }, { exclude: ['drop'] }))
      .toBe('{"keep":{"drop":1}}')
  })
})

describe('contentDigest', () => {
  it('同一输入重复计算摘要相同，改一个字段摘要变化', () => {
    const value = { b: [2, 1], a: 'x' }
    const first = contentDigest(value)
    expect(contentDigest({ a: 'x', b: [2, 1] })).toBe(first)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(contentDigest({ ...value, a: 'y' })).not.toBe(first)
  })

  it('sha256Hex 与内容摘要对同一 canonical 文本一致', () => {
    const value = { z: 1, a: [true, null] }
    expect(contentDigest(value)).toBe(sha256Hex(canonicalJson(value)))
  })
})

describe('自排除摘要', () => {
  it('recordDigest 排除自身字段', () => {
    const base = { version: 1, artifactRef: 'drawing_artifact@abc', recordDigest: 'stale' }
    expect(recordDigest(base)).toBe(contentDigest(base, { exclude: ['recordDigest'] }))
    expect(recordDigest(base)).toBe(recordDigest({ ...base, recordDigest: 'other' }))
  })

  it('receiptRef 排除自身并带 figure_review 前缀', () => {
    const receipt = { version: 1, caseId: 'case-1', scope: 'figure-plan', planDigest: 'abc' }
    const ref = receiptRef(receipt)
    expect(ref).toBe(`figure_review@${contentDigest(receipt)}`)
    expect(receiptRef({ ...receipt, receiptRef: 'stale' })).toBe(ref)
  })

  it('artifactRef 对完整 artifact 取摘要并带 drawing_artifact 前缀', () => {
    const artifact = { version: 1, digests: { legacySemanticDigest: 'abc' }, chain: {} }
    const ref = artifactRef(artifact)
    expect(ref).toBe(`drawing_artifact@${contentDigest(artifact)}`)
    expect(ref).toMatch(/^drawing_artifact@[0-9a-f]{64}$/)
  })

  it('figureAcceptanceRef 对完整验收文件取摘要', () => {
    const acceptance = { version: 1, recordDigest: 'stale', figures: [], case: { version: 1 } }
    const ref = figureAcceptanceRef(acceptance)
    expect(ref).toBe(`figure_acceptance@${contentDigest(acceptance)}`)
    expect(figureAcceptanceRef({ ...acceptance, recordDigest: 'other' })).not.toBe(ref)
  })
})
