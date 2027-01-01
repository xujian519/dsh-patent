/**
 * Remote API of the read-only patent figure workbench.
 *
 * Each method delegates to {@link WorkbenchCaseReader} and maps domain
 * failures to one typed Remote failure carrying the stable workbench error.
 * No method writes to the case directory.
 * @module @deepseek-ai/dsh-patent-workbench/rpc
 */

import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import { resolveApprovalSignerSettings } from '@deepseek-ai/dsh-patent-core'
import type { CaseId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { createApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchCaseReader } from './case-reader.ts'
import type { WorkbenchCaseSource, WorkbenchRevisionCommands } from './case-source.ts'
import { WorkbenchReadError, workbenchErrorOf } from './errors.ts'
import { ManagedWorkbenchCaseReader } from './managed-case-source.ts'
import { assertProjectRef, ManagedWorkbenchProjectReader } from './project-workbench-reader.ts'
import { ManagedWorkbenchRevisionWriter } from './managed-revision-writer.ts'
import { WorkbenchRevisionWriter } from './revision-writer.ts'
import {
  resolveWorkbenchStorage,
  type WorkbenchConfigMode,
  type WorkbenchEffectiveStorage,
  type WorkbenchStorageConfig,
} from './storage-mode.ts'
import type { WorkbenchCapabilityOptions } from './validation.ts'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  CadSourceReviewThreadsRequest,
  CadSourceReviewThreadsResult,
  FigureCaseSnapshot,
  FigureCoverageMatrixRequest,
  FigureCoverageMatrixResult,
  FigureVersionReviewRequest,
  FigureVersionReviewResult,
  ProjectCaseSummary,
  ProjectCadSourceReviewThreadsRequest,
  ProjectCadSourceReviewThreadsResult,
  ProjectAnnotationPatchRequest,
  ProjectAnnotationPatchResult,
  ProjectFigureCoverageMatrixRequest,
  ProjectFigureCoverageMatrixResult,
  ProjectFigureVersionReviewRequest,
  ProjectFigureVersionReviewResult,
  ProjectRef,
  ProjectRevisionApprovalRequest,
  ProjectWorkbenchCatalog,
  ProjectWorkbenchFigureMediaPayload,
  ProjectWorkbenchFigureVersion,
  ProjectWorkbenchSpecificationParagraph,
  ProjectFigureCaseSnapshot,
  RevisionApprovalRequest,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from './types.ts'

function annotationPatchRequestFor(request: ProjectAnnotationPatchRequest): AnnotationPatchRequest {
  const { project, ...fields } = request
  return { ...fields, caseId: brandString<CaseId>(project.matterId) }
}

function projectAnnotationResult(result: AnnotationPatchResult, projectId: ProjectRef['projectId']): ProjectAnnotationPatchResult {
  const { snapshot, ...fields } = result
  return {
    ...fields,
    projectId,
    ...(snapshot === undefined ? {} : { snapshot: { ...snapshot, projectId } }),
  }
}

/** Deployment configuration for the patent figure workbench. */
export interface Config {
  /**
   * Case storage selector. `legacy` reads and writes the compatibility directory
   * layout at `caseRoot`; `managed` reads committed packages through
   * `ctx.patentCase`; `device` follows the device-local workspace confirmation
   * (`legacy` or `managed-local`). Defaults to `legacy`.
   */
  readonly mode?: WorkbenchConfigMode
  /**
   * Directory containing `<caseId>/` case directories; blank or absent exposes
   * an empty workbench. Relative paths resolve against the Host process cwd.
   * Ignored in `managed` mode, which never falls back to directory scanning.
   */
  readonly caseRoot?: string
  /** Authorized workspace root containing managed case packages; required in `managed` and `device` modes. */
  readonly workspaceRoot?: string
  /**
   * Enables restricted annotation editing and revision approval; defaults to false.
   * Enabling requires `approvalIssuer` and `approvalKey`.
   */
  readonly restrictedEdit?: boolean
  /** Deployment issuer recorded in signed `figure-semantic` receipts. */
  readonly approvalIssuer?: string
  /** Deployment HMAC signing key for semantic receipts; never sent to clients. */
  readonly approvalKey?: string
  /** Enables the D4 technical-feature coverage-matrix endpoint and capability row. */
  readonly coverageMatrix?: boolean
  /** Reports the formal mechanical structure capability when the Host enables it. */
  readonly mechanicalStructure?: boolean
  /** Reports the formal mechanical assembly capability when the Host enables it. */
  readonly mechanicalAssembly?: boolean
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Figure workbench reads and restricted revisions over legacy or managed projections. */
    patentWorkbench: PatentWorkbenchService
  }
}

