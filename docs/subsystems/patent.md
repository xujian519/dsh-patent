# Patent

English | [中文](patent.zh.md)

The patent subsystem is the native port of the Sati patent domain ([plan](../../docs/sati-as-dsh-plugins-plan.md)): patent data access, knowledge.db queries, the execution pipeline, the pure domain engines, the model-facing tool set, the compliance rule gates, and document rendering. The family lives in [packages/patent](../../packages/patent/README.md) as `@deepseek-ai/dsh-patent-*` packages and runs with no Sati process and no MCP bridge of its own; a deployment may mount the optional cnlaw MCP client beside it ([patent preset declaration](../../packages/bundle/web-app/presets/patent.patch.yml)).

This page documents the nine service seams (`ctx.patentCase`, `ctx.patentCasePolicy`, `ctx.patentData`, `ctx.patentKnowledge`, `ctx.patentTeams`, `ctx.patentWorkbench`, `ctx.patentWorkflow`, `ctx.patentWriting`, `ctx.writingPatterns`) and the pure-library ModelPort contract (`@deepseek-ai/dsh-patent-core`). `@deepseek-ai/dsh-patent-writing` exposes managed document and PDF material reads, deterministic text analysis, and staged document candidates through `ctx.patentWriting`. The model-facing tools, rule gates, and document renderer live in the consumer packages (`dsh-patent-tools`, `dsh-patent-rule`, `dsh-patent-document`, `dsh-patent-filing`, `dsh-patent-deadline`, `dsh-patent-fees`, `dsh-patent-law`, `dsh-tool-literature`, `dsh-methodology`). Patent deliverables have one production channel: `dsh-patent-document` renders them from a controlled draft, and the patent preset mounts no variable-substitution template package beside it. The office-action response runs as the `patent_oa_response_v1` workflow manifest — 17 stages, five of them model-backed: `dispute-framing → parse → dispute-framing-refine → claim-chart → response-plan → adversary-model → generate_keywords → draft → tighten → slop_gate → adversary-review → response_check → amendment_basis → claim_lint → response_ledger → legal_gaps → approval` — and the delivery gate requires that run's record before an OA-response render is accepted. The authority index is the fixed side for citations. Coverage, currency, rule citations, procedure alignment, and the thirty evaluation tasks are re-run by `scripts/verify-patent-law-coverage.ts`, `scripts/verify-patent-law-freshness.ts`, `scripts/verify-patent-rule-citations.ts`, `scripts/verify-patent-rule-alignment.ts`, and `scripts/verify-patent-authority-eval.ts`. One statutory change follows the [amendment runbook](../cookbook/patent-authority-amendment.md). The Phase 0 comparison is `reports/patent-authority-closeout.md`.

The invalidation and reexamination manifests run one contested skeleton — `dispute-framing → parse → grounds → admissibility → dispute-framing-refine → claim-chart → novelty → inventiveness → evidence-check → citation-check → draft → slop_gate → legal_gaps → approval` — so each ends in a drafted request text whose admissibility conditions (period, ground citation, res judicata, party standing) were checked before drafting. Both skeletons compile a deterministic plan before the run: `novelty` and `inventiveness` are analysis stages selected by the asserted grounds, `citation-check` depends on them, and `Config.planCompilation` (`off` by default) selects off/shadow/enforce. The selection is recorded as an ignorable `patent/plan-compiled` event and written to `data/cases/<caseId>/outputs/plan-selection.json`; the shipped patent preset runs `enforce`, and `patent-plan-shadow-report` audits the recorded selections and coverage gaps. `legal_gaps` marks a skipped ground `not-selected`.

The `search` atom can run more than one round inside a single stage. `maxSearchRounds` is the hard cap and `coverageThreshold` is the number of four deterministic dimensions — keyword-family, source-diversity, time-spread, and assignee — that must be satisfied; the atom switches to another keyword or a broadened query until the threshold is met or the cap is reached, and records every round's query and score in `search_summary`. A dimension whose field no hit carries stays unassessed and leaves the score denominator. The `disclosure` and `patentability` `legal-gaps` profiles report a miss as a warn-level `search-coverage` checkpoint with the missing dimensions, never as a delivery block, and the disclosure manifest routes a missing coverage report back to `search`.

`patent_disclosure_v1` and `patent_patentability_v1` run a deterministic `figure_consistency` stage after `spec_check`. It reads the configured figure numerals table (`Config.figureNumeralsFile`, default `.sati/figure-numerals.json`) and compares it both ways with the specification: a body numeral missing from the table is an error, a table numeral absent from the body is a warning, and body figure references must fall inside the drawing description, whose figure numbers must be contiguous and in order. No drawings or a disabled gate (`figureConsistencyEnabled: false`) reports `not-applicable`; a missing scope, an empty table, or a letter-suffixed figure number (`图1A`) reports `not-assessed`, which stays for manual review and triggers no rewind. The atom writes `figure_consistency_scope: not_assessed` / `not_applicable`; `legal-gaps` also reads the legacy `unassessed` / `not-applicable` spellings for one release. It also writes `figure_consistency_coverage`, a four-source union of drawing-description entries, analysed figure numbers, a valid `1..drawing_count`, and body-referenced figure numbers outside the drawing description; each row records body reference, registered figure marks, their body intersection, and whether the visual analysis is assessed. Coverage does not change the four-state status, `figure_consistency_passed`, or the findings. The disclosure chain now has 30 stages. The repository default `workflowStageBudget` stays 29 as the cost sentinel, so a deployment that runs the chain raises it to 32 (the shipped preset does).

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxpatentcase--patentcase"></a>

### `ctx.patentCase` — `PatentCase`

Host service exposing the case protocol, device-local operation journal, and authorized case-package queries at `ctx.patentCase`. Immutable package writes stay behind the host-only CaseHostWriter capability.

