import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createDetachedSessionSync } from '@deepseek-ai/dsh-agent-loop-testkit'
import {
  FILING_DRAFT_PROJECTION_VERSION,
  FigureCapabilityError,
  buildFilingReviewReceipt,
  canonicalJson,
  filingReviewReceiptRef,
  sha256Hex,
  type FilingReviewReceipt,
} from '@deepseek-ai/dsh-patent-core'
import {
  bindArtifactStore,
  createFilingReviewReceiptVerifier,
  createScopedFilingReviewReceiptVerifier,
  createUnconfinedArtifactStore,
  putContentAddressed,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { appendFilingReviewEvent, verifyFilingReviewReceipt } from '../src/artifacts/filing-review.ts'

const DIGEST = `sha256:${'a'.repeat(64)}`

const dirs: string[] = []

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function makeCase(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-filing-review-'))
  dirs.push(dir)
  return dir
}

function state(): Record<string, unknown> {
  return {
    profile: 'filing',
    spec_check_passed: true,
    figure_consistency_status: 'passed',
    enablement_passed: true,
    claim_breadth_passed: true,
    draft_review_passed: true,
    revision_ledger_reconciliation: { roundCount: 1, persisting: 0, dismissed: 0, unclassified: 0 },
    legal_gaps_passed: true,
    draft_quality_matrix: { passedAll: true, failed: 0, unassessed: 0 },
  }
}

function receipt(): FilingReviewReceipt {
  return buildFilingReviewReceipt({
    caseId: 'CN-Q5-0001',
    draftDigest: DIGEST,
    projectionVersion: FILING_DRAFT_PROJECTION_VERSION,
    completed: true,
    degradedSteps: [],
    state: state(),
  })
}

async function codeOf(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn()
  } catch (error) {
    if (error instanceof FigureCapabilityError) return error.code
    throw error
  }
  throw new Error('expected FigureCapabilityError')
}

describe('filing review receipt storage and verification', () => {
  it('verifies a receipt through a scoped artifact port without reading the legacy directory', async () => {
    const dir = await makeCase()
    const value = receipt()
    const scoped = bindArtifactStore(createUnconfinedArtifactStore(), dir)
    const stored = await scoped.putContentAddressed('filing_review', canonicalJson(value))
    const verifier = createScopedFilingReviewReceiptVerifier(scoped)
    await expect(verifier.verify({
      caseDir: '/not-used-by-scoped-reader',
      receiptRef: stored.ref,
      caseId: value.caseId,
      draftDigest: value.draftDigest,
      projectionVersion: 1,
    })).resolves.toEqual({ receiptRef: stored.ref, receipt: value })
  })

  it('reads the content-addressed receipt and verifies case, projection and draft digest', async () => {
    const dir = await makeCase()
    const value = receipt()
    const stored = await putContentAddressed(dir, 'filing_review', canonicalJson(value))
    expect(stored.ref).toBe(filingReviewReceiptRef(value))
    const request = {
      caseDir: dir,
      receiptRef: stored.ref,
      caseId: value.caseId,
      draftDigest: value.draftDigest,
      projectionVersion: 1,
    }
    const verifier = createFilingReviewReceiptVerifier()
    const verified = await verifier.verify(request)
    expect(verified).toEqual({ receiptRef: stored.ref, receipt: value })
    expect(await verifyFilingReviewReceipt(request)).toEqual(verified)
  })

  it('rejects wrong refs, missing files and tampered bytes', async () => {
    const dir = await makeCase()
    const value = receipt()
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: 'not-a-ref', caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('receipt-ref-mismatch')
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: `figure_review@${'a'.repeat(64)}`, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('receipt-ref-mismatch')
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: `filing_review@${'0'.repeat(64)}`, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('artifact-unreadable')
    const stored = await putContentAddressed(dir, 'filing_review', canonicalJson(value))
    const storedPath = join(dir, 'artifacts', `${stored.ref}.json`)
    await chmod(storedPath, 0o644)
    await writeFile(storedPath, canonicalJson({ ...value, failed: 1 }))
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: stored.ref, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('content-mismatch')
  })

  it('rejects noncanonical, malformed and semantically inconsistent receipts', async () => {
    const dir = await makeCase()
    const value = receipt()
    const pretty = JSON.stringify(value, null, 2)
    const prettyRef = (await putContentAddressed(dir, 'filing_review', pretty)).ref
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: prettyRef, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('receipt-ref-mismatch')

    const invalidJson = (await putContentAddressed(dir, 'filing_review', '{')).ref
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: invalidJson, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('invalid-input')

    const dirRef = `filing_review@${'1'.repeat(64)}`
    await mkdir(join(dir, 'artifacts', `${dirRef}.json`), { recursive: true })
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: dirRef, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('artifact-unreadable')

    const badShape = (await putContentAddressed(dir, 'filing_review', canonicalJson({ version: 2 }))).ref
    expect(await codeOf(() => verifyFilingReviewReceipt({
      caseDir: dir, receiptRef: badShape, caseId: value.caseId, draftDigest: DIGEST, projectionVersion: 1,
    }))).toBe('invalid-input')
  })

  it('distinguishes cross-case, projection-version and stale-draft mismatches', async () => {
    const dir = await makeCase()
    const value = receipt()
    const stored = await putContentAddressed(dir, 'filing_review', canonicalJson(value))
    const base = {
      caseDir: dir,
      receiptRef: stored.ref,
      caseId: value.caseId,
      draftDigest: value.draftDigest,
      projectionVersion: 1,
    }
    expect(await codeOf(() => verifyFilingReviewReceipt({ ...base, caseId: 'CN-Q5-0002' }))).toBe('case-mismatch')
    expect(await codeOf(() => verifyFilingReviewReceipt({ ...base, projectionVersion: 2 }))).toBe('digest-mismatch')
    expect(await codeOf(() => verifyFilingReviewReceipt({
      ...base,
      draftDigest: `sha256:${'b'.repeat(64)}`,
    }))).toBe('digest-mismatch')
    expect(sha256Hex(canonicalJson(value))).toBe(stored.digest)
  })
})

describe('filing review session event', () => {
  it('is ignorable, carries the receipt, and is a no-op without an agent', () => {
    const session = createDetachedSessionSync(SessionId('filing-review-event'))
    const value = receipt()
    const report = { receiptRef: filingReviewReceiptRef(value), receipt: value }
    expect(() => { appendFilingReviewEvent(undefined, report) }).not.toThrow()
    appendFilingReviewEvent({ session }, report)
    appendFilingReviewEvent({ session }, report, 'run-1')
    const events = session.snapshotEvents().filter(item => item.type === 'patent/filing-review')
    expect(events).toHaveLength(2)
    expect(events[0]?.ignorable).toBe(true)
    expect(events[0]?.data).toMatchObject({ manifestId: 'patent_filing_review_v1', receiptRef: report.receiptRef })
    expect(events[0]?.data).not.toHaveProperty('runId')
    expect(events[1]?.data).toMatchObject({ manifestId: 'patent_filing_review_v1', runId: 'run-1', receiptRef: report.receiptRef })
  })
})
