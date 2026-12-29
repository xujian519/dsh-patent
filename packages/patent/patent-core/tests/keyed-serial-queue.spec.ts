import { describe, expect, it } from 'vitest'
import { KeyedSerialQueue } from '../src/index.ts'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

describe('KeyedSerialQueue', () => {
  it('serializes one key, reports entrants, and keeps independent keys concurrent', async () => {
    const queue = new KeyedSerialQueue()
    const gate = deferred()
    const order: string[] = []
    expect(queue.entrants('same')).toBe(0)

    const first = queue.run('same', async () => {
      order.push('first-start')
      await gate.promise
      order.push('first-end')
      return 1
    })
    const second = queue.run('same', async () => {
      order.push('second-start')
      return 2
    })
    const other = queue.run('other', async () => {
      order.push('other-start')
      return 3
    })

    expect(queue.entrants('same')).toBe(2)
    expect(queue.entrants('other')).toBe(1)
    await expect(other).resolves.toBe(3)
    expect(order).toEqual(['first-start', 'other-start'])
    gate.resolve()
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2])
    expect(order).toEqual(['first-start', 'other-start', 'first-end', 'second-start'])
    expect(queue.entrants('same')).toBe(0)
    expect(queue.entrants('other')).toBe(0)
  })

  it('continues after a rejection and cleans up the final waiter', async () => {
    const queue = new KeyedSerialQueue()
    await expect(queue.run('key', async () => {
      throw new Error('boom')
    })).rejects.toThrow('boom')
    await expect(queue.run('key', async () => 'after')).resolves.toBe('after')
    expect(queue.entrants('key')).toBe(0)

    const gate = deferred()
    const blocked = queue.run('key', async () => {
      await gate.promise
      return 'done'
    })
    const queued = queue.run('key', async () => 'queued')
    gate.resolve()
    await expect(Promise.all([blocked, queued])).resolves.toEqual(['done', 'queued'])
    expect(queue.entrants('key')).toBe(0)
  })
})
