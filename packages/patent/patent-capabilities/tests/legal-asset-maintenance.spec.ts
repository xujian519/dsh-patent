import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildLegalAssetMaintenanceOverlay,
  evaluateLegalAssetMaintenance,
  loadLegalAssetMaintenance,
  type LegalAssetOfficialCheck,
  type LegalAssetMaintenanceManifest,
} from '../src/legal-asset-maintenance.ts'
import {
  loadLegalAssetRecords,
  resolveLegalAssetProof,
  type LegalAssetFactSource,
  type LegalAssetHostPort,
  type LegalAssetReviewRecord,
} from '../src/legal-asset-records.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function digest(text: string): string {
  return `sha256-${createHash('sha256').update(text).digest('base64')}`
}

function fixture(options: {
  check?: LegalAssetOfficialCheck | null
  reviewed?: boolean
  currentNoticeId?: string | null
  outputDigest?: string
  outputFileNull?: boolean
  reviewDueOn?: string | null
} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'legal-maintenance-'))
  roots.push(root)
  mkdirSync(join(root, 'assets/sources'), { recursive: true })
  const input = 'official source\n'
  const output = 'generated asset\n'
  writeFileSync(join(root, 'assets/sources/input.txt'), input)
  writeFileSync(join(root, 'assets/output.json'), output)
  const inputDigest = digest(input)
  const outputDigest = options.outputDigest ?? digest(output)
  const check = options.check === null ? undefined : options.check ?? {
    id: 'check-1', sourceId: 'source-1', checkedAt: '2027-12-01T00:00:00.000Z',
    checkedBy: 'maintenance-role', officialSource: 'Official notice',
    officialUrl: 'https://example.gov/notice', outcome: 'published-and-acquired',
    noticeId: 'notice-2', receiptDigest: inputDigest, validUntil: '2028-03-01',
  }
  const manifest: LegalAssetMaintenanceManifest = {
    schemaVersion: 1,
    packageId: '@deepseek-ai/dsh-patent-fees',
    maintenanceOwner: 'maintainers',
    sources: [{
      id: 'source-1', title: 'Official fee standard', owner: 'maintainers',
      officialSource: 'Official notice', officialUrl: 'https://example.gov/notice',
      factIds: ['fact:1', 'fact:2'],
      inputFiles: [{ path: 'assets/sources/input.txt', digest: inputDigest }],
      outputFile: options.outputFileNull === true ? null : { path: 'assets/output.json', digest: outputDigest },
      publicationWindow: { opensOn: '2027-11-01', closesOn: '2027-12-31', checkDueOn: '2028-01-15' },
      reviewDueOn: options.reviewDueOn === undefined ? '2028-02-15' : options.reviewDueOn,
      currentNoticeId: options.currentNoticeId === undefined ? 'notice-2' : options.currentNoticeId,
    }],
    checks: check === undefined ? [] : [check],
  }
  const path = join(root, 'assets/maintenance.json')
  writeFileSync(path, JSON.stringify(manifest, null, 2))
  return { root, path, manifest, input, output, inputDigest }
}

function workload(path: string, root: string) {
  return loadLegalAssetMaintenance(path, { expectedPackageId: '@deepseek-ai/dsh-patent-fees', sourceRoot: root })
}

