import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import PatentCase from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  type ActorId,
  type DeviceId,
  type Digest,
  type MatterId,
  type OperationId,
  type RecordProducer,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case/protocol'
import {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  APPLICATION_PROJECT_CAPABILITY,
} from '@deepseek-ai/dsh-patent-core'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import { APPLICATION_CASE_READ_OPTIONS, linearCaseCommitHeads } from '../src/application/managed-records.ts'
import {
  ApplicationDraftSnapshotService,
  type DraftFileOperations,
  type DraftFileStats,
} from '../src/application/draft-service.ts'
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

async function put(root: string, relativePath: string, content: string | Uint8Array): Promise<string> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}

async function createCase() {
  const workspace = await temporary('dsh-draft-workspace-')
  const deviceRoot = await temporary('dsh-draft-device-')
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  const service = context.patentCase
  const writer = createCaseHostWriter(service)
  const matterId = service.createId('matter')
  const operationId = service.createId('operation')
  const started = await service.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ operationId }),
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
    createdAt,
    producer: producerRecord,
    body: { matterId, source: { kind: 'new' }, operationId },
  })
  const projectService = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
  const project = await projectService.createProject({
    operationId: service.createId('operation'),
    matterId,
    projectId: service.createId('project'),
    title: '弹簧限位装置申请',
    applicationType: 'invention',
  })
  return { context, service, writer, workspace, matterId, projectId: project.project.projectId, projectService }
}

async function snapshotService(service: Context['patentCase'], workspace: string) {
  return new ApplicationDraftSnapshotService({ patentCase: service, workspaceRoot: workspace, producer })
}

function derivedId(kind: 'resource' | 'revision', seed: string): string {
  return `${kind}_${createHash('sha256').update(seed).digest('hex').slice(0, 32)}`
}

function draftIds(projectId: string, operationId: string, role: 'claims' | 'specification' | 'abstract') {
  return {
    resourceId: derivedId('resource', `patent.application.draft.resource\0${projectId}\0${role}`) as ResourceId,
    revisionId: derivedId('revision', `patent.application.draft.revision\0${operationId}\0${role}`) as RevisionId,
  }
}

async function beginDraftOperation(
  service: Context['patentCase'],
  matterId: MatterId,
) {
  const operationId = service.createId('operation')
  return service.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ operationId, purpose: 'draft-fixture' }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'draft.fixture',
  })
}

