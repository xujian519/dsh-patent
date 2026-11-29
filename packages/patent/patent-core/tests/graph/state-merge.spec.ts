import { expect, it } from 'vitest'
import { registerBuiltinAtoms, type GraphState } from '@deepseek-ai/dsh-patent-core'
import { cloneState } from '../../src/graph/state.ts'
import { mergeWithSchema } from '../../src/graph/merge.ts'

registerBuiltinAtoms()

it('cloneState：structuredClone 失败时降级 JSON 往返', () => {
  const state = { fn: (): void => undefined } as unknown as GraphState
  expect(cloneState(state)).toEqual({})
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
