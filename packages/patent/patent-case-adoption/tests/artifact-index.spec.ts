import { describe, expect, it } from 'vitest'
import { parseLegacyArtifactIndex } from '../src/index.ts'

describe('legacy artifact index clues', () => {
  it('parses valid entries and records missing digests as null', () => {
    expect(parseLegacyArtifactIndex(JSON.stringify({
      version: 1,
      artifacts: [
        { name: 'drawing_artifact', ref: 'drawing_artifact@abc', digest: 'abc' },
        { ref: 'claims_draft@def', digest: 42 },
      ],
    }))).toEqual({
      entries: [
        { ref: 'drawing_artifact@abc', digest: 'abc' },
        { ref: 'claims_draft@def', digest: null },
      ],
      malformed: false,
    })
  })

  it('reports malformed JSON and non-object or non-array roots', () => {
    expect(parseLegacyArtifactIndex('{broken')).toEqual({ entries: [], malformed: true })
    expect(parseLegacyArtifactIndex('[]')).toEqual({ entries: [], malformed: true })
    expect(parseLegacyArtifactIndex('null')).toEqual({ entries: [], malformed: true })
    expect(parseLegacyArtifactIndex('"text"')).toEqual({ entries: [], malformed: true })
    expect(parseLegacyArtifactIndex('{}')).toEqual({ entries: [], malformed: true })
    expect(parseLegacyArtifactIndex('{"artifacts":{}}')).toEqual({ entries: [], malformed: true })
  })

  it('keeps valid entries while marking malformed items', () => {
    expect(parseLegacyArtifactIndex(JSON.stringify({
      artifacts: [
        null,
        [],
        { ref: 7 },
        { ref: '' },
        { ref: 'valid@ref' },
      ],
    }))).toEqual({
      entries: [{ ref: 'valid@ref', digest: null }],
      malformed: true,
    })
  })
})