function recordProducer(context: {
  readonly principal: { readonly actorId: ActorId; readonly deviceId: DeviceId }
}): RecordProducer {
  return {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

async function writeRawCommit(
  workspace: string,
  matterId: MatterId,
  operationId: OperationId,
  parentCommitIds: readonly Digest[],
  revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[],
  recordRefs: readonly Digest[],
  producerRecord: RecordProducer,
  commitCreatedAt = '2026-12-21T09:00:00.000Z',
): Promise<Digest> {
  const record = {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt: commitCreatedAt,
    producer: producerRecord,
    body: {
      operationId,
      parentCommitIds,
      revisions,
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

function draftFileStats(options: {
  readonly file?: boolean
  readonly directory?: boolean
  readonly symbolicLink?: boolean
  readonly dev?: number
  readonly ino?: number
  readonly size?: number
} = {}): DraftFileStats {
  return {
    dev: options.dev ?? 1,
    ino: options.ino ?? 1,
    ...(options.size === undefined ? {} : { size: options.size }),
    isFile: () => options.file ?? true,
    isDirectory: () => options.directory ?? false,
    isSymbolicLink: () => options.symbolicLink ?? false,
  }
}

interface DraftReadFailureScenario {
  readonly name: string
  readonly openCode?: string
  readonly openMessage?: string
  readonly afterCanonical?: string
  readonly pathStats?: DraftFileStats
  readonly handleStats?: DraftFileStats
  readonly readBytes?: Uint8Array
  readonly afterError?: boolean
  readonly expected: { readonly code?: string; readonly message?: string }
}

const draftReadFailureScenarios: readonly DraftReadFailureScenario[] = [
  { name: 'a canonical path change', afterCanonical: '/outside/file.txt', expected: { code: 'POLICY_DENIED' } },
  { name: 'a final path becoming a symlink', pathStats: draftFileStats({ symbolicLink: true }), expected: { code: 'POLICY_DENIED' } },
  { name: 'a changed device identity', pathStats: draftFileStats({ dev: 2 }), expected: { code: 'POLICY_DENIED' } },
  { name: 'a changed inode', pathStats: draftFileStats({ ino: 2 }), expected: { code: 'POLICY_DENIED' } },
  { name: 'a non-regular opened descriptor', handleStats: draftFileStats({ file: false }), expected: { code: 'RECORD_INVALID' } },
  { name: 'an oversized opened descriptor', handleStats: draftFileStats({ size: 16 * 1024 * 1024 + 1 }), expected: { code: 'RECORD_INVALID' } },
  { name: 'content that grew beyond the size limit after open', readBytes: new Uint8Array(16 * 1024 * 1024 + 1), expected: { code: 'RECORD_INVALID' } },
  { name: 'a failed post-open lookup', afterError: true, expected: { code: 'POLICY_DENIED' } },
  { name: 'a symlink swap before open', openCode: 'ELOOP', expected: { code: 'POLICY_DENIED' } },
  { name: 'a non-directory component before open', openCode: 'ENOTDIR', expected: { code: 'POLICY_DENIED' } },
  { name: 'a file removed before open', openCode: 'ENOENT', expected: { code: 'REFERENCE_MISSING' } },
  { name: 'an unexpected open failure', openMessage: 'io failure', expected: { message: 'io failure' } },
]

describe('ApplicationDraftSnapshotService', () => {
  it('snapshots workspace drafts into project resources and replays the same operation', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const claims = '# 权利要求书\n\n1. 一种限位装置。\n'
    const specification = '说明书正文\n'
    await put(workspace, '04-撰写/权利要求书.md', claims)
    await put(workspace, '04-撰写/说明书.txt', specification)
    const drafts = await snapshotService(service, workspace)
    const operationId = service.createId('operation')
    const request = {
      operationId,
      matterId,
      projectId,
      files: [
        { role: 'claims' as const, relativePath: '04-撰写/权利要求书.md' },
        { role: 'specification' as const, relativePath: '04-撰写/说明书.txt' },
      ],
    }

    const recorded = await drafts.snapshotFromWorkspace(request)
    expect(recorded.status).toBe('recorded')
    expect(recorded.drafts.map(draft => draft.role)).toEqual(['claims', 'specification'])
    expect(recorded.drafts[0]?.snapshotDigest).toBe(contentDigest(Buffer.from(claims)))
    expect(recorded.drafts[1]?.snapshotDigest).toBe(contentDigest(Buffer.from(specification)))

    const projection = await service.readCaseProjection(workspace, matterId, {
      capabilities: [APPLICATION_PROJECT_CAPABILITY],
    })
    expect(projection.resources.filter(resource => resource.projectId === projectId)).toHaveLength(2)
    const claimsDraft = recorded.drafts[0]!
    const read = await service.readCaseRevision(
      workspace,
      matterId,
      claimsDraft.resourceId,
      claimsDraft.revisionId,
      { capabilities: [APPLICATION_PROJECT_CAPABILITY] },
    )
    expect(Buffer.from(read.bytes).toString('utf8')).toBe(claims)

    const replayed = await drafts.snapshotFromWorkspace(request)
    expect(replayed).toMatchObject({ status: 'replayed', commitId: recorded.commitId, drafts: recorded.drafts })

    await put(workspace, '04-撰写/权利要求书.md', '# 权利要求书\n\n1. 修改后的装置。\n')
    const conflict = await drafts.snapshotFromWorkspace(request).catch((error: unknown) => error)
    expect(conflict).toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const next = await drafts.snapshotFromWorkspace({ ...request, operationId: service.createId('operation') })
    expect(next.status).toBe('recorded')
    expect(next.drafts[0]?.revisionId).not.toBe(claimsDraft.revisionId)
    const nextProjection = await service.readCaseProjection(workspace, matterId, {
      capabilities: [APPLICATION_PROJECT_CAPABILITY],
    })
    const nextRevision = nextProjection.records.find(state => state.status === 'valid'
      && state.record.kind === 'case.revision'
      && state.record.body.revisionId === next.drafts[0]?.revisionId)
    const parentRevisionIds = nextRevision?.status === 'valid' && nextRevision.record.kind === 'case.revision'
      ? nextRevision.record.body.parentRevisionIds
      : undefined
    expect(parentRevisionIds).toEqual([claimsDraft.revisionId])
  })

  it('imports host-selected files only after exact digest verification', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const outside = await temporary('dsh-draft-import-')
    const abstractText = '摘要正文\n'
    const path = await put(outside, '摘要.txt', abstractText)
    const drafts = await snapshotService(service, workspace)
    const operationId = service.createId('operation')
    const importRef = {
      role: 'abstract' as const,
      path,
      expectedDigest: contentDigest(Buffer.from(abstractText)),
      mediaType: 'text/plain' as const,
    }
    const result = await drafts.snapshotFromImportRefs({ operationId, matterId, projectId, imports: [importRef] })
    expect(result).toMatchObject({ status: 'recorded', drafts: [{ role: 'abstract', bytes: Buffer.byteLength(abstractText) }] })

    const badDigest = await drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [{ ...importRef, expectedDigest: `sha256:${'f'.repeat(64)}` as Digest }],
    }).catch((error: unknown) => error)
    expect(badDigest).toMatchObject({ code: 'DIGEST_MISMATCH' })

    const relative = await drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [{ ...importRef, path: '摘要.txt' }],
    }).catch((error: unknown) => error)
    expect(relative).toMatchObject({ code: 'POLICY_DENIED' })

    const internal = await drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [{ ...importRef, path: join(workspace, '_patent-case', '摘要.txt') }],
    }).catch((error: unknown) => error)
    expect(internal).toMatchObject({ code: 'POLICY_DENIED' })

    if (process.platform !== 'win32') {
      const link = join(outside, '摘要-link.txt')
      await symlink(path, link)
      const linked = await drafts.snapshotFromImportRefs({
        operationId: service.createId('operation'),
        matterId,
        projectId,
        imports: [{ ...importRef, path: link }],
      }).catch((error: unknown) => error)
      expect(linked).toMatchObject({ code: 'POLICY_DENIED' })
    }
  })

  it('rejects unsafe, unsupported, empty, and unregistered inputs', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const base = { matterId, projectId }
    const invalidPath = async (relativePath: string, role: 'claims' | 'specification' | 'abstract' = 'claims') =>
      drafts.snapshotFromWorkspace({
        ...base,
        operationId: service.createId('operation'),
        files: [{ role, relativePath }],
      }).catch((error: unknown) => error)

    await put(workspace, '04-撰写/valid.md', '有效文稿')
    expect(await invalidPath(join(workspace, '04-撰写/valid.md'))).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await invalidPath('../outside.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await invalidPath('04-撰写/C:../draft.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await invalidPath('_patent-case/packages/x.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await invalidPath('04-撰写/valid.docx')).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await invalidPath('04-撰写/missing.md')).toMatchObject({ code: 'REFERENCE_MISSING' })
    await put(workspace, '04-撰写/empty.txt', '')
    expect(await invalidPath('04-撰写/empty.txt')).toMatchObject({ code: 'RECORD_INVALID' })
    await put(workspace, '04-撰写/bad.txt', new Uint8Array([0xff, 0xfe]))
    expect(await invalidPath('04-撰写/bad.txt')).toMatchObject({ code: 'RECORD_INVALID' })
    if (process.platform !== 'win32') {
      await symlink(join(workspace, '04-撰写/valid.md'), join(workspace, '04-撰写/link.md'))
      expect(await invalidPath('04-撰写/link.md')).toMatchObject({ code: 'POLICY_DENIED' })
    }

    const duplicate = await drafts.snapshotFromWorkspace({
      ...base,
      operationId: service.createId('operation'),
      files: [
        { role: 'claims', relativePath: '04-撰写/valid.md' },
        { role: 'claims', relativePath: '04-撰写/valid.md' },
      ],
    }).catch((error: unknown) => error)
    expect(duplicate).toMatchObject({ code: 'RECORD_INVALID' })

    const unknownProject = await drafts.snapshotFromWorkspace({
      ...base,
      projectId: service.createId('project'),
      operationId: service.createId('operation'),
      files: [{ role: 'claims', relativePath: '04-撰写/valid.md' }],
    }).catch((error: unknown) => error)
    expect(unknownProject).toMatchObject({ code: 'REFERENCE_MISSING' })
    expect(await readFile(join(workspace, '04-撰写/valid.md'), 'utf8')).toBe('有效文稿')
  })

  it('validates constructor options, producers, and empty snapshot requests', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    expect(() => new ApplicationDraftSnapshotService({
      patentCase: service,
      workspaceRoot: 'relative-workspace',
      producer,
    })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    for (const invalidProducer of [
      { ...producer, id: ' ' },
      { ...producer, version: ' ' },
      { ...producer, actorName: ' ' },
    ]) {
      expect(() => new ApplicationDraftSnapshotService({
        patentCase: service,
        workspaceRoot: workspace,
        producer: invalidProducer,
      })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }

    const drafts = await snapshotService(service, workspace)
    await expect(drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await put(workspace, '04-撰写/valid.md', '有效文稿')
    await expect(drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: Array.from({ length: 4 }, () => ({
        role: 'claims' as const,
        relativePath: '04-撰写/valid.md',
      })),
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: Array.from({ length: 4 }, () => ({
        role: 'abstract' as const,
        path: join(workspace, '04-撰写/valid.md'),
        expectedDigest: contentDigest(Buffer.from('有效文稿')),
        mediaType: 'text/plain' as const,
      })),
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects malformed workspace paths, unsupported roles, and non-file targets', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const rejectPath = (relativePath: string, role: 'claims' | 'specification' | 'abstract' = 'claims') =>
      drafts.snapshotFromWorkspace({
        operationId: service.createId('operation'),
        matterId,
        projectId,
        files: [{ role, relativePath }],
      }).catch((error: unknown) => error)

    await put(workspace, '04-撰写/valid.md', '有效文稿')
    await put(workspace, '04-撰写/摘要.markdown', '摘要文稿')
    await mkdir(join(workspace, '04-撰写/nested.md'), { recursive: true })
    expect(await rejectPath('')).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectPath(' 04-撰写/valid.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectPath('04-撰写/valid\0.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectPath('./04-撰写/valid.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectPath('04-撰写//valid.md')).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectPath('04-撰写/valid.md/child.md')).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectPath('04-撰写/nested.md')).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectPath('04-撰写/摘要.markdown', 'unknown' as 'claims')).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectPath('04-撰写/摘要.markdown', 1 as never)).toMatchObject({ code: 'RECORD_INVALID' })

    const recorded = await drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [{ role: 'abstract', relativePath: '04-撰写/摘要.markdown' }],
    })
    expect(recorded.drafts[0]?.mediaType).toBe('text/markdown')
  })

  it('rejects malformed authorized import references before reading files', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const outside = await temporary('dsh-draft-import-invalid-')
    const path = await put(outside, '摘要.txt', '摘要')
    const drafts = await snapshotService(service, workspace)
    const valid = {
      role: 'abstract' as const,
      path,
      expectedDigest: contentDigest(Buffer.from('摘要')),
      mediaType: 'text/plain' as const,
    }
    const rejectImport = (override: Record<string, unknown>) => drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [{ ...valid, ...override }],
    }).catch((error: unknown) => error)

    expect(await rejectImport({ role: 'unknown' })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ role: 1 })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ path: 'relative.txt' })).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectImport({ path: `${path}\0` })).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectImport({ path: `${path} ` })).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectImport({ path: `${outside}/./摘要.txt` })).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectImport({ path: `${outside}/../摘要.txt` })).toMatchObject({ code: 'POLICY_DENIED' })
    expect(await rejectImport({ mediaType: 'text/html' })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ mediaType: 1 })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ expectedDigest: 1 })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ expectedDigest: 'sha256:bad' })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ path: join(outside, 'missing.txt') })).toMatchObject({ code: 'REFERENCE_MISSING' })
    expect(await rejectImport({ path: outside })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(await rejectImport({ path: join(path, 'child.txt') })).toMatchObject({ code: 'POLICY_DENIED' })
  })

  it('rejects two project-scoped draft resources for the same role', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    await put(workspace, '04-撰写/claims.md', '权利要求正文')
    for (let index = 0; index < 2; index += 1) {
      const operation = await beginDraftOperation(service, matterId)
      await writer.putCaseRecord(operation.context, workspace, {
        schemaVersion: 1,
        kind: 'case.resource',
        createdAt,
        producer: recordProducer(operation.context),
        body: {
          resourceId: service.createId('resource'),
          scope: 'project',
          projectId,
          domainType: APPLICATION_DRAFT_DOMAIN_TYPES.claims,
          operationId: operation.context.operationId,
        },
      }, APPLICATION_CASE_READ_OPTIONS)
    }
    await expect(drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('reuses an interrupted resource and revision write before publishing its commit', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const content = '权利要求正文\n'
    const bytes = new Uint8Array(Buffer.from(content))
    await put(workspace, '04-撰写/claims.md', bytes)
    const operationId = service.createId('operation')
    const ids = draftIds(String(projectId), String(operationId), 'claims')
    const operation = await beginDraftOperation(service, matterId)
    const stored = await writer.putCaseObject(operation.context, workspace, bytes)
    await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        resourceId: ids.resourceId,
        scope: 'project',
        projectId,
        domainType: APPLICATION_DRAFT_DOMAIN_TYPES.claims,
        operationId: operation.context.operationId,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        revisionId: ids.revisionId,
        resourceId: ids.resourceId,
        parentRevisionIds: [],
        snapshotDigest: stored.digest,
        mediaType: 'text/markdown',
        byteLength: bytes.byteLength,
        domainRecordIds: [],
      },
    }, APPLICATION_CASE_READ_OPTIONS)

    const recorded = await drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })
    expect(recorded.status).toBe('recorded')
    const projection = await service.readCaseProjection(
      workspace,
      matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    expect(projection.resources.filter(resource =>
      resource.projectId === projectId && resource.domainType === APPLICATION_DRAFT_DOMAIN_TYPES.claims)).toHaveLength(1)
    expect(projection.records.filter(state =>
      state.status === 'valid'
      && state.record.kind === 'case.revision'
      && state.record.body.revisionId === ids.revisionId)).toHaveLength(1)
  })

  it('rejects a corrupted pre-existing revision byte length for the same operation', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const bytes = new Uint8Array(Buffer.from('权利要求正文'))
    await put(workspace, '04-撰写/claims.md', bytes)
    const operationId = service.createId('operation')
    const ids = draftIds(String(projectId), String(operationId), 'claims')
    const operation = await beginDraftOperation(service, matterId)
    await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        revisionId: ids.revisionId,
        resourceId: ids.resourceId,
        parentRevisionIds: [],
        snapshotDigest: contentDigest(bytes),
        mediaType: 'text/markdown',
        byteLength: bytes.byteLength + 1,
        domainRecordIds: [],
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('rejects replay mismatches across resources, media types, roles, and missing revisions', async () => {
    const { service, workspace, matterId, projectId, projectService } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const claims = '权利要求正文'
    const specification = '说明书正文'
    await put(workspace, '04-撰写/claims.md', claims)
    await put(workspace, '04-撰写/claims.txt', claims)
    await put(workspace, '04-撰写/spec.txt', specification)
    const operationId = service.createId('operation')
    const request = {
      operationId,
      matterId,
      projectId,
      files: [
        { role: 'claims' as const, relativePath: '04-撰写/claims.md' },
        { role: 'specification' as const, relativePath: '04-撰写/spec.txt' },
      ],
    }
    await drafts.snapshotFromWorkspace(request)

    expect(await drafts.snapshotFromWorkspace({
      ...request,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.txt' }],
    }).catch((error: unknown) => error)).toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    expect(await drafts.snapshotFromWorkspace({
      ...request,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    }).catch((error: unknown) => error)).toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const secondProject = await projectService.createProject({
      operationId: service.createId('operation'),
      matterId,
      projectId: service.createId('project'),
      title: '第二项目',
      applicationType: 'utility_model',
    })
    expect(await drafts.snapshotFromWorkspace({
      ...request,
      projectId: secondProject.project.projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    }).catch((error: unknown) => error)).toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const missingRevision = await createCase()
    const missingDrafts = await snapshotService(missingRevision.service, missingRevision.workspace)
    await put(missingRevision.workspace, '04-撰写/claims.md', claims)
    const missingRequest = {
      operationId: missingRevision.service.createId('operation'),
      matterId: missingRevision.matterId,
      projectId: missingRevision.projectId,
      files: [{ role: 'claims' as const, relativePath: '04-撰写/claims.md' }],
    }
    await missingDrafts.snapshotFromWorkspace(missingRequest)
    const projection = await missingRevision.service.readCaseProjection(
      missingRevision.workspace,
      missingRevision.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const revisionRecord = projection.records.find(state =>
      state.status === 'valid' && state.record.kind === 'case.revision')
    if (revisionRecord === undefined) throw new Error('draft fixture must contain a revision record')
    await rm(join(
      missingRevision.workspace,
      '_patent-case',
      'packages',
      String(missingRevision.matterId),
      'records',
      'case.revision',
      `${revisionRecord.id.slice('sha256:'.length)}.json`,
    ))
    expect(await missingDrafts.snapshotFromWorkspace(missingRequest).catch((error: unknown) => error))
      .toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('rejects duplicate commits for one snapshot operation', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    await put(workspace, '04-撰写/claims.md', '权利要求正文')
    const operationId = service.createId('operation')
    await drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const original = projection.records.find(state => state.status === 'valid'
      && state.record.kind === 'case.commit'
      && state.record.body.operationId === operationId)
    if (original === undefined || original.status !== 'valid' || original.record.kind !== 'case.commit') {
      throw new Error('draft fixture must contain its commit')
    }
    await writeRawCommit(
      workspace,
      matterId,
      operationId,
      original.record.body.parentCommitIds,
      original.record.body.revisions,
      original.record.body.recordRefs,
      original.record.producer,
      '2026-12-21T09:00:01.000Z',
    )

    await expect(drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('rejects a draft snapshot when the restriction generation changes inside the transaction', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    await put(workspace, '04-撰写/claims.md', '权利要求正文')
    const drafts = await snapshotService(service, workspace)
    const realRead = service.readCaseProjection.bind(service)
    let reads = 0
    const spy = vi.spyOn(service, 'readCaseProjection').mockImplementation(async (...args) => {
      reads += 1
      const projection = await realRead(...args)
      return reads === 3 ? { ...projection, restrictionGeneration: 1 } : projection
    })
    try {
      await expect(drafts.snapshotFromWorkspace({
        operationId: service.createId('operation'),
        matterId,
        projectId,
        files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
      })).rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    } finally {
      spy.mockRestore()
    }
  })

  it('rejects a matching-intent snapshot commit with another revision set or record references', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const bytes = new Uint8Array(Buffer.from('权利要求正文'))
    await put(workspace, '04-撰写/claims.md', bytes)
    const requestDigest = canonicalDigest({
      schemaVersion: 1,
      kind: 'patent.application.draft.snapshot',
      matterId,
      projectId,
      files: [{
        role: 'claims',
        snapshotDigest: contentDigest(bytes),
        mediaType: 'text/markdown',
        bytes: bytes.byteLength,
      }],
    })
    const startSnapshot = (operationId: OperationId, resourceId: ResourceId) => service.beginOperation({
      operationId,
      requestDigest,
      matterId,
      projectId,
      baseRevisions: [{ resourceId, revisionId: null }],
      restrictionGeneration: 0,
      action: 'application.draft.snapshot',
    })
    const request = (operationId: OperationId) => ({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims' as const, relativePath: '04-撰写/claims.md' }],
    })

    const mismatchedOperation = service.createId('operation')
    const mismatchedIds = draftIds(String(projectId), String(mismatchedOperation), 'claims')
    const mismatchedStart = await startSnapshot(mismatchedOperation, mismatchedIds.resourceId)
    await writeRawCommit(
      workspace,
      matterId,
      mismatchedOperation,
      [],
      [{ resourceId: mismatchedIds.resourceId, revisionId: service.createId('revision') }],
      [],
      recordProducer(mismatchedStart.context),
    )
    await expect(drafts.snapshotFromWorkspace(request(mismatchedOperation)))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const refsOperation = service.createId('operation')
    const refsIds = draftIds(String(projectId), String(refsOperation), 'claims')
    const refsStart = await startSnapshot(refsOperation, refsIds.resourceId)
    await writer.putCaseObject(refsStart.context, workspace, bytes)
    await writer.putCaseRecord(refsStart.context, workspace, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt,
      producer: recordProducer(refsStart.context),
      body: {
        resourceId: refsIds.resourceId,
        scope: 'project',
        projectId,
        domainType: APPLICATION_DRAFT_DOMAIN_TYPES.claims,
        operationId: refsOperation,
      },
    })
    await writer.putCaseRecord(refsStart.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(refsStart.context),
      body: {
        revisionId: refsIds.revisionId,
        resourceId: refsIds.resourceId,
        parentRevisionIds: [],
        snapshotDigest: contentDigest(bytes),
        mediaType: 'text/markdown',
        byteLength: bytes.byteLength,
        domainRecordIds: [],
      },
    })
    await writeRawCommit(
      workspace,
      matterId,
      refsOperation,
      [],
      [{ resourceId: refsIds.resourceId, revisionId: refsIds.revisionId }],
      [],
      recordProducer(refsStart.context),
    )
    await expect(drafts.snapshotFromWorkspace(request(refsOperation)))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('fails closed when a snapshot operation is claimed by a non-ready commit', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    await put(workspace, '04-撰写/claims.md', '权利要求正文')
    const operationId = service.createId('operation')
    const ids = draftIds(String(projectId), String(operationId), 'claims')
    const fixture = await beginDraftOperation(service, matterId)
    await writeRawCommit(
      workspace,
      matterId,
      operationId,
      [],
      [{ resourceId: ids.resourceId, revisionId: ids.revisionId }],
      [canonicalDigest({ missing: true })],
      recordProducer(fixture.context),
    )

    await expect(drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('rejects a ready snapshot commit that omits its resource or revision records', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    const bytes = new Uint8Array(Buffer.from('权利要求正文'))
    await put(workspace, '04-撰写/claims.md', bytes)
    const operationId = service.createId('operation')
    const ids = draftIds(String(projectId), String(operationId), 'claims')
    const started = await service.beginOperation({
      operationId,
      requestDigest: canonicalDigest({ operationId, fixture: 'draft-ready-commit' }),
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'draft.fixture',
    })
    await writer.putCaseObject(started.context, workspace, bytes)
    await writer.putCaseRecord(started.context, workspace, {
      schemaVersion: 1,
      kind: 'case.resource',
      createdAt,
      producer: recordProducer(started.context),
      body: {
        resourceId: ids.resourceId,
        scope: 'project',
        projectId,
        domainType: APPLICATION_DRAFT_DOMAIN_TYPES.claims,
        operationId,
      },
    })
    await writer.putCaseRecord(started.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(started.context),
      body: {
        revisionId: ids.revisionId,
        resourceId: ids.resourceId,
        parentRevisionIds: [],
        snapshotDigest: contentDigest(bytes),
        mediaType: 'text/markdown',
        byteLength: bytes.byteLength,
        domainRecordIds: [],
      },
    })
    await writeRawCommit(
      workspace,
      matterId,
      operationId,
      [],
      [{ resourceId: ids.resourceId, revisionId: ids.revisionId }],
      [],
      recordProducer(started.context),
    )

    await expect(drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('rejects a same-sized committed role set that lacks the planned revision', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    await put(workspace, '04-撰写/claims.md', '权利要求正文')
    await put(workspace, '04-撰写/spec.txt', '说明书正文')
    const operationId = service.createId('operation')
    await drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })
    const specBytes = new Uint8Array(Buffer.from('说明书正文'))
    const ids = draftIds(String(projectId), String(operationId), 'specification')
    const operation = await beginDraftOperation(service, matterId)
    await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        revisionId: ids.revisionId,
        resourceId: ids.resourceId,
        parentRevisionIds: [],
        snapshotDigest: contentDigest(specBytes),
        mediaType: 'text/plain',
        byteLength: specBytes.byteLength,
        domainRecordIds: [],
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(drafts.snapshotFromWorkspace({
      operationId,
      matterId,
      projectId,
      files: [{ role: 'specification', relativePath: '04-撰写/spec.txt' }],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  })

  it('fails closed when a draft resource has divergent current heads', async () => {
    const { service, writer, workspace, matterId, projectId } = await createCase()
    const drafts = await snapshotService(service, workspace)
    await put(workspace, '04-撰写/claims.md', '第一版权利要求')
    const recorded = await drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })
    const resourceId = recorded.drafts[0]?.resourceId
    if (resourceId === undefined) throw new Error('draft fixture must contain its claims resource')
    const projection = await service.readCaseProjection(
      workspace,
      matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const operation = await beginDraftOperation(service, matterId)
    const bytes = new Uint8Array(Buffer.from('并行权利要求'))
    const stored = await writer.putCaseObject(operation.context, workspace, bytes)
    const revisionId = service.createId('revision')
    const revision = await writer.putCaseRecord(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.revision',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        revisionId,
        resourceId,
        parentRevisionIds: [],
        snapshotDigest: stored.digest,
        mediaType: 'text/markdown',
        byteLength: bytes.byteLength,
        domainRecordIds: [],
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await writer.publishCaseCommit(operation.context, workspace, {
      schemaVersion: 1,
      kind: 'case.commit',
      createdAt,
      producer: recordProducer(operation.context),
      body: {
        operationId: operation.context.operationId,
        parentCommitIds: [...linearCaseCommitHeads(projection)],
        revisions: [{ resourceId, revisionId }],
        recordRefs: [revision.digest],
        restrictionGeneration: projection.restrictionGeneration,
      },
    }, APPLICATION_CASE_READ_OPTIONS)

    await expect(drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: '04-撰写/claims.md' }],
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('rejects a workspace directory swapped after component checks', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    let realpathCalls = 0
    const fileOperations: DraftFileOperations = {
      lstat: async path => path.endsWith('claims.md')
        ? draftFileStats()
        : draftFileStats({ file: false, directory: true }),
      realpath: async () => {
        realpathCalls += 1
        return realpathCalls === 1 ? '/canonical-root' : '/swapped-root/drafts/claims.md'
      },
      open: async () => { throw new Error('open must not run after path validation fails') },
    }
    const drafts = new ApplicationDraftSnapshotService(
      { patentCase: service, workspaceRoot: workspace, producer },
      fileOperations,
    )
    await expect(drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: 'drafts/claims.md' }],
    })).rejects.toMatchObject({ code: 'POLICY_DENIED' })
  })

  it.each([
    { name: 'a missing workspace root', failAt: 'root', code: 'ENOENT', expected: { code: 'REFERENCE_MISSING' } },
    { name: 'a symlink-loop workspace root', failAt: 'root', code: 'ELOOP', expected: { code: 'POLICY_DENIED' } },
    { name: 'a file removed during canonical resolution', failAt: 'file', code: 'ENOENT', expected: { code: 'REFERENCE_MISSING' } },
    { name: 'a symlink loop during canonical resolution', failAt: 'file', code: 'ELOOP', expected: { code: 'POLICY_DENIED' } },
    { name: 'a non-directory component during canonical resolution', failAt: 'file', code: 'ENOTDIR', expected: { code: 'POLICY_DENIED' } },
    { name: 'an unexpected canonicalization I/O failure', failAt: 'file', code: 'EIO', expected: { code: 'POLICY_DENIED' } },
  ])('maps $name', async ({ failAt, code, expected }) => {
    const { service, workspace, matterId, projectId } = await createCase()
    let realpathCalls = 0
    const fileOperations: DraftFileOperations = {
      lstat: async () => draftFileStats(),
      realpath: async () => {
        realpathCalls += 1
        if (failAt === 'file' && realpathCalls === 1) return '/canonical-root'
        throw Object.assign(new Error('io failure'), { code })
      },
      open: async () => { throw new Error('open must not run after path resolution fails') },
    }
    const drafts = new ApplicationDraftSnapshotService(
      { patentCase: service, workspaceRoot: workspace, producer },
      fileOperations,
    )
    await expect(drafts.snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [{ role: 'claims', relativePath: 'claims.md' }],
    })).rejects.toMatchObject(expected)
  })

  it('maps a canonical resolution failure for an authorized import', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const fileOperations: DraftFileOperations = {
      lstat: async () => draftFileStats(),
      realpath: async () => {
        throw Object.assign(new Error('import disappeared'), { code: 'ENOENT' })
      },
      open: async () => { throw new Error('open must not run after path resolution fails') },
    }
    const drafts = new ApplicationDraftSnapshotService(
      { patentCase: service, workspaceRoot: workspace, producer },
      fileOperations,
    )
    await expect(drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [{
        role: 'claims',
        path: '/authorized/claims.md',
        expectedDigest: contentDigest(Buffer.from('claims')),
        mediaType: 'text/markdown',
      }],
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it.each(draftReadFailureScenarios)('rejects $name detected during verified file reading', async (scenario) => {
    const { service, workspace, matterId, projectId } = await createCase()
    const path = join(workspace, 'authorized-summary.txt')
    const canonicalPath = '/canonical/authorized-summary.txt'
    let lstatCalls = 0
    let realpathCalls = 0
    const fileOperations: DraftFileOperations = {
      lstat: async () => {
        lstatCalls += 1
        return lstatCalls === 1 ? draftFileStats() : (scenario.pathStats ?? draftFileStats())
      },
      realpath: async () => {
        realpathCalls += 1
        if (realpathCalls === 1) return canonicalPath
        if (scenario.afterError === true) throw new Error('path disappeared during verification')
        return scenario.afterCanonical ?? canonicalPath
      },
      open: async () => {
        if (scenario.openCode !== undefined) {
          throw Object.assign(new Error(scenario.name), { code: scenario.openCode })
        }
        if (scenario.openMessage !== undefined) throw new Error(scenario.openMessage)
        return {
          stat: async () => scenario.handleStats ?? draftFileStats(),
          readFile: async () => scenario.readBytes ?? new Uint8Array(Buffer.from('content')),
          close: async () => {},
        }
      },
    }
    const drafts = new ApplicationDraftSnapshotService(
      { patentCase: service, workspaceRoot: workspace, producer },
      fileOperations,
    )
    const error = await drafts.snapshotFromImportRefs({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      imports: [{
        role: 'abstract',
        path,
        expectedDigest: contentDigest(Buffer.from('content')),
        mediaType: 'text/plain',
      }],
    }).catch((caught: unknown) => caught)
    expect(error).toMatchObject(scenario.expected)
  })
})
