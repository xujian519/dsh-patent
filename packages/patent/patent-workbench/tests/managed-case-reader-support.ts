/**
 * 受管工作台读取器用例共用的夹具与辅助：案件投影写入、兼容身份、制品与复核线程登记、
 * 读取器探针，以及各 spec 文件注册的临时目录与 Context 生命周期。
 * @module @deepseek-ai/dsh-patent-workbench/tests/managed-case-reader-support
 */

import { beforeAll, afterEach, afterAll, expect } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, { type CaseHostWriter, type Digest, type MatterId, type OperationId, type ResourceId, type RevisionId } from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import { ARTIFACT_RECORD_KIND, type CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import { APPLICATION_CASE_CAPABILITIES, cadReviewThreadDigest, serializeCadReviewThread, sha256Hex, type CadReviewThread } from '@deepseek-ai/dsh-patent-core'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import type { PeerScope, Principal, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { PatentWorkbenchService } from '../src/index.ts'
import { ManagedWorkbenchCaseReader, WORKBENCH_PROJECTION_DOMAIN_TYPE, type ManagedWorkbenchFigure, type ManagedWorkbenchProjection } from '../src/managed-case-source.ts'
import { ManagedWorkbenchRevisionWriter } from '../src/managed-revision-writer.ts'
import type { VerifiedSource } from '../src/case-reader.ts'
import type { ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import { FIXTURE_APPROVAL_ISSUER, FIXTURE_APPROVAL_KEY, prepareWorkbenchCaseRoot } from '../../patent-tools/tests/workbench-fixture-cases.ts'
import { putCaseObjectRevision, serviceProducer } from '../../patent-case/tests/case-revision.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

export const GUEST: Principal = { kind: 'test-guest', guest: 'managed-reader' }
export const UTC = '2026-12-20T00:00:00.000Z'
export const UTILITY_CASE = 'utility-model-shell-spring'
export const FIGURELESS_CASE = 'invention-figureless'

export let legacyRoot: string
export const tempRoots: string[] = []
export const contexts: Context[] = []

export async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

export function invocationAs(principal: Principal): RemoteInvocation {
  const peer = { principal } as PeerScope
  return { peer } as RemoteInvocation
}

export let operationSequence = 0
export function operation(matterId: MatterId) {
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

export function operationWithId(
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

export const producer = serviceProducer('patent-workbench-test')

export const writerProducer: CaseToolProducer = {
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
}

export function record(kind: string, body: unknown, createdAt = UTC) {
  return { schemaVersion: 1, kind, createdAt, producer, body }
}

export function mediaTypeOf(ref: string): string {
  if (ref.endsWith('.svg')) return 'image/svg+xml'
  if (ref.endsWith('.md')) return 'text/markdown'
  return 'application/json'
}

export async function listRelativeFiles(directory: string, root = directory): Promise<string[]> {
  const files: string[] = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await listRelativeFiles(path, root))
    else if (entry.isFile()) files.push(relative(root, path).split(sep).join('/'))
  }
  return files.sort()
}

export interface IngestedCase {
  readonly context: Context
  readonly matterId: MatterId
  readonly commitDigest: Digest
  readonly projectionResourceId: ResourceId
  readonly projectionRevisionId: RevisionId
  readonly patentCase: PatentCase
  readonly host: CaseHostWriter
}

export async function putProjectionResource(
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

/**
 * 在一次写操作内登记资源、写入对象字节并登记修订记录。
 * @param patentCase - 案件服务。
 * @param host - 案件宿主写入器。
 * @param workspace - 案件工作区。
 * @param matterId - 案件标识。
 * @param input - 文件正文、媒体类型与可选的既定标识。
 * @returns 该文件的资源与修订标识。
 */
async function putCaseFileRevision(
  patentCase: PatentCase,
  host: CaseHostWriter,
  workspace: string,
  matterId: MatterId,
  input: {
    readonly text: string
    readonly mediaType: string
    readonly projectId?: ProjectId
    readonly resourceId?: ResourceId
    readonly revisionId?: RevisionId
  },
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> {
  const write = await patentCase.beginOperation(operation(matterId))
  const resourceId = input.resourceId ?? patentCase.createId('resource')
  const revisionId = input.revisionId ?? patentCase.createId('revision')
  await host.putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId,
    ...(input.projectId === undefined
      ? { scope: 'shared' as const }
      : { scope: 'project' as const, projectId: input.projectId }),
    domainType: 'patent-figure',
    operationId: write.context.operationId,
  }))
  await putCaseObjectRevision(host, write.context, workspace, {
    bytes: new TextEncoder().encode(input.text),
    revisionId,
    resourceId,
    mediaType: input.mediaType,
    producer,
    createdAt: UTC,
  })
  return { resourceId, revisionId }
}

/**
 * 在一次提交操作内发布给定修订与记录引用。
 * @param patentCase - 案件服务。
 * @param host - 案件宿主写入器。
 * @param workspace - 案件工作区。
 * @param matterId - 案件标识。
 * @param input - 修订列表、记录引用、父提交与可选的能力集。
 * @returns 已发布提交的摘要。
 */
async function commitCaseRevisions(
  patentCase: PatentCase,
  host: CaseHostWriter,
  workspace: string,
  matterId: MatterId,
  input: {
    readonly revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[]
    readonly recordRefs: readonly Digest[]
    readonly parentCommitIds?: readonly Digest[]
    readonly capabilities?: readonly string[]
  },
): Promise<Digest> {
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const published = await host.publishCaseCommit(
    commitOperation.context,
    workspace,
    record('case.commit', {
      operationId: commitOperation.context.operationId,
      parentCommitIds: [...(input.parentCommitIds ?? [])],
      revisions: [...input.revisions],
      recordRefs: [...input.recordRefs],
      restrictionGeneration: 0,
    }),
    input.capabilities === undefined ? {} : { capabilities: input.capabilities },
  )
  return published.digest
}

export async function caseContext(deviceRoot: string, workspaces: readonly string[]): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [...workspaces] })
  return context
}

