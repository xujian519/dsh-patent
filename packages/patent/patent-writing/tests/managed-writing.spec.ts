import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase, {
  type CaseHostWriter,
  type Digest,
  type MatterId,
  type OperationId,
  type ProjectId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import PatentWritingService from '../src/index.ts'
import {
  ADOPTED_FILE_DOMAIN_TYPE,
  WRITING_DOCUMENT_DOMAIN_TYPE,
} from '../src/case-model.ts'
import type { DocumentType } from '../src/types.ts'

const UTC = '2026-12-20T00:00:00.000Z'
const encoder = new TextEncoder()
const contexts: Context[] = []
const roots: string[] = []
let operationSequence = 0

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const producer = {
  kind: 'service',
  id: 'patent-writing-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

function record(kind: string, body: unknown): {
  readonly schemaVersion: 1
  readonly kind: string
  readonly createdAt: string
  readonly producer: typeof producer
  readonly body: unknown
} {
  return { schemaVersion: 1, kind, createdAt: UTC, producer, body }
}

function operation(
  matterId: MatterId,
  projectId: ProjectId | null = null,
  baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[] = [],
): {
  readonly operationId: OperationId
  readonly requestDigest: Digest
  readonly matterId: MatterId
  readonly projectId: ProjectId | null
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly restrictionGeneration: number
  readonly action: string
} {
  operationSequence += 1
  const hex = operationSequence.toString(16).padStart(32, '0')
  return {
    operationId: `operation_${hex}` as OperationId,
    requestDigest: `sha256:${hex.repeat(2)}` as Digest,
    matterId,
    projectId,
    baseRevisions,
    restrictionGeneration: 0,
    action: 'case.seed',
  }
}

class CaseSeeder {
  private lastCommit: Digest | undefined
  private pendingRefs: Digest[] = []

  private constructor(
    readonly ctx: Context,
    readonly workspace: string,
    readonly matterId: MatterId,
    readonly host: CaseHostWriter,
  ) {}

  static async create(ctx: Context, workspace: string): Promise<CaseSeeder> {
    const matterId = ctx.patentCase.createId('matter')
    const host = createCaseHostWriter(ctx.patentCase)
    const seeder = new CaseSeeder(ctx, workspace, matterId, host)
    const begin = await ctx.patentCase.beginOperation(operation(matterId))
    await host.initializeCasePackage(begin.context, workspace, record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: begin.context.operationId,
    }))
    return seeder
  }

  private async commit(
    revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[],
    recordRefs: readonly Digest[] = [],
  ): Promise<Digest> {
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId))
    const published = await this.host.publishCaseCommit(begin.context, this.workspace, record('case.commit', {
      operationId: begin.context.operationId,
      parentCommitIds: this.lastCommit === undefined ? [] : [this.lastCommit],
      revisions,
      recordRefs: [...this.pendingRefs, ...recordRefs],
      restrictionGeneration: 0,
    }))
    this.pendingRefs = []
    this.lastCommit = published.digest
    return published.digest
  }

  async seedProject(title?: string): Promise<ProjectId> {
    const projectId = this.ctx.patentCase.createId('project')
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId, projectId))
    const written = await this.host.putCaseRecord(begin.context, this.workspace, record('patent.adoption.project', {
      projectId,
      kind: 'application-drafting',
      ...(title === undefined ? {} : { title }),
      operationId: begin.context.operationId,
    }))
    this.pendingRefs.push(written.digest)
    return projectId
  }

  async seedDocument(input: {
    readonly projectId: ProjectId
    readonly relativePath: string
    readonly documentType: DocumentType
    readonly content: string | Uint8Array<ArrayBuffer>
  }): Promise<{
    readonly resourceId: ResourceId
    readonly revisionId: RevisionId
    readonly metadataRecordId: Digest
    readonly commitDigest: Digest
  }> {
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId, input.projectId))
    const resourceId = this.ctx.patentCase.createId('resource')
    const revisionId = this.ctx.patentCase.createId('revision')
    await this.host.putCaseRecord(begin.context, this.workspace, record('case.resource', {
      resourceId,
      scope: 'project',
      projectId: input.projectId,
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      operationId: begin.context.operationId,
    }))
    const metadata = await this.host.putCaseRecord(begin.context, this.workspace, record(WRITING_DOCUMENT_DOMAIN_TYPE, {
      resourceId,
      projectId: input.projectId,
      relativePath: input.relativePath,
      documentType: input.documentType,
      operationId: begin.context.operationId,
    }))
    const bytes = typeof input.content === 'string' ? encoder.encode(input.content) : input.content
    const object = await this.host.putCaseObject(begin.context, this.workspace, bytes)
    await this.host.putCaseRecord(begin.context, this.workspace, record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: 'text/markdown',
      byteLength: bytes.byteLength,
      domainRecordIds: [metadata.digest],
    }))
    const commitDigest = await this.commit([{ resourceId, revisionId }])
    return { resourceId, revisionId, metadataRecordId: metadata.digest, commitDigest }
  }

  async seedRevision(input: {
    readonly projectId: ProjectId
    readonly resourceId: ResourceId
    readonly metadataRecordId: Digest
    readonly parentRevisionId: RevisionId
    readonly content: string
  }): Promise<{ readonly revisionId: RevisionId; readonly commitDigest: Digest }> {
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId, input.projectId))
    const revisionId = this.ctx.patentCase.createId('revision')
    const bytes = encoder.encode(input.content)
    const object = await this.host.putCaseObject(begin.context, this.workspace, bytes)
    await this.host.putCaseRecord(begin.context, this.workspace, record('case.revision', {
      revisionId,
      resourceId: input.resourceId,
      parentRevisionIds: [input.parentRevisionId],
      snapshotDigest: object.digest,
      mediaType: 'text/markdown',
      byteLength: bytes.byteLength,
      domainRecordIds: [input.metadataRecordId],
    }))
    const commitDigest = await this.commit([{ resourceId: input.resourceId, revisionId }])
    return { revisionId, commitDigest }
  }

  async seedMaterial(input: {
    readonly relativePath: string
    readonly mediaType: string
    readonly bytes: Uint8Array<ArrayBuffer>
    readonly projectId?: ProjectId
  }): Promise<{
    readonly resourceId: ResourceId
    readonly revisionId: RevisionId
    readonly contentDigest: Digest
  }> {
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId, input.projectId ?? null))
    const resourceId = this.ctx.patentCase.createId('resource')
    const revisionId = this.ctx.patentCase.createId('revision')
    await this.host.putCaseRecord(begin.context, this.workspace, record('case.resource', {
      resourceId,
      scope: input.projectId === undefined ? 'shared' : 'project',
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      domainType: ADOPTED_FILE_DOMAIN_TYPE,
      operationId: begin.context.operationId,
    }))
    const object = await this.host.putCaseObject(begin.context, this.workspace, input.bytes)
    const metadata = await this.host.putCaseRecord(begin.context, this.workspace, record(ADOPTED_FILE_DOMAIN_TYPE, {
      resourceId,
      revisionId,
      relativePath: input.relativePath,
      contentRole: 'received-original',
      digest: object.digest.slice('sha256:'.length),
      byteLength: input.bytes.byteLength,
      mediaType: input.mediaType,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      operationId: begin.context.operationId,
    }))
    await this.host.putCaseRecord(begin.context, this.workspace, record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: input.mediaType,
      byteLength: input.bytes.byteLength,
      domainRecordIds: [metadata.digest],
    }))
    await this.commit([{ resourceId, revisionId }], [metadata.digest])
    return { resourceId, revisionId, contentDigest: object.digest }
  }
}

