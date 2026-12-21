/**
 * Read-only interpretation of committed public patent-case packages for writing documents and materials.
 * @module @deepseek-ai/dsh-patent-writing/case-model
 */

import { z } from 'zod'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseRecord,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  ProjectId,
  RecordProjection,
  ResourceHead,
  ResourceId,
  ResourceProjection,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { PatentWritingError } from './errors.ts'
import type { DocumentType, WritingDocumentInfo, WritingMaterialInfo } from './types.ts'

/** Domain type and metadata record kind identifying writing document resources. */
export const WRITING_DOCUMENT_DOMAIN_TYPE = 'patent.writing.document'

/** Domain type and metadata record kind used by adopted source files. */
export const ADOPTED_FILE_DOMAIN_TYPE = 'patent.adoption.file'

const WRITING_DOCUMENT_RECORD_KIND = WRITING_DOCUMENT_DOMAIN_TYPE
const ADOPTED_FILE_RECORD_KIND = ADOPTED_FILE_DOMAIN_TYPE
const ADOPTED_PROJECT_RECORD_KIND = 'patent.adoption.project'

/** Zod schema for a branded identifier with a fixed prefix and 32 lowercase hex digits. */
function brandedIdSchema<T extends string>(prefix: string, message: string): z.ZodType<T> {
  return z.string().regex(new RegExp(`^${prefix}_[0-9a-f]{32}$`, 'u'), message).transform(value => value as T)
}

/** Project-relative POSIX path metadata field schema. */
export const relativePathSchema = z.string().min(1).max(500).refine(value =>
  value.trim() === value
  && !value.startsWith('/')
  && !value.includes('\\')
  && !/[\0\r\n]/u.test(value)
  && value.split('/').every(part => part.length > 0 && part !== '.' && part !== '..'),
'relativePath 必须是不越界的 POSIX 相对路径')

/** Branded matter identifier schema. */
export const matterIdSchema: z.ZodType<MatterId> = brandedIdSchema('matter', 'matterId 无效')

/** Branded project identifier schema. */
export const projectIdSchema: z.ZodType<ProjectId> = brandedIdSchema('project', 'projectId 无效')

/** Branded resource identifier schema. */
export const resourceIdSchema: z.ZodType<ResourceId> = brandedIdSchema('resource', 'resourceId 无效')

/** Branded revision identifier schema. */
export const revisionIdSchema: z.ZodType<RevisionId> = brandedIdSchema('revision', 'revisionId 无效')

/** Branded operation identifier schema. */
export const operationIdSchema: z.ZodType<OperationId> = brandedIdSchema('operation', 'operationId 无效')

/** Document category schema. */
export const documentTypeSchema = z.enum(['claims', 'spec', 'response', 'other'])

const documentMetadataSchema: z.ZodType<WritingDocumentMetadata> = z.object({
  resourceId: resourceIdSchema,
  projectId: projectIdSchema,
  relativePath: relativePathSchema,
  documentType: documentTypeSchema,
  operationId: operationIdSchema,
}).strict()

const adoptedFileMetadataSchema = z.object({
  resourceId: resourceIdSchema,
  revisionId: revisionIdSchema,
  relativePath: relativePathSchema,
  mediaType: z.string().min(1),
  byteLength: z.number().int().nonnegative(),
})

const projectRecordSchema = z.object({
  projectId: projectIdSchema,
  title: z.string().min(1).optional(),
})

interface WritingDocumentMetadata {
  readonly resourceId: ResourceId
  readonly projectId: ProjectId
  readonly relativePath: string
  readonly documentType: DocumentType
  readonly operationId: OperationId
}

interface AdoptedFileMetadata {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly relativePath: string
  readonly mediaType: string
  readonly byteLength: number
}

type RevisionRecord = Extract<CaseRecord, { readonly kind: 'case.revision' }>

