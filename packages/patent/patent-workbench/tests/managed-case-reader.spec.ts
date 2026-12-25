import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, {
  PatentCaseProtocolError,
  type CaseHostWriter,
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { canonicalDigest, canonicalizeJson, contentDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import { ARTIFACT_RECORD_KIND, createCaseToolScope, type CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_CASE_CAPABILITIES,
  WORKBENCH_DTO_V2,
  cadReviewThreadDigest,
  serializeCadReviewThread,
  sha256Hex,
  type AnnotationId,
  type AnnotationPatchOp,
  type AnnotationPatchRequest,
  type ApprovalVerificationRequest,
  type CadReviewThread,
  type CaseId,
  type ComponentId,
  type FigureId,
  type ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { FigureCompatibilityService } from '@deepseek-ai/dsh-patent-tools/src/application/compatibility-service.ts'
import { ApplicationProjectService } from '@deepseek-ai/dsh-patent-tools/src/application/project-service.ts'
import { remoteErrorOf, type PeerScope, type Principal, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { PatentWorkbenchService } from '../src/index.ts'
import {
  ManagedWorkbenchCaseReader,
  WORKBENCH_PROJECTION_DOMAIN_TYPE,
  type ManagedWorkbenchFigure,
  type ManagedWorkbenchProjection,
} from '../src/managed-case-source.ts'
import { ManagedWorkbenchRevisionWriter } from '../src/managed-revision-writer.ts'
import { findOperationArtifact, operationDigest, operationIdFor } from '../src/managed-revision-support.ts'
import { WorkbenchCaseReader, type VerifiedSource } from '../src/case-reader.ts'
import { WorkbenchReadError } from '../src/errors.ts'
import type { ProjectAnnotationPatchRequest, ProjectFigureCaseSnapshot, RevisionApprovalRequest } from '../src/types.ts'
import type { ProjectId, ProjectRef } from '@deepseek-ai/dsh-patent-core/workbench-types'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
  prepareWorkbenchCaseRoot,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

const GUEST: Principal = { kind: 'test-guest', guest: 'managed-reader' }
const UTC = '2026-12-20T00:00:00.000Z'
const UTILITY_CASE = 'utility-model-shell-spring'
const FIGURELESS_CASE = 'invention-figureless'

let legacyRoot: string
const tempRoots: string[] = []
const contexts: Context[] = []

beforeAll(async () => {
  legacyRoot = mkdtempSync(join(tmpdir(), 'dsh-managed-workbench-legacy-'))
  await prepareWorkbenchCaseRoot(legacyRoot, ['utility-model-shell-spring.json', 'invention-figureless.json'])
}, 120_000)

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

afterAll(() => {
  rmSync(legacyRoot, { recursive: true, force: true })
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

function invocationAs(principal: Principal): RemoteInvocation {
  const peer = { principal } as PeerScope
  return { peer } as RemoteInvocation
}

let operationSequence = 0
function operation(matterId: MatterId) {
  operationSequence += 1
  const hex = operationSequence.toString(16).padStart(32, '0')
  return {
    operationId: brandString<OperationId>(`operation_${hex}`),
    requestDigest: `sha256:${hex}${hex}`,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.write',
  }
}

function operationWithId(
  operationId: OperationId,
  matterId: MatterId,
  requestDigest: Digest = brandString<Digest>(`sha256:${'9'.repeat(64)}`),
) {
  return {
    operationId,
    requestDigest,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.write',
  }
}

const producer = {
  kind: 'service',
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

const writerProducer: CaseToolProducer = {
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
}

function record(kind: string, body: unknown, createdAt = UTC) {
  return { schemaVersion: 1, kind, createdAt, producer, body }
}

function mediaTypeOf(ref: string): string {
  if (ref.endsWith('.svg')) return 'image/svg+xml'
  if (ref.endsWith('.md')) return 'text/markdown'
  return 'application/json'
}

async function listRelativeFiles(directory: string, root = directory): Promise<string[]> {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await listRelativeFiles(path, root))
    else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'))
  }
  return files.sort()
}

interface IngestedCase {
  readonly context: Context
  readonly matterId: MatterId
  readonly commitDigest: Digest
  readonly projectionResourceId: ResourceId
  readonly projectionRevisionId: RevisionId
  readonly patentCase: PatentCase
  readonly host: CaseHostWriter
}

async function putProjectionResource(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projection: unknown,
  options: {
    readonly resourceId?: ResourceId
    readonly parentRevisionIds?: readonly RevisionId[]
    readonly requires?: readonly string[]
    readonly rawText?: string
    readonly projectId?: ProjectId
  } = {},
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const write = await patentCase.beginOperation(operation(matterId))
  const resourceId = options.resourceId ?? patentCase.createId('resource')
  const revisionId = patentCase.createId('revision')
  const requirement = options.requires === undefined ? {} : { requires: options.requires }
  const optionsCapabilities = options.requires === undefined ? {} : { capabilities: options.requires }
  if (options.resourceId === undefined) {
    await host.putCaseRecord(write.context, workspace, {
      ...record('case.resource', {
        resourceId,
        ...(options.projectId === undefined
          ? { scope: 'shared' as const }
          : { scope: 'project' as const, projectId: options.projectId }),
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: write.context.operationId,
      }),
    })
  }
  const bytes = new TextEncoder().encode(options.rawText ?? JSON.stringify(projection))
  const object = await host.putCaseObject(write.context, workspace, bytes)
  await host.putCaseRecord(write.context, workspace, {
    ...record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [...(options.parentRevisionIds ?? [])],
      snapshotDigest: object.digest,
      mediaType: 'application/json',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    }),
    ...requirement,
  }, optionsCapabilities)
  return { resourceId, revisionId }
}

async function caseContext(deviceRoot: string, workspaces: readonly string[]): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [...workspaces] })
  return context
}

async function ingestLegacyCase(
  context: Context,
  workspace: string,
  legacyCaseId: string,
  matterId: MatterId,
  projectId?: ProjectId,
): Promise<IngestedCase> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const caseDir = join(legacyRoot, legacyCaseId)
  const manifest = JSON.parse(await readFile(join(caseDir, 'workbench-case.json'), 'utf8')) as {
    readonly caseId: string
    readonly title?: string
    readonly applicationType: 'invention' | 'utility_model'
    readonly abstractFigureNumber?: number
  }
  const create = await patentCase.beginOperation(operation(matterId))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'adopted' },
    operationId: create.context.operationId,
  }))

  const fileRevisions: Array<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> = []
  const putFile = async (text: string, mediaType: string) => {
    const write = await patentCase.beginOperation(operation(matterId))
    const resourceId = patentCase.createId('resource')
    const revisionId = patentCase.createId('revision')
    await host.putCaseRecord(write.context, workspace, record('case.resource', {
      resourceId,
      ...(projectId === undefined
        ? { scope: 'shared' as const }
        : { scope: 'project' as const, projectId }),
      domainType: 'patent-figure',
      operationId: write.context.operationId,
    }))
    const bytes = new TextEncoder().encode(text)
    const object = await host.putCaseObject(write.context, workspace, bytes)
    const revision = record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType,
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    })
    await host.putCaseRecord(write.context, workspace, revision)
    fileRevisions.push({ resourceId, revisionId })
    return { resourceId, revisionId }
  }

  const files = await listRelativeFiles(caseDir)
  const sourceFiles = files.filter(file => file.startsWith('figure-sources/') && !file.startsWith('figure-sources/current/'))
  const artifactFiles = files.filter(file => /^artifacts\/drawing_artifact@[0-9a-f]{64}\.json$/.test(file))
  const sources: ManagedWorkbenchProjection['sources'][number][] = []
  for (const ref of sourceFiles) {
    const text = await readFile(join(caseDir, ref), 'utf8')
    const stored = await putFile(text, mediaTypeOf(ref))
    sources.push({
      ref,
      sha256: sha256Hex(text),
      resourceId: stored.resourceId,
      revisionId: stored.revisionId,
    })
  }
  const artifacts: ManagedWorkbenchProjection['artifacts'][number][] = []
  for (const file of artifactFiles) {
    const ref = file.replace(/^artifacts\//, '').replace(/\.json$/, '')
    const text = await readFile(join(caseDir, file), 'utf8')
    const stored = await putFile(text, 'application/json')
    artifacts.push({ ref, ...stored })
  }
  const receiptRecords: Digest[] = []
  const receiptFiles = files.filter(file => /^artifacts\/figure_review@[0-9a-f]{64}\.json$/.test(file))
  if (receiptFiles.length > 0) {
    const receiptWrite = await patentCase.beginOperation(operation(matterId))
    for (const file of receiptFiles) {
      const ref = file.replace(/^artifacts\//, '').replace(/\.json$/, '')
      const text = await readFile(join(caseDir, file), 'utf8')
      const bytes = new TextEncoder().encode(text)
      const object = await host.putCaseObject(receiptWrite.context, workspace, bytes)
      const written = await host.putCaseRecord(receiptWrite.context, workspace, record('patent.tools.artifact', {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref,
        digest: ref.slice('figure_review@'.length),
        contentDigest: object.digest,
        bytes: bytes.byteLength,
        mediaType: 'application/json',
        operationId: receiptWrite.context.operationId,
        createdAt: UTC,
      }))
      receiptRecords.push(written.digest)
    }
  }
  const figures: ManagedWorkbenchFigure[] = []
  for (const file of files.filter(file => file.startsWith('figure-sources/current/') && file.endsWith('.json'))) {
    const pointer = await readCurrentFigurePointerFile(join(caseDir, file))
    if (pointer === undefined) continue
    figures.push({
      figureId: pointer.figureId,
      figureNumber: pointer.figureNumber,
      ...(pointer.panelSuffix === undefined ? {} : { panelSuffix: pointer.panelSuffix }),
      artifactRef: pointer.artifactRef,
      artifactDigest: pointer.artifactDigest,
      ...(pointer.deliveryEligible === undefined ? {} : { deliveryEligible: pointer.deliveryEligible }),
      sources: {
        input: pointer.sources.input,
        geometry: pointer.sources.geometry,
        svg: pointer.sources.svg,
        ...(pointer.sources.specification === undefined ? {} : { specification: pointer.sources.specification }),
      },
    })
  }

  const projection: ManagedWorkbenchProjection = {
    schemaVersion: 1,
    legacyCaseId: manifest.caseId,
    applicationType: manifest.applicationType,
    ...(manifest.title === undefined ? {} : { title: manifest.title }),
    ...(manifest.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: manifest.abstractFigureNumber }),
    figures,
    artifacts,
    sources,
  }
  const projectionRef = await putProjectionResource(context, workspace, matterId, projection,
    projectId === undefined ? {} : { projectId })
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const commit = record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [],
    revisions: [...fileRevisions, projectionRef],
    recordRefs: receiptRecords,
    restrictionGeneration: 0,
  })
  const published = await host.publishCaseCommit(commitOperation.context, workspace, commit)
  return {
    context,
    matterId,
    commitDigest: published.digest,
    projectionResourceId: projectionRef.resourceId,
    projectionRevisionId: projectionRef.revisionId,
    patentCase,
    host,
  }
}

async function publishReviewThreads(
  input: IngestedCase,
  workspace: string,
  threads: readonly CadReviewThread[],
  parentCommitId: Digest = input.commitDigest,
): Promise<Digest> {
  const { context, matterId, host } = input
  const { patentCase } = context
  const write = await patentCase.beginOperation(operation(matterId))
  const recordRefs: Digest[] = []
  for (const thread of threads) {
    const text = serializeCadReviewThread(thread)
    const bytes = new TextEncoder().encode(text)
    const digest = cadReviewThreadDigest(thread)
    const object = await host.putCaseObject(write.context, workspace, bytes)
    const written = await host.putCaseRecord(write.context, workspace, record(ARTIFACT_RECORD_KIND, {
      registration: 'evidence',
      artifactName: 'cad_review_thread',
      ref: `cad_review_thread@${digest}`,
      digest,
      contentDigest: object.digest,
      bytes: bytes.byteLength,
      mediaType: 'application/json',
      operationId: write.context.operationId,
      createdAt: UTC,
    }))
    recordRefs.push(written.digest)
  }
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const published = await host.publishCaseCommit(commitOperation.context, workspace, record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [parentCommitId],
    revisions: [],
    recordRefs,
    restrictionGeneration: 0,
  }))
  return published.digest
}

