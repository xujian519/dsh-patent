/**
 * Managed application-project records for PatentTeams and figure-handoff tools.
 *
 * The service is per host call so the CaseHostWriter retains the live invocation identity.
 * Project metadata is an immutable `patent.application.project` domain record; existing
 * project-scoped resources and historical adoption records are never rewritten.
 * @module @deepseek-ai/dsh-patent-tools/application/project-service
 */

import type PatentCase from '@deepseek-ai/dsh-patent-case'
import type {
  Digest,
  MatterId,
  OperationId,
  ProjectId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  PatentCaseProtocolError,
  canonicalDigest,
  type PatentCaseProjection,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_PROJECT_CAPABILITY,
  APPLICATION_PROJECT_RECORD_TYPE,
  validateApplicationProject,
  type ApplicationProject,
  type ApplicationType,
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

/** Runtime inputs for one per-call project service. */
export interface ApplicationProjectServiceOptions {
  readonly patentCase: PatentCase
  readonly workspaceRoot: string
  readonly producer: CaseToolProducer
}

/** Input for creating a new application project record. */
export interface CreateApplicationProjectRequest {
  readonly operationId: OperationId
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly title: string
  readonly applicationType: ApplicationType
}

/** Input for adding metadata to an existing adopted project id. */
export interface RegisterAdoptedProjectRequest extends CreateApplicationProjectRequest {}

/** Result of creating, replaying, or backfilling one project record. */
export interface ApplicationProjectResult {
  readonly status: 'created' | 'replayed' | 'backfilled'
  readonly project: ApplicationProject
  readonly commitId: Digest
}

interface ProjectRecord {
  readonly id: Digest
  readonly project: ApplicationProject
  readonly createdAt: string
}

function validateProjectInput(
  request: CreateApplicationProjectRequest,
  requestDigest: Digest,
): ApplicationProject {
  try {
    return validateApplicationProject({
      schemaVersion: 1,
      projectId: request.projectId,
      title: request.title,
      applicationType: request.applicationType,
      operationId: request.operationId,
      requestDigest,
    })
  } catch (error: unknown) {
    return asRecordInvalidError(error)
  }
}

function projectRecordsOf(projection: PatentCaseProjection): readonly ProjectRecord[] {
  const records: ProjectRecord[] = []
  const { claimed, ready } = commitRecordRefs(projection)
  for (const state of projection.records) {
    if (state.status === 'invalid') {
      if (state.kind === APPLICATION_PROJECT_RECORD_TYPE && claimed.has(state.id)) {
        throw new PatentCaseProtocolError('RECORD_INVALID', `项目记录无效：${state.message}`)
      }
      continue
    }
    if (state.status === 'unsupported') {
      if (state.kind === APPLICATION_PROJECT_RECORD_TYPE && claimed.has(state.id)) {
        throw new PatentCaseProtocolError('FORMAT_UNSUPPORTED', `项目记录需要未支持的能力：${state.message}`)
      }
      continue
    }
    if (state.record.kind !== APPLICATION_PROJECT_RECORD_TYPE || !ready.has(state.id)) continue
    let project: ApplicationProject
    try {
      project = validateApplicationProject(state.record.body)
    } catch (error: unknown) {
      return asRecordInvalidError(error)
    }
    records.push({ id: state.id as Digest, project, createdAt: state.record.createdAt })
  }
  records.sort((left, right) =>
    left.createdAt.localeCompare(right.createdAt) || String(left.id).localeCompare(String(right.id)))
  return records
}

function uniqueProjects(records: readonly ProjectRecord[]): readonly ApplicationProject[] {
  const byId = new Map<string, ApplicationProject>()
  for (const record of records) {
    const key = String(record.project.projectId)
    if (byId.has(key)) throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `案件存在多个同一项目的元数据记录：${key}`)
    byId.set(key, record.project)
  }
  return [...byId.values()]
}

function findProjectRecord(projection: PatentCaseProjection, projectId: ProjectId): ProjectRecord | undefined {
  const records = projectRecordsOf(projection).filter(record => String(record.project.projectId) === String(projectId))
  if (records.length > 1) throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `案件存在多个同一项目的元数据记录：${String(projectId)}`)
  return records[0]
}

