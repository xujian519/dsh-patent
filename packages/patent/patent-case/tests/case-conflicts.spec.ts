import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { contentDigest } from '../src/canonical-json.ts'
import { LocalCaseQuarantineStore } from '../src/case-maintenance.ts'
import {
  classifyCaseFileConflicts,
  listCasePackageAnomalies,
  normalizeCaseFileConflictPath,
  quarantineCasePackageAnomalies,
  sameCaseFileConflictSource,
  validateCaptureCaseFileConflictRequest,
  validateCaseFileConflictObservation,
} from '../src/case-conflicts.ts'
import type { CasePackageSnapshot } from '../src/local-case-store.ts'
import type { MaterializationBinding } from '../src/materialization.ts'
import type { CandidateId, MatterId, OperationId, ResourceId, RevisionId } from '../src/types.ts'

const roots: string[] = []

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const encoder = new TextEncoder()
const matterId = brandString<MatterId>('matter_11111111111111111111111111111111')
const resourceId = brandString<ResourceId>('resource_11111111111111111111111111111111')
const revisionId = brandString<RevisionId>('revision_11111111111111111111111111111111')
const operationId = brandString<OperationId>('operation_11111111111111111111111111111111')

function binding(relativePath: string, pathResource = resourceId, pathRevision = revisionId): MaterializationBinding {
  return {
    schemaVersion: 1,
    matterId,
    resourceId: pathResource,
    revisionId: pathRevision,
    snapshotDigest: contentDigest(encoder.encode('committed')),
    mediaType: 'text/markdown',
    byteLength: 9,
    workspaceRoot: '/workspace',
    relativePath,
    operationId,
    materializedAt: '2026-12-21T00:00:00.000Z',
  }
}

function snapshot(relativePath: string, bytes: Uint8Array, unexpectedEntries: string[] = []): CasePackageSnapshot {
  return {
    matterId,
    records: [],
    contents: [],
    files: [{ relativePath, bytes }],
    unexpectedEntries,
  }
}

function workspaceCopy(relativePath: string) {
  return { kind: 'workspace-relative' as const, relativePath }
}

