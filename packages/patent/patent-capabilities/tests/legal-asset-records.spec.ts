import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  UNAVAILABLE_LEGAL_ASSET_RECORDS,
  createLegalAssetProofResolver,
  loadLegalAssetRecords,
  resolveLegalAssetProof,
  type LegalAssetFactSource,
  type LegalAssetHostPort,
  type LegalAssetSourceManifest,
  type LegalAssetReviewRecord,
} from '../src/legal-asset-records.ts'
import { projectProofPresentation } from '../src/proof.ts'

const roots: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function sha256(text: string): string {
  return `sha256-${createHash('sha256').update(text).digest('base64')}`
}

function fixture(reviewOverrides: Partial<LegalAssetReviewRecord> = {}, factOverrides: Partial<LegalAssetFactSource> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'legal-asset-records-'))
  roots.push(root)
  mkdirSync(join(root, 'assets'), { recursive: true })
  const source = 'law text\n'
  writeFileSync(join(root, 'assets/source.txt'), source)
  const digest = sha256(source)
  const manifest: LegalAssetSourceManifest = {
    schemaVersion: 1,
    packageId: '@deepseek-ai/dsh-patent-law',
    assetVersion: '2026-12-26',
    maintenanceOwner: 'legal-asset-maintainers',
    facts: [{
      id: 'law:test', title: 'Test law', sourceFile: 'assets/source.txt', sourceVersion: '2026',
      effectiveFrom: '2026-01-01', effectiveTo: '2027-12-31', contentDigest: digest,
      acquisition: 'mechanical-transcription', transcribedAt: '2026-12-26', nextReviewOn: '2027-06-30',
      ...factOverrides,
    }],
    reviews: [{
      factId: 'law:test', decision: 'reviewed', reviewer: 'Reviewer Name',
      reviewedAt: '2026-12-20T00:00:00.000Z', reviewScope: 'Article text and source version',
      sourceDigest: digest, sourceVersion: '2026', ...reviewOverrides,
    }],
  }
  const path = join(root, 'assets/source-records.json')
  writeFileSync(path, JSON.stringify(manifest, null, 2))
  return { root, path, manifest, digest }
}

function host(options: { generation?: number; eligible?: boolean; mutate?: boolean } = {}): LegalAssetHostPort {
  let generation = options.generation ?? 3
  return {
    get currentGeneration() { return generation },
    reviewEligibility(_packageId) {
      if (options.mutate === true) generation += 1
      return {
        eligible: options.eligible ?? true,
        record: {
          generation: options.mutate === true ? generation - 1 : generation,
          version: '1.0.0', installDigest: 'sha512-install',
          releaseEvidenceRef: 'sha256-evidence',
          releaseEvidencePackageIntegrity: 'sha512-package',
          releaseEvidenceChannel: 'official',
        },
      }
    },
    isCurrent(value) { return value === generation },
  }
}

