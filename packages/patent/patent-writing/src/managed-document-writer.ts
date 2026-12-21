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
  RecordProducer,
  ResourceId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  ManagedWritingSnapshot,
  WRITING_DOCUMENT_DOMAIN_TYPE,
  documentTypeSchema,
  matterIdSchema,
  operationIdSchema,
  projectIdSchema,
  relativePathSchema,
  resourceIdSchema,
  revisionIdSchema,
} from './case-model.ts'
import { PatentWritingError } from './errors.ts'
import type {
  CreateDocumentCandidateRequest,
  DocumentCandidateResult,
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
  throw new PatentWritingError('WRITING_INVALID_INPUT', `${scope} 参数无效：${error.issues.map(issue => issue.message).join('；')}`)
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
      throw new PatentWritingError('WRITING_INVALID_INPUT', `matterId 无效：${matterId}`)
    }
  }

  private assertCurrentRestriction(snapshot: ManagedWritingSnapshot, context: OperationContext): void {
    if (snapshot.restrictionGeneration !== context.restrictionGeneration) {
      throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续暂存旧代次的候选')
    }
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
    if (!initial.knownProjectIds().has(input.projectId)) {
      throw new PatentWritingError('WRITING_PROJECT_NOT_FOUND', `案件 ${matterId} 不存在项目 ${input.projectId}`)
    }
    const derived = this.derivedResourceId(input.operationId)
    const existingResourceId = initial.documentResourceIdByOperation(input.operationId)
    if (existingResourceId !== undefined && existingResourceId !== derived) {
      throw new PatentWritingError('WRITING_DOCUMENT_CONFLICT', `操作 ${input.operationId} 已绑定另一文稿资源`)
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
        throw new PatentWritingError(
          'WRITING_DOCUMENT_CONFLICT',
          `项目 ${input.projectId} 已存在路径 ${input.relativePath} 的文稿`,
        )
      }
    }
    const existingMetadata = snapshot.documentMetadataByOperation(input.operationId, derived)
    const createdAt = existingMetadata?.createdAt ?? this.nowIso()
    const host = createCaseHostWriter(this.patentCase)
    const context = started.context
    const producer = this.producerRecord(context)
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
    let metadataRecordId: Digest
    if (existingMetadata === undefined) {
      signal.throwIfAborted()
      const written = await host.putCaseRecord(context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: WRITING_DOCUMENT_RECORD_KIND,
        createdAt,
        producer,
        body: {
          resourceId: derived,
          projectId: input.projectId,
          relativePath: input.relativePath,
          documentType: input.documentType,
          operationId: input.operationId,
        },
      })
      metadataRecordId = written.digest
    } else {
      metadataRecordId = existingMetadata.recordId
    }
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
    return {
      status: candidate.status,
      candidateId: candidate.candidateId,
      candidateRecordId: candidate.candidateRecordId,
      operationId: input.operationId,
      resourceId: derived,
      baseRevisionId: null,
      contentDigest: object.digest,
      metadataRecordId,
    }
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
    const parsed = saveRequestSchema.safeParse(request)
    if (!parsed.success) invalidInput('saveDocumentCandidate', parsed.error)
    const input = parsed.data
    signal.throwIfAborted()
    const initial = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    const target = initial.documentResource(input.resourceId)
    if (target === undefined) {
      throw new PatentWritingError('WRITING_DOCUMENT_NOT_FOUND', `案件 ${matterId} 不存在文稿 ${input.resourceId}`)
    }
    const base = initial.resolveDocument(target, input.baseRevisionId)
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
    const started = await this.patentCase.beginOperation({
      operationId: input.operationId,
      requestDigest,
      matterId,
      projectId: base.projectId,
      baseRevisions: [{ resourceId: input.resourceId, revisionId: input.baseRevisionId }],
      restrictionGeneration: initial.restrictionGeneration,
      action: 'writing.document.save',
    })
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase, this.workspaceRoot, matterId)
    this.assertCurrentRestriction(snapshot, started.context)
    if (!snapshot.hasCandidateForOperation(input.operationId)) {
      const current = snapshot.resolveDocumentById(input.resourceId, null)
      if (current.revisionId !== input.baseRevisionId) {
        throw new PatentWritingError(
          'WRITING_REVISION_STALE',
          `文稿 ${input.resourceId} 已推进到 ${current.revisionId}，请求基于 ${input.baseRevisionId}`,
        )
      }
    }
    const createdAt = this.nowIso()
    const host = createCaseHostWriter(this.patentCase)
    const context = started.context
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
    return {
      status: candidate.status,
      candidateId: candidate.candidateId,
      candidateRecordId: candidate.candidateRecordId,
      operationId: input.operationId,
      resourceId: input.resourceId,
      baseRevisionId: input.baseRevisionId,
      contentDigest: object.digest,
      metadataRecordId: base.metadataRecordId,
    }
  }
}
