import { AsyncLocalStorage } from 'node:async_hooks'
import { join } from 'node:path'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { deepFreeze } from '@deepseek-ai/dsh-value'
import {
  assertCaseAccess,
  allowsCaseAccess,
  type CaseAccessAuthorizer,
  type CaseAccessCapability,
} from './access.ts'
import {
  exportCaseBackup,
  restoreCaseBackup,
  verifyCaseBackup as verifyCaseBackupDirectory,
  type CaseBackupActivationResult,
  type CaseBackupExportResult,
  type CaseBackupManifest,
  type CaseBackupRestoreResult,
} from './case-backup.ts'
import { activateCasePackageBackup as activateBackupPackage } from './case-activation.ts'
import {
  createIndependentCaseFromExchange as createIndependentExchangeCase,
  exportCaseExchange as exportVerifiedExchange,
  inspectCaseExchange as inspectVerifiedExchange,
  receiveCaseExchange as receiveVerifiedExchange,
  type CaseExchangeInspection,
  type CaseExchangeReceivedResult,
  type CaseExchangeQuarantinedResult,
  type CreateIndependentCaseFromExchangeResult,
} from './case-exchange.ts'
import {
  classifyCaseFileConflicts,
  DEFAULT_REBUILDABLE_CASE_VIEWS,
  normalizeCaseFileConflictPath,
  sameCaseFileConflictSource,
  validateCaptureCaseFileConflictRequest,
  validateCaseFileConflictObservation,
  type CaseFileConflictFileSystem,
  type CaseFileConflictObservation,
  type CaseFileConflictReconciliation,
  type QuarantineCaseFileConflictAnomaliesResult,
} from './case-conflicts.ts'
import {
  LocalPrimaryBootstrapStore,
  listValidBootstraps,
  type CaseBootstrapListing,
  type SelectPrimaryBootstrapResult,
} from './bootstrap-selection.ts'
import { CaseIndexRebuildLock, CasePackageWriteLock, WorkspaceModeWriteLock } from './case-lock.ts'
import { cleanupCaseStaging as cleanupLocalCaseStaging, type CaseStagingCleanupResult } from './case-staging.ts'
import { summarizeCaseStorage, type CaseStorageStats } from './case-storage.ts'
import {
  clearExactCaseObjects,
  LocalCaseQuarantineStore,
  LocalObjectReservationStore,
  quarantineUnreferencedObjects,
  summarizeCaseMaintenance,
  validateCaseObjectDigests,
  validateClearCaseObjectsRequest,
  type CaseMaintenancePreview,
  type ClearCaseObjectsResult,
  type QuarantineCaseObjectsResult,
} from './case-maintenance.ts'
import { canonicalizeJson, contentDigest } from './canonical-json.ts'
import {
  listRevisionSummaries,
  type CaseObjectContent,
  type CaseRevisionContent,
  type CaseRevisionSummary,
} from './case-query.ts'
import { authorizeExportDestination, normalizeWorkspacePath, authorizeWorkspace, type ResolvedConfig } from './config.ts'
import { PatentCaseProtocolError } from './error.ts'
import { newEntityId, recordDigest } from './identifiers.ts'
import type {
  CaseCandidateDraft,
  CaseCandidateResult,
} from './host-writer.ts'
import { LocalCaseCatalog, casePackageSourceDigest, type CaseIndexSnapshot } from './local-case-catalog.ts'
import {
  LocalCasePackageStore,
  type LocalCasePackage,
  type CasePackageReadOptions,
  type CasePackageWriteResult,
} from './local-case-store.ts'
import type { CasePackageFileSystem } from './case-transfer.ts'
import { LocalOperationJournal } from './local-operations.ts'
import {
  LocalMaterializationStore,
  resolveMaterializableRevision,
  validateCaptureCaseExternalChangeRequest,
  validateMaterializeCaseRevisionRequest,
  type CaptureCaseExternalChangeRequest,
  type CaptureCaseExternalChangeResult,
  type CaseMaterializationReconciliation,
  type CaseMaterializationView,
  type MaterializationBinding,
  type MaterializeCaseRevisionRequest,
  type MaterializeCaseRevisionResult,
} from './materialization.ts'
import {
  validateOperationResultRef,
  validateOperationStartRequest,
} from './operation-intent.ts'
import { strongestCommitIssue } from './projection.ts'
import {
  assertCandidateMatchesIntent,
  assertRequiredCapabilities,
  operationIdOfRecord,
} from './record-authorization.ts'
import type {
  CandidateId,
  CaseRecord,
  CommitProjection,
  Digest,
  MatterId,
  OperationContext,
  OperationIntent,
  OperationResultRef,
  OperationStarted,
  PatentCaseProjection,
  RecordedOperationResult,
  ResourceId,
  RevisionId,
} from './types.ts'
import { validateRecord } from './validate.ts'
import { LocalWorkspaceAnchorStore } from './workspace-anchor.ts'
import { LocalWorkspaceModeStore } from './workspace-mode.ts'

const runtimes = new WeakMap<object, PatentCaseRuntime>()
const runtimeSymbol = Symbol.for('@deepseek-ai/dsh-patent-case.runtime')

/**
 * Bind one mounted service instance to the runtime used by host-only write adapters.
 * @param service - Mounted Cordis service target.
 * @param runtime - Runtime owned by that service.
 */
export function attachCaseRuntime(service: object, runtime: PatentCaseRuntime): void {
  runtimes.set(service, runtime)
  Object.defineProperty(service, runtimeSymbol, {
    value: runtime,
    configurable: false,
    enumerable: false,
    writable: false,
  })
}

/**
 * Look up the runtime bound to one mounted service instance.
 * @param service - Unwrapped service target.
 * @returns The bound runtime, or `undefined` when the object is not a mounted service.
 */
export function caseRuntimeOf(service: object): PatentCaseRuntime | undefined {
  const stored = runtimes.get(service)
  if (stored !== undefined) return stored
  const shared: unknown = Reflect.get(service, runtimeSymbol)
  return typeof shared === 'object' && shared !== null ? shared as PatentCaseRuntime : undefined
}

