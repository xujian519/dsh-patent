import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import {
  canonicalDigest, canonicalizeJson, contentDigest, type MatterId } from '../src/protocol.ts'
import { createCaseHostWriter } from '../src/host.ts'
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

async function service(deviceRoot: string, workspace: string | readonly string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, {
    deviceRoot,
    workspaces: typeof workspace === 'string' ? [workspace] : [...workspace],
  })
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
const otherMatterId = brandString<MatterId>('matter_22222222222222222222222222222222')

function record<B extends Record<string, unknown>>(kind: string, body: B) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body }
}

function operation(operationId: string, restrictionGeneration = 0, matter: MatterId = matterId) {
  return {
    operationId,
    requestDigest: `sha256:${'a'.repeat(64)}`,
    matterId: matter,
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
    expect(await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, bootstrap)).toEqual({
      status: 'written',
      digest: canonicalDigest(bootstrap),
    })
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(create.context, otherWorkspace, bootstrap))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(patentCase.readCaseProjection(otherWorkspace, matterId)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(
      create.context,
      workspace,
      record('case.bootstrap', { matterId, source: { kind: 'new' }, operationId: operation('operation_99999999999999999999999999999999').operationId }),
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.resource', {})))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).putCaseObject(create.context, workspace, 'not bytes'))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('publishes authorized objects, records and commits and verifies results against the package', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))

    const write = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    const resource = record('case.resource', {
      resourceId: 'resource_11111111111111111111111111111111',
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: write.context.operationId,
    })
    await expect(createCaseHostWriter(patentCase).putCaseRecord(create.context, workspace, resource)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, resource)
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
    await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, revision)
    const validationBody = {
      validationId: 'validation_11111111111111111111111111111111',
      capability: 'patent-writing-check',
      implementationVersion: '1',
      ruleVersion: '1',
      inputRefs: [],
      outputDigests: [],
      outcome: 'passed',
      conditions: [],
      restrictionGeneration: 0,
    }
    const firstValidation = await createCaseHostWriter(patentCase).putCaseRecord(
      write.context,
      workspace,
      record('case.validation', validationBody),
    )
    expect(firstValidation.status).toBe('written')
    await expect(createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, {
      ...record('case.validation', validationBody),
      createdAt: '2026-12-21T00:00:00.000Z',
    })).resolves.toEqual({ status: 'existing', digest: firstValidation.digest })
    await expect(createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.validation', {
      ...validationBody,
      outcome: 'failed',
    }))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.validation', {
      ...validationBody,
      validationId: 'validation_22222222222222222222222222222222',
    }))
    await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('patent.writing.analysis', { ok: true }))
    expect((await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes)).status).toBe('written')

    const commit = record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: 'resource_11111111111111111111111111111111', revisionId: 'revision_11111111111111111111111111111111' }],
      recordRefs: [canonicalDigest(revision)],
      restrictionGeneration: 0,
    })
    const commitDigest = canonicalDigest(commit)
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, workspace, { kind: 'commit', recordId: commitDigest }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(createCaseHostWriter(patentCase).publishCaseCommit(create.context, workspace, commit)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, {
      ...commit, body: { ...commit.body, restrictionGeneration: 1 },
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, commit)).toEqual({
      status: 'written', digest: commitDigest,
    })
    expect(await createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, commit)).toEqual({
      status: 'existing', digest: commitDigest,
    })
    await expect(createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, {
      ...commit, createdAt: '2026-12-21T00:00:00.000Z',
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    const projection = await patentCase.readCaseProjection(workspace, matterId)
    expect(projection.commits).toEqual([{ recordId: commitDigest, status: 'ready', issues: [] }])

    expect(await createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, workspace, { kind: 'commit', recordId: commitDigest }))
      .toEqual({ status: 'replayed', result: { kind: 'commit', recordId: commitDigest } })
    expect(await patentCase.readOperationResult(write.context)).toEqual({ kind: 'commit', recordId: commitDigest })

    const commitPath = join(workspace, '_patent-case', 'packages', matterId, 'commits', `${commitDigest.slice(7)}.json`)
    await rm(commitPath)
    expect(await createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, commit)).toEqual({
      status: 'written', digest: commitDigest,
    })

    const held = await CasePackageWriteLock.acquire(deviceRoot, matterId)
    await expect(createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, commit)).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await held.release()

    const candidateOperation = await patentCase.beginOperation({
      ...operation('operation_33333333333333333333333333333333'),
      baseRevisions: [{
        resourceId: 'resource_11111111111111111111111111111111',
        revisionId: 'revision_11111111111111111111111111111111',
      }],
    })
    const candidate = record('case.candidate', {
      candidateId: 'candidate_11111111111111111111111111111111',
      operationId: candidateOperation.context.operationId,
      targets: [{ resourceId: 'resource_11111111111111111111111111111111', baseRevisionId: 'revision_11111111111111111111111111111111' }],
      artifactDigests: [digest],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: candidateOperation.context.requestDigest,
    })
    const candidateDigest = canonicalDigest(candidate)
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'commit', recordId: commitDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, candidate)
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'commit', recordId: candidateDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await createCaseHostWriter(patentCase).recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'candidate', recordId: candidateDigest,
    })).toEqual({
      status: 'recorded', result: { kind: 'candidate', recordId: candidateDigest },
    })
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, workspace, {
      kind: 'candidate', recordId: candidateDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const candidateCommit = {
      ...commit, body: { ...commit.body, operationId: candidateOperation.context.operationId },
    }
    await expect(createCaseHostWriter(patentCase).publishCaseCommit(candidateOperation.context, workspace, candidateCommit))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    expect(await readdir(join(workspace, '_patent-case', 'packages', matterId, 'commits')))
      .toEqual([`${commitDigest.slice(7)}.json`])
  })

  it('blocks commit publication when the case restriction generation has advanced', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const host = createCaseHostWriter(patentCase)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))
    const stale = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    const held = await CasePackageWriteLock.acquire(deviceRoot, matterId)
    await expect(host.putCaseRecord(stale.context, workspace, record('case.resource', {
      resourceId: 'resource_11111111111111111111111111111111',
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: stale.context.operationId,
    }))).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await held.release()
    const restriction = await patentCase.beginOperation(operation('operation_33333333333333333333333333333333', 1))
    await host.putCaseRecord(restriction.context, workspace, record('case.restriction', {
      restrictionId: 'restriction_11111111111111111111111111111111',
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'after-start', effect: 'deny', action: 'case.write' }],
      operationId: restriction.context.operationId,
    }))
    const commit = record('case.commit', {
      operationId: stale.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    })
    await expect(host.publishCaseCommit(stale.context, workspace, commit))
      .rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    await expect(readdir(join(workspace, '_patent-case', 'packages', matterId, 'commits')))
      .rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses to record a commit whose package projection is not ready', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))
    const write = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.resource', {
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
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(incomplete.context, workspace, {
      kind: 'commit', recordId: digest,
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('checks required capabilities on writes and reports classified record states', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    const bootstrap = record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    })
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, {
      ...bootstrap, requires: ['future.bootstrap.v1'],
    })).rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, bootstrap)

    const write = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    const domain = {
      ...record('patent.writing.analysis', { ok: true }),
      requires: ['future.domain.v1'],
    }
    await expect(createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, domain))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    expect((await createCaseHostWriter(patentCase).putCaseRecord(
      write.context, workspace, domain, { capabilities: ['future.domain.v1'] },
    )).status).toBe('written')

    const resource = record('case.resource', {
      resourceId: 'resource_11111111111111111111111111111111',
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: write.context.operationId,
    })
    await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, resource)
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, workspace, {
      kind: 'candidate', recordId: canonicalDigest(resource),
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, workspace, {
      kind: 'candidate', recordId: `sha256:${'b'.repeat(64)}`,
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const invalidHex = 'c'.repeat(64)
    const recordsRoot = join(workspace, '_patent-case', 'packages', matterId, 'records', 'case.candidate')
    await mkdir(recordsRoot, { recursive: true })
    await writeFile(join(recordsRoot, `${invalidHex}.json`), 'not-json')
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, workspace, {
      kind: 'candidate', recordId: `sha256:${invalidHex}`,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const candidateOperation = await patentCase.beginOperation({
      ...operation('operation_33333333333333333333333333333333'),
      baseRevisions: [{
        resourceId: 'resource_11111111111111111111111111111111',
        revisionId: null,
      }],
    })
    const candidate = {
      ...record('case.candidate', {
        candidateId: 'candidate_11111111111111111111111111111111',
        operationId: candidateOperation.context.operationId,
        targets: [{ resourceId: 'resource_11111111111111111111111111111111', baseRevisionId: null }],
        artifactDigests: [],
        domainRecordIds: [],
        inputRefs: [],
        restrictionGeneration: 0,
        requestDigest: candidateOperation.context.requestDigest,
      }),
      requires: ['future.candidate.v1'],
    }
    const candidateDigest = canonicalDigest(candidate)
    await expect(createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, candidate))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    await createCaseHostWriter(patentCase).putCaseRecord(
      candidateOperation.context, workspace, candidate, { capabilities: ['future.candidate.v1'] },
    )
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'candidate', recordId: candidateDigest,
    })).rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    expect(await createCaseHostWriter(patentCase).recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'candidate', recordId: candidateDigest,
    }, { capabilities: ['future.candidate.v1'] })).toEqual({
      status: 'recorded', result: { kind: 'candidate', recordId: candidateDigest },
    })

    const commitOperation = await patentCase.beginOperation(operation('operation_44444444444444444444444444444444'))
    const mismatchedCommit = record('case.commit', {
      operationId: commitOperation.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 1,
    })
    const mismatchedDigest = canonicalDigest(mismatchedCommit)
    const commitsRoot = join(workspace, '_patent-case', 'packages', matterId, 'commits')
    await mkdir(commitsRoot, { recursive: true })
    await writeFile(join(commitsRoot, `${mismatchedDigest.slice(7)}.json`), canonicalizeJson(mismatchedCommit))
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(commitOperation.context, workspace, {
      kind: 'commit', recordId: mismatchedDigest,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('binds candidate records to the context request digest, restriction generation and declared bases', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, workspace)
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))
    const candidateOperation = await patentCase.beginOperation({
      ...operation('operation_22222222222222222222222222222222'),
      baseRevisions: [{
        resourceId: 'resource_11111111111111111111111111111111',
        revisionId: 'revision_11111111111111111111111111111111',
      }],
    })
    const body = {
      candidateId: 'candidate_11111111111111111111111111111111',
      operationId: candidateOperation.context.operationId,
      targets: [{ resourceId: 'resource_11111111111111111111111111111111', baseRevisionId: 'revision_11111111111111111111111111111111' }],
      artifactDigests: [],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: candidateOperation.context.requestDigest,
    }
    await expect(createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, record('case.candidate', {
      ...body, requestDigest: `sha256:${'b'.repeat(64)}`,
    }))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, record('case.candidate', {
      ...body, restrictionGeneration: 1,
    }))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, record('case.candidate', {
      ...body,
      targets: [{ resourceId: 'resource_22222222222222222222222222222222', baseRevisionId: 'revision_22222222222222222222222222222222' }],
    }))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, record('case.candidate', {
      ...body,
      targets: [{ resourceId: 'resource_11111111111111111111111111111111', baseRevisionId: null }],
    }))).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const written = await createCaseHostWriter(patentCase).putCaseRecord(candidateOperation.context, workspace, record('case.candidate', body))
    expect(written.status).toBe('written')
    expect(await createCaseHostWriter(patentCase).recordCaseOperationResult(candidateOperation.context, workspace, {
      kind: 'candidate', recordId: written.digest,
    })).toEqual({
      status: 'recorded', result: { kind: 'candidate', recordId: written.digest },
    })
  })

  it('anchors one matter to one configured workspace across all package operations', async () => {
    const { workspace, otherWorkspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace, otherWorkspace])
    await expect(patentCase.readCaseProjection(workspace, matterId)).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const create = await patentCase.beginOperation(operation('operation_11111111111111111111111111111111'))
    await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: create.context.operationId,
    }))
    await expect(patentCase.readCaseProjection(workspace, matterId)).resolves.toMatchObject({
      records: [expect.objectContaining({ status: 'valid' })],
    })
    await expect(patentCase.readCaseProjection(otherWorkspace, matterId)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(patentCase.readCaseMaterializations(otherWorkspace, matterId))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const createOther = await patentCase.beginOperation(operation('operation_22222222222222222222222222222222'))
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(createOther.context, otherWorkspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: createOther.context.operationId,
    }))).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const write = await patentCase.beginOperation(operation('operation_33333333333333333333333333333333'))
    await expect(createCaseHostWriter(patentCase).putCaseObject(write.context, otherWorkspace, new TextEncoder().encode('claims')))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const resource = record('case.resource', {
      resourceId: 'resource_11111111111111111111111111111111',
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: write.context.operationId,
    })
    await expect(createCaseHostWriter(patentCase).putCaseRecord(write.context, otherWorkspace, resource))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(createCaseHostWriter(patentCase).recordCaseOperationResult(write.context, otherWorkspace, {
      kind: 'candidate', recordId: `sha256:${'a'.repeat(64)}`,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const commit = record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    })
    await expect(createCaseHostWriter(patentCase).publishCaseCommit(write.context, otherWorkspace, commit))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const otherCreate = await patentCase.beginOperation(operation('operation_44444444444444444444444444444444', 0, otherMatterId))
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(otherCreate.context, otherWorkspace, record('case.bootstrap', {
      matterId: otherMatterId, source: { kind: 'new' }, operationId: otherCreate.context.operationId,
    }))).resolves.toMatchObject({ status: 'written' })
  })
})
