/**
 * Patent search/scrape result cache: LRU + TTL + in-flight merge. Only
 * cacheable (successful) results are stored; failures, timeouts, and empty
 * results pass through without poisoning the cache.
 * @module @deepseek-ai/dsh-patent-data/patent-cache
 */

import type { PatentSearchResult, ScrapeResult } from '@deepseek-ai/nuo-patent'
import type { CachedLookup, PatentCacheOptions } from './types.ts'

/** Default search/scrape cache TTL in milliseconds (10 minutes). */
const DEFAULT_CACHE_TTL_MS = 10 * 60 * 1000

/** Default search/scrape cache capacity in entries. */
const DEFAULT_CACHE_MAX_ENTRIES = 100

type CacheNode<T> = { value: T; expiresAt: number; retrievedAt: number }

/** One shared load; every waiter shares its lifecycle controller. */
type InflightEntry<T> = {
  readonly promise: Promise<CachedLookup<T>>
  readonly controller: AbortController
  waiters: number
}

/**
 * Per-call control. Cancellation ends only this caller's wait; `flightKey`
 * keeps loads with different request parameters from merging.
 */
type CacheControl = {
  /** This caller's cancellation; the shared load aborts only when every waiter has left. */
  readonly signal?: AbortSignal
  /** Merge key for the shared load; omitted means the cache key. */
  readonly flightKey?: string
}

/**
 * Generic async-result cache: LRU eviction, per-entry TTL, and in-flight merge.
 * Only a loader's resolved value is cached; rejections never are. Every lookup
 * reports whether the value came from a live entry and when the value was
 * originally fetched, so consumers can state retrieval time instead of call time.
 *
 * The merge is not owned by any one caller: the shared load runs under this
 * cache's own controller, each caller's cancellation ends only that caller's
 * wait, and the underlying request aborts when the last waiter leaves. Merged
 * callers must agree on the request parameters that change it; a different
 * timeout is a different in-flight request.
 */
export class AsyncResultCache<T> {
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly map = new Map<string, CacheNode<T>>()
  private readonly inflight = new Map<string, InflightEntry<T>>()

