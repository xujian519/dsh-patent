import { describe, expect, it, vi } from 'vitest'
import type { Digest, MatterId, OperationId, ProjectId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { WRITING_DOCUMENT_DOMAIN_TYPE } from '../src/case-model.ts'
import { record, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService candidate staging', () => {
  it('creates and replays a new document candidate without publishing a commit', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    await seeder.seedDocument({
      projectId,
      relativePath: 'existing.md',
      documentType: 'other',
      content: '现有内容',
    })
    const request = {
      operationId: 'operation_00000000000000000000000000000001' as OperationId,
      projectId,
      relativePath: 'claims.md',
      documentType: 'claims' as const,
      content: '1. 一种装置。',
    }
    const before = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, request, signal())
    expect(created).toMatchObject({
      status: 'recorded',
      operationId: request.operationId,
      baseRevisionId: null,
    })
    expect(created.contentDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(created.resourceId).toMatch(/^resource_[0-9a-f]{32}$/u)
    expect(created.candidateRecordId).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(created.metadataRecordId).toMatch(/^sha256:[0-9a-f]{64}$/u)
    const replayed = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, request, signal())
    expect(replayed).toEqual({ ...created, status: 'replayed' })
    const after = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(after.commits).toHaveLength(before.commits.length)
    expect(after.candidates.find(candidate => candidate.operationId === request.operationId)).toMatchObject({
      candidateId: created.candidateId,
      availability: 'ready',
      acceptance: 'undecided',
    })
    expect(after.resources.find(resource => resource.resourceId === created.resourceId)).toMatchObject({
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      scope: 'project',
      projectId,
      heads: [],
    })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      ...request,
      content: '1. 另一种装置。',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict', details: { patentCaseCode: 'OPERATION_ID_CONFLICT' } })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      ...request,
      operationId: 'operation_00000000000000000000000000000002' as OperationId,
      relativePath: 'existing.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
  })

  it('stages a document revision candidate, replays idempotently, and rejects stale bases', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('起草')
    const first = await seeder.seedDocument({
      projectId,
      relativePath: '说明书.md',
      documentType: 'spec',
      content: '第一版',
    })
    const baseRequest = {
      operationId: 'operation_00000000000000000000000000000003' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      content: '第二版',
    }
    const staged = await ctx.patentWriting.saveDocumentCandidate(seeder.matterId, baseRequest, signal())
    expect(staged).toMatchObject({
      status: 'recorded',
      operationId: baseRequest.operationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      metadataRecordId: first.metadataRecordId,
    })
    const replayed = await ctx.patentWriting.saveDocumentCandidate(seeder.matterId, baseRequest, signal())
    expect(replayed).toEqual({ ...staged, status: 'replayed' })
    const current = await ctx.patentWriting.readDocument(seeder.matterId, first.resourceId, null, signal())
    expect(current.revisionId).toBe(first.revisionId)
    expect(current.content).toBe('第一版')

    const second = await seeder.seedRevision({
      projectId,
      resourceId: first.resourceId,
      metadataRecordId: first.metadataRecordId,
      parentRevisionId: first.revisionId,
      content: '第二版已提交',
    })
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000004' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      content: '基于旧版',
    }, signal())).rejects.toMatchObject({ code: 'writing/revision-stale' })
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, baseRequest, signal()))
      .resolves.toEqual({ ...staged, status: 'replayed' })
    expect(second.revisionId).not.toBe(first.revisionId)
    const history = await ctx.patentWriting.readDocument(
      seeder.matterId,
      first.resourceId,
      first.revisionId,
      signal(),
    )
    expect(history.content).toBe('第一版')
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      ...baseRequest,
      operationId: 'operation_00000000000000000000000000000005' as OperationId,
      resourceId: 'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000006' as OperationId,
      projectId,
      relativePath: '../escape.md',
      documentType: 'other',
      content: 'bad',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.createDocumentCandidate('matter_bad' as MatterId, {
      ...baseRequest,
      operationId: 'operation_00000000000000000000000000000007' as OperationId,
      projectId,
    } as never, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      ...baseRequest,
      resourceId: 'resource_bad' as ResourceId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.saveDocumentCandidate('matter_bad' as MatterId, baseRequest, signal()))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
  })

  it('rejects an operation already bound to a differently derived document resource', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const operationId = 'operation_00000000000000000000000000000008' as OperationId
    const begin = await ctx.patentCase.beginOperation({
      operationId,
      requestDigest: `sha256:${'8'.repeat(64)}` as Digest,
      matterId: seeder.matterId,
      projectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.seed',
    })
    const resourceId = ctx.patentCase.createId('resource')
    await seeder.host.putCaseRecord(begin.context, seeder.workspace, record('case.resource', {
      resourceId,
      scope: 'project',
      projectId,
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      operationId,
    }))
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId,
      projectId,
      relativePath: 'stray.md',
      documentType: 'other',
      content: 'stray',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
  })

  it('requires an existing project and unique paths across committed and staged documents', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000009' as OperationId,
      projectId: 'project_ffffffffffffffffffffffffffffffff' as ProjectId,
      relativePath: 'missing.md',
      documentType: 'other',
      content: 'x',
    }, signal())).rejects.toMatchObject({ code: 'writing/project-not-found' })
    const resourceProjectId = ctx.patentCase.createId('project')
    await seeder.seedDocument({
      projectId: resourceProjectId,
      relativePath: 'seed.md',
      documentType: 'other',
      content: '种子',
    })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000010' as OperationId,
      projectId: resourceProjectId,
      relativePath: 'new.md',
      documentType: 'other',
      content: '新文稿',
    }, signal())).resolves.toMatchObject({ status: 'recorded' })
    const stagedRequest = {
      operationId: 'operation_00000000000000000000000000000011' as OperationId,
      projectId,
      relativePath: 'draft.md',
      documentType: 'other' as const,
      content: '草稿',
    }
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, stagedRequest, signal()))
      .resolves.toMatchObject({ status: 'recorded' })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      ...stagedRequest,
      operationId: 'operation_00000000000000000000000000000012' as OperationId,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
  })

  it('rejects a save whose committed head advances between snapshots', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('起草')
    const first = await seeder.seedDocument({
      projectId,
      relativePath: '说明书.md',
      documentType: 'spec',
      content: '第一版',
    })
    const original = ctx.patentCase.beginOperation.bind(ctx.patentCase)
    let committedRevisionId: RevisionId | undefined
    vi.spyOn(ctx.patentCase, 'beginOperation').mockImplementation(async (request) => {
      const started = await original(request)
      const action = (request as { readonly action?: unknown }).action
      if (action === 'writing.document.save') {
        committedRevisionId = (await seeder.seedRevision({
          projectId,
          resourceId: first.resourceId,
          metadataRecordId: first.metadataRecordId,
          parentRevisionId: first.revisionId,
          content: '并发第二版',
        })).revisionId
      }
      return started
    })
    const operationId = 'operation_00000000000000000000000000000013' as OperationId
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      content: '第三版',
    }, signal())).rejects.toMatchObject({ code: 'writing/revision-stale' })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.find(candidate => candidate.operationId === operationId)).toBeUndefined()
    expect(committedRevisionId).toBeDefined()
    const head = await ctx.patentWriting.readDocument(seeder.matterId, first.resourceId, null, signal())
    expect(head.revisionId).toBe(committedRevisionId)
  })

  it('rejects staging when the case restriction generation changes during operation start', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const original = ctx.patentCase.beginOperation.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'beginOperation').mockImplementation(async (request) => {
      const started = await original(request)
      const action = (request as { readonly action?: unknown }).action
      if (action === 'writing.document.create') await seeder.seedRestriction(1)
      return started
    })
    const operationId = 'operation_00000000000000000000000000000014' as OperationId
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId,
      projectId,
      relativePath: 'restricted.md',
      documentType: 'other',
      content: '受限',
    }, signal())).rejects.toMatchObject({ code: 'writing/restriction-changed', details: { patentCaseCode: 'RESTRICTION_CHANGED' } })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.find(candidate => candidate.operationId === operationId)).toBeUndefined()
    expect(projection.records.some(state =>
      state.status === 'valid'
      && state.record.kind === 'case.resource'
      && state.record.body.operationId === operationId)).toBe(false)
  })

  it('serializes concurrent candidate staging and replays identical operations', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const request = {
      operationId: 'operation_00000000000000000000000000000015' as OperationId,
      projectId,
      relativePath: 'concurrent.md',
      documentType: 'other' as const,
      content: '并发',
    }
    const results = await Promise.all([
      ctx.patentWriting.createDocumentCandidate(seeder.matterId, request, signal()),
      ctx.patentWriting.createDocumentCandidate(seeder.matterId, request, signal()),
      ctx.patentWriting.createDocumentCandidate(seeder.matterId, request, signal()),
    ])
    expect(results.map(result => result.status)).toEqual(['recorded', 'replayed', 'replayed'])
    expect(new Set(results.map(result => result.candidateId)).size).toBe(1)
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.filter(candidate => candidate.operationId === request.operationId)).toHaveLength(1)
    expect(projection.records.filter(state =>
      state.status === 'valid'
      && state.record.kind === WRITING_DOCUMENT_DOMAIN_TYPE
      && state.record.body.operationId === request.operationId)).toHaveLength(1)
    expect(projection.records.filter(state =>
      state.status === 'valid'
      && state.record.kind === 'case.resource'
      && state.record.body.operationId === request.operationId)).toHaveLength(1)

    const settled = await Promise.allSettled([
      ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
        operationId: 'operation_00000000000000000000000000000016' as OperationId,
        projectId,
        relativePath: 'shared-path.md',
        documentType: 'other',
        content: 'A',
      }, signal()),
      ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
        operationId: 'operation_00000000000000000000000000000017' as OperationId,
        projectId,
        relativePath: 'shared-path.md',
        documentType: 'other',
        content: 'B',
      }, signal()),
    ])
    expect(settled[0]?.status).toBe('fulfilled')
    expect(settled[1]).toMatchObject({ status: 'rejected', reason: { code: 'writing/document-conflict' } })
  })

  it('checks cancellation before each durable staging write', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const controller = new AbortController()
    const original = ctx.patentCase.beginOperation.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'beginOperation').mockImplementation(async (request) => {
      const started = await original(request)
      const action = (request as { readonly action?: unknown }).action
      if (action === 'writing.document.create') controller.abort()
      return started
    })
    const operationId = 'operation_00000000000000000000000000000018' as OperationId
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId,
      projectId,
      relativePath: 'cancelled.md',
      documentType: 'other',
      content: '取消',
    }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.find(candidate => candidate.operationId === operationId)).toBeUndefined()
    expect(projection.records.some(state =>
      state.status === 'valid'
      && state.record.kind === 'case.resource'
      && state.record.body.operationId === operationId)).toBe(false)
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000019' as OperationId,
      projectId,
      relativePath: 'pre-aborted.md',
      documentType: 'other',
      content: '预取消',
    }, preAborted.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
})
