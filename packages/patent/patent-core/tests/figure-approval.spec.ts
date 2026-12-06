import { describe, expect, it } from 'vitest'
import {
  approvalCaseId,
  ApprovalReceiptError,
  assertApprovalReceiptEnvelope,
  parseApprovalReceiptEnvelopeJson,
  readApprovalReceiptVersion,
} from '../src/figure/approval.ts'
import { receiptRef } from '../src/figure/digest.ts'
import type { ApprovalReceipt, ApprovalReceiptEnvelope } from '../src/figure/approval.ts'

/** 审批 receipt：四类 scope 的摘要绑定、版本分派与信封自校验。 */

const caseId = approvalCaseId('case-1')
const digest = (char: string) => char.repeat(64)

function receipt(scope: ApprovalReceipt['scope'] = 'figure-semantic'): ApprovalReceipt {
  const base = {
    version: 1 as const,
    caseId,
    decision: 'approved' as const,
    reviewer: 'user',
    reviewedAt: '2026-12-05T00:00:00.000Z',
    issuer: 'dsh-host',
  }
  switch (scope) {
    case 'figure-plan':
      return { ...base, scope, planDigest: digest('a') }
    case 'figure-semantic':
      return { ...base, scope, semanticDigest: digest('b') }
    case 'figure-delivery':
      return {
        ...base,
        scope,
        artifactDigest: digest('c'),
        semanticDigest: digest('b'),
        deliveredSvgSha256: digest('d'),
      }
    case 'evidence-confirmation':
      return { ...base, scope, evidenceDigest: digest('e') }
  }
}

function envelopeOf(value: ApprovalReceipt): ApprovalReceiptEnvelope {
  return { version: 1, receiptRef: receiptRef(value), receipt: value }
}

describe('approval receipts', () => {
  it('computes a canonical ref over the receipt payload for every scope', () => {
    for (const scope of ['figure-plan', 'figure-semantic', 'figure-delivery', 'evidence-confirmation'] as const) {
      const envelope = envelopeOf(receipt(scope))
      expect(envelope.receiptRef).toMatch(/^figure_review@[0-9a-f]{64}$/)
      expect(() => { assertApprovalReceiptEnvelope(envelope) }).not.toThrow()
      expect(parseApprovalReceiptEnvelopeJson(JSON.stringify(envelope))).toEqual(envelope)
    }
  })

  it('rejects a receiptRef that does not cover the receipt', () => {
    const envelope = envelopeOf(receipt())
    expect(() => {
      assertApprovalReceiptEnvelope({
        ...envelope,
        receiptRef: `figure_review@${'0'.repeat(64)}`,
      })
    }).toThrow(ApprovalReceiptError)
  })

  it('rejects unknown versions and short refs', () => {
    expect(() => readApprovalReceiptVersion({ version: 2 })).toThrow(/只接受 1/)
    const envelope = envelopeOf(receipt())
    expect(() => {
      assertApprovalReceiptEnvelope({
        ...envelope,
        receiptRef: `figure_review@${envelope.receiptRef.slice(-12)}`,
      })
    }).toThrow(/64 位摘要/)
  })

  it('rejects malformed scope digests and missing reviewers', () => {
    const envelope = envelopeOf(receipt())
    const parse = (patch: Record<string, unknown>) =>
      parseApprovalReceiptEnvelopeJson(JSON.stringify({ ...envelope, receipt: { ...envelope.receipt, ...patch } }))
    expect(() => parse({ semanticDigest: 'abc' })).toThrow(/semanticDigest/)
    expect(() => parse({ reviewer: '' })).toThrow(/reviewer/)
    expect(() => parse({ reviewedAt: 'not-a-time' })).toThrow(/reviewedAt/)
  })

  it('rejects non-object JSON instead of guessing', () => {
    expect(() => parseApprovalReceiptEnvelopeJson('[]')).toThrow(/JSON 对象/)
    expect(() => parseApprovalReceiptEnvelopeJson('not json')).toThrow(/合法 JSON/)
  })
})
