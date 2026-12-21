/**
 * Transactional first and subsequent figure-workbench handoff preparation.
 *
 * Draft revisions are referenced from committed project resources, imported figures
 * remain staged until this service commits compatibility, projection, handoff, and
 * exact resource revisions in one ready case commit.
 * @module @deepseek-ai/dsh-patent-tools/application/figure-handoff-service
 */

import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseHostWriter,
  Digest,
  MatterId,
  OperationId,
  ProjectId,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  PatentCaseProtocolError,
  canonicalDigest,
  contentDigest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  FIGURE_HANDOFF_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  FigureHandoffError,
  canonicalJson,
  validateFigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationProject,
  ApplicationType,
  CaseResourceRevisionRef,
  FigureDraftSnapshot,
  FigureHandoffId,
  FigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import {
  APPLICATION_CASE_READ_OPTIONS,
  assertCaseToolProducer,
  assertCommitReady,
  findOperationCommit,
  linearCaseCommitHeads,
  serviceProducer,
} from './managed-records.ts'
import { ApplicationProjectService } from './project-service.ts'
import { resolveFigureCompatibility } from './compatibility-service.ts'
import { validateImportedFigureContent } from './figure-artifact-content.ts'
import type { ImportedFigureArtifact, ImportedFigureSource } from './figure-artifact-types.ts'
import {
  buildHandoffRecord,
  handoffRequestDigest,
  registerHandoffCandidate,
  writeHandoffRecords,
  type ProjectionSelection,
} from './figure-handoff-records.ts'

/** Runtime inputs for one per-call handoff service. */
export interface FigureHandoffServiceOptions {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly producer: CaseToolProducer
  /** Optional writer seam for fault-injection tests; defaults to the live case host writer. */
  readonly writer?: CaseHostWriter
  /** Optional clock seam for deterministic tests. */
  readonly now?: () => Date
}

/** Inputs for preparing one immutable figure-workbench handoff. */
export interface PrepareFigureHandoffRequest {
  readonly operationId: OperationId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly drafts: FigureDraftSnapshot
  readonly figures: readonly ImportedFigureArtifact[]
  readonly expectedProjectionRevisionId: RevisionId | null
  readonly abstractFigureNumber?: number
  readonly supersedesHandoffId?: FigureHandoffId
}

/** Committed handoff and projection identities returned to the host caller. */
export interface PrepareFigureHandoffResult {
  readonly status: 'prepared' | 'replayed'
  readonly handoff: FigureWorkbenchHandoff
  readonly projection: CaseResourceRevisionRef
  readonly compatibility: { readonly legacyCaseId: string; readonly origin: string }
  readonly commitId: Digest
}

interface FigureDomainTypes {
  readonly artifact: string
  readonly input: string
  readonly geometry: string
  readonly svg: string
  readonly specification: string
}

const FIGURE_DOMAIN_TYPES: FigureDomainTypes = {
  artifact: 'patent.figure.artifact',
  input: 'patent.figure.input',
  geometry: 'patent.figure.geometry',
  svg: 'patent.figure.svg',
  specification: 'patent.figure.specification',
}
const ENCODER = new TextEncoder()

interface ProjectionFigure {
  readonly figureId: ImportedFigureArtifact['figureId']
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly deliveryEligible?: boolean
  readonly sources: {
    readonly input: { readonly ref: string; readonly sha256: string }
    readonly geometry: { readonly ref: string; readonly sha256: string }
    readonly svg: { readonly ref: string; readonly sha256: string }
    readonly specification?: { readonly ref: string; readonly sha256: string }
  }
}

interface ProjectionSource {
  readonly ref: string
  readonly sha256: string
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
}

interface ProjectionArtifact {
  readonly ref: string
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
}

interface WorkbenchProjectionPayload {
  readonly schemaVersion: 1
  readonly legacyCaseId: string
  readonly title: string
  readonly applicationType: ApplicationType
  readonly abstractFigureNumber?: number
  readonly figures: readonly ProjectionFigure[]
  readonly artifacts: readonly ProjectionArtifact[]
  readonly sources: readonly ProjectionSource[]
}

type ValidState = Extract<PatentCaseProjection['records'][number], { readonly status: 'valid' }>

