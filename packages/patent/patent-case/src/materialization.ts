import { lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { isENOENT } from '@deepseek-ai/dsh-value'
import { canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import type { CaseRevisionContent } from './case-query.ts'
import { PatentCaseProtocolError } from './error.ts'
import { publishImmutableFile } from './immutable-file.ts'
import { brandedId, digestSchema } from './schema-helpers.ts'
import type { CasePackageSnapshot } from './local-case-store.ts'
import {
  materializationBindingKey as bindingKey,
  observeFileIdentity,
  reconcileMaterializationBindings,
} from './materialization-coordination.ts'
import { resolveWorkspaceRoot, workspaceIdentityKey } from './workspace-identity.ts'
import type {
  CandidateId,
  CaseRecord,
  Digest,
  MatterId,
  OperationId,
  PatentCaseProjection,
  ProjectId,
  ResourceId,
  RevisionId,
} from './types.ts'

/** Request to materialize one committed revision as a new readable file. */
export interface MaterializeCaseRevisionRequest {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly relativePath: string
}

/** OS-local file identity used only to correlate a local rename or move. */
export interface MaterializationFileIdentity {
  readonly device: string
  readonly inode: string
  readonly birthtimeNs: string
}

/** Previous local binding from which a unique rename or move was continued. */
export interface MaterializationContinuationSource {
  readonly bindingKey: string
  readonly relativePath: string
}

/** Device-local link between exact committed bytes and one readable file. */
export interface MaterializationBinding {
  readonly schemaVersion: 1
  readonly matterId: MatterId
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
  readonly mediaType: string
  readonly byteLength: number
  readonly workspaceRoot: string
  readonly relativePath: string
  readonly operationId: OperationId
  readonly materializedAt: string
  readonly fileIdentity?: MaterializationFileIdentity | undefined
  readonly continuedFrom?: MaterializationContinuationSource | undefined
}

/** Result of creating or reusing one readable-file binding. */
export interface MaterializeCaseRevisionResult {
  readonly status: 'written' | 'existing'
  readonly binding: MaterializationBinding
}

/** Request to capture a modified readable file as a candidate based on its bound revision. */
export interface CaptureCaseExternalChangeRequest {
  readonly candidateId: CandidateId
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly relativePath: string
  /** Provider-confirmed conflict copy or version path; omitted means the bound file itself. */
  readonly observedRelativePath?: string | undefined
}

/** Outcome of recording or replaying an external-change candidate. */
export interface CaptureCaseExternalChangeResult {
  readonly status: 'recorded' | 'replayed' | 'unchanged'
  readonly candidateId: CandidateId
  readonly recordId?: Digest
  readonly observedDigest?: Digest
}

/** Bytes observed outside the case package that differ from the bound snapshot. */
export interface MaterializationExternalChange {
  readonly digest: Digest
  readonly byteLength: number
}

/** Current on-disk state of one materialization binding. */
export type MaterializationBindingState = 'materialized' | 'modified' | 'missing' | 'unreadable'

const MATERIALIZATION_STATE_PRIORITY: Readonly<Record<MaterializationBindingState, number>> = {
  materialized: 4,
  modified: 3,
  unreadable: 2,
  missing: 1,
}

/** One persisted binding and its currently observed local file state. */
export interface MaterializationBindingView {
  readonly binding: MaterializationBinding
  readonly state: MaterializationBindingState
  readonly externalChange?: MaterializationExternalChange
}

/** One committed resource head paired with its readable-file materialization state. */
export interface MaterializationHeadView {
  readonly resourceId: ResourceId
  readonly domainType: string
  readonly scope: 'shared' | 'project'
  readonly projectId?: ProjectId
  readonly requiresResolution: boolean
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
  readonly contentStatus: PatentCaseProjection['contents'][number]['status']
  readonly state: 'pending' | MaterializationBindingState
  readonly relativePath?: string
  readonly externalChange?: MaterializationExternalChange
}

/** Readable-file and pending-materialization state derived from one package projection. */
export interface CaseMaterializationView {
  readonly matterId: MatterId
  readonly heads: readonly MaterializationHeadView[]
  readonly bindings: readonly MaterializationBindingView[]
}

/** Why an observed external change still needs an explicit user decision. */
export type MaterializationPendingReason =
  | 'identity-unavailable'
  | 'ambiguous-identity'
  | 'content-mismatch'
  | 'possible-copy'
  | 'path-conflict'

/** One observed external change that has not changed any binding. */
export interface MaterializationPendingConfirmation {
  readonly binding: MaterializationBinding
  readonly reason: MaterializationPendingReason
  readonly candidateRelativePaths: readonly string[]
}

/** One binding continuation established from a unique renamed or moved file. */
export interface MaterializationContinuation {
  readonly from: MaterializationBinding
  readonly to: MaterializationBinding
}

/** Result of coordinating local readable-file bindings with the current workspace. */
export interface CaseMaterializationReconciliation {
  readonly matterId: MatterId
  readonly workspaceRoot: string
  readonly continued: readonly MaterializationContinuation[]
  readonly deleted: readonly MaterializationBinding[]
  readonly pending: readonly MaterializationPendingConfirmation[]
  readonly view: CaseMaterializationView
}

/** State of one bound file when bytes are needed for external candidate capture. */
export type MaterializationChangeObservation =
  | { readonly state: 'unchanged' }
  | { readonly state: 'modified'; readonly bytes: Uint8Array; readonly digest: Digest }
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable' }

type MaterializationExternalSourceObservation =
  | { readonly state: 'present'; readonly bytes: Uint8Array; readonly digest: Digest }
  | { readonly state: 'missing' }
  | { readonly state: 'unreadable' }

const requestSchema: z.ZodType<MaterializeCaseRevisionRequest> = z.object({
  resourceId: brandedId<ResourceId>('resource'),
  revisionId: brandedId<RevisionId>('revision'),
  relativePath: z.string().min(1),
}).strict()

const captureRequestSchema: z.ZodType<CaptureCaseExternalChangeRequest> = z.object({
  candidateId: brandedId<CandidateId>('candidate'),
  resourceId: brandedId<ResourceId>('resource'),
  revisionId: brandedId<RevisionId>('revision'),
  relativePath: z.string().min(1),
  observedRelativePath: z.string().min(1).optional(),
}).strict()

const bindingSchema: z.ZodType<MaterializationBinding> = z.object({
  schemaVersion: z.literal(1),
  matterId: brandedId<MatterId>('matter'),
  resourceId: brandedId<ResourceId>('resource'),
  revisionId: brandedId<RevisionId>('revision'),
  snapshotDigest: digestSchema,
  mediaType: z.string().min(1),
  byteLength: z.number().int().min(0),
  workspaceRoot: z.string().refine(isAbsolute, 'workspaceRoot 必须为绝对路径'),
  relativePath: z.string().min(1),
  operationId: brandedId<OperationId>('operation'),
  materializedAt: z.iso.datetime({ precision: 3 }),
  fileIdentity: z.object({
    device: z.string().regex(/^\d+$/),
    inode: z.string().regex(/^\d+$/),
    birthtimeNs: z.string().regex(/^\d+$/),
  }).strict().optional(),
  continuedFrom: z.object({
    bindingKey: z.string().regex(/^[0-9a-f]{64}$/),
    relativePath: z.string().min(1),
  }).strict().optional(),
}).strict()

/**
 * Validate a materialization request before any package or workspace write occurs.
 * @param input - Untrusted request value.
 * @returns Branded revision identity and a canonical workspace-relative path.
 */
export function validateMaterializeCaseRevisionRequest(input: unknown): MaterializeCaseRevisionRequest {
  const parsed = requestSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '物化请求必须包含有效的资源、版本和工作目录相对路径', {
      cause: parsed.error,
    })
  }
  return { ...parsed.data, relativePath: normalizeRelativePath(parsed.data.relativePath).relativePath }
}

