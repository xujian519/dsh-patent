import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  principalOf, type PeerScope, type Principal, type RemoteInvocation,
} from '@deepseek-ai/dsh-typert-protocol'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import {
  canonicalDigest, contentDigest, type CaseAccessRequest, type CandidateId, type Digest, type MatterId, type OperationId, type ResourceId, type RevisionId } from '../src/protocol.ts'
import { ensureInvocationAccessor } from '../src/access.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import { attachCaseRuntime, caseRuntimeOf, PatentCaseRuntime } from '../src/runtime.ts'
import { resolveWorkspaceRoot } from '../src/workspace-identity.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'test-guest': { readonly kind: 'test-guest'; readonly guest: string }
  }
}

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []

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

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-contract-workspace-'))
  const otherWorkspace = await mkdtemp(join(tmpdir(), 'dsh-case-contract-other-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-contract-device-'))
  roots.push(workspace, otherWorkspace, deviceRoot)
  return { workspace, otherWorkspace, deviceRoot }
}

async function service(deviceRoot: string, workspaces: readonly string[], exportRoots?: readonly string[]) {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, {
    deviceRoot,
    workspaces: [...workspaces],
    ...(exportRoots === undefined ? {} : { exportRoots: [...exportRoots] }),
  })
  return context
}

const GUEST: Principal = { kind: 'test-guest', guest: 'g1' }
const OWNER: Principal = { kind: 'owner' }

function invocationAs(principal: Principal): RemoteInvocation {
  const peer = { principal } as PeerScope
  return { peer } as RemoteInvocation
}

function invocationWithRawPrincipal(principal: unknown): RemoteInvocation {
  const peer = { principal: OWNER } as PeerScope
  const invocation = { peer } as RemoteInvocation
  const mutable: { principal: unknown } = peer
  mutable.principal = principal
  return invocation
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
const secondMatterId = brandString<MatterId>('matter_22222222222222222222222222222222')
const thirdMatterId = brandString<MatterId>('matter_33333333333333333333333333333333')
const fourthMatterId = brandString<MatterId>('matter_44444444444444444444444444444444')
const fifthMatterId = brandString<MatterId>('matter_55555555555555555555555555555555')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const secondResourceId = brandString<ResourceId>('resource_22222222222222222222222222222222')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const secondRevisionId = brandString<RevisionId>('revision_22222222222222222222222222222222')
const thirdRevisionId = brandString<RevisionId>('revision_33333333333333333333333333333333')
const candidateId = brandString<CandidateId>('candidate_11111111111111111111111111111111')

let operationSequence = 0
function operation(
  matter = matterId,
  action = 'case.write',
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

function record<B extends Record<string, unknown>>(
  kind: string,
  body: B,
  options: { createdAt?: string; requires?: readonly string[] } = {},
) {
  return {
    schemaVersion: 1,
    kind,
    createdAt: options.createdAt ?? '2026-12-20T00:00:00.000Z',
    producer,
    body,
    ...(options.requires === undefined ? {} : { requires: options.requires }),
  }
}

async function initializeCase(
  context: Context,
  workspace: string,
  matter = matterId,
) {
  const create = await context.patentCase.beginOperation(operation(matter, 'case.create'))
  const host = createCaseHostWriter(context.patentCase)
  return host.initializeCasePackage(create.context, workspace, record('case.bootstrap', {
    matterId: matter,
    source: { kind: 'new' },
    operationId: create.context.operationId,
  }))
}

async function createReadyRevision(
  context: Context,
  workspace: string,
  matter: MatterId,
  resource: ResourceId,
  revision: RevisionId,
  options: {
    bytes?: Uint8Array
    parentRevisionIds?: readonly RevisionId[]
    byteLength?: number
    createdAt?: string
    commitDigest?: Digest
    commit?: boolean
    putObject?: boolean
    requires?: readonly string[]
    commitRequires?: readonly string[]
  } = {},
) {
  const write = await context.patentCase.beginOperation(operation(matter))
  const host = createCaseHostWriter(context.patentCase)
  const bytes = options.bytes ?? encoder.encode(`content:${revision}`)
  const digest = contentDigest(bytes)
  const revisionRecord = record('case.revision', {
    revisionId: revision,
    resourceId: resource,
    parentRevisionIds: [...(options.parentRevisionIds ?? [])],
    snapshotDigest: digest,
    mediaType: 'image/svg+xml',
    byteLength: options.byteLength ?? bytes.byteLength,
    domainRecordIds: [],
  }, {
    createdAt: options.createdAt ?? '2026-12-20T00:00:00.000Z',
    ...(options.requires === undefined ? {} : { requires: options.requires }),
  })
  await host.putCaseRecord(
    write.context,
    workspace,
    revisionRecord,
    options.requires === undefined ? {} : { capabilities: options.requires },
  )
  if (options.putObject !== false) await host.putCaseObject(write.context, workspace, bytes)
  let commitDigest: Digest | undefined
  if (options.commit !== false) {
    const commit = record('case.commit', {
      operationId: write.context.operationId,
      parentCommitIds: options.commitDigest === undefined ? [] : [options.commitDigest],
      revisions: [{ resourceId: resource, revisionId: revision }],
      recordRefs: [canonicalDigest(revisionRecord)],
      restrictionGeneration: 0,
    }, {
      ...(options.commitRequires === undefined ? {} : { requires: options.commitRequires }),
    })
    commitDigest = canonicalDigest(commit)
    await host.publishCaseCommit(
      write.context,
      workspace,
      commit,
      options.commitRequires === undefined ? {} : { capabilities: options.commitRequires },
    )
  }
  return { bytes, digest, revisionRecord, commitDigest }
}

async function seedReadyCase(
  context: Context,
  workspace: string,
  matter = matterId,
) {
  await initializeCase(context, workspace, matter)
  const write = await context.patentCase.beginOperation(operation(matter))
  const host = createCaseHostWriter(context.patentCase)
  await host.putCaseRecord(write.context, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'patent-figure',
    operationId: write.context.operationId,
  }))
  const ready = await createReadyRevision(context, workspace, matter, resourceId, revisionId)
  if (ready.commitDigest === undefined) throw new Error('ready case requires a commit')
  return { ...ready, commitDigest: ready.commitDigest }
}

