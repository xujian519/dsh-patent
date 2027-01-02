import type { Digest, JsonObject, OperationId } from '@deepseek-ai/dsh-patent-case'
import {
  ARTIFACT_NAMES,
  ArtifactError,
  parseArtifactRef,
  type ArtifactMeta,
  type ArtifactName,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'

/** Domain record kind used for managed artifact metadata. */
export const ARTIFACT_RECORD_KIND = 'patent.tools.artifact'

/** Whether an artifact was registered as a workflow artifact or as content-addressed evidence. */
export type ArtifactRegistration = 'artifact' | 'evidence'

/** Fields shared by every managed artifact metadata record. */
interface ArtifactBodyBase {
  readonly artifactName: ArtifactName
  readonly ref: string
  readonly digest: string
  readonly contentDigest: Digest
  readonly bytes: number
  readonly mediaType: 'text/markdown' | 'application/json'
  readonly operationId: OperationId
  readonly createdAt: string
}

/** Validated metadata for one workflow artifact. */
export interface WorkflowArtifactBody extends ArtifactBodyBase {
  readonly registration: 'artifact'
  readonly stageId: string
  readonly manifestId: string
  readonly runId: string
  readonly recoveredFromRun?: string
}

/** Validated metadata for one content-addressed evidence artifact. */
export interface EvidenceArtifactBody extends ArtifactBodyBase {
  readonly registration: 'evidence'
}

/** Validated metadata stored in one managed artifact record. */
export type StoredArtifactBody = WorkflowArtifactBody | EvidenceArtifactBody

const JSON_ARTIFACTS: ReadonlySet<ArtifactName> = new Set([
  'drawing_artifact',
  'figure_acceptance',
  'figure_review',
  'filing_review',
  'cad_review_thread',
  'insight_confirmation',
])

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/

/**
 * Resolve the stored media type of one named artifact.
 * @param name - Whitelisted artifact name.
 * @returns Markdown for text artifacts and JSON for figure or filing evidence.
 */
export function artifactMediaType(name: ArtifactName): 'text/markdown' | 'application/json' {
  return JSON_ARTIFACTS.has(name) ? 'application/json' : 'text/markdown'
}

/**
 * Convert validated stored metadata into legacy `ArtifactMeta` when it is a workflow artifact.
 * @param body - Validated artifact record body.
 * @returns Legacy metadata for workflow artifacts, or `undefined` for evidence-only records.
 */
export function toArtifactMeta(body: WorkflowArtifactBody): ArtifactMeta {
  return {
    name: body.artifactName,
    ref: body.ref,
    digest: body.digest,
    bytes: body.bytes,
    stageId: body.stageId,
    manifestId: body.manifestId,
    runId: body.runId,
    createdAt: body.createdAt,
    ...(body.recoveredFromRun === undefined ? {} : { recoveredFromRun: body.recoveredFromRun }),
  }
}

/**
 * Serialize stored artifact metadata into an exact JSON object without undefined keys.
 * @param body - Validated artifact record body.
 * @returns JSON-compatible record body.
 */
export function artifactBodyToJson(body: StoredArtifactBody): JsonObject {
  const base: JsonObject = {
    artifactName: body.artifactName,
    ref: body.ref,
    digest: body.digest,
    contentDigest: body.contentDigest,
    bytes: body.bytes,
    mediaType: body.mediaType,
    operationId: body.operationId,
    createdAt: body.createdAt,
  }
  if (body.registration === 'evidence') return { registration: 'evidence', ...base }
  return {
    registration: 'artifact',
    ...base,
    stageId: body.stageId,
    manifestId: body.manifestId,
    runId: body.runId,
    ...(body.recoveredFromRun === undefined ? {} : { recoveredFromRun: body.recoveredFromRun }),
  }
}

function invalid(message: string): ArtifactError {
  return new ArtifactError('index-unreadable', `受管制品记录无效：${message}`)
}

function readRequiredString(body: JsonObject, key: string): string {
  const value = body[key]
  if (typeof value !== 'string' || value.length === 0) throw invalid(`${key} 必须是非空字符串`)
  return value
}

function readOptionalString(body: JsonObject, key: string): string | undefined {
  const value = body[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) throw invalid(`${key} 必须是非空字符串`)
  return value
}

/**
 * Validate a durable artifact metadata body read from a case projection.
 * @param body - Untrusted domain record body.
 * @returns Validated artifact metadata.
 * @throws ArtifactError when the stored metadata is malformed.
 */
export function parseArtifactBody(body: JsonObject): StoredArtifactBody {
  const registration = body['registration']
  if (registration !== 'artifact' && registration !== 'evidence') {
    throw invalid('registration 必须是 artifact 或 evidence')
  }
  const artifactName = readRequiredString(body, 'artifactName')
  if (!(ARTIFACT_NAMES as readonly string[]).includes(artifactName)) {
    throw invalid(`未知制品名 ${artifactName}`)
  }
  const name = artifactName as ArtifactName
  const ref = readRequiredString(body, 'ref')
  let parsedRef: { name: ArtifactName; digest: string }
  try {
    parsedRef = parseArtifactRef(ref)
  } catch {
    throw invalid('ref 格式无效')
  }
  if (parsedRef.name !== name) throw invalid('ref 的制品名与 artifactName 不一致')
  const digest = readRequiredString(body, 'digest')
  if (digest !== parsedRef.digest) throw invalid('digest 与 ref 不一致')
  const contentDigest = readRequiredString(body, 'contentDigest')
  if (!DIGEST_PATTERN.test(contentDigest)) throw invalid('contentDigest 格式无效')
  const bytes = body['bytes']
  if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes < 0) throw invalid('bytes 必须是非负整数')
  const mediaType = readRequiredString(body, 'mediaType')
  if (mediaType !== artifactMediaType(name)) throw invalid('mediaType 与制品名不符')
  const operationId = readRequiredString(body, 'operationId')
  const createdAt = readRequiredString(body, 'createdAt')
  const stageId = readOptionalString(body, 'stageId')
  const manifestId = readOptionalString(body, 'manifestId')
  const runId = readOptionalString(body, 'runId')
  const recoveredFromRun = readOptionalString(body, 'recoveredFromRun')
  const base: ArtifactBodyBase = {
    artifactName: name,
    ref,
    digest,
    contentDigest: contentDigest as Digest,
    bytes,
    mediaType: artifactMediaType(name),
    operationId: operationId as OperationId,
    createdAt,
  }
  if (registration === 'evidence') return { registration: 'evidence', ...base }
  if (stageId === undefined || manifestId === undefined || runId === undefined) {
    throw invalid('workflow artifact 缺少 stageId、manifestId 或 runId')
  }
  return {
    registration: 'artifact',
    ...base,
    stageId,
    manifestId,
    runId,
    ...(recoveredFromRun === undefined ? {} : { recoveredFromRun }),
  }
}