describe('legal asset source records', () => {
  it('loads a matching source manifest and review', () => {
    const value = fixture()
    const loaded = loadLegalAssetRecords(value.path, { expectedPackageId: '@deepseek-ai/dsh-patent-law' })
    expect(loaded.issues).toEqual([])
    expect(loaded.manifest?.facts[0]).toMatchObject({ id: 'law:test', contentDigest: value.digest })
  })

  it.each(['missing-source', 'changed-source', 'bad-review'] as const)('reports %s without discarding the manifest', (scenario) => {
    const value = fixture(scenario === 'bad-review' ? { sourceDigest: sha256('other') } : {})
    if (scenario === 'missing-source') rmSync(join(value.root, 'assets/source.txt'))
    if (scenario === 'changed-source') writeFileSync(join(value.root, 'assets/source.txt'), 'changed\n')
    const loaded = loadLegalAssetRecords(value.path)
    expect(loaded.manifest).toBeDefined()
    expect(loaded.issues).not.toEqual([])
    if (scenario !== 'bad-review') {
      const proof = resolveLegalAssetProof({
        packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:test'],
        host: host(), now: '2026-12-26T12:00:00.000Z',
      })
      expect(proof.proofLevel).toBe('internal-recorded')
      expect(proof.sourceStatus).toBe('unverified')
      expect(proof.reasons).toContain('source-unverified')
    }
  })

  it('rejects reversed effective dates as malformed manifest data', () => {
    const value = fixture({}, { effectiveFrom: '2028-01-01', effectiveTo: '2027-01-01' })
    const loaded = loadLegalAssetRecords(value.path)
    expect(loaded.issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
  })

  it('distinguishes a missing manifest from unreadable and structurally invalid JSON', () => {
    const value = fixture()
    const missing = loadLegalAssetRecords(join(value.root, 'assets/missing.json'))
    expect(missing).toMatchObject({ manifest: undefined })
    expect(missing.issues).toContainEqual(expect.objectContaining({ code: 'manifest-missing' }))

    writeFileSync(value.path, '{')
    const unreadable = loadLegalAssetRecords(value.path)
    expect(unreadable.manifest).toBeUndefined()
    expect(unreadable.issues[0]).toMatchObject({ code: 'manifest-invalid' })

    writeFileSync(value.path, '{}')
    const incomplete = loadLegalAssetRecords(value.path)
    expect(incomplete.manifest).toBeUndefined()
    expect(incomplete.issues[0]).toMatchObject({ code: 'manifest-invalid' })
  })

  it('reports every malformed fact field without admitting the fact', () => {
    const cases: readonly [string, (fact: LegalAssetFactSource) => unknown][] = [
      ['non-object', () => null],
      ['extra key', fact => ({ ...fact, extra: true })],
      ['empty id', fact => ({ ...fact, id: '   ' })],
      ['empty title', fact => ({ ...fact, title: '' })],
      ['empty source file', fact => ({ ...fact, sourceFile: ' ' })],
      ['empty source version', fact => ({ ...fact, sourceVersion: '' })],
      ['invalid effective start', fact => ({ ...fact, effectiveFrom: '2026-02-30' })],
      ['malformed effective format', fact => ({ ...fact, effectiveFrom: '2026/01/01' })],
      ['invalid effective end', fact => ({ ...fact, effectiveTo: '2027-13-01' })],
      ['invalid digest', fact => ({ ...fact, contentDigest: 'sha256-bad' })],
      ['unknown acquisition', fact => ({ ...fact, acquisition: 'other' })],
      ['invalid transcription date', fact => ({ ...fact, transcribedAt: '2026-02-30' })],
      ['invalid review trigger', fact => ({ ...fact, nextReviewOn: '2026-04-31' })],
    ]
    for (const [name, edit] of cases) {
      const value = fixture()
      writeFileSync(value.path, JSON.stringify({ ...value.manifest, facts: [edit(value.manifest.facts[0]!)] }))
      const loaded = loadLegalAssetRecords(value.path)
      expect(loaded.manifest?.facts, name).toEqual([])
      expect(loaded.issues, name).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
    }
  })

  it('reports rejected source paths, directories, and symbolic links', () => {
    const cases = ['/absolute/source.txt', '../outside.txt', '.', 'assets', 'assets/link.txt'] as const
    for (const sourceFile of cases) {
      const value = fixture()
      if (sourceFile === 'assets/link.txt') symlinkSync(join(value.root, 'assets/source.txt'), join(value.root, sourceFile))
      writeFileSync(value.path, JSON.stringify({
        ...value.manifest,
        facts: [{ ...value.manifest.facts[0]!, sourceFile }],
        reviews: [],
      }))
      const loaded = loadLegalAssetRecords(value.path)
      expect(loaded.issues, sourceFile).toContainEqual(expect.objectContaining({ code: 'source-path-invalid' }))
      const proof = resolveLegalAssetProof({
        packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:test'],
        now: '2026-12-26T12:00:00.000Z',
      })
      expect(proof.sourceStatus, sourceFile).toBe('unverified')
      expect(proof.reasons, sourceFile).toContain('source-unverified')
    }
  })

  it('rejects duplicate facts and mismatched expected or supplied package identities', () => {
    const value = fixture()
    const fact = value.manifest.facts[0]!
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, facts: [fact, fact] }))
    const duplicate = loadLegalAssetRecords(value.path)
    expect(duplicate.issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid', factId: 'law:test' }))
    const duplicateProof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: duplicate, usedFactIds: ['law:test'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(duplicateProof).toMatchObject({ proofLevel: 'internal-recorded', formalUseAllowed: false })
    expect(duplicateProof.reasons).toContain('manifest-invalid')

    const expected = loadLegalAssetRecords(value.path, { expectedPackageId: '@deepseek-ai/dsh-other' })
    expect(expected.issues).toContainEqual(expect.objectContaining({ code: 'manifest-invalid' }))
    const wrongExpectedPackage = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: expected, usedFactIds: ['law:test'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(wrongExpectedPackage.formalUseAllowed).toBe(false)
    expect(wrongExpectedPackage.reasons).toContain('manifest-invalid')

    const direct = {
      manifest: { ...value.manifest, packageId: '@deepseek-ai/dsh-other' },
      issues: [],
    }
    const wrongCallerPackage = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: direct, usedFactIds: ['law:test'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(wrongCallerPackage).toMatchObject({ proofLevel: 'internal-recorded', formalUseAllowed: false })
    expect(wrongCallerPackage.reasons).toContain('manifest-invalid')
  })

  it('reports every malformed review field and removed mismatched binding', () => {
    const invalidReviews: readonly [string, (review: LegalAssetReviewRecord) => unknown][] = [
      ['non-object', () => null],
      ['extra key', review => ({ ...review, extra: true })],
      ['empty fact id', review => ({ ...review, factId: '' })],
      ['unknown decision', review => ({ ...review, decision: 'approved' })],
      ['empty reviewer', review => ({ ...review, reviewer: ' ' })],
      ['non-string timestamp', review => ({ ...review, reviewedAt: 7 })],
      ['invalid timestamp', review => ({ ...review, reviewedAt: 'not-a-date' })],
      ['overflow calendar timestamp', review => ({ ...review, reviewedAt: '2026-02-30T00:00:00Z' })],
      ['invalid timestamp hour', review => ({ ...review, reviewedAt: '2026-12-20T24:00:00Z' })],
      ['invalid timestamp minute', review => ({ ...review, reviewedAt: '2026-12-20T23:60:00Z' })],
      ['invalid timestamp second', review => ({ ...review, reviewedAt: '2026-12-20T23:59:60Z' })],
      ['invalid timestamp offset hour', review => ({ ...review, reviewedAt: '2026-12-20T23:59:59+24:00' })],
      ['invalid timestamp offset minute', review => ({ ...review, reviewedAt: '2026-12-20T23:59:59+08:60' })],
      ['empty scope', review => ({ ...review, reviewScope: '' })],
      ['invalid digest', review => ({ ...review, sourceDigest: 'sha256-bad' })],
      ['empty source version', review => ({ ...review, sourceVersion: '' })],
    ]
    for (const [name, edit] of invalidReviews) {
      const value = fixture()
      writeFileSync(value.path, JSON.stringify({
        ...value.manifest,
        reviews: [edit(value.manifest.reviews[0]!)],
      }))
      const loaded = loadLegalAssetRecords(value.path)
      expect(loaded.manifest?.reviews, name).toEqual([])
      expect(loaded.issues, name).toContainEqual(expect.objectContaining({ code: 'review-invalid' }))
    }

    const value = fixture({ sourceVersion: '2025' })
    const mismatched = loadLegalAssetRecords(value.path)
    expect(mismatched.manifest?.reviews).toEqual([])
    expect(mismatched.issues).toContainEqual(expect.objectContaining({ code: 'review-invalid', factId: 'law:test' }))
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: mismatched, usedFactIds: ['law:test'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof.formalUseAllowed).toBe(false)
    expect(proof.reasons).toEqual(expect.arrayContaining(['review-invalid', 'review-missing']))

    const offset = fixture({ reviewedAt: '2026-12-20T08:00:00+08:00' })
    expect(loadLegalAssetRecords(offset.path).manifest?.reviews).toHaveLength(1)
  })

  it('keeps mechanical assets internal-recorded without a host grant', () => {
    const value = fixture()
    const loaded = loadLegalAssetRecords(value.path)
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:test'],
      now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({
      proofLevel: 'internal-recorded', trustMode: 'minimal', sourceStatus: 'reviewed',
      maintenanceStatus: 'current', formalUseAllowed: false,
    })
    expect(proof.reasons).toContain('host-unavailable')
    expect(proof.presentation.allowed).toBe(true)
  })

  it('grants release-reviewed only for reviewed current facts and a current trusted host record', () => {
    const value = fixture()
    const loaded = loadLegalAssetRecords(value.path)
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:test'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({
      proofLevel: 'release-reviewed', trustMode: 'minimal', sourceStatus: 'reviewed',
      maintenanceStatus: 'current', formalUseAllowed: true, hostGeneration: 3,
    })
    expect(proof.reasons).toEqual([])
    expect(proof.reviewedFactIds).toEqual(['law:test'])
    expect(proof.presentation).toMatchObject({ allowed: true, proofLevelKey: 'patent.proof.level.release-reviewed' })
  })

  it.each(['ineligible', 'stale'] as const)('refuses a %s host grant', (scenario) => {
    const value = fixture()
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], now: '2026-12-26T12:00:00.000Z',
      host: scenario === 'ineligible' ? host({ eligible: false }) : host({ mutate: true }),
    })
    expect(proof.proofLevel).toBe('internal-recorded')
    expect(proof.formalUseAllowed).toBe(false)
    expect(proof.reasons).toContain(scenario === 'ineligible' ? 'host-ineligible' : 'host-stale')
  })

  it('requires a complete current host record before accepting eligibility', () => {
    const value = fixture()
    const loaded = loadLegalAssetRecords(value.path)
    type MutableRecord = {
      generation: number
      version?: string
      installDigest: string
      releaseEvidenceRef?: string
      releaseEvidencePackageIntegrity?: string
      releaseEvidenceChannel?: string
    }
    const base: MutableRecord = {
      generation: 3, version: '1.0.0', installDigest: 'sha512-install', releaseEvidenceRef: 'sha256-evidence',
      releaseEvidencePackageIntegrity: 'sha512-package', releaseEvidenceChannel: 'official',
    }
    const missingRef: MutableRecord = { ...base }
    delete missingRef.releaseEvidenceRef
    const missingIntegrity: MutableRecord = { ...base }
    delete missingIntegrity.releaseEvidencePackageIntegrity
    const missingChannel: MutableRecord = { ...base }
    delete missingChannel.releaseEvidenceChannel
    const incomplete: (MutableRecord | undefined)[] = [
      undefined, { ...base, generation: 2 }, { ...base, installDigest: '' }, missingRef, missingIntegrity, missingChannel,
    ]
    for (const record of incomplete) {
      const packageHost: LegalAssetHostPort = {
        currentGeneration: 3,
        reviewEligibility: () => ({ eligible: true, ...(record === undefined ? {} : { record }) }),
        isCurrent: generation => generation === 3,
      }
      const proof = resolveLegalAssetProof({
        packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:test'],
        host: packageHost, now: '2026-12-26T12:00:00.000Z',
      })
      expect(proof).toMatchObject({ proofLevel: 'internal-recorded', formalUseAllowed: false })
      expect(proof.reasons).toContain(record?.generation === 2 ? 'host-stale' : 'host-ineligible')
    }
  })

  it('refuses a host that no longer recognizes its own generation', () => {
    const value = fixture()
    const packageHost: LegalAssetHostPort = {
      currentGeneration: 3,
      reviewEligibility: () => ({
        eligible: true,
        record: {
          generation: 3, installDigest: 'sha512-install', releaseEvidenceRef: 'sha256-evidence',
          releaseEvidencePackageIntegrity: 'sha512-package', releaseEvidenceChannel: 'official',
        },
      }),
      isCurrent: () => false,
    }
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], host: packageHost, now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({ proofLevel: 'internal-recorded', formalUseAllowed: false })
    expect(proof.reasons).toContain('host-stale')
  })

  it('does not require an optional package version in an otherwise complete host record', () => {
    const value = fixture()
    const packageHost: LegalAssetHostPort = {
      currentGeneration: 3,
      reviewEligibility: () => ({
        eligible: true,
        record: {
          generation: 3, installDigest: 'sha512-install', releaseEvidenceRef: 'sha256-evidence',
          releaseEvidencePackageIntegrity: 'sha512-package', releaseEvidenceChannel: 'official',
        },
      }),
      isCurrent: generation => generation === 3,
    }
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], host: packageHost, now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({
      proofLevel: 'release-reviewed', formalUseAllowed: true, hostGeneration: 3, trustMode: 'minimal',
    })
  })

  it.each([
    ['withdrawn', { decision: 'withdrawn' as const }, {}, 'withdrawn'],
    ['expired', {}, { nextReviewOn: '2026-12-31' }, 'overdue'],
    ['untriggered', {}, { nextReviewOn: null }, 'unreviewed'],
    ['outdated', {}, { effectiveTo: '2026-06-30' }, 'outdated'],
  ] as const)('refuses %s facts for formal use', (_name, review, fact, maintenance) => {
    const value = fixture(review, fact)
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], host: host(),
      now: '2027-01-01T12:00:00.000Z',
    })
    expect(proof.proofLevel).toBe('internal-recorded')
    expect(proof.formalUseAllowed).toBe(false)
    expect(proof.maintenanceStatus).toBe(maintenance)
  })

  it.each([
    ['mechanical-transcription', 'mechanical'],
    ['official-notice', 'mechanical'],
    ['maintained-yaml', 'declared'],
    ['code-declaration', 'declared'],
  ] as const)('reports unreviewed %s facts as %s', (acquisition, sourceStatus) => {
    const value = fixture({}, { acquisition })
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, reviews: [] }))
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({
      proofLevel: 'internal-recorded', sourceStatus, maintenanceStatus: 'unreviewed',
      formalUseAllowed: false,
    })
    expect(proof.reasons).toEqual(expect.arrayContaining(['review-missing']))
  })

  it('reports a review due on the review date and blocks a fact before its effective date', () => {
    const dueValue = fixture()
    const due = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(dueValue.path),
      usedFactIds: ['law:test'], host: host(), now: '2027-06-30T12:00:00.000Z',
    })
    expect(due).toMatchObject({ maintenanceStatus: 'review-due', formalUseAllowed: false })
    expect(due.reasons).toContain('review-expired')

    const earlyValue = fixture({}, { effectiveFrom: '2027-01-01' })
    const early = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(earlyValue.path),
      usedFactIds: ['law:test'], host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(early).toMatchObject({ maintenanceStatus: 'current', formalUseAllowed: false })
    expect(early.reasons).toContain('fact-not-effective')
  })

  it('uses the last of equally recent reviews and ignores reviews for other facts', () => {
    const value = fixture()
    const baseReview = value.manifest.reviews[0]!
    const fact = value.manifest.facts[0]!
    const otherFact = { ...fact, id: 'law:other' }
    const otherReview = { ...baseReview, factId: 'law:other', reviewedAt: '2026-12-25T00:00:00.000Z' }
    writeFileSync(value.path, JSON.stringify({
      ...value.manifest,
      facts: [fact, otherFact],
      reviews: [
        otherReview,
        { ...baseReview, reviewedAt: '2026-12-20T00:00:00.000Z' },
        { ...baseReview, decision: 'withdrawn', reviewedAt: '2026-12-19T00:00:00.000Z' },
        { ...baseReview, decision: 'withdrawn', reviewedAt: '2026-12-20T00:00:00.000Z' },
      ],
    }))
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({
      proofLevel: 'internal-recorded', sourceStatus: 'withdrawn', maintenanceStatus: 'withdrawn',
      formalUseAllowed: false,
    })
    expect(proof.reviewedFactIds).toEqual([])
    expect(proof.staleFactIds).toEqual(['law:test'])
    expect(proof.reasons).toContain('review-withdrawn')
  })

  it('rejects a review dated after the resolution day and blank direct review fields', () => {
    const value = fixture({ reviewedAt: '2026-12-27T00:00:00.000Z' })
    const loaded = loadLegalAssetRecords(value.path)
    const future = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:test'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(future).toMatchObject({ proofLevel: 'internal-recorded', maintenanceStatus: 'unverified' })
    expect(future.reasons).toContain('review-invalid')

    for (const field of ['reviewer', 'reviewScope'] as const) {
      const direct = {
        manifest: {
          ...value.manifest,
          reviews: [{ ...value.manifest.reviews[0]!, reviewedAt: '2026-12-20T00:00:00.000Z', [field]: ' ' }],
        },
        issues: [],
      }
      const proof = resolveLegalAssetProof({
        packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: direct, usedFactIds: ['law:test'],
        host: host(), now: '2026-12-26T12:00:00.000Z',
      })
      expect(proof.formalUseAllowed, field).toBe(false)
      expect(proof.reasons, field).toContain('review-invalid')
    }
  })

  it('aggregates single and mixed source and maintenance states without granting proof', () => {
    const value = fixture()
    const fact = value.manifest.facts[0]!
    const baseReview = value.manifest.reviews[0]!
    writeFileSync(value.path, JSON.stringify({
      ...value.manifest,
      facts: [
        fact,
        { ...fact, id: 'law:reviewed' },
        { ...fact, id: 'law:withdrawn' },
        { ...fact, id: 'law:missing-review' },
      ],
      reviews: [
        baseReview,
        { ...baseReview, factId: 'law:reviewed' },
        { ...baseReview, factId: 'law:withdrawn', decision: 'withdrawn' },
      ],
    }))
    const mixed = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test', 'law:reviewed', 'law:withdrawn', 'law:missing-review'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(mixed).toMatchObject({
      proofLevel: 'internal-recorded', sourceStatus: 'mixed', maintenanceStatus: 'withdrawn',
      formalUseAllowed: false,
    })
    expect(mixed.reviewedFactIds).toEqual(['law:reviewed', 'law:test'])
    expect(mixed.staleFactIds).toEqual(['law:missing-review', 'law:withdrawn'])
  })

  it('reports no used assets, unknown facts, and missing or invalid manifests', () => {
    const value = fixture()
    const loaded = loadLegalAssetRecords(value.path)
    const noAssets = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: [],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(noAssets).toMatchObject({
      proofLevel: 'internal-recorded', sourceStatus: 'unverified', maintenanceStatus: 'unverified',
      staleFactIds: [], formalUseAllowed: false,
    })
    expect(noAssets.reasons).toEqual(['no-assets'])

    const unknown = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loaded, usedFactIds: ['law:missing'],
      host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(unknown).toMatchObject({
      proofLevel: 'internal-recorded', sourceStatus: 'unverified', maintenanceStatus: 'unverified',
      formalUseAllowed: false,
    })
    expect(unknown.reasons).toContain('fact-unknown')
    expect(unknown.sources[0]).toMatchObject({ factId: 'law:missing', sourceFile: '', reviewStatus: 'invalid' })

    const unavailable = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: UNAVAILABLE_LEGAL_ASSET_RECORDS,
      usedFactIds: ['law:test'], host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(unavailable).toMatchObject({
      proofLevel: 'internal-recorded', assetVersion: 'unavailable', ruleVersion: null,
      formalUseAllowed: false,
    })
    expect(unavailable.reasons).toContain('manifest-missing')
    expect(unavailable.presentation.allowed).toBe(true)

    const invalid = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law',
      sourceRecords: { manifest: undefined, issues: [{ code: 'manifest-invalid', detail: 'broken' }] },
      usedFactIds: ['law:test'], host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(invalid.reasons).toContain('manifest-invalid')
    expect(invalid.formalUseAllowed).toBe(false)

    const withoutManifestAndClock = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law',
      sourceRecords: { manifest: undefined, issues: [{ code: 'manifest-invalid', detail: 'broken' }] },
      usedFactIds: ['law:test'],
      maintenance: {
        manifest: {
          schemaVersion: 1, packageId: '@deepseek-ai/dsh-patent-law', maintenanceOwner: 'maintainers',
          sources: [], checks: [],
        },
        issues: [],
      },
    })
    expect(withoutManifestAndClock).toMatchObject({
      proofLevel: 'internal-recorded', maintenanceStatus: 'source-unconfirmed', formalUseAllowed: false,
    })
    expect(withoutManifestAndClock.reasons).toEqual(expect.arrayContaining(['manifest-invalid', 'maintenance-source-unconfirmed']))
  })

  it('keeps a reviewed fact unverified when it is both unreviewed and not yet effective', () => {
    const value = fixture({}, { nextReviewOn: null, effectiveFrom: '2027-01-01' })
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, reviews: [] }))
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], host: host(), now: '2026-12-26T12:00:00.000Z',
    })
    expect(proof).toMatchObject({ maintenanceStatus: 'unverified', formalUseAllowed: false })
    expect(proof.reasons).toEqual(expect.arrayContaining(['fact-not-effective', 'review-missing']))
  })

  it('rechecks host generation on every call so a long-running process loses the old grant', () => {
    const value = fixture()
    let generation = 1
    let installDigest = 'sha512-first'
    const packageHost: LegalAssetHostPort = {
      get currentGeneration() { return generation },
      reviewEligibility(packageId) {
        return {
          eligible: true, record: { generation, version: '1.0.0', installDigest, releaseEvidenceRef: `ref-${packageId}`,
            releaseEvidencePackageIntegrity: 'sha512-package', releaseEvidenceChannel: 'official' },
        }
      },
      isCurrent(value) { return value === generation },
    }
    const resolve = createLegalAssetProofResolver({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      host: () => packageHost, now: () => new Date('2026-12-26T12:00:00.000Z'),
    })
    expect(resolve(['law:test']).proofLevel).toBe('release-reviewed')
    expect(resolve(['law:test']).proofLevel).toBe('release-reviewed')
    generation = 2
    installDigest = 'sha512-second'
    const after = resolve(['law:test'])
    expect(after.proofLevel).toBe('internal-recorded')
    expect(after.reasons).toContain('host-stale')
    expect(after.hostGeneration).toBe(2)
  })

  it('reuses cached non-formal proofs without consulting the host and refreshes the cached UTC day', () => {
    const value = fixture()
    writeFileSync(value.path, JSON.stringify({ ...value.manifest, reviews: [] }))
    let hostCalls = 0
    const packageHost: LegalAssetHostPort = {
      currentGeneration: 3,
      reviewEligibility: () => {
        hostCalls += 1
        return { eligible: false }
      },
      isCurrent: generation => generation === 3,
    }
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-26T23:59:00.000Z'))
    const resolve = createLegalAssetProofResolver({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      host: () => packageHost,
    })
    const first = resolve(['law:test'])
    expect(resolve(['law:test'])).toBe(first)
    expect(first.reasons).toContain('review-missing')
    expect(hostCalls).toBe(0)

    vi.setSystemTime(new Date('2026-12-27T00:01:00.000Z'))
    const nextDay = resolve(['law:test'])
    expect(nextDay).not.toBe(first)
    expect(nextDay.reasons).toContain('review-missing')
    const explicit = resolve(['law:test'], '2026-12-28T12:00:00.000Z')
    expect(explicit).not.toBe(nextDay)
    expect(explicit.reasons).toContain('review-missing')
  })

  it('uses explicit dates ahead of the resolver clock and distinguishes fact ids containing separators', () => {
    const directValue = fixture()
    const direct = createLegalAssetProofResolver({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(directValue.path),
      host, now: () => new Date('2026-12-26T12:00:00.000Z'),
    })
    expect(direct(['law:test']).proofLevel).toBe('release-reviewed')
    expect(direct(['law:test'], new Date('2027-07-01T12:00:00.000Z'))).toMatchObject({
      proofLevel: 'internal-recorded', maintenanceStatus: 'overdue',
    })

    const value = fixture({ factId: 'law:a\nb' }, { id: 'law:a\nb' })
    const resolve = createLegalAssetProofResolver({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      host, now: () => '2026-12-26T12:00:00.000Z',
    })
    expect(resolve(['law:a\nb']).proofLevel).toBe('release-reviewed')
    const separated = resolve(['law:a', 'law:b'])
    expect(separated).toMatchObject({ proofLevel: 'internal-recorded', formalUseAllowed: false })
    expect(separated.reasons).toContain('fact-unknown')
  })

  it('returns host-unavailable from a formal resolver without a host source', () => {
    const value = fixture()
    const resolve = createLegalAssetProofResolver({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      now: () => new Date('2026-12-26T12:00:00.000Z'),
    })
    const proof = resolve(['law:test'])
    expect(proof).toMatchObject({ proofLevel: 'internal-recorded', formalUseAllowed: false })
    expect(proof.reasons).toContain('host-unavailable')
  })

  it('does not treat a package-authored reviewed flag as release evidence', () => {
    const value = fixture()
    const proof = resolveLegalAssetProof({
      packageId: '@deepseek-ai/dsh-patent-law', sourceRecords: loadLegalAssetRecords(value.path),
      usedFactIds: ['law:test'], now: '2026-12-26T12:00:00.000Z',
      trustMode: 'minimal',
    })
    expect(proof.proofLevel).toBe('internal-recorded')
    expect(proof.presentation.allowed).toBe(true)
    expect(proof.presentation.limitationKeys).toContain('patent.proof.limitation.no-offline-verification')
  })

  it('rejects externally-verifiable legal authority in the minimal trust mode', () => {
    expect(projectProofPresentation({
      trustMode: 'minimal', proofLevel: 'externally-verifiable', scenario: 'legal-authority',
    })).toMatchObject({ allowed: false, rejectionKey: 'patent.proof.rejection.exceeds-trust-mode' })
  })
})
