/**
 * Patent-case protocol, device-local operation journal, and authorized immutable
 * case-package storage for official hosts: canonical records, exact digests,
 * deterministic projection, and unforgeable host operation contexts.
 * @module @deepseek-ai/dsh-patent-case
 */

import { Context, Service } from '@deepseek-ai/cordis'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import z from '@deepseek-ai/schemastery'
import { ensureInvocationAccessor, type CaseAccessAuthorizer, type CaseAccessCapability } from './access.ts'
import type {
  CaseBackupActivationResult,
  CaseBackupExportResult,
  CaseBackupManifest,
  CaseBackupRestoreResult,
} from './case-backup.ts'
import type {
  CaseExchangeInspection,
  CaseExchangeQuarantinedResult,
  CaseExchangeReceivedResult,
  CreateIndependentCaseFromExchangeResult,
} from './case-exchange.ts'
import type {
  CaseBootstrapListing,
  SelectPrimaryBootstrapResult,
} from './bootstrap-selection.ts'
import type { CaseStorageStats } from './case-storage.ts'
import type {
  CaseMaintenancePreview,
  ClearCaseObjectsResult,
  QuarantineCaseObjectsResult,
} from './case-maintenance.ts'
import type { CaseStagingCleanupResult } from './case-staging.ts'
import type { CaseObjectContent, CaseRevisionContent, CaseRevisionSummary } from './case-query.ts'
import { canonicalDigest, canonicalizeJson, contentDigest, parseCaseJson } from './canonical-json.ts'
import { Config, authorizeWorkspace, resolvePatentCaseConfig, type ResolvedConfig } from './config.ts'
import { newEntityId } from './identifiers.ts'
import {
  resolveOperationIntent,
  validateOperationIntent,
} from './operation-intent.ts'
import { projectPatentCase } from './projection.ts'
import { evaluateRestrictions } from './restrictions.ts'
import { attachCaseRuntime, PatentCaseRuntime } from './runtime.ts'
import type { CaseIndexSnapshot } from './local-case-catalog.ts'
import type { CasePackageReadOptions } from './local-case-store.ts'
import type {
  CaptureCaseExternalChangeResult,
  CaseMaterializationReconciliation,
  CaseMaterializationView,
  MaterializeCaseRevisionResult,
} from './materialization.ts'
import type {
  CaseRecord,
  Digest,
  EntityIdByKind,
  MatterId,
  OperationIntent,
  OperationResolution,
  OperationResultRef,
  OperationStarted,
  PatentCaseEntityKind,
  PatentCaseProjection,
  PatentCaseProjectionInput,
  ResourceId,
  RestrictionEvaluation,
  RestrictionRequest,
  RevisionId,
} from './types.ts'
import { validateRecord } from './validate.ts'
import {
  WorkspaceModeRuntime,
  type CaseWorkspaceMode,
  type WorkspaceModeBinding,
} from './workspace-mode.ts'