  constructor(options: PatentCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS
    const maxEntries = options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw /* plain-error: 非法容量是调用方配置错误，构造时即报 RangeError。 */ new RangeError(
        `AsyncResultCache maxEntries must be a positive safe integer, got ${String(maxEntries)}`,
      )
    }
    this.maxEntries = maxEntries
  }

  /**
   * Return the cached value, or load (deduplicating concurrent callers) and cache it.
   * @param key - cache key.
   * @param loader - the underlying load to run on a miss; it receives the shared
   *   load's abort signal, never any one caller's.
   * @param shouldCache - optional predicate; false passes the value through without caching.
   * @param control - optional per-call cancellation and merge key.
   * @returns the value with its cache-hit flag and original fetch time.
   */
  async getOrLoad(
    key: string,
    loader: (signal: AbortSignal) => Promise<T>,
    shouldCache?: (value: T) => boolean,
    control: CacheControl = {},
  ): Promise<CachedLookup<T>> {
    control.signal?.throwIfAborted()
    const flightKey = control.flightKey ?? key
    const pending = this.inflight.get(flightKey)
    if (pending !== undefined) return this.waitOn(pending, control.signal)

    const node = this.map.get(key)
    if (node) {
      if (Date.now() < node.expiresAt) {
        this.map.delete(key)
        this.map.set(key, node)
        return { value: node.value, cached: true, retrievedAt: new Date(node.retrievedAt).toISOString() }
      }
      this.map.delete(key)
    }

    const controller = new AbortController()
    const promise = loader(controller.signal).then((value) => {
      const retrievedAt = Date.now()
      if (shouldCache === undefined || shouldCache(value)) {
        this.set(key, value, retrievedAt)
      }
      return { value, cached: false, retrievedAt: new Date(retrievedAt).toISOString() }
    })
    const entry: InflightEntry<T> = { promise, controller, waiters: 0 }
    this.inflight.set(flightKey, entry)
    // 失败也要清掉登记项；成功与失败共用一条结算路径。
    void promise.then(
      () => { this.forgetFlight(flightKey, entry) },
      () => { this.forgetFlight(flightKey, entry) },
    )
    return this.waitOn(entry, control.signal)
  }

  /** Remove a settled shared load unless a newer load already took its place. */
  private forgetFlight(flightKey: string, entry: InflightEntry<T>): void {
    if (this.inflight.get(flightKey) === entry) this.inflight.delete(flightKey)
  }

  /**
   * Wait for a shared load on behalf of one caller.
   *
   * The caller's cancellation rejects its own wait without touching the shared
   * load; the shared load aborts once its last waiter has left.
   */
  private waitOn(entry: InflightEntry<T>, signal: AbortSignal | undefined): Promise<CachedLookup<T>> {
    entry.waiters += 1
    let released = false
    const release = (aborted: boolean): void => {
      if (released) return
      released = true
      entry.waiters -= 1
      // 只有因取消离场才中止底层请求；正常取到结果是加载自身的结束。
      if (aborted && entry.waiters === 0) entry.controller.abort()
    }
    if (signal === undefined) return entry.promise.finally(() => { release(false) })
    return new Promise<CachedLookup<T>>((resolve, reject) => {
      const onAbort = (): void => {
        release(true)
        const reason: unknown = signal.reason
        reject(reason instanceof Error ? reason : new DOMException('Aborted', 'AbortError'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      entry.promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          release(false)
          resolve(value)
        },
        (error: unknown) => {
          signal.removeEventListener('abort', onAbort)
          release(false)
          reject(error instanceof Error ? error : new Error(String(error)))
        },
      )
    })
  }

  private set(key: string, value: T, retrievedAt: number): void {
    const existing = this.map.get(key)
    if (existing) {
      this.map.delete(key)
    }
    while (this.map.size >= this.maxEntries) {
      // 构造器保证 maxEntries ≥ 1，size ≥ maxEntries 时 map 非空，首键必然存在。
      this.map.delete(this.map.keys().next().value as string)
    }
    this.map.set(key, { value, expiresAt: Date.now() + this.ttlMs, retrievedAt })
  }

  /** Clear the cache and the in-flight merge table (tests / explicit invalidation). */
  clear(): void {
    this.map.clear()
    this.inflight.clear()
  }

  /** Number of live entries in the cache. */
  get size(): number {
    return this.map.size
  }
}

/**
 * A search result is cacheable when it carries hits and no failure-class warning.
 * Empty results pass through uncached: the engine also reports parse degradation
 * as a non-fatal warning, and caching that zero-hit answer would keep the failure
 * visible for the whole TTL after the next query could have succeeded.
 * @param result - the search result to check.
 * @returns true when the result carries hits and no failure-class warning.
 */
export function isSearchResultCacheable(result: PatentSearchResult): boolean {
  return result.hits.length > 0
    && !result.warnings.some(w => /^(查询条件为空|检索超时|检索失败)/.test(w))
}

/**
 * A scrape result is cacheable only on success.
 * @param result - the scrape result to check.
 * @returns true when the scrape succeeded.
 */
export function isScrapeResultCacheable(result: ScrapeResult): boolean {
  return result.success
}

/**
 * Build the search cache key (query + limit).
 * @param query - the search query.
 * @param limit - the max-hits limit.
 * @returns the cache key.
 */
export function searchCacheKey(query: string, limit: number): string {
  return `search\u0000${query}\u0000${limit}`
}

/**
 * Build the scrape cache key (patent + content toggles).
 * @param patent - the patent number.
 * @param opts - the content toggles (abstract and legal status).
 * @returns the cache key.
 */
export function scrapeCacheKey(patent: string, opts: { returnAbstract: boolean; returnLegal: boolean }): string {
  return `scrape\u0000${patent}\u0000${opts.returnAbstract ? 1 : 0}${opts.returnLegal ? 1 : 0}`
}

