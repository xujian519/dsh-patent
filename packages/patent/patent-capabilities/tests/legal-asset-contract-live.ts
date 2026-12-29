/** Executable M-01 probe for 48 source facts, host eligibility switching, and query latency. */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  createLegalAssetProofResolver,
  loadLegalAssetRecords,
  type LegalAssetFactSource,
  type LegalAssetHostPort,
  type LegalAssetReviewRecord,
  type LegalAssetSourceManifest,
} from '../src/legal-asset-records.ts'

const FACT_COUNT = 48
const QUERY_SAMPLES = 1_000
const COLD_LOAD_LIMIT_MS = 300
const QUERY_P95_LIMIT_MS = 5

function round(value: number): number {
  return Number(value.toFixed(6))
}

function p95(samples: readonly number[]): number {
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? Number.NaN
}

function createFixture(): { readonly root: string; readonly manifestPath: string; readonly digest: string } {
  const root = mkdtempSync(join(tmpdir(), 'legal-asset-live-'))
  mkdirSync(join(root, 'assets'), { recursive: true })
  const sourceText = 'Official legal source used by the M-01 contract probe.\n'
  writeFileSync(join(root, 'assets/source.txt'), sourceText)
  const digest = `sha256-${createHash('sha256').update(sourceText).digest('base64')}`
  const facts: LegalAssetFactSource[] = Array.from({ length: FACT_COUNT }, (_, index) => ({
    id: `law:probe:${String(index).padStart(2, '0')}`,
    title: `Probe legal fact ${String(index + 1)}`,
    sourceFile: 'assets/source.txt',
    sourceVersion: '2026-probe',
    effectiveFrom: null,
    effectiveTo: null,
    contentDigest: digest,
    acquisition: 'mechanical-transcription',
    transcribedAt: '2026-12-26',
    nextReviewOn: '2027-12-31',
  }))
  const reviews: LegalAssetReviewRecord[] = facts.map(fact => ({
    factId: fact.id,
    decision: 'reviewed',
    reviewer: 'Injected Contract Test Reviewer',
    reviewedAt: '2026-12-20T00:00:00.000Z',
    reviewScope: 'Injected contract fixture, not a human legal review',
    sourceDigest: digest,
    sourceVersion: fact.sourceVersion,
  }))
  const manifest: LegalAssetSourceManifest = {
    schemaVersion: 1,
    packageId: '@deepseek-ai/dsh-patent-law',
    assetVersion: '2026-probe',
    maintenanceOwner: 'contract-probe',
    facts,
    reviews,
  }
  const manifestPath = join(root, 'assets/source-records.json')
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return { root, manifestPath, digest }
}

async function main(): Promise<void> {
  const fixture = createFixture()
  try {
    const coldStarted = performance.now()
    const records = loadLegalAssetRecords(fixture.manifestPath, {
      expectedPackageId: '@deepseek-ai/dsh-patent-law',
      sourceRoot: fixture.root,
    })
    const coldLoadMs = performance.now() - coldStarted
    assert.deepEqual(records.issues, [])
    assert.equal(records.manifest?.facts.length, FACT_COUNT)

    let trusted = false
    const generation = 7
    const packageHost: LegalAssetHostPort = {
      currentGeneration: generation,
      reviewEligibility: () => ({
        eligible: trusted,
        ...(trusted ? {} : { reason: 'no-release-evidence' }),
        record: {
          generation,
          version: '0.4.0-rc.2',
          installDigest: fixture.digest,
          releaseEvidenceRef: 'test-only:contract-probe',
          releaseEvidencePackageIntegrity: fixture.digest,
          releaseEvidenceChannel: 'contract-probe',
        },
      }),
      isCurrent: current => current === generation,
    }
    const factIds = records.manifest.facts.map(fact => fact.id)
    const resolve = createLegalAssetProofResolver({
      packageId: '@deepseek-ai/dsh-patent-law',
      sourceRecords: records,
      host: () => packageHost,
    })
    const untrusted = resolve(factIds, '2026-12-26T12:00:00.000Z')
    assert.equal(untrusted.proofLevel, 'internal-recorded')
    assert.equal(untrusted.formalUseAllowed, false)
    assert.deepEqual(untrusted.reasons, ['host-ineligible'])

    trusted = true
    const trustedProof = resolve(factIds, '2026-12-26T12:00:00.000Z')
    assert.equal(trustedProof.proofLevel, 'release-reviewed')
    assert.equal(trustedProof.formalUseAllowed, true)
    assert.equal(trustedProof.reviewedFactIds.length, FACT_COUNT)
    assert.deepEqual(trustedProof.reasons, [])

    for (let index = 0; index < 20; index += 1) resolve(factIds, '2026-12-26T12:00:00.000Z')
    const samples: number[] = []
    for (let index = 0; index < QUERY_SAMPLES; index += 1) {
      const started = performance.now()
      resolve(factIds, '2026-12-26T12:00:00.000Z')
      samples.push(performance.now() - started)
    }
    const queryP95Ms = p95(samples)
    const queryMaxMs = Math.max(...samples)
    assert.ok(coldLoadMs <= COLD_LOAD_LIMIT_MS, `cold load ${String(coldLoadMs)} ms exceeds ${String(COLD_LOAD_LIMIT_MS)} ms`)
    assert.ok(queryP95Ms <= QUERY_P95_LIMIT_MS, `query p95 ${String(queryP95Ms)} ms exceeds ${String(QUERY_P95_LIMIT_MS)} ms`)

    console.log(JSON.stringify({
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      factCount: FACT_COUNT,
      querySamples: QUERY_SAMPLES,
      coldLoadMs: round(coldLoadMs),
      queryP95Ms: round(queryP95Ms),
      queryMaxMs: round(queryMaxMs),
      untrusted: { proofLevel: untrusted.proofLevel, reasons: untrusted.reasons },
      trusted: {
        proofLevel: trustedProof.proofLevel,
        formalUseAllowed: trustedProof.formalUseAllowed,
        reviewedFacts: trustedProof.reviewedFactIds.length,
      },
    }, null, 2))
  } finally {
    rmSync(fixture.root, { recursive: true, force: true })
  }
}

await main()
