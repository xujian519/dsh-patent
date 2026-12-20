import type {
  BootstrapBody,
  CommitBody,
  Digest,
  JsonObject,
  MatterId,
  OperationContext,
  OperationId,
  RecordEnvelope,
  RecordProducer,
  ResourceBody,
  ResourceId,
  RevisionBody,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { parseLegacyArtifactIndex } from './artifact-index.ts'
import type { ConfirmedAdoptionPlan, PlannedAdoptionProject } from './adoption-plan.ts'
import { parseMatterLog } from './log.ts'
import type { AdoptedFile } from './scan.ts'
import { compareText } from './stats.ts'
import type { AdoptionProducer } from './types.ts'

/** Resource domain type used by legacy file snapshots that are not yet current managed resources. */
export const ADOPTED_FILE_DOMAIN_TYPE = 'patent.adoption.file'

const EXTENSION_MEDIA_TYPES: Readonly<Record<string, string>> = {
  csv: 'text/csv',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  html: 'text/html',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  json: 'application/json',
  markdown: 'text/markdown',
  md: 'text/markdown',
  pdf: 'application/pdf',
  png: 'image/png',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  py: 'text/x-python',
  step: 'model/step',
  stp: 'model/step',
  svg: 'image/svg+xml',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  txt: 'text/plain',
  webp: 'image/webp',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  yaml: 'application/yaml',
  yml: 'application/yaml',
}

/** One legacy clue record extracted from an old log or artifact index file. */
export interface LegacyClue {
  readonly clueKind: 'matter-log' | 'artifact-index'
  readonly payload: JsonObject
}

/**
 * Derive the portable media type from a candidate-relative file path.
 * @param relativePath - Candidate-relative POSIX path.
 * @returns Known media type, or `application/octet-stream` for unknown or absent extensions.
 */
export function mediaTypeForPath(relativePath: string): string {
  const lower = relativePath.toLowerCase()
  const slash = lower.lastIndexOf('/')
  const name = slash === -1 ? lower : lower.slice(slash + 1)
  const dot = name.lastIndexOf('.')
  const extension = dot === -1 ? '' : name.slice(dot + 1)
  return EXTENSION_MEDIA_TYPES[extension] ?? 'application/octet-stream'
}

/**
 * Create the portable producer identifying the host service and local actor.
 * @param context - Verified host operation context supplying actor and device ids.
 * @param identity - Host service id, version, and actor display name.
 * @returns Producer envelope written into every record of the adoption commit.
 */
export function adoptionProducer(context: OperationContext, identity: AdoptionProducer): RecordProducer {
  return {
    kind: 'service',
    id: identity.id,
    version: identity.version,
    actorName: identity.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

/**
 * Extract conservative legacy clue content from the exact bytes being adopted.
 * @param file - Candidate file metadata and role.
 * @param bytes - Verified exact bytes read from the source file.
 * @returns Clue record content for matter logs or old artifact indexes, otherwise `undefined`.
 */
export function legacyClueForFile(file: AdoptedFile, bytes: Uint8Array): LegacyClue | undefined {
  const relativePath = file.candidateRelativePath
  if (relativePath === '_matter-log.md') {
    const analysis = parseMatterLog(Buffer.from(bytes).toString('utf8'))
    return {
      clueKind: 'matter-log',
      payload: {
        structuredEntries: analysis.structuredEntries,
        legacyEntries: analysis.legacyEntries,
        unparsedLines: analysis.unparsedLines,
        entries: analysis.entries.map(entry => ({
          format: entry.format,
          action: entry.action,
          artifacts: [...entry.artifacts],
          supersedes: [...entry.supersedes],
        })),
      },
    }
  }
  if (relativePath === 'artifacts/index.json' || relativePath.endsWith('/artifacts/index.json')) {
    const parsed = parseLegacyArtifactIndex(Buffer.from(bytes).toString('utf8'))
    return {
      clueKind: 'artifact-index',
      payload: {
        entries: parsed.entries.map(entry => ({ ref: entry.ref, digest: entry.digest })),
        malformed: parsed.malformed,
      },
    }
  }
  return undefined
}

/**
 * Build the adoption bootstrap record for a newly initialized case package.
 * @param input - Matter, operation, confirmed candidate fingerprint, timestamp, and producer.
 * @returns Validated `case.bootstrap` record.
 */
export function buildBootstrapRecord(input: {
  readonly matterId: MatterId
  readonly operationId: OperationId
  readonly fingerprint: Digest
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'case.bootstrap', BootstrapBody> {
  return {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      matterId: input.matterId,
      source: { kind: 'adopted', evidenceDigests: [input.fingerprint] },
      operationId: input.operationId,
    },
  }
}

function projectSummary(project: PlannedAdoptionProject): JsonObject {
  return {
    projectId: project.projectId,
    previewId: project.previewId,
    kind: project.kind,
    ...(project.title === undefined ? {} : { title: project.title }),
  }
}

/**
 * Build the immutable adoption summary record included in the initial commit.
 * @param input - Confirmed plan, timestamp, and producer.
 * @returns Domain record describing the confirmed counts and project selections.
 */
export function buildSummaryRecord(input: {
  readonly plan: ConfirmedAdoptionPlan
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'patent.adoption.summary', JsonObject> {
  const { plan } = input
  return {
    schemaVersion: 1,
    kind: 'patent.adoption.summary',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      operationId: plan.operationId,
      previewId: plan.candidate.preview.previewId,
      fingerprint: plan.candidate.preview.fingerprint,
      areaKind: plan.candidate.preview.areaKind,
      files: plan.files.length,
      uniqueObjects: plan.uniqueObjectCount,
      uniqueObjectBytes: plan.uniqueObjectBytes,
      sharedFiles: plan.files.filter(item => item.projectId === undefined).length,
      projects: plan.projects.map(projectSummary),
    },
  }
}

/**
 * Build one confirmed project ownership record.
 * @param input - Confirmed project, adoption scope, timestamp, and producer.
 * @returns Domain record naming the project and its source grouping.
 */
export function buildProjectRecord(input: {
  readonly project: PlannedAdoptionProject
  readonly plan: ConfirmedAdoptionPlan
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'patent.adoption.project', JsonObject> {
  const { project, plan } = input
  return {
    schemaVersion: 1,
    kind: 'patent.adoption.project',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      projectId: project.projectId,
      previewId: project.previewId,
      kind: project.kind,
      areaKind: plan.candidate.preview.areaKind,
      files: project.files,
      bytes: project.bytes,
      ...(project.title === undefined ? {} : { title: project.title }),
      operationId: plan.operationId,
    },
  }
}

/**
 * Build one adopted snapshot file record co-located with its resource and revision.
 * @param input - Planned file, media type, adoption scope, timestamp, and producer.
 * @returns Domain record capturing source path, role, exact content identity, and ownership.
 */
export function buildFileRecord(input: {
  readonly planned: ConfirmedAdoptionPlan['files'][number]
  readonly plan: ConfirmedAdoptionPlan
  readonly mediaType: string
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'patent.adoption.file', JsonObject> {
  const { planned, plan } = input
  return {
    schemaVersion: 1,
    kind: 'patent.adoption.file',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      resourceId: planned.resourceId,
      revisionId: planned.revisionId,
      relativePath: planned.file.candidateRelativePath,
      contentRole: planned.file.role,
      digest: planned.file.digest,
      byteLength: planned.file.bytes,
      mediaType: input.mediaType,
      ...(planned.projectId === undefined ? {} : { projectId: planned.projectId }),
      previewId: plan.candidate.preview.previewId,
      candidateFingerprint: plan.candidate.preview.fingerprint,
      operationId: plan.operationId,
    },
  }
}

/**
 * Build one non-authoritative clue record from an old matter log or artifact index.
 * @param input - Source file, extracted clue, adoption operation, timestamp, and producer.
 * @returns Domain record preserving legacy clues without promoting them to formal state.
 */
export function buildLegacyClueRecord(input: {
  readonly file: AdoptedFile
  readonly clue: LegacyClue
  readonly operationId: OperationId
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'patent.adoption.legacy-clue', JsonObject> {
  return {
    schemaVersion: 1,
    kind: 'patent.adoption.legacy-clue',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      clueKind: input.clue.clueKind,
      relativePath: input.file.candidateRelativePath,
      snapshotDigest: input.file.digest,
      authoritative: false,
      operationId: input.operationId,
      ...input.clue.payload,
    },
  }
}

/**
 * Build the resource declaration for one adopted file snapshot.
 * @param input - Planned file, adoption scope, timestamp, and producer.
 * @returns Shared or project-scoped `case.resource` record.
 */
export function buildResourceRecord(input: {
  readonly planned: ConfirmedAdoptionPlan['files'][number]
  readonly operationId: OperationId
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'case.resource', ResourceBody> {
  const { planned } = input
  const body: ResourceBody = planned.projectId === undefined
    ? {
      resourceId: planned.resourceId,
      scope: 'shared',
      domainType: ADOPTED_FILE_DOMAIN_TYPE,
      operationId: input.operationId,
    }
    : {
      resourceId: planned.resourceId,
      scope: 'project',
      projectId: planned.projectId,
      domainType: ADOPTED_FILE_DOMAIN_TYPE,
      operationId: input.operationId,
    }
  return {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt: input.createdAt,
    producer: input.producer,
    body,
  }
}

/**
 * Build the immutable initial revision for one adopted file snapshot.
 * @param input - Planned file, media type, supporting record digests, timestamp, and producer.
 * @returns `case.revision` record with no inferred parent revision.
 */
export function buildRevisionRecord(input: {
  readonly planned: ConfirmedAdoptionPlan['files'][number]
  readonly mediaType: string
  readonly domainRecordIds: readonly Digest[]
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'case.revision', RevisionBody> {
  return {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      revisionId: input.planned.revisionId,
      resourceId: input.planned.resourceId,
      parentRevisionIds: [],
      snapshotDigest: input.planned.file.digest,
      mediaType: input.mediaType,
      byteLength: input.planned.file.bytes,
      domainRecordIds: [...input.domainRecordIds],
    },
  }
}

/**
 * Build the single initial commit that publishes all adopted snapshots and records.
 * @param input - Confirmed plan, exact revisions, complete supporting record refs, timestamp, and producer.
 * @returns `case.commit` record ready for publication.
 */
export function buildCommitRecord(input: {
  readonly plan: ConfirmedAdoptionPlan
  readonly revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[]
  readonly recordRefs: readonly Digest[]
  readonly createdAt: string
  readonly producer: RecordProducer
}): RecordEnvelope<'case.commit', CommitBody> {
  const revisions = [...input.revisions].sort((left, right) =>
    compareText(`${left.resourceId}\0${left.revisionId}`, `${right.resourceId}\0${right.revisionId}`))
  const recordRefs = [...new Set(input.recordRefs)].sort(compareText)
  return {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt: input.createdAt,
    producer: input.producer,
    body: {
      operationId: input.plan.operationId,
      parentCommitIds: [],
      revisions,
      recordRefs,
      restrictionGeneration: 0,
    },
  }
}
