/**
 * Bounded retry for the patent lookups' transient upstream failures: the nuo
 * engine answers timeouts and dropped connections under load, so a short
 * backoff turns them into a slower answer instead of a failed lookup.
 * @module @deepseek-ai/dsh-patent-tools/tool/internal/bounded-retry
 */

/** Settled result of one bounded retry attempt. */
export type RetryBoundedOutcome<T> =
  | { readonly ok: true; readonly result: T; readonly attempts: number }
  | { readonly ok: false; readonly error: unknown; readonly attempts: number }

/**
 * Wait for the given delay, ending early when the caller aborts.
 *
 * A plain `setTimeout` would keep the caller waiting out the whole backoff after
 * it cancelled, which contradicts the contract below.
 * @param ms - backoff duration.
 * @param signal - caller cancellation; an already-aborted signal resolves at once.
 * @returns a promise that settles at the deadline or on abort.
 */
export function waitForRetryDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve()
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Run `attempt` until its outcome is not retryable, the bounded backoff is
 * exhausted, or the caller aborts. Rejections are classified explicitly so a
 * transient thrown failure gets the same retry budget as a settled retryable
 * result while a non-retryable failure stops after its first attempt.
 * @param attempt - one attempt at the upstream call.
 * @param retryable - whether a settled result is worth another attempt.
 * @param retryDelaysMs - backoff before each repeat attempt; its length caps the retries.
 * @param signal - aborts the retry loop; omitted means the loop never aborts.
 * @param retryableError - whether a thrown rejection is worth another attempt; defaults to false.
 * @returns the last settled result or rejection, and the total attempts made.
 */
export async function retryBounded<T>(
  attempt: () => Promise<T>,
  retryable: (result: T) => boolean,
  retryDelaysMs: readonly number[],
  signal?: AbortSignal,
  retryableError: (error: unknown) => boolean = () => false,
): Promise<RetryBoundedOutcome<T>> {
  const runAttempt = async (): Promise<
    | { readonly kind: 'result'; readonly result: T }
    | { readonly kind: 'error'; readonly error: unknown }
  > => {
    attempts += 1
    try {
      return { kind: 'result', result: await attempt() }
    } catch (error) {
      return { kind: 'error', error }
    }
  }
  let attempts = 0
  let current = await runAttempt()
  for (const delayMs of retryDelaysMs) {
    const shouldRetry = current.kind === 'result'
      ? retryable(current.result)
      : retryableError(current.error)
    if (!shouldRetry || isAborted(signal)) break
    await waitForRetryDelay(delayMs, signal)
    // 退避期间被取消：不再发起这次尝试。
    if (isAborted(signal)) break
    current = await runAttempt()
  }
  return current.kind === 'result'
    ? { ok: true, result: current.result, attempts }
    : { ok: false, error: current.error, attempts }
}

/**
 * Read the abort state again after an `await`.
 *
 * A direct `signal?.aborted === true` after the first check is narrowed to
 * `false` by the type checker, which then rejects the re-read as impossible —
 * but the abort can arrive while the backoff is pending.
 * @param signal - the caller's cancellation signal.
 * @returns whether it is aborted now.
 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}
