import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  canonicalDigest,
  canonicalizeJson,
  type Digest,
  type MatterId,
  type OperationId,
  type ProjectId,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_CASE_CAPABILITIES,
  APPLICATION_PROJECT_CAPABILITY,
  APPLICATION_PROJECT_RECORD_TYPE,
} from '@deepseek-ai/dsh-patent-core'
import {
  APPLICATION_CASE_READ_OPTIONS,
  linearCaseCommitHeads,
} from '../src/application/managed-records.ts'
import { ApplicationProjectService } from '../src/application/project-service.ts'

const roots: string[] = []
const contexts: Context[] = []
const fixedCreatedAt = '2026-12-21T08:00:00.000Z'
const producer: CaseToolProducer = {
  id: 'patent-tools-test',
  version: '0.3.0',
  actorName: '测试用户',
}

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function digestFor(value: unknown): Digest {
  return canonicalDigest(value)
}

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function createCase() {
  const workspace = await temporary('dsh-project-workspace-')
  const deviceRoot = await temporary('dsh-project-device-')
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  const service = context.patentCase
  const writer = createCaseHostWriter(service)
  const matterId = service.createId('matter')
  const operationId = service.createId('operation')
  const started = await service.beginOperation({
    operationId,
    requestDigest: digestFor({ operationId }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.create',
  })
  const producerRecord = {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: started.context.principal.actorId,
    deviceId: started.context.principal.deviceId,
  }
  await writer.initializeCasePackage(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt: fixedCreatedAt,
    producer: producerRecord,
    body: { matterId, source: { kind: 'new' }, operationId },
  })
  return { context, service, writer, workspace, matterId, producerRecord }
}

function nextOperationId(service: Context['patentCase']): OperationId {
  return service.createId('operation')
}

function projectInput(
  service: Context['patentCase'],
  matterId: MatterId,
  overrides: { title?: string; applicationType?: 'invention' | 'utility_model' } = {},
) {
  const operationId = nextOperationId(service)
  return {
    operationId,
    matterId,
    projectId: service.createId('project'),
    title: overrides.title ?? '弹簧限位装置申请',
    applicationType: overrides.applicationType ?? 'invention' as const,
  }
}

function projectRequestDigest(
  request: {
    readonly operationId: OperationId
    readonly matterId: MatterId
    readonly projectId: ProjectId
    readonly title: string
    readonly applicationType: 'invention' | 'utility_model'
  },
  mode: 'create' | 'adopted' = 'create',
): Digest {
  return canonicalDigest({
    schemaVersion: 1,
    kind: mode === 'create' ? 'patent.application.project.create' : 'patent.application.project.adopt',
    matterId: request.matterId,
    projectId: request.projectId,
    title: request.title,
    applicationType: request.applicationType,
  })
}

function storedProjectBody(
  operationId: OperationId,
  projectId: ProjectId,
  title: string,
  applicationType: 'invention' | 'utility_model',
  requestDigest = canonicalDigest({ operationId, projectId, title, applicationType }),
) {
  return { schemaVersion: 1, projectId, title, applicationType, operationId, requestDigest }
}

async function beginOperation(
  service: Context['patentCase'],
  matterId: MatterId,
  action: string,
) {
  const operationId = nextOperationId(service)
  return service.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ operationId, action }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action,
  })
}

async function writeRawRecord(
  workspace: string,
  matterId: MatterId,
  record: { readonly kind: string } & Record<string, unknown>,
): Promise<Digest> {
  const digest = canonicalDigest(record)
  const directory = join(
    workspace,
    '_patent-case',
    'packages',
    String(matterId),
    'records',
    record.kind,
  )
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${String(digest).slice('sha256:'.length)}.json`), canonicalizeJson(record))
  return digest
}

async function writeRawCommit(
  workspace: string,
  matterId: MatterId,
  operationId: OperationId,
  recordRefs: readonly Digest[],
  producerRecord: {
    readonly kind: 'service'
    readonly id: string
    readonly version: string
    readonly actorName: string
    readonly actorId: string
    readonly deviceId: string
  },
  parentCommitIds: readonly Digest[] = [],
): Promise<Digest> {
  const record = {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt: fixedCreatedAt,
    producer: producerRecord,
    body: {
      operationId,
      parentCommitIds,
      revisions: [],
      recordRefs,
      restrictionGeneration: 0,
    },
  }
  const digest = canonicalDigest(record)
  const directory = join(
    workspace,
    '_patent-case',
    'packages',
    String(matterId),
    'commits',
  )
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${digest.slice('sha256:'.length)}.json`), canonicalizeJson(record))
  return digest
}

