import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type { BootstrapBody, Digest, MatterId, OperationContext, OperationId, PatentCaseProjection, ResourceId, RevisionId } from '@deepseek-ai/dsh-patent-case'
import { CaseInitializationLock, createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { PatentCaseProtocolError } from '@deepseek-ai/dsh-patent-case/protocol'
import { APPLICATION_CASE_CAPABILITIES } from '@deepseek-ai/dsh-patent-core'
import {
  adoptionProducer,
  buildBootstrapRecord,
  buildCommitRecord,
  buildFileRecord,
  buildLegacyClueRecord,
  buildProjectRecord,
  buildResourceRecord,
  buildRevisionRecord,
  buildSummaryRecord,
  legacyClueForFile,
  mediaTypeForPath,
} from './adoption-records.ts'
import {
  adoptionRequestDigest,
  resolveConfirmedAdoptionPlan,
  validateAdoptionIdentity,
} from './adoption-plan.ts'
import { readConfirmedFile } from './adoption-files.ts'
import { scanLegacyWorkspacesDetailed } from './scan.ts'
import type {
  AdoptLegacyCandidateRequest,
  AdoptLegacyCandidateResult,
  AdoptionScanOptions,
} from './types.ts'

const ADOPTION_ACTION = 'case.adopt'
const ADOPTION_CASE_READ_OPTIONS = { capabilities: [...APPLICATION_CASE_CAPABILITIES] }

function initializationConflict(message: string): PatentCaseProtocolError {
  return new PatentCaseProtocolError('WORKSPACE_CONFLICT', message)
}

interface ExistingInitialization {
  readonly createdAt: string
}

async function inspectExistingInitialization(
  service: PatentCase,
  request: AdoptLegacyCandidateRequest,
): Promise<ExistingInitialization | undefined> {
  let projection: PatentCaseProjection
  try {
    projection = await service.readCaseProjection(
      request.workspaceRoot,
      request.matterId,
      ADOPTION_CASE_READ_OPTIONS,
    )
  } catch (error) {
    if (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING') return undefined
    throw error
  }
  const unreadable = projection.records.find(item => item.status === 'invalid' || item.status === 'unsupported')
  if (unreadable !== undefined) {
    throw new PatentCaseProtocolError(unreadable.code, `案件包已有无法读取的记录：${unreadable.message}`)
  }
  const bootstraps = projection.records.flatMap((item) => {
    if (item.status !== 'valid' || item.record.kind !== 'case.bootstrap') return []
    return [item.record]
  })
  if (bootstraps.length === 0) {
    return undefined
  }
  const matchesRequest = (candidate: {
    readonly matterId: MatterId
    readonly operationId: OperationId
    readonly source: BootstrapBody['source']
  }): boolean => candidate.matterId === request.matterId
    && candidate.operationId === request.operationId
    && candidate.source.kind === 'adopted'
    && candidate.source.evidenceDigests?.includes(request.fingerprint) === true
  if (bootstraps.length === 1) {
    const bootstrap = bootstraps[0] as (typeof bootstraps)[number]
    if (!matchesRequest(bootstrap.body)) {
      throw initializationConflict('案件包已有另一次初始化记录，未选内容不能自动并入')
    }
    return { createdAt: bootstrap.createdAt }
  }
  const listing = await service.listCaseBootstraps(request.workspaceRoot, request.matterId)
  const selected = listing.bootstraps.find(item => item.recordId === listing.primaryBootstrapId)
  if (selected?.primary !== true) {
    throw initializationConflict('案件包包含多份初始化记录，需先由用户选择主初始化记录，不能自动合并')
  }
  if (!matchesRequest({ matterId: request.matterId, operationId: selected.operationId, source: selected.source })) {
    throw initializationConflict('本机选择的主初始化记录属于另一次初始化，未选内容不能自动并入')
  }
  return { createdAt: selected.createdAt }
}

async function existingCommitResult(
  service: PatentCase,
  context: OperationContext,
): Promise<Digest | undefined> {
  const existing = await service.readOperationResult(context)
  if (existing === undefined) return undefined
  if (existing.kind !== 'commit') {
    throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', '该接管操作已登记非提交结果，不能复用为接管提交')
  }
  return existing.recordId
}

async function writeConfirmedSnapshot(
  service: PatentCase,
  context: OperationContext,
  request: AdoptLegacyCandidateRequest,
  plan: ReturnType<typeof resolveConfirmedAdoptionPlan>,
  createdAt: string,
): Promise<Digest> {
  const writer = createCaseHostWriter(service)
  const producer = adoptionProducer(context, request.producer)
  await writer.initializeCasePackage(
    context,
    request.workspaceRoot,
    buildBootstrapRecord({
      matterId: plan.matterId,
      operationId: plan.operationId,
      fingerprint: plan.candidate.preview.fingerprint,
      createdAt,
      producer,
    }),
  )
  const recordRefs: Digest[] = []
  for (const project of plan.projects) {
    const written = await writer.putCaseRecord(
      context,
      request.workspaceRoot,
      buildProjectRecord({ project, plan, createdAt, producer }),
    )
    recordRefs.push(written.digest)
  }
  const summary = await writer.putCaseRecord(
    context,
    request.workspaceRoot,
    buildSummaryRecord({ plan, createdAt, producer }),
  )
  recordRefs.push(summary.digest)
  const revisions: { resourceId: ResourceId; revisionId: RevisionId }[] = []
  const storedObjects = new Set<Digest>()
  for (const planned of plan.files) {
    const bytes = await readConfirmedFile(plan.candidate.rootAbsolute, planned.file)
    if (!storedObjects.has(planned.file.digest)) {
      await writer.putCaseObject(context, request.workspaceRoot, bytes)
      storedObjects.add(planned.file.digest)
    }
    const mediaType = mediaTypeForPath(planned.file.candidateRelativePath)
    const fileRecord = await writer.putCaseRecord(
      context,
      request.workspaceRoot,
      buildFileRecord({ planned, plan, mediaType, createdAt, producer }),
    )
    recordRefs.push(fileRecord.digest)
    const domainRecordIds: Digest[] = [fileRecord.digest]
    const clue = legacyClueForFile(planned.file, bytes)
    if (clue !== undefined) {
      const clueRecord = await writer.putCaseRecord(
        context,
        request.workspaceRoot,
        buildLegacyClueRecord({
          file: planned.file,
          clue,
          operationId: plan.operationId,
          createdAt,
          producer,
        }),
      )
      domainRecordIds.push(clueRecord.digest)
      recordRefs.push(clueRecord.digest)
    }
    const resourceRecord = await writer.putCaseRecord(
      context,
      request.workspaceRoot,
      buildResourceRecord({ planned, operationId: plan.operationId, createdAt, producer }),
    )
    recordRefs.push(resourceRecord.digest)
    const revisionRecord = await writer.putCaseRecord(
      context,
      request.workspaceRoot,
      buildRevisionRecord({ planned, mediaType, domainRecordIds, createdAt, producer }),
    )
    recordRefs.push(revisionRecord.digest)
    revisions.push({ resourceId: planned.resourceId, revisionId: planned.revisionId })
  }
  const published = await writer.publishCaseCommit(
    context,
    request.workspaceRoot,
    buildCommitRecord({ plan, revisions, recordRefs, createdAt, producer }),
    ADOPTION_CASE_READ_OPTIONS,
  )
  return published.digest
}

/**
 * Commit one user-confirmed legacy candidate into a new immutable case package.
 * @param service - `ctx.patentCase` accessed at the host call site.
 * @param request - Confirmed preview identity, new matter and operation ids, workspace, and producer.
 * @param scanOptions - Optional cancellation for the confirmation re-scan; writes finish once started.
 * @returns Adopted or replayed commit identity; source files are only read.
 * @remarks The same `operationId` and complete request replay the same commit. A different
 * operation on an already initialized matter fails with `WORKSPACE_CONFLICT` before writing records.
 */
export async function adoptLegacyCandidate(
  service: PatentCase,
  request: AdoptLegacyCandidateRequest,
  scanOptions: AdoptionScanOptions = {},
): Promise<AdoptLegacyCandidateResult> {
  validateAdoptionIdentity(request.producer)
  const requestDigest = adoptionRequestDigest(request)
  const lock = await CaseInitializationLock.acquire(service.config.deviceRoot, request.matterId)
  try {
    const started = await service.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: ADOPTION_ACTION,
    })
    if (started.status === 'replayed') {
      const existingCommit = await existingCommitResult(service, started.context)
      if (existingCommit !== undefined) {
        return {
          status: 'replayed',
          matterId: request.matterId,
          operationId: request.operationId,
          commitId: existingCommit,
        }
      }
    }
    const existing = await inspectExistingInitialization(service, request)
    const scan = await scanLegacyWorkspacesDetailed(request.roots, scanOptions)
    const plan = resolveConfirmedAdoptionPlan(scan, request)
    const createdAt = existing === undefined ? new Date().toISOString() : existing.createdAt
    const commitId = await writeConfirmedSnapshot(service, started.context, request, plan, createdAt)
    return {
      status: started.status === 'replayed' ? 'replayed' : 'adopted',
      matterId: request.matterId,
      operationId: request.operationId,
      commitId,
    }
  } finally {
    await lock.release()
  }
}
