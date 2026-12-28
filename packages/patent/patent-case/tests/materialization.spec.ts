import { afterEach, describe, expect, it } from 'vitest'
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalDigest, contentDigest, type CandidateId, type Digest, type MatterId, type OperationId, type ProjectId, type ResourceId, type RevisionId } from '../src/protocol.ts'
import {
  LocalMaterializationStore,
  validateCaptureCaseExternalChangeRequest,
  type MaterializationBinding,
} from '../src/materialization.ts'
import { observeFileIdentity, reconcileMaterializationBindings } from '../src/materialization-coordination.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) {
    try {
      await chmod(root, 0o700)
    } catch (_chmodFailed) {
      // Some roots are files; only directories made read-only need restoration.
    }
    await rm(root, { recursive: true, force: true })
  }
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-materialization-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-materialization-device-'))
  const outside = await mkdtemp(join(tmpdir(), 'dsh-materialization-outside-'))
  roots.push(workspace, deviceRoot, outside)
  return { workspace, deviceRoot, outside }
}

async function service(deviceRoot: string, workspaces: string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces })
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
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const otherResourceId = brandString<ResourceId>('resource_22222222222222222222222222222222')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const secondRevisionId = brandString<RevisionId>('revision_22222222222222222222222222222222')
const projectId = brandString<ProjectId>('project_11111111111111111111111111111111')
const candidateId = brandString<CandidateId>('candidate_11111111111111111111111111111111')

let operationSequence = 0
function operation(
  action = 'case.materialize',
  baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = [],
  selectedProjectId: ProjectId | null = null,
) {
  operationSequence += 1
  const operationId = brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`)
  return {
    operationId,
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}`,
    matterId,
    projectId: selectedProjectId,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(kind: string, body: B, createdAt = '2026-12-20T00:00:00.000Z') {
  return { schemaVersion: 1, kind, createdAt, producer, body }
}

async function createReadyCase(
  patentCase: Context['patentCase'],
  workspace: string,
  options: {
    bytes?: Uint8Array
    revision?: RevisionId
    project?: ProjectId
    byteLength?: number
    requires?: string[]
  } = {},
) {
  const create = await patentCase.beginOperation(operation('case.create'))
  await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const write = await patentCase.beginOperation(operation('case.write'))
  await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId,
    ...(options.project === undefined ? { scope: 'shared' } : { scope: 'project', projectId: options.project }),
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  }))
  const bytes = options.bytes ?? encoder.encode('claims-v1')
  const digest = contentDigest(bytes)
  const revision = options.revision ?? revisionId
  const revisionRecord = {
    ...record('case.revision', {
      revisionId: revision,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: digest,
      mediaType: 'text/markdown',
      byteLength: options.byteLength ?? bytes.byteLength,
      domainRecordIds: [],
    }, '2026-12-20T00:00:00.000Z'),
    ...(options.requires === undefined ? {} : { requires: options.requires }),
  }
  await createCaseHostWriter(patentCase).putCaseRecord(
    write.context,
    workspace,
    revisionRecord,
    options.requires === undefined ? {} : { capabilities: options.requires },
  )
  if (options.requires !== undefined) {
    await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes)
    return { resourceId, revisionId: revision, bytes, digest, commitDigest: undefined }
  }
  await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes)
  const commit = record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId: revision }],
    recordRefs: [canonicalDigest(revisionRecord)],
    restrictionGeneration: 0,
  })
  await createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, commit)
  return { resourceId, revisionId: revision, bytes, digest, commitDigest: canonicalDigest(commit) }
}

async function addReadyRevision(
  patentCase: Context['patentCase'],
  workspace: string,
  previous: { resourceId: ResourceId; revisionId: RevisionId; commitDigest: Digest },
  bytes: Uint8Array,
) {
  const write = await patentCase.beginOperation(operation('case.write'))
  const digest = contentDigest(bytes)
  const revision = record('case.revision', {
    revisionId: secondRevisionId,
    resourceId: previous.resourceId,
    parentRevisionIds: [previous.revisionId],
    snapshotDigest: digest,
    mediaType: 'text/markdown',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }, '2026-12-20T00:01:00.000Z')
  await createCaseHostWriter(patentCase).putCaseObject(write.context, workspace, bytes)
  await createCaseHostWriter(patentCase).putCaseRecord(write.context, workspace, revision)
  const commit = record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [previous.commitDigest],
    revisions: [{ resourceId: previous.resourceId, revisionId: secondRevisionId }],
    recordRefs: [canonicalDigest(revision)],
    restrictionGeneration: 0,
  })
  await createCaseHostWriter(patentCase).publishCaseCommit(write.context, workspace, commit)
  return {
    resourceId: previous.resourceId,
    revisionId: secondRevisionId,
    bytes,
    digest,
    commitDigest: canonicalDigest(commit),
  }
}

function packageObjectPath(workspace: string, digest: string): string {
  const hex = digest.slice('sha256:'.length)
  return join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
}

async function materializationContext(
  patentCase: Context['patentCase'],
  revision = revisionId,
  resource = resourceId,
  selectedProjectId: ProjectId | null = null,
) {
  return patentCase.beginOperation(operation(
    'case.materialize',
    [{ resourceId: resource, revisionId: revision }],
    selectedProjectId,
  ))
}

