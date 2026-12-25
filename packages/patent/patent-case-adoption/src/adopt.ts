import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  CaseRecord,
  Digest,
  DomainCaseRecord,
  JsonObject,
  MatterId,
  OperationContext,
  PatentCaseProjection,
  RecordProducer,
  ResourceId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { CaseInitializationLock, createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { PatentCaseProtocolError, canonicalDigest, canonicalizeJson } from '@deepseek-ai/dsh-patent-case/protocol'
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
  requestProjectSummaries,
  resolveConfirmedAdoptionPlan,
  validateAdoptionIdentity,
  type ConfirmedAdoptionPlan,
  type RequestProjectSummary,
} from './adoption-plan.ts'
import { readConfirmedFile } from './adoption-files.ts'
import { scanLegacyWorkspacesDetailed } from './scan.ts'
import { compareText } from './stats.ts'
import type {
  AdoptLegacyCandidateRequest,
  AdoptLegacyCandidateResult,
  AdoptionScanOptions,
} from './types.ts'

const ADOPTION_ACTION = 'case.adopt'
const ADOPTION_CASE_READ_OPTIONS = { capabilities: [...APPLICATION_CASE_CAPABILITIES] }

type BootstrapRecord = Extract<CaseRecord, { readonly kind: 'case.bootstrap' }>
type CommitRecord = Extract<CaseRecord, { readonly kind: 'case.commit' }>

function initializationConflict(message: string): PatentCaseProtocolError {
  return new PatentCaseProtocolError('WORKSPACE_CONFLICT', message)
}

interface ExistingInitialization {
  readonly createdAt: string
  readonly commitId?: Digest | undefined
  readonly summaryId?: Digest | undefined
}

interface ExpectedAdoptionRecords {
  readonly bootstrap: Digest
  readonly summary: Digest
  readonly projects: ReadonlyMap<string, Digest>
  readonly resources: ReadonlyMap<string, Digest>
  readonly revisions: ReadonlyMap<string, Digest>
  readonly commit: Digest
  readonly all: ReadonlySet<Digest>
}

interface BootstrapEntry {
  readonly id: Digest
  readonly record: BootstrapRecord
}

function isDomainRecord(record: CaseRecord): record is DomainCaseRecord {
  return !record.kind.startsWith('case.')
}

function producerVersion(producer: RecordProducer): string | undefined {
  return producer.kind === 'service' ? producer.version : undefined
}

function sameProducer(left: RecordProducer, right: RecordProducer): boolean {
  return left.kind === right.kind
    && left.id === right.id
    && left.actorName === right.actorName
    && left.actorId === right.actorId
    && left.deviceId === right.deviceId
    && producerVersion(left) === producerVersion(right)
}

function summaryMatchesRequest(summary: JsonObject, request: AdoptLegacyCandidateRequest): boolean {
  if (summary['operationId'] !== request.operationId
    || summary['previewId'] !== request.previewId
    || summary['fingerprint'] !== request.fingerprint) return false
  const entries = summary['projects']
  if (!Array.isArray(entries)) return false
  const actual: RequestProjectSummary[] = []
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
    const previewId = entry['previewId']
    const kind = entry['kind']
    const title = entry['title']
    if (typeof previewId !== 'string' || typeof kind !== 'string') return false
    if (title !== undefined && typeof title !== 'string') return false
    actual.push({
      previewId,
      kind,
      ...(title === undefined ? {} : { title }),
    })
  }
  actual.sort((left, right) => compareText(left.previewId, right.previewId))
  return canonicalizeJson(actual) === canonicalizeJson(requestProjectSummaries(request.projects))
}

async function readProjectionIfPresent(
  service: PatentCase,
  workspaceRoot: string,
  matterId: MatterId,
): Promise<PatentCaseProjection | undefined> {
  try {
    return await service.readCaseProjection(workspaceRoot, matterId, ADOPTION_CASE_READ_OPTIONS)
  } catch (error) {
    if (error instanceof PatentCaseProtocolError && error.code === 'REFERENCE_MISSING') return undefined
    throw error
  }
}

function assertProjectionReadable(projection: PatentCaseProjection): void {
  const unreadable = projection.records.find(item => item.status === 'invalid' || item.status === 'unsupported')
  if (unreadable !== undefined) {
    throw new PatentCaseProtocolError(unreadable.code, `案件包已有无法读取的记录：${unreadable.message}`)
  }
}

