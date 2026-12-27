import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { contentDigest } from '../src/canonical-json.ts'
import type { MaterializationBinding } from '../src/materialization.ts'
import {
  observeFileIdentity,
  reconcileMaterializationBindings,
} from '../src/materialization-coordination.ts'
import type { MatterId, OperationId, ResourceId, RevisionId } from '../src/protocol.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

const trigger = vi.hoisted(() => ({ path: '' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    async open(...args: Parameters<typeof actual.open>) {
      const handle = await actual.open(...args)
      if (args[0] !== trigger.path) return handle
      let statCalls = 0
      return new Proxy(handle, {
        get(target, property, receiver) {
          if (property === 'stat') {
            return async () => {
              const stats = await handle.stat({ bigint: true })
              statCalls += 1
              return statCalls === 2 ? { ...stats, mtimeNs: stats.mtimeNs + 1n } : stats
            }
          }
          const value: unknown = Reflect.get(target, property, receiver)
          if (typeof value === 'function') {
            return (...callArgs: unknown[]): unknown => {
              const result: unknown = Reflect.apply(value, target, callArgs)
              return result
            }
          }
          return value
        },
      })
    },
  }
})

const encoder = new TextEncoder()
const roots: string[] = []
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const operationId = brandString<OperationId>('operation_11111111111111111111111111111111')

afterEach(async () => {
  trigger.path = ''
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function workspaceFixture(relativePath: string) {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-materialization-fs-'))
  roots.push(workspace)
  const targetPath = join(workspace, relativePath)
  const bytes = encoder.encode('claims-v1')
  await writeFile(targetPath, bytes)
  const digest = contentDigest(bytes)
  const fileIdentity = await observeFileIdentity(targetPath)
  const binding: MaterializationBinding = {
    schemaVersion: 1,
    matterId,
    resourceId,
    revisionId,
    mediaType: 'text/markdown',
    byteLength: bytes.byteLength,
    snapshotDigest: digest,
    workspaceRoot: resolveWorkspaceRoot(workspace),
    relativePath: 'old.md',
    operationId,
    materializedAt: '2026-12-20T00:00:00.000Z',
    fileIdentity,
  }
  return { workspace, targetPath, binding }
}

describe('materialization continuation re-read failures', () => {
  it('rejects a target that became a non-regular file after the workspace scan', async () => {
    const { workspace, targetPath, binding } = await workspaceFixture('moved.md')
    await expect(reconcileMaterializationBindings({
      workspaceRoot: workspace,
      bindings: [binding],
      states: [{ binding, state: 'missing' }],
      readChange: async (candidate) => {
        if (candidate.relativePath === 'moved.md') {
          await rm(targetPath)
          await mkdir(targetPath)
        }
        return { state: 'unchanged' }
      },
      publishBinding: async () => true,
    })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: '无法重新读取生效候选文件',
    })
    await expect(readdir(workspace)).resolves.toContain('moved.md')
  })

  it('rejects a target whose stat changes while it is reopened for publication', async () => {
    const { workspace, targetPath, binding } = await workspaceFixture('moved.md')
    trigger.path = targetPath
    await expect(reconcileMaterializationBindings({
      workspaceRoot: workspace,
      bindings: [binding],
      states: [{ binding, state: 'missing' }],
      readChange: async () => ({ state: 'unchanged' }),
      publishBinding: async () => true,
    })).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: '无法重新读取生效候选文件',
    })
  })
})
