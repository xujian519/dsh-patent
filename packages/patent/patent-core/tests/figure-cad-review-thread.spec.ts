import { describe, expect, it } from 'vitest'
import {
  assertCadReviewThread,
  CadReviewThreadError,
  cadReviewThreadDigest,
  parseCadReviewThreadJson,
  serializeCadReviewThread,
  type CadReviewThread,
} from '@deepseek-ai/dsh-patent-core'

const SHA = 'a'.repeat(64)

function thread(status: CadReviewThread['status'] = 'open'): CadReviewThread {
  return {
    schemaVersion: 1,
    threadId: 'thread-bearing-1',
    scope: { scopeType: 'case', caseId: 'case-review' },
    componentId: 'cmp_bracket',
    ruleId: 'feature-center',
    sourceBundleRef: {
      ref: `cad_source_bundle@${SHA}`,
      sha256: SHA,
      mediaType: 'application/json',
    },
    status,
    messages: [{
      authorRole: 'reviewer',
      authorLabel: '代理师',
      text: '轴承座孔中心与权利要求不一致',
      at: '2026-12-24T00:00:00.000Z',
    }],
    attachments: [{
      ref: `figure-sources/${SHA}.png`,
      sha256: SHA,
      mediaType: 'image/png',
    }],
    locationHint: { point3d: [1, 2, 3], view: 'front' },
    ...(status === 'closed' ? { resolutionReceiptRef: `figure_review@${'b'.repeat(64)}` } : {}),
  }
}

describe('cad_review_thread v1', () => {
  it.each(['open', 'addressed', 'closed', 'invalidated'] as const)(
    'round-trips a valid %s thread and computes a stable digest',
    (status) => {
      const value = thread(status)
      const serialized = serializeCadReviewThread(value)
      expect(parseCadReviewThreadJson(serialized)).toEqual(value)
      expect(cadReviewThreadDigest(value)).toMatch(/^[0-9a-f]{64}$/u)
    },
  )

  it('links a new revision to the previous version digest without changing the old object', () => {
    const original = thread('open')
    const originalBytes = serializeCadReviewThread(original)
    const next: CadReviewThread = {
      ...original,
      status: 'addressed',
      messages: [
        ...original.messages,
        {
          authorRole: 'agent',
          authorLabel: '绘图代理',
          text: '已在新的工作状态中调整孔位',
          at: '2026-12-24T01:00:00.000Z',
        },
      ],
      parentRevisionSha256: cadReviewThreadDigest(original),
    }
    expect(cadReviewThreadDigest(next)).not.toBe(cadReviewThreadDigest(original))
    expect(serializeCadReviewThread(original)).toBe(originalBytes)
  })

  it('rejects a closed thread without a resolution receipt', () => {
    const closed = thread('closed')
    const { resolutionReceiptRef: _receipt, ...withoutReceipt } = closed
    expect(() => { assertCadReviewThread(withoutReceipt) }).toThrow(CadReviewThreadError)
    expect(() => { assertCadReviewThread(withoutReceipt) }).toThrow(/resolutionReceiptRef/u)
  })

  it('rejects topology numbers and anchor ids as relocation identities', () => {
    expect(() => { assertCadReviewThread({ ...thread(), componentId: 'Face13' }) }).toThrow(/Face13/u)
    expect(() => { assertCadReviewThread({ ...thread(), ruleId: 'anchor:front:0' }) }).toThrow(/AnchorId/u)
  })

  it('rejects invalid attachment digests and media types', () => {
    expect(() => {
      assertCadReviewThread({
        ...thread(),
        attachments: [{ ...thread().attachments[0]!, mediaType: 'application/x-unknown' }],
      })
    }).toThrow(/mediaType/u)
    expect(() => {
      assertCadReviewThread({
        ...thread(),
        attachments: [{ ...thread().attachments[0]!, sha256: 'short' }],
      })
    }).toThrow(/sha256/u)
  })
})
