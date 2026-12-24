import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, {
  PatentCaseProtocolError,
  type Digest,
  type MatterId,
  type OperationId,
  type ProjectId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { ARTIFACT_RECORD_KIND, type CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import { ApplicationProjectService } from '@deepseek-ai/dsh-patent-tools/src/application/project-service.ts'
import {
  APPLICATION_CASE_CAPABILITIES,
  WORKBENCH_DTO_V2,
  cadGeometryFactDigest,
  cadReviewThreadDigest,
  serializeCadReviewThread,
  sha256Hex,
  type CadGeometryFact,
  type CadReviewThread,
  type CaseId,
  type FigureId,
  type ProjectRef,
} from '@deepseek-ai/dsh-patent-core'
import { readCurrentFigurePointerFile } from '@deepseek-ai/dsh-patent-tools/figure/engine'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { PatentWorkbenchService } from '../src/index.ts'
import {
  WORKBENCH_PROJECTION_DOMAIN_TYPE,
  type ManagedWorkbenchFigure,
  type ManagedWorkbenchProjection,
} from '../src/managed-case-source.ts'
import { ManagedWorkbenchProjectReader } from '../src/project-workbench-reader.ts'
import {
  buildFixtureFigure,
  prepareWorkbenchCaseRoot,
  readWorkbenchFixture,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'

const CASE_ID = 'utility-model-shell-spring'
const UTC = '2026-12-20T00:00:00.000Z'

type FileRevisionRef = { readonly resourceId: ResourceId; readonly revisionId: RevisionId }

let firstRoot: string
let modifiedRoot: string
const tempRoots: string[] = []
const contexts: Context[] = []

beforeAll(async () => {
  firstRoot = mkdtempSync(join(tmpdir(), 'dsh-project-workbench-first-'))
  await prepareWorkbenchCaseRoot(firstRoot, ['utility-model-shell-spring.json'])
  modifiedRoot = mkdtempSync(join(tmpdir(), 'dsh-project-workbench-modified-'))
  await prepareWorkbenchCaseRoot(modifiedRoot, ['utility-model-shell-spring.json'])
  const fixture = readWorkbenchFixture('utility-model-shell-spring.json')
  const figure = fixture.figures[0]!
  const modified = structuredClone(figure.input)
  const sections = modified['sections'] as { parts: Array<{ outline: number[][] }> }
  sections.parts[0]!.outline[0]![0] = 6
  await buildFixtureFigure(join(modifiedRoot, CASE_ID), fixture, figure, modified)
}, 120_000)

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

afterAll(() => {
  rmSync(firstRoot, { recursive: true, force: true })
  rmSync(modifiedRoot, { recursive: true, force: true })
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

async function caseContext(deviceRoot: string, workspaces: readonly string[]): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [...workspaces] })
  return context
}

let operationSequence = 0
function nextOperationId(): OperationId {
  operationSequence += 1
  return brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`)
}

function operation(matterId: MatterId) {
  operationSequence += 1
  const hex = operationSequence.toString(16).padStart(32, '0')
  return {
    operationId: brandString<OperationId>(`operation_${hex}`),
    requestDigest: brandString<Digest>(`sha256:${hex}${hex}`),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.write',
  }
}

const producer = {
  kind: 'service' as const,
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
}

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
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await listRelativeFiles(path, root))
    else if (entry.isFile()) files.push(path.slice(root.length + 1).split('\\').join('/'))
  }
  return files.sort()
}

async function initializeMatter(context: Context, workspace: string, matterId: MatterId): Promise<void> {
  const create = await context.patentCase.beginOperation(operation(matterId))
  await createCaseHostWriter(context.patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
}

async function createProject(
  context: Context,
  workspace: string,
  matterId: MatterId,
  title: string,
): Promise<{ readonly projectId: ProjectId; readonly commitId: Digest }> {
  const patentCase = context.patentCase
  const projects = new ApplicationProjectService({
    patentCase,
    workspaceRoot: workspace,
    producer: writerProducer,
  })
  const projectId = patentCase.createId('project')
  const created = await projects.createProject({
    operationId: nextOperationId(),
    matterId,
    projectId,
    title,
    applicationType: 'utility_model',
  })
  return { projectId, commitId: created.commitId }
}

async function publishCommit(
  context: Context,
  workspace: string,
  matterId: MatterId,
  parentCommitIds: readonly Digest[],
  revisions: readonly { readonly resourceId: ResourceId; readonly revisionId: RevisionId }[],
  recordRefs: readonly Digest[],
): Promise<Digest> {
  const write = await context.patentCase.beginOperation(operation(matterId))
  const published = await createCaseHostWriter(context.patentCase).publishCaseCommit(
    write.context,
    workspace,
    record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: [...parentCommitIds],
      revisions: [...revisions],
      recordRefs: [...recordRefs],
      restrictionGeneration: 0,
    }),
    { capabilities: [...APPLICATION_CASE_CAPABILITIES] },
  )
  return published.digest
}

async function publishReviewThreads(
  context: Context,
  workspace: string,
  matterId: MatterId,
  parentCommitIds: readonly Digest[],
  threads: readonly CadReviewThread[],
): Promise<Digest> {
  const host = createCaseHostWriter(context.patentCase)
  const write = await context.patentCase.beginOperation(operation(matterId))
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
  return publishCommit(context, workspace, matterId, parentCommitIds, [], recordRefs)
}

async function putProjectionRevision(
  context: Context,
  workspace: string,
  matterId: MatterId,
  input: {
    readonly scope: 'shared' | 'project'
    readonly projectId?: ProjectId
    readonly projection: ManagedWorkbenchProjection
    readonly resourceId?: ResourceId
    readonly parentRevisionIds?: readonly RevisionId[]
  },
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId }> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const write = await patentCase.beginOperation(operation(matterId))
  const resourceId = input.resourceId ?? patentCase.createId('resource')
  if (input.resourceId === undefined) {
    if (input.scope === 'project' && input.projectId === undefined) {
      throw new Error('project projection resource requires projectId')
    }
    const body = input.scope === 'shared'
      ? {
        resourceId,
        scope: 'shared',
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: write.context.operationId,
      }
      : {
        resourceId,
        scope: 'project',
        projectId: input.projectId,
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: write.context.operationId,
      }
    await host.putCaseRecord(write.context, workspace, record('case.resource', body))
  }
  const bytes = new TextEncoder().encode(JSON.stringify(input.projection))
  const object = await host.putCaseObject(write.context, workspace, bytes)
  const revisionId = patentCase.createId('revision')
  await host.putCaseRecord(write.context, workspace, record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [...(input.parentRevisionIds ?? [])],
    snapshotDigest: object.digest,
    mediaType: 'application/json',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }))
  return { resourceId, revisionId }
}

async function ingestProjection(
  context: Context,
  workspace: string,
  matterId: MatterId,
  input: {
    readonly sourceRoot: string
    readonly scope: 'shared' | 'project'
    readonly projectId?: ProjectId
    readonly title: string
    readonly parentCommitIds: readonly Digest[]
  },
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId; readonly commitId: Digest }> {
  const patentCase = context.patentCase
  const host = createCaseHostWriter(patentCase)
  const caseDir = join(input.sourceRoot, CASE_ID)
  if (input.scope === 'project' && input.projectId === undefined) {
    throw new Error('project files require projectId')
  }
  const manifest = JSON.parse(await readFile(join(caseDir, 'workbench-case.json'), 'utf8')) as {
    readonly caseId: string
    readonly applicationType: 'invention' | 'utility_model'
    readonly abstractFigureNumber?: number
  }
  const files = await listRelativeFiles(caseDir)
  const revisions: FileRevisionRef[] = []
  const putFile = async (text: string, mediaType: string): Promise<FileRevisionRef> => {
    const write = await patentCase.beginOperation(operation(matterId))
    const resourceId = patentCase.createId('resource')
    const revisionId = patentCase.createId('revision')
    const body = input.scope === 'shared'
      ? {
        resourceId,
        scope: 'shared',
        domainType: 'patent-figure',
        operationId: write.context.operationId,
      }
      : {
        resourceId,
        scope: 'project',
        projectId: input.projectId,
        domainType: 'patent-figure',
        operationId: write.context.operationId,
      }
    await host.putCaseRecord(write.context, workspace, record('case.resource', body))
    const bytes = new TextEncoder().encode(text)
    const object = await host.putCaseObject(write.context, workspace, bytes)
    await host.putCaseRecord(write.context, workspace, record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType,
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    }))
    revisions.push({ resourceId, revisionId })
    return { resourceId, revisionId }
  }
  const sources: ManagedWorkbenchProjection['sources'][number][] = []
  for (const ref of files.filter(file => file.startsWith('figure-sources/') && !file.startsWith('figure-sources/current/'))) {
    const text = await readFile(join(caseDir, ref), 'utf8')
    const stored = await putFile(text, mediaTypeOf(ref))
    sources.push({ ref, sha256: sha256Hex(text), ...stored })
  }
  const artifacts: ManagedWorkbenchProjection['artifacts'][number][] = []
  for (const file of files.filter(file => /^artifacts\/drawing_artifact@[0-9a-f]{64}\.json$/.test(file))) {
    const ref = file.replace(/^artifacts\//, '').replace(/\.json$/, '')
    const text = await readFile(join(caseDir, file), 'utf8')
    artifacts.push({ ref, ...await putFile(text, 'application/json') })
  }
  const recordRefs: Digest[] = []
  const receiptFiles = files.filter(file => /^artifacts\/figure_review@[0-9a-f]{64}\.json$/.test(file))
  if (receiptFiles.length > 0) {
    const receiptWrite = await patentCase.beginOperation(operation(matterId))
    for (const file of receiptFiles) {
      const ref = file.replace(/^artifacts\//, '').replace(/\.json$/, '')
      const text = await readFile(join(caseDir, file), 'utf8')
      const bytes = new TextEncoder().encode(text)
      const object = await host.putCaseObject(receiptWrite.context, workspace, bytes)
      const written = await host.putCaseRecord(receiptWrite.context, workspace, record(ARTIFACT_RECORD_KIND, {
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
      recordRefs.push(written.digest)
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
    title: input.title,
    applicationType: manifest.applicationType,
    ...(manifest.abstractFigureNumber === undefined ? {} : { abstractFigureNumber: manifest.abstractFigureNumber }),
    figures,
    artifacts,
    sources,
  }
  const projectionRef = await putProjectionRevision(context, workspace, matterId, {
    scope: input.scope,
    ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
    projection,
  })
  revisions.push(projectionRef)
  const commitId = await publishCommit(context, workspace, matterId, input.parentCommitIds, revisions, recordRefs)
  return { ...projectionRef, commitId }
}

async function serviceFor(
  context: Context,
  workspace: string,
  options: { readonly mode?: 'legacy' | 'managed' | 'device'; readonly coverageMatrix?: boolean } = {},
): Promise<PatentWorkbenchService> {
  await context.plugin(PatentWorkbenchService, {
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    workspaceRoot: workspace,
    ...(options.coverageMatrix === true ? { coverageMatrix: true } : {}),
  })
  return context.get('patentWorkbench') as PatentWorkbenchService
}

function refOf(matterId: MatterId, projectId: ProjectId): ProjectRef {
  return { matterId, projectId }
}

describe('projectized managed workbench reader', () => {
  it('keeps two same-figure projects isolated across summaries, snapshots, versions, media, and coverage', async () => {
    const workspace = await tempRoot('dsh-project-reader-workspace-')
    const deviceRoot = await tempRoot('dsh-project-reader-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
    await initializeMatter(context, workspace, matterId)
    const projectA = await createProject(context, workspace, matterId, '项目 A')
    const ingestedA = await ingestProjection(context, workspace, matterId, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: projectA.projectId,
      title: '项目 A',
      parentCommitIds: [projectA.commitId],
    })
    const projectB = await createProject(context, workspace, matterId, '项目 B')
    const ingestedB = await ingestProjection(context, workspace, matterId, {
      sourceRoot: modifiedRoot,
      scope: 'project',
      projectId: projectB.projectId,
      title: '项目 B',
      parentCommitIds: [projectB.commitId],
    })
    const projectWithoutMetadata = context.patentCase.createId('project')
    await ingestProjection(context, workspace, matterId, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: projectWithoutMetadata,
      title: '无元数据项目',
      parentCommitIds: [ingestedB.commitId],
    })
    const service = await serviceFor(context, workspace, { mode: 'managed', coverageMatrix: true })
    const signal = new AbortController().signal
    const refA = refOf(matterId, projectA.projectId)
    const refB = refOf(matterId, projectB.projectId)

    const catalog = await service.listProjects(signal)
    expect(catalog.supported).toBe(true)
    expect(catalog.projects).toContainEqual({
      ref: refA,
      title: '项目 A',
      applicationType: 'utility_model',
    })
    expect(catalog.projects).toContainEqual({
      ref: refB,
      title: '项目 B',
      applicationType: 'utility_model',
    })
    expect(catalog.projects).toContainEqual({ ref: refOf(matterId, projectWithoutMetadata) })
    await expect(new ManagedWorkbenchProjectReader({
      patentCase: context.patentCase,
      workspaceRoot: workspace,
    }).listProjects('not-a-matter')).rejects.toMatchObject({ code: 'INVALID_CASE_ID' })

    const summaryA = await service.readProjectCaseSummary(refA, signal)
    const summaryB = await service.readProjectCaseSummary(refB, signal)
    expect(summaryA).toMatchObject({ caseId: matterId, projectId: projectA.projectId, title: '项目 A' })
    expect(summaryB).toMatchObject({ caseId: matterId, projectId: projectB.projectId, title: '项目 B' })
    expect(ingestedA.revisionId).not.toBe(ingestedB.revisionId)

    const snapshotA = await service.readProjectFigureSnapshot(refA, 'fig-1', signal)
    const snapshotB = await service.readProjectFigureSnapshot(refB, 'fig-1', signal)
    expect(snapshotA).toMatchObject({ caseId: matterId, projectId: projectA.projectId, figureId: 'fig-1' })
    expect(snapshotB).toMatchObject({ caseId: matterId, projectId: projectB.projectId, figureId: 'fig-1' })
    expect(snapshotA.artifactRef).not.toBe(snapshotB.artifactRef)

    const historicalB = await service.readProjectFigureVersionSnapshot(refB, 'fig-1', snapshotA.artifactRef, signal)
    expect(historicalB).toMatchObject({
      caseId: matterId,
      projectId: projectB.projectId,
      figureId: 'fig-1',
      artifactRef: snapshotA.artifactRef,
    })
    expect((await service.listProjectFigureVersions(refA, 'fig-1', signal)).map(item => item.projectId))
      .toEqual([projectA.projectId])
    const versionsB = await service.listProjectFigureVersions(refB, 'fig-1', signal)
    expect(versionsB.every(item => item.projectId === projectB.projectId)).toBe(true)
    expect(new Set(versionsB.map(item => item.artifactRef))).toEqual(new Set([snapshotA.artifactRef, snapshotB.artifactRef]))

    const mediaA = await service.readProjectFigureMedia(refA, 'fig-1', signal)
    const mediaB = await service.readProjectFigureMedia(refB, 'fig-1', signal)
    expect(mediaA).toMatchObject({ caseId: matterId, projectId: projectA.projectId, svgSha256: snapshotA.svgSha256 })
    expect(mediaB).toMatchObject({ caseId: matterId, projectId: projectB.projectId, svgSha256: snapshotB.svgSha256 })
    expect(await service.readProjectFigureVersionMedia(refB, 'fig-1', snapshotA.artifactRef, signal))
      .toMatchObject({ projectId: projectB.projectId, artifactRef: snapshotA.artifactRef })

    expect(await service.readProjectSpecificationParagraph(refB, '具体实施方式#1', signal))
      .toMatchObject({ caseId: matterId, projectId: projectB.projectId, found: true })
    const coverage = await service.readProjectCoverageMatrix({
      project: refA,
      version: WORKBENCH_DTO_V2,
      figureId: snapshotA.figureId,
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2' }],
    }, signal)
    expect(coverage).toMatchObject({ caseId: matterId, projectId: projectA.projectId, complete: false })
    expect(coverage.rows[0]?.figures[0]?.figureNumber).toBe(1)
    const geometryFact: CadGeometryFact = {
      schemaVersion: 1,
      kind: 'component_present',
      providerId: 'cad-studio',
      algorithm: { name: 'geometry-query', version: '1' },
      bundleRef: { ref: `cad_source_bundle@${'1'.repeat(64)}`, sha256: '1'.repeat(64), mediaType: 'application/json' },
      unit: 'mm',
      evidenceContent: { ref: `figure-sources/${'2'.repeat(64)}.json`, sha256: '2'.repeat(64), mediaType: 'application/json' },
      observation: 'observed',
      componentId: 'shell',
    }
    const geometryFactSha256 = cadGeometryFactDigest(geometryFact)
    const geometryFactRef = {
      ref: `sha256:${geometryFactSha256}`,
      sha256: geometryFactSha256,
      mediaType: 'application/json' as const,
    }
    const detailedCoverage = await service.readProjectCoverageMatrix({
      project: refA,
      version: WORKBENCH_DTO_V2,
      figureId: snapshotA.figureId,
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2', geometryFactRefs: [geometryFactRef] }],
      customerFigureNumbers: [1],
      originalRegions: [],
    }, signal)
    expect(detailedCoverage.projectId).toBe(projectA.projectId)
    expect(detailedCoverage.rows[0]?.geometryFacts).toEqual([expect.objectContaining({
      ref: geometryFactRef,
      observation: 'not_assessed',
    })])
    const forgedCoverage = await service.readProjectCoverageMatrix({
      project: refA,
      version: WORKBENCH_DTO_V2,
      figureId: snapshotA.figureId,
      features: [{ claimId: 'claim_1', feature: '壳体1支撑弹簧2', geometryFactRefs: [geometryFactRef] }],
      geometryFacts: [{ ref: geometryFactRef, fact: geometryFact }],
    } as never, signal)
    expect(forgedCoverage.rows[0]?.geometryFacts).toEqual([expect.objectContaining({
      ref: geometryFactRef,
      observation: 'not_assessed',
    })])
    const reviewThreads = await service.listProjectCadSourceReviewThreads({
      project: refA,
      version: WORKBENCH_DTO_V2,
      figureId: snapshotA.figureId,
    }, signal)
    expect(reviewThreads).toMatchObject({
      version: WORKBENCH_DTO_V2,
      caseId: matterId,
      projectId: projectA.projectId,
      threads: [],
    })
    const comparison = await service.compareProjectFigureVersions({
      project: refB,
      version: WORKBENCH_DTO_V2,
      figureId: snapshotB.figureId,
      originalRef: snapshotA.artifactRef,
    }, signal)
    expect(comparison).toMatchObject({
      caseId: matterId,
      projectId: projectB.projectId,
      technicalChanged: true,
      current: { artifactRef: snapshotB.artifactRef },
    })
    const detailedComparison = await service.compareProjectFigureVersions({
      project: refB,
      version: WORKBENCH_DTO_V2,
      figureId: snapshotB.figureId,
      originalRef: snapshotA.artifactRef,
      claimedOriginal: [],
      previousReceipt: { receiptRef: `figure_review@${'a'.repeat(64)}` },
    }, signal)
    expect(detailedComparison.projectId).toBe(projectB.projectId)
  }, 60_000)

  it('isolates project-scoped CAD review threads and rejects missing or foreign project references', async () => {
    const workspace = await tempRoot('dsh-project-review-thread-workspace-')
    const deviceRoot = await tempRoot('dsh-project-review-thread-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_edededededededededededededededed')
    await initializeMatter(context, workspace, matterId)
    const projectA = await createProject(context, workspace, matterId, '项目甲')
    const ingestedA = await ingestProjection(context, workspace, matterId, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: projectA.projectId,
      title: '项目甲',
      parentCommitIds: [projectA.commitId],
    })
    const projectB = await createProject(context, workspace, matterId, '项目乙')
    const ingestedB = await ingestProjection(context, workspace, matterId, {
      sourceRoot: modifiedRoot,
      scope: 'project',
      projectId: projectB.projectId,
      title: '项目乙',
      parentCommitIds: [projectB.commitId],
    })
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    const refA = refOf(matterId, projectA.projectId)
    const refB = refOf(matterId, projectB.projectId)
    const snapshotA = await service.readProjectFigureSnapshot(refA, 'fig-1', signal)
    const anchor = snapshotA.pdir.geometry?.anchors[0]
    expect(anchor).toBeDefined()
    if (anchor === undefined) return
    const staleBundle = {
      ref: `cad_source_bundle@${'a'.repeat(64)}`,
      sha256: 'a'.repeat(64),
      mediaType: 'application/json' as const,
    }
    const makeThread = (
      threadId: string,
      projectId: ProjectId | undefined,
      text: string,
    ): CadReviewThread => ({
      schemaVersion: 1,
      threadId,
      scope: projectId === undefined
        ? { scopeType: 'case', caseId: CASE_ID }
        : { scopeType: 'project', matterId: String(matterId), projectId: String(projectId) },
      componentId: String(anchor.componentId),
      ruleId: 'feature-position',
      sourceBundleRef: staleBundle,
      status: 'open',
      messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text, at: '2026-12-24T10:00:00.000Z' }],
      attachments: [],
    })
    const threadA = makeThread('thread-a', projectA.projectId, '甲项目意见')
    const threadB = makeThread('thread-b', projectB.projectId, '乙项目意见')
    const caseThread = makeThread('thread-case', undefined, '共享案件意见')
    await publishReviewThreads(context, workspace, matterId, [ingestedA.commitId], [threadA, caseThread])
    await publishReviewThreads(context, workspace, matterId, [ingestedB.commitId], [threadB])

    const listedA = await service.listProjectCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      project: refA,
      figureId: snapshotA.figureId,
    }, signal)
    expect(listedA).toMatchObject({ version: WORKBENCH_DTO_V2, caseId: matterId, projectId: projectA.projectId })
    expect(listedA.threads.map(item => item.thread.threadId)).toEqual(['thread-a'])
    expect(listedA.threads[0]?.ref).toBe(`cad_review_thread@${cadReviewThreadDigest(threadA)}`)
    expect(listedA.threads[0]?.invalidatedScopes).toEqual(['cad-source'])

    const listedB = await service.listProjectCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      project: refB,
      figureId: brandString<FigureId>('fig-1'),
    }, signal)
    expect(listedB.threads.map(item => item.thread.threadId)).toEqual(['thread-b'])

    const unknownProject = await service.listProjectCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      project: refOf(matterId, context.patentCase.createId('project')),
      figureId: snapshotA.figureId,
    }, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(unknownProject)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_NOT_FOUND' } },
    })

    const missingProjectId = await service.listProjectCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      project: { matterId } as never,
      figureId: snapshotA.figureId,
    }, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(missingProjectId)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_NOT_FOUND' } },
    })

    const emptyMatter = brandString<MatterId>('matter_fefefefefefefefefefefefefefefefe')
    await initializeMatter(context, workspace, emptyMatter)
    const crossMatter = await service.listProjectCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      project: refOf(emptyMatter, projectA.projectId),
      figureId: snapshotA.figureId,
    }, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(crossMatter)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_NOT_FOUND' } },
    })

    const sharedRead = await service.listCadSourceReviewThreads({
      version: WORKBENCH_DTO_V2,
      caseId: brandString<CaseId>(matterId),
      figureId: snapshotA.figureId,
    }, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(sharedRead)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_REQUIRED' } },
    })
  }, 60_000)

  it('keeps caseId-only reads on shared projections and requires a project for project-only cases', async () => {
    const workspace = await tempRoot('dsh-project-shared-workspace-')
    const deviceRoot = await tempRoot('dsh-project-shared-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const projectOnlyMatter = brandString<MatterId>('matter_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    await initializeMatter(context, workspace, projectOnlyMatter)
    const projectOnly = await createProject(context, workspace, projectOnlyMatter, '仅项目')
    await ingestProjection(context, workspace, projectOnlyMatter, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: projectOnly.projectId,
      title: '仅项目',
      parentCommitIds: [projectOnly.commitId],
    })
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal
    expect(await service.listCases(signal)).toEqual([])
    const required = await service.readCaseSummary(projectOnlyMatter, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(required)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_REQUIRED' } },
    })
    expect((await service.readProjectCaseSummary(refOf(projectOnlyMatter, projectOnly.projectId), signal)).title)
      .toBe('仅项目')

    const mixedMatter = brandString<MatterId>('matter_cccccccccccccccccccccccccccccccc')
    await initializeMatter(context, workspace, mixedMatter)
    const mixedProject = await createProject(context, workspace, mixedMatter, '项目投影')
    const shared = await ingestProjection(context, workspace, mixedMatter, {
      sourceRoot: firstRoot,
      scope: 'shared',
      title: '共享兼容投影',
      parentCommitIds: [mixedProject.commitId],
    })
    await ingestProjection(context, workspace, mixedMatter, {
      sourceRoot: modifiedRoot,
      scope: 'project',
      projectId: mixedProject.projectId,
      title: '项目投影',
      parentCommitIds: [shared.commitId],
    })
    const listed = await service.listCases(signal)
    expect(listed.map(item => item.caseId)).toEqual([mixedMatter])
    expect(listed[0]?.title).toBe('共享兼容投影')
    expect((await service.readCaseSummary(mixedMatter, signal)).title).toBe('共享兼容投影')
    const sharedSnapshot = await service.readFigureSnapshot(mixedMatter, 'fig-1', signal)
    const projectSnapshot = await service.readProjectFigureSnapshot(
      refOf(mixedMatter, mixedProject.projectId),
      'fig-1',
      signal,
    )
    expect(sharedSnapshot.artifactRef).not.toBe(projectSnapshot.artifactRef)
    expect((await service.readProjectCaseSummary(refOf(mixedMatter, mixedProject.projectId), signal)).title).toBe('项目投影')
  }, 60_000)

  it('fails closed for missing, malformed, duplicate, branching, unsupported, and legacy-mode project reads', async () => {
    const workspace = await tempRoot('dsh-project-errors-workspace-')
    const deviceRoot = await tempRoot('dsh-project-errors-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_dddddddddddddddddddddddddddddddd')
    await initializeMatter(context, workspace, matterId)
    const project = await createProject(context, workspace, matterId, '主项目')
    const ingested = await ingestProjection(context, workspace, matterId, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: project.projectId,
      title: '主项目',
      parentCommitIds: [project.commitId],
    })
    const service = await serviceFor(context, workspace, { mode: 'managed' })
    const signal = new AbortController().signal

    const unknownProjectId = context.patentCase.createId('project')
    const missing = await service.readProjectCaseSummary(refOf(matterId, unknownProjectId), signal).catch((error: unknown) => error)
    expect(remoteErrorOf(missing)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_NOT_FOUND' } },
    })
    const malformedMatter = await service.readProjectCaseSummary(
      refOf(brandString<MatterId>('matter_bad'), project.projectId),
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(malformedMatter)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'INVALID_CASE_ID' } },
    })
    const malformedProject = await service.readProjectCaseSummary(
      refOf(matterId, brandString<ProjectId>('project_bad')),
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(malformedProject)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_NOT_FOUND' } },
    })
    const emptyMatter = brandString<MatterId>('matter_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee')
    await initializeMatter(context, workspace, emptyMatter)
    const crossMatter = await service.readProjectCaseSummary(refOf(emptyMatter, project.projectId), signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(crossMatter)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_NOT_FOUND' } },
    })

    const noProjectionMatter = brandString<MatterId>('matter_ffffffffffffffffffffffffffffffff')
    await initializeMatter(context, workspace, noProjectionMatter)
    const noProjection = await createProject(context, workspace, noProjectionMatter, '无投影')
    const noProjectionFailure = await service.readProjectCaseSummary(
      refOf(noProjectionMatter, noProjection.projectId),
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(noProjectionFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    const duplicateMatter = brandString<MatterId>('matter_12121212121212121212121212121212')
    await initializeMatter(context, workspace, duplicateMatter)
    const duplicateProject = await createProject(context, workspace, duplicateMatter, '重复投影')
    const firstDuplicate = await ingestProjection(context, workspace, duplicateMatter, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: duplicateProject.projectId,
      title: '重复投影一',
      parentCommitIds: [duplicateProject.commitId],
    })
    const projection = await service.readProjectFigureSnapshot(
      refOf(duplicateMatter, duplicateProject.projectId),
      'fig-1',
      signal,
    )
    const secondProjection: ManagedWorkbenchProjection = {
      schemaVersion: 1,
      legacyCaseId: CASE_ID,
      title: '重复投影二',
      applicationType: 'utility_model',
      figures: [],
      artifacts: [],
      sources: [],
    }
    const secondResource = await putProjectionRevision(context, workspace, duplicateMatter, {
      scope: 'project',
      projectId: duplicateProject.projectId,
      projection: secondProjection,
    })
    await publishCommit(context, workspace, duplicateMatter, [firstDuplicate.commitId], [secondResource], [])
    expect(projection.projectId).toBe(duplicateProject.projectId)
    const ambiguous = await service.readProjectCaseSummary(
      refOf(duplicateMatter, duplicateProject.projectId),
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(ambiguous)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_AMBIGUOUS' } },
    })

    const branchMatter = brandString<MatterId>('matter_34343434343434343434343434343434')
    await initializeMatter(context, workspace, branchMatter)
    const branchProject = await createProject(context, workspace, branchMatter, '分支投影')
    const branchFirst = await ingestProjection(context, workspace, branchMatter, {
      sourceRoot: firstRoot,
      scope: 'project',
      projectId: branchProject.projectId,
      title: '分支一',
      parentCommitIds: [branchProject.commitId],
    })
    const branchRevision = await putProjectionRevision(context, workspace, branchMatter, {
      scope: 'project',
      projectId: branchProject.projectId,
      resourceId: branchFirst.resourceId,
      parentRevisionIds: [],
      projection: {
        schemaVersion: 1,
        legacyCaseId: CASE_ID,
        title: '分支二',
        applicationType: 'utility_model',
        figures: [],
        artifacts: [],
        sources: [],
      },
    })
    await publishCommit(context, workspace, branchMatter, [branchProject.commitId], [branchRevision], [])
    const branchFailure = await service.readProjectCaseSummary(
      refOf(branchMatter, branchProject.projectId),
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(branchFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_AMBIGUOUS' } },
    })

    const unsupportedMatter = brandString<MatterId>('matter_56565656565656565656565656565656')
    await initializeMatter(context, workspace, unsupportedMatter)
    const unsupportedProject = await createProject(context, workspace, unsupportedMatter, '不支持能力')
    const unsupportedWrite = await context.patentCase.beginOperation(operation(unsupportedMatter))
    await createCaseHostWriter(context.patentCase).putCaseRecord(unsupportedWrite.context, workspace, {
      ...record('case.resource', {
        resourceId: context.patentCase.createId('resource'),
        scope: 'project',
        projectId: unsupportedProject.projectId,
        domainType: WORKBENCH_PROJECTION_DOMAIN_TYPE,
        operationId: unsupportedWrite.context.operationId,
      }),
      requires: ['future.cap'],
    }, { capabilities: ['future.cap'] })
    const unsupported = await service.readProjectCaseSummary(
      refOf(unsupportedMatter, unsupportedProject.projectId),
      signal,
    ).catch((error: unknown) => error)
    expect(remoteErrorOf(unsupported)).toMatchObject({
      code: 'workbench/request-failed',
      details: {
        workbenchError: {
          code: 'ARTIFACT_UNREADABLE',
          details: { patentCaseCode: 'FORMAT_UNSUPPORTED' },
        },
      },
    })

    const legacyContext = await caseContext(await tempRoot('dsh-project-legacy-device-'), [workspace])
    const legacyService = await serviceFor(legacyContext, workspace, { mode: 'legacy' })
    await expect(legacyService.listProjects(signal)).resolves.toEqual({ supported: false, projects: [] })
    const legacyFailure = await legacyService.readProjectCaseSummary(refOf(matterId, project.projectId), signal)
      .catch((error: unknown) => error)
    expect(remoteErrorOf(legacyFailure)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'OPERATION_NOT_ALLOWED' } },
    })
    const legacyRevision = await legacyService.applyProjectAnnotationPatch({
      version: WORKBENCH_DTO_V2,
      requestId: 'legacy-project-revision',
      project: refOf(matterId, project.projectId),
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
    }, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(legacyRevision)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'OPERATION_NOT_ALLOWED' } },
    })
    expect(ingested.commitId).toMatch(/^sha256:/u)
    expect(branchFirst.commitId).toMatch(/^sha256:/u)
  }, 60_000)

  it('maps project listing read failures and rejects malformed committed project metadata', async () => {
    const workspace = await tempRoot('dsh-project-reader-errors-workspace-')
    const deviceRoot = await tempRoot('dsh-project-reader-errors-device-')
    const context = await caseContext(deviceRoot, [workspace])
    const matterId = brandString<MatterId>('matter_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb')
    await initializeMatter(context, workspace, matterId)
    const reader = new ManagedWorkbenchProjectReader({ patentCase: context.patentCase, workspaceRoot: workspace })
    const read = vi.spyOn(context.patentCase, 'readCaseProjection')
    try {
      read.mockRejectedValueOnce(new Error('offline'))
      await expect(reader.listProjects(matterId)).rejects.toMatchObject({
        workbenchError: { code: 'ARTIFACT_UNREADABLE' },
      })
      read.mockRejectedValueOnce(new PatentCaseProtocolError('REFERENCE_MISSING', 'missing'))
      await expect(reader.listProjects(matterId)).rejects.toMatchObject({
        workbenchError: { code: 'CASE_NOT_FOUND' },
      })
    } finally {
      read.mockRestore()
    }
    const host = createCaseHostWriter(context.patentCase)
    const write = await context.patentCase.beginOperation(operation(matterId))
    const written = await host.putCaseRecord(write.context, workspace, record('patent.application.project', { invalid: true }), {
      capabilities: [...APPLICATION_CASE_CAPABILITIES],
    })
    const commit = await context.patentCase.beginOperation(operation(matterId))
    await host.publishCaseCommit(commit.context, workspace, record('case.commit', {
      operationId: commit.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [written.digest],
      restrictionGeneration: 0,
    }), { capabilities: [...APPLICATION_CASE_CAPABILITIES] })
    await expect(reader.listProjects(matterId)).rejects.toMatchObject({
      workbenchError: { code: 'ARTIFACT_UNREADABLE' },
    })
  })

})
