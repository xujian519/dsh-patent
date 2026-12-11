import { expect, it, vi } from 'vitest'
import { registerBuiltinAtoms, type GraphState } from '@deepseek-ai/dsh-patent-core'
import { GraphEngineError } from '../../src/graph/types.ts'
import { cloneState } from '../../src/graph/state.ts'
import { mergeWithSchema } from '../../src/graph/merge.ts'

registerBuiltinAtoms()

it('cloneState：含不可克隆值时点名报错，不静默丢弃键', () => {
  const state = { fn: (): void => undefined } as unknown as GraphState
  expect(() => cloneState(state)).toThrow(GraphEngineError)
  expect(() => cloneState(state)).toThrow(/无法深拷贝/)
  // 可克隆值仍按原样保留类型（Date 不做 JSON 往返）。
  const date = new Date('2026-01-01T00:00:00Z')
  const cloned = cloneState({ date, nested: { n: 1 } })
  expect(cloned.date).toBeInstanceOf(Date)
  expect(cloned.nested).toEqual({ n: 1 })
})

it('cloneState：深拷贝抛出非 Error 值时仍把原因写进报错', () => {
  const clone = vi.spyOn(globalThis, 'structuredClone').mockImplementation(() => {
    throw 'boom'
  })
  try {
    expect(() => cloneState({})).toThrow(/boom/)
  } finally {
    clone.mockRestore()
  }
})

it('mergeWithSchema：union 对象/空值去重键', () => {
  const state: GraphState = {}
  mergeWithSchema(state, [{ node: 'a', delta: { list: [{ id: 1 }, null, 'x'] } }], { list: 'union' })
  expect(state.list).toEqual([{ id: 1 }, null, 'x'])

  const dedup: GraphState = {}
  mergeWithSchema(dedup, [
    { node: 'a', delta: { list: [{ id: 1 }] } },
    { node: 'b', delta: { list: [{ id: 1 }] } },
  ], { list: 'union' })
  expect(dedup.list).toEqual([{ id: 1 }])
})

it('mergeWithSchema：merge_map 非对象兜底', () => {
  const state: GraphState = { m: 'not-an-object' }
  mergeWithSchema(state, [{ node: 'a', delta: { m: { b: 2 } } }], { m: 'merge_map' })
  expect(state.m).toEqual({ b: 2 })

  const state2: GraphState = { m: { a: 1 } }
  mergeWithSchema(state2, [{ node: 'a', delta: { m: 'scalar' } }], { m: 'merge_map' })
  expect(state2.m).toEqual({ a: 1 })
})
