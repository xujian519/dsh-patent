/**
 * Stages immutable document candidates over the public patent-case contract without publishing commits.
 * @module @deepseek-ai/dsh-patent-writing/managed-document-writer
 */

import { z } from 'zod'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  Digest,
  MatterId,
  OperationContext,
  OperationId,
  ProjectId,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  ManagedWritingSnapshot,
  WRITING_DOCUMENT_DOMAIN_TYPE,
  candidateIdSchema,
  documentTypeSchema,
  matterIdSchema,
  operationIdSchema,
  projectIdSchema,
  relativePathSchema,
  resourceIdSchema,
  revisionIdSchema,
} from './case-model.ts'
import type { ResolvedWritingDocument } from './case-model.ts'
import { writingError } from './errors.ts'
import { readValidatedOperationResult } from './operation-replay.ts'
import type {
  AdoptedDocumentResult,
  AdoptDocumentCandidateRequest,
  CreateDocumentCandidateRequest,
  DocumentCandidateResult,
  RenameDocumentCandidateRequest,
  SaveDocumentCandidateRequest,
} from './types.ts'

const encoder = new TextEncoder()

const createRequestSchema = z.object({
  operationId: operationIdSchema,
  projectId: projectIdSchema,
  relativePath: relativePathSchema,
  documentType: documentTypeSchema,
  content: z.string(),
}).strict()

const saveRequestSchema = z.object({
  operationId: operationIdSchema,
  resourceId: resourceIdSchema,
  baseRevisionId: revisionIdSchema,
  content: z.string(),
}).strict()

const renameRequestSchema = z.object({
  operationId: operationIdSchema,
  resourceId: resourceIdSchema,
  baseRevisionId: revisionIdSchema,
  relativePath: relativePathSchema,
}).strict()

const adoptRequestSchema = z.object({
  operationId: operationIdSchema,
  candidateId: candidateIdSchema,
  materializeRelativePath: relativePathSchema.optional(),
}).strict()

const WRITING_DOCUMENT_RECORD_KIND = WRITING_DOCUMENT_DOMAIN_TYPE

/** Trusted service identity recorded on candidate records and metadata. */
export interface WritingRecordProducer {
  /** Stable host service identifier. */
  readonly id: string
  /** Installed service implementation version. */
  readonly version: string
  /** Human-readable actor name recorded with new records. */
  readonly actorName: string
}

/** Options for one call-scoped managed document writer. */
export interface ManagedDocumentWriterOptions {
  /** Public case service carrying the current host invocation. */
  readonly patentCase: PatentCase
  /** Authorized workspace root containing managed case packages. */
  readonly workspaceRoot: string
  /** Producer identity recorded on immutable metadata and candidates. */
  readonly producer: WritingRecordProducer
  /** Clock used for new record timestamps; defaults to the system clock. */
  readonly now?: () => Date
}

function invalidInput(scope: string, error: z.ZodError): never {
  throw writingError('writing/invalid-input', `${scope} 参数无效：${error.issues.map(issue => issue.message).join('；')}`)
}

function parseRequest<T>(schema: z.ZodType<T>, scope: string, request: unknown): T {
  const parsed = schema.safeParse(request)
  if (!parsed.success) invalidInput(scope, parsed.error)
  return parsed.data
}

function assertReadableMaterializePath(relativePath: string): void {
  if (relativePath === '_patent-case' || relativePath.startsWith('_patent-case/')) {
    throw writingError('writing/invalid-input', `可读文件路径不得指向案件包内部：${relativePath}`)
  }
}

function versionedMaterializePath(relativePath: string, revisionId: RevisionId): string {
  const slash = relativePath.lastIndexOf('/')
  const directory = slash === -1 ? '' : relativePath.slice(0, slash + 1)
  const name = slash === -1 ? relativePath : relativePath.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const base = dot <= 0 ? name : name.slice(0, dot)
  const extension = dot <= 0 ? '' : name.slice(dot)
  const short = revisionId.slice('revision_'.length, 'revision_'.length + 8)
  return `${directory}${base}.${short}${extension}`
}

/**
 * Per-call writer that writes staged content, metadata records, and immutable candidates.
 * @remarks Each instance is bound to one host call and never publishes commits or readable files.
 */