/**
 * Remote service exposing read-only case snapshots and, when configured,
 * restricted annotation revisions with explicit semantic re-approval.
 */
export class PatentWorkbenchService extends TypertRemoteService {
  /** Loader schema for the workbench configuration. */
  static Config: z<Config> = z.object({
    mode: z.union(['legacy', 'managed', 'device']).default('legacy'),
    caseRoot: z.string(),
    workspaceRoot: z.string(),
    restrictedEdit: z.boolean().default(false),
    approvalIssuer: z.string().default(''),
    approvalKey: z.string().default(''),
    coverageMatrix: z.boolean().default(false),
    mechanicalStructure: z.boolean().default(false),
    mechanicalAssembly: z.boolean().default(false),
  })

  private readonly modeConfig: WorkbenchStorageConfig
  private readonly legacyReader: WorkbenchCaseReader
  private readonly writer: WorkbenchRevisionWriter
  private readonly capabilityOptions: WorkbenchCapabilityOptions
  private readonly restrictedEdit: boolean
  private readonly approvalIssuer: string
  private readonly approvalKey: string

  /**
   * @param ctx - Host context owning the service lifetime.
   * @param config - Configured case root, restricted-edit flag, and approval signer.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'patentWorkbench')
    const mode: WorkbenchConfigMode = config.mode ?? 'legacy'
    const workspaceRoot = config.workspaceRoot?.trim()
    if (mode === 'managed' || mode === 'device') {
      if (workspaceRoot === undefined || workspaceRoot === '') {
        throw new HarnessError('patent-workbench 在 managed 或 device 模式下必须配置 workspaceRoot', 'INVALID_CONFIG')
      }
      this.modeConfig = { mode, workspaceRoot }
    } else {
      this.modeConfig = { mode: 'legacy' }
    }
    const restrictedEdit = config.restrictedEdit === true
    const approval = resolveApprovalSignerSettings(
      { issuer: config.approvalIssuer, signingKey: config.approvalKey },
      { allowEmptyStringPair: true },
    )
    if (approval.kind === 'invalid') {
      throw new HarnessError(
        `patent-workbench 的 approvalIssuer 与 approvalKey 配置无效：${approval.reason}`,
        'INVALID_CONFIG',
      )
    }
    if (restrictedEdit && approval.kind !== 'configured') {
      throw new HarnessError('patent-workbench 启用 restrictedEdit 时必须配置 approvalIssuer 与 approvalKey', 'INVALID_CONFIG')
    }
    const approvalIssuer = approval.kind === 'configured' ? approval.signer.issuer : ''
    const approvalKey = approval.kind === 'configured' ? approval.signer.signingKey : ''
    const approvals = approval.kind === 'configured'
      ? createApprovalReceiptVerifier({ trustedIssuers: [approvalIssuer], signatureKey: approvalKey })
      : undefined
    this.capabilityOptions = {
      coverageMatrix: config.coverageMatrix === true,
      mechanicalStructure: config.mechanicalStructure === true,
      mechanicalAssembly: config.mechanicalAssembly === true,
    }
    this.restrictedEdit = restrictedEdit
    this.approvalIssuer = approvalIssuer
    this.approvalKey = approvalKey
    this.legacyReader = new WorkbenchCaseReader(config.caseRoot, {
      restrictedEdit,
      ...(approvals === undefined ? {} : { approvals }),
      capabilities: this.capabilityOptions,
    })
    this.writer = new WorkbenchRevisionWriter(config.caseRoot, this.legacyReader, {
      restrictedEdit,
      approvalIssuer,
      approvalKey,
    })
  }

  /**
   * List every case summary in the configured root.
   * @param signal - Carrier cancellation signal.
   * @returns read-only case summaries.
   */
  @Remote('listCases')
  listCases(signal: AbortSignal): Promise<readonly CaseSummary[]> {
    return this.read(signal, reader => reader.listCaseSummaries(signal))
  }

