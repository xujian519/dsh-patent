/**
 * Committed-record reconciliation and write planning for figure artifact imports.
 *
 * Import retries compare existing immutable records against staged content before
 * reusing them and write only missing resource, revision, and receipt records.
 * @module @deepseek-ai/dsh-patent-tools/application/figure-artifact-import-records
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  CaseHostWriter,
  Digest,
  OperationContext,
  OperationId,
  ProjectId,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError, type PatentCaseProjection } from '@deepseek-ai/dsh-patent-case/protocol'
import { ARTIFACT_RECORD_KIND } from '@deepseek-ai/dsh-patent-case-tools'
import type { FigureId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { APPLICATION_CASE_READ_OPTIONS } from './managed-records.ts'
import type { ImportedFigureArtifact, ImportedFigureSource } from './figure-artifact-types.ts'

/** One planned immutable import content body with its derived resource and revision identities. */
export interface PlannedContent {
  readonly ref: string
  readonly sha256?: string
  readonly domainType: string
  readonly mediaType: string
  readonly bytes: Uint8Array
  readonly text: string
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
}

/** One planned approval receipt staged alongside the importing figure artifacts. */
export interface PlannedReceipt {
  readonly ref: string
  readonly digest: string
  readonly contentDigest: Digest
  readonly bytes: Uint8Array
  readonly text: string
}

/** One figure plan combining its pointer identity with all immutable content bodies. */
export interface PlannedFigure {
  readonly pointerPath: string
  readonly figureId: FigureId
  readonly figureNumber: number
  readonly panelSuffix?: string
  readonly deliveryEligible?: boolean
  readonly artifactRef: string
  readonly artifactDigest: string
  readonly artifact: PlannedContent
  readonly input: PlannedContent
  readonly geometry: PlannedContent
  readonly svg: PlannedContent
  readonly specification?: PlannedContent
  readonly receipt?: PlannedReceipt
}

/** Existing committed content records found for one planned import body. */
export interface LocatedContent {
  readonly content: PlannedContent
  readonly resourceRecordId?: Digest
  readonly revisionRecordId?: Digest
  readonly createdAt?: string
}

/** Record digests produced by one import write pass. */
export interface WrittenLocatedContent {
  readonly recordDigests: ReadonlySet<Digest>
  readonly receiptRecordIds: ReadonlyMap<string, Digest>
}

/**
 * Enumerate every immutable content body declared by one figure plan.
 * @param plan - Planned figure carrying artifact and source bodies.
 * @returns Artifact, source, and optional specification bodies.
 */
export function contentsOf(plan: PlannedFigure): readonly PlannedContent[] {
  return [plan.artifact, plan.input, plan.geometry, plan.svg, ...(plan.specification === undefined ? [] : [plan.specification])]
}

type ValidRecordState = Extract<PatentCaseProjection['records'][number], { readonly status: 'valid' }>
interface FoundResourceRecord {
  readonly id: Digest
  readonly createdAt: string
  readonly body: Extract<ValidRecordState['record'], { readonly kind: 'case.resource' }>['body']
}
interface FoundRevisionRecord {
  readonly id: Digest
  readonly createdAt: string
  readonly body: Extract<ValidRecordState['record'], { readonly kind: 'case.revision' }>['body']
}

function validResourceRecords(projection: Pick<PatentCaseProjection, 'records'>, resourceId: ResourceId): readonly FoundResourceRecord[] {
  const records: FoundResourceRecord[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.resource') continue
    if (state.record.body.resourceId !== resourceId) continue
    records.push({ id: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body })
  }
  return records
}

function validRevisionRecords(projection: Pick<PatentCaseProjection, 'records'>, revisionId: RevisionId): readonly FoundRevisionRecord[] {
  const records: FoundRevisionRecord[] = []
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.revision') continue
    if (state.record.body.revisionId !== revisionId) continue
    records.push({ id: state.id as Digest, createdAt: state.record.createdAt, body: state.record.body })
  }
  return records
}

/**
 * Verify existing committed records for one planned content body and return their identities when reusable.
 * @param projection - Current case projection.
 * @param projectId - Target project ownership.
 * @param operationId - Importing operation identity.
 * @param content - Planned content body to match against committed records.
 * @returns Existing resource and revision record identities when present and consistent.
 */
