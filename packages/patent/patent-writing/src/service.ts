/**
 * Managed patent-writing host service backed by the public patent-case contract.
 * @module @deepseek-ai/dsh-patent-writing/service
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import z from '@deepseek-ai/schemastery'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  MatterId,
  OperationId,
  ProjectId,
  ResourceId,
  RevisionId,
  RestrictionRequest,
} from '@deepseek-ai/dsh-patent-case'
import { DEFAULT_ZIP_READ_LIMITS, extractDocxText } from '@deepseek-ai/dsh-docx-kit'
import { principalOf, Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  ADOPTED_FILE_DOMAIN_TYPE,
  ManagedWritingSnapshot,
  matterIdSchema,
  operationIdSchema,
  projectIdSchema,
  relativePathSchema,
  resourceIdSchema,
  revisionIdSchema,
} from './case-model.ts'
import { analyzeDocumentText } from './document-analysis.ts'
import { writeDocumentExport } from './document-export.ts'
import {
  createDocumentSnapshot,
  listSnapshotsForResource,
  resolveSnapshotRecord,
} from './document-snapshots.ts'
import { caseFailureOf, writingError } from './errors.ts'
import {
  clearRecoveryDraft as clearLocalRecoveryDraft,
  readRecoveryDraft as readLocalRecoveryDraft,
  writeRecoveryDraft as writeLocalRecoveryDraft,
  type RecoveryDraftStoreOptions,
} from './recovery-drafts.ts'
import { ManagedDocumentWriter } from './managed-document-writer.ts'
import type {
  AdoptedDocumentResult,
  AdoptDocumentCandidateRequest,
  CreatedDocumentSnapshotResult,
  CreateDocumentCandidateRequest,
  CreateDocumentSnapshotRequest,
  DocumentAnalysisResult,
  DocumentCandidateResult,
  ExportDocumentRequest,
  ExportedDocumentResult,
  RenameDocumentCandidateRequest,
  RestoreDocumentCandidateRequest,
  RestoreDocumentSnapshotRequest,
  SaveDocumentCandidateRequest,
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingDocumentSnapshotInfo,
  WritingDocumentVersion,
  WritingDocxContent,
  WritingLocalIndex,
  WritingMaterialContent,
  WritingMaterialListResult,
  WritingProjectInfo,
  WriteRecoveryDraftRequest,
  WriteRecoveryDraftResult,
  WritingRecoveryDraft,
  ClearRecoveryDraftResult,
  RecoveryDraftScope,
} from './types.ts'

/** Deployment configuration for the managed patent-writing service. */
export interface Config {
  /** Authorized workspace root containing managed patent-case packages. */
  workspaceRoot: string
  /** Maximum PDF materials returned by one listing; default 200, minimum 1. */
  materialListLimit?: number
  /** Maximum PDF bytes returned by one material read; default 33554432, minimum 1024. */
  materialReadMaxBytes?: number
  /** Maximum document bytes returned by one document read; default 16777216, minimum 1024. */
  documentReadMaxBytes?: number
  /** Maximum DOCX archive entries accepted by one extraction; defaults to the docx-kit budget. */
  docxArchiveEntryLimit?: number
  /** Maximum total uncompressed DOCX bytes accepted by one extraction; defaults to the docx-kit budget. */
  docxUncompressedByteLimit?: number
}

interface ResolvedConfig {
  readonly workspaceRoot: string
  readonly materialListLimit: number
  readonly materialReadMaxBytes: number
  readonly documentReadMaxBytes: number
  readonly docxArchiveEntryLimit: number
  readonly docxUncompressedByteLimit: number
}

const DEFAULT_MATERIAL_LIST_LIMIT = 200
const DEFAULT_MATERIAL_READ_MAX_BYTES = 33_554_432
const DEFAULT_DOCUMENT_READ_MAX_BYTES = 16_777_216
const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const WRITING_IMPLEMENTATION_VERSION = '0.3.0'

