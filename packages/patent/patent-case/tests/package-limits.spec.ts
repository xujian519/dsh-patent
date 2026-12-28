import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { DEFAULT_CASE_PACKAGE_LIMITS, resolvePatentCaseConfig } from '../src/config.ts'
import { activateVerifiedCasePackageUnderLock } from '../src/case-activation.ts'
import { LocalCasePackageStore } from '../src/local-case-store.ts'
import { LocalWorkspaceAnchorStore } from '../src/workspace-anchor.ts'
import type { CasePackageLimits } from '../src/config.ts'
import type { MatterId } from '../src/protocol.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')

async function tempRoots(): Promise<{ workspace: string; deviceRoot: string }> {
  const workspace = await mkdtemp(join(tmpdir(), 'dsh-case-limits-ws-'))
  const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-limits-device-'))
  roots.push(workspace, deviceRoot)
  return { workspace, deviceRoot }
}

function limits(overrides: Partial<CasePackageLimits> = {}): CasePackageLimits {
  return { ...DEFAULT_CASE_PACKAGE_LIMITS, ...overrides }
}

function bootstrapRecord(): unknown {
  return {
    schemaVersion: 1,
    kind: 'case.bootstrap',
    createdAt: '2026-12-20T00:00:00.000Z',
    producer: { kind: 'service', id: 'patent-case', version: '0.4.0', actorName: 'T', actorId: 'actor_11111111111111111111111111111111', deviceId: 'device_22222222222222222222222222222222' },
    body: { matterId, source: { kind: 'new' }, operationId: 'operation_11111111111111111111111111111111' },
  }
}