function unregisteredProjectIdsOf(projection: PatentCaseProjection): readonly ProjectId[] {
  const registered = new Set(projectRecordsOf(projection).map(record => String(record.project.projectId)))
  const { ready } = commitRecordRefs(projection)
  const unregistered = new Map<string, ProjectId>()
  for (const state of projection.records) {
    if (state.status !== 'valid'
      || state.record.kind !== 'case.resource'
      || !ready.has(state.id)
      || state.record.body.scope !== 'project') continue
    const projectId = state.record.body.projectId
    const key = String(projectId)
    if (!registered.has(key)) unregistered.set(key, projectId)
  }
  return [...unregistered.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, id]) => id)
}

function projectCommitState(
  projection: PatentCaseProjection,
  request: CreateApplicationProjectRequest,
  mode: 'create' | 'adopted',
): ProjectRecord | undefined {
  const existing = findProjectRecord(projection, request.projectId)
  const isAdoptedReference = unregisteredProjectIdsOf(projection)
    .some(id => String(id) === String(request.projectId))
  if (mode === 'adopted' && !isAdoptedReference && existing === undefined) {
    throw new PatentCaseProtocolError('REFERENCE_MISSING', `项目 ${String(request.projectId)} 尚未在案件资源中出现`)
  }
  if (mode === 'create' && existing === undefined && isAdoptedReference) {
    throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `项目 ${String(request.projectId)} 已有接管资源，请使用 registerAdoptedProject`)
  }
  return existing
}

/**
 * Per-call managed application-project service.
 *
 * Construct inside the host call that owns the `patentCase` service so the writer preserves
 * the invocation context. The service never stores a process-global current project.
 */
export class ApplicationProjectService {
  private readonly patentCase: PatentCase
  private readonly workspaceRoot: string
  private readonly producer: CaseToolProducer

  /** Create a service bound to one authorized workspace and host producer. */
  constructor(options: ApplicationProjectServiceOptions) {
    if (options.workspaceRoot.trim().length === 0) {
      throw new PatentCaseProtocolError('RECORD_INVALID', '项目服务需要非空的已授权工作目录')
    }
    assertCaseToolProducer(options.producer, '项目写入')
    this.patentCase = options.patentCase
    this.workspaceRoot = options.workspaceRoot
    this.producer = options.producer
  }

  /**
   * Generate one fresh project identity through the mounted case service.
   * @returns A fresh branded project identity.
   */
  newProjectId(): ProjectId {
    return this.patentCase.createId('project')
  }

  /**
   * Create one immutable project metadata record.
   * @param request - Operation identity, matter, generated project id, title, and application type.
   * @returns Created or replayed project metadata and the commit identity.
   */
  async createProject(request: CreateApplicationProjectRequest): Promise<ApplicationProjectResult> {
    return this.commitProject(request, 'create')
  }

  /**
   * Backfill metadata for a project id already present on adopted project-scoped resources.
   * @param request - Operation identity, matter, existing project id, title, and application type.
   * @returns Backfilled or replayed project metadata and the commit identity.
   */
  async registerAdoptedProject(request: RegisterAdoptedProjectRequest): Promise<ApplicationProjectResult> {
    return this.commitProject(request, 'adopted')
  }

  /**
   * Read one registered project metadata record.
   * @param matterId - Stable case identity.
   * @param projectId - Stable project identity.
   * @returns Project metadata, or undefined when no metadata record exists.
   */
  async readProject(matterId: MatterId, projectId: ProjectId): Promise<ApplicationProject | undefined> {
    return findProjectRecord(await this.projection(matterId), projectId)?.project
  }

  /**
   * List all registered project metadata records in stable creation order.
   * @param matterId - Stable case identity.
   * @returns Registered project metadata.
   */
  async listProjects(matterId: MatterId): Promise<readonly ApplicationProject[]> {
    return uniqueProjects(projectRecordsOf(await this.projection(matterId)))
  }

