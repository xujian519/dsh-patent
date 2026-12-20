import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, {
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
  it('preserves the direct provider path when no admission listener is installed', async () => {
    const { ctx, adapters } = await setup()
    const chunks = await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
    expect(adapters.get('route')?.requests).toHaveLength(1)
  })

  it('denies before the adapter starts provider I/O', async () => {
    const { ctx, adapters } = await setup()
    let observed: GenerateOptions | undefined
    ctx.on('llm/request-admission', async (request) => {
      observed = request
      return {
        failure: { code: 'REQUEST_BLOCKED', message: 'case policy denied this request' },
      }
    })

    const chunks = await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(observed?.provider).toBe('route')
    expect(observed?.model).toBe('m')
    expect(adapters.get('route')?.requests).toHaveLength(0)
    expect(chunks).toEqual([{
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'REQUEST_BLOCKED', message: 'case policy denied this request' },
      },
    }])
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

    await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(calls).toEqual(['first', 'second'])
    expect(adapters.get('route')?.requests).toHaveLength(0)
  })

  it('fails closed when an admission listener throws', async () => {
    const { ctx, adapters } = await setup()
    ctx.on('llm/request-admission', () => {
      throw LlmError.fromFailure({ code: 'REQUEST_BLOCKED', message: 'admission unavailable' })
    })

    const chunks = await collect(ctx.llm.stream({ provider: 'route', model: 'm', messages: [] }))

    expect(adapters.get('route')?.requests).toHaveLength(0)
    expect(chunks).toEqual([{
      type: 'finish',
      reason: {
        kind: 'error',
        failure: { code: 'REQUEST_BLOCKED', message: 'admission unavailable' },
      },
    }])
  })
})
