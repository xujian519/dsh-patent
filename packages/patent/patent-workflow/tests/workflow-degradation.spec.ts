import { describe, expect, it } from 'vitest'
import {
  DEGRADED_ERROR_KEY,
  DEGRADED_RETRYABLE_KEY,
  AtomRegistry,
  StageCancelledError,
  StageHandlerRegistry,
  type StageHandler,
  type WorkflowStage,
} from '@deepseek-ai/dsh-patent-core'
import { runStageOnce, runWorkflow } from '@deepseek-ai/dsh-patent-workflow'

/** 注册一个只输出 `result` 的 Atom + Handler。 */
function makeRegistry(handler: StageHandler): { handlers: StageHandlerRegistry; atoms: AtomRegistry } {
  const handlers = new StageHandlerRegistry()
  const atoms = new AtomRegistry()
  handlers.register(handler)
  atoms.register({
    name: handler.name,
    description: '降级语义测试',
    category: handler.category,
    inputSchema: [],
    outputSchema: ['result'],
  })
  return { handlers, atoms }
}

function stage(): WorkflowStage {
  return { id: 's1', strategy: 'chain', description: '降级测试', atom: 'test-atom' }
}

describe('runStageOnce 降级语义', () => {
  it('终态 _error：只调用一次，输出原因，不写入共享 state', async () => {
    let calls = 0
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => {
        calls += 1
        return { [DEGRADED_ERROR_KEY]: '[test-atom] 缺少输入' }
      },
    })
    const state: Record<string, unknown> = {}
    const outcome = await runStageOnce(stage(), state, {
      handlers,
      atoms,
      maxRetries: 2,
      ctx: {},
    })

    expect(calls).toBe(1)
    expect(outcome.output).toBe('[WORKFLOW_DEGRADED] [test-atom] 缺少输入')
    expect(outcome.retries).toBe(0)
    expect(state[DEGRADED_ERROR_KEY]).toBeUndefined()
    expect(state[DEGRADED_RETRYABLE_KEY]).toBeUndefined()
    expect(state.s1).toBe('[WORKFLOW_DEGRADED] [test-atom] 缺少输入')
  })

  it('可重试 _error 后成功：按失败次数重试，成功后不残留诊断', async () => {
    let calls = 0
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => {
        calls += 1
        if (calls === 1) {
          return {
            [DEGRADED_ERROR_KEY]: '[test-atom] 临时失败',
            [DEGRADED_RETRYABLE_KEY]: true,
          }
        }
        return { result: '第二次成功' }
      },
    })
    const state: Record<string, unknown> = {}
    const outcome = await runStageOnce(stage(), state, {
      handlers,
      atoms,
      maxRetries: 2,
      ctx: {},
    })

    expect(calls).toBe(2)
    expect(outcome.output).toBe('第二次成功')
    expect(outcome.retries).toBe(1)
    expect(state[DEGRADED_ERROR_KEY]).toBeUndefined()
    expect(state[DEGRADED_RETRYABLE_KEY]).toBeUndefined()
  })

  it('可重试 _error 耗尽：输出最后原因，不写入共享 state', async () => {
    let calls = 0
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => {
        calls += 1
        return {
          [DEGRADED_ERROR_KEY]: '[test-atom] 始终临时失败',
          [DEGRADED_RETRYABLE_KEY]: true,
        }
      },
    })
    const state: Record<string, unknown> = {}
    const outcome = await runStageOnce(stage(), state, {
      handlers,
      atoms,
      maxRetries: 1,
      ctx: {},
    })

    expect(calls).toBe(2)
    expect(outcome.output).toBe('[WORKFLOW_DEGRADED] [test-atom] 始终临时失败')
    expect(outcome.retries).toBe(1)
    expect(state[DEGRADED_ERROR_KEY]).toBeUndefined()
    expect(state[DEGRADED_RETRYABLE_KEY]).toBeUndefined()
  })

  it('可重试失败后空输出：保留上一轮真实原因，不被空输出覆盖', async () => {
    let calls = 0
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => {
        calls += 1
        if (calls === 1) {
          return {
            [DEGRADED_ERROR_KEY]: '[test-atom] 临时失败',
            [DEGRADED_RETRYABLE_KEY]: true,
          }
        }
        return {}
      },
    })
    const outcome = await runStageOnce(stage(), {}, {
      handlers,
      atoms,
      maxRetries: 1,
      ctx: {},
    })

    expect(calls).toBe(2)
    expect(outcome.output).toContain('[test-atom] 临时失败')
  })

  it('终态 _error 与部分结果并存：保留部分结果，诊断作为主输出', async () => {
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => ({
        result: '部分结果',
        [DEGRADED_ERROR_KEY]: '[test-atom] 终态失败',
      }),
    })
    const state: Record<string, unknown> = {}
    const outcome = await runStageOnce(stage(), state, {
      handlers,
      atoms,
      maxRetries: 2,
      ctx: {},
    })

    expect(outcome.output).toBe('[WORKFLOW_DEGRADED] [test-atom] 终态失败')
    expect(outcome.retries).toBe(0)
    expect(state.result).toBe('部分结果')
    expect(state[DEGRADED_ERROR_KEY]).toBeUndefined()
  })
})

