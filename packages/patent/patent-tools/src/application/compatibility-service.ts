/**
 * Matter-wide PDIR compatibility identity for managed figure workbench cases.
 *
 * New managed matters use their MatterId as the compatibility CaseId. Existing matters
 * inherit a single legacy value from an existing shared workbench projection and never
 * rewrite that projection.
 * @module @deepseek-ai/dsh-patent-tools/application/compatibility-service
 */

import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type { Digest, MatterId, OperationId } from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  PatentCaseProtocolError,
  canonicalDigest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  FIGURE_COMPATIBILITY_CAPABILITY,
  FIGURE_COMPATIBILITY_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  FigureHandoffError,
  isJsonRecord,
  validateFigureCompatibility,
  type FigureCaseCompatibility,
} from '@deepseek-ai/dsh-patent-core'
import {
  APPLICATION_CASE_READ_OPTIONS,
  asRecordInvalidError,
  assertCommitReady,
  assertCaseToolProducer,
  commitRecordRefs,
  findOperationCommit,
  linearCaseCommitHeads,
  serviceProducer,
} from './managed-records.ts'
import type { ApplicationProjectServiceOptions } from './project-service.ts'

/** Runtime inputs for one per-call compatibility service. */
export type FigureCompatibilityServiceOptions = ApplicationProjectServiceOptions

/** Input for ensuring the matter-wide PDIR compatibility identity. */
export interface EnsureFigureCompatibilityRequest {
  readonly operationId: OperationId
  readonly matterId: MatterId
  readonly legacyCaseId?: string
}

/** Result of ensuring one compatibility identity. */
export interface EnsureFigureCompatibilityResult {
  readonly status: 'recorded' | 'existing'
  readonly compatibility: FigureCaseCompatibility
  readonly commitId?: Digest
}

interface CompatibilityRecord {
  readonly id: Digest
  readonly compatibility: FigureCaseCompatibility
  readonly createdAt: string
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true })

function compatibilityRecordsOf(projection: PatentCaseProjection): readonly CompatibilityRecord[] {
  const records: CompatibilityRecord[] = []
  const { claimed, ready } = commitRecordRefs(projection)
  for (const state of projection.records) {
    if (state.status === 'invalid') {
      if (state.kind === FIGURE_COMPATIBILITY_RECORD_TYPE && claimed.has(state.id)) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `兼容身份记录无效：${state.message}`)
      }
      continue
    }
    if (state.status === 'unsupported') {
      if (state.kind === FIGURE_COMPATIBILITY_RECORD_TYPE && claimed.has(state.id)) {
        throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `兼容身份记录需要未支持的能力：${state.message}`)
      }
      continue
    }
    if (state.record.kind !== FIGURE_COMPATIBILITY_RECORD_TYPE || !ready.has(state.id)) continue
    let compatibility: FigureCaseCompatibility
    try {
      compatibility = validateFigureCompatibility(state.record.body)
    } catch (error: unknown) {
      return asRecordInvalidError(error)
    }
    records.push({ id: state.id as Digest, compatibility, createdAt: state.record.createdAt })
  }
  return records
}

function readCompatibilityRecord(projection: PatentCaseProjection): CompatibilityRecord | undefined {
  const records = compatibilityRecordsOf(projection)
  if (records.length > 1) {
    const values = new Set(records.map(record => record.compatibility.legacyCaseId))
    if (values.size > 1) {
      throw new FigureHandoffError('LEGACY_CASE_ID_CONFLICT', '同一案件存在多个不同的兼容 CaseId')
    }
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '同一案件存在多个兼容身份记录')
  }
  return records[0]
}

function validateCandidate(legacyCaseId: string, origin: FigureCaseCompatibility['origin']): FigureCaseCompatibility {
  try {
    return validateFigureCompatibility({ schemaVersion: 1, legacyCaseId, origin })
  } catch (error: unknown) {
    return asRecordInvalidError(error)
  }
}

