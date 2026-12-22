/**
 * Shared fixtures that build a real managed case package and figure handoffs
 * through the production project, draft, artifact, and handoff services.
 * @module @deepseek-ai/dsh-patent-workbench/tests/managed-workbench-fixture
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {
  CaseHostWriter,
  MatterId,
  OperationId,
  ProjectId,
  RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import { canonicalDigest } from '@deepseek-ai/dsh-patent-case/protocol'
import type { CaseToolProducer } from '@deepseek-ai/dsh-patent-case-tools'
import {
  FIGURE_WORKBENCH_PROJECTION_DOMAIN_TYPE,
  canonicalJson,
  type CaseResourceRevisionRef,
} from '@deepseek-ai/dsh-patent-core'
import type { FigureDraftSnapshot, FigureHandoffId } from '@deepseek-ai/dsh-patent-core/workbench-types'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ApplicationDraftSnapshotService } from '../src/application/draft-service.ts'
import { FigureArtifactImportService } from '../src/application/figure-artifact-import.ts'
import type { ImportedFigureArtifact } from '../src/application/figure-artifact-types.ts'
import {
  FigureHandoffService,
  type PrepareFigureHandoffResult,
} from '../src/application/figure-handoff-service.ts'
import { APPLICATION_CASE_READ_OPTIONS, linearCaseCommitHeads } from '../src/application/managed-records.ts'
import { ApplicationProjectService } from '../src/application/project-service.ts'
import { buildFixtureFigure, readWorkbenchFixture } from './workbench-fixture-cases.ts'

/** Fixed creation time recorded by fixture records. */
export const MANAGED_FIXTURE_CREATED_AT = '2026-12-21T08:00:00.000Z'

/** Host producer identity used by fixture project, draft, import, and handoff commits. */
export const MANAGED_FIXTURE_PRODUCER: CaseToolProducer = {
  id: 'patent-workbench-test',
  version: '0.3.0',
  actorName: '测试用户',
}

type PrincipalContext = {
  readonly principal: { readonly actorId: string; readonly deviceId: string }
}

function recordProducer(context: PrincipalContext) {
  return {
    kind: 'service' as const,
    id: MANAGED_FIXTURE_PRODUCER.id,
    version: MANAGED_FIXTURE_PRODUCER.version,
    actorName: MANAGED_FIXTURE_PRODUCER.actorName,
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

/** Options for initializing one managed case package. */
export interface ManagedWorkbenchMatterOptions {
  /** Existing legacy case id used to seed a shared compatibility projection. */
  readonly sharedLegacyCaseId?: string
  /** Title stored in the seeded shared compatibility projection. */
  readonly sharedTitle?: string
}

/**
 * Initialize one managed case package and optionally seed a shared compatibility projection.
 * @param context - Mounted Cordis context carrying `patentCase`.
 * @param workspace - Authorized workspace root that owns the case package.
 * @param options - Optional shared compatibility projection fixture.
 * @returns The generated stable MatterId.
 */
export async function initializeManagedWorkbenchMatter(
  context: Context,
  workspace: string,
  options: ManagedWorkbenchMatterOptions = {},
): Promise<MatterId> {
  const patentCase = context.patentCase
  const writer = createCaseHostWriter(patentCase)
  const matterId = patentCase.createId('matter')
  const bootstrap = await patentCase.beginOperation({
    operationId: patentCase.createId('operation'),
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
    createdAt: MANAGED_FIXTURE_CREATED_AT,
    producer: recordProducer(bootstrap.context),
    body: { matterId, source: { kind: 'new' }, operationId: bootstrap.context.operationId },
  })
  if (options.sharedLegacyCaseId !== undefined) {
    await seedSharedCompatibilityProjection(context, workspace, matterId, options.sharedLegacyCaseId, options.sharedTitle)
  }
  return matterId
}

async function seedSharedCompatibilityProjection(
  context: Context,
  workspace: string,
  matterId: MatterId,
  legacyCaseId: string,
  title: string | undefined,
): Promise<void> {
  const patentCase = context.patentCase
  const writer = createCaseHostWriter(patentCase)
  const operationId = patentCase.createId('operation')
  const started = await patentCase.beginOperation({
    operationId,
    requestDigest: canonicalDigest({ kind: 'shared.projection', matterId, legacyCaseId }),
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action: 'shared.projection',
  })
  const producer = recordProducer(started.context)
  const resourceId = patentCase.createId('resource')
  const revisionId = patentCase.createId('revision')
  await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.resource',
    createdAt: MANAGED_FIXTURE_CREATED_AT,
    producer,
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
    ...(title === undefined ? {} : { title }),
    applicationType: 'utility_model',
    figures: [],
    artifacts: [],
    sources: [],
  }))
  const object = await writer.putCaseObject(started.context, workspace, bytes)
  await writer.putCaseRecord(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.revision',
    createdAt: MANAGED_FIXTURE_CREATED_AT,
    producer,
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
  const projection = await patentCase.readCaseProjection(workspace, matterId, APPLICATION_CASE_READ_OPTIONS)
  await writer.publishCaseCommit(started.context, workspace, {
    schemaVersion: 1,
    kind: 'case.commit',
    createdAt: MANAGED_FIXTURE_CREATED_AT,
    producer,
    body: {
      operationId,
      parentCommitIds: [...linearCaseCommitHeads(projection)],
      revisions: [{ resourceId, revisionId }],
      recordRefs: [],
      restrictionGeneration: projection.restrictionGeneration,
    },
  }, APPLICATION_CASE_READ_OPTIONS)
}

