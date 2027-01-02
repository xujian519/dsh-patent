import { describe, expect, it } from 'vitest'
import {
  approvalCaseId,
  approvalReceiptSignature,
  ApprovalReceiptError,
  assertApprovalReceipt,
  assertApprovalReceiptEnvelope,
  parseApprovalReceiptEnvelopeJson,
  readApprovalReceiptVersion,
  resolveApprovalSignerSettings,
  signApprovalReceipt,
  verifyApprovalReceiptSignature,
} from '../src/figure/approval.ts'
import { receiptRef } from '../src/figure/digest.ts'
import type { ApprovalReceipt, ApprovalReceiptEnvelope } from '../src/figure/approval.ts'

/** 审批 receipt：六类 scope 的摘要绑定、版本分派与信封自校验。 */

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
    case 'cad-admission-waiver':
      return { ...base, scope, waiverDigest: digest('9') }
    case 'filing-formal':
      return { ...base, scope, deliveryProfile: 'formal', draftDigest: `sha256:${digest('f')}` }
    case 'insight-confirmation':
      return {
        ...base,
        scope,
        pfeDigest: digest('1'),
        sourceDigest: digest('2'),
        confirmedUnits: [{ unitId: 'T1', insight: '机制层认知' }],
        acceptedCandidates: [],
      }
  }
}

function envelopeOf(value: ApprovalReceipt): ApprovalReceiptEnvelope {
  return { version: 1, receiptRef: receiptRef(value), receipt: value }
}