async function setup(options: { readonly materialListLimit?: number; readonly materialReadMaxBytes?: number } = {}): Promise<{
  readonly ctx: Context
  readonly workspace: string
  readonly seeder: CaseSeeder
}> {
  const root = await mkdtemp(join(tmpdir(), 'patent-writing-managed-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const deviceRoot = join(root, 'device')
  await mkdir(workspace, { recursive: true })
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  await ctx.plugin(PatentWritingService, { workspaceRoot: workspace, ...options })
  const seeder = await CaseSeeder.create(ctx, workspace)
  return { ctx, workspace, seeder }
}

function signal(): AbortSignal {
  return new AbortController().signal
}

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
      .rejects.toMatchObject({ code: 'WRITING_DOCUMENT_UNREADABLE' })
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
      .rejects.toMatchObject({ code: 'WRITING_MATERIAL_TOO_LARGE' })
    await expect(ctx.patentWriting.openMaterial(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_MATERIAL_NOT_FOUND' })
    await expect(ctx.patentWriting.listDocuments(
      'matter_bad' as MatterId,
      'project_ffffffffffffffffffffffffffffffff' as ProjectId,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.listDocuments(
      seeder.matterId,
      'project_bad' as ProjectId,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      'resource_ffffffffffffffffffffffffffffffff' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_DOCUMENT_NOT_FOUND' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      'resource_bad' as ResourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      material.resourceId,
      null,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_DOCUMENT_NOT_FOUND' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      material.resourceId,
      'revision_bad' as RevisionId,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.readDocument(
      seeder.matterId,
      material.resourceId,
      'revision_00000000000000000000000000000000' as RevisionId,
      signal(),
    )).rejects.toMatchObject({ code: 'WRITING_DOCUMENT_NOT_FOUND' })
  })

  it('rejects invalid configuration and missing patentCase', async () => {
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: undefined as never })).toThrow(/workspaceRoot/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: ' ' })).toThrow(/workspaceRoot/u)
    expect(new PatentWritingService(new Context(), { workspaceRoot: '/tmp/workspace' })).toBeInstanceOf(PatentWritingService)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', materialListLimit: 0 }))
      .toThrow(/materialListLimit/u)
    expect(() => new PatentWritingService(new Context(), { workspaceRoot: '/tmp', materialReadMaxBytes: 1023 }))
      .toThrow(/materialReadMaxBytes/u)
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PatentWritingService, { workspaceRoot: '/tmp/workspace' })
    await expect(ctx.patentWriting.listAuthorizedMatters(signal()))
      .rejects.toMatchObject({ code: 'WRITING_SERVICE_UNAVAILABLE' })
  })
})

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
    }, signal())).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      ...request,
      operationId: 'operation_00000000000000000000000000000002' as OperationId,
      relativePath: 'existing.md',
    }, signal())).rejects.toMatchObject({ code: 'WRITING_DOCUMENT_CONFLICT' })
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
    }, signal())).rejects.toMatchObject({ code: 'WRITING_REVISION_STALE' })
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
    }, signal())).rejects.toMatchObject({ code: 'WRITING_DOCUMENT_NOT_FOUND' })
    await expect(ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000006' as OperationId,
      projectId,
      relativePath: '../escape.md',
      documentType: 'other',
      content: 'bad',
    }, signal())).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.createDocumentCandidate('matter_bad' as MatterId, {
      ...baseRequest,
      operationId: 'operation_00000000000000000000000000000007' as OperationId,
      projectId,
    } as never, signal())).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      ...baseRequest,
      resourceId: 'resource_bad' as ResourceId,
    }, signal())).rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
    await expect(ctx.patentWriting.saveDocumentCandidate('matter_bad' as MatterId, baseRequest, signal()))
      .rejects.toMatchObject({ code: 'WRITING_INVALID_INPUT' })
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
    }, signal())).rejects.toMatchObject({ code: 'WRITING_DOCUMENT_CONFLICT' })
  })
})