/** Created managed project identity. */
export interface ManagedFixtureProject {
  readonly projectId: ProjectId
  readonly commitId: string
}

/**
 * Create one application project and commit its metadata.
 * @param context - Mounted Cordis context carrying `patentCase`.
 * @param workspace - Authorized workspace root.
 * @param matterId - Stable case identity.
 * @param title - Project title shown in the workbench catalog.
 * @returns The generated project identity and metadata commit.
 */
export async function createManagedProject(
  context: Context,
  workspace: string,
  matterId: MatterId,
  title: string,
): Promise<ManagedFixtureProject> {
  const projects = new ApplicationProjectService({
    patentCase: context.patentCase,
    workspaceRoot: workspace,
    producer: MANAGED_FIXTURE_PRODUCER,
  })
  const projectId = context.patentCase.createId('project')
  const created = await projects.createProject({
    operationId: context.patentCase.createId('operation'),
    matterId,
    projectId,
    title,
    applicationType: 'utility_model',
  })
  return { projectId, commitId: created.commitId }
}

function draftRef(item: {
  readonly resourceId: CaseResourceRevisionRef['resourceId']
  readonly revisionId: CaseResourceRevisionRef['revisionId']
  readonly snapshotDigest: CaseResourceRevisionRef['snapshotDigest']
} | undefined): CaseResourceRevisionRef {
  if (item === undefined) throw new Error('missing draft role')
  return { resourceId: item.resourceId, revisionId: item.revisionId, snapshotDigest: item.snapshotDigest }
}

/**
 * Write controlled draft files under the workspace and snapshot them into one project.
 * @param context - Mounted Cordis context carrying `patentCase`.
 * @param workspace - Authorized workspace root.
 * @param matterId - Stable case identity.
 * @param projectId - Project that owns the snapshot resources.
 * @param label - Directory and content label that keeps project drafts distinct.
 * @returns Draft resource references for handoff.
 */
export async function snapshotManagedDrafts(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projectId: ProjectId,
  label: string,
): Promise<FigureDraftSnapshot> {
  const directory = join(workspace, 'managed-drafts', label)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'claims.md'), `# ${label} 权利要求书\n\n1. 一种装置。\n`, 'utf8')
  await writeFile(join(directory, 'specification.txt'), `${label} 说明书\n\n具体实施方式。\n`, 'utf8')
  const files = [
    { role: 'claims' as const, relativePath: `managed-drafts/${label}/claims.md` },
    { role: 'specification' as const, relativePath: `managed-drafts/${label}/specification.txt` },
  ]
  const result = await new ApplicationDraftSnapshotService({
    patentCase: context.patentCase,
    workspaceRoot: workspace,
    producer: MANAGED_FIXTURE_PRODUCER,
  }).snapshotFromWorkspace({
    operationId: context.patentCase.createId('operation'),
    matterId,
    projectId,
    files,
  })
  const byRole = new Map(result.drafts.map(item => [item.role, item]))
  return {
    claimsDraft: draftRef(byRole.get('claims')),
    specificationDraft: draftRef(byRole.get('specification')),
  }
}

/** Which fixture geometry a built figure pointer carries. */
export type ManagedFigureVariant = 'original' | 'modified'

