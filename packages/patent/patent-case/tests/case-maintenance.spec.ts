import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import PatentCase from '../src/index.ts'
import { createCaseHostWriter } from '../src/host.ts'
import { LocalCaseQuarantineStore, summarizeCaseMaintenance } from '../src/case-maintenance.ts'
import { LocalOperationJournal } from '../src/local-operations.ts'
import {
  contentDigest,
  type Digest,
  type MatterId,
  type OperationContext,
  type OperationId,
  type ResourceId,
} from '../src/protocol.ts'

const encoder = new TextEncoder()
const roots: string[] = []
const contexts: Context[] = []
const createdAt = '2026-12-20T00:00:00.000Z'
const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.fiber.dispose()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-maintenance-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-maintenance-device-'))
  roots.push(workspace, deviceRoot)
  return { workspace, deviceRoot }
}

async function service(deviceRoot: string, workspace: string): Promise<Context> {
  const context = new Context()
  contexts.push(context)
  await context.plugin(PatentCase, { deviceRoot, workspaces: [workspace] })
  return context
}

function record<B extends object>(kind: string, body: B) {
  return { schemaVersion: 1, kind, createdAt, producer, body }
}

function digestBytes(text: string): { readonly bytes: Uint8Array; readonly digest: Digest } {
  const bytes = encoder.encode(text)
  return { bytes, digest: contentDigest(bytes) }
}

async function begin(
  patentCase: Context['patentCase'],
  matterId: MatterId,
  operationHex: string,
  action = 'case.write',
): Promise<OperationContext> {
  const started = await patentCase.beginOperation({
    operationId: brandString<OperationId>(`operation_${operationHex.repeat(32)}`),
    requestDigest: `sha256:${operationHex.repeat(64)}` as Digest,
    matterId,
    projectId: null,
    baseRevisions: [],
    restrictionGeneration: 0,
    action,
  })
  return started.context
}

async function initialize(workspace: string, patentCase: Context['patentCase'], matterId: MatterId) {
  const create = await begin(patentCase, matterId, '1', 'case.create')
  await createCaseHostWriter(patentCase).initializeCasePackage(create, workspace, record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: create.operationId,
  }))
}