describe('approval receipts', () => {
  it('computes a canonical ref over the receipt payload for every scope', () => {
    for (const scope of ['figure-plan', 'figure-semantic', 'figure-delivery', 'evidence-confirmation', 'filing-formal', 'cad-admission-waiver'] as const) {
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
    expect(() => parse({ caseId: '' })).toThrow(/caseId/)
    expect(() => parse({ caseId: 42 })).toThrow(/caseId/)
    expect(() => parse({ semanticDigest: 'abc' })).toThrow(/semanticDigest/)
    expect(() => parse({ reviewer: '' })).toThrow(/reviewer/)
    expect(() => parse({ reviewer: ' \t' })).toThrow(/reviewer/)
    expect(() => parse({ issuer: ' \n' })).toThrow(/issuer/)
    expect(() => parse({ reviewedAt: 'not-a-time' })).toThrow(/reviewedAt/)
  })

  it('validates filing-formal profile and prefixed draft digest', () => {
    const envelope = envelopeOf(receipt('filing-formal'))
    const parse = (patch: Record<string, unknown>) =>
      parseApprovalReceiptEnvelopeJson(JSON.stringify({ ...envelope, receipt: { ...envelope.receipt, ...patch } }))
    expect(() => parse({ deliveryProfile: 'review' })).toThrow(/deliveryProfile/)
    expect(() => parse({ draftDigest: digest('f') })).toThrow(/draftDigest/)
    expect(() => parse({ draftDigest: `sha256:${'A'.repeat(64)}` })).toThrow(/draftDigest/)
  })

  it('rejects non-object JSON instead of guessing', () => {
    expect(() => parseApprovalReceiptEnvelopeJson('[]')).toThrow(/JSON 对象/)
    expect(() => parseApprovalReceiptEnvelopeJson('not json')).toThrow(/合法 JSON/)
  })

  it('rejects non-object receipts, bad scopes and decisions, and malformed signatures', () => {
    expect(() => { assertApprovalReceipt(null as never) }).toThrow(/JSON 对象/)
    expect(() => { assertApprovalReceiptEnvelope(null as never) }).toThrow(/JSON 对象/)
    const envelope = envelopeOf(receipt())
    const parse = (patch: Record<string, unknown>) =>
      parseApprovalReceiptEnvelopeJson(JSON.stringify({ ...envelope, receipt: { ...envelope.receipt, ...patch } }))
    expect(() => parse({ scope: 'unknown' })).toThrow(/scope/)
    expect(() => parse({ decision: 'maybe' })).toThrow(/decision/)
    expect(() => parse({ signature: 'short' })).toThrow(/signature/)
  })

  it('rejects a receipt whose version is not 1', () => {
    const envelope = envelopeOf(receipt())
    expect(() => parseApprovalReceiptEnvelopeJson(JSON.stringify({
      ...envelope,
      receipt: { ...envelope.receipt, version: 2 },
    }))).toThrow(/只接受 1/)
  })

  it('verifies HMAC signatures when a deployment key is configured', () => {
    const key = 'deployment-secret'
    const signed = signApprovalReceipt(receipt(), key)
    expect(signed.signature).toBe(approvalReceiptSignature(receipt(), key))
    expect(verifyApprovalReceiptSignature(signed, key)).toBe(true)
    const envelope = { version: 1 as const, receiptRef: receiptRef(signed), receipt: signed }
    expect(() => { assertApprovalReceiptEnvelope(envelope, key) }).not.toThrow()
    expect(() => { assertApprovalReceiptEnvelope(envelope) }).not.toThrow()
    const unsigned = receipt()
    expect(() => {
      assertApprovalReceiptEnvelope({ version: 1, receiptRef: receiptRef(unsigned), receipt: unsigned }, key)
    }).toThrow(/签名/)
    const tampered = { ...signed, signature: '0'.repeat(64) }
    expect(() => {
      assertApprovalReceiptEnvelope({ version: 1, receiptRef: receiptRef(tampered), receipt: tampered }, key)
    }).toThrow(/签名/)
    expect(verifyApprovalReceiptSignature(signed, 'other-key')).toBe(false)
  })

  it('rejects an empty deployment key instead of signing with it', () => {
    expect(() => approvalReceiptSignature(receipt(), '')).toThrow(/密钥不能为空/)
    expect(() => signApprovalReceipt(receipt(), '')).toThrow(/密钥不能为空/)
    expect(() => verifyApprovalReceiptSignature(receipt(), '')).toThrow(/密钥不能为空/)
    expect(() => verifyApprovalReceiptSignature(signApprovalReceipt(receipt(), 'key'), '')).toThrow(/密钥不能为空/)
    for (const blank of [' ', '\t', '\n']) {
      expect(() => approvalReceiptSignature(receipt(), blank)).toThrow(/密钥不能为空/)
      expect(() => verifyApprovalReceiptSignature(signApprovalReceipt(receipt(), 'key'), blank)).toThrow(/密钥不能为空/)
    }
    const padded = ' padded-key '
    const signed = signApprovalReceipt(receipt(), padded)
    expect(verifyApprovalReceiptSignature(signed, padded)).toBe(true)
    expect(verifyApprovalReceiptSignature(signed, 'padded-key')).toBe(false)
  })

  it('resolves approval signer settings consistently and rejects blank singles (F-PAT-165)', () => {
    expect(resolveApprovalSignerSettings({})).toEqual({ kind: 'disabled' })
    expect(resolveApprovalSignerSettings({}, { allowEmptyStringPair: true })).toEqual({ kind: 'disabled' })
    expect(resolveApprovalSignerSettings({ issuer: '', signingKey: '' }, { allowEmptyStringPair: true })).toEqual({ kind: 'disabled' })
    expect(resolveApprovalSignerSettings({ issuer: '', signingKey: '' })).toMatchObject({ kind: 'invalid' })
    expect(resolveApprovalSignerSettings({ issuer: ' host ', signingKey: ' key ' })).toEqual({
      kind: 'configured',
      signer: { issuer: 'host', signingKey: ' key ' },
    })
    for (const input of [
      { issuer: ' ', signingKey: 'key' },
      { issuer: '\t', signingKey: 'key' },
      { issuer: 'host', signingKey: ' ' },
      { issuer: 'host', signingKey: '\n' },
      { issuer: 'host' },
      { signingKey: 'key' },
    ]) {
      expect(resolveApprovalSignerSettings(input), JSON.stringify(input)).toMatchObject({ kind: 'invalid' })
    }
  })
})
