import { describe, expect, it, vi } from 'vitest'
import {
  NetworkFetchError,
  isRetryableNetworkCode,
  networkFetch,
  normalizeNetworkError,
  parseRetryAfterHeader,
} from '../src/network-fetch.ts'
import type { NetworkRetryOptions } from '../src/network-fetch.ts'

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}

/** fetchImpl that rejects with the abort reason when its signal fires, like real fetch. */
function abortingFetch(): typeof fetch {
  return (_input, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error)
    })
  })
}

/**
 * 在 fake timers 下执行一次「命中可重试状态码 → 第二次请求」，返回第二次请求前
 * 假时钟推进的毫秒数与调用次数。固定 Math.random 为 0，消除指数退避的抖动。
 */
async function retryTiming(
  makeFirst: () => Response,
  retry: NetworkRetryOptions,
  options: { now?: string; waitMs: number },
): Promise<{ waited: number | undefined; calls: number; ok: boolean }> {
  vi.useFakeTimers()
  try {
    vi.spyOn(Math, 'random').mockReturnValue(0)
    if (options.now !== undefined) vi.setSystemTime(new Date(options.now))
    const startedAt = Date.now()
    let calls = 0
    let secondAt: number | undefined
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      if (calls === 1) return makeFirst()
      secondAt = Date.now() - startedAt
      return jsonResponse({ ok: 1 })
    }
    const pending = networkFetch('https://retry-timing.test/a', {}, { retry, fetchImpl })
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(options.waitMs)
    if (secondAt === undefined) {
      void pending.catch(() => undefined)
      return { waited: undefined, calls, ok: false }
    }
    const res = await pending
    return { waited: secondAt, calls, ok: res.ok }
  } finally {
    vi.useRealTimers()
    vi.restoreAllMocks()
  }
}