  /**
   * List committed workbench projects across cases authorized for this call.
   * @param signal - Carrier cancellation signal.
   * @returns Managed project choices, or an unsupported empty catalog in legacy mode.
   */
  @Remote('listProjects')
  listProjects(signal: AbortSignal): Promise<ProjectWorkbenchCatalog> {
    return this.execute(signal, async () => {
      const mode = await this.effectiveModeForCall()
      if (mode.mode !== 'managed') return { supported: false, projects: [] }
      const patentCase = this.managedPatentCase()
      const projects: ProjectWorkbenchCatalog['projects'][number][] = []
      for (const matterId of await patentCase.listAuthorizedCases(mode.workspaceRoot)) {
        signal.throwIfAborted()
        projects.push(...await new ManagedWorkbenchProjectReader(this.managedReaderOptions(mode.workspaceRoot, patentCase))
          .listProjects(String(matterId)))
      }
      return { supported: true, projects }
    })
  }

  /**
   * Read one case summary.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param signal - Carrier cancellation signal.
   * @returns the case summary and current figure pointers.
   */
  @Remote('readCaseSummary')
  readCaseSummary(caseId: string, signal: AbortSignal): Promise<CaseSummary> {
    return this.read(signal, reader => reader.readCaseSummary(caseId, signal))
  }

  /**
   * List immutable artifact versions for one figure.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param figureId - Figure id.
   * @param signal - Carrier cancellation signal.
   * @returns current version first, then historical versions.
   */
  @Remote('listFigureVersions')
  listFigureVersions(caseId: string, figureId: string, signal: AbortSignal): Promise<readonly WorkbenchFigureVersion[]> {
    return this.read(signal, reader => reader.listFigureVersions(caseId, figureId))
  }

  /**
   * Read the current figure snapshot.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns current immutable snapshot with checks and issues.
   */
  @Remote('readFigureSnapshot')
  readFigureSnapshot(caseId: string, figureId: string, signal: AbortSignal): Promise<FigureCaseSnapshot> {
    return this.read(signal, reader => reader.readFigureSnapshot(caseId, figureId, signal))
  }

  /**
   * Read one historical figure snapshot.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param figureId - Figure id bound by the artifact.
   * @param artifactRef - Immutable artifact reference.
   * @param signal - Carrier cancellation signal.
   * @returns snapshot for that immutable artifact.
   */
  @Remote('readFigureVersionSnapshot')
  readFigureVersionSnapshot(
    caseId: string,
    figureId: string,
    artifactRef: string,
    signal: AbortSignal,
  ): Promise<FigureCaseSnapshot> {
    return this.read(signal, reader => reader.readFigureVersionSnapshot(caseId, figureId, artifactRef, signal))
  }

  /**
   * Read the current version's SVG media.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns SVG text bound to the artifact delivery hash.
   */
  @Remote('readFigureMedia')
  readFigureMedia(caseId: string, figureId: string, signal: AbortSignal): Promise<WorkbenchFigureMediaPayload> {
    return this.read(signal, reader => reader.readFigureMedia(caseId, figureId, signal))
  }

  /**
   * Read one historical version's SVG media.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param figureId - Figure id bound by the artifact.
   * @param artifactRef - Immutable artifact reference.
   * @param signal - Carrier cancellation signal.
   * @returns SVG text from that artifact.
   */
  @Remote('readFigureVersionMedia')
  readFigureVersionMedia(
    caseId: string,
    figureId: string,
    artifactRef: string,
    signal: AbortSignal,
  ): Promise<WorkbenchFigureMediaPayload> {
    return this.read(signal, reader => reader.readFigureVersionMedia(caseId, figureId, artifactRef, signal))
  }

  /**
   * Build the D4 technical-feature coverage matrix for one figure.
   * @param request - Case/figure ids, features, and optional customer-drawing regions.
   * @param signal - Carrier cancellation signal.
   * @returns coverage rows with explicit degraded reasons when inputs are missing.
   */
  @Remote('readCoverageMatrix')
  readCoverageMatrix(
    request: FigureCoverageMatrixRequest,
    signal: AbortSignal,
  ): Promise<FigureCoverageMatrixResult> {
    return this.read(signal, reader => reader.readCoverageMatrix(request, signal))
  }