/** The per-call controls every cached engine call accepts. */
interface CallControls {
  readonly timeout?: number
  readonly signal?: AbortSignal
}

/** Engine options for one cached search: the hit limit plus the caller's controls. */
interface SearchCallOptions extends CallControls {
  readonly limit?: number
}

/** Engine options for one cached scrape: the content toggles plus the caller's controls. */
interface ScrapeCallOptions extends CallControls {
  readonly returnAbstract?: boolean
  readonly returnLegal?: boolean
}

/**
 * Copy the request-level timeout and the shared load's signal onto an engine
 * options object. Neither belongs in a cache key — the same input yields the
 * same content — but both must reach the engine, or the deadline and the
 * merge-wide cancellation die on the cache leg.
 * @param base - the content-shaping options for this call.
 * @param timeout - the caller's request timeout, when any.
 * @param signal - the shared load's abort signal.
 * @returns the merged options.
 */
function withRequestControls<T extends object>(
  base: T,
  timeout: number | undefined,
  signal: AbortSignal,
): T & CallControls {
  return {
    ...base,
    ...(timeout === undefined ? {} : { timeout }),
    signal,
  }
}

/**
 * Wrap a search implementation with LRU cache + in-flight merge.
 * @param impl - the underlying search function.
 * @param options - optional cache tuning.
 * @returns the cached search function, whose lookups carry cache-hit and fetch-time facts.
 */
export function cachedSearchPatents(
  impl: (query: string, options?: SearchCallOptions) => Promise<PatentSearchResult>,
  options: PatentCacheOptions = {},
): (query: string, options?: SearchCallOptions) => Promise<CachedLookup<PatentSearchResult>> {
  const cache = new AsyncResultCache<PatentSearchResult>(options)
  return async (query, opts) => {
    const limit = opts?.limit ?? 10
    const key = searchCacheKey(query, limit)
    return cache.getOrLoad(
      key,
      signal => impl(query, withRequestControls({ limit }, opts?.timeout, signal)),
      isSearchResultCacheable,
      requestControls(key, opts),
    )
  }
}

/**
 * Wrap a scrape implementation with LRU cache + in-flight merge (success only).
 * @param impl - the underlying scrape function.
 * @param options - optional cache tuning.
 * @returns the cached scrape function, whose lookups carry cache-hit and fetch-time facts.
 */
export function cachedScrapePatent(
  impl: (patent: string, options?: ScrapeCallOptions) => Promise<ScrapeResult>,
  options: PatentCacheOptions = {},
): (patent: string, options?: ScrapeCallOptions) => Promise<CachedLookup<ScrapeResult>> {
  const cache = new AsyncResultCache<ScrapeResult>(options)
  return async (patent, opts) => {
    const returnAbstract = opts?.returnAbstract ?? true
    const returnLegal = opts?.returnLegal ?? true
    const key = scrapeCacheKey(patent, { returnAbstract, returnLegal })
    return cache.getOrLoad(
      key,
      signal => impl(patent, withRequestControls({ returnAbstract, returnLegal }, opts?.timeout, signal)),
      isScrapeResultCacheable,
      requestControls(key, opts),
    )
  }
}

/** The in-flight merge key: a different request timeout is a different load. */
function requestFlightKey(cacheKey: string, timeout: number | undefined): string {
  return timeout === undefined ? cacheKey : `${cacheKey}\u0000timeout:${String(timeout)}`
}

/**
 * Per-call cache controls: the caller's cancellation and the timeout-qualified
 * flight key, so requests with different deadlines never merge.
 * @param key - the cache key.
 * @param opts - the caller's per-call controls, when any.
 * @returns the control passed to {@link AsyncResultCache.getOrLoad}.
 */
function requestControls(key: string, opts: CallControls | undefined): CacheControl {
  return {
    ...(opts?.signal === undefined ? {} : { signal: opts.signal }),
    flightKey: requestFlightKey(key, opts?.timeout),
  }
}