export { PatentCaseProtocolError } from './error.ts'
export type { PatentCaseProtocolErrorCode } from './error.ts'
export type { Config, ResolvedConfig } from './config.ts'
export type { CaseWorkspaceMode, WorkspaceModeBinding } from './workspace-mode.ts'
export type * from './types.ts'
export type { CaseAccessAuthorizer, CaseAccessCapability, CaseAccessRequest } from './access.ts'
export type {
  CaseObjectContent,
  CaseRevisionContent,
  CaseRevisionSummary,
  CaseProjectionIndex,
  CaseRecordOfKind,
  CaseRevisionRecord,
  ProjectionRecordOfKind,
  ValidRecordOfKind,
} from './case-query.ts'
export type { CaseCandidateDraft, CaseCandidateResult, CaseHostWriter } from './host-writer.ts'
export type { CasePackageReadOptions, CasePackageWriteResult } from './local-case-store.ts'
export type { CaseIndexResource, CaseIndexSnapshot } from './local-case-catalog.ts'
export type {
  CaseBackupActivationResult,
  CaseBackupExportResult,
  CaseBackupFile,
  CaseBackupManifest,
  CaseBackupRestoreResult,
} from './case-backup.ts'
export type {
  CaseExchangeIndependentOrigin,
  CaseExchangeInspection,
  CaseExchangeQuarantinedResult,
  CaseExchangeReceivedResult,
  CreateIndependentCaseFromExchangeResult,
  ReceiveCaseExchangeResult,
} from './case-exchange.ts'
export type {
  CaseBootstrapListing,
  CaseBootstrapSummary,
  SelectPrimaryBootstrapResult,
} from './bootstrap-selection.ts'
export type {
  CaseStorageByteCounts,
  CaseStorageFileCounts,
  CaseStorageObjectCounts,
  CaseStorageRecordCounts,
  CaseStorageStats,
} from './case-storage.ts'
export type {
  CaseMaintenanceObject,
  CaseMaintenancePreview,
  CaseMaintenanceProtection,
  CaseMaintenanceRecovery,
  CaseQuarantineWriteResult,
  ClearCaseObjectsRequest,
  ClearCaseObjectsResult,
  QuarantineCaseObjectsResult,
} from './case-maintenance.ts'
export type { CaseStagingCleanupResult } from './case-staging.ts'
export type {
  CaptureCaseExternalChangeRequest,
  CaptureCaseExternalChangeResult,
  CaseMaterializationReconciliation,
  CaseMaterializationView,
  MaterializationContinuation,
  MaterializationContinuationSource,
  MaterializationFileIdentity,
  MaterializationBinding,
  MaterializationBindingState,
  MaterializationBindingView,
  MaterializationExternalChange,
  MaterializationHeadView,
  MaterializationPendingConfirmation,
  MaterializationPendingReason,
  MaterializeCaseRevisionRequest,
  MaterializeCaseRevisionResult,
} from './materialization.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    patentCase: PatentCase
  }
}

/**
 * Host service exposing the case protocol, device-local operation journal, and
 * authorized case-package queries at `ctx.patentCase`. Immutable package writes
 * stay behind the host-only {@link CaseHostWriter} capability.
 */
export default class PatentCase extends Service {
  static Config: z<Partial<Config>, Config> = Config

  /** Resolved device-local configuration. */
  readonly config: ResolvedConfig

  private readonly runtime: PatentCaseRuntime
  private readonly workspaceModes: WorkspaceModeRuntime