  /**
   * List read-only CAD review threads for one current figure.
   * @param request - Case, figure and DTO version.
   * @param signal - Carrier cancellation signal.
   * @returns Immutable thread versions, current source/mapping status and projections.
   */
  @Remote('listCadSourceReviewThreads')
  listCadSourceReviewThreads(
    request: CadSourceReviewThreadsRequest,
    signal: AbortSignal,
  ): Promise<CadSourceReviewThreadsResult> {
    return this.read(signal, reader => reader.listCadSourceReviewThreads(request, signal))
  }

  /**
   * Compare two immutable versions of one figure (original filing-date vs current/other).
   * @param request - Version review request bound to case, figure and artifact refs.
   * @param signal - Carrier cancellation signal.
   * @returns classified differences, original disclosure locations and receipt validity.
   */
  @Remote('compareFigureVersions')
  compareFigureVersions(request: FigureVersionReviewRequest, signal: AbortSignal): Promise<FigureVersionReviewResult> {
    return this.read(signal, reader => reader.compareFigureVersions(
      request.caseId,
      request.figureId,
      request.originalRef,
      request.currentRef,
      signal,
      {
        ...(request.claimedOriginal === undefined ? {} : { claimedOriginal: request.claimedOriginal }),
        ...(request.previousReceipt === undefined ? {} : { previousReceipt: request.previousReceipt }),
      },
    ))
  }

  /**
   * Resolve one specification paragraph locator.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param paragraphRef - `章节#序号` or `[0012]` locator.
   * @param signal - Carrier cancellation signal.
   * @returns found flag and resolved paragraph text.
   */
  @Remote('readSpecificationParagraph')
  readSpecificationParagraph(
    caseId: string,
    paragraphRef: string,
    signal: AbortSignal,
  ): Promise<WorkbenchSpecificationParagraph> {
    return this.read(signal, reader => reader.readSpecificationParagraph(caseId, paragraphRef))
  }

  /**
   * Read one project-scoped case summary.
   * @param ref - Explicit matter and project identity.
   * @param signal - Carrier cancellation signal.
   * @returns Case summary carrying the selected project identity.
   */
  @Remote('readProjectCaseSummary')
  readProjectCaseSummary(ref: ProjectRef, signal: AbortSignal): Promise<ProjectCaseSummary> {
    return this.projectRead(signal, reader => reader.readProjectCaseSummary(ref, signal))
  }

  /**
   * List immutable versions for one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure identity.
   * @param signal - Carrier cancellation signal.
   * @returns Current version first, then historical versions carrying the project identity.
   */
  @Remote('listProjectFigureVersions')
  listProjectFigureVersions(
    ref: ProjectRef,
    figureId: string,
    signal: AbortSignal,
  ): Promise<readonly ProjectWorkbenchFigureVersion[]> {
    return this.projectRead(signal, reader => reader.listProjectFigureVersions(ref, figureId))
  }

  /**
   * Read one current figure snapshot in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns Current snapshot carrying the selected project identity.
   */
  @Remote('readProjectFigureSnapshot')
  readProjectFigureSnapshot(
    ref: ProjectRef,
    figureId: string,
    signal: AbortSignal,
  ): Promise<ProjectFigureCaseSnapshot> {
    return this.projectRead(signal, reader => reader.readProjectFigureSnapshot(ref, figureId, signal))
  }

  /**
   * Read one historical figure snapshot in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure id bound by the artifact.
   * @param artifactRef - Immutable drawing artifact reference.
   * @param signal - Carrier cancellation signal.
   * @returns Historical snapshot carrying the selected project identity.
   */
  @Remote('readProjectFigureVersionSnapshot')
  readProjectFigureVersionSnapshot(
    ref: ProjectRef,
    figureId: string,
    artifactRef: string,
    signal: AbortSignal,
  ): Promise<ProjectFigureCaseSnapshot> {
    return this.projectRead(signal, reader => reader.readProjectFigureVersionSnapshot(ref, figureId, artifactRef, signal))
  }

