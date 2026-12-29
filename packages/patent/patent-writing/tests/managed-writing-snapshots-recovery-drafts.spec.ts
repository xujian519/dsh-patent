import { describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Digest, MatterId, OperationId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { UTC, record, operation, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService named snapshots and local recovery drafts', () => {
  it('creates, lists, replays, restores, and validates immutable named snapshots', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('快照')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'snapshot.md',
      documentType: 'spec',
      content: '快照版本',
    })
    const other = await seeder.seedDocument({
      projectId,
      relativePath: 'other.md',
      documentType: 'other',
      content: '其他',
    })
    const request = {
      operationId: 'operation_00000000000000000000000000000050' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '初稿',
    }
    const created = await ctx.patentWriting.createDocumentSnapshot(seeder.matterId, request, signal())
    expect(created.status).toBe('recorded')
    expect(created.commitId).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(created.snapshot).toMatchObject({
      name: '初稿',
      resourceId: seeded.resourceId,
      projectId,
      revisionId: seeded.revisionId,
      relativePath: 'snapshot.md',
    })
    expect(created.snapshot.snapshotId).toMatch(/^snapshot_[0-9a-f]{32}$/u)
    const replayed = await ctx.patentWriting.createDocumentSnapshot(seeder.matterId, request, signal())
    expect(replayed).toEqual({ ...created, status: 'replayed' })
    const second = await ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000051' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      name: '二稿',
    }, signal())
    const listed = await ctx.patentWriting.listDocumentSnapshots(seeder.matterId, seeded.resourceId, signal())
    expect(listed.map(info => info.name)).toEqual(['初稿', '二稿'])
    expect(listed).toContainEqual(second.snapshot)
    const restoreRequest = {
      operationId: 'operation_00000000000000000000000000000052' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      snapshotRecordId: created.snapshot.recordId,
    }
    const restored = await ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, restoreRequest, signal())
    expect(restored).toMatchObject({
      status: 'recorded',
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      contentDigest: created.snapshot.contentDigest,
    })
    await expect(ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, restoreRequest, signal()))
      .resolves.toEqual({ ...restored, status: 'replayed' })
    const adopted = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000053' as OperationId,
      candidateId: restored.candidateId,
    }, signal())
    expect(adopted.contentDigest).toBe(created.snapshot.contentDigest)
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      ...request,
      operationId: 'operation_00000000000000000000000000000054' as OperationId,
      name: ' ',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      ...request,
      operationId: 'operation_bad' as OperationId,
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.listDocumentSnapshots(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, {
      ...restoreRequest,
      snapshotRecordId: `sha256:${'f'.repeat(64)}` as Digest,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, {
      ...restoreRequest,
      operationId: 'operation_00000000000000000000000000000055' as OperationId,
      resourceId: other.resourceId,
      baseRevisionId: other.revisionId,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
    const encoder = new TextEncoder()
    const contentDigest = ctx.patentCase.digestContent(encoder.encode('快照版本'))
    const replayOp = 'operation_0000000000000000000000000000005b' as OperationId
    const replayDigest = ctx.patentCase.digestContent(encoder.encode(ctx.patentCase.canonicalize({
      kind: 'writing.document.snapshot.create',
      matterId: seeder.matterId,
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      name: '重放',
      contentDigest,
    })))
    await ctx.patentCase.beginOperation({
      operationId: replayOp,
      requestDigest: replayDigest,
      matterId: seeder.matterId,
      projectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'writing.document.snapshot.create',
    })
    const replaySnapshot = await ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: replayOp,
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      name: '重放',
    }, signal())
    expect(replaySnapshot.status).toBe('recorded')
    const duplicateOp = 'operation_0000000000000000000000000000005c' as OperationId
    for (const suffix of ['1', '2']) {
      const begin = await ctx.patentCase.beginOperation(operation(seeder.matterId))
      await seeder.host.putCaseRecord(begin.context, seeder.workspace, record('patent.writing.snapshot', {
        snapshotId: `snapshot_${suffix.repeat(32)}`,
        name: `重复${suffix}`,
        resourceId: seeded.resourceId,
        projectId,
        revisionId: seeded.revisionId,
        contentDigest,
        byteLength: 12,
        mediaType: 'text/markdown',
        relativePath: 'snapshot.md',
        operationId: duplicateOp,
      }))
    }
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: duplicateOp,
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      name: '重复',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-unreadable' })
    const orphanBegin = await ctx.patentCase.beginOperation(operation(seeder.matterId))
    const orphan = await seeder.host.putCaseRecord(orphanBegin.context, seeder.workspace, record('patent.writing.snapshot', {
      snapshotId: `snapshot_${orphanBegin.context.operationId.slice('operation_'.length)}`,
      name: '未提交',
      resourceId: seeded.resourceId,
      projectId,
      revisionId: seeded.revisionId,
      contentDigest,
      byteLength: 12,
      mediaType: 'text/markdown',
      relativePath: 'snapshot.md',
      operationId: orphanBegin.context.operationId,
    }))
    const listedAfterOrphan = await ctx.patentWriting.listDocumentSnapshots(seeder.matterId, seeded.resourceId, signal())
    expect(listedAfterOrphan.map(info => info.recordId)).not.toContain(orphan.digest)
    await expect(ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000061' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      snapshotRecordId: orphan.digest,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
  })

  it('enforces snapshot size and UTF-8 validation during snapshot restore', async () => {
    const { ctx, seeder } = await setup({ documentReadMaxBytes: 1024 })
    const projectId = await seeder.seedProject('快照限制')
    const largeBytes = new Uint8Array(1025).fill(0x61)
    const large = await seeder.seedDocument({
      projectId,
      relativePath: 'large.md',
      documentType: 'other',
      content: largeBytes,
    })
    const invalidBytes = new Uint8Array([0xff, 0xfe])
    const invalid = await seeder.seedDocument({
      projectId,
      relativePath: 'invalid.md',
      documentType: 'other',
      content: invalidBytes,
    })
    const commitSnapshot = async (input: {
      readonly name: string
      readonly resourceId: ResourceId
      readonly revisionId: RevisionId
      readonly relativePath: string
      readonly contentDigest: Digest
      readonly byteLength: number
      readonly parentCommitId: Digest
    }): Promise<Digest> => {
      const begin = await ctx.patentCase.beginOperation(operation(seeder.matterId, projectId))
      const written = await seeder.host.putCaseRecord(begin.context, seeder.workspace, record('patent.writing.snapshot', {
        snapshotId: `snapshot_${begin.context.operationId.slice('operation_'.length)}`,
        name: input.name,
        resourceId: input.resourceId,
        projectId,
        revisionId: input.revisionId,
        contentDigest: input.contentDigest,
        byteLength: input.byteLength,
        mediaType: 'text/markdown',
        relativePath: input.relativePath,
        operationId: begin.context.operationId,
      }))
      await seeder.host.publishCaseCommit(begin.context, seeder.workspace, record('case.commit', {
        operationId: begin.context.operationId,
        parentCommitIds: [input.parentCommitId],
        revisions: [],
        recordRefs: [written.digest],
        restrictionGeneration: 0,
      }))
      return written.digest
    }
    const tooLarge = await commitSnapshot({
      name: '过大',
      resourceId: large.resourceId,
      revisionId: large.revisionId,
      relativePath: 'large.md',
      contentDigest: ctx.patentCase.digestContent(largeBytes),
      byteLength: largeBytes.byteLength,
      parentCommitId: invalid.commitDigest,
    })
    await expect(ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000005d' as OperationId,
      resourceId: large.resourceId,
      baseRevisionId: large.revisionId,
      snapshotRecordId: tooLarge,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-too-large' })
    const invalidSnapshot = await commitSnapshot({
      name: '坏编码',
      resourceId: invalid.resourceId,
      revisionId: invalid.revisionId,
      relativePath: 'invalid.md',
      contentDigest: ctx.patentCase.digestContent(invalidBytes),
      byteLength: invalidBytes.byteLength,
      parentCommitId: invalid.commitDigest,
    })
    await expect(ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000005f' as OperationId,
      resourceId: invalid.resourceId,
      baseRevisionId: invalid.revisionId,
      snapshotRecordId: invalidSnapshot,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-unreadable' })
  })

  it('rejects snapshot creation on restriction change, multiple heads, and conflicting operation results', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('快照分支')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'branch-snapshot.md',
      documentType: 'other',
      content: '分支',
    })
    const created = await ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000057' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '正常',
    }, signal())
    vi.spyOn(ctx.patentCase, 'readOperationResult').mockResolvedValueOnce({
      kind: 'candidate',
      recordId: created.snapshot.recordId,
    })
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000058' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '非提交',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
    vi.spyOn(ctx.patentCase, 'readOperationResult').mockResolvedValueOnce({
      kind: 'commit',
      recordId: `sha256:${'f'.repeat(64)}` as Digest,
    })
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000059' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '无提交',
    }, signal())).rejects.toMatchObject({ code: 'writing/operation-outcome-unknown' })
    vi.spyOn(ctx.patentCase, 'readOperationResult').mockResolvedValueOnce({
      kind: 'commit',
      recordId: `sha256:${'e'.repeat(64)}` as Digest,
    })
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000057' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '正常',
    }, signal())).rejects.toMatchObject({ code: 'writing/operation-outcome-unknown' })
    vi.restoreAllMocks()
    const branchProject = await seeder.seedProject('双头')
    const branch = await seeder.seedDocument({
      projectId: branchProject,
      relativePath: 'two-heads.md',
      documentType: 'other',
      content: '双头',
    })
    for (let index = 0; index < 2; index += 1) {
      const begin = await ctx.patentCase.beginOperation(operation(seeder.matterId))
      await seeder.host.publishCaseCommit(begin.context, seeder.workspace, record('case.commit', {
        operationId: begin.context.operationId,
        parentCommitIds: [branch.commitDigest],
        revisions: [],
        recordRefs: [],
        restrictionGeneration: 0,
      }))
    }
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_0000000000000000000000000000005a' as OperationId,
      resourceId: branch.resourceId,
      revisionId: null,
      name: '多头',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
    const original = ctx.patentCase.beginOperation.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'beginOperation').mockImplementation(async (request) => {
      const started = await original(request)
      if ((request as { readonly action?: unknown }).action === 'writing.document.snapshot.create') {
        await seeder.seedRestriction(1)
      }
      return started
    })
    await expect(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000056' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '受限',
    }, signal())).rejects.toMatchObject({ code: 'writing/restriction-changed' })
    vi.restoreAllMocks()
  })

  it('writes, reads, ignores late sequences, isolates profiles, and clears recovery drafts', async () => {
    const { ctx, seeder } = await setup({ documentReadMaxBytes: 1024 })
    const projectId = await seeder.seedProject('恢复稿')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'recovery.md',
      documentType: 'other',
      content: '基准',
    })
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'editor-1',
    }
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal())).resolves.toBeNull()
    const first = await ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 1,
      content: '恢复一',
    }, signal())
    expect(first).toMatchObject({
      status: 'applied',
      draft: { ...scope, matterId: seeder.matterId, projectId, profileId: 'default', editSequence: 1, content: '恢复一' },
    })
    const ignored = await ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 1,
      content: '迟到一',
    }, signal())
    expect(ignored).toEqual({ status: 'ignored', draft: first.draft })
    const second = await ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      profileId: 'profile-b',
      editSequence: 2,
      content: '恢复二',
    }, signal())
    expect(second.draft.profileId).toBe('profile-b')
    const late = await ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      profileId: 'profile-b',
      editSequence: 1,
      content: '旧序号',
    }, signal())
    expect(late.status).toBe('ignored')
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal()))
      .resolves.toEqual(first.draft)
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, { ...scope, editorInstanceId: 'editor-2' }, signal()))
      .resolves.toBeNull()
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, { ...scope, profileId: 'profile-b' }, signal()))
      .resolves.toEqual(second.draft)
    await expect(ctx.patentWriting.clearRecoveryDraft(seeder.matterId, scope, signal()))
      .resolves.toEqual({ cleared: true })
    await expect(ctx.patentWriting.clearRecoveryDraft(seeder.matterId, scope, signal()))
      .resolves.toEqual({ cleared: false })
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal())).resolves.toBeNull()
    await expect(ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 1,
      content: 'a'.repeat(1025),
    }, signal())).rejects.toMatchObject({ code: 'writing/document-too-large' })
    await expect(ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 0,
      content: 'x',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, {
      ...scope,
      editorInstanceId: ' ',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.writeRecoveryDraft('matter_bad' as MatterId, {
      ...scope,
      editSequence: 1,
      content: 'x',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      resourceId: 'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      editSequence: 1,
      content: 'x',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-not-found' })
  })

  it('isolates recovery drafts by principal and rejects unreadable local draft files', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('隔离')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'isolated.md',
      documentType: 'other',
      content: '隔离',
    })
    const { writeRecoveryDraft: writeDraft, readRecoveryDraft: readDraft, clearRecoveryDraft: clearDraft } =
      await import('../src/recovery-drafts.ts')
    const options = (principalIdentity: string) => ({
      patentCase: ctx.patentCase,
      workspaceRoot: seeder.workspace,
      principalIdentity,
      maxBytes: 1024,
      now: () => new Date(UTC),
    })
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'editor-1',
    }
    await writeDraft(options('user-a'), seeder.matterId, { ...scope, editSequence: 1, content: '甲' })
    await expect(readDraft(options('user-b'), seeder.matterId, scope)).resolves.toBeNull()
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).resolves.toMatchObject({ content: '甲' })
    const files = (await readdir(join(ctx.patentCase.config.deviceRoot, 'writing-recovery'), { recursive: true }))
      .filter(name => name.endsWith('.json'))
    expect(files).toHaveLength(1)
    const filePath = join(ctx.patentCase.config.deviceRoot, 'writing-recovery', files[0] as string)
    const storedText = await readFile(filePath, 'utf8')
    await writeFile(filePath, storedText.replace(/"contentDigest":"sha256:[0-9a-f]{64}"/u, `"contentDigest":"sha256:${'0'.repeat(64)}"`))
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).rejects
      .toMatchObject({ code: 'writing/document-unreadable' })
    await writeFile(filePath, storedText.replace('"editorInstanceId":"editor-1"', '"editorInstanceId":"editor-2"'))
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).rejects
      .toMatchObject({ code: 'writing/document-unreadable' })
    await writeFile(filePath, storedText)
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).resolves.toMatchObject({ content: '甲' })
    let checks = 0
    const abortingSignal = {
      get aborted() { return checks >= 4 },
      throwIfAborted() {
        checks += 1
        if (checks >= 4) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      },
    } as never
    await expect(writeDraft(options('user-a'), seeder.matterId, {
      ...scope,
      editorInstanceId: 'editor-abort',
      editSequence: 1,
      content: '取消',
    }, abortingSignal)).rejects.toMatchObject({ name: 'AbortError' })
    const aborted = new AbortController()
    aborted.abort()
    await expect(readDraft(options('user-a'), seeder.matterId, scope, aborted.signal)).rejects
      .toMatchObject({ name: 'AbortError' })
    await expect(clearDraft(options('user-a'), seeder.matterId, scope, aborted.signal)).rejects
      .toMatchObject({ name: 'AbortError' })
    await writeFile(filePath, '{bad json')
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).rejects
      .toMatchObject({ code: 'writing/document-unreadable' })
    await writeFile(filePath, '{}')
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).rejects
      .toMatchObject({ code: 'writing/document-unreadable' })
    await rm(filePath)
    await mkdir(filePath)
    await expect(readDraft(options('user-a'), seeder.matterId, scope)).rejects
      .toMatchObject({ code: 'writing/document-unreadable' })
    await expect(clearDraft(options('user-a'), seeder.matterId, scope)).rejects
      .toMatchObject({ code: 'writing/document-unreadable' })
    await expect(clearDraft(options('user-b'), seeder.matterId, scope)).resolves.toEqual({ cleared: false })
    const recoveryRoot = join(ctx.patentCase.config.deviceRoot, 'writing-recovery')
    await chmod(recoveryRoot, 0o500)
    try {
      await expect(writeDraft(options('user-locked'), seeder.matterId, {
        ...scope,
        editorInstanceId: 'editor-locked',
        editSequence: 1,
        content: '锁定',
      })).rejects.toMatchObject({ code: 'writing/document-unreadable' })
    } finally {
      await chmod(recoveryRoot, 0o700)
    }
    await expect(writeDraft(options('user-a'), 'matter_bad' as MatterId, { ...scope, editSequence: 1, content: 'x' }))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(readDraft(options('user-a'), 'matter_bad' as MatterId, scope))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(clearDraft(options('user-a'), 'matter_bad' as MatterId, scope))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
  })

  it('does not apply a canceled recovery write queued behind another matter operation', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('取消恢复稿')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'cancel-recovery.md',
      documentType: 'other',
      content: '基准',
    })
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000070' as OperationId,
      projectId,
      relativePath: 'cancel-target.md',
      documentType: 'other',
      content: '采纳',
    }, signal())
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let entered!: () => void
    const enteredPromise = new Promise<void>((resolve) => { entered = resolve })
    const originalReadObject = ctx.patentCase.readCaseObject.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readCaseObject').mockImplementationOnce(async (...args) => {
      entered()
      await gate
      return originalReadObject(...args)
    })
    const adopting = ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000071' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    await enteredPromise
    const controller = new AbortController()
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'editor-queued',
    }
    const queued = ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 1,
      content: '不应写入',
    }, controller.signal)
    controller.abort()
    release()
    await adopting
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' })
    await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal())).resolves.toBeNull()
  })
})
