/** Explicit project-scoped reads over managed workbench projections. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseId, FigureCaseSnapshot, ProjectRef } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { WorkbenchReadError } from './errors.ts'
import { ManagedWorkbenchCaseReader, type ManagedWorkbenchCaseReaderOptions } from './managed-case-source.ts'
import type {
  FigureCoverageMatrixResult,
  FigureVersionReviewResult,
  ProjectCaseSummary,
  ProjectFigureCaseSnapshot,
  ProjectFigureCoverageMatrixRequest,
  ProjectFigureCoverageMatrixResult,
  ProjectFigureVersionReviewRequest,
  ProjectFigureVersionReviewResult,
  ProjectWorkbenchFigureMediaPayload,
  ProjectWorkbenchFigureVersion,
  ProjectWorkbenchSpecificationParagraph,
  WorkbenchFigureMediaPayload,
  WorkbenchFigureVersion,
  WorkbenchSpecificationParagraph,
} from './types.ts'

const MATTER_ID_PATTERN = /^matter_[0-9a-f]{32}$/
const PROJECT_ID_PATTERN = /^project_[0-9a-f]{32}$/

/**
 * Validate the stable matter and project identities carried by one project-scoped request.
 * @param ref - Project selection to validate.
 */
export function assertProjectRef(ref: ProjectRef): void {
  if (typeof ref.matterId !== 'string' || !MATTER_ID_PATTERN.test(ref.matterId)) {
    throw new WorkbenchReadError('INVALID_CASE_ID', `项目读取的 MatterId 不合法：${String(ref.matterId)}`)
  }
  if (typeof ref.projectId !== 'string' || !PROJECT_ID_PATTERN.test(ref.projectId)) {
    throw new WorkbenchReadError('PROJECT_NOT_FOUND', `项目读取的 ProjectId 不合法：${String(ref.projectId)}`)
  }
}

/**
 * Per-call facade that resolves explicit project reads without changing legacy caseId-only APIs.
 */
export class ManagedWorkbenchProjectReader {
  private readonly options: ManagedWorkbenchCaseReaderOptions

  /**
   * @param options - Call-scoped case service proxy, workspace root, and capabilities.
   */
  constructor(options: ManagedWorkbenchCaseReaderOptions) {
    this.options = options
  }

  private readerFor(ref: ProjectRef): ManagedWorkbenchCaseReader {
    assertProjectRef(ref)
    return new ManagedWorkbenchCaseReader({ ...this.options, projectId: ref.projectId })
  }

  /**
   * Read the summary of one explicitly selected project projection.
   * @param ref - Explicit matter and project identity.
   * @param signal - Optional cancellation signal.
   * @returns Case summary carrying the selected project identity.
   */
  async readProjectCaseSummary(ref: ProjectRef, signal?: AbortSignal): Promise<ProjectCaseSummary> {
    const reader = this.readerFor(ref)
    const summary = await reader.readCaseSummary(ref.matterId, signal)
    return { ...summary, projectId: ref.projectId }
  }

  /**
   * Read the current immutable snapshot of one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Current figure id.
   * @param signal - Optional cancellation signal.
   * @returns Figure snapshot carrying the selected project identity.
   */
  async readProjectFigureSnapshot(
    ref: ProjectRef,
    figureId: string,
    signal?: AbortSignal,
  ): Promise<ProjectFigureCaseSnapshot> {
    const reader = this.readerFor(ref)
    const snapshot: FigureCaseSnapshot = await reader.readFigureSnapshot(ref.matterId, figureId, signal)
    return { ...snapshot, projectId: ref.projectId }
  }

  /**
   * Read one historical immutable figure snapshot in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure id bound by the artifact.
   * @param artifactRef - Immutable drawing artifact reference.
   * @param signal - Optional cancellation signal.
   * @returns Historical snapshot carrying the selected project identity.
   */
  async readProjectFigureVersionSnapshot(
    ref: ProjectRef,
    figureId: string,
    artifactRef: string,
    signal?: AbortSignal,
  ): Promise<ProjectFigureCaseSnapshot> {
    const reader = this.readerFor(ref)
    const snapshot: FigureCaseSnapshot = await reader.readFigureVersionSnapshot(
      ref.matterId,
      figureId,
      artifactRef,
      signal,
    )
    return { ...snapshot, projectId: ref.projectId }
  }

