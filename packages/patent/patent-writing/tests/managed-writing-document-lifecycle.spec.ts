import { describe, expect, it, vi } from 'vitest'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PatentCaseProtocolError, type MatterId, type OperationId, type ResourceId, type RevisionId } from '@deepseek-ai/dsh-patent-case'
import { record, operation, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService document lifecycle', () => {
  it('adopts a new document candidate into a commit and materializes its readable file', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000020' as OperationId,
      projectId,
      relativePath: 'claims.md',
      documentType: 'claims',
      content: '1. 一种装置。',
    }, signal())
    await expect(ctx.patentWriting.readLocalIndex(seeder.matterId, signal())).resolves.toBeNull()
    const adopted = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000021' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    expect(adopted).toMatchObject({
      status: 'committed',
      candidateId: created.candidateId,
      resourceId: created.resourceId,
      contentDigest: created.contentDigest,
      relativePath: 'claims.md',
      materializedRelativePath: 'claims.md',
      materializationStatus: 'written',
    })
    expect(adopted.revisionId).toMatch(/^revision_[0-9a-f]{32}$/u)
    expect(adopted.commitId).toMatch(/^sha256:[0-9a-f]{64}$/u)
    await expect(readFile(join(seeder.workspace, 'claims.md'), 'utf8')).resolves.toBe('1. 一种装置。')
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.find(candidate => candidate.candidateId === created.candidateId)).toMatchObject({
      availability: 'stale',
      acceptance: 'undecided',
    })
    expect(projection.resources.find(resource => resource.resourceId === created.resourceId)?.heads).toEqual([
      expect.objectContaining({ revisionId: adopted.revisionId }),
    ])
    await expect(ctx.patentWriting.readDocument(seeder.matterId, created.resourceId, null, signal()))
      .resolves.toMatchObject({
        revisionId: adopted.revisionId,
        content: '1. 一种装置。',
        relativePath: 'claims.md',
      })
    const replayed = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000021' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    expect(replayed).toEqual({ ...adopted, status: 'replayed', materializationStatus: 'existing' })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000022' as OperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/revision-stale' })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000021' as OperationId,
      candidateId: created.candidateId,
      materializeRelativePath: 'other.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })

    const rebuilt = await ctx.patentWriting.rebuildLocalIndex(seeder.matterId, signal())
    expect(rebuilt.workspaceRoot).toBe(seeder.workspace)
    expect(rebuilt.matterId).toBe(seeder.matterId)
    expect(rebuilt.sourceDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(rebuilt.counts.commits).toBe(1)
    expect(rebuilt.resources.find(resource => resource.resourceId === created.resourceId)).toBeDefined()
    const cached = await ctx.patentWriting.readLocalIndex(seeder.matterId, signal())
    expect(cached).toEqual(rebuilt)
    await expect(ctx.patentWriting.readLocalIndex('matter_bad' as MatterId, signal()))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
  })

  it('adopts a saved revision with a versioned readable path, lists versions, and restores an older revision', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('起草')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000023' as OperationId,
      projectId,
      relativePath: 'docs/spec.md',
      documentType: 'spec',
      content: '第一版',
    }, signal())
    const first = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000024' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    const saved = await ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000025' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      content: '第二版',
    }, signal())
    const second = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000026' as OperationId,
      candidateId: saved.candidateId,
    }, signal())
    expect(second.materializationStatus).toBe('written')
    const short = second.revisionId.slice('revision_'.length, 'revision_'.length + 8)
    expect(second.materializedRelativePath).toBe(`docs/spec.${short}.md`)
    await expect(readFile(join(seeder.workspace, 'docs', `spec.${short}.md`), 'utf8')).resolves.toBe('第二版')
    await expect(readFile(join(seeder.workspace, 'docs', 'spec.md'), 'utf8')).resolves.toBe('第一版')

    const versions = await ctx.patentWriting.listDocumentVersions(seeder.matterId, first.resourceId, signal())
    expect(versions).toHaveLength(2)
    expect(versions.find(version => version.revisionId === first.revisionId)).toMatchObject({
      isCurrent: false,
      contentDigest: first.contentDigest,
    })
    expect(versions.find(version => version.revisionId === second.revisionId)).toMatchObject({
      isCurrent: true,
      parentRevisionIds: [first.revisionId],
      contentDigest: saved.contentDigest,
    })

    const restoreRequest = {
      operationId: 'operation_00000000000000000000000000000027' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: second.revisionId,
      sourceRevisionId: first.revisionId,
    }
    const restored = await ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, restoreRequest, signal())
    expect(restored).toMatchObject({
      status: 'recorded',
      resourceId: first.resourceId,
      baseRevisionId: second.revisionId,
      contentDigest: first.contentDigest,
    })
    await expect(ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, restoreRequest, signal()))
      .resolves.toEqual({ ...restored, status: 'replayed' })
    const third = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000028' as OperationId,
      candidateId: restored.candidateId,
    }, signal())
    const head = await ctx.patentWriting.readDocument(seeder.matterId, first.resourceId, null, signal())
    expect(head).toMatchObject({ revisionId: third.revisionId, content: '第一版', parentRevisionIds: [second.revisionId] })
    await expect(ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000029' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      sourceRevisionId: second.revisionId,
    }, signal())).rejects.toMatchObject({ code: 'writing/revision-stale' })
    await expect(ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, {
      ...restoreRequest,
      operationId: 'operation_bad' as OperationId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, {
      ...restoreRequest,
      resourceId: 'resource_bad' as ResourceId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, {
      ...restoreRequest,
      baseRevisionId: 'revision_bad' as RevisionId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, {
      ...restoreRequest,
      sourceRevisionId: 'revision_bad' as RevisionId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.listDocumentVersions(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/document-not-found' })
  })

  it('renames a document through a candidate commit while preserving identity and old version metadata', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('重命名')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'old.md',
      documentType: 'claims',
      content: '第一版',
    })
    await seeder.seedDocument({
      projectId,
      relativePath: 'occupied.md',
      documentType: 'other',
      content: '占用',
    })
    const renameRequest = {
      operationId: 'operation_00000000000000000000000000000030' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      relativePath: 'new.md',
    }
    const staged = await ctx.patentWriting.renameDocumentCandidate(seeder.matterId, renameRequest, signal())
    expect(staged).toMatchObject({
      status: 'recorded',
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
    })
    expect(staged.contentDigest).toMatch(/^sha256:/u)
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, renameRequest, signal()))
      .resolves.toEqual({ ...staged, status: 'replayed' })
    const adopted = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000031' as OperationId,
      candidateId: staged.candidateId,
    }, signal())
    expect(adopted).toMatchObject({
      resourceId: seeded.resourceId,
      relativePath: 'new.md',
    })
    const short = adopted.revisionId.slice('revision_'.length, 'revision_'.length + 8)
    expect(adopted.materializedRelativePath).toBe(`new.${short}.md`)
    const oldContent = await ctx.patentWriting.readDocument(
      seeder.matterId,
      seeded.resourceId,
      seeded.revisionId,
      signal(),
    )
    expect(oldContent).toMatchObject({ relativePath: 'old.md', content: '第一版' })
    const head = await ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal())
    expect(head).toMatchObject({ relativePath: 'new.md', content: '第一版', parentRevisionIds: [seeded.revisionId] })
    const listed = await ctx.patentWriting.listDocuments(seeder.matterId, projectId, signal())
    expect(listed.find(document => document.resourceId === seeded.resourceId)?.relativePath).toBe('new.md')

    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      ...renameRequest,
      operationId: 'operation_00000000000000000000000000000032' as OperationId,
      baseRevisionId: adopted.revisionId,
      relativePath: 'new.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      ...renameRequest,
      operationId: 'operation_00000000000000000000000000000033' as OperationId,
      baseRevisionId: adopted.revisionId,
      relativePath: 'occupied.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      ...renameRequest,
      operationId: 'operation_00000000000000000000000000000034' as OperationId,
      baseRevisionId: seeded.revisionId,
      relativePath: 'stale.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/revision-stale' })
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      ...renameRequest,
      operationId: 'operation_00000000000000000000000000000035' as OperationId,
      resourceId: 'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      relativePath: 'missing.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
  })

  it('rejects adoption when materialization conflicts, the package path is targeted, or the result is invalid', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('冲突')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000036' as OperationId,
      projectId,
      relativePath: 'conflict.md',
      documentType: 'other',
      content: '新内容',
    }, signal())
    await writeFile(join(seeder.workspace, 'conflict.md'), '已有文件')
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000037' as OperationId,
      candidateId: created.candidateId,
      materializeRelativePath: 'conflict.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
    await rm(join(seeder.workspace, 'conflict.md'))
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000037' as OperationId,
      candidateId: created.candidateId,
      materializeRelativePath: 'conflict.md',
    }, signal())).resolves.toMatchObject({
      status: 'replayed',
      materializedRelativePath: 'conflict.md',
      materializationStatus: 'written',
    })
    const second = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000039' as OperationId,
      projectId,
      relativePath: 'reserved.md',
      documentType: 'other',
      content: '保留',
    }, signal())
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000038' as OperationId,
      candidateId: second.candidateId,
      materializeRelativePath: '_patent-case/escape.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000003a' as OperationId,
      candidateId: 'candidate_ffffffffffffffffffffffffffffffff' as never,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000003a' as OperationId,
      candidateId: 'candidate_bad' as never,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    vi.spyOn(ctx.patentCase, 'materializeCaseRevision').mockImplementationOnce(async () => {
      throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '物化服务不可用')
    })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000003b' as OperationId,
      candidateId: second.candidateId,
      materializeRelativePath: 'exports/reserved.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/service-unavailable' })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000003b' as OperationId,
      candidateId: second.candidateId,
      materializeRelativePath: 'exports/reserved.md',
    }, signal())).resolves.toMatchObject({
      status: 'replayed',
      materializedRelativePath: 'exports/reserved.md',
      materializationStatus: 'written',
    })
    await expect(readFile(join(seeder.workspace, 'exports', 'reserved.md'), 'utf8')).resolves.toBe('保留')
  })

  it('rejects adoption with multiple commit heads and renaming with invalid request fields', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('分支')
    const first = await seeder.seedDocument({
      projectId,
      relativePath: 'branch.md',
      documentType: 'other',
      content: '基线',
    })
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000003c' as OperationId,
      projectId,
      relativePath: 'next.md',
      documentType: 'other',
      content: '下一版',
    }, signal())
    for (const [index, action] of ['branch-a', 'branch-b'].entries()) {
      const begin = await ctx.patentCase.beginOperation(operation(seeder.matterId))
      await seeder.host.publishCaseCommit(begin.context, seeder.workspace, record('case.commit', {
        operationId: begin.context.operationId,
        parentCommitIds: [first.commitDigest],
        revisions: [],
        recordRefs: [],
        restrictionGeneration: 0,
      }))
      expect(action).toBe(index === 0 ? 'branch-a' : 'branch-b')
    }
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000003d' as OperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      operationId: 'operation_bad' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      relativePath: 'renamed.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_bad' as OperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.renameDocumentCandidate('matter_bad' as MatterId, {
      operationId: 'operation_0000000000000000000000000000003e' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      relativePath: 'renamed.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.adoptDocumentCandidate('matter_bad' as MatterId, {
      operationId: 'operation_0000000000000000000000000000003f' as OperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
  })
})
