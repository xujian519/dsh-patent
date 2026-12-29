/**
 * 受管撰写服务用例共用的夹具与辅助：案件播种器、兼容身份、操作标识，以及各 spec 文件
 * 注册的临时目录与 Context 生命周期。
 * @module @deepseek-ai/dsh-patent-writing/tests/managed-writing-support
 */

import { afterEach, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase, { type CaseHostWriter, type Digest, type MatterId, type OperationContext, type OperationId, type OperationRequestFields, type ProjectId, type ResourceId, type RevisionId, type RestrictionRule } from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import type { PeerScope, Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import PatentWritingService from '../src/index.ts'
import { ADOPTED_FILE_DOMAIN_TYPE, WRITING_DOCUMENT_DOMAIN_TYPE } from '../src/case-model.ts'
import type { DocumentType } from '../src/types.ts'
import { putCaseObjectRevision, putCaseRevisionRecord, serviceProducer } from '../../patent-case/tests/case-revision.ts'

export const UTC = '2026-12-20T00:00:00.000Z'
export const encoder = new TextEncoder()
export const contexts: Context[] = []
const roots: string[] = []
/** 生成的 Operation 标识从 0x1000 起，避开各 spec 文件里写死的低位标识。 */
let operationSequence = 0x1000

export const producer = serviceProducer('patent-writing-test')

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'writing-test-guest': { readonly kind: 'writing-test-guest'; readonly guest: string }
  }
}

export const GUEST: Principal = { kind: 'writing-test-guest', guest: 'guest-one' }

export function invocationAs(principal: Principal): RemoteInvocation {
  return { peer: { principal } as PeerScope } as RemoteInvocation
}

export function record(kind: string, body: unknown): {
  readonly schemaVersion: 1
  readonly kind: string
  readonly createdAt: string
  readonly producer: typeof producer
  readonly body: unknown
} {
  return { schemaVersion: 1, kind, createdAt: UTC, producer, body }
}

export function operation(
  matterId: MatterId,
  projectId: ProjectId | null = null,
  baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[] = [],
): OperationRequestFields {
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

export class CaseSeeder {
  private lastCommit: Digest | undefined
  private pendingRefs: Digest[] = []

  private constructor(
    readonly ctx: Context,
    readonly workspace: string,
    readonly matterId: MatterId,
    readonly host: CaseHostWriter,
  ) {}

  /**
   * 开始一次写操作并生成资源与修订标识。
   * @param projectId - 资源所属项目；共享资源传 null。
   * @returns 本次写操作的上下文与新生成的标识。
   */
  private async beginResource(projectId: ProjectId | null): Promise<{
    readonly context: OperationContext
    readonly resourceId: ResourceId
    readonly revisionId: RevisionId
  }> {
    const begin = await this.ctx.patentCase.beginOperation(operation(this.matterId, projectId))
    return {
      context: begin.context,
      resourceId: this.ctx.patentCase.createId('resource'),
      revisionId: this.ctx.patentCase.createId('revision'),
    }
  }

  /**
   * 登记一条案件资源记录。
   * @param input - 写操作上下文、资源标识、领域类型与可选的项目。
   */
  private async putResourceRecord(input: {
    readonly context: OperationContext
    readonly resourceId: ResourceId
    readonly domainType: string
    readonly projectId?: ProjectId
  }): Promise<void> {
    await this.host.putCaseRecord(input.context, this.workspace, record('case.resource', {
      resourceId: input.resourceId,
      scope: input.projectId === undefined ? 'shared' : 'project',
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      domainType: input.domainType,
      operationId: input.context.operationId,
    }))
  }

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
    const { context, resourceId, revisionId } = await this.beginResource(input.projectId)
    await this.putResourceRecord({
      context,
      resourceId,
      domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
      projectId: input.projectId,
    })
    const metadata = await this.host.putCaseRecord(context, this.workspace, record(WRITING_DOCUMENT_DOMAIN_TYPE, {
      resourceId,
      projectId: input.projectId,
      relativePath: input.relativePath,
      documentType: input.documentType,
      operationId: context.operationId,
    }))
    await putCaseObjectRevision(this.host, context, this.workspace, {
      bytes: typeof input.content === 'string' ? encoder.encode(input.content) : input.content,
      revisionId,
      resourceId,
      mediaType: input.mediaType ?? 'text/markdown',
      domainRecordIds: [metadata.digest],
      producer,
      createdAt: UTC,
    })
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
    await putCaseObjectRevision(this.host, begin.context, this.workspace, {
      bytes: encoder.encode(input.content),
      revisionId,
      resourceId: input.resourceId,
      mediaType: 'text/markdown',
      parentRevisionIds: [input.parentRevisionId],
      domainRecordIds: [input.metadataRecordId],
      producer,
      createdAt: UTC,
    })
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
    const { context, resourceId, revisionId } = await this.beginResource(input.projectId ?? null)
    await this.putResourceRecord({
      context,
      resourceId,
      domainType: ADOPTED_FILE_DOMAIN_TYPE,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    })
    const object = await this.host.putCaseObject(context, this.workspace, input.bytes)
    const metadata = await this.host.putCaseRecord(context, this.workspace, record(ADOPTED_FILE_DOMAIN_TYPE, {
      resourceId,
      revisionId,
      relativePath: input.relativePath,
      contentRole: 'received-original',
      digest: object.digest.slice('sha256:'.length),
      byteLength: input.metadataByteLength ?? input.bytes.byteLength,
      mediaType: input.mediaType,
      ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
      operationId: context.operationId,
    }))
    await putCaseRevisionRecord(this.host, context, this.workspace, {
      revisionId,
      resourceId,
      snapshotDigest: object.digest,
      mediaType: input.mediaType,
      byteLength: input.bytes.byteLength,
      domainRecordIds: [metadata.digest],
      producer,
      createdAt: UTC,
    })
    await this.commit([{ resourceId, revisionId }], [metadata.digest])
    return { resourceId, revisionId, contentDigest: object.digest }
  }
}

export async function setup(options: {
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

export function signal(): AbortSignal {
  return new AbortController().signal
}

/** Register the shared lifecycle hooks in the importing spec file. */
export function useSpecLifecycle(): void {
  afterEach(async () => {
    vi.restoreAllMocks()
    for (const context of contexts.splice(0)) await context.fiber.dispose()
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
  })
}
