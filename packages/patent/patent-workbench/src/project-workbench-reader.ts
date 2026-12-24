/** Explicit project-scoped reads over managed workbench projections. */

import { brandString } from '@deepseek-ai/dsh-brand'
import { APPLICATION_PROJECT_RECORD_TYPE, validateApplicationProject } from '@deepseek-ai/dsh-patent-core'
import type { PatentCaseProjection } from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseId, FigureCaseSnapshot, MatterId, ProjectId, ProjectRef } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { WorkbenchReadError } from './errors.ts'
import { errorMessage } from './validation.ts'
import { committedCaseRecords } from './managed-commit-index.ts'
import { MANAGED_CASE_READ_OPTIONS } from './managed-case-options.ts'
import {
  ManagedWorkbenchCaseReader,
  managedCaseError,
  type ManagedWorkbenchCaseReaderOptions,
} from './managed-case-source.ts'
import type {
  FigureCoverageMatrixResult,
  ProjectCadSourceReviewThreadsRequest,
  ProjectCadSourceReviewThreadsResult,
  FigureVersionReviewResult,
  ProjectCaseSummary,
  ProjectFigureCaseSnapshot,
  ProjectFigureCoverageMatrixRequest,
  ProjectFigureCoverageMatrixResult,
  ProjectFigureVersionReviewRequest,
  ProjectFigureVersionReviewResult,
  ProjectWorkbenchFigureMediaPayload,
  ProjectWorkbenchFigureVersion,
  ProjectWorkbenchOption,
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
   * List committed projects that own at least one workbench projection resource.
   * @param matterId - Stable case identity.
   * @returns Project choices ordered by project id, with committed metadata when present.
   */
  async listProjects(matterId: string): Promise<readonly ProjectWorkbenchOption[]> {
    if (!MATTER_ID_PATTERN.test(matterId)) {
      throw new WorkbenchReadError('INVALID_CASE_ID', `项目列表的 MatterId 不合法：${matterId}`)
    }
    let projection: PatentCaseProjection
    try {
      projection = await this.options.patentCase.readCaseProjection(
        this.options.workspaceRoot,
        brandString<MatterId>(matterId),
        MANAGED_CASE_READ_OPTIONS,
      )
    } catch (error: unknown) {
      throw managedCaseError(error, 'CASE_NOT_FOUND')
    }
    const committed = committedCaseRecords(projection)
    const projectIds = new Set<string>()
    for (const state of projection.records) {
      if (state.status !== 'valid' || state.record.kind !== 'case.resource') continue
      const body = state.record.body
      if (body.scope === 'project' && body.domainType === 'patent.figure.workbench'
        && committed.resourceIds.has(String(body.resourceId))) {
        projectIds.add(String(body.projectId))
      }
    }
    const metadata = new Map<string, ReturnType<typeof validateApplicationProject>>()
    for (const state of projection.records) {
      if (state.status !== 'valid' || state.record.kind !== APPLICATION_PROJECT_RECORD_TYPE
        || !committed.recordIds.has(state.id)) continue
      let project: ReturnType<typeof validateApplicationProject>
      try {
        project = validateApplicationProject(state.record.body)
      } catch (error: unknown) {
        throw new WorkbenchReadError('ARTIFACT_UNREADABLE', errorMessage(error))
      }
      metadata.set(String(project.projectId), project)
    }
    return [...projectIds].sort().map((projectId) => {
      const titleRecord = metadata.get(projectId)
      return {
        ref: { matterId: brandString<MatterId>(matterId), projectId: brandString<ProjectId>(projectId) },
        ...(titleRecord === undefined ? {} : {
          title: titleRecord.title,
          applicationType: titleRecord.applicationType,
        }),
      }
    })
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
      ...(request.geometryFacts === undefined ? {} : { geometryFacts: request.geometryFacts }),
    }, signal)
    return { ...result, projectId: request.project.projectId }
  }

  /**
   * List read-only CAD review threads for one figure in an explicit project.
   * @param request - Explicit project, figure and DTO version.
   * @param signal - Optional cancellation signal.
   * @returns Project-scoped review threads and figure projections.
   */
  async listProjectCadSourceReviewThreads(
    request: ProjectCadSourceReviewThreadsRequest,
    signal?: AbortSignal,
  ): Promise<ProjectCadSourceReviewThreadsResult> {
    const reader = this.readerFor(request.project)
    const result = await reader.listCadSourceReviewThreads({
      version: request.version,
      caseId: brandString<CaseId>(request.project.matterId),
      figureId: request.figureId,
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
