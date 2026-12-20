import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import { listValidBootstraps, LocalPrimaryBootstrapStore } from '../src/bootstrap-selection.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import {
  canonicalDigest,
  canonicalizeJson,
  contentDigest,
  type CandidateId,
  type Digest,
  type MatterId,
  type OperationId,
  type ResourceId,
  type RevisionId,
} from '../src/protocol.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-bootstrap-workspace-'))
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'dsh-case-bootstrap-other-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-bootstrap-device-'))
  roots.push(workspace, otherWorkspace, deviceRoot)
  return { workspace, otherWorkspace, deviceRoot }
}

async function service(deviceRoot: string, workspaces: string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces })
  return context.patentCase
}

const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const otherMatterId = brandString<MatterId>('matter_22222222222222222222222222222222')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const candidateId = brandString<CandidateId>('candidate_11111111111111111111111111111111')

let operationSequence = 0
function operation(
  action: string,
  matter = matterId,
  baseRevisions: Array<{ resourceId: ResourceId; revisionId: RevisionId | null }> = [],
) {
  operationSequence += 1
  return {
    operationId: brandString<OperationId>(`operation_${operationSequence.toString(16).padStart(32, '0')}`),
    requestDigest: `sha256:${operationSequence.toString(16).padStart(64, '0')}`,
    matterId: matter,
    projectId: null,
    baseRevisions,
    restrictionGeneration: 0,
    action,
  }
}

function record<B extends Record<string, unknown>>(kind: string, body: B, extra: Record<string, unknown> = {}) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body, ...extra }
}

async function snapshotTree(root: string): Promise<string[]> {
  const entries: string[] = []
  const walk = async (current: string, prefix: string): Promise<void> => {
    for (const entry of (await readdir(current, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        entries.push(`dir:${path}`)
        await walk(join(current, entry.name), path)
      } else {
        entries.push(`file:${path}:${(await readFile(join(current, entry.name))).toString('base64')}`)
      }
    }
  }
  await walk(root, '')
  return entries
}

async function seedReadyCase(patentCase: Context['patentCase'], workspace: string) {
  const host = createCaseHostWriter(patentCase)
  const create = await patentCase.beginOperation(operation('case.create'))
  const firstBootstrap = record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  })
  await host.initializeCasePackage(create.context, workspace, firstBootstrap)
  const write = await patentCase.beginOperation(operation('case.write'))
  const resourceRecord = record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: write.context.operationId,
  })
  await host.putCaseRecord(write.context, workspace, resourceRecord)
  const bytes = encoder.encode('initial content')
  const digest = contentDigest(bytes)
  const revisionRecord = record('case.revision', {
    revisionId,
    resourceId,
    parentRevisionIds: [],
    snapshotDigest: digest,
    mediaType: 'text/plain',
    byteLength: bytes.byteLength,
    domainRecordIds: [],
  })
  await host.putCaseRecord(write.context, workspace, revisionRecord)
  await host.putCaseObject(write.context, workspace, bytes)
  await host.publishCaseCommit(write.context, workspace, record('case.commit', {
    operationId: write.context.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId }],
    recordRefs: [canonicalDigest(revisionRecord)],
    restrictionGeneration: 0,
  }))
  return {
    firstBootstrap,
    firstBootstrapDigest: canonicalDigest(firstBootstrap),
    resourceRecord,
    write,
  }
}

async function appendBootstrap(
  patentCase: Context['patentCase'],
  workspace: string,
  matter = matterId,
  source: Record<string, unknown> = { kind: 'new' },
) {
  const create = await patentCase.beginOperation(operation('case.create-again', matter))
  const bootstrap = record('case.bootstrap', {
    matterId: matter,
    source,
    operationId: create.context.operationId,
  })
  await createCaseHostWriter(patentCase).initializeCasePackage(create.context, workspace, bootstrap)
  return { bootstrap, digest: canonicalDigest(bootstrap) }
}

