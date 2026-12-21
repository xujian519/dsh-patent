import { afterEach, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmod, mkdir, mkdtemp, open, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { tryLockExclusive } from '@deepseek-ai/node-addon-system/flock'
import PatentCase from '../src/index.ts'
import { cleanupCaseStaging } from '../src/case-staging.ts'
import { acquireStagingLease, openLeasedTemporary } from '../src/staging-lease.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

function leasedName(prefix: string, fill: string): string {
  return `${prefix}-${fill.repeat(32)}.lock.tmp`
}

describe('device-local case staging cleanup', () => {
  it('removes only unlocked leased temporaries and leaves intents, package objects and other entries untouched', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    const workspace = await tempRoot('dsh-case-staging-workspace-')
    const packageStaging = join(deviceRoot, 'staging', 'patent-case')
    const operationStaging = join(deviceRoot, 'operations', 'staging')
    const intentDir = join(deviceRoot, 'operations', 'intents')
    await mkdir(packageStaging, { recursive: true })
    await mkdir(operationStaging, { recursive: true })
    await mkdir(intentDir, { recursive: true })

    const firstOrphan = join(packageStaging, leasedName('4100', 'a'))
    const secondOrphan = join(operationStaging, leasedName('4101', 'b'))
    const activePath = join(operationStaging, leasedName('4102', 'c'))
    const legacyTemp = join(packageStaging, `4103-${'d'.repeat(32)}.tmp`)
    const unexpectedFile = join(packageStaging, 'notes.txt')
    const leasedDirectory = join(packageStaging, leasedName('4104', 'e'))
    const leasedSymlink = join(packageStaging, leasedName('4105', 'f'))
    await writeFile(firstOrphan, 'first-orphan')
    await writeFile(secondOrphan, 'second')
    await writeFile(activePath, 'active')
    await writeFile(legacyTemp, 'legacy')
    await writeFile(unexpectedFile, 'notes')
    await mkdir(leasedDirectory)
    await symlink(unexpectedFile, leasedSymlink)
    const intentPath = join(intentDir, 'operation_11111111111111111111111111111111.json')
    await writeFile(intentPath, 'intent')
    const objectPath = join(workspace, '_patent-case', 'packages', 'matter_11111111111111111111111111111111', 'objects', 'object')
    await mkdir(join(objectPath, '..'), { recursive: true })
    await writeFile(objectPath, 'shared-object')

    const active = await open(activePath, 'r+')
    await tryLockExclusive(active.fd)
    try {
      const context = new Context()
      contexts.push(context)
      await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
      expect(await context.patentCase.cleanupCaseStaging()).toEqual({
        removedFiles: 2,
        removedBytes: 12 + 6,
        activeFiles: 1,
        ignoredEntries: 4,
      })
    } finally {
      await active.close()
    }

    expect(await readFile(activePath, 'utf8')).toBe('active')
    expect(await readFile(legacyTemp, 'utf8')).toBe('legacy')
    expect(await readFile(unexpectedFile, 'utf8')).toBe('notes')
    expect(await readFile(intentPath, 'utf8')).toBe('intent')
    expect(await readFile(objectPath, 'utf8')).toBe('shared-object')
    await expect(readFile(firstOrphan)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(secondOrphan)).rejects.toMatchObject({ code: 'ENOENT' })

    expect(await cleanupCaseStaging(deviceRoot)).toEqual({
      removedFiles: 1,
      removedBytes: 6,
      activeFiles: 0,
      ignoredEntries: 4,
    })
    await expect(readFile(activePath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform === 'win32')('keeps a live process lease and removes the temporary after that process is killed', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    const staging = join(deviceRoot, 'staging', 'patent-case')
    await mkdir(staging, { recursive: true })
    const path = join(staging, leasedName('4200', 'a'))
    const fixture = fileURLToPath(new URL('./fixtures/hold-staging-file.ts', import.meta.url))
    const child = spawn(process.execPath, ['--import', 'tsx/esm', fixture, path], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`staging lease holder did not become ready: ${stdout}${stderr}`))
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
          settle(() => { reject(new Error(`staging lease holder exited before ready (${String(code)}): ${stderr}`)) })
        })
      })
      expect(await cleanupCaseStaging(deviceRoot)).toEqual({
        removedFiles: 0,
        removedBytes: 0,
        activeFiles: 1,
        ignoredEntries: 0,
      })
      child.kill('SIGKILL')
      await once(child, 'exit')
      expect(await cleanupCaseStaging(deviceRoot)).toEqual({
        removedFiles: 1,
        removedBytes: Buffer.byteLength('partial-upload'),
        activeFiles: 0,
        ignoredEntries: 0,
      })
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }, 15_000)

  it('fails closed when the platform has no staging lease lock', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    await expect(cleanupCaseStaging(deviceRoot, 'win32'))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('reports zero counts when device-local staging directories do not exist', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    expect(await cleanupCaseStaging(deviceRoot)).toEqual({
      removedFiles: 0,
      removedBytes: 0,
      activeFiles: 0,
      ignoredEntries: 0,
    })
  })

  it('uses an unleased temporary name where kernel staging leases are unavailable', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    const temporary = await openLeasedTemporary(join(deviceRoot, 'staging', 'patent-case'), 'win32')
    try {
      expect(temporary.path.endsWith('.tmp')).toBe(true)
      expect(temporary.path.endsWith('.lock.tmp')).toBe(false)
    } finally {
      await temporary.handle.close()
      await rm(temporary.path, { force: true })
    }
  })

  it.skipIf(process.platform === 'win32')('classifies acquired, active and unexpected staging lease results', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    const path = join(deviceRoot, 'lease-probe')
    await writeFile(path, 'lease')
    const first = await open(path, 'r+')
    const second = await open(path, 'r+')
    let firstClosed = false
    let secondClosed = false
    try {
      await expect(acquireStagingLease(first)).resolves.toBe('acquired')
      await expect(acquireStagingLease(second)).resolves.toBe('active')
      await first.close()
      firstClosed = true
      await expect(acquireStagingLease(second)).resolves.toBe('acquired')
      await second.close()
      secondClosed = true
      await expect(acquireStagingLease(second)).rejects.toThrow()
    } finally {
      if (!firstClosed) await first.close()
      if (!secondClosed) await second.close()
    }
  })

  it('reports a non-directory staging path without touching it', async () => {
    const deviceRoot = await tempRoot('dsh-case-staging-device-')
    const staging = join(deviceRoot, 'staging', 'patent-case')
    await mkdir(join(deviceRoot, 'staging'), { recursive: true })
    await writeFile(staging, 'not-a-directory')
    await expect(cleanupCaseStaging(deviceRoot))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(await readFile(staging, 'utf8')).toBe('not-a-directory')
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports unreadable and undeletable staging entries as unavailable', async () => {
    const unreadableRoot = await tempRoot('dsh-case-staging-unreadable-')
    const unreadableDir = join(unreadableRoot, 'staging', 'patent-case')
    await mkdir(unreadableDir, { recursive: true })
    const unreadable = join(unreadableDir, leasedName('4300', 'a'))
    await writeFile(unreadable, 'sealed')
    await chmod(unreadable, 0o000)
    try {
      await expect(cleanupCaseStaging(unreadableRoot))
        .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    } finally {
      await chmod(unreadable, 0o600)
    }

    const undeletableRoot = await tempRoot('dsh-case-staging-undeletable-')
    const undeletableDir = join(undeletableRoot, 'staging', 'patent-case')
    await mkdir(undeletableDir, { recursive: true })
    const undeletable = join(undeletableDir, leasedName('4301', 'b'))
    await writeFile(undeletable, 'protected')
    await chmod(undeletableDir, 0o500)
    try {
      await expect(cleanupCaseStaging(undeletableRoot))
        .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    } finally {
      await chmod(undeletableDir, 0o700)
    }
    expect(await readFile(undeletable, 'utf8')).toBe('protected')

    const unwritableRoot = await tempRoot('dsh-case-staging-unwritable-')
    const unwritableDir = join(unwritableRoot, 'staging', 'patent-case')
    await mkdir(unwritableDir, { recursive: true })
    await chmod(unwritableDir, 0o500)
    try {
      await expect(openLeasedTemporary(unwritableDir))
        .rejects.toMatchObject({ code: 'EACCES' })
    } finally {
      await chmod(unwritableDir, 0o700)
    }
  })
})