function figureInputFor(
  variant: ManagedFigureVariant,
  input: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> | undefined {
  if (variant === 'original') return undefined
  const modified = structuredClone(input)
  const sections = modified['sections'] as { parts: Array<{ outline: number[][] }> }
  sections.parts[0]!.outline[0]![0] = 6
  return modified
}

/**
 * Build one PDIR v2 figure through the fixture pipeline and return its workspace-relative pointer.
 * @param workspace - Authorized workspace root.
 * @param directory - Workspace-relative build directory kept per project.
 * @param caseId - Compatibility case id stored in the built artifact.
 * @param variant - Original geometry or a modified outline that yields a distinct artifact.
 * @returns Workspace-relative current pointer path for figure import.
 */
export async function buildManagedFigurePointer(
  workspace: string,
  directory: string,
  caseId: string,
  variant: ManagedFigureVariant,
): Promise<string> {
  const fixture = { ...readWorkbenchFixture('utility-model-shell-spring.json'), caseId }
  const figure = fixture.figures[0]!
  await buildFixtureFigure(join(workspace, directory), fixture, figure, figureInputFor(variant, figure.input))
  return `${directory}/figure-sources/current/fig${String(figure.figureNumber)}.json`
}

/**
 * Stage one project's figure pointers as project-scoped resources.
 * @param context - Mounted Cordis context carrying `patentCase`.
 * @param workspace - Authorized workspace root.
 * @param matterId - Stable case identity.
 * @param projectId - Project that owns the staged resources.
 * @param pointers - Workspace-relative current pointer paths.
 * @returns Staged figure artifacts ready for handoff.
 */
export async function stageManagedFigures(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projectId: ProjectId,
  pointers: readonly string[],
): Promise<readonly ImportedFigureArtifact[]> {
  const imported = await new FigureArtifactImportService({
    patentCase: context.patentCase,
    workspaceRoot: workspace,
    producer: MANAGED_FIXTURE_PRODUCER,
    now: () => new Date(MANAGED_FIXTURE_CREATED_AT),
  }).importFigureArtifacts({
    operationId: context.patentCase.createId('operation'),
    matterId,
    projectId,
    pointers,
  })
  return imported.figures
}

/** Options for one managed handoff preparation call. */
export interface PrepareManagedHandoffOptions {
  readonly context: Context
  readonly workspace: string
  readonly matterId: MatterId
  readonly projectId: ProjectId
  readonly drafts: FigureDraftSnapshot
  readonly figures: readonly ImportedFigureArtifact[]
  readonly expectedProjectionRevisionId?: RevisionId | null
  readonly supersedesHandoffId?: FigureHandoffId
  /** Optional writer seam used to inject commit or cancellation failures. */
  readonly writer?: CaseHostWriter
  /** Optional explicit operation identity for replay and conflict checks. */
  readonly operationId?: OperationId
  readonly signal?: AbortSignal
}

/**
 * Publish a managed first or subsequent handoff through the production service.
 * @param options - Project, draft, figure, expected revision, and optional test seams.
 * @returns Prepared or replayed handoff and projection identities.
 */
export async function prepareManagedFigureHandoff(
  options: PrepareManagedHandoffOptions,
): Promise<PrepareFigureHandoffResult> {
  return new FigureHandoffService({
    patentCase: options.context.patentCase,
    workspaceRoot: options.workspace,
    producer: MANAGED_FIXTURE_PRODUCER,
    ...(options.writer === undefined ? {} : { writer: options.writer }),
    now: () => new Date(MANAGED_FIXTURE_CREATED_AT),
  }).prepareFigureHandoff({
    operationId: options.operationId ?? options.context.patentCase.createId('operation'),
    matterId: options.matterId,
    projectId: options.projectId,
    drafts: options.drafts,
    figures: [...options.figures],
    expectedProjectionRevisionId: options.expectedProjectionRevisionId ?? null,
    ...(options.supersedesHandoffId === undefined ? {} : { supersedesHandoffId: options.supersedesHandoffId }),
  }, options.signal)
}

/** Options for the composite project-plus-handoff fixture helper. */
export interface PrepareManagedProjectHandoffOptions {
  readonly context: Context
  readonly workspace: string
  readonly matterId: MatterId
  readonly title: string
  readonly label: string
  readonly variant: ManagedFigureVariant
  /** Compatibility case id written into built artifacts; defaults to `String(matterId)`. */
  readonly figureCaseId?: string
  readonly writer?: CaseHostWriter
}

/** One prepared managed project with its handoff inputs. */
export interface PreparedManagedProjectHandoff {
  readonly projectId: ProjectId
  readonly drafts: FigureDraftSnapshot
  readonly figures: readonly ImportedFigureArtifact[]
  readonly prepared: PrepareFigureHandoffResult
}

/**
 * Create a project, snapshot its drafts, import a built figure, and publish its first handoff.
 * @param options - Project title, fixture geometry, and optional writer seam.
 * @returns Project identity, staged inputs, and the published handoff.
 */
export async function prepareManagedProjectHandoff(
  options: PrepareManagedProjectHandoffOptions,
): Promise<PreparedManagedProjectHandoff> {
  const project = await createManagedProject(options.context, options.workspace, options.matterId, options.title)
  const drafts = await snapshotManagedDrafts(
    options.context,
    options.workspace,
    options.matterId,
    project.projectId,
    options.label,
  )
  const pointer = await buildManagedFigurePointer(
    options.workspace,
    `managed-build/${options.label}`,
    options.figureCaseId ?? String(options.matterId),
    options.variant,
  )
  const figures = await stageManagedFigures(
    options.context,
    options.workspace,
    options.matterId,
    project.projectId,
    [pointer],
  )
  const prepared = await prepareManagedFigureHandoff({
    context: options.context,
    workspace: options.workspace,
    matterId: options.matterId,
    projectId: project.projectId,
    drafts,
    figures,
    ...(options.writer === undefined ? {} : { writer: options.writer }),
  })
  return { projectId: project.projectId, drafts, figures, prepared }
}
