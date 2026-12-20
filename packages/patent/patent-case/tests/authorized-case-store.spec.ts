import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, { canonicalDigest, canonicalizeJson, contentDigest, type MatterId } from '../src/index.ts'
import { CasePackageWriteLock } from '../src/case-lock.ts'

const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-authorized-workspace-'))
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'dsh-case-unauthorized-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-authorized-device-'))
  roots.push(workspace, otherWorkspace, deviceRoot)
  return { workspace, otherWorkspace, deviceRoot }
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

function record<B extends Record<string, unknown>>(kind: string, body: B) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body }
}

function operation(operationId: string, restrictionGeneration = 0) {
  return {
    operationId,
    requestDigest: `sha256:${'a'.repeat(64)}`,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration,
    action: 'case.write',
  }
}

describe('authorized case package operations', () => {
  it('binds package writes to configured workspaces and host-minted operation contexts', async () => {
    const { workspace, otherWorkspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    const bootstrap = record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    })
    expect(await patentCase.initializeCasePackage(create.context, workspace, bootstrap)).toEqual({
      status: 'written',
      digest: canonicalDigest(bootstrap),
    })
    await expect(patentCase.initializeCasePackage(create.context, otherWorkspace, bootstrap))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(patentCase.readCaseProjection(otherWorkspace, matterId)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(patentCase.initializeCasePackage(
      create.context,
      workspace,
      record('case.bootstrap', { matterId, source: { kind: 'new' }, operationId: operation('operation_99999999999999999999999999999999').operationId }),
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.initializeCasePackage(create.context, workspace, record('case.resource', {})))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.putCaseObject(create.context, workspace, 'not bytes'))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('publishes authorized objects, records and commits and verifies results against the package', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await patentCase.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))

    const write = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    const resource = record('case.resource', {
      resourceId: 'resource_11111111111111111111111111111111',
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: write.context.operationId,
    })
    await expect(patentCase.putCaseRecord(create.context, workspace, resource)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await patentCase.putCaseRecord(write.context, workspace, resource)
    const bytes = new TextEncoder().encode('claims')
    const digest = contentDigest(bytes)
    const revision = record('case.revision', {
      revisionId: 'revision_11111111111111111111111111111111',
      resourceId: 'resource_11111111111111111111111111111111',
      parentRevisionIds: [],
      snapshotDigest: digest,
      mediaType: 'text/plain',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    })
    await patentCase.putCaseRecord(write.context, workspace, revision)
    await patentCase.putCaseRecord(write.context, workspace, record('case.validation', {
      validationId: 'validation_11111111111111111111111111111111',
      capability: 'patent-writing-check',
      implementationVersion: '1',
      ruleVersion: '1',
      inputRefs: [],
      outputDigests: [],
      outcome: 'passed',
      conditions: [],
      restrictionGeneration: 0,
    }))
    await patentCase.putCaseRecord(write.context, workspace, record('patent.writing.analysis', { ok: true }))
    expect((await patentCase.putCaseObject(write.context, workspace, bytes)).status).toBe('written')

    const commit = record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: 'resource_11111111111111111111111111111111', revisionId: 'revision_11111111111111111111111111111111' }],
      recordRefs: [canonicalDigest(revision)],
      restrictionGeneration: 0,
    })
    const commitDigest = canonicalDigest(commit)
    await expect(patentCase.recordCaseOperationResult(write.context, workspace, { kind: 'commit', recordId: commitDigest }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(patentCase.publishCaseCommit(create.context, workspace, commit)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.publishCaseCommit(write.context, workspace, {
      ...commit, body: { ...commit.body, restrictionGeneration: 1 },
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await patentCase.publishCaseCommit(write.context, workspace, commit)).toEqual({
      status: 'written', digest: commitDigest,
    })
    expect(await patentCase.publishCaseCommit(write.context, workspace, commit)).toEqual({
      status: 'existing', digest: commitDigest,
    })
    await expect(patentCase.publishCaseCommit(write.context, workspace, {
      ...commit, createdAt: '2026-12-21T00:00:00.000Z',
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    const projection = await patentCase.readCaseProjection(workspace, matterId)
    expect(projection.commits).toEqual([{ recordId: commitDigest, status: 'ready', issues: [] }])

    expect(await patentCase.recordCaseOperationResult(write.context, workspace, { kind: 'commit', recordId: commitDigest }))
      .toEqual({ status: 'replayed', result: { kind: 'commit', recordId: commitDigest } })
    expect(await patentCase.readOperationResult(write.context)).toEqual({ kind: 'commit', recordId: commitDigest })

    const commitPath = join(workspace, '_patent-case', 'packages', matterId, 'commits', `${commitDigest.slice(7)}.json`)
    await rm(commitPath)
    expect(await patentCase.publishCaseCommit(write.context, workspace, commit)).toEqual({
      status: 'written', digest: commitDigest,
    })

    const held = await CasePackageWriteLock.acquire(deviceRoot, matterId)
    await expect(patentCase.publishCaseCommit(write.context, workspace, commit)).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await held.release()

    const candidateOperation = await patentCase.beginOperation(operation('operation_33333333333333333333333333333333'))
    const candidate = record('case.candidate', {
      candidateId: 'candidate_11111111111111111111111111111111',
      operationId: candidateOperation.context.operationId,
      targets: [{ resourceId: 'resource_11111111111111111111111111111111', baseRevisionId: 'revision_11111111111111111111111111111111' }],
      artifactDigests: [digest],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: digest,
    })
    const candidateDigest = canonicalDigest(candidate)
    await expect(patentCase.recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'commit', recordId: commitDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await patentCase.putCaseRecord(candidateOperation.context, workspace, candidate)
    await expect(patentCase.recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'commit', recordId: candidateDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await patentCase.recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'candidate', recordId: candidateDigest,
    })).toEqual({
      status: 'recorded', result: { kind: 'candidate', recordId: candidateDigest },
    })
    await expect(patentCase.recordCaseOperationResult(write.context, workspace, {
      kind: 'candidate', recordId: candidateDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const candidateCommit = {
      ...commit, body: { ...commit.body, operationId: candidateOperation.context.operationId },
    }
    await expect(patentCase.publishCaseCommit(candidateOperation.context, workspace, candidateCommit))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    expect(await readdir(join(workspace, '_patent-case', 'packages', matterId, 'commits')))
      .toEqual([`${commitDigest.slice(7)}.json`])
  })

  it('refuses to record a commit whose package projection is not ready', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await patentCase.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))
    const write = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    await patentCase.putCaseRecord(write.context, workspace, record('case.resource', {
      resourceId: 'resource_11111111111111111111111111111111',
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: write.context.operationId,
    }))
    const incomplete = await patentCase.beginOperation(operation('operation_33333333333333333333333333333333'))
    const incompleteCommit = record('case.commit', {
      operationId: incomplete.context.operationId,
      parentCommitIds: [`sha256:${'e'.repeat(64)}`],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    })
    const digest = canonicalDigest(incompleteCommit)
    const commitsRoot = join(workspace, '_patent-case', 'packages', matterId, 'commits')
    await mkdir(commitsRoot, { recursive: true })
    await writeFile(
      join(commitsRoot, `${digest.slice(7)}.json`),
      canonicalizeJson(incompleteCommit),
    )
    await expect(patentCase.recordCaseOperationResult(incomplete.context, workspace, {
      kind: 'commit', recordId: digest,
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })
})
