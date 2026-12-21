import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalDigest, contentDigest, type CandidateId, type MatterId, type OperationId, type ProjectId, type ResourceId, type RevisionId } from '../src/protocol.ts'
import { casePackageSourceDigest } from '../src/local-case-catalog.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import { CaseIndexRebuildLock } from '../src/case-lock.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-catalog-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-catalog-device-'))
  roots.push(workspace, deviceRoot)
  return { workspace, deviceRoot }
}

async function service(deviceRoot: string, workspace: string) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  return context.patentCase
}

const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const resourceId1 = brandString<ResourceId>('resource_11111111111111111111111111111111')
const resourceId2 = brandString<ResourceId>('resource_22222222222222222222222222222222')
const revisionId1 = brandString<RevisionId>('revision_11111111111111111111111111111111')
const revisionId2 = brandString<RevisionId>('revision_22222222222222222222222222222222')
const projectId = brandString<ProjectId>('project_11111111111111111111111111111111')
const candidateId = brandString<CandidateId>('candidate_11111111111111111111111111111111')

let operationSequence = 0
function operation(action: string, baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = []) {
  operationSequence += 1
  return {
    operationId: brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`),
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}`,
    matterId,
    projectId: null,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(kind: string, body: B, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

async function buildIndexedCase(
  patentCase: Context['patentCase'],
  workspace: string,
  capabilities: readonly string[] = [],
) {
  const create = await patentCase.beginOperation(operation('case.create'))
  await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const write = await patentCase.beginOperation(operation('case.write'))
  await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId: resourceId1,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  }))
  await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId: resourceId2,
    scope: 'project',
    projectId,
    domainType: 'patent-drawing',
    operationId: write.context.operationId,
  }))
  const bytes1 = encoder.encode('draft')
  const bytes2 = encoder.encode('figure')
  const digest1 = contentDigest(bytes1)
  const digest2 = contentDigest(bytes2)
  await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes1)
  await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes2)
  const revision1 = record('case.revision', {
    revisionId: revisionId1,
    resourceId: resourceId1,
    parentRevisionIds: [],
    snapshotDigest: digest1,
    mediaType: 'text/markdown',
    byteLength: bytes1.byteLength,
    domainRecordIds: [],
  }, capabilities.length === 0 ? {} : { requires: capabilities })
  const revision2 = record('case.revision', {
    revisionId: revisionId2,
    resourceId: resourceId2,
    parentRevisionIds: [],
    snapshotDigest: digest2,
    mediaType: 'image/svg+xml',
    byteLength: bytes2.byteLength,
    domainRecordIds: [],
  })
  await createCaseHostWriter(patentCase).putCaseRecord(
    write.context,
    workspace,
    revision1,
    capabilities.length === 0 ? {} : { capabilities },
  )
  await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, revision2)

  const candidateOperation = await patentCase.beginOperation(operation('draft.create', [
    { resourceId: resourceId1, revisionId: revisionId1 },
  ]))
  const candidate = record('case.candidate', {
    candidateId,
    operationId: candidateOperation.context.operationId,
    targets: [{ resourceId: resourceId1, baseRevisionId: revisionId1 }],
    artifactDigests: [digest1],
    domainRecordIds: [],
    inputRefs: [],
    restrictionGeneration: 0,
    requestDigest: candidateOperation.context.requestDigest,
  })
  await createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, candidate)

  const commitOperation = await patentCase.beginOperation(operation('case.commit'))
  await createCaseHostWriter(patentCase).publishCaseCommit(commitOperation.context, workspace, record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [],
    revisions: [
      { resourceId: resourceId1, revisionId: revisionId1 },
      { resourceId: resourceId2, revisionId: revisionId2 },
    ],
    recordRefs: [canonicalDigest(revision1), canonicalDigest(revision2)],
    restrictionGeneration: 0,
  }), capabilities.length === 0 ? {} : { capabilities })
}

