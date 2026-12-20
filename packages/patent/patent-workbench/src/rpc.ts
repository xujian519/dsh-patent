/**
 * Remote API of the read-only patent figure workbench.
 *
 * Each method delegates to {@link WorkbenchCaseReader} and maps domain
 * failures to one typed Remote failure carrying the stable workbench error.
 * No method writes to the case directory.
 * @module @deepseek-ai/dsh-patent-workbench/rpc
 */

import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import z from '@deepseek-ai/schemastery'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import { createApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchCaseReader } from './case-reader.ts'
import type { WorkbenchCaseSource } from './case-source.ts'
import { WorkbenchReadError, workbenchErrorOf } from './errors.ts'
import { ManagedWorkbenchCaseReader } from './managed-case-source.ts'
import { ManagedWorkbenchRevisionWriter } from './managed-revision-writer.ts'
import { WorkbenchRevisionWriter } from './revision-writer.ts'
import type { WorkbenchCapabilityOptions } from './validation.ts'
import type {
  AnnotationPatchRequest,
  AnnotationPatchResult,
  CaseSummary,
  FigureCaseSnapshot,
  FigureCoverageMatrixRequest,
  FigureCoverageMatrixResult,
  FigureVersionReviewRequest,
  FigureVersionReviewResult,
  RevisionApprovalRequest,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from './types.ts'

/** Deployment configuration for the patent figure workbench. */
export interface Config {
  /**
   * Case storage mode. `legacy` reads `caseRoot`; `managed` reads committed
   * packages through `ctx.patentCase`. Defaults to `legacy`.
   */
  readonly mode?: 'legacy' | 'managed'
  /**
   * Directory containing `<caseId>/` case directories; blank or absent exposes
   * an empty workbench. Relative paths resolve against the Host process cwd.
   * Ignored in `managed` mode, which never falls back to directory scanning.
   */
  readonly caseRoot?: string
  /** Authorized workspace root containing managed case packages; required in `managed` mode. */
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

/**
 * Remote service exposing read-only case snapshots and, when configured,
 * restricted annotation revisions with explicit semantic re-approval.
 */
export class PatentWorkbenchService extends TypertRemoteService {
  /** Loader schema for the workbench configuration. */
  static Config: z<Config> = z.object({
    mode: z.union(['legacy', 'managed']).default('legacy'),
    caseRoot: z.string(),
    workspaceRoot: z.string(),
    restrictedEdit: z.boolean().default(false),
    approvalIssuer: z.string().default(''),
    approvalKey: z.string().default(''),
    coverageMatrix: z.boolean().default(false),
    mechanicalStructure: z.boolean().default(false),
    mechanicalAssembly: z.boolean().default(false),
  })

  private readonly modeConfig:
    | { readonly mode: 'legacy' }
    | { readonly mode: 'managed'; readonly workspaceRoot: string }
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
    const mode = config.mode ?? 'legacy'
    const workspaceRoot = config.workspaceRoot?.trim()
    if (mode === 'managed') {
      if (workspaceRoot === undefined || workspaceRoot === '') {
        throw new HarnessError('patent-workbench 在 managed 模式下必须配置 workspaceRoot', 'INVALID_CONFIG')
      }
      this.modeConfig = { mode: 'managed', workspaceRoot }
    } else {
      this.modeConfig = { mode: 'legacy' }
    }
    const restrictedEdit = config.restrictedEdit === true
    const approvalIssuer = config.approvalIssuer?.trim() ?? ''
    const approvalKey = config.approvalKey ?? ''
    if ((approvalIssuer === '') !== (approvalKey === '')) {
      throw new HarnessError('patent-workbench 的 approvalIssuer 与 approvalKey 必须同时配置', 'INVALID_CONFIG')
    }
    if (restrictedEdit && (approvalIssuer === '' || approvalKey === '')) {
      throw new HarnessError('patent-workbench 启用 restrictedEdit 时必须配置 approvalIssuer 与 approvalKey', 'INVALID_CONFIG')
    }
    const approvals = approvalIssuer === '' || approvalKey === ''
      ? undefined
      : createApprovalReceiptVerifier({ trustedIssuers: [approvalIssuer], signatureKey: approvalKey })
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
    return this.execute(signal, () => this.readerForCall().listCaseSummaries(signal))
  }

  /**
   * Read one case summary.
   * @param caseId - Stable case identifier: MatterId in managed mode, or the legacy case key for compatibility.
   * @param signal - Carrier cancellation signal.
   * @returns the case summary and current figure pointers.
   */
  @Remote('readCaseSummary')
  readCaseSummary(caseId: string, signal: AbortSignal): Promise<CaseSummary> {
    return this.execute(signal, () => this.readerForCall().readCaseSummary(caseId, signal))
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
    return this.execute(signal, () => this.readerForCall().listFigureVersions(caseId, figureId))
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
    return this.execute(signal, () => this.readerForCall().readFigureSnapshot(caseId, figureId, signal))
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
    return this.execute(signal, () => this.readerForCall().readFigureVersionSnapshot(caseId, figureId, artifactRef, signal))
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
    return this.execute(signal, () => this.readerForCall().readFigureMedia(caseId, figureId, signal))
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
    return this.execute(signal, () => this.readerForCall().readFigureVersionMedia(caseId, figureId, artifactRef, signal))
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
    return this.execute(signal, () => this.readerForCall().readCoverageMatrix(request, signal))
  }

  /**
   * Compare two immutable versions of one figure (original filing-date vs current/other).
   * @param request - Version review request bound to case, figure and artifact refs.
   * @param signal - Carrier cancellation signal.
   * @returns classified differences, original disclosure locations and receipt validity.
   */
  @Remote('compareFigureVersions')
  compareFigureVersions(request: FigureVersionReviewRequest, signal: AbortSignal): Promise<FigureVersionReviewResult> {
    return this.execute(signal, () => this.readerForCall().compareFigureVersions(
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
    return this.execute(signal, () => this.readerForCall().readSpecificationParagraph(caseId, paragraphRef))
  }

  /**
   * Apply one restricted annotation patch and publish a shadow revision awaiting approval.
   * @param request - Patch bound to the current artifact ref, digest, and SVG hash.
   * @param signal - Carrier cancellation signal.
   * @returns structured applied/awaiting/rejected/stale/conflict result.
   */
  @Remote('applyAnnotationPatch')
  applyAnnotationPatch(request: AnnotationPatchRequest, signal: AbortSignal): Promise<AnnotationPatchResult> {
    const modeConfig = this.modeConfig
    if (modeConfig.mode === 'managed') {
      return this.execute(signal, () => {
        const patentCase = this.managedPatentCase()
        const reader = this.managedReaderForCall(modeConfig.workspaceRoot, patentCase)
        return this.managedWriterForCall(patentCase, reader, modeConfig.workspaceRoot)
          .applyAnnotationPatch(request, signal)
      })
    }
    return this.execute(signal, () => this.writer.applyAnnotationPatch(request, signal))
  }

  /**
   * Re-approve one current shadow revision with a newly signed semantic receipt.
   * @param request - Approval request bound to the pending artifact and semantic digest.
   * @param signal - Carrier cancellation signal.
   * @returns structured applied/rejected/stale/conflict result.
   */
  @Remote('approveRevision')
  approveRevision(request: RevisionApprovalRequest, signal: AbortSignal): Promise<AnnotationPatchResult> {
    const modeConfig = this.modeConfig
    if (modeConfig.mode === 'managed') {
      return this.execute(signal, () => {
        const patentCase = this.managedPatentCase()
        const reader = this.managedReaderForCall(modeConfig.workspaceRoot, patentCase)
        return this.managedWriterForCall(patentCase, reader, modeConfig.workspaceRoot)
          .approveRevision(request, signal)
      })
    }
    return this.execute(signal, () => this.writer.approveRevision(request, signal))
  }

  /** Select the call-scoped read source; managed mode never falls back to caseRoot. */
  private readerForCall(): WorkbenchCaseSource {
    const modeConfig = this.modeConfig
    if (modeConfig.mode === 'legacy') return this.legacyReader
    return this.managedReaderForCall(modeConfig.workspaceRoot, this.managedPatentCase())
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
    return new ManagedWorkbenchCaseReader({
      patentCase,
      workspaceRoot,
      capabilities: this.capabilityOptions,
    })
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
}
