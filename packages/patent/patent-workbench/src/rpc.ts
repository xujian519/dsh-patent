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
import { createApprovalReceiptVerifier } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { WorkbenchCaseReader } from './case-reader.ts'
import { workbenchErrorOf } from './errors.ts'
import { WorkbenchRevisionWriter } from './revision-writer.ts'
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
   * Directory containing `<caseId>/` case directories; blank or absent exposes
   * an empty workbench. Relative paths resolve against the Host process cwd.
   */
  readonly caseRoot?: string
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
    caseRoot: z.string(),
    restrictedEdit: z.boolean().default(false),
    approvalIssuer: z.string().default(''),
    approvalKey: z.string().default(''),
    coverageMatrix: z.boolean().default(false),
    mechanicalStructure: z.boolean().default(false),
    mechanicalAssembly: z.boolean().default(false),
  })

  private readonly reader: WorkbenchCaseReader
  private readonly writer: WorkbenchRevisionWriter

  /**
   * @param ctx - Host context owning the service lifetime.
   * @param config - Configured case root, restricted-edit flag, and approval signer.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'patentWorkbench')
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
    this.reader = new WorkbenchCaseReader(config.caseRoot, {
      restrictedEdit,
      ...(approvals === undefined ? {} : { approvals }),
      capabilities: {
        coverageMatrix: config.coverageMatrix === true,
        mechanicalStructure: config.mechanicalStructure === true,
        mechanicalAssembly: config.mechanicalAssembly === true,
      },
    })
    this.writer = new WorkbenchRevisionWriter(config.caseRoot, this.reader, {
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
    return this.execute(signal, () => this.reader.listCaseSummaries(signal))
  }

  /**
   * Read one case summary.
   * @param caseId - Case directory name.
   * @param signal - Carrier cancellation signal.
   * @returns the case summary and current figure pointers.
   */
  @Remote('readCaseSummary')
  readCaseSummary(caseId: string, signal: AbortSignal): Promise<CaseSummary> {
    return this.execute(signal, () => this.reader.readCaseSummary(caseId, signal))
  }

  /**
   * List immutable artifact versions for one figure.
   * @param caseId - Case directory name.
   * @param figureId - Figure id.
   * @param signal - Carrier cancellation signal.
   * @returns current version first, then historical versions.
   */
  @Remote('listFigureVersions')
  listFigureVersions(caseId: string, figureId: string, signal: AbortSignal): Promise<readonly WorkbenchFigureVersion[]> {
    return this.execute(signal, () => this.reader.listFigureVersions(caseId, figureId))
  }

  /**
   * Read the current figure snapshot.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns current immutable snapshot with checks and issues.
   */
  @Remote('readFigureSnapshot')
  readFigureSnapshot(caseId: string, figureId: string, signal: AbortSignal): Promise<FigureCaseSnapshot> {
    return this.execute(signal, () => this.reader.readFigureSnapshot(caseId, figureId, signal))
  }

  /**
   * Read one historical figure snapshot.
   * @param caseId - Case directory name.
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
    return this.execute(signal, () => this.reader.readFigureVersionSnapshot(caseId, figureId, artifactRef, signal))
  }

  /**
   * Read the current version's SVG media.
   * @param caseId - Case directory name.
   * @param figureId - Current figure id.
   * @param signal - Carrier cancellation signal.
   * @returns SVG text bound to the artifact delivery hash.
   */
  @Remote('readFigureMedia')
  readFigureMedia(caseId: string, figureId: string, signal: AbortSignal): Promise<WorkbenchFigureMediaPayload> {
    return this.execute(signal, () => this.reader.readFigureMedia(caseId, figureId, signal))
  }

  /**
   * Read one historical version's SVG media.
   * @param caseId - Case directory name.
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
    return this.execute(signal, () => this.reader.readFigureVersionMedia(caseId, figureId, artifactRef, signal))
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
    return this.execute(signal, () => this.reader.readCoverageMatrix(request, signal))
  }

  /**
   * Compare two immutable versions of one figure (original filing-date vs current/other).
   * @param request - Version review request bound to case, figure and artifact refs.
   * @param signal - Carrier cancellation signal.
   * @returns classified differences, original disclosure locations and receipt validity.
   */
  @Remote('compareFigureVersions')
  compareFigureVersions(request: FigureVersionReviewRequest, signal: AbortSignal): Promise<FigureVersionReviewResult> {
    return this.execute(signal, () => this.reader.compareFigureVersions(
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
   * @param caseId - Case directory name.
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
    return this.execute(signal, () => this.reader.readSpecificationParagraph(caseId, paragraphRef))
  }

  /**
   * Apply one restricted annotation patch and publish a shadow revision awaiting approval.
   * @param request - Patch bound to the current artifact ref, digest, and SVG hash.
   * @param signal - Carrier cancellation signal.
   * @returns structured applied/awaiting/rejected/stale/conflict result.
   */
  @Remote('applyAnnotationPatch')
  applyAnnotationPatch(request: AnnotationPatchRequest, signal: AbortSignal): Promise<AnnotationPatchResult> {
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
    return this.execute(signal, () => this.writer.approveRevision(request, signal))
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