  /**
   * List immutable versions of one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure identity.
   * @returns Current version first, then historical versions carrying the project identity.
   */
  async listProjectFigureVersions(
    ref: ProjectRef,
    figureId: string,
  ): Promise<readonly ProjectWorkbenchFigureVersion[]> {
    const reader = this.readerFor(ref)
    const versions: readonly WorkbenchFigureVersion[] = await reader.listFigureVersions(ref.matterId, figureId)
    return versions.map(version => ({ ...version, projectId: ref.projectId }))
  }

  /**
   * Read current SVG media for one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure identity.
   * @param signal - Optional cancellation signal.
   * @returns SVG media carrying the selected project identity.
   */
  async readProjectFigureMedia(
    ref: ProjectRef,
    figureId: string,
    signal?: AbortSignal,
  ): Promise<ProjectWorkbenchFigureMediaPayload> {
    const reader = this.readerFor(ref)
    const media: WorkbenchFigureMediaPayload = await reader.readFigureMedia(ref.matterId, figureId, signal)
    return { ...media, projectId: ref.projectId }
  }

  /**
   * Read historical SVG media for one figure in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param figureId - Figure identity.
   * @param artifactRef - Immutable drawing artifact reference.
   * @param signal - Optional cancellation signal.
   * @returns Historical SVG media carrying the selected project identity.
   */
  async readProjectFigureVersionMedia(
    ref: ProjectRef,
    figureId: string,
    artifactRef: string,
    signal?: AbortSignal,
  ): Promise<ProjectWorkbenchFigureMediaPayload> {
    const reader = this.readerFor(ref)
    const media: WorkbenchFigureMediaPayload = await reader.readFigureVersionMedia(
      ref.matterId,
      figureId,
      artifactRef,
      signal,
    )
    return { ...media, projectId: ref.projectId }
  }

  /**
   * Resolve one specification paragraph in an explicit project.
   * @param ref - Explicit matter and project identity.
   * @param paragraphRef - Specification paragraph locator.
   * @returns Paragraph result carrying the selected project identity.
   */
  async readProjectSpecificationParagraph(
    ref: ProjectRef,
    paragraphRef: string,
  ): Promise<ProjectWorkbenchSpecificationParagraph> {
    const reader = this.readerFor(ref)
    const paragraph: WorkbenchSpecificationParagraph = await reader.readSpecificationParagraph(ref.matterId, paragraphRef)
    return { ...paragraph, projectId: ref.projectId }
  }

  /**
   * Build the coverage matrix for one figure in an explicit project.
   * @param request - Project, figure, and coverage inputs.
   * @param signal - Optional cancellation signal.
   * @returns Coverage result carrying the selected project identity.
   */
  async readProjectCoverageMatrix(
    request: ProjectFigureCoverageMatrixRequest,
    signal?: AbortSignal,
  ): Promise<ProjectFigureCoverageMatrixResult> {
    const reader = this.readerFor(request.project)
    const result: FigureCoverageMatrixResult = await reader.readCoverageMatrix({
      version: request.version,
      caseId: brandString<CaseId>(request.project.matterId),
      figureId: request.figureId,
      features: request.features,
      ...(request.customerFigureNumbers === undefined ? {} : { customerFigureNumbers: request.customerFigureNumbers }),
      ...(request.originalRegions === undefined ? {} : { originalRegions: request.originalRegions }),
    }, signal)
    return { ...result, projectId: request.project.projectId }
  }

  /**
   * Compare two immutable versions of one figure in an explicit project.
   * @param request - Project, figure, artifact refs, and optional review inputs.
   * @param signal - Optional cancellation signal.
   * @returns Version-review result carrying the selected project identity.
   */
  async compareProjectFigureVersions(
    request: ProjectFigureVersionReviewRequest,
    signal?: AbortSignal,
  ): Promise<ProjectFigureVersionReviewResult> {
    const reader = this.readerFor(request.project)
    const result: FigureVersionReviewResult = await reader.compareFigureVersions(
      request.project.matterId,
      request.figureId,
      request.originalRef,
      request.currentRef,
      signal,
      {
        ...(request.claimedOriginal === undefined ? {} : { claimedOriginal: request.claimedOriginal }),
        ...(request.previousReceipt === undefined ? {} : { previousReceipt: request.previousReceipt }),
      },
    )
    return { ...result, projectId: request.project.projectId }
  }
}