/**
 * Validate an external-change capture request before reading the bound file.
 * @param input - Untrusted request value.
 * @returns Candidate identity, bound revision, and canonical relative path.
 */
export function validateCaptureCaseExternalChangeRequest(input: unknown): CaptureCaseExternalChangeRequest {
  const parsed = captureRequestSchema.safeParse(input)
  if (!parsed.success) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '外部修改候选请求必须包含有效的候选、资源、版本和相对路径', {
      cause: parsed.error,
    })
  }
  const { observedRelativePath: parsedObservedPath, ...fields } = parsed.data
  const relativePath = normalizeRelativePath(parsed.data.relativePath).relativePath
  const observedRelativePath = parsedObservedPath === undefined
    ? undefined
    : normalizeRelativePath(parsedObservedPath).relativePath
  return {
    ...fields,
    relativePath,
    ...(observedRelativePath === undefined || observedRelativePath === relativePath
      ? {}
      : { observedRelativePath }),
  }
}

interface NormalizedMaterializationPath {
  readonly relativePath: string
  readonly segments: readonly string[]
}

function invalidPath(message: string): PatentCaseProtocolError {
  return new PatentCaseProtocolError('RECORD_INVALID', message)
}

function unavailable(message: string, cause: unknown): PatentCaseProtocolError {
  return new PatentCaseProtocolError('SERVICE_UNAVAILABLE', message, { cause })
}