describe('调用方取消', () => {
  it('runStageOnce：类型化取消立即抛出，不重试也不降级', async () => {
    let calls = 0
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => {
        calls += 1
        throw new StageCancelledError('test-atom')
      },
    })
    const state: Record<string, unknown> = {}
    await expect(runStageOnce(stage(), state, {
      handlers,
      atoms,
      maxRetries: 2,
      ctx: {},
    })).rejects.toMatchObject({ name: 'StageCancelledError', stageId: 'test-atom' })

    expect(calls).toBe(1)
    expect(state.s1).toBeUndefined()
  })

  it('runWorkflow：阶段内取消拒绝整次运行', async () => {
    const controller = new AbortController()
    let calls = 0
    const { handlers, atoms } = makeRegistry({
      name: 'test-atom',
      category: 'extract',
      execute: async () => {
        calls += 1
        controller.abort()
        throw new StageCancelledError('test-atom')
      },
    })
    const manifest = {
      id: 'cancel',
      name: '取消测试',
      caseType: 'test',
      stages: [stage()],
    }
    await expect(runWorkflow(manifest, {}, undefined, {
      handlers,
      atoms,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'StageCancelledError' })

    expect(calls).toBe(1)
  })

  it('runStageOnce：进入阶段前信号已中止，直接取消且不调用 executor', async () => {
    const controller = new AbortController()
    controller.abort()
    let calls = 0
    const state: Record<string, unknown> = {}
    await expect(runStageOnce(
      { id: 's1', strategy: 'chain', description: '取消测试' },
      state,
      {
        handlers: new StageHandlerRegistry(),
        atoms: new AtomRegistry(),
        maxRetries: 2,
        ctx: {},
        signal: controller.signal,
        executor: async () => {
          calls += 1
          return '不应执行'
        },
      },
    )).rejects.toMatchObject({ name: 'StageCancelledError', stageId: 's1' })

    expect(calls).toBe(0)
  })

  it('runWorkflow：executor 收到信号，阶段内取消不重试也不执行后续阶段', async () => {
    const controller = new AbortController()
    const called: string[] = []
    const received: (AbortSignal | undefined)[] = []
    const manifest = {
      id: 'cancel-executor',
      name: '取消测试',
      caseType: 'test',
      stages: [
        { id: 'first', strategy: 'chain' as const, description: 'first' },
        { id: 'second', strategy: 'chain' as const, description: 'second' },
      ],
    }
    await expect(runWorkflow(manifest, { input: 'x' }, async (s, _ctx, _state, signal) => {
      called.push(s.id)
      received.push(signal)
      controller.abort()
      // 模型层以 AbortError 结束：执行器必须把它识别为取消，而不是可重试失败。
      throw new DOMException('aborted', 'AbortError')
    }, {
      atoms: new AtomRegistry(),
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'StageCancelledError' })

    expect(called).toEqual(['first'])
    expect(received).toHaveLength(1)
    expect(received[0]).toBe(controller.signal)
  })

  it('runWorkflow：并行组内取消中止整次运行且不进入后续阶段', async () => {
    const controller = new AbortController()
    const started: string[] = []
    let markBStarted: (() => void) | undefined
    const bStarted = new Promise<void>((resolve) => {
      markBStarted = resolve
    })
    const handlers = new StageHandlerRegistry()
    handlers.register({
      name: 'extract',
      category: 'extract',
      execute: async ({ state }) => {
        const tag = String(state['tag'])
        started.push(tag)
        if (tag === 'a') {
          // 等 b 进入 handler 再取消：窗口若退化为串行，a 抛错后 b 不会启动。
          let guard: ReturnType<typeof setTimeout> | undefined
          try {
            await Promise.race([
              bStarted,
              new Promise<never>((_, reject) => {
                guard = setTimeout(() => {
                  reject(new Error('阶段 b 未与 a 并行启动'))
                }, 1_000)
              }),
            ])
          } finally {
            clearTimeout(guard)
          }
          controller.abort()
          throw new StageCancelledError('extract')
        }
        markBStarted?.()
        return { out: `ok-${tag}` }
      },
    })
    const atoms = new AtomRegistry()
    atoms.register({ name: 'extract', description: 'extract', category: 'extract', inputSchema: [], outputSchema: ['out'] })
    atoms.register({ name: 'merge', description: 'merge', category: 'extract', inputSchema: [], outputSchema: ['out'] })
    const manifest = {
      id: 'cancel-parallel',
      name: '取消测试',
      caseType: 'test',
      stages: [
        { id: 'a', strategy: 'chain' as const, description: 'a', atom: 'extract', params: { tag: 'a' } },
        { id: 'b', strategy: 'chain' as const, description: 'b', atom: 'extract', params: { tag: 'b' } },
        { id: 'c', strategy: 'chain' as const, description: 'c', atom: 'merge' },
      ],
    }
    await expect(runWorkflow(manifest, {}, undefined, {
      handlers,
      atoms,
      signal: controller.signal,
      maxParallelStages: 2,
    })).rejects.toMatchObject({ name: 'StageCancelledError' })

    expect([...started].sort()).toEqual(['a', 'b'])
  })
})