function assertAvailableHead(
  resource: PatentCaseProjection['resources'][number],
): PatentCaseProjection['resources'][number]['heads'][number] {
  const [head] = resource.heads
  if (resource.heads.length !== 1 || head === undefined) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '共享图面投影必须存在唯一当前版本')
  }
  switch (head.status) {
    case 'available': return head
    case 'cleared': throw new PatentCaseProtocolError('CONTENT_CLEARED', '共享图面投影内容已被清除')
    /* v8 ignore next 2 -- waiting content prevents commit readiness and produces no resource head. */
    case 'waiting': throw new PatentCaseProtocolError('CONTENT_WAITING', '共享图面投影内容尚未到齐')
    /* v8 ignore next -- corrupt content prevents commit readiness and produces no resource head. */
    default: throw new PatentCaseProtocolError('CONTENT_CORRUPT', '共享图面投影内容损坏')
  }
}

function assertSharedContent(resource: PatentCaseProjection['resources'][number], projection: PatentCaseProjection): void {
  if (resource.heads.length > 0) return
  const revisionDigests = projection.records.flatMap((state) => {
    if (state.status !== 'valid' || state.record.kind !== 'case.revision') return []
    if (String(state.record.body.resourceId) !== String(resource.resourceId)) return []
    return [state.record.body.snapshotDigest]
  })
  const statuses = new Set(projection.contents
    .filter(content => revisionDigests.includes(content.digest))
    .map(content => content.status))
  if (statuses.has('waiting')) throw new PatentCaseProtocolError('CONTENT_WAITING', '共享图面投影内容尚未到齐')
  if (statuses.has('corrupt')) throw new PatentCaseProtocolError('CONTENT_CORRUPT', '共享图面投影内容损坏')
}

async function sharedProjectionLegacyId(
  service: PatentCase,
  workspaceRoot: string,
  matterId: MatterId,
  projection: PatentCaseProjection,
): Promise<string | undefined> {
  const unsupported = projection.records.some(state =>
    state.status === 'unsupported'
    && state.record.kind === 'case.resource'
    && state.record.body.scope === 'shared'
    && state.record.body.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
  if (unsupported) {
    throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', '共享图面投影需要当前宿主不支持的能力')
  }
  const resources = projection.resources.filter(resource =>
    resource.scope === 'shared' && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
  const resourceDefinitions = projection.records.filter(state =>
    state.status === 'valid'
    && state.record.kind === 'case.resource'
    && state.record.body.scope === 'shared'
    && state.record.body.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
  if (resources.length === 0 && resourceDefinitions.length === 0) return undefined
  if (resources.length > 1 || resourceDefinitions.length > 1) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '案件存在多个共享图面投影，无法确定兼容身份')
  }
  const resource = resources[0]
  /* v8 ignore next -- a sole valid shared definition always projects one resource. */
  if (resource === undefined) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', '共享图面投影的资源定义不唯一或尚未到齐')
  }
  assertSharedContent(resource, projection)
  const head = assertAvailableHead(resource)
  const content = await service.readCaseRevision(
    workspaceRoot,
    matterId,
    resource.resourceId,
    head.revisionId,
    APPLICATION_CASE_READ_OPTIONS,
  )
  let text: string
  try {
    text = UTF8_DECODER.decode(content.bytes)
  } catch (error: unknown) {
    throw new PatentCaseProtocolError('RECORD_INVALID', '共享图面投影不是有效 UTF-8 JSON', { cause: error })
  }
  const parsed = service.parse(text)
  if (!isJsonRecord(parsed) || typeof parsed['legacyCaseId'] !== 'string') {
    throw new PatentCaseProtocolError('RECORD_INVALID', '共享图面投影缺少 legacyCaseId')
  }
  return validateCandidate(parsed['legacyCaseId'], 'legacy-projection').legacyCaseId
}

/**
 * Assert that one artifact case id matches the matter's compatibility identity.
 * @param compatibility - Matter-wide compatibility identity.
 * @param caseId - Case identity carried by a PDIR artifact.
 */
