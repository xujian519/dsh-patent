import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalDigest,
  contentDigest,
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '../src/protocol.ts'
import { verifyCaseBackup } from '../src/case-backup.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

const ioHooks = vi.hoisted(() => ({
  onRename: null as null | (() => Promise<void>),
  onRm: null as null | ((path: unknown) => Promise<void> | undefined),
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (ioHooks.onRename !== null) return ioHooks.onRename()
      return actual.rename(...args)
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      const override = ioHooks.onRm?.(args[0])
      if (override !== undefined) return override
      return actual.rm(...args)
    },
  }
})

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  ioHooks.onRename = null
  ioHooks.onRm = null
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const receiverRevisionId = brandString<RevisionId>('revision_22222222222222222222222222222222')
const sourceProducer = {
  kind: 'service',
  id: 'patent-case-test',
  version: '1',
  actorName: 'Source User',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_11111111111111111111111111111111',
} as const

let operationSequence = 0
function operation(action: string) {
  operationSequence += 1
  return {
    operationId: brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`),
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}` as Digest,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(kind: string, body: B, producer: Record<string, unknown> = sourceProducer) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-21T00:00:00.000Z', producer, body }
}

async function service(deviceRoot: string, workspace: string, exportRoots?: string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, {
    deviceRoot,
    workspaces: [workspace],
    ...(exportRoots === undefined ? {} : { exportRoots }),
  })
  return context.patentCase
}

async function prepareReturnedPackage() {
  const workspaceA = await mkdtemp(join(tmpdir(), 'dsh-case-exchange-io-a-'))
  const workspaceB = await mkdtemp(join(tmpdir(), 'dsh-case-exchange-io-b-'))
  const deviceRootA = await mkdtemp(join(tmpdir(), 'dsh-case-exchange-io-da-'))
  const deviceRootB = await mkdtemp(join(tmpdir(), 'dsh-case-exchange-io-db-'))
  const support = await mkdtemp(join(tmpdir(), 'dsh-case-exchange-io-support-'))
  roots.push(workspaceA, workspaceB, deviceRootA, deviceRootB, support)
  const sourceCase = await service(deviceRootA, workspaceA, [support])
  const receiverCase = await service(deviceRootB, workspaceB, [support])
  const create = await sourceCase.beginOperation(operation('case.create'))
  const sourceWriter = createCaseHostWriter(sourceCase)
  const receiverWriter = createCaseHostWriter(receiverCase)
  await sourceWriter.initializeCasePackage(create.context, workspaceA, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const write = await sourceCase.beginOperation(operation('case.write'))
  await sourceWriter.putCaseRecord(write.context, workspaceA, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  }))
  const bytes = encoder.encode('exchange io fixture')
  const digest = contentDigest(bytes)
  const revision = record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: digest,
    mediaType: 'text/plain',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  })
  await sourceWriter.putCaseRecord(write.context, workspaceA, revision)
  await sourceWriter.putCaseObject(write.context, workspaceA, bytes)
  const commit = await sourceWriter.publishCaseCommit(write.context, workspaceA, record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [canonicalDigest(revision)],
    restrictionGeneration: 0,
  }))

  const handoff = join(support, 'handoff')
  await sourceCase.exportCasePackage(workspaceA, matterId, handoff)
  await receiverCase.receiveCaseExchange(handoff, workspaceB)
  const branch = await receiverCase.beginOperation({
    ...operation('case.write'),
    baseRevisions: [{ resourceId, revisionId }],
  })
  const branchBytes = encoder.encode('returned exchange branch')
  const branchRevision = record('case.revision', {
    revisionId: receiverRevisionId,
    resourceId,
    parentRevisionIds: [revisionId],
    snapshotDigest: contentDigest(branchBytes),
    mediaType: 'text/plain',
    byteLength: branchBytes.byteLength,
    domainRecordIds: [],
  }, {
    kind: 'service',
    id: 'local-test',
    version: '1',
    actorName: 'Local User',
    actorId: branch.context.principal.actorId,
    deviceId: branch.context.principal.deviceId,
  })
  await receiverWriter.putCaseRecord(branch.context, workspaceB, branchRevision)
  await receiverWriter.putCaseObject(branch.context, workspaceB, branchBytes)
  await receiverWriter.publishCaseCommit(branch.context, workspaceB, record('case.commit', {
    operationId: branch.context.operationId,
    parentCommitIds: [commit.digest],
    revisions: [{ resourceId, revisionId: receiverRevisionId }],
    recordRefs: [canonicalDigest(branchRevision)],
    restrictionGeneration: 0,
  }, {
    kind: 'service',
    id: 'local-test',
    version: '1',
    actorName: 'Local User',
    actorId: branch.context.principal.actorId,
    deviceId: branch.context.principal.deviceId,
  }))
  const returned = join(support, 'returned')
  const exported = await receiverCase.exportCasePackage(workspaceB, matterId, returned)
  const reviewRoot = join(
    resolveWorkspaceRoot(workspaceA),
    '_patent-case',
    'exchanges',
    `${matterId}-${exported.manifest.sourceDigest.slice('sha256:'.length)}`,
  )
  return { sourceCase, workspaceA, returned, exported, reviewRoot }
}

describe('case exchange write races', () => {
  it('accepts a raced identical review copy and tolerates temporary cleanup failure', async () => {
    const { sourceCase, workspaceA, returned, exported, reviewRoot } = await prepareReturnedPackage()
    ioHooks.onRename = async () => {
      await cp(returned, reviewRoot, { recursive: true })
      throw Object.assign(new Error('review directory raced'), { code: 'EEXIST' })
    }
    ioHooks.onRm = (path) => {
      const parts = String(path).replaceAll('\\', '/').split('/')
      const stagingIndex = parts.findIndex(part => part.startsWith('.staging-'))
      if (stagingIndex > 0 && stagingIndex === parts.length - 1 && parts[stagingIndex - 1] === 'exchanges') {
        return Promise.reject(Object.assign(new Error('temporary cleanup denied'), { code: 'EACCES' }))
      }
      return undefined
    }
    const result = await sourceCase.receiveCaseExchange(returned, workspaceA)
    ioHooks.onRename = null
    ioHooks.onRm = null
    expect(result).toMatchObject({ status: 'quarantined', reviewRoot })
    expect((await verifyCaseBackup(reviewRoot)).sourceDigest).toBe(exported.manifest.sourceDigest)
  })

  it('rejects a raced review directory holding different content with RESTORE_CONFLICT', async () => {
    const { sourceCase, workspaceA, returned, reviewRoot } = await prepareReturnedPackage()
    ioHooks.onRename = async () => {
      await mkdir(reviewRoot, { recursive: true })
      await writeFile(join(reviewRoot, 'occupied'), 'different content')
      throw Object.assign(new Error('review directory raced'), { code: 'ENOTEMPTY' })
    }
    await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
      .rejects.toMatchObject({ code: 'RESTORE_CONFLICT' })
    ioHooks.onRename = null
    expect(await readFile(join(reviewRoot, 'occupied'), 'utf8')).toBe('different content')
  })

  it('reports other pending-review publication failures as service unavailable', async () => {
    const { sourceCase, workspaceA, returned } = await prepareReturnedPackage()
    ioHooks.onRename = async () => {
      throw Object.assign(new Error('rename unavailable'), { code: 'ENOENT' })
    }
    await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })
})
