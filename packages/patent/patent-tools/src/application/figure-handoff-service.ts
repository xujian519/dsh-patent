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
  JsonObject,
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
import { ARTIFACT_RECORD_KIND, type CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  FIGURE_HANDOFF_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  FigureHandoffError,
  canonicalJson,
  validateFigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CaseResourceRevisionRef,
  FigureDraftSnapshot,
  FigureHandoffId,
  FigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import {
  APPLICATION_CASE_READ_OPTIONS,
  assertCaseToolProducer,
  asRecordInvalidError,
  assertCommitReady,
  findOperationCommit,
  linearCaseCommitHeads,
  serviceProducer,
} from './managed-records.ts'
import { ApplicationProjectService } from './project-service.ts'
import { resolveFigureCompatibility, type ResolvedFigureCompatibility } from './compatibility-service.ts'
import { validateImportedFigureContent, validateImportedFigureReceipt } from './figure-artifact-content.ts'
import type { ImportedFigureArtifact } from './figure-artifact-types.ts'
import {
  buildHandoffRecord,
  buildWorkbenchProjectionPayload,
  figureHandoffFigures,
  figureHandoffId,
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

type ResolvedHandoffPlan =
  | { readonly kind: 'replay'; readonly result: PrepareFigureHandoffResult }
  | {
    readonly kind: 'write'
    readonly projection: PatentCaseProjection
    readonly selection: ProjectionSelection
    readonly projectionResourceId: ResourceId
    readonly compatibility: ResolvedFigureCompatibility
    readonly projectionBytes: Uint8Array
    readonly projectionRef: CaseResourceRevisionRef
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
    const artifactValue = validateImportedFigureContent({
      expected: figure,
      compatibilityCaseId,
      artifactText: artifact,
      inputText: input,
      geometryText: geometry,
      svgText: svg,
      ...(specification === undefined ? {} : { specificationText: specification }),
    })
    const confirmation = artifactValue.pdir.document.semanticConfirmation
    assertFigureReceiptRecord(projection, figure, confirmation?.approvalReceiptRef)
    if (figure.receipt !== undefined && confirmation !== undefined) {
      const object = await patentCase.readCaseObject(
        workspaceRoot,
        matterId,
        figure.receipt.contentDigest,
        APPLICATION_CASE_READ_OPTIONS,
      )
      let receiptText: string
      try {
        receiptText = new TextDecoder('utf-8', { fatal: true }).decode(object.bytes)
      } catch (error: unknown) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `附图 ${String(figure.figureId)} 的审批回执不是有效 UTF-8`, { cause: error })
      }
      validateImportedFigureReceipt({
        artifact: artifactValue,
        receiptRef: figure.receipt.ref,
        receiptText,
        compatibilityCaseId,
      })
    }
  }
}

function assertFigureReceiptRecord(
  projection: PatentCaseProjection,
  figure: ImportedFigureArtifact,
  approvalReceiptRef: string | undefined,
): void {
  const receipt = figure.receipt
  if (approvalReceiptRef === undefined) {
    if (receipt !== undefined) {
      throw new PatentCaseProtocolError('RECORD_INVALID', `附图 ${String(figure.figureId)} 没有语义确认，不能携带审批回执`)
    }
    return
  }
  if (receipt === undefined) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图 ${String(figure.figureId)} 的语义确认缺少审批回执`)
  }
  if (receipt.ref !== approvalReceiptRef) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图 ${String(figure.figureId)} 的审批回执引用与语义确认不符`)
  }
  let state: Extract<PatentCaseProjection['records'][number], { readonly status: 'valid' }> | undefined
  for (const item of projection.records) {
    if (item.status === 'valid' && item.record.kind === ARTIFACT_RECORD_KIND && item.id === receipt.recordId) {
      state = item
      break
    }
  }
  if (state === undefined) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图 ${String(figure.figureId)} 的审批回执记录不存在`)
  }
  const body = state.record.body as JsonObject
  if (body['registration'] !== 'evidence'
    || body['artifactName'] !== 'figure_review'
    || body['ref'] !== receipt.ref
    || body['digest'] !== receipt.ref.slice('figure_review@'.length)
    || body['contentDigest'] !== receipt.contentDigest) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图 ${String(figure.figureId)} 的审批回执记录不一致`)
  }
}

