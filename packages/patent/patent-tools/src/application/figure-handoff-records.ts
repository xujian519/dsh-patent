/** Durable handoff records, candidates, and commit inputs shared by handoff services. */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  CaseHostWriter,
  Digest,
  MatterId,
  OperationContext,
  OperationId,
  ProjectId,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError, canonicalDigest, contentDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import {
  FIGURE_COMPATIBILITY_CAPABILITY,
  FIGURE_COMPATIBILITY_RECORD_TYPE,
  FIGURE_HANDOFF_CAPABILITY,
  FIGURE_HANDOFF_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  canonicalJson,
  sha256Hex,
  validateFigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core'
import type {
  ApplicationProject,
  ApplicationType,
  CaseResourceRevisionRef,
  FigureDraftSnapshot,
  FigureHandoffFigure,
  FigureHandoffId,
  FigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { APPLICATION_CASE_READ_OPTIONS } from './managed-records.ts'
import type { ResolvedFigureCompatibility } from './compatibility-service.ts'
import type { ImportedFigureArtifact, ImportedFigureSource } from './figure-artifact-types.ts'

/** Selected committed project projection identity used during handoff planning. */
export interface ProjectionSelection {
  readonly resourceId: ResourceId | undefined
  readonly headRevisionId: RevisionId | undefined
  readonly parentRevisionIds: readonly RevisionId[]
}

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

/**
 * Derive the stable handoff identity from its matter, project, and operation.
 * @param matterId - Matter owning the handoff.
 * @param projectId - Project receiving the figures.
 * @param operationId - Handoff preparation operation.
 * @returns Deterministic handoff identity.
 */
export function figureHandoffId(matterId: MatterId, projectId: ProjectId, operationId: OperationId): FigureHandoffId {
  return brandString<FigureHandoffId>(
    `handoff_${sha256Hex(canonicalJson({ kind: 'patent.figure.handoff', matterId, projectId, operationId })).slice(0, 32)}`,
  )
}

/**
 * Convert imported figure descriptors to the immutable handoff representation.
 * @param figures - Deterministically ordered imported figure descriptors.
 * @returns Figure bindings recorded by the handoff and projection.
 */
export function figureHandoffFigures(figures: readonly ImportedFigureArtifact[]): readonly FigureHandoffFigure[] {
  return figures.map(figure => ({
    figureId: figure.figureId,
    figureNumber: figure.figureNumber,
    ...(figure.panelSuffix === undefined ? {} : { panelSuffix: figure.panelSuffix }),
    artifact: {
      ref: figure.artifactRef,
      artifactDigest: figure.artifactDigest,
      resource: figure.artifact,
    },
    sources: {
      input: figure.sources.input,
      geometry: figure.sources.geometry,
      svg: figure.sources.svg,
      ...(figure.sources.specification === undefined ? {} : { specification: figure.sources.specification }),
    },
  }))
}

/**
 * Normalize one prepare request into its durable request digest.
 * @param request - Operation, project, drafts, figures, and expected projection state.
 * @param figures - Deterministically ordered imported figure descriptors.
 * @returns Canonical SHA-256 digest used for operation idempotency.
 */
export function handoffRequestDigest(
  request: {
    readonly matterId: MatterId
    readonly projectId: ProjectId
    readonly drafts: FigureDraftSnapshot
    readonly expectedProjectionRevisionId: RevisionId | null
    readonly abstractFigureNumber?: number
    readonly supersedesHandoffId?: FigureHandoffId
  },
  figures: readonly ImportedFigureArtifact[],
): Digest {
  return canonicalDigest({
    schemaVersion: 1,
    kind: 'patent.figure.handoff.prepare',
    matterId: request.matterId,
    projectId: request.projectId,
    drafts: request.drafts,
    figures,
    expectedProjectionRevisionId: request.expectedProjectionRevisionId,
    abstractFigureNumber: request.abstractFigureNumber ?? null,
    supersedesHandoffId: request.supersedesHandoffId ?? null,
  })
}

/**
 * Build the immutable project workbench projection for one prepared handoff.
 * @param input - Committed project metadata, compatibility id, and verified figures.
 * @returns Canonically serializable workbench projection payload.
 */
export function buildWorkbenchProjectionPayload(input: {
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
      if (existing !== undefined && existing.sha256 !== source.sha256) {
        throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `同一来源引用 ${source.ref} 声明了不同摘要`)
      }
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

/**
 * Build and validate the immutable handoff record for one prepare request.
 * @param input - Identity, drafts, figures, projection baseline, and operation facts.
 * @returns Validated immutable handoff body.
 */
export function buildHandoffRecord(input: {
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly operationId: OperationId
  readonly drafts: FigureDraftSnapshot
  readonly figures: readonly ImportedFigureArtifact[]
  readonly projection: CaseResourceRevisionRef
  readonly createdAt: string
  readonly createdBy: FigureWorkbenchHandoff['createdBy']
  readonly requestDigest: Digest
  readonly abstractFigureNumber?: number
  readonly supersedesHandoffId?: FigureHandoffId
}): FigureWorkbenchHandoff {
  try {
    return validateFigureWorkbenchHandoff({
      schemaVersion: 1,
      handoffId: figureHandoffId(input.matterId, input.projectId, input.operationId),
      matterId: input.matterId,
      projectId: input.projectId,
      claimsDraft: input.drafts.claimsDraft,
      specificationDraft: input.drafts.specificationDraft,
      ...(input.drafts.abstractDraft === undefined ? {} : { abstractDraft: input.drafts.abstractDraft }),
      baseProjection: input.projection,
      figures: figureHandoffFigures(input.figures),
      ...(input.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: input.abstractFigureNumber }),
      ...(input.supersedesHandoffId === undefined ? {} : { supersedesHandoffId: input.supersedesHandoffId }),
      operationId: input.operationId,
      createdAt: input.createdAt,
      createdBy: input.createdBy,
      requestDigest: input.requestDigest,
    })
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', `附图交接记录不合法：${errorMessage(error)}`, { cause: error })
  }
}

/**
 * Register or recover the immutable staging candidate for one handoff operation.
 * @param input - Writer, staged operation context, and the complete handoff input set.
 * @returns Recorded or replayed candidate identity.
 */
export function registerHandoffCandidate(input: {
  readonly writer: CaseHostWriter
  readonly stageStarted: OperationContext
  readonly workspaceRoot: string
  readonly producer: RecordProducer
  readonly createdAt: string
  readonly baseRevisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId | null }[]
  readonly projectionBytes: Uint8Array
  readonly figures: readonly ImportedFigureArtifact[]
  readonly handoffId: FigureHandoffId
}): ReturnType<CaseHostWriter['registerCaseCandidate']> {
  const digests = [
    contentDigest(input.projectionBytes),
    ...input.figures.flatMap(figure => [
      figure.artifact.snapshotDigest,
      figure.sources.input.resource.snapshotDigest,
      figure.sources.geometry.resource.snapshotDigest,
      figure.sources.svg.resource.snapshotDigest,
      ...(figure.sources.specification === undefined ? [] : [figure.sources.specification.resource.snapshotDigest]),
    ]),
  ]
  return input.writer.registerCaseCandidate(input.stageStarted, input.workspaceRoot, {
    createdAt: input.createdAt,
    producer: input.producer,
    targets: input.baseRevisions.map(ref => ({ resourceId: ref.resourceId, baseRevisionId: ref.revisionId })),
    artifactDigests: digests.filter((value, index, list) => list.indexOf(value) === index),
    domainRecordIds: [],
    inputRefs: [input.handoffId, ...input.figures.map(figure => figure.artifactRef)].sort(),
  })
}

/**
 * Write compatibility, projection, and handoff records that precede the final commit.
 * @param input - Writer, operation context, deterministic projection data, and handoff body.
 * @returns Commit record references for compatibility and handoff records.
 */
export async function writeHandoffRecords(input: {
  readonly writer: CaseHostWriter
  readonly context: OperationContext
  readonly workspaceRoot: string
  readonly createdAt: string
  readonly producer: RecordProducer
  readonly compatibility: ResolvedFigureCompatibility
  readonly selection: ProjectionSelection
  readonly projectionResourceId: ResourceId
  readonly projectionRevisionId: RevisionId
  readonly projectionBytes: Uint8Array
  readonly handoff: FigureWorkbenchHandoff
  readonly projectId: ProjectId
  readonly operationId: OperationId
}): Promise<{ readonly compatibilityRecordId: Digest; readonly handoffRecordId: Digest }> {
  let compatibilityRecordId: Digest
  if (input.compatibility.status === 'new') {
    const written = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
      schemaVersion: 1,
      kind: FIGURE_COMPATIBILITY_RECORD_TYPE,
      createdAt: input.createdAt,
      requires: [FIGURE_COMPATIBILITY_CAPABILITY],
      producer: input.producer,
      body: input.compatibility.compatibility,
    }, APPLICATION_CASE_READ_OPTIONS)
    compatibilityRecordId = written.digest
  } else {
    compatibilityRecordId = input.compatibility.recordId
  }
  if (input.selection.resourceId === undefined) {
    await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt: input.createdAt,
      producer: input.producer,
      body: {
        resourceId: input.projectionResourceId,
        scope: 'project',
        projectId: input.projectId,
        domainType: FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: input.operationId,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
  }
  const projectionFile = await input.writer.putCaseObject(input.context, input.workspaceRoot, input.projectionBytes)
  await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      revisionId: input.projectionRevisionId,
      resourceId: input.projectionResourceId,
      parentRevisionIds: [...input.selection.parentRevisionIds],
      snapshotDigest: projectionFile.digest,
      mediaType: 'application/json',
      byteLength: input.projectionBytes.byteLength,
      domainRecordIds: [],
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  const handoffRecord = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
    schemaVersion: 1,
    kind: FIGURE_HANDOFF_RECORD_TYPE,
    createdAt: input.createdAt,
    requires: [FIGURE_HANDOFF_CAPABILITY],
    producer: input.producer,
    body: input.handoff,
  }, APPLICATION_CASE_READ_OPTIONS)
  return { compatibilityRecordId, handoffRecordId: handoffRecord.digest }
}