describe('patent-case package limits', () => {
  it('resolves explicit budget config and rejects non-positive values', () => {
    const resolved = resolvePatentCaseConfig({
      workspaces: [],
      maxObjectBytes: 11,
      maxRecordBytes: 12,
      maxSnapshotBytes: 13,
      maxSnapshotEntries: 14,
    })
    expect(resolved).toMatchObject({
      maxObjectBytes: 11,
      maxRecordBytes: 12,
      maxSnapshotBytes: 13,
      maxSnapshotEntries: 14,
    })
    expect(resolvePatentCaseConfig({ workspaces: [] })).toMatchObject(DEFAULT_CASE_PACKAGE_LIMITS)
    for (const key of ['maxObjectBytes', 'maxRecordBytes', 'maxSnapshotBytes', 'maxSnapshotEntries'] as const) {
      for (const bad of [0, -1, 1.5]) {
        expect(() => resolvePatentCaseConfig({ workspaces: [], [key]: bad })).toThrow(/正整数/)
      }
    }
  })

  it('rejects oversized objects and records before publishing or copying', async () => {
    const { workspace, deviceRoot } = await tempRoots()
    const pkg = new LocalCasePackageStore(workspace, deviceRoot, undefined, limits({
      maxObjectBytes: 8,
      maxRecordBytes: 60,
    })).open(matterId)
    await expect(pkg.putObject(new Uint8Array(9))).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    expect(await pkg.putObject(new Uint8Array(8))).toMatchObject({ status: 'written' })

    const record = bootstrapRecord()
    await expect(pkg.putRecord(record)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects an individual file, total snapshot bytes, and entry count over budget', async () => {
    const { workspace, deviceRoot } = await tempRoots()
    const root = join(workspace, '_patent-case', 'packages', matterId)
    await mkdir(join(root, 'records', 'case.note'), { recursive: true })
    await mkdir(join(root, 'objects', 'sha256', 'aa'), { recursive: true })
    await writeFile(join(root, 'records', 'case.note', 'one.json'), '1234567890')
    await writeFile(join(root, 'objects', 'sha256', 'aa', 'a'.repeat(62)), '1234567890')

    const recordLimited = new LocalCasePackageStore(workspace, deviceRoot, undefined, limits({
      maxRecordBytes: 5,
      maxObjectBytes: 100,
      maxSnapshotBytes: 100,
      maxSnapshotEntries: 100,
    })).open(matterId)
    await expect(recordLimited.read()).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const objectLimited = new LocalCasePackageStore(workspace, deviceRoot, undefined, limits({
      maxRecordBytes: 100,
      maxObjectBytes: 5,
      maxSnapshotBytes: 100,
      maxSnapshotEntries: 100,
    })).open(matterId)
    await expect(objectLimited.read()).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const totalLimited = new LocalCasePackageStore(workspace, deviceRoot, undefined, limits({
      maxRecordBytes: 100,
      maxObjectBytes: 100,
      maxSnapshotBytes: 15,
      maxSnapshotEntries: 100,
    })).open(matterId)
    await expect(totalLimited.read()).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const entriesLimited = new LocalCasePackageStore(workspace, deviceRoot, undefined, limits({
      maxRecordBytes: 100,
      maxObjectBytes: 100,
      maxSnapshotBytes: 100,
      maxSnapshotEntries: 3,
    })).open(matterId)
    await expect(entriesLimited.read()).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects a non-file occupied object target before reading its bytes', async () => {
    const { workspace, deviceRoot } = await tempRoots()
    const bytes = new Uint8Array(0)
    const digest = (await import('@deepseek-ai/dsh-patent-case/protocol')).contentDigest(bytes)
    const hex = digest.slice('sha256:'.length)
    const objectPath = join(workspace, '_patent-case', 'packages', matterId, 'objects', 'sha256', hex.slice(0, 2), hex.slice(2))
    await mkdir(objectPath, { recursive: true })
    const pkg = new LocalCasePackageStore(workspace, deviceRoot, undefined, limits({ maxObjectBytes: 10 })).open(matterId)
    await expect(pkg.putObject(bytes)).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('rejects files whose adapter returns bytes over budget after an ignored maxBytes hint', async () => {
    const { workspace, deviceRoot } = await tempRoots()
    const bytes = new TextEncoder().encode('oversized')
    const files = {
      async readFile() {
        return bytes
      },
      async readDirectory(path: string) {
        if (path.endsWith(matterId)) return [{ name: 'objects', kind: 'directory' as const }]
        if (path.endsWith('/objects')) return [{ name: 'sha256', kind: 'directory' as const }]
        if (path.endsWith('/sha256')) return [{ name: 'aa', kind: 'directory' as const }]
        if (path.endsWith('/aa')) return [{ name: 'a'.repeat(62), kind: 'file' as const }]
        return []
      },
      async inspectPath() {
        return 'file' as const
      },
      async publishImmutableFile() {
        return true
      },
    }
    const objectPkg = new LocalCasePackageStore(workspace, deviceRoot, files, limits({
      maxObjectBytes: 4,
      maxRecordBytes: 100,
      maxSnapshotBytes: 1_000,
      maxSnapshotEntries: 10,
    })).open(matterId)
    await expect(objectPkg.read()).rejects.toMatchObject({ code: 'RECORD_INVALID' })

    const recordFiles = {
      ...files,
      async readDirectory(path: string) {
        if (path.endsWith(matterId)) return [{ name: 'records', kind: 'directory' as const }]
        if (path.endsWith('/records')) return [{ name: 'case.note', kind: 'directory' as const }]
        if (path.endsWith('/case.note')) return [{ name: 'one.json', kind: 'file' as const }]
        return []
      },
    }
    const recordPkg = new LocalCasePackageStore(workspace, deviceRoot, recordFiles, limits({
      maxObjectBytes: 100,
      maxRecordBytes: 4,
      maxSnapshotBytes: 1_000,
      maxSnapshotEntries: 10,
    })).open(matterId)
    await expect(recordPkg.read()).rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })

  it('passes the per-file budget to the filesystem adapter when reading an existing object', async () => {
    const { workspace, deviceRoot } = await tempRoots()
    const calls: Array<{ path: string; maxBytes: number | undefined }> = []
    const files = {
      async readFile(path: string, maxBytes?: number) {
        calls.push({ path, maxBytes })
        return new Uint8Array(0)
      },
      async readDirectory() {
        return []
      },
      async inspectPath() {
        return 'file' as const
      },
      async publishImmutableFile() {
        return false
      },
    }
    const config = limits({ maxObjectBytes: 21, maxRecordBytes: 22, maxSnapshotBytes: 23, maxSnapshotEntries: 24 })
    const pkg = new LocalCasePackageStore(workspace, deviceRoot, files, config).open(matterId)
    await expect(pkg.putObject(new Uint8Array(0))).resolves.toMatchObject({ status: 'existing' })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.maxBytes).toBe(21)
  })
})

describe('patent-case activation limits fallback', () => {
  it('defaults limits when activation dependencies omit them', async () => {
    const { workspace, deviceRoot } = await tempRoots()
    const anchors = new LocalWorkspaceAnchorStore(deviceRoot)
    const verified = {
      manifest: { matterId, sourceDigest: 'sha256:' + 'a'.repeat(64), files: [] },
      sourceDigest: 'sha256:' + 'a'.repeat(64),
      snapshot: { matterId, records: [], contents: [], files: [], unexpectedEntries: [] },
      files: [],
    } as never
    await expect(
      activateVerifiedCasePackageUnderLock(verified, workspace, { deviceRoot, anchors }, 'report'),
    ).rejects.toThrow()
  })
})
