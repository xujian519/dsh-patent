import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  type ActorId,
  type DeviceId,
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '../src/protocol.ts'
import {
  verifyCaseBackup,
  writeCaseBackupTree,
  type CaseBackupManifest,
} from '../src/case-backup.ts'
import { casePackageSourceDigest } from '../src/local-case-catalog.ts'
import { createIndependentCaseFromExchange } from '../src/case-exchange.ts'
import { LocalWorkspaceAnchorStore } from '../src/workspace-anchor.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const sandbox = await mkdtemp(join(tmpdir(), 'dsh-case-exchange-'))
  const workspaceA = join(sandbox, 'workspace-a')
  const workspaceA2 = join(sandbox, 'workspace-a2')
  const workspaceB = join(sandbox, 'workspace-b')
  const deviceRootA = join(sandbox, 'device-a')
  const deviceRootB = join(sandbox, 'device-b')
  const support = join(sandbox, 'support')
  await Promise.all([workspaceA, workspaceA2, workspaceB, deviceRootA, deviceRootB, support]
    .map(path => mkdir(path)))
  roots.push(sandbox)
  return { workspaceA, workspaceA2, workspaceB, deviceRootA, deviceRootB, support }
}

async function service(deviceRoot: string, workspaces: string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, {
    deviceRoot,
    workspaces,
    exportRoots: [dirname(workspaces[0] ?? '.')],
  })
  return context.patentCase
}

const sourceProducer = {
  kind: 'service',
  id: 'patent-case-test',
  version: '1',
  actorName: 'Source User',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_11111111111111111111111111111111',
} as const
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const independentMatterId = brandString<MatterId>('matter_33333333333333333333333333333333')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const receiverRevisionId = brandString<RevisionId>('revision_22222222222222222222222222222222')
const independentRevisionId = brandString<RevisionId>('revision_44444444444444444444444444444444')

let operationSequence = 0
function operation(
  action: string,
  matter: MatterId = matterId,
  baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = [],
) {
  operationSequence += 1
  return {
    operationId: brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`),
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}` as Digest,
    matterId: matter,
    projectId: null,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(
  kind: string,
  body: B,
  extra: Record<string, unknown> = {},
  producer: Record<string, unknown> = sourceProducer,
) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-21T00:00:00.000Z', producer, body, ...extra }
}

function localProducer(context: { readonly principal: { readonly actorId: string; readonly deviceId: string } }) {
  return {
    kind: 'service',
    id: 'local-test',
    version: '1',
    actorName: 'Local User',
    actorId: context.principal.actorId,
    deviceId: context.principal.deviceId,
  }
}

async function buildCase(
  patentCase: Context['patentCase'],
  workspace: string,
  options: {
    requires?: readonly string[]
    includeBootstrapRef?: boolean
    invalidRestriction?: boolean
    content?: string
  } = {},
) {
  const create = await patentCase.beginOperation(operation('case.create'))
  const initialized = await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
  const write = await patentCase.beginOperation(operation('case.write'))
  const writer = createCaseHostWriter(patentCase)
  await writer.putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  }))
  const bytes = encoder.encode(options.content ?? 'shared case content')
  const digest = contentDigest(bytes)
  const requires = options.requires
  const revision = record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: digest,
    mediaType: 'text/plain',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }, requires === undefined ? {} : { requires })
  await writer.putCaseRecord(write.context, workspace, revision, requires === undefined ? {} : { capabilities: requires })
  await writer.putCaseObject(write.context, workspace, bytes)
  const commit = record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [canonicalDigest(revision), ...(options.includeBootstrapRef === true ? [initialized.digest] : [])],
    restrictionGeneration: 0,
  })
  const commitResult = await writer.publishCaseCommit(
    write.context,
    workspace,
    commit,
    requires === undefined ? {} : { capabilities: requires },
  )
  if (options.invalidRestriction === true) {
    const root = await patentCase.beginOperation(operation('case.restriction'))
    const rootRecord = record('case.restriction', {
      restrictionId: 'restriction_11111111111111111111111111111111',
      generation: 1,
      parentRestrictionIds: [],
      mode: 'restrict',
      rules: [{ ruleId: 'r1', effect: 'deny', action: 'model.call' }],
      operationId: root.context.operationId,
    })
    const rootDigest = canonicalDigest(rootRecord)
    await writer.putCaseRecord(root.context, workspace, rootRecord)
    const restriction = await patentCase.beginOperation(operation('case.restriction'))
    await writer.putCaseRecord(restriction.context, workspace, record('case.restriction', {
      restrictionId: 'restriction_22222222222222222222222222222222',
      generation: 2,
      parentRestrictionIds: [rootDigest],
      mode: 'relax',
      rules: [],
      replacedRuleIds: ['missing-rule'],
      authorizationRef: 'authorization:test',
      operationId: restriction.context.operationId,
    }))
  }
  return {
    bootstrapDigest: initialized.digest,
    commitDigest: commitResult.digest,
    bytes,
    digest,
    revision,
    packageRoot: join(workspace, '_patent-case', 'packages', matterId),
  }
}

