import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  approvalCaseId,
  cadReviewThreadDigest,
  serializeCadReviewThread,
  type ApprovalReceipt,
  type CadReviewThread,
} from '@deepseek-ai/dsh-patent-core'
import {
  createApprovalReceiptVerifier,
  putApprovalReceipt,
} from '@deepseek-ai/dsh-patent-workflow/artifacts'
import {
  appendAgentNote,
  closeReviewThread,
  relocateThreadsForSource,
} from '../src/figure/cad-review-thread-service.ts'

const KEY = 'review-thread-key'
const ISSUER = 'review-approver'
const CASE_ID = approvalCaseId('case-review')
const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function thread(status: CadReviewThread['status'] = 'open'): CadReviewThread {
  return {
    schemaVersion: 1,
    threadId: 'thread-1',
    scope: { scopeType: 'case', caseId: 'case-review' },
    componentId: 'cmp_bracket',
    ruleId: 'feature-center',
    sourceBundleRef: { ref: `cad_source_bundle@${'a'.repeat(64)}`, sha256: 'a'.repeat(64), mediaType: 'application/json' },
    status,
    messages: [{ authorRole: 'reviewer', authorLabel: '代理师', text: '请核对孔位', at: '2026-12-24T00:00:00.000Z' }],
    attachments: [{ ref: `figure-sources/${'b'.repeat(64)}.png`, sha256: 'b'.repeat(64), mediaType: 'image/png' }],
    locationHint: { point3d: [1, 2, 3], view: 'front' },
    ...(status === 'closed' ? { resolutionReceiptRef: `figure_review@${'c'.repeat(64)}` } : {}),
  }
}

function verifier() {
  return createApprovalReceiptVerifier({ trustedIssuers: [ISSUER], signatureKey: KEY })
}