  /**
   * Read current SVG media for one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure identity.
   * @param signal - Carrier cancellation signal.
   * @returns SVG media carrying the selected project identity.
   */
  @Remote('readProjectFigureMedia')
  readProjectFigureMedia(
    ref: ProjectRef,
    figureId: string,
    signal: AbortSignal,
  ): Promise<ProjectWorkbenchFigureMediaPayload> {
    return this.projectRead(signal, reader => reader.readProjectFigureMedia(ref, figureId, signal))
  }

  /**
   * Read historical SVG media for one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure identity.
   * @param artifactRef - Immutable drawing artifact reference.
   * @param signal - Carrier cancellation signal.
   * @returns Historical SVG media carrying the selected project identity.
   */
  @Remote('readProjectFigureVersionMedia')
  readProjectFigureVersionMedia(
    ref: ProjectRef,
    figureId: string,
    artifactRef: string,
    signal: AbortSignal,
  ): Promise<ProjectWorkbenchFigureMediaPayload> {
    return this.projectRead(signal, reader => reader.readProjectFigureVersionMedia(ref, figureId, artifactRef, signal))
  }

  /**
   * Resolve one specification paragraph in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param paragraphRef - Specification paragraph locator.
   * @param signal - Carrier cancellation signal.
   * @returns Paragraph result carrying the selected project identity.
   */
  @Remote('readProjectSpecificationParagraph')
  readProjectSpecificationParagraph(
    ref: ProjectRef,
    paragraphRef: string,
    signal: AbortSignal,
  ): Promise<ProjectWorkbenchSpecificationParagraph> {
    return this.projectRead(signal, reader => reader.readProjectSpecificationParagraph(ref, paragraphRef))
  }

  /**
   * Build the coverage matrix for one figure in an explicit project.
   * @param request - Project, figure, and coverage inputs.
   * @param signal - Carrier cancellation signal.
   * @returns Coverage result carrying the selected project identity.
   */
  @Remote('readProjectCoverageMatrix')
  readProjectCoverageMatrix(
    request: ProjectFigureCoverageMatrixRequest,
    signal: AbortSignal,
  ): Promise<ProjectFigureCoverageMatrixResult> {
    return this.projectRead(signal, reader => reader.readProjectCoverageMatrix(request, signal))
  }

  /**
   * List read-only CAD review threads for one figure in an explicit project.
   * @param request - Explicit project, figure and DTO version.
   * @param signal - Carrier cancellation signal.
   * @returns Project-scoped review threads and projections.
   */
  @Remote('listProjectCadSourceReviewThreads')
  listProjectCadSourceReviewThreads(
    request: ProjectCadSourceReviewThreadsRequest,
    signal: AbortSignal,
  ): Promise<ProjectCadSourceReviewThreadsResult> {
    return this.projectRead(signal, reader => reader.listProjectCadSourceReviewThreads(request, signal))
  }

  /**
   * Compare two immutable figure versions in an explicit project.
   * @param request - Project, figure, artifact refs, and optional review inputs.
   * @param signal - Carrier cancellation signal.
   * @returns Version-review result carrying the selected project identity.
   */
  @Remote('compareProjectFigureVersions')
  compareProjectFigureVersions(
    request: ProjectFigureVersionReviewRequest,
    signal: AbortSignal,
  ): Promise<ProjectFigureVersionReviewResult> {
    return this.projectRead(signal, reader => reader.compareProjectFigureVersions(request, signal))
  }

  /**
   * Apply one restricted annotation patch and publish a shadow revision awaiting approval.
   * @param request - Patch bound to the current artifact ref, digest, and SVG hash.
   * @param signal - Carrier cancellation signal.
   * @returns structured applied/awaiting/rejected/stale/conflict result.
   */
  @Remote('applyAnnotationPatch')
  applyAnnotationPatch(request: AnnotationPatchRequest, signal: AbortSignal): Promise<AnnotationPatchResult> {
    return this.revisionWrite(signal, writer => writer.applyAnnotationPatch(request, signal))
  }

