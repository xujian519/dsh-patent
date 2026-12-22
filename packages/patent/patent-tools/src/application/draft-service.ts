/**
 * Managed snapshots of controlled application draft files.
 *
 * Workspace-relative model input and host-selected external files are two transient
 * import routes into the same immutable project-scoped draft resources. No source path
 * is stored in the shared case records.
 * @module @deepseek-ai/dsh-patent-tools/application/draft-service
 */

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve } from 'node:path'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseHostWriter,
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
  PatentCaseProtocolError,
  canonicalDigest,
  contentDigest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  type ApplicationDraftRole,
} from '@deepseek-ai/dsh-patent-core'
import {
  APPLICATION_CASE_READ_OPTIONS,
  assertCommitReady,
  assertCaseToolProducer,
  findOperationCommit,
  linearCaseCommitHeads,
  serviceProducer,
} from './managed-records.ts'
import { ApplicationProjectService, type ApplicationProjectServiceOptions } from './project-service.ts'

/** Supported transient media types for controlled application draft text. */
export type ApplicationDraftMediaType = 'text/markdown' | 'text/plain'

/** Runtime inputs for one per-call draft snapshot service. */
export type ApplicationDraftSnapshotServiceOptions = ApplicationProjectServiceOptions

/** Minimal regular-file facts used to reject a path replaced during a draft read. */
export interface DraftFileStats {
  readonly dev: number | bigint
  readonly ino: number | bigint
  readonly size?: number | bigint
  isSymbolicLink(): boolean
  isDirectory(): boolean
  isFile(): boolean
}

/** One descriptor opened for draft reading. */
export interface DraftFileHandle {
  stat(): Promise<DraftFileStats>
  readFile(): Promise<Uint8Array>
  close(): Promise<void>
}

/** File operations used to resolve and read controlled draft sources. */
export interface DraftFileOperations {
  lstat(path: string): Promise<DraftFileStats>
  realpath(path: string): Promise<string>
  open(path: string, flags: number): Promise<DraftFileHandle>
}

interface ResolvedDraftFile {
  readonly path: string
  readonly canonicalPath: string
}

/** One project-scoped draft role and a path relative to the authorized workspace. */
export interface WorkspaceDraftFile {
  readonly role: ApplicationDraftRole
  readonly relativePath: string
}

/** Model-facing snapshot request using only workspace-relative paths. */
export interface SnapshotWorkspaceDraftRequest {
  readonly operationId: OperationId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly files: readonly WorkspaceDraftFile[]
}

/** Host-selected external import; this path-bearing value is never persisted. */
export interface AuthorizedImportRef {
  readonly role: ApplicationDraftRole
  readonly path: string
  readonly expectedDigest: Digest
  readonly mediaType: ApplicationDraftMediaType
}

/** Host-selected snapshot request for files outside the workspace. */
export interface SnapshotImportedDraftRequest {
  readonly operationId: OperationId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly imports: readonly AuthorizedImportRef[]
}

/** One recorded draft resource revision. */
export interface SnapshotDraftRevision {
  readonly role: ApplicationDraftRole
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
  readonly mediaType: ApplicationDraftMediaType
  readonly bytes: number
}

/** Result of one managed application draft snapshot.
 */
export interface SnapshotApplicationDraftResult {
  readonly status: 'recorded' | 'replayed'
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly drafts: readonly SnapshotDraftRevision[]
  readonly commitId: Digest
}

interface DraftInput {
  readonly role: ApplicationDraftRole
  readonly bytes: Uint8Array
  readonly mediaType: ApplicationDraftMediaType
}

interface PlannedRevision {
  readonly input: DraftInput
  readonly domainType: string
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
  readonly existingResource: PatentCaseProjection['resources'][number] | undefined
  readonly existingRevisionRecordId: Digest | undefined
  readonly existingResourceRecordId: Digest | undefined
}

