import { afterEach, describe, expect, it } from 'vitest'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CaseIndexRebuildLock, CaseInitializationLock, CasePackageWriteLock } from '../src/case-lock.ts'
import type { MatterId } from '../src/protocol.ts'

const roots: string[] = []
const matterId = 'matter_11111111111111111111111111111111' as MatterId

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function root() {
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-patent-case-lock-'))
  roots.push(deviceRoot)
  return deviceRoot
}

describe('kernel case package write lock', () => {
  it('excludes another holder, releases by close and fails closed on Windows', async () => {
    const deviceRoot = await root()
    await expect(CasePackageWriteLock.acquire(deviceRoot, matterId, 'win32'))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    if (process.platform === 'win32') return

    const held = await CasePackageWriteLock.acquire(deviceRoot, matterId)
    await expect(CasePackageWriteLock.acquire(deviceRoot, matterId)).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await held.release()
    await held.release()

    const next = await CasePackageWriteLock.acquire(deviceRoot, matterId)
    await next.release()
  })

  it.skipIf(process.platform === 'win32')('is released by the kernel when the holder process is killed', async () => {
    const deviceRoot = await root()
    const fixture = fileURLToPath(new URL('./fixtures/hold-case-lock.ts', import.meta.url))
    const child = spawn(process.execPath, ['--import', 'tsx/esm', fixture, deviceRoot, matterId], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`lock holder did not become ready: ${stdout}${stderr}`))
        }, 10_000)
        const settle = (callback: () => void) => {
          clearTimeout(timer)
          callback()
        }
        const checkReady = () => {
          if (stdout.includes('locked')) settle(resolve)
        }
        child.stdout.on('data', checkReady)
        checkReady()
        child.once('error', (error) => { settle(() => { reject(error) }) })
        child.once('exit', (code) => {
          settle(() => { reject(new Error(`lock holder exited before ready (${String(code)}): ${stderr}`)) })
        })
      })
      await expect(CasePackageWriteLock.acquire(deviceRoot, matterId)).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
      child.kill('SIGKILL')
      await once(child, 'exit')
      const successor = await CasePackageWriteLock.acquire(deviceRoot, matterId)
      await successor.release()
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }, 15_000)

  it.skipIf(process.platform === 'win32')('maps lock path preparation failures to a service error', async () => {
    const deviceRoot = await root()
    await mkdir(join(deviceRoot, 'locks'))
    await writeFile(join(deviceRoot, 'locks', 'cases'), 'not a directory')
    await expect(CasePackageWriteLock.acquire(deviceRoot, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(CaseIndexRebuildLock.acquire(deviceRoot, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('fails closed when initialization locking is unavailable', async () => {
    const deviceRoot = await root()
    await expect(CaseInitializationLock.acquire(deviceRoot, matterId, 'win32'))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it.skipIf(process.platform === 'win32')('serializes confirmed initialization separately from package commits', async () => {
    const deviceRoot = await root()
    const initialization = await CaseInitializationLock.acquire(deviceRoot, matterId)
    const commit = await CasePackageWriteLock.acquire(deviceRoot, matterId)
    await expect(CaseInitializationLock.acquire(deviceRoot, matterId))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await commit.release()
    await initialization.release()
    await initialization.release()
    const successor = await CaseInitializationLock.acquire(deviceRoot, matterId)
    await successor.release()
  })
})