  /**
   * Re-approve one current shadow revision with a newly signed semantic receipt.
   * @param request - Approval request bound to the pending artifact and semantic digest.
   * @param signal - Carrier cancellation signal.
   * @returns structured applied/rejected/stale/conflict result.
   */
  @Remote('approveRevision')
  approveRevision(request: RevisionApprovalRequest, signal: AbortSignal): Promise<AnnotationPatchResult> {
    return this.revisionWrite(signal, writer => writer.approveRevision(request, signal))
  }

  /**
   * Apply one restricted annotation patch to an explicitly selected managed project.
   * @param request - Patch bound to a project, figure, artifact, digest, and SVG hash.
   * @param signal - Carrier cancellation signal.
   * @returns Project-bound revision result.
   */
  @Remote('applyProjectAnnotationPatch')
  applyProjectAnnotationPatch(
    request: ProjectAnnotationPatchRequest,
    signal: AbortSignal,
  ): Promise<ProjectAnnotationPatchResult> {
    return this.projectRevisionWrite(signal, request.project, async (writer, project) =>
      projectAnnotationResult(await writer.applyAnnotationPatch(annotationPatchRequestFor(request), signal), project.projectId))
  }

  /**
   * Approve one shadow revision inside an explicitly selected managed project.
   * @param request - Approval bound to a project and exact shadow artifact.
   * @param signal - Carrier cancellation signal.
   * @returns Project-bound revision result.
   */
  @Remote('approveProjectRevision')
  approveProjectRevision(
    request: ProjectRevisionApprovalRequest,
    signal: AbortSignal,
  ): Promise<ProjectAnnotationPatchResult> {
    const { project, ...fields } = request
    return this.projectRevisionWrite(signal, project, async (writer, selected) =>
      projectAnnotationResult(await writer.approveRevision({
        ...fields,
        caseId: brandString<CaseId>(selected.matterId),
      }, signal), selected.projectId))
  }

  /** Execute one read against the mode resolved once for this call. */
  private read<T>(signal: AbortSignal, operation: (reader: WorkbenchCaseSource) => Promise<T>): Promise<T> {
    return this.execute(signal, async () => operation(await this.readerForCall()))
  }