describe('primary initialization selection', () => {
  it('keeps every bootstrap and records an explicit device-local primary without touching the package', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const { firstBootstrapDigest } = await seedReadyCase(patentCase, workspace)
    const second = await appendBootstrap(patentCase, workspace, matterId, {
      kind: 'adopted',
      sourceMatterId: matterId,
      evidenceDigests: [`sha256:${'a'.repeat(64)}`],
    })
    const packageRoot = join(workspace, '_patent-case', 'packages', matterId)
    const before = await snapshotTree(packageRoot)

    const initial = await patentCase.listCaseBootstraps(workspace, matterId)
    expect(initial.matterId).toBe(matterId)
    expect(initial.primaryBootstrapId).toBeNull()
    expect(initial.requiresPrimarySelection).toBe(true)
    expect(initial.bootstraps).toHaveLength(2)
    expect(initial.bootstraps.every(item => !item.primary)).toBe(true)
    expect(initial.bootstraps.find(item => item.recordId === second.digest)).toMatchObject({
      operationId: second.bootstrap.body.operationId,
      source: second.bootstrap.body.source,
      producer,
      primary: false,
    })
    expect((await patentCase.readCaseProjection(workspace, matterId)).records
      .filter(item => item.status === 'valid' && item.record.kind === 'case.bootstrap')).toHaveLength(2)

    const selected = await patentCase.selectPrimaryBootstrap(workspace, matterId, firstBootstrapDigest)
    expect(selected).toEqual({ matterId, bootstrapId: firstBootstrapDigest, status: 'selected' })
    expect(await patentCase.selectPrimaryBootstrap(workspace, matterId, firstBootstrapDigest))
      .toEqual({ matterId, bootstrapId: firstBootstrapDigest, status: 'existing' })
    await expect(patentCase.selectPrimaryBootstrap(workspace, matterId, second.digest))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(await snapshotTree(packageRoot)).toEqual(before)

    const after = await patentCase.listCaseBootstraps(workspace, matterId)
    expect(after.primaryBootstrapId).toBe(firstBootstrapDigest)
    expect(after.requiresPrimarySelection).toBe(false)
    expect(after.bootstraps.filter(item => item.primary).map(item => item.recordId)).toEqual([firstBootstrapDigest])
    expect(after.bootstraps).toHaveLength(2)

    const bindingPath = join(deviceRoot, 'bindings', 'bootstraps', `${matterId}.json`)
    expect(JSON.parse(await readFile(bindingPath, 'utf8'))).toEqual({
      schemaVersion: 1,
      matterId,
      bootstrapId: firstBootstrapDigest,
    })
    expect(relative(workspace, bindingPath).startsWith('..')).toBe(true)

    const remounted = await service(deviceRoot, [workspace])
    expect((await remounted.listCaseBootstraps(workspace, matterId)).primaryBootstrapId).toBe(firstBootstrapDigest)
  })

  it('blocks active writes while duplicate initializations lack a local primary and resumes after selection', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const seeded = await seedReadyCase(patentCase, workspace)
    await appendBootstrap(patentCase, workspace)
    const host = createCaseHostWriter(patentCase)

    const thirdCreate = await patentCase.beginOperation(operation('case.create-again'))
    const thirdBootstrap = record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: thirdCreate.context.operationId,
    })
    await expect(host.initializeCasePackage(thirdCreate.context, workspace, thirdBootstrap))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(host.putCaseObject(seeded.write.context, workspace, encoder.encode('blocked')))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const resourceContext = await patentCase.beginOperation(operation('case.resource'))
    const blockedResource = record('case.resource', {
      resourceId: brandString<ResourceId>('resource_22222222222222222222222222222222'),
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: resourceContext.context.operationId,
    })
    await expect(host.putCaseRecord(resourceContext.context, workspace, blockedResource))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const commitContext = await patentCase.beginOperation(operation('case.commit'))
    await expect(host.publishCaseCommit(commitContext.context, workspace, record('case.commit', {
      operationId: commitContext.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const materializeContext = await patentCase.beginOperation(operation('case.materialize'))
    await expect(patentCase.materializeCaseRevision(materializeContext.context, workspace, {
      resourceId,
      revisionId,
      relativePath: 'draft.md',
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await expect(patentCase.reconcileCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const captureContext = await patentCase.beginOperation(operation('case.capture', matterId, [
      { resourceId, revisionId },
    ]))
    await expect(patentCase.captureCaseExternalChange(captureContext.context, workspace, {
      candidateId,
      resourceId,
      revisionId,
      relativePath: 'draft.md',
    })).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    const readable = await patentCase.readCaseProjection(workspace, matterId)
    expect(readable.records.some(item => item.status === 'valid' && item.record.kind === 'case.bootstrap')).toBe(true)

    await patentCase.selectPrimaryBootstrap(workspace, matterId, seeded.firstBootstrapDigest)
    await expect(patentCase.materializeCaseRevision(materializeContext.context, workspace, {
      resourceId,
      revisionId,
      relativePath: 'draft.md',
    })).resolves.toMatchObject({ status: 'written' })
    await writeFile(join(workspace, 'draft.md'), 'externally edited')
    await expect(patentCase.captureCaseExternalChange(captureContext.context, workspace, {
      candidateId,
      resourceId,
      revisionId,
      relativePath: 'draft.md',
    })).resolves.toMatchObject({ status: 'recorded', candidateId })
    await expect(host.putCaseObject(resourceContext.context, workspace, encoder.encode('allowed')))
      .resolves.toMatchObject({ status: 'written' })
    await expect(host.putCaseRecord(resourceContext.context, workspace, blockedResource))
      .resolves.toMatchObject({ status: 'written' })
    await expect(host.publishCaseCommit(commitContext.context, workspace, record('case.commit', {
      operationId: commitContext.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))).resolves.toMatchObject({ status: 'written' })
  })

  it('rejects missing, malformed, non-bootstrap, unsupported, and stale primary selections', async () => {
    const { workspace, otherWorkspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace, otherWorkspace])
    const seeded = await seedReadyCase(patentCase, workspace)

    await expect(patentCase.selectPrimaryBootstrap(workspace, matterId, 'not-a-digest' as Digest))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.selectPrimaryBootstrap(workspace, matterId, `sha256:${'f'.repeat(64)}` as Digest))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(patentCase.selectPrimaryBootstrap(workspace, matterId, canonicalDigest(seeded.resourceRecord)))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.selectPrimaryBootstrap(otherWorkspace, matterId, seeded.firstBootstrapDigest))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })

    const unsupportedRoot = await rootsForTest()
    const unsupportedCase = await service(unsupportedRoot.deviceRoot, [unsupportedRoot.workspace])
    const create = await unsupportedCase.beginOperation(operation('case.create'))
    const unsupportedBootstrap = record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: create.context.operationId,
    }, { requires: ['future.bootstrap.v1'] })
    await createCaseHostWriter(unsupportedCase).initializeCasePackage(
      create.context,
      unsupportedRoot.workspace,
      unsupportedBootstrap,
      { capabilities: ['future.bootstrap.v1'] },
    )
    await expect(unsupportedCase.selectPrimaryBootstrap(
      unsupportedRoot.workspace,
      matterId,
      canonicalDigest(unsupportedBootstrap),
    )).rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })

    const invalidDigest = `sha256:${'b'.repeat(64)}`
    await writeFile(join(workspace, '_patent-case', 'packages', matterId, 'bootstrap', `${invalidDigest.slice(7)}.json`), '{')
    await expect(patentCase.selectPrimaryBootstrap(workspace, matterId, invalidDigest as Digest))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const foreign = record('case.bootstrap', {
      matterId: otherMatterId,
      source: { kind: 'new' },
      operationId: operation('case.create', otherMatterId).operationId,
    })
    const projection = patentCase.project({
      records: [{ id: canonicalDigest(foreign), text: canonicalizeJson(foreign) }],
      contents: [],
    })
    expect(listValidBootstraps(matterId, projection, undefined).bootstraps).toEqual([])
  })

  it('fails closed when the local selection binding or selected bootstrap is unusable', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const patentCase = await service(deviceRoot, [workspace])
    const seeded = await seedReadyCase(patentCase, workspace)
    const bindingPath = join(deviceRoot, 'bindings', 'bootstraps', `${matterId}.json`)
    await mkdir(dirname(bindingPath), { recursive: true })
    await writeFile(bindingPath, canonicalizeJson({
      schemaVersion: 1,
      matterId,
      bootstrapId: seeded.firstBootstrapDigest,
    }))
    await writeFile(bindingPath, '{broken')
    await expect(patentCase.listCaseBootstraps(workspace, matterId)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    await writeFile(bindingPath, canonicalizeJson({
      schemaVersion: 2,
      matterId,
      bootstrapId: seeded.firstBootstrapDigest,
    }))
    await expect(patentCase.listCaseBootstraps(workspace, matterId)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    await writeFile(bindingPath, canonicalizeJson({
      schemaVersion: 1,
      matterId: otherMatterId,
      bootstrapId: seeded.firstBootstrapDigest,
    }))
    await expect(patentCase.listCaseBootstraps(workspace, matterId)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    await rm(bindingPath)
    await mkdir(bindingPath)
    await expect(patentCase.listCaseBootstraps(workspace, matterId)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const staleRoot = await rootsForTest()
    const staleCase = await service(staleRoot.deviceRoot, [staleRoot.workspace])
    const stale = await seedReadyCase(staleCase, staleRoot.workspace)
    await appendBootstrap(staleCase, staleRoot.workspace)
    const staleWriterContext = await staleCase.beginOperation(operation('case.write'))
    const staleBinding = join(staleRoot.deviceRoot, 'bindings', 'bootstraps', `${matterId}.json`)
    await mkdir(dirname(staleBinding), { recursive: true })
    await writeFile(staleBinding, canonicalizeJson({
      schemaVersion: 1,
      matterId,
      bootstrapId: `sha256:${'c'.repeat(64)}`,
    }))
    await expect(createCaseHostWriter(staleCase).putCaseObject(
      staleWriterContext.context,
      staleRoot.workspace,
      encoder.encode('blocked by stale selection'),
    )).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    expect(stale.firstBootstrapDigest).toBe(canonicalDigest(stale.firstBootstrap))

    const store = new LocalPrimaryBootstrapStore(deviceRoot)
    await expect(store.select('not-a-matter' as MatterId, seeded.firstBootstrapDigest))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(store.select(matterId, 'not-a-digest' as Digest))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('scans only canonical bootstrap files for the current matter when checking write eligibility', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const store = new LocalCasePackageStore(workspace, deviceRoot)
    const pkg = store.open(matterId)
    expect(await pkg.readValidBootstrapIds()).toEqual([])

    await mkdir(join(pkg.root, 'bootstrap'), { recursive: true })
    const valid = record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: operation('case.create').operationId,
    })
    const validDigest = canonicalDigest(valid)
    await writeFile(join(pkg.root, 'bootstrap', `${validDigest.slice(7)}.json`), canonicalizeJson(valid))
    await mkdir(join(pkg.root, 'bootstrap', 'nested'))
    await writeFile(join(pkg.root, 'bootstrap', 'note.json'), '{}')
    await writeFile(join(pkg.root, 'bootstrap', `${'0'.repeat(64)}.json`), '{')
    const resource = record('case.resource', {
      resourceId,
      scope: 'shared',
      domainType: 'patent-writing',
      operationId: operation('case.resource').operationId,
    })
    const resourceDigest = canonicalDigest(resource)
    await writeFile(join(pkg.root, 'bootstrap', `${resourceDigest.slice(7)}.json`), canonicalizeJson(resource))
    const foreign = record('case.bootstrap', {
      matterId: otherMatterId,
      source: { kind: 'new' },
      operationId: operation('case.create', otherMatterId).operationId,
    })
    const foreignDigest = canonicalDigest(foreign)
    await writeFile(join(pkg.root, 'bootstrap', `${foreignDigest.slice(7)}.json`), canonicalizeJson(foreign))
    const misplaced = record('case.bootstrap', {
      matterId,
      source: { kind: 'new' },
      operationId: operation('case.create').operationId,
    })
    await writeFile(join(pkg.root, 'bootstrap', `${'1'.repeat(64)}.json`), canonicalizeJson(misplaced))

    expect(await pkg.readValidBootstrapIds()).toEqual([validDigest])

    const notDirectory = store.open(otherMatterId)
    await mkdir(notDirectory.root, { recursive: true })
    await writeFile(join(notDirectory.root, 'bootstrap'), 'not a directory')
    expect(await notDirectory.readValidBootstrapIds()).toEqual([])

    const broken = store.open(brandString<MatterId>('matter_33333333333333333333333333333333'))
    await mkdir(dirname(broken.root), { recursive: true })
    await writeFile(broken.root, 'not a directory')
    await expect(broken.readValidBootstrapIds()).rejects.toThrow(/ENOTDIR|not a directory/u)
  })

  it.skipIf(process.platform === 'win32')('treats a linked bootstrap path as an unreadable kind rather than a directory', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const store = new LocalCasePackageStore(workspace, deviceRoot)
    const linked = store.open(brandString<MatterId>('matter_44444444444444444444444444444444'))
    await mkdir(linked.root, { recursive: true })
    const target = join(linked.root, 'bootstrap-target')
    await mkdir(target)
    await symlink(target, join(linked.root, 'bootstrap'), 'dir')
    expect(await linked.readValidBootstrapIds()).toEqual([])
  })
})
