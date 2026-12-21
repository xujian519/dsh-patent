import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createCaseHostWriter } from '../src/host.ts'
import PatentCase from '../src/index.ts'
import { LocalCaseQuarantineStore } from '../src/case-maintenance.ts'
import type { DarwinFileCoordinator, DarwinResourceFacts } from '../src/macos-foundation.ts'
import {
  canonicalDigest,
  contentDigest,
  type CandidateId,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '../src/protocol.ts'

const fake = vi.hoisted(() => ({ coordinator: undefined as DarwinFileCoordinator | undefined }))

vi.mock('../src/macos-foundation.ts', () => ({
  createMacOsFoundationCoordinator: async () => {
    if (fake.coordinator === undefined) throw new Error('missing fake coordinator')
    return fake.coordinator
  },
}))

import { MacOsIcloudFileSystem } from '../src/macos-icloud.ts'

const LOCAL_FACTS: DarwinResourceFacts = {
  isUbiquitous: false,
  downloadStatus: null,
  isDownloading: null,
  isUploaded: null,
  isUploading: null,
  hasUnresolvedConflicts: null,
}

class FakeCoordinator implements DarwinFileCoordinator {
  readonly facts = new Map<string, DarwinResourceFacts>()
  readonly conflicts = new Map<string, readonly string[]>()

  coordinateRead<T>(path: string, action: (coordinatedPath: string) => T): T {
    return action(path)
  }

  coordinateCreate<T>(path: string, action: (coordinatedPath: string) => T): T {
    return action(path)
  }

  inspectResource(path: string): DarwinResourceFacts {
    return this.facts.get(path) ?? LOCAL_FACTS
  }

  listConflictVersions(path: string): readonly string[] | null {
    return this.conflicts.get(path) ?? []
  }

  requestDownload(): void {}
}

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []
const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const candidateId = brandString<CandidateId>('candidate_11111111111111111111111111111111')
const candidateId2 = brandString<CandidateId>('candidate_22222222222222222222222222222222')
const candidateId3 = brandString<CandidateId>('candidate_33333333333333333333333333333333')

let operationSequence = 0
function operation(action: string, baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = []) {
  operationSequence += 1
  return {
    operationId: brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`),
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}` as const,
    matterId,
    projectId: null,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(kind: string, body: B, createdAt = '2026-12-20T00:00:00.000Z') {
  return { schemaVersion: 1, kind, createdAt, producer, body }
}

async function temporary(prefix: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), prefix))
  roots.push(path)
  return path
}

async function service(deviceRoot: string, workspaces: string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces })
  return context.patentCase
}

async function createBoundCase() {
  const workspace = await temporary('dsh-conflict-runtime-workspace-')
  const deviceRoot = await temporary('dsh-conflict-runtime-device-')
  const patentCase = await service(deviceRoot, [workspace])
  const writer = createCaseHostWriter(patentCase)
  const create = await patentCase.beginOperation(operation('case.create'))
  await writer.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const write = await patentCase.beginOperation(operation('case.write'))
  await writer.putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  }))
  const bytes = encoder.encode('claims-v1')
  const revision = record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: contentDigest(bytes),
    mediaType: 'text/markdown',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  })
  await writer.putCaseRecord(write.context, workspace, revision)
  await writer.putCaseObject(write.context, workspace, bytes)
  await writer.publishCaseCommit(write.context, workspace, record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [canonicalDigest(revision)],
    restrictionGeneration: 0,
  }))
  const relativePath = '04-撰写/claims.md'
  await mkdir(join(workspace, '04-撰写'), { recursive: true })
  const materialize = await patentCase.beginOperation(operation('case.materialize', [{ resourceId, revisionId }]))
  await patentCase.materializeCaseRevision(materialize.context, workspace, { resourceId, revisionId, relativePath })
  return { workspace, deviceRoot, patentCase, writer, bytes, relativePath, canonicalWorkspace: await realpath(workspace) }
}

let coordinator: FakeCoordinator

beforeEach(() => {
  coordinator = new FakeCoordinator()
  fake.coordinator = coordinator
})

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) {
    try {
      await chmod(root, 0o700)
    } catch (_chmodFailed) {
      // Some roots are files; only directories made read-only need restoration.
    }
    await rm(root, { recursive: true, force: true })
  }
})