  /**
   * List project ids already referenced by project-scoped resources but lacking metadata.
   * @param matterId - Stable case identity.
   * @returns Sorted unregistered project identities.
   */
  async listUnregisteredProjectIds(matterId: MatterId): Promise<readonly ProjectId[]> {
    return unregisteredProjectIdsOf(await this.projection(matterId))
  }

  private async projection(matterId: MatterId): Promise<PatentCaseProjection> {
    return this.patentCase.readCaseProjection(this.workspaceRoot, matterId, APPLICATION_CASE_READ_OPTIONS)
  }

  private async commitProject(
    request: CreateApplicationProjectRequest,
    mode: 'create' | 'adopted',
  ): Promise<ApplicationProjectResult> {
    const requestDigest = canonicalDigest({
      schemaVersion: 1,
      kind: mode === 'create' ? 'patent.application.project.create' : 'patent.application.project.adopt',
      matterId: request.matterId,
      projectId: request.projectId,
      title: request.title,
      applicationType: request.applicationType,
    })
    const project = validateProjectInput(request, requestDigest)
    const projection = await this.projection(request.matterId)
    projectCommitState(projection, request, mode)
    const started = await this.patentCase.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: request.projectId,
      baseRevisions: [],
      restrictionGeneration: projection.restrictionGeneration,
      action: mode === 'create' ? 'application.project.create' : 'application.project.adopt',
    })
    const writer = createCaseHostWriter(this.patentCase)
    return writer.withCaseWriteTransaction(started.context, this.workspaceRoot, async () => {
      const current = await this.projection(request.matterId)
      if (current.restrictionGeneration !== started.context.restrictionGeneration) {
        throw new PatentCaseProtocolError('RESTRICTION_CHANGED', '案件限制已变化，不能继续提交旧代次的项目记录')
      }
      const existing = projectCommitState(current, request, mode)
      const existingCommit = findOperationCommit(current, request.operationId)
      if (existingCommit !== undefined) {
        if (existing !== undefined && (existingCommit.revisions.length !== 0
          || existingCommit.recordRefs.length !== 1
          || String(existingCommit.recordRefs[0]) !== String(existing.id))) {
          throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(request.operationId)} 已绑定另一项案件提交`)
        }
        assertCommitReady(existingCommit, request.operationId)
        if (existing === undefined) {
          throw new PatentCaseProtocolError('RECORD_INVALID', '重放的项目操作已提交，但案件缺少项目元数据')
        }
        if (canonicalDigest(existing.project) !== canonicalDigest(project)) {
          throw new PatentCaseProtocolError('OPERATION_ID_CONFLICT', `操作 ${String(request.operationId)} 已绑定另一项项目请求`)
        }
        return { status: 'replayed', project: existing.project, commitId: existingCommit.id }
      }
      if (started.status === 'replayed' && await this.patentCase.readOperationResult(started.context) !== undefined) {
        throw new PatentCaseProtocolError('RECORD_INVALID', '重放的项目操作已有结果，但案件缺少对应提交')
      }
      if (existing !== undefined) {
        throw new PatentCaseProtocolError('WORKSPACE_CONFLICT', `项目 ${String(request.projectId)} 已存在`)
      }
      const heads = linearCaseCommitHeads(current)
      const createdAt = new Date().toISOString()
      const record = {
        schemaVersion: 1 as const,
        kind: APPLICATION_PROJECT_RECORD_TYPE,
        createdAt,
        requires: [APPLICATION_PROJECT_CAPABILITY],
        producer: serviceProducer(started.context, this.producer),
        body: project,
      }
      const written = await writer.putCaseRecord(started.context, this.workspaceRoot, record, APPLICATION_CASE_READ_OPTIONS)
      const commit = await writer.publishCaseCommit(started.context, this.workspaceRoot, {
        schemaVersion: 1,
        kind: 'case.commit',
        createdAt,
        producer: serviceProducer(started.context, this.producer),
        body: {
          operationId: request.operationId,
          parentCommitIds: [...heads],
          revisions: [],
          recordRefs: [written.digest],
          restrictionGeneration: current.restrictionGeneration,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
      return {
        status: mode === 'create' ? 'created' : 'backfilled',
        project,
        commitId: commit.digest,
      }
    })
  }
}
