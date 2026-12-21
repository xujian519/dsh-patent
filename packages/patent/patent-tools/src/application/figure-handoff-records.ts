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
  CaseResourceRevisionRef,
  FigureDraftSnapshot,
  FigureHandoffFigure,
  FigureHandoffId,
  FigureWorkbenchHandoff,
} from '@deepseek-ai/dsh-patent-core/workbench-types'
import { errorMessage } from '@deepseek-ai/dsh-value'
import { APPLICATION_CASE_READ_OPTIONS } from './managed-records.ts'
import type { ResolvedFigureCompatibility } from './compatibility-service.ts'
import type { ImportedFigureArtifact } from './figure-artifact-types.ts'

/** Selected committed project projection identity used during handoff planning. */
export interface ProjectionSelection {
  readonly resourceId: ResourceId | undefined
  readonly headRevisionId: RevisionId | undefined
  readonly parentRevisionIds: readonly RevisionId[]
}

function handoffIdFor(matterId: MatterId, projectId: ProjectId, operationId: OperationId): FigureHandoffId {
  return brandString<FigureHandoffId>(
    `handoff_${sha256Hex(canonicalJson({ kind: 'patent.figure.handoff', matterId, projectId, operationId })).slice(0, 32)}`,
  )
}

function handoffFigures(figures: readonly ImportedFigureArtifact[]): readonly FigureHandoffFigure[] {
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
      handoffId: handoffIdFor(input.matterId, input.projectId, input.operationId),
      matterId: input.matterId,
      projectId: input.projectId,
      claimsDraft: input.drafts.claimsDraft,
      specificationDraft: input.drafts.specificationDraft,
      ...(input.drafts.abstractDraft === undefined ? {} : { abstractDraft: input.drafts.abstractDraft }),
      baseProjection: input.projection,
      figures: handoffFigures(input.figures),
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
