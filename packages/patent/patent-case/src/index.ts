/**
 * Patent-case protocol, device-local operation journal, and authorized immutable
 * case-package storage for official hosts: canonical records, exact digests,
 * deterministic projection, and unforgeable host operation contexts.
 * @module @deepseek-ai/dsh-patent-case
 */

import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { dshHomePath, expandHomePath } from '@deepseek-ai/dsh-home-paths'
import { deepFreeze } from '@deepseek-ai/dsh-value'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import z from '@deepseek-ai/schemastery'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import { CaseIndexRebuildLock, CasePackageWriteLock } from './case-lock.ts'
import {
  exportCaseBackup,
  restoreCaseBackup,
  verifyCaseBackup as verifyCaseBackupDirectory,
  type CaseBackupExportResult,
  type CaseBackupManifest,
  type CaseBackupRestoreResult,
} from './case-backup.ts'
import { PatentCaseProtocolError } from './error.ts'
import { LocalOperationJournal } from './local-operations.ts'
import {
  LocalCasePackageStore,
  type LocalCasePackage,
  type CasePackageReadOptions,
  type CasePackageWriteResult,
} from './local-case-store.ts'
import {
  LocalCaseCatalog,
  casePackageSourceDigest,
  type CaseIndexSnapshot,
} from './local-case-catalog.ts'
import {
  LocalMaterializationStore,
  resolveMaterializableRevision,
  validateCaptureCaseExternalChangeRequest,
  validateMaterializeCaseRevisionRequest,
  type CaptureCaseExternalChangeRequest,
  type CaptureCaseExternalChangeResult,
  type CaseMaterializationView,
  type MaterializeCaseRevisionRequest,
  type MaterializeCaseRevisionResult,
} from './materialization.ts'
import {
  resolveOperationIntent,
  validateOperationIntent,
  validateOperationResultRef,
} from './operation-intent.ts'
import { projectPatentCase, strongestCommitIssue } from './projection.ts'
import {
  assertCandidateMatchesIntent,
  assertRequiredCapabilities,
  operationIdOfRecord,
} from './record-authorization.ts'
import { evaluateRestrictions } from './restrictions.ts'
import type {
  CaseRecord,
  CommitProjection,
  Digest,
  EntityIdByKind,
  MatterId,
  PatentCaseEntityKind,
  PatentCaseProjection,
  PatentCaseProjectionInput,
  OperationIntent,
  OperationContext,
  OperationResolution,
  OperationResultRef,
  OperationStarted,
  RecordedOperationResult,
  RestrictionEvaluation,
  RestrictionRequest,
} from './types.ts'
import { validateRecord } from './validate.ts'
import { LocalWorkspaceAnchorStore } from './workspace-anchor.ts'

