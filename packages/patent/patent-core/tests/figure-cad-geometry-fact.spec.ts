import { describe, expect, it } from 'vitest'
import {
  assertCadGeometryFact,
  CadGeometryFactError,
  cadGeometryFactDigest,
  parseCadGeometryFactJson,
  serializeCadGeometryFact,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type { CadGeometryFact } from '@deepseek-ai/dsh-patent-core'

const SHA = 'a'.repeat(64)
const source = {
  bundleRef: {
    ref: `cad_source_bundle@${SHA}`,
    sha256: SHA,
    mediaType: 'application/json' as const,
  },
  mappingRef: {
    ref: `cad_mapping_resolution@${'b'.repeat(64)}`,
    sha256: 'b'.repeat(64),
    mediaType: 'application/json' as const,
  },
  stateRef: {
    ref: `cad_state_manifest@${'c'.repeat(64)}`,
    sha256: 'c'.repeat(64),
    mediaType: 'application/json' as const,
  },
  evidenceContent: {
    ref: `figure-sources/${SHA}.json`,
    sha256: SHA,
    mediaType: 'application/json' as const,
  },
}

function base() {
  return {
    schemaVersion: 1 as const,
    providerId: 'cad-studio',
    algorithm: { name: 'geometry-query', version: '1.0.0' },
    ...source,
    unit: 'mm' as const,
  }
}

const FACTS: readonly CadGeometryFact[] = [
  {
    ...base(),
    kind: 'component_present',
    componentId: 'cmp_bracket',
    observation: 'observed',
  },
  {
    ...base(),
    kind: 'through_opening',
    componentId: 'cmp_bracket',
    observation: 'observed',
    opening: { axis: [0, 0, 1], centerMm: [20, 15, 5], diameterMm: 8 },
  },
  {
    ...base(),
    kind: 'adjacent',
    components: ['cmp_bracket', 'cmp_fastener'],
    observation: 'observed',
  },
  {
    ...base(),
    kind: 'spacing_range',
    components: ['cmp_bracket', 'cmp_fastener'],
    observation: 'observed',
    range: { minMm: 5.2, maxMm: 5.4 },
  },
  {
    ...base(),
    kind: 'visible_in_state',
    componentId: 'cmp_bracket',
    observation: 'observed',
  },
]

describe('cad_geometry_fact v1', () => {
  it.each(FACTS)('round-trips $kind through strict JSON parsing and canonical serialization', (fact) => {
    const serialized = serializeCadGeometryFact(fact)
    const parsed = parseCadGeometryFactJson(serialized)
    expect(parsed).toEqual(fact)
    expect(serializeCadGeometryFact(parsed)).toBe(serialized)
    expect(cadGeometryFactDigest(parsed)).toBe(sha256Hex(serialized))
  })

  it('accepts absent observations without measurement payloads', () => {
    const absent: CadGeometryFact = {
      ...base(),
      kind: 'through_opening',
      componentId: 'cmp_bracket',
      observation: 'absent',
    }
    expect(parseCadGeometryFactJson(serializeCadGeometryFact(absent))).toEqual(absent)
  })

  it('rejects measured conclusions on not_assessed facts', () => {
    expect(() => {
      assertCadGeometryFact({
        ...base(),
        kind: 'through_opening',
        componentId: 'cmp_bracket',
        observation: 'not_assessed',
        opening: { axis: [0, 0, 1], centerMm: [20, 15, 5], diameterMm: 8 },
      })
    }).toThrow(/not_assessed/u)
    expect(() => {
      assertCadGeometryFact({
        ...base(),
        kind: 'spacing_range',
        components: ['cmp_a', 'cmp_b'],
        observation: 'not_assessed',
        range: { minMm: 1, maxMm: 2 },
      })
    }).toThrow(/not_assessed/u)
  })

  it('rejects missing unit, bundle version, unknown observations and invalid references', () => {
    const valid = FACTS[0]!
    const { unit: _unit, ...withoutUnit } = valid
    expect(() => { assertCadGeometryFact(withoutUnit) }).toThrow(/unit/u)
    expect(() => {
      assertCadGeometryFact({ ...valid, bundleRef: { ...source.bundleRef, sha256: '0'.repeat(64) } })
    }).toThrow(/bundleRef/u)
    expect(() => {
      assertCadGeometryFact({ ...valid, observation: 'maybe' })
    }).toThrow(/observation/u)
    expect(() => {
      assertCadGeometryFact({ ...valid, evidenceContent: { ...source.evidenceContent, mediaType: 'image/png' } })
    }).toThrow(/mediaType/u)
    expect(() => {
      assertCadGeometryFact({ ...valid, evidenceContent: { ...source.evidenceContent, ref: '../measure.json' } })
    }).toThrow(/evidenceContent/u)
  })

  it('rejects malformed JSON and unsupported versions with stable codes', () => {
    expect(() => parseCadGeometryFactJson('{')).toThrow(expect.objectContaining({ code: 'CAD_GEOMETRY_FACT_INVALID_JSON' }))
    expect(() => parseCadGeometryFactJson(JSON.stringify({ ...FACTS[0], schemaVersion: 2 })))
      .toThrow(expect.objectContaining({ code: 'CAD_GEOMETRY_FACT_UNSUPPORTED_VERSION' }))
  })

  it('uses the canonical geometry-fact digest as the fact identity', () => {
    const fact = parseCadGeometryFactJson(serializeCadGeometryFact(FACTS[0]!))
    expect(cadGeometryFactDigest(fact)).toMatch(/^[0-9a-f]{64}$/u)
    expect(() => { assertCadGeometryFact(fact) }).not.toThrow(CadGeometryFactError)
  })
})
