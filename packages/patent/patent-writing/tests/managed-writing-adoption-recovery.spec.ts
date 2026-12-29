import { describe, expect, it, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Digest, OperationId } from '@deepseek-ai/dsh-patent-case'
import { UTC, CaseSeeder, producer, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService adoption recovery and version ordering', () => {
  function adoptDigest(
    ctx: Context,
    seeder: CaseSeeder,
    candidateId: string,
    candidateRecordId: Digest,
    materializeRelativePath: string,
  ): Digest {
    const encoder = new TextEncoder()
    return ctx.patentCase.digestContent(encoder.encode(ctx.patentCase.canonicalize({
      kind: 'writing.document.adopt',
      matterId: seeder.matterId,
      candidateId,
      candidateRecordId,
      materializeRelativePath,
    })))
  }

  it('handles replayed adopt intents, non-commit results, mismatched commits, and missing commits', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('恢复')
    const first = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000040' as OperationId,
      projectId,
      relativePath: 'plain',
      documentType: 'other',
      content: '无扩展名',
    }, signal())
    const firstProjection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    const firstRecord = firstProjection.records.find(state =>
      state.status === 'valid'
      && state.record.kind === 'case.candidate'
      && state.record.body.candidateId === first.candidateId)
    const firstRecordId = firstRecord?.id as Digest
    const replayedOperation = 'operation_00000000000000000000000000000041' as OperationId
    const replayedDigest = adoptDigest(ctx, seeder, first.candidateId, firstRecordId, 'plain')
    await ctx.patentCase.beginOperation({
      operationId: replayedOperation,
      requestDigest: replayedDigest,
      matterId: seeder.matterId,
      projectId,
      baseRevisions: [{ resourceId: first.resourceId, revisionId: null }],
      restrictionGeneration: 0,
      action: 'writing.document.adopt',
    })
    const adopted = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: replayedOperation,
      candidateId: first.candidateId,
    }, signal())
    expect(adopted.status).toBe('committed')

    const second = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000042' as OperationId,
      projectId,
      relativePath: 'plain2',
      documentType: 'other',
      content: '第二份',
    }, signal())
    const secondRecord = (await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)).records.find(state =>
      state.status === 'valid'
      && state.record.kind === 'case.candidate'
      && state.record.body.candidateId === second.candidateId)?.id as Digest
    const conflictOperation = 'operation_00000000000000000000000000000043' as OperationId
    const conflictDigest = adoptDigest(ctx, seeder, second.candidateId, secondRecord, 'plain2')
    const conflictStart = await ctx.patentCase.beginOperation({
      operationId: conflictOperation,
      requestDigest: conflictDigest,
      matterId: seeder.matterId,
      projectId,
      baseRevisions: [{ resourceId: second.resourceId, revisionId: null }],
      restrictionGeneration: 0,
      action: 'writing.document.adopt',
    })
    await seeder.host.registerCaseCandidate(conflictStart.context, seeder.workspace, {
      createdAt: UTC,
      producer,
      targets: [{ resourceId: second.resourceId, baseRevisionId: null }],
      artifactDigests: [second.contentDigest],
      domainRecordIds: [second.metadataRecordId],
      inputRefs: [],
    })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: conflictOperation,
      candidateId: second.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })

    vi.spyOn(ctx.patentCase, 'readOperationResult').mockResolvedValueOnce({
      kind: 'commit',
      recordId: `sha256:${'f'.repeat(64)}` as Digest,
    })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: replayedOperation,
      candidateId: first.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/operation-outcome-unknown' })

    const missingStart = await ctx.patentCase.beginOperation({
      operationId: 'operation_00000000000000000000000000000044' as OperationId,
      requestDigest: adoptDigest(ctx, seeder, second.candidateId, secondRecord, 'plain3'),
      matterId: seeder.matterId,
      projectId,
      baseRevisions: [{ resourceId: second.resourceId, revisionId: null }],
      restrictionGeneration: 0,
      action: 'writing.document.adopt',
    })
    expect(missingStart.status).toBe('started')
    const originalReadResult = ctx.patentCase.readOperationResult.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readOperationResult').mockResolvedValueOnce({
      kind: 'commit',
      recordId: `sha256:${'e'.repeat(64)}` as Digest,
    })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000044' as OperationId,
      candidateId: second.candidateId,
      materializeRelativePath: 'plain3',
    }, signal())).rejects.toMatchObject({ code: 'writing/operation-outcome-unknown' })
    vi.spyOn(ctx.patentCase, 'readOperationResult').mockImplementation(originalReadResult)
  })

  it('rejects a candidate record identity change between snapshots', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('身份')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000045' as OperationId,
      projectId,
      relativePath: 'identity.md',
      documentType: 'other',
      content: '身份',
    }, signal())
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    const originalRecordId = projection.records.find(state =>
      state.status === 'valid'
      && state.record.kind === 'case.candidate'
      && state.record.body.candidateId === created.candidateId)?.id as Digest
    const fakeId = `sha256:${'a'.repeat(64)}` as Digest
    const original = ctx.patentCase.readCaseProjection.bind(ctx.patentCase)
    let calls = 0
    vi.spyOn(ctx.patentCase, 'readCaseProjection').mockImplementation(async (...args) => {
      const read = await original(...args)
      calls += 1
      if (calls !== 2) return read
      return {
        ...read,
        candidates: read.candidates.map(candidate =>
          candidate.candidateId === created.candidateId ? { ...candidate, recordId: fakeId } : candidate),
        records: read.records.map(state =>
          state.id === originalRecordId && state.status === 'valid' && state.record.kind === 'case.candidate'
            ? { ...state, id: fakeId }
            : state),
      }
    })
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000046' as OperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-unreadable' })
  })

  it('orders equal-timestamp versions by revision id and rejects the exact package path', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('排序')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'ordered.md',
      documentType: 'other',
      content: '第一版',
    })
    const next = await seeder.seedRevision({
      projectId,
      resourceId: seeded.resourceId,
      metadataRecordId: seeded.metadataRecordId,
      parentRevisionId: seeded.revisionId,
      content: '第二版',
    })
    const versions = await ctx.patentWriting.listDocumentVersions(seeder.matterId, seeded.resourceId, signal())
    expect(versions.map(version => version.revisionId)).toEqual(
      [seeded.revisionId, next.revisionId].sort((left, right) => left.localeCompare(right)),
    )
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000047' as OperationId,
      projectId,
      relativePath: 'package-target.md',
      documentType: 'other',
      content: '目标',
    }, signal())
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000048' as OperationId,
      candidateId: created.candidateId,
      materializeRelativePath: '_patent-case',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
  })

  it('derives an extensionless versioned readable path for revisions without a directory', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('无后缀')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000049' as OperationId,
      projectId,
      relativePath: 'plain',
      documentType: 'other',
      content: '一',
    }, signal())
    const first = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000004a' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    const saved = await ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000004b' as OperationId,
      resourceId: first.resourceId,
      baseRevisionId: first.revisionId,
      content: '二',
    }, signal())
    const second = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000004c' as OperationId,
      candidateId: saved.candidateId,
    }, signal())
    const short = second.revisionId.slice('revision_'.length, 'revision_'.length + 8)
    expect(second.materializedRelativePath).toBe(`plain.${short}`)
    await expect(readFile(join(seeder.workspace, `plain.${short}`), 'utf8')).resolves.toBe('二')
  })
})