export * from './error.ts'
export { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
export { resolveOperationIntent, validateOperationIntent } from './operation-intent.ts'
export { projectPatentCase } from './projection.ts'
export { evaluateRestrictions } from './restrictions.ts'
export type * from './types.ts'
export { validateRecord } from './validate.ts'
export type { CasePackageReadOptions, CasePackageWriteResult } from './local-case-store.ts'
export type { CaseIndexResource, CaseIndexSnapshot } from './local-case-catalog.ts'
export type {
  CaseBackupExportResult,
  CaseBackupFile,
  CaseBackupManifest,
  CaseBackupRestoreResult,
} from './case-backup.ts'
export type {
  CaptureCaseExternalChangeRequest,
  CaptureCaseExternalChangeResult,
  CaseMaterializationView,
  MaterializationBinding,
  MaterializationBindingState,
  MaterializationBindingView,
  MaterializationExternalChange,
  MaterializationHeadView,
  MaterializeCaseRevisionRequest,
  MaterializeCaseRevisionResult,
} from './materialization.ts'

/** Deployment configuration for case-package storage and device-local operation state. */
export interface Config {
  /** Absolute or tilde-expanded application-private root shared by official hosts. */
  readonly deviceRoot?: string
  /** Authorized local workspace roots that may contain immutable case packages. */
  readonly workspaces: string[]
}

/** Configuration with every deployment choice resolved. */
export interface ResolvedConfig {
  readonly deviceRoot: string
  readonly workspaces: readonly string[]
}

/** Validated plugin configuration. */
export const Config: z<Partial<Config>, Config> = z.object({
  deviceRoot: z.string().min(1),
  workspaces: z.array(z.string().min(1)).default([]),
})

/**
 * Resolve the shared device root once before constructing the service.
 * @param config - Validated plugin configuration.
 * @returns Absolute device root and deduplicated absolute workspace roots.
 */
export function resolvePatentCaseConfig(config: Partial<Config> = {}): ResolvedConfig {
  if (config.deviceRoot !== undefined && config.deviceRoot.trim().length === 0) {
    throw new HarnessError('deviceRoot 不能为空或仅包含空白字符', 'INVALID_CONFIG')
  }
  const configuredWorkspaces = config.workspaces ?? []
  if (configuredWorkspaces.some(path => path.trim().length === 0)) {
    throw new HarnessError('workspaces 不能包含空白目录', 'INVALID_CONFIG')
  }
  return {
    deviceRoot: config.deviceRoot === undefined
      ? dshHomePath('patent-case', 'device')
      : resolve(expandHomePath(config.deviceRoot)),
    workspaces: [...new Set(configuredWorkspaces.map(path => resolve(expandHomePath(path))))],
  }
}

const ID_PREFIXES: { readonly [K in PatentCaseEntityKind]: string } = {
  matter: 'matter',
  project: 'project',
  resource: 'resource',
  revision: 'revision',
  candidate: 'candidate',
  decision: 'decision',
  requirement: 'requirement',
  operation: 'operation',
  device: 'device',
  actor: 'actor',
}

/**
 * Generate one fresh cryptographically random 128-bit entity identifier.
 * @param kind - Entity kind selecting the stable prefix and branded return type.
 * @returns A new identifier that does not depend on path, title, or content.
 */
export function newEntityId<K extends PatentCaseEntityKind>(kind: K): EntityIdByKind[K] {
  const value = `${ID_PREFIXES[kind]}_${randomBytes(16).toString('hex')}`
  return brandString<EntityIdByKind[K]>(value)
}

/**
 * Hash an already validated case record using the one protocol canonical writer.
 * @param record - Validated immutable record.
 * @returns Digest used by its record and content-addressed filename.
 */
export function recordDigest(record: CaseRecord): Digest {
  return canonicalDigest(record)
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentCase: PatentCase
  }
}

/**
 * Host service exposing the case protocol, device-local operation journal, and
 * authorized case-package operations at `ctx.patentCase`. Context keys live on
 * this service instance; immutable operation state lives under the shared device root.
 */
export default class PatentCase extends Service {
  static Config: z<Partial<Config>, Config> = Config

  /** Resolved device-local configuration. */
  readonly config: ResolvedConfig

  private readonly journal: LocalOperationJournal
  private readonly catalog: LocalCaseCatalog
  private readonly materializations: LocalMaterializationStore
  private readonly anchors: LocalWorkspaceAnchorStore
  private readonly contexts = new WeakMap<object, OperationIntent>()

  constructor(ctx: Context, config: Config = { workspaces: [] }) {
    super(ctx, 'patentCase')
    this.config = resolvePatentCaseConfig(config)
    this.journal = new LocalOperationJournal(this.config.deviceRoot)
    this.catalog = new LocalCaseCatalog(this.config.deviceRoot)
    this.materializations = new LocalMaterializationStore(this.config.deviceRoot)
    this.anchors = new LocalWorkspaceAnchorStore(this.config.deviceRoot)
  }

  /**
   * Serialize one I-JSON value with RFC 8785 canonical encoding.
   * @param value - Value to encode.
   * @returns Canonical JSON text.
   */
  canonicalize(value: unknown): string {
    return canonicalizeJson(value)
  }

  /**
   * Parse one strict I-JSON record or intent text.
   * @param text - UTF-16 JSON text.
   * @returns Parsed JSON value with duplicate keys rejected.
   */
  parse(text: string): JsonValue {
    return parseCaseJson(text)
  }

  /**
   * Generate a fresh 128-bit entity identity.
   * @param kind - Entity kind.
   * @returns Branded identifier for that kind.
   */
  createId<K extends PatentCaseEntityKind>(kind: K): EntityIdByKind[K] {
    return newEntityId(kind)
  }

  /**
   * Hash exact bytes without canonicalizing them.
   * @param bytes - Stored object bytes.
   * @returns Exact content digest.
   */
  digestContent(bytes: Uint8Array): Digest {
    return contentDigest(bytes)
  }