function addConflict(canonicalWorkspace: string, relativePath: string, versionPath: string): string {
  const original = join(canonicalWorkspace, ...relativePath.split('/'))
  coordinator.facts.set(original, {
    ...LOCAL_FACTS,
    isUbiquitous: true,
    hasUnresolvedConflicts: true,
  })
  coordinator.conflicts.set(original, [...(coordinator.conflicts.get(original) ?? []), versionPath])
  return original
}

async function conflictVersion(contents: Uint8Array | string): Promise<string> {
  const directory = await temporary('dsh-conflict-runtime-version-')
  const path = join(directory, 'version')
  await writeFile(path, contents)
  return path
}

describe('runtime provider-conflict handling', () => {
  it('classifies a live conflict, ignores derived views, and captures a provider version without touching its binding', async () => {
    const fixture = await createBoundCase()
    const files = new MacOsIcloudFileSystem(fixture.workspace, 'darwin')
    const conflictBytes = encoder.encode('provider version candidate')
    const claimVersion = await conflictVersion(conflictBytes)
    const logVersion = await conflictVersion('derived view conflict')
    const original = addConflict(fixture.canonicalWorkspace, fixture.relativePath, claimVersion)
    await writeFile(join(fixture.canonicalWorkspace, '_matter-log.md'), 'current log')
    addConflict(fixture.canonicalWorkspace, '_matter-log.md', logVersion)

    const report = await fixture.writer.readCaseFileConflicts(fixture.workspace, matterId, files)
    expect(report.dispositions).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'derived-view', originalRelativePath: '_matter-log.md' }),
      expect.objectContaining({
        kind: 'external-candidate',
        originalRelativePath: fixture.relativePath,
        resourceId,
        revisionId,
      }),
    ]))
    const provider = report.dispositions.find(item => item.kind === 'external-candidate')?.observed
    if (provider === undefined) throw new Error('missing provider conflict')
    expect(provider.kind).toBe('provider-version')
    if (provider.kind !== 'provider-version') throw new Error('expected provider version')
    expect(provider.versionId).toMatch(/^[0-9a-f]{64}$/)
    const observation = { originalRelativePath: fixture.relativePath, observed: provider }

    const baseRevisions = [{ resourceId, revisionId }]
    const capture = await fixture.patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    const captured = await fixture.writer.captureCaseFileConflict(
      capture.context,
      fixture.workspace,
      files,
      { candidateId, observation },
    )
    expect(captured).toMatchObject({ status: 'recorded', candidateId, observedDigest: contentDigest(conflictBytes) })
    expect(await readFile(original)).toEqual(Buffer.from(fixture.bytes))
    expect((await fixture.patentCase.readCaseMaterializations(fixture.workspace, matterId)).bindings[0]?.state)
      .toBe('materialized')
    const projection = await fixture.patentCase.readCaseProjection(fixture.workspace, matterId)
    expect(projection.records.find(item => item.id === captured.recordId)).toMatchObject({
      status: 'valid',
      record: {
        kind: 'case.candidate',
        producer: { kind: 'external', id: 'provider-conflict-copy' },
        body: { artifactDigests: [contentDigest(conflictBytes)] },
      },
    })
    expect(projection.candidates.find(item => item.candidateId === candidateId)).toMatchObject({
      availability: 'ready',
      acceptance: 'undecided',
    })
    expect(await fixture.writer.captureCaseFileConflict(
      capture.context,
      fixture.workspace,
      files,
      { candidateId, observation },
    )).toEqual({ status: 'replayed', candidateId, recordId: captured.recordId })
    await expect(fixture.writer.captureCaseFileConflict(
      capture.context,
      fixture.workspace,
      files,
      { candidateId: candidateId2, observation },
    )).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const derived = report.dispositions.find(item => item.kind === 'derived-view')
    if (derived === undefined) throw new Error('missing derived conflict')
    const derivedCapture = await fixture.patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    await expect(fixture.writer.captureCaseFileConflict(
      derivedCapture.context,
      fixture.workspace,
      files,
      { candidateId: candidateId2, observation: { originalRelativePath: derived.originalRelativePath, observed: derived.observed } },
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const unchangedVersion = await conflictVersion(fixture.bytes)
    coordinator.conflicts.set(original, [unchangedVersion])
    const unchangedReport = await fixture.writer.readCaseFileConflicts(fixture.workspace, matterId, files, [fixture.relativePath])
    const unchangedSource = unchangedReport.dispositions.find(item => item.originalRelativePath === fixture.relativePath)?.observed
    if (unchangedSource === undefined) throw new Error('missing replacement conflict')
    const unchangedCapture = await fixture.patentCase.beginOperation(operation('case.capture-conflict', baseRevisions))
    expect(await fixture.writer.captureCaseFileConflict(
      unchangedCapture.context,
      fixture.workspace,
      files,
      { candidateId: candidateId3, observation: { originalRelativePath: fixture.relativePath, observed: unchangedSource } },
    )).toEqual({ status: 'unchanged', candidateId: candidateId3 })
  })

  it('keeps unconfirmed and stale conflict observations out of candidates', async () => {
    const fixture = await createBoundCase()
    const files = new MacOsIcloudFileSystem(fixture.workspace, 'darwin')
    await writeFile(join(fixture.canonicalWorkspace, 'unbound.md'), 'unbound original')
    addConflict(fixture.canonicalWorkspace, 'unbound.md', await conflictVersion('unbound conflict'))
    const report = await fixture.writer.readCaseFileConflicts(fixture.workspace, matterId, files, ['unbound.md'])
    const unconfirmed = report.dispositions.find(item => item.originalRelativePath === 'unbound.md')
    expect(unconfirmed).toMatchObject({ kind: 'unconfirmed', reason: 'unbound' })
    if (unconfirmed === undefined) throw new Error('missing unconfirmed conflict')
    const capture = await fixture.patentCase.beginOperation(operation('case.capture-conflict', [{ resourceId, revisionId }]))
    await expect(fixture.writer.captureCaseFileConflict(
      capture.context,
      fixture.workspace,
      files,
      { candidateId, observation: { originalRelativePath: 'unbound.md', observed: unconfirmed.observed } },
    )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const claimVersion = await conflictVersion('claims conflict')
    const original = addConflict(fixture.canonicalWorkspace, fixture.relativePath, claimVersion)
    const fresh = await fixture.writer.readCaseFileConflicts(fixture.workspace, matterId, files)
    const claim = fresh.dispositions.find(item => item.originalRelativePath === fixture.relativePath)
    if (claim?.kind !== 'external-candidate') throw new Error('missing candidate conflict')
    coordinator.facts.set(original, LOCAL_FACTS)
    coordinator.conflicts.set(original, [])
    const stale = await fixture.patentCase.beginOperation(operation('case.capture-conflict', [{ resourceId, revisionId }]))
    await expect(fixture.writer.captureCaseFileConflict(
      stale.context,
      fixture.workspace,
      files,
      { candidateId, observation: { originalRelativePath: fixture.relativePath, observed: claim.observed } },
    )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const wrongBase = await fixture.patentCase.beginOperation(operation('case.capture-conflict'))
    coordinator.facts.set(original, { ...LOCAL_FACTS, isUbiquitous: true, hasUnresolvedConflicts: true })
    coordinator.conflicts.set(original, [claimVersion])
    await expect(fixture.writer.captureCaseFileConflict(
      wrongBase.context,
      fixture.workspace,
      files,
      { candidateId, observation: { originalRelativePath: fixture.relativePath, observed: claim.observed } },
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const noCandidates = join(fixture.workspace, '_patent-case', 'packages', matterId, 'records', 'case.candidate')
    await expect(readdir(noCandidates)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('quarantines a conflict-origin package anomaly without changing the shared package or creating a candidate', async () => {
    const fixture = await createBoundCase()
    const files = new MacOsIcloudFileSystem(fixture.workspace, 'darwin')
    const relativeAnomaly = `_patent-case/packages/${matterId}/records/case.revision/anomaly 2.json`
    const absoluteAnomaly = join(fixture.canonicalWorkspace, ...relativeAnomaly.split('/'))
    await writeFile(absoluteAnomaly, 'current conflict entry')
    const anomalyBytes = encoder.encode('provider anomaly recovery bytes')
    addConflict(fixture.canonicalWorkspace, relativeAnomaly, await conflictVersion(anomalyBytes))
    const report = await fixture.writer.readCaseFileConflicts(fixture.workspace, matterId, files, [relativeAnomaly])
    const anomaly = report.dispositions.find(item => item.originalRelativePath === relativeAnomaly)
    expect(anomaly).toMatchObject({ kind: 'package-anomaly', action: 'quarantine' })
    if (anomaly === undefined) throw new Error('missing package anomaly')
    const observation = { originalRelativePath: anomaly.originalRelativePath, observed: anomaly.observed }

    const capture = await fixture.patentCase.beginOperation(operation('case.capture-conflict', [{ resourceId, revisionId }]))
    await expect(fixture.writer.captureCaseFileConflict(
      capture.context,
      fixture.workspace,
      files,
      { candidateId, observation },
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const before = await readFile(absoluteAnomaly)
    const quarantined = await fixture.writer.quarantineCaseFileConflictAnomalies(
      fixture.workspace,
      matterId,
      files,
      [observation],
    )
    const digest = contentDigest(anomalyBytes)
    expect(quarantined).toEqual({
      matterId,
      quarantined: [expect.objectContaining({ originalRelativePath: relativeAnomaly, digest })],
    })
    expect(await readFile(absoluteAnomaly)).toEqual(before)
    expect(await readFile(new LocalCaseQuarantineStore(fixture.deviceRoot).path(matterId, digest))).toEqual(Buffer.from(anomalyBytes))
    expect(await readdir(join(fixture.workspace, '_patent-case', 'packages', matterId, 'records')))
      .not.toContain('case.candidate')

    const relativeCopy = `_patent-case/packages/${matterId}/records/case.revision/anomaly copy.json`
    const relativeSecondOriginal = `_patent-case/packages/${matterId}/records/case.revision/anomaly 3.json`
    await writeFile(join(fixture.canonicalWorkspace, ...relativeCopy.split('/')), 'workspace anomaly recovery bytes')
    await writeFile(join(fixture.canonicalWorkspace, ...relativeSecondOriginal.split('/')), 'current second anomaly')
    addConflict(
      fixture.canonicalWorkspace,
      relativeSecondOriginal,
      join(fixture.canonicalWorkspace, ...relativeCopy.split('/')),
    )
    const copyReport = await fixture.writer.readCaseFileConflicts(
      fixture.workspace,
      matterId,
      files,
      [relativeSecondOriginal],
    )
    const copyAnomaly = copyReport.dispositions.find(item => item.originalRelativePath === relativeSecondOriginal)
    expect(copyAnomaly).toMatchObject({
      kind: 'package-anomaly',
      observed: { kind: 'workspace-relative', relativePath: relativeCopy },
    })
    if (copyAnomaly === undefined) throw new Error('missing workspace-relative package anomaly')
    await expect(fixture.writer.quarantineCaseFileConflictAnomalies(
      fixture.workspace,
      matterId,
      files,
      [{ originalRelativePath: copyAnomaly.originalRelativePath, observed: copyAnomaly.observed }],
    )).resolves.toMatchObject({
      quarantined: [{ originalRelativePath: relativeSecondOriginal, status: 'written' }],
    })

    coordinator.conflicts.set(
      join(fixture.canonicalWorkspace, ...relativeAnomaly.split('/')),
      [await conflictVersion('different anomaly version')],
    )
    await expect(fixture.writer.quarantineCaseFileConflictAnomalies(
      fixture.workspace,
      matterId,
      files,
      [observation],
    )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('rejects malformed or non-package quarantine selections', async () => {
    const fixture = await createBoundCase()
    const files = new MacOsIcloudFileSystem(fixture.workspace, 'darwin')
    await expect(fixture.writer.quarantineCaseFileConflictAnomalies(
      fixture.workspace,
      matterId,
      files,
      [],
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const claimVersion = await conflictVersion('ordinary conflict')
    addConflict(fixture.canonicalWorkspace, fixture.relativePath, claimVersion)
    const report = await fixture.writer.readCaseFileConflicts(fixture.workspace, matterId, files)
    const claim = report.dispositions.find(item => item.originalRelativePath === fixture.relativePath)
    if (claim === undefined) throw new Error('missing ordinary conflict')
    const observation = { originalRelativePath: claim.originalRelativePath, observed: claim.observed }
    await expect(fixture.writer.quarantineCaseFileConflictAnomalies(
      fixture.workspace,
      matterId,
      files,
      [observation, observation],
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(fixture.writer.quarantineCaseFileConflictAnomalies(
      fixture.workspace,
      matterId,
      files,
      [observation],
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(fixture.writer.readCaseFileConflicts(
      fixture.workspace,
      matterId,
      files,
      null as never,
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })
})
