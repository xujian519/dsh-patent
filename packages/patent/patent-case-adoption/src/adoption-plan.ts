import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { Digest, MatterId, OperationId, ProjectId, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { PatentCaseProtocolError, canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import type { AdoptedFile, AdoptionCandidateSnapshot, DetailedAdoptionScan } from './scan.ts'
import { compareText, dedupStats, sumBytes } from './stats.ts'
import type {
  AdoptionPreviewId,
  AdoptionProducer,
  AdoptionProjectConfirmation,
  AdoptLegacyCandidateRequest,
  ConfirmedAdoptionProjectKind,
} from './types.ts'

/** One user-confirmed project that will own its snapshot resources. */
export interface PlannedAdoptionProject {
  readonly projectId: ProjectId
  readonly previewId: AdoptionPreviewId
  readonly kind: ConfirmedAdoptionProjectKind
  readonly title: string | undefined
  readonly files: number
  readonly bytes: number
}

/** One source file with the stable resource and revision identities assigned by its operation. */
export interface PlannedAdoptionFile {
  readonly file: AdoptedFile
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly projectId: ProjectId | undefined
}

/** Complete deterministic plan for one confirmed legacy candidate adoption. */
export interface ConfirmedAdoptionPlan {
  readonly matterId: MatterId
  readonly operationId: OperationId
  readonly candidate: AdoptionCandidateSnapshot
  readonly projects: readonly PlannedAdoptionProject[]
  readonly files: readonly PlannedAdoptionFile[]
  readonly uniqueObjectCount: number
  readonly uniqueObjectBytes: number
}

function derivedIdHex(domain: string, operationId: OperationId, ...parts: readonly string[]): string {
  const hash = createHash('sha256')
  hash.update(`patent-case-adoption/${domain}/v1\0`)
  hash.update(operationId)
  for (const part of parts) {
    hash.update('\0')
    hash.update(part)
  }
  return hash.digest('hex').slice(0, 32)
}

function deriveProjectId(operationId: OperationId, previewId: AdoptionPreviewId): ProjectId {
  return brandString<ProjectId>(`project_${derivedIdHex('project', operationId, previewId)}`)
}

function deriveResourceId(
  operationId: OperationId,
  previewId: AdoptionPreviewId,
  file: AdoptedFile,
): ResourceId {
  return brandString<ResourceId>(
    `resource_${derivedIdHex('resource', operationId, previewId, file.candidateRelativePath, file.digest)}`,
  )
}

function deriveRevisionId(operationId: OperationId, resourceId: ResourceId): RevisionId {
  return brandString<RevisionId>(`revision_${derivedIdHex('revision', operationId, resourceId)}`)
}

/**
 * Verify that the host identity recorded on adoption records is complete.
 * @param producer - Host service id, version, and actor display name.
 */
export function validateAdoptionIdentity(producer: AdoptionProducer): void {
  const fields = [producer.id, producer.version, producer.actorName]
  if (fields.some(value => value.trim().length === 0)) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '接管写入的生产者 id、version 和 actorName 不能为空')
  }
}

/** One confirmed project as compared between a request and a stored summary. */
export interface RequestProjectSummary {
  readonly previewId: string
  readonly kind: string
  readonly title?: string
}

/**
 * Project a confirmed request's projects into the comparable summary form.
 * @param projects - Confirmed project choices from the request.
 * @returns Projects sorted by preview id.
 */
export function requestProjectSummaries(
  projects: readonly AdoptionProjectConfirmation[] | undefined,
): readonly RequestProjectSummary[] {
  return (projects ?? [])
    .map(project => ({
      previewId: project.previewId,
      kind: project.kind,
      ...(project.title === undefined ? {} : { title: project.title }),
    }))
    .sort((left, right) => compareText(left.previewId, right.previewId))
}