function snapshotRevisions(plans: readonly PlannedRevision[]): readonly SnapshotDraftRevision[] {
  return plans.map(plan => ({
    role: plan.input.role,
    resourceId: plan.resourceId,
    revisionId: plan.revisionId,
    snapshotDigest: plan.snapshotDigest,
    mediaType: plan.input.mediaType,
    bytes: plan.input.bytes.byteLength,
  }))
}

const ROLE_ORDER: Readonly<Record<ApplicationDraftRole, number>> = {
  claims: 0,
  specification: 1,
  abstract: 2,
}
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/u
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })
const DRAFT_OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW
/** Largest draft file accepted by one snapshot read. */
const MAX_DRAFT_FILE_BYTES = 16 * 1024 * 1024
const NODE_DRAFT_FILE_OPERATIONS: DraftFileOperations = {
  lstat: path => lstat(path),
  realpath: path => realpath(path),
  open: (path, flags) => open(path, flags),
}

function isDraftRole(value: unknown): value is ApplicationDraftRole {
  return typeof value === 'string' && Object.hasOwn(APPLICATION_DRAFT_DOMAIN_TYPES, value)
}

function isDraftMediaType(value: unknown): value is ApplicationDraftMediaType {
  return value === 'text/markdown' || value === 'text/plain'
}

function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

function isSymlinkLoopError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP'
}

function isNotDirectoryError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOTDIR'
}

function isInaccessiblePathError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false
  return error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EIO'
}

function throwDraftPathError(error: unknown, missingMessage: string, changedMessage: string): never {
  if (isMissingPathError(error)) {
    throw new PatentCaseProtocolError('REFERENCE_MISSING', missingMessage, { cause: error })
  }
  if (isSymlinkLoopError(error) || isNotDirectoryError(error) || isInaccessiblePathError(error)) {
    throw new PatentCaseProtocolError('POLICY_DENIED', changedMessage, { cause: error })
  }
  throw error
}