/** One committed document resource resolved to an exact revision and metadata record. */
export interface ResolvedWritingDocument {
  readonly resource: ResourceProjection
  readonly projectId: ProjectId
  readonly revisionId: RevisionId
  readonly revision: RevisionRecord
  readonly metadataRecordId: Digest
  readonly metadata: WritingDocumentMetadata
  readonly metadataCreatedAt: string
  readonly revisionCreatedAt: string
}

/** One committed PDF material resource resolved to its exact revision and file metadata. */
export interface ResolvedWritingMaterial {
  readonly resource: ResourceProjection
  readonly revisionId: RevisionId
  readonly revision: RevisionRecord
  readonly metadataRecordId: Digest
  readonly metadata: AdoptedFileMetadata
  readonly metadataCreatedAt: string
}

/** One pre-existing document metadata record found for an operation retry. */
export interface ExistingDocumentMetadata {
  readonly recordId: Digest
  readonly createdAt: string
}

function isPdfMaterial(relativePath: string, mediaType: string): boolean {
  return relativePath.toLowerCase().endsWith('.pdf') || mediaType.toLowerCase() === 'application/pdf'
}

function fileNameOf(relativePath: string): string {
  const slash = relativePath.lastIndexOf('/')
  return slash === -1 ? relativePath : relativePath.slice(slash + 1)
}

function byPathAndResource(left: WritingDocumentInfo, right: WritingDocumentInfo): number {
  return left.relativePath.localeCompare(right.relativePath) || left.resourceId.localeCompare(right.resourceId)
}

function byMaterialPathAndResource(left: WritingMaterialInfo, right: WritingMaterialInfo): number {
  return left.relativePath.localeCompare(right.relativePath) || left.resourceId.localeCompare(right.resourceId)
}

/**
 * Immutable view of one committed managed case package with writing metadata helpers.
 * @remarks Each snapshot is bound to one projection read and one host call.
 */
export class ManagedWritingSnapshot {
  private readonly records: ReadonlyMap<string, RecordProjection>
  private readonly revisionsById: ReadonlyMap<string, readonly RevisionRecord[]>

  /**
   * Create a snapshot view over one already-derived case projection.
   * @param matterId - Stable case identity the projection belongs to.
   * @param projection - Deterministic public case projection.
   */
  constructor(
    readonly matterId: MatterId,
    readonly projection: PatentCaseProjection,
  ) {
    this.records = new Map(projection.records.map(state => [state.id, state]))
    const revisions = new Map<string, RevisionRecord[]>()
    for (const state of projection.records) {
      if (state.status !== 'valid' || state.record.kind !== 'case.revision') continue
      const revisionId = state.record.body.revisionId
      const entries = revisions.get(revisionId) ?? []
      entries.push(state.record)
      revisions.set(revisionId, entries)
    }
    this.revisionsById = revisions
  }

  /**
   * Read one authorized case projection and index its immutable records.
   * @param patentCase - Public case service for the current host call.
   * @param workspaceRoot - Authorized workspace root containing the case package.
   * @param matterId - Stable case identity.
   * @returns A snapshot for reading committed writing state.
   */
  static async load(patentCase: PatentCase, workspaceRoot: string, matterId: MatterId): Promise<ManagedWritingSnapshot> {
    const projection = await patentCase.readCaseProjection(workspaceRoot, matterId)
    return new ManagedWritingSnapshot(matterId, projection)
  }

  /** Current restriction generation derived from the committed package. */
  get restrictionGeneration(): number {
    return this.projection.restrictionGeneration
  }

  private revisionRecord(revisionId: RevisionId, errorCode: 'WRITING_DOCUMENT_UNREADABLE' | 'WRITING_MATERIAL_UNREADABLE'): RevisionRecord {
    const entries = this.revisionsById.get(revisionId) ?? []
    if (entries.length !== 1) {
      throw new PatentWritingError(errorCode, `版本 ${revisionId} 缺少唯一且有效的 case.revision 记录`)
    }
    return entries[0] as RevisionRecord
  }

