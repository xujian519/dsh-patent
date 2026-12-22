import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter, type CaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  canonicalDigest,
  contentDigest,
  type CandidateId,
  type Digest,
  type MatterId,
  type PatentCaseProjection,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case/protocol'
import { ARTIFACT_RECORD_KIND, type CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  APPLICATION_DRAFT_DOMAIN_TYPES,
  FIGURE_COMPATIBILITY_RECORD_TYPE,
  FIGURE_HANDOFF_CAPABILITY,
  FIGURE_HANDOFF_RECORD_TYPE,
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  artifactRef,
  canonicalJson,
  isJsonRecord,
  recomputeDrawingArtifactDigest,
  receiptRef,
  sha256Hex,
  validateFigureWorkbenchHandoff,
  type CaseResourceRevisionRef,
  type DrawingArtifact,
  type FigureDraftSnapshot,
  type FigureId,
} from '@deepseek-ai/dsh-patent-core'
import { buildFixtureFigure, readWorkbenchFixture } from './workbench-fixture-cases.ts'
import { APPLICATION_CASE_READ_OPTIONS, linearCaseCommitHeads } from '../src/application/managed-records.ts'
import { ApplicationProjectService } from '../src/application/project-service.ts'
import { ApplicationDraftSnapshotService } from '../src/application/draft-service.ts'
import { FigureCompatibilityService } from '../src/application/compatibility-service.ts'
import { FigureArtifactImportService } from '../src/application/figure-artifact-import.ts'
import { FigureHandoffService } from '../src/application/figure-handoff-service.ts'
import {
  validateImportedFigureContent,
  validateImportedFigureReceipt,
} from '../src/application/figure-artifact-content.ts'
import { verifyExistingContent } from '../src/application/figure-artifact-import-records.ts'
import type { ImportedFigureArtifact, ImportedFigureSource } from '../src/application/figure-artifact-types.ts'
import type { ProjectId } from '@deepseek-ai/dsh-patent-core/workbench-types'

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

function producerRecord(context: { readonly principal: { readonly actorId: string; readonly deviceId: string } }) {
  return {
    kind: 'service' as const,
    id: producer.id,
    version: producer.version,
    actorName: producer.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

async function appendRestriction(
  context: Context,
  workspace: string,
  matterId: MatterId,
  generation = 1,
): Promise<void> {
  const operationId = context.patentCase.createId('operation')
  const started = await context.patentCase.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ kind: 'test.restriction', matterId, generation }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: generation - 1,
    action: 'case.restriction',
  })
  await createCaseHostWriter(context.patentCase).putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.restriction',
    createdAt,
    producer: producerRecord(started.context),
    body: {
      restrictionId: `restriction_${String(generation).repeat(32)}`,
      generation,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: `r${String(generation)}`, effect: 'deny', action: 'model.call' }],
      operationId,
    },
  }, APPLICATION_CASE_READ_OPTIONS)
}

async function put(root: string, relativePath: string, content: string | Uint8Array): Promise<string> {
  const path = join(root, relativePath)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, content)
  return path
}

async function createCase(options: { readonly abstractDraft?: boolean; readonly legacyCaseId?: string } = {}) {
  const workspace = await temporary('dsh-handoff-workspace-')
  const deviceRoot = await temporary('dsh-handoff-device-')
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  const service = context.patentCase
  const writer = createCaseHostWriter(service)
  const matterId = service.createId('matter')
  const bootstrap = await service.beginOperation({
    operationId: service.createId('operation'),
    requestDigest: canonicalDigest({ kind: 'case.create', matterId }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'case.create',
  })
  await writer.initializeCasePackage(bootstrap.context, workspace, {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt,
    producer: producerRecord(bootstrap.context),
    body: { matterId, source: { kind: 'new' }, operationId: bootstrap.context.operationId },
  })
  const sharedProjection = options.legacyCaseId === undefined
    ? undefined
    : await seedSharedProjection(context, workspace, matterId, options.legacyCaseId)
  const projectService = new ApplicationProjectService({ patentCase: service, workspaceRoot: workspace, producer })
  const projectOperationId = service.createId('operation')
  const project = await projectService.createProject({
    operationId: projectOperationId,
    matterId,
    projectId: service.createId('project'),
    title: '统一案件交接',
    applicationType: 'utility_model',
  })
  const draftFiles = [
    { role: 'claims' as const, relativePath: '04-撰写/权利要求书.md' },
    { role: 'specification' as const, relativePath: '04-撰写/说明书.txt' },
    ...(options.abstractDraft === true ? [{ role: 'abstract' as const, relativePath: '04-撰写/摘要.txt' }] : []),
  ]
  for (const file of draftFiles) {
    await put(workspace, file.relativePath, `${file.role} 文本\n`)
  }
  const drafts = await new ApplicationDraftSnapshotService({
    patentCase: service,
    workspaceRoot: workspace,
    producer,
  }).snapshotFromWorkspace({
    operationId: service.createId('operation'),
    matterId,
    projectId: project.project.projectId,
    files: draftFiles,
  })
  const byRole = new Map(drafts.drafts.map(item => [item.role, item]))
  const draftSnapshot: FigureDraftSnapshot = {
    claimsDraft: draftRef(byRole.get('claims')),
    specificationDraft: draftRef(byRole.get('specification')),
    ...(byRole.get('abstract') === undefined ? {} : { abstractDraft: draftRef(byRole.get('abstract')) }),
  }
  return {
    context,
    service,
    writer,
    workspace,
    matterId,
    projectId: project.project.projectId,
    projectOperationId,
    draftSnapshot,
    ...(sharedProjection === undefined ? {} : { sharedProjection }),
  }
}

function draftRef(item: {
  readonly resourceId: ResourceId
  readonly revisionId: RevisionId
  readonly snapshotDigest: Digest
} | undefined): CaseResourceRevisionRef {
  if (item === undefined) throw new Error('missing draft role')
  return { resourceId: item.resourceId, revisionId: item.revisionId, snapshotDigest: item.snapshotDigest }
}

function importRequest(
  service: Context['patentCase'],
  matterId: MatterId,
  projectId: ProjectId,
  pointers: readonly string[],
  operationId: OperationId = service.createId('operation'),
) {
  return { operationId, matterId, projectId, pointers }
}

function proxyWriter(real: CaseHostWriter, overrides: Partial<CaseHostWriter>): CaseHostWriter {
  return new Proxy(real, {
    get(target, property) {
      if (typeof property === 'string' && property in overrides) {
        const override = overrides[property as keyof CaseHostWriter]
        if (override !== undefined) return override
      }
      const value = Reflect.get(target, property, target) as CaseHostWriter[keyof CaseHostWriter] | undefined
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

async function seedSharedProjection(
  context: Context,
  workspace: string,
  matterId: MatterId,
  legacyCaseId: string,
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId; readonly snapshotDigest: Digest }> {
  const service = context.patentCase
  const writer = createCaseHostWriter(service)
  const operationId = service.createId('operation')
  const started = await service.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ kind: 'shared.projection', matterId, legacyCaseId }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'shared.projection',
  })
  const producerValue = producerRecord(started.context)
  const resourceId = service.createId('resource')
  const revisionId = service.createId('revision')
  await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt,
    producer: producerValue,
    body: {
      resourceId,
      scope: 'shared',
      domainType: FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
      operationId,
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  const bytes = new TextEncoder().encode(canonicalJson({
    schemaVersion: 1,
    legacyCaseId,
    applicationType: 'utility_model',
    figures: [],
    artifacts: [],
    sources: [],
  }))
  const object = await writer.putCaseObject(started.context, workspace, bytes)
  await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt,
    producer: producerValue,
    body: {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: object.digest,
      mediaType: 'application/json',
      byteLength: bytes.byteLength,
      domainRecordIds: [],
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
  await writer.publishCaseCommit(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt,
    producer: producerValue,
    body: {
      operationId,
      parentCommitIds: [...linearCaseCommitHeads(projection)],
      revisions: [{ resourceId, revisionId }],
      recordRefs: [],
      restrictionGeneration: projection.restrictionGeneration,
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  return { resourceId, revisionId, snapshotDigest: object.digest }
}

async function putProjectWorkbenchResource(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projectId: ProjectId,
  domainType: string = FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
): Promise<ResourceId> {
  const service = context.patentCase
  const operationId = service.createId('operation')
  const started = await service.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ kind: 'pending.projection', matterId, projectId, operationId }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'pending.projection',
  })
  const resourceId = service.createId('resource')
  await createCaseHostWriter(service).putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt,
    producer: producerRecord(started.context),
    body: {
      resourceId,
      scope: 'project',
      projectId,
      domainType,
      operationId,
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  return resourceId
}

async function appendProjectionBranch(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projection: CaseResourceRevisionRef,
  parentCommitId: Digest,
): Promise<RevisionId> {
  const service = context.patentCase
  const writer = createCaseHostWriter(service)
  const operationId = service.createId('operation')
  const started = await service.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ kind: 'projection.branch', matterId, parentCommitId }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'projection.branch',
  })
  const revision = await service.readCaseRevision(
    workspace,
    matterId,
    projection.resourceId,
    projection.revisionId,
    APPLICATION_CASE_READ_OPTIONS,
  )
  const revisionId = service.createId('revision')
  await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt,
    producer: producerRecord(started.context),
    body: {
      revisionId,
      resourceId: projection.resourceId,
      parentRevisionIds: [],
      snapshotDigest: projection.snapshotDigest,
      mediaType: 'application/json',
      byteLength: revision.bytes.byteLength,
      domainRecordIds: [],
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  await writer.publishCaseCommit(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt,
    producer: producerRecord(started.context),
    body: {
      operationId,
      parentCommitIds: [parentCommitId],
      revisions: [{ resourceId: projection.resourceId, revisionId }],
      recordRefs: [],
      restrictionGeneration: 0,
    },
  }, APPLICATION_CASE_READ_OPTIONS)
  return revisionId
}

async function buildFigureOutput(workspace: string, caseId: string, relativeRoot = 'case-output') {
  const fixture = { ...readWorkbenchFixture('utility-model-shell-spring.json'), caseId }
  const caseDir = join(workspace, relativeRoot)
  await mkdir(caseDir, { recursive: true })
  for (const figure of fixture.figures) await buildFixtureFigure(caseDir, fixture, figure)
  return {
    caseDir,
    pointers: fixture.figures.map(figure => `${relativeRoot}/figure-sources/current/fig${String(figure.figureNumber)}.json`),
    fixture,
  }
}

async function figureReceiptRef(caseDir: string, pointerPath: string): Promise<string> {
  const pointer = JSON.parse(await readFile(
    join(caseDir, pointerPath.slice(pointerPath.indexOf('figure-sources/'))),
    'utf8',
  )) as { readonly artifactRef: string }
  const artifact = JSON.parse(await readFile(join(caseDir, 'artifacts', `${pointer.artifactRef}.json`), 'utf8')) as {
    readonly pdir: { readonly document: { readonly semanticConfirmation?: { readonly approvalReceiptRef: string } } }
  }
  const receiptRef = artifact.pdir.document.semanticConfirmation?.approvalReceiptRef
  if (receiptRef === undefined) throw new Error('fixture figure has no semantic confirmation')
  return receiptRef
}

async function unconfirmedFigureOutput(workspace: string, caseId: string, relativeRoot: string) {
  const output = await buildFigureOutput(workspace, caseId, relativeRoot)
  const pointerPath = join(output.caseDir, 'figure-sources/current/fig1.json')
  const pointer = JSON.parse(await readFile(pointerPath, 'utf8')) as {
    readonly artifactRef: string
    readonly artifactDigest: string
  }
  const artifact = JSON.parse(await readFile(
    join(output.caseDir, 'artifacts', `${pointer.artifactRef}.json`),
    'utf8',
  )) as DrawingArtifact
  const { semanticConfirmation: _confirmation, ...document } = artifact.pdir.document
  const withoutConfirmation = {
    ...artifact,
    pdir: { ...artifact.pdir, document },
  } as DrawingArtifact
  const digest = recomputeDrawingArtifactDigest(withoutConfirmation)
  const resigned = {
    ...withoutConfirmation,
    digests: { ...withoutConfirmation.digests, artifactDigest: digest },
  } as DrawingArtifact
  const ref = artifactRef(resigned)
  await writeFile(join(output.caseDir, 'artifacts', `${ref}.json`), canonicalJson(resigned), 'utf8')
  await writeFile(pointerPath, JSON.stringify({ ...pointer, artifactRef: ref, artifactDigest: digest }), 'utf8')
  return { ...output, pointers: [output.pointers[0]!] }
}

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] }

