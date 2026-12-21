/**
 * Managed patent-writing host service backed by the public patent-case contract.
 * @module @deepseek-ai/dsh-patent-writing/service
 */

import { Service, type Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import z from '@deepseek-ai/schemastery'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  MatterId,
  ProjectId,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import {
  ADOPTED_FILE_DOMAIN_TYPE,
  ManagedWritingSnapshot,
  matterIdSchema,
  projectIdSchema,
  resourceIdSchema,
  revisionIdSchema,
} from './case-model.ts'
import { analyzeDocumentText } from './document-analysis.ts'
import { PatentWritingError } from './errors.ts'
import { ManagedDocumentWriter } from './managed-document-writer.ts'
import type {
  CreateDocumentCandidateRequest,
  DocumentAnalysisResult,
  DocumentCandidateResult,
  SaveDocumentCandidateRequest,
  WritingCaseDetail,
  WritingDocumentContent,
  WritingDocumentInfo,
  WritingMaterialContent,
  WritingMaterialListResult,
  WritingProjectInfo,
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
}

interface ResolvedConfig {
  readonly workspaceRoot: string
  readonly materialListLimit: number
  readonly materialReadMaxBytes: number
  readonly documentReadMaxBytes: number
}

const DEFAULT_MATERIAL_LIST_LIMIT = 200
const DEFAULT_MATERIAL_READ_MAX_BYTES = 33_554_432
const DEFAULT_DOCUMENT_READ_MAX_BYTES = 16_777_216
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
  return { workspaceRoot, materialListLimit, materialReadMaxBytes, documentReadMaxBytes }
}