  /**
   * Hash one record's canonical JSON.
   * @param record - Parsed JSON record value.
   * @returns Canonical record digest.
   */
  digestRecord(record: unknown): Digest {
    return canonicalDigest(record)
  }

  /**
   * Validate a parsed record against format version 1.
   * @param input - Untrusted record candidate.
   * @returns Validated immutable record.
   */
  validateRecord(input: unknown): CaseRecord {
    return validateRecord(input)
  }

  /**
   * Derive deterministic state from immutable observations.
   * @param input - Record files, content bytes, and supported capabilities.
   * @returns Records, content, commits, resources, candidates, decisions, and restriction state.
   */
  project(input: PatentCaseProjectionInput): PatentCaseProjection {
    return projectPatentCase(input)
  }

  /**
   * Validate a device-local operation intent.
   * @param input - Untrusted intent candidate.
   * @returns Validated intent.
   */
  validateOperationIntent(input: unknown): OperationIntent {
    return validateOperationIntent(input)
  }

  /**
   * Compare an operation retry with its previously persisted intent.
   * @param incoming - Current request.
   * @param existing - Previous durable intent, when one exists.
   * @returns `start` or `replay`, or throws for operation id reuse with another request.
   */
  resolveOperationIntent(incoming: unknown, existing?: unknown): OperationResolution {
    return resolveOperationIntent(incoming, existing)
  }

  /**
   * Evaluate one governed action against resolved restriction heads.
   * @param projection - Projection whose restrictions and security issues were derived from immutable records.
   * @param request - Exact governed action attributes.
   * @returns Allow, definite deny, or fail-closed block.
   */
  evaluateRestrictions(
    projection: Pick<PatentCaseProjection, 'restrictions' | 'securityIssues'>,
    request: RestrictionRequest,
  ): RestrictionEvaluation {
    return evaluateRestrictions(projection, request)
  }

  /**
   * Persist or replay one immutable operation intent and mint its host context.
   * @param request - Untrusted operation fields without a caller-supplied principal.
   * @returns Unforgeable context plus whether this call started or replayed the intent.
   */
  async beginOperation(request: unknown): Promise<OperationStarted> {
    const { intent, status } = await this.journal.begin(request)
    return { context: this.mintContext(intent), status }
  }

  /**
   * Read the persisted candidate or commit result for a host-minted context.
   * @param context - Context minted by this service instance.
   * @returns The stored result reference, or `undefined` while computation has not produced one.
   */
  async readOperationResult(context: unknown): Promise<OperationResultRef | undefined> {
    return this.journal.readResult(this.intentFor(context))
  }

  /**
   * Persist one operation result, or replay its identical immutable record reference.
   * This journal primitive does not verify that the referenced record exists in a case package;
   * official package workflows use `recordCaseOperationResult`.
   * @param context - Context minted by this service instance.
   * @param result - Candidate or commit record reference.
   * @returns Recorded or replayed status.
   */
  async recordOperationResult(context: unknown, result: unknown): Promise<RecordedOperationResult> {
    return this.journal.recordResult(this.intentFor(context), result)
  }

