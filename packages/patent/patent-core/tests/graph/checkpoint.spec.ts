import { expect, it, vi } from 'vitest'
import {
  APPROVAL_GRANTED_KEY,
  GRAPH_CHECKPOINT_SCHEMA_VERSION,
  InMemoryCheckpointStore,
  grantApproval,
  runGraphWithCheckpoints,
  type GraphCheckpoint,
  type GraphState,
} from '@deepseek-ai/dsh-patent-core'
import { APPROVAL_GRANTED_NODES_KEY, isGateApproved } from '../../src/atoms/handlers/builtin/gate.ts'
import { GraphBuilder } from '../../src/graph/engine.ts'
import { GraphInterruptError } from '../../src/graph/types.ts'

const node = (key: string, value: unknown) => async (): Promise<GraphState> => ({ [key]: value })

it('InMemoryCheckpointStore: save/load/loadLatest/list', async () => {
  const store = new InMemoryCheckpointStore()
  const cp1: GraphCheckpoint = {
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id: 'g-0',
    graphId: 'g',
    stepIndex: 0,
    state: { a: 1 },
    activeNodes: ['b'],
    createdAt: 1,
  }
  const cp2: GraphCheckpoint = {
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id: 'g-1',
    graphId: 'g',
    stepIndex: 1,
    state: { a: 1, b: 2 },
    activeNodes: ['c'],
    createdAt: 2,
  }
  await store.save(cp1)
  await store.save(cp2)
  expect((await store.load('g-0'))?.state).toEqual({ a: 1 })
  expect(await store.load('missing')).toBeUndefined()
  // loadLatest 取 stepIndex 最大者。
  expect((await store.loadLatest('g'))?.id).toBe('g-1')
  expect(await store.list('g')).toEqual(['g-0', 'g-1'])
})


it('InMemoryCheckpointStore: loadLatest selects the newest run even when an older run has more steps', async () => {
  const store = new InMemoryCheckpointStore()
  await store.save({
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id: 'old-5', graphId: 'g', stepIndex: 5, state: { run: 'old' }, activeNodes: ['a'],
    createdAt: 100, runInstanceId: 'run-old', runCreatedAt: 100,
  })
  await store.save({
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id: 'new-1', graphId: 'g', stepIndex: 1, state: { run: 'new' }, activeNodes: ['a'],
    createdAt: 200, runInstanceId: 'run-new', runCreatedAt: 200,
  })
  expect((await store.loadLatest('g'))?.id).toBe('new-1')
  expect(await store.list('g')).toEqual(['old-5', 'new-1'])
})

it('InMemoryCheckpointStore: within one run the highest step wins despite clock rollback', async () => {
  const store = new InMemoryCheckpointStore()
  for (const [id, step, createdAt] of [['r-0', 0, 500], ['r-2', 2, 50], ['r-1', 1, 900]] as const) {
    await store.save({
      schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
      id, graphId: 'g', stepIndex: step, state: {}, activeNodes: ['a'], createdAt,
      runInstanceId: 'run-x', runCreatedAt: 100,
    })
  }
  expect((await store.loadLatest('g'))?.id).toBe('r-2')
})

it('runGraphWithCheckpoints: same-ms and rolled-back clocks still order later runs as latest', async () => {
  const graph = new GraphBuilder().addNode('a', node('a', 1)).compile('a')
  const store = new InMemoryCheckpointStore()
  const now = vi.spyOn(Date, 'now')
  try {
    now.mockReturnValue(1000)
    const first = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'clock' })
    now.mockReturnValue(1000)
    const second = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'clock' })
    now.mockReturnValue(500)
    const third = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'clock' })
    expect(first.checkpointId).toBeTruthy()
    expect((await store.loadLatest('clock'))?.id).toBe(third.checkpointId)
    expect(await store.list('clock')).toHaveLength(3)
    expect((await store.load(second.checkpointId!))?.runInstanceId).toBeTruthy()
  } finally {
    now.mockRestore()
  }
})

