import { afterEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import { WorkspaceModeWriteLock } from '../src/case-lock.ts'
import { resolveWorkspaceRoot, workspaceIdentityKey } from '../src/workspace-identity.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function service(deviceRoot: string, workspaces: readonly string[]): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [...workspaces] })
  return context
}

describe('workspace case mode', () => {
  it('keeps authorized workspaces in legacy mode until explicitly activated', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-device-'))
    roots.push(workspace, deviceRoot)
    const context = await service(deviceRoot, [workspace])

    await expect(context.patentCase.readWorkspaceMode(workspace)).resolves.toBe('legacy')
    const activated = await context.patentCase.activateManagedLocalWorkspace(workspace)

    expect(activated).toEqual({ workspaceRoot: resolveWorkspaceRoot(workspace), mode: 'managed-local' })
    await expect(context.patentCase.readWorkspaceMode(workspace)).resolves.toBe('managed-local')
    await expect(context.patentCase.activateManagedLocalWorkspace(workspace)).resolves.toEqual(activated)
  })

  it('shares one device-local mode record between mounted services', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-shared-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-shared-device-'))
    roots.push(workspace, deviceRoot)
    const first = await service(deviceRoot, [workspace])
    await first.patentCase.activateManagedLocalWorkspace(workspace)
    const second = await service(deviceRoot, [workspace])

    await expect(second.patentCase.readWorkspaceMode(workspace)).resolves.toBe('managed-local')
  })

  it.skipIf(process.platform === 'win32')('treats a symbolic-link alias as the same workspace for configuration and mode records', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-alias-workspace-'))
    const aliasParent = await mkdtemp(join(tmpdir(), 'dsh-case-mode-alias-parent-'))
    const alias = join(aliasParent, 'alias')
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-alias-device-'))
    await symlink(workspace, alias)
    roots.push(workspace, aliasParent, deviceRoot)
    const context = await service(deviceRoot, [workspace, alias])

    expect(context.patentCase.config.workspaces).toEqual([resolveWorkspaceRoot(workspace)])
    await context.patentCase.activateManagedLocalWorkspace(alias)
    await expect(context.patentCase.readWorkspaceMode(workspace)).resolves.toBe('managed-local')
    await expect(context.patentCase.readWorkspaceMode(alias)).resolves.toBe('managed-local')
    await expect(context.patentCase.activateManagedLocalWorkspace(workspace)).resolves.toEqual({
      workspaceRoot: resolveWorkspaceRoot(workspace),
      mode: 'managed-local',
    })
  })

  it.skipIf(process.platform === 'win32')('excludes symbolic-link aliases from the same workspace mode write lock', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-lock-workspace-'))
    const aliasParent = await mkdtemp(join(tmpdir(), 'dsh-case-mode-lock-parent-'))
    const alias = join(aliasParent, 'alias')
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-lock-device-'))
    await symlink(workspace, alias)
    roots.push(workspace, aliasParent, deviceRoot)

    const held = await WorkspaceModeWriteLock.acquire(deviceRoot, workspace)
    await expect(WorkspaceModeWriteLock.acquire(deviceRoot, alias)).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await held.release()
    const next = await WorkspaceModeWriteLock.acquire(deviceRoot, alias)
    await next.release()
  })

  it('folds Windows path-case variants only when computing workspace identity', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-case-workspace-'))
    roots.push(workspace)
    const upper = join(workspace, 'MatterCase')
    const lower = join(workspace, 'mattercase')

    expect(workspaceIdentityKey(upper, 'win32')).toBe(workspaceIdentityKey(lower, 'win32'))
    if (process.platform !== 'win32') {
      expect(workspaceIdentityKey(upper, 'linux')).not.toBe(workspaceIdentityKey(lower, 'linux'))
    }
  })

  it('keeps a pre-identity managed mode record and migrates it to the identity key', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-legacy-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-legacy-device-'))
    roots.push(workspace, deviceRoot)
    const context = await service(deviceRoot, [workspace])
    const modeDir = join(deviceRoot, 'bindings', 'workspace-modes')
    await mkdir(modeDir, { recursive: true })
    const legacyPath = join(modeDir, `${createHash('sha256').update(resolve(workspace)).digest('hex')}.json`)
    await writeFile(legacyPath, JSON.stringify({ schemaVersion: 1, workspaceRoot: resolve(workspace), mode: 'managed-local' }))

    await expect(context.patentCase.readWorkspaceMode(workspace)).resolves.toBe('managed-local')
    const identityPath = join(
      modeDir,
      `${createHash('sha256').update(resolveWorkspaceRoot(workspace)).digest('hex')}.json`,
    )
    await expect(readFile(identityPath, 'utf8')).resolves.toContain(resolveWorkspaceRoot(workspace))
  })

  it('does not let an unconfigured workspace enter or read managed mode', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-authorized-'))
    const other = await mkdtemp(join(tmpdir(), 'dsh-case-mode-other-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-denied-device-'))
    roots.push(workspace, other, deviceRoot)
    const context = await service(deviceRoot, [workspace])

    await expect(context.patentCase.readWorkspaceMode(other)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(context.patentCase.activateManagedLocalWorkspace(other))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
  })

  it('fails closed on corrupt or misplaced device-local mode records', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-corrupt-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-corrupt-device-'))
    roots.push(workspace, deviceRoot)
    const context = await service(deviceRoot, [workspace])
    const modeDir = join(deviceRoot, 'bindings', 'workspace-modes')
    const modePath = join(modeDir, `${createHash('sha256').update(resolve(workspace)).digest('hex')}.json`)
    await mkdir(modeDir, { recursive: true })

    await writeFile(modePath, '{broken', 'utf8')
    await expect(context.patentCase.readWorkspaceMode(workspace))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(modePath, '{}', 'utf8')
    await expect(context.patentCase.readWorkspaceMode(workspace))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(modePath, JSON.stringify({ schemaVersion: 1, workspaceRoot: '/other', mode: 'managed-local' }))
    await expect(context.patentCase.readWorkspaceMode(workspace))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await expect(context.patentCase.activateManagedLocalWorkspace(workspace))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    if (process.platform !== 'win32') {
      await writeFile(modePath, JSON.stringify({ schemaVersion: 1, workspaceRoot: resolve(workspace), mode: 'managed-local' }))
      await chmod(modePath, 0o000)
      await expect(context.patentCase.activateManagedLocalWorkspace(workspace))
        .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    }
  })

  it('fails closed when the device-local mode path is not a regular file', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-unreadable-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-unreadable-device-'))
    roots.push(workspace, deviceRoot)
    const context = await service(deviceRoot, [workspace])
    const modePath = join(
      deviceRoot,
      'bindings',
      'workspace-modes',
      `${createHash('sha256').update(resolve(workspace)).digest('hex')}.json`,
    )
    await mkdir(modePath, { recursive: true })

    await expect(context.patentCase.readWorkspaceMode(workspace))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it('serializes legacy workspace writes with activation and closes them after managed mode', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-mode-barrier-workspace-'))
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-mode-barrier-device-'))
    roots.push(workspace, deviceRoot)
    const context = await service(deviceRoot, [workspace])
    const host = createCaseHostWriter(context.patentCase)
    let enter!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const pending = host.withLegacyWorkspaceWrite(workspace, async () => {
      enter()
      await gate
      return 'written'
    })
    await entered
    await expect(context.patentCase.activateManagedLocalWorkspace(workspace))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    release()
    await expect(pending).resolves.toBe('written')
    await expect(context.patentCase.activateManagedLocalWorkspace(workspace))
      .resolves.toMatchObject({ mode: 'managed-local' })
    let ran = false
    await expect(host.withLegacyWorkspaceWrite(workspace, async () => {
      ran = true
      return 'late'
    })).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    expect(ran).toBe(false)
  })
})