  private referencedDomainRecord<T>(
    ids: readonly Digest[],
    kind: string,
    schema: z.ZodType<T>,
    label: string,
    errorCode: 'WRITING_DOCUMENT_UNREADABLE' | 'WRITING_MATERIAL_UNREADABLE',
  ): { readonly recordId: Digest; readonly body: T; readonly createdAt: string } {
    const matches: RecordProjection[] = []
    for (const id of ids) {
      const state = this.records.get(id)
      if (state !== undefined && state.kind === kind) matches.push(state)
    }
    if (matches.length === 0) throw new PatentWritingError(errorCode, `${label}缺少 ${kind} 记录`)
    if (matches.length > 1) throw new PatentWritingError(errorCode, `${label}包含多份 ${kind} 记录`)
    const state = matches[0] as RecordProjection
    if (state.status === 'invalid') {
      throw new PatentWritingError(errorCode, `${label}配套记录 ${state.id} 无效：${state.message}`)
    }
    if (state.status === 'unsupported') {
      throw new PatentWritingError(errorCode, `${label}配套记录 ${state.id} 需要当前宿主不支持的能力`)
    }
    const parsed = schema.safeParse(state.record.body)
    if (!parsed.success) {
      throw new PatentWritingError(errorCode, `${label}配套记录 ${state.id} 字段无效`)
    }
    return { recordId: state.id as Digest, body: parsed.data, createdAt: state.record.createdAt }
  }

  private singleHead(
    resource: ResourceProjection,
    conflictCode: 'WRITING_DOCUMENT_CONFLICT' | 'WRITING_MATERIAL_UNREADABLE',
    notFoundCode: 'WRITING_DOCUMENT_NOT_FOUND' | 'WRITING_MATERIAL_NOT_FOUND',
    label: string,
  ): ResourceHead {
    if (resource.heads.length === 0) {
      throw new PatentWritingError(notFoundCode, `${label} ${resource.resourceId} 没有已提交版本`)
    }
    if (resource.heads.length > 1 || resource.requiresResolution) {
      throw new PatentWritingError(conflictCode, `${label} ${resource.resourceId} 存在多个有效分支，需先解决分支`)
    }
    const head = resource.heads[0] as ResourceHead
    if (head.status !== 'available') {
      throw new PatentWritingError(conflictCode === 'WRITING_DOCUMENT_CONFLICT'
        ? 'WRITING_DOCUMENT_UNREADABLE'
        : 'WRITING_MATERIAL_UNREADABLE', `${label} ${resource.resourceId} 内容状态为 ${head.status}`)
    }
    return head
  }

  /**
   * Whether any committed writing document resource needs an unsupported capability.
   * @returns `true` when a `case.resource` writing document record is unsupported.
   */
  hasUnsupportedDocumentResource(): boolean {
    return this.projection.records.some(state =>
      state.status === 'unsupported'
      && state.record.kind === 'case.resource'
      && state.record.body.domainType === WRITING_DOCUMENT_DOMAIN_TYPE)
  }