describe('CAD review thread permissions and relocation', () => {
  it('lets an agent append only an addressed revision and ignores forged close fields', () => {
    const current = thread()
    const forged = {
      authorLabel: '绘图代理',
      text: '已调整孔位',
      at: '2026-12-24T01:00:00.000Z',
      status: 'closed',
      confirmedBy: '伪造代理师',
      resolutionReceiptRef: `figure_review@${'d'.repeat(64)}`,
    }
    const next = appendAgentNote(current, forged)
    expect(next.status).toBe('addressed')
    expect(next.messages).toHaveLength(current.messages.length + 1)
    expect(next.messages.slice(0, -1)).toEqual(current.messages)
    expect(next).not.toHaveProperty('resolutionReceiptRef')
    expect(next.parentRevisionSha256).toBe(cadReviewThreadDigest(current))
    expect(appendAgentNote(thread('closed'), { authorLabel: '代理', text: '补充说明', at: '2026-12-24T02:00:00.000Z' }).status).toBe('closed')
  })

  it('closes only with a valid evidence-confirmation receipt bound to the current thread digest', async () => {
    const caseDir = mkdtempSync(join(tmpdir(), 'dsh-review-close-'))
    tempDirs.push(caseDir)
    const current = thread()
    const receipt: ApprovalReceipt = {
      version: 1,
      caseId: CASE_ID,
      scope: 'evidence-confirmation',
      decision: 'approved',
      reviewer: '代理师',
      reviewedAt: '2026-12-24T03:00:00.000Z',
      issuer: ISSUER,
      evidenceDigest: cadReviewThreadDigest(current),
    }
    const stored = await putApprovalReceipt(caseDir, receipt, KEY)
    const closed = await closeReviewThread({
      thread: current,
      caseDir,
      caseId: CASE_ID,
      receiptRef: stored.receiptRef,
      approvals: verifier(),
    })
    expect(closed).toMatchObject({
      status: 'closed',
      resolutionReceiptRef: stored.receiptRef,
      parentRevisionSha256: cadReviewThreadDigest(current),
    })

    const changed = appendAgentNote(current, { authorLabel: '代理', text: '新说明', at: '2026-12-24T04:00:00.000Z' })
    await expect(closeReviewThread({
      thread: changed,
      caseDir,
      caseId: CASE_ID,
      receiptRef: stored.receiptRef,
      approvals: verifier(),
    })).rejects.toMatchObject({ code: 'digest-mismatch' })
    const wrongIssuerReceipt = await putApprovalReceipt(caseDir, { ...receipt, issuer: 'forged-reviewer' }, KEY)
    await expect(closeReviewThread({
      thread: current,
      caseDir,
      caseId: CASE_ID,
      receiptRef: wrongIssuerReceipt.receiptRef,
      approvals: verifier(),
    })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    const forgedReviewerReceipt = await putApprovalReceipt(caseDir, { ...receipt, reviewer: '伪造代理师' })
    await expect(closeReviewThread({
      thread: current,
      caseDir,
      caseId: CASE_ID,
      receiptRef: forgedReviewerReceipt.receiptRef,
      approvals: verifier(),
    })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    const wrongSignatureReceipt = await putApprovalReceipt(caseDir, receipt, 'wrong-signing-key')
    await expect(closeReviewThread({
      thread: current,
      caseDir,
      caseId: CASE_ID,
      receiptRef: wrongSignatureReceipt.receiptRef,
      approvals: verifier(),
    })).rejects.toMatchObject({ code: 'receipt-untrusted-issuer' })
    const rejectedReceipt = await putApprovalReceipt(caseDir, { ...receipt, decision: 'rejected' }, KEY)
    await expect(closeReviewThread({
      thread: current,
      caseDir,
      caseId: CASE_ID,
      receiptRef: rejectedReceipt.receiptRef,
      approvals: verifier(),
    })).rejects.toMatchObject({ code: 'approval-rejected' })
  })

  it('invalidates an ambiguous relocation as a new version while preserving the old object and content', async () => {
    const current = thread('closed')
    const oldBytes = serializeCadReviewThread(current)
    const newBundle = { ref: `cad_source_bundle@${'e'.repeat(64)}`, sha256: 'e'.repeat(64), mediaType: 'application/json' as const }
    const result = await relocateThreadsForSource({
      thread: current,
      newBundleRef: newBundle,
      providerId: 'cad-studio',
      cadObject: 'cad-studio://model/bracket@rev2/object/f1',
      rule: { ruleId: 'feature-center', kind: 'feature_center' },
      facade: {
        resolveObjects: async () => ({
          status: 'ambiguous',
          anchors: [{ ruleId: 'feature-center', point3d: [9, 9, 9], model: 0 }],
        }),
      },
    })
    expect(result.resolved).toBe(false)
    expect(result.thread.status).toBe('invalidated')
    expect(result.thread.sourceBundleRef).toEqual(newBundle)
    expect(result.thread.messages).toEqual(current.messages)
    expect(result.thread.attachments).toEqual(current.attachments)
    expect(result.thread.locationHint).toEqual(current.locationHint)
    expect(result.thread.parentRevisionSha256).toBe(cadReviewThreadDigest(current))
    expect(serializeCadReviewThread(current)).toBe(oldBytes)
  })

  it('updates the location on a unique relocation and reopens a previously closed thread', async () => {
    const current = thread('closed')
    const result = await relocateThreadsForSource({
      thread: current,
      newBundleRef: { ref: `cad_source_bundle@${'e'.repeat(64)}`, sha256: 'e'.repeat(64), mediaType: 'application/json' },
      providerId: 'cad-studio',
      cadObject: 'cad-studio://model/bracket@rev2/object/f1',
      rule: { ruleId: 'feature-center', kind: 'feature_center' },
      facade: {
        resolveObjects: async () => ({
          status: 'resolved',
          anchors: [{ ruleId: 'feature-center', point3d: [5, 6, 7], model: 0 }],
        }),
      },
    })
    expect(result.resolved).toBe(true)
    expect(result.thread.status).toBe('open')
    expect(result.thread).not.toHaveProperty('resolutionReceiptRef')
    expect(result.thread.locationHint?.point3d).toEqual([5, 6, 7])
  })
})