export class ManagedDocumentWriter {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly producer: WritingRecordProducer
  private readonly now: () => Date

  /** Create a writer for one host call. */
  constructor(options: ManagedDocumentWriterOptions) {
    this.patentCase = options.patentCase
    this.workspaceRoot = options.workspaceRoot
    this.producer = options.producer
    this.now = options.now ?? (() => new Date())
  }

  private nowIso(): string {
    return this.now().toISOString()
  }

  private requestDigest(value: unknown): Digest {
    return this.patentCase.digestContent(encoder.encode(this.patentCase.canonicalize(value)))
  }

  private derivedResourceId(operationId: OperationId): ResourceId {
    const digest = this.requestDigest({ kind: 'writing.document.resource', operationId })
    return `resource_${digest.slice('sha256:'.length, 'sha256:'.length + 32)}` as ResourceId
  }

  private producerRecord(context: OperationContext): RecordProducer {
    return {
      kind: 'service',
      id: this.producer.id,
      version: this.producer.version,
      actorName: this.producer.actorName,
      actorId: context.principal.actorId,
      deviceId: context.principal.deviceId,
    }
  }

  private assertMatterId(matterId: MatterId): void {
    if (!matterIdSchema.safeParse(matterId).success) {
      throw writingError('writing/invalid-input', `matterId 无效：${matterId}`)
    }
  }

  private assertCurrentRestriction(snapshot: ManagedWritingSnapshot, context: OperationContext): void {
    if (snapshot.restrictionGeneration !== context.restrictionGeneration) {
      throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续暂存旧代次的候选')
    }
  }

  private async loadDocumentTarget(
    matterId: MatterId,
    input: { readonly resourceId: ResourceId; readonly baseRevisionId: RevisionId },
  ): Promise<{ readonly initial: ManagedWritingSnapshot; readonly base: ResolvedWritingDocument }> {
    const initial = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    const target = initial.documentResource(input.resourceId)
    if (target === undefined) {
      throw writingError('writing/document-not-found', `案件 ${matterId} 不存在文稿 ${input.resourceId}`)
    }
    const base = initial.resolveDocument(target, input.baseRevisionId)
    return { initial, base }
  }