async function packageHasExistingContent(pkg: LocalCasePackage): Promise<boolean> {
  try {
    const snapshot = await pkg.read()
    return snapshot.files.length > 0 || snapshot.unexpectedEntries.length > 0
  } catch (error) {
    if (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING') return false
    throw error
  }
}

function conflictObservationKey(observation: CaseFileConflictObservation): string {
  const source = observation.observed.kind === 'workspace-relative'
    ? `workspace-relative\0${observation.observed.relativePath}`
    : `provider-version\0${observation.observed.versionId}`
  return `${observation.originalRelativePath}\0${source}`
}

type CaptureObservation =
  | { readonly state: 'unchanged' }
  | { readonly state: 'modified'; readonly bytes: Uint8Array; readonly digest: Digest }

/**
 * Device-local case runtime shared by the public service and host-only writer.
 * Every method receives the trusted invocation of its access site so non-owner
 * remote callers are checked against registered per-case authorizers.
 */
export class PatentCaseRuntime {
  private readonly caseWriteTransaction = new AsyncLocalStorage<{ readonly matterId: MatterId; active: boolean }>()
  private readonly journal: LocalOperationJournal
  private readonly catalog: LocalCaseCatalog
  private readonly materializations: LocalMaterializationStore
  private readonly anchors: LocalWorkspaceAnchorStore
  private readonly modes: LocalWorkspaceModeStore
  private readonly bootstraps: LocalPrimaryBootstrapStore
  private readonly reservations: LocalObjectReservationStore
  private readonly quarantine: LocalCaseQuarantineStore
  private readonly contexts = new WeakMap<object, OperationIntent>()
  private readonly authorizers = new Set<CaseAccessAuthorizer>()

  /** @param config - Resolved device-local configuration. */
  constructor(readonly config: ResolvedConfig) {
    this.journal = new LocalOperationJournal(config.deviceRoot)
    this.catalog = new LocalCaseCatalog(config.deviceRoot)
    this.materializations = new LocalMaterializationStore(config.deviceRoot)
    this.anchors = new LocalWorkspaceAnchorStore(config.deviceRoot)
    this.modes = new LocalWorkspaceModeStore(config.deviceRoot)
    this.bootstraps = new LocalPrimaryBootstrapStore(config.deviceRoot)
    this.reservations = new LocalObjectReservationStore(config.deviceRoot)
    this.quarantine = new LocalCaseQuarantineStore(config.deviceRoot)
  }

  private openPackageStore(workspaceRoot: string, fileSystem?: CasePackageFileSystem): LocalCasePackageStore {
    return new LocalCasePackageStore(workspaceRoot, this.config.deviceRoot, fileSystem, this.config)
  }

  /**
   * Register one per-case authorizer used for non-owner remote callers.
   * @param authorizer - Callback returning whether one principal may use a case.
   * @returns Disposer removing the authorizer.
   */
  registerAccessAuthorizer(authorizer: CaseAccessAuthorizer): () => void {
    this.authorizers.add(authorizer)
    return () => {
      this.authorizers.delete(authorizer)
    }
  }

  /**
   * Require one caller to pass the per-case authorization check.
   * @param invocation - Trusted invocation of the access site.
   * @param capability - Read, write, or export capability required by the operation.
   * @param workspaceRoot - Workspace being accessed, or `null` when unknown.
   * @param matterId - Matter being accessed, or `null` for workspace-level operations.
   */
  async authorize(
    invocation: RemoteInvocation | undefined,
    capability: CaseAccessCapability,
    workspaceRoot: string | null,
    matterId: MatterId | null,
  ): Promise<void> {
    await assertCaseAccess(invocation, this.authorizers, { capability, workspaceRoot, matterId })
  }

  /**
   * Persist or replay one immutable operation intent and mint its host context.
   * @param request - Untrusted operation fields without a caller-supplied principal.
   * @param invocation - Trusted invocation of the access site.
   * @returns Unforgeable context plus whether this call started or replayed the intent.
   */
  async beginOperation(request: unknown, invocation: RemoteInvocation | undefined): Promise<OperationStarted> {
    const start = validateOperationStartRequest(request)
    await this.authorize(invocation, 'write', null, start.matterId)
    const { intent, status } = await this.journal.begin(request)
    return { context: this.mintContext(intent), status }
  }

  /**
   * Run one legacy workspace mutation under the same barrier used by managed-mode activation.
   * @param workspaceRoot - Configured local workspace root.
   * @param operation - Legacy mutation executed only while the workspace remains in legacy mode.
   * @returns The mutation result.
   */
  async withLegacyWorkspaceWrite<T>(
    workspaceRoot: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const lock = await WorkspaceModeWriteLock.acquire(this.config.deviceRoot, authorized)
    try {
      if (await this.modes.read(authorized, workspaceRoot) !== 'legacy') {
        throw new PatentCaseProtocolError('CASE_NOT_ADOPTED', '该工作目录已进入受管模式，不能继续执行旧式写入')
      }
      return await operation()
    } finally {
      await lock.release()
    }
  }

  /**
   * Hold one matter write lock while a trusted host adapter performs a multi-record transaction.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context authorizing the write.
   * @param workspaceRoot - Authorized workspace containing the case package.
   * @param operation - Transaction body; same-matter host writes reuse the held lock.
   * @returns The transaction result after the lock has been released.
   */
  async withCaseWriteTransaction<T>(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    const pkg = await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      const state = { matterId: intent.matterId, active: true }
      try {
        return await this.caseWriteTransaction.run(state, async () => {
          await this.assertPrimaryResolved(pkg)
          return operation()
        })
      } finally {
        state.active = false
      }
    })
  }

  /**
   * Read the persisted candidate or commit result for a host-minted context.
   * @param context - Context minted by this runtime.
   * @param invocation - Trusted invocation of the access site.
   * @returns The stored result reference, or `undefined` while computation has not produced one.
   */
  async readOperationResult(
    context: unknown,
    invocation: RemoteInvocation | undefined,
  ): Promise<OperationResultRef | undefined> {
    const intent = this.intentFor(context)
    await this.authorize(invocation, 'read', null, intent.matterId)
    return this.journal.readResult(intent)
  }

  /**
   * Persist one raw operation result reference for host-controlled workflows.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Context minted by this runtime.
   * @param result - Candidate or commit record reference.
   * @returns Recorded or replayed status.
   */
  async recordOperationResult(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    result: unknown,
  ): Promise<RecordedOperationResult> {
    const intent = this.intentFor(context)
    await this.authorize(invocation, 'write', null, intent.matterId)
    return this.withCaseWriteLock(intent.matterId, () => this.journal.recordResult(intent, result))
  }

  /**
   * List case packages visible in one authorized workspace.
   * @param workspaceRoot - Configured local workspace root.
   * @param invocation - Trusted invocation of the access site.
   * @returns Matter identities visible to the caller in this workspace.
   */
  async listAuthorizedCases(
    workspaceRoot: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<readonly MatterId[]> {
    const normalized = normalizeWorkspacePath(workspaceRoot)
    const authorized = this.authorizedWorkspace(normalized)
    const matterIds = await this.openPackageStore(authorized).listMatterIds()
    const visible: MatterId[] = []
    for (const matterId of matterIds) {
      if (!await allowsCaseAccess(invocation, this.authorizers, {
        capability: 'read',
        workspaceRoot: authorized,
        matterId,
      })) continue
      try {
        await this.anchors.bind(matterId, authorized, 'read')
      } catch (error) {
        if (error instanceof PatentCaseProtocolError && error.code === 'WORKSPACE_CONFLICT') continue
        throw error
      }
      visible.push(matterId)
    }
    return visible
  }

  /**
   * Initialize an authorized case package and publish its immutable bootstrap record.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host context whose matter and operation id must match the bootstrap.
   * @param workspaceRoot - Configured local workspace root containing `_patent-case`.
   * @param input - Untrusted `case.bootstrap` record.
   * @param options - Required record capabilities understood by this host.
   * @returns Bootstrap digest and whether this call created the file.
   */
  async initializeCasePackage(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    const { intent, record } = await this.prepareRecordWrite(invocation, context, workspaceRoot, input)
    if (record.kind !== 'case.bootstrap' || record.body.matterId !== intent.matterId
      || record.body.operationId !== intent.operationId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', 'bootstrap 必须匹配当前 OperationContext 的案件和操作')
    }
    assertRequiredCapabilities(record, options)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const store = this.openPackageStore(authorized)
    let anchored: string
    try {
      anchored = await this.anchors.bind(intent.matterId, authorized, 'require')
    } catch (error) {
      if (!(error instanceof PatentCaseProtocolError) || error.code !== 'CASE_NOT_ADOPTED') throw error
      if (await packageHasExistingContent(store.open(intent.matterId))) throw error
      anchored = await this.anchors.bind(intent.matterId, authorized, 'write')
    }
    const pkg = this.openPackageStore(anchored).open(intent.matterId)
    await this.assertPrimaryResolved(pkg)
    return pkg.putRecord(record)
  }

  /**
   * Publish exact object bytes into an authorized operation's matter package.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param bytes - Complete object bytes.
   * @returns Content digest and whether this call created the object file.
   */
  async putCaseObject(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    bytes: unknown,
  ): Promise<CasePackageWriteResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    if (!(bytes instanceof Uint8Array)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '案件对象必须是 Uint8Array 字节')
    }
    const owned = Uint8Array.from(bytes)
    const digest = contentDigest(owned)
    const pkg = await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      await this.assertPrimaryResolved(pkg)
      await this.reservations.reserve(intent.matterId, intent.operationId, digest)
      return pkg.putObject(owned)
    })
  }

  /**
   * Publish one immutable non-commit case record under a host-minted context.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param input - Untrusted record candidate.
   * @param options - Required record capabilities understood by this host.
   * @returns Record digest and whether this call created the file.
   */
  async putCaseRecord(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    const { intent, record } = await this.prepareRecordWrite(invocation, context, workspaceRoot, input)
    const recordOperationId = operationIdOfRecord(record)
    if (recordOperationId !== undefined && recordOperationId !== intent.operationId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '案件记录的操作编号与 OperationContext 不一致')
    }
    if (record.kind === 'case.candidate') assertCandidateMatchesIntent(record, intent)
    assertRequiredCapabilities(record, options)
    const pkg = await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      await this.assertPrimaryResolved(pkg)
      if (record.kind === 'case.validation') {
        const existing = await this.findMatchingValidation(pkg, record, options)
        if (existing !== undefined) return { status: 'existing', digest: existing }
      }
      return pkg.putRecord(record)
    })
  }

  private async findMatchingValidation(
    pkg: LocalCasePackage,
    record: Extract<CaseRecord, { readonly kind: 'case.validation' }>,
    options: CasePackageReadOptions,
  ): Promise<Digest | undefined> {
    const projection = await pkg.readProjection(options)
    const expected = canonicalizeJson(record.body)
    let existing: Digest | undefined
    for (const state of projection.records) {
      if (state.status !== 'valid' || state.record.kind !== 'case.validation') continue
      if (state.record.body.validationId !== record.body.validationId) continue
      if (canonicalizeJson(state.record.body) !== expected) {
        throw new PatentCaseProtocolError(
          'RECORD_INVALID',
          `案件已存在同一校验编号的不同记录：${record.body.validationId}`,
        )
      }
      existing ??= state.id as Digest
    }
    return existing
  }

  /**
   * Publish or recover the sole candidate bound to one operation while holding the matter lock.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param draft - Candidate fields supplied by the host adapter.
   * @param options - Required record capabilities understood by this host.
   * @returns The recorded or recovered candidate identity.
   */
  async registerCaseCandidate(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    draft: CaseCandidateDraft,
    options: CasePackageReadOptions = {},
  ): Promise<CaseCandidateResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    const pkg = await this.anchoredPackage(workspaceRoot, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      await this.assertPrimaryResolved(pkg)
      const projection = await pkg.readProjection(options)
      if (projection.restrictionGeneration !== intent.restrictionGeneration) {
        throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能登记旧代次的候选')
      }
      const existingResult = await this.journal.readResult(intent)
      if (existingResult !== undefined && existingResult.kind !== 'candidate') {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定非候选结果')
      }
      const matching: Array<{
        readonly id: Digest
        readonly record: Extract<ReturnType<typeof validateRecord>, { readonly kind: 'case.candidate' }>
      }> = []
      for (const state of projection.records) {
        if (state.kind !== 'case.candidate') continue
        if (state.status === 'invalid') {
          throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '案件包存在无法识别的候选记录，不能判断操作结果')
        }
        if (state.status === 'unsupported') {
          if (state.record.kind === 'case.candidate' && state.record.body.operationId === intent.operationId) {
            throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', state.message)
          }
          continue
        }
        if (state.record.kind === 'case.candidate' && state.record.body.operationId === intent.operationId) {
          matching.push({ id: state.id as Digest, record: state.record })
        }
      }
      if (matching.length > 1) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '同一操作编号已存在多个候选')
      }
      const existing = matching[0]
      if (existingResult !== undefined) {
        const candidate = matching.find(item => item.id === existingResult.recordId)
        const state = projection.records.find(item => item.id === existingResult.recordId)
        if (candidate === undefined || state?.status !== 'valid') {
          throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '无法从案件包核验已登记的候选结果')
        }
        assertCandidateMatchesIntent(candidate.record, intent)
        if (!this.candidateDraftMatches(candidate.record, draft)) {
          throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定另一候选内容')
        }
        return {
          status: 'replayed',
          candidateId: candidate.record.body.candidateId,
          candidateRecordId: candidate.id,
        }
      }
      if (existing !== undefined) {
        assertCandidateMatchesIntent(existing.record, intent)
        if (!this.candidateDraftMatches(existing.record, draft)) {
          throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '同一操作已存在内容不同的候选')
        }
        await this.journal.recordResult(intent, { kind: 'candidate', recordId: existing.id })
        return {
          status: 'recorded',
          candidateId: existing.record.body.candidateId,
          candidateRecordId: existing.id,
        }
      }
      const record = validateRecord({
        schemaVersion: 1,
        kind: 'case.candidate',
        createdAt: draft.createdAt,
        producer: draft.producer,
        body: {
          candidateId: draft.candidateId ?? newEntityId('candidate'),
          operationId: intent.operationId,
          targets: draft.targets ?? intent.baseRevisions.map(ref => ({
            resourceId: ref.resourceId,
            baseRevisionId: ref.revisionId,
          })),
          artifactDigests: draft.artifactDigests,
          domainRecordIds: draft.domainRecordIds,
          inputRefs: draft.inputRefs,
          restrictionGeneration: intent.restrictionGeneration,
          requestDigest: intent.requestDigest,
        },
      })
      /* v8 ignore next 3 -- the constructed body always validates as case.candidate. */
      if (record.kind !== 'case.candidate') {
        throw new PatentCaseProtocolError('RECORD_INVALID', '候选登记未生成 case.candidate 记录')
      }
      assertCandidateMatchesIntent(record, intent)
      const written = await pkg.putRecord(record)
      await this.journal.recordResult(intent, { kind: 'candidate', recordId: written.digest })
      return {
        status: 'recorded',
        candidateId: record.body.candidateId,
        candidateRecordId: written.digest,
      }
    })
  }

  /**
   * Publish an authorized commit as the final immutable file while holding the matter lock.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param input - Untrusted `case.commit` record.
   * @param options - Required record capabilities understood by this host.
   * @returns Commit digest and whether this call created the file.
   */
  async publishCaseCommit(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CasePackageWriteResult> {
    const { intent, record } = await this.prepareRecordWrite(invocation, context, workspaceRoot, input)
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
      if (existingResult === undefined) {
        await this.assertPrimaryResolved(pkg)
        const projection = await pkg.readProjection(options)
        if (projection.restrictionGeneration !== record.body.restrictionGeneration) {
          throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能发布旧代次的提交')
        }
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
   * @param invocation - Trusted invocation of the access site.
   * @returns Case state derived directly from immutable package files.
   */
  async readCaseProjection(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<PatentCaseProjection> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const pkg = await this.anchoredPackage(workspaceRoot, matterId, 'read')
    return pkg.readProjection(options)
  }

  /**
   * List valid revisions of one resource with their commit and content status.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param resourceId - Resource whose revisions are requested.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Valid revisions sorted by stable revision identity.
   */
  async listCaseRevisions(
    workspaceRoot: string,
    matterId: MatterId,
    resourceId: ResourceId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<readonly CaseRevisionSummary[]> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const pkg = await this.anchoredPackage(workspaceRoot, matterId, 'read')
    const observed = await pkg.readObservation(options)
    return listRevisionSummaries(observed.projection, resourceId)
  }

  /**
   * Read exact bytes and metadata for one revision included in a ready commit.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param resourceId - Resource that owns the revision.
   * @param revisionId - Exact revision to read.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Verified revision bytes and metadata.
   */
  async readCaseRevision(
    workspaceRoot: string,
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseRevisionContent> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const pkg = await this.anchoredPackage(workspaceRoot, matterId, 'read')
    const observed = await pkg.readObservation(options)
    return resolveMaterializableRevision(observed.snapshot, observed.projection, resourceId, revisionId)
  }

  /**
   * Read exact immutable object bytes by content digest, whether committed or referenced by a candidate.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param digest - Exact `sha256:<64 hex>` object digest.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Verified object bytes and byte length.
   */
  async readCaseObject(
    workspaceRoot: string,
    matterId: MatterId,
    digest: Digest,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseObjectContent> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const pkg = await this.anchoredPackage(workspaceRoot, matterId, 'read')
    const observed = await pkg.readObservation(options)
    const content = observed.projection.contents.find(item => item.digest === digest)
    if (content?.status === 'cleared') {
      throw new PatentCaseProtocolError('CONTENT_CLEARED', `案件对象 ${digest} 已被清除`)
    }
    const bytes = observed.snapshot.contents.find(item => item.digest === digest)?.bytes
    if (bytes === undefined) {
      if (content === undefined) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包中不存在对象 ${digest}`)
      }
      throw new PatentCaseProtocolError('CONTENT_WAITING', `案件对象 ${digest} 尚未到齐`)
    }
    if (contentDigest(bytes) !== digest) {
      throw new PatentCaseProtocolError('CONTENT_CORRUPT', `案件对象 ${digest} 的字节摘要不匹配`)
    }
    return { matterId, digest, byteLength: bytes.byteLength, bytes }
  }

  /**
   * Rebuild the device-local SQLite index from one anchored case package.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Freshly derived index snapshot, source digest, and indexed capability set.
   */
  async rebuildCaseIndex(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseIndexSnapshot> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, 'read')
    const lock = await CaseIndexRebuildLock.acquire(this.config.deviceRoot, matterId)
    try {
      const observed = await this.openPackageStore(anchored)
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
   * @param invocation - Trusted invocation of the access site.
   * @returns Cached derived snapshot for the same capability set, or `undefined` when absent or stale.
   */
  async readCaseIndex(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseIndexSnapshot | undefined> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, 'read')
    return this.catalog.read(anchored, matterId, options.capabilities ?? [])
  }

  /**
   * Read package file, byte, and protocol-visible content-reference totals without changing files.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities whose projection determines content references.
   * @param invocation - Trusted invocation of the access site.
   * @returns Storage totals derived from one exact package snapshot and projection.
   */
  async readCaseStorageStats(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseStorageStats> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'read')
    const observed = await pkg.readObservation(options)
    return summarizeCaseStorage(observed.snapshot, observed.projection)
  }

  /**
   * Read the exact maintenance classification of package objects and local recovery copies.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param options - Required capabilities for protocol-visible history references.
   * @param invocation - Trusted invocation of the access site.
   * @returns Object states, protections, reservation counts, and recovery entries without writing.
   */
  async readCaseMaintenance(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseMaintenancePreview> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'read')
    const observed = await pkg.readObservation(options)
    return summarizeCaseMaintenance(
      observed.snapshot,
      observed.projection,
      await this.reservations.list(matterId),
      await this.quarantine.list(matterId),
      await this.journal.listResults(),
    )
  }

  /**
   * Retain explicitly selected unreferenced objects in device-local recovery storage.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param input - Untrusted exact digest list.
   * @param options - Required capabilities for protocol-visible history references.
   * @param invocation - Trusted invocation of the access site.
   * @returns New or existing local recovery entries while the package remains unchanged.
   */
  async quarantineCaseObjects(
    workspaceRoot: string,
    matterId: MatterId,
    input: unknown,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<QuarantineCaseObjectsResult> {
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), matterId)
    const digests = validateCaseObjectDigests(input)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'write')
    return this.withCaseWriteLock(matterId, async () => {
      await this.assertPrimaryResolved(pkg)
      const observed = await pkg.readObservation(options)
      return quarantineUnreferencedObjects(
        observed.snapshot,
        observed.projection,
        await this.reservations.list(matterId),
        this.quarantine,
        digests,
        await this.journal.listResults(),
      )
    })
  }

  /**
   * Publish explicit immutable clearing history before removing exact case-package objects.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation identity and trusted actor.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param input - Untrusted clearing identity, exact objects, reason, and effective time.
   * @param options - Required capabilities for protocol-visible history references.
   * @returns Clearing record identity, new recovery entries, and exact removals from this call.
   */
  async clearCaseObjects(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions,
  ): Promise<ClearCaseObjectsResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    const request = validateClearCaseObjectsRequest(input)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      await this.assertPrimaryResolved(pkg)
      const observed = await pkg.readObservation(options)
      return clearExactCaseObjects(
        pkg,
        observed.snapshot,
        observed.projection,
        await this.reservations.list(intent.matterId),
        this.quarantine,
        intent,
        request,
        await this.journal.listResults(),
      )
    })
  }

  /**
   * List every immutable bootstrap record and this device's primary selection.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Valid bootstraps with source metadata and the local selection state.
   */
  async listCaseBootstraps(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseBootstrapListing> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'read')
    const projection = await pkg.readProjection(options)
    return listValidBootstraps(matterId, projection, await this.bootstraps.read(matterId))
  }

  /**
   * Record the user's primary initialization record on this device without changing the package.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param bootstrapId - Exact digest of one valid bootstrap record in the package.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Selected bootstrap identity and whether the binding already existed.
   */
  async selectPrimaryBootstrap(
    workspaceRoot: string,
    matterId: MatterId,
    bootstrapId: Digest,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<SelectPrimaryBootstrapResult> {
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), matterId)
    if (!/^sha256:[0-9a-f]{64}$/.test(bootstrapId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '主初始化记录编号必须是有效的 sha256 摘要')
    }
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'read')
    const projection = await pkg.readProjection(options)
    const state = projection.records.find(item => item.id === bootstrapId)
    if (state === undefined) {
      throw new PatentCaseProtocolError('REFERENCE_MISSING', `案件包中不存在初始化记录 ${bootstrapId}`)
    }
    if (state.status === 'unsupported') {
      throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', state.message)
    }
    if (state.status === 'invalid') {
      throw new PatentCaseProtocolError(state.code, state.message)
    }
    if (state.record.kind !== 'case.bootstrap' || state.record.body.matterId !== matterId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `记录 ${bootstrapId} 不是本案件的有效初始化记录`)
    }
    const status = await this.bootstraps.select(matterId, bootstrapId)
    return { matterId, bootstrapId, status }
  }

  /**
   * Remove only device-local staging files whose kernel lease proves no writer remains active.
   * @param invocation - Trusted invocation of the access site.
   * @returns Counts for removed, active, and unrecognized staging entries.
   */
  async cleanupCaseStaging(invocation: RemoteInvocation | undefined): Promise<CaseStagingCleanupResult> {
    await this.authorize(invocation, 'write', null, null)
    return cleanupLocalCaseStaging(this.config.deviceRoot)
  }

  /**
   * Export one anchored case package as a complete, independently verifiable backup.
   * @param workspaceRoot - Configured local workspace root containing the anchored package.
   * @param matterId - Stable matter identity.
   * @param destinationDirectory - New backup directory within a configured export root; existing paths are never overwritten.
   * @param invocation - Trusted invocation of the access site.
   * @returns Backup root and manifest written last.
   */
  async exportCasePackage(
    workspaceRoot: string,
    matterId: MatterId,
    destinationDirectory: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseBackupExportResult> {
    await this.authorize(invocation, 'export', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const destination = authorizeExportDestination(this.config, destinationDirectory)
    const anchored = await this.anchors.bind(matterId, authorized, 'read')
    const pkg = this.openPackageStore(anchored).open(matterId)
    return exportCaseBackup(
      await pkg.read(),
      pkg.root,
      destination,
      this.config.workspaces.map(workspace => join(workspace, '_patent-case')),
    )
  }

  /**
   * Verify a complete case backup without modifying it or any active case.
   * @param backupRoot - Backup directory containing `manifest.json` and `package/`.
   * @param invocation - Trusted invocation of the access site.
   * @returns Verified backup manifest.
   */
  async verifyCaseBackup(
    backupRoot: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseBackupManifest> {
    await this.authorize(invocation, 'read', null, null)
    return (await verifyCaseBackupDirectory(backupRoot, this.config)).manifest
  }

  /**
   * Inspect a complete exchange package without changing any active or isolated case.
   * @param exchangeRoot - Exchange directory containing `manifest.json` and `package/`.
   * @param options - Record capabilities used to project the observed package.
   * @param invocation - Trusted invocation of the access site.
   * @returns Verified manifest, source digest, and projection.
   */
  async inspectCaseExchange(
    exchangeRoot: string,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseExchangeInspection> {
    await this.authorize(invocation, 'read', null, null)
    return inspectVerifiedExchange(exchangeRoot, options)
  }

  /**
   * Export a complete exchange or isolated review copy to a new directory.
   * @param exchangeRoot - Exchange or pending-review directory to verify before copying.
   * @param destinationDirectory - New directory within a configured export root receiving the package; it must not exist.
   * @param invocation - Trusted invocation of the access site.
   * @returns New export root and manifest.
   */
  async exportCaseExchange(
    exchangeRoot: string,
    destinationDirectory: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseBackupExportResult> {
    await this.authorize(invocation, 'export', null, null)
    const destination = authorizeExportDestination(this.config, destinationDirectory)
    return exportVerifiedExchange(
      exchangeRoot,
      destination,
      this.config.workspaces.map(workspace => join(workspace, '_patent-case')),
    )
  }

  /**
   * Receive a complete exchange under its original MatterId or isolate a same-Matter conflict.
   * @param exchangeRoot - Complete exchange directory to verify and receive.
   * @param workspaceRoot - Authorized workspace receiving the active case or pending review.
   * @param options - Record capabilities supported by the receiving host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Activated, identical-existing, or isolated pending-review outcome.
   */
  async receiveCaseExchange(
    exchangeRoot: string,
    workspaceRoot: string,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseExchangeReceivedResult | CaseExchangeQuarantinedResult> {
    const normalized = normalizeWorkspacePath(workspaceRoot)
    const authorized = this.authorizedWorkspace(normalized)
    const initial = await verifyCaseBackupDirectory(exchangeRoot, this.config)
    await this.authorize(invocation, 'write', authorized, initial.manifest.matterId)
    return receiveVerifiedExchange(exchangeRoot, authorized, {
      deviceRoot: this.config.deviceRoot,
      anchors: this.anchors,
      limits: this.config,
    }, options)
  }

  /**
   * Explicitly create a distinct independent case from a complete exchange or review copy.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host context for the fresh MatterId and local operation identity.
   * @param exchangeRoot - Complete exchange or pending-review directory to copy.
   * @param workspaceRoot - Authorized workspace receiving the new active case.
   * @param options - Record capabilities supported by the receiving host.
   * @returns New matter, original source identity and version, workspace, and bootstrap digest.
   */
  async createIndependentCaseFromExchange(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    exchangeRoot: string,
    workspaceRoot: string,
    options: CasePackageReadOptions = {},
  ): Promise<CreateIndependentCaseFromExchangeResult> {
    const intent = this.intentFor(context)
    const normalized = normalizeWorkspacePath(workspaceRoot)
    const authorized = this.authorizedWorkspace(normalized)
    await this.authorize(invocation, 'write', authorized, intent.matterId)
    return createIndependentExchangeCase(
      exchangeRoot,
      authorized,
      {
        matterId: intent.matterId,
        operationId: intent.operationId,
        producer: {
          kind: 'service',
          id: 'patent-case.exchange',
          version: '1',
          actorName: await this.journal.actorName(),
          actorId: intent.principal.actorId,
          deviceId: intent.principal.deviceId,
        },
      },
      { deviceRoot: this.config.deviceRoot, anchors: this.anchors, limits: this.config },
      options,
    )
  }

  /**
   * Restore a verified backup into a new isolated directory under an authorized workspace.
   * @param backupRoot - Complete backup directory to verify and copy.
   * @param workspaceRoot - Configured local workspace receiving `_patent-case/restores/...`.
   * @param invocation - Trusted invocation of the access site.
   * @returns Matter identity, source digest, and isolated restore directory.
   */
  async restoreCasePackageBackup(
    backupRoot: string,
    workspaceRoot: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseBackupRestoreResult> {
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), null)
    return restoreCaseBackup(backupRoot, this.authorizedWorkspace(workspaceRoot), undefined, this.config)
  }

  /**
   * Activate a verified backup as this device's immutable case package and workspace anchor.
   * @param backupRoot - Complete backup or isolated restore directory to verify under lock.
   * @param workspaceRoot - Authorized workspace receiving the active package and local anchor.
   * @param invocation - Trusted invocation of the access site.
   * @returns Activated or already-active matter identity, workspace, and verified source digest.
   */
  async activateCasePackageBackup(
    backupRoot: string,
    workspaceRoot: string,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseBackupActivationResult> {
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), null)
    return activateBackupPackage(backupRoot, this.authorizedWorkspace(workspaceRoot), {
      deviceRoot: this.config.deviceRoot,
      anchors: this.anchors,
      limits: this.config,
    })
  }

  /**
   * Materialize one committed revision into a new readable file and record its local binding.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context whose project must own the materialized resource.
   * @param workspaceRoot - Configured local workspace root receiving the readable file.
   * @param input - Revision identity and workspace-relative destination path.
   * @param options - Required record capabilities understood by this host.
   * @returns New or already existing binding for the exact readable file.
   */
  async materializeCaseRevision(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<MaterializeCaseRevisionResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    const request: MaterializeCaseRevisionRequest = validateMaterializeCaseRevisionRequest(input)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, intent.matterId, 'write')
    await this.assertPrimaryResolved(pkg)
    const observed = await pkg.readObservation(options)
    const source = resolveMaterializableRevision(observed.snapshot, observed.projection, request.resourceId, request.revisionId)
    const resource = observed.projection.resources.find(item => item.resourceId === request.resourceId)
    const resourceProjectId = resource?.scope === 'project' ? resource.projectId : null
    if (resource === undefined || resourceProjectId !== intent.projectId) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '物化操作上下文与资源所属案件项目不一致')
    }
    return this.withCaseWriteLock(intent.matterId, () => this.materializations.materialize(
      authorized,
      source,
      request,
      intent.operationId,
    ))
  }

  /**
   * Coordinate missing local readable-file bindings with the current workspace.
   * @param invocation - Trusted invocation of the access site.
   * @param workspaceRoot - Configured local workspace root containing the readable files.
   * @param matterId - Matter whose local bindings are coordinated.
   * @param options - Required record capabilities understood by this host.
   * @returns Established continuations, observed deletions, pending decisions, and the current view.
   */
  async reconcileCaseMaterializations(
    invocation: RemoteInvocation | undefined,
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseMaterializationReconciliation> {
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'write')
    await this.assertPrimaryResolved(pkg)
    return this.withCaseWriteLock(matterId, async () => {
      const projection = await pkg.readProjection(options)
      return this.materializations.reconcile(authorized, matterId, projection)
    })
  }

  /**
   * Enumerate provider-reported unresolved conflicts and classify them against current local bindings.
   * @param invocation - Trusted invocation of the access site.
   * @param workspaceRoot - Authorized workspace whose readable files and package are inspected.
   * @param matterId - Matter whose local bindings and derived views are checked.
   * @param fileSystem - Host-only transfer adapter that owns conflict enumeration.
   * @param extraOriginalRelativePaths - Additional exact paths, such as package entries, to inspect.
   * @returns Provider-confirmed observations and deterministic dispositions; no package or binding is changed.
   */
  async readCaseFileConflicts(
    invocation: RemoteInvocation | undefined,
    workspaceRoot: string,
    matterId: MatterId,
    fileSystem: CaseFileConflictFileSystem,
    extraOriginalRelativePaths: readonly string[] = [],
  ): Promise<CaseFileConflictReconciliation> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    await this.anchoredPackage(authorized, matterId, 'write', fileSystem)
    if (!Array.isArray(extraOriginalRelativePaths)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '额外冲突检查路径必须是数组')
    }
    const extras = extraOriginalRelativePaths.map(normalizeCaseFileConflictPath)
    return this.withCaseWriteLock(matterId, async () => {
      const bindings = await this.materializations.listWorkspaceBindings(authorized, matterId)
      const paths = [...new Set([
        ...DEFAULT_REBUILDABLE_CASE_VIEWS,
        ...bindings.map(binding => binding.relativePath),
        ...extras,
      ])].sort((left, right) => left.localeCompare(right))
      const conflicts = await fileSystem.listFileConflicts(paths)
      return {
        matterId,
        workspaceRoot: authorized,
        dispositions: classifyCaseFileConflicts({ matterId, bindings, conflicts }),
      }
    })
  }

  /**
   * Capture one provider-confirmed conflict source as an external candidate without changing its binding.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context declaring the bound revision as a base.
   * @param workspaceRoot - Authorized workspace containing the conflicting readable file.
   * @param fileSystem - Host-only transfer adapter that enumerated and can read the conflict source.
   * @param input - Candidate identity and one fresh provider-confirmed conflict observation.
   * @param options - Required record capabilities understood by this host.
   * @returns Unchanged, recorded, or replayed external candidate evidence.
   */
  async captureCaseFileConflict(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    fileSystem: CaseFileConflictFileSystem,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CaptureCaseExternalChangeResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    const request = validateCaptureCaseFileConflictRequest(input)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, intent.matterId, 'write', fileSystem)
    return this.withCaseWriteLock(intent.matterId, async () => {
      const replayed = await this.readReplayedExternalCapture(intent, pkg, request.candidateId, options)
      if (replayed !== undefined) return replayed
      await this.assertPrimaryResolved(pkg)
      const bindings = await this.materializations.listWorkspaceBindings(authorized, intent.matterId)
      const reported = await fileSystem.listFileConflicts([request.observation.originalRelativePath])
      const matched = reported.find(item => item.originalRelativePath === request.observation.originalRelativePath
        && sameCaseFileConflictSource(item.observed, request.observation.observed))
      if (matched === undefined) {
        throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '该副本不是提供程序当前报告的未解决冲突')
      }
      const disposition = classifyCaseFileConflicts({
        matterId: intent.matterId,
        bindings,
        conflicts: [matched],
      })[0]
      if (disposition?.kind !== 'external-candidate') {
        if (disposition?.kind === 'unconfirmed') {
          throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '冲突副本的原路径没有唯一物化绑定')
        }
        throw new PatentCaseProtocolError('RECORD_INVALID', '可重建视图或案件包内部条目不能登记为外部候选')
      }
      if (!intent.baseRevisions.some(ref => ref.resourceId === disposition.resourceId
        && ref.revisionId === disposition.revisionId)) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '外部修改候选的操作意图必须声明绑定的资源和版本')
      }
      const binding = await this.materializations.findBinding(
        authorized,
        intent.matterId,
        disposition.resourceId,
        disposition.revisionId,
        disposition.originalRelativePath,
      )
      /* v8 ignore next 3 -- Classification and binding lookup use the same immutable bindings under the Matter lock. */
      if (binding === undefined) {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', '尚未建立该资源版本的物化绑定')
      }
      const bytes = await fileSystem.readFileConflict(disposition.observed)
      const digest = contentDigest(bytes)
      return this.recordExternalCapture(
        intent,
        pkg,
        binding,
        request.candidateId,
        digest === binding.snapshotDigest ? { state: 'unchanged' } : { state: 'modified', bytes, digest },
        'provider-conflict-copy',
        '同步冲突副本',
      )
    })
  }

  /**
   * Copy explicitly selected conflict-origin package anomalies into device-local quarantine.
   * @param invocation - Trusted invocation of the access site.
   * @param workspaceRoot - Authorized workspace containing the shared case package.
   * @param matterId - Matter owning the anomaly bytes.
   * @param fileSystem - Host-only transfer adapter that owns the selected conflict sources.
   * @param input - Nonempty unique conflict observations reported for this package tree.
   * @returns Immutable local recovery copies; the shared package is never changed.
   */
  async quarantineCaseFileConflictAnomalies(
    invocation: RemoteInvocation | undefined,
    workspaceRoot: string,
    matterId: MatterId,
    fileSystem: CaseFileConflictFileSystem,
    input: unknown,
  ): Promise<QuarantineCaseFileConflictAnomaliesResult> {
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), matterId)
    if (!Array.isArray(input) || input.length === 0) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '隔离异常条目必须提供非空的选择列表')
    }
    const selected = input.map(validateCaseFileConflictObservation)
    const keys = selected.map(conflictObservationKey)
    if (new Set(keys).size !== keys.length) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '隔离异常条目不能重复选择同一冲突来源')
    }
    const authorized = this.authorizedWorkspace(workspaceRoot)
    await this.anchoredPackage(authorized, matterId, 'write', fileSystem)
    return this.withCaseWriteLock(matterId, async () => {
      const bindings = await this.materializations.listWorkspaceBindings(authorized, matterId)
      const originals = [...new Set(selected.map(item => item.originalRelativePath))]
      const reported = await fileSystem.listFileConflicts(originals)
      const reportedKeys = new Set(reported.map(conflictObservationKey))
      if (keys.some(key => !reportedKeys.has(key))) {
        throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '隔离选择包含提供程序当前未报告的冲突来源')
      }
      const dispositions = classifyCaseFileConflicts({ matterId, bindings, conflicts: selected })
      const quarantined = []
      for (const disposition of dispositions) {
        if (disposition.kind !== 'package-anomaly') {
          throw new PatentCaseProtocolError('RECORD_INVALID', '只有案件包内部的冲突异常条目可以进入隔离区')
        }
        const bytes = await fileSystem.readFileConflict(disposition.observed)
        const digest = contentDigest(bytes)
        const stored = await this.quarantine.put(matterId, digest, bytes)
        quarantined.push({
          originalRelativePath: disposition.originalRelativePath,
          observed: disposition.observed,
          digest,
          status: stored.status,
        })
      }
      return { matterId, quarantined }
    })
  }

  /**
   * Capture a modified readable file as a candidate based on its bound revision.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context declaring the bound revision as a base.
   * @param workspaceRoot - Configured local workspace root containing the readable file.
   * @param input - Candidate identity and the bound readable path.
   * @param options - Required record capabilities understood by this host.
   * @returns Unchanged, recorded, or replayed external candidate evidence.
   */
  async captureCaseExternalChange(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<CaptureCaseExternalChangeResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    const request: CaptureCaseExternalChangeRequest = validateCaptureCaseExternalChangeRequest(input)
    if (!intent.baseRevisions.some(ref => ref.resourceId === request.resourceId && ref.revisionId === request.revisionId)) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '外部修改候选的操作意图必须声明绑定的资源和版本')
    }
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, intent.matterId, 'write')
    return this.withCaseWriteLock(intent.matterId, async () => {
      const replayed = await this.readReplayedExternalCapture(intent, pkg, request.candidateId, options)
      if (replayed !== undefined) return replayed
      await this.assertPrimaryResolved(pkg)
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
      const observed = await this.materializations.readCaptureSource(binding, request.observedRelativePath ?? request.relativePath)
      if (observed.state === 'missing') {
        throw new PatentCaseProtocolError('REFERENCE_MISSING', request.observedRelativePath === undefined ? '已绑定文件已不存在，不能登记外部修改' : '登记的同步冲突副本已不存在，不能登记外部候选')
      }
      if (observed.state === 'unreadable') {
        throw new PatentCaseProtocolError('SERVICE_UNAVAILABLE', request.observedRelativePath === undefined ? '已绑定文件当前不可读取' : '登记的同步冲突副本当前不可读取')
      }
      return this.recordExternalCapture(
        intent,
        pkg,
        binding,
        request.candidateId,
        observed,
        request.observedRelativePath === undefined ? 'materialized-file' : 'provider-conflict-copy',
        request.observedRelativePath === undefined ? '本机外部修改' : '同步冲突副本',
      )
    })
  }

  /**
   * Read committed resource heads and their readable-file materialization state.
   * @param workspaceRoot - Configured local workspace root containing the readable files.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @param invocation - Trusted invocation of the access site.
   * @returns Pending, materialized, modified, missing, or unreadable views.
   */
  async readCaseMaterializations(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions,
    invocation: RemoteInvocation | undefined,
  ): Promise<CaseMaterializationView> {
    await this.authorize(invocation, 'read', normalizeWorkspacePath(workspaceRoot), matterId)
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const pkg = await this.anchoredPackage(authorized, matterId, 'read')
    const projection = await pkg.readProjection(options)
    return this.materializations.view(authorized, matterId, projection)
  }

  /**
   * Verify a candidate or ready commit exists in its case package before recording the operation result.
   * @param invocation - Trusted invocation of the access site.
   * @param context - Host-minted operation context.
   * @param workspaceRoot - Configured local workspace root.
   * @param result - Candidate or commit record reference.
   * @param options - Required record capabilities understood by this host.
   * @returns Recorded or replayed result status.
   */
  async recordCaseOperationResult(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    result: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<RecordedOperationResult> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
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

  private async readReplayedExternalCapture(
    intent: OperationIntent,
    pkg: LocalCasePackage,
    candidateId: CandidateId,
    options: CasePackageReadOptions,
  ): Promise<CaptureCaseExternalChangeResult | undefined> {
    const existingResult = await this.journal.readResult(intent)
    if (existingResult === undefined) return undefined
    if (existingResult.kind !== 'candidate') {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定非候选项的外部结果')
    }
    const projection = await pkg.readProjection(options)
    const state = projection.records.find(item => item.id === existingResult.recordId)
    if (state?.status !== 'valid' || state.record.kind !== 'case.candidate'
      || state.record.body.operationId !== intent.operationId) {
      throw new PatentCaseProtocolError('OPERATION_OUTCOME_UNKNOWN', '操作结果的候选记录无法从案件包核验')
    }
    if (state.record.body.candidateId !== candidateId) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该操作已绑定另一外部修改候选')
    }
    return { status: 'replayed', candidateId, recordId: existingResult.recordId }
  }

  private candidateDraftMatches(
    record: Extract<ReturnType<typeof validateRecord>, { readonly kind: 'case.candidate' }>,
    draft: CaseCandidateDraft,
  ): boolean {
    const containsAll = (stored: readonly string[], requested: readonly string[]): boolean => {
      const values = new Set(stored)
      return requested.every(value => values.has(value))
    }
    const targets = record.body.targets.map(target => `${target.resourceId}\u0000${target.baseRevisionId ?? ''}`)
    return (draft.candidateId === undefined || record.body.candidateId === draft.candidateId)
      && canonicalizeJson(record.producer) === canonicalizeJson(draft.producer)
      && (draft.targets === undefined
        || (draft.targets.length === targets.length
          && containsAll(targets, draft.targets.map(target => `${target.resourceId}\u0000${target.baseRevisionId ?? ''}`))))
      && containsAll(record.body.artifactDigests, draft.artifactDigests)
      && containsAll(record.body.domainRecordIds, draft.domainRecordIds)
      && containsAll(record.body.inputRefs, draft.inputRefs)
  }

  private async recordExternalCapture(
    intent: OperationIntent,
    pkg: LocalCasePackage,
    binding: MaterializationBinding,
    candidateId: CandidateId,
    observed: CaptureObservation,
    producerId: string,
    actorName: string,
  ): Promise<CaptureCaseExternalChangeResult> {
    if (observed.state === 'unchanged') return { status: 'unchanged', candidateId }
    const object = await pkg.putObject(observed.bytes)
    const candidate = {
      schemaVersion: 1,
      kind: 'case.candidate',
      createdAt: binding.materializedAt,
      producer: {
        kind: 'external',
        id: producerId,
        actorName,
        actorId: intent.principal.actorId,
        deviceId: intent.principal.deviceId,
      },
      body: {
        candidateId,
        operationId: intent.operationId,
        targets: [{ resourceId: binding.resourceId, baseRevisionId: binding.revisionId }],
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
      candidateId,
      recordId: written.digest,
      observedDigest: observed.digest,
    }
  }

  private authorizedWorkspace(workspaceRoot: string): string {
    return authorizeWorkspace(this.config, workspaceRoot)
  }

  private async anchoredPackage(
    workspaceRoot: string,
    matterId: MatterId,
    mode: 'read' | 'write',
    fileSystem?: CasePackageFileSystem,
  ): Promise<LocalCasePackage> {
    const authorized = this.authorizedWorkspace(workspaceRoot)
    const anchored = await this.anchors.bind(matterId, authorized, mode === 'read' ? 'read' : 'require')
    return this.openPackageStore(anchored, fileSystem).open(matterId)
  }

  private async assertPrimaryResolved(pkg: LocalCasePackage): Promise<void> {
    const bootstraps = await pkg.readValidBootstrapIds()
    const selected = await this.bootstraps.read(pkg.matterId)
    if (bootstraps.length > 1 && selected === undefined) {
      throw new PatentCaseProtocolError(
        'WORKSPACE_CONFLICT',
        `案件包包含 ${bootstraps.length} 份初始化记录，需先由用户选择主初始化记录`,
      )
    }
    if (selected !== undefined && !bootstraps.includes(selected)) {
      throw new PatentCaseProtocolError(
        'WORKSPACE_CONFLICT',
        `本机选择的主初始化记录 ${selected} 不在案件包中`,
      )
    }
  }

  private async authorizedWriteIntent(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
  ): Promise<OperationIntent> {
    const intent = this.intentFor(context)
    await this.authorize(invocation, 'write', normalizeWorkspacePath(workspaceRoot), intent.matterId)
    return intent
  }

  private async prepareRecordWrite(
    invocation: RemoteInvocation | undefined,
    context: unknown,
    workspaceRoot: string,
    input: unknown,
  ): Promise<{ readonly intent: OperationIntent; readonly record: CaseRecord }> {
    const intent = await this.authorizedWriteIntent(invocation, context, workspaceRoot)
    return { intent, record: validateRecord(input) }
  }

  private async withCaseWriteLock<T>(matterId: MatterId, operation: () => Promise<T>): Promise<T> {
    const transaction = this.caseWriteTransaction.getStore()
    if (transaction?.active === true && transaction.matterId === matterId) return operation()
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