async function objectPath(workspace: string, matterId: MatterId, digest: Digest): Promise<string> {
  const hex = digest.slice('sha256:'.length)
  return join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

async function fixture(deviceRoot: string, workspace: string, includeCorrupt = true) {
  const context = await service(deviceRoot, workspace)
  const patentCase = context.patentCase
  const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
  await initialize(workspace, patentCase, matterId)
  const host = createCaseHostWriter(patentCase)
  const write = await begin(patentCase, matterId, '2')
  const referenced = digestBytes('referenced-history')
  const cleared = digestBytes('explicitly-cleared')
  const orphan = digestBytes('unreferenced-orphan')
  const active = digestBytes('active-operation')
  const corrupt = digestBytes('corrupt-original')
  const stored = includeCorrupt ? [referenced, cleared, orphan, corrupt] : [referenced, cleared, orphan]
  for (const item of stored) {
    await host.putCaseObject(write, workspace, item.bytes)
  }
  const activeContext = await begin(patentCase, matterId, '3', 'figure.generate')
  await host.putCaseObject(activeContext, workspace, active.bytes)
  const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
  const resourceRecord = await host.putCaseRecord(write, workspace, record('case.resource', {
    resourceId,
    scope: 'shared',
    domainType: 'test.content',
    operationId: write.operationId,
  }))
  const revisionRecords: Array<{ readonly digest: Digest }> = []
  for (const [index, item] of [referenced, cleared].entries()) {
    revisionRecords.push(await host.putCaseRecord(write, workspace, record('case.revision', {
      revisionId: `revision_${String(index + 1).repeat(32)}`,
      resourceId,
      parentRevisionIds: [],
      snapshotDigest: item.digest,
      mediaType: 'text/plain',
      byteLength: item.bytes.byteLength,
      domainRecordIds: [],
    })))
  }
  await host.putCaseRecord(write, workspace, record('case.clearing', {
    clearingId: 'clearing_11111111111111111111111111111111',
    operationId: write.operationId,
    objectDigests: [cleared.digest],
    reason: 'fixture cleared history',
    effectiveAt: createdAt,
    authorizedBy: 'test-user',
  }))
  await host.publishCaseCommit(write, workspace, record('case.commit', {
    operationId: write.operationId,
    parentCommitIds: [],
    revisions: [{ resourceId, revisionId: 'revision_11111111111111111111111111111111' }],
    recordRefs: [resourceRecord.digest, (revisionRecords[0] as { readonly digest: Digest }).digest],
    restrictionGeneration: 0,
  }))
  if (includeCorrupt) {
    await writeFile(await objectPath(workspace, matterId, corrupt.digest), encoder.encode('corrupt-replacement'))
  }
  return { patentCase, host, matterId, write, activeContext, referenced, cleared, orphan, active, corrupt }
}

describe('case object maintenance', () => {
  it('classifies history, active reservations, orphans, clears, and corruption without writing', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)

    const preview = await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)

    expect(preview.reservations).toEqual({ active: 1, released: 4 })
    expect(preview.objects).toEqual([
      { digest: subject.referenced.digest, byteLength: subject.referenced.bytes.byteLength, state: 'referenced', protectedBy: ['history'], quarantined: false },
      { digest: subject.cleared.digest, byteLength: subject.cleared.bytes.byteLength, state: 'cleared', protectedBy: ['history'], quarantined: false },
      { digest: subject.orphan.digest, byteLength: subject.orphan.bytes.byteLength, state: 'unreferenced', protectedBy: [], quarantined: false },
      { digest: subject.active.digest, byteLength: subject.active.bytes.byteLength, state: 'unreferenced', protectedBy: ['active-operation'], quarantined: false },
      { digest: subject.corrupt.digest, byteLength: encoder.encode('corrupt-replacement').byteLength, state: 'corrupt', protectedBy: ['content-mismatch'], quarantined: false },
    ].sort((left, right) => left.digest.localeCompare(right.digest)))
    expect(preview.recovery).toEqual({ objects: 0, corrupt: 0, digests: [] })
  })

  it('quarantines only explicitly selected unreferenced exact bytes and preserves package files', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)

    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.referenced.digest]))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.active.digest]))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.cleared.digest]))
      .rejects.toMatchObject({ code: 'CONTENT_CLEARED' })
    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.corrupt.digest]))
      .rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const opened = await subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.orphan.digest])
    expect(opened).toEqual({
      matterId: subject.matterId,
      quarantined: [{ digest: subject.orphan.digest, status: 'written' }],
    })
    expect(await readFile(await objectPath(workspace, subject.matterId, subject.orphan.digest))).toEqual(Buffer.from(subject.orphan.bytes))
    expect(await subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.orphan.digest]))
      .toMatchObject({ quarantined: [{ digest: subject.orphan.digest, status: 'existing' }] })
    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).recovery)
      .toEqual({ objects: 1, corrupt: 0, digests: [subject.orphan.digest] })
  })

  it('writes clearing history before removing one exact object and replays without exposing the recovery copy to cleanup', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const clear = await begin(subject.patentCase, subject.matterId, '4', 'case.clear')
    const request = {
      clearingId: 'clearing_22222222222222222222222222222222',
      objectDigests: [subject.referenced.digest],
      reason: 'user confirmed removal',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    } as const

    const result = await subject.patentCase.clearCaseObjects(clear, workspace, request)

    expect(result).toMatchObject({ status: 'cleared', removed: [subject.referenced.digest] })
    expect(await exists(await objectPath(workspace, subject.matterId, subject.referenced.digest))).toBe(false)
    expect((await subject.patentCase.readCaseProjection(workspace, subject.matterId)).contents
      .find(item => item.digest === subject.referenced.digest)).toEqual({ digest: subject.referenced.digest, status: 'cleared' })
    const replay = await subject.patentCase.clearCaseObjects(clear, workspace, request)
    expect(replay).toEqual({ ...result, status: 'replayed', quarantined: [], removed: [] })
    await subject.patentCase.cleanupCaseStaging()
    const maintenance = await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)
    expect(maintenance.recovery.digests).toContain(subject.referenced.digest)
    expect(maintenance.reservations.released).toBe(4)
  })

  it('produces a verifiable complete backup after referenced history is explicitly cleared', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace, false)
    const clear = await begin(subject.patentCase, subject.matterId, 'a', 'case.clear')
    await subject.patentCase.clearCaseObjects(clear, workspace, {
      clearingId: 'clearing_cccccccccccccccccccccccccccccccc',
      objectDigests: [subject.referenced.digest],
      reason: 'backup must recognize intentional clearing',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    })

    const backupRoot = join(workspace, 'cleared-case-backup')
    await subject.patentCase.exportCasePackage(workspace, subject.matterId, backupRoot)

    expect((await subject.patentCase.verifyCaseBackup(backupRoot)).matterId).toBe(subject.matterId)
    expect((await subject.patentCase.readCaseProjection(workspace, subject.matterId)).contents
      .find(item => item.digest === subject.referenced.digest)?.status).toBe('cleared')
  })

  it('releases object reservations only after a valid candidate or commit result', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const pending = await begin(subject.patentCase, subject.matterId, '8')
    const bytes = digestBytes('pending-even-after-resource')
    await subject.host.putCaseObject(pending, workspace, bytes.bytes)
    await subject.host.putCaseObject(pending, workspace, bytes.bytes)
    await subject.host.putCaseRecord(pending, workspace, record('case.resource', {
      resourceId: brandString<ResourceId>('resource_22222222222222222222222222222222'),
      scope: 'shared',
      domainType: 'test.content',
      operationId: pending.operationId,
    }))

    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).reservations)
      .toEqual({ active: 2, released: 4 })

    const unverified = await begin(subject.patentCase, subject.matterId, 'd')
    const unverifiedBytes = digestBytes('unverified-result')
    await subject.host.putCaseObject(unverified, workspace, unverifiedBytes.bytes)
    await subject.host.recordOperationResult(unverified, {
      kind: 'commit',
      recordId: `sha256:${'e'.repeat(64)}`,
    })
    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).reservations)
      .toEqual({ active: 3, released: 4 })

    await subject.host.publishCaseCommit(pending, workspace, record('case.commit', {
      operationId: pending.operationId,
      parentCommitIds: [],
      revisions: [{ resourceId: brandString<ResourceId>('resource_11111111111111111111111111111111'), revisionId: 'revision_11111111111111111111111111111111' }],
      recordRefs: [],
      restrictionGeneration: 0,
    }))
    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).reservations)
      .toEqual({ active: 2, released: 5 })

    const candidate = await subject.patentCase.beginOperation({
      operationId: brandString<OperationId>(`operation_${'f'.repeat(32)}`),
      requestDigest: `sha256:${'f'.repeat(64)}` as Digest,
      matterId: subject.matterId,
      projectId: null,
      baseRevisions: [{
        resourceId: brandString<ResourceId>('resource_11111111111111111111111111111111'),
        revisionId: 'revision_11111111111111111111111111111111',
      }],
      restrictionGeneration: 0,
      action: 'figure.generate',
    })
    const candidateBytes = digestBytes('candidate-artifact')
    await subject.host.putCaseObject(candidate.context, workspace, candidateBytes.bytes)
    const candidateRecord = await subject.host.putCaseRecord(candidate.context, workspace, record('case.candidate', {
      candidateId: 'candidate_11111111111111111111111111111111',
      operationId: candidate.context.operationId,
      targets: [{
        resourceId: brandString<ResourceId>('resource_11111111111111111111111111111111'),
        baseRevisionId: 'revision_11111111111111111111111111111111',
      }],
      artifactDigests: [candidateBytes.digest],
      domainRecordIds: [],
      inputRefs: [],
      restrictionGeneration: 0,
      requestDigest: candidate.context.requestDigest,
    }))
    await subject.host.recordCaseOperationResult(candidate.context, workspace, {
      kind: 'candidate',
      recordId: candidateRecord.digest,
    })
    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).reservations)
      .toEqual({ active: 2, released: 6 })
  })

  it('rejects invalid selections and damaged device-local maintenance state without weakening protection', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)

    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, []))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(subject.patentCase.quarantineCaseObjects(
      workspace,
      subject.matterId,
      [subject.orphan.digest, subject.orphan.digest],
    )).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const invalidClear = await begin(subject.patentCase, subject.matterId, '9', 'case.clear')
    await expect(subject.patentCase.clearCaseObjects(invalidClear, workspace, {
      clearingId: 'clearing_66666666666666666666666666666666',
      objectDigests: [subject.orphan.digest],
      reason: '   ',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    })).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    await subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.orphan.digest])
    const recoveryPath = join(
      deviceRoot,
      'quarantine',
      'patent-case',
      subject.matterId,
      'objects',
      'sha256',
      subject.orphan.digest.slice(7, 9),
      subject.orphan.digest.slice(9),
    )
    await writeFile(recoveryPath, 'damaged-recovery')
    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).recovery)
      .toEqual({ objects: 0, corrupt: 1, digests: [] })
    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.orphan.digest]))
      .rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const reservationPath = join(
      deviceRoot,
      'operations',
      'object-reservations',
      subject.matterId,
      `${subject.write.operationId}-${subject.orphan.digest.slice(7)}.json`,
    )
    await writeFile(reservationPath, 'not-json')
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it('rejects damaged, mismatched, and unexpected reservation metadata', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const reservationDirectory = join(deviceRoot, 'operations', 'object-reservations', subject.matterId)
    const reservationPath = join(
      reservationDirectory,
      `${subject.write.operationId}-${subject.orphan.digest.slice(7)}.json`,
    )
    await writeFile(reservationPath, '{}')
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(reservationPath, JSON.stringify({
      schemaVersion: 1,
      matterId: 'matter_33333333333333333333333333333333',
      operationId: subject.write.operationId,
      digest: subject.orphan.digest,
    }))
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await rm(reservationPath)
    await writeFile(join(reservationDirectory, 'unexpected.txt'), 'unexpected')
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const other = await rootsForTest()
    const context = await service(other.deviceRoot, other.workspace)
    const emptyMatter = brandString<MatterId>('matter_44444444444444444444444444444444')
    await initialize(other.workspace, context.patentCase, emptyMatter)
    const reservationRoot = join(other.deviceRoot, 'operations', 'object-reservations')
    await mkdir(reservationRoot, { recursive: true })
    await writeFile(join(reservationRoot, emptyMatter), 'not-a-directory')
    await expect(context.patentCase.readCaseMaintenance(other.workspace, emptyMatter))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it('refuses maintenance when the host cannot interpret every record that may protect content', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const future = await begin(subject.patentCase, subject.matterId, 'f')
    await subject.host.putCaseRecord(future, workspace, {
      ...record('case.resource', {
        resourceId: brandString<ResourceId>('resource_33333333333333333333333333333333'),
        scope: 'shared',
        domainType: 'future.content',
        operationId: future.operationId,
      }),
      requires: ['future.capability'],
    }, { capabilities: ['future.capability'] })

    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    await expect(subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.orphan.digest]))
      .rejects.toMatchObject({ code: 'FORMAT_UNSUPPORTED' })
    expect((await subject.patentCase.readCaseMaintenance(
      workspace,
      subject.matterId,
      { capabilities: ['future.capability'] },
    )).reservations.active).toBeGreaterThan(0)

    const invalid = await rootsForTest()
    const context = await service(invalid.deviceRoot, invalid.workspace)
    const matterId = brandString<MatterId>('matter_66666666666666666666666666666666')
    await initialize(invalid.workspace, context.patentCase, matterId)
    const recordDirectory = join(invalid.workspace, '_patent-case', 'packages', matterId, 'records', 'case.resource')
    await mkdir(recordDirectory, { recursive: true })
    await writeFile(join(recordDirectory, `${'1'.repeat(64)}.json`), '{}')
    await expect(context.patentCase.readCaseMaintenance(invalid.workspace, matterId))
      .rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })

    const clean = await rootsForTest()
    const cleanContext = await service(clean.deviceRoot, clean.workspace)
    const cleanMatter = brandString<MatterId>('matter_77777777777777777777777777777777')
    await initialize(clean.workspace, cleanContext.patentCase, cleanMatter)
    const emptyProjection = await cleanContext.patentCase.readCaseProjection(clean.workspace, cleanMatter)
    expect(() => summarizeCaseMaintenance(
      { matterId: cleanMatter, records: [], contents: [], files: [], unexpectedEntries: [] },
      {
        ...emptyProjection,
        securityIssues: [{ code: 'RECORD_INVALID', message: 'ambiguous security state', ref: 'test' }],
      },
      [],
      [],
      [],
    )).toThrow(/安全问题/)
  })

  it('keeps recovery listing read-only, ignores unrelated entries, and rejects damaged byte copies', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const second = digestBytes('second-unreferenced')
    const secondPath = await objectPath(workspace, subject.matterId, second.digest)
    await mkdir(dirname(secondPath), { recursive: true })
    await writeFile(secondPath, second.bytes)
    await subject.patentCase.quarantineCaseObjects(workspace, subject.matterId, [subject.orphan.digest, second.digest])
    const quarantineRoot = join(deviceRoot, 'quarantine', 'patent-case', subject.matterId, 'objects', 'sha256')
    await writeFile(join(quarantineRoot, 'unexpected'), 'ignored')
    await writeFile(join(quarantineRoot, subject.orphan.digest.slice(7, 9), 'unexpected'), 'ignored')
    expect((await subject.patentCase.readCaseMaintenance(workspace, subject.matterId)).recovery)
      .toEqual({
        objects: 2,
        corrupt: 0,
        digests: [subject.orphan.digest, second.digest].sort((left, right) => left.localeCompare(right)),
      })

    const store = new LocalCaseQuarantineStore(deviceRoot)
    await expect(store.put(subject.matterId, subject.orphan.digest, second.bytes))
      .rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const other = await rootsForTest()
    const context = await service(other.deviceRoot, other.workspace)
    const matterId = brandString<MatterId>('matter_55555555555555555555555555555555')
    await initialize(other.workspace, context.patentCase, matterId)
    const shardRoot = join(other.deviceRoot, 'quarantine', 'patent-case', matterId, 'objects')
    await mkdir(shardRoot, { recursive: true })
    await writeFile(join(shardRoot, 'sha256'), 'not-a-directory')
    await expect(context.patentCase.readCaseMaintenance(other.workspace, matterId))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })

  it('protects active reservations on replay and rejects conflicting clearing identities', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const clear = await begin(subject.patentCase, subject.matterId, 'a', 'case.clear')
    const request = {
      clearingId: 'clearing_77777777777777777777777777777777',
      objectDigests: [subject.orphan.digest],
      reason: 'user confirmed quarantine and clear',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    } as const
    await subject.patentCase.clearCaseObjects(clear, workspace, request)
    await expect(subject.patentCase.clearCaseObjects(clear, workspace, {
      ...request,
      clearingId: 'clearing_88888888888888888888888888888888',
    })).rejects.toMatchObject({ code: 'OPERATION_ID_CONFLICT' })

    const repeated = await begin(subject.patentCase, subject.matterId, 'b', 'case.clear')
    await expect(subject.patentCase.clearCaseObjects(repeated, workspace, {
      clearingId: 'clearing_99999999999999999999999999999999',
      objectDigests: [subject.cleared.digest],
      reason: 'already covered by history',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    })).rejects.toMatchObject({ code: 'CONTENT_CLEARED' })

    const active = await begin(subject.patentCase, subject.matterId, 'c', 'figure.generate')
    await subject.host.putCaseObject(active, workspace, subject.orphan.bytes)
    await expect(subject.patentCase.clearCaseObjects(clear, workspace, request))
      .rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })
    expect(await exists(await objectPath(workspace, subject.matterId, subject.orphan.digest))).toBe(true)
  })

  it('requires a valid recovery copy before replaying removal of a later damaged object', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const clear = await begin(subject.patentCase, subject.matterId, 'e', 'case.clear')
    const request = {
      clearingId: 'clearing_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      objectDigests: [subject.orphan.digest],
      reason: 'verified recovery copy required',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    } as const
    await subject.patentCase.clearCaseObjects(clear, workspace, request)
    const object = await objectPath(workspace, subject.matterId, subject.orphan.digest)
    await writeFile(object, 'later-damaged-object')
    const recoveryPath = new LocalCaseQuarantineStore(deviceRoot).path(subject.matterId, subject.orphan.digest)
    await rm(recoveryPath)
    await expect(subject.patentCase.clearCaseObjects(clear, workspace, request))
      .rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })
    expect(await exists(object)).toBe(true)

    const store = new LocalCaseQuarantineStore(deviceRoot)
    await store.put(subject.matterId, subject.orphan.digest, subject.orphan.bytes)
    expect(await subject.patentCase.clearCaseObjects(clear, workspace, request))
      .toMatchObject({ status: 'replayed', removed: [subject.orphan.digest] })
    expect(await exists(object)).toBe(false)
  })

  it('refuses active reservations, validates every target before writing, and finishes an interrupted removal on replay', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const blocked = await begin(subject.patentCase, subject.matterId, '5', 'case.clear')
    await expect(subject.patentCase.clearCaseObjects(blocked, workspace, {
      clearingId: 'clearing_33333333333333333333333333333333',
      objectDigests: [subject.active.digest],
      reason: 'must wait',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    })).rejects.toMatchObject({ code: 'CONCURRENT_WRITE' })

    const atomic = await begin(subject.patentCase, subject.matterId, '6', 'case.clear')
    await expect(subject.patentCase.clearCaseObjects(atomic, workspace, {
      clearingId: 'clearing_44444444444444444444444444444444',
      objectDigests: [subject.orphan.digest, `sha256:${'f'.repeat(64)}`],
      reason: 'all targets must exist',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    })).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    expect(await exists(await objectPath(workspace, subject.matterId, subject.orphan.digest))).toBe(true)

    const complete = await begin(subject.patentCase, subject.matterId, '7', 'case.clear')
    const request = {
      clearingId: 'clearing_55555555555555555555555555555555',
      objectDigests: [subject.orphan.digest],
      reason: 'recover interrupted removal',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    } as const
    await subject.patentCase.clearCaseObjects(complete, workspace, request)
    const orphanPath = await objectPath(workspace, subject.matterId, subject.orphan.digest)
    await mkdir(dirname(orphanPath), { recursive: true })
    await writeFile(orphanPath, subject.orphan.bytes)
    const recovered = await subject.patentCase.clearCaseObjects(complete, workspace, request)
    expect(recovered).toMatchObject({ status: 'replayed', removed: [subject.orphan.digest] })
    expect(await exists(orphanPath)).toBe(false)
  })

  it('fails closed when operation result metadata is damaged, unexpected, or misnamed', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const results = join(deviceRoot, 'operations', 'results')
    const original = join(results, `${subject.write.operationId}.json`)
    const originalText = await readFile(original, 'utf8')

    await writeFile(join(results, 'unexpected.txt'), 'unexpected')
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await rm(join(results, 'unexpected.txt'))
    await writeFile(original, 'not-json')
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
    await writeFile(original, originalText)
    await writeFile(join(results, `operation_${'0'.repeat(32)}.json`), originalText)
    await expect(subject.patentCase.readCaseMaintenance(workspace, subject.matterId))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const damaged = await rootsForTest()
    await mkdir(join(damaged.deviceRoot, 'operations'), { recursive: true })
    await writeFile(join(damaged.deviceRoot, 'operations', 'results'), 'not-a-directory')
    await expect(new LocalOperationJournal(damaged.deviceRoot).listResults())
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })

    const empty = await rootsForTest()
    expect(await new LocalOperationJournal(empty.deviceRoot).listResults()).toEqual([])
  })

  it('rejects an altered reservation instead of silently releasing its object', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const pending = await begin(subject.patentCase, subject.matterId, 'd')
    const bytes = digestBytes('altered-reservation-object')
    await subject.host.putCaseObject(pending, workspace, bytes.bytes)
    const reservationPath = join(
      deviceRoot,
      'operations',
      'object-reservations',
      subject.matterId,
      `${pending.operationId}-${bytes.digest.slice(7)}.json`,
    )
    await writeFile(reservationPath, 'altered-reservation')
    await expect(subject.host.putCaseObject(pending, workspace, bytes.bytes))
      .rejects.toMatchObject({ code: 'OPERATION_OUTCOME_UNKNOWN' })
  })

  it.skipIf(process.platform === 'win32')('fails closed when an interrupted removal meets symlinks or replaced object directories', async () => {
    const { workspace, deviceRoot } = await rootsForTest()
    const subject = await fixture(deviceRoot, workspace)
    const clear = await begin(subject.patentCase, subject.matterId, 'a', 'case.clear')
    const request = {
      clearingId: 'clearing_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      objectDigests: [subject.orphan.digest],
      reason: 'replay must reject replaced paths',
      effectiveAt: '2026-12-21T00:00:00.000Z',
    } as const
    await subject.patentCase.clearCaseObjects(clear, workspace, request)
    const object = await objectPath(workspace, subject.matterId, subject.orphan.digest)
    const outside = join(deviceRoot, 'outside-object')
    await writeFile(outside, 'must remain outside')
    await symlink(outside, object)
    await expect(subject.patentCase.clearCaseObjects(clear, workspace, request))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(await readFile(outside, 'utf8')).toBe('must remain outside')

    await rm(object)
    const shard = dirname(object)
    await rm(shard, { recursive: true, force: true })
    await writeFile(shard, 'replaced-directory')
    await expect(subject.patentCase.clearCaseObjects(clear, workspace, request))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
  })
})
