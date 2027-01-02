import { describe, expect, it } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { approvalCaseId, receiptRef } from '@deepseek-ai/dsh-patent-core'
import type { ApprovalReceipt } from '@deepseek-ai/dsh-patent-core'
import {
  createApprovalReceiptVerifier,
  createScopedApprovalReceiptVerifier,
  putApprovalReceipt,
  putApprovalReceiptInStore,
  readApprovalReceipt,
  readApprovalReceiptFromStore,
  verifyApprovalReceipt,
} from '../src/artifacts/review.ts'
import { bindArtifactStore, createUnconfinedArtifactStore, putContentAddressed } from '../src/artifacts/store.ts'

/** 审批信封：内容寻址存储、逐字节重算与四类拒绝。 */

const TRUSTED = ['dsh-host']
const caseId = approvalCaseId('case-1')
const digest = (char: string) => char.repeat(64)

function receipt(overrides: { decision?: 'approved' | 'rejected'; issuer?: string } = {}): ApprovalReceipt {
  return {
    version: 1,
    caseId,
    scope: 'figure-semantic',
    decision: overrides.decision ?? 'approved',
    reviewer: 'user',
    reviewedAt: '2026-12-05T00:00:00.000Z',
    issuer: overrides.issuer ?? 'dsh-host',
    semanticDigest: digest('a'),
  }
}

async function withCase(run: (caseDir: string) => Promise<void>): Promise<void> {
  const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-'))
  try {
    await run(caseDir)
  } finally {
    rmSync(caseDir, { recursive: true, force: true })
  }
}

describe('approval receipt storage', () => {
  it('stores and verifies receipts through a scoped artifact port without case paths in calls', async () => {
    await withCase(async (caseDir) => {
      const scoped = bindArtifactStore(createUnconfinedArtifactStore(), caseDir)
      const value = receipt()
      const envelope = await putApprovalReceiptInStore(scoped, value)
      await expect(readApprovalReceiptFromStore(scoped, envelope.receiptRef)).resolves.toEqual(envelope)
      const verifier = createScopedApprovalReceiptVerifier(scoped, { trustedIssuers: TRUSTED })
      await expect(verifier.verify({
        caseDir: '/not-used-by-scoped-reader',
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).resolves.toEqual({ receiptRef: envelope.receiptRef, issuer: 'dsh-host', decision: 'approved' })
    })
  })

  it('stores insight-confirmation receipts under insight_confirmation and rejects the figure prefix', async () => {
    await withCase(async (caseDir) => {
      const value: ApprovalReceipt = {
        version: 1,
        caseId,
        scope: 'insight-confirmation',
        decision: 'approved',
        reviewer: 'user',
        reviewedAt: '2027-01-02T00:00:00.000Z',
        issuer: 'dsh-host',
        pfeDigest: digest('1'),
        sourceDigest: digest('2'),
        confirmedUnits: [{ unitId: 'T1', insight: '螺旋通道组织介质' }],
        acceptedCandidates: [],
      }
      const envelope = await putApprovalReceipt(caseDir, value, undefined, undefined, 'insight_confirmation')
      expect(envelope.receiptRef).toMatch(/^insight_confirmation@[0-9a-f]{64}$/)
      const stored = await readApprovalReceipt(caseDir, envelope.receiptRef, undefined, 'insight_confirmation')
      expect(stored).toEqual(envelope)
      await expect(readApprovalReceipt(caseDir, envelope.receiptRef)).rejects.toThrow(/必须以 figure_review 开头/)
      const expected = {
        scope: 'insight-confirmation' as const,
        pfeDigest: digest('1'),
        sourceDigest: digest('2'),
        confirmedUnits: [{ unitId: 'T1', insight: '螺旋通道组织介质' }],
        acceptedCandidates: [],
      }
      expect(verifyApprovalReceipt({ trustedIssuers: TRUSTED }, { caseId, envelope: stored, expected }))
        .toMatchObject({ decision: 'approved' })
    })
  })
  it('stores the canonical receipt under its own receiptRef and reads it back', async () => {
    await withCase(async (caseDir) => {
      const value = receipt()
      const envelope = await putApprovalReceipt(caseDir, value)
      expect(envelope.receiptRef).toBe(receiptRef(value))
      await expect(readApprovalReceipt(caseDir, envelope.receiptRef)).resolves.toEqual(envelope)
    })
  })

  it('rejects a ref of another artifact name', async () => {
    await withCase(async (caseDir) => {
      await expect(readApprovalReceipt(caseDir, `figure_acceptance@${digest('a')}`))
        .rejects.toMatchObject({ code: 'invalid-name' })
    })
  })

  it('rejects stored bytes that no longer match the ref', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt())
      const path = join(caseDir, 'artifacts', `${envelope.receiptRef}.json`)
      chmodSync(path, 0o644)
      writeFileSync(path, '{"tampered":true}')
      await expect(readApprovalReceipt(caseDir, envelope.receiptRef))
        .rejects.toMatchObject({ code: 'digest-mismatch' })
    })
  })
})

