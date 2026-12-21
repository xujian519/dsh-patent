import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  canonicalDigest,
  contentDigest,
  parseCaseJson,
  type Digest,
  type MatterId,
  type PatentCaseProtocolErrorCode,
  type ProjectionIssue,
} from '../src/protocol.ts'
import { checkImmutableLinkFailure } from '../src/immutable-file.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import { strongestCommitIssue } from '../src/projection.ts'

const encoder = new TextEncoder()
const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function rootsForTest() {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-patent-case-store-workspace-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-patent-case-store-device-'))
  roots.push(workspace, deviceRoot)
  return { workspace, deviceRoot, store: new LocalCasePackageStore(workspace, deviceRoot) }
}

const producer = {
  kind: 'service',
  id: 'patent-case',
  version: '0.3.0',
  actorName: '测试用户',
  actorId: 'actor_11111111111111111111111111111111',
  deviceId: 'device_22222222222222222222222222222222',
} as const

function record<B extends Record<string, unknown>>(kind: string, body: B) {
  return { schemaVersion: 1, kind, createdAt: '2026-12-20T00:00:00.000Z', producer, body }
}

let operationSequence = 0
function operationId() {
  operationSequence += 1
  return `operation_${operationSequence.toString(16).padStart(32, '0')}`
}

function bootstrap(matterId = 'matter_11111111111111111111111111111111') {
  return record('case.bootstrap', {
    matterId,
    source: { kind: 'new' },
    operationId: operationId(),
  })
}

function resource() {
  return record('case.resource', {
    resourceId: 'resource_11111111111111111111111111111111',
    scope: 'shared',
    domainType: 'patent-writing',
    operationId: operationId(),
  })
}

function revision(snapshotDigest: string) {
  return record('case.revision', {
    revisionId: 'revision_11111111111111111111111111111111',
    resourceId: 'resource_11111111111111111111111111111111',
    parentRevisionIds: [],
    snapshotDigest,
    mediaType: 'text/plain',
    byteLength: 6,
    domainRecordIds: [],
  })
}

function commit(snapshotDigest: string) {
  return record('case.commit', {
    operationId: operationId(),
    parentCommitIds: [],
    revisions: [{ resourceId: 'resource_11111111111111111111111111111111', revisionId: 'revision_11111111111111111111111111111111' }],
    recordRefs: [canonicalDigest(revision(snapshotDigest))],
    restrictionGeneration: 0,
  })
}

async function listFiles(directory: string): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...await listFiles(path))
    else result.push(path)
  }
  return result
}

const otherMatterId = brandString<MatterId>('matter_22222222222222222222222222222222')

async function initializePackage(store: LocalCasePackageStore, bootstrapRecord: ReturnType<typeof bootstrap>) {
  const pkg = store.open(bootstrapRecord.body.matterId as MatterId)
  await pkg.putRecord(bootstrapRecord)
  return pkg
}

function projectionIssue(code: PatentCaseProtocolErrorCode): ProjectionIssue {
  return { code, message: code, ref: 'test' }
}