  /**
   * Resolve one committed document resource to the requested revision or its unique head.
   * @param resource - Document resource projection.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @returns Resolved document metadata and revision.
   */
  resolveDocument(resource: ResourceProjection, revisionId: RevisionId | null): ResolvedWritingDocument {
    if (resource.domainType !== WRITING_DOCUMENT_DOMAIN_TYPE) {
      throw new PatentWritingError('WRITING_DOCUMENT_NOT_FOUND', `资源 ${resource.resourceId} 不是撰写文稿`)
    }
    if (resource.scope !== 'project' || resource.projectId === undefined) {
      throw new PatentWritingError('WRITING_DOCUMENT_UNREADABLE', `文稿资源 ${resource.resourceId} 必须归属于项目`)
    }
    const chosenRevisionId = revisionId ?? this.singleHead(
      resource,
      'WRITING_DOCUMENT_CONFLICT',
      'WRITING_DOCUMENT_NOT_FOUND',
      '文稿',
    ).revisionId
    const revision = this.revisionRecord(chosenRevisionId, 'WRITING_DOCUMENT_UNREADABLE')
    if (revision.body.resourceId !== resource.resourceId) {
      throw new PatentWritingError('WRITING_DOCUMENT_NOT_FOUND', `版本 ${chosenRevisionId} 不属于文稿 ${resource.resourceId}`)
    }
    const metadata = this.referencedDomainRecord(
      revision.body.domainRecordIds,
      WRITING_DOCUMENT_RECORD_KIND,
      documentMetadataSchema,
      '文档版本',
      'WRITING_DOCUMENT_UNREADABLE',
    )
    if (metadata.body.resourceId !== resource.resourceId || metadata.body.projectId !== resource.projectId) {
      throw new PatentWritingError('WRITING_DOCUMENT_UNREADABLE', `文稿 ${resource.resourceId} 的元数据与资源不一致`)
    }
    return {
      resource,
      projectId: resource.projectId,
      revisionId: chosenRevisionId,
      revision,
      metadataRecordId: metadata.recordId,
      metadata: metadata.body,
      metadataCreatedAt: metadata.createdAt,
      revisionCreatedAt: revision.createdAt,
    }
  }

  /**
   * Resolve one committed document resource by identity to the requested revision or its unique head.
   * @param resourceId - Document resource identity.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @returns Resolved document metadata and revision.
   */
  resolveDocumentById(resourceId: ResourceId, revisionId: RevisionId | null): ResolvedWritingDocument {
    const resource = this.documentResource(resourceId)
    if (resource === undefined) {
      throw new PatentWritingError('WRITING_DOCUMENT_NOT_FOUND', `案件 ${this.matterId} 不存在文稿 ${resourceId}`)
    }
    return this.resolveDocument(resource, revisionId)
  }

  /**
   * List every committed writing document sorted by path and resource identity.
   * @returns Document metadata with single committed heads.
   */
  documents(): WritingDocumentInfo[] {
    if (this.hasUnsupportedDocumentResource()) {
      throw new PatentWritingError('WRITING_DOCUMENT_UNREADABLE', '案件包含需要当前宿主不支持能力的文稿资源')
    }
    const documents: WritingDocumentInfo[] = []
    for (const resource of this.projection.resources) {
      if (resource.domainType !== WRITING_DOCUMENT_DOMAIN_TYPE || resource.heads.length === 0) continue
      const resolved = this.resolveDocument(resource, null)
      documents.push({
        matterId: this.matterId,
        projectId: resolved.projectId,
        resourceId: resource.resourceId,
        relativePath: resolved.metadata.relativePath,
        documentType: resolved.metadata.documentType,
        currentRevision: resolved.revisionId,
        createdAt: resolved.metadataCreatedAt,
      })
    }
    return documents.sort(byPathAndResource)
  }

  /**
   * Find a committed document resource by its stable identity.
   * @param resourceId - Document resource identity.
   * @returns Resource projection, or `undefined` when this case has no such writing document.
   */
  documentResource(resourceId: ResourceId): ResourceProjection | undefined {
    return this.projection.resources.find(resource =>
      resource.resourceId === resourceId && resource.domainType === WRITING_DOCUMENT_DOMAIN_TYPE)
  }

  /**
   * Read project identities declared by valid case project records.
   * @returns Project identities present in the case package.
   */
  projectIds(): ReadonlySet<ProjectId> {
    const ids = new Set<ProjectId>()
    for (const state of this.projection.records) {
      if (state.status !== 'valid' || state.kind !== ADOPTED_PROJECT_RECORD_KIND) continue
      const parsed = projectRecordSchema.safeParse(state.record.body)
      if (parsed.success) ids.add(parsed.data.projectId)
    }
    return ids
  }

