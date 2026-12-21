import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { PatentCaseProtocolError } from '../src/error.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import { canonicalDigest, contentDigest } from '../src/protocol.ts'
import type {
  DarwinFileCoordinator,
  DarwinResourceFacts,
} from '../src/macos-foundation.ts'
import type { MatterId } from '../src/types.ts'

const fake = vi.hoisted(() => ({
  coordinator: undefined as DarwinFileCoordinator | undefined,
  createCalls: 0,
}))

vi.mock('../src/macos-foundation.ts', () => ({
  createMacOsFoundationCoordinator: async () => {
    fake.createCalls += 1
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
  readPath: ((path: string) => string) | undefined
  createPath: ((path: string) => string) | undefined
  readError: unknown
  resourceFacts: DarwinResourceFacts = LOCAL_FACTS
  readonly conflictVersions = new Map<string, readonly string[] | null>()
  readonly resourceFactsByPath = new Map<string, DarwinResourceFacts>()
  readonly inspected: string[] = []
  readonly conflictListings: string[] = []
  readonly requested: string[] = []

  coordinateRead<T>(path: string, action: (coordinatedPath: string) => T): T {
    if (this.readError !== undefined) throw this.readError
    return action(this.readPath?.(path) ?? path)
  }

  coordinateCreate<T>(path: string, action: (coordinatedPath: string) => T): T {
    return action(this.createPath?.(path) ?? path)
  }

  inspectResource(path: string): DarwinResourceFacts {
    this.inspected.push(path)
    return this.resourceFactsByPath.get(path) ?? this.resourceFacts
  }

  listConflictVersions(path: string): readonly string[] | null {
    this.conflictListings.push(path)
    return this.conflictVersions.has(path) ? this.conflictVersions.get(path) ?? null : []
  }

  requestDownload(path: string): void {
    this.requested.push(path)
  }
}

const roots: string[] = []
let coordinator: FakeCoordinator

beforeEach(async () => {
  coordinator = new FakeCoordinator()
  fake.coordinator = coordinator
  fake.createCalls = 0
  roots.splice(0)
})

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function root(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-macos-icloud-'))
  roots.push(directory)
  return directory
}

const matter = 'matter_11111111111111111111111111111111'

describe('macOS iCloud file system', () => {
  it('rejects other platforms and unusable roots before granting access', async () => {
    expect(() => new MacOsIcloudFileSystem('/tmp', 'linux')).toThrow(PatentCaseProtocolError)
    expect(() => new MacOsIcloudFileSystem('/tmp', 'linux')).toThrow(/macOS/)

    const missing = join(tmpdir(), `dsh-macos-missing-${Date.now()}`, 'root')
    expect(() => new MacOsIcloudFileSystem(missing, 'darwin')).toThrow(/不存在/)

    const directory = await root()
    const file = join(directory, 'file')
    await writeFile(file, 'x')
    expect(() => new MacOsIcloudFileSystem(file, 'darwin')).toThrow(/必须是目录/)
    expect(() => new MacOsIcloudFileSystem(join(file, 'child'), 'darwin')).toThrow(/无法访问/)
  })

  it('coordinates reads and preserves entry kinds and missing-path semantics', async () => {
    const directory = await root()
    const nested = join(directory, 'nested')
    const file = join(directory, 'file.txt')
    const link = join(directory, 'link')
    await mkdir(nested)
    await writeFile(file, 'synthetic')
    await symlink(file, link)
    await symlink(join(directory, 'loop-b'), join(directory, 'loop-a'))
    await symlink(join(directory, 'loop-a'), join(directory, 'loop-b'))
    const files = new MacOsIcloudFileSystem(directory, 'darwin')

    expect(new TextDecoder().decode(await files.readFile(file))).toBe('synthetic')
    expect([...await files.readDirectory(directory)].sort((left, right) => left.name.localeCompare(right.name))).toEqual([
      { name: 'file.txt', kind: 'file' },
      { name: 'link', kind: 'other' },
      { name: 'loop-a', kind: 'other' },
      { name: 'loop-b', kind: 'other' },
      { name: 'nested', kind: 'directory' },
    ])
    expect(await files.inspectPath(file)).toBe('file')
    expect(await files.inspectPath(nested)).toBe('directory')
    expect(await files.inspectPath(link)).toBe('other')
    expect(await files.inspectPath(join(directory, 'absent'))).toBe('missing')
    await expect(files.readFile(join(directory, 'absent'))).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(files.readDirectory(join(directory, 'absent'))).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(files.readFile(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    await expect(files.readFile(join(directory, 'loop-a', 'child'))).rejects.toMatchObject({ code: 'ELOOP' })
    await expect(files.readFile(nested)).rejects.toMatchObject({ code: 'EISDIR' })
    await expect(files.readFile(link)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(files.readDirectory(link)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(files.inspectTransfer(link)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(files.inspectTransfer(join(directory, 'absent'))).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(files.inspectPath(join(file, 'child'))).rejects.toMatchObject({ code: 'ENOTDIR' })

    coordinator.readError = new PatentCaseProtocolError('REFERENCE_MISSING', 'missing')
    expect(await files.inspectPath(join(directory, 'not-present-in-provider'))).toBe('missing')
    coordinator.readError = new Error('provider failure')
    await expect(files.inspectPath(file)).rejects.toThrow('provider failure')
  })

  it('revalidates paths returned by the native coordinator', async () => {
    const directory = await root()
    const outside = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'synthetic')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.readPath = () => join(outside, 'escaped.txt')
    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    coordinator.readPath = undefined
    const packageDirectory = join(directory, '_patent-case', 'packages', matter)
    coordinator.createPath = () => join(outside, '_patent-case', 'packages', matter, 'object')
    await expect(files.publishImmutableFile(join(packageDirectory, 'object'), 'x', await root()))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
  })

  it('rejects device-local and escaped paths while allowing workspace and package files', async () => {
    const directory = await root()
    const outside = await root()
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    await expect(files.readDirectory(outside)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    for (const denied of ['_patent-case', '_patent-case/restores/x', '_patent-case/exchanges/x', '_PATENT-CASE/packages/x']) {
      await expect(files.readDirectory(join(directory, denied))).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    }
    await mkdir(join(directory, '_patent-case', 'packages'), { recursive: true })
    expect(await files.readDirectory(join(directory, '_patent-case', 'packages'))).toEqual([])
    expect(await files.readDirectory(directory)).toEqual([{ name: '_patent-case', kind: 'directory' }])
  })

  it('publishes immutable package files through coordination and rejects unsafe staging or destinations', async () => {
    const directory = await root()
    const staging = await root()
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    const object = join(directory, '_patent-case', 'packages', matter, 'objects', 'object')

    await expect(files.publishImmutableFile(object, 'bytes', directory)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(files.publishImmutableFile(join(directory, 'ordinary.txt'), 'bytes', staging))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(files.publishImmutableFile(join(directory, '_patent-case', 'packages'), 'bytes', staging))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await expect(files.publishImmutableFile(join(directory, '_patent-case', 'packages', 'bad', 'object'), 'bytes', staging))
      .rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    expect(await files.publishImmutableFile(object, 'bytes', staging)).toBe(true)
    expect(await files.publishImmutableFile(object, 'bytes', staging)).toBe(false)
    expect(await readFile(object, 'utf8')).toBe('bytes')
  })

  it('refuses to read an item while the provider reports unresolved conflicts', async () => {
    const directory = await root()
    const records = join(directory, '_patent-case', 'packages', matter, 'records')
    const path = join(records, 'draft.json')
    await mkdir(records, { recursive: true })
    await writeFile(path, 'current copy')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      hasUnresolvedConflicts: true,
    }
    await expect(files.readFile(path)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.resourceFacts = { ...coordinator.resourceFacts, hasUnresolvedConflicts: false }
    expect(new TextDecoder().decode(await files.readFile(path))).toBe('current copy')
  })

  it('refuses ubiquitous items whose conflict state is unknown', async () => {
    const directory = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'current copy')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      hasUnresolvedConflicts: null,
    }
    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('enumerates provider-reported copies and system versions, then reads only live conflict sources', async () => {
    const directory = await root()
    const system = await root()
    const canonicalDirectory = await realpath(directory)
    const original = join(canonicalDirectory, 'draft.md')
    const workspaceCopy = join(canonicalDirectory, 'draft conflict.md')
    const versionPath = join(system, 'version-a')
    await writeFile(original, 'current')
    await writeFile(workspaceCopy, 'workspace copy')
    await writeFile(versionPath, 'system version')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      hasUnresolvedConflicts: true,
    }
    coordinator.resourceFactsByPath.set(workspaceCopy, {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      hasUnresolvedConflicts: false,
    })
    await expect(files.readFileConflict({ kind: 'workspace-relative', relativePath: 'draft conflict.md' }))
      .rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, [workspaceCopy, versionPath, versionPath])

    const observations = await files.listFileConflicts(['draft.md', '_matter-log.md', 'missing.md'])
    expect(observations).toHaveLength(3)
    expect(observations[0]).toEqual({
      originalRelativePath: 'draft.md',
      observed: { kind: 'workspace-relative', relativePath: 'draft conflict.md' },
    })
    expect(observations[1]?.observed).toEqual(observations[2]?.observed)
    const providerSource = observations[1]?.observed
    expect(providerSource?.kind).toBe('provider-version')
    if (providerSource?.kind !== 'provider-version') throw new Error('expected provider version')
    expect(providerSource.versionId).toMatch(/^[0-9a-f]{64}$/)
    expect(new TextDecoder().decode(await files.readFileConflict(observations[0]!.observed)))
      .toBe('workspace copy')
    const versionSource = observations[1]!.observed
    expect(new TextDecoder().decode(await files.readFileConflict(versionSource))).toBe('system version')

    coordinator.conflictVersions.set(original, [versionPath])
    await expect(files.readFileConflict(observations[0]!.observed)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    await files.listFileConflicts(['draft.md'])
    await expect(files.readFileConflict(observations[0]!.observed)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, [])
    await expect(files.readFileConflict(versionSource)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, null)
    await expect(files.readFileConflict(versionSource)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, [versionPath])
    await rm(versionPath)
    await expect(files.readFileConflict(versionSource)).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
  })

  it('rejects incomplete conflict listings, symlinked versions, and stale handles', async () => {
    const directory = await root()
    const system = await root()
    const original = join(await realpath(directory), 'draft.md')
    const versionPath = join(system, 'version-a')
    await writeFile(original, 'current')
    await writeFile(versionPath, 'system version')
    await symlink(versionPath, join(system, 'version-link'))
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = { ...LOCAL_FACTS, isUbiquitous: true, hasUnresolvedConflicts: true }

    coordinator.conflictVersions.set(original, [])
    await expect(files.listFileConflicts(['draft.md'])).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, null)
    await expect(files.listFileConflicts(['draft.md'])).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, [original])
    await expect(files.listFileConflicts(['draft.md'])).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.conflictVersions.set(original, ['relative-version'])
    await expect(files.listFileConflicts(['draft.md'])).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })

    coordinator.conflictVersions.set(original, [join(system, 'version-link')])
    const [linked] = await files.listFileConflicts(['draft.md'])
    await expect(files.readFileConflict(linked!.observed)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })

    coordinator.conflictVersions.set(original, [versionPath])
    const [fresh] = await files.listFileConflicts(['draft.md'])
    const replaced = new MacOsIcloudFileSystem(directory, 'darwin')
    await expect(replaced.readFileConflict(fresh!.observed)).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
  })

  it('validates requested conflict paths and reports unsupported local facts without conflicts', async () => {
    const directory = await root()
    const file = join(directory, 'draft.md')
    await writeFile(file, 'current')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    expect(await files.listFileConflicts(['draft.md', 'missing.md'])).toEqual([])
    await mkdir(join(directory, 'folder'))
    expect(await files.listFileConflicts(['folder'])).toEqual([])
    coordinator.resourceFacts = { ...LOCAL_FACTS, isUbiquitous: true, hasUnresolvedConflicts: null }
    await expect(files.listFileConflicts(['draft.md'])).rejects.toMatchObject({ code: 'WORKSPACE_CONFLICT' })
    coordinator.resourceFacts = LOCAL_FACTS
    await expect(files.listFileConflicts(['draft.md', 'draft.md'])).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(files.listFileConflicts(['../outside.md'])).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(files.listFileConflicts(['draft.md/child'])).rejects.toMatchObject({ code: 'ENOTDIR' })
    await symlink(file, join(directory, 'draft-link.md'))
    await expect(files.listFileConflicts(['draft-link.md'])).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
  })

  it('keeps the existing immutable package model when backed by coordinated files', async () => {
    const directory = await root()
    const staging = await root()
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    const store = new LocalCasePackageStore(directory, staging, files)
    const matterId = brandString<MatterId>(matter)
    expect(await store.listMatterIds()).toEqual([])
    const bootstrap = {
      schemaVersion: 1,
      kind: 'case.bootstrap',
      createdAt: '2026-12-21T00:00:00.000Z',
      producer: {
        kind: 'service',
        id: 'patent-case',
        version: '0.3.0',
        actorName: '测试用户',
        actorId: 'actor_11111111111111111111111111111111',
        deviceId: 'device_22222222222222222222222222222222',
      },
      body: {
        matterId,
        source: { kind: 'new' },
        operationId: 'operation_11111111111111111111111111111111',
      },
    }
    const pkg = store.open(matterId)
    expect(await pkg.putRecord(bootstrap)).toMatchObject({ status: 'written' })
    expect((await pkg.read()).records).toHaveLength(1)
    expect(await store.listMatterIds()).toEqual([matterId])
  })

  it('projects a not-yet-downloaded object as waiting content instead of failing the package read', async () => {
    const directory = await root()
    const staging = await root()
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    }
    const store = new LocalCasePackageStore(directory, staging, files)
    const matterId = brandString<MatterId>(matter)
    const pkg = store.open(matterId)
    const producer = {
      kind: 'service',
      id: 'patent-case',
      version: '0.3.0',
      actorName: '测试用户',
      actorId: 'actor_11111111111111111111111111111111',
      deviceId: 'device_22222222222222222222222222222222',
    } as const
    const base = { schemaVersion: 1, createdAt: '2026-12-21T00:00:00.000Z', producer }
    const resourceId = 'resource_11111111111111111111111111111111'
    const revisionId = 'revision_11111111111111111111111111111111'
    const bootstrap = {
      ...base,
      kind: 'case.bootstrap',
      body: {
        matterId,
        source: { kind: 'new' },
        operationId: 'operation_11111111111111111111111111111111',
      },
    }
    const resource = {
      ...base,
      kind: 'case.resource',
      body: {
        resourceId,
        scope: 'shared',
        domainType: 'patent-writing',
        operationId: 'operation_22222222222222222222222222222222',
      },
    }
    const bytes = new TextEncoder().encode('claims')
    const digest = contentDigest(bytes)
    const revision = {
      ...base,
      kind: 'case.revision',
      body: {
        revisionId,
        resourceId,
        parentRevisionIds: [],
        snapshotDigest: digest,
        mediaType: 'text/plain',
        byteLength: bytes.byteLength,
        domainRecordIds: [],
      },
    }
    const commit = {
      ...base,
      kind: 'case.commit',
      body: {
        operationId: 'operation_33333333333333333333333333333333',
        parentCommitIds: [],
        revisions: [{ resourceId, revisionId }],
        recordRefs: [canonicalDigest(revision)],
        restrictionGeneration: 0,
      },
    }
    await pkg.putObject(bytes)
    await pkg.putRecord(bootstrap)
    await pkg.putRecord(resource)
    await pkg.putRecord(revision)
    await pkg.publishCommit(commit)

    const objectPath = join(await realpath(pkg.root), 'objects', 'sha256', digest.slice(7, 9), digest.slice(9))
    coordinator.resourceFactsByPath.set(objectPath, {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusNotDownloaded',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    })
    const waiting = await pkg.readProjection()
    expect(waiting.commits[0]?.status).toBe('waiting')
    expect(waiting.contents.find(item => item.digest === digest)?.status).toBe('waiting')

    coordinator.resourceFactsByPath.set(objectPath, {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    })
    const ready = await pkg.readProjection()
    expect(ready.commits[0]?.status).toBe('ready')
    expect(ready.contents.find(item => item.digest === digest)?.status).toBe('available')

    const revisionPath = join(
      await realpath(pkg.root),
      'records',
      'case.revision',
      `${canonicalDigest(revision).slice(7)}.json`,
    )
    coordinator.resourceFactsByPath.set(revisionPath, {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusNotDownloaded',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    })
    const waitingRecord = await pkg.readProjection()
    expect(waitingRecord.commits[0]?.status).toBe('waiting')
    coordinator.resourceFactsByPath.set(revisionPath, {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    })

    coordinator.readPath = (path) => {
      if (path.endsWith('.json')) throw new Error('record read failed')
      return path
    }
    await expect(pkg.readProjection()).rejects.toThrow('record read failed')
    let objectReadAttempts = 0
    coordinator.readPath = (path) => {
      if (path.includes('objects') && path.endsWith(digest.slice(9))) {
        objectReadAttempts += 1
        throw new Error('object read failed')
      }
      return path
    }
    await expect(pkg.readProjection()).rejects.toThrow('object read failed')
    expect(objectReadAttempts).toBeGreaterThan(0)
  })

  it('maps every provider download status and keeps remote availability unconfirmed', async () => {
    const directory = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'synthetic')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      isDownloading: false,
      isUploaded: false,
      isUploading: false,
      hasUnresolvedConflicts: false,
    }
    expect(await files.inspectTransfer(file)).toMatchObject({
      state: 'ready-locally',
      remoteAvailability: 'unconfirmed',
      facts: { downloadStatus: 'current' },
    })
    coordinator.resourceFacts = { ...coordinator.resourceFacts, downloadStatus: 'NSURLUbiquitousItemDownloadingStatusDownloaded' }
    expect((await files.inspectTransfer(file)).facts.downloadStatus).toBe('downloaded')
    coordinator.resourceFacts = { ...coordinator.resourceFacts, downloadStatus: 'NSURLUbiquitousItemDownloadingStatusNotDownloaded' }
    expect((await files.inspectTransfer(file)).facts.downloadStatus).toBe('not-downloaded')
    coordinator.resourceFacts = { ...coordinator.resourceFacts, downloadStatus: 'future-status' }
    expect((await files.inspectTransfer(file)).facts.downloadStatus).toBe('unknown')
    coordinator.resourceFacts = { ...coordinator.resourceFacts, downloadStatus: null }
    expect((await files.inspectTransfer(file)).facts.downloadStatus).toBe('unknown')
    expect(fake.createCalls).toBe(1)
  })

  it('distinguishes already available items from accepted download requests', async () => {
    const directory = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'synthetic')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = LOCAL_FACTS
    expect((await files.requestDownload(file)).outcome).toBe('local-only')
    coordinator.resourceFacts = { ...LOCAL_FACTS, isUbiquitous: null }
    expect((await files.requestDownload(file)).outcome).toBe('unknown')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
      isDownloading: false,
    }
    expect((await files.requestDownload(file)).outcome).toBe('already-current')
    coordinator.resourceFacts = { ...coordinator.resourceFacts, isDownloading: true }
    expect((await files.requestDownload(file)).outcome).toBe('already-downloading')
    coordinator.resourceFacts = {
      ...coordinator.resourceFacts,
      isDownloading: false,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusNotDownloaded',
    }
    expect((await files.requestDownload(file)).outcome).toBe('requested')
    expect(relative(await realpath(directory), coordinator.requested[0] ?? '')).toBe('file.txt')
  })

  it('waits for on-demand download and reads only after the provider reports current content', async () => {
    const directory = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'placeholder bytes')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusNotDownloaded',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    }

    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'CONTENT_WAITING' })
    expect((await files.inspectTransfer(file)).state).toBe('waiting-for-download')
    const requested = await files.requestDownload(file)
    expect(requested).toMatchObject({
      outcome: 'requested',
      observation: {
        state: 'waiting-for-download',
        remoteAvailability: 'unconfirmed',
      },
    })
    expect(relative(await realpath(directory), coordinator.requested[0] ?? '')).toBe('file.txt')

    await writeFile(file, 'complete downloaded bytes')
    coordinator.resourceFacts = {
      ...coordinator.resourceFacts,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusCurrent',
    }
    expect(new TextDecoder().decode(await files.readFile(file))).toBe('complete downloaded bytes')
  })

  it('rejects stale downloaded content until the provider reports a current item', async () => {
    const directory = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'stale bytes')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = {
      ...LOCAL_FACTS,
      isUbiquitous: true,
      downloadStatus: 'NSURLUbiquitousItemDownloadingStatusDownloaded',
      isDownloading: false,
      hasUnresolvedConflicts: false,
    }

    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'CONTENT_WAITING' })
    expect((await files.inspectTransfer(file)).state).toBe('downloaded-stale')
    expect((await files.requestDownload(file)).outcome).toBe('requested')

    coordinator.resourceFacts = { ...coordinator.resourceFacts, isUbiquitous: null }
    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'CONTENT_WAITING' })
  })

  it('keeps local files readable after account sign-out without claiming or requesting sync', async () => {
    const directory = await root()
    const file = join(directory, 'file.txt')
    await writeFile(file, 'offline local bytes')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    coordinator.resourceFacts = LOCAL_FACTS

    expect(await files.inspectTransfer(file)).toMatchObject({
      state: 'local-only',
      remoteAvailability: 'unconfirmed',
    })
    expect((await files.requestDownload(file)).outcome).toBe('local-only')
    expect(coordinator.requested).toEqual([])
    expect(new TextDecoder().decode(await files.readFile(file))).toBe('offline local bytes')
  })

  it('leaves no published file or staged temporary when publication reports no space', async () => {
    const directory = await root()
    const staging = await root()
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    const object = join(directory, '_patent-case', 'packages', matter, 'objects', 'object')
    let creates = 0
    coordinator.createPath = (path) => {
      creates += 1
      if (creates === 2) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
      return path
    }

    await expect(files.publishImmutableFile(object, 'complete bytes', staging)).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(await files.inspectPath(object)).toBe('missing')
    expect(await readdir(staging)).toEqual([])
  })

  it('fails closed after the selected root moves or is replaced instead of recreating it', async () => {
    const parent = await root()
    const directory = join(parent, 'case-root')
    const moved = join(parent, 'moved-root')
    const staging = await root()
    await mkdir(directory)
    const file = join(directory, 'draft.md')
    await writeFile(file, 'synthetic')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')
    expect(new TextDecoder().decode(await files.readFile(file))).toBe('synthetic')

    await rename(directory, moved)
    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(files.publishImmutableFile(
      join(directory, '_patent-case', 'packages', matter, 'objects', 'object'),
      'complete bytes',
      staging,
    )).rejects.toMatchObject({ code: 'REFERENCE_MISSING' })
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readdir(moved)).toEqual(['draft.md'])

    await writeFile(directory, 'replacement file')
    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await rm(directory)
    await symlink(moved, directory)
    await expect(files.readFile(file)).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    await rm(directory)
    await mkdir(directory)
    await expect(files.publishImmutableFile(
      join(directory, '_patent-case', 'packages', matter, 'objects', 'object'),
      'complete bytes',
      staging,
    )).rejects.toMatchObject({ code: 'AUTHORIZATION_DENIED' })
    expect(await readdir(directory)).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('fails closed when the selected root becomes uninspectable', async () => {
    const parent = await root()
    const directory = join(parent, 'case-root')
    await mkdir(directory)
    await writeFile(join(directory, 'draft.md'), 'synthetic')
    const files = new MacOsIcloudFileSystem(directory, 'darwin')

    await chmod(parent, 0o000)
    try {
      await expect(files.readFile(join(directory, 'draft.md'))).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    } finally {
      await chmod(parent, 0o700)
    }
  })
})