function resignArtifact(
  original: DrawingArtifact,
  mutate: (copy: Mutable<DrawingArtifact>) => void,
): { readonly artifact: DrawingArtifact; readonly text: string; readonly artifactRef: string; readonly artifactDigest: string } {
  const copy = structuredClone(original) as Mutable<DrawingArtifact>
  mutate(copy)
  const digest = recomputeDrawingArtifactDigest(copy)
  const artifact: DrawingArtifact = { ...copy, digests: { ...copy.digests, artifactDigest: digest } }
  return {
    artifact,
    text: canonicalJson(artifact),
    artifactRef: artifactRef(artifact),
    artifactDigest: digest,
  }
}

function testRef(index: number, text: string): CaseResourceRevisionRef {
  return {
    resourceId: brandString<ResourceId>(`resource_${index.toString(16).padStart(32, '0')}`),
    revisionId: brandString<RevisionId>(`revision_${index.toString(16).padStart(32, '0')}`),
    snapshotDigest: contentDigest(new TextEncoder().encode(text)),
  }
}

async function loadFigureContentFixture(workspace: string, caseId: string) {
  const output = await buildFigureOutput(workspace, caseId, 'content-output')
  const pointer = JSON.parse(await readFile(join(output.caseDir, 'figure-sources/current/fig1.json'), 'utf8')) as {
    readonly caseId: string
    readonly figureId: string
    readonly figureNumber: number
    readonly artifactRef: string
    readonly artifactDigest: string
    readonly sources: {
      readonly input: { readonly ref: string; readonly sha256: string }
      readonly geometry: { readonly ref: string; readonly sha256: string }
      readonly svg: { readonly ref: string; readonly sha256: string }
      readonly specification?: { readonly ref: string; readonly sha256: string }
    }
  }
  const artifactText = await readFile(join(output.caseDir, 'artifacts', `${pointer.artifactRef}.json`), 'utf8')
  const inputText = await readFile(join(output.caseDir, pointer.sources.input.ref), 'utf8')
  const geometryText = await readFile(join(output.caseDir, pointer.sources.geometry.ref), 'utf8')
  const svgText = await readFile(join(output.caseDir, pointer.sources.svg.ref), 'utf8')
  const specificationText = pointer.sources.specification === undefined
    ? undefined
    : await readFile(join(output.caseDir, pointer.sources.specification.ref), 'utf8')
  const source = (value: { readonly ref: string; readonly sha256: string }, index: number): ImportedFigureSource => ({
    ref: value.ref,
    sha256: value.sha256,
    resource: testRef(index, value.sha256),
  })
  const expected: ImportedFigureArtifact = {
    figureId: brandString<FigureId>(pointer.figureId),
    figureNumber: pointer.figureNumber,
    artifactRef: pointer.artifactRef,
    artifactDigest: pointer.artifactDigest,
    artifact: testRef(0, artifactText),
    sources: {
      input: source(pointer.sources.input, 1),
      geometry: source(pointer.sources.geometry, 2),
      svg: source(pointer.sources.svg, 3),
      ...(pointer.sources.specification === undefined
        ? {}
        : { specification: source(pointer.sources.specification, 4) }),
    },
  }
  return {
    output,
    pointer,
    expected,
    artifact: JSON.parse(artifactText) as DrawingArtifact,
    artifactText,
    inputText,
    geometryText,
    svgText,
    specificationText,
  }
}

function importService(context: Context, workspace: string, writer?: CaseHostWriter): FigureArtifactImportService {
  return new FigureArtifactImportService({
    patentCase: context.patentCase,
    workspaceRoot: workspace,
    producer,
    ...(writer === undefined ? {} : { writer }),
    now: () => new Date(createdAt),
  })
}

function handoffService(context: Context, workspace: string, writer?: CaseHostWriter): FigureHandoffService {
  return new FigureHandoffService({
    patentCase: context.patentCase,
    workspaceRoot: workspace,
    producer,
    ...(writer === undefined ? {} : { writer }),
    now: () => new Date(createdAt),
  })
}