it('runGraphWithCheckpoints: 中断后 resume 从正确超步继续', async () => {
  let shouldInterrupt = true
  const builder = new GraphBuilder()
  builder
    .addNode('a', node('a', 1))
    .addNode('gate', async () => {
      if (shouldInterrupt) {
        shouldInterrupt = false
        throw new GraphInterruptError('审批暂停', { review_context: '确认' })
      }
      return { gate_passed: true }
    })
    .addNode('c', node('c', 3))
    .addEdge('a', 'gate')
    .addEdge('gate', 'c')
  const graph = builder.compile('a')
  const store = new InMemoryCheckpointStore()

  // 第一次：gate 中断。
  const first = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g1' })
  expect(first.result.completed).toBe(false)
  expect(first.result.interrupted?.node).toBe('gate')
  expect(first.checkpointId).toBeTruthy()

  // resume：从最新检查点继续，gate 放行，c 执行。
  const latest = await store.loadLatest('g1')
  expect(latest).toBeTruthy()
  const second = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g1', resumeFrom: latest! })
  expect(second.result.completed).toBe(true)
  expect(second.result.state.a).toBe(1)
  expect(second.result.state.gate_passed).toBe(true)
  expect(second.result.state.c).toBe(3)
})

it('runGraphWithCheckpoints: 拒绝跨图恢复', async () => {
  const graph = new GraphBuilder().addNode('a', node('a', 1)).compile('a')
  const store = new InMemoryCheckpointStore()
  await store.save({
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id: 'other-0',
    graphId: 'other',
    stepIndex: 0,
    state: { stale: true },
    activeNodes: ['a'],
    createdAt: 1,
  })
  const foreign = await store.load('other-0')
  await expect(runGraphWithCheckpoints(graph, {}, { store, graphId: 'g', resumeFrom: foreign! }))
    .rejects.toThrow(/属于图 other/)
})

it('runGraphWithCheckpoints: 同一图的第二次运行不覆盖既有检查点', async () => {
  const graph = new GraphBuilder().addNode('a', node('a', 1)).compile('a')
  const store = new InMemoryCheckpointStore()
  await store.save({
    schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION,
    id: 'g-0',
    graphId: 'g',
    stepIndex: 0,
    state: { run: 'first' },
    activeNodes: ['a'],
    createdAt: 1,
  })
  const result = await runGraphWithCheckpoints(graph, { input: true }, { store, graphId: 'g' })
  expect(result.checkpointId).toMatch(/^g-r/)
  expect(result.checkpointId).not.toBe('g-0')
  expect((await store.load('g-0'))?.state).toEqual({ run: 'first' })
  expect((await store.load(result.checkpointId ?? ''))?.state).toEqual({ input: true })
})

it('grantApproval：写入门粒度放行记录后 resume 通过审批门（HITL 闭环）', async () => {
  const builder = new GraphBuilder()
  builder
    .addNode('a', node('a', 1))
    .addNode('gate', async ({ state, nodeName }) => {
      // 引擎必须注入节点名——门粒度判定（放行记录按门 id）依赖它。
      expect(nodeName).toBe('gate')
      if (nodeName === undefined || !isGateApproved(state, nodeName)) {
        throw new GraphInterruptError('审批暂停', { review_context: '确认' })
      }
      return { gate_passed: true }
    })
    .addNode('c', node('c', 3))
    .addEdge('a', 'gate')
    .addEdge('gate', 'c')
  const graph = builder.compile('a')
  const store = new InMemoryCheckpointStore()

  // 第一次：审批门中断，拿到 checkpointId。
  const first = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g2' })
  expect(first.result.completed).toBe(false)
  expect(first.result.interrupted?.node).toBe('gate')
  expect(first.checkpointId).toBeTruthy()

  // 人工批准：grantApproval 把「该检查点正在等待的门 id」写入 state（非全局布尔）。
  const granted = await grantApproval(store, first.checkpointId!)
  expect(granted).toBeTruthy()
  expect(granted!.state[APPROVAL_GRANTED_NODES_KEY]).toEqual(['gate'])
  // 共享 state 不得出现全局放行布尔（会让一次放行泄漏到后续所有门）。
  expect(granted!.state[APPROVAL_GRANTED_KEY]).toBeUndefined()

  // 幂等：重复批准无副作用，放行记录不变。
  const grantedAgain = await grantApproval(store, first.checkpointId!)
  expect(grantedAgain).toBeTruthy()
  expect(grantedAgain!.state[APPROVAL_GRANTED_NODES_KEY]).toEqual(['gate'])

  // 审批后 resume：审批门放行，后续节点执行（真正通过审批门）。
  const second = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g2', resumeFrom: granted! })
  expect(second.result.completed).toBe(true)
  expect(second.result.state.gate_passed).toBe(true)
  expect(second.result.state.c).toBe(3)
})