function unknownBinding(message: string, options?: ErrorOptions): PatentCaseProtocolError {
  return new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', message, options)
}

function normalizeRelativePath(value: string): NormalizedMaterializationPath {
  if (value.length === 0 || value.includes('\0') || value.startsWith('/') || value.startsWith('\\')
    || /^[A-Za-z]:/u.test(value)) {
    throw invalidPath('物化路径必须是工作目录内的相对路径')
  }
  const segments = value.split(/[\\/]/u)
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..'
    || segment.toLowerCase() === '_patent-case' || segment.includes(':'))) {
    throw invalidPath('物化路径不能越界、指向案件包或包含空路径段')
  }
  return { relativePath: segments.join('/'), segments }
}

function isWithin(root: string, candidate: string): boolean {
  const value = relative(root, candidate)
  return value === '' || (value !== '..' && !value.startsWith(`..${sep}`) && !isAbsolute(value))
}

function targetPath(workspaceRoot: string, normalized: NormalizedMaterializationPath): string {
  const root = resolveWorkspaceRoot(workspaceRoot)
  return resolve(root, ...normalized.segments)
}

async function assertRealTargetWithinWorkspace(workspaceRoot: string, target: string): Promise<void> {
  const root = resolveWorkspaceRoot(workspaceRoot)
  const realRoot = await realpath(root)
  let probe = target
  while (true) {
    try {
      const existing = await realpath(probe)
      if (isWithin(realRoot, existing)) return
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '物化路径经符号链接指向授权工作目录之外')
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      if (!isENOENT(error)) throw unavailable('无法核对物化路径', error)
      probe = dirname(probe)
    }
  }
}

function bindingSortKey(binding: MaterializationBinding): string {
  return `${binding.resourceId}\u0000${binding.revisionId}\u0000${binding.relativePath}`
}

function parseBinding(text: string): MaterializationBinding {
  let value: unknown
  try {
    value = parseCaseJson(text)
  } catch (error) {
    throw unknownBinding('物化绑定文件不是有效 JSON', { cause: error })
  }
  const parsed = bindingSchema.safeParse(value)
  if (!parsed.success) {
    throw unknownBinding('物化绑定文件格式无效', { cause: parsed.error })
  }
  const normalized = normalizeRelativePath(parsed.data.relativePath)
  if (normalized.relativePath !== parsed.data.relativePath) {
    throw unknownBinding('物化绑定文件包含非规范路径')
  }
  if (parsed.data.continuedFrom !== undefined
    && normalizeRelativePath(parsed.data.continuedFrom.relativePath).relativePath
      !== parsed.data.continuedFrom.relativePath) {
    throw unknownBinding('物化绑定文件的延续来源包含非规范路径')
  }
  if (parsed.data.continuedFrom !== undefined
    && bindingKey({
      workspaceRoot: parsed.data.workspaceRoot,
      resourceId: parsed.data.resourceId,
      revisionId: parsed.data.revisionId,
      relativePath: parsed.data.continuedFrom.relativePath,
    }) !== parsed.data.continuedFrom.bindingKey) {
    throw unknownBinding('物化绑定文件的延续来源编号与路径不一致')
  }
  return parsed.data
}