function producerFor(context: { readonly principal: { readonly actorId: string; readonly deviceId: string } }) {
  return {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

async function publishRecordCommit(
  service: Context['patentCase'],
  writer: ReturnType<typeof createCaseHostWriter>,
  workspace: string,
  matterId: MatterId,
  context: Parameters<typeof producerFor>[0] & { readonly operationId: OperationId },
  recordRefs: readonly Digest[],
  options: { readonly capabilities?: readonly string[] } = APPLICATION_CASE_READ_OPTIONS,
): Promise<Digest> {
  const projection = await service.readCaseProjection(workspace, matterId, options)
  const commit = await writer.publishCaseCommit(context, workspace, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt: fixedCreatedAt,
    producer: producerFor(context),
    body: {
      operationId: context.operationId,
      parentCommitIds: [...linearCaseCommitHeads(projection)],
      revisions: [],
      recordRefs,
      restrictionGeneration: 0,
    },
  }, options)
  return commit.digest
}

async function putProjectResource(
  service: Context['patentCase'],
  writer: ReturnType<typeof createCaseHostWriter>,
  workspace: string,
  matterId: MatterId,
  scope: 'shared' | 'project',
  projectId?: ReturnType<Context['patentCase']['createId']>,
): Promise<void> {
  const operation = await beginOperation(service, matterId, 'case.resource.fixture')
  const written = await writer.putCaseRecord(operation.context, workspace, {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt: fixedCreatedAt,
    producer: {
      kind: 'service',
      id: producer.id,
      version: producer.version,
      actorName: producer.actorName,
      actorId: operation.context.principal.actorId,
      deviceId: operation.context.principal.deviceId,
    },
    body: scope === 'shared'
      ? {
        resourceId: service.createId('resource'),
        scope: 'shared',
        domainType: 'patent.test.shared',
        operationId: operation.context.operationId,
      }
      : {
        resourceId: service.createId('resource'),
        scope: 'project',
        projectId,
        domainType: 'patent.test.project',
        operationId: operation.context.operationId,
      },
  })
  await publishRecordCommit(service, writer, workspace, matterId, operation.context, [written.digest])
}

describe('ApplicationProjectService', () => {
  it('creates, reads, lists, and replays a project in a managed case', async () => {
    const { context, service, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const request = projectInput(service, matterId)

    const created = await projects.createProject(request)
    expect(created.status).toBe('created')
    expect(created.project).toMatchObject({
      projectId: request.projectId,
      title: request.title,
      applicationType: 'invention',
    })
    expect(created.commitId).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(await projects.readProject(matterId, request.projectId)).toEqual(created.project)
    expect(await projects.listProjects(matterId)).toEqual([created.project])

    const replayed = await projects.createProject(request)
    expect(replayed).toMatchObject({ status: 'replayed', commitId: created.commitId, project: created.project })
    expect(await projects.listProjects(matterId)).toHaveLength(1)

    const duplicate = await projects.createProject({ ...request, operationId: nextOperationId(service) })
      .catch((error: unknown) => error)
    expect(duplicate).toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(context.patentCase).toBeDefined()
  })

  it('lists unregistered project-scoped resources and backfills adoption metadata', async () => {
    const { service, writer, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const adoptedProjectId = service.createId('project')
    const adoptionOperationId = nextOperationId(service)
    const adoption = await service.beginOperation({
      operationId: adoptionOperationId,
      requestDigest: digestFor({ adoptionOperationId }),
      matterId,
      projectId: adoptedProjectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.adoption',
    })
    const written = await writer.putCaseRecord(adoption.context, workspace, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: {
        resourceId: service.createId('resource'),
        scope: 'project',
        projectId: adoptedProjectId,
        domainType: 'patent.adoption.file',
        operationId: adoptionOperationId,
      },
    })
    await publishRecordCommit(service, writer, workspace, matterId, adoption.context, [written.digest])

    expect(await projects.listProjects(matterId)).toEqual([])
    expect(await projects.listUnregisteredProjectIds(matterId)).toEqual([adoptedProjectId])

    const backfilled = await projects.registerAdoptedProject({
      operationId: nextOperationId(service),
      matterId,
      projectId: adoptedProjectId,
      title: '导入的申请项目',
      applicationType: 'utility_model',
    })
    expect(backfilled.status).toBe('backfilled')
    expect(await projects.listProjects(matterId)).toEqual([backfilled.project])
    expect(await projects.listUnregisteredProjectIds(matterId)).toEqual([])
  })

  it('fails closed for a missing project or a non-adopted backfill target', async () => {
    const { service, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const missing = service.createId('project')
    expect(await projects.readProject(matterId, missing)).toBeUndefined()
    const invalid = await projects.registerAdoptedProject({
      operationId: nextOperationId(service),
      matterId,
      projectId: missing,
      title: '不存在的项目',
      applicationType: 'invention',
    }).catch((error: unknown) => error)
    expect(invalid).toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('rejects malformed project records instead of skipping them', async () => {
    const { service, writer, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const projectId = service.createId('project')
    const operationId = nextOperationId(service)
    const started = await service.beginOperation({
      operationId,
      requestDigest: digestFor({ operationId }),
      matterId,
      projectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'project.invalid',
    })
    const written = await writer.putCaseRecord(started.context, workspace, {
      schemaVersion: 1,
      kind: 'patent.application.project',
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      body: { schemaVersion: 1, projectId, title: ' ', applicationType: 'invention' },
    })
    await publishRecordCommit(service, writer, workspace, matterId, started.context, [written.digest])
    await expect(projects.listProjects(matterId)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('ignores uncommitted project metadata until a commit publishes it', async () => {
    const { service, writer, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const projectId = service.createId('project')
    const operation = await beginOperation(service, matterId, 'project.uncommitted')
    const written = await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: APPLICATION_PROJECT_RECORD_TYPE,
      createdAt: fixedCreatedAt,
      producer: producerFor(operation.context),
      requires: [APPLICATION_PROJECT_CAPABILITY],
      body: storedProjectBody(
        operation.context.operationId,
        projectId,
        '未提交项目',
        'invention',
      ),
    }, APPLICATION_CASE_READ_OPTIONS)

    expect(await projects.readProject(matterId, projectId)).toBeUndefined()
    expect(await projects.listProjects(matterId)).toEqual([])
    await publishRecordCommit(service, writer, workspace, matterId, operation.context, [written.digest])
    expect(await projects.readProject(matterId, projectId)).toMatchObject({ projectId, title: '未提交项目' })
  })

  it('does not expose project metadata from a non-ready commit or replay that commit', async () => {
    const { service, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const request = projectInput(service, matterId)
    const recordDigest = await writeRawRecord(workspace, matterId, {
      schemaVersion: 1,
      kind: APPLICATION_PROJECT_RECORD_TYPE,
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      requires: [APPLICATION_PROJECT_CAPABILITY],
      body: storedProjectBody(
        request.operationId,
        request.projectId,
        request.title,
        request.applicationType,
        projectRequestDigest(request),
      ),
    })
    await writeRawCommit(
      workspace,
      matterId,
      request.operationId,
      [recordDigest, digestFor({ missing: true })],
      producerRecord,
    )

    expect(await projects.readProject(matterId, request.projectId)).toBeUndefined()
    expect(await projects.listProjects(matterId)).toEqual([])
    await expect(projects.createProject(request)).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('rejects a replayed project request whose durable operation binding differs', async () => {
    const { service, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const request = projectInput(service, matterId)
    const recordDigest = await writeRawRecord(workspace, matterId, {
      schemaVersion: 1,
      kind: APPLICATION_PROJECT_RECORD_TYPE,
      createdAt: fixedCreatedAt,
      producer: producerRecord,
      requires: [APPLICATION_PROJECT_CAPABILITY],
      body: storedProjectBody(
        request.operationId,
        request.projectId,
        request.title,
        request.applicationType,
        projectRequestDigest(request),
      ),
    })
    await writeRawCommit(workspace, matterId, request.operationId, [recordDigest], producerRecord)

    await expect(projects.createProject({ ...request, title: '不同的项目标题' }))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const exact = await createCase()
    const exactProjects = new ApplicationProjectService({ patentCase: exact.service, workspaceRoot: exact.workspace, producer })
    const exactRequest = projectInput(exact.service, exact.matterId)
    const exactDigest = await writeRawRecord(exact.workspace, exact.matterId, {
      schemaVersion: 1,
      kind: APPLICATION_PROJECT_RECORD_TYPE,
      createdAt: fixedCreatedAt,
      producer: exact.producerRecord,
      requires: [APPLICATION_PROJECT_CAPABILITY],
      body: storedProjectBody(
        exactRequest.operationId,
        exactRequest.projectId,
        exactRequest.title,
        exactRequest.applicationType,
        projectRequestDigest(exactRequest),
      ),
    })
    await writeRawCommit(exact.workspace, exact.matterId, exactRequest.operationId, [exactDigest], exact.producerRecord)
    await expect(exactProjects.createProject(exactRequest)).resolves.toMatchObject({
      status: 'replayed',
      project: {
        projectId: exactRequest.projectId,
        title: exactRequest.title,
        applicationType: exactRequest.applicationType,
        operationId: exactRequest.operationId,
      },
    })
  })

  it('fails closed when a ready operation commit omits the requested project record', async () => {
    const { service, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const request = projectInput(service, matterId)
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const bootstrap = projection.records.find(state => state.status === 'valid' && state.record.kind === 'case.bootstrap')
    if (bootstrap === undefined) throw new Error('project fixture must contain its bootstrap')
    await writeRawCommit(workspace, matterId, request.operationId, [bootstrap.id as Digest], producerRecord)

    await expect(projects.createProject(request)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects an operation id already bound to a different published commit', async () => {
    const { service, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const request = projectInput(service, matterId)
    const created = await projects.createProject(request)
    const foreignOperationId = nextOperationId(service)
    const foreignCommit = await writeRawCommit(
      workspace,
      matterId,
      foreignOperationId,
      [digestFor({ foreign: true })],
      producerRecord,
      [created.commitId],
    )

    await expect(projects.createProject({ ...request, operationId: foreignOperationId }))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await writeRawCommit(
      workspace,
      matterId,
      foreignOperationId,
      [digestFor({ duplicate: true })],
      producerRecord,
      [foreignCommit],
    )
    await expect(projects.createProject({ ...request, operationId: foreignOperationId }))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    expect(await projects.listProjects(matterId)).toEqual([created.project])
  })

  it('validates service options and allocates project ids through the case service', async () => {
    const { service, workspace } = await createCase()
    expect(() => new ApplicationProjectService({
      patentCase: service,
      workspaceRoot: ' ',
      producer,
    })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    for (const invalidProducer of [
      { ...producer, id: ' ' },
      { ...producer, version: ' ' },
      { ...producer, actorName: ' ' },
    ]) {
      expect(() => new ApplicationProjectService({
        patentCase: service,
        workspaceRoot: workspace,
        producer: invalidProducer,
      })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    expect(projects.newProjectId()).toMatch(/^project_[0-9a-f]{32}$/u)
  })

  it('converts invalid project metadata into a protocol record failure', async () => {
    const { service, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    await expect(projects.createProject({
      ...projectInput(service, matterId),
      title: ' ',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('retries an interrupted intent and rejects an operation result without a committed project record', async () => {
    const interrupted = await createCase()
    const projects = new ApplicationProjectService({
      patentCase: interrupted.service,
      workspaceRoot: interrupted.workspace,
      producer,
    })
    const request = projectInput(interrupted.service, interrupted.matterId)
    const requestDigest = canonicalDigest({
      schemaVersion: 1,
      kind: 'patent.application.project.create',
      matterId: request.matterId,
      projectId: request.projectId,
      title: request.title,
      applicationType: request.applicationType,
    })
    await interrupted.service.beginOperation({
      operationId: request.operationId,
      requestDigest,
      matterId: request.matterId,
      projectId: request.projectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'application.project.create',
    })
    await expect(projects.createProject(request)).resolves.toMatchObject({ status: 'created' })

    const orphaned = await createCase()
    const orphanedProjects = new ApplicationProjectService({
      patentCase: orphaned.service,
      workspaceRoot: orphaned.workspace,
      producer,
    })
    const orphanRequest = projectInput(orphaned.service, orphaned.matterId)
    const orphanDigest = canonicalDigest({
      schemaVersion: 1,
      kind: 'patent.application.project.create',
      matterId: orphanRequest.matterId,
      projectId: orphanRequest.projectId,
      title: orphanRequest.title,
      applicationType: orphanRequest.applicationType,
    })
    const intent = await orphaned.service.beginOperation({
      operationId: orphanRequest.operationId,
      requestDigest: orphanDigest,
      matterId: orphanRequest.matterId,
      projectId: orphanRequest.projectId,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'application.project.create',
    })
    await orphaned.writer.recordOperationResult(intent.context, {
      kind: 'commit',
      recordId: digestFor({ orphaned: true }),
    })
    await expect(orphanedProjects.createProject(orphanRequest)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('requires adopted metadata to use the adoption path and refuses duplicate creation', async () => {
    const { service, writer, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const projectId = service.createId('project')
    await putProjectResource(service, writer, workspace, matterId, 'project', projectId)
    await expect(projects.createProject({
      ...projectInput(service, matterId),
      projectId,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const adopted = await projects.registerAdoptedProject({
      ...projectInput(service, matterId),
      projectId,
    })
    expect(adopted.status).toBe('backfilled')
    await expect(projects.createProject({
      ...projectInput(service, matterId),
      projectId,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('fails closed on branched commits and a missing committed project record', async () => {
    const branched = await createCase()
    const projects = new ApplicationProjectService({
      patentCase: branched.service,
      workspaceRoot: branched.workspace,
      producer,
    })
    await projects.createProject(projectInput(branched.service, branched.matterId))
    const projection = await branched.service.readCaseProjection(
      branched.workspace,
      branched.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const projectRecord = projection.records.find(state =>
      state.status === 'valid' && state.record.kind === APPLICATION_PROJECT_RECORD_TYPE)
    if (projectRecord === undefined) throw new Error('project fixture must contain its metadata record')
    const branch = await beginOperation(branched.service, branched.matterId, 'case.branch.fixture')
    await branched.writer.publishCaseCommit(branch.context, branched.workspace, {
      schemaVersion: 1,
      kind: 'case.commit',
      createdAt: fixedCreatedAt,
      producer: {
        kind: 'service',
        id: producer.id,
        version: producer.version,
        actorName: producer.actorName,
        actorId: branch.context.principal.actorId,
        deviceId: branch.context.principal.deviceId,
      },
      body: {
        operationId: branch.context.operationId,
        parentCommitIds: [],
        revisions: [],
        recordRefs: [projectRecord.id as Digest],
        restrictionGeneration: 0,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(projects.createProject(projectInput(branched.service, branched.matterId)))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const missing = await createCase()
    const missingProjects = new ApplicationProjectService({
      patentCase: missing.service,
      workspaceRoot: missing.workspace,
      producer,
    })
    const request = projectInput(missing.service, missing.matterId)
    await missingProjects.createProject(request)
    const committed = await missing.service.readCaseProjection(
      missing.workspace,
      missing.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const committedRecord = committed.records.find(state =>
      state.status === 'valid' && state.record.kind === APPLICATION_PROJECT_RECORD_TYPE)
    if (committedRecord === undefined) throw new Error('project fixture must contain its metadata record')
    await rm(join(
      missing.workspace,
      '_patent-case',
      'packages',
      String(missing.matterId),
      'records',
      APPLICATION_PROJECT_RECORD_TYPE,
      `${committedRecord.id.slice('sha256:'.length)}.json`,
    ))
    await expect(missingProjects.createProject(request)).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('sorts project metadata and rejects two valid records for the same project', async () => {
    const { service, writer, workspace, matterId, producerRecord } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const projectId = service.createId('project')
    for (const [index, title] of ['甲项目', '乙项目', '丙项目'].entries()) {
      const operation = await beginOperation(service, matterId, `project.duplicate.${String(index)}`)
      const written = await writer.putCaseRecord(operation.context, workspace, {
        schemaVersion: 1,
        kind: APPLICATION_PROJECT_RECORD_TYPE,
        createdAt: index === 2 ? '2026-12-21T09:00:00.000Z' : fixedCreatedAt,
        producer: { ...producerRecord, actorId: operation.context.principal.actorId, deviceId: operation.context.principal.deviceId },
        requires: [APPLICATION_PROJECT_CAPABILITY],
        body: storedProjectBody(operation.context.operationId, projectId, title, 'invention'),
      }, APPLICATION_CASE_READ_OPTIONS)
      await publishRecordCommit(service, writer, workspace, matterId, operation.context, [written.digest])
    }
    await expect(projects.listProjects(matterId)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(projects.readProject(matterId, projectId)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('fails closed for unsupported project records and skips unrelated or invalid record kinds', async () => {
    const unsupportedProject = await createCase()
    const unsupportedProjects = new ApplicationProjectService({
      patentCase: unsupportedProject.service,
      workspaceRoot: unsupportedProject.workspace,
      producer,
    })
    const projectOperation = await beginOperation(unsupportedProject.service, unsupportedProject.matterId, 'project.future')
    const unsupportedRecord = await unsupportedProject.writer.putCaseRecord(projectOperation.context, unsupportedProject.workspace, {
      schemaVersion: 1,
      kind: APPLICATION_PROJECT_RECORD_TYPE,
      createdAt: fixedCreatedAt,
      producer: {
        ...unsupportedProject.producerRecord,
        actorId: projectOperation.context.principal.actorId,
        deviceId: projectOperation.context.principal.deviceId,
      },
      requires: ['future.project.v2'],
      body: {
        schemaVersion: 1,
        projectId: unsupportedProject.service.createId('project'),
        title: '未来格式项目',
        applicationType: 'invention',
      },
    }, { capabilities: ['future.project.v2'] })
    await publishRecordCommit(
      unsupportedProject.service,
      unsupportedProject.writer,
      unsupportedProject.workspace,
      unsupportedProject.matterId,
      projectOperation.context,
      [unsupportedRecord.digest],
      { capabilities: [...APPLICATION_CASE_CAPABILITIES, 'future.project.v2'] },
    )
    await expect(unsupportedProjects.listProjects(unsupportedProject.matterId))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })

    const unrelated = await createCase()
    const unrelatedProjects = new ApplicationProjectService({
      patentCase: unrelated.service,
      workspaceRoot: unrelated.workspace,
      producer,
    })
    const unrelatedOperation = await beginOperation(unrelated.service, unrelated.matterId, 'unrelated.future')
    const unrelatedRecord = await unrelated.writer.putCaseRecord(unrelatedOperation.context, unrelated.workspace, {
      schemaVersion: 1,
      kind: 'patent.test.future',
      createdAt: fixedCreatedAt,
      producer: {
        ...unrelated.producerRecord,
        actorId: unrelatedOperation.context.principal.actorId,
        deviceId: unrelatedOperation.context.principal.deviceId,
      },
      requires: ['future.domain.v2'],
      body: { value: 1 },
    }, { capabilities: ['future.domain.v2'] })
    await publishRecordCommit(
      unrelated.service,
      unrelated.writer,
      unrelated.workspace,
      unrelated.matterId,
      unrelatedOperation.context,
      [unrelatedRecord.digest],
      { capabilities: [...APPLICATION_CASE_CAPABILITIES, 'future.domain.v2'] },
    )
    await expect(unrelatedProjects.listProjects(unrelated.matterId)).resolves.toEqual([])

    const invalidProject = await createCase()
    const invalidProjectRecord = await writeRawRecord(invalidProject.workspace, invalidProject.matterId, {
      schemaVersion: 1,
      kind: APPLICATION_PROJECT_RECORD_TYPE,
    })
    await writeRawCommit(
      invalidProject.workspace,
      invalidProject.matterId,
      invalidProject.service.createId('operation'),
      [invalidProjectRecord],
      invalidProject.producerRecord,
    )
    const invalidProjects = new ApplicationProjectService({
      patentCase: invalidProject.service,
      workspaceRoot: invalidProject.workspace,
      producer,
    })
    await expect(invalidProjects.listProjects(invalidProject.matterId))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const invalidUnrelated = await createCase()
    const invalidUnrelatedRecord = await writeRawRecord(invalidUnrelated.workspace, invalidUnrelated.matterId, {
      schemaVersion: 1,
      kind: 'case.revision',
    })
    await writeRawCommit(
      invalidUnrelated.workspace,
      invalidUnrelated.matterId,
      invalidUnrelated.service.createId('operation'),
      [invalidUnrelatedRecord],
      invalidUnrelated.producerRecord,
    )
    const invalidUnrelatedProjects = new ApplicationProjectService({
      patentCase: invalidUnrelated.service,
      workspaceRoot: invalidUnrelated.workspace,
      producer,
    })
    await expect(invalidUnrelatedProjects.listProjects(invalidUnrelated.matterId)).resolves.toEqual([])
  })

  it('rejects a project commit when the restriction generation changed before the transaction', async () => {
    const { service, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId: service.createId('project'),
      title: '限制变化项目',
      applicationType: 'invention' as const,
    }
    const realRead = service.readCaseProjection.bind(service)
    let reads = 0
    const spy = vi.spyOn(service, 'readCaseProjection').mockImplementation(async (...args) => {
      reads += 1
      const projection = await realRead(...args)
      return reads === 2 ? { ...projection, restrictionGeneration: 1 } : projection
    })
    try {
      await expect(projects.createProject(request)).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    } finally {
      spy.mockRestore()
    }
  })

  it('rechecks project uniqueness inside the case write transaction before writing', async () => {
    const { service, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const projectId = service.createId('project')
    const firstRequest = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      title: '先创建项目',
      applicationType: 'invention' as const,
    }
    const secondRequest = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      title: '后创建项目',
      applicationType: 'invention' as const,
    }
    const reached = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const realBegin = service.beginOperation.bind(service)
    const spy = vi.spyOn(service, 'beginOperation').mockImplementation(async (request: unknown) => {
      if (typeof request === 'object' && request !== null && 'operationId' in request
        && request.operationId === secondRequest.operationId) {
        reached.resolve(undefined)
        await release.promise
      }
      return realBegin(request)
    })
    try {
      const second = projects.createProject(secondRequest)
      await reached.promise
      await expect(projects.createProject(firstRequest)).resolves.toMatchObject({ status: 'created' })
      release.resolve(undefined)
      await expect(second).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    } finally {
      release.resolve(undefined)
      spy.mockRestore()
    }
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const records = projection.records.filter(state => state.status === 'valid'
      && state.record.kind === APPLICATION_PROJECT_RECORD_TYPE)
    expect(records).toHaveLength(1)
    expect(await projects.listProjects(matterId)).toHaveLength(1)
  })

  it('ignores shared resources and returns unregistered project ids in stable order', async () => {
    const { service, writer, workspace, matterId } = await createCase()
    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const later = service.createId('project')
    const earlier = service.createId('project')
    await putProjectResource(service, writer, workspace, matterId, 'shared')
    await putProjectResource(service, writer, workspace, matterId, 'project', later)
    await putProjectResource(service, writer, workspace, matterId, 'project', earlier)
    const ids = await projects.listUnregisteredProjectIds(matterId)
    expect(ids).toHaveLength(2)
    expect([...ids].sort()).toEqual([earlier, later].sort())
  })
})