function invalidInput(label: string, value: string): never {
  throw new PatentWritingError('WRITING_INVALID_INPUT', `${label} 无效：${value}`)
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

/**
 * Host service exposing committed writing documents and PDF materials plus candidate
 * staging over `ctx.patentCase`. Every read and write reaches case data through that
 * public service and its host-only writer capability.
 */
export class PatentWritingService extends Service {
  static Config: z<Config, Config> = z.object({
    workspaceRoot: z.string(),
    materialListLimit: z.number().default(DEFAULT_MATERIAL_LIST_LIMIT),
    materialReadMaxBytes: z.number().default(DEFAULT_MATERIAL_READ_MAX_BYTES),
    documentReadMaxBytes: z.number().default(DEFAULT_DOCUMENT_READ_MAX_BYTES),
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
      throw new PatentWritingError('WRITING_SERVICE_UNAVAILABLE', '受管撰写需要挂载 ctx.patentCase')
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

  /**
   * List managed cases visible to the current caller in the configured workspace.
   * @param signal - Call cancellation signal.
   * @returns Sorted stable case identities.
   */
  async listAuthorizedMatters(signal: AbortSignal): Promise<readonly MatterId[]> {
    signal.throwIfAborted()
    const matters = await this.patentCase().listAuthorizedCases(this.config.workspaceRoot)
    return [...matters].sort()
  }

  /**
   * Read committed project and document metadata for one managed case.
   * @param matterId - Managed case identity.
   * @param signal - Call cancellation signal.
   * @returns Projects and their committed documents.
   */
  async openCase(matterId: MatterId, signal: AbortSignal): Promise<WritingCaseDetail> {
    signal.throwIfAborted()
    assertMatterId(matterId)
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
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
  }

  /**
   * List committed documents in one project of a managed case.
   * @param matterId - Managed case identity.
   * @param projectId - Project identity.
   * @param signal - Call cancellation signal.
   * @returns Documents sorted by relative path and resource identity.
   */
  async listDocuments(
    matterId: MatterId,
    projectId: ProjectId,
    signal: AbortSignal,
  ): Promise<readonly WritingDocumentInfo[]> {
    signal.throwIfAborted()
    assertMatterId(matterId)
    assertProjectId(projectId)
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
    return snapshot.documents().filter(document => document.projectId === projectId)
  }

  /**
   * Read one exact committed document revision, or the unique committed head.
   * @param matterId - Managed case identity.
   * @param resourceId - Document resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Document metadata and decoded UTF-8 content.
   */
  async readDocument(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<WritingDocumentContent> {
    signal.throwIfAborted()
    assertMatterId(matterId)
    assertResourceId(resourceId)
    if (revisionId !== null) assertRevisionId(revisionId)
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
    const resolved = snapshot.resolveDocumentById(resourceId, revisionId)
    const declaredBytes = resolved.revision.body.byteLength
    if (declaredBytes > this.config.documentReadMaxBytes) {
      throw new PatentWritingError(
        'WRITING_DOCUMENT_TOO_LARGE',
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
      content = new TextDecoder('utf-8', { fatal: true }).decode(revision.bytes)
    } catch (error) {
      throw new PatentWritingError('WRITING_DOCUMENT_UNREADABLE', `文稿 ${resourceId} 内容不是有效的 UTF-8 文本`, { cause: error })
    }
    return {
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
    }
  }

  /**
   * Analyze one exact committed document revision with deterministic source offsets.
   * @param matterId - Managed case identity.
   * @param resourceId - Document resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Sections, claims, and numbering issues bound to the exact revision.
   */
  async analyzeDocument(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<DocumentAnalysisResult> {
    const document = await this.readDocument(matterId, resourceId, revisionId, signal)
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
  }

  /**
   * List bounded committed PDF materials in one managed case.
   * @param matterId - Managed case identity.
   * @param signal - Call cancellation signal.
   * @returns Materials up to the configured limit with an explicit truncation flag.
   */
  async listMaterials(matterId: MatterId, signal: AbortSignal): Promise<WritingMaterialListResult> {
    signal.throwIfAborted()
    assertMatterId(matterId)
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
    const materials = snapshot.materials()
    return {
      materials: materials.slice(0, this.config.materialListLimit),
      total: materials.length,
      truncated: materials.length > this.config.materialListLimit,
    }
  }

  /**
   * Read bounded PDF bytes for one exact committed material revision or unique head.
   * @param matterId - Managed case identity.
   * @param resourceId - Material resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @param signal - Call cancellation signal.
   * @returns Material metadata and base64-encoded PDF bytes.
   */
  async openMaterial(
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId | null,
    signal: AbortSignal,
  ): Promise<WritingMaterialContent> {
    signal.throwIfAborted()
    assertMatterId(matterId)
    assertResourceId(resourceId)
    if (revisionId !== null) assertRevisionId(revisionId)
    const snapshot = await ManagedWritingSnapshot.load(this.patentCase(), this.config.workspaceRoot, matterId)
    const resource = snapshot.projection.resources.find(item =>
      item.resourceId === resourceId && item.domainType === ADOPTED_FILE_DOMAIN_TYPE)
    if (resource === undefined) {
      throw new PatentWritingError('WRITING_MATERIAL_NOT_FOUND', `案件 ${matterId} 不存在材料 ${resourceId}`)
    }
    const resolved = snapshot.resolveMaterial(resource, revisionId)
    const declaredBytes = resolved.revision.body.byteLength
    if (declaredBytes > this.config.materialReadMaxBytes) {
      throw new PatentWritingError(
        'WRITING_MATERIAL_TOO_LARGE',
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
  }

  /**
   * Stage a new document resource candidate without publishing a commit.
   * @param matterId - Managed case identity.
   * @param request - Idempotent create request.
   * @param signal - Call cancellation signal.
   * @returns Candidate identity and staged content digest.
   */
  async createDocumentCandidate(
    matterId: MatterId,
    request: CreateDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    signal.throwIfAborted()
    return this.enqueueStaging(matterId, () => this.writer().createDocumentCandidate(matterId, request, signal))
  }

  /**
   * Stage a new revision candidate for an existing document without publishing a commit.
   * @param matterId - Managed case identity.
   * @param request - Idempotent save request bound to the current head revision.
   * @param signal - Call cancellation signal.
   * @returns Candidate identity and staged content digest.
   */
  async saveDocumentCandidate(
    matterId: MatterId,
    request: SaveDocumentCandidateRequest,
    signal: AbortSignal,
  ): Promise<DocumentCandidateResult> {
    signal.throwIfAborted()
    return this.enqueueStaging(matterId, () => this.writer().saveDocumentCandidate(matterId, request, signal))
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentWriting: PatentWritingService
  }
}

export default PatentWritingService
