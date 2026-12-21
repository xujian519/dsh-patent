import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, {
  createUserMessage,
  LlmAdapter,
  LlmError,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'

const SCRIPT: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: 'ok' },
  { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } },
  { type: 'finish', reason: { kind: 'stop' } },
]

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield * SCRIPT
  }
}

class RetryingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  async * stream(options: GenerateOptions, admission?: () => Promise<void>): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    if (admission === undefined) throw new Error('missing physical admission callback')
    await admission()
    yield * SCRIPT
  }
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

async function setup(providers: readonly string[] = ['route']): Promise<{
  ctx: Context
  adapters: Map<string, RecordingAdapter>
}> {
  const ctx = new Context()
  await ctx.plugin(LlmRuntime)
  const adapters = new Map<string, RecordingAdapter>()
  for (const provider of providers) {
    const adapter = new RecordingAdapter()
    adapters.set(provider, adapter)
    ctx.llm.registerAdapter([provider], adapter)
  }
  return { ctx, adapters }
}

describe('LLM request admission', () => {
  it('preserves the original direct request when no admission listener is installed', async () => {
    const { ctx, adapters } = await setup()
    const request: GenerateOptions = { provider: 'route', model: 'm', messages: [] }
    const chunks = await collect(ctx.llm.stream(request))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(adapters.get('route')?.requests[0]).toBe(request)
    expect(Object.isFrozen(request)).toBe(false)
  })

  it('denies before the adapter stream receives the request', async () => {
    const { ctx, adapters } = await setup()
    let observed: GenerateOptions | undefined
    ctx.on('llm/request-admission', async (request) => {
      observed = request
      return {
        failure: { code: 'REQUEST_BLOCKED', message: 'case policy denied this request' },
      }
    })

    await expect(collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] })))
      .rejects.toMatchObject({
        code: 'REQUEST_BLOCKED',
        message: 'case policy denied this request',
      })

    expect(observed?.provider).toBe('route')
    expect(observed?.model).toBe('m')
    expect(adapters.get('route')?.requests).toHaveLength(0)
  })

  it('checks the provider route produced by an llm/stream router', async () => {
    const { ctx, adapters } = await setup(['initial', 'routed'])
    ctx.on('llm/stream', (request, next) => {
      request.provider = 'routed'
      return next()
    })
    let observedProvider: string | undefined
    ctx.on('llm/request-admission', async (request) => {
      observedProvider = request.provider
    })

    await collect(ctx.llm.stream({ provider: 'initial', model: 'm', messages: [] }))

    expect(observedProvider).toBe('routed')
    expect(adapters.get('initial')?.requests).toHaveLength(0)
    expect(adapters.get('routed')?.requests).toHaveLength(1)
  })

  it('does not invoke admission for a stream wrapper that performs no adapter dispatch', async () => {
    const { ctx, adapters } = await setup()
    let admissionCalls = 0
    ctx.on('llm/stream', () => (async function* () {
      yield { type: 'finish', reason: { kind: 'stop' } } satisfies StreamChunk
    })())
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
    })

    await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(admissionCalls).toBe(0)
    expect(adapters.get('route')?.requests).toHaveLength(0)
  })

  it('checks a dispatch through a prepared call', async () => {
    const { ctx, adapters } = await setup()
    let admissionCalls = 0
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
    })
    const prepared = await ctx.llm.prepareCall({ provider: 'route', model: 'm' })

    await collect(prepared.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(admissionCalls).toBe(1)
    expect(adapters.get('route')?.requests).toHaveLength(1)
  })

  it('lets an adapter recheck admission before an internal physical retry', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new RetryingAdapter()
    ctx.llm.registerAdapter(['route'], adapter)
    let admissionCalls = 0
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
      return admissionCalls === 2
        ? { failure: { code: 'REQUEST_BLOCKED', message: 'policy changed before internal retry' } }
        : undefined
    })

    await expect(collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] })))
      .rejects.toMatchObject({ code: 'REQUEST_BLOCKED', message: 'policy changed before internal retry' })

    expect(admissionCalls).toBe(2)
    expect(adapter.requests).toHaveLength(1)
  })

  it('fails closed as REQUEST_BLOCKED when an internal retry listener throws', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new RetryingAdapter()
    ctx.llm.registerAdapter(['route'], adapter)
    let admissionCalls = 0
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
      if (admissionCalls === 2) throw new Error('policy unavailable')
    })

    await expect(collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] })))
      .rejects.toMatchObject({ code: 'REQUEST_BLOCKED', message: 'policy unavailable' })

    expect(admissionCalls).toBe(2)
    expect(adapter.requests).toHaveLength(1)
  })

  it('allows an internal retry when the physical admission recheck returns no denial', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new RetryingAdapter()
    ctx.llm.registerAdapter(['route'], adapter)
    let admissionCalls = 0
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
    })

    const chunks = await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(admissionCalls).toBe(2)
    expect(adapter.requests).toHaveLength(1)
  })

  it('uses a stable fallback when the physical admission recheck throws a non-Error value', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const adapter = new RetryingAdapter()
    ctx.llm.registerAdapter(['route'], adapter)
    let admissionCalls = 0
    ctx.on('llm/request-admission', async () => {
      admissionCalls += 1
      if (admissionCalls === 2) throw 'policy unavailable'
    })

    await expect(collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] })))
      .rejects.toMatchObject({
        code: 'REQUEST_BLOCKED',
        message: 'request admission failed before a physical retry',
      })

    expect(admissionCalls).toBe(2)
    expect(adapter.requests).toHaveLength(1)
  })

  it('restores allow behavior when an admission listener is disposed', async () => {
    const { ctx, adapters } = await setup()
    const dispose = ctx.on('llm/request-admission', async () => ({
      failure: { code: 'REQUEST_BLOCKED', message: 'denied' },
    }))
    dispose()

    await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(adapters.get('route')?.requests).toHaveLength(1)
  })

  it('runs every allowing listener until one listener denies', async () => {
    const { ctx, adapters } = await setup()
    const calls: string[] = []
    ctx.on('llm/request-admission', async () => {
      calls.push('first')
    })
    ctx.on('llm/request-admission', async () => {
      calls.push('second')
      return { failure: { code: 'REQUEST_BLOCKED', message: 'second listener denied' } }
    })
    ctx.on('llm/request-admission', async () => {
      calls.push('third')
    })

    await expect(collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] })))
      .rejects.toMatchObject({ code: 'REQUEST_BLOCKED', message: 'second listener denied' })

    expect(calls).toEqual(['first', 'second'])
    expect(adapters.get('route')?.requests).toHaveLength(0)
  })

  it('fails closed when an admission listener throws', async () => {
    const { ctx, adapters } = await setup()
    ctx.on('llm/request-admission', () => {
      throw LlmError.fromFailure({ code: 'REQUEST_BLOCKED', message: 'admission unavailable' })
    })

    await expect(collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] })))
      .rejects.toMatchObject({ code: 'REQUEST_BLOCKED', message: 'admission unavailable' })

    expect(adapters.get('route')?.requests).toHaveLength(0)
  })

  it('does not dispatch after the request is cancelled while admission is waiting', async () => {
    const { ctx, adapters } = await setup()
    const controller = new AbortController()
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    ctx.on('llm/request-admission', async (request) => {
      expect(request.signal).toBe(controller.signal)
      entered.resolve(undefined)
      await release.promise
    })
    const chunksPromise = collect(ctx.llm.stream({
      provider: 'route',
      model: 'm',
      messages: [],
      signal: controller.signal,
    }))
    await entered.promise
    controller.abort(new DOMException('cancelled during admission', 'AbortError'))
    release.resolve(undefined)

    const chunks = await chunksPromise

    expect(chunks).toMatchObject([{
      type: 'finish',
      reason: {
        kind: 'aborted',
        failure: { message: 'cancelled during admission' },
      },
    }])
    expect(adapters.get('route')?.requests).toHaveLength(0)
  })

  it('passes an immutable detached request to direct-call admission listeners', async () => {
    const { ctx, adapters } = await setup()
    const original: GenerateOptions = {
      provider: 'route',
      model: 'm',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'original' }], source: { kind: 'user' } })],
    }
    let observed = false
    ctx.on('llm/request-admission', (request) => {
      observed = true
      expect(() => {
        (request as { provider: string }).provider = 'changed'
      }).toThrow(TypeError)
      const messages = request.messages
      expect(() => messages.push(
        createUserMessage({ content: [{ type: 'text', text: 'injected' }], source: { kind: 'user' } }),
      )).toThrow(TypeError)
    })

    await collect(ctx.llm.stream(original))

    expect(observed).toBe(true)
    expect(original.provider).toBe('route')
    expect(original.messages).toHaveLength(1)
    const dispatched = adapters.get('route')?.requests[0]
    expect(dispatched).toMatchObject({ provider: 'route', model: 'm' })
    expect(dispatched?.messages).toEqual(original.messages)
    expect(dispatched).not.toBe(original)
    expect(Object.isFrozen(dispatched)).toBe(true)
    expect(Object.isFrozen(dispatched?.messages)).toBe(true)
  })

  it('dispatches the admitted snapshot when a direct caller mutates while admission waits', async () => {
    const { ctx, adapters } = await setup()
    const original: GenerateOptions = {
      provider: 'route',
      model: 'm',
      messages: [createUserMessage({ content: [{ type: 'text', text: 'approved' }], source: { kind: 'user' } })],
    }
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    ctx.on('llm/request-admission', async (request) => {
      expect(request.messages).toHaveLength(1)
      entered.resolve(undefined)
      await release.promise
    })

    const collecting = collect(ctx.llm.stream(original))
    await entered.promise
    original.messages.push(
      createUserMessage({ content: [{ type: 'text', text: 'injected' }], source: { kind: 'user' } }),
    )
    release.resolve(undefined)
    await collecting

    const dispatched = adapters.get('route')?.requests[0]
    expect(dispatched?.messages).toHaveLength(1)
    expect(dispatched?.messages[0]?.content).toEqual(original.messages[0]?.content)
    expect(dispatched).not.toBe(original)
  })
})