describe('provider-reported file conflicts', () => {
  it('links an explicitly reported copy to one exact binding without using its filename', () => {
    const bound = binding('04-撰写/claims.md')
    const result = classifyCaseFileConflicts({
      matterId,
      bindings: [bound],
      conflicts: [{
        originalRelativePath: '04-撰写/claims.md',
        observed: workspaceCopy('04-撰写/claims 2.md'),
      }],
    })
    expect(result).toEqual([{
      kind: 'external-candidate',
      originalRelativePath: '04-撰写/claims.md',
      observed: workspaceCopy('04-撰写/claims 2.md'),
      resourceId,
      revisionId,
      snapshotDigest: bound.snapshotDigest,
    }])
  })

  it('keeps an unbound similarly named file unconfirmed', () => {
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [binding('04-撰写/claims.md')],
      conflicts: [{
        originalRelativePath: '04-撰写/other.md',
        observed: workspaceCopy('04-撰写/other 2.md'),
      }],
    })).toEqual([{
      kind: 'unconfirmed',
      originalRelativePath: '04-撰写/other.md',
      observed: workspaceCopy('04-撰写/other 2.md'),
      reason: 'unbound',
    }])
    const otherMatter = brandString<MatterId>('matter_22222222222222222222222222222222')
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [{ ...binding('04-撰写/claims.md'), matterId: otherMatter }],
      conflicts: [{
        originalRelativePath: '04-撰写/claims.md',
        observed: workspaceCopy('04-撰写/claims 2.md'),
      }],
    })[0]).toMatchObject({ kind: 'unconfirmed', reason: 'unbound' })
  })

  it('fails closed when more than one binding claims the original path', () => {
    const otherRevision = brandString<RevisionId>('revision_22222222222222222222222222222222')
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [binding('draft.md'), binding('draft.md', resourceId, otherRevision)],
      conflicts: [{ originalRelativePath: 'draft.md', observed: workspaceCopy('draft 2.md') }],
    })).toEqual([{
      kind: 'unconfirmed',
      originalRelativePath: 'draft.md',
      observed: workspaceCopy('draft 2.md'),
      reason: 'ambiguous-binding',
    }])
  })

  it('ignores conflicts for rebuildable derived views', () => {
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [binding('_matter-log.md')],
      conflicts: [{ originalRelativePath: '_matter-log.md', observed: workspaceCopy('_matter-log 2.md') }],
    })).toEqual([{
      kind: 'derived-view',
      originalRelativePath: '_matter-log.md',
      observed: workspaceCopy('_matter-log 2.md'),
      action: 'ignore-and-rebuild',
    }])
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [],
      derivedViewPaths: ['generated/index.html'],
      conflicts: [{ originalRelativePath: 'generated/index.html', observed: workspaceCopy('generated/index 2.html') }],
    })[0]).toMatchObject({ kind: 'derived-view' })
  })

  it('classifies both sides of an internal package conflict as an anomaly, never a candidate', () => {
    const packagePath = `_patent-case/packages/${matterId}/records/case.revision/anomaly 2.json`
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [binding('draft.md')],
      conflicts: [{ originalRelativePath: 'draft.md', observed: workspaceCopy(packagePath) }],
    })).toEqual([{
      kind: 'package-anomaly',
      originalRelativePath: 'draft.md',
      observed: workspaceCopy(packagePath),
      action: 'quarantine',
    }])
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [],
      conflicts: [{ originalRelativePath: '_patent-case', observed: workspaceCopy('copy') }],
    })[0]).toMatchObject({ kind: 'package-anomaly' })
  })

  it('normalizes provider path separators without inferring identity', () => {
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [binding('folder/draft.md')],
      conflicts: [{ originalRelativePath: 'folder\\draft.md', observed: workspaceCopy('folder/draft 2.md') }],
    })[0]).toMatchObject({ kind: 'external-candidate', originalRelativePath: 'folder/draft.md' })
  })

  it('rejects escaping and noncanonical paths before classification', () => {
    for (const path of ['../draft.md', '/tmp/draft.md', 'C:/draft.md', 'a//draft.md', 'a/./b.md', 'a/b:c.md',
      'draft.md\0x']) {
      expect(() => classifyCaseFileConflicts({
        matterId,
        bindings: [],
        conflicts: [{ originalRelativePath: path, observed: workspaceCopy('draft 2.md') }],
      })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
  })

  it('classifies system-managed provider versions using only the original binding', () => {
    const observed = { kind: 'provider-version' as const, versionId: 'a'.repeat(64) }
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [binding('04-撰写/claims.md')],
      conflicts: [{ originalRelativePath: '04-撰写/claims.md', observed }],
    })).toEqual([{
      kind: 'external-candidate',
      originalRelativePath: '04-撰写/claims.md',
      observed,
      resourceId,
      revisionId,
      snapshotDigest: contentDigest(encoder.encode('committed')),
    }])
    expect(classifyCaseFileConflicts({
      matterId,
      bindings: [],
      conflicts: [{ originalRelativePath: `_patent-case/packages/${matterId}/records/x`, observed }],
    })[0]).toMatchObject({ kind: 'package-anomaly', action: 'quarantine' })
  })

  it('rejects malformed or conflicting provider sources', () => {
    for (const observed of [
      null,
      {},
      { kind: 'workspace-relative', relativePath: '../outside' },
      { kind: 'provider-version', versionId: '' },
      { kind: 'provider-version', versionId: 'contains space' },
    ]) {
      expect(() => classifyCaseFileConflicts({
        matterId,
        bindings: [],
        conflicts: [{ originalRelativePath: 'draft.md', observed: observed as never }],
      })).toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
  })

  it('validates observations, capture requests, and path inputs at the host boundary', () => {
    const validObserved = workspaceCopy('draft 2.md')
    const validObservation = { originalRelativePath: 'draft.md', observed: validObserved }
    expect(validateCaseFileConflictObservation(validObservation)).toEqual(validObservation)
    for (const input of [
      null,
      {},
      { originalRelativePath: 1, observed: validObserved },
      { originalRelativePath: 'draft.md' },
    ]) {
      expect(() => validateCaseFileConflictObservation(input))
        .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    const candidate = brandString<CandidateId>('candidate_11111111111111111111111111111111')
    expect(validateCaptureCaseFileConflictRequest({ candidateId: candidate, observation: validObservation }))
      .toEqual({ candidateId: candidate, observation: validObservation })
    for (const input of [
      null,
      {},
      { candidateId: 'bad', observation: validObservation },
      { candidateId: candidate },
      { candidateId: candidate, observation: validObservation, extra: true },
    ]) {
      expect(() => validateCaptureCaseFileConflictRequest(input))
        .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
    }
    expect(() => normalizeCaseFileConflictPath(7))
      .toThrow(expect.objectContaining({ code: 'RECORD_INVALID' }))
  })

  it('compares conflict sources without conflating paths and provider versions', () => {
    const firstPath = workspaceCopy('draft.md')
    const secondPath = workspaceCopy('draft 2.md')
    const firstVersion = { kind: 'provider-version' as const, versionId: 'a'.repeat(64) }
    const secondVersion = { kind: 'provider-version' as const, versionId: 'b'.repeat(64) }
    expect(sameCaseFileConflictSource(firstPath, firstPath)).toBe(true)
    expect(sameCaseFileConflictSource(firstPath, secondPath)).toBe(false)
    expect(sameCaseFileConflictSource(firstVersion, firstVersion)).toBe(true)
    expect(sameCaseFileConflictSource(firstVersion, secondVersion)).toBe(false)
    expect(sameCaseFileConflictSource(firstPath, firstVersion)).toBe(false)
    expect(sameCaseFileConflictSource(firstVersion, firstPath)).toBe(false)
  })
})