function derivedId(kind: 'resource' | 'revision', seed: string): string {
  return `${kind}_${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

function mediaTypeForPath(relativePath: string): ApplicationDraftMediaType {
  const extension = extname(relativePath).toLowerCase()
  if (extension === '.md' || extension === '.markdown') return 'text/markdown'
  if (extension === '.txt') return 'text/plain'
  throw new PatentCaseProtocolError('RECORD_INVALID', `申请稿 ${relativePath} 必须是 Markdown 或 TXT 文件`)
}

function assertUsableDraftBytes(bytes: Uint8Array, subject: string): void {
  let text: string
  try {
    text = UTF8_DECODER.decode(bytes)
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `${subject} 不是有效的 UTF-8 文本`, { cause: error })
  }
  if (text.trim().length === 0) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `${subject} 不能为空`)
  }
}

function pathSegments(path: string, label: string): readonly string[] {
  if (path.includes('\0') || path.trim() !== path) {
    throw new PatentCaseProtocolError('POLICY_DENIED', `${label} 不能为空或包含空白控制`)
  }
  if (isAbsolute(path)) throw new PatentCaseProtocolError('POLICY_DENIED', `${label} 必须是工作区相对路径`)
  const segments = path.split(/[\\/]/u)
  if (segments.some(segment => segment === '' || segment === '.' || segment === '..' || segment.includes(':'))) {
    throw new PatentCaseProtocolError('POLICY_DENIED', `${label} 不得包含空段、.、.. 或驱动器前缀`)
  }
  if (segments.some(segment => segment.toLowerCase() === '_patent-case')) {
    throw new PatentCaseProtocolError('POLICY_DENIED', `${label} 不得访问案件包内部目录`)
  }
  return segments
}

function assertAbsoluteImportPath(path: string): void {
  if (!isAbsolute(path) || path.includes('\0') || path.trim() !== path) {
    throw new PatentCaseProtocolError('POLICY_DENIED', '授权导入位置必须是规范绝对路径')
  }
  const segments = path.replace(/^[A-Za-z]:/u, '').split(/[\\/]+/u).filter(segment => segment.length > 0)
  if (segments.some(segment => segment === '.' || segment === '..'
    || segment.toLowerCase() === '_patent-case'
    || segment.includes(':'))) {
    throw new PatentCaseProtocolError('POLICY_DENIED', '授权导入位置不得访问案件包内部目录、驱动器相对段或包含路径跳转')
  }
}

async function resolveWorkspaceDraftPath(
  workspaceRoot: string,
  relativePath: string,
  fileOperations: DraftFileOperations,
): Promise<ResolvedDraftFile> {
  const segments = pathSegments(relativePath, '申请稿路径')
  let canonicalRoot: string
  try {
    canonicalRoot = await fileOperations.realpath(resolve(workspaceRoot))
  } catch (error: unknown) {
    throwDraftPathError(error, '申请稿工作目录不存在', '申请稿工作目录无法解析')
  }
  let cursor = canonicalRoot
  for (const [index, segment] of segments.entries()) {
    cursor = join(cursor, segment)
    let stats: DraftFileStats
    try {
      stats = await fileOperations.lstat(cursor)
    } catch (error: unknown) {
      throwDraftPathError(
        error,
        `申请稿 ${relativePath} 不存在`,
        `申请稿路径 ${relativePath} 在解析时发生变化`,
      )
    }
    if (stats.isSymbolicLink()) throw new PatentCaseProtocolError('POLICY_DENIED', `申请稿路径 ${relativePath} 不得包含符号链接`)
    if (index < segments.length - 1 && !stats.isDirectory()) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `申请稿路径 ${relativePath} 的父级必须是目录`)
    }
    if (index === segments.length - 1 && !stats.isFile()) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `申请稿路径 ${relativePath} 必须是普通文件`)
    }
  }
  const canonicalPath = join(canonicalRoot, ...segments)
  let observed: string
  try {
    observed = await fileOperations.realpath(cursor)
  } catch (error: unknown) {
    throwDraftPathError(
      error,
      `申请稿 ${relativePath} 不存在`,
      `申请稿路径 ${relativePath} 在解析时发生变化`,
    )
  }
  if (observed !== canonicalPath) {
    throw new PatentCaseProtocolError('POLICY_DENIED', `申请稿路径 ${relativePath} 在解析时发生变化`)
  }
  return { path: cursor, canonicalPath }
}

async function resolveImportedFile(path: string, fileOperations: DraftFileOperations): Promise<ResolvedDraftFile> {
  let stats: DraftFileStats
  try {
    stats = await fileOperations.lstat(path)
  } catch (error: unknown) {
    throwDraftPathError(error, '授权导入文件不存在', '授权导入路径在解析时发生变化')
  }
  if (stats.isSymbolicLink()) throw new PatentCaseProtocolError('POLICY_DENIED', '授权导入文件不得是符号链接')
  if (!stats.isFile()) throw new PatentCaseProtocolError('RECORD_INVALID', '授权导入位置必须是普通文件')
  let canonicalPath: string
  try {
    canonicalPath = await fileOperations.realpath(path)
  } catch (error: unknown) {
    throwDraftPathError(error, '授权导入文件不存在', '授权导入路径在解析时发生变化')
  }
  return { path, canonicalPath }
}

async function readVerifiedDraftFile(
  file: ResolvedDraftFile,
  fileOperations: DraftFileOperations,
): Promise<Uint8Array> {
  let handle: DraftFileHandle
  try {
    handle = await fileOperations.open(file.path, DRAFT_OPEN_FLAGS)
  } catch (error: unknown) {
    throwDraftPathError(error, '申请稿在读取前已被移除', '申请稿路径在读取时发生了变化')
  }
  try {
    let stats: DraftFileStats
    let canonicalAfter: string
    let pathStats: DraftFileStats
    try {
      [stats, canonicalAfter, pathStats] = await Promise.all([
        handle.stat(),
        fileOperations.realpath(file.path),
        fileOperations.lstat(file.path),
      ])
    } catch (error: unknown) {
      throw new PatentCaseProtocolError('POLICY_DENIED', '申请稿路径在读取前发生变化', { cause: error })
    }
    if (!stats.isFile()) throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿必须是普通文件')
    if (canonicalAfter !== file.canonicalPath
      || pathStats.isSymbolicLink()
      || pathStats.dev !== stats.dev
      || pathStats.ino !== stats.ino) {
      throw new PatentCaseProtocolError('POLICY_DENIED', '申请稿路径在读取前发生变化')
    }
    if (stats.size !== undefined && Number(stats.size) > MAX_DRAFT_FILE_BYTES) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿文件超过大小上限')
    }
    const bytes = await handle.readFile()
    if (bytes.byteLength > MAX_DRAFT_FILE_BYTES) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿文件超过大小上限')
    }
    return bytes
  } finally {
    await handle.close()
  }
}

function normalizeDraftInputs(inputs: readonly DraftInput[]): readonly DraftInput[] {
  if (inputs.length === 0) throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿快照至少需要一个文稿角色')
  const roles = new Set<ApplicationDraftRole>()
  for (const input of inputs) {
    if (roles.has(input.role)) throw new PatentCaseProtocolError('RECORD_INVALID', `申请稿角色 ${input.role} 不得重复`)
    roles.add(input.role)
  }
  return [...inputs].sort((left, right) => ROLE_ORDER[left.role] - ROLE_ORDER[right.role])
}

function findDraftResource(
  projection: PatentCaseProjection,
  projectId: ProjectId,
  domainType: string,
): PatentCaseProjection['resources'][number] | undefined {
  const matches = projection.resources.filter(resource => resource.scope === 'project'
    && resource.projectId === projectId
    && resource.domainType === domainType)
  if (matches.length > 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `项目 ${String(projectId)} 存在多个 ${domainType} 当前资源`)
  }
  return matches[0]
}

interface FoundRevision {
  readonly id: Digest
  readonly resourceId: ResourceId
  readonly snapshotDigest: Digest
  readonly mediaType: string
  readonly byteLength: number
}

function findResourceRecord(projection: PatentCaseProjection, resourceId: ResourceId): Digest | undefined {
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.resource') continue
    if (state.record.body.resourceId === resourceId) return state.id as Digest
  }
  /* v8 ignore next -- projection resources are derived from their valid resource records. */
  return undefined
}

function findRevisionRecord(projection: PatentCaseProjection, revisionId: RevisionId): FoundRevision | undefined {
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.revision') continue
    if (state.record.body.revisionId === revisionId) {
      return {
        id: state.id as Digest,
        resourceId: state.record.body.resourceId,
        snapshotDigest: state.record.body.snapshotDigest,
        mediaType: state.record.body.mediaType,
        byteLength: state.record.body.byteLength,
      }
    }
  }
  return undefined
}

function plannedRevisions(
  projection: PatentCaseProjection,
  request: { readonly projectId: ProjectId; readonly operationId: OperationId },
  inputs: readonly DraftInput[],
): readonly PlannedRevision[] {
  return inputs.map((input) => {
    const domainType = APPLICATION_DRAFT_DOMAIN_TYPES[input.role]
    const existingResource = findDraftResource(projection, request.projectId, domainType)
    const resourceId = existingResource?.resourceId
      ?? (derivedId('resource', `patent.application.draft.resource\0${String(request.projectId)}\0${input.role}`) as ResourceId)
    const revisionId = derivedId('revision', `patent.application.draft.revision\0${String(request.operationId)}\0${input.role}`) as RevisionId
    const existingRevision = findRevisionRecord(projection, revisionId)
    return {
      input,
      domainType,
      resourceId,
      revisionId,
      snapshotDigest: contentDigest(input.bytes),
      existingResource,
      existingRevisionRecordId: existingRevision?.id,
      existingResourceRecordId: existingResource === undefined
        ? undefined
        : findResourceRecord(projection, existingResource.resourceId),
    }
  })
}

function validateReplayedRevision(projection: PatentCaseProjection, plan: PlannedRevision): void {
  const existing = findRevisionRecord(projection, plan.revisionId)
  if (existing === undefined || existing.resourceId !== plan.resourceId
    || existing.snapshotDigest !== plan.snapshotDigest
    || existing.mediaType !== plan.input.mediaType
    || existing.byteLength !== plan.input.bytes.byteLength) {
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(plan.revisionId)} 已绑定另一份申请稿内容`)
  }
}