async function cloneProjectProjection(
  input: IngestedCase,
  workspace: string,
  sourceProjectId: ProjectId,
  targetProjectId: ProjectId,
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> {
  const { patentCase, host, matterId } = input
  const options = { capabilities: APPLICATION_CASE_CAPABILITIES }
  const projection = await patentCase.readCaseProjection(workspace, matterId, options)
  const resource = projection.resources.find(item => item.scope === 'project'
    && item.projectId === sourceProjectId
    && item.domainType === WORKBENCH_PROJECTION_DOMAIN_TYPE)
  const head = resource?.heads[0]
  if (resource === undefined || head === undefined) throw new Error('missing source project projection')
  const body = (await patentCase.readCaseRevision(
    workspace,
    matterId,
    resource.resourceId,
    head.revisionId,
    options,
  )).bytes
  const parsed = JSON.parse(new TextDecoder().decode(body)) as ManagedWorkbenchProjection
  const revisionBodies = new Map<string, {
    readonly resourceId: ResourceId
    readonly revisionId: RevisionId
    readonly domainType: string
    readonly mediaType: string
  }>()
  for (const state of projection.records) {
    if (state.status !== 'valid' || state.record.kind !== 'case.resource' || state.record.body.scope !== 'project'
      || state.record.body.projectId !== sourceProjectId) continue
    for (const revisionState of projection.records) {
      if (revisionState.status !== 'valid' || revisionState.record.kind !== 'case.revision'
        || revisionState.record.body.resourceId !== state.record.body.resourceId) continue
      revisionBodies.set(`${String(state.record.body.resourceId)}\0${String(revisionState.record.body.revisionId)}`, {
        resourceId: state.record.body.resourceId,
        revisionId: revisionState.record.body.revisionId,
        domainType: state.record.body.domainType,
        mediaType: revisionState.record.body.mediaType,
      })
    }
  }
  const operationId = patentCase.createId('operation')
  const started = await patentCase.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ kind: 'test.project-copy', matterId, sourceProjectId, targetProjectId }),
    matterId,
    projectId: targetProjectId,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'test.project-copy',
  })
  const copied = new Map<string, { readonly resourceId: ResourceId; readonly revisionId: RevisionId }>()
  const revisions: Array<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> = []
  const copyFile = async (old: { readonly resourceId: ResourceId; readonly revisionId: RevisionId }) => {
    const key = `${String(old.resourceId)}\0${String(old.revisionId)}`
    const existing = copied.get(key)
    if (existing !== undefined) return existing
    const source = revisionBodies.get(key)
    if (source === undefined) throw new Error('missing cloned figure resource')
    const bytes = (await patentCase.readCaseRevision(
      workspace,
      matterId,
      source.resourceId,
      source.revisionId,
      options,
    )).bytes
    const resourceId = patentCase.createId('resource')
    const revisionId = patentCase.createId('revision')
    await host.putCaseRecord(started.context, workspace, record('case.resource', {
      resourceId,
      scope: 'project',
      projectId: targetProjectId,
      domainType: source.domainType,
      operationId,
    }))
    const object = await host.putCaseObject(started.context, workspace, bytes)
    await host.putCaseRecord(started.context, workspace, record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: source.mediaType,
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    }))
    const result = { resourceId, revisionId }
    copied.set(key, result)
    revisions.push(result)
    return result
  }
  const artifacts: ManagedWorkbenchProjection['artifacts'][number][] = []
  for (const artifact of parsed.artifacts) {
    artifacts.push({ ref: artifact.ref, ...await copyFile(artifact) })
  }
  const sources: ManagedWorkbenchProjection['sources'][number][] = []
  for (const source of parsed.sources) {
    sources.push({ ...source, ...await copyFile(source) })
  }
  const projectionRef = await putProjectionResource(input.context, workspace, matterId, {
    ...parsed,
    artifacts,
    sources,
  }, {
    projectId: targetProjectId,
  })
  revisions.push(projectionRef)
  await host.publishCaseCommit(started.context, workspace, record('case.commit', {
    operationId,
    parentCommitIds: [input.commitDigest],
    revisions,
    recordRefs: [],
    restrictionGeneration: 0,
  }))
  return projectionRef
}

async function serviceFor(
  context: Context,
  workspace: string,
  options: {
    readonly mode?: 'legacy' | 'managed' | 'device'
    readonly coverageMatrix?: boolean
    readonly restrictedEdit?: boolean
    readonly approvalIssuer?: string
    readonly approvalKey?: string
  } = {},
): Promise<PatentWorkbenchService> {
  await context.plugin(PatentWorkbenchService, {
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    workspaceRoot: workspace,
    ...(options.coverageMatrix === true ? { coverageMatrix: true } : {}),
    ...(options.restrictedEdit === true ? { restrictedEdit: true } : {}),
    ...(options.approvalIssuer === undefined ? {} : { approvalIssuer: options.approvalIssuer }),
    ...(options.approvalKey === undefined ? {} : { approvalKey: options.approvalKey }),
  })
  return context.get('patentWorkbench') as PatentWorkbenchService
}

function managedWriterFor(
  context: Context,
  workspace: string,
  reader: ManagedWorkbenchCaseReader,
  options: {
    readonly restrictedEdit?: boolean
    readonly approvalIssuer?: string
    readonly approvalKey?: string
  } = {},
): ManagedWorkbenchRevisionWriter {
  return new ManagedWorkbenchRevisionWriter({
    patentCase: context.patentCase,
    workspaceRoot: workspace,
    reader,
    producer: { id: 'patent-workbench-test', version: '0.3.0', actorName: '测试用户' },
    restrictedEdit: options.restrictedEdit ?? true,
    approvalIssuer: options.approvalIssuer ?? FIXTURE_APPROVAL_ISSUER,
    approvalKey: options.approvalKey ?? FIXTURE_APPROVAL_KEY,
    now: () => new Date('2026-12-20T08:00:00.000Z'),
  })
}

function withoutCaseId<T extends { readonly caseId: unknown }>(value: T): Omit<T, 'caseId'> {
  const { caseId: _caseId, ...rest } = value
  return rest
}

function expectRejection(
  result: { readonly status: string; readonly error?: { readonly code: string; readonly message: string } },
  expected: { readonly status: string; readonly code: string; readonly message: string },
): void {
  expect(result).toMatchObject({ status: expected.status, error: { code: expected.code } })
  expect(result.error?.message).toContain(expected.message)
}

const ARTIFACT_REF = `drawing_artifact@${'a'.repeat(64)}`
const RESOURCE_ID = brandString<ResourceId>('resource_11111111111111111111111111111111')
const REVISION_ID = brandString<RevisionId>('revision_11111111111111111111111111111111')

function baseProjection() {
  const input = { ref: 'figure-sources/test.input.json', sha256: '1'.repeat(64) }
  const geometry = { ref: 'figure-sources/test.geometry.json', sha256: '2'.repeat(64) }
  const svg = { ref: 'figure-sources/test.svg', sha256: '3'.repeat(64) }
  return {
    schemaVersion: 1,
    legacyCaseId: 'demo-case',
    applicationType: 'invention',
    figures: [{
      figureId: 'fig-1',
      figureNumber: 1,
      artifactRef: ARTIFACT_REF,
      artifactDigest: 'd'.repeat(64),
      sources: { input, geometry, svg },
    }],
    artifacts: [{ ref: ARTIFACT_REF, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    sources: [
      { ...input, resourceId: RESOURCE_ID, revisionId: REVISION_ID },
      { ...geometry, resourceId: RESOURCE_ID, revisionId: REVISION_ID },
      { ...svg, resourceId: RESOURCE_ID, revisionId: REVISION_ID },
    ],
  }
}

interface MinimalFile {
  readonly text: string
  readonly resourceId?: ResourceId
  readonly revisionId?: RevisionId
  readonly mediaType?: string
}

async function minimalCase(
  context: Context,
  workspace: string,
  matterId: MatterId,
  options: {
    readonly projection: unknown
    readonly files?: readonly MinimalFile[]
    readonly requires?: readonly string[]
  },
): Promise<void> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const create = await patentCase.beginOperation(operation(matterId))
  await host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const revisions: Array<{ resourceId: ResourceId; revisionId: RevisionId }> = []
  for (const file of options.files ?? []) {
    const write = await patentCase.beginOperation(operation(matterId))
    const resourceId = file.resourceId ?? patentCase.createId('resource')
    const revisionId = file.revisionId ?? patentCase.createId('revision')
    await host.putCaseRecord(write.context, workspace, record('case.resource', {
      resourceId,
      scope: 'shared',
      domainType: 'patent-figure',
      operationId: write.context.operationId,
    }))
    const bytes = new TextEncoder().encode(file.text)
    const object = await host.putCaseObject(write.context, workspace, bytes)
    const revision = record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: file.mediaType ?? 'application/json',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    })
    await host.putCaseRecord(write.context, workspace, revision)
    revisions.push({ resourceId, revisionId })
  }
  const projectionRef = await putProjectionResource(
    context,
    workspace,
    matterId,
    options.projection,
    options.requires === undefined ? {} : { requires: options.requires },
  )
  revisions.push(projectionRef)
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const commit = record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [],
    revisions,
    recordRefs: [],
    restrictionGeneration: 0,
  })
  await host.publishCaseCommit(
    commitOperation.context,
    workspace,
    commit,
    options.requires === undefined ? {} : { capabilities: options.requires },
  )
}

class ManagedReaderProbe extends ManagedWorkbenchCaseReader {
  verify(caseId: string, ref: string, expectedSha: string, label: string, mismatch: 'missing' | 'svg' | 'error'): Promise<VerifiedSource> {
    return this.readVerified(caseId, ref, expectedSha, label, mismatch)
  }

  checkSource(caseId: string, ref: string): Promise<string | undefined> {
    return this.checkSourceReader(caseId)(ref)
  }
}

