import { describe, expect, it } from 'vitest'
import { resolveLawValidity } from '@deepseek-ai/dsh-knowledge-core'

describe('review regression in knowledge-core validity', () => {
  it('F-LEG-046 rejects invalid asOf calendar dates before deciding validity', () => {
    for (const bad of ['2026-02-30', '2025-02-29', '2026-13-01', '2026/01/01', 'not-a-date', '']) {
      expect(() => resolveLawValidity({ expired: 0 }, bad), bad).toThrow(/asOf/)
      expect(() => resolveLawValidity({ expired: 1 }, bad), bad).toThrow(/asOf/)
    }
    expect(resolveLawValidity({ expired: 0, validFrom: '2024-02-29' }, '2024-02-29')).toBe('in-force')
  })
})
