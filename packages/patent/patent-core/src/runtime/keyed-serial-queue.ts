/**
 * Per-key in-process serial execution queue.
 *
 * Operations sharing one key run in FIFO order without overlapping; operations
 * with different keys run independently. Queue state is removed once the last
 * operation for a key settles, so long-lived hosts do not retain one promise
 * per visited key. This primitive serializes work within one Node.js process
 * only; cross-process exclusion uses the kernel locks in the case package.
 * @module @deepseek-ai/dsh-patent-core/runtime/keyed-serial-queue
 */

/** FIFO serializer keyed by an in-process mutation scope. */
export class KeyedSerialQueue {
  private readonly tails = new Map<string, Promise<void>>()
  private readonly counts = new Map<string, number>()

  /**
   * Run one operation after earlier operations for the same key settle.
   * @param key - Mutation scope; operations with the same key never overlap.
   * @param operation - Async work to run exclusively within the key.
   * @returns The operation result, preserving rejection.
   */
  async run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const tail = previous.then(() => gate)
    this.tails.set(key, tail)
    this.adjust(key, 1)
    try {
      await previous
      return await operation()
    } finally {
      release()
      this.adjust(key, -1)
      if (this.tails.get(key) === tail) this.tails.delete(key)
    }
  }

  /**
   * Count operations that entered a scope and have not yet settled, including waiters.
   * @param key - Mutation scope key.
   * @returns Entered operation count for the key.
   */
  entrants(key: string): number {
    return this.counts.get(key) ?? 0
  }

  private adjust(key: string, delta: number): void {
    const next = (this.counts.get(key) ?? 0) + delta
    if (next <= 0) this.counts.delete(key)
    else this.counts.set(key, next)
  }
}
