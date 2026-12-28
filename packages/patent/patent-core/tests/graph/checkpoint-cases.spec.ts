import { expect, it } from 'vitest'
import { GRAPH_CHECKPOINT_SCHEMA_VERSION, InMemoryCheckpointStore, registerBuiltinAtoms, runGraphWithCheckpoints, type GraphCheckpoint } from '@deepseek-ai/dsh-patent-core'
import type { GraphRunResult, GraphState, RunOptions } from '../../src/graph/types.ts'

registerBuiltinAtoms()

it('InMemoryCheckpointStore：同 stepIndex 按 createdAt 排序 + loadLatest 空', async () => {
  const store = new InMemoryCheckpointStore()
  const mk = (id: string, stepIndex: number, createdAt: number): GraphCheckpoint =>
    ({ schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION, id, graphId: 'g', stepIndex, state: {}, activeNodes: [], createdAt })
  await store.save(mk('c1', 1, 10))
  await store.save(mk('c2', 1, 20))
  await store.save(mk('c3', 2, 5))
  expect((await store.loadLatest('g'))?.id).toBe('c3')
  expect(await store.list('g')).toEqual(['c1', 'c2', 'c3'])
  expect(await store.loadLatest('other')).toBeUndefined()
})


it('InMemoryCheckpointStore：同运行同一步同时间按 id 稳定排序，同创建时间运行按 runInstanceId 排序', async () => {
  const store = new InMemoryCheckpointStore()
  const mk = (id: string, stepIndex: number, createdAt: number, runInstanceId: string, runCreatedAt: number): GraphCheckpoint =>
    ({ schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION, id, graphId: 'g', stepIndex, state: {}, activeNodes: [], createdAt, runInstanceId, runCreatedAt })
  await store.save(mk('b', 1, 1, 'run-a', 5))
  await store.save(mk('a', 1, 1, 'run-a', 5))
  await store.save(mk('c', 0, 9, 'run-b', 5))
  expect(await store.list('g')).toEqual(['a', 'b', 'c'])
  expect((await store.loadLatest('g'))?.id).toBe('c')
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