export function assertCompatibleCaseId(compatibility: FigureCaseCompatibility, caseId: string): void {
  if (caseId !== compatibility.legacyCaseId) {
    throw new FigureHandoffError(
      'LEGACY_CASE_ID_CONFLICT',
      `制品 caseId ${caseId} 与案件兼容身份 ${compatibility.legacyCaseId} 不一致`,
    )
  }
}

function determineCompatibility(
  existingRecord: CompatibilityRecord | undefined,
  sharedLegacy: string | undefined,
  requestedLegacyCaseId: string | undefined,
  matterId: MatterId,
): FigureCaseCompatibility {
  const requested = requestedLegacyCaseId === undefined
    ? undefined
    : validateCandidate(requestedLegacyCaseId, 'legacy-artifact').legacyCaseId
  if (existingRecord !== undefined) {
    if (requested !== undefined && requested !== existingRecord.compatibility.legacyCaseId) {
      throw new FigureHandoffError('LEGACY_CASE_ID_CONFLICT', '请求的旧案号与已有兼容身份不一致')
    }
    if (sharedLegacy !== undefined && sharedLegacy !== existingRecord.compatibility.legacyCaseId) {
      throw new FigureHandoffError('LEGACY_CASE_ID_CONFLICT', '共享图面投影与已有兼容身份不一致')
    }
  }
  if (sharedLegacy !== undefined && requested !== undefined && sharedLegacy !== requested) {
    throw new FigureHandoffError('LEGACY_CASE_ID_CONFLICT', '共享图面投影与请求的旧案号不一致')
  }
  if (existingRecord !== undefined) return existingRecord.compatibility
  if (sharedLegacy !== undefined) return validateCandidate(sharedLegacy, 'legacy-projection')
  if (requested !== undefined) return validateCandidate(requested, 'legacy-artifact')
  return validateCandidate(String(matterId), 'matter-identity')
}

/** Inputs for reading or deriving the matter-wide figure compatibility identity. */
export interface ResolveFigureCompatibilityRequest {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly matterId: MatterId
  readonly legacyCaseId?: string
}

/** Read-only compatibility resolution result used by transactional adapters. */
export type ResolvedFigureCompatibility =
  | { readonly status: 'existing'; readonly compatibility: FigureCaseCompatibility; readonly recordId: Digest }
  | { readonly status: 'new'; readonly compatibility: FigureCaseCompatibility }

/**
 * Resolve the only valid matter-wide figure compatibility identity without writing it.
 * @param request - Case service, workspace, matter, and optional explicit legacy case id.
 * @returns Existing or newly derived compatibility identity and its existing record id.
 */
export async function resolveFigureCompatibility(
  request: ResolveFigureCompatibilityRequest,
): Promise<ResolvedFigureCompatibility> {
  const projection = await request.patentCase.readCaseProjection(
    request.workspaceRoot,
    request.matterId,
    APPLICATION_CASE_READ_OPTIONS,
  )
  const existingRecord = readCompatibilityRecord(projection)
  const sharedLegacy = await sharedProjectionLegacyId(
    request.patentCase,
    request.workspaceRoot,
    request.matterId,
    projection,
  )
  const compatibility = determineCompatibility(existingRecord, sharedLegacy, request.legacyCaseId, request.matterId)
  if (existingRecord === undefined) return { status: 'new', compatibility }
  return { status: 'existing', compatibility, recordId: existingRecord.id }
}

/**
 * Per-call compatibility service for one managed matter.
 */
export class FigureCompatibilityService {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly producer: CaseToolProducer