function draftBeginState(
  projection: PatentCaseProjection,
  plans: readonly PlannedRevision[],
  operationId: OperationId,
): {
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly restrictionGeneration: number
} {
  const existingCommit = findOperationCommit(projection, operationId)
  if (existingCommit === undefined) {
    return {
      baseRevisions: plans.map(plan => ({
        resourceId: plan.resourceId,
        revisionId: plan.existingResource?.heads[0]?.revisionId ?? null,
      })),
      restrictionGeneration: projection.restrictionGeneration,
    }
  }
  let commitGeneration = projection.restrictionGeneration
  for (const state of projection.records) {
    if (state.status === 'valid' && state.record.kind === 'case.commit'
      && state.record.body.operationId === operationId) {
      commitGeneration = state.record.body.restrictionGeneration
      break
    }
  }
  const baseRevisions = plans.map((plan) => {
    const revision = projection.records.find(state => state.status === 'valid'
      && state.record.kind === 'case.revision'
      && state.record.body.revisionId === plan.revisionId)
    const parents = revision?.status === 'valid' && revision.record.kind === 'case.revision'
      ? revision.record.body.parentRevisionIds
      : []
    return { resourceId: plan.resourceId, revisionId: parents[0] ?? null }
  })
  return { baseRevisions, restrictionGeneration: commitGeneration }
}

