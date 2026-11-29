import { describe, expect, it } from 'vitest'
import { deepEqualJson, isJsonValue, toJsonValue } from '@deepseek-ai/dsh-util-values'

describe('toJsonValue', () => {
  it('copies scalars, arrays, and records without sharing containers', () => {
    const input = { name: 'x', count: 2, flags: [true, null, 'y'], nested: { ok: false } }
    const output = toJsonValue(input)
    expect(output).toEqual(input)
    expect(output).not.toBe(input)
  })

  it('drops absent-ish record keys and turns array holes into null', () => {
    const input = { keep: 1, missing: undefined, fn: () => 1, sym: Symbol('s') }
    const output = toJsonValue(input)
    expect(output).toEqual({ keep: 1 })
    expect(toJsonValue([undefined, () => 1, Symbol('s')])).toEqual([null, null, null])
    // A real hole (not an explicit undefined) must also become null and stay JSON-valid.
    const sparse: Array<number | undefined> = []
    sparse[1] = 1
    const withHole = toJsonValue(sparse)
    expect(withHole).toEqual([null, 1])
    expect(Array.isArray(withHole) && Object.hasOwn(withHole, 0)).toBe(true)
    expect(isJsonValue(withHole)).toBe(true)
    expect(toJsonValue(undefined)).toBeNull()
    expect(toJsonValue(() => 1)).toBeNull()
    expect(toJsonValue(Symbol('s'))).toBeNull()
  })

  it('maps non-finite numbers to null', () => {
    expect(toJsonValue([Number.NaN, Infinity, -Infinity])).toEqual([null, null, null])
  })

  it('throws on bigint and circular structures', () => {
    expect(() => toJsonValue(1n)).toThrow(TypeError)
    const circular: { self?: unknown } = {}
    circular.self = circular
    expect(() => toJsonValue(circular)).toThrow(TypeError)
  })

  it('allows the same object on two sibling branches', () => {
    const shared = { value: 1 }
    expect(toJsonValue({ left: shared, right: shared })).toEqual({ left: { value: 1 }, right: { value: 1 } })
  })
})

describe('deepEqualJson', () => {
  it('reads an own `__proto__` key as a key the other record lacks', () => {
    // JSON.parse creates an own data property, so this value is inside the JSON
    // domain the helper documents; `in` would see the inherited prototype
    // accessor instead and report these two records equal.
    const own: unknown = JSON.parse('{"__proto__":{}}')
    const other: unknown = JSON.parse('{"other":1}')
    expect(isJsonValue(own)).toBe(true)
    expect(deepEqualJson(own, other)).toBe(false)
    expect(deepEqualJson(other, JSON.parse('{"other":1}'))).toBe(true)
  })
})
