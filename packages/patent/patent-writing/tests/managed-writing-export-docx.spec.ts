import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { renderDocx } from '@deepseek-ai/dsh-docx-kit'
import type { OperationId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { encoder, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService exact export and DOCX extraction', () => {
  it('exports an exact revision exclusively and rejects overwrite and unsafe paths', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('导出')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'draft.md',
      documentType: 'spec',
      content: '第一版正文',
    })
    const exported = await ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'markdown',
      relativePath: 'exports/draft.md',
    }, signal())
    expect(exported).toMatchObject({
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      format: 'markdown',
      relativePath: 'exports/draft.md',
      byteLength: Buffer.byteLength('第一版正文', 'utf8'),
    })
    await expect(readFile(join(seeder.workspace, 'exports', 'draft.md'), 'utf8')).resolves.toBe('第一版正文')
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/draft.md',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-conflict' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      format: 'txt',
      relativePath: 'exports/plain.txt',
    }, signal())).resolves.toMatchObject({ format: 'txt', relativePath: 'exports/plain.txt' })
    await writeFile(join(seeder.workspace, 'blocking'), 'file')
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'blocking/child.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-unreadable' })
    const longName = `${'a'.repeat(300)}.txt`
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: longName,
    }, signal())).rejects.toMatchObject({ code: 'writing/document-unreadable' })
    const outside = join(seeder.workspace, '..', 'outside-export')
    await mkdir(outside, { recursive: true })
    await symlink(outside, join(seeder.workspace, 'linked'))
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'linked/escape.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'linked/new/escape.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    expect(existsSync(join(outside, 'new'))).toBe(false)
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: '_patent-case/escape.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: '_PATENT-CASE/escape.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await symlink('loop', join(seeder.workspace, 'loop'))
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'loop/escape.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/document-unreadable' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'pdf' as never,
      relativePath: 'exports/bad.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: '../escape.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: 'resource_bad' as ResourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/bad.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: 'revision_bad' as RevisionId,
      format: 'txt',
      relativePath: 'exports/bad.txt',
    }, signal())).rejects.toMatchObject({ code: 'writing/invalid-input' })
    const { writeDocumentExport } = await import('../src/document-export.ts')
    await expect(writeDocumentExport({
      workspaceRoot: seeder.workspace,
      relativePath: '../outside.txt',
      content: '越界',
      format: 'txt',
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      contentDigest: seeded.commitDigest,
    })).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(writeDocumentExport({
      workspaceRoot: seeder.workspace,
      relativePath: '.',
      content: '根目录',
      format: 'txt',
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      contentDigest: seeded.commitDigest,
    })).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(writeDocumentExport({
      workspaceRoot: join(seeder.workspace, 'missing-root'),
      relativePath: 'out.txt',
      content: '根目录',
      format: 'txt',
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      contentDigest: seeded.commitDigest,
    })).rejects.toMatchObject({ code: 'writing/document-unreadable' })
    const aborted = new AbortController()
    aborted.abort()
    await expect(writeDocumentExport({
      workspaceRoot: seeder.workspace,
      relativePath: 'exports/aborted.txt',
      content: '取消',
      format: 'txt',
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      contentDigest: seeded.commitDigest,
      signal: aborted.signal,
    })).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('preserves UTF-8 BOM and exact revision metadata through export, snapshots, and restore', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('BOM')
    const content = '\uFEFF第一版'
    const bytes = encoder.encode(content)
    const digest = ctx.patentCase.digestContent(bytes)
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'bom.txt',
      documentType: 'other',
      content,
      mediaType: 'text/plain',
    })
    const exported = await ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/bom.txt',
    }, signal())
    expect(exported).toMatchObject({
      contentDigest: digest,
      byteLength: bytes.byteLength,
    })
    await expect(readFile(join(seeder.workspace, 'exports', 'bom.txt'))).resolves.toEqual(Buffer.from(bytes))
    const snapshot = await ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000060' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: 'BOM 快照',
    }, signal())
    expect(snapshot.snapshot).toMatchObject({
      mediaType: 'text/plain',
      byteLength: bytes.byteLength,
      contentDigest: digest,
      relativePath: 'bom.txt',
    })
    const restored = await ctx.patentWriting.restoreDocumentSnapshotCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000062' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      snapshotRecordId: snapshot.snapshot.recordId,
    }, signal())
    expect(restored.contentDigest).toBe(digest)
    const restoredRevision = await ctx.patentWriting.restoreDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000063' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      sourceRevisionId: seeded.revisionId,
    }, signal())
    expect(restoredRevision.contentDigest).toBe(digest)
  })

  it('extracts DOCX text and recoverable problems from committed writing and adopted file resources', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('DOCX')
    const docx = renderDocx('# 标题\n\n正文内容\n\n- 条目一')
    const adopted = await seeder.seedMaterial({
      relativePath: 'input.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: docx,
      projectId,
    })
    const extracted = await ctx.patentWriting.extractDocxDocument(
      seeder.matterId,
      adopted.resourceId,
      adopted.revisionId,
      signal(),
    )
    expect(extracted).toMatchObject({
      matterId: seeder.matterId,
      resourceId: adopted.resourceId,
      revisionId: adopted.revisionId,
      relativePath: 'input.docx',
      contentDigest: adopted.contentDigest,
      problems: [],
    })
    expect(extracted.text).toContain('标题')
    expect(extracted.text).toContain('正文内容')
    expect(extracted.sections.length).toBeGreaterThan(0)
    const head = await ctx.patentWriting.extractDocxDocument(
      seeder.matterId,
      adopted.resourceId,
      null,
      signal(),
    )
    expect(head.revisionId).toBe(adopted.revisionId)
    const writing = await seeder.seedDocument({
      projectId,
      relativePath: 'writing.md',
      documentType: 'other',
      content: 'text-only',
    })
    await expect(ctx.patentWriting.extractDocxDocument(seeder.matterId, writing.resourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
    const bad = await seeder.seedMaterial({
      relativePath: 'bad.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: new Uint8Array([1, 2, 3]),
      projectId,
    })
    const broken = await ctx.patentWriting.extractDocxDocument(seeder.matterId, bad.resourceId, null, signal())
    expect(broken.text).toBe('')
    expect(broken.problems.some(problem => problem.code === 'not-a-zip')).toBe(true)
    const notDocx = await seeder.seedDocument({
      projectId,
      relativePath: 'plain.txt',
      documentType: 'other',
      content: 'text',
    })
    await expect(ctx.patentWriting.extractDocxDocument(seeder.matterId, notDocx.resourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.extractDocxDocument(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.extractDocxDocument(seeder.matterId, 'resource_bad' as ResourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.extractDocxDocument(
      seeder.matterId,
      adopted.resourceId,
      'revision_bad' as RevisionId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/invalid-input' })
  })

  it('enforces DOCX byte and archive budgets', async () => {
    const { ctx, seeder } = await setup({ documentReadMaxBytes: 2048, docxArchiveEntryLimit: 1, docxUncompressedByteLimit: 1 })
    const docx = renderDocx('# 标题\n\n正文')
    const oversized = await seeder.seedMaterial({
      relativePath: 'oversized.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: new Uint8Array(2049),
      metadataByteLength: 1,
    })
    await expect(ctx.patentWriting.extractDocxDocument(seeder.matterId, oversized.resourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/document-too-large' })
    const limited = await seeder.seedMaterial({
      relativePath: 'limited.docx',
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      bytes: docx,
      metadataByteLength: 1,
    })
    const result = await ctx.patentWriting.extractDocxDocument(seeder.matterId, limited.resourceId, null, signal())
    expect(result.byteLength).toBe(docx.byteLength)
    expect(result.problems.some(problem => problem.code === 'too-large')).toBe(true)
  })
})