```ts cordis-catalog
/**
 * Serialize one I-JSON value with RFC 8785 canonical encoding.
 * @param value - Value to encode.
 * @returns Canonical JSON text.
 */
canonicalize(value: unknown): string

/**
 * Parse one strict I-JSON record or intent text.
 * @param text - UTF-16 JSON text.
 * @returns Parsed JSON value with duplicate keys rejected.
 */
parse(text: string): JsonValue

/**
 * Generate a fresh 128-bit entity identity.
 * @param kind - Entity kind.
 * @returns Branded identifier for that kind.
 */
createId<K extends PatentCaseEntityKind>(kind: K): EntityIdByKind[K]

/**
 * Read the durable case storage mode selected for one authorized workspace.
 * @param workspaceRoot - Configured local workspace root.
 * @returns `legacy` until this device records an explicit managed-mode confirmation.
 */
async readWorkspaceMode(workspaceRoot: string): Promise<CaseWorkspaceMode>

/**
 * Record this device's explicit confirmation to use managed-local storage for one workspace.
 * @param workspaceRoot - Configured local workspace root.
 * @returns Durable managed-local binding shared by official hosts using the same device root.
 */
async activateManagedLocalWorkspace(workspaceRoot: string): Promise<WorkspaceModeBinding>

/**
 * Hash exact bytes without canonicalizing them.
 * @param bytes - Stored object bytes.
 * @returns Exact content digest.
 */
digestContent(bytes: Uint8Array): Digest

/**
 * Hash one record's canonical JSON.
 * @param record - Parsed JSON record value.
 * @returns Canonical record digest.
 */
digestRecord(record: unknown): Digest

/**
 * Validate a parsed record against format version 1.
 * @param input - Untrusted record candidate.
 * @returns Validated immutable record.
 */
validateRecord(input: unknown): CaseRecord

/**
 * Derive deterministic state from immutable observations.
 * @param input - Record files, content bytes, and supported capabilities.
 * @returns Records, content, commits, resources, candidates, decisions, and restriction state.
 */
project(input: PatentCaseProjectionInput): PatentCaseProjection

/**
 * Validate a device-local operation intent.
 * @param input - Untrusted intent candidate.
 * @returns Validated intent.
 */
validateOperationIntent(input: unknown): OperationIntent

/**
 * Compare an operation retry with its previously persisted intent.
 * @param incoming - Current request.
 * @param existing - Previous durable intent, when one exists.
 * @returns `start` or `replay`, or throws for operation id reuse with another request.
 */
resolveOperationIntent(incoming: unknown, existing?: unknown): OperationResolution

/**
 * Evaluate one governed action against resolved restriction heads.
 * @param projection - Projection whose restrictions and security issues were derived from immutable records.
 * @param request - Exact governed action attributes.
 * @returns Allow, definite deny, or fail-closed block.
 */
evaluateRestrictions( projection: Pick<PatentCaseProjection, 'restrictions' | 'securityIssues'>, request: RestrictionRequest, ): RestrictionEvaluation

/**
 * Register one per-case authorizer used for non-owner remote callers.
 * @param authorizer - Callback returning whether one principal may use a case.
 * @returns Disposer removing the authorizer.
 */
registerAccessAuthorizer(authorizer: CaseAccessAuthorizer): () => void

/**
 * Require the current caller to hold one capability for an authorized case workspace.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param capability - Read or write capability required by the caller.
 */
async assertCaseAccess( workspaceRoot: string, matterId: MatterId, capability: CaseAccessCapability, ): Promise<void>

/**
 * Persist or replay one immutable operation intent and mint its host context.
 * @param request - Untrusted operation fields without a caller-supplied principal.
 * @returns Unforgeable context plus whether this call started or replayed the intent.
 */
async beginOperation(request: unknown): Promise<OperationStarted>

/**
 * Read the persisted candidate or commit result for a host-minted context.
 * @param context - Context minted by this service instance.
 * @returns The stored result reference, or `undefined` while computation has not produced one.
 */
async readOperationResult(context: unknown): Promise<OperationResultRef | undefined>

/**
 * List case packages visible to the caller in one authorized workspace.
 * @param workspaceRoot - Configured local workspace root containing `_patent-case/packages`.
 * @returns Stable matter identities visible in this workspace.
 */
async listAuthorizedCases(workspaceRoot: string): Promise<readonly MatterId[]>

/**
 * Rebuild one package projection from an authorized workspace without an index.
 * @param workspaceRoot - Configured local workspace root.
 * @param matterId - Stable matter identity.
 * @param options - Required record capabilities understood by this host.
 * @returns Case state derived directly from immutable package files.
 */
async readCaseProjection( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<PatentCaseProjection>

/**
 * List valid revisions of one resource with their commit and content status.
 * @param workspaceRoot - Configured local workspace root.
 * @param matterId - Stable matter identity.
 * @param resourceId - Resource whose revisions are requested.
 * @param options - Required record capabilities understood by this host.
 * @returns Valid revisions sorted by stable revision identity.
 */
async listCaseRevisions( workspaceRoot: string, matterId: MatterId, resourceId: ResourceId, options: CasePackageReadOptions = {}, ): Promise<readonly CaseRevisionSummary[]>

/**
 * Read exact bytes and metadata for one revision included in a ready commit.
 * @param workspaceRoot - Configured local workspace root.
 * @param matterId - Stable matter identity.
 * @param resourceId - Resource that owns the revision.
 * @param revisionId - Exact revision to read.
 * @param options - Required record capabilities understood by this host.
 * @returns Verified revision bytes and metadata.
 */
async readCaseRevision( workspaceRoot: string, matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId, options: CasePackageReadOptions = {}, ): Promise<CaseRevisionContent>

/**
 * Read exact immutable object bytes by content digest.
 * @param workspaceRoot - Configured local workspace root.
 * @param matterId - Stable matter identity.
 * @param digest - Exact `sha256:<64 hex>` object digest.
 * @param options - Required record capabilities understood by this host.
 * @returns Verified object bytes and byte length.
 */
async readCaseObject( workspaceRoot: string, matterId: MatterId, digest: Digest, options: CasePackageReadOptions = {}, ): Promise<CaseObjectContent>

/**
 * Rebuild the device-local SQLite index from one case package.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param options - Required record capabilities understood by this host.
 * @returns Freshly derived index snapshot, source digest, and indexed capability set.
 */
async rebuildCaseIndex( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseIndexSnapshot>

/**
 * Read a cached SQLite index snapshot without consulting it for authoritative writes.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param options - Required capabilities whose cached projection is requested.
 * @returns Cached derived snapshot for the same capability set, or `undefined` when absent or stale.
 */
async readCaseIndex( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseIndexSnapshot | undefined>

/**
 * Read immutable package occupancy and protocol-visible content-reference totals.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param options - Required record capabilities whose projection determines content references.
 * @returns File, byte, record-state, and content-reference counts; package files are never changed.
 */
async readCaseStorageStats( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseStorageStats>

/**
 * Inspect exact object references, local operation protections, and recovery copies without writing.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param options - Required capabilities for protocol-visible history references.
 * @returns Object classifications, reservation counts, and recovery entries.
 */
async readCaseMaintenance( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseMaintenancePreview>

/**
 * Copy explicitly selected unreferenced objects to device-local recovery storage.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param objectDigests - Exact unreferenced object digests selected for local quarantine.
 * @param options - Required capabilities for protocol-visible history references.
 * @returns New or existing recovery copies; shared package files remain unchanged.
 */
async quarantineCaseObjects( workspaceRoot: string, matterId: MatterId, objectDigests: unknown, options: CasePackageReadOptions = {}, ): Promise<QuarantineCaseObjectsResult>

/**
 * Publish explicit clearing history, retain local recovery copies, and remove exact package objects.
 * @param context - Host-minted operation and trusted actor identity.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param input - Clearing identity, exact object digests, reason, and effective time.
 * @param options - Required capabilities for protocol-visible history references.
 * @returns Clearing record identity, recovery entries, and exact objects removed by this call.
 */
async clearCaseObjects( context: unknown, workspaceRoot: string, input: unknown, options: CasePackageReadOptions = {}, ): Promise<ClearCaseObjectsResult>

/**
 * List every immutable bootstrap record and this device's primary selection.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param options - Required record capabilities understood by this host.
 * @returns Valid initialization records with source metadata and the local selection state.
 */
async listCaseBootstraps( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseBootstrapListing>

/**
 * Record the user's primary initialization record on this device without changing the package.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param bootstrapId - Exact digest of one valid bootstrap record in the package.
 * @param options - Required record capabilities understood by this host.
 * @returns Selected bootstrap identity and whether the local binding already existed.
 */
async selectPrimaryBootstrap( workspaceRoot: string, matterId: MatterId, bootstrapId: Digest, options: CasePackageReadOptions = {}, ): Promise<SelectPrimaryBootstrapResult>

/**
 * Remove crash-left device-local staging temporaries whose kernel lease proves no writer remains active.
 * @returns Removed file and byte counts, active leases skipped, and unrecognized entries left untouched.
 */
async cleanupCaseStaging(): Promise<CaseStagingCleanupResult>

/**
 * Export one case package as a complete, independently verifiable backup.
 * @param workspaceRoot - Configured local workspace root containing the case package.
 * @param matterId - Stable matter identity.
 * @param destinationDirectory - New backup directory within a configured export root; existing paths are never overwritten.
 * @returns Backup root and manifest written last.
 */
async exportCasePackage( workspaceRoot: string, matterId: MatterId, destinationDirectory: string, ): Promise<CaseBackupExportResult>

/**
 * Verify a complete case backup without modifying it or any active case.
 * @param backupRoot - Backup directory containing `manifest.json` and `package/`.
 * @returns Verified backup manifest.
 */
async verifyCaseBackup(backupRoot: string): Promise<CaseBackupManifest>

/**
 * Inspect a complete exchange package without changing any active or isolated case.
 * @param exchangeRoot - Exchange directory containing `manifest.json` and `package/`.
 * @param options - Record capabilities used to project the observed package.
 * @returns Verified manifest, source digest, and projection.
 */
async inspectCaseExchange( exchangeRoot: string, options: CasePackageReadOptions = {}, ): Promise<CaseExchangeInspection>

/**
 * Export a complete exchange or isolated review copy to a new directory.
 * @param exchangeRoot - Exchange or pending-review directory to verify before copying.
 * @param destinationDirectory - New directory within a configured export root receiving the package; it must not exist.
 * @returns New export root and manifest.
 */
async exportCaseExchange( exchangeRoot: string, destinationDirectory: string, ): Promise<CaseBackupExportResult>

/**
 * Receive a complete exchange under its original MatterId or isolate a same-Matter conflict.
 * @param exchangeRoot - Complete exchange directory to verify and receive.
 * @param workspaceRoot - Authorized workspace receiving the active case or pending review.
 * @param options - Record capabilities supported by the receiving host.
 * @returns Activated, identical-existing, or isolated pending-review outcome.
 */
async receiveCaseExchange( exchangeRoot: string, workspaceRoot: string, options: CasePackageReadOptions = {}, ): Promise<CaseExchangeReceivedResult | CaseExchangeQuarantinedResult>

/**
 * Explicitly create a distinct independent case from a complete exchange or review copy.
 * @param context - Host context for the fresh MatterId and local operation identity.
 * @param exchangeRoot - Complete exchange or pending-review directory to copy.
 * @param workspaceRoot - Authorized workspace receiving the new active case.
 * @param options - Record capabilities supported by the receiving host.
 * @returns New matter, original source identity and version, workspace, and bootstrap digest.
 */
async createIndependentCaseFromExchange( context: unknown, exchangeRoot: string, workspaceRoot: string, options: CasePackageReadOptions = {}, ): Promise<CreateIndependentCaseFromExchangeResult>

/**
 * Restore a verified backup into a new isolated directory under an authorized workspace.
 * @param backupRoot - Complete backup directory to verify and copy.
 * @param workspaceRoot - Configured local workspace receiving `_patent-case/restores/...`.
 * @returns Matter identity, source digest, and isolated restore directory.
 */
async restoreCasePackageBackup( backupRoot: string, workspaceRoot: string, ): Promise<CaseBackupRestoreResult>

/**
 * Activate a verified backup as this device's immutable case package and workspace anchor.
 * @param backupRoot - Complete backup or isolated restore directory to verify under lock.
 * @param workspaceRoot - Authorized workspace receiving the active package and local anchor.
 * @returns Activated or already-active matter identity, workspace, and verified source digest.
 */
async activateCasePackageBackup( backupRoot: string, workspaceRoot: string, ): Promise<CaseBackupActivationResult>

/**
 * Materialize one committed revision into a new readable file and record its local binding.
 * @param context - Host-minted operation context for this local materialization request.
 * @param workspaceRoot - Configured local workspace root receiving the readable file.
 * @param input - Revision identity and workspace-relative destination path.
 * @param options - Required record capabilities understood by this host.
 * @returns New or already existing binding for the exact readable file.
 */
async materializeCaseRevision( context: unknown, workspaceRoot: string, input: unknown, options: CasePackageReadOptions = {}, ): Promise<MaterializeCaseRevisionResult>

/**
 * Capture a modified readable file as a candidate based on its bound revision.
 * @param context - Host-minted operation context declaring the bound revision as a base.
 * @param workspaceRoot - Configured local workspace root containing the readable file.
 * @param input - Candidate identity and the bound readable path.
 * @param options - Required record capabilities understood by this host.
 * @returns Unchanged, recorded, or replayed external candidate evidence.
 */
async captureCaseExternalChange( context: unknown, workspaceRoot: string, input: unknown, options: CasePackageReadOptions = {}, ): Promise<CaptureCaseExternalChangeResult>

/**
 * Coordinate missing local readable-file bindings with the current workspace using exact evidence.
 * @param workspaceRoot - Configured local workspace root containing the readable files.
 * @param matterId - Stable matter identity.
 * @param options - Required record capabilities understood by this host.
 * @returns Established continuations, observed deletions, pending decisions, and the current view.
 */
async reconcileCaseMaterializations( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseMaterializationReconciliation>

/**
 * Read committed resource heads and their readable-file materialization state.
 * @param workspaceRoot - Configured local workspace root containing the readable files.
 * @param matterId - Stable matter identity.
 * @param options - Required record capabilities understood by this host.
 * @returns Pending, materialized, modified, missing, or unreadable views.
 */
async readCaseMaterializations( workspaceRoot: string, matterId: MatterId, options: CasePackageReadOptions = {}, ): Promise<CaseMaterializationView>
```

Types: [CaptureCaseExternalChangeResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseAccessAuthorizer](../../packages/patent/patent-case/README.md#service-surface) · [CaseAccessCapability](../../packages/patent/patent-case/README.md#service-surface) · [CaseBackupActivationResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseBackupExportResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseBackupManifest](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseBackupRestoreResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseBootstrapListing](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseExchangeInspection](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseExchangeQuarantinedResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseExchangeReceivedResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseIndexSnapshot](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseMaintenancePreview](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseMaterializationReconciliation](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseMaterializationView](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseObjectContent](../../packages/patent/patent-case/README.md#service-surface) · [CasePackageReadOptions](../../packages/patent/patent-case/README.md#service-surface) · [CaseRecord](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseRevisionContent](../../packages/patent/patent-case/README.md#service-surface) · [CaseRevisionSummary](../../packages/patent/patent-case/README.md#service-surface) · [CaseStagingCleanupResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CaseStorageStats](../../packages/patent/patent-case/README.md#protocol-behavior) · [ClearCaseObjectsResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [CreateIndependentCaseFromExchangeResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [Digest](../../packages/patent/patent-case/README.md#protocol-behavior) · [EntityIdByKind](../../packages/patent/patent-case/README.md#service-surface) · [MaterializeCaseRevisionResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [MatterId](../../packages/patent/patent-case/README.md#protocol-behavior) · [OperationIntent](../../packages/patent/patent-case/README.md#protocol-behavior) · [OperationResolution](../../packages/patent/patent-case/README.md#protocol-behavior) · [OperationResultRef](../../packages/patent/patent-case/README.md#device-local-operation-journal) · [OperationStarted](../../packages/patent/patent-case/README.md#device-local-operation-journal) · [PatentCaseEntityKind](../../packages/patent/patent-case/README.md#service-surface) · [PatentCaseProjection](../../packages/patent/patent-case/README.md#protocol-behavior) · [PatentCaseProjectionInput](../../packages/patent/patent-case/README.md#service-surface) · [QuarantineCaseObjectsResult](../../packages/patent/patent-case/README.md#protocol-behavior) · [ResourceId](../../packages/patent/patent-case/README.md#protocol-behavior) · [RestrictionEvaluation](../../packages/patent/patent-case/README.md#protocol-behavior) · [RestrictionRequest](../../packages/patent/patent-case/README.md#protocol-behavior) · [RevisionId](../../packages/patent/patent-case/README.md#protocol-behavior) · [SelectPrimaryBootstrapResult](../../packages/patent/patent-case/README.md#protocol-behavior)

Source: [`packages/patent/patent-case/src/index.ts`](../../packages/patent/patent-case/src/index.ts)

<a id="ctxpatentcasepolicy--patentcasepolicyservice"></a>

### `ctx.patentCasePolicy` — `PatentCasePolicyService`

Host policy for managed patent cases. Binding is explicit or derived from a uniquely identified materialized case file; unbound Sessions keep legacy behavior. A bound Session is treated conservatively as carrying the whole matter because ordinary conversation can quote any case resource.

```ts cordis-catalog
/**
 * Bind one Session to an anchored managed matter. A Session accepts at most
 * one binding; repeating the same binding is idempotent and conflicting
 * rebinding is refused.
 * @param agent - Agent whose Session receives the binding.
 * @param request - Configured workspace and anchored matter identity.
 * @returns the durable binding now governing the Session.
 */
async bindSession(agent: PolicyAgent, request: BindSessionRequest): Promise<SessionCaseBinding>

/**
 * Read the durable binding state of one Session without creating a binding.
 * @param session - Session whose log is inspected.
 * @returns unbound, one valid binding, or a fail-closed invalid state.
 */
async readSessionBinding(session: Session): Promise<SessionCaseBindingState>

/**
 * Authorize one governed action requested by an adapted patent tool.
 * The OperationContext must have been minted by the mounted `ctx.patentCase`
 * service and match the matter's current restriction generation.
 * @param input - Minted operation, configured workspace, and exact action attributes.
 * @returns the allowed restriction evaluation.
 */
async assertOperationAllowed(input: OperationAdmissionInput): Promise<RestrictionEvaluation>

/**
 * Resolve a bound Session and build the deterministic managed operation for
 * one adapted tool call. An unbound Session whose workspace tool names an
 * adopted Matter is bound to that uniquely located Matter; a legacy case id
 * or an unbound caller without a managed target returns `undefined`.
 * @param exec - Current tool execution carrying trusted Agent and cancellation.
 * @param request - Trusted tool action, replay request, optional case id, and target domain type.
 * @returns The operation request and exact restriction dimensions, or undefined for legacy execution.
 */
async resolveManagedToolOperation( exec: ManagedToolExecution, request: ManagedToolOperationRequest, ): Promise<ResolvedManagedToolOperation | undefined>

/**
 * Resolve the bound managed case for one adapted tool call without starting an operation.
 * @param exec - Current tool execution carrying the trusted Agent and cancellation.
 * @param caseId - Optional case id supplied by the tool for binding checks.
 * @returns The bound or newly adopted session binding, or `undefined` for a legacy call.
 */
async resolveManagedToolBinding( exec: ManagedToolExecution, caseId?: string, ): Promise<SessionCaseBinding | undefined>

/**
 * Register one owner-declared managed-tool admission record. The declaration
 * is indexed by exact tool name at registration time; no call-time scanning
 * or wildcard matching occurs.
 * @param declaration - Owner, category, case access, resource limits, and parser.
 * @returns Idempotent disposer removing exactly this declaration.
 */
registerManagedToolDeclaration(declaration: ManagedToolDeclaration): () => void

/**
 * Read the serializable view of every live managed-tool declaration.
 * @returns Declarations sorted by exact tool name.
 */
readManagedToolDeclarations(): readonly ManagedToolDeclarationView[]
```

Types: [BindSessionRequest](../../packages/patent/patent-case-policy/README.md#configuration-and-session-binding) · [ManagedToolDeclaration](../../packages/patent/patent-case-policy/README.md#managed-tool-declarations) · [ManagedToolDeclarationView](../../packages/patent/patent-case-policy/README.md#managed-tool-declarations) · [ManagedToolExecution](../../packages/patent/patent-case-policy/README.md#model-and-network-admission) · [ManagedToolOperationRequest](../../packages/patent/patent-case-policy/README.md#model-and-network-admission) · [OperationAdmissionInput](../../packages/patent/patent-case-policy/README.md#model-and-network-admission) · [PolicyAgent](../../packages/patent/patent-case-policy/README.md#configuration-and-session-binding) · [ResolvedManagedToolOperation](../../packages/patent/patent-case-policy/README.md#model-and-network-admission) · [RestrictionEvaluation](../../packages/patent/patent-case/README.md#protocol-behavior) · [Session](session.md) · [SessionCaseBinding](../../packages/patent/patent-case-policy/README.md#configuration-and-session-binding) · [SessionCaseBindingState](../../packages/patent/patent-case-policy/README.md#configuration-and-session-binding)

Source: [`packages/patent/patent-case-policy/src/index.ts`](../../packages/patent/patent-case-policy/src/index.ts)

<a id="ctxpatentdata--patentdata"></a>

### `ctx.patentData` — `PatentData`

PatentData service: the patent data seam (ctx.patentData). It exposes the nuo search provider factory and the ego-browser session runner over the injected subprocess service.

```ts cordis-catalog
/**
 * Build a nuo-backed search provider (default: LRU-cached nuo searchPatents).
 * @param options - optional search-function injection.
 * @returns the provider for the workflow atoms' search stage.
 */
createSearchProvider(options?: CreateNuoSearchProviderOptions): StageProvider

/**
 * Build an ego-browser session runner backed by the injected subprocess service.
 * @param options - session options; each one overrides the same-named Config field, and a runner overrides the subprocess-backed default.
 * @returns the ego-browser session.
 */
createEgoSession(options?: EgoSessionOptions): EgoBrowserSession

/**
 * Build a CNIPR channel over an ego-browser session, or nothing when this deployment
 * has not enabled the channel (`Config.cniprEnabled`, default false).
 * @param options - optional per-channel overrides; a channel option replaces the same-named field
 * the service resolved, and a `pageBudgets` entry replaces only that wait.
 * @returns the channel, or undefined while CNIPR is disabled.
 */
createCniprChannel(options: CniprChannelOverrides = {}): CniprChannel | undefined

/**
 * Build the PatSnap channel over the API key named by {@link Config.patsnapApiKeyEnv},
 * or nothing when this deployment has not enabled it (`Config.patsnapEnabled`,
 * default false). The key is read per call so a deployment can rotate it without
 * restarting the service; a missing key throws instead of returning a channel that
 * can only fail, and the calling tool reports it in `warnings`.
 * @param overrides - optional per-call timeout and batch-size overrides.
 * @returns the channel, or undefined while PatSnap is disabled.
 * @throws {PatsnapChannelError} when the configured key variable is missing or empty.
 */
createPatsnapChannel(overrides: { timeoutMs?: number; batchSize?: number } = {}): PatsnapChannel | undefined
```

Source: [`packages/patent/patent-data/src/index.ts`](../../packages/patent/patent-data/src/index.ts)

<a id="ctxpatentknowledge--patentknowledge"></a>

### `ctx.patentKnowledge` — `PatentKnowledge`

PatentKnowledge service: the knowledge.db query seam (ctx.patentKnowledge). It lazily opens the resolved knowledge.db read-only and delegates to the ported engines; the engines close when the owning fiber unloads. Lazy DB engines reopen after the database file is replaced on disk, and engine warnings reach the Cordis logger. `wikiCardsIn`/`wikiContext` read the wiki directory read-only without creating cache files.

```ts cordis-catalog
/**
 * Case-law full-text search over documents/chunks/docs_fts (FTS5 BM25 first,
 * LIKE fallback for short queries or a missing FTS index).
 * @param query - the search text.
 * @param options - result cap and doc_type/court/excludeSource filters.
 * @returns the de-duplicated hits in rank order.
 */
caseLawSearch(query: string, options?: CaseLawSearchOptions): CaseLawHit[]

/**
 * Search the shipped case-anchor index: representative decision summaries
 * grouped by topic and subtopic, generated from the cnlaw corpus. Anchors
 * are persuasive material, not sources of law; a produced document cites the
 * statute or Guidelines and uses an anchor only as a lead.
 * @param query - topic/subtopic and statute filters plus a result cap.
 * @returns matching anchors, newest decision number first within each topic.
 */
caseAnchorSearch(query?: CaseAnchorQuery): CaseAnchor[]

/**
 * Legal full-text search over the law_article documents of knowledge.db.
 * @param query - the search text.
 * @param options - result cap, level filter, and point-in-time validity (`asOf`, `includeUnverified`).
 * @returns the de-duplicated hits in rank order.
 */
legalSearch(query: string, options?: KnowledgeLawSearchOptions): LawSearchResult[]

/**
 * Guideline full-text search over the guideline_rule documents of knowledge.db
 * (the 《专利审查指南》 chapters). Same engine and options as the law search,
 * scoped to that document type.
 * @param query - the search text.
 * @param options - result cap, level filter, and point-in-time validity (`asOf`, `includeUnverified`).
 * @returns the de-duplicated hits in rank order, each with its `filename` (file_path) for citation.
 */
guidelineSearch(query: string, options?: KnowledgeLawSearchOptions): LawSearchResult[]

/**
 * Read the resolved corpus's freshness and size (upstream index build time,
 * schema version, document/chunk counts, local copy time).
 * @returns the corpus facts; fields the database does not record are omitted.
 */
corpusInfo(): CorpusInfo

/**
 * Wiki-card lookup under one directory prefix. An empty keyword lists the
 * prefix, which serves directory browsing.
 * @param prefix - directory prefix relative to the wiki root; empty searches all.
 * @param keyword - the keyword; empty lists the prefix.
 * @param limit - result cap.
 * @returns matching card metadata.
 */
wikiCardsIn(prefix: string, keyword: string, limit: number = 10): WikiCardMeta[]

/**
 * Render one wiki card's body fragment for model context.
 * @param id - card id (relative path without `.md`).
 * @param maxChars - body cap before truncation.
 * @returns the rendered fragment, or an empty string when the card is absent.
 */
wikiContext(id: string, maxChars: number = 1200): string

/**
 * Knowledge-graph keyword search with relation expansion.
 * @param query - the keyword.
 * @param options - keyword/expand limits and phrase-or-OR match mode.
 * @returns keyword hits plus expanded neighbors.
 */
kgSearch(query: string, options?: PatentKgSearchOptions): RelevantHit[]

/**
 * Knowledge-graph node lookup by id.
 * @param id - the node id.
 * @returns the node, or undefined when absent.
 */
kgGetNode(id: string): KgNode | undefined

/**
 * Knowledge-graph nodes by type.
 * @param nodeType - the node type to list.
 * @param limit - result cap.
 * @returns the matching nodes.
 */
kgListByType(nodeType: string, limit: number = 50): KgNode[]

/**
 * Knowledge-graph similar nodes of one node (similarity relations).
 * @param id - the node id.
 * @param limit - result cap.
 * @returns the neighbor nodes with their relation.
 */
kgSimilarNodes(id: string, limit: number = 10): Array<{ node: KgNode; relation: string }>

/**
 * Knowledge-graph outgoing neighbors of one node.
 * @param id - the node id.
 * @param relation - optional relation filter.
 * @param limit - result cap.
 * @returns the outgoing neighbors.
 */
kgNeighbors(id: string, relation?: string, limit: number = 20): Array<{ targetId: string; relation: string }>
```

Source: [`packages/patent/patent-knowledge/src/index.ts`](../../packages/patent/patent-knowledge/src/index.ts)

<a id="ctxpatentteams--patentteamsservice"></a>

### `ctx.patentTeams` — `PatentTeamsService`

The durable team capability service.

One captain leads one active team at a time; every mutation runs inside the per-team in-process lock and is persisted atomically before any notification fires. Members are continuable subagents whose durable session ids are recorded in the team file, so a team survives harness restarts.

```ts cordis-catalog
/**
 * Create a team: the calling agent becomes its captain. A captain leads one
 * team at a time.
 * @param agent - the calling agent (the new captain).
 * @param name - team name, sanitized into the stable team id.
 * @param description - team purpose / goal.
 * @param approval - tool call identity and cancellation for the approval gate.
 * @returns the created team's id, name, and state directory.
 */
async create( agent: Agent, name: string, description?: string, approval?: { callId?: ToolCallId; signal?: AbortSignal }, ): Promise<{ team_id: string team_name: string state_dir: string }>

/**
 * Add a durable continuable member. By default it snapshots the captain's
 * current LLM route and effort; supply provider/model only for an explicitly
 * requested role-specific route. The route resolution and the child spawn
 * run outside the team lock so one add never stalls the team's other tools;
 * admission and persistence revalidate inside the lock, and a spawn that
 * loses a concurrent race is retired before its failure surfaces.
 * @param agent - the calling captain.
 * @param args - member name, role, optional route/effort.
 * @param signal - caller cancellation, forwarded to the spawn.
 * @returns the created member's identity.
 */
async addMember( agent: Agent, args: AddMemberArgs, signal: AbortSignal, ): Promise<AddMemberResult>

/**
 * Remove a member safely: revoke its current attempts, return all unfinished
 * owned tasks to the shared pending pool, interrupt its live turn, and mark
 * it removed.
 * @param agent - the calling captain.
 * @param name - member name to remove.
 * @param signal - caller cancellation, forwarded to quiescence waits.
 * @returns the removed member and requeued task ids.
 */
async removeMember(agent: Agent, name: string, signal: AbortSignal): Promise<RemoveMemberResult>

/**
 * Create a task in the team's task list. Tasks can depend on other tasks;
 * a task is only claimable once every dependency is completed.
 * @param agent - the calling captain.
 * @param args - subject, description, dependencies, optional assignee.
 * @param signal - caller cancellation, forwarded to scheduling.
 * @returns the created task's identity.
 */
async createTask( agent: Agent, args: CreateTaskArgs, signal?: AbortSignal, ): Promise<CreateTaskResult>

/**
 * Atomically retry, reassign, or let the captain take over any unfinished or
 * failed task. The old attempt is revoked before its member is interrupted,
 * so late updates cannot overwrite the new owner.
 * @param agent - the calling captain.
 * @param args - task id, target assignee ("captain" for takeover), reason.
 * @param signal - caller cancellation, forwarded to quiescence waits.
 * @returns the task's post-handoff state.
 */
async reassignTask( agent: Agent, args: ReassignTaskArgs, signal: AbortSignal, ): Promise<ReassignTaskResult>

/**
 * Claim one ready task for a member (or yourself). An unassigned task must
 * name a member; the captain takes one over by reassigning it to `captain`
 * first. A member cannot own a second unfinished task. The returned
 * attempt_id is required for that member's updates and becomes stale after
 * retry/reassignment.
 * @param agent - the calling captain or member.
 * @param args - task id, optional assignee (captain only).
 * @returns the claimed task's capability.
 */
async claimTask( agent: Agent, args: ClaimTaskArgs, ): Promise<ClaimTaskResult>

/**
 * Update a task status/output. Members must supply the current attempt_id
 * returned by claim_task; stale attempts are rejected after takeover or
 * reassignment. Terminal results are immutable.
 * @param agent - the calling captain or member.
 * @param args - task id, status, output, attempt_id.
 * @param signal - caller cancellation, forwarded to scheduling.
 * @returns the task's updated state.
 */
async updateTask( agent: Agent, args: UpdateTaskArgs, signal?: AbortSignal, ): Promise<UpdateTaskResult>

/**
 * Send a message to the captain or to a teammate. Messages go straight into
 * the recipient's mailbox; when the recipient agent is online the service
 * also schedules live delivery.
 * @param agent - the calling captain or member.
 * @param args - recipient ("captain" or a member name), content, optional from.
 * @param signal - caller cancellation, forwarded to live delivery.
 * @returns the message identity and delivery path.
 */
async sendMessage( agent: Agent, args: { to: string; content: string; from?: string }, signal: AbortSignal, ): Promise<{ message_id: string from: string to: string delivered: 'live' | 'wake' | 'mailbox' }>

/**
 * Wait for the team's next committed change: a task transition, a mailbox
 * delivery, a roster change, or a member status edge. The captain leads by
 * waiting on work instead of polling for it. A wait observes announcements
 * only, so durable team state stays authoritative — re-read it after waking.
 *
 * With `until: 'members-idle'` the wait instead blocks until the dispatched
 * work has settled: no member is mid-turn and no assigned task is still
 * open (pending, claimed, or in progress), re-checking the fresh state on
 * every change — the captain's "everything reported" barrier after
 * dispatching a work batch.
 * @param agent - the calling captain.
 * @param timeoutMs - bounded wait from {@link TEAM_WAIT_MIN_MS} through {@link TEAM_WAIT_MAX_MS}.
 * @param signal - caller cancellation for this wait only.
 * @param options - `until` selects what the wait blocks on: the next change (default) or the dispatched batch settling.
 * @returns whether the wait ended by timeout rather than by a change or by the batch settling.
 */
async wait( agent: Agent, timeoutMs: number, signal: AbortSignal, options?: { until?: 'change' | 'members-idle' }, ): Promise<{ timed_out: boolean }>

/**
 * Team snapshot: members with live activity and tasks with status, assignee,
 * dependencies, and output. Captains also see every team mailbox; members
 * see only their own inbox. Reading is a snapshot: it acknowledges only the
 * inbox page it shows and never schedules or wakes a member.
 * @param agent - the calling captain or member.
 * @param signal - caller cancellation, checked while building the snapshot.
 * @param options - `includeSummary` adds the run summary computed from the same snapshot;
 *   `detail` selects full or compact member/task text.
 * @returns the full team status payload.
 */
async status(agent: Agent, signal?: AbortSignal, options?: { includeSummary?: boolean; detail?: 'full' | 'compact' }): Promise<PatentTeamsStatus>

/**
 * Clean one team's cold-recovery leftovers (dead-process reassignment flags,
 * open tasks owned by removed members) and run one scheduler dispatch pass.
 * A handoff this process is still settling is never touched; the sweep is
 * idempotent, so repeated calls change nothing once the leftovers are gone.
 * @param workspace - the team's workspace (only consulted for a relative stateDir).
 * @param teamId - the team to reconcile.
 * @returns the task ids the cleanup changed.
 */
async reconcile(workspace: string, teamId: string): Promise<ReconcileResult>

/**
 * Sweep every persisted team once for cold-recovery leftovers and arm each
 * cleaned team for its captain's first live turn. Absolute state roots only;
 * failures are logged, never thrown, so a mount cannot fail on recovery.
 */
runMountReconcile(): void

/**
 * End the team: interrupt all members (best effort), archive the team's
 * state directory (team file, tasks, mailboxes) under `archive/`.
 * @param agent - the calling captain.
 * @param signal - caller cancellation, forwarded to approval and quiescence waits.
 * @param options - exact tool call identity and optional team id for multi-team resolution.
 * @returns whether the team was archived.
 */
async delete( agent: Agent, signal: AbortSignal, options?: { callId?: ToolCallId; teamId?: string }, ): Promise<{ deleted: boolean; team_name: string }>

/**
 * Read this workspace's archived teams: one team's full record in detail,
 * or a summary row per archived team. Archived records are immutable after
 * {@link PatentTeamsService.delete}; this method only reads them.
 * @param agent - any calling agent in the workspace (the archive is workspace-scoped).
 * @param teamId - optional archived team id to show in detail.
 * @returns the archive listing, or the one team's detail record.
 */
async archive(agent: Agent, teamId?: string): Promise<PatentTeamsArchive>
```

Types: [Agent](core.md) · [ToolCallId](core.md)

Source: [`packages/patent/patent-teams/src/service.ts`](../../packages/patent/patent-teams/src/service.ts)

<a id="ctxpatentworkbench--patentworkbenchservice"></a>

### `ctx.patentWorkbench` — `PatentWorkbenchService`

Remote service exposing read-only case snapshots and, when configured, restricted annotation revisions with explicit semantic re-approval.

```ts cordis-catalog
/**
 * List every case summary in the configured root.
 * @param signal - Carrier cancellation signal.
 * @returns read-only case summaries.
 */
@Remote('listCases') listCases(signal: AbortSignal): Promise<readonly CaseSummary[]>

/**
 * List committed workbench projects across cases authorized for this call.
 * @param signal - Carrier cancellation signal.
 * @returns Managed project choices, or an unsupported empty catalog in legacy mode.
 */
@Remote('listProjects') listProjects(signal: AbortSignal): Promise<ProjectWorkbenchCatalog>

/**
 * Read one case summary.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param signal - Carrier cancellation signal.
 * @returns the case summary and current figure pointers.
 */
@Remote('readCaseSummary') readCaseSummary(caseId: string, signal: AbortSignal): Promise<CaseSummary>

/**
 * List immutable artifact versions for one figure.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param figureId - Figure id.
 * @param signal - Carrier cancellation signal.
 * @returns current version first, then historical versions.
 */
@Remote('listFigureVersions') listFigureVersions(caseId: string, figureId: string, signal: AbortSignal): Promise<readonly WorkbenchFigureVersion[]>

/**
 * Read the current figure snapshot.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param figureId - Current figure id.
 * @param signal - Carrier cancellation signal.
 * @returns current immutable snapshot with checks and issues.
 */
@Remote('readFigureSnapshot') readFigureSnapshot(caseId: string, figureId: string, signal: AbortSignal): Promise<FigureCaseSnapshot>

/**
 * Read one historical figure snapshot.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param figureId - Figure id bound by the artifact.
 * @param artifactRef - Immutable artifact reference.
 * @param signal - Carrier cancellation signal.
 * @returns snapshot for that immutable artifact.
 */
@Remote('readFigureVersionSnapshot') readFigureVersionSnapshot( caseId: string, figureId: string, artifactRef: string, signal: AbortSignal, ): Promise<FigureCaseSnapshot>

/**
 * Read the current version's SVG media.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param figureId - Current figure id.
 * @param signal - Carrier cancellation signal.
 * @returns SVG text bound to the artifact delivery hash.
 */
@Remote('readFigureMedia') readFigureMedia(caseId: string, figureId: string, signal: AbortSignal): Promise<WorkbenchFigureMediaPayload>

/**
 * Read one historical version's SVG media.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param figureId - Figure id bound by the artifact.
 * @param artifactRef - Immutable artifact reference.
 * @param signal - Carrier cancellation signal.
 * @returns SVG text from that artifact.
 */
@Remote('readFigureVersionMedia') readFigureVersionMedia( caseId: string, figureId: string, artifactRef: string, signal: AbortSignal, ): Promise<WorkbenchFigureMediaPayload>

/**
 * Build the D4 technical-feature coverage matrix for one figure.
 * @param request - Case/figure ids, features, and optional customer-drawing regions.
 * @param signal - Carrier cancellation signal.
 * @returns coverage rows with explicit degraded reasons when inputs are missing.
 */
@Remote('readCoverageMatrix') readCoverageMatrix( request: FigureCoverageMatrixRequest, signal: AbortSignal, ): Promise<FigureCoverageMatrixResult>

/**
 * List read-only CAD review threads for one current figure.
 * @param request - Case, figure and DTO version.
 * @param signal - Carrier cancellation signal.
 * @returns Immutable thread versions, current source/mapping status and projections.
 */
@Remote('listCadSourceReviewThreads') listCadSourceReviewThreads( request: CadSourceReviewThreadsRequest, signal: AbortSignal, ): Promise<CadSourceReviewThreadsResult>

/**
 * Compare two immutable versions of one figure (original filing-date vs current/other).
 * @param request - Version review request bound to case, figure and artifact refs.
 * @param signal - Carrier cancellation signal.
 * @returns classified differences, original disclosure locations and receipt validity.
 */
@Remote('compareFigureVersions') compareFigureVersions(request: FigureVersionReviewRequest, signal: AbortSignal): Promise<FigureVersionReviewResult>

/**
 * Resolve one specification paragraph locator.
 * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
 * @param paragraphRef - `章节#序号` or `[0012]` locator.
 * @param signal - Carrier cancellation signal.
 * @returns found flag and resolved paragraph text.
 */
@Remote('readSpecificationParagraph') readSpecificationParagraph( caseId: string, paragraphRef: string, signal: AbortSignal, ): Promise<WorkbenchSpecificationParagraph>

/**
 * Read one project-scoped case summary.
 * @param ref - Explicit matter and project identity.
 * @param signal - Carrier cancellation signal.
 * @returns Case summary carrying the selected project identity.
 */
@Remote('readProjectCaseSummary') readProjectCaseSummary(ref: ProjectRef, signal: AbortSignal): Promise<ProjectCaseSummary>

/**
 * List immutable versions for one figure in an explicit project.
 * @param ref - Explicit matter and project identity.
 * @param figureId - Figure identity.
 * @param signal - Carrier cancellation signal.
 * @returns Current version first, then historical versions carrying the project identity.
 */
@Remote('listProjectFigureVersions') listProjectFigureVersions( ref: ProjectRef, figureId: string, signal: AbortSignal, ): Promise<readonly ProjectWorkbenchFigureVersion[]>

/**
 * Read one current figure snapshot in an explicit project.
 * @param ref - Explicit matter and project identity.
 * @param figureId - Current figure id.
 * @param signal - Carrier cancellation signal.
 * @returns Current snapshot carrying the selected project identity.
 */
@Remote('readProjectFigureSnapshot') readProjectFigureSnapshot( ref: ProjectRef, figureId: string, signal: AbortSignal, ): Promise<ProjectFigureCaseSnapshot>

/**
 * Read one historical figure snapshot in an explicit project.
 * @param ref - Explicit matter and project identity.
 * @param figureId - Figure id bound by the artifact.
 * @param artifactRef - Immutable drawing artifact reference.
 * @param signal - Carrier cancellation signal.
 * @returns Historical snapshot carrying the selected project identity.
 */
@Remote('readProjectFigureVersionSnapshot') readProjectFigureVersionSnapshot( ref: ProjectRef, figureId: string, artifactRef: string, signal: AbortSignal, ): Promise<ProjectFigureCaseSnapshot>

/**
 * Read current SVG media for one figure in an explicit project.
 * @param ref - Explicit matter and project identity.
 * @param figureId - Figure identity.
 * @param signal - Carrier cancellation signal.
 * @returns SVG media carrying the selected project identity.
 */
@Remote('readProjectFigureMedia') readProjectFigureMedia( ref: ProjectRef, figureId: string, signal: AbortSignal, ): Promise<ProjectWorkbenchFigureMediaPayload>

/**
 * Read historical SVG media for one figure in an explicit project.
 * @param ref - Explicit matter and project identity.
 * @param figureId - Figure identity.
 * @param artifactRef - Immutable drawing artifact reference.
 * @param signal - Carrier cancellation signal.
 * @returns Historical SVG media carrying the selected project identity.
 */
@Remote('readProjectFigureVersionMedia') readProjectFigureVersionMedia( ref: ProjectRef, figureId: string, artifactRef: string, signal: AbortSignal, ): Promise<ProjectWorkbenchFigureMediaPayload>

/**
 * Resolve one specification paragraph in an explicit project.
 * @param ref - Explicit matter and project identity.
 * @param paragraphRef - Specification paragraph locator.
 * @param signal - Carrier cancellation signal.
 * @returns Paragraph result carrying the selected project identity.
 */
@Remote('readProjectSpecificationParagraph') readProjectSpecificationParagraph( ref: ProjectRef, paragraphRef: string, signal: AbortSignal, ): Promise<ProjectWorkbenchSpecificationParagraph>

/**
 * Build the coverage matrix for one figure in an explicit project.
 * @param request - Project, figure, and coverage inputs.
 * @param signal - Carrier cancellation signal.
 * @returns Coverage result carrying the selected project identity.
 */
@Remote('readProjectCoverageMatrix') readProjectCoverageMatrix( request: ProjectFigureCoverageMatrixRequest, signal: AbortSignal, ): Promise<ProjectFigureCoverageMatrixResult>

/**
 * List read-only CAD review threads for one figure in an explicit project.
 * @param request - Explicit project, figure and DTO version.
 * @param signal - Carrier cancellation signal.
 * @returns Project-scoped review threads and projections.
 */
@Remote('listProjectCadSourceReviewThreads') listProjectCadSourceReviewThreads( request: ProjectCadSourceReviewThreadsRequest, signal: AbortSignal, ): Promise<ProjectCadSourceReviewThreadsResult>

/**
 * Compare two immutable figure versions in an explicit project.
 * @param request - Project, figure, artifact refs, and optional review inputs.
 * @param signal - Carrier cancellation signal.
 * @returns Version-review result carrying the selected project identity.
 */
@Remote('compareProjectFigureVersions') compareProjectFigureVersions( request: ProjectFigureVersionReviewRequest, signal: AbortSignal, ): Promise<ProjectFigureVersionReviewResult>

/**
 * Apply one restricted annotation patch and publish a shadow revision awaiting approval.
 * @param request - Patch bound to the current artifact ref, digest, and SVG hash.
 * @param signal - Carrier cancellation signal.
 * @returns structured applied/awaiting/rejected/stale/conflict result.
 */
@Remote('applyAnnotationPatch') applyAnnotationPatch(request: AnnotationPatchRequest, signal: AbortSignal): Promise<AnnotationPatchResult>

/**
 * Re-approve one current shadow revision with a newly signed semantic receipt.
 * @param request - Approval request bound to the pending artifact and semantic digest.
 * @param signal - Carrier cancellation signal.
 * @returns structured applied/rejected/stale/conflict result.
 */
@Remote('approveRevision') approveRevision(request: RevisionApprovalRequest, signal: AbortSignal): Promise<AnnotationPatchResult>

/**
 * Apply one restricted annotation patch to an explicitly selected managed project.
 * @param request - Patch bound to a project, figure, artifact, digest, and SVG hash.
 * @param signal - Carrier cancellation signal.
 * @returns Project-bound revision result.
 */
@Remote('applyProjectAnnotationPatch') applyProjectAnnotationPatch( request: ProjectAnnotationPatchRequest, signal: AbortSignal, ): Promise<ProjectAnnotationPatchResult>

/**
 * Approve one shadow revision inside an explicitly selected managed project.
 * @param request - Approval bound to a project and exact shadow artifact.
 * @param signal - Carrier cancellation signal.
 * @returns Project-bound revision result.
 */
@Remote('approveProjectRevision') approveProjectRevision( request: ProjectRevisionApprovalRequest, signal: AbortSignal, ): Promise<ProjectAnnotationPatchResult>
```

Types: [AnnotationPatchRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [AnnotationPatchResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [CadSourceReviewThreadsRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [CadSourceReviewThreadsResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [CaseSummary](../../packages/patent/patent-workbench/README.md#use-this-package) · [FigureCaseSnapshot](../../packages/patent/patent-workbench/README.md#use-this-package) · [FigureCoverageMatrixRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [FigureCoverageMatrixResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [FigureVersionReviewRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [FigureVersionReviewResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectAnnotationPatchRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectAnnotationPatchResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectCadSourceReviewThreadsRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectCadSourceReviewThreadsResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectCaseSummary](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectFigureCaseSnapshot](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectFigureCoverageMatrixRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectFigureCoverageMatrixResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectFigureVersionReviewRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectFigureVersionReviewResult](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectRef](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectRevisionApprovalRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectWorkbenchCatalog](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectWorkbenchFigureMediaPayload](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectWorkbenchFigureVersion](../../packages/patent/patent-workbench/README.md#use-this-package) · [ProjectWorkbenchSpecificationParagraph](../../packages/patent/patent-workbench/README.md#use-this-package) · [RevisionApprovalRequest](../../packages/patent/patent-workbench/README.md#use-this-package) · [WorkbenchFigureMediaPayload](../../packages/patent/patent-workbench/README.md#use-this-package) · [WorkbenchFigureVersion](../../packages/patent/patent-workbench/README.md#use-this-package) · [WorkbenchSpecificationParagraph](../../packages/patent/patent-workbench/README.md#use-this-package)

Source: [`packages/patent/patent-workbench/src/rpc.ts`](../../packages/patent/patent-workbench/src/rpc.ts)

<a id="ctxpatentworkflow--patentworkflow"></a>

### `ctx.patentWorkflow` — `PatentWorkflow`

PatentWorkflow service: the patent execution pipeline (ctx.patentWorkflow), which runs workflow manifests, drives the plantask HITL state machine, and holds the case-docket issue schema whose blocking and terminal grades the state machine's transition guards enforce. `Config.maxRounds` bounds the replanning rounds one case may spend. Approval is an optional seam read via ctx.get('approval'); storage-backed file products are caller-provided stores (see the package README). The constructor registers patent-core's built-in atoms only: the eleven atoms that `@deepseek-ai/dsh-patent-tools` registers (`admissibility`, `draft-specification`, `eligibility`, `figure-analysis`, `figure-consistency`, `legal-gaps`, `response-check`, `response-ledger`, `slop-gate`, `spec-check`, `tighten`) are absent unless that plugin is mounted or the caller injects their contracts and handlers through the run options, and a manifest declaring one of them fails the unknown-atom check before any stage executes.

The built-in `draft-quality-ledger` folds the five gate verdicts into a matrix with a 0–100 scalar and a four-level readiness (`checks-clear`, `revision-required`, `blocking-follow-up`, `undetermined`); with `profile: filing` it folds the seven filing-review gates into the same summary fields, including figure consistency and draft review. The readiness line is the summary's second line and mirrors the `legal-gaps` block/warn severities, not a legal filing conclusion. A revision-ledger entry clears only when the model marks it resolved; dismissed and unclassified entries keep the revision gate open for human review.

```ts cordis-catalog
/**
 * Run a workflow manifest via the ported executor. When an agent is given,
 * the run result is appended to its session as a patent/workflow-run event.
 * @param manifest - the workflow to run.
 * @param wctx - the workflow context (caseId/input + stage state).
 * @param executor - fallback stage executor for stages without an atom.
 * @param options - handlers/atoms/provider/persist/approvalGrants/runId.
 * @param agent - optional agent whose session records the run.
 * @returns the run result (also persisted via options.persist when given).
 */
async runWorkflow( manifest: WorkflowManifest, wctx: WorkflowContext, executor?: StageExecutor, options?: WorkflowRunOptions, agent?: PatentAgent, ): Promise<WorkflowRunResult>

/**
 * Append one compiled plan to the calling agent's session as an ignorable record.
 * @param agent - session-owning agent; when absent nothing is logged.
 * @param selection - the compiled plan selection.
 * @param runId - caller-supplied run identity, when any.
 */
appendPlanCompiledEvent( agent: PatentAgent | undefined, selection: PlanSelection, runId?: string, ): void

/**
 * Drive a plantask plan through planning → awaiting_approval → executing.
 * A versioned `patent/plantask-recovery` event is the authority; a storage
 * domain indexes the latest record by normalized workspace and matter.
 * The awaiting_approval gate resolves through ctx.get('approval'); without an
 * approval service the plan fails closed (replanning with a feedback) rather
 * than auto-approving. Set options.autoApprove to false to leave the plan
 * pending for an out-of-band approve/reject.
 * @param agent - the owner whose Session records the durable recovery event.
 * @param caseId - matter identity within the owner's workspace.
 * @param planSteps - the ordered plan steps to sync into tasks (non-empty).
 * @param options - autoApprove and approvalReason.
 * @returns the final plantask state plus tasks and the approval outcome.
 */
async runPlantask( agent: PatentAgent, caseId: string, planSteps: string[], options?: PlantaskRunOptions, ): Promise<PlantaskRunResult>

/**
 * Decide a durable plantask owned by the supplied Session. Only the owner
 * Session that recorded the recovery event may approve it.
 * @param agent - the owner Session's agent.
 * @param caseId - matter identity recorded in the recovery event.
 * @param decision - expected generation and optional canonical workspace identity.
 * @returns the final plantask state, tasks, and approval outcome.
 */
async approve(agent: PatentAgent, caseId: string, decision: PlantaskApprovalDecision): Promise<PlantaskRunResult>

/**
 * Reject a durable plantask owned by the supplied Session and roll back to
 * replanning unless the recorded round cap is already exhausted.
 * @param agent - the owner Session's agent.
 * @param caseId - matter identity recorded in the recovery event.
 * @param decision - expected generation, optional workspace identity, and rejection feedback.
 * @returns the final plantask state, tasks, and approval outcome.
 */
async reject(agent: PatentAgent, caseId: string, decision: PlantaskRejectionDecision): Promise<PlantaskRunResult>
```

Source: [`packages/patent/patent-workflow/src/index.ts`](../../packages/patent/patent-workflow/src/index.ts)

<a id="ctxpatentwriting--patentwritingservice"></a>

### `ctx.patentWriting` — `PatentWritingService`

Typert Remote host service exposing committed writing documents and PDF materials plus candidate staging over `ctx.patentCase`. Every read and write reaches case data through that public service and its host-only writer capability.

```ts cordis-catalog
/**
 * List managed cases visible to the current caller in the configured workspace.
 * Visibility is filtered by per-case read authorization only; action restrictions
 * govern matter-scoped calls rather than case discovery.
 * @param signal - Call cancellation signal.
 * @returns Sorted stable case identities.
 */
@Remote('listAuthorizedMatters') listAuthorizedMatters(signal: AbortSignal): Promise<readonly MatterId[]>

/**
 * Read committed project and document metadata for one managed case.
 * @param matterId - Managed case identity.
 * @param signal - Call cancellation signal.
 * @returns Projects and their committed documents.
 */
@Remote({ name: 'openCase', resources: { 'patent-matter': matterId => matterId } }) openCase(matterId: MatterId, signal: AbortSignal): Promise<WritingCaseDetail>

/**
 * List committed documents in one project of a managed case.
 * @param matterId - Managed case identity.
 * @param projectId - Project identity.
 * @param signal - Call cancellation signal.
 * @returns Documents sorted by relative path and resource identity.
 */
@Remote({ name: 'listDocuments', resources: { 'patent-matter': matterId => matterId } }) listDocuments( matterId: MatterId, projectId: ProjectId, signal: AbortSignal, ): Promise<readonly WritingDocumentInfo[]>

/**
 * Read one exact committed document revision, or the unique committed head.
 * @param matterId - Managed case identity.
 * @param resourceId - Document resource identity.
 * @param revisionId - Exact revision, or `null` for the unique committed head.
 * @param signal - Call cancellation signal.
 * @returns Document metadata and decoded UTF-8 content.
 */
@Remote({ name: 'readDocument', resources: { 'patent-matter': matterId => matterId } }) readDocument( matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null, signal: AbortSignal, ): Promise<WritingDocumentContent>

/**
 * Analyze one exact committed document revision with deterministic source offsets.
 * @param matterId - Managed case identity.
 * @param resourceId - Document resource identity.
 * @param revisionId - Exact revision, or `null` for the unique committed head.
 * @param signal - Call cancellation signal.
 * @returns Sections, claims, and numbering issues bound to the exact revision.
 */
@Remote({ name: 'analyzeDocument', resources: { 'patent-matter': matterId => matterId } }) analyzeDocument( matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null, signal: AbortSignal, ): Promise<DocumentAnalysisResult>

/**
 * List bounded committed PDF materials in one managed case.
 * @param matterId - Managed case identity.
 * @param signal - Call cancellation signal.
 * @returns Materials up to the configured limit with an explicit truncation flag.
 */
@Remote({ name: 'listMaterials', resources: { 'patent-matter': matterId => matterId } }) listMaterials(matterId: MatterId, signal: AbortSignal): Promise<WritingMaterialListResult>

/**
 * Read bounded PDF bytes for one exact committed material revision or unique head.
 * @param matterId - Managed case identity.
 * @param resourceId - Material resource identity.
 * @param revisionId - Exact revision, or `null` for the unique committed head.
 * @param signal - Call cancellation signal.
 * @returns Material metadata and base64-encoded PDF bytes.
 */
@Remote({ name: 'openMaterial', resources: { 'patent-matter': matterId => matterId } }) openMaterial( matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null, signal: AbortSignal, ): Promise<WritingMaterialContent>

/**
 * Stage a new document resource candidate without publishing a commit.
 * @param matterId - Managed case identity.
 * @param request - Idempotent create request.
 * @param signal - Call cancellation signal.
 * @returns Candidate identity and staged content digest.
 */
@Remote({ name: 'createDocumentCandidate', resources: { 'patent-matter': matterId => matterId } }) createDocumentCandidate( matterId: MatterId, request: CreateDocumentCandidateRequest, signal: AbortSignal, ): Promise<DocumentCandidateResult>

/**
 * Stage a new revision candidate for an existing document without publishing a commit.
 * @param matterId - Managed case identity.
 * @param request - Idempotent save request bound to the current head revision.
 * @param signal - Call cancellation signal.
 * @returns Candidate identity and staged content digest.
 */
@Remote({ name: 'saveDocumentCandidate', resources: { 'patent-matter': matterId => matterId } }) saveDocumentCandidate( matterId: MatterId, request: SaveDocumentCandidateRequest, signal: AbortSignal, ): Promise<DocumentCandidateResult>

/**
 * List committed text revisions of one document, oldest first.
 * @param matterId - Managed case identity.
 * @param resourceId - Document resource identity.
 * @param signal - Call cancellation signal.
 * @returns Committed revisions ordered by creation time and revision identity.
 */
@Remote({ name: 'listDocumentVersions', resources: { 'patent-matter': matterId => matterId } }) listDocumentVersions( matterId: MatterId, resourceId: ResourceId, signal: AbortSignal, ): Promise<WritingDocumentVersion[]>

/**
 * Stage a new candidate whose content is copied from an older exact committed revision.
 * @param matterId - Managed case identity.
 * @param request - Operation identity, document, current base, and source revision.
 * @param signal - Call cancellation signal.
 * @returns Staged candidate identity and copied content digest.
 */
@Remote({ name: 'restoreDocumentCandidate', resources: { 'patent-matter': matterId => matterId } }) restoreDocumentCandidate( matterId: MatterId, request: RestoreDocumentCandidateRequest, signal: AbortSignal, ): Promise<DocumentCandidateResult>

/**
 * Stage a path change candidate while preserving document identity and old version metadata.
 * @param matterId - Managed case identity.
 * @param request - Operation identity, document, current base, and new project path.
 * @param signal - Call cancellation signal.
 * @returns Staged candidate identity and metadata record.
 */
@Remote({ name: 'renameDocumentCandidate', resources: { 'patent-matter': matterId => matterId } }) renameDocumentCandidate( matterId: MatterId, request: RenameDocumentCandidateRequest, signal: AbortSignal, ): Promise<DocumentCandidateResult>

/**
 * Adopt a ready candidate into a commit, publish its revision, and materialize a readable file.
 * @param matterId - Managed case identity.
 * @param request - Commit operation identity, candidate identity, and optional readable path.
 * @param signal - Call cancellation signal.
 * @returns Commit, revision, digest, and materialization result.
 */
@Remote({ name: 'adoptDocumentCandidate', resources: { 'patent-matter': matterId => matterId } }) adoptDocumentCandidate( matterId: MatterId, request: AdoptDocumentCandidateRequest, signal: AbortSignal, ): Promise<AdoptedDocumentResult>

/**
 * Write one local recovery draft when its edit sequence is newer than the stored draft.
 * @param matterId - Managed case identity.
 * @param request - Draft scope, increasing edit sequence, and current editor text.
 * @param signal - Call cancellation signal.
 * @returns Whether the sequence was applied and the retained draft.
 */
@Remote({ name: 'writeRecoveryDraft', resources: { 'patent-matter': matterId => matterId } }) writeRecoveryDraft( matterId: MatterId, request: WriteRecoveryDraftRequest, signal: AbortSignal, ): Promise<WriteRecoveryDraftResult>

/**
 * Read the local recovery draft for one exact editor scope, if present.
 * @param matterId - Managed case identity.
 * @param scope - Resource, base revision, editor instance, and optional profile.
 * @param signal - Call cancellation signal.
 * @returns Stored draft or `null`.
 */
@Remote({ name: 'readRecoveryDraft', resources: { 'patent-matter': matterId => matterId } }) readRecoveryDraft( matterId: MatterId, scope: RecoveryDraftScope, signal: AbortSignal, ): Promise<WritingRecoveryDraft | null>

/**
 * Remove the local recovery draft for one exact editor scope.
 * @param matterId - Managed case identity.
 * @param scope - Resource, base revision, editor instance, and optional profile.
 * @param signal - Call cancellation signal.
 * @returns Whether a stored draft was removed.
 */
@Remote({ name: 'clearRecoveryDraft', resources: { 'patent-matter': matterId => matterId } }) clearRecoveryDraft( matterId: MatterId, scope: RecoveryDraftScope, signal: AbortSignal, ): Promise<ClearRecoveryDraftResult>

/**
 * Create or replay one immutable named snapshot from an exact committed document revision.
 * @param matterId - Managed case identity.
 * @param request - Idempotent snapshot operation, document, exact revision or head, and name.
 * @param signal - Call cancellation signal.
 * @returns Snapshot metadata and commit identity.
 */
@Remote({ name: 'createDocumentSnapshot', resources: { 'patent-matter': matterId => matterId } }) createDocumentSnapshot( matterId: MatterId, request: CreateDocumentSnapshotRequest, signal: AbortSignal, ): Promise<CreatedDocumentSnapshotResult>

/**
 * List immutable named snapshots captured for one managed document.
 * @param matterId - Managed case identity.
 * @param resourceId - Document resource identity.
 * @param signal - Call cancellation signal.
 * @returns Snapshots sorted by creation time, name, and record identity.
 */
@Remote({ name: 'listDocumentSnapshots', resources: { 'patent-matter': matterId => matterId } }) listDocumentSnapshots( matterId: MatterId, resourceId: ResourceId, signal: AbortSignal, ): Promise<WritingDocumentSnapshotInfo[]>

/**
 * Stage a new revision candidate whose content is copied from a named snapshot.
 * @param matterId - Managed case identity.
 * @param request - Operation identity, document, current base, and snapshot record digest.
 * @param signal - Call cancellation signal.
 * @returns Staged candidate identity and copied content digest.
 */
@Remote({ name: 'restoreDocumentSnapshotCandidate', resources: { 'patent-matter': matterId => matterId } }) restoreDocumentSnapshotCandidate( matterId: MatterId, request: RestoreDocumentSnapshotRequest, signal: AbortSignal, ): Promise<DocumentCandidateResult>

/**
 * Export one exact committed document revision to a new workspace file without overwriting existing paths.
 * @param matterId - Managed case identity.
 * @param request - Document, exact revision or head, format label, and destination path.
 * @param signal - Call cancellation signal.
 * @returns Exported revision identity, digest, path, and byte length.
 */
@Remote({ name: 'exportDocument', resources: { 'patent-matter': matterId => matterId } }) exportDocument( matterId: MatterId, request: ExportDocumentRequest, signal: AbortSignal, ): Promise<ExportedDocumentResult>

/**
 * Project one committed DOCX writing document or adopted file revision into text and recoverable problems.
 * @param matterId - Managed case identity.
 * @param resourceId - Writing document or adopted file resource identity.
 * @param revisionId - Exact revision, or `null` for the unique committed head.
 * @param signal - Call cancellation signal.
 * @returns Projected text, sections, and recoverable problems with exact source identity.
 */
@Remote({ name: 'extractDocxDocument', resources: { 'patent-matter': matterId => matterId } }) extractDocxDocument( matterId: MatterId, resourceId: ResourceId, revisionId: RevisionId | null, signal: AbortSignal, ): Promise<WritingDocxContent>

/**
 * Read the cached rebuildable case index without rebuilding it.
 * Loads the current case projection to evaluate active restrictions before returning the cached summary.
 * @param matterId - Managed case identity.
 * @param signal - Call cancellation signal.
 * @returns Cached index summary, or `null` when absent or stale.
 */
@Remote({ name: 'readLocalIndex', resources: { 'patent-matter': matterId => matterId } }) readLocalIndex(matterId: MatterId, signal: AbortSignal): Promise<WritingLocalIndex | null>

/**
 * Rebuild and return the derived case index from immutable package files after rechecking write access and restrictions.
 * @param matterId - Managed case identity.
 * @param signal - Call cancellation signal.
 * @returns Fresh index summary.
 */
@Remote({ name: 'rebuildLocalIndex', resources: { 'patent-matter': matterId => matterId } }) rebuildLocalIndex(matterId: MatterId, signal: AbortSignal): Promise<WritingLocalIndex>
```

Types: [AdoptDocumentCandidateRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [AdoptedDocumentResult](../../packages/patent/patent-writing/README.md#use-this-package) · [ClearRecoveryDraftResult](../../packages/patent/patent-writing/README.md#use-this-package) · [CreateDocumentCandidateRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [CreateDocumentSnapshotRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [CreatedDocumentSnapshotResult](../../packages/patent/patent-writing/README.md#use-this-package) · [DocumentAnalysisResult](../../packages/patent/patent-writing/README.md#use-this-package) · [DocumentCandidateResult](../../packages/patent/patent-writing/README.md#use-this-package) · [ExportDocumentRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [ExportedDocumentResult](../../packages/patent/patent-writing/README.md#use-this-package) · [MatterId](../../packages/patent/patent-case/README.md#protocol-behavior) · [RecoveryDraftScope](../../packages/patent/patent-writing/README.md#use-this-package) · [RenameDocumentCandidateRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [ResourceId](../../packages/patent/patent-case/README.md#protocol-behavior) · [RestoreDocumentCandidateRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [RestoreDocumentSnapshotRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [RevisionId](../../packages/patent/patent-case/README.md#protocol-behavior) · [SaveDocumentCandidateRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [WriteRecoveryDraftRequest](../../packages/patent/patent-writing/README.md#use-this-package) · [WriteRecoveryDraftResult](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingCaseDetail](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingDocumentContent](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingDocumentInfo](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingDocumentSnapshotInfo](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingDocumentVersion](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingDocxContent](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingLocalIndex](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingMaterialContent](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingMaterialListResult](../../packages/patent/patent-writing/README.md#use-this-package) · [WritingRecoveryDraft](../../packages/patent/patent-writing/README.md#use-this-package)

Source: [`packages/patent/patent-writing/src/service.ts`](../../packages/patent/patent-writing/src/service.ts)

<a id="ctxwritingpatterns--writingpatternsservice"></a>

### `ctx.writingPatterns` — `WritingPatternsService`

The writing-pattern capability seam: the patterns each workflow stage declared in `stagePatterns`, resolved against the loaded corpus at plugin load. An atom reads its stage's patterns here instead of reaching into the store, so the deployment's stage policy stays in `cordis.yml`.

```ts cordis-catalog
/**
 * The patterns one workflow stage declared, in declaration order.
 * @param stageId - the workflow stage id.
 * @returns the stage's patterns.
 * @throws WritingPatternError when the deployment declared no patterns for the stage.
 */
patternsForStage(stageId: string): readonly WritingPattern[]

/**
 * The `<writing_skills>` block of one workflow stage's declared patterns.
 * @param stageId - the workflow stage id.
 * @returns the compiled block.
 * @throws WritingPatternError when the deployment declared no patterns for the stage.
 */
compiledForStage(stageId: string): string

/**
 * Stage ids the deployment declared, in configuration order.
 * @returns the declared stage ids.
 */
stageIds(): readonly string[]
```

Source: [`packages/patent/writing-patterns/src/index.ts`](../../packages/patent/writing-patterns/src/index.ts)
<!-- END GENERATED cordis-surface -->

## The ModelPort contract

`@deepseek-ai/dsh-patent-core` is a pure TypeScript library (no `ctx` dependency, no `node:fs` imports) holding the patent-domain engines ported from Sati: the atoms `StageProvider`/`StageHandler` vocabulary, the claim-chart engine, the constitutional rule protocol types and text utilities, and the IPC classifier; host and persistence adapters (session cwd, case paths, JSON stores, checkpoints, claim-chart persistence, evidence-rule loading, IPC standards lookup) live in `@deepseek-ai/dsh-patent-core-host`. Its settled ModelPort contract is the canonical LLM-call vocabulary:

```ts type-equiv
/**
 * The patent-domain LLM port: an async iterable of canonical events for one request.
 * Implementations adapt the harness LlmRuntime.stream vocabulary (P2.1).
 */
interface PatentModelPort {
  stream(request: PatentModelRequest, signal?: AbortSignal): AsyncIterable<PatentModelEvent>
  /**
   * Provider route this port sends on. A fixed port reports the route it was
   * built with; a deployment-default port reports the route its next call
   * resolves. A model-call log records it as the call's envelope, so "which
   * provider/model produced this stage output" is answerable without the port's
   * creator; a fail-loud or injected test port has no route and logs none.
   */
  route?: { provider: string; model: string }
  /**
   * Rebind this port to one session identity, so every request it serves carries
   * `sessionId` on the harness call. A call a plugin makes outside the agent loop
   * is otherwise unattributable, and the keyless replay (which keys recorded
   * scripts by session) cannot re-serve it. Absent on injected test ports, whose
   * calls never need to bind to a recorded script.
   * @param sessionId - the session whose log records the calls.
   * @returns a port serving the same route under that session identity.
   */
  bindSession?(sessionId: NonNullable<GenerateOptions['sessionId']>): PatentModelPort
  /**
   * Derive a port sending on another provider/model route while keeping this
   * port's call controls. A deployment-default port implements this so a call
   * can follow the calling Agent's current model; a port built for an explicit
   * Config route or an injected test port omits it, pinning its own route.
   * Session binding is not inherited: bind the derived port when the call needs
   * a session identity (`loggedPatentModel` routes before it binds).
   * @param route - the provider and model the derived port sends on.
   * @returns a port on that route.
   */
  withRoute?(route: { provider: string; model: string }): PatentModelPort
}
```

The P2.1 adapter `createLlmModelPort(stream, { provider, model })` maps the dsh `LlmRuntime.stream(options: GenerateOptions): AsyncIterable<StreamChunk>` vocabulary into `PatentModelRequest`/`PatentModelEvent` canonical form, and `collectPortText` bridges the port back to the string the LLM-dependent atoms use; provider selection stays with the harness `ctx.llm` adapters and the `agent/request` waterfall (the Sati router is not ported). A tool that calls the model from inside its own body binds the port with `bindSession(agent.session.id)` first, so the call carries the session identity and `patent/model-call` can record it (see [patent-workflow](../../packages/patent/patent-workflow/README.md)). A port that resolves the deployment default instead implements `withRoute`, so `loggedPatentModel` moves the call onto the model the calling Agent's next step uses; the default itself is read when each call starts.

## Capability contracts and proof presentation

`@deepseek-ai/dsh-patent-capabilities` is shared by `patent-tools`, `patent-filing`, and legal-authority consumers. It owns the `patentFilingManaged` and `patentFigureCapabilities` service keys and structural records, the closed `TrustMode` (`minimal`, `strong`) and `ProofLevel` (`internal-recorded`, `release-reviewed`, `externally-verifiable`) fields, proof presentation keys, and legal-asset source and maintenance records. `projectProofPresentation()` maps a trust mode, proof level, scenario (`legal-authority`, `delivery-approval`, or `page-count`), and optional evidence-supported levels into stable semantic keys, an allowance decision, and mandatory limitation keys without returning localized copy; `minimal` never permits `externally-verifiable`, and `delivery-approval` permits only `internal-recorded` under `minimal`. Legal-asset proof resolves only the facts used by a call and reaches `release-reviewed` only when current named reviews, current maintenance, and the supplied `PackageOrigins` identity and eligibility all agree. Missing or failed evidence remains `internal-recorded` with explicit reasons. The package registers no service, tool, prompt section, or Session event. [The package README](../../packages/patent/patent-capabilities/README.md) owns the records, limitation keys, scenario limits, and host rules.
