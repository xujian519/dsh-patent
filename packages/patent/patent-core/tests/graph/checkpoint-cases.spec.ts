import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryCheckpointStore, JsonFileCheckpointStore, registerBuiltinAtoms, runGraphWithCheckpoints, type GraphCheckpoint } from '@deepseek-ai/dsh-patent-core'

registerBuiltinAtoms()

it('InMemoryCheckpointStore：同 stepIndex 按 createdAt 排序 + loadLatest 空', async () => {
  const store = new InMemoryCheckpointStore()
  const mk = (id: string, stepIndex: number, createdAt: number): GraphCheckpoint =>
    ({ id, graphId: 'g', stepIndex, state: {}, activeNodes: [], createdAt })
  await store.save(mk('c1', 1, 10))
  await store.save(mk('c2', 1, 20))
  await store.save(mk('c3', 2, 5))
  expect((await store.loadLatest('g'))?.id).toBe('c3')
  expect(await store.list('g')).toEqual(['c1', 'c2', 'c3'])
  expect(await store.loadLatest('other')).toBeUndefined()
})

it('JsonFileCheckpointStore：多检查点排序与空存储 loadLatest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sati-cp-cov-'))
  try {
    const store = new JsonFileCheckpointStore(dir)
    await store.save({ id: 'j1', graphId: 'g', stepIndex: 1, state: { a: 1 }, activeNodes: [], createdAt: 1 })
    await store.save({ id: 'j2', graphId: 'g', stepIndex: 1, state: { b: 2 }, activeNodes: [], createdAt: 2 })
    await store.save({ id: 'x1', graphId: 'other', stepIndex: 0, state: {}, activeNodes: [], createdAt: 0 })
    expect(await store.list('g')).toEqual(['j1', 'j2'])
    expect((await store.loadLatest('g'))?.id).toBe('j2')
    expect(await store.loadLatest('zzz')).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('runGraphWithCheckpoints：选项透传与无检查点路径', async () => {
  const fake = {
    run: async () => ({ completed: true, steps: 0, state: {}, degraded: [] }),
    resume: async () => ({ completed: true, steps: 0, state: {}, degraded: [] }),
  }
  const store = new InMemoryCheckpointStore()
  const r = await runGraphWithCheckpoints(fake, {}, {
    store,
    graphId: 'g',
    provider: {},
    failFast: true,
    signal: new AbortController().signal,
  })
  expect(r.result.completed).toBe(true)
  expect(r.checkpointId).toBeUndefined()
})