describe('managed workbench reader', () => {
  it('returns the same figure data as the legacy reader while using stable case identities', async () => {
    const workspace = await tempRoot('dsh-managed-workbench-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-workbench-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const utilityMatterId = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const figurelessMatterId = brandString<MatterId>('matter_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, utilityMatterId)
    await ingestLegacyCase(context, workspace, FIGURELESS_CASE, figurelessMatterId)
    const service = await serviceFor(context, workspace, { mode: 'managed', coverageMatrix: true })
    const legacy = new WorkbenchCaseReader(legacyRoot, { capabilities: { coverageMatrix: true } })
    const signal = new AbortController().signal

    const summaries = await service.listCases(signal)
    expect(summaries.map(summary => summary.caseId)).toEqual([utilityMatterId, figurelessMatterId])
    const legacyUtility = await legacy.readCaseSummary(UTILITY_CASE)
    expect(summaries[0]).toEqual({
      ...withoutCaseId(legacyUtility),
      caseId: utilityMatterId,
    })
    expect(await service.readCaseSummary(utilityMatterId, signal)).toEqual(summaries[0])

    const legacySnapshot = await legacy.readFigureSnapshot(UTILITY_CASE, 'fig-1')
    const managedSnapshot = await service.readFigureSnapshot(utilityMatterId, 'fig-1', signal)
    expect(withoutCaseId(managedSnapshot)).toEqual(withoutCaseId(legacySnapshot))
    expect(managedSnapshot.caseId).toBe(utilityMatterId)

    expect(await service.listFigureVersions(utilityMatterId, 'fig-1', signal))
      .toEqual(await legacy.listFigureVersions(UTILITY_CASE, 'fig-1'))
    const legacyVersion = await legacy.readFigureVersionSnapshot(UTILITY_CASE, 'fig-1', legacySnapshot.artifactRef)
    const managedVersion = await service.readFigureVersionSnapshot(
      utilityMatterId,
      'fig-1',
      legacySnapshot.artifactRef,
      signal,
    )
    expect(withoutCaseId(managedVersion)).toEqual(withoutCaseId(legacyVersion))
    expect(withoutCaseId(await service.readFigureMedia(utilityMatterId, 'fig-1', signal)))
      .toEqual(withoutCaseId(await legacy.readFigureMedia(UTILITY_CASE, 'fig-1')))
    expect(withoutCaseId(await service.readFigureVersionMedia(utilityMatterId, 'fig-1', legacySnapshot.artifactRef, signal)))
      .toEqual(withoutCaseId(await legacy.readFigureVersionMedia(UTILITY_CASE, 'fig-1', legacySnapshot.artifactRef)))
    expect(withoutCaseId(await service.readSpecificationParagraph(utilityMatterId, '具体实施方式#1', signal)))
      .toEqual(withoutCaseId(await legacy.readSpecificationParagraph(UTILITY_CASE, '具体实施方式#1')))

    const coverageRequest = {
      version: WORKBENCH_DTO_V2,
      caseId: brandString<CaseId>(utilityMatterId),
      figureId: brandString<FigureId>('fig-1'),
      features: [{ claimId: '1', feature: '壳体' }],
    } as const
    const legacyCoverage = await legacy.readCoverageMatrix({ ...coverageRequest, caseId: brandString<CaseId>(UTILITY_CASE) })
    expect(withoutCaseId(await service.readCoverageMatrix(coverageRequest, signal)))
      .toMatchObject(withoutCaseId(legacyCoverage))

    const legacyCompare = await legacy.compareFigureVersions(UTILITY_CASE, 'fig-1', legacySnapshot.artifactRef)
    const managedCompare = await service.compareFigureVersions({
      version: WORKBENCH_DTO_V2,
      caseId: brandString<CaseId>(utilityMatterId),
      figureId: brandString<FigureId>('fig-1'),
      originalRef: legacySnapshot.artifactRef,
    }, signal)
    expect(withoutCaseId(managedCompare)).toEqual(withoutCaseId(legacyCompare))
  })

  it('reads committed case-scope CAD review threads from the managed projection only', async () => {
    const workspace = await tempRoot('dsh-managed-review-thread-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-review-thread-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const snapshot = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const anchor = snapshot.pdir.geometry?.anchors[0]
    expect(anchor).toBeDefined()
    if (anchor === undefined) return
    const staleBundle = {
      ref: `cad_source_bundle@${'a'.repeat(64)}`,
      sha256: 'a'.repeat(64),
      mediaType: 'application/json' as const,
    }
    const first: CadReviewThread = {
      schemaVersion: 1,
      threadId: 'managed-thread',
      scope: { scopeType: 'case', caseId: UTILITY_CASE },
      componentId: String(anchor.componentId),
      ruleId: 'feature-position',
      sourceBundleRef: staleBundle,
      status: 'open',
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '核对孔位', at: '2026-12-24T10:00:00.000Z' }],
      attachments: [],
    }
    const second: CadReviewThread = {
      ...first,
      status: 'addressed',
      messages: [
        ...first.messages,
        { authorRole: 'agent', authorLabel: '绘图代理', text: '已调整', at: '2026-12-24T09:00:00.000Z' },
      ],
      parentRevisionSha256: cadReviewThreadDigest(first),
    }
    const projectScoped: CadReviewThread = {
      ...first,
      threadId: 'project-only-thread',
      scope: {
        scopeType: 'project',
        matterId: String(matterId),
        projectId: `project_${'1'.repeat(32)}`,
      },
    }
    await publishReviewThreads(ingested, workspace, [first, second, projectScoped])

    const result = await service.listCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
    }, signal)
    expect(result.caseId).toBe(matterId)
    expect(result.threads.map(item => item.thread.threadId)).toEqual(['managed-thread'])
    const head = result.threads[0]
    expect(head?.ref).toBe(`cad_review_thread@${cadReviewThreadDigest(second)}`)
    expect(head?.thread.status).toBe('addressed')
    expect(head?.sourceStatus).toBe('stale')
    expect(head?.mappingStatus).toBe('not_applicable')
    expect(head?.invalidatedScopes).toEqual(['cad-source'])
    const view = head?.projections[0]?.views.find(item => item.viewId === anchor.viewId)
    expect(view).toMatchObject({
      viewId: anchor.viewId,
      pointSharedMm: anchor.point,
      coordinateSpace: 'pdir-shared-mm',
      canvasConversion: 'not-required',
    })
  })

  it('uses one call-scoped source so non-owner remote callers are checked per case', async () => {
    const workspace = await tempRoot('dsh-managed-auth-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-auth-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    await serviceFor(context, workspace, { mode: 'managed' })
    const guestContext = context.extend({ invocation: invocationAs(GUEST) })
    const guestService = guestContext.get('patentWorkbench') as PatentWorkbenchService
    const signal = new AbortController().signal

    expect(await guestService.listCases(signal)).toEqual([])
    const denied = await guestService.readCaseSummary(matterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(denied)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'OPERATION_NOT_ALLOWED',
          details: { patentCaseCode: 'AUTHORIZATION_DENIED' },
        },
      },
    })

    const dispose = context.patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'test-guest'
      && request.capability === 'read'
      && request.matterId === matterId)
    try {
      expect((await guestService.listCases(signal)).map(item => item.caseId)).toEqual([matterId])
      expect((await guestService.readFigureSnapshot(matterId, 'fig-1', signal)).figureId).toBe('fig-1')
    } finally {
      dispose()
    }
    expect(await guestService.listCases(signal)).toEqual([])
    const revoked = await guestService.readCaseSummary(matterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(revoked)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'OPERATION_NOT_ALLOWED' } },
    })
  })

  it('follows the device-local workspace mode without allowing a manual caseRoot fallback', async () => {
    const workspace = await tempRoot('dsh-managed-device-mode-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-device-mode-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    await context.plugin(PatentWorkbenchService, {
      mode: 'device',
      caseRoot: legacyRoot,
      workspaceRoot: workspace,
    })
    const service = context.get('patentWorkbench') as PatentWorkbenchService
    const signal = new AbortController().signal

    expect((await service.listCases(signal)).map(item => item.caseId)).toContain(UTILITY_CASE)
    await context.patentCase.activateManagedLocalWorkspace(workspace)
    expect((await service.listCases(signal)).map(item => item.caseId)).toEqual([matterId])
    await expect(service.readFigureSnapshot(UTILITY_CASE, 'fig-1', signal))
      .rejects.toMatchObject({ details: { workbenchError: { code: 'CASE_NOT_FOUND' } } })
  })

  it('fails closed without patentCase, workspace config, or authorization and gates managed writes', async () => {
    const workspace = await tempRoot('dsh-managed-fail-workspace-')
    const otherWorkspace = await tempRoot('dsh-managed-fail-other-')
    const deviceRoot = await tempRoot('dsh-managed-fail-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal

    const missingServiceContext = new Context()
    contexts.push(missingServiceContext)
    await missingServiceContext.plugin(PatentWorkbenchService, {
      mode: 'managed',
      workspaceRoot: workspace,
      caseRoot: legacyRoot,
    })
    const missingService = missingServiceContext.get('patentWorkbench') as PatentWorkbenchService
    const noCaseFailure = await missingService.listCases(signal).catch((error: unknown) => error)
    expect(remoteErrorOf(noCaseFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'OPERATION_NOT_ALLOWED', details: { patentCaseCode: 'SERVICE_UNAVAILABLE' } } },
    })

    const invalidContext = new Context()
    contexts.push(invalidContext)
    await expect(invalidContext.plugin(PatentWorkbenchService, { mode: 'managed' })).rejects.toThrow(/workspaceRoot/u)
    const invalidDeviceContext = new Context()
    contexts.push(invalidDeviceContext)
    await expect(invalidDeviceContext.plugin(PatentWorkbenchService, { mode: 'device' })).rejects.toThrow(/workspaceRoot/u)

    const unauthorizedContext = await caseContext(deviceRoot, [otherWorkspace])
    await unauthorizedContext.plugin(PatentWorkbenchService, { mode: 'managed', workspaceRoot: workspace })
    const unauthorizedService = unauthorizedContext.get('patentWorkbench') as PatentWorkbenchService
    const unauthorizedFailure = await unauthorizedService.listCases(signal).catch((error: unknown) => error)
    expect(remoteErrorOf(unauthorizedFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: { code: 'OPERATION_NOT_ALLOWED', details: { patentCaseCode: 'AUTHORIZATION_DENIED' } },
      },
    })

    await rm(join(deviceRoot, 'bindings', 'workspaces', `${matterId}.json`))
    expect((await service.listCases(signal)).map(item => item.caseId)).toEqual([matterId])
    expect((await service.readFigureSnapshot(matterId, 'fig-1', signal)).figureId).toBe('fig-1')

    const patchRequest: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'managed-patch-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
      svgSha256: 'c'.repeat(64),
      patch: {
        version: 1,
        artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
        artifactDigest: 'b'.repeat(64),
        ops: [],
        unresolved: [],
      },
    }
    const approvalRequest: RevisionApprovalRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'managed-approval-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
      semanticDigest: 'd'.repeat(64),
    }
    const patchResult = await service.applyAnnotationPatch(patchRequest, signal)
    expect(patchResult).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    expect(patchResult.error?.message).toContain('未启用')
    const approvalResult = await service.approveRevision(approvalRequest, signal)
    expect(approvalResult).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    expect(approvalResult.error?.message).toContain('未启用')
    const reader = new ManagedWorkbenchCaseReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
    })
    const current = await reader.readCurrentRevisionContext(matterId, 'fig-1')
    expect(current.artifact.figureId).toBe('fig-1')
  })

  it('serializes device-mode legacy workbench writes with managed activation', async () => {
    const workspace = await tempRoot('dsh-workbench-legacy-barrier-workspace-')
    const deviceRoot = await tempRoot('dsh-workbench-legacy-barrier-device-')
    const context = await caseContext(deviceRoot, [workspace])
    await context.plugin(PatentWorkbenchService, {
      mode: 'device',
      caseRoot: legacyRoot,
      workspaceRoot: workspace,
    })
    const service = context.get('patentWorkbench') as PatentWorkbenchService
    let enter!: () => void
    let release!: () => void
    const entered = new Promise<void>((resolve) => { enter = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const pending = createCaseHostWriter(context.patentCase).withLegacyWorkspaceWrite(workspace, async () => {
      enter()
      await gate
    })
    await entered
    const request: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'legacy-device-barrier',
      caseId: brandString<CaseId>(UTILITY_CASE),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
      svgSha256: 'c'.repeat(64),
      patch: {
        version: 1,
        artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
        artifactDigest: 'b'.repeat(64),
        ops: [],
        unresolved: [],
      },
    }
    const failure = await service.applyAnnotationPatch(request, new AbortController().signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(failure)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'OPERATION_NOT_ALLOWED',
          details: { patentCaseCode: 'CONCURRENT_WRITE' },
        },
      },
    })
    release()
    await pending
  })

  it('propagates cancellation from device-mode legacy writes', async () => {
    const workspace = await tempRoot('dsh-workbench-legacy-cancel-workspace-')
    const deviceRoot = await tempRoot('dsh-workbench-legacy-cancel-device-')
    const context = await caseContext(deviceRoot, [workspace])
    await context.plugin(PatentWorkbenchService, {
      mode: 'device',
      caseRoot: legacyRoot,
      workspaceRoot: workspace,
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const service = context.get('patentWorkbench') as PatentWorkbenchService
    const controller = new AbortController()
    const request: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'legacy-device-cancel',
      caseId: brandString<CaseId>(UTILITY_CASE),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
      svgSha256: 'c'.repeat(64),
      patch: {
        version: 1,
        artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
        artifactDigest: 'b'.repeat(64),
        ops: [],
        unresolved: [],
      },
    }
    const pending = service.applyAnnotationPatch(request, controller.signal)
    controller.abort()
    const failure = await pending.catch((error: unknown) => error)
    expect(remoteErrorOf(failure)).toMatchObject({ code: 'gateway/cancelled' })
  })

  it('keeps managed workbench writes available after project and compatibility commits', async () => {
    const workspace = await tempRoot('dsh-managed-capabilities-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-capabilities-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const producer = { id: 'patent-tools-test', version: '0.3.0', actorName: '测试用户' }
    await new ApplicationProjectService({ patentCase: context.patentCase, workspaceRoot: workspace, producer })
      .createProject({
        operationId: context.patentCase.createId('operation'),
        matterId,
        projectId: context.patentCase.createId('project'),
        title: '受管能力兼容项目',
        applicationType: 'invention',
      })
    await new FigureCompatibilityService({ patentCase: context.patentCase, workspaceRoot: workspace, producer })
      .ensureFigureCompatibility({
        operationId: context.patentCase.createId('operation'),
        matterId,
      })

    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const base = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const applied = await service.applyAnnotationPatch({
      version: WORKBENCH_DTO_V2,
      requestId: 'managed-capabilities-patch-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: {
            viewId: brandString<ViewId>('view:fig-1'),
            positionHintMm: { xMm: 20, yMm: 62 },
          },
        }],
        unresolved: [],
      },
    }, signal)

    expect(applied.error).toBeUndefined()
    expect(applied).toMatchObject({ status: 'awaiting-approval', approvalRequired: true })
  })

  it('stages a managed figure revision, approves it, commits new files, and replays after restart', async () => {
    const workspace = await tempRoot('dsh-managed-write-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-write-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_ffffffffffffffffffffffffffffffff')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const summary = await service.readCaseSummary(matterId, signal)
    expect(summary.capabilities.find(capability => capability.name === 'restricted-edit')).toMatchObject({
      available: true,
    })
    const base = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    expect(base.checks.evidenceCheck.status).toBe('passed')
    const move: AnnotationPatchOp = {
      op: 'move-annotation',
      annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
      to: {
        viewId: brandString<ViewId>('view:fig-1'),
        positionHintMm: { xMm: 20, yMm: 62 },
      },
    }
    const patchRequest: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'managed-revision-patch-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [move],
        unresolved: [],
      },
    }

    const applied = await service.applyAnnotationPatch(patchRequest, signal)
    expect(applied.error).toBeUndefined()
    expect(applied).toMatchObject({ status: 'awaiting-approval', approvalRequired: true })
    expect(applied.artifactRef).toBeDefined()
    expect(applied.artifactDigest).toBeDefined()
    const shadow = applied.snapshot
    expect(shadow?.artifactRef).toBe(applied.artifactRef)
    expect(shadow?.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    expect(existsSync(join(workspace, 'artifacts'))).toBe(false)
    expect(existsSync(join(workspace, 'figure-sources', 'current'))).toBe(false)
    const beforeApproval = await context.patentCase.readCaseMaterializations(workspace, matterId)
    const shadowFiles = beforeApproval.bindings.filter(binding =>
      binding.binding.relativePath.startsWith('04-撰写/figure-sources/fig-1/'))
    expect(shadowFiles.length).toBeGreaterThanOrEqual(2)
    for (const file of shadowFiles) expect(existsSync(join(workspace, file.binding.relativePath))).toBe(true)

    const approvalRequest: RevisionApprovalRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'managed-revision-approve-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: applied.artifactRef ?? '',
      artifactDigest: applied.artifactDigest ?? '',
      semanticDigest: shadow?.pdir.semanticDigest ?? '',
      reviewer: 'managed-reviewer',
    }
    const approved = await service.approveRevision(approvalRequest, signal)
    expect(approved.error).toBeUndefined()
    expect(approved).toMatchObject({ status: 'applied', approvalRequired: false })
    expect(approved.artifactRef).not.toBe(applied.artifactRef)
    expect(approved.snapshot?.pdir.semantic.document.semanticConfirmation).toBeDefined()
    expect(approved.snapshot?.checks.evidenceCheck.status).toBe('passed')
    const historical = await service.readFigureVersionSnapshot(matterId, 'fig-1', applied.artifactRef ?? '', signal)
    expect(historical.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    const afterApproval = await context.patentCase.readCaseMaterializations(workspace, matterId)
    const approvedFiles = afterApproval.bindings.filter(binding =>
      binding.binding.relativePath.startsWith('04-撰写/figure-sources/fig-1/'))
    expect(approvedFiles.length).toBeGreaterThan(shadowFiles.length)
    for (const file of approvedFiles) expect(existsSync(join(workspace, file.binding.relativePath))).toBe(true)
    expect(existsSync(join(workspace, 'artifacts'))).toBe(false)
    expect(existsSync(join(workspace, 'figure-sources', 'current'))).toBe(false)

    const restarted = await caseContext(deviceRoot, [workspace])
    const restartedService = await serviceFor(restarted, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const replayedPatch = await restartedService.applyAnnotationPatch(patchRequest, signal)
    expect(replayedPatch).toMatchObject({
      status: 'awaiting-approval',
      artifactRef: applied.artifactRef,
      artifactDigest: applied.artifactDigest,
    })
    expect(replayedPatch.snapshot?.artifactRef).toBe(applied.artifactRef)
    const replayedApproval = await restartedService.approveRevision(approvalRequest, signal)
    expect(replayedApproval.error).toBeUndefined()
    expect(replayedApproval).toMatchObject({
      status: 'applied',
      artifactRef: approved.artifactRef,
      artifactDigest: approved.artifactDigest,
    })
    expect(replayedApproval.snapshot?.artifactRef).toBe(approved.artifactRef)
  }, 60_000)

  it('keeps a committed managed revision when materialization fails and retries materialization on replay', async () => {
    const workspace = await tempRoot('dsh-managed-materialize-failure-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-materialize-failure-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_88888888888888888888888888888888')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const base = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const request: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'managed-materialize-failure-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    }
    const materialize = vi.spyOn(context.patentCase, 'materializeCaseRevision')
      .mockRejectedValueOnce(new Error('disk full'))
    let committed: Awaited<ReturnType<PatentWorkbenchService['applyAnnotationPatch']>>
    try {
      committed = await service.applyAnnotationPatch(request, signal)
      expect(committed.error).toBeUndefined()
      expect(committed).toMatchObject({ status: 'awaiting-approval', approvalRequired: true })
      expect(materialize).toHaveBeenCalledTimes(1)
    } finally {
      materialize.mockRestore()
    }
    const replayed = await service.applyAnnotationPatch(request, signal)
    expect(replayed.error).toBeUndefined()
    expect(replayed).toMatchObject({
      status: 'awaiting-approval',
      artifactRef: committed.artifactRef,
      artifactDigest: committed.artifactDigest,
    })
    expect(replayed.snapshot?.artifactRef).toBe(committed.artifactRef)
    const bindings = await context.patentCase.readCaseMaterializations(workspace, matterId)
    expect(bindings.bindings.some(binding => binding.binding.relativePath.includes('drawing-artifact'))).toBe(true)
    const nextBase = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const snapshotFailure = vi.spyOn(WorkbenchCaseReader.prototype, 'readFigureSnapshot')
      .mockRejectedValueOnce(new Error('snapshot failed'))
    try {
      const next = await service.applyAnnotationPatch({
        ...request,
        requestId: 'managed-snapshot-failure-1',
        artifactRef: nextBase.artifactRef,
        artifactDigest: nextBase.artifactDigest,
        svgSha256: nextBase.svgSha256,
        patch: {
          version: 1,
          artifactRef: nextBase.artifactRef,
          artifactDigest: nextBase.artifactDigest,
          ops: [{
            op: 'move-annotation',
            annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
            to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 22, yMm: 64 } },
          }],
          unresolved: [],
        },
      }, signal)
      expect(next.error).toBeUndefined()
      expect(next).toMatchObject({ status: 'awaiting-approval', approvalRequired: true })
      expect(next.snapshot).toBeUndefined()
    } finally {
      snapshotFailure.mockRestore()
    }
  }, 60_000)

  it('stages and approves a project-scoped revision without touching the shared compatibility path', async () => {
    const workspace = await tempRoot('dsh-project-revision-workspace-')
    const deviceRoot = await tempRoot('dsh-project-revision-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    const projectId = context.patentCase.createId('project')
    const project = { matterId, projectId } satisfies ProjectRef
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId, projectId)
    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const base = await service.readProjectFigureSnapshot(project, 'fig-1', signal)
    expect(base.projectId).toBe(projectId)
    const patchRequest: ProjectAnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'project-revision-patch-1',
      project,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: {
            viewId: brandString<ViewId>('view:fig-1'),
            positionHintMm: { xMm: 20, yMm: 62 },
          },
        }],
        unresolved: [],
      },
    }
    const wrongProject = await service.applyProjectAnnotationPatch({
      ...patchRequest,
      requestId: 'project-revision-missing-project',
      project: { matterId, projectId: context.patentCase.createId('project') },
    }, signal)
    expect(wrongProject).toMatchObject({ status: 'rejected', error: { code: 'PROJECT_NOT_FOUND' } })
    const applied = await service.applyProjectAnnotationPatch(patchRequest, signal)
    expect(applied).toMatchObject({
      status: 'awaiting-approval',
      projectId,
      approvalRequired: true,
      snapshot: { projectId },
    })
    expect(applied.artifactRef).toBeDefined()
    const commitOperationId = operationIdFor('figure.patch.commit', 'project-revision-patch-1', { matterId, projectId })
    const afterPatch = await context.patentCase.readCaseProjection(workspace, matterId, {
      capabilities: APPLICATION_CASE_CAPABILITIES,
    })
    const projectResources = afterPatch.records.flatMap(state => state.status === 'valid'
      && state.record.kind === 'case.resource'
      && state.record.body.scope === 'project'
      && state.record.body.projectId === projectId
      && state.record.body.operationId === commitOperationId
      ? [state.record.body] : [])
    expect(projectResources.map(resource => resource.domainType).sort()).toEqual([
      'patent.figure.artifact',
      'patent.figure.geometry',
      'patent.figure.svg',
    ])
    const materializations = await context.patentCase.readCaseMaterializations(workspace, matterId)
    const shadowFiles = materializations.bindings.filter(binding =>
      binding.binding.relativePath.startsWith(`04-撰写/projects/${String(matterId)}/${String(projectId)}/figure-sources/fig-1/`))
    expect(shadowFiles.length).toBeGreaterThanOrEqual(2)
    if (applied.snapshot === undefined) throw new Error('missing project revision snapshot')
    const shadow = applied.snapshot
    const approval = await service.approveProjectRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'project-revision-approve-1',
      project,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: applied.artifactRef ?? '',
      artifactDigest: applied.artifactDigest ?? '',
      semanticDigest: shadow.pdir.semanticDigest,
      reviewer: 'project-reviewer',
    }, signal)
    expect(approval).toMatchObject({
      status: 'applied',
      projectId,
      approvalRequired: false,
      snapshot: { projectId },
    })
    expect(approval.snapshot?.pdir.semantic.document.semanticConfirmation).toBeDefined()
    const historical = await service.readProjectFigureVersionSnapshot(
      project,
      'fig-1',
      applied.artifactRef ?? '',
      signal,
    )
    expect(historical.projectId).toBe(projectId)
    expect(historical.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    const originalAfterRevision = await service.readProjectFigureVersionSnapshot(
      project,
      'fig-1',
      base.artifactRef,
      signal,
    )
    expect(originalAfterRevision.checks.evidenceCheck.status).toBe('passed')
    const afterApproval = await context.patentCase.readCaseMaterializations(workspace, matterId)
    const approvedFiles = afterApproval.bindings.filter(binding =>
      binding.binding.relativePath.startsWith(`04-撰写/projects/${String(matterId)}/${String(projectId)}/figure-sources/fig-1/`))
    expect(approvedFiles.length).toBeGreaterThan(shadowFiles.length)
    expect(existsSync(join(workspace, '04-撰写', 'figure-sources', 'fig-1'))).toBe(false)
  }, 60_000)

  it('serializes conflicts inside one project while revisions in another project advance independently', async () => {
    const workspace = await tempRoot('dsh-project-isolation-workspace-')
    const deviceRoot = await tempRoot('dsh-project-isolation-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    const firstProjectId = context.patentCase.createId('project')
    const secondProjectId = context.patentCase.createId('project')
    const firstProject = { matterId, projectId: firstProjectId } satisfies ProjectRef
    const secondProject = { matterId, projectId: secondProjectId } satisfies ProjectRef
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId, firstProjectId)
    await cloneProjectProjection(ingested, workspace, firstProjectId, secondProjectId)
    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const firstBase = await service.readProjectFigureSnapshot(firstProject, 'fig-1', signal)
    const secondBase = await service.readProjectFigureSnapshot(secondProject, 'fig-1', signal)
    const request = (project: ProjectRef, requestId: string, base: ProjectFigureCaseSnapshot): ProjectAnnotationPatchRequest => ({
      version: WORKBENCH_DTO_V2,
      requestId,
      project,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1 as const,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation' as const,
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: {
            viewId: brandString<ViewId>('view:fig-1'),
            positionHintMm: { xMm: 20, yMm: 62 },
          },
        }],
        unresolved: [],
      },
    })
    const pending = [
      request(firstProject, 'project-race-first', firstBase),
      request(firstProject, 'project-race-second', firstBase),
      request(secondProject, 'project-race-first', secondBase),
    ]
    const results = await Promise.all(pending.map(item => service.applyProjectAnnotationPatch(item, signal)))
    for (const [index, result] of results.entries()) {
      const item = pending[index]
      if (result.status === 'conflict' && item !== undefined) {
        results[index] = await service.applyProjectAnnotationPatch(item, signal)
      }
    }
    const firstProjectResults = results.slice(0, 2)
    expect(firstProjectResults.filter(result => result.status === 'awaiting-approval')).toHaveLength(1)
    expect(firstProjectResults.filter(result => result.status === 'stale')).toHaveLength(1)
    expect(results[2]).toMatchObject({ status: 'awaiting-approval', projectId: secondProjectId })
    const projection = await context.patentCase.readCaseProjection(workspace, matterId, {
      capabilities: APPLICATION_CASE_CAPABILITIES,
    })
    for (const [projectId, result] of [[firstProjectId, firstProjectResults.find(item => item.status === 'awaiting-approval')],
      [secondProjectId, results[2]]] as const) {
      if (result === undefined || result.requestId === '') throw new Error('missing successful project revision')
      const operationId = operationIdFor('figure.patch.commit', result.requestId, { matterId, projectId })
      const owned = projection.records.flatMap(state => state.status === 'valid'
        && state.record.kind === 'case.resource'
        && state.record.body.scope === 'project'
        && state.record.body.projectId === projectId
        && state.record.body.operationId === operationId
        ? [state.record.body] : [])
      expect(owned.map(resource => resource.domainType).sort()).toEqual([
        'patent.figure.artifact',
        'patent.figure.geometry',
        'patent.figure.svg',
      ])
      const bindings = (await context.patentCase.readCaseMaterializations(workspace, matterId)).bindings
      expect(bindings.some(binding => binding.binding.relativePath.startsWith(
        `04-撰写/projects/${String(matterId)}/${String(projectId)}/figure-sources/fig-1/`,
      ))).toBe(true)
    }
  }, 90_000)

  it('isolates identical project and request identities reused by different matters', async () => {
    const workspace = await tempRoot('dsh-cross-matter-project-workspace-')
    const deviceRoot = await tempRoot('dsh-cross-matter-project-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const firstMatter = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa01')
    const secondMatter = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa02')
    const projectId = context.patentCase.createId('project')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, firstMatter, projectId)
    await ingestLegacyCase(context, workspace, UTILITY_CASE, secondMatter, projectId)
    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const applyFor = async (matterId: MatterId) => {
      const project = { matterId, projectId } satisfies ProjectRef
      const base = await service.readProjectFigureSnapshot(project, 'fig-1', signal)
      return service.applyProjectAnnotationPatch({
        version: WORKBENCH_DTO_V2,
        requestId: 'same-project-request',
        project,
        figureId: brandString<FigureId>('fig-1'),
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        svgSha256: base.svgSha256,
        patch: {
          version: 1,
          artifactRef: base.artifactRef,
          artifactDigest: base.artifactDigest,
          ops: [{
            op: 'move-annotation',
            annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
            to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
          }],
          unresolved: [],
        },
      }, signal)
    }
    const first = await applyFor(firstMatter)
    const second = await applyFor(secondMatter)
    expect(first).toMatchObject({ status: 'awaiting-approval', projectId })
    expect(second).toMatchObject({ status: 'awaiting-approval', projectId })
    for (const matterId of [firstMatter, secondMatter]) {
      const bindings = (await context.patentCase.readCaseMaterializations(workspace, matterId)).bindings
      expect(bindings.some(binding => binding.binding.relativePath.startsWith(
        `04-撰写/projects/${String(matterId)}/${String(projectId)}/figure-sources/fig-1/`,
      ))).toBe(true)
    }
  }, 90_000)

  it('rejects conflicting requests, stale bindings, missing signer config, invalid input, and cancellation', async () => {
    const workspace = await tempRoot('dsh-managed-negative-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-negative-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, {
      mode: 'managed',
      restrictedEdit: true,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const signal = new AbortController().signal
    const base = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const caseId = brandString<CaseId>(matterId)
    const figureId = brandString<FigureId>('fig-1')
    const op = (xMm: number): AnnotationPatchOp => ({
      op: 'move-annotation',
      annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
      to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm, yMm: 62 } },
    })
    const request = (requestId: string, snapshot: typeof base, xMm: number): AnnotationPatchRequest => ({
      version: WORKBENCH_DTO_V2,
      requestId,
      caseId,
      figureId,
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
      svgSha256: snapshot.svgSha256,
      patch: {
        version: 1,
        artifactRef: snapshot.artifactRef,
        artifactDigest: snapshot.artifactDigest,
        ops: [op(xMm)],
        unresolved: [],
      },
    })
    const applied = await service.applyAnnotationPatch(request('negative-patch-1', base, 20), signal)
    expect(applied.status).toBe('awaiting-approval')
    expect(applied.error).toBeUndefined()
    const current = applied.snapshot
    if (current === undefined || applied.artifactDigest === undefined) throw new Error('missing shadow snapshot')

    expect(await service.applyAnnotationPatch(request('negative-patch-1', base, 24), signal))
      .toMatchObject({ status: 'conflict' })
    expect(await service.applyAnnotationPatch(request('stale-patch-1', base, 24), signal))
      .toMatchObject({ status: 'stale' })
    expect(await service.applyAnnotationPatch({ ...request('bad-svg-1', current, 22), svgSha256: '0'.repeat(64) }, signal))
      .toMatchObject({ status: 'stale' })
    const semanticMismatch: RevisionApprovalRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'bad-semantic-1',
      caseId,
      figureId,
      artifactRef: current.artifactRef,
      artifactDigest: current.artifactDigest,
      semanticDigest: '0'.repeat(64),
    }
    expect(await service.approveRevision(semanticMismatch, signal)).toMatchObject({
      status: 'stale',
      error: { code: 'STALE_VERSION' },
    })

    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const writer = managedWriterFor(context, workspace, reader)
    const controller = new AbortController()
    controller.abort()
    await expect(writer.applyAnnotationPatch(request('aborted-patch-1', current, 22), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    await expect(writer.approveRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'aborted-approve-1',
      caseId,
      figureId,
      artifactRef: current.artifactRef,
      artifactDigest: current.artifactDigest,
      semanticDigest: current.pdir.semanticDigest,
    }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(await writer.applyAnnotationPatch({ ...request('invalid-id', current, 22), requestId: 'invalid id' }, signal))
      .toMatchObject({ status: 'rejected', error: { code: 'INVALID_INPUT' } })

    const noSigner = managedWriterFor(context, workspace, reader, { approvalIssuer: '', approvalKey: '' })
    expect(await noSigner.approveRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'no-signer-1',
      caseId,
      figureId,
      artifactRef: current.artifactRef,
      artifactDigest: current.artifactDigest,
      semanticDigest: current.pdir.semanticDigest,
    }, signal)).toMatchObject({ status: 'rejected', error: { code: 'APPROVAL_REQUIRED' } })

    const approvalRequest: RevisionApprovalRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'negative-approve-1',
      caseId,
      figureId,
      artifactRef: current.artifactRef,
      artifactDigest: current.artifactDigest,
      semanticDigest: current.pdir.semanticDigest,
      reviewer: 'reviewer-one',
    }
    expect((await service.approveRevision(approvalRequest, signal)).status).toBe('applied')
    expect(await service.approveRevision({ ...approvalRequest, reviewer: 'reviewer-two' }, signal))
      .toMatchObject({ status: 'conflict' })
  }, 60_000)

  it('rejects committed operations whose candidate or drawing artifact is missing', async () => {
    const workspace = await tempRoot('dsh-managed-corrupt-commit-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-corrupt-commit-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const firstMatter = brandString<MatterId>('matter_11111111111111111111111111111111')
    const secondMatter = brandString<MatterId>('matter_22222222222222222222222222222222')
    const first = await ingestLegacyCase(context, workspace, UTILITY_CASE, firstMatter)
    const second = await ingestLegacyCase(context, workspace, UTILITY_CASE, secondMatter)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const firstBase = await reader.readFigureSnapshot(firstMatter, 'fig-1')
    const secondBase = await reader.readFigureSnapshot(secondMatter, 'fig-1')
    const makeRequest = (caseId: CaseId, base: typeof firstBase, requestId: string): AnnotationPatchRequest => ({
      version: WORKBENCH_DTO_V2,
      requestId,
      caseId,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1 as const,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation' as const,
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    })
    const firstCaseId = brandString<CaseId>(firstMatter)
    const secondCaseId = brandString<CaseId>(secondMatter)

    const missingCandidateRequest = makeRequest(firstCaseId, firstBase, 'corrupt-missing-candidate')
    const missingCandidateCommit = operationIdFor('figure.patch.commit', missingCandidateRequest.requestId)
    const missingCandidateStart = await context.patentCase.beginOperation(
      operationWithId(missingCandidateCommit, firstMatter),
    )
    await first.host.publishCaseCommit(missingCandidateStart.context, workspace, record('case.commit', {
      operationId: missingCandidateStart.context.operationId,
      parentCommitIds: [first.commitDigest],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const missingCandidate = await managedWriterFor(context, workspace, reader)
      .applyAnnotationPatch(missingCandidateRequest)
    expectRejection(missingCandidate, {
      status: 'rejected',
      code: 'ARTIFACT_UNREADABLE',
      message: '缺少对应候选',
    })

    const missingArtifactRequest = makeRequest(secondCaseId, secondBase, 'corrupt-missing-artifact')
    const patchOperationId = operationIdFor('figure.patch', missingArtifactRequest.requestId)
    const commitOperationId = operationIdFor('figure.patch.commit', missingArtifactRequest.requestId)
    const baseRevisions = [{
      resourceId: second.projectionResourceId,
      revisionId: second.projectionRevisionId,
    }]
    const requestDigest = operationDigest({
      kind: 'figure.patch',
      request: missingArtifactRequest,
      baseRevisions,
    })
    const scope = await createCaseToolScope(context.patentCase, {
      operation: {
        operationId: patchOperationId,
        requestDigest,
        matterId: secondMatter,
        projectId: null,
        baseRevisions,
        restrictionGeneration: 0,
        action: 'figure.patch',
      },
      workspaceRoot: workspace,
      producer: writerProducer,
    })
    await scope.registerCandidate()
    const missingArtifactStart = await context.patentCase.beginOperation(
      operationWithId(commitOperationId, secondMatter),
    )
    await second.host.publishCaseCommit(missingArtifactStart.context, workspace, record('case.commit', {
      operationId: missingArtifactStart.context.operationId,
      parentCommitIds: [second.commitDigest],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const missingArtifact = await managedWriterFor(context, workspace, reader)
      .applyAnnotationPatch(missingArtifactRequest)
    expectRejection(missingArtifact, {
      status: 'rejected',
      code: 'ARTIFACT_UNREADABLE',
      message: '缺少图面制品',
    })
  }, 60_000)

  it('rejects a candidate that has no artifact before commit for patch and approval', async () => {
    const workspace = await tempRoot('dsh-managed-candidate-only-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-candidate-only-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const patchMatter = brandString<MatterId>('matter_33333333333333333333333333333333')
    const approveMatter = brandString<MatterId>('matter_44444444444444444444444444444444')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, patchMatter)
    await ingestLegacyCase(context, workspace, UTILITY_CASE, approveMatter)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const patchBase = await reader.readFigureSnapshot(patchMatter, 'fig-1')
    const patchRequest: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'candidate-only-patch',
      caseId: brandString<CaseId>(patchMatter),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: patchBase.artifactRef,
      artifactDigest: patchBase.artifactDigest,
      svgSha256: patchBase.svgSha256,
      patch: {
        version: 1,
        artifactRef: patchBase.artifactRef,
        artifactDigest: patchBase.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    }
    const patchState = await reader.readManagedRevisionState(patchMatter, 'fig-1')
    const patchRevisions = [{
      resourceId: patchState.projectionResourceId,
      revisionId: patchState.projectionRevisionId,
    }]
    const patchScope = await createCaseToolScope(context.patentCase, {
      operation: {
        operationId: operationIdFor('figure.patch', patchRequest.requestId),
        requestDigest: operationDigest({ kind: 'figure.patch', request: patchRequest, baseRevisions: patchRevisions }),
        matterId: patchMatter,
        projectId: null,
        baseRevisions: patchRevisions,
        restrictionGeneration: patchState.restrictionGeneration,
        action: 'figure.patch',
      },
      workspaceRoot: workspace,
      producer: writerProducer,
    })
    await patchScope.registerCandidate()
    expectRejection(await managedWriterFor(context, workspace, reader).applyAnnotationPatch(patchRequest), {
      status: 'rejected',
      code: 'ARTIFACT_UNREADABLE',
      message: '修订候选缺少图面制品',
    })

    const approveBase = await reader.readFigureSnapshot(approveMatter, 'fig-1')
    const approveRequest: RevisionApprovalRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'candidate-only-approve',
      caseId: brandString<CaseId>(approveMatter),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: approveBase.artifactRef,
      artifactDigest: approveBase.artifactDigest,
      semanticDigest: approveBase.pdir.semanticDigest,
    }
    const approveState = await reader.readManagedRevisionState(approveMatter, 'fig-1')
    const approveRevisions = [{
      resourceId: approveState.projectionResourceId,
      revisionId: approveState.projectionRevisionId,
    }]
    const approveScope = await createCaseToolScope(context.patentCase, {
      operation: {
        operationId: operationIdFor('figure.approve', approveRequest.requestId),
        requestDigest: operationDigest({ kind: 'figure.approve', request: approveRequest, baseRevisions: approveRevisions }),
        matterId: approveMatter,
        projectId: null,
        baseRevisions: approveRevisions,
        restrictionGeneration: approveState.restrictionGeneration,
        action: 'figure.approve',
      },
      workspaceRoot: workspace,
      producer: writerProducer,
    })
    await approveScope.registerCandidate()
    expectRejection(await managedWriterFor(context, workspace, reader).approveRevision(approveRequest), {
      status: 'rejected',
      code: 'ARTIFACT_UNREADABLE',
      message: '审批候选缺少已审批制品',
    })
  }, 60_000)

  it('rejects committed approvals whose candidate or approved artifact is missing', async () => {
    const workspace = await tempRoot('dsh-managed-corrupt-approve-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-corrupt-approve-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const firstMatter = brandString<MatterId>('matter_12121212121212121212121212121212')
    const secondMatter = brandString<MatterId>('matter_34343434343434343434343434343434')
    const first = await ingestLegacyCase(context, workspace, UTILITY_CASE, firstMatter)
    const second = await ingestLegacyCase(context, workspace, UTILITY_CASE, secondMatter)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const requestFor = (matterId: MatterId, base: Awaited<ReturnType<ManagedWorkbenchCaseReader['readFigureSnapshot']>>, requestId: string): RevisionApprovalRequest => ({
      version: WORKBENCH_DTO_V2,
      requestId,
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      semanticDigest: base.pdir.semanticDigest,
      reviewer: 'corrupt-approval-reviewer',
    })
    const firstRequest = requestFor(firstMatter, await reader.readFigureSnapshot(firstMatter, 'fig-1'), 'corrupt-approve-candidate')
    const firstCommit = await context.patentCase.beginOperation(operationWithId(
      operationIdFor('figure.approve.commit', firstRequest.requestId),
      firstMatter,
    ))
    await first.host.publishCaseCommit(firstCommit.context, workspace, record('case.commit', {
      operationId: firstCommit.context.operationId,
      parentCommitIds: [first.commitDigest],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    expectRejection(await managedWriterFor(context, workspace, reader).approveRevision(firstRequest), {
      status: 'rejected',
      code: 'ARTIFACT_UNREADABLE',
      message: '已提交审批缺少',
    })

    const secondRequest = requestFor(secondMatter, await reader.readFigureSnapshot(secondMatter, 'fig-1'), 'corrupt-approve-artifact')
    const secondState = await reader.readManagedRevisionState(secondMatter, 'fig-1')
    const secondRevisions = [{
      resourceId: secondState.projectionResourceId,
      revisionId: secondState.projectionRevisionId,
    }]
    const secondScope = await createCaseToolScope(context.patentCase, {
      operation: {
        operationId: operationIdFor('figure.approve', secondRequest.requestId),
        requestDigest: operationDigest({ kind: 'figure.approve', request: secondRequest, baseRevisions: secondRevisions }),
        matterId: secondMatter,
        projectId: null,
        baseRevisions: secondRevisions,
        restrictionGeneration: secondState.restrictionGeneration,
        action: 'figure.approve',
      },
      workspaceRoot: workspace,
      producer: writerProducer,
    })
    await secondScope.registerCandidate()
    const secondCommit = await context.patentCase.beginOperation(operationWithId(
      operationIdFor('figure.approve.commit', secondRequest.requestId),
      secondMatter,
    ))
    await second.host.publishCaseCommit(secondCommit.context, workspace, record('case.commit', {
      operationId: secondCommit.context.operationId,
      parentCommitIds: [second.commitDigest],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    expectRejection(await managedWriterFor(context, workspace, reader).approveRevision(secondRequest), {
      status: 'rejected',
      code: 'ARTIFACT_UNREADABLE',
      message: '已提交审批缺少',
    })
  }, 60_000)

  it('rejects stale review candidates even when their artifact still reads and binds cleanly', async () => {
    const workspace = await tempRoot('dsh-managed-stale-candidate-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-stale-candidate-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const patchMatter = brandString<MatterId>('matter_56565656565656565656565656565656')
    const approveMatter = brandString<MatterId>('matter_78787878787878787878787878787878')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, patchMatter)
    await ingestLegacyCase(context, workspace, UTILITY_CASE, approveMatter)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const advance = async (matterId: MatterId, state: Awaited<ReturnType<ManagedWorkbenchCaseReader['readManagedRevisionState']>>) => {
      const advanced = await putProjectionResource(context, workspace, matterId, {
        ...state.projection,
        title: '后续投影',
      }, {
        resourceId: state.projectionResourceId,
        parentRevisionIds: [state.projectionRevisionId],
      })
      const parent = state.commitHeads[0]
      if (parent === undefined) throw new Error('missing commit head')
      const commit = await context.patentCase.beginOperation(operationWithId(
        operationIdFor('test.advance', String(advanced.revisionId)),
        matterId,
      ))
      await createCaseHostWriter(context.patentCase).publishCaseCommit(commit.context, workspace, record('case.commit', {
        operationId: commit.context.operationId,
        parentCommitIds: [parent],
        revisions: [advanced],
        recordRefs: [],
        restrictionGeneration: 0,
      }))
    }

    const patchBase = await reader.readFigureSnapshot(patchMatter, 'fig-1')
    const patchRequest: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'stale-reviewed-patch',
      caseId: brandString<CaseId>(patchMatter),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: patchBase.artifactRef,
      artifactDigest: patchBase.artifactDigest,
      svgSha256: patchBase.svgSha256,
      patch: {
        version: 1,
        artifactRef: patchBase.artifactRef,
        artifactDigest: patchBase.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    }
    const patchState = await reader.readManagedRevisionState(patchMatter, 'fig-1')
    const patchRevisions = [{ resourceId: patchState.projectionResourceId, revisionId: patchState.projectionRevisionId }]
    const patchScope = await createCaseToolScope(context.patentCase, {
      operation: {
        operationId: operationIdFor('figure.patch', patchRequest.requestId),
        requestDigest: operationDigest({ kind: 'figure.patch', request: patchRequest, baseRevisions: patchRevisions }),
        matterId: patchMatter,
        projectId: null,
        baseRevisions: patchRevisions,
        restrictionGeneration: patchState.restrictionGeneration,
        action: 'figure.patch',
      },
      workspaceRoot: workspace,
      producer: writerProducer,
    })
    await patchScope.artifacts.putContentAddressed('drawing_artifact', JSON.stringify(patchState.current.artifact))
    await patchScope.registerCandidate()
    await advance(patchMatter, patchState)
    expectRejection(await managedWriterFor(context, workspace, reader).applyAnnotationPatch(patchRequest), {
      status: 'stale',
      code: 'STALE_VERSION',
      message: '候选已落后',
    })

    const approveBase = await reader.readFigureSnapshot(approveMatter, 'fig-1')
    const approveRequest: RevisionApprovalRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'stale-reviewed-approve',
      caseId: brandString<CaseId>(approveMatter),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: approveBase.artifactRef,
      artifactDigest: approveBase.artifactDigest,
      semanticDigest: approveBase.pdir.semanticDigest,
    }
    const approveState = await reader.readManagedRevisionState(approveMatter, 'fig-1')
    const approveRevisions = [{ resourceId: approveState.projectionResourceId, revisionId: approveState.projectionRevisionId }]
    const approveScope = await createCaseToolScope(context.patentCase, {
      operation: {
        operationId: operationIdFor('figure.approve', approveRequest.requestId),
        requestDigest: operationDigest({ kind: 'figure.approve', request: approveRequest, baseRevisions: approveRevisions }),
        matterId: approveMatter,
        projectId: null,
        baseRevisions: approveRevisions,
        restrictionGeneration: approveState.restrictionGeneration,
        action: 'figure.approve',
      },
      workspaceRoot: workspace,
      producer: writerProducer,
    })
    await approveScope.artifacts.putContentAddressed('drawing_artifact', JSON.stringify(approveState.current.artifact))
    await approveScope.registerCandidate()
    await advance(approveMatter, approveState)
    expectRejection(await managedWriterFor(context, workspace, reader).approveRevision(approveRequest), {
      status: 'stale',
      code: 'STALE_VERSION',
      message: '审批候选已落后',
    })
  }, 60_000)

  it('rejects re-signing an already confirmed artifact through the guarded builder', async () => {
    const workspace = await tempRoot('dsh-managed-resign-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-resign-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_90909090909090909090909090909090')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const base = await reader.readFigureSnapshot(matterId, 'fig-1')
    const result = await managedWriterFor(context, workspace, reader).approveRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'resign-confirmed',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      semanticDigest: base.pdir.semanticDigest,
    })
    expectRejection(result, {
      status: 'rejected',
      code: 'APPROVAL_REQUIRED',
      message: '重新审批失败',
    })
  }, 60_000)

  it('stops before commit and before the second materialization when cancellation arrives', async () => {
    const workspace = await tempRoot('dsh-managed-cancel-boundaries-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-cancel-boundaries-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const beforeCommitMatter = brandString<MatterId>('matter_abababababababababababababababab')
    const beforeSecondWriteMatter = brandString<MatterId>('matter_cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, beforeCommitMatter)
    await ingestLegacyCase(context, workspace, UTILITY_CASE, beforeSecondWriteMatter)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const signalAbortingAtRead = (targetRead: number): AbortSignal => {
      const controller = new AbortController()
      let reads = 0
      return new Proxy(controller.signal, {
        get(target, property) {
          if (property === 'aborted') {
            reads += 1
            if (reads === targetRead) controller.abort()
            return target.aborted
          }
          if (property === 'throwIfAborted') return () => { target.throwIfAborted() }
          return undefined
        },
      })
    }
    const requestFor = (matterId: MatterId, base: Awaited<ReturnType<ManagedWorkbenchCaseReader['readFigureSnapshot']>>, requestId: string): AnnotationPatchRequest => ({
      version: WORKBENCH_DTO_V2,
      requestId,
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    })
    const beforeCommit = requestFor(
      beforeCommitMatter,
      await reader.readFigureSnapshot(beforeCommitMatter, 'fig-1'),
      'cancel-before-commit',
    )
    await expect(managedWriterFor(context, workspace, reader).applyAnnotationPatch(beforeCommit, signalAbortingAtRead(3)))
      .rejects.toMatchObject({ name: 'AbortError' })

    const beforeSecondWrite = requestFor(
      beforeSecondWriteMatter,
      await reader.readFigureSnapshot(beforeSecondWriteMatter, 'fig-1'),
      'cancel-before-second-materialize',
    )
    await expect(managedWriterFor(context, workspace, reader).applyAnnotationPatch(beforeSecondWrite, signalAbortingAtRead(4)))
      .rejects.toMatchObject({ name: 'AbortError' })
  }, 60_000)

  it('approves a current shadow whose legacy projection omits delivery eligibility and rejects narrow approvals', async () => {
    const workspace = await tempRoot('dsh-managed-direct-approve-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-direct-approve-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const directMatter = brandString<MatterId>('matter_55555555555555555555555555555555')
    const narrowMatter = brandString<MatterId>('matter_66666666666666666666666666666666')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, directMatter)
    await ingestLegacyCase(context, workspace, UTILITY_CASE, narrowMatter)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const directBase = await reader.readFigureSnapshot(directMatter, 'fig-1')
    const shadow = await managedWriterFor(context, workspace, reader).applyAnnotationPatch({
      version: WORKBENCH_DTO_V2,
      requestId: 'legacy-shadow-for-approval',
      caseId: brandString<CaseId>(directMatter),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: directBase.artifactRef,
      artifactDigest: directBase.artifactDigest,
      svgSha256: directBase.svgSha256,
      patch: {
        version: 1,
        artifactRef: directBase.artifactRef,
        artifactDigest: directBase.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    })
    expect(shadow).toMatchObject({ status: 'awaiting-approval' })
    const shadowState = await reader.readManagedRevisionState(directMatter, 'fig-1')
    const legacyProjection: ManagedWorkbenchProjection = {
      ...shadowState.projection,
      figures: shadowState.projection.figures.map((figure) => {
        const { deliveryEligible: _deliveryEligible, ...rest } = figure
        return rest
      }),
    }
    const legacyRevision = await putProjectionResource(context, workspace, directMatter, legacyProjection, {
      resourceId: shadowState.projectionResourceId,
      parentRevisionIds: [shadowState.projectionRevisionId],
    })
    const legacyCommit = await context.patentCase.beginOperation(operationWithId(
      operationIdFor('legacy.projection', 'strip-delivery-eligibility'),
      directMatter,
    ))
    const shadowHead = shadowState.commitHeads[0]
    if (shadowHead === undefined) throw new Error('missing shadow commit head')
    await createCaseHostWriter(context.patentCase).publishCaseCommit(legacyCommit.context, workspace, record('case.commit', {
      operationId: legacyCommit.context.operationId,
      parentCommitIds: [shadowHead],
      revisions: [legacyRevision],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const direct = await managedWriterFor(context, workspace, new ManagedWorkbenchCaseReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
    })).approveRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'direct-approve',
      caseId: brandString<CaseId>(directMatter),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: shadow.snapshot?.artifactRef ?? '',
      artifactDigest: shadow.snapshot?.artifactDigest ?? '',
      semanticDigest: shadow.snapshot?.pdir.semanticDigest ?? '',
      reviewer: 'direct-reviewer',
    })
    expect(direct).toMatchObject({ status: 'applied', approvalRequired: false })
    expect(direct.snapshot?.pdir.semantic.document.semanticConfirmation).toBeDefined()

    const narrowBase = await reader.readFigureSnapshot(narrowMatter, 'fig-1')
    const narrowCaseId = brandString<CaseId>(narrowMatter)
    const narrow = await managedWriterFor(context, workspace, reader).applyAnnotationPatch({
      version: WORKBENCH_DTO_V2,
      requestId: 'narrow-relabel',
      caseId: narrowCaseId,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: narrowBase.artifactRef,
      artifactDigest: narrowBase.artifactDigest,
      svgSha256: narrowBase.svgSha256,
      mode: 'narrow',
      patch: {
        version: 1,
        artifactRef: narrowBase.artifactRef,
        artifactDigest: narrowBase.artifactDigest,
        ops: [{
          op: 'relabel',
          componentId: brandString<ComponentId>('section_part_fig-1_0'),
          name: '外壳',
        }],
        unresolved: [],
      },
    })
    expect(narrow).toMatchObject({ status: 'awaiting-approval' })
    expect(narrow.snapshot?.artifactRef).toBeDefined()
    const rejected = await managedWriterFor(context, workspace, reader).approveRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'narrow-approve',
      caseId: narrowCaseId,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: narrow.snapshot?.artifactRef ?? '',
      artifactDigest: narrow.snapshot?.artifactDigest ?? '',
      semanticDigest: narrow.snapshot?.pdir.semanticDigest ?? '',
    })
    expectRejection(rejected, {
      status: 'rejected',
      code: 'OPERATION_NOT_ALLOWED',
      message: '交付资格',
    })
  }, 60_000)

  it('refuses to commit while the package has multiple global commit heads', async () => {
    const workspace = await tempRoot('dsh-managed-heads-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-heads-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_77777777777777777777777777777777')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    for (const suffix of ['a', 'b']) {
      const start = await context.patentCase.beginOperation(operationWithId(
        operationIdFor(`side.${suffix}`, suffix),
        matterId,
      ))
      await ingested.host.publishCaseCommit(start.context, workspace, record('case.commit', {
        operationId: start.context.operationId,
        parentCommitIds: [ingested.commitDigest],
        revisions: [],
        recordRefs: [],
        restrictionGeneration: 0,
      }))
    }
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const base = await reader.readFigureSnapshot(matterId, 'fig-1')
    const applied = await managedWriterFor(context, workspace, reader).applyAnnotationPatch({
      version: WORKBENCH_DTO_V2,
      requestId: 'multi-head-patch',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    })
    expectRejection(applied, {
      status: 'conflict',
      code: 'CONFLICT',
      message: '多个提交头部',
    })
  }, 60_000)

  it('honors cancellation after reading state and defaults omitted signer options to disabled', async () => {
    const workspace = await tempRoot('dsh-managed-cancel-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-cancel-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_88888888888888888888888888888888')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const reader = new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const base = await reader.readFigureSnapshot(matterId, 'fig-1')
    const request: AnnotationPatchRequest = {
      version: WORKBENCH_DTO_V2,
      requestId: 'abort-after-state',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: base.artifactRef,
      artifactDigest: base.artifactDigest,
      svgSha256: base.svgSha256,
      patch: {
        version: 1,
        artifactRef: base.artifactRef,
        artifactDigest: base.artifactDigest,
        ops: [{
          op: 'move-annotation',
          annotationId: brandString<AnnotationId>('ann:fig-1:label:0'),
          to: { viewId: brandString<ViewId>('view:fig-1'), positionHintMm: { xMm: 20, yMm: 62 } },
        }],
        unresolved: [],
      },
    }
    const originalRead = reader.readManagedRevisionState.bind(reader)
    const controller = new AbortController()
    reader.readManagedRevisionState = async (...args) => {
      const state = await originalRead(...args)
      controller.abort()
      return state
    }
    await expect(managedWriterFor(context, workspace, reader).applyAnnotationPatch(request, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })

    const disabled = new ManagedWorkbenchRevisionWriter({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
      reader: new ManagedWorkbenchCaseReader({ patentCase: context.patentCase, workspaceRoot: workspace }),
      producer: writerProducer,
    })
    expect(await disabled.applyAnnotationPatch({ ...request, requestId: 'disabled-default' })).toMatchObject({
      status: 'rejected',
      error: { code: 'OPERATION_NOT_ALLOWED' },
    })
    expect(await disabled.approveRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'disabled-approve-default',
      caseId: request.caseId,
      figureId: request.figureId,
      artifactRef: request.artifactRef,
      artifactDigest: request.artifactDigest,
      semanticDigest: base.pdir.semanticDigest,
    })).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
  }, 60_000)

  it('follows a linear successor projection without treating history as a branch', async () => {
    const workspace = await tempRoot('dsh-managed-ambiguous-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-ambiguous-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const second = await putProjectionResource(context, workspace, matterId, {
      schemaVersion: 1,
      legacyCaseId: UTILITY_CASE,
      title: '第二投影',
      applicationType: 'utility_model',
      figures: [],
      artifacts: [],
      sources: [],
    }, {
      resourceId: ingested.projectionResourceId,
      parentRevisionIds: [ingested.projectionRevisionId],
    })
    const write = await ingested.patentCase.beginOperation(operation(matterId))
    const commit = record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [ingested.commitDigest],
      revisions: [second],
      recordRefs: [],
      restrictionGeneration: 0,
    })
    await ingested.host.publishCaseCommit(write.context, workspace, commit)
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    expect((await service.readCaseSummary(matterId, signal)).title).toBe('第二投影')
  })

  it('rejects branching projections, duplicate projection resources, and cases without one', async () => {
    const workspace = await tempRoot('dsh-managed-branch-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-branch-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const branchProjection = (title: string) => ({
      schemaVersion: 1,
      legacyCaseId: UTILITY_CASE,
      title,
      applicationType: 'utility_model',
      figures: [],
      artifacts: [],
      sources: [],
    })
    const firstBranch = await putProjectionResource(context, workspace, matterId, branchProjection('分支 A'), {
      resourceId: ingested.projectionResourceId,
      parentRevisionIds: [ingested.projectionRevisionId],
    })
    const secondBranch = await putProjectionResource(context, workspace, matterId, branchProjection('分支 B'), {
      resourceId: ingested.projectionResourceId,
      parentRevisionIds: [ingested.projectionRevisionId],
    })
    for (const revision of [firstBranch, secondBranch]) {
      const write = await ingested.patentCase.beginOperation(operation(matterId))
      await ingested.host.publishCaseCommit(write.context, workspace, record('case.commit', {
        operationId: write.context.operationId,
        parentCommitIds: [ingested.commitDigest],
        revisions: [revision],
        recordRefs: [],
        restrictionGeneration: 0,
      }))
    }
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const conflict = await service.readCaseSummary(matterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(conflict)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const emptyMatterId = brandString<MatterId>('matter_ffffffffffffffffffffffffffffffff')
    const create = await ingested.patentCase.beginOperation(operation(emptyMatterId))
    await ingested.host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId: emptyMatterId,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    }))
    const missing = await service.readCaseSummary(emptyMatterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(missing)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    const duplicateMatterId = brandString<MatterId>('matter_99999999999999999999999999999888')
    const duplicateIngested = await ingestLegacyCase(context, workspace, FIGURELESS_CASE, duplicateMatterId)
    const extraProjection = await putProjectionResource(context, workspace, duplicateMatterId, branchProjection('另一资源'))
    const extraWrite = await duplicateIngested.patentCase.beginOperation(operation(duplicateMatterId))
    await duplicateIngested.host.publishCaseCommit(extraWrite.context, workspace, record('case.commit', {
      operationId: extraWrite.context.operationId,
      parentCommitIds: [duplicateIngested.commitDigest],
      revisions: [extraProjection],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const duplicate = await service.readCaseSummary(duplicateMatterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(duplicate)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const uncommittedMatterId = brandString<MatterId>(`matter_${'7'.repeat(32)}`)
    const uncommittedCreate = await context.patentCase.beginOperation(operation(uncommittedMatterId))
    await createCaseHostWriter(context.patentCase).initializeCasePackage(
      uncommittedCreate.context,
      workspace,
      record('case.bootstrap', {
        matterId: uncommittedMatterId,
        source: { kind: 'new' },
        operationId: uncommittedCreate.context.operationId,
      }),
    )
    await putProjectionResource(context, workspace, uncommittedMatterId, branchProjection('未提交'))
    const uncommitted = await service.readCaseSummary(uncommittedMatterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(uncommitted)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    const duplicateDefinitionMatterId = brandString<MatterId>(`matter_${'6'.repeat(32)}`)
    const duplicateCreate = await context.patentCase.beginOperation(operation(duplicateDefinitionMatterId))
    const duplicateHost = createCaseHostWriter(context.patentCase)
    await duplicateHost.initializeCasePackage(duplicateCreate.context, workspace, record('case.bootstrap', {
      matterId: duplicateDefinitionMatterId,
      source: { kind: 'new' },
      operationId: duplicateCreate.context.operationId,
    }))
    const sharedResourceId = context.patentCase.createId('resource')
    for (const createdAt of ['2026-12-20T00:00:00.000Z', '2026-12-20T00:01:00.000Z']) {
      const resourceOp = await context.patentCase.beginOperation(operation(duplicateDefinitionMatterId))
      await duplicateHost.putCaseRecord(resourceOp.context, workspace, record('case.resource', {
        resourceId: sharedResourceId,
        scope: 'shared',
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: resourceOp.context.operationId,
      }, createdAt))
    }
    const duplicateDefinition = await service.readCaseSummary(duplicateDefinitionMatterId, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(duplicateDefinition)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
  })
})

function stubPatentCase(
  readCaseProjection: () => Promise<never> = () => Promise.reject(new Error('unused')),
): PatentCase {
  const stub: Pick<PatentCase, 'listAuthorizedCases' | 'readCaseProjection' | 'readCaseRevision'> = {
    listAuthorizedCases: () => Promise.resolve([]),
    readCaseProjection,
    readCaseRevision: () => Promise.reject(new Error('unused')),
  }
  return stub as PatentCase
}

function mutateProjection(mutator: (projection: ReturnType<typeof baseProjection>) => void): unknown {
  const projection = structuredClone(baseProjection())
  mutator(projection)
  return projection
}

describe('managed projection validation and error mapping', () => {
  it('supports optional manifest and pointer fields and sorts figures deterministically', async () => {
    const workspace = await tempRoot('dsh-managed-options-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-options-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const baseMatter = brandString<MatterId>('matter_11111111111111111111111111111111')
    await minimalCase(context, workspace, baseMatter, { projection: baseProjection() })
    const baseSummary = await service.readCaseSummary(baseMatter, signal)
    expect(baseSummary.title).toBeUndefined()
    expect(baseSummary.abstractFigureNumber).toBeUndefined()

    const richMatter = brandString<MatterId>('matter_22222222222222222222222222222222')
    const projection = baseProjection()
    const specification = { ref: 'figure-sources/test.spec.md', sha256: '4'.repeat(64) }
    const first = projection.figures[0] as ReturnType<typeof baseProjection>['figures'][number] & {
      panelSuffix?: string
      deliveryEligible?: boolean
    }
    const rich = {
      ...projection,
      title: '受管案件',
      abstractFigureNumber: 1,
      figures: [
        {
          ...first,
          figureId: 'fig-b',
          panelSuffix: 'B',
          deliveryEligible: true,
          sources: { ...first.sources, specification },
        },
        {
          ...first,
          figureId: 'fig-a',
          panelSuffix: 'A',
        },
      ],
      sources: [
        ...projection.sources,
        {
          ...specification,
          resourceId: RESOURCE_ID,
          revisionId: REVISION_ID,
        },
      ],
    }
    await minimalCase(context, workspace, richMatter, { projection: rich })
    const richSummary = await service.readCaseSummary(richMatter, signal)
    expect(richSummary.title).toBe('受管案件')
    expect(richSummary.abstractFigureNumber).toBe(1)
    expect(richSummary.currentVersions.map(version => version.figureId)).toEqual(['fig-a', 'fig-b'])
  })

  it('rejects malformed or unsupported projection records before exposing them', async () => {
    const workspace = await tempRoot('dsh-managed-malformed-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-malformed-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const mutations: Array<(projection: ReturnType<typeof baseProjection>) => void> = [
      (projection) => { projection.schemaVersion = 2 },
      (projection) => { projection.artifacts.push({ ...projection.artifacts[0]! }) },
      (projection) => { projection.sources.push({ ...projection.sources[0]! }) },
      (projection) => { projection.figures.push({ ...projection.figures[0]!, figureNumber: 2 }) },
      (projection) => { projection.figures.push({ ...projection.figures[0]!, figureId: 'fig-2' }) },
      (projection) => { projection.figures[0]!.artifactRef = `drawing_artifact@${'f'.repeat(64)}` },
      (projection) => { projection.figures[0]!.sources.input.ref = 'figure-sources/missing.input.json' },
      (projection) => { projection.figures[0]!.sources.input.sha256 = 'f'.repeat(64) },
    ]
    let index = 1
    for (const mutate of mutations) {
      const matterId = brandString<MatterId>(`matter_${String(index).padStart(32, '0')}`)
      index += 1
      await minimalCase(context, workspace, matterId, { projection: mutateProjection(mutate) })
      const failure = await service.readCaseSummary(matterId, signal).catch((error: unknown) => error)
      expect(remoteErrorOf(failure), String(index)).toMatchObject({
        code: 'workbench/request-failed',
        details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
      })
    }

    const unsupportedMatter = brandString<MatterId>('matter_99999999999999999999999999999999')
    await minimalCase(context, workspace, unsupportedMatter, {
      projection: baseProjection(),
      requires: ['future.cap'],
    })
    const unsupported = await service.readCaseSummary(unsupportedMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(unsupported)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'ARTIFACT_UNREADABLE',
          details: { patentCaseCode: 'FORMAT_UNSUPPORTED' },
        },
      },
    })

    const malformedJsonMatter = brandString<MatterId>(`matter_${'8'.repeat(32)}`)
    const malformedCreate = await context.patentCase.beginOperation(operation(malformedJsonMatter))
    const host = createCaseHostWriter(context.patentCase)
    await host.initializeCasePackage(malformedCreate.context, workspace, record('case.bootstrap', {
      matterId: malformedJsonMatter,
      source: { kind: 'new' },
      operationId: malformedCreate.context.operationId,
    }))
    const badProjection = await putProjectionResource(context, workspace, malformedJsonMatter, undefined, {
      rawText: '{not-json',
    })
    const malformedCommit = await context.patentCase.beginOperation(operation(malformedJsonMatter))
    await host.publishCaseCommit(malformedCommit.context, workspace, record('case.commit', {
      operationId: malformedCommit.context.operationId,
      parentCommitIds: [],
      revisions: [badProjection],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const badJson = await service.readCaseSummary(malformedJsonMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(badJson)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const unsupportedResourceMatter = brandString<MatterId>(`matter_${'d'.repeat(32)}`)
    const unsupportedCreate = await context.patentCase.beginOperation(operation(unsupportedResourceMatter))
    await host.initializeCasePackage(unsupportedCreate.context, workspace, record('case.bootstrap', {
      matterId: unsupportedResourceMatter,
      source: { kind: 'new' },
      operationId: unsupportedCreate.context.operationId,
    }))
    const unsupportedResourceOp = await context.patentCase.beginOperation(operation(unsupportedResourceMatter))
    await host.putCaseRecord(unsupportedResourceOp.context, workspace, {
      ...record('case.resource', {
        resourceId: context.patentCase.createId('resource'),
        scope: 'shared',
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: unsupportedResourceOp.context.operationId,
      }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unsupportedResource = await service.readCaseSummary(unsupportedResourceMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(unsupportedResource)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'ARTIFACT_UNREADABLE',
          details: { patentCaseCode: 'FORMAT_UNSUPPORTED' },
        },
      },
    })

    const unsupportedDomainMatter = brandString<MatterId>(`matter_${'a'.repeat(32)}`)
    const domainCreate = await context.patentCase.beginOperation(operation(unsupportedDomainMatter))
    await host.initializeCasePackage(domainCreate.context, workspace, record('case.bootstrap', {
      matterId: unsupportedDomainMatter,
      source: { kind: 'new' },
      operationId: domainCreate.context.operationId,
    }))
    const domainOp = await context.patentCase.beginOperation(operation(unsupportedDomainMatter))
    await host.putCaseRecord(domainOp.context, workspace, {
      ...record('patent.test.note', { note: 'future capability' }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unsupportedDomain = await service.readCaseSummary(unsupportedDomainMatter, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(unsupportedDomain)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    const unrelatedResourceMatter = brandString<MatterId>(`matter_${'b'.repeat(32)}`)
    const unrelatedCreate = await context.patentCase.beginOperation(operation(unrelatedResourceMatter))
    await host.initializeCasePackage(unrelatedCreate.context, workspace, record('case.bootstrap', {
      matterId: unrelatedResourceMatter,
      source: { kind: 'new' },
      operationId: unrelatedCreate.context.operationId,
    }))
    const unrelatedOp = await context.patentCase.beginOperation(operation(unrelatedResourceMatter))
    await host.putCaseRecord(unrelatedOp.context, workspace, {
      ...record('case.resource', {
        resourceId: context.patentCase.createId('resource'),
        scope: 'shared',
        domainType: 'patent-writing',
        operationId: unrelatedOp.context.operationId,
      }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unrelatedResource = await service.readCaseSummary(unrelatedResourceMatter, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(unrelatedResource)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })
  })

  it('maps protocol, transport, and listing failures without hiding unreadable projections', async () => {
    const workspace = await tempRoot('dsh-managed-errors-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-errors-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const missingMatter = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    const missing = await service.readCaseSummary(missingMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(missing)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: { code: 'CASE_NOT_FOUND', details: { patentCaseCode: 'REFERENCE_MISSING' } },
      },
    })
    const invalidId = await service.readCaseSummary('legacy-case', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(invalidId)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    for (const code of ['AUTHORIZATION_DENIED', 'AUTHENTICATION_REQUIRED', 'CASE_NOT_ADOPTED', 'CONTENT_WAITING'] as const) {
      const reader = new ManagedWorkbenchCaseReader({
        patentCase: stubPatentCase(() => Promise.reject(new PatentCaseProtocolError(code, 'stub'))),
        workspaceRoot: workspace,
      })
      const failure = await reader.readCaseSummary(missingMatter).catch((error: unknown) => error)
      expect(failure, code).toBeInstanceOf(WorkbenchReadError)
      expect((failure as WorkbenchReadError).workbenchError).toMatchObject({
        code: code === 'CONTENT_WAITING' ? 'ARTIFACT_UNREADABLE' : 'OPERATION_NOT_ALLOWED',
        details: { patentCaseCode: code },
      })
    }
    const unknownReader = new ManagedWorkbenchCaseReader({
      patentCase: stubPatentCase(() => Promise.reject(new Error('boom'))),
      workspaceRoot: workspace,
    })
    const unknownFailure = await unknownReader.readCaseSummary(missingMatter).catch((error: unknown) => error)
    expect(unknownFailure).toMatchObject({ workbenchError: { code: 'ARTIFACT_UNREADABLE' } })

    const readableMatter = brandString<MatterId>('matter_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    const emptyMatter = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    const invalidMatter = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    await minimalCase(context, workspace, readableMatter, { projection: baseProjection() })
    const create = await context.patentCase.beginOperation(operation(emptyMatter))
    await createCaseHostWriter(context.patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
      matterId: emptyMatter,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    }))
    expect((await service.listCases(signal)).map(item => item.caseId)).toEqual([readableMatter])
    await minimalCase(context, workspace, invalidMatter, { projection: { schemaVersion: 2 } })
    const listFailure = await service.listCases(signal).catch((error: unknown) => error)
    expect(remoteErrorOf(listFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
  })

  it('distinguishes artifact, source, and revision integrity failures', async () => {
    const workspace = await tempRoot('dsh-managed-integrity-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-integrity-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const snapshot = await service.readFigureSnapshot(matterId, 'fig-1', signal)
    const missingArtifact = await service.readFigureVersionSnapshot(
      matterId,
      'fig-1',
      `drawing_artifact@${'f'.repeat(64)}`,
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(missingArtifact)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
    const wrongFigure = await service.readFigureVersionSnapshot(matterId, 'fig-2', snapshot.artifactRef, signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(wrongFigure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CROSS_CASE_REFERENCE' } },
    })

    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    const pointer = await readCurrentFigurePointerFile(join(legacyRoot, UTILITY_CASE, 'figure-sources/current/fig1.json'))
    if (pointer === undefined) throw new Error('missing fixture pointer')
    const svgRef = pointer.sources.svg.ref
    const svgSha = pointer.sources.svg.sha256
    expect((await probe.verify(matterId, svgRef, svgSha, 'SVG', 'svg')).present).toBe(true)
    const svgMismatch = await probe.verify(matterId, svgRef, '0'.repeat(64), 'SVG', 'svg').catch((error: unknown) => error)
    expect(svgMismatch).toMatchObject({ workbenchError: { code: 'SVG_HASH_MISMATCH' } })
    const sourceError = await probe.verify(matterId, svgRef, '0'.repeat(64), 'SVG', 'error').catch((error: unknown) => error)
    expect(sourceError).toMatchObject({ workbenchError: { code: 'ARTIFACT_UNREADABLE' } })
    expect(await probe.verify(matterId, svgRef, '0'.repeat(64), 'SVG', 'missing')).toEqual({ present: false })
    expect(await probe.verify(matterId, 'unknown-source', '0'.repeat(64), 'SVG', 'missing')).toEqual({ present: false })
    expect(await probe.checkSource(matterId, svgRef)).toContain('<svg')
    expect(await probe.checkSource(matterId, snapshot.artifactRef)).toContain('"caseId"')
    expect(await probe.checkSource(matterId, 'unknown-source')).toBeUndefined()

    const originalText = await readFile(join(legacyRoot, UTILITY_CASE, 'artifacts', `${snapshot.artifactRef}.json`), 'utf8')
    const originalArtifact = JSON.parse(originalText) as { readonly digests: { readonly artifactDigest: string } }
    const pathMatter = brandString<MatterId>('matter_ffffffffffffffffffffffffffffffff')
    const sourceEntries = (projection: ReturnType<typeof baseProjection>) => projection.sources.map(source => ({
      ...source,
      resourceId: RESOURCE_ID,
      revisionId: REVISION_ID,
    }))
    const withSingleArtifact = (
      artifactRef: string,
      artifactDigest: string,
    ) => {
      const projection = baseProjection()
      return {
        ...projection,
        figures: [{ ...projection.figures[0]!, artifactRef, artifactDigest }],
        artifacts: [{ ref: artifactRef, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
        sources: sourceEntries(projection),
      }
    }
    await minimalCase(context, workspace, pathMatter, {
      projection: withSingleArtifact(
        `drawing_artifact@${sha256Hex('{}')}`,
        originalArtifact.digests.artifactDigest,
      ),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const badJson = await service.readFigureSnapshot(pathMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(badJson)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })
  })

  it('checks artifact identity and source-map digests independently', async () => {
    const workspace = await tempRoot('dsh-managed-edges-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-edges-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const probe = new ManagedReaderProbe({ patentCase: context.patentCase, workspaceRoot: workspace })
    const pointer = await readCurrentFigurePointerFile(join(legacyRoot, UTILITY_CASE, 'figure-sources/current/fig1.json'))
    if (pointer === undefined) throw new Error('missing fixture pointer')
    const originalRef = pointer.artifactRef
    const originalText = await readFile(join(legacyRoot, UTILITY_CASE, 'artifacts', `${originalRef}.json`), 'utf8')
    const prettyText = JSON.stringify(JSON.parse(originalText), null, 2)
    const prettyRef = `drawing_artifact@${sha256Hex(prettyText)}`
    const projectionWithArtifact = (artifactRef: string, artifactDigest: string, legacyCaseId = 'demo-case') => {
      const projection = baseProjection()
      projection.legacyCaseId = legacyCaseId
      projection.figures[0]!.artifactRef = artifactRef
      projection.figures[0]!.artifactDigest = artifactDigest
      projection.artifacts = [{ ref: artifactRef, resourceId: RESOURCE_ID, revisionId: REVISION_ID }]
      return projection
    }
    const matterId = (last: string) => brandString<MatterId>(`matter_${last.repeat(32)}`)

    const digestMatter = matterId('1')
    await minimalCase(context, workspace, digestMatter, {
      projection: projectionWithArtifact(ARTIFACT_REF, 'd'.repeat(64)),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const digestFailure = await service.readFigureSnapshot(digestMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(digestFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const caseMatter = matterId('2')
    await minimalCase(context, workspace, caseMatter, {
      projection: projectionWithArtifact(originalRef, pointer.artifactDigest, 'different-case'),
      files: [{ text: originalText, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const caseFailure = await service.readFigureSnapshot(caseMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(caseFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CROSS_CASE_REFERENCE' } },
    })

    const prettyMatter = matterId('3')
    await minimalCase(context, workspace, prettyMatter, {
      projection: projectionWithArtifact(prettyRef, pointer.artifactDigest, UTILITY_CASE),
      files: [{ text: prettyText, resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    const prettyFailure = await service.readFigureSnapshot(prettyMatter, 'fig-1', signal).catch((error: unknown) => error)
    expect(remoteErrorOf(prettyFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'ARTIFACT_UNREADABLE' } },
    })

    const sourceMatter = matterId('4')
    const sourceProjection = baseProjection()
    sourceProjection.sources.push({
      ref: 'figure-sources/extra.bad',
      sha256: '0'.repeat(64),
      resourceId: RESOURCE_ID,
      revisionId: REVISION_ID,
    })
    await minimalCase(context, workspace, sourceMatter, {
      projection: sourceProjection,
      files: [{ text: 'actual', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    expect(await probe.checkSource(sourceMatter, 'figure-sources/extra.bad')).toBeUndefined()

    const artifactMismatchMatter = matterId('5')
    await minimalCase(context, workspace, artifactMismatchMatter, {
      projection: projectionWithArtifact(ARTIFACT_REF, 'd'.repeat(64)),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    expect(await probe.checkSource(artifactMismatchMatter, ARTIFACT_REF)).toBeUndefined()

    const artifactParseMatter = matterId('6')
    const emptyRef = `drawing_artifact@${sha256Hex('{}')}`
    await minimalCase(context, workspace, artifactParseMatter, {
      projection: projectionWithArtifact(emptyRef, 'd'.repeat(64)),
      files: [{ text: '{}', resourceId: RESOURCE_ID, revisionId: REVISION_ID }],
    })
    expect(await probe.checkSource(artifactParseMatter, emptyRef)).toBeUndefined()
  })

  it('rejects invalid, unsupported, malformed, and conflicting approval artifact records', async () => {
    const workspace = await tempRoot('dsh-managed-receipt-invalid-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-receipt-invalid-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
    const recordPath = (digest: Digest) => join(
      packageRoot, 'records', ARTIFACT_RECORD_KIND, `${digest.slice('sha256:'.length)}.json`,
    )
    const read = () => new ManagedWorkbenchCaseReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
    }).readCurrentRevisionContext(matterId, 'fig-1')
    const artifactBody = (
      operationId: OperationId,
      contentDigestValue: Digest,
      ref = `figure_review@${'a'.repeat(64)}`,
    ) => ({
      registration: 'evidence',
      artifactName: 'figure_review',
      ref,
      digest: ref.slice('figure_review@'.length),
      contentDigest: contentDigestValue,
      bytes: 2,
      mediaType: 'application/json',
      operationId,
      createdAt: UTC,
    })

    const invalidRecord = { schemaVersion: 1, kind: ARTIFACT_RECORD_KIND }
    const invalidPath = recordPath(canonicalDigest(invalidRecord))
    await mkdir(dirname(invalidPath), { recursive: true })
    await writeFile(invalidPath, canonicalizeJson(invalidRecord))
    await expect(read()).rejects.toMatchObject({ code: 'ARTIFACT_UNREADABLE' })
    await rm(invalidPath)

    const unsupportedOp = await context.patentCase.beginOperation(operation(matterId))
    const unsupported = await ingested.host.putCaseRecord(unsupportedOp.context, workspace, {
      ...record(ARTIFACT_RECORD_KIND, artifactBody(
        unsupportedOp.context.operationId,
        contentDigest(new TextEncoder().encode('unsupported')),
      )),
      requires: ['future.artifact'],
    }, { capabilities: ['future.artifact'] })
    await expect(read()).rejects.toThrow(/不支持/u)
    await rm(recordPath(unsupported.digest))

    const malformedOp = await context.patentCase.beginOperation(operation(matterId))
    const malformed = await ingested.host.putCaseRecord(
      malformedOp.context,
      workspace,
      record(ARTIFACT_RECORD_KIND, { registration: 'invalid' }),
    )
    await expect(read()).rejects.toThrow(/无效/u)
    await rm(recordPath(malformed.digest))

    const duplicateRef = `figure_review@${'e'.repeat(64)}`
    const firstOp = await context.patentCase.beginOperation(operation(matterId))
    const secondOp = await context.patentCase.beginOperation(operation(matterId))
    await ingested.host.putCaseRecord(firstOp.context, workspace, record(ARTIFACT_RECORD_KIND, artifactBody(
      firstOp.context.operationId,
      contentDigest(new TextEncoder().encode('first')),
      duplicateRef,
    )))
    await ingested.host.putCaseRecord(secondOp.context, workspace, record(ARTIFACT_RECORD_KIND, artifactBody(
      secondOp.context.operationId,
      contentDigest(new TextEncoder().encode('second')),
      duplicateRef,
    )))
    await expect(read()).rejects.toThrow(/多个内容摘要/u)
  })

  it('rejects invalid approval receipt lookups in managed storage', async () => {
    const workspace = await tempRoot('dsh-managed-receipt-lookup-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-receipt-lookup-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    const ingested = await ingestLegacyCase(context, workspace, UTILITY_CASE, matterId)
    class ApprovalProbeReader extends ManagedWorkbenchCaseReader {
      approvalVerifierForTest() {
        return this.approvalVerifier()
      }
    }
    const makeReader = () => new ApprovalProbeReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
      approvalIssuer: FIXTURE_APPROVAL_ISSUER,
      approvalKey: FIXTURE_APPROVAL_KEY,
    })
    const verifier = makeReader().approvalVerifierForTest()
    if (verifier === undefined) throw new Error('expected managed approval verifier')
    const base = {
      caseId: brandString<CaseId>(UTILITY_CASE),
      expected: { scope: 'figure-semantic' as const, semanticDigest: '9'.repeat(64) },
    }
    const request = (caseDir: string, receiptRef: string): ApprovalVerificationRequest => ({
      ...base,
      caseDir,
      receiptRef,
    })

    await expect(verifier.verify(request('legacy-case', `figure_review@${'1'.repeat(64)}`)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'invalid-ref' })
    await expect(verifier.verify(request(matterId, `drawing_artifact@${'1'.repeat(64)}`)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'invalid-name' })
    await expect(verifier.verify(request(matterId, `figure_review@${'1'.repeat(64)}`)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'missing-artifact' })

    const addReceiptRecord = async (text: string, ref: string) => {
      const op = await context.patentCase.beginOperation(operation(matterId))
      const bytes = new TextEncoder().encode(text)
      await ingested.host.putCaseObject(op.context, workspace, bytes)
      await ingested.host.putCaseRecord(op.context, workspace, record(ARTIFACT_RECORD_KIND, {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref,
        digest: ref.slice('figure_review@'.length),
        contentDigest: contentDigest(bytes),
        bytes: bytes.byteLength,
        mediaType: 'application/json',
        operationId: op.context.operationId,
        createdAt: UTC,
      }))
    }
    const mismatchRef = `figure_review@${'4'.repeat(64)}`
    await addReceiptRecord('{}', mismatchRef)
    const invalidJson = 'not-json'
    const invalidJsonRef = `figure_review@${sha256Hex(invalidJson)}`
    await addReceiptRecord(invalidJson, invalidJsonRef)
    const nonObject = '[]'
    const nonObjectRef = `figure_review@${sha256Hex(nonObject)}`
    await addReceiptRecord(nonObject, nonObjectRef)
    const updatedVerifier = makeReader().approvalVerifierForTest()
    if (updatedVerifier === undefined) throw new Error('expected managed approval verifier')

    await expect(updatedVerifier.verify(request(matterId, mismatchRef)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'digest-mismatch' })
    await expect(updatedVerifier.verify(request(matterId, invalidJsonRef)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'index-unreadable' })
    await expect(updatedVerifier.verify(request(matterId, nonObjectRef)))
      .rejects.toMatchObject({ name: 'ArtifactError', code: 'index-unreadable' })
  })

  it('rejects multiple operation-owned drawing artifacts for one operation', async () => {
    const workspace = await tempRoot('dsh-managed-multiple-artifacts-workspace-')
    const deviceRoot = await tempRoot('dsh-managed-multiple-artifacts-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_abababababababababababababababab')
    const host = createCaseHostWriter(context.patentCase)
    const init = await context.patentCase.beginOperation(operation(matterId))
    await host.initializeCasePackage(init.context, workspace, record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: init.context.operationId,
    }))
    const operationId = brandString<OperationId>('operation_abababababababababababababababab')
    const start = await context.patentCase.beginOperation({ ...operation(matterId), operationId })
    for (const text of ['{"first":true}', '{"second":true}']) {
      const bytes = new TextEncoder().encode(text)
      const object = await host.putCaseObject(start.context, workspace, bytes)
      await host.putCaseRecord(start.context, workspace, record(ARTIFACT_RECORD_KIND, {
        registration: 'evidence',
        artifactName: 'drawing_artifact',
        ref: `drawing_artifact@${sha256Hex(text)}`,
        digest: sha256Hex(text),
        contentDigest: object.digest,
        bytes: bytes.byteLength,
        mediaType: 'application/json',
        operationId,
        createdAt: UTC,
      }))
    }
    const projection = await context.patentCase.readCaseProjection(workspace, matterId)
    expect(() => findOperationArtifact(projection, operationId, 'drawing_artifact'))
      .toThrow(/存在多个 drawing_artifact/u)
  })

})