describe('immutable local case package', () => {
  it('publishes content and records without replacement and keeps objects per matter', async () => {
    const { store, deviceRoot } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap())
    const bytes = encoder.encode('claims')
    const digest = contentDigest(bytes)
    expect(await pkg.putObject(bytes)).toEqual({ status: 'written', digest })
    expect(await pkg.putObject(bytes)).toEqual({ status: 'existing', digest })
    const objectPath = join(pkg.root, 'objects', 'sha256', digest.slice(7, 9), digest.slice(9))
    expect(await readFile(objectPath)).toEqual(Buffer.from(bytes))

    const resourceRecord = resource()
    expect(await pkg.putRecord(resourceRecord)).toEqual({
      status: 'written', digest: canonicalDigest(resourceRecord),
    })
    expect(await pkg.putRecord(resourceRecord)).toEqual({
      status: 'existing', digest: canonicalDigest(resourceRecord),
    })
    await expect(pkg.putRecord(commit(digest))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(pkg.putRecord(bootstrap(otherMatterId))).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const second = await initializePackage(store, bootstrap(otherMatterId))
    expect(await second.putObject(bytes)).toEqual({ status: 'written', digest })
    const files = await listFiles(pkg.root)
    expect(files.every(file => !file.endsWith('.tmp'))).toBe(true)
    expect(await readdir(join(deviceRoot, 'staging', 'patent-case'))).toEqual([])

    await writeFile(objectPath, 'claimz')
    await expect(pkg.putObject(bytes)).rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })
    expect(await readFile(objectPath, 'utf8')).toBe('claimz')
    await writeFile(objectPath, 'short')
    await expect(pkg.putObject(bytes)).rejects.toMatchObject({ code: 'CONTENT_CORRUPT' })

    const resourcePath = join(pkg.root, 'records', 'case.resource', `${canonicalDigest(resourceRecord).slice(7)}.json`)
    await writeFile(resourcePath, '{}')
    await expect(pkg.putRecord(resourceRecord)).rejects.toMatchObject({ code: 'DIGEST_MISMATCH' })
  })

  it('blocks corrupted content until a verified re-fetch replaces the local object', async () => {
    const { store } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap())
    const bytes = encoder.encode('claims')
    const digest = contentDigest(bytes)
    await pkg.putObject(bytes)
    await pkg.putRecord(resource())
    await pkg.putRecord(revision(digest))
    await pkg.publishCommit(commit(digest))

    const before = await pkg.readProjection()
    expect(before.commits[0]?.status).toBe('ready')
    expect(before.contents.find(item => item.digest === digest)?.status).toBe('available')

    const objectPath = join(pkg.root, 'objects', 'sha256', digest.slice(7, 9), digest.slice(9))
    await writeFile(objectPath, 'damaged')
    const corrupt = await pkg.readProjection()
    expect(corrupt.commits[0]?.status).toBe('blocked')
    expect(corrupt.contents.find(item => item.digest === digest)?.status).toBe('corrupt')

    // Simulate the storage provider re-fetching the immutable object from another verified copy.
    await rm(objectPath)
    expect(await pkg.putObject(bytes)).toEqual({ status: 'written', digest })
    const repaired = await pkg.readProjection()
    expect(repaired.commits[0]?.status).toBe('ready')
    expect(repaired.contents.find(item => item.digest === digest)?.status).toBe('available')
  })

  it('lists real matter package directories in stable order and ignores non-directories', async () => {
    const { workspace, deviceRoot, store } = await rootsForTest()
    expect(await store.listMatterIds()).toEqual([])
    await initializePackage(store, bootstrap())
    const earlier = brandString<MatterId>('matter_00000000000000000000000000000001')
    await initializePackage(store, bootstrap(earlier))
    const packagesRoot = join(workspace, '_patent-case', 'packages')
    await writeFile(join(packagesRoot, 'matter_33333333333333333333333333333333'), 'file')
    await mkdir(join(packagesRoot, 'not-a-matter'))
    await symlink(
      join(packagesRoot, 'matter_11111111111111111111111111111111'),
      join(packagesRoot, 'matter_44444444444444444444444444444444'),
    )
    expect(await store.listMatterIds()).toEqual([earlier, brandString<MatterId>('matter_11111111111111111111111111111111')])

    const brokenWorkspace = await mkdtemp(join(tmpdir(), 'dsh-patent-case-broken-store-'))
    roots.push(brokenWorkspace)
    await mkdir(join(brokenWorkspace, '_patent-case'))
    await writeFile(join(brokenWorkspace, '_patent-case', 'packages'), 'not a directory')
    await expect(new LocalCasePackageStore(brokenWorkspace, deviceRoot).listMatterIds()).rejects.toThrow()
  })

  it('publishes a commit last, blocks incomplete commits and rebuilds projection from package files', async () => {
    const { store } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap())
    const bytes = encoder.encode('claims')
    const digest = contentDigest(bytes)
    await expect(pkg.publishCommit(resource())).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(pkg.publishCommit(commit(digest))).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await pkg.putRecord(resource())
    await pkg.putRecord(revision(digest))
    await writeFile(join(pkg.root, 'records', 'case.resource', 'not-a-digest.json'), '{}')
    const commitRecord = commit(digest)
    const commitDigest = canonicalDigest(commitRecord)
    const commitPath = join(pkg.root, 'commits', `${commitDigest.slice(7)}.json`)
    await expect(pkg.publishCommit(commitRecord)).rejects.toMatchObject({ code: 'CONTENT_WAITING' })
    const commitsRoot = join(pkg.root, 'commits')
    expect((await listFiles(pkg.root)).some(file => file.startsWith(commitsRoot))).toBe(false)

    await pkg.putObject(bytes)
    expect(await pkg.publishCommit(commitRecord)).toEqual({ status: 'written', digest: commitDigest })
    expect(parseCaseJson(await readFile(commitPath, 'utf8'))).toMatchObject({ kind: 'case.commit' })
    expect(await pkg.publishCommit(commitRecord)).toEqual({ status: 'existing', digest: commitDigest })
    const projection = await pkg.readProjection()
    expect(projection.commits).toEqual([{ recordId: commitDigest, status: 'ready', issues: [] }])
    expect(projection.resources[0]?.heads).toHaveLength(1)

    const snapshot = await pkg.read()
    expect(snapshot.contents).toEqual([{ digest, bytes: Buffer.from(bytes) }])
    await writeFile(commitPath, '{"kind":"case.commit"}')
    await expect(pkg.publishCommit(commitRecord)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    const damaged = await pkg.readProjection()
    expect(damaged.commits).toEqual([])
    expect(damaged.records.some(record => record.status === 'invalid' && record.code === 'DIGEST_MISMATCH')).toBe(true)
  })

  it('requires a valid package bootstrap before commit publication and reports missing packages', async () => {
    const { store } = await rootsForTest()
    const uninitialized = store.open(otherMatterId)
    await uninitialized.putRecord(resource())
    await expect(uninitialized.publishCommit(commit(contentDigest(encoder.encode('claims')))))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const missing = store.open(brandString<MatterId>('matter_33333333333333333333333333333333'))
    await expect(missing.read()).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    const damagedBootstrap = store.open(brandString<MatterId>('matter_55555555555555555555555555555555'))
    await mkdir(join(damagedBootstrap.root, 'bootstrap'), { recursive: true })
    await writeFile(join(damagedBootstrap.root, 'bootstrap', 'not-json.json'), '{}')
    await expect(damagedBootstrap.publishCommit(commit(contentDigest(encoder.encode('claims')))))
      .rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    expect(() => store.open('not-a-matter' as MatterId)).toThrow(/MatterId/)

    const { store: brokenStore, workspace } = await rootsForTest()
    const brokenPath = join(workspace, '_patent-case', 'packages', otherMatterId)
    await mkdir(join(workspace, '_patent-case', 'packages'), { recursive: true })
    await writeFile(brokenPath, 'not a directory')
    await expect(brokenStore.open(otherMatterId).read()).rejects.toThrow(/ENOTDIR|not a directory/u)

    const unreadableStore = await rootsForTest()
    const broken = await initializePackage(
      unreadableStore.store,
      bootstrap('matter_44444444444444444444444444444444'),
    )
    await writeFile(join(broken.root, 'commits'), 'not a directory')
    expect((await broken.read()).unexpectedEntries).toContain('commits')
  })

  it('serializes concurrent identical publications and reports unexpected package entries', async () => {
    const { store } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap())
    const bytes = encoder.encode('concurrent')
    const results = await Promise.all([pkg.putObject(bytes), pkg.putObject(bytes)])
    expect(results.map(item => item.status).sort()).toEqual(['existing', 'written'])
    await pkg.putObject(encoder.encode('second-object'))

    await writeFile(join(pkg.root, 'unexpected.txt'), 'not a package file')
    await mkdir(join(pkg.root, 'objects', 'unknown'), { recursive: true })
    await mkdir(join(pkg.root, 'objects', 'sha256', 'zz'), { recursive: true })
    await mkdir(join(pkg.root, 'objects', 'sha256', 'aa'), { recursive: true })
    await writeFile(join(pkg.root, 'objects', 'sha256', 'aa', 'not-an-object'), 'bad')
    await mkdir(join(pkg.root, 'records', 'case.resource'), { recursive: true })
    await writeFile(join(pkg.root, 'records', 'case.resource', 'not-a-digest.json'), '{}')
    await writeFile(join(pkg.root, 'records', 'case.resource', 'extra.txt'), 'bad')
    await writeFile(join(pkg.root, 'records', 'stray.txt'), 'bad')
    const snapshot = await pkg.read()
    expect(snapshot.unexpectedEntries).toEqual(expect.arrayContaining([
      'unexpected.txt',
      'objects/unknown',
      'objects/sha256/zz',
      'objects/sha256/aa/not-an-object',
      'records/stray.txt',
      'records/case.resource/extra.txt',
    ]))
    expect(snapshot.records.some(item => item.id === 'not-a-digest')).toBe(true)
    await expect(pkg.publishCommit(commit(contentDigest(encoder.encode('claims')))))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('copies caller object bytes before synchronous mutation', async () => {
    const { store } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap())
    const bytes = encoder.encode('claims')
    const expected = contentDigest(bytes)
    const pending = pkg.putObject(bytes)
    bytes[0] = 0x58
    const result = await pending
    expect(result).toEqual({ status: 'written', digest: expected })
    const hex = result.digest.slice('sha256:'.length)
    const stored = await readFile(join(pkg.root, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2)))
    expect(contentDigest(stored)).toBe(result.digest)
    expect(stored.toString('utf8')).toBe('claims')
  })

  it.skipIf(process.platform === 'win32')('does not follow symlinked package directories outside the package', async () => {
    const { workspace, store } = await rootsForTest()
    const pkg = store.open(brandString<MatterId>('matter_66666666666666666666666666666666'))
    const bytes = encoder.encode('outside-object')
    const digest = contentDigest(bytes)
    const outsideBootstrap = join(workspace, 'outside-bootstrap')
    const outsideCommits = join(workspace, 'outside-commits')
    const outsideRecords = join(workspace, 'outside-records')
    const outsideObjects = join(workspace, 'outside-objects')
    await mkdir(outsideBootstrap, { recursive: true })
    await mkdir(outsideCommits, { recursive: true })
    await mkdir(join(outsideRecords, 'case.resource'), { recursive: true })
    await mkdir(join(outsideObjects, 'sha256', digest.slice(7, 9)), { recursive: true })
    await writeFile(join(outsideBootstrap, 'leak.json'), '{}')
    await writeFile(join(outsideCommits, 'leak.json'), '{}')
    await writeFile(join(outsideRecords, 'case.resource', 'leak.json'), '{}')
    const hex = digest.slice('sha256:'.length)
    await writeFile(join(outsideObjects, 'sha256', hex.slice(0, 2), hex.slice(2)), bytes)
    await mkdir(pkg.root, { recursive: true })
    await symlink(outsideBootstrap, join(pkg.root, 'bootstrap'), 'dir')
    await symlink(outsideCommits, join(pkg.root, 'commits'), 'dir')
    await symlink(outsideRecords, join(pkg.root, 'records'), 'dir')
    await symlink(outsideObjects, join(pkg.root, 'objects'), 'dir')

    const snapshot = await pkg.read()
    expect(snapshot.records).toEqual([])
    expect(snapshot.contents).toEqual([])
    expect(snapshot.unexpectedEntries).toEqual(['bootstrap', 'commits', 'objects', 'records'])
    await expect(pkg.publishCommit(commit(digest))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it.skipIf(process.platform === 'win32')('rejects symlinks at package ancestors before reading or writing', async () => {
    const matterId = brandString<MatterId>('matter_88888888888888888888888888888888')
    const cases = [
      { segments: ['_patent-case'], list: true },
      { segments: ['_patent-case', 'packages'], list: true },
      { segments: ['_patent-case', 'packages', matterId], list: false },
    ] as const
    for (const scenario of cases) {
      const { workspace, deviceRoot } = await rootsForTest()
      const outside = await mkdtemp(join(tmpdir(), 'dsh-patent-case-store-outside-'))
      roots.push(outside)
      const parent = join(workspace, ...scenario.segments.slice(0, -1))
      await mkdir(parent, { recursive: true })
      await symlink(outside, join(workspace, ...scenario.segments), 'dir')
      const store = new LocalCasePackageStore(workspace, deviceRoot)
      if (scenario.list) await expect(store.listMatterIds()).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      const pkg = store.open(matterId)
      await expect(pkg.read()).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      await expect(pkg.putRecord(bootstrap(matterId))).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
      expect(await readdir(outside)).toEqual([])
    }
  })

  it('rejects an active record stored under the directory of another record kind', async () => {
    const { store } = await rootsForTest()
    const matterId = brandString<MatterId>('matter_99999999999999999999999999999999')
    const pkg = await initializePackage(store, bootstrap(matterId))
    const written = await pkg.putRecord({ ...resource(), body: { ...resource().body, operationId: operationId() } })
    const kind = 'case.resource'
    const source = join(pkg.root, 'records', kind, `${written.digest.slice('sha256:'.length)}.json`)
    const targetDirectory = join(pkg.root, 'records', 'case.bootstrap')
    await mkdir(targetDirectory, { recursive: true })
    await rename(source, join(targetDirectory, `${written.digest.slice('sha256:'.length)}.json`))
    await expect(pkg.readProjection()).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('turns a cross-filesystem link failure into a typed service error', () => {
    const existing = Object.assign(new Error('target exists'), { code: 'EEXIST' })
    expect(() => { checkImmutableLinkFailure(existing, 'staging', 'target') }).not.toThrow()
    const crossDevice = Object.assign(new Error('cross device'), { code: 'EXDEV' })
    expect(() => { checkImmutableLinkFailure(crossDevice, 'staging', 'target') })
      .toThrow(expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }))
    const unexpected = Object.assign(new Error('unexpected link failure'), { code: 'EACCES' })
    expect(() => { checkImmutableLinkFailure(unexpected, 'staging', 'target') }).toThrow(unexpected)
  })

  it('treats empty object directories as empty and propagates unreadable package directories', async () => {
    const { store } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap('matter_77777777777777777777777777777777'))
    await mkdir(join(pkg.root, 'objects'), { recursive: true })
    expect((await pkg.read()).contents).toEqual([])
    await writeFile(join(pkg.root, 'objects', 'sha256'), 'not a directory')
    expect((await pkg.read()).unexpectedEntries).toContain('objects/sha256')
    if (process.platform !== 'win32') {
      const records = join(pkg.root, 'records')
      await mkdir(records)
      await chmod(records, 0o000)
      await expect(pkg.read()).rejects.toThrow(/EACCES|permission denied/u)
      await chmod(records, 0o700)
    }
  })

  it('selects the strongest commit issue and rejects mixed invalid commits as invalid', async () => {
    const recordId = brandString<Digest>(`sha256:${'a'.repeat(64)}`)
    const waiting = projectionIssue('REFERENCE_MISSING')
    const invalid = projectionIssue('RECORD_INVALID')
    expect(strongestCommitIssue({ recordId, status: 'invalid', issues: [waiting, invalid] })).toEqual(invalid)
    expect(strongestCommitIssue({ recordId, status: 'invalid', issues: [invalid, waiting] })).toEqual(invalid)

    const { store } = await rootsForTest()
    const pkg = await initializePackage(store, bootstrap())
    const invalidRecordId = 'f'.repeat(64)
    await mkdir(join(pkg.root, 'records', 'case.resource'), { recursive: true })
    await writeFile(join(pkg.root, 'records', 'case.resource', `${invalidRecordId}.json`), 'not-json')
    const missingParent = `sha256:${'e'.repeat(64)}`
    const mixedCommit = record('case.commit', {
      operationId: operationId(),
      parentCommitIds: [missingParent],
      revisions: [],
      recordRefs: [`sha256:${invalidRecordId}`],
      restrictionGeneration: 0,
    })
    await expect(pkg.publishCommit(mixedCommit)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })
})