describe('networkFetch', () => {
  it('returns the response for a plain GET without retry or timeout options', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ ok: 1 })
    const res = await networkFetch('https://plain.test/a', {}, { fetchImpl })
    expect(res.ok).toBe(true)
    expect(JSON.parse(await res.text()) as { ok: number }).toEqual({ ok: 1 })
  })

  it('uses globalThis.fetch when no fetchImpl is injected', async () => {
    const seen: Array<{ input: string | URL | Request; init: RequestInit | undefined }> = []
    const stub: typeof fetch = async (input, init) => {
      seen.push({ input, init })
      return jsonResponse({ ok: true })
    }
    vi.stubGlobal('fetch', stub)
    try {
      const res = await networkFetch('https://global-fetch.test/a', { method: 'POST', body: 'x' })
      expect(res.ok).toBe(true)
      expect(seen).toHaveLength(1)
      expect(seen[0]?.input).toBe('https://global-fetch.test/a')
      expect(seen[0]?.init?.method).toBe('POST')
      expect(seen[0]?.init?.body).toBe('x')
      expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('uses init.signal as the parent signal when options.signal is absent', async () => {
    const controller = new AbortController()
    let seenSignal: AbortSignal | null | undefined
    const fetchImpl: typeof fetch = (_input, init) => {
      seenSignal = init?.signal
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason as Error)
        })
      })
    }
    const pending = networkFetch('https://init-signal.test/a', { signal: controller.signal }, { timeoutMs: 200, fetchImpl })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'NetworkFetchError', code: 'network_abort' })
    expect(seenSignal?.aborted).toBe(true)
  })

  it('throws without retrying a POST unless retryOnPost is set', async () => {
    let postCalls = 0
    const noRetryPost: typeof fetch = async () => {
      postCalls += 1
      throw new Error('ECONNREFUSED')
    }
    await expect(networkFetch('https://post.test/a', { method: 'POST' }, {
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 10 },
      fetchImpl: noRetryPost,
    })).rejects.toMatchObject({ code: 'network_connection_refused' })
    expect(postCalls).toBe(1)

    let calls = 0
    const retryablePost: typeof fetch = async () => {
      calls += 1
      if (calls === 1) throw new Error('ECONNREFUSED')
      return jsonResponse({})
    }
    const res = await networkFetch('https://post.test/b', { method: 'POST' }, {
      retry: { retryOnPost: true, maxRetries: 1, baseDelayMs: 1, maxDelayMs: 10 },
      fetchImpl: retryablePost,
    })
    expect(res.ok).toBe(true)
    expect(calls).toBe(2)
  })

  it('times out and aborts the in-flight request', async () => {
    await expect(networkFetch('https://timeout.test/a', {}, {
      timeoutMs: 30,
      fetchImpl: abortingFetch(),
    })).rejects.toMatchObject({ name: 'NetworkFetchError', code: 'network_timeout' })
  })

  it('returns a response with no body and cleans up immediately', async () => {
    const fetchImpl: typeof fetch = async () => new Response(null, { status: 204 })
    const response = await networkFetch('https://no-body.test/a', {}, { timeoutMs: 30, fetchImpl })
    expect(response.status).toBe(204)
    expect(response.body).toBeNull()
  })

  it('ignores a source stream cancel failure while releasing the wrapper', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'))
      },
      cancel() {
        throw new Error('cancel failed')
      },
    })
    const fetchImpl: typeof fetch = async () => new Response(stream, { status: 200 })
    const response = await networkFetch('https://body-cancel-fail.test/a', {}, { timeoutMs: 1000, fetchImpl })
    await expect(response.body?.cancel()).resolves.toBeUndefined()
  })

  it('cancels the wrapped response stream and releases the request cleanup', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'))
      },
      cancel() {
        cancelled = true
      },
    })
    const fetchImpl: typeof fetch = async () => new Response(stream, { status: 200 })
    const response = await networkFetch('https://body-cancel.test/a', {}, { timeoutMs: 1000, fetchImpl })
    await response.body?.cancel()
    expect(cancelled).toBe(true)
  })

  it('keeps the timeout active while the response body is being read', async () => {
    let aborted = false
    const fetchImpl: typeof fetch = async (_input, init) => {
      const signal = init?.signal
      signal?.addEventListener('abort', () => {
        aborted = true
      }, { once: true })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('partial'))
        },
        pull(controller) {
          return new Promise<void>((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
            }, { once: true })
            void controller
          })
        },
      })
      return new Response(stream, { status: 200 })
    }
    const response = await networkFetch('https://body-timeout.test/a', {}, { timeoutMs: 30, fetchImpl })
    await expect(response.text()).rejects.toMatchObject({ name: 'NetworkFetchError', code: 'network_timeout' })
    expect(aborted).toBe(true)
  })

  it('preserves Response metadata on the wrapped body response', async () => {
    const original = new Response('ok', { status: 200 })
    Object.defineProperties(original, {
      url: { value: 'https://meta.test/final.txt', configurable: true },
      redirected: { value: true, configurable: true },
      type: { value: 'cors', configurable: true },
    })
    const fetchImpl: typeof fetch = async () => original
    const response = await networkFetch('https://meta.test/a', {}, { timeoutMs: 1000, fetchImpl })
    expect(response.url).toBe('https://meta.test/final.txt')
    expect(response.redirected).toBe(true)
    expect(response.type).toBe('cors')
    expect(await response.text()).toBe('ok')
  })

  it('retries retryable network errors with backoff then succeeds', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      if (calls <= 2) throw new Error('ECONNRESET: socket hang up')
      return jsonResponse({ ok: 1 })
    }
    const res = await networkFetch('https://retry.test/a', {}, {
      retry: { maxRetries: 2, baseDelayMs: 1, maxDelayMs: 10 },
      fetchImpl,
    })
    expect(res.ok).toBe(true)
    expect(calls).toBe(3)
  })

  it('throws immediately on non-retryable TLS errors', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('certificate verify failed')
    }
    await expect(networkFetch('https://tls.test/a', {}, {
      retry: { maxRetries: 2, baseDelayMs: 1 },
      fetchImpl,
    })).rejects.toMatchObject({ code: 'network_tls_error' })
  })

  it('throws the normalized error once retries are exhausted', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('ECONNREFUSED')
    }
    await expect(networkFetch('https://exhaust.test/a', {}, {
      retry: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 10 },
      fetchImpl,
    })).rejects.toMatchObject({ code: 'network_connection_refused' })
  })

  it('retries retryable statuses and respects the retry-after header', async () => {
    // The first response body's cancel() rejects; the retry path must swallow that failure.
    const stream = new ReadableStream({
      pull(controller) { controller.enqueue(new TextEncoder().encode('x')) },
      cancel() { throw new Error('cancel failed') },
    })
    const timing = await retryTiming(
      () => new Response(stream, { status: 418, headers: { 'retry-after': '30' } }),
      { maxRetries: 1, maxDelayMs: 10, retryStatuses: [418] },
      { waitMs: 10 },
    )
    expect(timing).toEqual({ waited: 10, calls: 2, ok: true })
  })

  it('retries default retryable statuses without a retry-after header', async () => {
    const timing = await retryTiming(
      () => new Response('', { status: 429 }),
      { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 1000 },
      { waitMs: 100 },
    )
    expect(timing).toEqual({ waited: 100, calls: 2, ok: true })
  })

  it('retries immediately when retry-after is zero', async () => {
    const timing = await retryTiming(
      () => new Response('', { status: 503, headers: { 'retry-after': '0' } }),
      { maxRetries: 1 },
      { waitMs: 0 },
    )
    expect(timing).toEqual({ waited: 0, calls: 2, ok: true })
  })

  it('falls back to exponential backoff for unparseable retry-after values', async () => {
    const timing = await retryTiming(
      () => new Response('', { status: 429, headers: { 'retry-after': 'later' } }),
      { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 1000 },
      { waitMs: 100 },
    )
    expect(timing).toEqual({ waited: 100, calls: 2, ok: true })
  })

  it('parses a future HTTP-date retry-after into a bounded delay', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    const future = new Date(Date.parse(now) + 5000).toUTCString()
    const timing = await retryTiming(
      () => new Response('', { status: 429, headers: { 'retry-after': future } }),
      { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 8000 },
      { now, waitMs: 5000 },
    )
    expect(timing).toEqual({ waited: 5000, calls: 2, ok: true })
  })

  it('ignores a past HTTP-date retry-after', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    const past = new Date(Date.parse(now) - 5000).toUTCString()
    const timing = await retryTiming(
      () => new Response('', { status: 429, headers: { 'retry-after': past } }),
      { maxRetries: 1, baseDelayMs: 100, maxDelayMs: 1000 },
      { now, waitMs: 100 },
    )
    expect(timing).toEqual({ waited: 100, calls: 2, ok: true })
  })

  it('aborts a pending retry delay when the parent signal fires', async () => {
    const controller = new AbortController()
    const fetchImpl: typeof fetch = async () => {
      setTimeout(() => { controller.abort() }, 15)
      throw new Error('ECONNREFUSED')
    }
    await expect(networkFetch('https://retry-abort.test/a', {}, {
      retry: { maxRetries: 1, baseDelayMs: 1000, maxDelayMs: 1000 },
      fetchImpl,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'NetworkFetchError', code: 'network_abort' })
  })

  it('rejects immediately when the parent signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl: typeof fetch = async () => {
      throw new NetworkFetchError('network_timeout', 'timed out')
    }
    await expect(networkFetch('https://retry-preabort.test/a', {}, {
      retry: { maxRetries: 1 },
      fetchImpl,
      signal: controller.signal,
    })).rejects.toMatchObject({ code: 'network_abort' })
  })

  it('throws network_fetch_failed without fetching when maxRetries is NaN', async () => {
    let called = false
    const fetchImpl: typeof fetch = async () => {
      called = true
      return jsonResponse({})
    }
    await expect(networkFetch('https://nan.test/a', {}, {
      retry: { maxRetries: Number.NaN },
      fetchImpl,
    })).rejects.toMatchObject({ name: 'NetworkFetchError', code: 'network_fetch_failed' })
    expect(called).toBe(false)
  })
})

