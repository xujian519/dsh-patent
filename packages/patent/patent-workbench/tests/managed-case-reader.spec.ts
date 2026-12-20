import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, sep } from 'node:path'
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
import {
  WORKBENCH_DTO_V1,
  sha256Hex,
  type AnnotationPatchRequest,
  type CaseId,
  type FigureId,
} from '@deepseek-ai/dsh-patent-core'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { remoteErrorOf, type PeerScope, type Principal, type RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { PatentWorkbenchService } from '../src/index.ts'
import {
  ManagedWorkbenchCaseReader,
  WORKBENCH_PROJECTION_DOMAIN_TYPE,
  type ManagedWorkbenchFigure,
  type ManagedWorkbenchProjection,
} from '../src/managed-case-source.ts'
import { WorkbenchCaseReader, type VerifiedSource } from '../src/case-reader.ts'
import { WorkbenchReadError } from '../src/errors.ts'
import type { RevisionApprovalRequest } from '../src/types.ts'
import { prepareWorkbenchCaseRoot } from '../../patent-tools/tests/workbench-fixture-cases.ts'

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

const producer = {
  kind: 'service',
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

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
        scope: 'shared',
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
      scope: 'shared',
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
  const projectionRef = await putProjectionResource(context, workspace, matterId, projection)
  const commitOperation = await patentCase.beginOperation(operation(matterId))
  const commit = record('case.commit', {
    operationId: commitOperation.context.operationId,
    parentCommitIds: [],
    revisions: [...fileRevisions, projectionRef],
    recordRefs: [],
    restrictionGeneration: 0,
  })
  const published = await host.publishCaseCommit(commitOperation.context, workspace, commit)
  return {
    matterId,
    commitDigest: published.digest,
    projectionResourceId: projectionRef.resourceId,
    projectionRevisionId: projectionRef.revisionId,
    patentCase,
    host,
  }
}

async function serviceFor(
  context: Context,
  workspace: string,
  options: { readonly mode?: 'legacy' | 'managed'; readonly coverageMatrix?: boolean } = {},
): Promise<PatentWorkbenchService> {
  await context.plugin(PatentWorkbenchService, {
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    workspaceRoot: workspace,
    ...(options.coverageMatrix === true ? { coverageMatrix: true } : {}),
  })
  return context.get('patentWorkbench') as PatentWorkbenchService
}

function withoutCaseId<T extends { readonly caseId: unknown }>(value: T): Omit<T, 'caseId'> {
  const { caseId: _caseId, ...rest } = value
  return rest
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
      version: WORKBENCH_DTO_V1,
      caseId: brandString<CaseId>(utilityMatterId),
      figureId: brandString<FigureId>('fig-1'),
      features: [{ claimId: '1', feature: '壳体' }],
    } as const
    const legacyCoverage = await legacy.readCoverageMatrix({ ...coverageRequest, caseId: brandString<CaseId>(UTILITY_CASE) })
    expect(withoutCaseId(await service.readCoverageMatrix(coverageRequest, signal)))
      .toMatchObject(withoutCaseId(legacyCoverage))

    const legacyCompare = await legacy.compareFigureVersions(UTILITY_CASE, 'fig-1', legacySnapshot.artifactRef)
    const managedCompare = await service.compareFigureVersions({
      version: WORKBENCH_DTO_V1,
      caseId: brandString<CaseId>(utilityMatterId),
      figureId: brandString<FigureId>('fig-1'),
      originalRef: legacySnapshot.artifactRef,
    }, signal)
    expect(withoutCaseId(managedCompare)).toEqual(withoutCaseId(legacyCompare))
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

  it('fails closed without patentCase, workspace config, or authorization and rejects managed writes', async () => {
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
      version: WORKBENCH_DTO_V1,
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
      version: WORKBENCH_DTO_V1,
      requestId: 'managed-approval-1',
      caseId: brandString<CaseId>(matterId),
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: `drawing_artifact@${'a'.repeat(64)}`,
      artifactDigest: 'b'.repeat(64),
      semanticDigest: 'd'.repeat(64),
    }
    const patchResult = await service.applyAnnotationPatch(patchRequest, signal)
    expect(patchResult).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    expect(patchResult.error?.message).toContain('TOOL_NOT_ADAPTED')
    const approvalResult = await service.approveRevision(approvalRequest, signal)
    expect(approvalResult).toMatchObject({ status: 'rejected', error: { code: 'OPERATION_NOT_ALLOWED' } })
    expect(approvalResult.error?.message).toContain('TOOL_NOT_ADAPTED')
    const reader = new ManagedWorkbenchCaseReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
    })
    await expect(reader.readCurrentRevisionContext(UTILITY_CASE, 'fig-1')).rejects.toMatchObject({
      workbenchError: { code: 'OPERATION_NOT_ALLOWED', details: { patentCaseCode: 'TOOL_NOT_ADAPTED' } },
    })
  })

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
})