function resolveConfig(config: Config): ResolvedConfig {
  const rawWorkspaceRoot: unknown = config.workspaceRoot
  const workspaceRoot = typeof rawWorkspaceRoot === 'string' ? rawWorkspaceRoot.trim() : ''
  if (workspaceRoot === '') {
    throw new HarnessError('patent-writing 需要配置非空的 workspaceRoot', 'INVALID_CONFIG')
  }
  const materialListLimit = config.materialListLimit ?? DEFAULT_MATERIAL_LIST_LIMIT
  if (!Number.isInteger(materialListLimit) || materialListLimit < 1) {
    throw new HarnessError('patent-writing 的 materialListLimit 必须是正整数', 'INVALID_CONFIG')
  }
  const materialReadMaxBytes = config.materialReadMaxBytes ?? DEFAULT_MATERIAL_READ_MAX_BYTES
  if (!Number.isInteger(materialReadMaxBytes) || materialReadMaxBytes < 1_024) {
    throw new HarnessError('patent-writing 的 materialReadMaxBytes 必须是不小于 1024 的整数', 'INVALID_CONFIG')
  }
  const documentReadMaxBytes = config.documentReadMaxBytes ?? DEFAULT_DOCUMENT_READ_MAX_BYTES
  if (!Number.isInteger(documentReadMaxBytes) || documentReadMaxBytes < 1_024) {
    throw new HarnessError('patent-writing 的 documentReadMaxBytes 必须是不小于 1024 的整数', 'INVALID_CONFIG')
  }
  const docxArchiveEntryLimit = config.docxArchiveEntryLimit ?? DEFAULT_ZIP_READ_LIMITS.maxArchiveEntries
  if (!Number.isInteger(docxArchiveEntryLimit) || docxArchiveEntryLimit < 1) {
    throw new HarnessError('patent-writing 的 docxArchiveEntryLimit 必须是正整数', 'INVALID_CONFIG')
  }
  const docxUncompressedByteLimit = config.docxUncompressedByteLimit ?? DEFAULT_ZIP_READ_LIMITS.maxUncompressedBytes
  if (!Number.isInteger(docxUncompressedByteLimit) || docxUncompressedByteLimit < 1) {
    throw new HarnessError('patent-writing 的 docxUncompressedByteLimit 必须是正整数', 'INVALID_CONFIG')
  }
  return {
    workspaceRoot,
    materialListLimit,
    materialReadMaxBytes,
    documentReadMaxBytes,
    docxArchiveEntryLimit,
    docxUncompressedByteLimit,
  }
}

function invalidInput(label: string, value: string): never {
  throw writingError('writing/invalid-input', `${label} 无效：${value}`)
}

function assertMatterId(value: MatterId): void {
  if (!matterIdSchema.safeParse(value).success) invalidInput('matterId', value)
}

function assertProjectId(value: ProjectId): void {
  if (!projectIdSchema.safeParse(value).success) invalidInput('projectId', value)
}

function assertResourceId(value: ResourceId): void {
  if (!resourceIdSchema.safeParse(value).success) invalidInput('resourceId', value)
}

function assertRevisionId(value: RevisionId): void {
  if (!revisionIdSchema.safeParse(value).success) invalidInput('revisionId', value)
}

function assertOperationId(value: OperationId): void {
  if (!operationIdSchema.safeParse(value).success) invalidInput('operationId', value)
}

function localIndexSummary(
  matterId: MatterId,
  snapshot: NonNullable<Awaited<ReturnType<PatentCase['readCaseIndex']>>>,
): WritingLocalIndex {
  return {
    workspaceRoot: snapshot.workspaceRoot,
    matterId,
    sourceDigest: snapshot.sourceDigest,
    refreshedAt: snapshot.refreshedAt,
    capabilities: [...snapshot.capabilities],
    counts: snapshot.counts,
    resources: snapshot.resources,
  }
}

/**
 * Typert Remote host service exposing committed writing documents and PDF materials
 * plus candidate staging over `ctx.patentCase`. Every read and write reaches case
 * data through that public service and its host-only writer capability.
 */
export class PatentWritingService extends TypertRemoteService {
  static Config: z<Config, Config> = z.object({
    workspaceRoot: z.string(),
    materialListLimit: z.number().default(DEFAULT_MATERIAL_LIST_LIMIT),
    materialReadMaxBytes: z.number().default(DEFAULT_MATERIAL_READ_MAX_BYTES),
    documentReadMaxBytes: z.number().default(DEFAULT_DOCUMENT_READ_MAX_BYTES),
    docxArchiveEntryLimit: z.number().default(DEFAULT_ZIP_READ_LIMITS.maxArchiveEntries),
    docxUncompressedByteLimit: z.number().default(DEFAULT_ZIP_READ_LIMITS.maxUncompressedBytes),
  })

  private readonly config: ResolvedConfig
  private readonly stagingQueues = new Map<MatterId, Promise<void>>()

