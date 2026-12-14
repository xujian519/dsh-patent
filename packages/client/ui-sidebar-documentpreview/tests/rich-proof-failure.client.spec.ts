// @vitest-environment jsdom
/** Proof canonicalization failure fails closed instead of throwing. */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@tiptap/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tiptap/core')>()
  return {
    ...actual,
    Editor: class {
      constructor() { throw new Error('editor unavailable') }
      destroy(): void {}
    },
  }
})

const { canonicalizeMarkdown, proveRichMarkdown } = await import('../src/client/rich/proof.ts')

describe('rich proof failure', () => {
  it('returns null and fails proof when the headless editor cannot construct', () => {
    expect(canonicalizeMarkdown('# Title')).toBeNull()
    expect(proveRichMarkdown('# Title', '# Title')).toBe(false)
  })
})