describe('derived SQLite case catalog', () => {
  it('rebuilds and reads a normalized index without using it as authority', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    await buildIndexedCase(patentCase, workspace)
    expect(await patentCase.readCaseIndex(workspace, matterId)).toBeUndefined()

    const rebuilt = await patentCase.rebuildCaseIndex(workspace, matterId)
    const snapshot = await new LocalCasePackageStore(workspace, deviceRoot).open(matterId).read()
    expect(rebuilt.sourceDigest).toBe(casePackageSourceDigest(snapshot))
    expect(rebuilt.capabilities).toEqual([])
    expect(rebuilt.counts).toEqual({
      records: 7,
      contents: 2,
      commits: 1,
      resources: 2,
      candidates: 1,
      decisions: 0,
    })
    expect(rebuilt.resources).toEqual([
      {
        resourceId: resourceId1,
        domainType: 'patent-writing',
        scope: 'shared',
        projectId: null,
        requiresResolution: false,
        heads: [{ revisionId: revisionId1, snapshotDigest: contentDigest(encoder.encode('draft')), status: 'available' }],
      },
      {
        resourceId: resourceId2,
        domainType: 'patent-drawing',
        scope: 'project',
        projectId,
        requiresResolution: false,
        heads: [{ revisionId: revisionId2, snapshotDigest: contentDigest(encoder.encode('figure')), status: 'available' }],
      },
    ])
    expect(rebuilt.commits).toEqual([expect.objectContaining({ status: 'ready' })])
    expect(rebuilt.candidates).toEqual([expect.objectContaining({
      candidateId,
      availability: 'ready',
      acceptance: 'undecided',
    })])
    expect(rebuilt.contents).toHaveLength(2)
    expect(await patentCase.readCaseIndex(workspace, matterId)).toEqual(rebuilt)
  })

  it('recovers after deleting the database and ignores tampered cache rows for authority', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    await buildIndexedCase(patentCase, workspace)
    const rebuilt = await patentCase.rebuildCaseIndex(workspace, matterId)
    const catalogPath = join(deviceRoot, 'catalog.sqlite')

    await rm(catalogPath)
    expect(await patentCase.readCaseIndex(workspace, matterId)).toBeUndefined()
    const recreated = await patentCase.rebuildCaseIndex(workspace, matterId)
    expect({ ...recreated, refreshedAt: rebuilt.refreshedAt }).toEqual(rebuilt)

    const tampered = new DatabaseSync(catalogPath)
    tampered.prepare('UPDATE case_commits SET status = ?').run('invalid')
    tampered.prepare('DELETE FROM case_resource_heads WHERE resource_id = ?').run(resourceId2)
    tampered.close()
    const cached = await patentCase.readCaseIndex(workspace, matterId)
    expect(cached?.commits).toEqual([expect.objectContaining({ status: 'invalid' })])
    expect(cached?.resources.find(resource => resource.resourceId === resourceId2)?.heads).toEqual([])

    const authoritative = await patentCase.readCaseProjection(workspace, matterId)
    expect(authoritative.commits).toEqual([expect.objectContaining({ status: 'ready' })])
    expect(authoritative.resources.find(resource => resource.resourceId === resourceId2)?.heads).toHaveLength(1)
    const restored = await patentCase.rebuildCaseIndex(workspace, matterId)
    expect(restored.commits).toEqual([expect.objectContaining({ status: 'ready' })])
    expect(restored.resources.find(resource => resource.resourceId === resourceId2)?.heads).toHaveLength(1)

    const invalidRow = new DatabaseSync(catalogPath)
    invalidRow.exec('PRAGMA ignore_check_constraints = ON')
    invalidRow.prepare('UPDATE case_commits SET status = ?').run('bogus')
    invalidRow.close()
    await expect(patentCase.readCaseIndex(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    expect((await patentCase.rebuildCaseIndex(workspace, matterId)).commits[0]?.status).toBe('ready')

    const emptied = new DatabaseSync(catalogPath)
    emptied.exec('DELETE FROM case_snapshots')
    emptied.close()
    expect(await patentCase.readCaseIndex(workspace, matterId)).toBeUndefined()
    await patentCase.rebuildCaseIndex(workspace, matterId)
  })

  it('keys cached projections by capabilities and treats mismatches as absent', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const capabilities = ['future.cap.v1']
    await buildIndexedCase(patentCase, workspace, capabilities)
    const indexed = await patentCase.rebuildCaseIndex(workspace, matterId, { capabilities: [...capabilities, ...capabilities] })
    expect(indexed.capabilities).toEqual(capabilities)
    expect(indexed.commits[0]?.status).toBe('ready')
    expect(await patentCase.readCaseIndex(workspace, matterId)).toBeUndefined()
    expect(await patentCase.readCaseIndex(workspace, matterId, { capabilities: ['future.cap.v2'] })).toBeUndefined()
    expect(await patentCase.readCaseIndex(workspace, matterId, { capabilities })).toEqual(indexed)

    const withoutCapability = await patentCase.rebuildCaseIndex(workspace, matterId)
    expect(withoutCapability.capabilities).toEqual([])
    expect(withoutCapability.commits[0]?.status).toBe('unsupported')
    expect(await patentCase.readCaseIndex(workspace, matterId, { capabilities })).toBeUndefined()
    expect(await patentCase.readCaseIndex(workspace, matterId)).toEqual(withoutCapability)
  })

  it('serializes index rebuilds per matter without taking the package write lock', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    await buildIndexedCase(patentCase, workspace)
    const held = await CaseIndexRebuildLock.acquire(deviceRoot, matterId)
    await expect(patentCase.rebuildCaseIndex(workspace, matterId)).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await held.release()
    expect((await patentCase.rebuildCaseIndex(workspace, matterId)).counts.resources).toBe(2)
  })

  it('includes exact record and object paths in the package source digest', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    await buildIndexedCase(patentCase, workspace)
    const snapshot = await new LocalCasePackageStore(workspace, deviceRoot).open(matterId).read()
    const moved = {
      ...snapshot,
      files: snapshot.files.map((file, index) => index === 0
        ? { ...file, relativePath: `${file.relativePath}.moved` }
        : file),
    }
    expect(casePackageSourceDigest(moved)).not.toBe(casePackageSourceDigest(snapshot))
  })

  it('fails closed on incompatible schema versions and unreadable database files', async () => {
    const versionRoot = await rootsForTest()
    const versionService = await service(versionRoot.deviceRoot, versionRoot.workspace)
    await buildIndexedCase(versionService, versionRoot.workspace)
    const versionDb = new DatabaseSync(join(versionRoot.deviceRoot, 'catalog.sqlite'))
    versionDb.exec('PRAGMA journal_mode = WAL')
    versionDb.exec('PRAGMA user_version = 99')
    versionDb.close()
    await expect(versionService.readCaseIndex(versionRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    await expect(versionService.rebuildCaseIndex(versionRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    const untouched = new DatabaseSync(join(versionRoot.deviceRoot, 'catalog.sqlite'), { readOnly: true })
    expect(untouched.prepare('PRAGMA user_version').get()).toEqual({ user_version: 99 })
    expect(untouched.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    expect(untouched.prepare("SELECT name FROM sqlite_master WHERE name = 'case_snapshots'").get()).toBeUndefined()
    untouched.close()

    const corruptRoot = await rootsForTest()
    await writeFile(join(corruptRoot.deviceRoot, 'catalog.sqlite'), 'not a sqlite database')
    const corruptService = await service(corruptRoot.deviceRoot, corruptRoot.workspace)
    await expect(corruptService.readCaseIndex(corruptRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

    const legacyRoot = await rootsForTest()
    const legacyService = await service(legacyRoot.deviceRoot, legacyRoot.workspace)
    await buildIndexedCase(legacyService, legacyRoot.workspace)
    const legacyDb = new DatabaseSync(join(legacyRoot.deviceRoot, 'catalog.sqlite'))
    legacyDb.exec('PRAGMA user_version = 1')
    legacyDb.close()
    expect(await legacyService.readCaseIndex(legacyRoot.workspace, matterId)).toBeUndefined()
    expect((await legacyService.rebuildCaseIndex(legacyRoot.workspace, matterId)).capabilities).toEqual([])
    const migrated = new DatabaseSync(join(legacyRoot.deviceRoot, 'catalog.sqlite'), { readOnly: true })
    expect(migrated.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 })
    migrated.close()
  })

  it.skipIf(process.platform === 'win32')('wraps catalog path filesystem failures as service errors', async () => {
    const loopRoot = await rootsForTest()
    const loopService = await service(loopRoot.deviceRoot, loopRoot.workspace)
    await buildIndexedCase(loopService, loopRoot.workspace)
    await symlink('catalog.sqlite', join(loopRoot.deviceRoot, 'catalog.sqlite'))
    await expect(loopService.readCaseIndex(loopRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

    const directoryRoot = await rootsForTest()
    await mkdir(join(directoryRoot.deviceRoot, 'catalog.sqlite'))
    const directoryService = await service(directoryRoot.deviceRoot, directoryRoot.workspace)
    await expect(directoryService.readCaseIndex(directoryRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await buildIndexedCase(directoryService, directoryRoot.workspace)
    await expect(directoryService.rebuildCaseIndex(directoryRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })
})