describe('approval receipt verifier', () => {
  it('rejects a signed receipt when the verifier key differs', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt(), 'signing-key')
      const verifier = createApprovalReceiptVerifier({
        trustedIssuers: TRUSTED,
        signatureKey: 'other-key',
      })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    })
  })

  it('maps a direct signature mismatch to an untrusted receipt', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt(), 'signing-key')
      expect(() => verifyApprovalReceipt(
        { trustedIssuers: TRUSTED, signatureKey: 'other-key' },
        {
          caseId,
          envelope,
          expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
        },
      )).toThrow(/签名/)
    })
  })

  it('reads the stored receipt and accepts a matching approved receipt', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt())
      const verifier = createApprovalReceiptVerifier({ trustedIssuers: TRUSTED })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).resolves.toEqual({ receiptRef: envelope.receiptRef, issuer: 'dsh-host', decision: 'approved' })
    })
  })

  it('rejects a missing stored receipt', async () => {
    await withCase(async (caseDir) => {
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: `figure_review@${digest('f')}`,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'artifact-unreadable' })
    })
  })

  it('maps non-JSON and non-object stored receipts to invalid-input', async () => {
    await withCase(async (caseDir) => {
      for (const text of ['not json', '[]']) {
        const stored = await putContentAddressed(caseDir, 'figure_review', text)
        await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
          caseDir,
          receiptRef: stored.ref,
          caseId,
          expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
        })).rejects.toMatchObject({ code: 'invalid-input' })
      }
    })
  })

  it('maps tampered receipt bytes to content-mismatch', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt())
      const path = join(caseDir, 'artifacts', `${envelope.receiptRef}.json`)
      chmodSync(path, 0o644)
      writeFileSync(path, '{"tampered":true}')
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'content-mismatch' })
    })
  })

  it('maps a ref of another artifact name to receipt-ref-mismatch', async () => {
    await withCase(async (caseDir) => {
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: `figure_acceptance@${digest('a')}`,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'receipt-ref-mismatch' })
    })
  })

  it('verifies figure-plan and evidence-confirmation scopes', async () => {
    await withCase(async (caseDir) => {
      const plan: ApprovalReceipt = {
        version: 1,
        caseId,
        scope: 'figure-plan',
        decision: 'approved',
        reviewer: 'user',
        reviewedAt: '2026-12-05T00:00:00.000Z',
        issuer: 'dsh-host',
        planDigest: digest('a'),
      }
      const planEnvelope = await putApprovalReceipt(caseDir, plan)
      const verifier = createApprovalReceiptVerifier({ trustedIssuers: TRUSTED })
      await expect(verifier.verify({
        caseDir,
        receiptRef: planEnvelope.receiptRef,
        caseId,
        expected: { scope: 'figure-plan', planDigest: digest('a') },
      })).resolves.toMatchObject({ decision: 'approved' })
      await expect(verifier.verify({
        caseDir,
        receiptRef: planEnvelope.receiptRef,
        caseId,
        expected: { scope: 'figure-plan', planDigest: digest('b') },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })

      const evidence: ApprovalReceipt = {
        version: 1,
        caseId,
        scope: 'evidence-confirmation',
        decision: 'approved',
        reviewer: 'user',
        reviewedAt: '2026-12-05T00:00:00.000Z',
        issuer: 'dsh-host',
        evidenceDigest: digest('c'),
      }
      const evidenceEnvelope = await putApprovalReceipt(caseDir, evidence)
      await expect(verifier.verify({
        caseDir,
        receiptRef: evidenceEnvelope.receiptRef,
        caseId,
        expected: { scope: 'evidence-confirmation', evidenceDigest: digest('c') },
      })).resolves.toMatchObject({ decision: 'approved' })
      await expect(verifier.verify({
        caseDir,
        receiptRef: evidenceEnvelope.receiptRef,
        caseId,
        expected: { scope: 'evidence-confirmation', evidenceDigest: digest('d') },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })

      const waiver: ApprovalReceipt = {
        version: 1,
        caseId,
        scope: 'cad-admission-waiver',
        decision: 'approved',
        reviewer: 'user',
        reviewedAt: '2026-12-05T00:00:00.000Z',
        issuer: 'dsh-host',
        waiverDigest: digest('e'),
      }
      const waiverEnvelope = await putApprovalReceipt(caseDir, waiver)
      await expect(verifier.verify({
        caseDir,
        receiptRef: waiverEnvelope.receiptRef,
        caseId,
        expected: { scope: 'cad-admission-waiver', waiverDigest: digest('e') },
      })).resolves.toMatchObject({ decision: 'approved' })
      await expect(verifier.verify({
        caseDir,
        receiptRef: waiverEnvelope.receiptRef,
        caseId,
        expected: { scope: 'cad-admission-waiver', waiverDigest: digest('f') },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })
    })
  })

  it('enforces an independent waiver issuer instead of reusing the general approval issuer', async () => {
    await withCase(async (caseDir) => {
      const verifier = createApprovalReceiptVerifier({
        trustedIssuers: ['general-authority'],
        trustedIssuersByScope: { 'cad-admission-waiver': ['waiver-authority'] },
        signatureKey: 'shared-deployment-key',
      })
      const forgedWaiver: ApprovalReceipt = {
        version: 1,
        caseId,
        scope: 'cad-admission-waiver',
        decision: 'approved',
        reviewer: 'user',
        reviewedAt: '2026-12-05T00:00:00.000Z',
        issuer: 'general-authority',
        waiverDigest: digest('a'),
      }
      const forged = await putApprovalReceipt(caseDir, forgedWaiver, 'shared-deployment-key')
      await expect(verifier.verify({
        caseDir,
        receiptRef: forged.receiptRef,
        caseId,
        expected: { scope: 'cad-admission-waiver', waiverDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })

      const genuineWaiver = { ...forgedWaiver, issuer: 'waiver-authority' }
      const genuine = await putApprovalReceipt(caseDir, genuineWaiver, 'shared-deployment-key')
      await expect(verifier.verify({
        caseDir,
        receiptRef: genuine.receiptRef,
        caseId,
        expected: { scope: 'cad-admission-waiver', waiverDigest: digest('a') },
      })).resolves.toMatchObject({ issuer: 'waiver-authority', decision: 'approved' })
    })
  })

  it('rejects an untrusted issuer', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt({ issuer: 'somewhere-else' }))
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    })
  })

  it('rejects reuse in another case', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt())
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId: approvalCaseId('case-2'),
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'case-mismatch' })
    })
  })

  it('rejects reuse under another scope', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt())
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-plan', planDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'scope-mismatch' })
    })
  })

  it('rejects a matching scope with a different digest', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt())
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('b') },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })
    })
  })

  it('rejects a delivery receipt when the delivered SVG bytes changed', async () => {
    const value: ApprovalReceipt = {
      version: 1,
      caseId,
      scope: 'figure-delivery',
      decision: 'approved',
      reviewer: 'user',
      reviewedAt: '2026-12-05T00:00:00.000Z',
      issuer: 'dsh-host',
      artifactDigest: digest('c'),
      semanticDigest: digest('a'),
      deliveredSvgSha256: digest('d'),
    }
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, value)
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: {
          scope: 'figure-delivery',
          artifactDigest: digest('c'),
          semanticDigest: digest('a'),
          deliveredSvgSha256: digest('e'),
        },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })
    })
  })

  it('verifies filing-formal receipts against delivery profile and draft digest', async () => {
    const value: ApprovalReceipt = {
      version: 1,
      caseId,
      scope: 'filing-formal',
      deliveryProfile: 'formal',
      draftDigest: `sha256:${digest('f')}`,
      decision: 'approved',
      reviewer: 'user',
      reviewedAt: '2026-12-05T00:00:00.000Z',
      issuer: 'dsh-host',
    }
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, value)
      const verifier = createApprovalReceiptVerifier({ trustedIssuers: TRUSTED })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'filing-formal', deliveryProfile: 'formal', draftDigest: `sha256:${digest('f')}` },
      })).resolves.toMatchObject({ decision: 'approved' })
      await expect(verifier.verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'filing-formal', deliveryProfile: 'formal', draftDigest: `sha256:${digest('0')}` },
      })).rejects.toMatchObject({ code: 'digest-mismatch' })
    })
  })

  it('rejects a rejected decision even when every digest matches', async () => {
    await withCase(async (caseDir) => {
      const envelope = await putApprovalReceipt(caseDir, receipt({ decision: 'rejected' }))
      await expect(createApprovalReceiptVerifier({ trustedIssuers: TRUSTED }).verify({
        caseDir,
        receiptRef: envelope.receiptRef,
        caseId,
        expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
      })).rejects.toMatchObject({ code: 'approval-rejected' })
    })
  })
})

describe('approval receipt envelope verification', () => {
  it('rejects an envelope whose receiptRef was retargeted', () => {
    const envelope = { version: 1 as const, receiptRef: `figure_review@${digest('c')}`, receipt: receipt() }
    let failure: unknown
    try {
      verifyApprovalReceipt(
        { trustedIssuers: TRUSTED },
        { caseId, envelope, expected: { scope: 'figure-semantic', semanticDigest: digest('a') } },
      )
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({ code: 'receipt-ref-mismatch' })
  })

  it('maps a malformed receipt to invalid-input', () => {
    let failure: unknown
    try {
      verifyApprovalReceipt(
        { trustedIssuers: TRUSTED },
        {
          caseId,
          envelope: {
            version: 1,
            receiptRef: `figure_review@${digest('a')}`,
            receipt: { version: 1 } as never,
          },
          expected: { scope: 'figure-semantic', semanticDigest: digest('a') },
        },
      )
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({ code: 'invalid-input' })
  })
})