function derivedId(kind: 'resource' | 'revision' | 'operation' | 'handoff', seed: string): string {
  return `${kind}_${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

function projectionResourceIdFor(matterId: MatterId, projectId: ProjectId): ResourceId {
  return brandString<ResourceId>(derivedId('resource', `patent.figure.workbench.resource\0${String(matterId)}\0${String(projectId)}`))
}

function projectionRevisionIdFor(operationId: OperationId): RevisionId {
  return brandString<RevisionId>(derivedId('revision', `patent.figure.workbench.revision\0${String(operationId)}`))
}

function stageOperationIdFor(operationId: OperationId): OperationId {
  return brandString<OperationId>(derivedId('operation', `patent.figure.handoff.stage\0${String(operationId)}`))
}

function resourceDefinition(projection: PatentCaseProjection, resourceId: ResourceId): Extract<ValidState['record'], { readonly kind: 'case.resource' }>['body'] {
  for (const state of projection.records) {
    if (state.status === 'valid' && state.record.kind === 'case.resource' && state.record.body.resourceId === resourceId) {
      return state.record.body
    }
  }
  throw new PatentCaseProtocolError('REFERENCE_MISSING', `缺少资源 ${String(resourceId)}`)
}

function revisionDefinition(
  projection: PatentCaseProjection,
  resourceId: ResourceId,
  revisionId: RevisionId,
  snapshotDigest: Digest,
): Extract<ValidState['record'], { readonly kind: 'case.revision' }>['body'] {
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.revision' || state.record.body.revisionId !== revisionId) continue
    if (`${String(state.record.body.resourceId)}\0${String(state.record.body.snapshotDigest)}`
      !== `${String(resourceId)}\0${String(snapshotDigest)}`) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `修订 ${String(revisionId)} 不属于资源 ${String(resourceId)} 或摘要不符`)
    }
    return state.record.body
  }
  throw new PatentCaseProtocolError('REFERENCE_MISSING', `缺少修订 ${String(revisionId)}`)
}

function assertProjectScope(
  resource: Extract<ValidState['record'], { readonly kind: 'case.resource' }>['body'],
  projectId: ProjectId,
  expectedDomainType: string,
): void {
  const actual = `${resource.scope}\0${resource.scope === 'project' ? String(resource.projectId) : ''}\0${resource.domainType}`
  const expected = `project\0${String(projectId)}\0${expectedDomainType}`
  if (actual !== expected) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `资源 ${String(resource.resourceId)} 不属于目标项目或资源类型不符`)
  }
}

async function readRevisionText(
  patentCase: PatentCase,
  workspaceRoot: string,
  matterId: MatterId,
  ref: CaseResourceRevisionRef,
): Promise<string> {
  const object = await patentCase.readCaseObject(workspaceRoot, matterId, ref.snapshotDigest, APPLICATION_CASE_READ_OPTIONS)
  return new TextDecoder().decode(object.bytes)
}

async function validateDraftRef(
  patentCase: PatentCase,
  workspaceRoot: string,
  matterId: MatterId,
  projection: PatentCaseProjection,
  projectId: ProjectId,
  role: keyof typeof APPLICATION_DRAFT_DOMAIN_TYPES,
  ref: CaseResourceRevisionRef,
): Promise<void> {
  const resource = resourceDefinition(projection, ref.resourceId)
  assertProjectScope(resource, projectId, APPLICATION_DRAFT_DOMAIN_TYPES[role])
  const projected = projection.resources.find(item => item.resourceId === ref.resourceId)
  if (projected === undefined || projected.heads.length !== 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `申请稿 ${role} 资源必须存在唯一当前版本`)
  }
  const head = projected.heads[0] as (typeof projected.heads)[number]
  if (`${String(head.revisionId)}\0${String(head.snapshotDigest)}` !== `${String(ref.revisionId)}\0${String(ref.snapshotDigest)}`) {
    throw new FigureHandoffError('REVISION_STALE', `申请稿 ${role} 引用不是项目当前版本`)
  }
  await patentCase.readCaseRevision(workspaceRoot, matterId, ref.resourceId, ref.revisionId, APPLICATION_CASE_READ_OPTIONS)
}

async function validateFigureRefs(
  patentCase: PatentCase,
  workspaceRoot: string,
  matterId: MatterId,
  projection: PatentCaseProjection,
  projectId: ProjectId,
  compatibilityCaseId: string,
  figures: readonly ImportedFigureArtifact[],
): Promise<void> {
  const figureIds = new Set<string>()
  const figureKeys = new Set<string>()
  for (const figure of figures) {
    const key = `${String(figure.figureNumber)}\0${figure.panelSuffix ?? ''}`
    if (figureIds.has(String(figure.figureId)) || figureKeys.has(key)) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '交接附图包含重复图身份或图号')
    }
    figureIds.add(String(figure.figureId))
    figureKeys.add(key)
    const refs: readonly { readonly domainType: string; readonly resource: CaseResourceRevisionRef }[] = [
      { domainType: FIGURE_DOMAIN_TYPES.artifact, resource: figure.artifact },
      { domainType: FIGURE_DOMAIN_TYPES.input, resource: figure.sources.input.resource },
      { domainType: FIGURE_DOMAIN_TYPES.geometry, resource: figure.sources.geometry.resource },
      { domainType: FIGURE_DOMAIN_TYPES.svg, resource: figure.sources.svg.resource },
      ...(figure.sources.specification === undefined
        ? []
        : [{ domainType: FIGURE_DOMAIN_TYPES.specification, resource: figure.sources.specification.resource }]),
    ]
    for (const item of refs) {
      const resource = resourceDefinition(projection, item.resource.resourceId)
      assertProjectScope(resource, projectId, item.domainType)
      revisionDefinition(projection, item.resource.resourceId, item.resource.revisionId, item.resource.snapshotDigest)
    }
    const artifact = await readRevisionText(patentCase, workspaceRoot, matterId, figure.artifact)
    const input = await readRevisionText(patentCase, workspaceRoot, matterId, figure.sources.input.resource)
    const geometry = await readRevisionText(patentCase, workspaceRoot, matterId, figure.sources.geometry.resource)
    const svg = await readRevisionText(patentCase, workspaceRoot, matterId, figure.sources.svg.resource)
    const specification = figure.sources.specification === undefined
      ? undefined
      : await readRevisionText(patentCase, workspaceRoot, matterId, figure.sources.specification.resource)
    validateImportedFigureContent({
      expected: figure,
      compatibilityCaseId,
      artifactText: artifact,
      inputText: input,
      geometryText: geometry,
      svgText: svg,
      ...(specification === undefined ? {} : { specificationText: specification }),
    })
  }
}

function selectProjection(
  projection: PatentCaseProjection,
  projectId: ProjectId,
  derivedRevisionId: RevisionId,
): ProjectionSelection {
  const resources = projection.resources.filter(resource =>
    resource.scope === 'project'
    && resource.projectId === projectId
    && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
  if (resources.length > 1) {
    throw new FigureHandoffError('PROJECT_AMBIGUOUS', '同一项目存在多个图面投影资源')
  }
  const resource = resources[0]
  if (resource === undefined) {
    return { resourceId: undefined, headRevisionId: undefined, parentRevisionIds: [] }
  }
  if (resource.requiresResolution) {
    throw new FigureHandoffError('PROJECT_AMBIGUOUS', '项目图面投影存在多个当前版本')
  }
  const head = resource.heads[0]
  if (head !== undefined) {
    return { resourceId: resource.resourceId, headRevisionId: head.revisionId, parentRevisionIds: [head.revisionId] }
  }
  const pendingRevision = projection.records.some(state => state.status === 'valid'
    && state.record.kind === 'case.revision'
    && state.record.body.revisionId === derivedRevisionId
    && state.record.body.resourceId === resource.resourceId)
  if (!pendingRevision) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '项目图面投影存在未完成的资源定义')
  }
  return { resourceId: resource.resourceId, headRevisionId: undefined, parentRevisionIds: [] }
}

function expectedRevisionCheck(selection: ProjectionSelection, expected: RevisionId | null): void {
  if (expected === null) {
    if (selection.headRevisionId !== undefined) {
      throw new FigureHandoffError('REVISION_STALE', '项目已有图面投影，首次交接预期必须引用当前版本')
    }
    return
  }
  if (selection.headRevisionId === undefined || selection.headRevisionId !== expected) {
    throw new FigureHandoffError('REVISION_STALE', '预期图面投影版本已过期，请刷新后重新交接')
  }
}

function buildProjectionPayload(input: {
  readonly project: ApplicationProject
  readonly legacyCaseId: string
  readonly figures: readonly ImportedFigureArtifact[]
  readonly abstractFigureNumber?: number
}): WorkbenchProjectionPayload {
  const source = (value: ImportedFigureSource): { readonly ref: string; readonly sha256: string } => ({
    ref: value.ref,
    sha256: value.sha256,
  })
  const figures: ProjectionFigure[] = input.figures.map(figure => ({
    sources: {
      input: source(figure.sources.input),
      geometry: source(figure.sources.geometry),
      svg: source(figure.sources.svg),
      ...(figure.sources.specification === undefined
        ? {}
        : { specification: source(figure.sources.specification) }),
    },
    artifactDigest: figure.artifactDigest,
    artifactRef: figure.artifactRef,
    figureNumber: figure.figureNumber,
    figureId: figure.figureId,
    ...(figure.deliveryEligible === undefined ? {} : { deliveryEligible: figure.deliveryEligible }),
    ...(figure.panelSuffix === undefined ? {} : { panelSuffix: figure.panelSuffix }),
  }))
  const artifactMap = new Map<string, ProjectionArtifact>()
  for (const figure of input.figures) {
    artifactMap.set(figure.artifactRef, {
      ref: figure.artifactRef,
      resourceId: figure.artifact.resourceId,
      revisionId: figure.artifact.revisionId,
    })
  }
  const sourceMap = new Map<string, ProjectionSource>()
  for (const figure of input.figures) {
    for (const source of [
      figure.sources.input,
      figure.sources.geometry,
      figure.sources.svg,
      ...(figure.sources.specification === undefined ? [] : [figure.sources.specification]),
    ]) {
      const existing = sourceMap.get(source.ref)
      if (existing === undefined) {
        sourceMap.set(source.ref, {
          ref: source.ref,
          sha256: source.sha256,
          resourceId: source.resource.resourceId,
          revisionId: source.resource.revisionId,
        })
      }
    }
  }
  return {
    schemaVersion: 1,
    legacyCaseId: input.legacyCaseId,
    title: input.project.title,
    applicationType: input.project.applicationType,
    ...(input.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: input.abstractFigureNumber }),
    figures,
    artifacts: [...artifactMap.values()].sort((left, right) => left.ref.localeCompare(right.ref)),
    sources: [...sourceMap.values()].sort((left, right) => left.ref.localeCompare(right.ref)),
  }
}

function normalizeRequestFigures(figures: readonly ImportedFigureArtifact[]): readonly ImportedFigureArtifact[] {
  return [...figures].sort((left, right) => String(left.figureId).localeCompare(String(right.figureId)))
}

function revisionPairs(
  drafts: FigureDraftSnapshot,
  figures: readonly ImportedFigureArtifact[],
  projection: CaseResourceRevisionRef,
): readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[] {
  const refs: CaseResourceRevisionRef[] = [
    drafts.claimsDraft,
    drafts.specificationDraft,
    ...(drafts.abstractDraft === undefined ? [] : [drafts.abstractDraft]),
    ...figures.flatMap(figure => [
      figure.artifact,
      figure.sources.input.resource,
      figure.sources.geometry.resource,
      figure.sources.svg.resource,
      ...(figure.sources.specification === undefined ? [] : [figure.sources.specification.resource]),
    ]),
    projection,
  ]
  const unique = new Map<string, { readonly resourceId: ResourceId; readonly revisionId: RevisionId }>()
  for (const ref of refs) {
    unique.set(`${String(ref.resourceId)}\0${String(ref.revisionId)}`, {
      resourceId: ref.resourceId,
      revisionId: ref.revisionId,
    })
  }
  return [...unique.values()]
}

async function validateHandoffInputs(input: {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly matterId: MatterId
  readonly projection: PatentCaseProjection
  readonly projectId: ProjectId
  readonly compatibilityCaseId: string
  readonly drafts: FigureDraftSnapshot
  readonly figures: readonly ImportedFigureArtifact[]
}): Promise<void> {
  await validateDraftRef(
    input.patentCase,
    input.workspaceRoot,
    input.matterId,
    input.projection,
    input.projectId,
    'claims',
    input.drafts.claimsDraft,
  )
  await validateDraftRef(
    input.patentCase,
    input.workspaceRoot,
    input.matterId,
    input.projection,
    input.projectId,
    'specification',
    input.drafts.specificationDraft,
  )
  if (input.drafts.abstractDraft !== undefined) {
    await validateDraftRef(
      input.patentCase,
      input.workspaceRoot,
      input.matterId,
      input.projection,
      input.projectId,
      'abstract',
      input.drafts.abstractDraft,
    )
  }
  await validateFigureRefs(
    input.patentCase,
    input.workspaceRoot,
    input.matterId,
    input.projection,
    input.projectId,
    input.compatibilityCaseId,
    input.figures,
  )
}

/**
 * Per-call service that verifies staged figure resources and publishes one atomic handoff.
 */
export class FigureHandoffService {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly producer: CaseToolProducer
  private readonly writer: CaseHostWriter
  private readonly now: () => Date

  /**
   * @param options - Authorized case service, workspace, producer, and optional writer seam.
   */
  constructor(options: FigureHandoffServiceOptions) {
    const workspaceRoot = options.workspaceRoot.trim()
    if (workspaceRoot === '') {
      throw new PatentCaseProtocolError('RECORD_INVALID', '交接服务需要非空的已授权工作目录')
    }
    assertCaseToolProducer(options.producer, '附图交接')
    this.patentCase = options.patentCase
    this.workspaceRoot = workspaceRoot
    this.producer = options.producer
    this.writer = options.writer ?? createCaseHostWriter(options.patentCase)
    this.now = options.now ?? (() => new Date())
  }

  /**
   * Verify drafts and staged figures, then publish one atomic project projection and handoff.
   * @param request - Operation, project, draft refs, staged figures, and expected projection revision.
   * @param signal - Optional cancellation signal checked before durable writes.
   * @returns Prepared or replayed handoff and commit identity.
   */
  async prepareFigureHandoff(
    request: PrepareFigureHandoffRequest,
    signal?: AbortSignal,
  ): Promise<PrepareFigureHandoffResult> {
    signal?.throwIfAborted()
    const figures = normalizeRequestFigures(request.figures)
    const requestDigest = handoffRequestDigest(request, figures)
    const projection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      request.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const existingCommit = findOperationCommit(projection, request.operationId)
    if (existingCommit !== undefined) {
      assertCommitReady(existingCommit, request.operationId)
      return this.replayExistingCommit(projection, existingCommit, request, requestDigest)
    }
    const project = await new ApplicationProjectService({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      producer: this.producer,
    }).readProject(request.matterId, request.projectId)
    if (project === undefined) {
      throw new FigureHandoffError('PROJECT_NOT_FOUND', '项目 ' + String(request.projectId) + ' 尚未登记')
    }
    const compatibility = await resolveFigureCompatibility({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      matterId: request.matterId,
    })
    await validateHandoffInputs({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      matterId: request.matterId,
      projection,
      projectId: request.projectId,
      compatibilityCaseId: compatibility.compatibility.legacyCaseId,
      drafts: request.drafts,
      figures,
    })
    const projectionRevisionId = projectionRevisionIdFor(request.operationId)
    const selection = selectProjection(projection, request.projectId, projectionRevisionId)
    expectedRevisionCheck(selection, request.expectedProjectionRevisionId)
    const projectionResourceId = selection.resourceId ?? projectionResourceIdFor(request.matterId, request.projectId)
    const projectionPayload = buildProjectionPayload({
      project,
      legacyCaseId: compatibility.compatibility.legacyCaseId,
      figures,
      ...(request.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: request.abstractFigureNumber }),
    })
    const projectionBytes = ENCODER.encode(canonicalJson(projectionPayload))
    const projectionRef: CaseResourceRevisionRef = {
      resourceId: projectionResourceId,
      revisionId: projectionRevisionId,
      snapshotDigest: contentDigest(projectionBytes),
    }
    const baseRevisions = [{ resourceId: projectionResourceId, revisionId: selection.headRevisionId ?? null }]
    const started = await this.patentCase.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: request.projectId,
      baseRevisions,
      restrictionGeneration: projection.restrictionGeneration,
      action: 'figure.handoff.prepare',
    })
    const stageOperationId = stageOperationIdFor(request.operationId)
    const stageRequestDigest = canonicalDigest({
      schemaVersion: 1,
      kind: 'patent.figure.handoff.stage',
      operationId: request.operationId,
      requestDigest,
    })
    const stageStarted = await this.patentCase.beginOperation({
      operationId: stageOperationId,
      requestDigest: stageRequestDigest,
      matterId: request.matterId,
      projectId: request.projectId,
      baseRevisions,
      restrictionGeneration: projection.restrictionGeneration,
      action: 'figure.handoff.stage',
    })
    const existingCandidate = this.findExistingCandidate(projection, stageOperationId)
    const createdAt = existingCandidate?.createdAt ?? this.now().toISOString()
    const handoff = buildHandoffRecord({
      matterId: request.matterId,
      projectId: request.projectId,
      operationId: request.operationId,
      drafts: request.drafts,
      figures,
      projection: projectionRef,
      createdAt,
      createdBy: started.context.principal.actorId,
      requestDigest,
      ...(request.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: request.abstractFigureNumber }),
      ...(request.supersedesHandoffId === undefined ? {} : { supersedesHandoffId: request.supersedesHandoffId }),
    })
    const candidate = await registerHandoffCandidate({
      writer: this.writer,
      stageStarted: stageStarted.context,
      workspaceRoot: this.workspaceRoot,
      producer: serviceProducer(stageStarted.context, this.producer),
      createdAt,
      baseRevisions,
      projectionBytes,
      figures,
      handoffId: handoff.handoffId,
    })
    signal?.throwIfAborted()
    const producer = serviceProducer(started.context, this.producer)
    const records = await writeHandoffRecords({
      writer: this.writer,
      context: started.context,
      workspaceRoot: this.workspaceRoot,
      createdAt,
      producer,
      compatibility,
      selection,
      projectionResourceId,
      projectionRevisionId,
      projectionBytes,
      handoff,
      projectId: request.projectId,
      operationId: request.operationId,
    })
    const parentCommitIds = linearCaseCommitHeads(projection)
    const recordRefs = [...new Set([candidate.candidateRecordId, records.compatibilityRecordId, records.handoffRecordId])].sort()
    const published = await this.writer.publishCaseCommit(started.context, this.workspaceRoot, {
      schemaVersion: 1,
      kind: 'case.commit',
      createdAt,
      producer,
      body: {
        operationId: request.operationId,
        parentCommitIds: [...parentCommitIds],
        revisions: revisionPairs(request.drafts, figures, projectionRef),
        recordRefs,
        restrictionGeneration: projection.restrictionGeneration,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    return {
      status: 'prepared',
      handoff,
      projection: projectionRef,
      compatibility: compatibility.compatibility,
      commitId: published.digest,
    }
  }

  private findExistingCandidate(
    projection: PatentCaseProjection,
    stageOperationId: OperationId,
  ): { readonly createdAt: string } | undefined {
    for (const state of projection.records) {
      if (state.status === 'valid' && state.record.kind === 'case.candidate'
        && state.record.body.operationId === stageOperationId) {
        return { createdAt: state.record.createdAt }
      }
    }
    return undefined
  }

  private async replayExistingCommit(
    projection: PatentCaseProjection,
    existingCommit: NonNullable<ReturnType<typeof findOperationCommit>>,
    request: PrepareFigureHandoffRequest,
    requestDigest: Digest,
  ): Promise<PrepareFigureHandoffResult> {
    const referenced = new Set(existingCommit.recordRefs.map(String))
    for (const state of projection.records) {
      if (state.status !== 'valid' || state.record.kind !== FIGURE_HANDOFF_RECORD_TYPE || !referenced.has(state.id)) continue
      const handoff = validateFigureWorkbenchHandoff(state.record.body)
      if (handoff.requestDigest !== requestDigest) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '同一交接操作已绑定不同请求')
      }
      const compatibility = await resolveFigureCompatibility({
        patentCase: this.patentCase,
        workspaceRoot: this.workspaceRoot,
        matterId: request.matterId,
      })
      return {
        status: 'replayed',
        handoff,
        projection: handoff.baseProjection,
        compatibility: compatibility.compatibility,
        commitId: existingCommit.id,
      }
    }
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '操作已提交但不是附图交接')
  }
}
