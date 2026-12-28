import { expect, it, vi } from 'vitest'
import { registerBuiltinAtoms, type GraphState } from '@deepseek-ai/dsh-patent-core'
import { type GraphNode } from '../../src/graph/types.ts'
import { runNodeWithPolicy } from '../../src/graph/node-policy.ts'

registerBuiltinAtoms()

it('runNodeWithPolicy：退避跨越总时限时在截止时以超时错误结束', async () => {
  vi.useFakeTimers()
  try {
    let calls = 0
    const fastFail = async (): Promise<GraphState> => {
      calls += 1
      throw new Error('fast')
    }
    let settled = false
    const pending = runNodeWithPolicy(fastFail, { maxRetries: 1, retryDelayMs: 100, timeoutMs: 20 }, { state: {} })
    void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(19)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const outcome = await pending
    expect(settled).toBe(true)
    expect(calls).toBe(1)
    expect(outcome.ok).toBe(false)
    expect((outcome as { error: Error }).error.message).toMatch(/超时/)
    expect(((outcome as { error: Error & { cause?: unknown } }).error.cause as Error).message).toBe('fast')
  } finally {
    vi.useRealTimers()
  }
})

it('runNodeWithPolicy：多次重试退避仍受同一总时限约束', async () => {
  vi.useFakeTimers()
  try {
    let calls = 0
    const alwaysFail = async (): Promise<GraphState> => {
      calls += 1
      throw new Error('attempt-failed')
    }
    let settled = false
    const pending = runNodeWithPolicy(alwaysFail, { maxRetries: 5, retryDelayMs: 30, timeoutMs: 100 }, { state: {} })
    void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(99)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const outcome = await pending
    expect(settled).toBe(true)
    expect(calls).toBe(3)
    expect(outcome.ok).toBe(false)
    expect((outcome as { error: Error }).error.message).toMatch(/超时/)
    expect(((outcome as { error: Error & { cause?: unknown } }).error.cause as Error).message).toBe('attempt-failed')
  } finally {
    vi.useRealTimers()
  }
})

it('runNodeWithPolicy：退避短于剩余预算时仍可重试成功，零或负延迟不挂起', async () => {
  let calls = 0
  const succeedsLater = async (): Promise<GraphState> => {
    calls += 1
    if (calls < 3) throw new Error('retry-me')
    return { ok: true }
  }
  const outcome = await runNodeWithPolicy(succeedsLater, { maxRetries: 2, retryDelayMs: 1, timeoutMs: 500 }, { state: {} })
  expect(outcome).toEqual({ ok: true, delta: { ok: true } })
  expect(calls).toBe(3)

  let rapidCalls = 0
  const alwaysFail = async (): Promise<GraphState> => {
    rapidCalls += 1
    throw new Error('rapid')
  }
  const rapid = await runNodeWithPolicy(alwaysFail, { maxRetries: 2, retryDelayMs: -10 }, { state: {} })
  expect(rapid.ok).toBe(false)
  expect(rapidCalls).toBe(3)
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