async function inspectExistingInitialization(
  service: PatentCase,
  request: AdoptLegacyCandidateRequest,
  context: OperationContext,
): Promise<ExistingInitialization | undefined> {
  const projection = await readProjectionIfPresent(service, request.workspaceRoot, request.matterId)
  if (projection === undefined) return undefined
  assertProjectionReadable(projection)
  const bootstraps = projection.records.flatMap((item) => {
    if (item.status !== 'valid' || item.record.kind !== 'case.bootstrap') return []
    return [{ id: item.id as Digest, record: item.record }]
  })
  if (bootstraps.length === 0) return undefined
  let selected: BootstrapEntry | undefined
  if (bootstraps.length === 1) {
    selected = bootstraps[0]
  } else {
    const listing = await service.listCaseBootstraps(request.workspaceRoot, request.matterId)
    const primary = listing.bootstraps.find(item => item.recordId === listing.primaryBootstrapId)
    if (primary?.primary !== true) {
      throw initializationConflict('案件包包含多份初始化记录，需先由用户选择主初始化记录，不能自动合并')
    }
    selected = bootstraps.find(item => item.id === listing.primaryBootstrapId)
  }
  if (selected === undefined) {
    throw initializationConflict('案件包包含多份初始化记录，需先由用户选择主初始化记录，不能自动合并')
  }
  const selectedMessage = bootstraps.length === 1
    ? '案件包已有另一次初始化记录，未选内容不能自动并入'
    : '本机选择的主初始化记录属于另一次初始化，未选内容不能自动并入'
  const bootstrap = selected.record
  const expectedProducer = adoptionProducer(context, request.producer)
  if (bootstrap.body.matterId !== request.matterId
    || bootstrap.body.operationId !== request.operationId
    || bootstrap.body.source.kind !== 'adopted'
    || bootstrap.body.source.evidenceDigests === undefined
    || bootstrap.body.source.evidenceDigests.length !== 1
    || bootstrap.body.source.evidenceDigests[0] !== request.fingerprint) {
    throw initializationConflict(selectedMessage)
  }
  if (!sameProducer(bootstrap.producer, expectedProducer)) {
    throw initializationConflict('案件包初始化记录的生产者或设备上下文与本次调用不一致，未选内容不能自动并入')
  }
  const expectedBootstrap = buildBootstrapRecord({
    matterId: request.matterId,
    operationId: request.operationId,
    fingerprint: request.fingerprint,
    createdAt: bootstrap.createdAt,
    producer: expectedProducer,
  })
  if (canonicalDigest(expectedBootstrap) !== selected.id) {
    throw initializationConflict('案件包初始化记录与本次接管请求的完整摘要不一致，未选内容不能自动并入')
  }
  const summaries: { readonly id: Digest; readonly record: DomainCaseRecord }[] = []
  for (const item of projection.records) {
    if (item.status !== 'valid' || !isDomainRecord(item.record) || item.record.kind !== 'patent.adoption.summary') continue
    if (item.record.body['operationId'] !== request.operationId) continue
    summaries.push({ id: item.id as Digest, record: item.record })
  }
  if (summaries.length > 1) {
    throw initializationConflict('案件包包含多份同一接管操作的汇总记录，不能自动合并')
  }
  const summary = summaries[0]
  if (summary !== undefined
    && (!sameProducer(summary.record.producer, expectedProducer)
      || summary.record.createdAt !== bootstrap.createdAt
      || !summaryMatchesRequest(summary.record.body, request))) {
    throw initializationConflict('案件包已有同一接管操作的不同请求记录，未选内容不能自动并入')
  }
  const commits: { readonly id: Digest; readonly record: CommitRecord }[] = []
  for (const item of projection.records) {
    if (item.status !== 'valid' || item.record.kind !== 'case.commit') continue
    if (item.record.body.operationId !== request.operationId) continue
    commits.push({ id: item.id as Digest, record: item.record })
  }
  if (commits.length > 1) {
    throw initializationConflict('案件包包含多份同一接管操作的提交，不能自动合并')
  }
  const commit = commits[0]
  if (commit !== undefined) {
    const projected = projection.commits.find(item => item.recordId === commit.id)
    if (projected === undefined || projected.status !== 'ready') {
      throw initializationConflict('案件包已有的接管提交尚未就绪，不能追加记录')
    }
    if (!sameProducer(commit.record.producer, expectedProducer)
      || commit.record.createdAt !== bootstrap.createdAt) {
      throw initializationConflict('案件包已有的接管提交与本次调用上下文不一致，不能自动合并')
    }
    if (summary === undefined) {
      throw initializationConflict('案件包缺少既有接管提交的汇总记录，不能重放')
    }
    return { createdAt: bootstrap.createdAt, commitId: commit.id, summaryId: summary.id }
  }
  return { createdAt: bootstrap.createdAt }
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

function adoptionBootstrapRecord(
  plan: ConfirmedAdoptionPlan,
  createdAt: string,
  producer: RecordProducer,
): BootstrapRecord {
  return buildBootstrapRecord({
    matterId: plan.matterId,
    operationId: plan.operationId,
    fingerprint: plan.candidate.preview.fingerprint,
    createdAt,
    producer,
  })
}

async function expectedAdoptionRecords(
  plan: ConfirmedAdoptionPlan,
  createdAt: string,
  producer: RecordProducer,
): Promise<ExpectedAdoptionRecords> {
  const bootstrap = canonicalDigest(adoptionBootstrapRecord(plan, createdAt, producer))
  const all = new Set<Digest>([bootstrap])
  const projects = new Map<string, Digest>()
  const resources = new Map<string, Digest>()
  const revisions = new Map<string, Digest>()
  const recordRefs: Digest[] = []
  for (const project of plan.projects) {
    const digest = canonicalDigest(buildProjectRecord({ project, plan, createdAt, producer }))
    projects.set(project.projectId, digest)
    all.add(digest)
    recordRefs.push(digest)
  }
  const summary = canonicalDigest(buildSummaryRecord({ plan, createdAt, producer }))
  all.add(summary)
  recordRefs.push(summary)
  const commitRevisions: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[] = []
  for (const planned of plan.files) {
    const mediaType = mediaTypeForPath(planned.file.candidateRelativePath)
    const bytes = await readConfirmedFile(plan.candidate.rootAbsolute, planned.file)
    const fileDigest = canonicalDigest(buildFileRecord({ planned, plan, mediaType, createdAt, producer }))
    all.add(fileDigest)
    recordRefs.push(fileDigest)
    const domainRecordIds: Digest[] = [fileDigest]
    const clue = legacyClueForFile(planned.file, bytes)
    if (clue !== undefined) {
      const clueDigest = canonicalDigest(buildLegacyClueRecord({
        file: planned.file,
        clue,
        operationId: plan.operationId,
        createdAt,
        producer,
      }))
      domainRecordIds.push(clueDigest)
      all.add(clueDigest)
      recordRefs.push(clueDigest)
    }
    const resourceDigest = canonicalDigest(buildResourceRecord({
      planned,
      operationId: plan.operationId,
      createdAt,
      producer,
    }))
    resources.set(planned.resourceId, resourceDigest)
    all.add(resourceDigest)
    recordRefs.push(resourceDigest)
    const revisionDigest = canonicalDigest(buildRevisionRecord({
      planned,
      mediaType,
      domainRecordIds,
      createdAt,
      producer,
    }))
    revisions.set(planned.revisionId, revisionDigest)
    all.add(revisionDigest)
    recordRefs.push(revisionDigest)
    commitRevisions.push({ resourceId: planned.resourceId, revisionId: planned.revisionId })
  }
  const commit = canonicalDigest(buildCommitRecord({
    plan,
    revisions: commitRevisions,
    recordRefs,
    createdAt,
    producer,
  }))
  return { bootstrap, summary, projects, resources, revisions, commit, all }
}

async function assertExistingCommitMatchesPlan(
  plan: ConfirmedAdoptionPlan,
  existing: ExistingInitialization,
  producer: RecordProducer,
): Promise<void> {
  if (existing.commitId === undefined) return
  const expected = await expectedAdoptionRecords(plan, existing.createdAt, producer)
  if (existing.summaryId !== expected.summary) {
    throw initializationConflict('案件包既有接管汇总记录与本次接管计划不一致，不能重放')
  }
  if (existing.commitId !== expected.commit) {
    throw initializationConflict('案件包既有接管提交与本次接管计划不一致，不能重放')
  }
}

async function assertNoAdoptionRecordConflicts(
  service: PatentCase,
  request: AdoptLegacyCandidateRequest,
  plan: ConfirmedAdoptionPlan,
  createdAt: string,
  producer: RecordProducer,
): Promise<void> {
  const projection = await readProjectionIfPresent(service, request.workspaceRoot, request.matterId)
  if (projection === undefined) return
  assertProjectionReadable(projection)
  if (projection.records.length === 0) return
  const expected = await expectedAdoptionRecords(plan, createdAt, producer)
  for (const item of projection.records) {
    if (item.status !== 'valid') continue
    const record = item.record
    if (record.kind === 'case.bootstrap') {
      if (record.body.operationId === plan.operationId && item.id !== expected.bootstrap) {
        throw initializationConflict('案件包已有不同的初始化记录，不能追加记录')
      }
      continue
    }
    if (record.kind === 'case.commit') {
      if (record.body.operationId === plan.operationId) {
        throw initializationConflict('该接管操作已有提交记录，不能重建初始化记录')
      }
      continue
    }
    if (record.kind === 'case.resource') {
      const expectedDigest = expected.resources.get(record.body.resourceId)
      if (expectedDigest !== undefined && expectedDigest !== item.id) {
        throw initializationConflict('案件包已有同一资源编号的不同定义，不能追加记录')
      }
      if (record.body.operationId === plan.operationId && expectedDigest === undefined) {
        throw initializationConflict('案件包已有同一接管操作的其他资源定义，不能追加记录')
      }
      continue
    }
    if (record.kind === 'case.revision') {
      const expectedDigest = expected.revisions.get(record.body.revisionId)
      if (expectedDigest !== undefined && expectedDigest !== item.id) {
        throw initializationConflict('案件包已有同一资源版本编号的不同记录，不能追加记录')
      }
      continue
    }
    if (isDomainRecord(record)) {
      const bodyOperationId = record.body['operationId']
      if (record.kind === 'patent.adoption.project') {
        const projectId = record.body['projectId']
        if (typeof projectId === 'string') {
          const expectedDigest = expected.projects.get(projectId)
          if (expectedDigest !== undefined && expectedDigest !== item.id) {
            throw initializationConflict('案件包已有同一项目编号的不同记录，不能追加记录')
          }
        }
      }
      if (record.kind === 'patent.adoption.summary'
        && bodyOperationId === plan.operationId
        && item.id !== expected.summary) {
        throw initializationConflict('案件包已有同一接管操作的不同汇总记录，不能追加记录')
      }
      if (bodyOperationId === plan.operationId && !expected.all.has(item.id as Digest)) {
        throw initializationConflict('案件包已有同一接管操作的其他记录，不能追加记录')
      }
    }
  }
}

async function writeConfirmedSnapshot(
  service: PatentCase,
  context: OperationContext,
  request: AdoptLegacyCandidateRequest,
  plan: ConfirmedAdoptionPlan,
  createdAt: string,
): Promise<Digest> {
  const writer = createCaseHostWriter(service)
  const producer = adoptionProducer(context, request.producer)
  await assertNoAdoptionRecordConflicts(service, request, plan, createdAt, producer)
  await writer.initializeCasePackage(
    context,
    request.workspaceRoot,
    adoptionBootstrapRecord(plan, createdAt, producer),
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
 * @remarks The same complete request and producer principal replay the existing commit without
 * rewriting records only after re-scanning the confirmed roots and matching the existing summary
 * and commit digests to the confirmed plan. A different operation, request, producer, device
 * context, or a package whose existing summary or commit differs from the plan against an
 * already initialized matter fails with `WORKSPACE_CONFLICT` before writing records.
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
    const recordedCommitId = started.status === 'replayed'
      ? await existingCommitResult(service, started.context)
      : undefined
    const existing = await inspectExistingInitialization(service, request, started.context)
    if (recordedCommitId !== undefined && existing?.commitId !== recordedCommitId) {
      throw initializationConflict('操作结果登记的接管提交与案件包中的既有初始化不一致，不能重放')
    }
    const scan = await scanLegacyWorkspacesDetailed(request.roots, scanOptions)
    const plan = resolveConfirmedAdoptionPlan(scan, request)
    if (existing?.commitId !== undefined) {
      await assertExistingCommitMatchesPlan(
        plan,
        existing,
        adoptionProducer(started.context, request.producer),
      )
      if (recordedCommitId === undefined) {
        await createCaseHostWriter(service).recordOperationResult(started.context, {
          kind: 'commit',
          recordId: existing.commitId,
        })
      }
      return {
        status: 'replayed',
        matterId: request.matterId,
        operationId: request.operationId,
        commitId: existing.commitId,
      }
    }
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
