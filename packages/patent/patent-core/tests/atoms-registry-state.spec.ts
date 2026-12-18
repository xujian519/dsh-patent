import { expect, it } from 'vitest'
import { AtomRegistry, StageHandlerRegistry, registerBuiltinAtoms } from '@deepseek-ai/dsh-patent-core'
import { AtomRegistryError } from '../src/atoms/atom.ts'
import { collectStateText } from '../src/atoms/handler.ts'

registerBuiltinAtoms()

it('AtomRegistry：缺少 description 抛错', () => {
  const reg = new AtomRegistry()
  expect(() => {
    reg.register({ name: 'x', description: '  ', category: 'search', inputSchema: [], outputSchema: [] })
  }).toThrow(AtomRegistryError)
})

it('StageHandlerRegistry：缺少 name 抛错（构造函数经 register 覆盖）', () => {
  const reg = new StageHandlerRegistry()
  try {
    reg.register({ name: '  ', category: 'search', execute: async () => ({}) })
    expect.unreachable('应抛出 StageHandlerRegistryError')
  } catch (err) {
    expect((err as Error).name).toBe('StageHandlerRegistryError')
  }
})

it('collectStateText：skipKey 过滤与数组块', () => {
  expect(collectStateText({ a: 'text' }, { skipKey: key => key === 'a' })).toBe('')
  expect(collectStateText({ a: 'text', b: 'keep' }, { skipKey: key => key === 'a' })).toBe('## b\nkeep')
  expect(collectStateText({ list: ['x', 'y'] })).toBe('## list\n[\n  "x",\n  "y"\n]')
})

it('collectStateText：无块时 fallback 兜底', () => {
  expect(collectStateText({ _meta: 'm', empty: '' }, { fallback: 'fb' })).toBe('fb')
  expect(collectStateText({ _meta: 'm' })).toBe('')
})
