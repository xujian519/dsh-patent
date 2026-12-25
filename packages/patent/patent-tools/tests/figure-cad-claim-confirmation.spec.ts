import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  approvalCaseId,
  cadClaimConfirmationDigest,
  type ApprovalReceipt,
  type CadClaimConfirmation,
  type CadClaimDecision,
} from '@deepseek-ai/dsh-patent-core'
import {
  createApprovalReceiptVerifier,
  putApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { verifyCadClaimConfirmation } from '../src/figure/cad-claim-confirmation.ts'

const KEY = 'test-cad-confirmation-key'
const ISSUER = 'human-reviewer'
const CASE_ID = approvalCaseId('case-m3')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function confirmation(decision: CadClaimDecision = 'supported'): CadClaimConfirmation {
  return {
    version: 1,
    caseId: CASE_ID,
    conclusions: [{
      featureRef: 'claim_1/feature_1',
      factSha256: 'a'.repeat(64),
      decision,
      rationale: '底板贯穿孔与权项限定相对应',
    }],
    bundleSha256: 'b'.repeat(64),
    mappingSha256: 'c'.repeat(64),
    stateSha256: 'd'.repeat(64),
  }
}

function currentOf(payload: CadClaimConfirmation) {
  const { version: _version, caseId: _caseId, ...current } = payload
  return current
}

function receipt(payload: CadClaimConfirmation, issuer = ISSUER): ApprovalReceipt {
  return {
    version: 1,
    caseId: CASE_ID,
    scope: 'evidence-confirmation',
    decision: 'approved',
    reviewer: '代理师',
    reviewedAt: '2026-12-24T00:00:00.000Z',
    issuer,
    evidenceDigest: cadClaimConfirmationDigest(payload),
  }
}

function verifier() {
  return createApprovalReceiptVerifier({ trustedIssuers: [ISSUER], signatureKey: KEY })
}

async function signedConfirmation(payload: CadClaimConfirmation): Promise<{ caseDir: string; receiptRef: string }> {
  const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-confirmation-'))
  tempDirs.push(caseDir)
  const stored = await putApprovalReceipt(caseDir, receipt(payload), KEY)
  return { caseDir, receiptRef: stored.receiptRef }
}

describe('CAD claim evidence confirmation', () => {
  it('verifies a real HMAC evidence-confirmation receipt against the canonical payload', async () => {
    const payload = confirmation()
    const { caseDir, receiptRef } = await signedConfirmation(payload)
    const result = await verifyCadClaimConfirmation({
      caseDir,
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
      receiptRef,
      approvals: verifier(),
    })
    expect(result.status).toBe('confirmed')
    expect(result.evidenceDigest).toBe(cadClaimConfirmationDigest(payload))
    expect(result.issuer).toBe(ISSUER)
    expect(result.conclusions[0]?.confirmed).toBe(true)
  })

  it.each(['fact', 'bundle', 'mapping', 'state'] as const)(
    'marks the old confirmation stale when the current %s identity changes',
    async (field) => {
      const payload = confirmation()
      const { caseDir, receiptRef } = await signedConfirmation(payload)
      const current = currentOf(payload)
      let changed = current
      if (field === 'fact') {
        changed = { ...current, conclusions: current.conclusions.map(item => ({ ...item, factSha256: 'e'.repeat(64) })) }
      } else if (field === 'bundle') {
        changed = { ...current, bundleSha256: 'e'.repeat(64) }
      } else if (field === 'mapping') {
        changed = { ...current, mappingSha256: 'e'.repeat(64) }
      } else {
        changed = { ...current, stateSha256: 'e'.repeat(64) }
      }
      const result = await verifyCadClaimConfirmation({
        caseDir,
        expectedCaseId: CASE_ID,
        confirmation: payload,
        current: changed,
        receiptRef,
        approvals: verifier(),
      })
      expect(result.status).toBe('stale')
      expect(result.currentEvidenceDigest).not.toBe(result.evidenceDigest)
      expect(result.conclusions.every(item => !item.confirmed)).toBe(true)
    },
  )

  it('rejects plain confirmedBy fields, missing receipts, unsigned receipts and wrong issuers', async () => {
    const payload = confirmation()
    const withoutReceipt = await verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
    })
    expect(withoutReceipt.status).toBe('unconfirmed')
    await expect(verifyCadClaimConfirmation({
      caseDir: '/unused',
      expectedCaseId: CASE_ID,
      confirmation: { ...payload, confirmedBy: '伪造代理师' } as never,
      current: currentOf(payload),
    })).rejects.toThrow(/confirmedBy/u)

    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-cad-confirmation-'))
    tempDirs.push(caseDir)
    const unsigned = await putApprovalReceipt(caseDir, receipt(payload))
    expect((await verifyCadClaimConfirmation({
      caseDir,
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
      receiptRef: unsigned.receiptRef,
      approvals: verifier(),
    })).status).toBe('unconfirmed')
    const wrongIssuer = await putApprovalReceipt(caseDir, receipt(payload, 'other-issuer'), KEY)
    expect((await verifyCadClaimConfirmation({
      caseDir,
      expectedCaseId: CASE_ID,
      confirmation: payload,
      current: currentOf(payload),
      receiptRef: wrongIssuer.receiptRef,
      approvals: verifier(),
    })).status).toBe('unconfirmed')
  })

  it.each(['unsupported', 'pending'] as const)(
    'does not report a valid receipt as confirmed when its decision is %s',
    async (decision) => {
      const payload = confirmation(decision)
      const { caseDir, receiptRef } = await signedConfirmation(payload)
      const result = await verifyCadClaimConfirmation({
        caseDir,
        expectedCaseId: CASE_ID,
        confirmation: payload,
        current: currentOf(payload),
        receiptRef,
        approvals: verifier(),
      })
      expect(result.status).toBe(decision)
      expect(result.conclusions.every(item => !item.confirmed)).toBe(true)
      expect(result.conclusions[0]?.decision).toBe(decision)
    },
  )

  it('does not derive a supported decision from an observed fact hash alone', async () => {
    const pending = confirmation('pending')
    const { caseDir, receiptRef } = await signedConfirmation(pending)
    const result = await verifyCadClaimConfirmation({
      caseDir,
      expectedCaseId: CASE_ID,
      confirmation: pending,
      current: currentOf(pending),
      receiptRef,
      approvals: verifier(),
    })
    expect(result.status).toBe('pending')
    expect(result.conclusions[0]?.decision).toBe('pending')
    expect(result.conclusions[0]?.confirmed).toBe(false)
  })
})
