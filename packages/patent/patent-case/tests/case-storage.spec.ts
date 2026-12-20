import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  contentDigest,
  type ClearingBody,
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '../src/protocol.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []
const createdAt = '2026-12-20T00:00:00.000Z'
const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-storage-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-storage-device-'))
  roots.push(workspace, deviceRoot)
  return { workspace, deviceRoot }
}

async function service(deviceRoot: string, workspace: string): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  return context
}

async function put(root: string, relativePath: string, content: string): Promise<void> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
}

async function snapshotTree(root: string): Promise<string[]> {
  const entries: string[] = []
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((left, right) => left.name.localeCompare(right.name))) {
      const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        entries.push(`dir:${relativePath}`)
        await walk(join(current, entry.name), relativePath)
      } else {
        entries.push(`file:${relativePath}:${(await readFile(join(current, entry.name))).toString('base64')}`)
      }
    }
  }
  await walk(root, '')
  return entries
}

function record<B extends object>(kind: string, body: B, requires?: readonly string[]) {
  return {
    schemaVersion: 1,
    kind,
    createdAt,
    producer,
    ...(requires === undefined ? {} : { requires }),
    body,
  }
}

describe('case storage statistics', () => {
  it('reports file, byte, and content-reference totals without modifying the package', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    const patentCase = context.patentCase
    const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
    const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
    const create = await patentCase.beginOperation({
      operationId: brandString<OperationId>('operation_11111111111111111111111111111111'),
      requestDigest: `sha256:${'1'.repeat(64)}` as Digest,
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.create',
    })
    const host = createCaseHostWriter(patentCase)
    await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    }))
    const write = await patentCase.beginOperation({
      operationId: brandString<OperationId>('operation_22222222222222222222222222222222'),
      requestDigest: `sha256:${'2'.repeat(64)}` as Digest,
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.write',
    })
    const availableBytes = encoder.encode('available-bytes')
    const waitingBytes = encoder.encode('waiting-unwritten')
    const corruptBytes = encoder.encode('corrupt-original')
    const corruptReplacement = encoder.encode('corrupt-changed!')
    const clearedBytes = encoder.encode('cleared-bytes')
    const orphanBytes = encoder.encode('orphan-bytes')
    const availableDigest = contentDigest(availableBytes)
    const waitingDigest = contentDigest(waitingBytes)
    const corruptDigest = contentDigest(corruptBytes)
    const clearedDigest = contentDigest(clearedBytes)
    const orphanDigest = contentDigest(orphanBytes)
    for (const bytes of [availableBytes, corruptBytes, clearedBytes, orphanBytes]) {
      await host.putCaseObject(write.context, workspace, bytes)
    }
    const resource = await host.putCaseRecord(write.context, workspace, record('case.resource', {
      resourceId,
      scope: 'shared',
      domainType: 'test.content',
      operationId: write.context.operationId,
    }))
    const revisions = [
      { digest: availableDigest, byteLength: availableBytes.byteLength },
      { digest: waitingDigest, byteLength: waitingBytes.byteLength },
      { digest: corruptDigest, byteLength: corruptBytes.byteLength },
    ]
    const revisionRefs: Array<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId; readonly digest: Digest }> = []
    for (const [index, item] of revisions.entries()) {
      const revisionId = brandString<RevisionId>(`revision_${String(index + 1).repeat(32)}`)
      const written = await host.putCaseRecord(write.context, workspace, record('case.revision', {
        revisionId,
        resourceId,
        parentRevisionIds: [],
        snapshotDigest: item.digest,
        mediaType: 'text/plain',
        byteLength: item.byteLength,
        domainRecordIds: [],
      }))
      revisionRefs.push({ resourceId, revisionId, digest: written.digest })
    }
    const clearingBody: ClearingBody = {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId: write.context.operationId,
      objectDigests: [clearedDigest],
      reason: 'test clearing',
      effectiveAt: createdAt,
      authorizedBy: 'test-user',
    }
    await host.putCaseRecord(write.context, workspace, record('case.clearing', clearingBody))
    const availableRevision = revisionRefs[0] as (typeof revisionRefs)[number]
    await host.publishCaseCommit(write.context, workspace, record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: availableRevision.resourceId, revisionId: availableRevision.revisionId }],
      recordRefs: [resource.digest, availableRevision.digest],
      restrictionGeneration: 0,
    }))
    const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
    const corruptHex = corruptDigest.slice('sha256:'.length)
    await writeFile(
      join(packageRoot, 'objects', 'sha256', corruptHex.slice(0, 2), corruptHex.slice(2)),
      corruptReplacement,
    )
    const before = await snapshotTree(packageRoot)

    const stats = await patentCase.readCaseStorageStats(workspace, matterId)

    expect(stats).toEqual({
      matterId,
      files: { total: 11, bootstraps: 1, records: 5, commits: 1, objects: 4, unexpected: 0 },
      bytes: {
        total: stats.bytes.bootstraps + stats.bytes.records + stats.bytes.commits + stats.bytes.objects,
        bootstraps: stats.bytes.bootstraps,
        records: stats.bytes.records,
        commits: stats.bytes.commits,
        objects: availableBytes.byteLength + corruptReplacement.byteLength
          + clearedBytes.byteLength + orphanBytes.byteLength,
      },
      records: { valid: 7, unsupported: 0, invalid: 0 },
      objects: {
        referenced: 4,
        available: 1,
        waiting: 1,
        corrupt: 1,
        cleared: 1,
        storedReferenced: 3,
        storedUnreferenced: 1,
        storedUnreferencedBytes: orphanBytes.byteLength,
        storedCorruptBytes: corruptReplacement.byteLength,
        storedClearedBytes: clearedBytes.byteLength,
        unreferencedDigests: [orphanDigest],
      },
    })
    expect(stats.bytes.bootstraps).toBeGreaterThan(0)
    expect(stats.bytes.records).toBeGreaterThan(0)
    expect(stats.bytes.commits).toBeGreaterThan(0)
    expect(await snapshotTree(packageRoot)).toEqual(before)
  })

  it('counts invalid, unsupported, and unexpected entries according to the caller capabilities', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, workspace)
    const patentCase = context.patentCase
    const matterId = brandString<MatterId>('matter_22222222222222222222222222222222')
    const create = await patentCase.beginOperation({
      operationId: brandString<OperationId>('operation_33333333333333333333333333333333'),
      requestDigest: `sha256:${'3'.repeat(64)}` as Digest,
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.create',
    })
    const host = createCaseHostWriter(patentCase)
    await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    }))
    const write = await patentCase.beginOperation({
      operationId: brandString<OperationId>('operation_44444444444444444444444444444444'),
      requestDigest: `sha256:${'4'.repeat(64)}` as Digest,
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.write',
    })
    const futureRecord = record('future.domain.data', { value: 'future' }, ['future-capability'])
    await host.putCaseRecord(write.context, workspace, futureRecord, { capabilities: ['future-capability'] })
    const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
    await put(packageRoot, `records/invalid.domain.data/${'a'.repeat(64)}.json`, '{broken')
    await put(packageRoot, 'unexpected.txt', 'not part of the package')
    const before = await snapshotTree(packageRoot)

    const withoutCapability = await patentCase.readCaseStorageStats(workspace, matterId)
    const withCapability = await patentCase.readCaseStorageStats(workspace, matterId, {
      capabilities: ['future-capability'],
    })

    expect(withoutCapability.files.unexpected).toBe(1)
    expect(withoutCapability.records).toEqual({ valid: 1, unsupported: 1, invalid: 1 })
    expect(withCapability.records).toEqual({ valid: 2, unsupported: 0, invalid: 1 })
    expect(withoutCapability.bytes.total).toBe(
      withoutCapability.bytes.bootstraps
      + withoutCapability.bytes.records
      + withoutCapability.bytes.commits
      + withoutCapability.bytes.objects,
    )
    expect(withoutCapability.objects).toEqual({
      referenced: 0,
      available: 0,
      waiting: 0,
      corrupt: 0,
      cleared: 0,
      storedReferenced: 0,
      storedUnreferenced: 0,
      storedUnreferencedBytes: 0,
      storedCorruptBytes: 0,
      storedClearedBytes: 0,
      unreferencedDigests: [],
    })
    expect(await snapshotTree(packageRoot)).toEqual(before)
  })
})
