/** Workspace byte writes traverse Gateway lookup and Connection's binary RPC request path. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeEach, afterEach, expect, it } from 'vitest'
import SessionStore from '@deepseek-ai/dsh-session-store'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { createWebConnectionRpc } from '@deepseek-ai/dsh-client-connection/src/client/rpc.ts'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import WorkspaceFiles from '../src/index.ts'
import { openWorkspace, type Harness } from './harness.ts'

let harness: Harness
let rpc: ReturnType<typeof createWebConnectionRpc>

beforeEach(async () => {
  harness = await openWorkspace('dsh-workspace-write-rpc-')
  const ctx = harness.ctx
  await ctx.plugin(SessionStore)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGateway)
  await ctx.plugin((scope) => { new ConnectionAuthentication(scope); new HostConnectionService(scope, []) })
  await ctx.plugin(WorkspaceFiles, {
    maxBytes: 8,
    maxFileBytes: 4,
    maxWriteBytes: 8,
    maxLines: 100,
    maxEntries: 100,
    search: { maxResults: 100, maxEntries: 1000, graceMs: 3000, timeoutMs: 30000, stderrMaxBytes: 65536 },
  })
  await createLiveSession(ctx, { id: harness.scope.sessionId, meta: { cwd: harness.workspace, origin: 'subagent' } })
  const connection = ctx.get('connection') as HostConnectionService
  const handler = connection.createSharedFetchHandler('/api')
  rpc = createWebConnectionRpc(async (path, init) => handler.fetch(new Request(new URL(path, 'http://host'), init), connection.browserPeer))
})

afterEach(async () => {
  await harness.ctx.fiber.dispose()
  await harness.dispose()
})

function write(path: string, data: Uint8Array, expectedVersion: string) {
  return rpc.call('/api', 'workspaceFiles/writeBytes', {
    args: {
      workspaceFileScopeId: harness.scope.sessionId, location: { path: join(harness.workspace, path) },
      dataBase64: Buffer.from(data).toString('base64'), expectedVersion,
    },
  }, new AbortController().signal)
}

it('replaces bytes through the ordinary Remote endpoint and returns the new version', async () => {
  await writeFile(join(harness.workspace, 'note.md'), 'old')
  const before = await rpc.call('/api', 'workspaceFiles/stat', {
    args: { workspaceFileScopeId: harness.scope.sessionId, location: { path: join(harness.workspace, 'note.md') } },
  }, new AbortController().signal) as { ok: true; value: { version: string } }
  const data = new Uint8Array([0x23, 0x20, 0x0d, 0x0a, 0xff])
  const result = await write('note.md', data, before.value.version) as { ok: true; value: { version: string; bytes: number; absolutePath: string } }
  expect(result.ok).toBe(true)
  expect(result.value.bytes).toBe(5)
  expect(result.value.version).not.toBe(before.value.version)
  expect(result.value.absolutePath.endsWith('note.md')).toBe(true)
})

it('returns the declared wire codes for stale versions, oversized writes, and malformed base64', async () => {
  await writeFile(join(harness.workspace, 'conflict.md'), 'old')
  const stale = await write('conflict.md', new Uint8Array([1]), 'stale-version') as { ok: false; error: { code: string; details: unknown } }
  expect(stale).toMatchObject({ ok: false, error: { code: 'workspace-file/conflict', details: { path: join(harness.workspace, 'conflict.md') } } })
  const largeDecoded = await write('conflict.md', new Uint8Array(9), 'any') as { ok: false; error: { code: string; details: unknown } }
  expect(largeDecoded).toMatchObject({ ok: false, error: { code: 'workspace-file/too-large', details: { path: join(harness.workspace, 'conflict.md'), limit: 8 } } })
  const largeEncoded = await write('conflict.md', new Uint8Array(16), 'any') as { ok: false; error: { code: string; details: unknown } }
  expect(largeEncoded).toMatchObject({ ok: false, error: { code: 'workspace-file/too-large', details: { path: join(harness.workspace, 'conflict.md'), limit: 8 } } })
  const malformed = await rpc.call('/api', 'workspaceFiles/writeBytes', {
    args: {
      workspaceFileScopeId: harness.scope.sessionId, location: { path: join(harness.workspace, 'conflict.md') },
      dataBase64: 'not base64!!', expectedVersion: 'any',
    },
  }, new AbortController().signal) as { ok: false; error: { code: string } }
  expect(malformed).toMatchObject({ ok: false, error: { code: 'gateway/bad-request' } })
})
