import { expect, it } from 'vitest'
import { registerBuiltinAtoms, type GraphState } from '@deepseek-ai/dsh-patent-core'
import { type GraphNode } from '../../src/graph/types.ts'
import { runNodeWithPolicy } from '../../src/graph/node-policy.ts'

registerBuiltinAtoms()

it('runNodeWithPolicy：重试间隔越过总时长时第二轮回合即超时', async () => {
  let calls = 0
  const fastFail = async (): Promise<GraphState> => {
    calls += 1
    throw new Error('fast')
  }
  const outcome = await runNodeWithPolicy(fastFail, { maxRetries: 1, retryDelayMs: 100, timeoutMs: 20 }, { state: {} })
  expect(outcome.ok).toBe(false)
  expect(calls).toBe(1)
  expect((outcome as { error: Error }).error.message).toMatch(/fast/)
})

it('runNodeWithPolicy：已中止的调用方 signal 联动取消', async () => {
  const controller = new AbortController()
  controller.abort()
  const outcome = await runNodeWithPolicy(async () => ({ done: true }), undefined, {
    state: {},
    signal: controller.signal,
  })
  expect(outcome.ok).toBe(false)
  expect((outcome as { error: Error }).error.message).toMatch(/取消/)
})

it('runNodeWithPolicy：退避等待期间调用方取消 → 立即取消，不等满退避', async () => {
  // 退避 1s：修复前要等满 1s 才会在下一轮发现取消；修复后取消即刻生效。
  const controller = new AbortController()
  const fastFail = async (): Promise<GraphState> => { throw new Error('fast') }
  const startedAt = Date.now()
  const pending = runNodeWithPolicy(fastFail, { maxRetries: 3, retryDelayMs: 1000 }, {
    state: {},
    signal: controller.signal,
  })
  setTimeout(() => { controller.abort() }, 10)
  const outcome = await pending
  expect(outcome.ok).toBe(false)
  expect((outcome as { error: Error }).error.message).toMatch(/取消/)
  expect(Date.now() - startedAt).toBeLessThan(500)
})

it('runNodeWithPolicy：maxRetries 负数时循环不执行 → 兜底错误', async () => {
  const outcome = await runNodeWithPolicy(async () => ({ x: 1 }), { maxRetries: -1 }, { state: {} })
  expect(outcome.ok).toBe(false)
  expect((outcome as { error: Error }).error.message).toBe('节点执行失败')
})

it('runNodeWithPolicy：节点在超时后返回结果 → 判为超时而非采信', async () => {
  // 结算由超时注入的中止触发：它在 deadline 之后、硬上界拒绝之前同步完成，
  // 不依赖两个 20ms 定时器的先后顺序。
  const late: GraphNode = ({ signal }) => new Promise((resolve) => {
    signal?.addEventListener('abort', () => { resolve({ late: true }) })
  })
  const outcome = await runNodeWithPolicy(late, { timeoutMs: 20 }, { state: {} })
  expect(outcome.ok).toBe(false)
  expect((outcome as { error: Error }).error.message).toContain('结果在超时后返回')
})