async function appendRevision(
  patentCase: Context['patentCase'],
  workspace: string,
  matter: MatterId,
  parentCommitId: Digest,
  baseRevisionId: RevisionId,
  nextRevisionId: RevisionId,
  content: string,
) {
  const write = await patentCase.beginOperation(operation('case.write', matter, [{
    resourceId,
    revisionId: baseRevisionId,
  }]))
  const bytes = encoder.encode(content)
  const digest = contentDigest(bytes)
  const revision = record('case.revision', {
    revisionId: nextRevisionId,
    resourceId,
    parentRevisionIds: [baseRevisionId],
    snapshotDigest: digest,
    mediaType: 'text/plain',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  }, {}, localProducer(write.context))
  const writer = createCaseHostWriter(patentCase)
  await writer.putCaseRecord(write.context, workspace, revision)
  await writer.putCaseObject(write.context, workspace, bytes)
  const commit = record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [parentCommitId],
    revisions: [{ resourceId, revisionId: nextRevisionId }],
    recordRefs: [canonicalDigest(revision)],
    restrictionGeneration: 0,
  }, {}, localProducer(write.context))
  const published = await writer.publishCaseCommit(write.context, workspace, commit)
  return { commitDigest: published.digest, context: write.context, bytes, digest }
}

async function copyPackage(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  await cp(source, target, { recursive: true })
}