  private async beginDocumentOperation(args: {
    readonly matterId: MatterId
    readonly initial: ManagedWritingSnapshot
    readonly base: ResolvedWritingDocument
    readonly input: { readonly operationId: OperationId; readonly resourceId: ResourceId; readonly baseRevisionId: RevisionId }
    readonly requestDigest: Digest
    readonly action: string
  }): Promise<{ readonly context: OperationContext; readonly snapshot: ManagedWritingSnapshot }> {
    const started = await this.patentCase.beginOperation({
      operationId: args.input.operationId,
      requestDigest: args.requestDigest,
      matterId: args.matterId,
      projectId: args.base.projectId,
      baseRevisions: [{ resourceId: args.input.resourceId, revisionId: args.input.baseRevisionId }],
      restrictionGeneration: args.initial.restrictionGeneration,
      action: args.action,
    })
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, args.matterId)
    this.assertCurrentRestriction(snapshot, started.context)
    if (!snapshot.hasCandidateForOperation(args.input.operationId)) {
      const current = snapshot.resolveDocumentById(args.input.resourceId, null)
      if (current.revisionId !== args.input.baseRevisionId) {
        throw writingError(
          'writing/revision-stale',
          `文稿 ${args.input.resourceId} 已推进到 ${current.revisionId}，请求基于 ${args.input.baseRevisionId}`,
        )
      }
    }
    return { context: started.context, snapshot }
  }

  private candidateResult(
    candidate: Pick<DocumentCandidateResult, 'status' | 'candidateId' | 'candidateRecordId'>,
    fields: Pick<DocumentCandidateResult, 'operationId' | 'resourceId' | 'baseRevisionId' | 'contentDigest' | 'metadataRecordId'>,
  ): DocumentCandidateResult {
    return {
      status: candidate.status,
      candidateId: candidate.candidateId,
      candidateRecordId: candidate.candidateRecordId,
      ...fields,
    }
  }

  private async ensureMetadataRecord(
    host: ReturnType<typeof createCaseHostWriter>,
    context: OperationContext,
    existingMetadata: { readonly recordId: Digest; readonly createdAt: string } | undefined,
    args: {
      readonly operationId: OperationId
      readonly resourceId: ResourceId
      readonly projectId: ProjectId
      readonly relativePath: string
      readonly documentType: string
    },
    producer: RecordProducer,
    signal: AbortSignal,
  ): Promise<{ readonly metadataRecordId: Digest; readonly createdAt: string }> {
    const createdAt = existingMetadata?.createdAt ?? this.nowIso()
    if (existingMetadata !== undefined) return { metadataRecordId: existingMetadata.recordId, createdAt }
    signal.throwIfAborted()
    const written = await host.putCaseRecord(context, this.workspaceRoot, {
      schemaVersion: 1,
      kind: WRITING_DOCUMENT_RECORD_KIND,
      createdAt,
      producer,
      body: {
        resourceId: args.resourceId,
        projectId: args.projectId,
        relativePath: args.relativePath,
        documentType: args.documentType,
        operationId: args.operationId,
      },
    })
    return { metadataRecordId: written.digest, createdAt }
  }

  /**
   * Stage a new document resource as an immutable candidate without publishing it.
   * @param matterId - Managed case identity.
   * @param request - Idempotent create request including exact UTF-8 content.
   * @param signal - Cancellation checked before every durable write.
   * @returns Candidate identity and staged content digest.
   */
  async createDocumentCandidate(
    matterId: MatterId,
    request: CreateDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    this.assertMatterId(matterId)
    const parsed = createRequestSchema.safeParse(request)
    if (!parsed.success) invalidInput('createDocumentCandidate', parsed.error)
    const input = parsed.data
    signal.throwIfAborted()
    const contentBytes = encoder.encode(input.content)
    const contentDigest = this.patentCase.digestContent(contentBytes)
    const requestDigest = this.requestDigest({
      kind: 'writing.document.create',
      matterId,
      projectId: input.projectId,
      relativePath: input.relativePath,
      documentType: input.documentType,
      contentDigest,
    })
    const initial = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    initial.assertRestrictionAllowed(this.patentCase, {
      action: 'writing.document.create',
      mediaTypes: ['text/markdown'],
    })
    if (!initial.knownProjectIds().has(input.projectId)) {
      throw writingError('writing/project-not-found', `案件 ${matterId} 不存在项目 ${input.projectId}`)
    }
    const derived = this.derivedResourceId(input.operationId)
    const existingResourceId = initial.documentResourceIdByOperation(input.operationId)
    if (existingResourceId !== undefined && existingResourceId !== derived) {
      throw writingError('writing/document-conflict', `操作 ${input.operationId} 已绑定另一文稿资源`)
    }
    signal.throwIfAborted()
    const started = await this.patentCase.beginOperation({
      operationId: input.operationId,
      requestDigest,
      matterId,
      projectId: input.projectId,
      baseRevisions: [{ resourceId: derived, revisionId: null }],
      restrictionGeneration: initial.restrictionGeneration,
      action: 'writing.document.create',
    })
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    this.assertCurrentRestriction(snapshot, started.context)
    const existingCandidate = snapshot.hasCandidateForOperation(input.operationId)
    if (!existingCandidate) {
      const conflict = snapshot.documents().some(document =>
        document.projectId === input.projectId
        && document.relativePath === input.relativePath
        && document.resourceId !== derived)
        || snapshot.hasDocumentPathConflict(input.projectId, input.relativePath, derived)
      if (conflict) {
        throw writingError(
          'writing/document-conflict',
          `项目 ${input.projectId} 已存在路径 ${input.relativePath} 的文稿`,
        )
      }
    }
    const existingMetadata = snapshot.documentMetadataByOperation(input.operationId, derived)
    const host = createCaseHostWriter(this.patentCase)
    const context = started.context
    const producer = this.producerRecord(context)
    const createdAt = existingMetadata?.createdAt ?? this.nowIso()
    if (existingResourceId === undefined) {
      signal.throwIfAborted()
      await host.putCaseRecord(context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt,
        producer,
        body: {
          resourceId: derived,
          scope: 'project',
          projectId: input.projectId,
          domainType: WRITING_DOCUMENT_DOMAIN_TYPE,
          operationId: input.operationId,
        },
      })
    }
    const { metadataRecordId } = await this.ensureMetadataRecord(host, context, existingMetadata, {
      operationId: input.operationId,
      resourceId: derived,
      projectId: input.projectId,
      relativePath: input.relativePath,
      documentType: input.documentType,
    }, producer, signal)
    signal.throwIfAborted()
    const object = await host.putCaseObject(context, this.workspaceRoot, contentBytes)
    signal.throwIfAborted()
    const candidate = await host.registerCaseCandidate(context, this.workspaceRoot, {
      createdAt,
      producer,
      targets: [{ resourceId: derived, baseRevisionId: null }],
      artifactDigests: [object.digest],
      domainRecordIds: [metadataRecordId],
      inputRefs: [`relativePath:${input.relativePath}`, `documentType:${input.documentType}`],
    })
    return this.candidateResult(candidate, {
      operationId: input.operationId,
      resourceId: derived,
      baseRevisionId: null,
      contentDigest: object.digest,
      metadataRecordId,
    })
  }

  /**
   * Stage a new revision candidate for an existing committed document without publishing it.
   * @param matterId - Managed case identity.
   * @param request - Idempotent save request bound to the current base revision.
   * @param signal - Cancellation checked before every durable write.
   * @returns Candidate identity and staged content digest.
   */
  async saveDocumentCandidate(
    matterId: MatterId,
    request: SaveDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    this.assertMatterId(matterId)
    const input = parseRequest(saveRequestSchema, 'saveDocumentCandidate', request)
    signal.throwIfAborted()
    const { initial, base } = await this.loadDocumentTarget(matterId, input)
    initial.assertRestrictionAllowed(this.patentCase, {
      action: 'writing.document.save',
      resourceIds: [input.resourceId],
      mediaTypes: [base.revision.body.mediaType],
    })
    const contentBytes = encoder.encode(input.content)
    const contentDigest = this.patentCase.digestContent(contentBytes)
    const requestDigest = this.requestDigest({
      kind: 'writing.document.save',
      matterId,
      resourceId: input.resourceId,
      baseRevisionId: input.baseRevisionId,
      contentDigest,
    })
    signal.throwIfAborted()
    const { context } = await this.beginDocumentOperation({
      matterId,
      initial,
      base,
      input,
      requestDigest,
      action: 'writing.document.save',
    })
    const createdAt = this.nowIso()
    const host = createCaseHostWriter(this.patentCase)
    const producer = this.producerRecord(context)
    signal.throwIfAborted()
    const object = await host.putCaseObject(context, this.workspaceRoot, contentBytes)
    signal.throwIfAborted()
    const candidate = await host.registerCaseCandidate(context, this.workspaceRoot, {
      createdAt,
      producer,
      targets: [{ resourceId: input.resourceId, baseRevisionId: input.baseRevisionId }],
      artifactDigests: [object.digest],
      domainRecordIds: [base.metadataRecordId],
      inputRefs: [`baseRevision:${input.baseRevisionId}`],
    })
    return this.candidateResult(candidate, {
      operationId: input.operationId,
      resourceId: input.resourceId,
      baseRevisionId: input.baseRevisionId,
      contentDigest: object.digest,
      metadataRecordId: base.metadataRecordId,
    })
  }

  /**
   * Stage a path change candidate for an existing document while keeping its resource identity.
   * @param matterId - Managed case identity.
   * @param request - Idempotent rename request bound to the current base revision.
   * @param signal - Cancellation checked before every durable write.
   * @returns Candidate identity, content digest, and the new metadata record.
   */
  async renameDocumentCandidate(
    matterId: MatterId,
    request: RenameDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    this.assertMatterId(matterId)
    const input = parseRequest(renameRequestSchema, 'renameDocumentCandidate', request)
    signal.throwIfAborted()
    const { initial, base } = await this.loadDocumentTarget(matterId, input)
    if (base.metadata.relativePath === input.relativePath) {
      throw writingError('writing/invalid-input', `新路径与原路径相同：${input.relativePath}`)
    }
    initial.assertRestrictionAllowed(this.patentCase, {
      action: 'writing.document.rename',
      resourceIds: [input.resourceId],
      mediaTypes: [base.revision.body.mediaType],
    })
    const requestDigest = this.requestDigest({
      kind: 'writing.document.rename',
      matterId,
      resourceId: input.resourceId,
      baseRevisionId: input.baseRevisionId,
      relativePath: input.relativePath,
    })
    signal.throwIfAborted()
    const { context, snapshot } = await this.beginDocumentOperation({
      matterId,
      initial,
      base,
      input,
      requestDigest,
      action: 'writing.document.rename',
    })
    if (!snapshot.hasCandidateForOperation(input.operationId)
      && snapshot.hasDocumentPathConflict(base.projectId, input.relativePath, input.resourceId)) {
      throw writingError(
        'writing/document-conflict',
        `项目 ${base.projectId} 已存在路径 ${input.relativePath} 的文稿`,
      )
    }
    const existingMetadata = snapshot.documentMetadataByOperation(input.operationId, input.resourceId)
    const host = createCaseHostWriter(this.patentCase)
    const producer = this.producerRecord(context)
    const { metadataRecordId, createdAt } = await this.ensureMetadataRecord(host, context, existingMetadata, {
      operationId: input.operationId,
      resourceId: input.resourceId,
      projectId: base.projectId,
      relativePath: input.relativePath,
      documentType: base.metadata.documentType,
    }, producer, signal)
    signal.throwIfAborted()
    const candidate = await host.registerCaseCandidate(context, this.workspaceRoot, {
      createdAt,
      producer,
      targets: [{ resourceId: input.resourceId, baseRevisionId: input.baseRevisionId }],
      artifactDigests: [base.revision.body.snapshotDigest],
      domainRecordIds: [metadataRecordId],
      inputRefs: [`baseRevision:${input.baseRevisionId}`, `relativePath:${input.relativePath}`],
    })
    return this.candidateResult(candidate, {
      operationId: input.operationId,
      resourceId: input.resourceId,
      baseRevisionId: input.baseRevisionId,
      contentDigest: base.revision.body.snapshotDigest,
      metadataRecordId,
    })
  }

  /**
   * Adopt one ready document candidate into a commit, materialize its readable file, and replay idempotently.
   * @param matterId - Managed case identity.
   * @param request - Commit operation identity, candidate identity, and optional readable path.
   * @param signal - Cancellation checked before every durable write.
   * @returns Commit, revision, digest, and materialization result.
   */
  async adoptDocumentCandidate(
    matterId: MatterId,
    request: AdoptDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<AdoptedDocumentResult> {
    this.assertMatterId(matterId)
    const parsed = adoptRequestSchema.safeParse(request)
    if (!parsed.success) invalidInput('adoptDocumentCandidate', parsed.error)
    const input = parsed.data
    signal.throwIfAborted()
    const initial = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    const candidate = initial.resolveCandidateRecord(input.candidateId)
    const revisionId = this.derivedId('revision', 'writing.document.revision', input.operationId) as RevisionId
    const materializeRelativePath = input.materializeRelativePath
      ?? (candidate.target.baseRevisionId === null
        ? candidate.metadata.relativePath
        : versionedMaterializePath(candidate.metadata.relativePath, revisionId))
    assertReadableMaterializePath(materializeRelativePath)
    initial.assertRestrictionAllowed(this.patentCase, {
      action: 'writing.document.adopt',
      resourceIds: [candidate.target.resourceId],
      mediaTypes: ['text/markdown'],
    })
    const requestDigest = this.requestDigest({
      kind: 'writing.document.adopt',
      matterId,
      candidateId: input.candidateId,
      candidateRecordId: candidate.recordId,
      materializeRelativePath,
    })
    signal.throwIfAborted()
    const started = await this.patentCase.beginOperation({
      operationId: input.operationId,
      requestDigest,
      matterId,
      projectId: candidate.metadata.projectId,
      baseRevisions: [{ resourceId: candidate.target.resourceId, revisionId: candidate.target.baseRevisionId }],
      restrictionGeneration: initial.restrictionGeneration,
      action: 'writing.document.adopt',
    })
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    this.assertCurrentRestriction(snapshot, started.context)
    const context = started.context
    const existingCommit = snapshot.projection.records.find(state =>
      state.status === 'valid'
      && state.record.kind === 'case.commit'
      && state.record.body.operationId === context.operationId)
    const existingResult = await readValidatedOperationResult(this.patentCase, context, existingCommit)
    if (existingCommit !== undefined) {
      const materializationStatus = await this.materializeRevision(
        context,
        candidate.target.resourceId,
        revisionId,
        materializeRelativePath,
      )
      return {
        status: 'replayed',
        candidateId: candidate.candidateId,
        commitId: existingCommit.id as Digest,
        resourceId: candidate.target.resourceId,
        revisionId,
        contentDigest: candidate.contentDigest,
        relativePath: candidate.metadata.relativePath,
        materializedRelativePath: materializeRelativePath,
        materializationStatus,
      }
    }
    if (existingResult !== undefined) {
      throw writingError('writing/operation-outcome-unknown', `操作 ${context.operationId} 的结果未出现在案件包中`)
    }
    const fresh = snapshot.resolveCandidateForAdoption(input.candidateId)
    if (fresh.recordId !== candidate.recordId) {
      throw writingError('writing/document-unreadable', `候选 ${input.candidateId} 的记录身份在采纳期间发生变化`)
    }
    const parents = snapshot.commitHeadsExcluding(context.operationId)
    if (parents.length > 1) {
      throw writingError('writing/document-conflict', '当前案件存在多个提交头部，需先解决分支后再提交')
    }
    const content = await this.patentCase.readCaseObject(this.workspaceRoot, matterId, fresh.contentDigest)
    const host = createCaseHostWriter(this.patentCase)
    const producer = this.producerRecord(context)
    signal.throwIfAborted()
    await host.putCaseRecord(context, this.workspaceRoot, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt: fresh.createdAt,
      producer,
      body: {
        revisionId,
        resourceId: fresh.target.resourceId,
        parentRevisionIds: fresh.target.baseRevisionId === null ? [] : [fresh.target.baseRevisionId],
        snapshotDigest: fresh.contentDigest,
        mediaType: 'text/markdown',
        byteLength: content.bytes.byteLength,
        domainRecordIds: [fresh.metadataRecordId],
      },
    })
    signal.throwIfAborted()
    const published = await host.publishCaseCommit(context, this.workspaceRoot, {
      schemaVersion: 1,
      kind: 'case.commit',
      createdAt: fresh.createdAt,
      producer,
      body: {
        operationId: context.operationId,
        parentCommitIds: parents,
        revisions: [{ resourceId: fresh.target.resourceId, revisionId }],
        recordRefs: [fresh.recordId],
        restrictionGeneration: snapshot.restrictionGeneration,
      },
    })
    const materializationStatus = await this.materializeRevision(
      context,
      fresh.target.resourceId,
      revisionId,
      materializeRelativePath,
    )
    return {
      status: 'committed',
      candidateId: fresh.candidateId,
      commitId: published.digest,
      resourceId: fresh.target.resourceId,
      revisionId,
      contentDigest: fresh.contentDigest,
      relativePath: fresh.metadata.relativePath,
      materializedRelativePath: materializeRelativePath,
      materializationStatus,
    }
  }

  private derivedId(prefix: string, kind: string, operationId: OperationId): string {
    const digest = this.requestDigest({ kind, operationId })
    return `${prefix}_${digest.slice('sha256:'.length, 'sha256:'.length + 32)}`
  }

  private async materializeRevision(
    context: OperationContext,
    resourceId: ResourceId,
    revisionId: RevisionId,
    relativePath: string,
  ): Promise<'written' | 'existing'> {
    try {
      const result = await this.patentCase.materializeCaseRevision(context, this.workspaceRoot, {
        resourceId,
        revisionId,
        relativePath,
      })
      return result.status
    } catch (error) {
      if (error instanceof PatentCaseProtocolError && error.code === 'WORKSPACE_CONFLICT') {
        throw writingError('writing/document-conflict', `无法物化可读文件 ${relativePath}：${error.message}`, { cause: error })
      }
      throw error
    }
  }
}