  /**
   * Read optional project titles from valid case project records.
   * @returns Map from project identity to non-empty title.
   */
  projectTitles(): ReadonlyMap<ProjectId, string> {
    const titles = new Map<ProjectId, string>()
    for (const state of this.projection.records) {
      if (state.status !== 'valid' || state.kind !== ADOPTED_PROJECT_RECORD_KIND) continue
      const parsed = projectRecordSchema.safeParse(state.record.body)
      if (!parsed.success || parsed.data.title === undefined) continue
      if (!titles.has(parsed.data.projectId)) titles.set(parsed.data.projectId, parsed.data.title)
    }
    return titles
  }

  /**
   * Collect project identities declared by project records or referenced by project-scoped resources.
   * @returns Project identities visible in the committed case state.
   */
  knownProjectIds(): ReadonlySet<ProjectId> {
    const ids = new Set<ProjectId>(this.projectIds())
    for (const resource of this.projection.resources) {
      if (resource.scope === 'project' && resource.projectId !== undefined) ids.add(resource.projectId)
    }
    return ids
  }

  /**
   * Whether any valid document metadata record claims a project path outside one excluded resource.
   * @param projectId - Project identity.
   * @param relativePath - Project-relative POSIX path.
   * @param excludeResourceId - Document resource allowed to own the path.
   * @returns `true` when another committed or staged document metadata record claims the path.
   */
  hasDocumentPathConflict(projectId: ProjectId, relativePath: string, excludeResourceId: ResourceId): boolean {
    for (const state of this.projection.records) {
      if (state.status !== 'valid' || state.kind !== WRITING_DOCUMENT_RECORD_KIND) continue
      const parsed = documentMetadataSchema.safeParse(state.record.body)
      if (!parsed.success) continue
      if (parsed.data.projectId === projectId
        && parsed.data.relativePath === relativePath
        && parsed.data.resourceId !== excludeResourceId) return true
    }
    return false
  }

  private resolveAdoptedFile(resource: ResourceProjection, revisionId: RevisionId | null): ResolvedWritingMaterial {
    if (resource.domainType !== ADOPTED_FILE_DOMAIN_TYPE) {
      throw new PatentWritingError('WRITING_MATERIAL_NOT_FOUND', `资源 ${resource.resourceId} 不是案卷材料`)
    }
    const chosenRevisionId = revisionId ?? this.singleHead(
      resource,
      'WRITING_MATERIAL_UNREADABLE',
      'WRITING_MATERIAL_NOT_FOUND',
      '材料',
    ).revisionId
    const revision = this.revisionRecord(chosenRevisionId, 'WRITING_MATERIAL_UNREADABLE')
    if (revision.body.resourceId !== resource.resourceId) {
      throw new PatentWritingError('WRITING_MATERIAL_NOT_FOUND', `版本 ${chosenRevisionId} 不属于材料 ${resource.resourceId}`)
    }
    const metadata = this.referencedDomainRecord(
      revision.body.domainRecordIds,
      ADOPTED_FILE_RECORD_KIND,
      adoptedFileMetadataSchema,
      '材料版本',
      'WRITING_MATERIAL_UNREADABLE',
    )
    if (metadata.body.resourceId !== resource.resourceId || metadata.body.revisionId !== chosenRevisionId) {
      throw new PatentWritingError('WRITING_MATERIAL_UNREADABLE', `材料 ${resource.resourceId} 的元数据与版本不一致`)
    }
    return {
      resource,
      revisionId: chosenRevisionId,
      revision,
      metadataRecordId: metadata.recordId,
      metadata: metadata.body,
      metadataCreatedAt: metadata.createdAt,
    }
  }