describe('legal asset maintenance lifecycle', () => {
  it('reports pending-publication before and inside the expected window', () => {
    const value = fixture({ check: null })
    const maintenance = workload(value.path, value.root)
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2027-10-31' })).toMatchObject({
      status: 'pending-publication', sources: [{ sourceId: 'source-1', status: 'pending-publication' }],
    })
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2027-11-15' }).sources[0]?.status).toBe('pending-publication')
  })

  it('reports source-unconfirmed after the window when no check is recorded', () => {
    const value = fixture({ check: null })
    const result = evaluateLegalAssetMaintenance(workload(value.path, value.root), { today: '2028-01-01' })
    expect(result.status).toBe('source-unconfirmed')
    expect(result.sources[0]?.reason).toContain('Official notice')
    expect(result.sources[0]?.reason).toContain('2028-01-15')
  })

  it('keeps an official no-announcement check pending until checkDueOn and expires it after', () => {
    const value = fixture({ check: null })
    const manifest = { ...value.manifest, checks: [{
      id: 'no-announcement', sourceId: 'source-1', checkedAt: '2027-12-15T00:00:00.000Z',
      checkedBy: 'maintenance-role', officialSource: 'Official notice', officialUrl: null,
      outcome: 'official-no-announcement', noticeId: null, receiptDigest: null, validUntil: '2028-02-01',
    }] }
    writeFileSync(value.path, JSON.stringify(manifest))
    const maintenance = workload(value.path, value.root)
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2028-01-10' }).sources[0]).toMatchObject({
      status: 'pending-publication', checkedBy: 'maintenance-role', noticeId: null,
    })
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2028-01-16' }).sources[0]).toMatchObject({
      status: 'source-unconfirmed',
    })
  })

  it('becomes overdue after the review deadline while the acquired notice is still valid', () => {
    const value = fixture()
    const maintenance = workload(value.path, value.root)
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2028-02-01' }).status).toBe('current')
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2028-02-16' }).status).toBe('overdue')
    expect(evaluateLegalAssetMaintenance(maintenance, {
      today: '2028-02-16', reviewedFactIds: ['fact:1', 'fact:2'],
    }).status).toBe('current')
  })

  it('rejects an expired check, a different acquired notice, and an ungenerated source', () => {
    const value = fixture()
    const maintenance = workload(value.path, value.root)
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2028-03-02' }).sources[0]).toMatchObject({
      status: 'source-unconfirmed',
    })

    const mismatch = fixture({ currentNoticeId: 'notice-3' })
    const mismatchResult = evaluateLegalAssetMaintenance(workload(mismatch.path, mismatch.root), { today: '2028-01-01' })
    expect(mismatchResult.status).toBe('source-unconfirmed')
    expect(mismatchResult.sources[0]?.reason).toContain('notice-3')
    const absent = fixture({ currentNoticeId: null })
    expect(evaluateLegalAssetMaintenance(workload(absent.path, absent.root), { today: '2028-01-01' }).status)
      .toBe('source-unconfirmed')
    const noOutput = fixture({ outputFileNull: true })
    expect(evaluateLegalAssetMaintenance(workload(noOutput.path, noOutput.root), { today: '2028-01-01' }).status)
      .toBe('source-unconfirmed')
    const noReviewDeadline = fixture({ reviewDueOn: null })
    expect(evaluateLegalAssetMaintenance(workload(noReviewDeadline.path, noReviewDeadline.root), {
      today: '2028-03-01',
    }).status).toBe('current')
  })

  it('uses the newest official check and falls back to the source name when a check has no URL', () => {
    const value = fixture()
    const first = value.manifest.checks[0]!
    writeFileSync(value.path, JSON.stringify({
      ...value.manifest,
      checks: [
        { ...first, id: 'older', checkedAt: '2027-11-15T00:00:00.000Z', officialUrl: null },
        { ...first, id: 'newer', checkedAt: '2027-12-15T00:00:00.000Z' },
      ],
    }))
    const current = evaluateLegalAssetMaintenance(workload(value.path, value.root), { today: '2028-03-02' })
    expect(current.sources[0]?.checkedAt).toBe('2027-12-15T00:00:00.000Z')
    expect(current.sources[0]?.reason).toContain('https://example.gov/notice')

    writeFileSync(value.path, JSON.stringify({ ...value.manifest, checks: [{ ...first, officialUrl: null }] }))
    const noUrl = evaluateLegalAssetMaintenance(workload(value.path, value.root), { today: '2028-03-02' })
    expect(noUrl.sources[0]?.reason).toContain('Official notice')
  })

  it('reports digest drift and malformed or unknown checks as source-unconfirmed', () => {
    const value = fixture({ outputDigest: digest('different') })
    const maintenance = workload(value.path, value.root)
    expect(maintenance.issues).toContainEqual(expect.objectContaining({ code: 'source-digest-mismatch' }))
    expect(evaluateLegalAssetMaintenance(maintenance, { today: '2028-01-01' }).status).toBe('source-unconfirmed')

    writeFileSync(value.path, JSON.stringify({ ...value.manifest, sources: 'bad' }))
    const malformed = workload(value.path, value.root)
    expect(malformed.manifest).toBeUndefined()
    expect(malformed.issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
    expect(evaluateLegalAssetMaintenance(malformed, { today: '2028-01-01' }).status).toBe('source-unconfirmed')
  })

  it('fails closed when the maintenance manifest is missing', () => {
    const value = fixture()
    const loaded = loadLegalAssetMaintenance(join(value.root, 'missing.json'))
    expect(loaded.issues).toContainEqual(expect.objectContaining({ code: 'manifest-missing' }))
    expect(evaluateLegalAssetMaintenance(loaded, { today: '2026-12-26' })).toMatchObject({
      status: 'source-unconfirmed', sources: [{ sourceId: 'maintenance-manifest' }],
    })
    writeFileSync(join(value.root, 'malformed.json'), '{')
    expect(loadLegalAssetMaintenance(join(value.root, 'malformed.json')).issues)
      .toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
  })

  it('blocks release-reviewed proof when maintenance is not current', () => {
    const value = fixture()
    const currentMaintenance = workload(value.path, value.root)
    mkdirSync(join(value.root, 'assets'), { recursive: true })
    writeFileSync(join(value.root, 'assets/law.txt'), 'law\n')
    const records = {
      schemaVersion: 1 as const, packageId: '@deepseek-ai/dsh-patent-fees', assetVersion: '1',
      maintenanceOwner: 'maintainers',
      facts: [{
        id: 'fact:1', title: 'Fee', sourceFile: 'assets/law.txt', sourceVersion: '1', effectiveFrom: null, effectiveTo: null,
        contentDigest: digest('law\n'), acquisition: 'maintained-yaml' as const, transcribedAt: '2026-12-26', nextReviewOn: '2028-03-01',
      }],
      reviews: [{
        factId: 'fact:1', decision: 'reviewed' as const, reviewer: 'Reviewer', reviewedAt: '2026-12-20T00:00:00.000Z',
        reviewScope: 'Checked', sourceDigest: digest('law\n'), sourceVersion: '1',
      }],
    }
    const recordsPath = join(value.root, 'assets/source-records.json')
    writeFileSync(recordsPath, JSON.stringify(records))
    const host: LegalAssetHostPort = {
      currentGeneration: 1,
      reviewEligibility: () => ({ eligible: true, record: {
        generation: 1, version: '1', installDigest: 'sha512-install', releaseEvidenceRef: 'sha256-evidence',
        releaseEvidencePackageIntegrity: 'sha512-package', releaseEvidenceChannel: 'official',
      } }),
      isCurrent: generation => generation === 1,
    }
    const base = {
      packageId: '@deepseek-ai/dsh-patent-fees', sourceRecords: loadLegalAssetRecords(recordsPath, { sourceRoot: value.root }),
      usedFactIds: ['fact:1'], host, now: '2028-01-01T00:00:00.000Z',
    }
    expect(resolveLegalAssetProof(base).proofLevel).toBe('release-reviewed')
    expect(resolveLegalAssetProof({ ...base, maintenance: currentMaintenance }).proofLevel).toBe('release-reviewed')
    const blocked = resolveLegalAssetProof({
      ...base, now: '2028-02-16T00:00:00.000Z', maintenance: currentMaintenance,
    })
    expect(blocked).toMatchObject({
      proofLevel: 'internal-recorded', formalUseAllowed: false, maintenanceStatus: 'overdue',
    })
    expect(blocked.reasons).toContain('maintenance-review-overdue')
    expect(blocked.maintenanceSources?.[0]?.status).toBe('overdue')

    const pending = resolveLegalAssetProof({ ...base, now: '2027-10-31T00:00:00.000Z', maintenance: currentMaintenance })
    expect(pending.maintenanceStatus).toBe('pending-publication')
    expect(pending.reasons).toContain('maintenance-pending-publication')

    const missing = loadLegalAssetMaintenance(join(value.root, 'missing.json'))
    const unconfirmed = resolveLegalAssetProof({ ...base, maintenance: missing })
    expect(unconfirmed.maintenanceStatus).toBe('source-unconfirmed')
    expect(unconfirmed.reasons).toContain('maintenance-source-unconfirmed')

    const wrongPackage = loadLegalAssetMaintenance(value.path, {
      expectedPackageId: 'other-package', sourceRoot: value.root,
    })
    expect(resolveLegalAssetProof({ ...base, maintenance: wrongPackage }).maintenanceStatus).toBe('source-unconfirmed')

    writeFileSync(value.path, JSON.stringify({
      ...value.manifest,
      sources: [{ ...value.manifest.sources[0]!, factIds: ['fact:other'] }],
    }))
    const uncoveredFact = loadLegalAssetMaintenance(value.path, {
      expectedPackageId: '@deepseek-ai/dsh-patent-fees', sourceRoot: value.root,
    })
    const uncovered = resolveLegalAssetProof({ ...base, maintenance: uncoveredFact })
    expect(uncovered).toMatchObject({
      proofLevel: 'internal-recorded', maintenanceStatus: 'source-unconfirmed', formalUseAllowed: false,
    })
    expect(uncovered.reasons).toContain('maintenance-source-unconfirmed')

    writeFileSync(value.path, JSON.stringify({ ...value.manifest, packageId: 'other-package' }))
    const uncheckedMismatch = loadLegalAssetMaintenance(value.path, { sourceRoot: value.root })
    expect(uncheckedMismatch.issues).toEqual([])
    const mismatchedPackage = resolveLegalAssetProof({ ...base, maintenance: uncheckedMismatch })
    expect(mismatchedPackage).toMatchObject({
      proofLevel: 'internal-recorded', maintenanceStatus: 'source-unconfirmed', formalUseAllowed: false,
    })
    expect(mismatchedPackage.reasons).toContain('maintenance-source-unconfirmed')
    expect(mismatchedPackage.maintenanceSources?.[0]?.status).toBe('source-unconfirmed')

    const duplicatePackageIssue = loadLegalAssetMaintenance(value.path, {
      expectedPackageId: 'third-package', sourceRoot: value.root,
    })
    const withExistingPackageIssue = resolveLegalAssetProof({ ...base, maintenance: duplicatePackageIssue })
    expect(withExistingPackageIssue.formalUseAllowed).toBe(false)
    expect(withExistingPackageIssue.reasons).toContain('maintenance-source-unconfirmed')

    writeFileSync(value.path, JSON.stringify({
      ...value.manifest,
      packageId: 'other-package',
      sources: [{ ...value.manifest.sources[0]!, outputFile: {
        path: 'assets/output.json', digest: digest('different'),
      } }],
    }))
    const unrelatedSourceIssue = loadLegalAssetMaintenance(value.path, { sourceRoot: value.root })
    const withSourceIssue = resolveLegalAssetProof({ ...base, maintenance: unrelatedSourceIssue })
    expect(withSourceIssue.formalUseAllowed).toBe(false)
    expect(withSourceIssue.reasons).toContain('maintenance-source-unconfirmed')
  })

  it('treats a Date object and an empty manifest as defined lifecycle inputs', () => {
    const value = fixture({ check: null })
    const maintenance = workload(value.path, value.root)
    expect(evaluateLegalAssetMaintenance(maintenance, { today: new Date('2027-10-31T12:00:00.000Z') }).status)
      .toBe('pending-publication')
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, sources: [] }))
    expect(evaluateLegalAssetMaintenance(workload(value.path, value.root), { today: '2028-01-01' }).status)
      .toBe('unverified')
  })

  it('projects maintenance onto facts using only current reviewed records', () => {
    const value = fixture()
    const maintenance = workload(value.path, value.root)
    expect(buildLegalAssetMaintenanceOverlay(maintenance, {
      today: '2028-02-16', reviewedFactIds: ['fact:1', 'fact:2'],
    }).status).toBe('current')

    const fact: LegalAssetFactSource = {
      id: 'fact:1', title: 'Fact', sourceFile: 'assets/law.txt', sourceVersion: '1', effectiveFrom: null, effectiveTo: null,
      contentDigest: digest('law\n'), acquisition: 'maintained-yaml', transcribedAt: '2026-12-26', nextReviewOn: null,
    }
    const review = (overrides: Partial<LegalAssetReviewRecord> = {}): LegalAssetReviewRecord => ({
      factId: 'fact:1', decision: 'reviewed', reviewer: 'Reviewer', reviewedAt: '2026-12-20T00:00:00.000Z',
      reviewScope: 'Checked', sourceDigest: fact.contentDigest, sourceVersion: '1', ...overrides,
    })
    const overlay = buildLegalAssetMaintenanceOverlay(maintenance, {
      today: '2028-02-16',
      facts: [fact],
      reviews: [
        review({ factId: 'missing' }),
        review({ decision: 'withdrawn' }),
        review({ reviewedAt: '2029-01-01T00:00:00.000Z' }),
        review({ sourceDigest: digest('other') }),
        review({ sourceVersion: '2' }),
        review({ reviewedAt: '2026-01-01T00:00:00.000Z' }),
        review({ reviewedAt: '2026-12-20T00:00:00.000Z' }),
        review({ reviewedAt: '2025-12-20T00:00:00.000Z' }),
      ],
    })
    expect(overlay.status).toBe('overdue')
    expect(overlay.byFact.get('fact:1')?.status).toBe('overdue')
    expect(buildLegalAssetMaintenanceOverlay(maintenance, { today: '2028-02-16' }).status).toBe('overdue')
  })

  it.each([
    ['non-object source', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [null] })],
    ['extra source key', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], extra: true }] })],
    ['empty source id', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], id: '' }] })],
    ['empty title', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], title: '' }] })],
    ['empty owner', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], owner: '' }] })],
    ['empty official source', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], officialSource: '' }] })],
    ['bad official URL', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], officialUrl: 7 }] })],
    ['non-array facts', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], factIds: 'bad' }] })],
    ['empty fact id', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], factIds: [''] }] })],
    ['duplicate fact id', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], factIds: ['fact:1', 'fact:1'] }] })],
    ['non-array inputs', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], inputFiles: 'bad' }] })],
    ['bad input file', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], inputFiles: [{ path: 'x', digest: 'bad' }] }] })],
    ['bad output file', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], outputFile: 7 }] })],
    ['bad window', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], publicationWindow: null }] })],
    ['extra window key', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], publicationWindow: { ...manifest.sources[0]!.publicationWindow, extra: true } }] })],
    ['bad window date', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], publicationWindow: { opensOn: '2027-02-30', closesOn: '2027-12-31', checkDueOn: '2028-01-15' } }] })],
    ['bad window date type', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], publicationWindow: { opensOn: 7, closesOn: '2027-12-31', checkDueOn: '2028-01-15' } }] })],
    ['reversed window', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], publicationWindow: { opensOn: '2028-01-01', closesOn: '2027-12-31', checkDueOn: '2028-01-15' } }] })],
    ['check due before close', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], publicationWindow: { opensOn: '2027-11-01', closesOn: '2027-12-31', checkDueOn: '2027-12-01' } }] })],
    ['bad review date', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], reviewDueOn: '2028-02-30' }] })],
    ['review due before close', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], reviewDueOn: '2027-12-01' }] })],
    ['bad current notice', (manifest: LegalAssetMaintenanceManifest) => ({ ...manifest, sources: [{ ...manifest.sources[0], currentNoticeId: 7 }] })],
  ] as const)('rejects malformed source input: %s', (_name, edit) => {
    const value = fixture()
    writeFileSync(value.path, JSON.stringify(edit(value.manifest)))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
  })

  it.each([
    ['non-object check', () => null],
    ['extra check key', (check: LegalAssetOfficialCheck) => ({ ...check, extra: true })],
    ['empty check id', (check: LegalAssetOfficialCheck) => ({ ...check, id: '' })],
    ['empty source id', (check: LegalAssetOfficialCheck) => ({ ...check, sourceId: '' })],
    ['bad checkedAt', (check: LegalAssetOfficialCheck) => ({ ...check, checkedAt: 'not-a-date' })],
    ['empty checkedBy', (check: LegalAssetOfficialCheck) => ({ ...check, checkedBy: '' })],
    ['empty official source', (check: LegalAssetOfficialCheck) => ({ ...check, officialSource: '' })],
    ['bad official URL', (check: LegalAssetOfficialCheck) => ({ ...check, officialUrl: 7 })],
    ['bad outcome', (check: LegalAssetOfficialCheck) => ({ ...check, outcome: 'other' })],
    ['bad notice id', (check: LegalAssetOfficialCheck) => ({ ...check, noticeId: 7 })],
    ['bad receipt digest', (check: LegalAssetOfficialCheck) => ({ ...check, receiptDigest: 'bad' })],
    ['bad validUntil', (check: LegalAssetOfficialCheck) => ({ ...check, validUntil: '2028-02-30' })],
    ['check after validity', (check: LegalAssetOfficialCheck) => ({ ...check, validUntil: '2027-11-30' })],
    ['acquired without notice', (check: LegalAssetOfficialCheck) => ({ ...check, noticeId: null })],
    ['acquired without receipt', (check: LegalAssetOfficialCheck) => ({ ...check, receiptDigest: null })],
    ['no-announcement with notice', (check: LegalAssetOfficialCheck) => ({ ...check, outcome: 'official-no-announcement', noticeId: 'notice' })],
    ['no-announcement with receipt', (check: LegalAssetOfficialCheck) => ({ ...check, outcome: 'official-no-announcement', receiptDigest: digest('other') })],
  ] as const)('rejects malformed official check: %s', (_name, edit) => {
    const value = fixture()
    const check = value.manifest.checks[0]!
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, checks: [edit(check)] }))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'check-invalid' }))
  })

  it('reports duplicate, unknown, and mismatched-receipt checks without accepting them', () => {
    const value = fixture()
    const first = value.manifest.checks[0]!
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, checks: [first, first] }))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'check-invalid' }))
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, checks: [{ ...first, sourceId: 'unknown' }] }))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'check-invalid' }))
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, checks: [{ ...first, receiptDigest: digest('other') }] }))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'check-invalid' }))
  })

  it('reports duplicate maintenance sources', () => {
    const value = fixture()
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, sources: [value.manifest.sources[0], value.manifest.sources[0]] }))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
  })

  it('reports package mismatch, missing files, and path escape or directory inputs', () => {
    const value = fixture()
    expect(loadLegalAssetMaintenance(value.path, {
      expectedPackageId: 'other-package', sourceRoot: value.root,
    }).issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
    rmSync(join(value.root, 'assets/sources/input.txt'))
    expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'source-missing' }))
    for (const path of ['/absolute/input', '../outside', 'assets/sources']) {
      writeFileSync(value.path, JSON.stringify({ ...value.manifest, sources: [{
        ...value.manifest.sources[0], inputFiles: [{ path, digest: value.inputDigest }],
      }] }))
      expect(workload(value.path, value.root).issues).toContainEqual(expect.objectContaining({ code: 'source-digest-mismatch' }))
    }
  })
})
