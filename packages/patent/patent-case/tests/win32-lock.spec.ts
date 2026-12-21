import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface SemaphoreState {
  count: number
  handles: Set<number>
}

const fake = vi.hoisted(() => ({
  semaphores: new Map<string, SemaphoreState>(),
  names: new Map<number, string>(),
  created: [] as Array<{ name: string; initial: number; maximum: number }>,
  nextHandle: 100,
  createError: 0,
  waitError: 0,
  releaseError: 0,
  closeError: 0,
  lastError: 0,
  reset() {
    this.semaphores.clear()
    this.names.clear()
    this.created.splice(0)
    this.nextHandle = 100
    this.createError = 0
    this.waitError = 0
    this.releaseError = 0
    this.closeError = 0
    this.lastError = 0
  },
}))

vi.mock('koffi', () => ({
  default: {
    load: () => ({
      func: (_convention: string, name: string) => {
        if (name === 'CreateSemaphoreW') {
          return (_security: null, initial: number, maximum: number, semaphoreName: string) => {
            if (fake.createError !== 0) {
              fake.lastError = fake.createError
              return 0
            }
            fake.created.push({ name: semaphoreName, initial, maximum })
            let state = fake.semaphores.get(semaphoreName)
            if (state === undefined) {
              state = { count: initial, handles: new Set() }
              fake.semaphores.set(semaphoreName, state)
            }
            const handle = fake.nextHandle
            fake.nextHandle += 1
            state.handles.add(handle)
            fake.names.set(handle, semaphoreName)
            return handle
          }
        }
        if (name === 'WaitForSingleObject') {
          return (handle: number, milliseconds: number) => {
            if (milliseconds !== 0) throw new Error('case locks must use a non-blocking wait')
            if (fake.waitError !== 0) {
              fake.lastError = fake.waitError
              return 0xffffffff
            }
            const state = fake.semaphores.get(fake.names.get(handle) ?? '')
            if (state === undefined) return 6
            if (state.count === 0) return 0x00000102
            state.count -= 1
            return 0
          }
        }
        if (name === 'ReleaseSemaphore') {
          return (handle: number, count: number) => {
            if (fake.releaseError !== 0) {
              fake.lastError = fake.releaseError
              return 0
            }
            const state = fake.semaphores.get(fake.names.get(handle) ?? '')
            if (state === undefined) return 0
            state.count += count
            return 1
          }
        }
        if (name === 'CloseHandle') {
          return (handle: number) => {
            if (fake.closeError !== 0) {
              fake.lastError = fake.closeError
              return 0
            }
            const semaphoreName = fake.names.get(handle)
            if (semaphoreName === undefined) return 0
            const state = fake.semaphores.get(semaphoreName)
            state?.handles.delete(handle)
            fake.names.delete(handle)
            if (state?.handles.size === 0) fake.semaphores.delete(semaphoreName)
            return 1
          }
        }
        if (name === 'GetLastError') return () => fake.lastError
        throw new Error(`unexpected Win32 binding: ${name}`)
      },
    }),
  },
}))

import {
  CaseIndexRebuildLock,
  CaseInitializationLock,
  CasePackageWriteLock,
} from '../src/case-lock.ts'
import type { MatterId } from '../src/protocol.ts'
import { acquireWin32Semaphore, releaseWin32Semaphore } from '../src/win32-lock.ts'

const roots: string[] = []
const matterId = 'matter_11111111111111111111111111111111' as MatterId