describe('parseRetryAfterHeader', () => {
  it('parses delta-seconds, zero and blank padding', () => {
    expect(parseRetryAfterHeader('30')).toBe(30_000)
    expect(parseRetryAfterHeader('0')).toBe(0)
    expect(parseRetryAfterHeader(' 12 ')).toBe(12_000)
    expect(parseRetryAfterHeader('1.5')).toBe(1_500)
    expect(parseRetryAfterHeader('later')).toBeUndefined()
    expect(parseRetryAfterHeader('')).toBeUndefined()
    expect(parseRetryAfterHeader(null)).toBeUndefined()
    expect(parseRetryAfterHeader(undefined)).toBeUndefined()
  })

  it('parses future HTTP-dates against the current clock and ignores past dates', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
      const base = Date.parse('2026-01-01T00:00:00.000Z')
      expect(parseRetryAfterHeader(new Date(base + 5000).toUTCString())).toBe(5000)
      expect(parseRetryAfterHeader(new Date(base - 5000).toUTCString())).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('normalizeNetworkError', () => {
  it('passes through an existing NetworkFetchError', () => {
    const original = new NetworkFetchError('network_timeout', 'timed out')
    expect(normalizeNetworkError(original)).toBe(original)
  })

  it('classifies aborted parent signals before any system error codes', () => {
    const parent = new AbortController()
    parent.abort(new NetworkFetchError('network_abort', 'caller cancelled'))
    expect(normalizeNetworkError(new Error('ENOTFOUND'), undefined, parent.signal)).toBe(parent.signal.reason)

    const plain = new AbortController()
    plain.abort('caller stopped')
    const err = normalizeNetworkError(new Error('anything'), undefined, plain.signal)
    expect(err.code).toBe('network_abort')
    expect(err.cause).toBe('caller stopped')
  })

  it('classifies aborted local signals as timeouts', () => {
    const local = new AbortController()
    local.abort(new NetworkFetchError('network_timeout', 'timed out'))
    expect(normalizeNetworkError(new Error('x'), local.signal)).toBe(local.signal.reason)

    const plain = new AbortController()
    plain.abort('server stalled')
    const err = normalizeNetworkError(new Error('x'), plain.signal)
    expect(err.code).toBe('network_timeout')
    expect(err.cause).toBe('server stalled')
  })

  it('maps Node system error codes from error.code', () => {
    const enotfound = Object.assign(new Error('lookup'), { code: 'ENOTFOUND' })
    expect(normalizeNetworkError(enotfound).code).toBe('network_dns_error')
    const econnrefused = Object.assign(new Error('connect'), { code: 'ECONNREFUSED' })
    expect(normalizeNetworkError(econnrefused).code).toBe('network_connection_refused')
    const etimedout = Object.assign(new Error('deadline'), { code: 'ETIMEDOUT' })
    expect(normalizeNetworkError(etimedout).code).toBe('network_timeout')
  })

  it('maps error messages to network error codes', () => {
    expect(normalizeNetworkError(new Error('getaddrinfo EAI_AGAIN host')).code).toBe('network_dns_error')
    expect(normalizeNetworkError(new Error('DNS lookup failed')).code).toBe('network_dns_error')
    expect(normalizeNetworkError(new Error('socket hang up')).code).toBe('network_connection_reset')
    expect(normalizeNetworkError(new Error('connection terminated')).code).toBe('network_connection_reset')
    expect(normalizeNetworkError(new Error('request timeout exceeded')).code).toBe('network_timeout')
    expect(normalizeNetworkError(new Error('certificate has expired')).code).toBe('network_tls_error')
    expect(normalizeNetworkError(new Error('SSL handshake failed')).code).toBe('network_tls_error')
    expect(normalizeNetworkError(new Error('proxy auth required')).code).toBe('network_proxy_error')
    expect(normalizeNetworkError(new Error('fetch aborted')).code).toBe('network_abort')
    expect(normalizeNetworkError(new Error('generic failure')).code).toBe('network_fetch_failed')
  })

  it('normalizes non-Error throws into fetch_failed errors', () => {
    expect(normalizeNetworkError('boom').code).toBe('network_fetch_failed')
    expect(normalizeNetworkError('boom')?.message).toBe('boom')
    expect(normalizeNetworkError(42).code).toBe('network_fetch_failed')
    expect(normalizeNetworkError('ENOTFOUND').code).toBe('network_dns_error')
    expect(normalizeNetworkError(null)?.message).toBe('Network request failed.')
    expect(normalizeNetworkError(undefined)?.code).toBe('network_fetch_failed')
  })

  it('reads error codes from the cause chain', () => {
    const fromCause = new Error('underlying', { cause: { code: 'ECONNRESET' } })
    expect(normalizeNetworkError(fromCause).code).toBe('network_connection_reset')

    const badCause = new Error('underlying', { cause: { code: 123 } })
    expect(normalizeNetworkError(badCause).code).toBe('network_fetch_failed')

    const bare = new Error('plain')
    expect(normalizeNetworkError(bare).code).toBe('network_fetch_failed')
  })

  it('reads codes from plain object errors and tolerates non-string codes', () => {
    expect(normalizeNetworkError({ code: 'ECONNREFUSED' }).code).toBe('network_connection_refused')
    expect(normalizeNetworkError({ code: 123 }).code).toBe('network_fetch_failed')
  })
})

describe('isRetryableNetworkCode', () => {
  it('marks only abort and TLS errors as non-retryable', () => {
    expect(isRetryableNetworkCode('network_abort')).toBe(false)
    expect(isRetryableNetworkCode('network_tls_error')).toBe(false)
    expect(isRetryableNetworkCode('network_timeout')).toBe(true)
    expect(isRetryableNetworkCode('network_connection_reset')).toBe(true)
  })
})
