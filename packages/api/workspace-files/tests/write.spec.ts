/** The `writeBytes` endpoint: version-guarded byte replacement over the real sandboxed filesystem. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assertWorkspaceOutsideTemp, outsideTempWorkspaceParent } from '../../../../scripts/snapshot-workspace-parent.ts'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SandboxedFileSystem } from '@deepseek-ai/dsh-fs-sandbox'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import type { SandboxMode } from '@deepseek-ai/dsh-sandbox'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionStore from '@deepseek-ai/dsh-session-store'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import WorkspaceFiles, { type Config, type WorkspaceFileScope } from '../src/index.ts'
import { failureOf, signal } from './harness.ts'

const SESSION = brandString<SessionId>('write-session')
const CAPS = {
  maxBytes: 1024 * 1024,
  maxFileBytes: 1024 * 1024,
  maxWriteBytes: 1024,
  maxLines: 5000,
  maxEntries: 2000,
  search: { maxResults: 100, maxEntries: 1000, graceMs: 3000, timeoutMs: 30000, stderrMaxBytes: 65536 },
} satisfies Config

interface WriteHarness {
  ctx: Context
  workspace: string
  outside: string
  scope: WorkspaceFileScope
  service: WorkspaceFiles
  dispose(): Promise<void>
}

async function openWriteWorkspace(mode: SandboxMode = 'workspace-write'): Promise<WriteHarness> {
  const root = realpathSync.native(await mkdtemp(join(outsideTempWorkspaceParent(), '.dsh-wfw-')))
  assertWorkspaceOutsideTemp(root)
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  await mkdir(workspace, { recursive: true })
  await mkdir(outside, { recursive: true })
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: workspace })
  await ctx.plugin(SandboxedFileSystem, { cwd: workspace })
  await createLiveSession(ctx, { id: SESSION, meta: { cwd: workspace, origin: 'subagent' } })
  const service = new WorkspaceFiles(ctx, CAPS)
  return {
    ctx,
    workspace,
    outside,
    scope: { sessionId: SESSION, roots: [{ host: { kind: 'local' }, rootDir: workspace }] },
    service,
    dispose: async () => {
      await ctx.fiber.dispose()
      await rm(root, { recursive: true, force: true })
    },
  }
}

let harness: WriteHarness
afterEach(async () => {
  await harness?.dispose()
})

async function versionOf(h: WriteHarness, path: string): Promise<string> {
  return (await h.service.stat(h.scope, { path: resolve(h.workspace, path) }, signal())).version
}

function encoded(data: Uint8Array): string {
  return Buffer.from(data).toString('base64')
}

describe('workspaceFiles.writeBytes — successful replacement', () => {
  beforeEach(async () => { harness = await openWriteWorkspace() })

  it('stores exact bytes, preserves CRLF and BOM, and returns the new version and byte count', async () => {
    const original = Buffer.from('﻿# Title\r\n\r\nbody\r\n', 'utf8')
    await writeFile(join(harness.workspace, 'note.md'), original)
    const expected = await versionOf(harness, 'note.md')
    const next = Buffer.from('﻿# Title\r\n\r\nchanged\r\n', 'utf8')
    const result = await harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'note.md') }, encoded(next), expected, signal())
    expect(result.bytes).toBe(next.byteLength)
    expect(result.absolutePath.endsWith('note.md')).toBe(true)
    expect(result.version).not.toBe(expected)
    expect(await readFile(join(harness.workspace, 'note.md'))).toEqual(next)
    expect((await harness.service.stat(harness.scope, { path: join(harness.workspace, 'note.md') }, signal())).version).toBe(result.version)
  })

  it('emits fs/observed only after a successful write', async () => {
    await writeFile(join(harness.workspace, 'observe.md'), 'old')
    const observed = vi.fn()
    harness.ctx.on('fs/observed', observed)
    const expected = await versionOf(harness, 'observe.md')
    const result = await harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'observe.md') }, encoded(new TextEncoder().encode('new')), expected, signal())
    expect(observed).toHaveBeenCalledTimes(1)
    expect(observed.mock.calls[0]?.[1]).toEqual({ kind: 'present', version: result.version })

    const stale = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'observe.md') }, encoded(new TextEncoder().encode('x')), expected, signal()))
    expect(stale.code).toBe('workspace-file/conflict')
    expect(observed).toHaveBeenCalledTimes(1)
  })
})

describe('workspaceFiles.writeBytes — version and path gates', () => {
  beforeEach(async () => { harness = await openWriteWorkspace() })

  it('refuses a stale version without touching the file', async () => {
    await writeFile(join(harness.workspace, 'stale.md'), 'original')
    const before = await versionOf(harness, 'stale.md')
    // Advance the file outside the service, making `before` stale.
    await writeFile(join(harness.workspace, 'stale.md'), 'external')
    await harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'stale.md') }, encoded(new TextEncoder().encode('tmp')), await versionOf(harness, 'stale.md'), signal())
    const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'stale.md') }, encoded(new TextEncoder().encode('mine')), before, signal()))
    expect(failure.code).toBe('workspace-file/conflict')
    expect(await readFile(join(harness.workspace, 'stale.md'), 'utf8')).toBe('tmp')
  })

  it('treats a deleted file as a conflict and never recreates it', async () => {
    await writeFile(join(harness.workspace, 'gone.md'), 'original')
    const expected = await versionOf(harness, 'gone.md')
    await rm(join(harness.workspace, 'gone.md'))
    const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'gone.md') }, encoded(new TextEncoder().encode('new')), expected, signal()))
    expect(failure.code).toBe('workspace-file/conflict')
    expect(existsSync(join(harness.workspace, 'gone.md'))).toBe(false)
  })

  it('refuses a directory as not a regular file', async () => {
    await mkdir(join(harness.workspace, 'folder'))
    const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'folder') }, encoded(new TextEncoder().encode('x')), 'v', signal()))
    expect(failure.code).toBe('workspace-file/not-regular-file')
  })

  it('refuses a write above maxWriteBytes before touching the filesystem', async () => {
    await writeFile(join(harness.workspace, 'big.md'), 'small')
    const expected = await versionOf(harness, 'big.md')
    const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'big.md') }, encoded(new Uint8Array(1025)), expected, signal()))
    expect(failure.code).toBe('workspace-file/too-large')
    expect(failure.details).toMatchObject({ path: join(harness.workspace, 'big.md'), limit: 1024 })
    expect(await readFile(join(harness.workspace, 'big.md'), 'utf8')).toBe('small')
  })

  it('denies stored or unknown Sessions without a live Session', async () => {
    await writeFile(join(harness.workspace, 'stored.md'), 'original')
    const scope = { sessionId: brandString<SessionId>('stored-session'), roots: [{ host: { kind: 'local' as const }, rootDir: harness.workspace }] }
    const failure = await failureOf(harness.service.writeBytes(scope, { path: join(harness.workspace, 'stored.md') }, encoded(new TextEncoder().encode('new')), 'v', signal()))
    expect(failure.code).toBe('workspace-file/permission-denied')
    const malformed = await failureOf(harness.service.writeBytes(scope, { path: join(harness.workspace, 'stored.md') }, 'not base64!!', 'v', signal()))
    expect(malformed.code).toBe('workspace-file/permission-denied')
    expect(await readFile(join(harness.workspace, 'stored.md'), 'utf8')).toBe('original')
  })

  it('re-resolves the sandbox policy for every write using the live Session', async () => {
    await writeFile(join(harness.workspace, 'policy.md'), 'a')
    const live = harness.ctx.get('sessions')!.get(SESSION)
    const resolve = vi.spyOn(harness.ctx.sandboxPolicy, 'resolve')
    const first = await versionOf(harness, 'policy.md')
    await harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'policy.md') }, encoded(new TextEncoder().encode('b')), first, signal())
    const second = await versionOf(harness, 'policy.md')
    await harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'policy.md') }, encoded(new TextEncoder().encode('c')), second, signal())
    expect(resolve).toHaveBeenCalledTimes(2)
    expect(resolve).toHaveBeenNthCalledWith(1, { session: live })
    expect(resolve).toHaveBeenNthCalledWith(2, { session: live })
  })

  it('maps filesystem failures by error code and stores nothing', async () => {
    await writeFile(join(harness.workspace, 'mapped.md'), 'original')
    const expected = await versionOf(harness, 'mapped.md')
    const cases: Array<[string, string, Record<string, unknown>?]> = [
      ['FS_STALE_VERSION', 'workspace-file/conflict'],
      ['FS_NOT_FOUND', 'workspace-file/conflict'],
      ['FS_TOO_LARGE', 'workspace-file/too-large', { limit: 1024 }],
      ['FS_PERMISSION_DENIED', 'workspace-file/permission-denied'],
      ['FS_SANDBOX_DENIED', 'workspace-file/sandbox-denied'],
      ['FS_NOT_REGULAR_FILE', 'workspace-file/not-regular-file', { kind: 'other' }],
      ['FS_IO_ERROR', 'workspace-file/write-failed'],
    ]
    for (const [fsCode, remoteCode, details] of cases) {
      const spy = vi.spyOn(harness.ctx.fs, 'writeBytes').mockRejectedValueOnce(Object.assign(new Error('failed'), { code: fsCode }))
      const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'mapped.md') }, encoded(new TextEncoder().encode('x')), expected, signal()))
      expect(failure.code).toBe(remoteCode)
      if (details !== undefined) expect(failure.details).toMatchObject({ path: join(harness.workspace, 'mapped.md'), ...details })
      spy.mockRestore()
      expect(await readFile(join(harness.workspace, 'mapped.md'), 'utf8')).toBe('original')
    }
    for (const thrown of [{ code: 42 }, 'plain failure']) {
      const spy = vi.spyOn(harness.ctx.fs, 'writeBytes').mockRejectedValueOnce(thrown)
      const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'mapped.md') }, encoded(new TextEncoder().encode('x')), expected, signal()))
      expect(failure.code).toBe('workspace-file/write-failed')
      spy.mockRestore()
    }
  })
})

describe('workspaceFiles.writeBytes — sandbox policy', () => {
  it('denies a read-only Session and leaves the file unchanged', async () => {
    harness = await openWriteWorkspace('read-only')
    await writeFile(join(harness.workspace, 'readonly.md'), 'original')
    const expected = await versionOf(harness, 'readonly.md')
    const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: join(harness.workspace, 'readonly.md') }, encoded(new TextEncoder().encode('new')), expected, signal()))
    expect(failure.code).toBe('workspace-file/sandbox-denied')
    expect(await readFile(join(harness.workspace, 'readonly.md'), 'utf8')).toBe('original')
  })

  it('denies a write outside the workspace under workspace-write', async () => {
    harness = await openWriteWorkspace('workspace-write')
    const outsidePath = join(harness.outside, 'outside.md')
    await writeFile(outsidePath, 'original')
    const expected = await versionOf(harness, outsidePath)
    const failure = await failureOf(harness.service.writeBytes(harness.scope, { path: outsidePath }, encoded(new TextEncoder().encode('new')), expected, signal()))
    expect(failure.code).toBe('workspace-file/sandbox-denied')
    expect(await readFile(outsidePath, 'utf8')).toBe('original')
  })
})
