import { describe, expect, it } from 'vitest'
import { draftTextsChars, draftTextsDigest } from '../src/index.ts'

describe('draft text digest', () => {
  const texts = {
    text: '说明书正文',
    claims: '1. 一种装置。',
    abstract: '本发明公开一种装置。',
    title: '一种装置',
  }

  it('counts all four projected text fields', () => {
    expect(draftTextsChars(texts)).toBe(
      texts.text.length + texts.claims.length + texts.abstract.length + texts.title.length,
    )
  })

  it('produces a stable canonical digest that changes with any field', () => {
    const digest = draftTextsDigest(texts)
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(draftTextsDigest({
      title: texts.title,
      abstract: texts.abstract,
      claims: texts.claims,
      text: texts.text,
    })).toBe(digest)
    expect(draftTextsDigest({ ...texts, title: '另一种装置' })).not.toBe(digest)
    expect(draftTextsDigest({ ...texts, text: `${texts.text}。` })).not.toBe(digest)
  })
})