describe('readable-file materialization', () => {
  it('writes a new readable file, preserves the committed snapshot and reports external changes', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    await writeFile(join(workspace, '_patent-case', 'packages', matterId, 'records', 'case.revision', 'invalid.json'), '{}')
    const before = await patentCase.readCaseMaterializations(workspace, matterId)
    expect(before).toMatchObject({ heads: [{ state: 'pending' }], bindings: [] })
    const materialize = await materializationContext(patentCase)
    const originalPath = '01-撰写/a.md'
    const first = await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId,
      revisionId,
      relativePath: originalPath,
    })
    expect(first).toMatchObject({
      status: 'written',
      binding: {
        matterId,
        resourceId,
        revisionId,
        snapshotDigest: ready.digest,
        workspaceRoot: resolveWorkspaceRoot(workspace),
        relativePath: originalPath,
        operationId: materialize.context.operationId,
      },
    })
    expect(await readFile(join(workspace, originalPath))).toEqual(Buffer.from(ready.bytes))
    const bindingDir = join(deviceRoot, 'bindings', 'materials', matterId)
    expect(await readdir(bindingDir)).toHaveLength(1)

    expect(await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId,
      revisionId,
      relativePath: originalPath,
    })).toEqual({ status: 'existing', binding: first.binding })
    const restarted = await service(deviceRoot, [workspace])
    const replay = await restarted.beginOperation(operation('case.materialize', [
      { resourceId, revisionId },
    ]))
    expect(await restarted.materializeCaseRevision(replay.context, workspace, {
      resourceId,
      revisionId,
      relativePath: originalPath,
    })).toEqual({ status: 'existing', binding: first.binding })

    let view = await patentCase.readCaseMaterializations(workspace, matterId)
    expect(view.heads).toEqual([expect.objectContaining({
      resourceId,
      revisionId,
      state: 'materialized',
      relativePath: originalPath,
    })])

    const externalBytes = encoder.encode('claims edited outside DSH')
    await writeFile(join(workspace, originalPath), externalBytes)
    view = await patentCase.readCaseMaterializations(workspace, matterId)
    expect(view.heads[0]).toMatchObject({
      state: 'modified',
      externalChange: { digest: contentDigest(externalBytes), byteLength: externalBytes.byteLength },
    })
    expect(await readFile(packageObjectPath(workspace, ready.digest))).toEqual(Buffer.from(ready.bytes))
    await expect(patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId,
      revisionId,
      relativePath: originalPath,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await readFile(join(workspace, originalPath))).toEqual(Buffer.from(externalBytes))

    await rm(join(workspace, originalPath))
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).heads[0]?.state).toBe('missing')
    await expect(patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId,
      revisionId,
      relativePath: originalPath,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const alternatePath = '01-撰写/z.md'
    expect(await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId,
      revisionId,
      relativePath: alternatePath,
    })).toMatchObject({ status: 'written' })
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).heads[0]?.state).toBe('materialized')

    const thirdPath = '01-撰写/zz.md'
    await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId,
      revisionId,
      relativePath: thirdPath,
    })
    await rm(join(workspace, thirdPath))
    const withHistoricalMissing = await patentCase.readCaseMaterializations(workspace, matterId)
    expect(withHistoricalMissing.heads[0]?.state).toBe('materialized')
    expect(withHistoricalMissing.bindings.map(item => item.state).sort())
      .toEqual(['materialized', 'missing', 'missing'])

    await rm(join(workspace, alternatePath))
    await mkdir(join(workspace, alternatePath))
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).bindings.some(item => item.state === 'unreadable'))
      .toBe(true)
  })

  it('keeps each revision on a new file and refuses occupied paths or path traversal', async () => {
    const { workspace, deviceRoot, outside } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const first = await createReadyCase(patentCase, workspace)
    const firstOp = await materializationContext(patentCase)
    const firstPath = 'draft.md'
    await patentCase.materializeCaseRevision(firstOp.context, workspace, {
      resourceId, revisionId, relativePath: firstPath,
    })
    const second = await addReadyRevision(patentCase, workspace, {
      resourceId: first.resourceId,
      revisionId: first.revisionId,
      commitDigest: first.commitDigest as Digest,
    }, encoder.encode('claims-v2'))
    const secondOp = await materializationContext(patentCase, second.revisionId)

    const pending = await patentCase.readCaseMaterializations(workspace, matterId)
    expect(pending.heads).toEqual([expect.objectContaining({ revisionId: second.revisionId, state: 'pending' })])
    expect(pending.bindings).toHaveLength(1)

    await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: firstPath,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await readFile(join(workspace, firstPath))).toEqual(Buffer.from(first.bytes))

    await writeFile(join(workspace, 'occupied.md'), 'other bytes')
    await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: 'occupied.md',
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await readFile(join(workspace, 'occupied.md'), 'utf8')).toBe('other bytes')

    await writeFile(join(workspace, 'same.md'), second.bytes)
    expect(await patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: 'same.md',
    })).toMatchObject({ status: 'existing' })

    const newPath = 'drafts/draft-v2.md'
    expect(await patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: newPath,
    })).toMatchObject({ status: 'written' })
    const settled = await patentCase.readCaseMaterializations(workspace, matterId)
    expect(settled.heads[0]).toMatchObject({ revisionId: second.revisionId, state: 'materialized', relativePath: newPath })
    expect(settled.bindings).toHaveLength(3)

    await mkdir(join(workspace, 'folder'))
    await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: 'folder',
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    for (const invalid of ['', '../escape.md', '/absolute.md', '\\\\server\\share\\x.md', 'C:/x.md', 'a//b.md',
      'a/./b.md', '_patent-case/x.md', `bad${String.fromCharCode(0)}name.md`]) {
      await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
        resourceId, revisionId: second.revisionId, relativePath: invalid,
      })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    }
    await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: 'x.md', extra: true,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    await writeFile(join(workspace, 'blocked'), 'file')
    await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: 'blocked/x.md',
    })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

    if (process.platform !== 'win32') {
      await symlink(outside, join(workspace, 'outside-link'), 'dir')
      await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
        resourceId, revisionId: second.revisionId, relativePath: 'outside-link/x.md',
      })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      await writeFile(join(outside, 'outside.md'), 'outside')
      await symlink(join(outside, 'outside.md'), join(workspace, 'leaf.md'))
      await expect(patentCase.materializeCaseRevision(secondOp.context, workspace, {
        resourceId, revisionId: second.revisionId, relativePath: 'leaf.md',
      })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      expect(await readFile(join(outside, 'outside.md'), 'utf8')).toBe('outside')
    }
  })

  it('reports project-scoped resources and rejects invalid, missing, corrupt, or uncommitted evidence', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    await createReadyCase(patentCase, workspace, { project: projectId })
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).heads[0]).toMatchObject({
      scope: 'project',
      projectId,
      state: 'pending',
    })
    const projectOp = await materializationContext(patentCase, revisionId, resourceId, projectId)
    await patentCase.materializeCaseRevision(projectOp.context, workspace, {
      resourceId, revisionId, relativePath: 'project.md',
    })
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).heads[0]).toMatchObject({
      scope: 'project',
      projectId,
      state: 'materialized',
    })
    const wrongContext = await materializationContext(patentCase)
    await expect(patentCase.materializeCaseRevision(wrongContext.context, workspace, {
      resourceId, revisionId, relativePath: 'wrong-project.md',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.materializeCaseRevision(projectOp.context, workspace, {
      resourceId: otherResourceId, revisionId, relativePath: 'wrong-resource.md',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const missingRoot = await rootsForTest()
    const missingCase = await service(missingRoot.deviceRoot, [missingRoot.workspace])
    await createReadyCase(missingCase, missingRoot.workspace, { bytes: encoder.encode('missing') })
    const missingOp = await materializationContext(missingCase, secondRevisionId)
    await expect(missingCase.materializeCaseRevision(missingOp.context, missingRoot.workspace, {
      resourceId, revisionId: secondRevisionId, relativePath: 'missing.md',
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const waitingRoot = await rootsForTest()
    const waitingCase = await service(waitingRoot.deviceRoot, [waitingRoot.workspace])
    const waitingCreate = await waitingCase.beginOperation(operation('case.create'))
    await createCaseHostWriter(waitingCase).initializeCasePackage(waitingCreate.context, waitingRoot.workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: waitingCreate.context.operationId,
    }))
    const waitingWrite = await waitingCase.beginOperation(operation('case.write'))
    await createCaseHostWriter(waitingCase).putCaseRecord(waitingWrite.context, waitingRoot.workspace, record('case.resource', {
      resourceId, scope: 'shared', domainType: 'patent-writing', operationId: waitingWrite.context.operationId,
    }))
    await createCaseHostWriter(waitingCase).putCaseRecord(waitingWrite.context, waitingRoot.workspace, record('case.revision', {
      revisionId, resourceId, parentRevisionIds: [], snapshotDigest: contentDigest(encoder.encode('waiting')),
      mediaType: 'text/plain', byteLength: 7, domainRecordIds: [],
    }))
    const waitingOp = await materializationContext(waitingCase)
    await expect(waitingCase.materializeCaseRevision(waitingOp.context, waitingRoot.workspace, {
      resourceId, revisionId, relativePath: 'waiting.md',
    })).rejects.toMatchObject({ code: 'CONTENT_WAITING' })

    const uncommittedRoot = await rootsForTest()
    const uncommittedCase = await service(uncommittedRoot.deviceRoot, [uncommittedRoot.workspace])
    await createReadyCase(uncommittedCase, uncommittedRoot.workspace, { requires: ['future.revision.v1'] })
    const unsupportedOp = await materializationContext(uncommittedCase)
    await expect(uncommittedCase.materializeCaseRevision(unsupportedOp.context, uncommittedRoot.workspace, {
      resourceId, revisionId, relativePath: 'unsupported.md',
    })).rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })

    const duplicateRoot = await rootsForTest()
    const duplicateCase = await service(duplicateRoot.deviceRoot, [duplicateRoot.workspace])
    const duplicateReady = await createReadyCase(duplicateCase, duplicateRoot.workspace)
    const duplicateWrite = await duplicateCase.beginOperation(operation('case.write'))
    await createCaseHostWriter(duplicateCase).putCaseRecord(duplicateWrite.context, duplicateRoot.workspace, record('case.revision', {
      revisionId, resourceId, parentRevisionIds: [], snapshotDigest: duplicateReady.digest,
      mediaType: 'text/markdown', byteLength: duplicateReady.bytes.byteLength, domainRecordIds: [],
    }, '2026-12-20T00:02:00.000Z'))
    const duplicateOp = await materializationContext(duplicateCase)
    await expect(duplicateCase.materializeCaseRevision(duplicateOp.context, duplicateRoot.workspace, {
      resourceId, revisionId, relativePath: 'duplicate.md',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const corruptRoot = await rootsForTest()
    const corruptCase = await service(corruptRoot.deviceRoot, [corruptRoot.workspace])
    const corruptReady = await createReadyCase(corruptCase, corruptRoot.workspace)
    await writeFile(packageObjectPath(corruptRoot.workspace, corruptReady.digest), 'damaged')
    const corruptOp = await materializationContext(corruptCase)
    await expect(corruptCase.materializeCaseRevision(corruptOp.context, corruptRoot.workspace, {
      resourceId, revisionId, relativePath: 'corrupt.md',
    })).rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const clearedRoot = await rootsForTest()
    const clearedCase = await service(clearedRoot.deviceRoot, [clearedRoot.workspace])
    const clearedReady = await createReadyCase(clearedCase, clearedRoot.workspace)
    const clear = await clearedCase.beginOperation(operation('case.clear'))
    await createCaseHostWriter(clearedCase).putCaseRecord(clear.context, clearedRoot.workspace, record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId: clear.context.operationId,
      objectDigests: [clearedReady.digest],
      reason: '测试清除',
      effectiveAt: '2026-12-20T00:00:00.000Z',
      authorizedBy: '测试用户',
    }))
    const clearedOp = await materializationContext(clearedCase)
    await expect(clearedCase.materializeCaseRevision(clearedOp.context, clearedRoot.workspace, {
      resourceId, revisionId, relativePath: 'cleared.md',
    })).rejects.toMatchObject({ code: 'CONTENT_CLEARED' })

    const lengthRoot = await rootsForTest()
    const lengthCase = await service(lengthRoot.deviceRoot, [lengthRoot.workspace])
    await createReadyCase(lengthCase, lengthRoot.workspace, { byteLength: 999 })
    const lengthOp = await materializationContext(lengthCase)
    await expect(lengthCase.materializeCaseRevision(lengthOp.context, lengthRoot.workspace, {
      resourceId, revisionId, relativePath: 'length.md',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const staleRoot = await rootsForTest()
    const staleCase = await service(staleRoot.deviceRoot, [staleRoot.workspace])
    const staleCreate = await staleCase.beginOperation(operation('case.create'))
    await createCaseHostWriter(staleCase).initializeCasePackage(staleCreate.context, staleRoot.workspace, record('case.bootstrap', {
      matterId, source: { kind: 'new' }, operationId: staleCreate.context.operationId,
    }))
    const staleWrite = await staleCase.beginOperation(operation('case.write'))
    const staleBytes = encoder.encode('stale')
    await createCaseHostWriter(staleCase).putCaseRecord(staleWrite.context, staleRoot.workspace, record('case.resource', {
      resourceId, scope: 'shared', domainType: 'patent-writing', operationId: staleWrite.context.operationId,
    }))
    await createCaseHostWriter(staleCase).putCaseRecord(staleWrite.context, staleRoot.workspace, record('case.revision', {
      revisionId, resourceId, parentRevisionIds: [], snapshotDigest: contentDigest(staleBytes),
      mediaType: 'text/plain', byteLength: staleBytes.byteLength, domainRecordIds: [],
    }))
    await createCaseHostWriter(staleCase).putCaseObject(staleWrite.context, staleRoot.workspace, staleBytes)
    const staleOp = await materializationContext(staleCase)
    await expect(staleCase.materializeCaseRevision(staleOp.context, staleRoot.workspace, {
      resourceId, revisionId, relativePath: 'stale.md',
    })).rejects.toMatchObject({ code: 'DEPENDENCY_STALE' })
  })

  it('fails closed on corrupt bindings and unreadable targets', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    await createReadyCase(patentCase, workspace)
    const op = await materializationContext(patentCase)
    await patentCase.materializeCaseRevision(op.context, workspace, {
      resourceId, revisionId, relativePath: 'binding.md',
    })
    const bindingDir = join(deviceRoot, 'bindings', 'materials', matterId)
    const [bindingFile] = await readdir(bindingDir)
    if (bindingFile === undefined) throw new Error('materialization binding was not written')

    await writeFile(join(bindingDir, 'stray.txt'), 'unexpected')
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await rm(join(bindingDir, 'stray.txt'))

    const bindingPath = join(bindingDir, bindingFile)
    const original = await readFile(bindingPath, 'utf8')
    await writeFile(join(bindingDir, 'renamed.json'), original)
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await rm(join(bindingDir, 'renamed.json'))

    await writeFile(bindingPath, '{')
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    const parsed = JSON.parse(original) as Record<string, unknown>
    await writeFile(bindingPath, JSON.stringify({ ...parsed, relativePath: 'nested\\binding.md' }))
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(bindingPath, JSON.stringify({
      ...parsed,
      continuedFrom: { bindingKey: '0'.repeat(64), relativePath: 'nested\\source.md' },
    }))
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(bindingPath, JSON.stringify({
      ...parsed,
      continuedFrom: { bindingKey: '0'.repeat(64), relativePath: 'source.md' },
    }))
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(bindingPath, '{}')
    await expect(patentCase.readCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(bindingPath, original)

    if (process.platform !== 'win32') {
      await chmod(bindingPath, 0o000)
      await expect(patentCase.readCaseMaterializations(workspace, matterId))
        .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
      await chmod(bindingPath, 0o600)
      await chmod(bindingDir, 0o000)
      await expect(patentCase.readCaseMaterializations(workspace, matterId))
        .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      await chmod(bindingDir, 0o700)
    }

    await rm(bindingPath)
    await mkdir(bindingPath)
    await expect(patentCase.materializeCaseRevision(op.context, workspace, {
      resourceId, revisionId, relativePath: 'binding.md',
    })).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await rm(bindingPath, { recursive: true })

    const blockedDir = join(workspace, 'readonly')
    await mkdir(blockedDir)
    await chmod(blockedDir, 0o500)
    await expect(patentCase.materializeCaseRevision(op.context, workspace, {
      resourceId, revisionId, relativePath: 'readonly/x.md',
    })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await chmod(blockedDir, 0o700)

    await patentCase.materializeCaseRevision(op.context, workspace, {
      resourceId, revisionId, relativePath: 'binding.md',
    })
    if (process.platform !== 'win32') {
      await chmod(join(workspace, 'binding.md'), 0o000)
      expect((await patentCase.readCaseMaterializations(workspace, matterId)).bindings[0]?.state).toBe('unreadable')
      await chmod(join(workspace, 'binding.md'), 0o600)
    }
    await rm(join(workspace, 'binding.md'))
    await mkdir(join(workspace, 'binding.md'))
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).bindings[0]?.state).toBe('unreadable')
  })

  it('keeps one immutable binding when two writers publish the same local link concurrently', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const store = new LocalMaterializationStore(deviceRoot)
    const operationId = brandString<OperationId>('operation_99999999999999999999999999999999')
    const source = {
      matterId,
      recordId: ready.digest,
      resourceId,
      revisionId,
      parentRevisionIds: [],
      domainRecordIds: [],
      snapshotDigest: ready.digest,
      mediaType: 'text/markdown',
      byteLength: ready.bytes.byteLength,
      bytes: ready.bytes,
    }
    const request = { resourceId, revisionId, relativePath: 'concurrent.md' }
    const results = await Promise.all([
      store.materialize(workspace, source, request, operationId),
      store.materialize(workspace, source, request, operationId),
    ])
    expect(results[0].binding).toEqual(results[1].binding)
    expect(await readFile(join(workspace, 'concurrent.md'))).toEqual(Buffer.from(ready.bytes))
    expect(await readdir(join(deviceRoot, 'bindings', 'materials', matterId))).toHaveLength(1)
  })

  it('captures an external modification as an idempotent candidate based on the bound revision', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const relativePath = 'external.md'
    await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath,
    })
    const baseRevisions = [{ resourceId, revisionId }]
    const capture = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    const request = { candidateId, resourceId, revisionId, relativePath }
    await expect(patentCase.captureCaseExternalChange(capture.context, workspace, { ...request, candidateId: 'bad' }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await patentCase.captureCaseExternalChange(capture.context, workspace, request))
      .toEqual({ status: 'unchanged', candidateId })

    const unbound = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await expect(patentCase.captureCaseExternalChange(unbound.context, workspace, {
      ...request, relativePath: 'unbound.md',
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const wrongBase = await patentCase.beginOperation(operation('case.capture'))
    await expect(patentCase.captureCaseExternalChange(wrongBase.context, workspace, request))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const externalBytes = encoder.encode('external candidate bytes')
    await writeFile(join(workspace, relativePath), externalBytes)
    const captured = await patentCase.captureCaseExternalChange(capture.context, workspace, request)
    expect(captured).toMatchObject({
      status: 'recorded',
      candidateId,
      observedDigest: contentDigest(externalBytes),
    })
    const projection = await patentCase.readCaseProjection(workspace, matterId)
    const candidateState = projection.records.find(item => item.id === captured.recordId)
    expect(candidateState).toMatchObject({
      status: 'valid',
      record: {
        kind: 'case.candidate',
        body: {
          candidateId,
          operationId: capture.context.operationId,
          artifactDigests: [contentDigest(externalBytes)],
          targets: [{ resourceId, baseRevisionId: revisionId }],
        },
      },
    })
    expect(projection.candidates.find(item => item.candidateId === candidateId)).toMatchObject({
      availability: 'ready',
      acceptance: 'undecided',
    })
    expect(await patentCase.captureCaseExternalChange(capture.context, workspace, request)).toEqual({
      status: 'replayed',
      candidateId,
      recordId: captured.recordId,
    })
    const otherCandidate = brandString<CandidateId>('candidate_22222222222222222222222222222222')
    await expect(patentCase.captureCaseExternalChange(capture.context, workspace, {
      ...request, candidateId: otherCandidate,
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const nonCandidate = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await createCaseHostWriter(patentCase).recordOperationResult(nonCandidate.context, {
      kind: 'commit', recordId: `sha256:${'a'.repeat(64)}`,
    })
    await expect(patentCase.captureCaseExternalChange(nonCandidate.context, workspace, request))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const wrongRecordKind = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await createCaseHostWriter(patentCase).recordOperationResult(wrongRecordKind.context, {
      kind: 'candidate', recordId: ready.commitDigest as Digest,
    })
    await expect(patentCase.captureCaseExternalChange(wrongRecordKind.context, workspace, request))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const wrongOperation = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await createCaseHostWriter(patentCase).recordOperationResult(wrongOperation.context, {
      kind: 'candidate', recordId: captured.recordId as Digest,
    })
    await expect(patentCase.captureCaseExternalChange(wrongOperation.context, workspace, request))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const absentRecord = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await createCaseHostWriter(patentCase).recordOperationResult(absentRecord.context, {
      kind: 'candidate', recordId: `sha256:${'f'.repeat(64)}`,
    })
    await expect(patentCase.captureCaseExternalChange(absentRecord.context, workspace, request))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    await rm(join(workspace, relativePath))
    const missing = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await expect(patentCase.captureCaseExternalChange(missing.context, workspace, {
      ...request, candidateId: otherCandidate,
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await mkdir(join(workspace, relativePath))
    const unreadable = await patentCase.beginOperation(operation('case.capture', baseRevisions))
    await expect(patentCase.captureCaseExternalChange(unreadable.context, workspace, {
      ...request, candidateId: otherCandidate,
    })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('captures an explicitly observed conflict copy while preserving the bound file', async () => {
    const { workspace, deviceRoot, outside } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const relativePath = '04-撰写/claims.md'
    const observedRelativePath = '04-撰写/claims 2.md'
    await mkdir(join(workspace, '04-撰写'))
    await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath,
    })
    const conflictBytes = encoder.encode('provider conflict copy')
    await writeFile(join(workspace, observedRelativePath), conflictBytes)
    const baseRevisions = [{ resourceId, revisionId }]
    const capture = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    const request = {
      candidateId,
      resourceId,
      revisionId,
      relativePath,
      observedRelativePath,
    }
    expect(validateCaptureCaseExternalChangeRequest({
      ...request,
      observedRelativePath: '04-撰写\\claims.md',
    })).toEqual({ candidateId, resourceId, revisionId, relativePath })
    const captured = await patentCase.captureCaseExternalChange(capture.context, workspace, request)
    expect(captured).toMatchObject({
      status: 'recorded',
      candidateId,
      observedDigest: contentDigest(conflictBytes),
    })
    expect(await readFile(join(workspace, relativePath))).toEqual(Buffer.from(ready.bytes))
    expect(await readFile(join(workspace, observedRelativePath))).toEqual(Buffer.from(conflictBytes))
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).bindings[0]?.state).toBe('materialized')
    const projection = await patentCase.readCaseProjection(workspace, matterId)
    expect(projection.records.find(item => item.id === captured.recordId)).toMatchObject({
      status: 'valid',
      record: {
        kind: 'case.candidate',
        producer: { kind: 'external', id: 'provider-conflict-copy' },
        body: { artifactDigests: [contentDigest(conflictBytes)] },
      },
    })
    expect(await patentCase.captureCaseExternalChange(capture.context, workspace, request)).toEqual({
      status: 'replayed',
      candidateId,
      recordId: captured.recordId,
    })

    const unchanged = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    await writeFile(join(workspace, observedRelativePath), ready.bytes)
    const otherCandidate = brandString<CandidateId>('candidate_22222222222222222222222222222222')
    expect(await patentCase.captureCaseExternalChange(unchanged.context, workspace, {
      ...request, candidateId: otherCandidate,
    })).toEqual({
      status: 'unchanged',
      candidateId: otherCandidate,
    })

    const missing = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    await expect(patentCase.captureCaseExternalChange(missing.context, workspace, {
      ...request,
      candidateId: brandString<CandidateId>('candidate_44444444444444444444444444444444'),
      observedRelativePath: 'missing-conflict.md',
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const folder = 'conflict-folder.md'
    await mkdir(join(workspace, folder))
    const unreadable = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    await expect(patentCase.captureCaseExternalChange(unreadable.context, workspace, {
      ...request,
      candidateId: brandString<CandidateId>('candidate_55555555555555555555555555555555'),
      observedRelativePath: folder,
    })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    const invalid = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    await expect(patentCase.captureCaseExternalChange(invalid.context, workspace, {
      ...request,
      candidateId: brandString<CandidateId>('candidate_66666666666666666666666666666666'),
      observedRelativePath: '../outside.md',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    if (process.platform !== 'win32') {
      const unreadablePath = 'unreadable-conflict.md'
      await writeFile(join(workspace, unreadablePath), 'unreadable bytes')
      await chmod(join(workspace, unreadablePath), 0o000)
      const permissionDenied = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
      await expect(patentCase.captureCaseExternalChange(permissionDenied.context, workspace, {
        ...request,
        candidateId: brandString<CandidateId>('candidate_77777777777777777777777777777777'),
        observedRelativePath: unreadablePath,
      })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      await chmod(join(workspace, unreadablePath), 0o600)
      const link = 'observed-link.md'
      await writeFile(join(outside, 'external.md'), 'outside bytes')
      await symlink(join(outside, 'external.md'), join(workspace, link))
      const unsafe = await patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
      await expect(patentCase.captureCaseExternalChange(unsafe.context, workspace, {
        ...request,
        candidateId: brandString<CandidateId>('candidate_33333333333333333333333333333333'),
        observedRelativePath: link,
      })).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    }
  })

  it('continues a binding only through unique file identity across renames and moves', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = '01-撰写/a.md'
    const first = await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })
    expect(first.binding.fileIdentity?.device).toMatch(/^\d+$/)
    expect(first.binding.fileIdentity?.inode).toMatch(/^\d+$/)
    expect(first.binding.fileIdentity?.birthtimeNs).toMatch(/^\d+$/)
    const bindingDir = join(deviceRoot, 'bindings', 'materials', matterId)
    const originalBindingFile = (await readdir(bindingDir))[0]
    if (originalBindingFile === undefined) throw new Error('materialization binding was not written')
    const originalBindingText = await readFile(join(bindingDir, originalBindingFile), 'utf8')
    const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
    const recordsBefore = (await patentCase.readCaseProjection(workspace, matterId)).records.length

    const movedPath = 'archive/a-renamed.md'
    await mkdir(join(workspace, 'archive'))
    await rename(join(workspace, originalPath), join(workspace, movedPath))
    expect((await patentCase.readCaseMaterializations(workspace, matterId)).heads[0]).toMatchObject({
      state: 'missing',
      relativePath: originalPath,
    })

    const reconciled = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(reconciled.continued).toHaveLength(1)
    expect(reconciled.continued[0]?.from).toEqual(first.binding)
    expect(reconciled.continued[0]?.to).toMatchObject({
      matterId,
      resourceId,
      revisionId,
      snapshotDigest: ready.digest,
      workspaceRoot: resolveWorkspaceRoot(workspace),
      relativePath: movedPath,
      operationId: first.binding.operationId,
      fileIdentity: first.binding.fileIdentity,
    })
    expect(reconciled.deleted).toEqual([])
    expect(reconciled.pending).toEqual([])
    expect(reconciled.view.heads[0]).toMatchObject({
      state: 'materialized',
      relativePath: movedPath,
    })
    expect(reconciled.view.bindings).toHaveLength(2)
    expect(reconciled.view.bindings.find(item => item.binding.relativePath === originalPath)?.state).toBe('missing')
    expect(reconciled.view.bindings.find(item => item.binding.relativePath === movedPath)?.state).toBe('materialized')
    expect(await readFile(join(workspace, movedPath))).toEqual(Buffer.from(ready.bytes))
    expect(await readFile(join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256',
      ready.digest.slice('sha256:'.length, 'sha256:'.length + 2),
      ready.digest.slice('sha256:'.length + 2)))).toEqual(Buffer.from(ready.bytes))
    expect(await readFile(join(bindingDir, originalBindingFile), 'utf8')).toBe(originalBindingText)
    expect(await readdir(bindingDir)).toHaveLength(2)
    expect((await patentCase.readCaseProjection(workspace, matterId)).records).toHaveLength(recordsBefore)

    expect(await patentCase.reconcileCaseMaterializations(workspace, matterId)).toMatchObject({
      continued: [],
      deleted: [],
      pending: [],
    })

    const finalPath = 'final/a.md'
    await mkdir(join(workspace, 'final'))
    await rename(join(workspace, movedPath), join(workspace, finalPath))
    const second = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(second.continued).toHaveLength(1)
    expect(second.continued[0]?.to.relativePath).toBe(finalPath)
    expect(second.view.heads[0]).toMatchObject({ state: 'materialized', relativePath: finalPath })
    expect(await readdir(packageRoot)).toEqual(expect.arrayContaining(['bootstrap', 'records', 'commits', 'objects']))
  })

  it('does not reuse a cached scan digest when publishing a continuation after an in-place rewrite', async () => {
    const { workspace } = await rootsForTest()
    const originalPath = 'old.md'
    const movedPath = 'new.md'
    const bytes = encoder.encode('claims-v1')
    await writeFile(join(workspace, movedPath), bytes)
    const snapshotDigest = contentDigest(bytes)
    const fileIdentity = await observeFileIdentity(join(workspace, movedPath))
    const baseBinding = {
      schemaVersion: 1 as const,
      matterId,
      resourceId,
      revisionId,
      mediaType: 'text/markdown',
      byteLength: bytes.byteLength,
      workspaceRoot: resolveWorkspaceRoot(workspace),
      operationId: operation().operationId,
      materializedAt: '2026-12-20T00:00:00.000Z',
      fileIdentity,
    }
    const other: MaterializationBinding = {
      ...baseBinding,
      relativePath: 'other.md',
      snapshotDigest: contentDigest(encoder.encode('claims-0')),
      fileIdentity: { device: '999', inode: '999', birthtimeNs: '999' },
    }
    const binding: MaterializationBinding = {
      ...baseBinding,
      relativePath: originalPath,
      snapshotDigest,
    }
    const published: MaterializationBinding[] = []
    const result = await reconcileMaterializationBindings({
      workspaceRoot: workspace,
      bindings: [other, binding],
      states: [
        { binding: other, state: 'missing' },
        { binding, state: 'missing' },
      ],
      readChange: async (candidate) => {
        if (candidate.relativePath === movedPath) {
          await writeFile(join(workspace, movedPath), encoder.encode('claims-v2'))
        }
        return { state: 'unchanged' }
      },
      publishBinding: async (candidate) => {
        published.push(candidate)
        return true
      },
    })
    expect(result.continued).toEqual([])
    expect(result.deleted).toEqual([other])
    expect(result.pending).toEqual([{
      binding,
      reason: 'content-mismatch',
      candidateRelativePaths: [movedPath],
    }])
    expect(published).toEqual([])
  })

  it('keeps a copy unassociated and reports a missing original with an identical copy as pending', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = 'original.md'
    const copyPath = 'copies/copy.md'
    const first = await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })
    await mkdir(join(workspace, 'copies'))
    await copyFile(join(workspace, originalPath), join(workspace, copyPath))

    const intact = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(intact.continued).toEqual([])
    expect(intact.view.bindings.map(item => item.binding.relativePath)).toEqual([originalPath])

    await rm(join(workspace, originalPath))
    const reconciled = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(reconciled.continued).toEqual([])
    expect(reconciled.deleted).toEqual([])
    expect(reconciled.pending).toEqual([{
      binding: first.binding,
      reason: 'possible-copy',
      candidateRelativePaths: [copyPath],
    }])
    expect(reconciled.view.heads[0]).toMatchObject({ state: 'missing', relativePath: originalPath })
    expect(reconciled.view.bindings.map(item => item.binding.relativePath)).toEqual([originalPath])
    expect(await readFile(join(workspace, copyPath))).toEqual(Buffer.from(ready.bytes))
  })

  it('reports ambiguous identity matches and deletive absence without changing bindings or snapshots', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = 'hardlinks/original.md'
    const first = await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })
    const firstCopy = 'hardlinks/first.md'
    const secondCopy = 'hardlinks/second.md'
    await link(join(workspace, originalPath), join(workspace, firstCopy))
    await link(join(workspace, originalPath), join(workspace, secondCopy))
    await rm(join(workspace, originalPath))

    const ambiguous = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(ambiguous.continued).toEqual([])
    expect(ambiguous.deleted).toEqual([])
    expect(ambiguous.pending).toEqual([{
      binding: first.binding,
      reason: 'ambiguous-identity',
      candidateRelativePaths: [firstCopy, secondCopy],
    }])
    expect(ambiguous.view.bindings).toEqual([expect.objectContaining({
      binding: first.binding,
      state: 'missing',
    })])

    await rm(join(workspace, firstCopy))
    await rm(join(workspace, secondCopy))
    const deleted = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(deleted.continued).toEqual([])
    expect(deleted.pending).toEqual([])
    expect(deleted.deleted).toEqual([first.binding])
    expect(deleted.view.heads[0]).toMatchObject({
      state: 'missing',
      relativePath: originalPath,
      snapshotDigest: ready.digest,
    })
    expect(await readFile(join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256',
      ready.digest.slice('sha256:'.length, 'sha256:'.length + 2),
      ready.digest.slice('sha256:'.length + 2)))).toEqual(Buffer.from(ready.bytes))

    const capture = await patentCase.beginOperation(operation('case.capture', [{ resourceId, revisionId }]))
    await expect(patentCase.captureCaseExternalChange(capture.context, workspace, {
      candidateId, resourceId, revisionId, relativePath: originalPath,
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('does not continue a moved file into a path already bound to another version', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const first = await createReadyCase(patentCase, workspace)
    const firstOp = await materializationContext(patentCase)
    const firstPath = 'first.md'
    const firstResult = await patentCase.materializeCaseRevision(firstOp.context, workspace, {
      resourceId, revisionId, relativePath: firstPath,
    })
    await addReadyRevision(patentCase, workspace, {
      resourceId: first.resourceId,
      revisionId: first.revisionId,
      commitDigest: first.commitDigest as Digest,
    }, encoder.encode('claims-v2'))
    const secondOp = await materializationContext(patentCase, secondRevisionId)
    const secondPath = 'second.md'
    const secondResult = await patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: secondRevisionId, relativePath: secondPath,
    })
    await rm(join(workspace, secondPath))
    await rename(join(workspace, firstPath), join(workspace, secondPath))

    const result = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(result.continued).toEqual([])
    expect(result.pending).toEqual([{
      binding: firstResult.binding,
      reason: 'path-conflict',
      candidateRelativePaths: [secondPath],
    }])
    expect(result.view.bindings.find(item => item.binding.relativePath === secondPath)).toMatchObject({
      binding: secondResult.binding,
      state: 'modified',
    })
    expect(await readFile(join(workspace, secondPath))).toEqual(Buffer.from(first.bytes))
  })

  it('reports old bindings without recorded file identity for manual confirmation', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = 'legacy.md'
    const first = await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })
    const bindingDir = join(deviceRoot, 'bindings', 'materials', matterId)
    const [bindingFile] = await readdir(bindingDir)
    if (bindingFile === undefined) throw new Error('materialization binding was not written')
    const bindingPath = join(bindingDir, bindingFile)
    const stored = JSON.parse(await readFile(bindingPath, 'utf8')) as Record<string, unknown>
    delete stored.fileIdentity
    await writeFile(bindingPath, JSON.stringify(stored))
    const movedPath = 'legacy-moved.md'
    await rename(join(workspace, originalPath), join(workspace, movedPath))

    const result = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(result.continued).toEqual([])
    expect(result.deleted).toEqual([])
    expect(result.pending).toMatchObject([{
      binding: {
        matterId,
        resourceId,
        revisionId,
        relativePath: originalPath,
        operationId: first.binding.operationId,
      },
      reason: 'identity-unavailable',
      candidateRelativePaths: [],
    }])
    expect(result.pending[0]?.binding.fileIdentity).toBeUndefined()
    expect(result.view.bindings.map(item => item.binding.relativePath)).toEqual([originalPath])

    const originalBinding = JSON.parse(await readFile(bindingPath, 'utf8')) as Record<string, unknown>
    await writeFile(bindingPath, JSON.stringify({
      ...originalBinding,
      fileIdentity: { device: '1', inode: '0', birthtimeNs: '0' },
    }))
    const unusable = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(unusable.pending).toMatchObject([{
      reason: 'identity-unavailable',
      candidateRelativePaths: [],
    }])
  })

  it('keeps a moved and edited file pending without touching either version', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = 'edited.md'
    const movedPath = 'edited-moved.md'
    const first = await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })
    await rename(join(workspace, originalPath), join(workspace, movedPath))
    const editedBytes = encoder.encode('claims edited after rename')
    await writeFile(join(workspace, movedPath), editedBytes)

    const result = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(result.continued).toEqual([])
    expect(result.deleted).toEqual([])
    expect(result.pending).toEqual([{
      binding: first.binding,
      reason: 'content-mismatch',
      candidateRelativePaths: [movedPath],
    }])
    expect(result.view.heads[0]).toMatchObject({ state: 'missing', relativePath: originalPath })
    expect(await readFile(join(workspace, movedPath))).toEqual(Buffer.from(editedBytes))
    expect(await readFile(join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256',
      ready.digest.slice('sha256:'.length, 'sha256:'.length + 2),
      ready.digest.slice('sha256:'.length + 2)))).toEqual(Buffer.from(ready.bytes))
  })

  it('reports multiple bindings competing for one moved file as ambiguous', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const ready = await createReadyCase(patentCase, workspace)
    const firstOp = await materializationContext(patentCase)
    const firstPath = 'links/first.md'
    const secondPath = 'links/second.md'
    const targetPath = 'links/target.md'
    const first = await patentCase.materializeCaseRevision(firstOp.context, workspace, {
      resourceId, revisionId, relativePath: firstPath,
    })
    await link(join(workspace, firstPath), join(workspace, secondPath))
    const second = await patentCase.materializeCaseRevision(firstOp.context, workspace, {
      resourceId, revisionId, relativePath: secondPath,
    })
    await link(join(workspace, firstPath), join(workspace, targetPath))
    await rm(join(workspace, firstPath))
    await rm(join(workspace, secondPath))

    const result = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(result.continued).toEqual([])
    expect(result.deleted).toEqual([])
    expect(result.pending).toEqual([
      { binding: first.binding, reason: 'ambiguous-identity', candidateRelativePaths: [targetPath] },
      { binding: second.binding, reason: 'ambiguous-identity', candidateRelativePaths: [targetPath] },
    ])
    expect(result.view.bindings.some(item => item.binding.relativePath === targetPath)).toBe(false)
    expect(await readFile(join(workspace, targetPath))).toEqual(Buffer.from(ready.bytes))
  })

  it('accepts an explicit same-revision materialization after a rename without a second continuation', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = 'explicit.md'
    const destination = 'explicit-moved.md'
    await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })
    await rename(join(workspace, originalPath), join(workspace, destination))
    const explicitContext = await materializationContext(patentCase)
    const explicit = await patentCase.materializeCaseRevision(explicitContext.context, workspace, {
      resourceId, revisionId, relativePath: destination,
    })
    expect(explicit.status).toBe('existing')

    const result = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(result.continued).toEqual([])
    expect(result.deleted).toEqual([])
    expect(result.pending).toEqual([])
    expect(result.view.heads[0]).toMatchObject({ state: 'materialized', relativePath: destination })
  })

  it('skips symlinks and invalid relative paths while checking copies with one digest per file', async () => {
    const { workspace, deviceRoot, outside } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const first = await createReadyCase(patentCase, workspace)
    const firstOp = await materializationContext(patentCase)
    const missingFirst = 'draft.md'
    const retained = 'retained.md'
    const firstBinding = await patentCase.materializeCaseRevision(firstOp.context, workspace, {
      resourceId, revisionId, relativePath: missingFirst,
    })
    await patentCase.materializeCaseRevision(firstOp.context, workspace, {
      resourceId, revisionId, relativePath: retained,
    })
    const second = await addReadyRevision(patentCase, workspace, {
      resourceId: first.resourceId,
      revisionId: first.revisionId,
      commitDigest: first.commitDigest as Digest,
    }, encoder.encode('claims-v2'))
    const secondOp = await materializationContext(patentCase, second.revisionId)
    const missingSecond = 'second.md'
    const secondBinding = await patentCase.materializeCaseRevision(secondOp.context, workspace, {
      resourceId, revisionId: second.revisionId, relativePath: missingSecond,
    })
    await rm(join(workspace, missingFirst))
    await rm(join(workspace, missingSecond))
    await copyFile(join(workspace, retained), join(workspace, 'copy.md'))
    await writeFile(join(workspace, 'same-size-other.md'), 'xxxxxxxxx')
    await writeFile(join(workspace, 'longer-unrelated.md'), 'xxxxxxxxxxxxxxxxxxxx')
    if (process.platform !== 'win32') {
      await symlink(join(workspace, 'copy.md'), join(workspace, 'linked.md'))
      await writeFile(join(workspace, 'ignored:name.md'), first.bytes)
      await writeFile(join(workspace, 'ignored\\name.md'), first.bytes)
      await symlink(outside, join(workspace, 'outside-link'), 'dir')
    }

    const result = await patentCase.reconcileCaseMaterializations(workspace, matterId)
    expect(result.continued).toEqual([])
    expect(result.deleted).toEqual([secondBinding.binding])
    expect(result.pending).toEqual([{
      binding: firstBinding.binding,
      reason: 'possible-copy',
      candidateRelativePaths: ['copy.md'],
    }])
  })

  it('fails closed when workspace scanning or candidate digest reading is unavailable', async () => {
    if (process.platform === 'win32') return
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    await createReadyCase(patentCase, workspace)
    const materialize = await materializationContext(patentCase)
    const originalPath = 'unreadable-source.md'
    await patentCase.materializeCaseRevision(materialize.context, workspace, {
      resourceId, revisionId, relativePath: originalPath,
    })

    const blocked = join(workspace, 'blocked-dir')
    await mkdir(blocked)
    await chmod(blocked, 0o000)
    await expect(patentCase.reconcileCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await chmod(blocked, 0o700)

    await rm(join(workspace, originalPath))
    const copyPath = 'unreadable-copy.md'
    await writeFile(join(workspace, copyPath), 'claims-v1')
    await chmod(join(workspace, copyPath), 0o000)
    await expect(patentCase.reconcileCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await chmod(join(workspace, copyPath), 0o600)
  })
})