export async function ingestLegacyCase(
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
    const stored = await putCaseFileRevision(patentCase, host, workspace, matterId, {
      text,
      mediaType,
      ...(projectId === undefined ? {} : { projectId }),
    })
    fileRevisions.push(stored)
    return stored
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
  const commitDigest = await commitCaseRevisions(patentCase, host, workspace, matterId, {
    revisions: [...fileRevisions, projectionRef],
    recordRefs: receiptRecords,
  })
  return {
    context,
    matterId,
    commitDigest,
    projectionResourceId: projectionRef.resourceId,
    projectionRevisionId: projectionRef.revisionId,
    patentCase,
    host,
  }
}

export async function publishReviewThreads(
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
  return commitCaseRevisions(patentCase, host, workspace, matterId, {
    revisions: [],
    recordRefs,
    parentCommitIds: [parentCommitId],
  })
}

export async function cloneProjectProjection(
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

export async function serviceFor(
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

export function managedWriterFor(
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

export function withoutCaseId<T extends { readonly caseId: unknown }>(value: T): Omit<T, 'caseId'> {
  const { caseId: _caseId, ...rest } = value
  return rest
}

export function expectRejection(
  result: { readonly status: string; readonly error?: { readonly code: string; readonly message: string } },
  expected: { readonly status: string; readonly code: string; readonly message: string },
): void {
  expect(result).toMatchObject({ status: expected.status, error: { code: expected.code } })
  expect(result.error?.message).toContain(expected.message)
}

export const ARTIFACT_REF = `drawing_artifact@${'a'.repeat(64)}`
export const RESOURCE_ID = brandString<ResourceId>('resource_11111111111111111111111111111111')
export const REVISION_ID = brandString<RevisionId>('revision_11111111111111111111111111111111')

export function baseProjection() {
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

export interface MinimalFile {
  readonly text: string
  readonly resourceId?: ResourceId
  readonly revisionId?: RevisionId
  readonly mediaType?: string
}

export async function minimalCase(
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
    revisions.push(await putCaseFileRevision(patentCase, host, workspace, matterId, {
      text: file.text,
      mediaType: file.mediaType ?? 'application/json',
      ...(file.resourceId === undefined ? {} : { resourceId: file.resourceId }),
      ...(file.revisionId === undefined ? {} : { revisionId: file.revisionId }),
    }))
  }
  const projectionRef = await putProjectionResource(
    context,
    workspace,
    matterId,
    options.projection,
    options.requires === undefined ? {} : { requires: options.requires },
  )
  revisions.push(projectionRef)
  await commitCaseRevisions(patentCase, host, workspace, matterId, {
    revisions,
    recordRefs: [],
    ...(options.requires === undefined ? {} : { capabilities: options.requires }),
  })
}

export class ManagedReaderProbe extends ManagedWorkbenchCaseReader {
  verify(caseId: string, ref: string, expectedSha: string, label: string, mismatch: 'missing' | 'svg' | 'error'): Promise<VerifiedSource> {
    return this.readVerified(caseId, ref, expectedSha, label, mismatch)
  }

  checkSource(caseId: string, ref: string): Promise<string | undefined> {
    return this.checkSourceReader(caseId)(ref)
  }
}

export function stubPatentCase(
  readCaseProjection: () => Promise<never> = () => Promise.reject(new Error('unused')),
): PatentCase {
  const stub: Pick<PatentCase, 'listAuthorizedCases' | 'readCaseProjection' | 'readCaseRevision'> = {
    listAuthorizedCases: () => Promise.resolve([]),
    readCaseProjection,
    readCaseRevision: () => Promise.reject(new Error('unused')),
  }
  return stub as PatentCase
}

export function mutateProjection(mutator: (projection: ReturnType<typeof baseProjection>) => void): unknown {
  const projection = structuredClone(baseProjection())
  mutator(projection)
  return projection
}

/** Register the shared lifecycle hooks in the importing spec file. */
export function useSpecLifecycle(): void {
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
}