  /** Create a compatibility service bound to one authorized workspace and producer. */
  constructor(options: FigureCompatibilityServiceOptions) {
    if (options.workspaceRoot.trim().length === 0) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '兼容身份服务需要非空的已授权工作目录')
    }
    assertCaseToolProducer(options.producer, '兼容身份写入')
    this.patentCase = options.patentCase
    this.workspaceRoot = options.workspaceRoot
    this.producer = options.producer
  }

  /**
   * Ensure that the matter has one immutable PDIR compatibility identity.
   * @param request - Operation, matter, and optional host-supplied legacy case id.
   * @returns Recorded or existing compatibility identity and optional commit identity.
   */
  async ensureFigureCompatibility(request: EnsureFigureCompatibilityRequest): Promise<EnsureFigureCompatibilityResult> {
    const projection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      request.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const existingRecord = readCompatibilityRecord(projection)
    const sharedLegacy = await sharedProjectionLegacyId(this.patentCase, this.workspaceRoot, request.matterId, projection)
    const compatibility = determineCompatibility(existingRecord, sharedLegacy, request.legacyCaseId, request.matterId)
    const requestDigest = canonicalDigest({
      schemaVersion: 1,
      kind: 'patent.figure.compatibility.ensure',
      matterId: request.matterId,
      requestedLegacyCaseId: request.legacyCaseId ?? null,
      legacyCaseId: compatibility.legacyCaseId,
      origin: compatibility.origin,
    })
    const started = await this.patentCase.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: projection.restrictionGeneration,
      action: 'figure.compatibility.ensure',
    })
    const writer = createCaseHostWriter(this.patentCase)
    return writer.withCaseWriteTransaction(started.context, this.workspaceRoot, async () => {
      const current = await this.patentCase.readCaseProjection(
        this.workspaceRoot,
        request.matterId,
        APPLICATION_CASE_READ_OPTIONS,
      )
      if (current.restrictionGeneration !== started.context.restrictionGeneration) {
        throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续登记旧代次的兼容身份')
      }
      const currentRecord = readCompatibilityRecord(current)
      const currentShared = await sharedProjectionLegacyId(this.patentCase, this.workspaceRoot, request.matterId, current)
      const currentCompatibility = determineCompatibility(currentRecord, currentShared, request.legacyCaseId, request.matterId)
      if (canonicalDigest(currentCompatibility) !== canonicalDigest(compatibility)) {
        throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '案件兼容身份在操作期间发生变化')
      }
      const existingCommit = findOperationCommit(current, request.operationId)
      if (currentRecord !== undefined) {
        if (existingCommit !== undefined) {
          if (existingCommit.revisions.length !== 0
            || existingCommit.recordRefs.length !== 1
            || String(existingCommit.recordRefs[0]) !== String(currentRecord.id)) {
            throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(request.operationId)} 已绑定另一项案件提交`)
          }
          assertCommitReady(existingCommit, request.operationId)
          return { status: 'existing', compatibility: currentCompatibility, commitId: existingCommit.id }
        }
        return { status: 'existing', compatibility: currentCompatibility }
      }
      if (existingCommit !== undefined) {
        assertCommitReady(existingCommit, request.operationId)
        throw new PatentCaseProtocolError('RECORD_INVALID', '重放的兼容身份操作已提交，但案件缺少兼容身份记录')
      }
      const heads = linearCaseCommitHeads(current)
      const producedBy = serviceProducer(started.context, this.producer)
      const now = new Date().toISOString()
      const written = await writer.putCaseRecord(started.context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: FIGURE_COMPATIBILITY_RECORD_TYPE,
        createdAt: now,
        requires: [FIGURE_COMPATIBILITY_CAPABILITY],
        producer: producedBy,
        body: currentCompatibility,
      }, APPLICATION_CASE_READ_OPTIONS)
      const commit = await writer.publishCaseCommit(started.context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.commit',
        createdAt: now,
        producer: producedBy,
        body: {
          operationId: request.operationId,
          parentCommitIds: [...heads],
          revisions: [],
          recordRefs: [written.digest],
          restrictionGeneration: current.restrictionGeneration,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      return { status: 'recorded', compatibility: currentCompatibility, commitId: commit.digest }
    })
  }

  /**
   * Read the matter's compatibility identity without writing it.
   * @param matterId - Stable case identity.
   * @returns Compatibility identity, or undefined when absent.
   */
  async readFigureCompatibility(matterId: MatterId): Promise<FigureCaseCompatibility | undefined> {
    const projection = await this.patentCase.readCaseProjection(
      this.workspaceRoot,
      matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    return readCompatibilityRecord(projection)?.compatibility
  }
}