function draftRequestDigest(
  matterId: MatterId,
  projectId: ProjectId,
  plans: readonly PlannedRevision[],
): Digest {
  return canonicalDigest({
    schemaVersion: 1,
    kind: 'patent.application.draft.snapshot',
    matterId,
    projectId,
    files: plans.map(plan => ({
      role: plan.input.role,
      snapshotDigest: plan.snapshotDigest,
      mediaType: plan.input.mediaType,
      bytes: plan.input.bytes.byteLength,
    })),
  })
}

function validateDraftWritablePlans(projection: PatentCaseProjection, plans: readonly PlannedRevision[]): void {
  for (const plan of plans) {
    if (plan.existingRevisionRecordId !== undefined) validateReplayedRevision(projection, plan)
    if (plan.existingResource !== undefined && plan.existingResource.heads.length > 1) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `资源 ${String(plan.resourceId)} 存在多个当前版本`)
    }
  }
}

function assertDraftReplay(
  projection: PatentCaseProjection,
  operationId: OperationId,
  plans: readonly PlannedRevision[],
  existingCommit: NonNullable<ReturnType<typeof findOperationCommit>>,
): void {
  const committedRevisions = new Set(existingCommit.revisions.map(pair => `${String(pair.resourceId)}\0${String(pair.revisionId)}`))
  if (plans.length !== committedRevisions.size
    || plans.some(plan => !committedRevisions.has(`${String(plan.resourceId)}\0${String(plan.revisionId)}`))) {
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(operationId)} 已提交另一组申请稿角色`)
  }
  assertCommitReady(existingCommit, operationId)
  for (const plan of plans) validateReplayedRevision(projection, plan)
  const expectedRefs = [...new Set(plans.flatMap(plan => [
    String(plan.existingResourceRecordId),
    String(plan.existingRevisionRecordId),
  ]))].sort()
  const actualRefs = existingCommit.recordRefs.map(String).sort()
  if (expectedRefs.length !== actualRefs.length || expectedRefs.some((ref, index) => ref !== actualRefs[index])) {
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(operationId)} 的提交引用了另一组申请稿记录`)
  }
}