export function verifyExistingContent(
  projection: Pick<PatentCaseProjection, 'records'>,
  projectId: ProjectId,
  operationId: OperationId,
  content: PlannedContent,
): { readonly resourceRecordId?: Digest; readonly revisionRecordId?: Digest; readonly createdAt?: string } {
  const resources = validResourceRecords(projection, content.resourceId)
  const revisions = validRevisionRecords(projection, content.revisionId)
  if (resources.length > 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `资源 ${String(content.resourceId)} 存在多个资源记录`)
  }
  if (revisions.length > 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `修订 ${String(content.revisionId)} 存在多个修订记录`)
  }
  const resource = resources[0]
  const revision = revisions[0]
  if (resource !== undefined) {
    const body = resource.body
    if (body.scope !== 'project' || body.projectId !== projectId || body.domainType !== content.domainType
      || body.operationId !== operationId) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `资源 ${String(content.resourceId)} 与当前导入请求或内容不一致`)
    }
  }
  if (revision !== undefined) {
    const body = revision.body
    if (body.resourceId !== content.resourceId
      || body.snapshotDigest !== content.snapshotDigest
      || body.mediaType !== content.mediaType
      || body.byteLength !== content.bytes.byteLength) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `修订 ${String(content.revisionId)} 与当前导入内容不一致`)
    }
  }
  const existing = resource ?? revision
  return {
    ...(resource === undefined ? {} : { resourceRecordId: resource.id }),
    ...(revision === undefined ? {} : { revisionRecordId: revision.id }),
    ...(existing === undefined ? {} : { createdAt: existing.createdAt }),
  }
}

/**
 * Locate and verify existing committed records for every planned content body.
 * @param projection - Current case projection.
 * @param plans - Planned figure contents.
 * @param projectId - Target project ownership.
 * @param operationId - Importing operation identity.
 * @returns Located existing records for each planned content body.
 */
export function locateExistingContent(
  projection: Pick<PatentCaseProjection, 'records'>,
  plans: readonly PlannedFigure[],
  projectId: ProjectId,
  operationId: OperationId,
): LocatedContent[] {
  const located: LocatedContent[] = []
  for (const plan of plans) {
    for (const content of contentsOf(plan)) {
      located.push({ content, ...verifyExistingContent(projection, projectId, operationId, content) })
    }
  }
  return located
}

function findExistingReceiptRecord(
  projection: PatentCaseProjection,
  receipt: PlannedReceipt,
): { readonly id: Digest; readonly createdAt: string } | undefined {
  let found: { readonly id: Digest; readonly createdAt: string } | undefined
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== ARTIFACT_RECORD_KIND) continue
    const body = state.record.body
    if (body['ref'] !== receipt.ref) continue
    if (body['artifactName'] !== 'figure_review' || body['registration'] !== 'evidence'
      || body['contentDigest'] !== receipt.contentDigest || body['digest'] !== receipt.digest
      || body['bytes'] !== receipt.bytes.byteLength || body['mediaType'] !== 'application/json') {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `附图审批回执 ${receipt.ref} 已存在不一致的制品记录`)
    }
    if (found !== undefined) {
      throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `附图审批回执 ${receipt.ref} 已存在多条制品记录`)
    }
    found = { id: brandString<Digest>(state.id), createdAt: state.record.createdAt }
  }
  return found
}

/**
 * Write missing immutable resources, objects, revisions, and receipts for one import.
 * @param input - Writer, operation context, project ownership, and planned content.
 * @returns Written record digests and staged receipt record identities.
 */
