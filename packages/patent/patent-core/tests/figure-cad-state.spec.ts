import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertCadStateManifest,
  CadStateError,
  canonicalJson,
  parseCadStateManifestJson,
  serializeCadStateManifest,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type { CadStateManifest } from '@deepseek-ai/dsh-patent-core'

function fixture(): string {
  return readFileSync(new URL('./fixtures/cad-source/state-assembled.json', import.meta.url), 'utf8')
}

describe('cad_state_manifest v1', () => {
  it('parses and canonicalizes the fixture to its published digest', () => {
    const manifest = parseCadStateManifestJson(fixture())
    const serialized = serializeCadStateManifest(manifest)
    expect(serialized).toBe(canonicalJson(manifest))
    expect(sha256Hex(serialized)).toBe('972d40036d6202744a396f05a811dfb9d839821f952441b9d207a879d4f8dc33')
  })

  it.each(['parentBundle.sha256', 'derivedExport.sha256'] as const)(
    'rejects a digest mismatch in %s',
    (field) => {
      const manifest = parseCadStateManifestJson(fixture())
      const broken = structuredClone(manifest)
      if (field === 'parentBundle.sha256') {
        (broken.parentBundle as { sha256: string }).sha256 = '0'.repeat(64)
      } else {
        (broken.derivedExport as { sha256: string }).sha256 = '0'.repeat(64)
      }
      expect(() => { assertCadStateManifest(broken) }).toThrow(CadStateError)
    },
  )

  it('rejects an unknown state type and missing author parameters', () => {
    const manifest = parseCadStateManifestJson(fixture())
    expect(() => {
      assertCadStateManifest({ ...manifest, stateType: 'draft' })
    }).toThrow(/stateType/u)
    const { authorParameters: _authorParameters, ...withoutParameters } = manifest
    expect(() => {
      assertCadStateManifest(withoutParameters)
    }).toThrow(/authorParameters/u)
    const { derivedExport: _derivedExport, ...withoutDerivedExport } = manifest
    expect(() => {
      assertCadStateManifest(withoutDerivedExport)
    }).toThrow(/derivedExport/u)
  })

  it('rejects non-finite author parameters and unsupported derived media', () => {
    const manifest = parseCadStateManifestJson(fixture())
    expect(() => {
      assertCadStateManifest({ ...manifest, authorParameters: { jointValues: { hinge: Number.NaN } } })
    }).toThrow(/有限数/u)
    expect(() => {
      assertCadStateManifest({
        ...manifest,
        derivedExport: { ...manifest.derivedExport, mediaType: 'image/svg+xml' },
      })
    }).toThrow(/mediaType/u)
  })

  it('rejects malformed JSON and unversioned manifests with distinct codes', () => {
    expect(() => parseCadStateManifestJson('{')).toThrow(expect.objectContaining({ code: 'CAD_STATE_INVALID_JSON' }))
    expect(() => parseCadStateManifestJson(fixture().replace('"schemaVersion":1', '"schemaVersion":2')))
      .toThrow(expect.objectContaining({ code: 'CAD_STATE_UNSUPPORTED_VERSION' }))
  })

  it('does not mutate the validated manifest', () => {
    const manifest: CadStateManifest = parseCadStateManifestJson(fixture())
    const before = JSON.stringify(manifest)
    serializeCadStateManifest(manifest)
    expect(JSON.stringify(manifest)).toBe(before)
  })
})