  /** Execute one project-scoped read only after resolving a managed workspace. */
  private projectRead<T>(
    signal: AbortSignal,
    operation: (reader: ManagedWorkbenchProjectReader) => Promise<T>,
  ): Promise<T> {
    return this.execute(signal, async () => {
      const mode = await this.effectiveModeForCall()
      if (mode.mode !== 'managed') {
        throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '项目化工作台读取仅在受管模式下可用')
      }
      return operation(this.managedProjectReaderForCall(mode.workspaceRoot, this.managedPatentCase()))
    })
  }

  /** Execute one project-scoped revision only after resolving a managed workspace. */
  private projectRevisionWrite<T>(
    signal: AbortSignal,
    project: ProjectRef,
    operation: (writer: ManagedWorkbenchRevisionWriter, project: ProjectRef) => Promise<T>,
  ): Promise<T> {
    return this.execute(signal, async () => {
      assertProjectRef(project)
      const mode = await this.effectiveModeForCall()
      if (mode.mode !== 'managed') {
        throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '项目化工作台修订仅在受管模式下可用')
      }
      const patentCase = this.managedPatentCase()
      const reader = new ManagedWorkbenchCaseReader({
        ...this.managedReaderOptions(mode.workspaceRoot, patentCase),
        projectId: project.projectId,
      })
      return operation(this.managedWriterForCall(patentCase, reader, mode.workspaceRoot), project)
    })
  }

  /** Resolve the durable workspace mode before constructing a reader. */
  private async readerForCall(): Promise<WorkbenchCaseSource> {
    const mode = await this.effectiveModeForCall()
    if (mode.mode === 'legacy') return this.legacyReader
    return this.managedReaderForCall(mode.workspaceRoot, this.managedPatentCase())
  }

  /** Resolve static configuration or the shared device-local confirmation. */
  private async effectiveModeForCall(): Promise<WorkbenchEffectiveStorage> {
    if (this.modeConfig.mode !== 'device') return resolveWorkbenchStorage(this.modeConfig)
    const workspaceMode = await this.managedPatentCase().readWorkspaceMode(this.modeConfig.workspaceRoot)
    return resolveWorkbenchStorage(this.modeConfig, workspaceMode)
  }

  /** Resolve the current call's patentCase proxy without falling back to a legacy writer. */
  private managedPatentCase(): PatentCase {
    const candidate: unknown = this.ctx.get('patentCase')
    if (candidate === undefined) {
      throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', '受管模式需要挂载 ctx.patentCase', {
        patentCaseCode: 'SERVICE_UNAVAILABLE',
      })
    }
    return candidate as PatentCase
  }

  /** Build one managed reader bound to the current call's patentCase proxy. */
  private managedReaderForCall(workspaceRoot: string, patentCase: PatentCase): ManagedWorkbenchCaseReader {
    return new ManagedWorkbenchCaseReader(this.managedReaderOptions(workspaceRoot, patentCase))
  }

  /** Build one project-scoped reader bound to the current call's patentCase proxy. */
  private managedProjectReaderForCall(workspaceRoot: string, patentCase: PatentCase): ManagedWorkbenchProjectReader {
    return new ManagedWorkbenchProjectReader(this.managedReaderOptions(workspaceRoot, patentCase))
  }

  /** Shared call-scoped options for shared and project managed readers. */
  private managedReaderOptions(workspaceRoot: string, patentCase: PatentCase) {
    return {
      patentCase,
      workspaceRoot,
      capabilities: this.capabilityOptions,
      restrictedEdit: this.restrictedEdit,
      ...(this.approvalIssuer === '' ? {} : { approvalIssuer: this.approvalIssuer }),
      ...(this.approvalKey === '' ? {} : { approvalKey: this.approvalKey }),
    }
  }

  /** Build one managed writer bound to the current call and its isolated reader. */
  private managedWriterForCall(
    patentCase: PatentCase,
    reader: ManagedWorkbenchCaseReader,
    workspaceRoot: string,
  ): ManagedWorkbenchRevisionWriter {
    return new ManagedWorkbenchRevisionWriter({
      patentCase,
      workspaceRoot,
      reader,
      producer: { id: 'patent-workbench', version: '0.3.0', actorName: 'patent-workbench' },
      restrictedEdit: this.restrictedEdit,
      approvalIssuer: this.approvalIssuer,
      approvalKey: this.approvalKey,
    })
  }

  /** Run one reader or writer operation and map failures onto the typed Remote failure branch. */
  private async execute<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    try {
      signal.throwIfAborted()
      return await operation()
    } catch (error) {
      if (signal.aborted) {
        throw new RemoteError('gateway/cancelled', '工作台读取已取消', {})
      }
      const workbenchError = workbenchErrorOf(error)
      throw new RemoteError(
        'workbench/request-failed',
        workbenchError.message,
        { workbenchError },
        { cause: error },
      )
    }
  }

  private async legacyDeviceWrite<T>(operation: () => Promise<T>): Promise<T> {
    if (this.modeConfig.mode !== 'device') return operation()
    try {
      return await createCaseHostWriter(this.managedPatentCase())
        .withLegacyWorkspaceWrite(this.modeConfig.workspaceRoot, operation)
    } catch (error) {
      if (error instanceof PatentCaseProtocolError) {
        throw new WorkbenchReadError('OPERATION_NOT_ALLOWED', error.message, { patentCaseCode: error.code })
      }
      throw error
    }
  }

  private revisionWrite<T>(
    signal: AbortSignal,
    operation: (writer: WorkbenchRevisionCommands) => Promise<T>,
  ): Promise<T> {
    return this.execute(signal, async () => {
      const mode = await this.effectiveModeForCall()
      if (mode.mode === 'managed') {
        const patentCase = this.managedPatentCase()
        const reader = this.managedReaderForCall(mode.workspaceRoot, patentCase)
        return operation(this.managedWriterForCall(patentCase, reader, mode.workspaceRoot))
      }
      return operation(this.legacyRevisionCommands())
    })
  }

  /** Adapt legacy directory writes to the shared revision command interface. */
  private legacyRevisionCommands(): WorkbenchRevisionCommands {
    return {
      applyAnnotationPatch: (request, signal) =>
        this.legacyDeviceWrite(() => this.writer.applyAnnotationPatch(request, signal)),
      approveRevision: (request, signal) =>
        this.legacyDeviceWrite(() => this.writer.approveRevision(request, signal)),
    }
  }
}
