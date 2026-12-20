import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, {
  canonicalDigest,
  contentDigest,
  type CandidateId,
  type MatterId,
  type OperationId,
  type ProjectId,
  type ResourceId,
  type RevisionId,
} from '../src/index.ts'
import { casePackageSourceDigest } from '../src/local-case-catalog.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'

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

function record<B extends Record<string, unknown>>(kind: string, body: B) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body }
}

async function buildIndexedCase(patentCase: Context['patentCase'], workspace: string) {
  const create = await patentCase.beginOperation(operation('case.create'))
  await patentCase.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const write = await patentCase.beginOperation(operation('case.write'))
  await patentCase.putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId: resourceId1,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  }))
  await patentCase.putCaseRecord(write.context, workspace, record('case.resource', {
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
  await patentCase.putCaseObject(write.context, workspace, bytes1)
  await patentCase.putCaseObject(write.context, workspace, bytes2)
  const revision1 = record('case.revision', {
    revisionId: revisionId1,
    resourceId: resourceId1,
    parentRevisionIds: [],
    snapshotDigest: digest1,
    mediaType: 'text/markdown',
    byteLength: bytes1.byteLength,
    domainRecordIds: [],
  })
  const revision2 = record('case.revision', {
    revisionId: revisionId2,
    resourceId: resourceId2,
    parentRevisionIds: [],
    snapshotDigest: digest2,
    mediaType: 'image/svg+xml',
    byteLength: bytes2.byteLength,
    domainRecordIds: [],
  })
  await patentCase.putCaseRecord(write.context, workspace, revision1)
  await patentCase.putCaseRecord(write.context, workspace, revision2)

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
  await patentCase.putCaseRecord(candidateOperation.context, workspace, candidate)

  const commitOperation = await patentCase.beginOperation(operation('case.commit'))
  await patentCase.publishCaseCommit(commitOperation.context, workspace, record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [],
    revisions: [
      { resourceId: resourceId1, revisionId: revisionId1 },
      { resourceId: resourceId2, revisionId: revisionId2 },
    ],
    recordRefs: [canonicalDigest(revision1), canonicalDigest(revision2)],
    restrictionGeneration: 0,
  }))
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
  })

  it('fails closed on incompatible schema versions and unreadable database files', async () => {
    const versionRoot = await rootsForTest()
    const versionService = await service(versionRoot.deviceRoot, versionRoot.workspace)
    const versionDb = new DatabaseSync(join(versionRoot.deviceRoot, 'catalog.sqlite'))
    versionDb.exec('PRAGMA user_version = 99')
    versionDb.close()
    await expect(versionService.readCaseIndex(versionRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })

    const corruptRoot = await rootsForTest()
    await writeFile(join(corruptRoot.deviceRoot, 'catalog.sqlite'), 'not a sqlite database')
    const corruptService = await service(corruptRoot.deviceRoot, corruptRoot.workspace)
    await expect(corruptService.readCaseIndex(corruptRoot.workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })
})