  /**
   * Resolve one committed adopted-file resource as a PDF material.
   * @param resource - Adopted-file resource projection.
   * @param revisionId - Exact revision, or `null` for the unique committed head.
   * @returns Resolved material metadata and revision.
   */
  resolveMaterial(resource: ResourceProjection, revisionId: RevisionId | null): ResolvedWritingMaterial {
    const resolved = this.resolveAdoptedFile(resource, revisionId)
    if (!isPdfMaterial(resolved.metadata.relativePath, resolved.metadata.mediaType)) {
      throw new PatentWritingError('WRITING_MATERIAL_NOT_FOUND', `材料 ${resource.resourceId} 不是 PDF 文件`)
    }
    return resolved
  }

  /**
   * List every committed PDF material sorted by path and resource identity.
   * @returns Material metadata with exact single heads.
   */
  materials(): WritingMaterialInfo[] {
    const materials: WritingMaterialInfo[] = []
    for (const resource of this.projection.resources) {
      if (resource.domainType !== ADOPTED_FILE_DOMAIN_TYPE || resource.heads.length === 0) continue
      const resolved = this.resolveAdoptedFile(resource, null)
      if (!isPdfMaterial(resolved.metadata.relativePath, resolved.metadata.mediaType)) continue
      materials.push(this.materialInfoOf(resolved))
    }
    return materials.sort(byMaterialPathAndResource)
  }

  /**
   * Project one resolved material into its public listing fields.
   * @param resolved - Resolved material resource, revision, and metadata.
   * @returns Public material listing entry.
   */
  materialInfoOf(resolved: ResolvedWritingMaterial): WritingMaterialInfo {
    const snapshotDigest = resolved.revision.body.snapshotDigest
    return {
      matterId: this.matterId,
      resourceId: resolved.resource.resourceId,
      revisionId: resolved.revisionId,
      relativePath: resolved.metadata.relativePath,
      fileName: fileNameOf(resolved.metadata.relativePath),
      mediaType: resolved.metadata.mediaType,
      byteLength: resolved.metadata.byteLength,
      contentDigest: snapshotDigest,
    }
  }

  /**
   * Find the resource record created by an operation, when the operation retried.
   * @param operationId - Operation that may have created a document resource.
   * @returns Matching document resource identity, or `undefined`.
   */
  documentResourceIdByOperation(operationId: OperationId): ResourceId | undefined {
    for (const state of this.projection.records) {
      if (state.status !== 'valid' || state.record.kind !== 'case.resource') continue
      const body = state.record.body
      if (body.operationId !== operationId || body.domainType !== WRITING_DOCUMENT_DOMAIN_TYPE) continue
      if (body.scope !== 'project') continue
      return body.resourceId
    }
    return undefined
  }

  /**
   * Find the document metadata record written by an operation, when the operation retried.
   * @param operationId - Operation that may have written a metadata record.
   * @param resourceId - Document resource identity.
   * @returns Existing metadata record identity and timestamp, or `undefined`.
   */
  documentMetadataByOperation(operationId: OperationId, resourceId: ResourceId): ExistingDocumentMetadata | undefined {
    const matches: ExistingDocumentMetadata[] = []
    for (const state of this.projection.records) {
      if (state.status !== 'valid' || state.kind !== WRITING_DOCUMENT_RECORD_KIND) continue
      const parsed = documentMetadataSchema.safeParse(state.record.body)
      if (!parsed.success || parsed.data.operationId !== operationId || parsed.data.resourceId !== resourceId) continue
      matches.push({ recordId: state.id as Digest, createdAt: state.record.createdAt })
    }
    if (matches.length > 1) {
      throw new PatentWritingError('WRITING_DOCUMENT_UNREADABLE', `操作 ${operationId} 写入了多份文稿元数据记录`)
    }
    return matches[0]
  }

  /**
   * Check whether an operation already has a registered candidate record.
   * @param operationId - Operation identity to inspect.
   * @returns `true` when the projection contains a candidate for that operation.
   */
  hasCandidateForOperation(operationId: OperationId): boolean {
    return this.projection.candidates.some(candidate => candidate.operationId === operationId)
  }
}
