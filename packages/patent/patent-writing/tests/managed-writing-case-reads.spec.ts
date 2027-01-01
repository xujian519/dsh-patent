import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { MatterId, ProjectId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import PatentWritingService from '../src/index.ts'
import { contexts, setup, signal, useSpecLifecycle } from './managed-writing-support.ts'

useSpecLifecycle()

describe('PatentWritingService managed case reads', () => {
  it('lists visible cases, projects, and committed documents from public case state', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const secondProjectId = await seeder.seedProject('Beta')
    const untitledProjectId = await seeder.seedProject()
    const spec = await seeder.seedDocument({
      projectId,
      relativePath: 'spec.md',
      documentType: 'spec',
      content: '说明书正文',
    })
    const claims = await seeder.seedDocument({
      projectId,
      relativePath: 'claims.md',
      documentType: 'claims',
      content: '1. 一种装置。',
    })

    await expect(ctx.patentWriting.listAuthorizedMatters(signal())).resolves.toEqual([seeder.matterId])
    const detail = await ctx.patentWriting.openCase(seeder.matterId, signal())
    expect(detail.matterId).toBe(seeder.matterId)
    expect(detail.projects.map(project => project.projectId)).toContain(projectId)
    expect(detail.projects.map(project => project.projectId)).toContain(secondProjectId)
    expect(detail.projects.map(project => project.projectId)).toContain(untitledProjectId)
    expect(detail.projects.find(project => project.projectId === projectId)?.title).toBe('Alpha')
    expect(detail.projects.find(project => project.projectId === untitledProjectId)?.title).toBeUndefined()
    expect(detail.projects.find(project => project.projectId === projectId)?.documents.map(document => document.relativePath)).toEqual([
      'claims.md', 'spec.md',
    ])
    const listed = await ctx.patentWriting.listDocuments(seeder.matterId, projectId, signal())
    expect(listed.map(document => document.resourceId)).toEqual([claims.resourceId, spec.resourceId])
    expect((await ctx.patentWriting.listDocuments(seeder.matterId, secondProjectId, signal()))).toEqual([])
  })

  it('reads exact committed document revisions and analyzes their text', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('起草')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'claims.md',
      documentType: 'claims',
      content: '权利要求书\n1. 一种装置。\n2. 根据权利要求1所述的装置。',
    })
    const document = await ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal())
    expect(document).toMatchObject({
      matterId: seeder.matterId,
      projectId,
      resourceId: seeded.resourceId,
      revisionId: seeded.revisionId,
      relativePath: 'claims.md',
      documentType: 'claims',
      parentRevisionIds: [],
      content: '权利要求书\n1. 一种装置。\n2. 根据权利要求1所述的装置。',
    })
    expect(document.contentDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    const next = await seeder.seedRevision({
      projectId,
      resourceId: seeded.resourceId,
      metadataRecordId: seeded.metadataRecordId,
      parentRevisionId: seeded.revisionId,
      content: '权利要求书\n1. 一种改进的装置。',
    })
    const explicit = await ctx.patentWriting.readDocument(
      seeder.matterId,
      seeded.resourceId,
      seeded.revisionId,
      signal(),
    )
    expect(explicit).toMatchObject({
      revisionId: seeded.revisionId,
      content: '权利要求书\n1. 一种装置。\n2. 根据权利要求1所述的装置。',
    })
    const head = await ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal())
    expect(head).toMatchObject({
      revisionId: next.revisionId,
      parentRevisionIds: [seeded.revisionId],
      content: '权利要求书\n1. 一种改进的装置。',
    })
    const oldAnalysis = await ctx.patentWriting.analyzeDocument(
      seeder.matterId,
      seeded.resourceId,
      seeded.revisionId,
      signal(),
    )
    expect(oldAnalysis.claims.map(claim => claim.number)).toEqual([1, 2])

    const analysis = await ctx.patentWriting.analyzeDocument(seeder.matterId, seeded.resourceId, null, signal())
    expect(analysis).toMatchObject({
      matterId: seeder.matterId,
      projectId,
      resourceId: seeded.resourceId,
      revisionId: next.revisionId,
      contentDigest: head.contentDigest,
      relativePath: 'claims.md',
      documentType: 'claims',
    })
    expect(analysis.claims.map(claim => claim.number)).toEqual([1])
  })

  it('F-PAT-167：analyzeDocument 随确切修订返回引用诊断字段', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('复核')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'claims.md',
      documentType: 'claims',
      content: '权利要求书\n1. 一种装置。\n2. 根据权利要求1所述的装置。\n3. 根据权利要求2至1所述的装置。',
    })
    const analysis = await ctx.patentWriting.analyzeDocument(
      seeder.matterId,
      seeded.resourceId,
      seeded.revisionId,
      signal(),
    )
    expect(analysis.claims.map(claim => claim.type)).toEqual(['independent', 'dependent', 'dependent'])
    expect(analysis.claims[2]?.references).toEqual([1, 2])
    expect(analysis.referenceIssues).toEqual([
      expect.objectContaining({
        kind: 'reversed-range', claimNumber: 3, raw: '2至1', references: [1, 2],
      }),
    ])
    expect(analysis.referenceIssues[0]?.offset).toBeGreaterThanOrEqual(0)
  })

  it('rejects invalid UTF-8 document bytes', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('Alpha')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'bad.md',
      documentType: 'other',
      content: new Uint8Array([0xff, 0xfe]),
    })
    await expect(ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/document-unreadable' })
  })

  it('lists bounded PDF materials and reads exact verified bytes with size limits', async () => {
    const { ctx, seeder } = await setup({ materialListLimit: 1 })
    const projectId = await seeder.seedProject('材料项目')
    const first = await seeder.seedMaterial({
      relativePath: '01-a.pdf',
      mediaType: 'application/pdf',
      bytes: new Uint8Array([37, 80, 68, 70, 45, 65]),
      projectId,
    })
    await seeder.seedMaterial({
      relativePath: '02-b.PDF',
      mediaType: 'application/octet-stream',
      bytes: new Uint8Array([37, 80, 68, 70, 45, 66]),
    })
    await seeder.seedMaterial({
      relativePath: '03-notes.txt',
      mediaType: 'text/plain',
      bytes: new Uint8Array([110, 111, 116, 101]),
    })
    const listed = await ctx.patentWriting.listMaterials(seeder.matterId, signal())
    expect(listed.total).toBe(2)
    expect(listed.truncated).toBe(true)
    expect(listed.materials).toHaveLength(1)
    expect(listed.materials[0]).toMatchObject({
      resourceId: first.resourceId,
      revisionId: first.revisionId,
      relativePath: '01-a.pdf',
      fileName: '01-a.pdf',
      mediaType: 'application/pdf',
      byteLength: 6,
      contentDigest: first.contentDigest,
    })
    const content = await ctx.patentWriting.openMaterial(seeder.matterId, first.resourceId, null, signal())
    expect(content.dataBase64).toBe(Buffer.from([37, 80, 68, 70, 45, 65]).toString('base64'))
    expect(content.contentDigest).toBe(first.contentDigest)
    await expect(ctx.patentWriting.openMaterial(
      seeder.matterId,
      first.resourceId,
      first.revisionId,
      signal(),
    )).resolves.toMatchObject({ contentDigest: first.contentDigest })
    const detail = await ctx.patentWriting.openCase(seeder.matterId, signal())
    expect(detail.projects.find(project => project.projectId === projectId)).toBeDefined()
  })

  it('rejects oversized material reads and invalid or missing identifiers', async () => {
    const { ctx, seeder } = await setup({ materialReadMaxBytes: 1024 })
    const material = await seeder.seedMaterial({
      relativePath: 'large.pdf',
      mediaType: 'application/pdf',
      bytes: new Uint8Array(1025),
    })
    await expect(ctx.patentWriting.openMaterial(seeder.matterId, material.resourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/material-too-large' })
    await expect(ctx.patentWriting.openMaterial(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/material-not-found' })
    await expect(ctx.patentWriting.listDocuments(
      'matter_bad' as MatterId,
      'project_ffffffffffffffffffffffffffffffff' as ProjectId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.listDocuments(
      seeder.matterId,
      'project_bad' as ProjectId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      'resource_bad' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      material.resourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/document-not-found' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      material.resourceId,
      'revision_bad' as RevisionId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/invalid-input' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      material.resourceId,
      'revision_00000000000000000000000000000000' as RevisionId,
      signal(),
    )).rejects.toMatchObject({ code: 'writing/document-not-found' })
  })

  it('rejects invalid configuration and missing patentCase', async () => {
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: undefined as never })).toThrow(/workspaceRoot/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: ' ' })).toThrow(/workspaceRoot/u)
    expect(new PatentWritingService(new Context(), { workspaceRoot: '/tmp/workspace' })).toBeInstanceOf(PatentWritingService)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', materialListLimit: 0 }))
      .toThrow(/materialListLimit/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', materialReadMaxBytes: 1023 }))
      .toThrow(/materialReadMaxBytes/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', documentReadMaxBytes: 1023 }))
      .toThrow(/documentReadMaxBytes/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', docxArchiveEntryLimit: 0 }))
      .toThrow(/docxArchiveEntryLimit/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', docxUncompressedByteLimit: 0 }))
      .toThrow(/docxUncompressedByteLimit/u)
    for (const invalidConfig of [
      { workspaceRoot: '' },
      { workspaceRoot: '/tmp/workspace', materialListLimit: 0 },
      { workspaceRoot: '/tmp/workspace', materialReadMaxBytes: 1023 },
      { workspaceRoot: '/tmp/workspace', documentReadMaxBytes: 1023 },
      { workspaceRoot: '/tmp/workspace', docxArchiveEntryLimit: 0 },
      { workspaceRoot: '/tmp/workspace', docxUncompressedByteLimit: 0 },
    ]) {
      const invalidCtx = new Context()
      contexts.push(invalidCtx)
      await expect(invalidCtx.use(PatentWritingService, invalidConfig))
        .rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    }
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.use(PatentWritingService, { workspaceRoot: '/tmp/workspace' })
    await expect(ctx.patentWriting.listAuthorizedMatters(signal()))
      .rejects.toMatchObject({ code: 'writing/service-unavailable' })
  })

  it('cancels reads and bounds exact document and material limits', async () => {
    const { ctx, seeder } = await setup({
      materialListLimit: 1,
      materialReadMaxBytes: 1024,
      documentReadMaxBytes: 1024,
    })
    const projectId = await seeder.seedProject('限值')
    const exactDocument = await seeder.seedDocument({
      projectId,
      relativePath: 'exact.md',
      documentType: 'other',
      content: 'a'.repeat(1024),
    })
    const oversizedDocument = await seeder.seedDocument({
      projectId,
      relativePath: 'large.md',
      documentType: 'other',
      content: 'a'.repeat(1025),
    })
    await expect(ctx.patentWriting.readDocument(seeder.matterId, exactDocument.resourceId, null, signal()))
      .resolves.toMatchObject({ revisionId: exactDocument.revisionId })
    await expect(ctx.patentWriting.readDocument(seeder.matterId, oversizedDocument.resourceId, null, signal()))
      .rejects.toMatchObject({ code: 'writing/document-too-large' })
    const exactMaterial = await seeder.seedMaterial({
      relativePath: 'exact.pdf',
      mediaType: 'application/pdf',
      bytes: new Uint8Array(1024),
      projectId,
    })
    await seeder.seedMaterial({
      relativePath: 'large.pdf',
      mediaType: 'application/pdf',
      bytes: new Uint8Array(1025),
      projectId,
    })
    const listed = await ctx.patentWriting.listMaterials(seeder.matterId, signal())
    expect(listed.total).toBe(2)
    expect(listed.truncated).toBe(true)
    await expect(ctx.patentWriting.openMaterial(seeder.matterId, exactMaterial.resourceId, null, signal()))
      .resolves.toMatchObject({ byteLength: 1024 })
    const controller = new AbortController()
    controller.abort()
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      exactDocument.resourceId,
      null,
      controller.signal,
    )).rejects.toMatchObject({ name: 'AbortError' })
    await expect(ctx.patentWriting.openMaterial(
      seeder.matterId,
      exactMaterial.resourceId,
      null,
      controller.signal,
    )).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('reports an explicit truncation false result at the material listing limit', async () => {
    const { ctx, seeder } = await setup({ materialListLimit: 1 })
    await seeder.seedMaterial({
      relativePath: 'only.pdf',
      mediaType: 'application/pdf',
      bytes: new Uint8Array([37, 80, 68, 70]),
    })
    const listed = await ctx.patentWriting.listMaterials(seeder.matterId, signal())
    expect(listed.total).toBe(1)
    expect(listed.truncated).toBe(false)
    expect(listed.materials).toHaveLength(1)
  })
})
