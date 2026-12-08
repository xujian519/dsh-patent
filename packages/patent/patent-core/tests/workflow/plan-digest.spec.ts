import { describe, expect, it } from 'vitest'
import { makePlanId, parsePlanId } from '@deepseek-ai/dsh-patent-core'

describe('parsePlanId', () => {
  it('reads back the identity makePlanId wrote', () => {
    const planId = makePlanId('patent_novelty_v1', 'ab'.repeat(32))
    expect(parsePlanId(planId)).toBe(planId)
  })

  it('rejects values this module never wrote', () => {
    for (const bad of ['patent_novelty_v1', 'patent_novelty_v1@abc', '@abcdef123456', 'x@ABCDEF123456', '']) {
      expect(() => parsePlanId(bad)).toThrow(/not a plan id/)
    }
  })
})