/**
 * Find the exact committed revision content a materialization request may use.
 * @param snapshot - Immutable package files observed in one scan.
 * @param projection - Projection derived from the same snapshot.
 * @param resourceId - Resource expected to own the revision.
 * @param revisionId - Revision to materialize.
 * @returns Verified exact bytes and revision metadata.
 */
export function resolveMaterializableRevision(
  snapshot: CasePackageSnapshot,
  projection: PatentCaseProjection,
  resourceId: ResourceId,
  revisionId: RevisionId,
): CaseRevisionContent {
  const revisionStates: Array<{
    readonly id: string
    readonly status: 'valid' | 'unsupported'
    readonly record: Extract<CaseRecord, { kind: 'case.revision' }>
  }> = []
  for (const item of projection.records) {
    if (item.status === 'invalid') continue
    if (item.record.kind === 'case.revision' && item.record.body.revisionId === revisionId) {
      revisionStates.push({ id: item.id, status: item.status, record: item.record })
    }
  }
  if (revisionStates.length === 0) {
    throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包中不存在资源版本 ${revisionId}`)
  }
  if (revisionStates.length > 1) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `资源版本编号 ${revisionId} 不唯一`)
  }
  const revisionState = revisionStates[0] as (typeof revisionStates)[number]
  if (revisionState.status === 'unsupported') {
    throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `资源版本 ${revisionId} 需要宿主不支持的能力`)
  }
  const body = revisionState.record.body
  if (body.resourceId !== resourceId) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `资源版本 ${revisionId} 不属于资源 ${resourceId}`)
  }
  const content = projection.contents.find(item => item.digest === body.snapshotDigest)
  if (content?.status === 'cleared') {
    throw new PatentCaseProtocolError('CONTENT_CLEARED', `资源版本 ${revisionId} 的内容已被清除`)
  }
  if (content?.status === 'corrupt') {
    throw new PatentCaseProtocolError('CONTENT_CORRUPT', `资源版本 ${revisionId} 的内容已损坏`)
  }
  const bytes = snapshot.contents.find(item => item.digest === body.snapshotDigest)?.bytes
  if (bytes === undefined) {
    throw new PatentCaseProtocolError('CONTENT_WAITING', `资源版本 ${revisionId} 的内容尚未到齐`)
  }
  const readyCommits = new Set<string>(projection.commits
    .filter(commit => commit.status === 'ready')
    .map(commit => commit.recordId))
  const committed = projection.records.some(item => item.status === 'valid'
    && item.record.kind === 'case.commit'
    && readyCommits.has(item.id)
    && item.record.body.revisions.some(ref => ref.resourceId === resourceId && ref.revisionId === revisionId))
  if (!committed) {
    throw new PatentCaseProtocolError('DEPENDENCY_STALE', `资源版本 ${revisionId} 尚未被任何就绪提交包含`)
  }
  if (bytes.byteLength !== body.byteLength) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `资源版本 ${revisionId} 的字节长度与实际内容不一致`)
  }
  return {
    matterId: snapshot.matterId,
    recordId: revisionState.id as Digest,
    resourceId,
    revisionId,
    parentRevisionIds: body.parentRevisionIds,
    domainRecordIds: body.domainRecordIds,
    snapshotDigest: body.snapshotDigest,
    mediaType: body.mediaType,
    byteLength: body.byteLength,
    bytes,
  }
}

/**
 * Device-local immutable binding store and readable-file writer for case revisions.
 */
export class LocalMaterializationStore {
  private readonly bindingsRoot: string
  private readonly stagingDir: string

  /**
   * @param deviceRoot - Application-private device root shared by official hosts.
   */
  constructor(deviceRoot: string) {
    this.bindingsRoot = join(resolve(deviceRoot), 'bindings', 'materials')
    this.stagingDir = join(resolve(deviceRoot), 'staging', 'patent-case')
  }

  /**
   * Materialize verified revision bytes into a new readable file and bind their exact digest.
   * @param workspaceRoot - Authorized workspace root containing the readable file.
   * @param source - Verified committed revision bytes.
   * @param request - Untrusted materialization request.
   * @param operationId - Operation that requested this local binding.
   * @returns Binding and whether this call created the readable file.
   */
  async materialize(
    workspaceRoot: string,
    source: CaseRevisionContent,
    request: MaterializeCaseRevisionRequest,
    operationId: OperationId,
  ): Promise<MaterializeCaseRevisionResult> {
    const normalized = normalizeRelativePath(request.relativePath)
    const root = resolveWorkspaceRoot(workspaceRoot)
    const target = targetPath(root, normalized)
    const existing = await this.readBindingFor(root, source.matterId, source.resourceId, source.revisionId, normalized.relativePath)
    if (existing !== undefined) {
      const observed = await this.inspectBinding(existing)
      if (observed.state === 'materialized') return { status: 'existing', binding: existing }
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `已绑定文件当前为 ${observed.state}，拒绝覆盖`)
    }
    const identity = workspaceIdentityKey(root)
    for (const binding of await this.listBindings(source.matterId)) {
      if (workspaceIdentityKey(binding.workspaceRoot) === identity && binding.relativePath === normalized.relativePath) {
        throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `路径 ${normalized.relativePath} 已绑定到另一资源版本`)
      }
    }
    await assertRealTargetWithinWorkspace(root, target)
    let written: boolean
    try {
      written = await publishImmutableFile(target, source.bytes, dirname(target))
      if (!written) {
        const stat = await lstat(target)
        if (!stat.isFile()) {
          throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `目标路径 ${normalized.relativePath} 不是普通文件`)
        }
        const existingBytes = await readFile(target)
        if (contentDigest(existingBytes) !== source.snapshotDigest) {
          throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `目标路径 ${normalized.relativePath} 已被其他内容占用`)
        }
      }
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      throw unavailable('无法发布物化文件', error)
    }
    const fileIdentity = await observeFileIdentity(target)
    const binding: MaterializationBinding = {
      schemaVersion: 1,
      matterId: source.matterId,
      resourceId: source.resourceId,
      revisionId: source.revisionId,
      snapshotDigest: source.snapshotDigest,
      mediaType: source.mediaType,
      byteLength: source.byteLength,
      workspaceRoot: root,
      relativePath: normalized.relativePath,
      operationId,
      materializedAt: new Date().toISOString(),
      fileIdentity,
    }
    const path = this.bindingPath(binding)
    const published = await publishImmutableFile(path, canonicalizeJson(binding), this.stagingDir)
    if (published) return { status: written ? 'written' : 'existing', binding }
    const stored = await this.readRequiredBindingFile(path)
    return { status: 'existing', binding: stored }
  }

  /**
   * Inspect committed resource heads and all bindings for one workspace and matter.
   * @param workspaceRoot - Authorized workspace root.
   * @param matterId - Matter whose readable files are queried.
   * @param projection - Authoritative projection derived from the package.
   * @returns Head states, including pending versions, and every binding state.
   */
  async view(
    workspaceRoot: string,
    matterId: MatterId,
    projection: PatentCaseProjection,
  ): Promise<CaseMaterializationView> {
    return this.buildView(workspaceRoot, matterId, projection)
  }

  private async buildView(
    workspaceRoot: string,
    matterId: MatterId,
    projection: PatentCaseProjection,
  ): Promise<CaseMaterializationView> {
    const { states } = await this.loadCurrentBindings(workspaceRoot, matterId)
    const bestByRevision = new Map<string, MaterializationBindingView>()
    for (const state of states) {
      const key = `${state.binding.resourceId}\u0000${state.binding.revisionId}`
      const current = bestByRevision.get(key)
      if (current === undefined
        || MATERIALIZATION_STATE_PRIORITY[state.state] > MATERIALIZATION_STATE_PRIORITY[current.state]) {
        bestByRevision.set(key, state)
      }
    }
    const heads: MaterializationHeadView[] = projection.resources.flatMap(resource =>
      resource.heads.map((head) => {
        const chosen = bestByRevision.get(`${resource.resourceId}\u0000${head.revisionId}`)
        const common = {
          resourceId: resource.resourceId,
          domainType: resource.domainType,
          scope: resource.scope,
          ...(resource.projectId === undefined ? {} : { projectId: resource.projectId }),
          requiresResolution: resource.requiresResolution,
          revisionId: head.revisionId,
          snapshotDigest: head.snapshotDigest,
          contentStatus: head.status,
        }
        if (chosen === undefined) {
          return {
            ...common,
            state: 'pending' as const,
          }
        }
        return {
          ...common,
          state: chosen.state,
          relativePath: chosen.binding.relativePath,
          ...(chosen.externalChange === undefined ? {} : { externalChange: chosen.externalChange }),
        }
      }))
    return { matterId, heads, bindings: states }
  }

  /**
   * Coordinate missing readable-file bindings with the current workspace using exact local evidence.
   * @param workspaceRoot - Authorized workspace root containing the readable files.
   * @param matterId - Matter whose local bindings are coordinated.
   * @param projection - Authoritative projection used to build the returned view.
   * @returns Established continuations, observed deletions, pending decisions, and the current view.
   */
  async reconcile(
    workspaceRoot: string,
    matterId: MatterId,
    projection: PatentCaseProjection,
  ): Promise<CaseMaterializationReconciliation> {
    const { root, bindings, states } = await this.loadCurrentBindings(workspaceRoot, matterId)
    const changes = await reconcileMaterializationBindings({
      workspaceRoot: root,
      bindings,
      states,
      readChange: binding => this.readChange(binding),
      publishBinding: binding => publishImmutableFile(
        this.bindingPath(binding),
        canonicalizeJson(binding),
        this.stagingDir,
      ),
    })
    const view = await this.buildView(root, matterId, projection)
    return { matterId, workspaceRoot: root, ...changes, view }
  }

  private async loadCurrentBindings(
    workspaceRoot: string,
    matterId: MatterId,
  ): Promise<{
    readonly root: string
    readonly bindings: MaterializationBinding[]
    readonly states: MaterializationBindingView[]
  }> {
    const root = resolveWorkspaceRoot(workspaceRoot)
    const identity = workspaceIdentityKey(root)
    const bindings = (await this.listBindings(matterId)).filter(binding => workspaceIdentityKey(binding.workspaceRoot) === identity)
    const states = await Promise.all(bindings.map(binding => this.inspectBinding(binding)))
    states.sort((left, right) => bindingSortKey(left.binding).localeCompare(bindingSortKey(right.binding)))
    return { root, bindings, states }
  }

  /**
   * Locate the exact binding for one revision and readable path.
   * @param workspaceRoot - Authorized workspace root.
   * @param matterId - Matter owning the binding.
   * @param resourceId - Bound resource identity.
   * @param revisionId - Bound revision identity.
   * @param relativePath - Canonical workspace-relative readable path.
   * @returns Existing binding, or `undefined` when this path is not bound for that revision.
   */
  async findBinding(
    workspaceRoot: string,
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId,
    relativePath: string,
  ): Promise<MaterializationBinding | undefined> {
    const normalized = normalizeRelativePath(relativePath)
    return this.readBindingFor(resolveWorkspaceRoot(workspaceRoot), matterId, resourceId, revisionId, normalized.relativePath)
  }

  /**
   * List immutable bindings established for one workspace and matter without reading readable files.
   * @param workspaceRoot - Authorized workspace root owning the bindings.
   * @param matterId - Matter whose bindings are requested.
   * @returns Device-local bindings sorted by stable binding identity.
   */
  async listWorkspaceBindings(
    workspaceRoot: string,
    matterId: MatterId,
  ): Promise<readonly MaterializationBinding[]> {
    const root = resolveWorkspaceRoot(workspaceRoot)
    const identity = workspaceIdentityKey(root)
    return (await this.listBindings(matterId)).filter(binding => workspaceIdentityKey(binding.workspaceRoot) === identity)
  }

  /**
   * Read one bound file and compare its exact bytes with the materialized snapshot.
   * @param binding - Binding previously loaded from the device-local store.
   * @returns Unchanged, modified bytes and digest, or a missing/unreadable state.
   */
  async readChange(binding: MaterializationBinding): Promise<MaterializationChangeObservation> {
    const normalized = normalizeRelativePath(binding.relativePath)
    const target = targetPath(binding.workspaceRoot, normalized)
    try {
      await assertRealTargetWithinWorkspace(binding.workspaceRoot, target)
      const stat = await lstat(target)
      if (!stat.isFile()) return { state: 'unreadable' }
      const bytes = await readFile(target)
      const digest = contentDigest(bytes)
      if (digest === binding.snapshotDigest) return { state: 'unchanged' }
      return { state: 'modified', bytes, digest }
    } catch (error) {
      if (isENOENT(error)) return { state: 'missing' }
      return { state: 'unreadable' }
    }
  }

  /**
   * Read one bound or explicitly reported conflict-copy source and compare it with the bound digest.
   * @param binding - Existing local binding that remains unchanged.
   * @param relativePath - Bound path or provider-confirmed workspace-relative conflict copy.
   * @returns Unchanged, changed exact bytes, missing, or unreadable.
   */
  async readCaptureSource(
    binding: MaterializationBinding,
    relativePath: string,
  ): Promise<MaterializationChangeObservation> {
    const normalized = normalizeRelativePath(relativePath)
    if (normalized.relativePath === binding.relativePath) return this.readChange(binding)
    const observed = await this.readExternalSource(binding.workspaceRoot, normalized.relativePath)
    if (observed.state !== 'present') return observed
    if (observed.digest === binding.snapshotDigest) return { state: 'unchanged' }
    return { state: 'modified', bytes: observed.bytes, digest: observed.digest }
  }

  private async readExternalSource(
    workspaceRoot: string,
    relativePath: string,
  ): Promise<MaterializationExternalSourceObservation> {
    const normalized = normalizeRelativePath(relativePath)
    const root = resolveWorkspaceRoot(workspaceRoot)
    const target = targetPath(root, normalized)
    try {
      await assertRealTargetWithinWorkspace(root, target)
      const stat = await lstat(target)
      if (!stat.isFile()) return { state: 'unreadable' }
      const bytes = await readFile(target)
      return { state: 'present', bytes, digest: contentDigest(bytes) }
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) throw error
      if (isENOENT(error)) return { state: 'missing' }
      return { state: 'unreadable' }
    }
  }

  private async readBindingFor(
    workspaceRoot: string,
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId,
    relativePath: string,
  ): Promise<MaterializationBinding | undefined> {
    const root = resolveWorkspaceRoot(workspaceRoot)
    const key = bindingKey({ workspaceRoot: root, resourceId, revisionId, relativePath })
    const current = await this.readOptionalBindingFile(join(this.bindingsRoot, matterId, `${key}.json`))
    if (current !== undefined) return current
    const identity = workspaceIdentityKey(root)
    return (await this.listBindings(matterId)).find(binding =>
      workspaceIdentityKey(binding.workspaceRoot) === identity
      && binding.resourceId === resourceId
      && binding.revisionId === revisionId
      && binding.relativePath === relativePath)
  }

  private bindingPath(binding: MaterializationBinding): string {
    return join(this.bindingsRoot, binding.matterId, `${bindingKey(binding)}.json`)
  }

  private async listBindings(matterId: MatterId): Promise<MaterializationBinding[]> {
    const directory = join(this.bindingsRoot, matterId)
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isENOENT(error)) return []
      throw unavailable('无法读取物化绑定目录', error)
    }
    const bindings: MaterializationBinding[] = []
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) {
        throw unknownBinding(`物化绑定目录包含异常条目 ${entry.name}`)
      }
      const binding = await this.readRequiredBindingFile(join(directory, entry.name))
      if (binding.matterId !== matterId || `${bindingKey(binding)}.json` !== entry.name) {
        throw unknownBinding(`物化绑定文件名与内容不一致：${entry.name}`)
      }
      bindings.push(binding)
    }
    return bindings
  }

  private async readOptionalBindingFile(path: string): Promise<MaterializationBinding | undefined> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if (isENOENT(error)) return undefined
      throw unknownBinding('无法读取物化绑定文件', { cause: error })
    }
    return parseBinding(text)
  }

  private async readRequiredBindingFile(path: string): Promise<MaterializationBinding> {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      throw unknownBinding('无法读取物化绑定文件', { cause: error })
    }
    return parseBinding(text)
  }

  private async inspectBinding(binding: MaterializationBinding): Promise<MaterializationBindingView> {
    const observed = await this.readChange(binding)
    if (observed.state === 'modified') {
      return {
        binding,
        state: 'modified',
        externalChange: { digest: observed.digest, byteLength: observed.bytes.byteLength },
      }
    }
    const state = observed.state === 'unchanged' ? 'materialized' : observed.state
    return { binding, state }
  }
}