describe('FigureArtifactImportService and FigureHandoffService', () => {
  it('stages PDIR v2 figures, commits one atomic handoff, and replays idempotently', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const importOperationId = service.createId('operation')
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: importOperationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })
    expect(imported.status).toBe('staged')
    expect(imported.figures).toHaveLength(2)
    expect(imported.figures.every(figure => figure.artifact.resourceId !== figure.sources.input.resource.resourceId)).toBe(true)
    const stagedProjection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    expect(stagedProjection.resources.filter(resource => resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE
      && resource.scope === 'project')).toEqual([])

    const replayedImport = await importService(context, workspace).importFigureArtifacts({
      operationId: importOperationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })
    expect(replayedImport.status).toBe('replayed')
    expect(replayedImport.candidateRecordId).toBe(imported.candidateRecordId)
    await expect(importService(context, workspace).importFigureArtifacts({
      operationId: importOperationId,
      matterId,
      projectId,
      pointers: [output.pointers[0]!],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const prepareOperationId = service.createId('operation')
    const request = {
      operationId: prepareOperationId,
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const prepared = await handoffService(context, workspace).prepareFigureHandoff(request)
    expect(prepared.status).toBe('prepared')
    expect(prepared.compatibility).toMatchObject({ legacyCaseId: String(matterId), origin: 'matter-identity' })
    expect(prepared.handoff).toEqual(validateFigureWorkbenchHandoff(prepared.handoff))
    expect(prepared.handoff.baseProjection).toEqual(prepared.projection)
    const committed = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const projectProjection = committed.resources.find(resource => resource.scope === 'project'
      && resource.projectId === projectId
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    expect(projectProjection?.heads).toHaveLength(1)
    expect(projectProjection?.heads[0]?.revisionId).toBe(prepared.projection.revisionId)
    expect(committed.records.some(state => state.status === 'valid'
      && state.record.kind === FIGURE_COMPATIBILITY_RECORD_TYPE)).toBe(true)
    expect(committed.records.some(state => state.status === 'valid'
      && state.record.kind === FIGURE_HANDOFF_RECORD_TYPE)).toBe(true)
    const commitState = committed.records.find(state => state.id === prepared.commitId && state.status === 'valid')
    if (commitState?.status !== 'valid' || commitState.record.kind !== 'case.commit') throw new Error('missing commit')
    expect(commitState.record.body.revisions).toEqual(expect.arrayContaining([
      { resourceId: draftSnapshot.claimsDraft.resourceId, revisionId: draftSnapshot.claimsDraft.revisionId },
      { resourceId: imported.figures[0]!.artifact.resourceId, revisionId: imported.figures[0]!.artifact.revisionId },
      { resourceId: prepared.projection.resourceId, revisionId: prepared.projection.revisionId },
    ]))
    const committedKinds = commitState.record.body.recordRefs.map(ref =>
      committed.records.find(state => state.id === ref && state.status === 'valid'))
      .flatMap(state => state?.status === 'valid' ? [state.record.kind] : [])
    expect(committedKinds).toEqual(expect.arrayContaining([
      FIGURE_COMPATIBILITY_RECORD_TYPE,
      FIGURE_HANDOFF_RECORD_TYPE,
    ]))
    const projectionBytes = (await service.readCaseRevision(
      workspace,
      matterId,
      prepared.projection.resourceId,
      prepared.projection.revisionId,
      APPLICATION_CASE_READ_OPTIONS,
    )).bytes
    const projectionBody = JSON.parse(new TextDecoder().decode(projectionBytes)) as {
      readonly legacyCaseId: string
      readonly figures: readonly unknown[]
      readonly sources: readonly unknown[]
    }
    expect(projectionBody.legacyCaseId).toBe(String(matterId))
    expect(projectionBody.figures).toHaveLength(2)
    expect(projectionBody.sources.length).toBeLessThan(imported.figures.reduce((count, figure) =>
      count + 3 + (figure.sources.specification === undefined ? 0 : 1), 0))

    const replayed = await handoffService(context, workspace).prepareFigureHandoff(request)
    expect(replayed).toMatchObject({ status: 'replayed', commitId: prepared.commitId, handoff: prepared.handoff })
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      ...request,
      expectedProjectionRevisionId: prepared.projection.revisionId,
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  }, 60_000)

  it('stages figure approval receipts with the handoff and rejects missing or altered receipts', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const importOperationId = service.createId('operation')
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: importOperationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const receipts = imported.figures.map(figure => figure.receipt)
    expect(receipts.every(receipt => receipt !== undefined)).toBe(true)
    const reimported = await importService(context, workspace).importFigureArtifacts({
      operationId: importOperationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })
    expect(reimported.status).toBe('replayed')
    expect(reimported.figures.map(figure => figure.receipt?.recordId))
      .toEqual(imported.figures.map(figure => figure.receipt?.recordId))

    const operationId = service.createId('operation')
    const request = {
      operationId,
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const prepared = await handoffService(context, workspace).prepareFigureHandoff(request)
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const commit = projection.records.find(state => state.status === 'valid' && state.id === prepared.commitId)
    if (commit?.status !== 'valid' || commit.record.kind !== 'case.commit') throw new Error('missing handoff commit')
    const committedRefs = new Set(commit.record.body.recordRefs.map(String))
    for (const receipt of receipts) {
      if (receipt === undefined) throw new Error('missing staged receipt')
      expect(committedRefs.has(String(receipt.recordId))).toBe(true)
      const record = projection.records.find(state => state.status === 'valid' && state.id === receipt.recordId)
      expect(record?.status === 'valid' ? record.record.kind : undefined).toBe(ARTIFACT_RECORD_KIND)
    }
    await expect(handoffService(context, workspace).prepareFigureHandoff(request))
      .resolves.toMatchObject({ status: 'replayed', commitId: prepared.commitId })

    const withoutReceipt = imported.figures.map((figure) => {
      const copy = { ...figure }
      delete copy.receipt
      return copy
    })
    const subsequent = (figures: typeof imported.figures) => ({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures,
      expectedProjectionRevisionId: prepared.projection.revisionId,
      supersedesHandoffId: prepared.handoff.handoffId,
    })
    await expect(handoffService(context, workspace).prepareFigureHandoff(subsequent(withoutReceipt)))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const swappedDigest = imported.figures.map((figure, index) => index !== 0 || figure.receipt === undefined
      ? figure
      : {
        ...figure,
        receipt: {
          ...figure.receipt,
          contentDigest: canonicalDigest({ kind: 'swapped-receipt-content' }),
        },
      })
    await expect(handoffService(context, workspace).prepareFigureHandoff(subsequent(swappedDigest)))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const swappedRef = imported.figures.map((figure, index) => index !== 0 || figure.receipt === undefined
      ? figure
      : { ...figure, receipt: { ...figure.receipt, ref: `figure_review@${'a'.repeat(64)}` } })
    await expect(handoffService(context, workspace).prepareFigureHandoff(subsequent(swappedRef)))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const missingRecord = imported.figures.map((figure, index) => index !== 0 || figure.receipt === undefined
      ? figure
      : {
        ...figure,
        receipt: {
          ...figure.receipt,
          recordId: canonicalDigest({ kind: 'missing-receipt-record' }),
        },
      })
    await expect(handoffService(context, workspace).prepareFigureHandoff(subsequent(missingRecord)))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const unconfirmed = await unconfirmedFigureOutput(workspace, String(matterId), 'unconfirmed-output')
    const unconfirmedImport = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: unconfirmed.pointers,
    })
    const unconfirmedFigure = unconfirmedImport.figures[0]!
    expect(unconfirmedFigure.receipt).toBeUndefined()
    await expect(handoffService(context, workspace).prepareFigureHandoff(subsequent([
      { ...unconfirmedFigure, receipt: imported.figures[0]!.receipt! },
    ]))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const unconfirmedRequest = subsequent(unconfirmedImport.figures)
    const preparedUnconfirmed = await handoffService(context, workspace).prepareFigureHandoff(unconfirmedRequest)
    expect(preparedUnconfirmed.status).toBe('prepared')
    await expect(handoffService(context, workspace).prepareFigureHandoff(unconfirmedRequest))
      .resolves.toMatchObject({ status: 'replayed', commitId: preparedUnconfirmed.commitId })

    const firstReceipt = imported.figures[0]!.receipt!
    const duplicateOperation = await service.beginOperation({
      operationId: service.createId('operation'),
      requestDigest: canonicalDigest({ kind: 'test.duplicate-receipt', matterId }),
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.write',
    })
    await createCaseHostWriter(service).putCaseRecord(duplicateOperation.context, workspace, {
      schemaVersion: 1,
      kind: ARTIFACT_RECORD_KIND,
      createdAt,
      producer: producerRecord(duplicateOperation.context),
      body: {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref: firstReceipt.ref,
        digest: firstReceipt.ref.slice('figure_review@'.length),
        contentDigest: firstReceipt.contentDigest,
        bytes: 1,
        mediaType: 'application/json',
        operationId: duplicateOperation.context.operationId,
        createdAt,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(importService(context, workspace).importFigureArtifacts({
      operationId: importOperationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const missingOutput = await buildFigureOutput(workspace, String(matterId), 'missing-receipt-output')
    const missingReceiptRef = await figureReceiptRef(missingOutput.caseDir, missingOutput.pointers[0]!)
    await rm(join(missingOutput.caseDir, 'artifacts', `${missingReceiptRef}.json`))
    await expect(importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: [missingOutput.pointers[0]!],
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const alteredOutput = await buildFigureOutput(workspace, String(matterId), 'altered-receipt-output')
    const alteredReceiptRef = await figureReceiptRef(alteredOutput.caseDir, alteredOutput.pointers[0]!)
    const alteredPath = join(alteredOutput.caseDir, 'artifacts', `${alteredReceiptRef}.json`)
    await chmod(alteredPath, 0o600)
    await writeFile(alteredPath, `${await readFile(alteredPath, 'utf8')} `, 'utf8')
    await expect(importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: [alteredOutput.pointers[0]!],
    })).rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })
  }, 60_000)

  it('inherits an existing shared projection compatibility identity without rewriting it', async () => {
    const legacyCaseId = 'utility-model-shell-spring'
    const { context, service, workspace, matterId, projectId, draftSnapshot, sharedProjection } = await createCase({ legacyCaseId })
    const output = await buildFigureOutput(workspace, legacyCaseId)
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    if (sharedProjection === undefined) throw new Error('missing shared projection fixture')
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: [{
        ...imported.figures[0]!,
        artifact: {
          resourceId: sharedProjection.resourceId,
          revisionId: sharedProjection.revisionId,
          snapshotDigest: sharedProjection.snapshotDigest,
        },
      }],
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    await put(workspace, '04-撰写/权利要求书.md', '# 共享案更新稿\n')
    await put(workspace, '04-撰写/说明书.txt', '共享案更新说明书\n')
    const refreshed = await new ApplicationDraftSnapshotService({
      patentCase: service,
      workspaceRoot: workspace,
      producer,
    }).snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [
        { role: 'claims', relativePath: '04-撰写/权利要求书.md' },
        { role: 'specification', relativePath: '04-撰写/说明书.txt' },
      ],
    })
    const refreshedByRole = new Map(refreshed.drafts.map(item => [item.role, item]))
    const freshDraftSnapshot: FigureDraftSnapshot = {
      claimsDraft: draftRef(refreshedByRole.get('claims')),
      specificationDraft: draftRef(refreshedByRole.get('specification')),
    }
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    const prepared = await handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: freshDraftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })
    expect(prepared.compatibility).toMatchObject({ legacyCaseId, origin: 'legacy-projection' })
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const shared = projection.resources.find(resource => resource.scope === 'shared'
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    expect(shared?.heads).toHaveLength(1)
    expect(shared?.heads[0]?.revisionId).toBe(sharedProjection.revisionId)
    const project = projection.resources.find(resource => resource.scope === 'project'
      && resource.projectId === projectId
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    expect(project?.resourceId).not.toBe(shared?.resourceId)
    expect(project?.heads[0]?.revisionId).toBe(prepared.projection.revisionId)
    const compat = projection.records.find(state => state.status === 'valid'
      && state.record.kind === FIGURE_COMPATIBILITY_RECORD_TYPE)
    expect(compat?.status).toBe('valid')
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: freshDraftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: service.createId('revision'),
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    const subsequent = await handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: freshDraftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: prepared.projection.revisionId,
      supersedesHandoffId: prepared.handoff.handoffId,
    })
    expect(subsequent.status).toBe('prepared')
  }, 60_000)

  it('rejects malformed pointers, non-PDIR inputs, mismatched digests, and cross-case artifacts', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const importer = importService(context, workspace)
    const request = importRequest.bind(undefined, service, matterId, projectId)
    await expect(importer.importFigureArtifacts(request([]))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!, output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(importer.importFigureArtifacts(request(['/absolute/figure-sources/current/fig1.json'])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await expect(importer.importFigureArtifacts(request(['../escape/figure-sources/current/fig1.json'])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await expect(importer.importFigureArtifacts(request(['case-output/not-current/fig1.json'])))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const pointerPath = join(output.caseDir, 'figure-sources/current/fig1.json')
    const pointerText = await readFile(pointerPath, 'utf8')
    const wrongName = join(output.caseDir, 'figure-sources/current/fig2.json')
    await writeFile(wrongName, pointerText)
    await expect(importer.importFigureArtifacts(request(['case-output/figure-sources/current/fig2.json'])))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const rawSvg = join(output.caseDir, 'figure-sources/current/fig3.json')
    await writeFile(rawSvg, '<svg />')
    await expect(importer.importFigureArtifacts(request(['case-output/figure-sources/current/fig3.json'])))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const originalArtifact = JSON.parse(pointerText) as {
      readonly artifactRef: string
      readonly sources: {
        readonly input: unknown
        readonly geometry: unknown
        readonly svg: { readonly ref: string; readonly sha256: string }
        readonly specification?: unknown
      }
    }
    const parsedPointer = JSON.parse(pointerText) as Record<string, unknown>
    const v1Text = '{"version":1}'
    const v1Ref = `drawing_artifact@${sha256Hex(v1Text)}`
    const v1Path = join(output.caseDir, 'artifacts', `${v1Ref}.json`)
    await writeFile(v1Path, v1Text)
    const v1Pointer = { ...parsedPointer, artifactRef: v1Ref, figureNumber: 1, figureId: 'fig-v1' }
    const v1PointerPath = join(output.caseDir, 'figure-sources/current/fig1.json')
    await writeFile(v1PointerPath, JSON.stringify(v1Pointer))
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await writeFile(pointerPath, pointerText)

    const badDigestPointer = { ...parsedPointer, artifactDigest: 'f'.repeat(64) }
    await writeFile(pointerPath, JSON.stringify(badDigestPointer))
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })
    await writeFile(pointerPath, pointerText)

    const badSvgPointer = {
      ...parsedPointer,
      sources: {
        ...originalArtifact.sources,
        svg: { ...originalArtifact.sources.svg, sha256: 'e'.repeat(64) },
      },
    }
    await writeFile(pointerPath, JSON.stringify(badSvgPointer))
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })
    await writeFile(pointerPath, pointerText)

    const linkedPointer = join(output.caseDir, 'figure-sources/current/fig-linked.json')
    await symlink(pointerPath, linkedPointer)
    await expect(importer.importFigureArtifacts(request(['case-output/figure-sources/current/fig-linked.json'])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })

    const foreign = await buildFigureOutput(workspace, 'foreign-case', 'foreign-output')
    await expect(importer.importFigureArtifacts(request(foreign.pointers)))
      .rejects.toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })
    expect(output.pointers).toHaveLength(2)
  }, 60_000)

  it('fails a commit after candidate registration without exposing a projection, then recovers on retry', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const realWriter = createCaseHostWriter(service)
    let failCommit = true
    const flaky = proxyWriter(realWriter, {
      publishCaseCommit: async (context, workspaceRoot, input, options) => {
        if (failCommit) {
          failCommit = false
          throw new Error('simulated commit failure')
        }
        return realWriter.publishCaseCommit(context, workspaceRoot, input, options)
      },
    })
    await expect(handoffService(context, workspace, flaky).prepareFigureHandoff(request))
      .rejects.toThrow('simulated commit failure')
    const afterFailure = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const partial = afterFailure.resources.find(resource => resource.scope === 'project'
      && resource.projectId === projectId
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    expect(partial?.heads ?? []).toEqual([])
    const recovered = await handoffService(context, workspace).prepareFigureHandoff(request)
    expect(recovered.status).toBe('prepared')
    expect(recovered.handoff.baseProjection.revisionId).toBe(recovered.projection.revisionId)
  }, 60_000)

  it('recovers when failure leaves only the projection resource definition', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const realWriter = createCaseHostWriter(service)
    let failResource = true
    const partial = proxyWriter(realWriter, {
      putCaseRecord: async (operation, workspaceRoot, input, options) => {
        if (failResource && isJsonRecord(input) && input['kind'] === 'case.resource'
          && isJsonRecord(input['body'])
          && input['body']['domainType'] === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE) {
          failResource = false
          throw new Error('simulated failure after projection resource definition')
        }
        return realWriter.putCaseRecord(operation, workspaceRoot, input, options)
      },
    })
    await expect(handoffService(context, workspace, partial).prepareFigureHandoff(request))
      .rejects.toThrow('simulated failure after projection resource definition')
    const recovered = await handoffService(context, workspace).prepareFigureHandoff(request)
    expect(recovered.status).toBe('prepared')
  }, 60_000)

  it('rechecks the projection inside the case transaction when two handoffs start from the same head', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = (operationId: OperationId) => ({
      operationId,
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })
    const realWriter = createCaseHostWriter(service)
    let transactions = 0
    let signalSecondEntered: (() => void) | undefined
    let signalFirstFinished: (() => void) | undefined
    const secondEntered = new Promise<void>((resolve) => { signalSecondEntered = resolve })
    const firstFinished = new Promise<void>((resolve) => { signalFirstFinished = resolve })
    const gated = proxyWriter(realWriter, {
      withCaseWriteTransaction: async (operation, workspaceRoot, action) => {
        transactions += 1
        if (transactions === 1) {
          await secondEntered
          try {
            return await realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
          } finally {
            signalFirstFinished?.()
          }
        }
        signalSecondEntered?.()
        await firstFinished
        return realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
      },
    })
    const first = handoffService(context, workspace, gated).prepareFigureHandoff(request(service.createId('operation')))
    const second = handoffService(context, workspace, gated).prepareFigureHandoff(request(service.createId('operation')))
    const results = await Promise.allSettled([first, second])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.find(result => result.status === 'rejected')
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({ code: 'REVISION_STALE' })
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const figureProjection = projection.resources.find(resource => resource.scope === 'project'
      && resource.projectId === projectId
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    expect(figureProjection?.heads).toHaveLength(1)
  }, 60_000)

  it('replays a handoff committed after the initial read but before the case transaction', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const realWriter = createCaseHostWriter(service)
    let committed = false
    const racing = proxyWriter(realWriter, {
      withCaseWriteTransaction: async (operation, workspaceRoot, action) => {
        if (!committed) {
          committed = true
          await handoffService(context, workspace).prepareFigureHandoff(request)
        }
        return realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
      },
    })
    await expect(handoffService(context, workspace, racing).prepareFigureHandoff(request))
      .resolves.toMatchObject({ status: 'replayed' })
  }, 60_000)

  it('rejects invalid UTF-8 receipt objects and malformed stored handoff records', async () => {
    const { context, service, writer, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const figure = imported.figures[0]
    if (figure?.receipt === undefined) throw new Error('fixture receipt missing')
    const receiptBytes = new Uint8Array([0xff, 0xfe])
    const start = await service.beginOperation({
      operationId: service.createId('operation'),
      requestDigest: canonicalDigest({ kind: 'invalid-utf8-receipt' }),
      matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.write',
    })
    const object = await writer.putCaseObject(start.context, workspace, receiptBytes)
    const written = await writer.putCaseRecord(start.context, workspace, {
      schemaVersion: 1,
      kind: ARTIFACT_RECORD_KIND,
      createdAt,
      producer: producerRecord(start.context),
      body: {
        registration: 'evidence',
        artifactName: 'figure_review',
        ref: figure.receipt.ref,
        digest: figure.receipt.ref.slice('figure_review@'.length),
        contentDigest: object.digest,
        bytes: receiptBytes.byteLength,
        mediaType: 'application/json',
        operationId: start.context.operationId,
        createdAt,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: [{
        ...figure,
        receipt: { ref: figure.receipt.ref, contentDigest: object.digest, recordId: written.digest },
      }],
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const replayCase = await createCase()
    const replayOperationId = replayCase.service.createId('operation')
    const replayStart = await replayCase.service.beginOperation({
      operationId: replayOperationId,
      requestDigest: canonicalDigest({ kind: 'malformed-stored-handoff' }),
      matterId: replayCase.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'figure.handoff.prepare',
    })
    const malformed = await replayCase.writer.putCaseRecord(replayStart.context, replayCase.workspace, {
      schemaVersion: 1,
      kind: FIGURE_HANDOFF_RECORD_TYPE,
      createdAt,
      requires: [FIGURE_HANDOFF_CAPABILITY],
      producer: producerRecord(replayStart.context),
      body: {},
    }, APPLICATION_CASE_READ_OPTIONS)
    const projection = await replayCase.service.readCaseProjection(
      replayCase.workspace,
      replayCase.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    await replayCase.writer.publishCaseCommit(replayStart.context, replayCase.workspace, {
      schemaVersion: 1,
      kind: 'case.commit',
      createdAt,
      producer: producerRecord(replayStart.context),
      body: {
        operationId: replayOperationId,
        parentCommitIds: [...linearCaseCommitHeads(projection)],
        revisions: [],
        recordRefs: [malformed.digest],
        restrictionGeneration: 0,
      },
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(handoffService(replayCase.context, replayCase.workspace).prepareFigureHandoff({
      operationId: replayOperationId,
      matterId: replayCase.matterId,
      projectId: replayCase.projectId,
      drafts: replayCase.draftSnapshot,
      figures: [],
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  }, 60_000)

  it('recovers a failed first handoff under a fresh operation id', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const realWriter = createCaseHostWriter(service)
    const failingWriter = proxyWriter(realWriter, {
      publishCaseCommit: async () => { throw new Error('publish failed') },
    })
    await expect(handoffService(context, workspace, failingWriter).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })).rejects.toThrow('publish failed')
    const recovered = await handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })
    expect(recovered.status).toBe('prepared')
  }, 60_000)

  it('rejects a handoff when restrictions change before its case transaction starts', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const realWriter = createCaseHostWriter(service)
    let changed = false
    const changing = proxyWriter(realWriter, {
      withCaseWriteTransaction: async (operation, workspaceRoot, action) => {
        if (!changed) {
          changed = true
          await appendRestriction(context, workspace, matterId)
        }
        return realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
      },
    })
    await expect(handoffService(context, workspace, changing).prepareFigureHandoff(request))
      .rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
  }, 60_000)

  it('stages one definition set when identical imports race through the transaction gate', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const request = importRequest(service, matterId, projectId, output.pointers)
    const realWriter = createCaseHostWriter(service)
    let transactions = 0
    let signalSecondEntered: (() => void) | undefined
    let signalFirstFinished: (() => void) | undefined
    const secondEntered = new Promise<void>((resolve) => { signalSecondEntered = resolve })
    const firstFinished = new Promise<void>((resolve) => { signalFirstFinished = resolve })
    const gated = proxyWriter(realWriter, {
      withCaseWriteTransaction: async (operation, workspaceRoot, action) => {
        transactions += 1
        if (transactions === 1) {
          await secondEntered
          try {
            return await realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
          } finally {
            signalFirstFinished?.()
          }
        }
        signalSecondEntered?.()
        await firstFinished
        return realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
      },
    })
    const first = importService(context, workspace, gated).importFigureArtifacts(request)
    const second = importService(context, workspace, gated).importFigureArtifacts(request)
    const [left, right] = await Promise.all([first, second])
    expect([left.status, right.status].sort()).toEqual(['replayed', 'staged'])
    expect(left.candidateRecordId).toBe(right.candidateRecordId)
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const resourceIds = new Map<string, number>()
    const revisionIds = new Map<string, number>()
    for (const state of projection.records) {
      if (state.status !== 'valid') continue
      if (state.record.kind === 'case.resource') {
        const id = String(state.record.body.resourceId)
        resourceIds.set(id, (resourceIds.get(id) ?? 0) + 1)
      }
      if (state.record.kind === 'case.revision') {
        const id = String(state.record.body.revisionId)
        revisionIds.set(id, (revisionIds.get(id) ?? 0) + 1)
      }
    }
    const refs = left.figures.flatMap(figure => [
      figure.artifact,
      figure.sources.input.resource,
      figure.sources.geometry.resource,
      figure.sources.svg.resource,
      ...(figure.sources.specification === undefined ? [] : [figure.sources.specification.resource]),
    ])
    const expectedResourceIds = new Set(refs.map(ref => String(ref.resourceId)))
    const expectedRevisionIds = new Set(refs.map(ref => String(ref.revisionId)))
    for (const id of expectedResourceIds) {
      expect(resourceIds.get(id)).toBe(1)
    }
    for (const id of expectedRevisionIds) {
      expect(revisionIds.get(id)).toBe(1)
    }
  }, 60_000)

  it('rejects an import when restrictions change before its case transaction starts', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const request = importRequest(service, matterId, projectId, output.pointers)
    const realWriter = createCaseHostWriter(service)
    let changed = false
    const changing = proxyWriter(realWriter, {
      withCaseWriteTransaction: async (operation, workspaceRoot, action) => {
        if (!changed) {
          changed = true
          await appendRestriction(context, workspace, matterId)
        }
        return realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
      },
    })
    await expect(importService(context, workspace, changing).importFigureArtifacts(request))
      .rejects.toMatchObject({ code: 'RESTRICTION_CHANGED' })
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    expect(projection.records.some(state => state.status === 'valid'
      && state.record.kind === 'case.candidate')).toBe(false)
  }, 60_000)

  it('rejects an import when compatibility changes before its case transaction starts', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const request = importRequest(service, matterId, projectId, output.pointers)
    const realWriter = createCaseHostWriter(service)
    let changed = false
    const changing = proxyWriter(realWriter, {
      withCaseWriteTransaction: async (operation, workspaceRoot, action) => {
        if (!changed) {
          changed = true
          await new FigureCompatibilityService({
            patentCase: service,
            workspaceRoot: workspace,
            producer,
          }).ensureFigureCompatibility({
            operationId: service.createId('operation'),
            matterId,
            legacyCaseId: 'changed-case',
          })
        }
        return realWriter.withCaseWriteTransaction(operation, workspaceRoot, action)
      },
    })
    await expect(importService(context, workspace, changing).importFigureArtifacts(request))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    expect(projection.records.some(state => state.status === 'valid'
      && state.record.kind === 'case.candidate')).toBe(false)
  }, 60_000)

  it('rejects replay when the stored handoff carries another operation identity', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const realWriter = createCaseHostWriter(service)
    const tampered = proxyWriter(realWriter, {
      putCaseRecord: async (operation, workspaceRoot, input, options) => {
        if (isJsonRecord(input) && input['kind'] === FIGURE_HANDOFF_RECORD_TYPE && isJsonRecord(input['body'])) {
          return realWriter.putCaseRecord(operation, workspaceRoot, {
            ...input,
            body: { ...input['body'], operationId: service.createId('operation') },
          }, options)
        }
        return realWriter.putCaseRecord(operation, workspaceRoot, input, options)
      },
    })
    await expect(handoffService(context, workspace, tampered).prepareFigureHandoff(request))
      .resolves.toMatchObject({ status: 'prepared' })
    await expect(handoffService(context, workspace).prepareFigureHandoff(request))
      .rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  }, 60_000)

  it.each(['missing-compatibility', 'missing-candidate', 'extra-record', 'missing-revision'] as const)(
    'rejects replay when its commit differs by %s',
    async (scenario) => {
      const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
      const output = await buildFigureOutput(workspace, String(matterId))
      const imported = await importService(context, workspace).importFigureArtifacts({
        operationId: service.createId('operation'),
        matterId,
        projectId,
        pointers: output.pointers,
      })
      const request = {
        operationId: service.createId('operation'),
        matterId,
        projectId,
        drafts: draftSnapshot,
        figures: imported.figures,
        expectedProjectionRevisionId: null,
      }
      const realWriter = createCaseHostWriter(service)
      let compatibilityDigest: Digest | undefined
      let candidateDigest: Digest | undefined
      let extraDigest: Digest | undefined
      if (scenario === 'extra-record') {
        const operationId = service.createId('operation')
        const started = await service.beginOperation({
          operationId,
          requestDigest: canonicalDigest({ kind: 'test.extra-record', matterId }),
          matterId,
          projectId: null,
          baseRevisions: [],
          restrictionGeneration: 0,
          action: 'test.extra-record',
        })
        extraDigest = (await realWriter.putCaseRecord(started.context, workspace, {
          schemaVersion: 1,
          kind: 'case.resource',
          createdAt,
          producer: producerRecord(started.context),
          body: {
            resourceId: service.createId('resource'),
            scope: 'shared',
            domainType: 'test.extra-record',
            operationId,
          },
        }, APPLICATION_CASE_READ_OPTIONS)).digest
      }
      const tampered = proxyWriter(realWriter, {
        putCaseRecord: async (operation, workspaceRoot, input, options) => {
          const written = await realWriter.putCaseRecord(operation, workspaceRoot, input, options)
          if (isJsonRecord(input) && input['kind'] === FIGURE_COMPATIBILITY_RECORD_TYPE) {
            compatibilityDigest = written.digest
          }
          return written
        },
        registerCaseCandidate: async (operation, workspaceRoot, draft, options) => {
          if (scenario !== 'missing-candidate') {
            return realWriter.registerCaseCandidate(operation, workspaceRoot, draft, options)
          }
          candidateDigest = canonicalDigest({ kind: 'test.missing-candidate' })
          return {
            status: 'recorded',
            candidateId: brandString<CandidateId>(`candidate_${candidateDigest.slice('sha256:'.length, 'sha256:'.length + 32)}`),
            candidateRecordId: candidateDigest,
          }
        },
        publishCaseCommit: async (operation, workspaceRoot, input, options) => {
          if (!isJsonRecord(input) || !isJsonRecord(input['body'])) {
            return realWriter.publishCaseCommit(operation, workspaceRoot, input, options)
          }
          const body = input['body']
          const originalRefs = Array.isArray(body['recordRefs']) ? body['recordRefs'].map(String) : []
          const originalRevisions = Array.isArray(body['revisions']) ? body['revisions'] : []
          let recordRefs = originalRefs
          if (scenario === 'missing-compatibility') {
            recordRefs = originalRefs.filter(ref => ref !== String(compatibilityDigest))
          } else if (scenario === 'missing-candidate') {
            recordRefs = originalRefs.filter(ref => ref !== String(candidateDigest))
          } else if (scenario === 'extra-record') {
            recordRefs = [...originalRefs, String(extraDigest)]
          }
          let revisions = originalRevisions
          if (scenario === 'missing-revision') revisions = originalRevisions.slice(0, -1)
          return realWriter.publishCaseCommit(operation, workspaceRoot, {
            ...input,
            body: { ...body, recordRefs, revisions },
          }, options)
        },
      })
      await expect(handoffService(context, workspace, tampered).prepareFigureHandoff(request))
        .resolves.toMatchObject({ status: 'prepared' })
      await expect(handoffService(context, workspace).prepareFigureHandoff(request))
        .rejects.toMatchObject({ code: scenario === 'missing-compatibility' ? 'RECORD_INVALID' : 'OPERATION_ID_CONFLICT' })
    },
    60_000,
  )

  it('rejects conflicting bindings for the same source ref before publishing a projection', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const first = await buildFigureOutput(workspace, String(matterId), 'first-output')
    const second = await buildFigureOutput(workspace, String(matterId), 'second-output')
    const sharedRef = 'figure-sources/conflicting.input.json'
    const rebindInput = async (caseDir: string, pointerName: string): Promise<void> => {
      const pointerPath = join(caseDir, 'figure-sources/current', pointerName)
      const pointer = JSON.parse(await readFile(pointerPath, 'utf8')) as {
        artifactRef: string
        artifactDigest: string
        sources: { input: { ref: string; sha256: string } }
      }
      const artifact = JSON.parse(await readFile(join(caseDir, 'artifacts', `${pointer.artifactRef}.json`), 'utf8')) as DrawingArtifact
      const oldInputRef = pointer.sources.input.ref
      await put(caseDir, sharedRef, await readFile(join(caseDir, oldInputRef)))
      const rewritten = resignArtifact(artifact, (copy) => {
        copy.supportingEvidence = copy.supportingEvidence.map(source =>
          source.ref === oldInputRef && source.mediaType === 'application/json'
            ? { ...source, ref: sharedRef }
            : source)
      })
      await put(caseDir, `artifacts/${rewritten.artifactRef}.json`, rewritten.text)
      pointer.artifactRef = rewritten.artifactRef
      pointer.artifactDigest = rewritten.artifactDigest
      pointer.sources.input.ref = sharedRef
      await writeFile(pointerPath, JSON.stringify(pointer))
    }
    await rebindInput(first.caseDir, 'fig1.json')
    await rebindInput(second.caseDir, 'fig2.json')
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: [first.pointers[0]!, second.pointers[1]!],
    })
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    expect(projection.resources.some(resource => resource.scope === 'project'
      && resource.projectId === projectId
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)).toBe(false)
  }, 60_000)

  it('cancels after candidate registration and rejects stale projection expectations', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase({ abstractDraft: true })
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const request = {
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    }
    const realWriter = createCaseHostWriter(service)
    const controller = new AbortController()
    const cancelling = proxyWriter(realWriter, {
      registerCaseCandidate: async (context, workspaceRoot, draft, options) => {
        const result = await realWriter.registerCaseCandidate(context, workspaceRoot, draft, options)
        controller.abort()
        return result
      },
    })
    await expect(handoffService(context, workspace, cancelling).prepareFigureHandoff(request, controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    const prepared = await handoffService(context, workspace).prepareFigureHandoff(request)
    expect(prepared.status).toBe('prepared')

    await expect(handoffService(context, workspace).prepareFigureHandoff({
      ...request,
      operationId: service.createId('operation'),
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    await expect(handoffService(context, workspace).prepareFigureHandoff({
      ...request,
      operationId: service.createId('operation'),
      expectedProjectionRevisionId: service.createId('revision'),
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    const completed = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const projection = completed.resources.find(resource => resource.scope === 'project'
      && resource.projectId === projectId
      && resource.domainType === FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE)
    expect(projection?.heads).toHaveLength(1)
    const currentRevisionId = projection?.heads[0]?.revisionId
    if (currentRevisionId === undefined) throw new Error('missing projection head')
    const subsequent = await handoffService(context, workspace).prepareFigureHandoff({
      ...request,
      operationId: service.createId('operation'),
      expectedProjectionRevisionId: currentRevisionId,
      abstractFigureNumber: 1,
    })
    expect(subsequent.status).toBe('prepared')
    expect(subsequent.projection.revisionId).not.toBe(prepared.projection.revisionId)
  }, 60_000)
})

describe('validateImportedFigureContent', () => {
  it('rejects every artifact and source integrity failure', async () => {
    const workspace = await temporary('dsh-content-validation-workspace-')
    const fixture = await loadFigureContentFixture(workspace, 'content-case')
    const base = {
      expected: fixture.expected,
      compatibilityCaseId: fixture.pointer.caseId,
      artifactText: fixture.artifactText,
      inputText: fixture.inputText,
      geometryText: fixture.geometryText,
      svgText: fixture.svgText,
      ...(fixture.specificationText === undefined ? {} : { specificationText: fixture.specificationText }),
    }
    const capture = (input: Parameters<typeof validateImportedFigureContent>[0]) => {
      try {
        validateImportedFigureContent(input)
      } catch (error: unknown) {
        return error
      }
      throw new Error('expected validation failure')
    }
    expect(() => { validateImportedFigureContent(base) }).not.toThrow()
    expect(capture({ ...base, expected: { ...base.expected, artifactRef: 'bad-ref' } })).toMatchObject({ code: 'RECORD_INVALID' })
    expect(capture({ ...base, artifactText: `${base.artifactText} ` })).toMatchObject({ code: 'DIGEST_MISMATCH' })
    const v1Text = '{"version":1}'
    expect(capture({
      ...base,
      artifactText: v1Text,
      expected: { ...base.expected, artifactRef: `drawing_artifact@${sha256Hex(v1Text)}` },
    })).toMatchObject({ code: 'RECORD_INVALID' })
    const prettyText = JSON.stringify(JSON.parse(base.artifactText), null, 2)
    expect(capture({
      ...base,
      artifactText: prettyText,
      expected: { ...base.expected, artifactRef: `drawing_artifact@${sha256Hex(prettyText)}` },
    })).toMatchObject({ code: 'DIGEST_MISMATCH' })
    expect(capture({ ...base, expected: { ...base.expected, artifactDigest: '0'.repeat(64) } }))
      .toMatchObject({ code: 'DIGEST_MISMATCH' })
    expect(capture({ ...base, compatibilityCaseId: 'different-case' })).toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })
    expect(capture({ ...base, expected: { ...base.expected, figureId: brandString<FigureId>('fig-other') } }))
      .toMatchObject({ code: 'RECORD_INVALID' })
    const { specificationText: _specificationText, ...withoutSpecificationText } = base
    expect(capture(withoutSpecificationText)).toMatchObject({ code: 'RECORD_INVALID' })
    expect(capture({ ...base, specificationText: `${fixture.specificationText ?? ''} ` }))
      .toMatchObject({ code: 'DIGEST_MISMATCH' })

    const noGeometry = resignArtifact(fixture.artifact, (copy) => { delete copy.geometryContent })
    expect(capture({ ...base, artifactText: noGeometry.text, expected: {
      ...base.expected,
      artifactRef: noGeometry.artifactRef,
      artifactDigest: noGeometry.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const wrongGeometryRef = resignArtifact(fixture.artifact, (copy) => {
      copy.geometryContent = { ...copy.geometryContent!, ref: 'figure-sources/other.geometry.json' }
    })
    expect(capture({ ...base, artifactText: wrongGeometryRef.text, expected: {
      ...base.expected,
      artifactRef: wrongGeometryRef.artifactRef,
      artifactDigest: wrongGeometryRef.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const wrongGeometrySha = resignArtifact(fixture.artifact, (copy) => {
      copy.geometryContent = { ...copy.geometryContent!, sha256: '0'.repeat(64) }
    })
    expect(capture({ ...base, artifactText: wrongGeometrySha.text, expected: {
      ...base.expected,
      artifactRef: wrongGeometrySha.artifactRef,
      artifactDigest: wrongGeometrySha.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const badGeometryText = '{}'
    const badGeometrySha = sha256Hex(badGeometryText)
    const badGeometry = resignArtifact(fixture.artifact, (copy) => {
      copy.geometryContent = { ...copy.geometryContent!, sha256: badGeometrySha }
    })
    expect(capture({
      ...base,
      artifactText: badGeometry.text,
      geometryText: badGeometryText,
      expected: {
        ...base.expected,
        artifactRef: badGeometry.artifactRef,
        artifactDigest: badGeometry.artifactDigest,
        sources: {
          ...base.expected.sources,
          geometry: { ...base.expected.sources.geometry, sha256: badGeometrySha },
        },
      },
    })).toMatchObject({ code: 'RECORD_INVALID' })

    const withoutInputEvidence = resignArtifact(fixture.artifact, (copy) => {
      copy.supportingEvidence = copy.supportingEvidence.filter(source => source.mediaType !== 'application/json')
    })
    expect(capture({ ...base, artifactText: withoutInputEvidence.text, expected: {
      ...base.expected,
      artifactRef: withoutInputEvidence.artifactRef,
      artifactDigest: withoutInputEvidence.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const withoutSvgEvidence = resignArtifact(fixture.artifact, (copy) => {
      copy.supportingEvidence = copy.supportingEvidence.filter(source => source.mediaType !== 'image/svg+xml')
    })
    expect(capture({ ...base, artifactText: withoutSvgEvidence.text, expected: {
      ...base.expected,
      artifactRef: withoutSvgEvidence.artifactRef,
      artifactDigest: withoutSvgEvidence.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const wrongSvgChain = resignArtifact(fixture.artifact, (copy) => {
      copy.chain = { ...copy.chain, deliveredSvgSha256: 'a'.repeat(64) }
    })
    expect(capture({ ...base, artifactText: wrongSvgChain.text, expected: {
      ...base.expected,
      artifactRef: wrongSvgChain.artifactRef,
      artifactDigest: wrongSvgChain.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const wrongCaseSemantic = resignArtifact(fixture.artifact, (copy) => {
      copy.digests = { ...copy.digests, caseSemanticDigest: '0'.repeat(64) }
    })
    expect(capture({ ...base, artifactText: wrongCaseSemantic.text, expected: {
      ...base.expected,
      artifactRef: wrongCaseSemantic.artifactRef,
      artifactDigest: wrongCaseSemantic.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const staleConfirmation = resignArtifact(fixture.artifact, (copy) => {
      const confirmation = copy.pdir.document.semanticConfirmation
      if (confirmation === undefined) throw new Error('fixture artifact must carry semantic confirmation')
      copy.pdir = {
        ...copy.pdir,
        document: {
          ...copy.pdir.document,
          semanticConfirmation: { ...confirmation, semanticDigest: '0'.repeat(64) },
        },
      }
    })
    expect(capture({ ...base, artifactText: staleConfirmation.text, expected: {
      ...base.expected,
      artifactRef: staleConfirmation.artifactRef,
      artifactDigest: staleConfirmation.artifactDigest,
    } })).toMatchObject({ code: 'RECORD_INVALID' })
    const badInputText = '{'
    const badInputSha = sha256Hex(badInputText)
    const badInput = resignArtifact(fixture.artifact, (copy) => {
      copy.supportingEvidence = copy.supportingEvidence.map(source => source.mediaType === 'application/json'
        ? { ...source, sha256: badInputSha }
        : source)
    })
    expect(capture({
      ...base,
      inputText: badInputText,
      artifactText: badInput.text,
      expected: {
        ...base.expected,
        artifactRef: badInput.artifactRef,
        artifactDigest: badInput.artifactDigest,
        sources: {
          ...base.expected.sources,
          input: { ...base.expected.sources.input, sha256: badInputSha },
        },
      },
    })).toMatchObject({ code: 'RECORD_INVALID' })
  }, 60_000)
})

describe('validateImportedFigureReceipt', () => {
  it('rejects malformed, ref-mismatched, case-mismatched, and semantically stale receipts', async () => {
    const workspace = await temporary('dsh-receipt-validation-workspace-')
    const fixture = await loadFigureContentFixture(workspace, 'receipt-case')
    const confirmation = fixture.artifact.pdir.document.semanticConfirmation
    if (confirmation === undefined) throw new Error('fixture artifact must carry semantic confirmation')
    const base = JSON.parse(await readFile(
      join(fixture.output.caseDir, 'artifacts', `${confirmation.approvalReceiptRef}.json`),
      'utf8',
    )) as Record<string, unknown>
    expect(receiptRef(base)).toBe(confirmation.approvalReceiptRef)
    const validate = (
      receipt: Record<string, unknown>,
      ref = receiptRef(receipt),
      artifact: DrawingArtifact = fixture.artifact,
    ) => {
      validateImportedFigureReceipt({
        artifact,
        receiptRef: ref,
        receiptText: canonicalJson(receipt),
        compatibilityCaseId: fixture.pointer.caseId,
      })
    }
    expect(() => { validate(base) }).not.toThrow()
    expect(() => {
      validateImportedFigureReceipt({
        artifact: fixture.artifact,
        receiptRef: confirmation.approvalReceiptRef,
        receiptText: '{',
        compatibilityCaseId: fixture.pointer.caseId,
      })
    }).toThrow(/不是合法 JSON/u)
    expect(() => {
      validateImportedFigureReceipt({
        artifact: fixture.artifact,
        receiptRef: confirmation.approvalReceiptRef,
        receiptText: '{}',
        compatibilityCaseId: fixture.pointer.caseId,
      })
    }).toThrow(/不是合法凭证/u)
    expect(() => { validate(base, `figure_review@${'a'.repeat(64)}`) }).toThrow(/不是合法凭证|不符/u)
    const { semanticConfirmation: _confirmation, ...document } = fixture.artifact.pdir.document
    const withoutConfirmation: DrawingArtifact = {
      ...fixture.artifact,
      pdir: { ...fixture.artifact.pdir, document },
    }
    expect(() => { validate(base, receiptRef(base), withoutConfirmation) }).toThrow(/语义确认不符/u)
    const artifactFor = (receipt: Record<string, unknown>): DrawingArtifact => {
      const current = fixture.artifact.pdir.document.semanticConfirmation
      if (current === undefined) throw new Error('fixture artifact must carry semantic confirmation')
      return {
        ...fixture.artifact,
        pdir: {
          ...fixture.artifact.pdir,
          document: {
            ...fixture.artifact.pdir.document,
            semanticConfirmation: { ...current, approvalReceiptRef: receiptRef(receipt) },
          },
        },
      }
    }
    for (const receipt of [
      { ...base, caseId: 'another-case' },
      { ...base, decision: 'rejected' },
      { ...base, semanticDigest: '0'.repeat(64) },
      {
        version: 1,
        caseId: fixture.pointer.caseId,
        scope: 'figure-plan',
        decision: 'approved',
        reviewer: 'reviewer',
        reviewedAt: '2026-12-21T00:00:00.000Z',
        issuer: 'issuer',
        planDigest: 'a'.repeat(64),
      },
    ]) {
      expect(() => { validate(receipt, receiptRef(receipt), artifactFor(receipt)) }).toThrow(/内容与案件/u)
    }
  }, 60_000)
})

describe('FigureArtifactImportService validation and recovery', () => {
  it('rejects malformed pointers, unsafe paths, and foreign projects', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const importer = importService(context, workspace)
    const pointerPath = join(output.caseDir, 'figure-sources/current/fig1.json')
    const pointerText = await readFile(pointerPath, 'utf8')
    const pointer = JSON.parse(pointerText) as Record<string, unknown>
    const request = importRequest.bind(undefined, service, matterId, projectId)
    const expectPointerFailure = async (
      mutate: (value: Record<string, unknown>) => void,
      matcher: { readonly code: string },
    ) => {
      const value = structuredClone(pointer)
      mutate(value)
      await writeFile(pointerPath, JSON.stringify(value))
      await expect(importer.importFigureArtifacts(request([output.pointers[0]!]))).rejects.toMatchObject(matcher)
    }
    await writeFile(pointerPath, '{')
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!]))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await writeFile(pointerPath, '[]')
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!]))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await writeFile(pointerPath, pointerText)
    await expectPointerFailure((value) => { value['version'] = 2 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['caseId'] = ' case' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['caseId'] = 1 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['figureId'] = '../fig' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['figureId'] = 'fig:1' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['figureId'] = 1 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['figureNumber'] = '1' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['figureNumber'] = 1.5 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['figureNumber'] = 0 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['panelSuffix'] = 'bad suffix' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['panelSuffix'] = 1 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['artifactRef'] = 'bad' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['artifactRef'] = 1 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['artifactDigest'] = 'bad' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['artifactDigest'] = 1 }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['deliveryEligible'] = 'yes' }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { value['sources'] = null }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { (value['sources'] as Record<string, unknown>)['input'] = null }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => { delete (value['sources'] as Record<string, unknown>)['input'] }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, Record<string, unknown>>)['input']!['ref'] = ''
    }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, Record<string, unknown>>)['input']!['ref'] = ' x'
    }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, Record<string, unknown>>)['input']!['ref'] = 'a\nb'
    }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, Record<string, unknown>>)['input']!['ref'] = 1
    }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, Record<string, unknown>>)['input']!['sha256'] = 'bad'
    }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, Record<string, unknown>>)['input']!['sha256'] = 1
    }, { code: 'RECORD_INVALID' })
    await expectPointerFailure((value) => {
      ;(value['sources'] as Record<string, unknown>)['specification'] = null
    }, { code: 'RECORD_INVALID' })
    await writeFile(pointerPath, pointerText)

    await expect(importer.importFigureArtifacts(request([], service.createId('operation'))))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(importer.importFigureArtifacts(request(Array.from({ length: 257 }, (_, index) =>
      `case-output/figure-sources/current/fig${String(index + 1)}.json`))))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!, output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const invalidPaths = [
      '',
      ' case-output/figure-sources/current/fig1.json',
      'case-output/figure-sources/current/fig1.json\0',
      'C:/figure-sources/current/fig1.json',
      'case-output//figure-sources/current/fig1.json',
      'case-output/./figure-sources/current/fig1.json',
      'case-output/_patent-case/figure-sources/current/fig1.json',
    ]
    for (const path of invalidPaths) {
      await expect(importer.importFigureArtifacts(request([path])), path).rejects.toMatchObject({ code: 'POLICY_DENIED' })
    }
    await expect(importer.importFigureArtifacts(request(['figure-sources/current/fig1.json'])))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(importer.importFigureArtifacts(request(['case-output/figure-sources/current/fig1.svg'])))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(importer.importFigureArtifacts(request(['case-output/figure-sources/current/fig99.json'])))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const unknownProject = await importer.importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId: service.createId('project'),
      pointers: [output.pointers[0]!],
    }).catch((error: unknown) => error)
    expect(unknownProject).toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    const controller = new AbortController()
    controller.abort()
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!]), controller.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(() => new FigureArtifactImportService({
      patentCase: service,
      workspaceRoot: ' ',
      producer,
    })).toThrow(/工作目录/u)

    const linkedDirectory = join(workspace, 'linked-output')
    await symlink(output.caseDir, linkedDirectory)
    await expect(importer.importFigureArtifacts(request(['linked-output/figure-sources/current/fig1.json'])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    const directoryPointer = join(output.caseDir, 'figure-sources/current/fig4.json')
    await mkdir(directoryPointer)
    await expect(importer.importFigureArtifacts(request(['case-output/figure-sources/current/fig4.json'])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })

    await put(output.caseDir, 'not-dir', 'file')
    const pointerWithBadSource = structuredClone(pointer)
    ;(pointerWithBadSource['sources'] as Record<string, Record<string, unknown>>)['input']!['ref'] = 'not-dir/child.json'
    await writeFile(pointerPath, JSON.stringify(pointerWithBadSource))
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    const pointerWithTraversal = structuredClone(pointer)
    ;(pointerWithTraversal['sources'] as Record<string, Record<string, unknown>>)['input']!['ref'] = '../escape.json'
    await writeFile(pointerPath, JSON.stringify(pointerWithTraversal))
    await expect(importer.importFigureArtifacts(request([output.pointers[0]!])))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await writeFile(pointerPath, pointerText)
    const foreign = await buildFigureOutput(workspace, 'foreign-case', 'foreign-output')
    await expect(importer.importFigureArtifacts(request(foreign.pointers)))
      .rejects.toMatchObject({ code: 'LEGACY_CASE_ID_CONFLICT' })
  }, 60_000)

  it('imports optional panel, delivery eligibility, and figure without specification', async () => {
    const { context, service, workspace, matterId, projectId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const sourcePointer = JSON.parse(await readFile(join(output.caseDir, 'figure-sources/current/fig1.json'), 'utf8')) as Record<string, unknown>
    const suffixPointer = {
      ...sourcePointer,
      panelSuffix: 'A',
      deliveryEligible: true,
      sources: Object.fromEntries(Object.entries(sourcePointer['sources'] as Record<string, unknown>)
        .filter(([key]) => key !== 'specification')),
    }
    await writeFile(join(output.caseDir, 'figure-sources/current/fig1A.json'), JSON.stringify(suffixPointer))
    await expect(importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: ['case-output/figure-sources/current/fig1.json', 'case-output/figure-sources/current/fig1A.json'],
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const defaultClockImporter = new FigureArtifactImportService({
      patentCase: service,
      workspaceRoot: workspace,
      producer,
    })
    const imported = await defaultClockImporter.importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: ['case-output/figure-sources/current/fig1A.json'],
    })
    expect(imported.figures[0]).toMatchObject({ panelSuffix: 'A', deliveryEligible: true })
    expect(imported.figures[0]?.sources.specification).toBeUndefined()
    const prepared = await new FigureHandoffService({
      patentCase: service,
      workspaceRoot: workspace,
      producer,
    }).prepareFigureHandoff({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      drafts: draftSnapshot,
      figures: imported.figures,
      expectedProjectionRevisionId: null,
    })
    expect(prepared.status).toBe('prepared')
    expect(prepared.handoff.figures[0]).toMatchObject({ panelSuffix: 'A' })
  }, 60_000)

  it('rejects an import retry when the pointer metadata changed under the same operation id', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const operationId = service.createId('operation')
    await importService(context, workspace).importFigureArtifacts({
      operationId,
      matterId,
      projectId,
      pointers: [output.pointers[0]!],
    })
    const pointerPath = join(output.caseDir, 'figure-sources/current/fig1.json')
    const pointer = JSON.parse(await readFile(pointerPath, 'utf8')) as Record<string, unknown>
    await writeFile(pointerPath, JSON.stringify({ ...pointer, deliveryEligible: true }))
    await expect(importService(context, workspace).importFigureArtifacts({
      operationId,
      matterId,
      projectId,
      pointers: [output.pointers[0]!],
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
  }, 60_000)

  it('rejects duplicate or mismatched existing records and duplicate receipt records', async () => {
    const { service, workspace, matterId, projectId } = await createCase()
    const projection = await service.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
    const resourceTemplate = projection.records.find(state => state.status === 'valid'
      && state.record.kind === 'case.resource')
    const revisionTemplate = projection.records.find(state => state.status === 'valid'
      && state.record.kind === 'case.revision')
    if (resourceTemplate?.status !== 'valid' || resourceTemplate.record.kind !== 'case.resource'
      || revisionTemplate?.status !== 'valid' || revisionTemplate.record.kind !== 'case.revision') {
      throw new Error('fixture must contain resource and revision records')
    }
    const resourceId = brandString<ResourceId>(`resource_${'1'.repeat(32)}`)
    const revisionId = brandString<RevisionId>(`revision_${'2'.repeat(32)}`)
    const snapshotDigest = brandString<Digest>(`sha256:${'3'.repeat(64)}`)
    const content = {
      ref: 'figure-sources/input.json',
      sha256: '3'.repeat(64),
      domainType: 'patent.figure.input',
      mediaType: 'application/json',
      bytes: new TextEncoder().encode('{}'),
      text: '{}',
      resourceId,
      revisionId,
      snapshotDigest,
    }
    const resourceRecord = (body: typeof resourceTemplate.record.body): PatentCaseProjection['records'][number] => ({
      ...resourceTemplate,
      id: brandString<Digest>(`sha256:${'4'.repeat(64)}`),
      record: { ...resourceTemplate.record, body },
    }) as PatentCaseProjection['records'][number]
    const revisionRecord = (body: typeof revisionTemplate.record.body): PatentCaseProjection['records'][number] => ({
      ...revisionTemplate,
      id: brandString<Digest>(`sha256:${'5'.repeat(64)}`),
      record: { ...revisionTemplate.record, body },
    }) as PatentCaseProjection['records'][number]
    const matchingResource = {
      resourceId,
      scope: 'project' as const,
      projectId,
      domainType: 'patent.figure.input',
      operationId: brandString<OperationId>(`operation_${'6'.repeat(32)}`),
    }
    const matchingRevision = {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest,
      mediaType: 'application/json',
      byteLength: content.bytes.byteLength,
      domainRecordIds: [],
    }
    const verify = (records: PatentCaseProjection['records'][number][]) => verifyExistingContent(
      { records },
      projectId,
      matchingResource.operationId,
      content,
    )
    expect(verify([resourceRecord(matchingResource), revisionRecord(matchingRevision)])).toMatchObject({
      resourceRecordId: resourceRecord(matchingResource).id,
      revisionRecordId: revisionRecord(matchingRevision).id,
    })
    expect(() => verify([
      resourceRecord(matchingResource),
      resourceRecord({ ...matchingResource }),
    ])).toThrow(/存在多个资源记录/u)
    expect(() => verify([
      revisionRecord(matchingRevision),
      revisionRecord({ ...matchingRevision }),
    ])).toThrow(/存在多个修订记录/u)
    expect(() => verify([resourceRecord({ ...matchingResource, projectId: service.createId('project') })]))
      .toThrow(/与当前导入请求或内容不一致/u)
    expect(() => verify([resourceRecord({ ...matchingResource, domainType: 'patent.figure.artifact' })]))
      .toThrow(/与当前导入请求或内容不一致/u)
    expect(() => verify([resourceRecord({ ...matchingResource, operationId: brandString<OperationId>(`operation_${'7'.repeat(32)}`) })]))
      .toThrow(/与当前导入请求或内容不一致/u)
    expect(() => verify([revisionRecord({ ...matchingRevision, snapshotDigest: brandString<Digest>(`sha256:${'8'.repeat(64)}`) })]))
      .toThrow(/与当前导入内容不一致/u)
    expect(() => verify([revisionRecord({ ...matchingRevision, byteLength: 99 })]))
      .toThrow(/与当前导入内容不一致/u)

    const receiptCase = await createCase()
    const receiptOutput = await buildFigureOutput(receiptCase.workspace, String(receiptCase.matterId))
    const receiptOp = receiptCase.service.createId('operation')
    const staged = await importService(receiptCase.context, receiptCase.workspace).importFigureArtifacts({
      operationId: receiptOp,
      matterId: receiptCase.matterId,
      projectId: receiptCase.projectId,
      pointers: receiptOutput.pointers,
    })
    const receipt = staged.figures[0]?.receipt
    if (receipt === undefined) throw new Error('fixture receipt missing')
    const receiptProjection = await receiptCase.service.readCaseProjection(
      receiptCase.workspace,
      receiptCase.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const original = receiptProjection.records.find(state => state.id === receipt.recordId && state.status === 'valid')
    if (original?.status !== 'valid' || original.record.kind !== ARTIFACT_RECORD_KIND) throw new Error('receipt record missing')
    const duplicateStart = await receiptCase.service.beginOperation({
      operationId: receiptCase.service.createId('operation'),
      requestDigest: canonicalDigest({ kind: 'duplicate-receipt', receipt }),
      matterId: receiptCase.matterId,
      projectId: null,
      baseRevisions: [],
      restrictionGeneration: 0,
      action: 'case.write',
    })
    const duplicateBody = structuredClone(original.record.body as Record<string, unknown>)
    duplicateBody['operationId'] = duplicateStart.context.operationId
    duplicateBody['createdAt'] = '2026-12-21T08:00:01.000Z'
    await receiptCase.writer.putCaseRecord(duplicateStart.context, receiptCase.workspace, {
      schemaVersion: 1,
      kind: ARTIFACT_RECORD_KIND,
      createdAt: '2026-12-21T08:00:01.000Z',
      producer: producerRecord(duplicateStart.context),
      body: duplicateBody,
    }, APPLICATION_CASE_READ_OPTIONS)
    await expect(importService(receiptCase.context, receiptCase.workspace).importFigureArtifacts({
      operationId: receiptCase.service.createId('operation'),
      matterId: receiptCase.matterId,
      projectId: receiptCase.projectId,
      pointers: receiptOutput.pointers,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  }, 60_000)

  it('recovers an import operation after a partial write before candidate registration', async () => {
    const { context, service, workspace, matterId, projectId } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const operationId = service.createId('operation')
    const realWriter = createCaseHostWriter(service)
    let recordWrites = 0
    const partialWriter = proxyWriter(realWriter, {
      putCaseRecord: async (context, workspaceRoot, input, options) => {
        const result = await realWriter.putCaseRecord(context, workspaceRoot, input, options)
        recordWrites += 1
        if (recordWrites === 1) throw new Error('partial import write')
        return result
      },
    })
    await expect(importService(context, workspace, partialWriter).importFigureArtifacts({
      operationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })).rejects.toThrow('partial import write')
    const recovered = await importService(context, workspace).importFigureArtifacts({
      operationId,
      matterId,
      projectId,
      pointers: output.pointers,
    })
    expect(recovered.status).toBe('staged')
    expect(recovered.figures).toHaveLength(2)
  }, 60_000)
})

describe('FigureHandoffService validation and recovery', () => {
  it('rejects missing projects, forged references, stale drafts, and invalid handoff data', async () => {
    const { context, service, workspace, matterId, projectId, projectOperationId, draftSnapshot } = await createCase()
    const output = await buildFigureOutput(workspace, String(matterId))
    const imported = await importService(context, workspace).importFigureArtifacts({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      pointers: output.pointers,
    })
    const prepare = (overrides: Partial<Parameters<FigureHandoffService['prepareFigureHandoff']>[0]> = {}) =>
      handoffService(context, workspace).prepareFigureHandoff({
        operationId: service.createId('operation'),
        matterId,
        projectId,
        drafts: draftSnapshot,
        figures: imported.figures,
        expectedProjectionRevisionId: null,
        ...overrides,
      })

    await expect(prepare({ projectId: service.createId('project') })).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    await expect(prepare({ operationId: projectOperationId })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    await expect(prepare({
      drafts: { ...draftSnapshot, claimsDraft: { ...draftSnapshot.claimsDraft, resourceId: service.createId('resource') } },
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(prepare({
      drafts: {
        ...draftSnapshot,
        claimsDraft: draftSnapshot.specificationDraft,
        specificationDraft: draftSnapshot.claimsDraft,
      },
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    await put(workspace, '04-撰写/权利要求书.md', '# 更新后的权利要求书\n')
    await put(workspace, '04-撰写/说明书.txt', '更新后的说明书\n')
    const refreshed = await new ApplicationDraftSnapshotService({
      patentCase: service,
      workspaceRoot: workspace,
      producer,
    }).snapshotFromWorkspace({
      operationId: service.createId('operation'),
      matterId,
      projectId,
      files: [
        { role: 'claims', relativePath: '04-撰写/权利要求书.md' },
        { role: 'specification', relativePath: '04-撰写/说明书.txt' },
      ],
    })
    const refreshedByRole = new Map(refreshed.drafts.map(item => [item.role, item]))
    const freshDraftSnapshot: FigureDraftSnapshot = {
      claimsDraft: draftRef(refreshedByRole.get('claims')),
      specificationDraft: draftRef(refreshedByRole.get('specification')),
    }
    await expect(prepare()).rejects.toMatchObject({ code: 'REVISION_STALE' })
    const figure = imported.figures[0]!
    await expect(prepare({
      drafts: freshDraftSnapshot,
      figures: [{ ...figure, artifact: { ...figure.artifact, resourceId: service.createId('resource') } }],
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(prepare({
      drafts: freshDraftSnapshot,
      figures: [{ ...figure, artifact: { ...figure.artifact, revisionId: service.createId('revision') } }],
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(prepare({
      drafts: freshDraftSnapshot,
      figures: [{
        ...figure,
        artifact: { ...figure.artifact, snapshotDigest: contentDigest(new TextEncoder().encode('other')) },
      }],
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(prepare({ drafts: freshDraftSnapshot, figures: [{ ...figure, artifact: freshDraftSnapshot.claimsDraft }] }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(prepare({ drafts: freshDraftSnapshot, figures: [figure, figure] }))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(prepare({ drafts: freshDraftSnapshot, abstractFigureNumber: 99 }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(prepare({
      drafts: freshDraftSnapshot,
      expectedProjectionRevisionId: service.createId('revision'),
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })

    const secondProject = await new ApplicationProjectService({
      patentCase: service,
      workspaceRoot: workspace,
      producer,
    }).createProject({
      operationId: service.createId('operation'),
      matterId,
      projectId: service.createId('project'),
      title: '第二项目',
      applicationType: 'utility_model',
    })
    await expect(prepare({ drafts: freshDraftSnapshot, projectId: secondProject.project.projectId }))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const pendingDraftResource = await putProjectWorkbenchResource(
      context,
      workspace,
      matterId,
      projectId,
      APPLICATION_DRAFT_DOMAIN_TYPES.claims,
    )
    await expect(prepare({
      drafts: {
        ...freshDraftSnapshot,
        claimsDraft: {
          resourceId: pendingDraftResource,
          revisionId: service.createId('revision'),
          snapshotDigest: contentDigest(new TextEncoder().encode('pending')),
        },
      },
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(() => new FigureHandoffService({ patentCase: service, workspaceRoot: ' ', producer })).toThrow(/工作目录/u)
  }, 60_000)

  it('rejects pending, duplicate, and branching project projections', async () => {
    const pending = await createCase()
    const pendingOutput = await buildFigureOutput(pending.workspace, String(pending.matterId))
    const pendingImported = await importService(pending.context, pending.workspace).importFigureArtifacts({
      operationId: pending.service.createId('operation'),
      matterId: pending.matterId,
      projectId: pending.projectId,
      pointers: pendingOutput.pointers,
    })
    await putProjectWorkbenchResource(pending.context, pending.workspace, pending.matterId, pending.projectId)
    await expect(handoffService(pending.context, pending.workspace).prepareFigureHandoff({
      operationId: pending.service.createId('operation'),
      matterId: pending.matterId,
      projectId: pending.projectId,
      drafts: pending.draftSnapshot,
      figures: pendingImported.figures,
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const duplicate = await createCase()
    const duplicateOutput = await buildFigureOutput(duplicate.workspace, String(duplicate.matterId))
    const duplicateImported = await importService(duplicate.context, duplicate.workspace).importFigureArtifacts({
      operationId: duplicate.service.createId('operation'),
      matterId: duplicate.matterId,
      projectId: duplicate.projectId,
      pointers: duplicateOutput.pointers,
    })
    await putProjectWorkbenchResource(duplicate.context, duplicate.workspace, duplicate.matterId, duplicate.projectId)
    await putProjectWorkbenchResource(duplicate.context, duplicate.workspace, duplicate.matterId, duplicate.projectId)
    await expect(handoffService(duplicate.context, duplicate.workspace).prepareFigureHandoff({
      operationId: duplicate.service.createId('operation'),
      matterId: duplicate.matterId,
      projectId: duplicate.projectId,
      drafts: duplicate.draftSnapshot,
      figures: duplicateImported.figures,
      expectedProjectionRevisionId: null,
    })).rejects.toMatchObject({ code: 'PROJECT_AMBIGUOUS' })

    const branched = await createCase()
    const branchedOutput = await buildFigureOutput(branched.workspace, String(branched.matterId))
    const branchedImported = await importService(branched.context, branched.workspace).importFigureArtifacts({
      operationId: branched.service.createId('operation'),
      matterId: branched.matterId,
      projectId: branched.projectId,
      pointers: branchedOutput.pointers,
    })
    const first = await handoffService(branched.context, branched.workspace).prepareFigureHandoff({
      operationId: branched.service.createId('operation'),
      matterId: branched.matterId,
      projectId: branched.projectId,
      drafts: branched.draftSnapshot,
      figures: branchedImported.figures,
      expectedProjectionRevisionId: null,
    })
    const projection = await branched.service.readCaseProjection(
      branched.workspace,
      branched.matterId,
      APPLICATION_CASE_READ_OPTIONS,
    )
    const commitState = projection.records.find(state => state.id === first.commitId && state.status === 'valid')
    if (commitState?.status !== 'valid' || commitState.record.kind !== 'case.commit'
      || commitState.record.body.parentCommitIds[0] === undefined) throw new Error('missing handoff parent commit')
    await appendProjectionBranch(
      branched.context,
      branched.workspace,
      branched.matterId,
      first.projection,
      commitState.record.body.parentCommitIds[0],
    )
    await expect(handoffService(branched.context, branched.workspace).prepareFigureHandoff({
      operationId: branched.service.createId('operation'),
      matterId: branched.matterId,
      projectId: branched.projectId,
      drafts: branched.draftSnapshot,
      figures: branchedImported.figures,
      expectedProjectionRevisionId: first.projection.revisionId,
    })).rejects.toMatchObject({ code: 'PROJECT_AMBIGUOUS' })
  }, 60_000)
})