/**
 * Hash the user-confirmed adoption request into the operation intent's stable request digest.
 * @param request - Confirmed candidate identity, roots, workspace, projects, and producer.
 * @returns Canonical digest used to replay or reject an operation id.
 */
export function adoptionRequestDigest(request: AdoptLegacyCandidateRequest): Digest {
  const projects = requestProjectSummaries(request.projects)
  return canonicalDigest({
    schemaVersion: 1,
    action: 'adopt-legacy-candidate',
    matterId: request.matterId,
    workspaceRoot: resolve(request.workspaceRoot),
    roots: [...new Set(request.roots.map(root => resolve(root)))].sort(compareText),
    previewId: request.previewId,
    fingerprint: request.fingerprint,
    projects,
    producer: {
      id: request.producer.id,
      version: request.producer.version,
      actorName: request.producer.actorName,
    },
  })
}

function confirmedProjectMap(
  candidate: AdoptionCandidateSnapshot,
  confirmations: readonly AdoptionProjectConfirmation[],
): ReadonlyMap<AdoptionPreviewId, AdoptionProjectConfirmation> {
  if (new Set(confirmations.map(item => item.previewId)).size !== confirmations.length) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '项目确认不能重复选择同一预览分组')
  }
  const result = new Map<AdoptionPreviewId, AdoptionProjectConfirmation>()
  for (const confirmation of confirmations) {
    const hint = candidate.preview.projectHints.find(item => item.previewId === confirmation.previewId)
    if (hint === undefined) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '确认的项目分组不属于选中的接管候选')
    }
    if (hint.kind === 'shared') {
      throw new PatentCaseProtocolError('RECORD_INVALID', '共享内容分组不能确认为独立项目')
    }
    result.set(confirmation.previewId, confirmation)
  }
  return result
}

/**
 * Resolve a confirmed preview against a fresh scan and assign stable identities to every file.
 * @param scan - Fresh detailed scan of the confirmed roots.
 * @param request - User-confirmed candidate and optional project assignments.
 * @returns Plan whose files, projects, and operation request digest cannot vary on replay.
 */
export function resolveConfirmedAdoptionPlan(
  scan: DetailedAdoptionScan,
  request: AdoptLegacyCandidateRequest,
): ConfirmedAdoptionPlan {
  const candidate = scan.candidates.find(item => item.preview.previewId === request.previewId)
  if (candidate === undefined || candidate.preview.fingerprint !== request.fingerprint) {
    throw new PatentCaseProtocolError('REVISION_STALE', '确认的接管预览已过期：旧案文件或目录结构已变化，请重新扫描后确认')
  }
  const confirmations = request.projects ?? []
  const confirmationByHint = confirmedProjectMap(candidate, confirmations)
  const projectIdByFile = new Map<AdoptedFile, ProjectId>()
  const projects: PlannedAdoptionProject[] = []
  for (const group of candidate.projectGroups) {
    if (group.kind === 'shared') continue
    const confirmation = confirmationByHint.get(group.previewId)
    if (confirmation === undefined) continue
    const projectId = deriveProjectId(request.operationId, group.previewId)
    for (const file of group.files) projectIdByFile.set(file, projectId)
    projects.push({
      projectId,
      previewId: group.previewId,
      kind: confirmation.kind,
      title: confirmation.title,
      files: group.files.length,
      bytes: sumBytes(group.files),
    })
  }
  const files: PlannedAdoptionFile[] = candidate.files.map((file) => {
    const resourceId = deriveResourceId(request.operationId, request.previewId, file)
    return {
      file,
      resourceId,
      revisionId: deriveRevisionId(request.operationId, resourceId),
      projectId: projectIdByFile.get(file),
    }
  })
  const dedup = dedupStats(candidate.files)
  return {
    matterId: request.matterId,
    operationId: request.operationId,
    candidate,
    projects,
    files,
    uniqueObjectCount: dedup.uniqueFiles,
    uniqueObjectBytes: dedup.uniqueBytes,
  }
}