describe('patentCase public contract', () => {
  it('lists visible cases and checks non-owner remote callers per case', async () => {
    const { workspace, otherWorkspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace, otherWorkspace])
    const patentCase = context.patentCase
    expect(await patentCase.listAuthorizedCases(workspace)).toEqual([])
    const first = await seedReadyCase(context, workspace)
    await initializeCase(context, otherWorkspace, secondMatterId)
    await mkdir(join(workspace, '_patent-case', 'packages', secondMatterId), { recursive: true })

    expect(await patentCase.listAuthorizedCases(workspace)).toEqual([matterId])
    const ownerContext = context.extend({ invocation: invocationAs(OWNER) })
    expect(await ownerContext.patentCase.listAuthorizedCases(workspace)).toEqual([matterId])

    const guestContext = context.extend({ invocation: invocationAs(GUEST) })
    expect(principalOf(guestContext.invocation)).toEqual(GUEST)
    for (const malformed of [
      { peer: {} } as RemoteInvocation,
      invocationWithRawPrincipal(null),
      invocationWithRawPrincipal('guest'),
      invocationWithRawPrincipal({}),
    ]) {
      const malformedContext = context.extend({ invocation: malformed })
      await expect(malformedContext.patentCase.listAuthorizedCases(workspace))
        .rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
    }
    expect(await guestContext.patentCase.listAuthorizedCases(workspace)).toEqual([])
    await expect(guestContext.patentCase.readCaseProjection(workspace, matterId))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.readCaseRevision(workspace, matterId, resourceId, revisionId))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.reconcileCaseMaterializations(workspace, matterId))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.assertCaseAccess(workspace, matterId, 'read'))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.verifyCaseBackup('missing'))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.restoreCasePackageBackup('missing', workspace))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    const calls: CaseAccessRequest[] = []
    const dispose = patentCase.registerAccessAuthorizer(async (request) => {
      calls.push(request)
      return request.principal.kind === 'test-guest'
        && request.matterId === matterId
        && request.capability === 'read'
    })
    expect(await guestContext.patentCase.listAuthorizedCases(workspace)).toEqual([matterId])
    expect(calls[0]).toEqual({
      principal: GUEST,
      capability: 'read',
      workspaceRoot: resolveWorkspaceRoot(workspace),
      matterId,
    })
    await expect(guestContext.patentCase.readCaseProjection(workspace, matterId)).resolves.toMatchObject({
      resources: [expect.objectContaining({ resourceId })],
    })
    await expect(guestContext.patentCase.assertCaseAccess(workspace, matterId, 'read')).resolves.toBeUndefined()
    await expect(guestContext.patentCase.assertCaseAccess(workspace, matterId, 'write'))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    const guestRevision = await guestContext.patentCase.readCaseRevision(workspace, matterId, resourceId, revisionId)
    expect(Uint8Array.from(guestRevision.bytes)).toEqual(first.bytes)
    await expect(guestContext.patentCase.readCaseProjection(workspace, secondMatterId))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.beginOperation(operation()))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    const writeCall = await patentCase.beginOperation(operation())
    const guestHost = createCaseHostWriter(guestContext.patentCase)
    await expect(guestHost.putCaseObject(writeCall.context, workspace, encoder.encode('guest-bytes')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    const disposeThrowing = patentCase.registerAccessAuthorizer(() => {
      throw new Error('policy failed')
    })
    const disposeWrite = patentCase.registerAccessAuthorizer((request) => {
      return request.principal.kind === 'test-guest' && request.matterId === matterId
    })
    expect(await guestHost.putCaseObject(writeCall.context, workspace, encoder.encode('guest-bytes')))
      .toEqual({ status: 'written', digest: contentDigest(encoder.encode('guest-bytes')) })
    await expect(guestContext.patentCase.assertCaseAccess(workspace, matterId, 'write')).resolves.toBeUndefined()
    await expect(guestContext.patentCase.reconcileCaseMaterializations(workspace, matterId, { capabilities: [] }))
      .resolves.toMatchObject({ matterId, workspaceRoot: resolveWorkspaceRoot(workspace) })
    const guestRevisionAfterWrite = await guestContext.patentCase.readCaseRevision(workspace, matterId, resourceId, revisionId)
    expect(Uint8Array.from(guestRevisionAfterWrite.bytes)).toEqual(first.bytes)
    disposeWrite()
    disposeThrowing()
    dispose()
    await expect(guestContext.patentCase.readCaseProjection(workspace, matterId))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.assertCaseAccess(workspace, matterId, 'read'))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    await expect(patentCase.readCaseProjection(otherWorkspace, secondMatterId)).resolves.toBeDefined()
    await mkdir(join(workspace, '_patent-case', 'packages', thirdMatterId), { recursive: true })
    await writeFile(join(deviceRoot, 'bindings', 'workspaces', `${thirdMatterId}.json`), '{broken')
    await expect(patentCase.listAuthorizedCases(workspace)).rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    ensureInvocationAccessor(context)
  })

  it('requires export capability and an authorized destination for package and exchange exports', async () => {
    const { workspace, otherWorkspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace, otherWorkspace], [workspace])
    await seedReadyCase(context, workspace)
    const patentCase = context.patentCase
    const handoff = join(workspace, 'handoff')
    await patentCase.exportCasePackage(workspace, matterId, handoff)

    const guestContext = context.extend({ invocation: invocationAs(GUEST) })
    await expect(guestContext.patentCase.exportCasePackage(workspace, matterId, join(workspace, 'guest-backup')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.exportCaseExchange(handoff, join(workspace, 'guest-exchange')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(stat(join(workspace, 'guest-backup'))).rejects.toMatchObject({ code: 'ENOENT' })

    const disposeRead = patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'test-guest'
      && request.matterId === matterId
      && request.capability === 'read')
    await expect(guestContext.patentCase.exportCasePackage(workspace, matterId, join(workspace, 'readonly-backup')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(guestContext.patentCase.exportCaseExchange(handoff, join(workspace, 'readonly-exchange')))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(stat(join(workspace, 'readonly-backup'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(stat(join(workspace, 'readonly-exchange'))).rejects.toMatchObject({ code: 'ENOENT' })
    disposeRead()

    const disposeExport = patentCase.registerAccessAuthorizer(request =>
      request.principal.kind === 'test-guest'
      && request.capability === 'export'
      && (request.matterId === null || request.matterId === matterId))
    const guestPackage = await guestContext.patentCase.exportCasePackage(workspace, matterId, join(workspace, 'guest-backup'))
    expect(guestPackage.manifest.matterId).toBe(matterId)
    const guestExchange = await guestContext.patentCase.exportCaseExchange(handoff, join(workspace, 'guest-exchange'))
    expect(guestExchange.manifest.matterId).toBe(matterId)
    disposeExport()

    const ownerContext = context.extend({ invocation: invocationAs(OWNER) })
    await expect(ownerContext.patentCase.exportCasePackage(
      workspace,
      matterId,
      join(otherWorkspace, 'owner-backup'),
    )).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(ownerContext.patentCase.exportCaseExchange(
      handoff,
      join(otherWorkspace, 'owner-exchange'),
    )).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(stat(join(otherWorkspace, 'owner-backup'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps package writes behind the host writer and requires local adoption', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace])
    const patentCase = context.patentCase
    expect('putCaseRecord' in patentCase).toBe(false)
    expect('initializeCasePackage' in patentCase).toBe(false)

    expect(() => createCaseHostWriter((() => {}) as never)).toThrow(/受控写入能力/)
    expect(() => createCaseHostWriter({} as never)).toThrow(/受控写入能力/)
    const runtime = new PatentCaseRuntime({
      deviceRoot, workspaces: [workspace], exportRoots: [workspace],
      maxObjectBytes: 64 * 1024 * 1024, maxRecordBytes: 4 * 1024 * 1024,
      maxSnapshotBytes: 256 * 1024 * 1024, maxSnapshotEntries: 10_000,
    })
    const runtimeKey = Symbol.for('@deepseek-ai/dsh-patent-case.runtime')
    expect(caseRuntimeOf({ [runtimeKey]: runtime })).toBe(runtime)
    expect(caseRuntimeOf({ [runtimeKey]: null })).toBeUndefined()
    const unattachedService: { ctx?: unknown } = { ctx: undefined }
    attachCaseRuntime(unattachedService, runtime)
    expect(() => createCaseHostWriter(unattachedService as never)).toThrow(/宿主上下文/)

    await initializeCase(context, workspace)
    const secondCreate = await patentCase.beginOperation(operation(matterId, 'case.create-again'))
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(
      secondCreate.context,
      workspace,
      record('case.bootstrap', {
        matterId,
        source: { kind: 'adopted', sourceMatterId: matterId },
        operationId: secondCreate.context.operationId,
      }),
    )).resolves.toMatchObject({ status: 'written' })

    const orphanStore = new LocalCasePackageStore(workspace, deviceRoot)
    const orphanBootstrap = record('case.bootstrap', {
      matterId: secondMatterId,
      source: { kind: 'new' },
      operationId: operation(secondMatterId, 'case.create').operationId,
    })
    await orphanStore.open(secondMatterId).putRecord(orphanBootstrap)
    const orphanCreate = await patentCase.beginOperation(operation(secondMatterId, 'case.create'))
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(
      orphanCreate.context,
      workspace,
      record('case.bootstrap', {
        matterId: secondMatterId,
        source: { kind: 'new' },
        operationId: orphanCreate.context.operationId,
      }),
    )).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    const orphanWrite = await patentCase.beginOperation(operation(secondMatterId))
    await expect(createCaseHostWriter(patentCase).putCaseObject(
      orphanWrite.context,
      workspace,
      encoder.encode('orphan'),
    )).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    await expect(patentCase.reconcileCaseMaterializations(workspace, secondMatterId))
      .rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })
    await expect(patentCase.materializeCaseRevision(orphanWrite.context, workspace, {
      resourceId,
      revisionId,
      relativePath: 'draft.md',
    })).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })

    await mkdir(join(workspace, '_patent-case', 'packages', thirdMatterId), { recursive: true })
    await initializeCase(context, workspace, thirdMatterId)
    const unexpectedPackage = join(workspace, '_patent-case', 'packages', fourthMatterId)
    await mkdir(unexpectedPackage, { recursive: true })
    await writeFile(join(unexpectedPackage, 'unexpected.txt'), 'x')
    const unexpectedCreate = await patentCase.beginOperation(operation(fourthMatterId, 'case.create'))
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(
      unexpectedCreate.context,
      workspace,
      record('case.bootstrap', {
        matterId: fourthMatterId,
        source: { kind: 'new' },
        operationId: unexpectedCreate.context.operationId,
      }),
    )).rejects.toMatchObject({ code: 'CASE_NOT_ADOPTED' })

    await writeFile(join(workspace, '_patent-case', 'packages', fifthMatterId), 'not a package')
    const brokenCreate = await patentCase.beginOperation(operation(fifthMatterId, 'case.create'))
    await expect(createCaseHostWriter(patentCase).initializeCasePackage(
      brokenCreate.context,
      workspace,
      record('case.bootstrap', {
        matterId: fifthMatterId,
        source: { kind: 'new' },
        operationId: brokenCreate.context.operationId,
      }),
    )).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('holds one case write transaction across nested host writes and releases it on failure', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace])
    await initializeCase(context, workspace)
    const patentCase = context.patentCase
    const host = createCaseHostWriter(patentCase)
    const transaction = await patentCase.beginOperation(operation(matterId, 'case.transaction'))
    let signalEntered: (() => void) | undefined
    const entered = new Promise<void>((resolve) => { signalEntered = resolve })
    let release: (() => void) | undefined
    const gate = new Promise<void>((resolve) => { release = resolve })
    const running = host.withCaseWriteTransaction(transaction.context, workspace, async () => {
      signalEntered?.()
      await gate
      await host.putCaseRecord(transaction.context, workspace, record('case.resource', {
        resourceId,
        scope: 'shared',
        domainType: 'patent-figure',
        operationId: transaction.context.operationId,
      }))
    })
    await entered
    const competing = await patentCase.beginOperation(operation(matterId, 'case.transaction.concurrent'))
    await expect(host.withCaseWriteTransaction(competing.context, workspace, async () => undefined))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    release?.()
    await running
    const projection = await patentCase.readCaseProjection(workspace, matterId)
    expect(projection.resources.some(resource => resource.resourceId === resourceId)).toBe(true)

    const failing = await patentCase.beginOperation(operation(matterId, 'case.transaction.failure'))
    await expect(host.withCaseWriteTransaction(failing.context, workspace, async () => {
      throw new Error('transaction failed')
    })).rejects.toThrow('transaction failed')
    const successor = await patentCase.beginOperation(operation(matterId, 'case.transaction.successor'))
    await expect(host.withCaseWriteTransaction(successor.context, workspace, async () => 'released'))
      .resolves.toBe('released')
  })

  it('does not let a detached task reuse a completed transaction lock', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace])
    await initializeCase(context, workspace)
    const patentCase = context.patentCase
    const host = createCaseHostWriter(patentCase)
    const first = await patentCase.beginOperation(operation(matterId, 'case.transaction.first'))
    const detached = await patentCase.beginOperation(operation(matterId, 'case.transaction.detached'))
    const holder = await patentCase.beginOperation(operation(matterId, 'case.transaction.holder'))
    let releaseDetached: (() => void) | undefined
    const detachedGate = new Promise<void>((resolve) => { releaseDetached = resolve })
    let detachedAttempt: Promise<unknown> | undefined
    await host.withCaseWriteTransaction(first.context, workspace, async () => {
      detachedAttempt = detachedGate.then(() => host.withCaseWriteTransaction(
        detached.context,
        workspace,
        async () => 'unexpected',
      ))
    })
    let signalHolderEntered: (() => void) | undefined
    const holderEntered = new Promise<void>((resolve) => { signalHolderEntered = resolve })
    let releaseHolder: (() => void) | undefined
    const holderGate = new Promise<void>((resolve) => { releaseHolder = resolve })
    const holding = host.withCaseWriteTransaction(holder.context, workspace, async () => {
      signalHolderEntered?.()
      await holderGate
    })
    await holderEntered
    releaseDetached?.()
    await expect(detachedAttempt).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    releaseHolder?.()
    await holding
  })

  it('queries exact revisions, commit membership, and content states', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace])
    const patentCase = context.patentCase
    const first = await seedReadyCase(context, workspace)
    const second = await createReadyRevision(context, workspace, matterId, resourceId, secondRevisionId, {
      parentRevisionIds: [revisionId],
      createdAt: '2026-12-20T00:01:00.000Z',
      commitDigest: first.commitDigest,
    })
    await createReadyRevision(context, workspace, matterId, resourceId, thirdRevisionId, {
      parentRevisionIds: [secondRevisionId],
      createdAt: '2026-12-20T00:02:00.000Z',
      commit: false,
    })
    const summaries = await patentCase.listCaseRevisions(workspace, matterId, resourceId)
    expect(summaries).toEqual([
      {
        recordId: canonicalDigest(first.revisionRecord),
        resourceId,
        revisionId,
        parentRevisionIds: [],
        domainRecordIds: [],
        snapshotDigest: contentDigest(encoder.encode(`content:${revisionId}`)),
        mediaType: 'image/svg+xml',
        byteLength: encoder.encode(`content:${revisionId}`).byteLength,
        createdAt: '2026-12-20T00:00:00.000Z',
        committed: true,
        contentStatus: 'available',
      },
      expect.objectContaining({
        resourceId,
        revisionId: secondRevisionId,
        parentRevisionIds: [revisionId],
        committed: true,
        contentStatus: 'available',
      }),
      expect.objectContaining({
        resourceId,
        revisionId: thirdRevisionId,
        parentRevisionIds: [secondRevisionId],
        committed: false,
        contentStatus: 'available',
      }),
    ])

    const secondContent = await patentCase.readCaseRevision(workspace, matterId, resourceId, secondRevisionId)
    expect(Uint8Array.from(secondContent.bytes)).toEqual(second.bytes)
    expect(secondContent).toMatchObject({
      matterId,
      recordId: canonicalDigest(second.revisionRecord),
      resourceId,
      revisionId: secondRevisionId,
      parentRevisionIds: [revisionId],
      domainRecordIds: [],
      snapshotDigest: second.digest,
      mediaType: 'image/svg+xml',
      byteLength: second.bytes.byteLength,
    })
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, thirdRevisionId))
      .rejects.toMatchObject({ code: 'DEPENDENCY_STALE' })

    const otherResource = brandString<ResourceId>('resource_33333333333333333333333333333333')
    await expect(patentCase.listCaseRevisions(workspace, matterId, otherResource))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(patentCase.readCaseRevision(workspace, matterId, secondResourceId, revisionId))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, brandString<RevisionId>('revision_99999999999999999999999999999999')))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const waitingBytes = encoder.encode('waiting-content')
    const waitingRevision = brandString<RevisionId>('revision_44444444444444444444444444444444')
    await createReadyRevision(context, workspace, matterId, resourceId, waitingRevision, {
      bytes: waitingBytes,
      putObject: false,
      commit: false,
    })
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, waitingRevision))
      .rejects.toMatchObject({ code: 'CONTENT_WAITING' })

    const corruptBytes = encoder.encode('corrupt-content')
    const corruptRevision = brandString<RevisionId>('revision_55555555555555555555555555555555')
    const corrupt = await createReadyRevision(context, workspace, matterId, resourceId, corruptRevision, {
      bytes: corruptBytes,
      commit: false,
    })
    const hex = corrupt.digest.slice('sha256:'.length)
    await writeFile(
      join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2)),
      'tampered',
    )
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, corruptRevision))
      .rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const clearedBytes = encoder.encode('cleared-content')
    const clearedRevision = brandString<RevisionId>('revision_66666666666666666666666666666666')
    const cleared = await createReadyRevision(context, workspace, matterId, resourceId, clearedRevision, {
      bytes: clearedBytes,
      commit: false,
    })
    const clearingOperation = await patentCase.beginOperation(operation())
    await createCaseHostWriter(patentCase).putCaseRecord(clearingOperation.context, workspace, record('case.clearing', {
      clearingId: 'clearing_11111111111111111111111111111111',
      operationId: clearingOperation.context.operationId,
      objectDigests: [cleared.digest],
      reason: 'test',
      effectiveAt: '2026-12-20T00:10:00.000Z',
      authorizedBy: 'test-user',
    }))
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, clearedRevision))
      .rejects.toMatchObject({ code: 'CONTENT_CLEARED' })

    const unsupportedRevision = brandString<RevisionId>('revision_77777777777777777777777777777777')
    await createReadyRevision(context, workspace, matterId, resourceId, unsupportedRevision, {
      requires: ['future.cap'],
      commit: false,
    })
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, unsupportedRevision))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })

    const badLengthRevision = brandString<RevisionId>('revision_88888888888888888888888888888888')
    await createReadyRevision(context, workspace, matterId, resourceId, badLengthRevision, {
      byteLength: 999,
    })
    await expect(patentCase.readCaseRevision(workspace, matterId, resourceId, badLengthRevision))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects duplicate or unsupported resource metadata in revision lists', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace])
    const patentCase = context.patentCase
    await seedReadyCase(context, workspace)
    const duplicateOp = await patentCase.beginOperation(operation())
    const host = createCaseHostWriter(patentCase)
    const duplicateRevision = record('case.revision', {
      revisionId,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: contentDigest(encoder.encode(`content:${revisionId}`)),
      mediaType: 'image/svg+xml',
      byteLength: encoder.encode(`content:${revisionId}`).byteLength,
      domainRecordIds: [],
    }, { createdAt: '2026-12-21T00:00:00.000Z' })
    await host.putCaseRecord(duplicateOp.context, workspace, duplicateRevision)
    await expect(patentCase.listCaseRevisions(workspace, matterId, resourceId))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const secondContext = await service(deviceRoot, [workspace])
    const secondMatter = secondMatterId
    await initializeCase(secondContext, workspace, secondMatter)
    const secondHost = createCaseHostWriter(secondContext.patentCase)
    const resourceOp = await secondContext.patentCase.beginOperation(operation(secondMatter))
    const unsupportedResource = record('case.resource', {
      resourceId: secondResourceId,
      scope: 'shared',
      domainType: 'patent-figure',
      operationId: resourceOp.context.operationId,
    }, { requires: ['future.cap'] })
    await secondHost.putCaseRecord(resourceOp.context, workspace, unsupportedResource, { capabilities: ['future.cap'] })
    await expect(secondContext.patentCase.listCaseRevisions(workspace, secondMatter, secondResourceId))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })

    const thirdContext = await service(deviceRoot, [workspace])
    await initializeCase(thirdContext, workspace, thirdMatterId)
    const thirdHost = createCaseHostWriter(thirdContext.patentCase)
    const firstResource = await thirdContext.patentCase.beginOperation(operation(thirdMatterId))
    await thirdHost.putCaseRecord(firstResource.context, workspace, record('case.resource', {
      resourceId,
      scope: 'shared',
      domainType: 'patent-figure',
      operationId: firstResource.context.operationId,
    }))
    const secondResource = await thirdContext.patentCase.beginOperation(operation(thirdMatterId))
    await thirdHost.putCaseRecord(secondResource.context, workspace, record('case.resource', {
      resourceId,
      scope: 'shared',
      domainType: 'patent-figure',
      operationId: secondResource.context.operationId,
    }, { createdAt: '2026-12-21T00:00:00.000Z' }))
    await expect(thirdContext.patentCase.listCaseRevisions(workspace, thirdMatterId, resourceId))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const fourthContext = await service(deviceRoot, [workspace])
    await initializeCase(fourthContext, workspace, fourthMatterId)
    const fourthHost = createCaseHostWriter(fourthContext.patentCase)
    const missingResourceOp = await fourthContext.patentCase.beginOperation(operation(fourthMatterId))
    await fourthHost.putCaseRecord(missingResourceOp.context, workspace, record('case.resource', {
      resourceId: secondResourceId,
      scope: 'shared',
      domainType: 'patent-figure',
      operationId: missingResourceOp.context.operationId,
    }))
    const invalidRecordDir = join(workspace, '_patent-case', 'packages', fourthMatterId, 'records', 'case.resource')
    await mkdir(invalidRecordDir, { recursive: true })
    await writeFile(join(invalidRecordDir, 'not-a-digest.json'), '{}')
    await expect(fourthContext.patentCase.listCaseRevisions(workspace, fourthMatterId, resourceId))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const extra = await fourthContext.patentCase.beginOperation(operation(fourthMatterId))
    await fourthHost.putCaseRecord(extra.context, workspace, record('case.resource', {
      resourceId,
      scope: 'shared',
      domainType: 'patent-figure',
      operationId: extra.context.operationId,
    }))
    expect(await fourthContext.patentCase.listCaseRevisions(workspace, fourthMatterId, resourceId)).toEqual([])
    const candidate = await fourthContext.patentCase.beginOperation(operation(
      fourthMatterId,
      'case.write',
      [{ resourceId, revisionId: null }],
    ))
    await fourthHost.putCaseRecord(candidate.context, workspace, record('case.candidate', {
      candidateId,
      operationId: candidate.context.operationId,
      targets: [{ resourceId, baseRevisionId: null }],
      artifactDigests: [],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: candidate.context.requestDigest,
    }))
    const readyCommit = await fourthContext.patentCase.beginOperation(operation(fourthMatterId))
    await fourthHost.publishCaseCommit(readyCommit.context, workspace, record('case.commit', {
      operationId: readyCommit.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    const unsupportedCommitOp = await fourthContext.patentCase.beginOperation(operation(fourthMatterId))
    await fourthHost.publishCaseCommit(unsupportedCommitOp.context, workspace, record('case.commit', {
      operationId: unsupportedCommitOp.context.operationId,
      parentCommitIds: [],
      revisions: [],
      recordRefs: [],
      restrictionGeneration: 0,
    }, { requires: ['future.cap'] }), { capabilities: ['future.cap'] })
    expect(await fourthContext.patentCase.listCaseRevisions(workspace, fourthMatterId, resourceId)).toEqual([])
  })

  it('reads exact immutable objects and classifies missing, waiting, corrupt, and cleared content', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const context = await service(deviceRoot, [workspace])
    const patentCase = context.patentCase
    const ready = await seedReadyCase(context, workspace)
    const committed = await patentCase.readCaseObject(workspace, matterId, ready.digest)
    expect(committed.matterId).toBe(matterId)
    expect(committed.digest).toBe(ready.digest)
    expect(committed.byteLength).toBe(ready.bytes.byteLength)
    expect(Uint8Array.from(committed.bytes)).toEqual(ready.bytes)

    const write = await patentCase.beginOperation(operation())
    const host = createCaseHostWriter(patentCase)
    const looseBytes = encoder.encode('loose object')
    const looseDigest = contentDigest(looseBytes)
    await host.putCaseObject(write.context, workspace, looseBytes)
    expect(Uint8Array.from((await patentCase.readCaseObject(workspace, matterId, looseDigest)).bytes))
      .toEqual(looseBytes)

    await expect(patentCase.readCaseObject(workspace, matterId, contentDigest(encoder.encode('absent'))))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })

    const waitingBytes = encoder.encode('waiting-bytes')
    await createReadyRevision(context, workspace, matterId, resourceId, thirdRevisionId, {
      bytes: waitingBytes,
      putObject: false,
      commit: false,
    })
    await expect(patentCase.readCaseObject(workspace, matterId, contentDigest(waitingBytes)))
      .rejects.toMatchObject({ code: 'CONTENT_WAITING' })

    const corruptBytes = encoder.encode('corrupt-me')
    const corruptDigest = contentDigest(corruptBytes)
    await host.putCaseObject(write.context, workspace, corruptBytes)
    const hex = corruptDigest.slice('sha256:'.length)
    await writeFile(
      join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2)),
      'tampered',
    )
    await expect(patentCase.readCaseObject(workspace, matterId, corruptDigest))
      .rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const clearedBytes = encoder.encode('cleared')
    const clearedDigest = contentDigest(clearedBytes)
    const clearOp = await patentCase.beginOperation(operation())
    await host.putCaseRecord(clearOp.context, workspace, record('case.clearing', {
      clearingId: 'clearing_22222222222222222222222222222222',
      operationId: clearOp.context.operationId,
      objectDigests: [clearedDigest],
      reason: 'test',
      effectiveAt: '2026-12-20T00:10:00.000Z',
      authorizedBy: 'test-user',
    }))
    await expect(patentCase.readCaseObject(workspace, matterId, clearedDigest))
      .rejects.toMatchObject({ code: 'CONTENT_CLEARED' })
  })
})