export async function writeLocatedContent(input: {
  readonly writer: CaseHostWriter
  readonly context: OperationContext
  readonly workspaceRoot: string
  readonly projectId: ProjectId
  readonly operationId: OperationId
  readonly createdAt: string
  readonly producer: RecordProducer
  readonly projection: PatentCaseProjection
  readonly located: readonly LocatedContent[]
  readonly plans: readonly PlannedFigure[]
}): Promise<WrittenLocatedContent> {
  const recordDigests = new Set<Digest>()
  const receiptRecordIds = new Map<string, Digest>()
  for (const item of input.located) {
    if (item.resourceRecordId === undefined || item.revisionRecordId === undefined) {
      await input.writer.putCaseObject(input.context, input.workspaceRoot, item.content.bytes)
    }
    if (item.resourceRecordId === undefined) {
      const writtenResource = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt: input.createdAt,
        producer: input.producer,
        body: {
          resourceId: item.content.resourceId,
          scope: 'project',
          projectId: input.projectId,
          domainType: item.content.domainType,
          operationId: input.operationId,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      recordDigests.add(writtenResource.digest)
    } else {
      recordDigests.add(item.resourceRecordId)
    }
    if (item.revisionRecordId === undefined) {
      const writtenRevision = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.revision',
        createdAt: input.createdAt,
        producer: input.producer,
        body: {
          revisionId: item.content.revisionId,
          resourceId: item.content.resourceId,
          parentRevisionIds: [],
          snapshotDigest: item.content.snapshotDigest,
          mediaType: item.content.mediaType,
          byteLength: item.content.bytes.byteLength,
          domainRecordIds: [],
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      recordDigests.add(writtenRevision.digest)
    } else {
      recordDigests.add(item.revisionRecordId)
    }
  }
  const receipts = new Map<string, PlannedReceipt>()
  for (const plan of input.plans) {
    if (plan.receipt !== undefined) receipts.set(plan.receipt.ref, plan.receipt)
  }
  for (const receipt of receipts.values()) {
    const existing = findExistingReceiptRecord(input.projection, receipt)
    if (existing !== undefined) {
      receiptRecordIds.set(receipt.ref, existing.id)
      recordDigests.add(existing.id)
      continue
    }
    await input.writer.putCaseObject(input.context, input.workspaceRoot, receipt.bytes)
    const written = await input.writer.putCaseRecord(input.context, input.workspaceRoot, {
      schemaVersion: 1,
      kind: ARTIFACT_RECORD_KIND,
      createdAt: input.createdAt,
      producer: input.producer,
      body: {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref: receipt.ref,
        digest: receipt.digest,
        contentDigest: receipt.contentDigest,
        bytes: receipt.bytes.byteLength,
        mediaType: 'application/json',
        operationId: input.operationId,
        createdAt: input.createdAt,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    receiptRecordIds.set(receipt.ref, written.digest)
    recordDigests.add(written.digest)
  }
  return { recordDigests, receiptRecordIds }
}

/**
 * Build staged figure descriptors from plans and staged receipt record identities.
 * @param plans - Planned figures in final order.
 * @param receiptRecordIds - Staged receipt record digest per receipt ref.
 * @returns Imported figure descriptors bound to staged records.
 */
export function buildImportedFigures(
  plans: readonly PlannedFigure[],
  receiptRecordIds: ReadonlyMap<string, Digest>,
): readonly ImportedFigureArtifact[] {
  return plans.map((plan): ImportedFigureArtifact => {
    const source = (item: PlannedContent): ImportedFigureSource => ({
      ref: item.ref,
      sha256: item.sha256 as string,
      resource: { resourceId: item.resourceId, revisionId: item.revisionId, snapshotDigest: item.snapshotDigest },
    })
    const receipt = plan.receipt
    return {
      figureId: plan.figureId,
      figureNumber: plan.figureNumber,
      ...(plan.panelSuffix === undefined ? {} : { panelSuffix: plan.panelSuffix }),
      ...(plan.deliveryEligible === undefined ? {} : { deliveryEligible: plan.deliveryEligible }),
      artifactRef: plan.artifactRef,
      artifactDigest: plan.artifactDigest,
      artifact: {
        resourceId: plan.artifact.resourceId,
        revisionId: plan.artifact.revisionId,
        snapshotDigest: plan.artifact.snapshotDigest,
      },
      sources: {
        input: source(plan.input),
        geometry: source(plan.geometry),
        svg: source(plan.svg),
        ...(plan.specification === undefined ? {} : { specification: source(plan.specification) }),
      },
      ...(receipt === undefined
        ? {}
        : {
          receipt: {
            ref: receipt.ref,
            contentDigest: receipt.contentDigest,
            recordId: receiptRecordIds.get(receipt.ref) as Digest,
          },
        }),
    }
  })
}