afterEach(async () => {
  fake.reset()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function root(): Promise<string> {
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-patent-case-win32-lock-'))
  roots.push(deviceRoot)
  return deviceRoot
}

describe('Windows named semaphore lock', () => {
  it('derives one case-folded session-local name and requests a non-blocking count-one semaphore', async () => {
    const first = await acquireWin32Semaphore('C:\\Cases\\Matter.Lock')
    await releaseWin32Semaphore(first)
    const upper = await acquireWin32Semaphore('c:\\cases\\matter.lock')
    await releaseWin32Semaphore(upper)

    expect(fake.created).toHaveLength(2)
    expect(fake.created[0]).toMatchObject({ initial: 1, maximum: 1 })
    expect(fake.created[0]?.name).toMatch(/^Local\\dsh-patent-case-lock-[0-9a-f]{64}$/)
    expect(fake.created[1]?.name).toBe(fake.created[0]?.name)
  })

  it('reports contention as EBUSY, closes only the contender handle, and admits a successor after release', async () => {
    const first = await acquireWin32Semaphore('C:\\Cases\\Matter.Lock')
    await expect(acquireWin32Semaphore('C:\\Cases\\Matter.Lock')).rejects.toMatchObject({
      code: 'EBUSY', errno: 32, win32Code: 32, syscall: 'WaitForSingleObject',
    })
    expect(fake.names.size).toBe(1)
    await releaseWin32Semaphore(first)
    const successor = await acquireWin32Semaphore('C:\\Cases\\Matter.Lock')
    await releaseWin32Semaphore(successor)
  })

  it('surfaces create and wait failures with their Win32 codes after closing failed handles', async () => {
    fake.createError = 5
    await expect(acquireWin32Semaphore('C:\\Cases\\Denied.Lock')).rejects.toMatchObject({
      code: 'EACCES', errno: 5, win32Code: 5, syscall: 'CreateSemaphoreW',
    })

    fake.createError = 0
    const held = await acquireWin32Semaphore('C:\\Cases\\Matter.Lock')
    fake.waitError = 7
    await expect(acquireWin32Semaphore('C:\\Cases\\Matter.Lock')).rejects.toMatchObject({
      code: 'EIO', errno: 7, win32Code: 7, syscall: 'WaitForSingleObject',
    })
    expect(fake.names.size).toBe(1)
    await releaseWin32Semaphore(held)
  })

  it('closes on release failure and reports both release and close failures', async () => {
    const first = await acquireWin32Semaphore('C:\\Cases\\First.Lock')
    fake.releaseError = 5
    await expect(releaseWin32Semaphore(first)).rejects.toMatchObject({
      code: 'EACCES', errno: 5, win32Code: 5, syscall: 'ReleaseSemaphore',
    })
    expect(fake.names.size).toBe(0)

    fake.releaseError = 0
    const second = await acquireWin32Semaphore('C:\\Cases\\Second.Lock')
    fake.closeError = 6
    await expect(releaseWin32Semaphore(second)).rejects.toMatchObject({
      code: 'EIO', errno: 6, win32Code: 6, syscall: 'CloseHandle',
    })
  })

  it('uses separate Windows locks for package writes, initialization and index rebuilds of one matter', async () => {
    const deviceRoot = await root()
    const write = await CasePackageWriteLock.acquire(deviceRoot, matterId, 'win32')
    await expect(CasePackageWriteLock.acquire(deviceRoot, matterId, 'win32'))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    const initialization = await CaseInitializationLock.acquire(deviceRoot, matterId, 'win32')
    const index = await CaseIndexRebuildLock.acquire(deviceRoot, matterId, 'win32')
    await expect(CaseInitializationLock.acquire(deviceRoot, matterId, 'win32'))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })

    const writeName = fake.created[0]?.name
    const contenderName = fake.created[1]?.name
    const initializationName = fake.created[2]?.name
    const indexName = fake.created[3]?.name
    expect(contenderName).toBe(writeName)
    expect(new Set([writeName, initializationName, indexName]).size).toBe(3)

    await write.release()
    await write.release()
    const successor = await CasePackageWriteLock.acquire(deviceRoot, matterId, 'win32')
    await initialization.release()
    await index.release()
    await successor.release()

    fake.createError = 5
    await expect(CasePackageWriteLock.acquire(deviceRoot, matterId, 'win32'))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })
})