  constructor(ctx: Context, config: Config = { workspaces: [] }) {
    super(ctx, 'patentCase')
    ensureInvocationAccessor(ctx)
    this.config = resolvePatentCaseConfig(config)
    this.runtime = new PatentCaseRuntime(this.config)
    this.workspaceModes = new WorkspaceModeRuntime(
      this.config,
      (invocation, capability, workspaceRoot) => this.runtime.authorize(invocation, capability, workspaceRoot, null),
    )
    attachCaseRuntime(this, this.runtime)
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
   * Read the durable case storage mode selected for one authorized workspace.
   * @param workspaceRoot - Configured local workspace root.
   * @returns `legacy` until this device records an explicit managed-mode confirmation.
   */
  async readWorkspaceMode(workspaceRoot: string): Promise<CaseWorkspaceMode> {
    return this.workspaceModes.read(workspaceRoot, this.ctx.invocation)
  }

  /**
   * Record this device's explicit confirmation to use managed-local storage for one workspace.
   * @param workspaceRoot - Configured local workspace root.
   * @returns Durable managed-local binding shared by official hosts using the same device root.
   */
  async activateManagedLocalWorkspace(workspaceRoot: string): Promise<WorkspaceModeBinding> {
    return this.workspaceModes.activateManagedLocal(workspaceRoot, this.ctx.invocation)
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
   * Register one per-case authorizer used for non-owner remote callers.
   * @param authorizer - Callback returning whether one principal may use a case.
   * @returns Disposer removing the authorizer.
   */
  registerAccessAuthorizer(authorizer: CaseAccessAuthorizer): () => void {
    return this.runtime.registerAccessAuthorizer(authorizer)
  }

  /**
   * Require the current caller to hold one capability for an authorized case workspace.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param capability - Read or write capability required by the caller.
   */
  async assertCaseAccess(
    workspaceRoot: string,
    matterId: MatterId,
    capability: CaseAccessCapability,
  ): Promise<void> {
    const authorized = authorizeWorkspace(this.config, workspaceRoot)
    await this.runtime.authorize(this.ctx.invocation, capability, authorized, matterId)
  }

  /**
   * Persist or replay one immutable operation intent and mint its host context.
   * @param request - Untrusted operation fields without a caller-supplied principal.
   * @returns Unforgeable context plus whether this call started or replayed the intent.
   */
  async beginOperation(request: unknown): Promise<OperationStarted> {
    return this.runtime.beginOperation(request, this.ctx.invocation)
  }

  /**
   * Read the persisted candidate or commit result for a host-minted context.
   * @param context - Context minted by this service instance.
   * @returns The stored result reference, or `undefined` while computation has not produced one.
   */
  async readOperationResult(context: unknown): Promise<OperationResultRef | undefined> {
    return this.runtime.readOperationResult(context, this.ctx.invocation)
  }

  /**
   * List case packages visible to the caller in one authorized workspace.
   * @param workspaceRoot - Configured local workspace root containing `_patent-case/packages`.
   * @returns Stable matter identities visible in this workspace.
   */
  async listAuthorizedCases(workspaceRoot: string): Promise<readonly MatterId[]> {
    return this.runtime.listAuthorizedCases(workspaceRoot, this.ctx.invocation)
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
    return this.runtime.readCaseProjection(workspaceRoot, matterId, options, this.ctx.invocation)
  }

  /**
   * List valid revisions of one resource with their commit and content status.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param resourceId - Resource whose revisions are requested.
   * @param options - Required record capabilities understood by this host.
   * @returns Valid revisions sorted by stable revision identity.
   */
  async listCaseRevisions(
    workspaceRoot: string,
    matterId: MatterId,
    resourceId: ResourceId,
    options: CasePackageReadOptions = {},
  ): Promise<readonly CaseRevisionSummary[]> {
    return this.runtime.listCaseRevisions(workspaceRoot, matterId, resourceId, options, this.ctx.invocation)
  }

  /**
   * Read exact bytes and metadata for one revision included in a ready commit.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param resourceId - Resource that owns the revision.
   * @param revisionId - Exact revision to read.
   * @param options - Required record capabilities understood by this host.
   * @returns Verified revision bytes and metadata.
   */
  async readCaseRevision(
    workspaceRoot: string,
    matterId: MatterId,
    resourceId: ResourceId,
    revisionId: RevisionId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseRevisionContent> {
    return this.runtime.readCaseRevision(workspaceRoot, matterId, resourceId, revisionId, options, this.ctx.invocation)
  }

  /**
   * Read exact immutable object bytes by content digest.
   * @param workspaceRoot - Configured local workspace root.
   * @param matterId - Stable matter identity.
   * @param digest - Exact `sha256:<64 hex>` object digest.
   * @param options - Required record capabilities understood by this host.
   * @returns Verified object bytes and byte length.
   */
  async readCaseObject(
    workspaceRoot: string,
    matterId: MatterId,
    digest: Digest,
    options: CasePackageReadOptions = {},
  ): Promise<CaseObjectContent> {
    return this.runtime.readCaseObject(workspaceRoot, matterId, digest, options, this.ctx.invocation)
  }

  /**
   * Rebuild the device-local SQLite index from one case package.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @returns Freshly derived index snapshot, source digest, and indexed capability set.
   */
  async rebuildCaseIndex(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseIndexSnapshot> {
    return this.runtime.rebuildCaseIndex(workspaceRoot, matterId, options, this.ctx.invocation)
  }

  /**
   * Read a cached SQLite index snapshot without consulting it for authoritative writes.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param options - Required capabilities whose cached projection is requested.
   * @returns Cached derived snapshot for the same capability set, or `undefined` when absent or stale.
   */
  async readCaseIndex(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseIndexSnapshot | undefined> {
    return this.runtime.readCaseIndex(workspaceRoot, matterId, options, this.ctx.invocation)
  }

  /**
   * Read immutable package occupancy and protocol-visible content-reference totals.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities whose projection determines content references.
   * @returns File, byte, record-state, and content-reference counts; package files are never changed.
   */
  async readCaseStorageStats(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseStorageStats> {
    return this.runtime.readCaseStorageStats(workspaceRoot, matterId, options, this.ctx.invocation)
  }

  /**
   * Inspect exact object references, local operation protections, and recovery copies without writing.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param options - Required capabilities for protocol-visible history references.
   * @returns Object classifications, reservation counts, and recovery entries.
   */
  async readCaseMaintenance(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseMaintenancePreview> {
    return this.runtime.readCaseMaintenance(workspaceRoot, matterId, options, this.ctx.invocation)
  }

  /**
   * Copy explicitly selected unreferenced objects to device-local recovery storage.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param objectDigests - Exact unreferenced object digests selected for local quarantine.
   * @param options - Required capabilities for protocol-visible history references.
   * @returns New or existing recovery copies; shared package files remain unchanged.
   */
  async quarantineCaseObjects(
    workspaceRoot: string,
    matterId: MatterId,
    objectDigests: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<QuarantineCaseObjectsResult> {
    return this.runtime.quarantineCaseObjects(workspaceRoot, matterId, objectDigests, options, this.ctx.invocation)
  }

  /**
   * Publish explicit clearing history, retain local recovery copies, and remove exact package objects.
   * @param context - Host-minted operation and trusted actor identity.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param input - Clearing identity, exact object digests, reason, and effective time.
   * @param options - Required capabilities for protocol-visible history references.
   * @returns Clearing record identity, recovery entries, and exact objects removed by this call.
   */
  async clearCaseObjects(
    context: unknown,
    workspaceRoot: string,
    input: unknown,
    options: CasePackageReadOptions = {},
  ): Promise<ClearCaseObjectsResult> {
    return this.runtime.clearCaseObjects(this.ctx.invocation, context, workspaceRoot, input, options)
  }

  /**
   * List every immutable bootstrap record and this device's primary selection.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @returns Valid initialization records with source metadata and the local selection state.
   */
  async listCaseBootstraps(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseBootstrapListing> {
    return this.runtime.listCaseBootstraps(workspaceRoot, matterId, options, this.ctx.invocation)
  }

  /**
   * Record the user's primary initialization record on this device without changing the package.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param bootstrapId - Exact digest of one valid bootstrap record in the package.
   * @param options - Required record capabilities understood by this host.
   * @returns Selected bootstrap identity and whether the local binding already existed.
   */
  async selectPrimaryBootstrap(
    workspaceRoot: string,
    matterId: MatterId,
    bootstrapId: Digest,
    options: CasePackageReadOptions = {},
  ): Promise<SelectPrimaryBootstrapResult> {
    return this.runtime.selectPrimaryBootstrap(workspaceRoot, matterId, bootstrapId, options, this.ctx.invocation)
  }

  /**
   * Remove crash-left device-local staging temporaries whose kernel lease proves no writer remains active.
   * @returns Removed file and byte counts, active leases skipped, and unrecognized entries left untouched.
   */
  async cleanupCaseStaging(): Promise<CaseStagingCleanupResult> {
    return this.runtime.cleanupCaseStaging(this.ctx.invocation)
  }

  /**
   * Export one case package as a complete, independently verifiable backup.
   * @param workspaceRoot - Configured local workspace root containing the case package.
   * @param matterId - Stable matter identity.
   * @param destinationDirectory - New backup directory within a configured export root; existing paths are never overwritten.
   * @returns Backup root and manifest written last.
   */
  async exportCasePackage(
    workspaceRoot: string,
    matterId: MatterId,
    destinationDirectory: string,
  ): Promise<CaseBackupExportResult> {
    return this.runtime.exportCasePackage(workspaceRoot, matterId, destinationDirectory, this.ctx.invocation)
  }

  /**
   * Verify a complete case backup without modifying it or any active case.
   * @param backupRoot - Backup directory containing `manifest.json` and `package/`.
   * @returns Verified backup manifest.
   */
  async verifyCaseBackup(backupRoot: string): Promise<CaseBackupManifest> {
    return this.runtime.verifyCaseBackup(backupRoot, this.ctx.invocation)
  }

  /**
   * Inspect a complete exchange package without changing any active or isolated case.
   * @param exchangeRoot - Exchange directory containing `manifest.json` and `package/`.
   * @param options - Record capabilities used to project the observed package.
   * @returns Verified manifest, source digest, and projection.
   */
  async inspectCaseExchange(
    exchangeRoot: string,
    options: CasePackageReadOptions = {},
  ): Promise<CaseExchangeInspection> {
    return this.runtime.inspectCaseExchange(exchangeRoot, options, this.ctx.invocation)
  }

  /**
   * Export a complete exchange or isolated review copy to a new directory.
   * @param exchangeRoot - Exchange or pending-review directory to verify before copying.
   * @param destinationDirectory - New directory within a configured export root receiving the package; it must not exist.
   * @returns New export root and manifest.
   */
  async exportCaseExchange(
    exchangeRoot: string,
    destinationDirectory: string,
  ): Promise<CaseBackupExportResult> {
    return this.runtime.exportCaseExchange(exchangeRoot, destinationDirectory, this.ctx.invocation)
  }

  /**
   * Receive a complete exchange under its original MatterId or isolate a same-Matter conflict.
   * @param exchangeRoot - Complete exchange directory to verify and receive.
   * @param workspaceRoot - Authorized workspace receiving the active case or pending review.
   * @param options - Record capabilities supported by the receiving host.
   * @returns Activated, identical-existing, or isolated pending-review outcome.
   */
  async receiveCaseExchange(
    exchangeRoot: string,
    workspaceRoot: string,
    options: CasePackageReadOptions = {},
  ): Promise<CaseExchangeReceivedResult | CaseExchangeQuarantinedResult> {
    return this.runtime.receiveCaseExchange(exchangeRoot, workspaceRoot, options, this.ctx.invocation)
  }

  /**
   * Explicitly create a distinct independent case from a complete exchange or review copy.
   * @param context - Host context for the fresh MatterId and local operation identity.
   * @param exchangeRoot - Complete exchange or pending-review directory to copy.
   * @param workspaceRoot - Authorized workspace receiving the new active case.
   * @param options - Record capabilities supported by the receiving host.
   * @returns New matter, original source identity and version, workspace, and bootstrap digest.
   */
  async createIndependentCaseFromExchange(
    context: unknown,
    exchangeRoot: string,
    workspaceRoot: string,
    options: CasePackageReadOptions = {},
  ): Promise<CreateIndependentCaseFromExchangeResult> {
    return this.runtime.createIndependentCaseFromExchange(
      this.ctx.invocation,
      context,
      exchangeRoot,
      workspaceRoot,
      options,
    )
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
    return this.runtime.restoreCasePackageBackup(backupRoot, workspaceRoot, this.ctx.invocation)
  }

  /**
   * Activate a verified backup as this device's immutable case package and workspace anchor.
   * @param backupRoot - Complete backup or isolated restore directory to verify under lock.
   * @param workspaceRoot - Authorized workspace receiving the active package and local anchor.
   * @returns Activated or already-active matter identity, workspace, and verified source digest.
   */
  async activateCasePackageBackup(
    backupRoot: string,
    workspaceRoot: string,
  ): Promise<CaseBackupActivationResult> {
    return this.runtime.activateCasePackageBackup(backupRoot, workspaceRoot, this.ctx.invocation)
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
    return this.runtime.materializeCaseRevision(this.ctx.invocation, context, workspaceRoot, input, options)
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
    return this.runtime.captureCaseExternalChange(this.ctx.invocation, context, workspaceRoot, input, options)
  }

  /**
   * Coordinate missing local readable-file bindings with the current workspace using exact evidence.
   * @param workspaceRoot - Configured local workspace root containing the readable files.
   * @param matterId - Stable matter identity.
   * @param options - Required record capabilities understood by this host.
   * @returns Established continuations, observed deletions, pending decisions, and the current view.
   */
  async reconcileCaseMaterializations(
    workspaceRoot: string,
    matterId: MatterId,
    options: CasePackageReadOptions = {},
  ): Promise<CaseMaterializationReconciliation> {
    return this.runtime.reconcileCaseMaterializations(this.ctx.invocation, workspaceRoot, matterId, options)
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
    return this.runtime.readCaseMaterializations(workspaceRoot, matterId, options, this.ctx.invocation)
  }
}