  /**
   * Initialize an authorized case package and publish its immutable bootstrap record.
   * @param context - Host context whose matter and operation id must match the bootstrap.
   * @param workspaceRoot - Configured local workspace root containing `_patent-case`.
   * @param input - Untrusted `case.bootstrap` record.
   * @param options - Required record capabilities understood by this host.
   * @returns Bootstrap digest and whether this call created the file.
   */
  async initializeCasePackage(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    const intent = this.intentFor(context)
    const record = validateRecord(input)
    if (record.kind !== 'case.bootstrap' || record.body.matterId !== intent.matterId
      || record.body.operationId !== intent.operationId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', 'bootstrap 必须匹配当前 OperationContext 的案件和操作')
    }
    assertRequiredCapabilities(record, options)
    return (await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')).putRecord(record)
  }

  /**
   * Publish exact object bytes into an authorized operation's matter package.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param bytes - Complete object bytes.
   * @returns Content digest and whether this call created the object file.
   */
  async putCaseObject(context: unknown, workspaceRoot: string, bytes: unknown): Promise<CasePackageWriteResult> {
    const intent = this.intentFor(context)
    if (!(bytes instanceof Uint8Array)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '案件对象必须是 Uint8Array 字节')
    }
    return (await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')).putObject(bytes)
  }

  /**
   * Publish one immutable non-commit case record under a host-minted context.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param input - Untrusted record candidate.
   * @param options - Required record capabilities understood by this host.
   * @returns Record digest and whether this call created the file.
   */
  async putCaseRecord(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    const intent = this.intentFor(context)
    const record = validateRecord(input)
    const recordOperationId = operationIdOfRecord(record)
    if (recordOperationId !== undefined && recordOperationId !== intent.operationId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '案件记录的操作编号与 OperationContext 不一致')
    }
    if (record.kind === 'case.candidate') assertCandidateMatchesIntent(record, intent)
    assertRequiredCapabilities(record, options)
    return (await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')).putRecord(record)
  }

  /**
   * Publish an authorized commit as the final immutable file while holding the short matter lock.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param input - Untrusted `case.commit` record.
   * @param options - Required record capabilities understood by this host.
   * @returns Commit digest and whether this call created the file.
   * @remarks Contention raises `CONCURRENT_WRITE`; Windows raises `SERVICE_UNAVAILABLE` until its native lock is connected.
   */
  async publishCaseCommit(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    const intent = this.intentFor(context)
    const record = validateRecord(input)
    if (record.kind !== 'case.commit' || record.body.operationId !== intent.operationId
      || record.body.restrictionGeneration !== intent.restrictionGeneration) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '提交必须匹配当前 OperationContext 的操作和限制代次')
    }
    const digest = recordDigest(record)
    const pkg = await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      const existingResult = await this.journal.readResult(intent)
      if (existingResult !== undefined
        && (existingResult.kind !== 'commit' || existingResult.recordId !== digest)) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已登记另一候选或提交结果')
      }
      const result = await pkg.publishCommit(record, options)
      await this.journal.recordResult(intent, { kind: 'commit', recordId: digest })
      return result
    })
  }

  /**
   * Rebuild one package projection from an authorized workspace without an index.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @returns Case state derived directly from immutable package files.
   */
  async readCaseProjection(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<PatentCaseProjection> {
    const pkg = await this.anchoredPackage(workspaceRoot, matterId, 'read')
    return pkg.readProjection(options)
  }

  /**
   * Rebuild the device-local SQLite index from one anchored case package.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @returns Freshly derived index snapshot, source digest, and indexed capability set.
   */
  async rebuildCaseIndex(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseIndexSnapshot> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, 'read')
    const lock = await CaseIndexRebuildLock.acquire(this.config.deviceRoot, matterId)
    try {
      const observed = await new LocalCasePackageStore(anchored, this.config.deviceRoot)
        .open(matterId)
        .readObservation(options)
      return await this.catalog.replace(
        anchored,
        matterId,
        casePackageSourceDigest(observed.snapshot),
        new Date().toISOString(),
        options.capabilities ?? [],
        observed.projection,
      )
    } finally {
      await lock.release()
    }
  }

  /**
   * Read a cached SQLite index snapshot without consulting it for authoritative writes.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param options - Required capabilities whose cached projection is requested.
   * @returns Cached derived snapshot for the same capability set, or `undefined` when absent or stale for those capabilities.
   */
  async readCaseIndex(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseIndexSnapshot | undefined> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, 'read')
    return this.catalog.read(anchored, matterId, options.capabilities ?? [])
  }

  /**
   * Export one anchored case package as a complete, independently verifiable backup.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param destinationDirectory - New backup directory; existing paths are never overwritten.
   * @returns Backup root and manifest written last.
   */
  async exportCasePackage(
    workspaceRoot: string,
    matterId: MatterId,
    destinationDirectory: string,
  ): Promise<CaseBackupExportResult> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, 'read')
    const pkg = new LocalCasePackageStore(anchored, this.config.deviceRoot).open(matterId)
    return exportCaseBackup(
      await pkg.read(),
      pkg.root,
      destinationDirectory,
      this.config.workspaces.map(workspace => join(workspace, '_patent-case', 'packages')),
    )
  }

  /**
   * Verify a complete case backup without modifying it or any active case.
   * @param backupRoot - Backup directory containing `manifest.json` and `package/`.
   * @returns Verified backup manifest.
   */
  async verifyCaseBackup(backupRoot: string): Promise<CaseBackupManifest> {
    return (await verifyCaseBackupDirectory(backupRoot)).manifest
  }

  /**
   * Restore a verified backup into a new isolated directory under an authorized workspace.
   * @param backupRoot - Complete backup directory to verify and copy.
   * @param workspaceRoot - Configured local workspace receiving `_patent-case/restores/...`.
   * @returns Matter identity, source digest, and isolated restore directory.
   */
  async restoreCasePackageBackup(
    backupRoot: string,
    workspaceRoot: string,
  ): Promise<CaseBackupRestoreResult> {
    return restoreCaseBackup(backupRoot, this.authorizedWorkspace(workspaceRoot))
  }

  /**
   * Materialize one committed revision into a new readable file and record its local binding.
   * @param context - Host-minted operation context for this local materialization request.
   * @param workspaceRoot - Configured local workspace root receiving the readable file.
   * @param input - Revision identity and workspace-relative destination path.
   * @param options - Required record capabilities understood by this host.
   * @returns New or already existing binding for the exact readable file.
   */
  async materializeCaseRevision(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<MaterializeCaseRevisionResult> {
    const intent = this.intentFor(context)
    const request: MaterializeCaseRevisionRequest = validateMaterializeCaseRevisionRequest(input)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, intent.matterId, 'read')
    const observed = await pkg.readObservation(options)
    const source = resolveMaterializableRevision(observed.snapshot, observed.projection, request.resourceId, request.revisionId)
    return this.withCaseWriteLock(intent.matterId, () => this.materializations.materialize(
      authorized,
      source,
      request,
      intent.operationId,
    ))
  }

  /**
   * Capture a modified readable file as a candidate based on its bound revision.
   * @param context - Host-minted operation context declaring the bound revision as a base.
   * @param workspaceRoot - Configured local workspace root containing the readable file.
   * @param input - Candidate identity and the bound readable path.
   * @param options - Required record capabilities understood by this host.
   * @returns Unchanged, recorded, or replayed external candidate evidence.
   */
  async captureCaseExternalChange(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CaptureCaseExternalChangeResult> {
    const intent = this.intentFor(context)
    const request: CaptureCaseExternalChangeRequest = validateCaptureCaseExternalChangeRequest(input)
    if (!intent.baseRevisions.some(ref => ref.resourceId === request.resourceId && ref.revisionId === request.revisionId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '外部修改候选的操作意图必须声明绑定的资源和版本')
    }
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      const existingResult = await this.journal.readResult(intent)
      if (existingResult !== undefined) {
        if (existingResult.kind !== 'candidate') {
          throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定非候选项的外部结果')
        }
        const projection = await pkg.readProjection(options)
        const state = projection.records.find(item => item.id === existingResult.recordId)
        if (state?.status !== 'valid' || state.record.kind !== 'case.candidate'
          || state.record.body.operationId !== intent.operationId) {
          throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '操作结果的候选记录无法从案件包核验')
        }
        if (state.record.body.candidateId !== request.candidateId) {
          throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定另一外部修改候选')
        }
        return { status: 'replayed', candidateId: request.candidateId, recordId: existingResult.recordId }
      }
      const binding = await this.materializations.findBinding(
        authorized,
        intent.matterId,
        request.resourceId,
        request.revisionId,
        request.relativePath,
      )
      if (binding === undefined) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', '尚未建立该资源版本的物化绑定')
      }
      const observed = await this.materializations.readChange(binding)
      if (observed.state === 'unchanged') {
        return { status: 'unchanged', candidateId: request.candidateId }
      }
      if (observed.state === 'missing') {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', '已绑定文件已不存在，不能登记外部修改')
      }
      if (observed.state === 'unreadable') {
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', '已绑定文件当前不可读取')
      }
      const object = await pkg.putObject(observed.bytes)
      const candidate = {
        schemaVersion: 1,
        kind: 'case.candidate',
        createdAt: binding.materializedAt,
        producer: {
          kind: 'external',
          id: 'materialized-file',
          actorName: '本机外部修改',
          actorId: intent.principal.actorId,
          deviceId: intent.principal.deviceId,
        },
        body: {
          candidateId: request.candidateId,
          operationId: intent.operationId,
          targets: [{ resourceId: request.resourceId, baseRevisionId: request.revisionId }],
          artifactDigests: [object.digest],
          domainRecordIds: [],
          inputRefs: [],
          restrictionGeneration: intent.restrictionGeneration,
          requestDigest: intent.requestDigest,
        },
      }
      const written = await pkg.putRecord(candidate)
      const recorded = await this.journal.recordResult(intent, { kind: 'candidate', recordId: written.digest })
      return {
        status: recorded.status,
        candidateId: request.candidateId,
        recordId: written.digest,
        observedDigest: observed.digest,
      }
    })
  }

  /**
   * Read committed resource heads and their readable-file materialization state.
   * @param workspaceRoot - Configured local workspace root containing the readable files.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @returns Pending, materialized, modified, missing, or unreadable views.
   */
  async readCaseMaterializations(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseMaterializationView> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'read')
    const projection = await pkg.readProjection(options)
    return this.materializations.view(authorized, matterId, projection)
  }

  /**
   * Verify a candidate or ready commit exists in its case package before recording the operation result.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param result - Candidate or commit record reference.
   * @param options - Required record capabilities understood by this host.
   * @returns Recorded or replayed result status.
   * @remarks Serializes against `publishCaseCommit` with the device-local matter lock.
   */
  async recordCaseOperationResult(
    context: unknown,
    workspaceRoot: string,
    result: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<RecordedOperationResult> {
    const intent = this.intentFor(context)
    const reference = validateOperationResultRef(result)
    const pkg = await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      const projection = await pkg.readProjection(options)
      const state = projection.records.find(record => record.id === reference.recordId)
      if (state === undefined) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', '操作结果记录尚不存在')
      }
      if (state.status === 'unsupported') {
        throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', state.message)
      }
      if (state.status === 'invalid') {
        throw new PatentCaseProtocolError(state.code, state.message)
      }
      if (reference.kind === 'candidate') {
        if (state.record.kind !== 'case.candidate') {
          throw new PatentCaseProtocolError('RECORD_INVALID', '候选结果记录类型不匹配')
        }
        assertCandidateMatchesIntent(state.record, intent)
      } else {
        if (state.record.kind !== 'case.commit' || state.record.body.operationId !== intent.operationId
          || state.record.body.restrictionGeneration !== intent.restrictionGeneration) {
          throw new PatentCaseProtocolError('RECORD_INVALID', '提交结果与 OperationContext 不匹配')
        }
        const commit = projection.commits.find(item => item.recordId === reference.recordId) as CommitProjection
        if (commit.status !== 'ready') {
          const failure = strongestCommitIssue(commit)
          throw new PatentCaseProtocolError(failure.code, `提交结果尚未通过案件包完整性核验：${failure.message}`)
        }
      }
      return this.journal.recordResult(intent, reference)
    })
  }

  private authorizedWorkspace(workspaceRoot: string): string {
    const normalized = resolve(expandHomePath(workspaceRoot))
    if (!this.config.workspaces.includes(normalized)) {
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', `工作目录 ${normalized} 未获授权`)
    }
    return normalized
  }

  private async anchoredPackage(
    workspaceRoot: string,
    matterId: MatterId,
    mode: 'read' | 'write',
  ): Promise<LocalCasePackage> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, mode)
    return new LocalCasePackageStore(anchored, this.config.deviceRoot).open(matterId)
  }

  private async withCaseWriteLock<T>(matterId: MatterId, operation: () => Promise<T>): Promise<T> {
    const lock = await CasePackageWriteLock.acquire(this.config.deviceRoot, matterId)
    try {
      return await operation()
    } finally {
      await lock.release()
    }
  }

  private intentFor(context: unknown): OperationIntent {
    if (typeof context !== 'object' || context === null) {
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', '受控操作需要宿主签发的 OperationContext')
    }
    const intent = this.contexts.get(context)
    if (intent === undefined) {
      throw new PatentCaseProtocolError('AUTHORIZATION_DENIED', 'OperationContext 不是由当前宿主实例签发的')
    }
    return intent
  }

  private mintContext(intent: OperationIntent): OperationContext {
    const frozen = deepFreeze(intent)
    const context: OperationContext = Object.freeze({
      kind: 'patent-case.operation',
      operationId: frozen.operationId,
      requestDigest: frozen.requestDigest,
      principal: frozen.principal,
      matterId: frozen.matterId,
      projectId: frozen.projectId,
      baseRevisions: frozen.baseRevisions,
      restrictionGeneration: frozen.restrictionGeneration,
      action: frozen.action,
    })
    this.contexts.set(context, frozen)
    return context
  }
}