describe('case-package conflict anomalies', () => {
  it('previews noncanonical package files and lists explicit unexpected entries', () => {
    const invalidRecord = 'records/case.revision/not-a-digest 2.json'
    const bytes = encoder.encode('provider conflict bytes')
    const value = snapshot(invalidRecord, bytes, ['unexpected-directory', invalidRecord])
    expect(listCasePackageAnomalies(value)).toEqual([
      { relativePath: invalidRecord, kind: 'file' },
      { relativePath: 'unexpected-directory', kind: 'other' },
    ])
    const validPrefix = 'a'.repeat(64)
    expect(listCasePackageAnomalies({
      matterId,
      records: [],
      contents: [],
      files: [
        { relativePath: `bootstrap/${validPrefix}.json`, bytes: encoder.encode('bootstrap') },
        { relativePath: `commits/${validPrefix}.json`, bytes: encoder.encode('commit') },
        { relativePath: `records/case.revision/${validPrefix}.json`, bytes: encoder.encode('record') },
      ],
      unexpectedEntries: [],
    })).toEqual([])
    expect(listCasePackageAnomalies({
      matterId,
      records: [],
      contents: [],
      files: [
        { relativePath: 'records/case.revision/readme.txt', bytes: encoder.encode('unexpected') },
        { relativePath: 'records/not-enough/name.json', bytes: encoder.encode('unexpected') },
      ],
      unexpectedEntries: [],
    })).toHaveLength(2)
  })

  it('copies selected anomaly bytes into device-local quarantine without removing the package file', async () => {
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-conflict-quarantine-'))
    roots.push(deviceRoot)
    const invalidRecord = 'records/case.revision/not-a-digest 2.json'
    const bytes = encoder.encode('provider conflict bytes')
    const value = snapshot(invalidRecord, bytes)
    const quarantine = new LocalCaseQuarantineStore(deviceRoot)

    const result = await quarantineCasePackageAnomalies(value, quarantine, [invalidRecord])
    const digest = contentDigest(bytes)
    expect(result).toEqual({
      matterId,
      quarantined: [{ relativePath: invalidRecord, digest, status: 'written' }],
    })
    expect(await readFile(quarantine.path(matterId, digest))).toEqual(Buffer.from(bytes))
    expect(value.files[0]?.bytes).toEqual(bytes)
    expect(await quarantineCasePackageAnomalies(value, quarantine, [invalidRecord])).toEqual({
      matterId,
      quarantined: [{ relativePath: invalidRecord, digest, status: 'existing' }],
    })
  })

  it('rejects unlisted paths, duplicate selections, and anomalies without safe file bytes', async () => {
    const deviceRoot = await mkdtemp(join(tmpdir(), 'dsh-case-conflict-reject-'))
    roots.push(deviceRoot)
    const quarantine = new LocalCaseQuarantineStore(deviceRoot)
    const value = snapshot(
      'records/case.revision/not-a-digest 2.json',
      encoder.encode('bytes'),
      ['unexpected-directory'],
    )
    await expect(quarantineCasePackageAnomalies(value, quarantine, ['records/valid.json']))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(quarantineCasePackageAnomalies(value, quarantine, [
      'records/case.revision/not-a-digest 2.json',
      'records/case.revision/not-a-digest 2.json',
    ])).rejects.toMatchObject({ code: 'RECORD_INVALID' })
    await expect(quarantineCasePackageAnomalies(value, quarantine, ['unexpected-directory']))
      .rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await expect(quarantineCasePackageAnomalies(value, quarantine, []))
      .rejects.toMatchObject({ code: 'RECORD_INVALID' })
  })
})
