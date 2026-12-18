import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryCheckpointStore, JsonFileCheckpointStore, registerBuiltinAtoms, runGraphWithCheckpoints, type GraphCheckpoint } from '@deepseek-ai/dsh-patent-core'
import type { GraphRunResult, GraphState, RunOptions } from '../../src/graph/types.ts'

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

it('runGraphWithCheckpoints：选项透传、超步检查点与同名运行前缀切换', async () => {
  const seen: Array<{ provider?: unknown; failFast?: unknown; signal?: AbortSignal | undefined }> = []
  const fake = {
    run: async (_initial: GraphState, opts?: RunOptions): Promise<GraphRunResult> => {
      seen.push({ provider: opts?.provider, failFast: opts?.failFast, signal: opts?.signal })
      await opts?.onSuperStepStart?.(0, ['n1'], { step: 0 })
      return { completed: true, steps: 1, state: {}, degraded: [] }
    },
    resume: async (): Promise<GraphRunResult> => ({ completed: true, steps: 0, state: {}, degraded: [] }),
  }
  const store = new InMemoryCheckpointStore()
  const provider = {}
  const signal = new AbortController().signal
  const first = await runGraphWithCheckpoints(fake, {}, {
    store,
    graphId: 'g',
    provider,
    failFast: true,
    signal,
  })
  expect(first.result.completed).toBe(true)
  expect(first.checkpointId).toBe('g-0')
  expect(seen[0]).toEqual({ provider, failFast: true, signal })
  expect(await store.load('g-0')).toMatchObject({
    id: 'g-0',
    graphId: 'g',
    stepIndex: 0,
    state: { step: 0 },
    activeNodes: ['n1'],
  })

  const second = await runGraphWithCheckpoints(fake, {}, { store, graphId: 'g' })
  expect(seen[1]).toEqual({ provider: undefined, failFast: undefined, signal: undefined })
  expect(second.checkpointId).toMatch(/^g-r[^-]+-0$/)
  expect(second.checkpointId).not.toBe('g-0')
  expect(await store.list('g')).toHaveLength(2)
  expect((await store.load('g-0'))?.state).toEqual({ step: 0 })
})

it('runGraphWithCheckpoints：没有超步时不产生检查点', async () => {
  const fake = {
    run: async (): Promise<GraphRunResult> => ({ completed: true, steps: 0, state: {}, degraded: [] }),
    resume: async (): Promise<GraphRunResult> => ({ completed: true, steps: 0, state: {}, degraded: [] }),
  }
  const store = new InMemoryCheckpointStore()
  const r = await runGraphWithCheckpoints(fake, {}, { store, graphId: 'g-no-step' })
  expect(r.result.completed).toBe(true)
  expect(r.checkpointId).toBeUndefined()
  expect(await store.list('g-no-step')).toEqual([])
})