it('grantApproval：批准非门检查点不放行任何门（fail-closed，不静默放行下游）', async () => {
  const builder = new GraphBuilder()
  builder
    .addNode('a', node('a', 1))
    .addNode('gate', async ({ state, nodeName }) => {
      if (nodeName === undefined || !isGateApproved(state, nodeName)) {
        throw new GraphInterruptError('审批暂停', { review_context: '确认' })
      }
      return { gate_passed: true }
    })
    .addNode('c', node('c', 3))
    .addEdge('a', 'gate')
    .addEdge('gate', 'c')
  const graph = builder.compile('a')
  const store = new InMemoryCheckpointStore()
  await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g3' })

  // 批准「入口超步」的检查点（activeNodes = ['a']，没有任何门）→ 放行记录里没有 gate。
  const wrong = await grantApproval(store, 'g3-0')
  expect(wrong).toBeTruthy()
  expect(wrong!.state[APPROVAL_GRANTED_NODES_KEY]).toEqual(['a'])

  const resumed = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g3', resumeFrom: wrong! })
  expect(resumed.result.completed).toBe(false)
  expect(resumed.result.interrupted?.node).toBe('gate')
  expect(resumed.result.state.gate_passed).toBeUndefined()
})

it('grantApproval：同 run 两道审批门只批准第一道，第二道仍中断（不放行泄漏）', async () => {
  const builder = new GraphBuilder()
  builder
    .addNode('a', node('a', 1))
    .addNode('gate1', async ({ state, nodeName }) => {
      if (nodeName === undefined || !isGateApproved(state, nodeName)) {
        throw new GraphInterruptError('审批暂停 1', { review_context: '第一道' })
      }
      return { gate1_passed: true }
    })
    .addNode('gate2', async ({ state, nodeName }) => {
      if (nodeName === undefined || !isGateApproved(state, nodeName)) {
        throw new GraphInterruptError('审批暂停 2', { review_context: '第二道' })
      }
      return { gate2_passed: true }
    })
    .addNode('c', node('c', 3))
    .addEdge('a', 'gate1')
    .addEdge('gate1', 'gate2')
    .addEdge('gate2', 'c')
  const graph = builder.compile('a')
  const store = new InMemoryCheckpointStore()

  // 第一道门中断 → 批准 → resume 推进到第二道门，第二道门必须仍中断。
  const first = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g4' })
  expect(first.result.interrupted?.node).toBe('gate1')
  const granted = await grantApproval(store, first.checkpointId!)
  const second = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g4', resumeFrom: granted! })
  expect(second.result.state.gate1_passed).toBe(true)
  expect(second.result.completed).toBe(false)
  expect(second.result.interrupted?.node).toBe('gate2')
  expect(second.result.state.gate2_passed).toBeUndefined()
  expect(second.checkpointId).toBeTruthy()

  // 再批准第二道门 → resume 走完。
  const granted2 = await grantApproval(store, second.checkpointId!)
  const third = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g4', resumeFrom: granted2! })
  expect(third.result.completed).toBe(true)
  expect(third.result.state.gate2_passed).toBe(true)
  expect(third.result.state.c).toBe(3)
})

it('grantApproval：检查点不存在返回 undefined', async () => {
  const store = new InMemoryCheckpointStore()
  expect(await grantApproval(store, 'missing')).toBeUndefined()
})

it('runGraphWithCheckpoints: 完成路径亦保存最终态检查点', async () => {
  const builder = new GraphBuilder()
  builder.addNode('a', node('done', true)).addEdge('a', '__end__')
  const graph = builder.compile('a')
  const store = new InMemoryCheckpointStore()
  const { result, checkpointId } = await runGraphWithCheckpoints(graph, {}, { store, graphId: 'g2' })
  expect(result.completed).toBe(true)
  expect(checkpointId).toBeTruthy()
  const cp = await store.load(checkpointId!)
  expect(cp?.activeNodes[0]).toBe('a')
})

it('InMemoryCheckpointStore.loadLatest 返回克隆：外部修改不污染存储', async () => {
  const store = new InMemoryCheckpointStore()
  await store.save({ schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION, id: 'c1', graphId: 'g', stepIndex: 1, state: { a: 1 }, activeNodes: ['x'], createdAt: 1 })
  const latest = await store.loadLatest('g')
  expect(latest).toBeDefined()
  if (latest !== undefined) {
    latest.state['a'] = 999
    latest.activeNodes.push('polluted')
  }
  const again = await store.loadLatest('g')
  expect(again?.state).toEqual({ a: 1 })
  expect(again?.activeNodes).toEqual(['x'])
})