function selectProjection(
  projection: PatentCaseProjection,
  projectId: ProjectId,
  operationId: OperationId,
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
  const definition = resourceDefinition(projection, resource.resourceId)
  const pendingFromDefinition = projection.records.some(state => state.status === 'valid'
    && state.record.kind === 'case.revision'
    && state.record.body.resourceId === resource.resourceId
    && state.record.body.revisionId === projectionRevisionIdFor(definition.operationId))
  if (definition.operationId !== operationId && !pendingFromDefinition) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '项目图面投影存在未完成的资源定义')
  }
  // An uncommitted resource definition left by a failed handoff has no readable
  // head; reuse its stable identity so a fresh operation can publish the first version.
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
    const initialProjection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      request.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const initialCommit = findOperationCommit(initialProjection, request.operationId)
    if (initialCommit !== undefined) {
      assertCommitReady(initialCommit, request.operationId)
      return this.replayExistingCommit(initialProjection, initialCommit, request, requestDigest)
    }
    const projectionRevisionId = projectionRevisionIdFor(request.operationId)
    const initialSelection = selectProjection(initialProjection, request.projectId, request.operationId)
    expectedRevisionCheck(initialSelection, request.expectedProjectionRevisionId)
    const initialProjectionResourceId = initialSelection.resourceId
      ?? projectionResourceIdFor(request.matterId, request.projectId)
    const baseRevisions = [{
      resourceId: initialProjectionResourceId,
      revisionId: initialSelection.headRevisionId ?? null,
    }]
    const started = await this.patentCase.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: request.projectId,
      baseRevisions,
      restrictionGeneration: initialProjection.restrictionGeneration,
      action: 'figure.handoff.prepare',
    })
    signal?.throwIfAborted()
    return this.writer.withCaseWriteTransaction(started.context, this.workspaceRoot, async () => {
      const plan = await this.resolveHandoffPlan(
        request,
        figures,
        requestDigest,
        projectionRevisionId,
        started.context.restrictionGeneration,
      )
      if (plan.kind === 'replay') return plan.result
      const { projection, selection, projectionResourceId, compatibility, projectionBytes, projectionRef } = plan
      const transactionBaseRevisions = [{ resourceId: projectionResourceId, revisionId: selection.headRevisionId ?? null }]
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
        baseRevisions: transactionBaseRevisions,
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
        baseRevisions: transactionBaseRevisions,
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
      const recordRefs = [...new Set([
        candidate.candidateRecordId,
        records.compatibilityRecordId,
        records.handoffRecordId,
        ...figures.flatMap(figure => figure.receipt === undefined ? [] : [figure.receipt.recordId]),
      ])].sort()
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
    })
  }

  private async resolveHandoffPlan(
    request: PrepareFigureHandoffRequest,
    figures: readonly ImportedFigureArtifact[],
    requestDigest: Digest,
    projectionRevisionId: RevisionId,
    restrictionGeneration: number,
  ): Promise<ResolvedHandoffPlan> {
    const projection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      request.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const existingCommit = findOperationCommit(projection, request.operationId)
    if (existingCommit !== undefined) {
      assertCommitReady(existingCommit, request.operationId)
      return { kind: 'replay', result: await this.replayExistingCommit(projection, existingCommit, request, requestDigest) }
    }
    if (projection.restrictionGeneration !== restrictionGeneration) {
      throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续准备旧代次的交接')
    }
    const selection = selectProjection(projection, request.projectId, request.operationId)
    expectedRevisionCheck(selection, request.expectedProjectionRevisionId)
    const projectionResourceId = selection.resourceId ?? projectionResourceIdFor(request.matterId, request.projectId)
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
    const projectionPayload = buildWorkbenchProjectionPayload({
      project,
      legacyCaseId: compatibility.compatibility.legacyCaseId,
      figures,
      ...(request.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: request.abstractFigureNumber }),
    })
    const projectionBytes = ENCODER.encode(canonicalJson(projectionPayload))
    return {
      kind: 'write',
      projection,
      selection,
      projectionResourceId,
      compatibility,
      projectionBytes,
      projectionRef: {
        resourceId: projectionResourceId,
        revisionId: projectionRevisionId,
        snapshotDigest: contentDigest(projectionBytes),
      },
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
    const handoffs: Array<{ readonly id: Digest; readonly handoff: ReturnType<typeof validateFigureWorkbenchHandoff> }> = []
    for (const state of projection.records) {
      if (state.status !== 'valid' || state.record.kind !== FIGURE_HANDOFF_RECORD_TYPE || !referenced.has(state.id)) continue
      let handoff: ReturnType<typeof validateFigureWorkbenchHandoff>
      try {
        handoff = validateFigureWorkbenchHandoff(state.record.body)
      } catch (error: unknown) {
        return asRecordInvalidError(error)
      }
      handoffs.push({ id: state.id as Digest, handoff })
    }
    if (handoffs.length !== 1) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '操作已提交但不是唯一一份附图交接')
    }
    const stored = handoffs[0] as { readonly id: Digest; readonly handoff: ReturnType<typeof validateFigureWorkbenchHandoff> }
    const { handoff } = stored
    const figures = normalizeRequestFigures(request.figures)
    const sameDraft = (expected: CaseResourceRevisionRef | undefined, actual: CaseResourceRevisionRef | undefined): boolean =>
      expected === undefined
        ? actual === undefined
        : actual !== undefined && canonicalJson(expected) === canonicalJson(actual)
    if (handoff.requestDigest !== requestDigest
      || handoff.handoffId !== figureHandoffId(request.matterId, request.projectId, request.operationId)
      || handoff.operationId !== request.operationId
      || handoff.matterId !== request.matterId
      || handoff.projectId !== request.projectId
      || !sameDraft(request.drafts.claimsDraft, handoff.claimsDraft)
      || !sameDraft(request.drafts.specificationDraft, handoff.specificationDraft)
      || !sameDraft(request.drafts.abstractDraft, handoff.abstractDraft)
      || canonicalJson(handoff.figures) !== canonicalJson(figureHandoffFigures(figures))
      || handoff.abstractFigureNumber !== request.abstractFigureNumber
      || handoff.supersedesHandoffId !== request.supersedesHandoffId
      || handoff.baseProjection.revisionId !== projectionRevisionIdFor(request.operationId)) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '同一交接操作已绑定不同请求或记录身份')
    }
    const projectionResource = resourceDefinition(projection, handoff.baseProjection.resourceId)
    assertProjectScope(projectionResource, request.projectId, FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    revisionDefinition(
      projection,
      handoff.baseProjection.resourceId,
      handoff.baseProjection.revisionId,
      handoff.baseProjection.snapshotDigest,
    )
    const compatibility = await resolveFigureCompatibility({
      patentCase: this.patentCase,
      workspaceRoot: this.workspaceRoot,
      matterId: request.matterId,
    })
    if (compatibility.status !== 'existing') {
      throw new PatentCaseProtocolError('RECORD_INVALID', '已提交交接缺少对应的兼容身份记录')
    }
    const stageOperationId = stageOperationIdFor(request.operationId)
    const candidates = projection.records.filter(state => state.status === 'valid'
      && state.record.kind === 'case.candidate'
      && state.record.body.operationId === stageOperationId)
    const candidate = candidates[0]
    if (candidates.length !== 1 || candidate === undefined) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '交接操作缺少唯一的暂存候选')
    }
    const expectedRefs = [...new Set([
      stored.id,
      compatibility.recordId,
      candidate.id,
      ...figures.flatMap(figure => figure.receipt === undefined ? [] : [figure.receipt.recordId]),
    ])].map(String).sort()
    const actualRefs = existingCommit.recordRefs.map(String).sort()
    if (expectedRefs.length !== actualRefs.length || expectedRefs.some((ref, index) => ref !== actualRefs[index])) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '交接提交引用了另一组记录')
    }
    const pairKey = (pair: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }): string =>
      `${String(pair.resourceId)}\0${String(pair.revisionId)}`
    const expectedRevisions = revisionPairs(request.drafts, figures, handoff.baseProjection).map(pairKey).sort()
    const actualRevisions = existingCommit.revisions.map(pairKey).sort()
    if (expectedRevisions.length !== actualRevisions.length
      || expectedRevisions.some((revision, index) => revision !== actualRevisions[index])) {
      throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '交接提交包含另一组资源修订')
    }
    return {
      status: 'replayed',
      handoff,
      projection: handoff.baseProjection,
      compatibility: compatibility.compatibility,
      commitId: existingCommit.id,
    }
  }
}
