import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { renderDocx } from '@deepseek-ai/dsh-docx-kit'
import PatentCase, {
  PatentCaseProtocolError,
  type ActorId,
  type CaseHostWriter,
  type DeviceId,
  type RecordProducer,
  type Digest,
  type MatterId,
  type OperationId,
  type ProjectId,
  type ResourceId,
  type RevisionId,
  type RestrictionRule,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import type { PeerScope, Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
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
  vi.restoreAllMocks()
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

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'writing-test-guest': { readonly kind: 'writing-test-guest'; readonly guest: string }
  }
}

const GUEST: Principal = { kind: 'writing-test-guest', guest: 'guest-one' }

function invocationAs(principal: Principal): RemoteInvocation {
  return { peer: { principal } as PeerScope } as RemoteInvocation
}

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

  async seedRestriction(generation: number, rules?: readonly RestrictionRule[]): Promise<Digest> {
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId))
    const written = await this.host.putCaseRecord(begin.context, this.workspace, record('case.restriction', {
      restrictionId: `restriction_${generation.toString(16).padStart(32, '0')}`,
      generation,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: rules ?? [{ ruleId: `rule-${generation}`, effect: 'deny', action: 'deny' }],
      operationId: begin.context.operationId,
    }))
    this.pendingRefs.push(written.digest)
    return written.digest
  }

  async seedDocument(input: {
    readonly projectId: ProjectId
    readonly relativePath: string
    readonly documentType: DocumentType
    readonly content: string | Uint8Array<ArrayBuffer>
    readonly mediaType?: string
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
      mediaType: input.mediaType ?? 'text/markdown',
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
    readonly bytes: Uint8Array
    readonly projectId?: ProjectId
    readonly metadataByteLength?: number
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
      byteLength: input.metadataByteLength ?? input.bytes.byteLength,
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

const seedProducer: RecordProducer = {
  kind: 'service',
  id: producer.id,
  version: producer.version,
  actorName: producer.actorName,
  actorId: producer.actorId as ActorId,
  deviceId: producer.deviceId as DeviceId,
}

async function setup(options: {
  readonly materialListLimit?: number
  readonly materialReadMaxBytes?: number
  readonly documentReadMaxBytes?: number
  readonly docxArchiveEntryLimit?: number
  readonly docxUncompressedByteLimit?: number
} = {}): Promise<{
  readonly ctx: Context
  readonly workspace: string
  readonly seeder: CaseSeeder
}> {
  const root = await mkdtemp(join(tmpdir(), 'patent-writing-managed-'))
  roots.push(root)
  const workspace = join(root, 'workspace')
  const deviceRoot = join(root, 'device')
  await mkdir(workspace, { recursive: true })
  const canonicalWorkspace = await realpath(workspace)
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(PatentCase, { deviceRoot, workspaces: [canonicalWorkspace] })
  await ctx.plugin(PatentWritingService, { workspaceRoot: canonicalWorkspace, ...options })
  const seeder = await CaseSeeder.create(ctx, canonicalWorkspace)
  return { ctx, workspace: canonicalWorkspace, seeder }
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
      await expect(invalidCtx.plugin(PatentWritingService, invalidConfig))
        .rejects.toMatchObject({ code: 'INVALID_CONFIG' })
    }
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(PatentWritingService, { workspaceRoot: '/tmp/workspace' })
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
      producer: seedProducer,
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

describe('PatentWritingService authorization and restrictions', () => {
  const policyDenied = {
    code: 'writing/operation-not-allowed',
    details: { patentCaseCode: 'POLICY_DENIED' },
  }

  async function expectPolicyDenied(promise: Promise<unknown>, ruleId: string): Promise<void> {
    const failure = await promise.catch((error: unknown) => error)
    expect(failure).toMatchObject(policyDenied)
    expect((failure as Error).message).toContain(ruleId)
  }
  it('checks read and write case authorization per call and rejects late calls after revocation', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('授权')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'authorized.md',
      documentType: 'other',
      content: '基准',
    })
    const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
    const guestWriting = guestContext.get('patentWriting') as PatentWritingService
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'guest-editor',
    }
    const draft = { ...scope, editSequence: 1, content: '访客草稿' }
    const exportRequest = {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt' as const,
      relativePath: 'exports/guest.txt',
    }
    const denied = {
      code: 'writing/operation-not-allowed',
      details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
    }
    await expect(guestWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(denied)
    let allowWrite = false
    const dispose = ctx.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'writing-test-guest'
      && request.matterId === seeder.matterId
      && (request.capability === 'read' || allowWrite))
    try {
      await expect(guestWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
        .resolves.toMatchObject({ content: '基准', revisionId: seeded.revisionId })
      await expect(guestWriting.writeRecoveryDraft(seeder.matterId, draft, signal())).rejects.toMatchObject(denied)
      await expect(guestWriting.clearRecoveryDraft(seeder.matterId, scope, signal())).rejects.toMatchObject(denied)
      await expect(guestWriting.exportDocument(seeder.matterId, exportRequest, signal())).rejects.toMatchObject(denied)
      await expect(guestWriting.rebuildLocalIndex(seeder.matterId, signal())).rejects.toMatchObject(denied)
      allowWrite = true
      await expect(guestWriting.writeRecoveryDraft(seeder.matterId, draft, signal()))
        .resolves.toMatchObject({ status: 'applied', draft: { content: '访客草稿' } })
      await expect(guestWriting.exportDocument(seeder.matterId, exportRequest, signal()))
        .resolves.toMatchObject({ relativePath: 'exports/guest.txt' })
      await expect(guestWriting.rebuildLocalIndex(seeder.matterId, signal()))
        .resolves.toMatchObject({ matterId: seeder.matterId })
    } finally {
      dispose()
    }
    await expect(guestWriting.writeRecoveryDraft(seeder.matterId, draft, signal())).rejects.toMatchObject(denied)
    await expect(guestWriting.readRecoveryDraft(seeder.matterId, scope, signal())).rejects.toMatchObject(denied)
    await expect(guestWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal())).rejects.toMatchObject(denied)
  })

  it('rejects a staged candidate write when authorization is revoked after operation start', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('撤销')
    const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
    const guestWriting = guestContext.get('patentWriting') as PatentWritingService
    const dispose = ctx.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'writing-test-guest' && request.matterId === seeder.matterId)
    const originalBegin = ctx.patentCase.beginOperation.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'beginOperation').mockImplementation(async (request) => {
      const started = await originalBegin(request)
      if ((request as { readonly action?: unknown }).action === 'writing.document.create') dispose()
      return started
    })
    const operationId = 'operation_00000000000000000000000000000080' as OperationId
    await expect(guestWriting.createDocumentCandidate(seeder.matterId, {
      operationId,
      projectId,
      relativePath: 'revoked.md',
      documentType: 'other',
      content: '不应登记',
    }, signal())).rejects.toMatchObject({
      code: 'writing/operation-not-allowed',
      details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
    })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.candidates.find(candidate => candidate.operationId === operationId)).toBeUndefined()
  })

  it('evaluates restriction actions across reads, writes, exports, snapshots, and recovery drafts', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('限制')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'restricted.md',
      documentType: 'other',
      content: '受限正文',
    })
    const allowed = await seeder.seedDocument({
      projectId,
      relativePath: 'allowed.md',
      documentType: 'other',
      content: '允许正文',
    })
    await seeder.seedRestriction(1, [
      {
        ruleId: 'no-save-seeded',
        effect: 'deny',
        action: 'writing.document.save',
        selectors: { resourceIds: [seeded.resourceId] },
      },
      { ruleId: 'no-snapshot', effect: 'deny', action: 'writing.document.snapshot.create' },
      { ruleId: 'no-adopt', effect: 'deny', action: 'writing.document.adopt' },
      { ruleId: 'no-export', effect: 'deny', action: 'writing.document.export' },
      { ruleId: 'no-recovery-write', effect: 'deny', action: 'writing.recovery.write' },
      { ruleId: 'no-recovery-read', effect: 'deny', action: 'writing.recovery.read' },
      { ruleId: 'no-recovery-clear', effect: 'deny', action: 'writing.recovery.clear' },
    ])
    await expectPolicyDenied(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000081' as OperationId,
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      content: '禁止保存',
    }, signal()), 'no-save-seeded')
    await expect(ctx.patentWriting.saveDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000082' as OperationId,
      resourceId: allowed.resourceId,
      baseRevisionId: allowed.revisionId,
      content: '允许保存',
    }, signal())).resolves.toMatchObject({ status: 'recorded', resourceId: allowed.resourceId })
    await expect(ctx.patentWriting.renameDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000083' as OperationId,
      resourceId: allowed.resourceId,
      baseRevisionId: allowed.revisionId,
      relativePath: 'renamed.md',
    }, signal())).resolves.toMatchObject({ status: 'recorded' })
    await expectPolicyDenied(ctx.patentWriting.createDocumentSnapshot(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000084' as OperationId,
      resourceId: seeded.resourceId,
      revisionId: null,
      name: '禁止快照',
    }, signal()), 'no-snapshot')
    const candidate = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000085' as OperationId,
      projectId,
      relativePath: 'candidate-for-adopt.md',
      documentType: 'other',
      content: '待采纳',
    }, signal())
    await expectPolicyDenied(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000086' as OperationId,
      candidateId: candidate.candidateId,
    }, signal()), 'no-adopt')
    await expectPolicyDenied(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/blocked.txt',
    }, signal()), 'no-export')
    const scope = {
      resourceId: seeded.resourceId,
      baseRevisionId: seeded.revisionId,
      editorInstanceId: 'restricted-editor',
    }
    await expectPolicyDenied(ctx.patentWriting.writeRecoveryDraft(seeder.matterId, {
      ...scope,
      editSequence: 1,
      content: '禁止恢复稿',
    }, signal()), 'no-recovery-write')
    await expectPolicyDenied(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal()), 'no-recovery-read')
    await expectPolicyDenied(ctx.patentWriting.clearRecoveryDraft(seeder.matterId, scope, signal()), 'no-recovery-clear')
    await seeder.seedRestriction(2, [{ ruleId: 'deny-all', effect: 'deny', action: '*' }])
    await expectPolicyDenied(ctx.patentWriting.openCase(seeder.matterId, signal()), 'deny-all')
    await expect(ctx.patentWriting.listDocuments(seeder.matterId, projectId, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.listMaterials(seeder.matterId, signal())).rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.analyzeDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.listDocumentVersions(seeder.matterId, seeded.resourceId, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.listDocumentSnapshots(seeder.matterId, seeded.resourceId, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.extractDocxDocument(seeder.matterId, seeded.resourceId, null, signal()))
      .rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.readLocalIndex(seeder.matterId, signal())).rejects.toMatchObject(policyDenied)
    await expect(ctx.patentWriting.rebuildLocalIndex(seeder.matterId, signal())).rejects.toMatchObject(policyDenied)
  })

  it('fails closed when a restriction selector lacks request attributes', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('阻断')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'blocked.md',
      documentType: 'other',
      content: '正文',
    })
    await seeder.seedRestriction(1, [{
      ruleId: 'needs-purpose',
      effect: 'deny',
      action: 'writing.document.read',
      selectors: { purposes: ['analysis'] },
    }])
    await expectPolicyDenied(
      ctx.patentWriting.readDocument(seeder.matterId, seeded.resourceId, null, signal()),
      'purposes',
    )
  })

  it('rejects a staged candidate after restriction generation advances and keeps retries rejected', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('失效')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000090' as OperationId,
      projectId,
      relativePath: 'stale.md',
      documentType: 'other',
      content: '旧代次候选',
    }, signal())
    await seeder.seedRestriction(1)
    const adoptOperationId = 'operation_00000000000000000000000000000091' as OperationId
    const request = { operationId: adoptOperationId, candidateId: created.candidateId }
    const first = await ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, request, signal())
      .catch((error: unknown) => error)
    expect(first).toMatchObject({
      code: 'writing/revision-stale',
    })
    expect((first as Error).message).toContain('旧的内容限制代次')
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, request, signal()))
      .rejects.toMatchObject({ code: 'writing/revision-stale' })
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.records.some(state =>
      state.status === 'valid'
      && state.record.kind === 'case.commit'
      && state.record.body.operationId === adoptOperationId)).toBe(false)
  })

  it('rejects a late commit when restriction generation changes before publication', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('迟到')
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_00000000000000000000000000000092' as OperationId,
      projectId,
      relativePath: 'late.md',
      documentType: 'other',
      content: '迟到提交',
    }, signal())
    const originalReadObject = ctx.patentCase.readCaseObject.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readCaseObject').mockImplementationOnce(async (...args) => {
      const result = await originalReadObject(...args)
      await seeder.seedRestriction(1)
      return result
    })
    const adoptOperationId = 'operation_00000000000000000000000000000093' as OperationId
    await expect(ctx.patentWriting.adoptDocumentCandidate(seeder.matterId, {
      operationId: adoptOperationId,
      candidateId: created.candidateId,
    }, signal())).rejects.toMatchObject({
      code: 'writing/restriction-changed',
      details: { patentCaseCode: 'RESTRICTION_CHANGED' },
    })
    vi.restoreAllMocks()
    const projection = await ctx.patentCase.readCaseProjection(seeder.workspace, seeder.matterId)
    expect(projection.records.some(state =>
      state.status === 'valid'
      && state.record.kind === 'case.commit'
      && state.record.body.operationId === adoptOperationId)).toBe(false)
  })

  it('rechecks write authorization inside a queued recovery write before side effects', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('排队授权')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'queued-authorization.md',
      documentType: 'other',
      content: '基准',
    })
    const created = await ctx.patentWriting.createDocumentCandidate(seeder.matterId, {
      operationId: 'operation_000000000000000000000000000000a0' as OperationId,
      projectId,
      relativePath: 'queued-adopt.md',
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
      operationId: 'operation_000000000000000000000000000000a1' as OperationId,
      candidateId: created.candidateId,
    }, signal())
    await enteredPromise
    let allowWrite = true
    let writeChecked!: () => void
    const writeCheckedPromise = new Promise<void>((resolve) => { writeChecked = resolve })
    const dispose = ctx.patentCase.registerAccessAuthorizer((request) => {
      if (request.principal.kind !== 'writing-test-guest' || request.matterId !== seeder.matterId) return false
      if (request.capability === 'write') {
        writeChecked()
        return allowWrite
      }
      return request.capability === 'read'
    })
    try {
      const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
      const guestWriting = guestContext.get('patentWriting') as PatentWritingService
      const scope = {
        resourceId: seeded.resourceId,
        baseRevisionId: seeded.revisionId,
        editorInstanceId: 'queued-auth',
      }
      const queued = guestWriting.writeRecoveryDraft(seeder.matterId, {
        ...scope,
        editSequence: 1,
        content: '排队期间撤销写权限',
      }, signal())
      await writeCheckedPromise
      allowWrite = false
      release()
      await adopting
      await expect(queued).rejects.toMatchObject({
        code: 'writing/operation-not-allowed',
        details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
      })
      await expect(ctx.patentWriting.readRecoveryDraft(seeder.matterId, scope, signal())).resolves.toBeNull()
    } finally {
      release()
      dispose()
    }
  })

  it('rechecks write authorization after loading a document for export', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('导出撤销')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'export-revocation.md',
      documentType: 'other',
      content: '导出正文',
    })
    let allowWrite = true
    const dispose = ctx.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'writing-test-guest'
      && request.matterId === seeder.matterId
      && (request.capability === 'read' || allowWrite))
    try {
      const guestContext = ctx.extend({ invocation: invocationAs(GUEST) })
      const guestWriting = guestContext.get('patentWriting') as PatentWritingService
      const originalReadRevision = ctx.patentCase.readCaseRevision.bind(ctx.patentCase)
      vi.spyOn(ctx.patentCase, 'readCaseRevision').mockImplementationOnce(async (...args) => {
        const result = await originalReadRevision(...args)
        allowWrite = false
        return result
      })
      await expect(guestWriting.exportDocument(seeder.matterId, {
        resourceId: seeded.resourceId,
        revisionId: null,
        format: 'txt',
        relativePath: 'exports/revoked.txt',
      }, signal())).rejects.toMatchObject({
        code: 'writing/operation-not-allowed',
        details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
      })
      expect(existsSync(join(seeder.workspace, 'exports', 'revoked.txt'))).toBe(false)
    } finally {
      dispose()
    }
  })

  it('re-evaluates restrictions immediately before exporting', async () => {
    const { ctx, seeder } = await setup()
    const projectId = await seeder.seedProject('导出限制')
    const seeded = await seeder.seedDocument({
      projectId,
      relativePath: 'export-restriction.md',
      documentType: 'other',
      content: '导出正文',
    })
    const originalReadRevision = ctx.patentCase.readCaseRevision.bind(ctx.patentCase)
    vi.spyOn(ctx.patentCase, 'readCaseRevision').mockImplementationOnce(async (...args) => {
      const result = await originalReadRevision(...args)
      await seeder.seedRestriction(1, [{
        ruleId: 'late-export',
        effect: 'deny',
        action: 'writing.document.export',
      }])
      return result
    })
    await expectPolicyDenied(ctx.patentWriting.exportDocument(seeder.matterId, {
      resourceId: seeded.resourceId,
      revisionId: null,
      format: 'txt',
      relativePath: 'exports/late-blocked.txt',
    }, signal()), 'late-export')
    expect(existsSync(join(seeder.workspace, 'exports', 'late-blocked.txt'))).toBe(false)
  })
})