describe('complete case exchange', () => {
  it('receives a complete package under its original identity and continues on a local branch', async () => {
    const { workspaceA, workspaceB, deviceRootA, deviceRootB, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA])
    const receiverCase = await service(deviceRootB, [workspaceB])
    const source = await buildCase(sourceCase, workspaceA)
    const handoff = join(support, 'handoff')
    const exported = await sourceCase.exportCasePackage(workspaceA, matterId, handoff)

    const inspected = await receiverCase.inspectCaseExchange(handoff)
    expect(inspected.manifest).toEqual(exported.manifest)
    expect(inspected.sourceDigest).toBe(exported.manifest.sourceDigest)
    expect(inspected.projection.commits).toEqual([{ recordId: source.commitDigest, status: 'ready', issues: [] }])

    const received = await receiverCase.receiveCaseExchange(handoff, workspaceB)
    expect(received).toEqual({
      status: 'received',
      matterId,
      workspaceRoot: resolveWorkspaceRoot(workspaceB),
      sourceDigest: exported.manifest.sourceDigest,
      bootstrapIds: [source.bootstrapDigest],
    })
    expect(await receiverCase.listAuthorizedCases(workspaceB)).toEqual([matterId])
    expect(await readFile(join(deviceRootB, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
      .toContain(workspaceB)
    expect(await readFile(join(deviceRootA, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
      .toContain(workspaceA)
    await expect(receiverCase.receiveCaseExchange(handoff, join(support, 'unauthorized')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    expect(await receiverCase.receiveCaseExchange(handoff, workspaceB)).toMatchObject({
      status: 'existing',
      sourceDigest: exported.manifest.sourceDigest,
    })
    const branch = await appendRevision(
      receiverCase,
      workspaceB,
      matterId,
      source.commitDigest,
      revisionId,
      receiverRevisionId,
      'receiver branch',
    )
    const projection = await receiverCase.readCaseProjection(workspaceB, matterId)
    expect(projection.commits.map(item => [item.recordId, item.status]).sort()).toEqual([
      [source.commitDigest, 'ready'],
      [branch.commitDigest, 'ready'],
    ].sort())
    const localRevision = projection.records.find(item => item.status === 'valid'
      && item.record.kind === 'case.revision'
      && item.record.body.revisionId === receiverRevisionId)
    expect(localRevision?.status).toBe('valid')
    if (localRevision?.status === 'valid' && localRevision.record.kind === 'case.revision') {
      expect(localRevision.record.body.parentRevisionIds).toEqual([revisionId])
      expect(localRevision.record.producer.deviceId).toBe(branch.context.principal.deviceId)
      expect(localRevision.record.producer.deviceId).not.toBe(sourceProducer.deviceId)
    }
    const sourceAfter = await sourceCase.exportCasePackage(workspaceA, matterId, join(support, 'source-after'))
    expect(sourceAfter.manifest.sourceDigest).toBe(exported.manifest.sourceDigest)
  })

  it('quarantines a modified same-Matter return without changing the active case or allowing a second writable location', async () => {
    const { workspaceA, workspaceA2, workspaceB, deviceRootA, deviceRootB, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA, workspaceA2])
    const receiverCase = await service(deviceRootB, [workspaceB])
    const source = await buildCase(sourceCase, workspaceA)
    const handoff = join(support, 'handoff')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)
    await receiverCase.receiveCaseExchange(handoff, workspaceB)
    const branch = await appendRevision(
      receiverCase,
      workspaceB,
      matterId,
      source.commitDigest,
      revisionId,
      receiverRevisionId,
      'returned receiver branch',
    )
    const returned = join(support, 'returned')
    const returnedExport = await receiverCase.exportCasePackage(workspaceB, matterId, returned)
    const before = await sourceCase.exportCasePackage(workspaceA, matterId, join(support, 'before-return'))

    const quarantined = await sourceCase.receiveCaseExchange(returned, workspaceA)
    expect(quarantined.status).toBe('quarantined')
    if (quarantined.status !== 'quarantined') throw new Error('Expected quarantine')
    expect(quarantined.reviewRoot.startsWith(join(resolveWorkspaceRoot(workspaceA), '_patent-case', 'exchanges'))).toBe(true)
    expect(await sourceCase.verifyCaseBackup(quarantined.reviewRoot)).toEqual(returnedExport.manifest)
    expect((await sourceCase.inspectCaseExchange(quarantined.reviewRoot)).projection.commits)
      .toEqual(expect.arrayContaining([{ recordId: branch.commitDigest, status: 'ready', issues: [] }]))

    const after = await sourceCase.exportCasePackage(workspaceA, matterId, join(support, 'after-return'))
    expect(after.manifest.sourceDigest).toBe(before.manifest.sourceDigest)
    expect((await sourceCase.readCaseProjection(workspaceA, matterId)).commits.some(item => item.recordId === branch.commitDigest))
      .toBe(false)
    expect(await sourceCase.receiveCaseExchange(returned, workspaceA)).toEqual(quarantined)

    const exportedReview = await sourceCase.exportCaseExchange(quarantined.reviewRoot, join(support, 'review-export'))
    expect(exportedReview.manifest.sourceDigest).toBe(returnedExport.manifest.sourceDigest)
    expect(await sourceCase.verifyCaseBackup(join(support, 'review-export'))).toEqual(exportedReview.manifest)
    await expect(sourceCase.exportCaseExchange(
      quarantined.reviewRoot,
      join(workspaceA, '_patent-case', 'packages', matterId, 'copy'),
    )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const otherLocation = await sourceCase.receiveCaseExchange(returned, workspaceA2)
    expect(otherLocation.status).toBe('quarantined')
    if (otherLocation.status === 'quarantined') {
      expect(otherLocation.reviewRoot.startsWith(join(resolveWorkspaceRoot(workspaceA2), '_patent-case', 'exchanges'))).toBe(true)
    }
    await expect(sourceCase.readCaseProjection(workspaceA2, matterId)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await readFile(join(deviceRootA, 'bindings', 'workspaces', `${matterId}.json`), 'utf8'))
      .toContain(workspaceA)
  })

  it('creates an explicitly independent case with a fresh identity and complete source attribution', async () => {
    const { workspaceA, workspaceA2, workspaceB, deviceRootA, deviceRootB, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA, workspaceA2])
    const receiverCase = await service(deviceRootB, [workspaceB])
    const source = await buildCase(sourceCase, workspaceA)
    const handoff = join(support, 'handoff')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)
    await receiverCase.receiveCaseExchange(handoff, workspaceB)
    const branch = await appendRevision(
      receiverCase,
      workspaceB,
      matterId,
      source.commitDigest,
      revisionId,
      receiverRevisionId,
      'returned content for independent copy',
    )
    const returned = join(support, 'returned')
    const returnedExport = await receiverCase.exportCasePackage(workspaceB, matterId, returned)
    const quarantined = await sourceCase.receiveCaseExchange(returned, workspaceA)
    if (quarantined.status !== 'quarantined') throw new Error('Expected pending review')
    const originalBefore = await sourceCase.exportCasePackage(workspaceA, matterId, join(support, 'original-before'))

    const creation = await sourceCase.beginOperation(operation('case.exchange.copy', independentMatterId))
    const copied = await sourceCase.createIndependentCaseFromExchange(
      creation.context,
      quarantined.reviewRoot,
      workspaceA2,
    )
    expect(copied).toMatchObject({
      status: 'created',
      matterId: independentMatterId,
      sourceMatterId: matterId,
      sourceDigest: returnedExport.manifest.sourceDigest,
      workspaceRoot: resolveWorkspaceRoot(workspaceA2),
    })
    expect(await sourceCase.listAuthorizedCases(workspaceA2)).toEqual([independentMatterId])
    const projection = await sourceCase.readCaseProjection(workspaceA2, independentMatterId)
    expect(projection.commits.map(item => [item.recordId, item.status]).sort()).toEqual([
      [source.commitDigest, 'ready'],
      [branch.commitDigest, 'ready'],
    ].sort())
    expect(projection.resources).toEqual(expect.arrayContaining([expect.objectContaining({
      resourceId,
      heads: [expect.objectContaining({ revisionId: receiverRevisionId })],
    })]))
    const listing = await sourceCase.listCaseBootstraps(workspaceA2, independentMatterId)
    expect(listing.bootstraps).toHaveLength(1)
    expect(listing.bootstraps[0]).toMatchObject({
      recordId: copied.bootstrapId,
      operationId: creation.context.operationId,
      source: {
        kind: 'imported',
        sourceMatterId: matterId,
        evidenceDigests: [returnedExport.manifest.sourceDigest],
      },
      producer: {
        kind: 'service',
        id: 'patent-case.exchange',
        version: '1',
        actorId: creation.context.principal.actorId,
        deviceId: creation.context.principal.deviceId,
      },
      primary: false,
    })
    const originalAfter = await sourceCase.exportCasePackage(workspaceA, matterId, join(support, 'original-after'))
    expect(originalAfter.manifest.sourceDigest).toBe(originalBefore.manifest.sourceDigest)

    const independentBranch = await appendRevision(
      sourceCase,
      workspaceA2,
      independentMatterId,
      branch.commitDigest,
      receiverRevisionId,
      independentRevisionId,
      'independent continuation',
    )
    expect((await sourceCase.readCaseProjection(workspaceA2, independentMatterId)).commits
      .some(item => item.recordId === independentBranch.commitDigest && item.status === 'ready')).toBe(true)

    const duplicate = await sourceCase.beginOperation(operation('case.exchange.copy', independentMatterId))
    await expect(sourceCase.createIndependentCaseFromExchange(
      duplicate.context,
      quarantined.reviewRoot,
      workspaceA2,
    )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const unchanged = await sourceCase.exportCasePackage(
      workspaceA2,
      independentMatterId,
      join(support, 'independent-after-conflict'),
    )
    expect(unchanged.manifest.matterId).toBe(independentMatterId)
  })

  it('requires supported capabilities and rejects security or source-attribution gaps before anchoring', async () => {
    const { workspaceA, workspaceB, deviceRootA, deviceRootB, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA])
    const receiverCase = await service(deviceRootB, [workspaceB])
    await buildCase(sourceCase, workspaceA, { requires: ['future.exchange.v1'] })
    const handoff = join(support, 'requires-capability')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)
    expect((await receiverCase.inspectCaseExchange(handoff)).projection.records
      .some(item => item.status === 'unsupported')).toBe(true)
    await expect(receiverCase.receiveCaseExchange(handoff, workspaceB))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    await expect(stat(join(workspaceB, '_patent-case', 'packages', matterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })
    await expect(receiverCase.receiveCaseExchange(handoff, workspaceB, {
      capabilities: ['future.exchange.v1'],
    })).resolves.toMatchObject({ status: 'received', matterId })

    const invalid = await rootsForTest()
    const invalidSource = await service(invalid.deviceRootA, [invalid.workspaceA])
    const invalidReceiver = await service(invalid.deviceRootB, [invalid.workspaceB])
    await buildCase(invalidSource, invalid.workspaceA, { invalidRestriction: true })
    const invalidHandoff = join(invalid.support, 'invalid-security')
    await invalidSource.exportCasePackage(invalid.workspaceA, matterId, invalidHandoff)
    await expect(invalidReceiver.receiveCaseExchange(invalidHandoff, invalid.workspaceB))
      .rejects.toMatchObject({ code: 'POLICY_DENIED' })
    await expect(stat(join(invalid.workspaceB, '_patent-case', 'packages', matterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const noBootstrap = await rootsForTest()
    const emptyReceiver = await service(noBootstrap.deviceRootB, [noBootstrap.workspaceB])
    const backupRoot = join(noBootstrap.support, 'no-bootstrap')
    await mkdir(backupRoot)
    const bytes = encoder.encode('unreferenced object only')
    const digest = contentDigest(bytes)
    const hex = digest.slice('sha256:'.length)
    const relativePath = `objects/sha256/${hex.slice(0, 2)}/${hex.slice(2)}`
    const manifest: CaseBackupManifest = {
      schemaVersion: 1,
      kind: 'patent-case.backup',
      matterId,
      createdAt: '2026-12-21T00:00:00.000Z',
      sourceDigest: casePackageSourceDigest({
        matterId,
        records: [],
        contents: [{ digest, bytes }],
        files: [{ relativePath, bytes }],
        unexpectedEntries: [],
      }),
      files: [{ relativePath, digest, byteLength: bytes.byteLength }],
    }
    await writeCaseBackupTree(backupRoot, [{ relativePath, bytes }], manifest)
    expect((await verifyCaseBackup(backupRoot)).manifest).toEqual(manifest)
    await expect(emptyReceiver.receiveCaseExchange(backupRoot, noBootstrap.workspaceB))
      .rejects.toMatchObject({ code: 'BACKUP_INCOMPLETE' })
  })

  it('recovers an identical unanchored package and quarantines package or anchor conflicts without replacing them', async () => {
    const { workspaceA, workspaceB, deviceRootA, deviceRootB, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA])
    await buildCase(sourceCase, workspaceA)
    const handoff = join(support, 'handoff')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)

    const identicalReceiver = await service(deviceRootB, [workspaceB])
    await copyPackage(join(workspaceA, '_patent-case', 'packages', matterId), join(workspaceB, '_patent-case', 'packages', matterId))
    expect(await identicalReceiver.receiveCaseExchange(handoff, workspaceB)).toMatchObject({ status: 'received' })
    expect(await identicalReceiver.listAuthorizedCases(workspaceB)).toEqual([matterId])

    const differentOwners = await rootsForTest()
    const differentSource = await service(differentOwners.deviceRootA, [differentOwners.workspaceA])
    await buildCase(differentSource, differentOwners.workspaceA, { content: 'different existing package' })
    const differentHandoff = join(differentOwners.support, 'different')
    await differentSource.exportCasePackage(differentOwners.workspaceA, matterId, differentHandoff)
    const conflictReceiver = await service(differentOwners.deviceRootB, [differentOwners.workspaceB])
    await copyPackage(
      join(differentOwners.workspaceA, '_patent-case', 'packages', matterId),
      join(differentOwners.workspaceB, '_patent-case', 'packages', matterId),
    )
    expect(await conflictReceiver.receiveCaseExchange(handoff, differentOwners.workspaceB))
      .toMatchObject({ status: 'quarantined', matterId })
    await expect(conflictReceiver.reconcileCaseMaterializations(differentOwners.workspaceB, matterId))
      .rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    await expect(stat(join(differentOwners.deviceRootB, 'bindings', 'workspaces', `${matterId}.json`)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const anchored = await rootsForTest()
    const orphanReceiver = await service(anchored.deviceRootB, [anchored.workspaceB])
    const anchorPath = join(anchored.deviceRootB, 'bindings', 'workspaces', `${matterId}.json`)
    await mkdir(dirname(anchorPath), { recursive: true })
    await writeFile(anchorPath, canonicalizeJson({ schemaVersion: 1, matterId, workspaceRoot: anchored.workspaceB }))
    await expect(orphanReceiver.receiveCaseExchange(handoff, anchored.workspaceB))
      .resolves.toMatchObject({ status: 'quarantined', matterId })
    await expect(stat(join(anchored.workspaceB, '_patent-case', 'packages', matterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const invalidDestination = await rootsForTest()
    const invalidReceiver = await service(invalidDestination.deviceRootB, [invalidDestination.workspaceB])
    const destination = join(invalidDestination.workspaceB, '_patent-case', 'packages', matterId)
    await mkdir(dirname(destination), { recursive: true })
    await writeFile(destination, 'not a case directory')
    await expect(invalidReceiver.receiveCaseExchange(handoff, invalidDestination.workspaceB))
      .resolves.toMatchObject({ status: 'quarantined', matterId })
    expect(await readFile(destination, 'utf8')).toBe('not a case directory')
  })

  it('rejects invalid independent-case inputs and preserves existing destinations', async () => {
    const { workspaceA, workspaceA2, deviceRootA, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA, workspaceA2])
    await buildCase(sourceCase, workspaceA, { includeBootstrapRef: true })
    const handoff = join(support, 'bootstrap-ref')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)

    const sameIdentity = await sourceCase.beginOperation(operation('case.exchange.copy', matterId))
    await expect(sourceCase.createIndependentCaseFromExchange(sameIdentity.context, handoff, workspaceA2))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const newIdentity = await sourceCase.beginOperation(operation('case.exchange.copy', independentMatterId))
    await expect(sourceCase.createIndependentCaseFromExchange(newIdentity.context, handoff, workspaceA2))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(stat(join(workspaceA2, '_patent-case', 'packages', independentMatterId)))
      .rejects.toMatchObject({ code: 'ENOENT' })

    const clean = await rootsForTest()
    const cleanSource = await service(clean.deviceRootA, [clean.workspaceA, clean.workspaceA2])
    await buildCase(cleanSource, clean.workspaceA)
    const cleanHandoff = join(clean.support, 'clean')
    await cleanSource.exportCasePackage(clean.workspaceA, matterId, cleanHandoff)
    const creation = await cleanSource.beginOperation(operation('case.exchange.copy', independentMatterId))
    vi.useFakeTimers()
    let created: Awaited<ReturnType<typeof cleanSource.createIndependentCaseFromExchange>>
    let repeated: Awaited<ReturnType<typeof cleanSource.createIndependentCaseFromExchange>>
    try {
      vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'))
      created = await cleanSource.createIndependentCaseFromExchange(creation.context, cleanHandoff, clean.workspaceA2)
      vi.setSystemTime(new Date('2026-12-21T10:01:00.000Z'))
      repeated = await cleanSource.createIndependentCaseFromExchange(creation.context, cleanHandoff, clean.workspaceA2)
    } finally {
      vi.useRealTimers()
    }
    expect(repeated.status).toBe('existing')
    expect(repeated.bootstrapId).toBe(created.bootstrapId)
    const before = await cleanSource.exportCasePackage(
      clean.workspaceA2,
      independentMatterId,
      join(clean.support, 'before-duplicate'),
    )
    const retry = await cleanSource.beginOperation(operation('case.exchange.copy', independentMatterId))
    await expect(cleanSource.createIndependentCaseFromExchange(retry.context, cleanHandoff, clean.workspaceA2))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const after = await cleanSource.exportCasePackage(
      clean.workspaceA2,
      independentMatterId,
      join(clean.support, 'after-duplicate'),
    )
    expect(created.status).toBe('created')
    expect(after.manifest.sourceDigest).toBe(before.manifest.sourceDigest)

    await expect(createIndependentCaseFromExchange(
      cleanHandoff,
      clean.workspaceA2,
      {
        matterId: brandString<MatterId>('not-a-valid-matter'),
        operationId: brandString<OperationId>('operation_77777777777777777777777777777777'),
        producer: {
          ...sourceProducer,
          actorId: brandString<ActorId>(sourceProducer.actorId),
          deviceId: brandString<DeviceId>(sourceProducer.deviceId),
        },
      },
      { deviceRoot: clean.deviceRootA, anchors: new LocalWorkspaceAnchorStore(clean.deviceRootA) },
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('refuses to replay a modified or bootstrap-invalid independent destination', async () => {
    const { workspaceA, workspaceA2, deviceRootA, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA, workspaceA2])
    await buildCase(sourceCase, workspaceA)
    const handoff = join(support, 'replay')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)
    const creation = await sourceCase.beginOperation(operation('case.exchange.copy', independentMatterId))
    await sourceCase.createIndependentCaseFromExchange(creation.context, handoff, workspaceA2)
    const packageRoot = join(workspaceA2, '_patent-case', 'packages', independentMatterId)

    const unexpected = join(packageRoot, 'unexpected.txt')
    await writeFile(unexpected, 'unexpected')
    await expect(sourceCase.createIndependentCaseFromExchange(creation.context, handoff, workspaceA2))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await rm(unexpected)

    const bootstrapDirectory = join(packageRoot, 'bootstrap')
    const bootstrapName = (await readdir(bootstrapDirectory))[0]
    if (bootstrapName === undefined) throw new Error('expected an independent bootstrap file')
    const bootstrapPath = join(bootstrapDirectory, bootstrapName)
    const bootstrapText = await readFile(bootstrapPath, 'utf8')
    await rm(bootstrapPath)
    await expect(sourceCase.createIndependentCaseFromExchange(creation.context, handoff, workspaceA2))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    await writeFile(bootstrapPath, bootstrapText)
    const parsed = JSON.parse(bootstrapText) as { readonly createdAt: string }
    const duplicate = { ...parsed, createdAt: '2026-12-21T11:00:00.000Z' }
    const duplicateDigest = canonicalDigest(duplicate)
    await writeFile(
      join(bootstrapDirectory, `${duplicateDigest.slice('sha256:'.length)}.json`),
      canonicalizeJson(duplicate),
    )
    await expect(sourceCase.createIndependentCaseFromExchange(creation.context, handoff, workspaceA2))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('fails closed on unsafe pending-review paths and occupied review copies', async () => {
    const { workspaceA, workspaceB, deviceRootA, deviceRootB, support } = await rootsForTest()
    const sourceCase = await service(deviceRootA, [workspaceA])
    const receiverCase = await service(deviceRootB, [workspaceB])
    const source = await buildCase(sourceCase, workspaceA)
    const handoff = join(support, 'handoff')
    await sourceCase.exportCasePackage(workspaceA, matterId, handoff)
    await receiverCase.receiveCaseExchange(handoff, workspaceB)
    await appendRevision(
      receiverCase,
      workspaceB,
      matterId,
      source.commitDigest,
      revisionId,
      receiverRevisionId,
      'modified return',
    )
    const returned = join(support, 'returned')
    const exported = await receiverCase.exportCasePackage(workspaceB, matterId, returned)

    const occupied = join(
      workspaceA,
      '_patent-case',
      'exchanges',
      `${matterId}-${exported.manifest.sourceDigest.slice('sha256:'.length)}`,
    )
    await mkdir(dirname(occupied), { recursive: true })
    await writeFile(occupied, 'not a directory')
    await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
      .rejects.toMatchObject({ code: 'RESTORE_CONFLICT' })
    await rm(occupied)
    await cp(handoff, occupied, { recursive: true })
    await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
      .rejects.toMatchObject({ code: 'RESTORE_CONFLICT' })
    await rm(occupied, { recursive: true, force: true })
    await mkdir(occupied, { recursive: true })
    await writeFile(join(occupied, 'unexpected'), 'occupied')
    await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
      .rejects.toMatchObject({ code: 'RESTORE_CONFLICT' })
    await rm(join(workspaceA, '_patent-case', 'exchanges'), { recursive: true, force: true })

    if (process.platform !== 'win32') {
      const target = join(support, 'outside-exchanges')
      await mkdir(target)
      await symlink(target, join(workspaceA, '_patent-case', 'exchanges'), 'dir')
      await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
        .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      await rm(join(workspaceA, '_patent-case', 'exchanges'))

      const nonDirectory = join(workspaceA, '_patent-case', 'exchanges')
      await writeFile(nonDirectory, 'not a directory')
      await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
        .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
      await rm(nonDirectory)

      const exchanges = join(workspaceA, '_patent-case', 'exchanges')
      await mkdir(exchanges)
      await chmod(exchanges, 0o500)
      try {
        await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
          .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      } finally {
        await chmod(exchanges, 0o700)
        await rm(exchanges, { recursive: true, force: true })
      }

      await mkdir(exchanges)
      await chmod(exchanges, 0o000)
      try {
        await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
          .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      } finally {
        await chmod(exchanges, 0o700)
        await rm(exchanges, { recursive: true, force: true })
      }

      const parent = join(workspaceA, '_patent-case')
      await chmod(parent, 0o500)
      try {
        await expect(sourceCase.receiveCaseExchange(returned, workspaceA))
          .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
      } finally {
        await chmod(parent, 0o700)
      }
    }
    expect((await sourceCase.exportCasePackage(workspaceA, matterId, join(support, 'unchanged'))).manifest.matterId)
      .toBe(matterId)
  })
})
