import { afterEach, describe, expect, it, vi } from 'vitest'
import { retryBounded, waitForRetryDelay } from '../src/tool/internal/bounded-retry.ts'

afterEach(() => {
  vi.useRealTimers()
})

describe('retryBounded', () => {
  it('repeats a retryable result once per backoff entry', async () => {
    vi.useFakeTimers()
    let calls = 0
    const run = retryBounded(
      async () => {
        calls += 1
        return calls >= 3
      },
      settled => !settled,
      [10, 20],
    )
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(20)
    const outcome = await run
    expect(outcome).toMatchObject({ ok: true, result: true, attempts: 3 })
  })

  it('stops as soon as the result is no longer retryable', async () => {
    let calls = 0
    const outcome = await retryBounded(
      async () => {
        calls += 1
        return true
      },
      () => false,
      [10, 20],
    )
    expect(outcome).toMatchObject({ ok: true, result: true, attempts: 1 })
    expect(calls).toBe(1)
  })

  it('ends the backoff early when the caller aborts', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    let calls = 0
    const run = retryBounded(
      async () => {
        calls += 1
        return false
      },
      () => true,
      [1_000],
      controller.signal,
    )
    // Abort while the 1s backoff is pending: the wait must end at once and the
    // repeat attempt must never start.
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    const outcome = await run
    expect(calls).toBe(1)
    expect(outcome).toMatchObject({ ok: true, attempts: 1 })
  })
})

describe('retryBounded rejected attempts', () => {
  it('retries transient rejections and stops after a non-retryable rejection', async () => {
    let transientCalls = 0
    const recovered = await retryBounded(
      async () => {
        transientCalls += 1
        if (transientCalls < 3) throw new Error('fetch failed')
        return 'ok'
      },
      () => false,
      [0, 0],
      undefined,
      (error: unknown) => error instanceof Error && /fetch failed/.test(error.message),
    )
    expect(recovered).toMatchObject({ ok: true, result: 'ok', attempts: 3 })
    expect(transientCalls).toBe(3)

    let fatalCalls = 0
    const fatal = await retryBounded(
      async () => {
        fatalCalls += 1
        throw new Error('bad request')
      },
      () => true,
      [0, 0],
      undefined,
      () => false,
    )
    expect(fatal.ok).toBe(false)
    expect(fatalCalls).toBe(1)
    expect(fatal.attempts).toBe(1)
    if (!fatal.ok) expect((fatal.error as Error).message).toBe('bad request')
  })

  it('does not retry rejections when no error classifier is provided', async () => {
    let calls = 0
    const outcome = await retryBounded(
      async () => {
        calls += 1
        throw new Error('fatal')
      },
      () => true,
      [0, 0],
    )
    expect(calls).toBe(1)
    expect(outcome).toMatchObject({ ok: false, attempts: 1 })
    if (!outcome.ok) expect((outcome.error as Error).message).toBe('fatal')
  })

  it('returns the last rejection after retries are exhausted', async () => {
    let calls = 0
    const outcome = await retryBounded(
      async () => {
        calls += 1
        throw new Error(`attempt-${String(calls)}`)
      },
      () => true,
      [0, 0],
      undefined,
      () => true,
    )
    expect(outcome.ok).toBe(false)
    expect(outcome.attempts).toBe(3)
    if (!outcome.ok) expect((outcome.error as Error).message).toBe('attempt-3')
  })
})

describe('waitForRetryDelay', () => {
  it('resolves immediately when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(waitForRetryDelay(10_000, controller.signal)).resolves.toBeUndefined()
  })
})
