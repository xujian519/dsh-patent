import { afterEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase, {
  type CaseHostWriter,
  type MatterId,
  type ResourceId,
  type RevisionId,
} from '@deepseek-ai/dsh-patent-case'
import { createCaseHostWriter } from '@deepseek-ai/dsh-patent-case/host'
import {
  APPLICATION_CASE_CAPABILITIES,
  WORKBENCH_DTO_V2,
  type AnnotationId,
  type FigureId,
  type ProjectRef,
  type ViewId,
} from '@deepseek-ai/dsh-patent-core'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { PatentWorkbenchService } from '../src/index.ts'
import type { ProjectAnnotationPatchRequest } from '../src/types.ts'
import {
  FIXTURE_APPROVAL_ISSUER,
  FIXTURE_APPROVAL_KEY,
} from '../../patent-tools/tests/workbench-fixture-cases.ts'
import {
  buildManagedFigurePointer,
  createManagedProject,
  initializeManagedWorkbenchMatter,
  prepareManagedFigureHandoff,
  prepareManagedProjectHandoff,
  snapshotManagedDrafts,
  stageManagedFigures,
} from '../../patent-tools/tests/managed-workbench-fixture.ts'

const contexts: Context[] = []
const tempRoots: string[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of tempRoots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  tempRoots.push(root)
  return root
}

async function setupContext(): Promise<{ readonly context: Context; readonly workspace: string }> {
  const workspace = await tempRoot('dsh-project-integration-workspace-')
  const deviceRoot = await tempRoot('dsh-project-integration-device-')
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  return { context, workspace }
}

async function workbenchService(context: Context, workspace: string): Promise<PatentWorkbenchService> {
  await context.plugin(PatentWorkbenchService, {
    mode: 'managed',
    workspaceRoot: workspace,
    restrictedEdit: true,
    approvalIssuer: FIXTURE_APPROVAL_ISSUER,
    approvalKey: FIXTURE_APPROVAL_KEY,
  })
  return context.get('patentWorkbench') as PatentWorkbenchService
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

function refOf(matterId: MatterId, projectId: ProjectRef['projectId']): ProjectRef {
  return { matterId, projectId }
}

function moveLabelRequest(
  project: ProjectRef,
  snapshot: {
    readonly artifactRef: string
    readonly artifactDigest: string
    readonly svgSha256: string
  },
  requestId: string,
): ProjectAnnotationPatchRequest {
  return {
    version: WORKBENCH_DTO_V2,
    requestId,
    project,
    figureId: brandString<FigureId>('fig-1'),
    artifactRef: snapshot.artifactRef,
    artifactDigest: snapshot.artifactDigest,
    svgSha256: snapshot.svgSha256,
    patch: {
      version: 1,
      artifactRef: snapshot.artifactRef,
      artifactDigest: snapshot.artifactDigest,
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
}

async function readProjectSlot(
  context: Context,
  workspace: string,
  matterId: MatterId,
  projectId: ProjectRef['projectId'],
): Promise<{ readonly resourceId: ResourceId; readonly revisionId: RevisionId; readonly content: string }> {
  const projection = await context.patentCase.readCaseProjection(workspace, matterId, {
    capabilities: [...APPLICATION_CASE_CAPABILITIES],
  })
  const resource = projection.resources.find(item => item.scope === 'project'
    && String(item.projectId) === String(projectId)
    && item.domainType === 'patent.figure.workbench')
  if (resource === undefined || resource.heads.length !== 1) throw new Error('missing project workbench head')
  const head = resource.heads[0]!
  const revision = await context.patentCase.readCaseRevision(
    workspace,
    matterId,
    resource.resourceId,
    head.revisionId,
    { capabilities: [...APPLICATION_CASE_CAPABILITIES] },
  )
  return {
    resourceId: resource.resourceId,
    revisionId: head.revisionId,
    content: new TextDecoder().decode(revision.bytes),
  }
}

describe('projectized handoff and workbench integration', () => {
  it('reads and revises real handoff projects independently without workbench-case.json', async () => {
    const { context, workspace } = await setupContext()
    const matterId = await initializeManagedWorkbenchMatter(context, workspace)
    const projectA = await prepareManagedProjectHandoff({
      context,
      workspace,
      matterId,
      title: '项目 A',
      label: 'project-a',
      variant: 'original',
    })
    const projectB = await prepareManagedProjectHandoff({
      context,
      workspace,
      matterId,
      title: '项目 B',
      label: 'project-b',
      variant: 'modified',
    })
    const service = await workbenchService(context, workspace)
    const signal = new AbortController().signal
    const refA = refOf(matterId, projectA.projectId)
    const refB = refOf(matterId, projectB.projectId)

    expect(projectA.prepared.compatibility).toMatchObject({ legacyCaseId: String(matterId) })
    expect(projectA.prepared.handoff.baseProjection).toEqual(projectA.prepared.projection)
    expect(existsSync(join(workspace, 'workbench-case.json'))).toBe(false)
    const files = await readdir(workspace, { recursive: true })
    expect(files.some(file => file.endsWith('workbench-case.json'))).toBe(false)

    const catalog = await service.listProjects(signal)
    expect(catalog.supported).toBe(true)
    expect(catalog.projects).toHaveLength(2)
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

    const summaryA = await service.readProjectCaseSummary(refA, signal)
    const summaryB = await service.readProjectCaseSummary(refB, signal)
    expect(summaryA).toMatchObject({ caseId: matterId, projectId: projectA.projectId, title: '项目 A' })
    expect(summaryB).toMatchObject({ caseId: matterId, projectId: projectB.projectId, title: '项目 B' })

    const snapshotA = await service.readProjectFigureSnapshot(refA, 'fig-1', signal)
    const snapshotB = await service.readProjectFigureSnapshot(refB, 'fig-1', signal)
    expect(snapshotA).toMatchObject({ caseId: matterId, projectId: projectA.projectId, figureId: 'fig-1' })
    expect(snapshotB).toMatchObject({ caseId: matterId, projectId: projectB.projectId, figureId: 'fig-1' })
    expect(snapshotA.artifactRef).not.toBe(snapshotB.artifactRef)
    expect(snapshotA.svgSha256).not.toBe(snapshotB.svgSha256)
    expect(await service.listProjectFigureVersions(refA, 'fig-1', signal))
      .toEqual([expect.objectContaining({ artifactRef: snapshotA.artifactRef, projectId: projectA.projectId, current: true })])
    expect(await service.listProjectFigureVersions(refB, 'fig-1', signal))
      .toEqual([expect.objectContaining({ artifactRef: snapshotB.artifactRef, projectId: projectB.projectId, current: true })])

    expect(await service.listCases(signal)).toEqual([])
    const required = await service.readCaseSummary(matterId, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(required)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'PROJECT_REQUIRED' } },
    })

    const applied = await service.applyProjectAnnotationPatch(
      moveLabelRequest(refA, snapshotA, 'integration-patch-a'),
      signal,
    )
    expect(applied).toMatchObject({
      status: 'awaiting-approval',
      projectId: projectA.projectId,
      snapshot: { projectId: projectA.projectId },
    })
    if (applied.snapshot === undefined) throw new Error('missing project shadow snapshot')
    const untouchedB = await service.readProjectFigureSnapshot(refB, 'fig-1', signal)
    expect(untouchedB.artifactRef).toBe(snapshotB.artifactRef)
    expect(untouchedB.svgSha256).toBe(snapshotB.svgSha256)

    const approved = await service.approveProjectRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'integration-approve-a',
      project: refA,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: applied.artifactRef ?? '',
      artifactDigest: applied.artifactDigest ?? '',
      semanticDigest: applied.snapshot.pdir.semanticDigest,
      reviewer: 'integration-reviewer',
    }, signal)
    expect(approved).toMatchObject({
      status: 'applied',
      projectId: projectA.projectId,
      approvalRequired: false,
      snapshot: { projectId: projectA.projectId },
    })
    expect(approved.snapshot?.pdir.semantic.document.semanticConfirmation).toBeDefined()

    const historyA = await service.listProjectFigureVersions(refA, 'fig-1', signal)
    expect(historyA.length).toBeGreaterThanOrEqual(2)
    expect(historyA.every(version => version.projectId === projectA.projectId)).toBe(true)
    const refsA = new Set(historyA.map(version => version.artifactRef))
    expect(refsA.has(snapshotA.artifactRef)).toBe(true)
    expect(refsA.has(applied.artifactRef ?? '')).toBe(true)
    expect(refsA.has(approved.artifactRef ?? '')).toBe(true)
    const historicalA = await service.readProjectFigureVersionSnapshot(refA, 'fig-1', applied.artifactRef ?? '', signal)
    expect(historicalA.projectId).toBe(projectA.projectId)
    expect(historicalA.pdir.semantic.document.semanticConfirmation).toBeUndefined()
    expect((await service.listProjectFigureVersions(refB, 'fig-1', signal)).map(version => version.artifactRef))
      .toEqual([snapshotB.artifactRef])
    expect((await service.readProjectFigureSnapshot(refB, 'fig-1', signal)).artifactRef).toBe(snapshotB.artifactRef)

    const mediaA = await service.readProjectFigureMedia(refA, 'fig-1', signal)
    const mediaB = await service.readProjectFigureMedia(refB, 'fig-1', signal)
    expect(mediaA.projectId).toBe(projectA.projectId)
    expect(mediaB.projectId).toBe(projectB.projectId)
    expect(mediaA.svgSha256).not.toBe(mediaB.svgSha256)

    const bindings = (await context.patentCase.readCaseMaterializations(workspace, matterId)).bindings
    const pathA = `04-撰写/projects/${String(matterId)}/${String(projectA.projectId)}/figure-sources/fig-1/`
    const pathB = `04-撰写/projects/${String(matterId)}/${String(projectB.projectId)}/figure-sources/fig-1/`
    expect(bindings.some(binding => binding.binding.relativePath.startsWith(pathA))).toBe(true)
    expect(bindings.some(binding => binding.binding.relativePath.startsWith(pathB))).toBe(false)
    expect(bindings.some(binding => binding.binding.relativePath.startsWith('04-撰写/figure-sources/fig-1/'))).toBe(false)
  }, 120_000)

  it('hides failed or cancelled first handoffs, recovers idempotently, and rejects stale base revisions', async () => {
    const { context, workspace } = await setupContext()
    const matterId = await initializeManagedWorkbenchMatter(context, workspace)
    const project = await createManagedProject(context, workspace, matterId, '恢复项目')
    const drafts = await snapshotManagedDrafts(context, workspace, matterId, project.projectId, 'recovery')
    const pointer = await buildManagedFigurePointer(
      workspace,
      'managed-build/recovery',
      String(matterId),
      'original',
    )
    const figures = await stageManagedFigures(context, workspace, matterId, project.projectId, [pointer])
    const ref = refOf(matterId, project.projectId)
    const service = await workbenchService(context, workspace)
    const signal = new AbortController().signal

    const operationId = context.patentCase.createId('operation')
    const realWriter = createCaseHostWriter(context.patentCase)
    let failCommit = true
    const flaky = proxyWriter(realWriter, {
      publishCaseCommit: async (operation, workspaceRoot, input, options) => {
        if (failCommit) {
          failCommit = false
          throw new Error('simulated commit failure')
        }
        return realWriter.publishCaseCommit(operation, workspaceRoot, input, options)
      },
    })
    await expect(prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
      writer: flaky,
      operationId,
    })).rejects.toThrow('simulated commit failure')

    expect((await service.listProjects(signal)).projects).toEqual([])
    const hidden = await service.readProjectCaseSummary(ref, signal).catch((error: unknown) => error)
    expect(remoteErrorOf(hidden)).toMatchObject({
      code: 'workbench/request-failed',
      details: { workbenchError: { code: 'CASE_NOT_FOUND' } },
    })

    const recovered = await prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
      operationId,
    })
    expect(recovered.status).toBe('prepared')
    expect(recovered.handoff.baseProjection).toEqual(recovered.projection)
    expect((await service.listProjects(signal)).projects).toEqual([{
      ref,
      title: '恢复项目',
      applicationType: 'utility_model',
    }])

    const replayed = await prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
      operationId,
    })
    expect(replayed).toMatchObject({ status: 'replayed', commitId: recovered.commitId, handoff: recovered.handoff })
    await expect(prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
      operationId,
      expectedProjectionRevisionId: recovered.projection.revisionId,
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })
    expect(await service.listProjectFigureVersions(ref, 'fig-1', signal)).toHaveLength(1)

    const cancelledProject = await createManagedProject(context, workspace, matterId, '取消项目')
    const cancelledDrafts = await snapshotManagedDrafts(
      context,
      workspace,
      matterId,
      cancelledProject.projectId,
      'cancelled',
    )
    const cancelledPointer = await buildManagedFigurePointer(
      workspace,
      'managed-build/cancelled',
      String(matterId),
      'modified',
    )
    const cancelledFigures = await stageManagedFigures(
      context,
      workspace,
      matterId,
      cancelledProject.projectId,
      [cancelledPointer],
    )
    const controller = new AbortController()
    const cancelling = proxyWriter(realWriter, {
      registerCaseCandidate: async (operation, workspaceRoot, draft, options) => {
        const result = await realWriter.registerCaseCandidate(operation, workspaceRoot, draft, options)
        controller.abort()
        return result
      },
    })
    const cancelledOperationId = context.patentCase.createId('operation')
    await expect(prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: cancelledProject.projectId,
      drafts: cancelledDrafts,
      figures: cancelledFigures,
      writer: cancelling,
      operationId: cancelledOperationId,
      signal: controller.signal,
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect((await service.listProjects(signal)).projects.map(item => item.ref))
      .toEqual([ref])
    const cancelledRecovered = await prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: cancelledProject.projectId,
      drafts: cancelledDrafts,
      figures: cancelledFigures,
      operationId: cancelledOperationId,
    })
    expect(cancelledRecovered.status).toBe('prepared')

    const base = await service.readProjectFigureSnapshot(ref, 'fig-1', signal)
    const patched = await service.applyProjectAnnotationPatch(moveLabelRequest(ref, base, 'integration-head-advance'), signal)
    expect(patched.status).toBe('awaiting-approval')
    await expect(prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
      expectedProjectionRevisionId: recovered.projection.revisionId,
      supersedesHandoffId: recovered.handoff.handoffId,
    })).rejects.toMatchObject({ code: 'REVISION_STALE' })
    const currentHead = await readProjectSlot(context, workspace, matterId, project.projectId)
    expect(currentHead.revisionId).not.toBe(String(recovered.projection.revisionId))
    const subsequent = await prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
      expectedProjectionRevisionId: currentHead.revisionId,
      supersedesHandoffId: recovered.handoff.handoffId,
    })
    expect(subsequent.status).toBe('prepared')
    const afterSubsequent = await readProjectSlot(context, workspace, matterId, project.projectId)
    expect(afterSubsequent.revisionId).toBe(String(subsequent.projection.revisionId))
  }, 120_000)

  it('inherits a shared compatibility projection without overwriting it from project reads or writes', async () => {
    const { context, workspace } = await setupContext()
    const legacyCaseId = 'utility-model-shell-spring'
    const matterId = await initializeManagedWorkbenchMatter(context, workspace, {
      sharedLegacyCaseId: legacyCaseId,
      sharedTitle: '共享兼容投影',
    })
    const project = await createManagedProject(context, workspace, matterId, '项目投影')
    const drafts = await snapshotManagedDrafts(context, workspace, matterId, project.projectId, 'shared-compat')
    const pointer = await buildManagedFigurePointer(
      workspace,
      'managed-build/shared-compat',
      legacyCaseId,
      'original',
    )
    const figures = await stageManagedFigures(context, workspace, matterId, project.projectId, [pointer])
    const prepared = await prepareManagedFigureHandoff({
      context,
      workspace,
      matterId,
      projectId: project.projectId,
      drafts,
      figures,
    })
    expect(prepared.compatibility).toMatchObject({ legacyCaseId, origin: 'legacy-projection' })

    const sharedSlot = async () => {
      const projection = await context.patentCase.readCaseProjection(workspace, matterId, {
        capabilities: [...APPLICATION_CASE_CAPABILITIES],
      })
      const resource = projection.resources.find(item => item.scope === 'shared'
        && item.domainType === 'patent.figure.workbench')
      if (resource === undefined || resource.heads.length !== 1) throw new Error('missing shared workbench head')
      const head = resource.heads[0]!
      const revision = await context.patentCase.readCaseRevision(
        workspace,
        matterId,
        resource.resourceId,
        head.revisionId,
        { capabilities: [...APPLICATION_CASE_CAPABILITIES] },
      )
      return {
        resourceId: String(resource.resourceId),
        revisionId: String(head.revisionId),
        content: new TextDecoder().decode(revision.bytes),
      }
    }
    const before = await sharedSlot()
    const service = await workbenchService(context, workspace)
    const signal = new AbortController().signal
    const ref = refOf(matterId, project.projectId)

    expect((await service.listCases(signal)).map(item => ({ caseId: item.caseId, title: item.title })))
      .toEqual([{ caseId: matterId, title: '共享兼容投影' }])
    expect((await service.readCaseSummary(matterId, signal)).title).toBe('共享兼容投影')
    expect((await service.readProjectCaseSummary(ref, signal)).title).toBe('项目投影')
    const snapshot = await service.readProjectFigureSnapshot(ref, 'fig-1', signal)
    expect(snapshot.projectId).toBe(project.projectId)

    const patched = await service.applyProjectAnnotationPatch(
      moveLabelRequest(ref, snapshot, 'integration-shared-patch'),
      signal,
    )
    expect(patched).toMatchObject({ status: 'awaiting-approval', projectId: project.projectId })
    if (patched.snapshot === undefined) throw new Error('missing shared-compat shadow snapshot')
    const approved = await service.approveProjectRevision({
      version: WORKBENCH_DTO_V2,
      requestId: 'integration-shared-approve',
      project: ref,
      figureId: brandString<FigureId>('fig-1'),
      artifactRef: patched.artifactRef ?? '',
      artifactDigest: patched.artifactDigest ?? '',
      semanticDigest: patched.snapshot.pdir.semanticDigest,
      reviewer: 'integration-reviewer',
    }, signal)
    expect(approved).toMatchObject({ status: 'applied', projectId: project.projectId })

    const after = await sharedSlot()
    expect(after).toEqual(before)
    expect((await service.listCases(signal)).map(item => item.caseId)).toEqual([matterId])
    expect((await service.readCaseSummary(matterId, signal)).title).toBe('共享兼容投影')
    const projectSlot = await readProjectSlot(context, workspace, matterId, project.projectId)
    expect(projectSlot.resourceId).not.toBe(after.resourceId)
    expect(projectSlot.revisionId).not.toBe(after.revisionId)
  }, 120_000)
})