async function writeDraftRevisions(input: {
  readonly writer: CaseHostWriter
  readonly context: OperationContext
  readonly workspaceRoot: string
  readonly projectId: ProjectId
  readonly operationId: OperationId
  readonly producer: RecordProducer
  readonly now: string
  readonly plans: readonly PlannedRevision[]
}): Promise<{
  readonly revisions: readonly { resourceId: ResourceId; revisionId: RevisionId }[]
  readonly recordRefs: readonly Digest[]
}> {
  const revisions: { resourceId: ResourceId; revisionId: RevisionId }[] = []
  const recordRefs: Digest[] = []
  for (const plan of input.plans) {
    let resourceRecordId = plan.existingResourceRecordId
    if (resourceRecordId === undefined) {
      const writtenResource = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt: input.now,
        producer: input.producer,
        body: {
          resourceId: plan.resourceId,
          scope: 'project',
          projectId: input.projectId,
          domainType: plan.domainType,
          operationId: input.operationId,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      resourceRecordId = writtenResource.digest
    }
    await input.writer.putCaseObject(input.context, input.workspaceRoot, plan.input.bytes)
    let revisionRecordId = plan.existingRevisionRecordId
    if (revisionRecordId === undefined) {
      const writtenRevision = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.revision',
        createdAt: input.now,
        producer: input.producer,
        body: {
          revisionId: plan.revisionId,
          resourceId: plan.resourceId,
          parentRevisionIds: plan.existingResource?.heads[0]?.revisionId === undefined
            ? []
            : [plan.existingResource.heads[0].revisionId],
          snapshotDigest: plan.snapshotDigest,
          mediaType: plan.input.mediaType,
          byteLength: plan.input.bytes.byteLength,
          domainRecordIds: [],
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      revisionRecordId = writtenRevision.digest
    }
    revisions.push({ resourceId: plan.resourceId, revisionId: plan.revisionId })
    recordRefs.push(resourceRecordId, revisionRecordId)
  }
  return { revisions, recordRefs }
}

/**
 * Per-call managed snapshot service for controlled application drafts.
 */
export class ApplicationDraftSnapshotService {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly producer: CaseToolProducer
  private readonly fileOperations: DraftFileOperations

  /**
   * Create a snapshot service bound to one authorized workspace and producer.
   * @param options - Case service, authorized workspace, and host producer.
   * @param fileOperations - File operations used to resolve and read draft sources.
   */
  constructor(
    options: ApplicationDraftSnapshotServiceOptions,
    fileOperations: DraftFileOperations = NODE_DRAFT_FILE_OPERATIONS,
  ) {
    if (!isAbsolute(options.workspaceRoot)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿快照需要绝对授权工作目录')
    }
    assertCaseToolProducer(options.producer, '文稿快照')
    this.patentCase = options.patentCase
    this.workspaceRoot = options.workspaceRoot
    this.producer = options.producer
    this.fileOperations = fileOperations
  }

  /**
   * Snapshot controlled draft files from workspace-relative paths.
   * @param request - Operation, project, roles, and workspace-relative source paths.
   * @returns Recorded or replayed draft revisions and the publish commit.
   */
  async snapshotFromWorkspace(request: SnapshotWorkspaceDraftRequest): Promise<SnapshotApplicationDraftResult> {
    if (request.files.length > Object.keys(ROLE_ORDER).length) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿快照包含过多文稿角色')
    }
    const inputs: DraftInput[] = []
    for (const file of request.files) {
      if (!isDraftRole(file.role)) throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿角色不受支持')
      const mediaType = mediaTypeForPath(file.relativePath)
      const resolved = await resolveWorkspaceDraftPath(this.workspaceRoot, file.relativePath, this.fileOperations)
      const bytes = await readVerifiedDraftFile(resolved, this.fileOperations)
      assertUsableDraftBytes(bytes, `申请稿 ${file.role}`)
      inputs.push({ role: file.role, bytes, mediaType })
    }
    return this.recordDrafts(request.matterId, request.projectId, request.operationId, normalizeDraftInputs(inputs))
  }

  /**
   * Snapshot host-selected external files after verifying their exact digests.
   * @param request - Operation, project, roles, and transient authorized import references.
   * @returns Recorded or replayed draft revisions and the publish commit.
   */
  async snapshotFromImportRefs(request: SnapshotImportedDraftRequest): Promise<SnapshotApplicationDraftResult> {
    if (request.imports.length > Object.keys(ROLE_ORDER).length) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿快照包含过多文稿角色')
    }
    const inputs: DraftInput[] = []
    for (const ref of request.imports) {
      if (!isDraftRole(ref.role)) throw new PatentCaseProtocolError('RECORD_INVALID', '申请稿角色不受支持')
      assertAbsoluteImportPath(ref.path)
      if (!isDraftMediaType(ref.mediaType)) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '授权导入文件的媒体类型不受支持')
      }
      if (typeof ref.expectedDigest !== 'string' || !DIGEST_PATTERN.test(ref.expectedDigest)) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '授权导入文件摘要格式不合法')
      }
      const resolved = await resolveImportedFile(ref.path, this.fileOperations)
      const bytes = await readVerifiedDraftFile(resolved, this.fileOperations)
      if (contentDigest(bytes) !== ref.expectedDigest) {
        throw new PatentCaseProtocolError('DIGEST_MISMATCH', '授权导入文件内容与预期摘要不符')
      }
      assertUsableDraftBytes(bytes, `申请稿 ${ref.role}`)
      inputs.push({ role: ref.role, bytes, mediaType: ref.mediaType })
    }
    return this.recordDrafts(request.matterId, request.projectId, request.operationId, normalizeDraftInputs(inputs))
  }

  private async recordDrafts(
    matterId: MatterId,
    projectId: ProjectId,
    operationId: OperationId,
    inputs: readonly DraftInput[],
  ): Promise<SnapshotApplicationDraftResult> {
    const projects = new ApplicationProjectService({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      producer: this.producer,
    })
    const project = await projects.readProject(matterId, projectId)
    if (project === undefined) {
      throw new PatentCaseProtocolError('REFERENCE_MISSING', `项目 ${String(projectId)} 尚未登记`)
    }
    const projection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const initialPlans = plannedRevisions(projection, { projectId, operationId }, inputs)
    const requestDigest = draftRequestDigest(matterId, projectId, initialPlans)
    const beginState = draftBeginState(projection, initialPlans, operationId)
    const started = await this.patentCase.beginOperation({
      operationId,
      requestDigest,
      matterId,
      projectId,
      baseRevisions: beginState.baseRevisions,
      restrictionGeneration: beginState.restrictionGeneration,
      action: 'application.draft.snapshot',
    })
    const producer = serviceProducer(started.context, this.producer)
    const writer = createCaseHostWriter(this.patentCase)
    return writer.withCaseWriteTransaction(started.context, this.workspaceRoot, async () => {
      const current = await this.patentCase.readCaseProjection(
        this.workspaceRoot,
        matterId,
        APPLICATION_CASE_READ_OPTIONS,
      )
      const plans = plannedRevisions(current, { projectId, operationId }, inputs)
      const existingCommit = findOperationCommit(current, operationId)
      if (existingCommit !== undefined) {
        assertDraftReplay(current, operationId, plans, existingCommit)
        return {
          status: 'replayed',
          matterId,
          projectId,
          drafts: snapshotRevisions(plans),
          commitId: existingCommit.id,
        }
      }
      if (current.restrictionGeneration !== started.context.restrictionGeneration) {
        throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续记录旧代次的申请稿')
      }
      validateDraftWritablePlans(current, plans)
      const heads = linearCaseCommitHeads(current)
      const now = new Date().toISOString()
      const { revisions, recordRefs } = await writeDraftRevisions({
        writer,
        context: started.context,
        workspaceRoot: this.workspaceRoot,
        projectId,
        operationId,
        producer,
        now,
        plans,
      })
      const commit = await writer.publishCaseCommit(started.context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.commit',
        createdAt: now,
        producer,
        body: {
          operationId,
          parentCommitIds: [...heads],
          revisions,
          recordRefs: [...new Set(recordRefs)].sort(),
          restrictionGeneration: current.restrictionGeneration,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      return {
        status: 'recorded',
        matterId,
        projectId,
        drafts: snapshotRevisions(plans),
        commitId: commit.digest,
      }
    })
  }
}
