import { expect, it } from 'vitest'
import { GRAPH_CHECKPOINT_SCHEMA_VERSION, StageHandlerRegistry, manifestToGraph, registerBuiltinAtoms, type GraphCheckpoint, type StageProvider, type WorkflowManifest } from '@deepseek-ai/dsh-patent-core'
import { GraphBuilder } from '../../src/graph/engine.ts'
import { GraphEngineError } from '../../src/graph/types.ts'
import { KeywordsHandler } from '../../src/atoms/handlers/builtin/search.ts'

registerBuiltinAtoms()

it('engine：setSchema 与编译校验（边指向未注册节点）', () => {
  const builder = new GraphBuilder()
  builder.addNode('a', async () => ({ v: 1 })).setSchema({ v: 'append' })
  const bad = new GraphBuilder()
  bad.addNode('a', async () => ({})).addEdge('a', 'ghost')
  expect(() => bad.compile('a')).toThrow(GraphEngineError)
})

it('engine：已中止 signal 直接取消；节点抛非 Error 降级', async () => {
  const g = new GraphBuilder().addNode('a', async () => ({ x: 1 })).addEdge('a', '__end__').compile('a')
  const controller = new AbortController()
  controller.abort()
  await expect(g.run({}, { signal: controller.signal })).rejects.toThrow(/已取消/)

  const g2 = new GraphBuilder()
    .addNode('a', async () => { throw 'boom' })
    .addEdge('a', '__end__')
    .compile('a')
  const r2 = await g2.run({}, { provider: {} })
  expect(String((r2.state.a__degradation as { message?: unknown })?.message)).toBe('boom')
})

it('engine：运行期间取消上报为取消（signal 透传路径）', async () => {
  const g = new GraphBuilder()
    .addNode('a', async () => { controller.abort(); return { x: 1 } })
    .addEdge('a', '__end__')
    .compile('a')
  const controller = new AbortController()
  await expect(g.run({}, { signal: controller.signal })).rejects.toThrow(/已取消/)
})

it('engine：LLM 调用中取消穿透 handler 与节点策略，全图拒绝而不是节点降级', async () => {
  const controller = new AbortController()
  const handlers = new StageHandlerRegistry()
  handlers.register(new KeywordsHandler())
  const manifest: WorkflowManifest = {
    id: 'cancel_llm', name: '取消穿透', caseType: 'test',
    stages: [{ id: 'kw', strategy: 'chain', description: '关键词', atom: 'keywords' }],
  }
  const provider: StageProvider = {
    callLLM: (_prompt, _opts, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      controller.abort()
    }),
  }
  const g = manifestToGraph(manifest, { handlers, provider })
  await expect(g.run({ input: '一种过滤装置' }, { signal: controller.signal }))
    .rejects.toMatchObject({ name: 'StageCancelledError', stageId: 'keywords' })
})

it('engine：maxSteps 耗尽触发护栏（completed=false）', async () => {
  const g = new GraphBuilder()
    .addNode('a', async () => ({ v: 1 }))
    .setConditionalEdge('a', () => ['a'])
    .compile('a', 3)
  const r = await g.run({})
  expect(r.completed).toBe(false)
  expect(r.steps).toBe(3)
})

it('engine：resume 时 active 引用缺失节点直接拒绝，不把未执行报成完成', async () => {
  const g = new GraphBuilder().addNode('a', async () => ({ x: 1 })).addEdge('a', '__end__').compile('a')
  const cp: GraphCheckpoint = { schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION, id: 'c', graphId: 'g', stepIndex: 0, state: {}, activeNodes: ['ghost'], createdAt: 1 }
  await expect(g.resume(cp)).rejects.toThrow(/ghost/)
  await expect(g.resume(cp, { failFast: false })).rejects.toThrow(GraphEngineError)
})

it('engine：resume 拒绝重复 activeNodes，避免同一节点并发重复执行', async () => {
  let calls = 0
  const g = new GraphBuilder().addNode('a', async () => { calls += 1; return { v: calls } }).addEdge('a', '__end__').compile('a')
  const cp: GraphCheckpoint = { schemaVersion: GRAPH_CHECKPOINT_SCHEMA_VERSION, id: 'c', graphId: 'g', stepIndex: 0, state: {}, activeNodes: ['a', 'a'], createdAt: 1 }
  await expect(g.resume(cp)).rejects.toThrow(/重复/)
  expect(calls).toBe(0)
})

it('engine：动态条件边指向未知节点时直接拒绝，即使同时给出结束哨兵', async () => {
  const g = new GraphBuilder()
    .addNode('a', async () => ({ x: 1 }))
    .setConditionalEdge('a', () => ['ghost', '__end__'])
    .compile('a')
  await expect(g.run({})).rejects.toThrow(/ghost/)
})
