import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter, type CaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  type CasePackageReadOptions,
  type Digest,
  type MatterId,
  type OperationContext,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  FIGURE_COMPATIBILITY_CAPABILITY,
  FIGURE_COMPATIBILITY_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  type FigureCaseCompatibility,
} from '@deepseek-ai/dsh-patent-core'
import {
  FigureCompatibilityService,
  assertCompatibleCaseId,
} from '../src/application/compatibility-service.ts'
import { APPLICATION_CASE_READ_OPTIONS, linearCaseCommitHeads } from '../src/application/managed-records.ts'
import { ApplicationProjectService } from '../src/application/project-service.ts'

const roots: string[] = []
const contexts: Context[] = []
const producer: CaseToolProducer = {
  id: 'patent-tools-test',
  version: '0.3.0',
  actorName: '测试用户',
}
const createdAt = '2026-12-21T08:00:00.000Z'
afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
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
  context: OperationContext,
  recordRefs: readonly Digest[],
  parentCommitIds: readonly Digest[] = [],
  operationId = context.operationId,
): Promise<Digest> {
  const record = {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt,
    producer: recordProducer(context),
    body: {
      operationId,
      parentCommitIds,
      revisions: [],
      recordRefs,
      restrictionGeneration: 0,
    },
  }
  const digest = canonicalDigest(record)
  const directory = join(workspace, '_patent-case', 'packages', String(matterId), 'commits')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${digest.slice('sha256:'.length)}.json`), canonicalizeJson(record))
  return digest
}

async function createCase(source: 'new' | 'adopted' = 'new') {
  const workspace = await temporary('dsh-compatibility-workspace-')
  const deviceRoot = await temporary('dsh-compatibility-device-')
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  const service = context.patentCase
  const writer = createCaseHostWriter(service)
  const matterId = service.createId('matter')
  const started = await beginWrite(service, matterId, 'case.create')
  await writer.initializeCasePackage(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt,
    producer: recordProducer(started.context),
    body: { matterId, source: { kind: source }, operationId: started.context.operationId },
  })
  return { context, service, writer, workspace, matterId }
}

function recordProducer(context: OperationContext) {
  return {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

async function beginWrite(
  service: Context['patentCase'],
  matterId: MatterId,
  action: string,
) {
  const operationId = service.createId('operation')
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

async function publishCommit(
  service: Context['patentCase'],
  writer: CaseHostWriter,
  workspace: string,
  matterId: MatterId,
  context: OperationContext,
  revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[],
  recordRefs: readonly Digest[],
  options: CasePackageReadOptions = APPLICATION_CASE_READ_OPTIONS,
): Promise<Digest> {
  const projection = await service.readCaseProjection(workspace, matterId, options)
  const commit = await writer.publishCaseCommit(context, workspace, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt,
    producer: recordProducer(context),
    body: {
      operationId: context.operationId,
      parentCommitIds: [...linearCaseCommitHeads(projection)],
      revisions,
      recordRefs,
      restrictionGeneration: 0,
    },
  }, options)
  return commit.digest
}

interface SharedProjectionOptions {
  readonly legacyCaseId?: string
  readonly text?: string
  readonly bytes?: Uint8Array
  readonly content?: 'available' | 'waiting' | 'corrupt'
  readonly includeRevision?: boolean
  readonly includeCommit?: boolean
  readonly requires?: readonly string[]
}

async function putSharedProjection(
  service: Context['patentCase'],
  writer: CaseHostWriter,
  workspace: string,
  matterId: MatterId,
  options: SharedProjectionOptions = {},
) {
  const bytes = options.bytes ?? new TextEncoder().encode(options.text ?? JSON.stringify({
    schemaVersion: 1,
    legacyCaseId: options.legacyCaseId ?? 'legacy-case-01',
    applicationType: 'invention',
    figures: [],
    artifacts: [],
    sources: [],
  }))
  const started = await beginWrite(service, matterId, 'figure.projection.seed')
  const resourceId = service.createId('resource')
  const revisionId = service.createId('revision')
  const requirements = options.requires === undefined ? {} : { requires: [...options.requires] }
  const writeOptions = options.requires === undefined ? undefined : { capabilities: [...options.requires] }
  const resource = await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt,
    producer: recordProducer(started.context),
    ...requirements,
    body: {
      resourceId,
      scope: 'shared',
      domainType: FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
      operationId: started.context.operationId,
    },
  }, writeOptions)
  if (options.includeRevision === false) return { resourceId, revisionId, resourceDigest: resource.digest }

  const contentMode = options.content ?? 'available'
  const snapshotDigest = contentDigest(bytes)
  const storedDigest = (await writer.putCaseObject(started.context, workspace, bytes)).digest
  const revision = await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt,
    producer: recordProducer(started.context),
    ...requirements,
    body: {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: storedDigest,
      mediaType: 'application/json',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    },
  }, writeOptions)
  if (options.includeCommit === false) {
    return { resourceId, revisionId, resourceDigest: resource.digest, revisionRecordDigest: revision.digest }
  }
  const commitCapabilities = [...new Set([
    ...(APPLICATION_CASE_READ_OPTIONS.capabilities ?? []),
    ...(options.requires ?? []),
  ])]
  const commitId = await publishCommit(
    service,
    writer,
    workspace,
    matterId,
    started.context,
    [{ resourceId, revisionId }],
    [],
    { capabilities: commitCapabilities },
  )
  if (contentMode !== 'available') {
    const hex = snapshotDigest.slice('sha256:'.length)
    const path = join(workspace, '_patent-case', 'packages', String(matterId), 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
    if (contentMode === 'waiting') await rm(path, { force: true })
    else await writeFile(path, 'corrupt object bytes')
  }
  return {
    resourceId,
    revisionId,
    resourceDigest: resource.digest,
    revisionRecordDigest: revision.digest,
    commitId,
  }
}

async function putCompatibilityRecord(
  service: Context['patentCase'],
  writer: CaseHostWriter,
  workspace: string,
  matterId: MatterId,
  body: unknown,
  options: { readonly requires?: readonly string[] } = {},
): Promise<Digest> {
  const started = await beginWrite(service, matterId, 'figure.compatibility.seed')
  const requirements = options.requires ?? [FIGURE_COMPATIBILITY_CAPABILITY]
  const written = await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: FIGURE_COMPATIBILITY_RECORD_TYPE,
    createdAt,
    producer: recordProducer(started.context),
    requires: [...requirements],
    body,
  }, { capabilities: [...requirements] })
  return publishCommit(
    service,
    writer,
    workspace,
    matterId,
    started.context,
    [],
    [written.digest],
    { capabilities: [...new Set([...(APPLICATION_CASE_READ_OPTIONS.capabilities ?? []), ...requirements])] },
  )
}

function compatibilityService(service: Context['patentCase'], workspace: string): FigureCompatibilityService {
  return new FigureCompatibilityService({ patentCase: service, workspaceRoot: workspace, producer })
}

describe('FigureCompatibilityService', () => {
  it('uses MatterId for new cases and replays without adding duplicate records', async () => {
    const { service, workspace, matterId } = await createCase()
    const compatibility = compatibilityService(service, workspace)
    const operationId = service.createId('operation')
    const recorded = await compatibility.ensureFigureCompatibility({ operationId, matterId })

    expect(recorded.status).toBe('recorded')
    expect(recorded.compatibility).toEqual({
      schemaVersion: 1,
      legacyCaseId: String(matterId),
      origin: 'matter-identity',
    })
    expect(recorded.commitId).toMatch(/^sha256:/u)

    const replayed = await compatibility.ensureFigureCompatibility({ operationId, matterId })
    expect(replayed).toEqual({ status: 'existing', compatibility: recorded.compatibility, commitId: recorded.commitId })

    const freshOperation = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
    })
    expect(freshOperation).toEqual({ status: 'existing', compatibility: recorded.compatibility })
    expect(await compatibility.readFigureCompatibility(matterId)).toEqual(recorded.compatibility)

    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const compatibilityRecords = projection.records.filter(state =>
      state.status === 'valid' && state.record.kind === FIGURE_COMPATIBILITY_RECORD_TYPE)
    expect(compatibilityRecords).toHaveLength(1)
    expect(projection.contents).toEqual([])
    expect(projection.resources).toEqual([])
  })

  it('records an explicit legacy artifact identity and refuses a different value', async () => {
    const { service, workspace, matterId } = await createCase()
    const compatibility = compatibilityService(service, workspace)
    const recorded = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
      legacyCaseId: 'artifact-case-01',
    })
    expect(recorded.compatibility).toEqual({
      schemaVersion: 1,
      legacyCaseId: 'artifact-case-01',
      origin: 'legacy-artifact',
    })

    const conflict = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
      legacyCaseId: 'artifact-case-02',
    }).catch((error: unknown) => error)
    expect(conflict).toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })
  })

  it('inherits one old shared projection without modifying it or assigning it to a new project', async () => {
    const { service, writer, workspace, matterId } = await createCase('adopted')
    const shared = await putSharedProjection(service, writer, workspace, matterId, { legacyCaseId: 'old-case-01' })
    const before = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const sharedBefore = before.resources.find(resource => String(resource.resourceId) === String(shared.resourceId))

    const compatibility = compatibilityService(service, workspace)
    const operationId = service.createId('operation')
    const recorded = await compatibility.ensureFigureCompatibility({ operationId, matterId })
    expect(recorded.compatibility).toEqual({
      schemaVersion: 1,
      legacyCaseId: 'old-case-01',
      origin: 'legacy-projection',
    })
    expect(recorded.commitId).toMatch(/^sha256:/u)

    const replay = await compatibility.ensureFigureCompatibility({ operationId, matterId })
    expect(replay).toEqual({ status: 'existing', compatibility: recorded.compatibility, commitId: recorded.commitId })
    const operationConflict = await compatibility.ensureFigureCompatibility({
      operationId,
      matterId,
      legacyCaseId: 'old-case-01',
    }).catch((error: unknown) => error)
    expect(operationConflict).toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const projects = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
    const project = await projects.createProject({
      operationId: service.createId('operation'),
      matterId,
      projectId: service.createId('project'),
      title: '旧案里的新申请项目',
      applicationType: 'invention',
    })
    const after = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const sharedAfter = after.resources.find(resource => String(resource.resourceId) === String(shared.resourceId))
    expect(sharedAfter).toEqual(sharedBefore)
    expect(sharedAfter?.scope).toBe('shared')
    expect(sharedAfter?.projectId).toBeUndefined()
    expect(after.resources.filter(resource => String(resource.projectId) === String(project.project.projectId))).toEqual([])
    expect(await projects.listProjects(matterId)).toEqual([project.project])
  })

  it('fails closed when a shared projection and the requested legacy identity differ', async () => {
    const { service, writer, workspace, matterId } = await createCase('adopted')
    await putSharedProjection(service, writer, workspace, matterId, { legacyCaseId: 'old-case-02' })
    const compatibility = compatibilityService(service, workspace)
    const conflict = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
      legacyCaseId: 'different-case',
    }).catch((error: unknown) => error)
    expect(conflict).toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })
    expect(await compatibility.readFigureCompatibility(matterId)).toBeUndefined()
  })

  it('fails closed when an existing compatibility record disagrees with a shared projection', async () => {
    const { service, writer, workspace, matterId } = await createCase('adopted')
    await putCompatibilityRecord(service, writer, workspace, matterId, {
      schemaVersion: 1,
      legacyCaseId: 'recorded-case',
      origin: 'legacy-artifact',
    } satisfies FigureCaseCompatibility)
    await putSharedProjection(service, writer, workspace, matterId, { legacyCaseId: 'projected-case' })
    const compatibility = compatibilityService(service, workspace)
    const conflict = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
    }).catch((error: unknown) => error)
    expect(conflict).toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })
  })

  it('fails closed for multiple compatibility records instead of selecting one', async () => {
    const different = await createCase('adopted')
    await putCompatibilityRecord(different.service, different.writer, different.workspace, different.matterId, {
      schemaVersion: 1,
      legacyCaseId: 'case-a',
      origin: 'legacy-artifact',
    })
    await putCompatibilityRecord(different.service, different.writer, different.workspace, different.matterId, {
      schemaVersion: 1,
      legacyCaseId: 'case-b',
      origin: 'legacy-artifact',
    })
    const differentError = await compatibilityService(different.service, different.workspace)
      .readFigureCompatibility(different.matterId)
      .catch((error: unknown) => error)
    expect(differentError).toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })

    const duplicate = await createCase('adopted')
    for (let index = 0; index < 2; index += 1) {
      await putCompatibilityRecord(duplicate.service, duplicate.writer, duplicate.workspace, duplicate.matterId, {
        schemaVersion: 1,
        legacyCaseId: 'case-a',
        origin: index === 0 ? 'legacy-artifact' : 'legacy-projection',
      })
    }
    const duplicateError = await compatibilityService(duplicate.service, duplicate.workspace)
      .readFigureCompatibility(duplicate.matterId)
      .catch((error: unknown) => error)
    expect(duplicateError).toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it.each([
    { name: 'invalid UTF-8', options: { bytes: new Uint8Array([0xff, 0xfe]) }, code: 'RECORD_INVALID' },
    { name: 'invalid JSON', options: { text: '{broken' }, code: 'RECORD_INVALID' },
    { name: 'non-object JSON', options: { text: '[]' }, code: 'RECORD_INVALID' },
    { name: 'object without legacyCaseId', options: { text: '{}' }, code: 'RECORD_INVALID' },
    { name: 'missing legacyCaseId', options: { text: '{"schemaVersion":1,"applicationType":"invention","figures":[],"artifacts":[],"sources":[]}' }, code: 'RECORD_INVALID' },
    { name: 'invalid legacyCaseId', options: { legacyCaseId: '../escape' }, code: 'RECORD_INVALID' },
    { name: 'waiting content', options: { content: 'waiting' as const }, code: 'CONTENT_WAITING' },
    { name: 'corrupt content', options: { content: 'corrupt' as const }, code: 'CONTENT_CORRUPT' },
    { name: 'no committed head', options: { includeCommit: false }, code: 'WORKSPACE_CONFLICT' },
    { name: 'missing revision', options: { includeRevision: false }, code: 'WORKSPACE_CONFLICT' },
    { name: 'unsupported projection capability', options: { requires: ['future.figure.projection.v9'] }, code: 'FORMAT_UNSUPPORTED' },
  ])('rejects a shared projection with $name', async ({ options, code }) => {
    const { service, writer, workspace, matterId } = await createCase('adopted')
    await putSharedProjection(service, writer, workspace, matterId, options)
    const error = await compatibilityService(service, workspace).ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
    }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code })
  })

  it('rejects multiple shared projections and malformed or unsupported compatibility records', async () => {
    const multiple = await createCase('adopted')
    await putSharedProjection(multiple.service, multiple.writer, multiple.workspace, multiple.matterId, { legacyCaseId: 'one' })
    await putSharedProjection(multiple.service, multiple.writer, multiple.workspace, multiple.matterId, { legacyCaseId: 'two' })
    const multipleError = await compatibilityService(multiple.service, multiple.workspace).ensureFigureCompatibility({
      operationId: multiple.service.createId('operation'),
      matterId: multiple.matterId,
    }).catch((error: unknown) => error)
    expect(multipleError).toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const malformed = await createCase('adopted')
    await putCompatibilityRecord(malformed.service, malformed.writer, malformed.workspace, malformed.matterId, {
      schemaVersion: 1,
      legacyCaseId: ' ',
      origin: 'legacy-artifact',
    })
    const malformedError = await compatibilityService(malformed.service, malformed.workspace)
      .readFigureCompatibility(malformed.matterId)
      .catch((error: unknown) => error)
    expect(malformedError).toMatchObject({ code: 'RECORD_INVALID' })

    const unsupported = await createCase('adopted')
    await putCompatibilityRecord(unsupported.service, unsupported.writer, unsupported.workspace, unsupported.matterId, {
      schemaVersion: 1,
      legacyCaseId: 'future-case',
      origin: 'legacy-artifact',
    }, { requires: ['future.compatibility.v9'] })
    const unsupportedError = await compatibilityService(unsupported.service, unsupported.workspace)
      .readFigureCompatibility(unsupported.matterId)
      .catch((error: unknown) => error)
    expect(unsupportedError).toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
  })

  it('validates constructor inputs and ignores invalid or unsupported unrelated records', async () => {
    const { service, workspace, matterId } = await createCase('adopted')
    expect(() => new FigureCompatibilityService({
      patentCase: service,
      workspaceRoot: ' ',
      producer,
    })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    for (const invalidProducer of [
      { ...producer, id: ' ' },
      { ...producer, version: ' ' },
      { ...producer, actorName: ' ' },
    ]) {
      expect(() => new FigureCompatibilityService({
        patentCase: service,
        workspaceRoot: workspace,
        producer: invalidProducer,
      })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }

    const unrelatedOperation = await beginWrite(service, matterId, 'case.revision.invalid')
    const unrelatedRecord = await writeRawRecord(workspace, matterId, {
      schemaVersion: 1,
      kind: 'case.revision',
    })
    await writeRawCommit(workspace, matterId, unrelatedOperation.context, [unrelatedRecord])
    expect(await compatibilityService(service, workspace).readFigureCompatibility(matterId)).toBeUndefined()

    const invalidCompatibility = await createCase('adopted')
    const invalidOperation = await beginWrite(
      invalidCompatibility.service,
      invalidCompatibility.matterId,
      'figure.compatibility.invalid',
    )
    const invalidRecord = await writeRawRecord(invalidCompatibility.workspace, invalidCompatibility.matterId, {
      schemaVersion: 1,
      kind: FIGURE_COMPATIBILITY_RECORD_TYPE,
    })
    await writeRawCommit(
      invalidCompatibility.workspace,
      invalidCompatibility.matterId,
      invalidOperation.context,
      [invalidRecord],
    )
    await expect(compatibilityService(invalidCompatibility.service, invalidCompatibility.workspace)
      .readFigureCompatibility(invalidCompatibility.matterId))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('ignores an uncommitted compatibility record until a commit publishes the identity', async () => {
    const { service, writer, workspace, matterId } = await createCase('adopted')
    const operation = await beginWrite(service, matterId, 'figure.compatibility.uncommitted')
    await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: FIGURE_COMPATIBILITY_RECORD_TYPE,
      createdAt,
      producer: recordProducer(operation.context),
      requires: [FIGURE_COMPATIBILITY_CAPABILITY],
      body: { schemaVersion: 1, legacyCaseId: 'uncommitted-case', origin: 'legacy-artifact' },
    }, APPLICATION_CASE_READ_OPTIONS)

    const compatibility = compatibilityService(service, workspace)
    expect(await compatibility.readFigureCompatibility(matterId)).toBeUndefined()
    const recorded = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
    })
    expect(recorded).toMatchObject({
      status: 'recorded',
      compatibility: { legacyCaseId: String(matterId), origin: 'matter-identity' },
    })
    expect(await compatibility.readFigureCompatibility(matterId)).toEqual(recorded.compatibility)
  })

  it('does not expose or replay a compatibility identity from a non-ready commit', async () => {
    const { service, workspace, matterId } = await createCase('adopted')
    const operation = await beginWrite(service, matterId, 'figure.compatibility.nonready')
    const operationId = service.createId('operation')
    const written = await writeRawRecord(workspace, matterId, {
      schemaVersion: 1,
      kind: FIGURE_COMPATIBILITY_RECORD_TYPE,
      createdAt,
      producer: recordProducer(operation.context),
      requires: [FIGURE_COMPATIBILITY_CAPABILITY],
      body: { schemaVersion: 1, legacyCaseId: 'waiting-case', origin: 'legacy-artifact' },
    })
    await writeRawCommit(
      workspace,
      matterId,
      operation.context,
      [written, canonicalDigest({ missing: true })],
      [],
      operationId,
    )
    const compatibility = compatibilityService(service, workspace)

    expect(await compatibility.readFigureCompatibility(matterId)).toBeUndefined()
    await expect(compatibility.ensureFigureCompatibility({ operationId, matterId }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('rejects an operation id already bound to a different published commit', async () => {
    const { service, workspace, matterId } = await createCase()
    const compatibility = compatibilityService(service, workspace)
    const recorded = await compatibility.ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
    })
    const foreignOperationId = service.createId('operation')
    const producerOperation = await beginWrite(service, matterId, 'figure.compatibility.producer')
    await writeRawCommit(
      workspace,
      matterId,
      producerOperation.context,
      [canonicalDigest({ foreign: true })],
      [recorded.commitId as Digest],
      foreignOperationId,
    )

    await expect(compatibility.ensureFigureCompatibility({
      operationId: foreignOperationId,
      matterId,
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    expect(await compatibility.readFigureCompatibility(matterId)).toEqual(recorded.compatibility)
  })

  it('ignores revisions that belong to other resources while diagnosing a headless shared projection', async () => {
    const { service, writer, workspace, matterId } = await createCase('adopted')
    await putSharedProjection(service, writer, workspace, matterId, {
      legacyCaseId: 'headless-case',
      includeCommit: false,
    })
    const operation = await beginWrite(service, matterId, 'case.revision.unrelated')
    await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        revisionId: service.createId('revision'),
        resourceId: service.createId('resource'),
        parentRevisionIds: [],
        snapshotDigest: contentDigest(new TextEncoder().encode('unrelated')),
        mediaType: 'application/json',
        byteLength: 9,
        domainRecordIds: [],
      },
    })
    await expect(compatibilityService(service, workspace).ensureFigureCompatibility({
      operationId: service.createId('operation'),
      matterId,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('reports explicitly cleared projection content and a missing record behind a committed operation', async () => {
    const cleared = await createCase('adopted')
    const shared = await putSharedProjection(cleared.service, cleared.writer, cleared.workspace, cleared.matterId, {
      legacyCaseId: 'cleared-case',
    })
    const projection = await cleared.service.readCaseProjection(
      cleared.workspace,
      cleared.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const resource = projection.resources.find(item => String(item.resourceId) === String(shared.resourceId))
    const snapshotDigest = resource?.heads[0]?.snapshotDigest
    if (snapshotDigest === undefined) throw new Error('shared fixture must expose one projection digest')
    const clear = await beginWrite(cleared.service, cleared.matterId, 'case.clear')
    await cleared.service.clearCaseObjects(clear.context, cleared.workspace, {
      clearingId: `clearing_${'a'.repeat(32)}`,
      objectDigests: [snapshotDigest],
      reason: 'verify compatibility refusal after explicit clearing',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(compatibilityService(cleared.service, cleared.workspace).ensureFigureCompatibility({
      operationId: cleared.service.createId('operation'),
      matterId: cleared.matterId,
    })).rejects.toMatchObject({ code: 'CONTENT_CLEARED' })

    const missing = await createCase('adopted')
    const missingService = compatibilityService(missing.service, missing.workspace)
    const operationId = missing.service.createId('operation')
    await missingService.ensureFigureCompatibility({ operationId, matterId: missing.matterId })
    const recorded = await missing.service.readCaseProjection(
      missing.workspace,
      missing.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const record = recorded.records.find(state =>
      state.status === 'valid' && state.record.kind === FIGURE_COMPATIBILITY_RECORD_TYPE)
    if (record === undefined) throw new Error('compatibility fixture must contain its record')
    await rm(join(
      missing.workspace,
      '_patent-case',
      'packages',
      String(missing.matterId),
      'records',
      FIGURE_COMPATIBILITY_RECORD_TYPE,
      `${record.id.slice('sha256:'.length)}.json`,
    ))
    await expect(missingService.ensureFigureCompatibility({ operationId, matterId: missing.matterId }))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('checks artifact case ids against the recorded compatibility identity', () => {
    const compatibility: FigureCaseCompatibility = {
      schemaVersion: 1,
      legacyCaseId: 'case-01',
      origin: 'legacy-artifact',
    }
    expect(() => { assertCompatibleCaseId(compatibility, 'case-01') }).not.toThrow()
    expect(() => { assertCompatibleCaseId(compatibility, 'case-02') }).toThrow(expect.objectContaining({
      code: 'LEGACY_CASE_ID_CONFLICT',
    }))
  })

  it('rejects restriction or compatibility changes observed inside the case transaction', async () => {
    const restrictionCase = await createCase()
    const restricted = compatibilityService(restrictionCase.service, restrictionCase.workspace)
    const realRestrictionRead = restrictionCase.service.readCaseProjection.bind(restrictionCase.service)
    let restrictionReads = 0
    const restrictionSpy = vi.spyOn(restrictionCase.service, 'readCaseProjection')
      .mockImplementation(async (...args) => {
        restrictionReads += 1
        const projection = await realRestrictionRead(...args)
        return restrictionReads === 2 ? { ...projection, restrictionGeneration: 1 } : projection
      })
    try {
      await expect(restricted.ensureFigureCompatibility({
        operationId: restrictionCase.service.createId('operation'),
        matterId: restrictionCase.matterId,
      })).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    } finally {
      restrictionSpy.mockRestore()
    }

    const source = await createCase()
    const foreign = await compatibilityService(source.service, source.workspace).ensureFigureCompatibility({
      operationId: source.service.createId('operation'),
      matterId: source.matterId,
      legacyCaseId: 'foreign-case',
    })
    expect(foreign.compatibility.legacyCaseId).toBe('foreign-case')
    const sourceProjection = await source.service.readCaseProjection(
      source.workspace,
      source.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const target = await createCase()
    const targetService = compatibilityService(target.service, target.workspace)
    const realTargetRead = target.service.readCaseProjection.bind(target.service)
    let targetReads = 0
    const targetSpy = vi.spyOn(target.service, 'readCaseProjection').mockImplementation(async (...args) => {
      targetReads += 1
      const projection = await realTargetRead(...args)
      return targetReads === 2 ? sourceProjection : projection
    })
    try {
      await expect(targetService.ensureFigureCompatibility({
        operationId: target.service.createId('operation'),
        matterId: target.matterId,
      })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    } finally {
      targetSpy.mockRestore()
    }
  })

})