  /**
   * @param ctx - Host context owning the service lifetime.
   * @param config - Authorized workspace and bounded document and material limits.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'patentWriting')
    this.config = resolveConfig(config)
  }

  private patentCase(): PatentCase {
    const service = this.ctx.get('patentCase')
    if (service === undefined) {
      throw writingError('writing/service-unavailable', '受管撰写需要挂载 ctx.patentCase')
    }
    return service
  }

  private writer(): ManagedDocumentWriter {
    return new ManagedDocumentWriter({
      patentCase: this.patentCase(),
      workspaceRoot: this.config.workspaceRoot,
      producer: {
        id: 'patent-writing',
        version: WRITING_IMPLEMENTATION_VERSION,
        actorName: 'patent-writing',
      },
    })
  }

  private recoveryOptions(): RecoveryDraftStoreOptions {
    const principal = principalOf(this.ctx.invocation) ?? { kind: 'local' }
    return {
      patentCase: this.patentCase(),
      workspaceRoot: this.config.workspaceRoot,
      principalIdentity: this.patentCase().canonicalize(principal),
      maxBytes: this.config.documentReadMaxBytes,
    }
  }

  private enqueueStaging<T>(matterId: MatterId, task: () => Promise<T>): Promise<T> {
    const previous = this.stagingQueues.get(matterId) ?? Promise.resolve()
    const current = previous.then(task, task)
    const settled = current.then(() => undefined, () => undefined)
    this.stagingQueues.set(matterId, settled)
    void settled.then(() => {
      if (this.stagingQueues.get(matterId) === settled) this.stagingQueues.delete(matterId)
    })
    return current
  }

  private async caseOperation<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation()
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw caseFailureOf(error)
      throw error
    }
  }

  private async assertWriteSideEffectAllowed(
    matterId: MatterId,
    actions: readonly string[],
    selectors: Omit<RestrictionRequest, 'action'> = {},
  ): Promise<void> {
    await this.patentCase().assertCaseAccess(this.config.workspaceRoot, matterId, 'write')
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
    for (const action of actions) {
      snapshot.assertRestrictionAllowed(this.patentCase(), { action, ...selectors })
    }
  }

  /**
   * List managed cases visible to the current caller in the configured workspace.
   * Visibility is filtered by per-case read authorization only; action restrictions
   * govern matter-scoped calls rather than case discovery.
   * @param signal - Call cancellation signal.
   * @returns Sorted stable case identities.
   */
  @Remote('listAuthorizedMatters')
  listAuthorizedMatters(signal: AbortSignal): Promise<readonly MatterId[]> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      const matters = await this.patentCase().listAuthorizedCases(this.config.workspaceRoot)
      return [...matters].sort()
    })
  }

  /**
   * Read committed project and document metadata for one managed case.
   * @param matterId - Managed case identity.
   * @param signal - Call cancellation signal.
   * @returns Projects and their committed documents.
   */
  @Remote({ name: 'openCase', resources: { 'patent-matter': matterId => matterId } })
  openCase(matterId: MatterId, signal: AbortSignal): Promise<WritingCaseDetail> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      snapshot.assertRestrictionAllowed(this.patentCase(), { action: 'writing.case.read' })
      const documents = snapshot.documents()
      const titles = snapshot.projectTitles()
      const projectIds = new Set<ProjectId>(snapshot.knownProjectIds())
      for (const document of documents) projectIds.add(document.projectId)
      const projects: WritingProjectInfo[] = [...projectIds].map((projectId) => {
        const title = titles.get(projectId)
        return {
          projectId,
          ...(title === undefined ? {} : { title }),
          documents: documents.filter(document => document.projectId === projectId),
        }
      })
      const sortedProjects = projects
        .map(project => ({ project, key: project.title ?? project.projectId }))
        .sort((left, right) => left.key.localeCompare(right.key))
        .map(entry => entry.project)
      return { matterId, projects: sortedProjects }
    })
  }

  /**
   * List committed documents in one project of a managed case.
   * @param matterId - Managed case identity.
   * @param projectId - Project identity.
   * @param signal - Call cancellation signal.
   * @returns Documents sorted by relative path and resource identity.
   */
  @Remote({ name: 'listDocuments', resources: { 'patent-matter': matterId => matterId } })
  listDocuments(
    matterId: MatterId,
    projectId: ProjectId,
    signal: AbortSignal,
  ): Promise<readonly WritingDocumentInfo[]> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertProjectId(projectId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      snapshot.assertRestrictionAllowed(this.patentCase(), { action: 'writing.case.read' })
      return snapshot.documents().filter(document => document.projectId === projectId)
    })
  }

  private async loadDocumentContent(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
    actions: readonly string[],
  ): Promise<{ readonly document: WritingDocumentContent; readonly mediaType: string }> {
    signal.throwIfAborted()
    assertMatterId(matterId)
    assertResourceId(resourceId)
    if (revisionId !== null) assertRevisionId(revisionId)
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
    const resolved = snapshot.resolveDocumentById(resourceId, revisionId)
    const mediaType = resolved.revision.body.mediaType
    for (const action of actions) {
      snapshot.assertRestrictionAllowed(this.patentCase(), {
        action,
        resourceIds: [resourceId],
        mediaTypes: [mediaType],
      })
    }
    const declaredBytes = resolved.revision.body.byteLength
    if (declaredBytes > this.config.documentReadMaxBytes) {
      throw writingError(
        'writing/document-too-large',
        `文稿 ${resourceId} 大小 ${declaredBytes} 字节超过上限 ${this.config.documentReadMaxBytes}`,
      )
    }
    signal.throwIfAborted()
    const revision = await this.patentCase().readCaseRevision(
      this.config.workspaceRoot,
      matterId,
      resourceId,
      resolved.revisionId,
    )
    let content: string
    try {
      content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(revision.bytes)
    } catch (error) {
      throw writingError('writing/document-unreadable', `文稿 ${resourceId} 内容不是有效的 UTF-8 文本`, { cause: error })
    }
    return {
      mediaType,
      document: {
        matterId,
        projectId: resolved.projectId,
        resourceId,
        relativePath: resolved.metadata.relativePath,
        documentType: resolved.metadata.documentType,
        revisionId: resolved.revisionId,
        parentRevisionIds: [...resolved.revision.body.parentRevisionIds],
        contentDigest: revision.snapshotDigest,
        content,
        createdAt: resolved.metadataCreatedAt,
      },
    }
  }

  /**
   * Read one exact committed document revision, or the unique committed head.
   * @param matterId - Managed case identity.
   * @param resourceId - Document resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Document metadata and decoded UTF-8 content.
   */
  @Remote({ name: 'readDocument', resources: { 'patent-matter': matterId => matterId } })
  readDocument(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<WritingDocumentContent> {
    return this.caseOperation(async () =>
      (await this.loadDocumentContent(matterId, resourceId, revisionId, signal, ['writing.document.read'])).document)
  }

  /**
   * Analyze one exact committed document revision with deterministic source offsets.
   * @param matterId - Managed case identity.
   * @param resourceId - Document resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Sections, claims, and numbering issues bound to the exact revision.
   */
  @Remote({ name: 'analyzeDocument', resources: { 'patent-matter': matterId => matterId } })
  analyzeDocument(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<DocumentAnalysisResult> {
    return this.caseOperation(async () => {
      const { document } = await this.loadDocumentContent(
        matterId,
        resourceId,
        revisionId,
        signal,
        ['writing.document.read', 'writing.document.analyze'],
      )
      const analysis = analyzeDocumentText(document.content)
      return {
        ...analysis,
        matterId,
        projectId: document.projectId,
        resourceId,
        revisionId: document.revisionId,
        contentDigest: document.contentDigest,
        relativePath: document.relativePath,
        documentType: document.documentType,
      }
    })
  }

  /**
   * List bounded committed PDF materials in one managed case.
   * @param matterId - Managed case identity.
   * @param signal - Call cancellation signal.
   * @returns Materials up to the configured limit with an explicit truncation flag.
   */
  @Remote({ name: 'listMaterials', resources: { 'patent-matter': matterId => matterId } })
  listMaterials(matterId: MatterId, signal: AbortSignal): Promise<WritingMaterialListResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      snapshot.assertRestrictionAllowed(this.patentCase(), { action: 'writing.case.read' })
      const materials = snapshot.materials()
      return {
        materials: materials.slice(0, this.config.materialListLimit),
        total: materials.length,
        truncated: materials.length > this.config.materialListLimit,
      }
    })
  }

  /**
   * Read bounded PDF bytes for one exact committed material revision or unique head.
   * @param matterId - Managed case identity.
   * @param resourceId - Material resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Material metadata and base64-encoded PDF bytes.
   */
  @Remote({ name: 'openMaterial', resources: { 'patent-matter': matterId => matterId } })
  openMaterial(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<WritingMaterialContent> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertResourceId(resourceId)
      if (revisionId !== null) assertRevisionId(revisionId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      const resource = snapshot.projection.resources.find(item =>
        item.resourceId === resourceId && item.domainType === ADOPTED_FILE_DOMAIN_TYPE)
      if (resource === undefined) {
        throw writingError('writing/material-not-found', `案件 ${matterId} 不存在材料 ${resourceId}`)
      }
      const resolved = snapshot.resolveMaterial(resource, revisionId)
      snapshot.assertRestrictionAllowed(this.patentCase(), {
        action: 'writing.material.read',
        resourceIds: [resourceId],
        mediaTypes: [resolved.revision.body.mediaType],
      })
      const declaredBytes = resolved.revision.body.byteLength
      if (declaredBytes > this.config.materialReadMaxBytes) {
        throw writingError(
          'writing/material-too-large',
          `材料 ${resourceId} 大小 ${declaredBytes} 字节超过上限 ${this.config.materialReadMaxBytes}`,
        )
      }
      signal.throwIfAborted()
      const revision = await this.patentCase().readCaseRevision(
        this.config.workspaceRoot,
        matterId,
        resourceId,
        resolved.revisionId,
      )
      return {
        ...snapshot.materialInfoOf(resolved),
        contentDigest: revision.snapshotDigest,
        dataBase64: Buffer.from(revision.bytes).toString('base64'),
      }
    })
  }

  /**
   * Stage a new document resource candidate without publishing a commit.
   * @param matterId - Managed case identity.
   * @param request - Idempotent create request.
   * @param signal - Call cancellation signal.
   * @returns Candidate identity and staged content digest.
   */
  @Remote({ name: 'createDocumentCandidate', resources: { 'patent-matter': matterId => matterId } })
  createDocumentCandidate(
    matterId: MatterId,
    request: CreateDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      return this.enqueueStaging(matterId, () => this.writer().createDocumentCandidate(matterId, request, signal))
    })
  }

  /**
   * Stage a new revision candidate for an existing document without publishing a commit.
   * @param matterId - Managed case identity.
   * @param request - Idempotent save request bound to the current head revision.
   * @param signal - Call cancellation signal.
   * @returns Candidate identity and staged content digest.
   */
  @Remote({ name: 'saveDocumentCandidate', resources: { 'patent-matter': matterId => matterId } })
  saveDocumentCandidate(
    matterId: MatterId,
    request: SaveDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      return this.enqueueStaging(matterId, () => this.writer().saveDocumentCandidate(matterId, request, signal))
    })
  }

  /**
   * List committed text revisions of one document, oldest first.
   * @param matterId - Managed case identity.
   * @param resourceId - Document resource identity.
   * @param signal - Call cancellation signal.
   * @returns Committed revisions ordered by creation time and revision identity.
   */
  @Remote({ name: 'listDocumentVersions', resources: { 'patent-matter': matterId => matterId } })
  listDocumentVersions(
    matterId: MatterId,
    resourceId: ResourceId,
    signal: AbortSignal,
  ): Promise<WritingDocumentVersion[]> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertResourceId(resourceId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      const resource = snapshot.documentResource(resourceId)
      if (resource === undefined) {
        throw writingError('writing/document-not-found', `案件 ${matterId} 不存在文稿 ${resourceId}`)
      }
      const current = snapshot.resolveDocument(resource, null)
      snapshot.assertRestrictionAllowed(this.patentCase(), {
        action: 'writing.document.read',
        resourceIds: [resourceId],
        mediaTypes: [current.revision.body.mediaType],
      })
      const summaries = await this.patentCase().listCaseRevisions(this.config.workspaceRoot, matterId, resourceId)
      return summaries
        .filter(summary => summary.committed)
        .map(summary => ({
          revisionId: summary.revisionId,
          parentRevisionIds: [...summary.parentRevisionIds],
          contentDigest: summary.snapshotDigest,
          mediaType: summary.mediaType,
          byteLength: summary.byteLength,
          createdAt: summary.createdAt,
          isCurrent: summary.revisionId === current.revisionId,
        }))
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt)
          || left.revisionId.localeCompare(right.revisionId))
    })
  }

  /**
   * Stage a new candidate whose content is copied from an older exact committed revision.
   * @param matterId - Managed case identity.
   * @param request - Operation identity, document, current base, and source revision.
   * @param signal - Call cancellation signal.
   * @returns Staged candidate identity and copied content digest.
   */
  @Remote({ name: 'restoreDocumentCandidate', resources: { 'patent-matter': matterId => matterId } })
  restoreDocumentCandidate(
    matterId: MatterId,
    request: RestoreDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertOperationId(request.operationId)
      assertResourceId(request.resourceId)
      assertRevisionId(request.baseRevisionId)
      assertRevisionId(request.sourceRevisionId)
      return this.enqueueStaging(matterId, async () => {
        const source = await this.readDocument(matterId, request.resourceId, request.sourceRevisionId, signal)
        return this.writer().saveDocumentCandidate(matterId, {
          operationId: request.operationId,
          resourceId: request.resourceId,
          baseRevisionId: request.baseRevisionId,
          content: source.content,
        }, signal)
      })
    })
  }

  /**
   * Stage a path change candidate while preserving document identity and old version metadata.
   * @param matterId - Managed case identity.
   * @param request - Operation identity, document, current base, and new project path.
   * @param signal - Call cancellation signal.
   * @returns Staged candidate identity and metadata record.
   */
  @Remote({ name: 'renameDocumentCandidate', resources: { 'patent-matter': matterId => matterId } })
  renameDocumentCandidate(
    matterId: MatterId,
    request: RenameDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      return this.enqueueStaging(matterId, () => this.writer().renameDocumentCandidate(matterId, request, signal))
    })
  }

  /**
   * Adopt a ready candidate into a commit, publish its revision, and materialize a readable file.
   * @param matterId - Managed case identity.
   * @param request - Commit operation identity, candidate identity, and optional readable path.
   * @param signal - Call cancellation signal.
   * @returns Commit, revision, digest, and materialization result.
   */
  @Remote({ name: 'adoptDocumentCandidate', resources: { 'patent-matter': matterId => matterId } })
  adoptDocumentCandidate(
    matterId: MatterId,
    request: AdoptDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<AdoptedDocumentResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      return this.enqueueStaging(matterId, () => this.writer().adoptDocumentCandidate(matterId, request, signal))
    })
  }

  /**
   * Write one local recovery draft when its edit sequence is newer than the stored draft.
   * @param matterId - Managed case identity.
   * @param request - Draft scope, increasing edit sequence, and current editor text.
   * @param signal - Call cancellation signal.
   * @returns Whether the sequence was applied and the retained draft.
   */
  @Remote({ name: 'writeRecoveryDraft', resources: { 'patent-matter': matterId => matterId } })
  writeRecoveryDraft(
    matterId: MatterId,
    request: WriteRecoveryDraftRequest,
    signal: AbortSignal,
  ): Promise<WriteRecoveryDraftResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      await this.patentCase().assertCaseAccess(this.config.workspaceRoot, matterId, 'write')
      return this.enqueueStaging(matterId, () => writeLocalRecoveryDraft(
        this.recoveryOptions(),
        matterId,
        request,
        signal,
        () => this.assertWriteSideEffectAllowed(
          matterId,
          ['writing.recovery.write'],
          { resourceIds: [request.resourceId] },
        ),
      ))
    })
  }

  /**
   * Read the local recovery draft for one exact editor scope, if present.
   * @param matterId - Managed case identity.
   * @param scope - Resource, base revision, editor instance, and optional profile.
   * @param signal - Call cancellation signal.
   * @returns Stored draft or `null`.
   */
  @Remote({ name: 'readRecoveryDraft', resources: { 'patent-matter': matterId => matterId } })
  readRecoveryDraft(
    matterId: MatterId,
    scope: RecoveryDraftScope,
    signal: AbortSignal,
  ): Promise<WritingRecoveryDraft | null> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      return readLocalRecoveryDraft(this.recoveryOptions(), matterId, scope, signal)
    })
  }

  /**
   * Remove the local recovery draft for one exact editor scope.
   * @param matterId - Managed case identity.
   * @param scope - Resource, base revision, editor instance, and optional profile.
   * @param signal - Call cancellation signal.
   * @returns Whether a stored draft was removed.
   */
  @Remote({ name: 'clearRecoveryDraft', resources: { 'patent-matter': matterId => matterId } })
  clearRecoveryDraft(
    matterId: MatterId,
    scope: RecoveryDraftScope,
    signal: AbortSignal,
  ): Promise<ClearRecoveryDraftResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      await this.patentCase().assertCaseAccess(this.config.workspaceRoot, matterId, 'write')
      return this.enqueueStaging(matterId, () => clearLocalRecoveryDraft(
        this.recoveryOptions(),
        matterId,
        scope,
        signal,
        () => this.assertWriteSideEffectAllowed(
          matterId,
          ['writing.recovery.clear'],
          { resourceIds: [scope.resourceId] },
        ),
      ))
    })
  }

  /**
   * Create or replay one immutable named snapshot from an exact committed document revision.
   * @param matterId - Managed case identity.
   * @param request - Idempotent snapshot operation, document, exact revision or head, and name.
   * @param signal - Call cancellation signal.
   * @returns Snapshot metadata and commit identity.
   */
  @Remote({ name: 'createDocumentSnapshot', resources: { 'patent-matter': matterId => matterId } })
  createDocumentSnapshot(
    matterId: MatterId,
    request: CreateDocumentSnapshotRequest,
    signal: AbortSignal,
  ): Promise<CreatedDocumentSnapshotResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertOperationId(request.operationId)
      assertResourceId(request.resourceId)
      if (request.revisionId !== null) assertRevisionId(request.revisionId)
      return this.enqueueStaging(matterId, async () => {
        const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
        const document = await this.readDocument(matterId, request.resourceId, request.revisionId, signal)
        return createDocumentSnapshot({
          patentCase: this.patentCase(),
          workspaceRoot: this.config.workspaceRoot,
          producer: {
            id: 'patent-writing',
            version: WRITING_IMPLEMENTATION_VERSION,
            actorName: 'patent-writing',
          },
        }, snapshot, document, request, signal)
      })
    })
  }

  /**
   * List immutable named snapshots captured for one managed document.
   * @param matterId - Managed case identity.
   * @param resourceId - Document resource identity.
   * @param signal - Call cancellation signal.
   * @returns Snapshots sorted by creation time, name, and record identity.
   */
  @Remote({ name: 'listDocumentSnapshots', resources: { 'patent-matter': matterId => matterId } })
  listDocumentSnapshots(
    matterId: MatterId,
    resourceId: ResourceId,
    signal: AbortSignal,
  ): Promise<WritingDocumentSnapshotInfo[]> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertResourceId(resourceId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      const snapshots = listSnapshotsForResource(snapshot, resourceId)
      snapshot.assertRestrictionAllowed(this.patentCase(), {
        action: 'writing.document.read',
        resourceIds: [resourceId],
      })
      return snapshots
    })
  }

  /**
   * Stage a new revision candidate whose content is copied from a named snapshot.
   * @param matterId - Managed case identity.
   * @param request - Operation identity, document, current base, and snapshot record digest.
   * @param signal - Call cancellation signal.
   * @returns Staged candidate identity and copied content digest.
   */
  @Remote({ name: 'restoreDocumentSnapshotCandidate', resources: { 'patent-matter': matterId => matterId } })
  restoreDocumentSnapshotCandidate(
    matterId: MatterId,
    request: RestoreDocumentSnapshotRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertOperationId(request.operationId)
      assertResourceId(request.resourceId)
      assertRevisionId(request.baseRevisionId)
      return this.enqueueStaging(matterId, async () => {
        const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
        const info = resolveSnapshotRecord(snapshot, request.snapshotRecordId)
        if (info.resourceId !== request.resourceId) {
          throw writingError('writing/document-not-found', `快照 ${request.snapshotRecordId} 不属于文稿 ${request.resourceId}`)
        }
        if (info.byteLength > this.config.documentReadMaxBytes) {
          throw writingError(
            'writing/document-too-large',
            `快照 ${request.snapshotRecordId} 大小 ${info.byteLength} 字节超过上限 ${this.config.documentReadMaxBytes}`,
          )
        }
        snapshot.assertRestrictionAllowed(this.patentCase(), {
          action: 'writing.document.read',
          resourceIds: [request.resourceId],
          mediaTypes: [info.mediaType],
        })
        signal.throwIfAborted()
        const object = await this.patentCase().readCaseObject(
          this.config.workspaceRoot,
          matterId,
          info.contentDigest,
        )
        let content: string
        try {
          content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(object.bytes)
        } catch (error) {
          throw writingError('writing/document-unreadable', `快照 ${request.snapshotRecordId} 内容不是有效的 UTF-8 文本`, { cause: error })
        }
        return this.writer().saveDocumentCandidate(matterId, {
          operationId: request.operationId,
          resourceId: request.resourceId,
          baseRevisionId: request.baseRevisionId,
          content,
        }, signal)
      })
    })
  }

  /**
   * Export one exact committed document revision to a new workspace file without overwriting existing paths.
   * @param matterId - Managed case identity.
   * @param request - Document, exact revision or head, format label, and destination path.
   * @param signal - Call cancellation signal.
   * @returns Exported revision identity, digest, path, and byte length.
   */
  @Remote({ name: 'exportDocument', resources: { 'patent-matter': matterId => matterId } })
  exportDocument(
    matterId: MatterId,
    request: ExportDocumentRequest,
    signal: AbortSignal,
  ): Promise<ExportedDocumentResult> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertResourceId(request.resourceId)
      if (request.revisionId !== null) assertRevisionId(request.revisionId)
      const format: unknown = request.format
      if (format !== 'txt' && format !== 'markdown') {
        invalidInput('format', String(format))
      }
      if (!relativePathSchema.safeParse(request.relativePath).success) {
        invalidInput('relativePath', request.relativePath)
      }
      await this.patentCase().assertCaseAccess(this.config.workspaceRoot, matterId, 'write')
      const { document, mediaType } = await this.loadDocumentContent(
        matterId,
        request.resourceId,
        request.revisionId,
        signal,
        ['writing.document.read', 'writing.document.export'],
      )
      await this.assertWriteSideEffectAllowed(
        matterId,
        ['writing.document.read', 'writing.document.export'],
        { resourceIds: [document.resourceId], mediaTypes: [mediaType] },
      )
      signal.throwIfAborted()
      return writeDocumentExport({
        workspaceRoot: this.config.workspaceRoot,
        relativePath: request.relativePath,
        content: document.content,
        format: request.format,
        resourceId: document.resourceId,
        revisionId: document.revisionId,
        contentDigest: document.contentDigest,
        signal,
      })
    })
  }

  /**
   * Project one committed DOCX writing document or adopted file revision into text and recoverable problems.
   * @param matterId - Managed case identity.
   * @param resourceId - Writing document or adopted file resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Projected text, sections, and recoverable problems with exact source identity.
   */
  @Remote({ name: 'extractDocxDocument', resources: { 'patent-matter': matterId => matterId } })
  extractDocxDocument(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<WritingDocxContent> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      assertResourceId(resourceId)
      if (revisionId !== null) assertRevisionId(revisionId)
      const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      const source = snapshot.resolveDocxSource(resourceId, revisionId)
      snapshot.assertRestrictionAllowed(this.patentCase(), {
        action: 'writing.document.read',
        resourceIds: [resourceId],
        mediaTypes: [source.mediaType],
      })
      const isDocx = source.relativePath.toLowerCase().endsWith('.docx') || source.mediaType.toLowerCase() === DOCX_MEDIA_TYPE
      if (!isDocx) {
        throw writingError('writing/invalid-input', `资源 ${resourceId} 不是 DOCX 文件`)
      }
      if (source.byteLength > this.config.documentReadMaxBytes) {
        throw writingError(
          'writing/document-too-large',
          `DOCX ${resourceId} 大小 ${source.byteLength} 字节超过上限 ${this.config.documentReadMaxBytes}`,
        )
      }
      signal.throwIfAborted()
      const revision = await this.patentCase().readCaseRevision(
        this.config.workspaceRoot,
        matterId,
        resourceId,
        source.revisionId,
      )
      const extracted = extractDocxText(revision.bytes, {
        maxArchiveEntries: this.config.docxArchiveEntryLimit,
        maxUncompressedBytes: this.config.docxUncompressedByteLimit,
      })
      return {
        matterId,
        resourceId,
        revisionId: source.revisionId,
        relativePath: source.relativePath,
        mediaType: source.mediaType,
        contentDigest: revision.snapshotDigest,
        byteLength: source.byteLength,
        text: extracted.text,
        sections: extracted.sections.map(section => ({
          text: section.text,
          headingLevel: section.headingLevel ?? null,
        })),
        problems: [...extracted.problems],
      }
    })
  }

  /**
   * Read the cached rebuildable case index without rebuilding it.
   * Loads the current case projection to evaluate active restrictions before returning the cached summary.
   * @param matterId - Managed case identity.
   * @param signal - Call cancellation signal.
   * @returns Cached index summary, or `null` when absent or stale.
   */
  @Remote({ name: 'readLocalIndex', resources: { 'patent-matter': matterId => matterId } })
  readLocalIndex(matterId: MatterId, signal: AbortSignal): Promise<WritingLocalIndex | null> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      const current = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
      current.assertRestrictionAllowed(this.patentCase(), { action: 'writing.case.read' })
      const snapshot = await this.patentCase().readCaseIndex(this.config.workspaceRoot, matterId)
      return snapshot === undefined ? null : localIndexSummary(matterId, snapshot)
    })
  }

  /**
   * Rebuild and return the derived case index from immutable package files after rechecking write access and restrictions.
   * @param matterId - Managed case identity.
   * @param signal - Call cancellation signal.
   * @returns Fresh index summary.
   */
  @Remote({ name: 'rebuildLocalIndex', resources: { 'patent-matter': matterId => matterId } })
  rebuildLocalIndex(matterId: MatterId, signal: AbortSignal): Promise<WritingLocalIndex> {
    return this.caseOperation(async () => {
      signal.throwIfAborted()
      assertMatterId(matterId)
      await this.assertWriteSideEffectAllowed(matterId, ['writing.case.read', 'writing.index.rebuild'])
      signal.throwIfAborted()
      const snapshot = await this.patentCase().rebuildCaseIndex(this.config.workspaceRoot, matterId)
      return localIndexSummary(matterId, snapshot)
    })
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentWriting: PatentWritingService
  }
}

export default PatentWritingService
