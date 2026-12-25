import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertCadSourceBundle,
  CadSourceError,
  canonicalJson,
  parseCadSourceBundleJson,
  serializeCadSourceBundle,
  sha256Hex,
} from '@deepseek-ai/dsh-patent-core'
import type {
  CadSourceBundle,
  CadSourceErrorCode,
  CadSourceEvidenceLevel,
} from '@deepseek-ai/dsh-patent-core'

/** T03：CAD 来源清单的版本、证据水平、引用与规范化序列化。 */

function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/cad-source/${name}`, import.meta.url), 'utf8')
}

function expectCadError(operation: () => unknown, code: CadSourceErrorCode): void {
  try {
    operation()
  } catch (error) {
    expect(error).toBeInstanceOf(CadSourceError)
    if (!(error instanceof CadSourceError)) throw error
    expect(error.code).toBe(code)
    return
  }
  throw new Error(`expected CadSourceError(${code})`)
}

const AUTHORED = parseCadSourceBundleJson(fixture('bundle-cad-studio-authored.json'))
const EXPORT_ONLY = parseCadSourceBundleJson(fixture('bundle-step-export-only.json'))

describe('cad_source_bundle v1', () => {
  it.each([
    ['bundle-cad-studio-authored.json', 'authored', 'a5597e8b76f5d8f407f840da4b1c7baf60980c4cc8550bf22b5be7865aaeeb16'],
    ['bundle-step-export-only.json', 'export-only', '2267db0a3347cd341863a34f685d2caa5d6f0c03b3fc05b061b8b955b9cd77fe'],
  ] as const)('parses and canonicalizes %s without format drift', (name, level: CadSourceEvidenceLevel, digest) => {
    const text = fixture(name)
    const parsed = parseCadSourceBundleJson(text)
    const serialized = serializeCadSourceBundle(parsed)

    expect(parsed.schemaVersion).toBe(1)
    expect(parsed.evidenceLevel).toBe(level)
    expect(serialized).toBe(canonicalJson(parsed))
    expect(serialized).toBe(serializeCadSourceBundle(parseCadSourceBundleJson(serialized)))
    expect(serialized).not.toBe(text)
    expect(sha256Hex(serialized)).toBe(digest)
  })

  it('keeps binary and text modeling sources typed instead of inferring from .bin', () => {
    expect(AUTHORED.sourceFiles.map(file => ({
      role: file.role,
      format: file.format,
      encoding: file.encoding,
      mediaType: file.content.mediaType,
    }))).toEqual([
      {
        role: 'feature_document',
        format: 'FCStd',
        encoding: 'binary',
        mediaType: 'application/octet-stream',
      },
      {
        role: 'parameter_set',
        format: 'JSON',
        encoding: 'utf-8',
        mediaType: 'application/json',
      },
    ])
    expect(EXPORT_ONLY.sourceFiles).toEqual([])
    expect(EXPORT_ONLY.exportFiles[0]?.content.mediaType).toBe('model/step')
    expect(EXPORT_ONLY.limitations).toEqual(['不能从此包重建建模过程'])
  })

  it('accepts an explicit reference-only manifest without claiming rebuildable geometry', () => {
    const reference: CadSourceBundle = {
      schemaVersion: 1,
      evidenceLevel: 'reference-only',
      provider: { providerId: 'manual-import', adapterVersion: 'fixture-v1' },
      sourceFiles: [],
      exportFiles: [],
      limitations: ['仅提供外部参考图，不能重建 CAD 模型'],
    }
    expect(() => { assertCadSourceBundle(reference) }).not.toThrow()
    expect(parseCadSourceBundleJson(serializeCadSourceBundle(reference))).toEqual(reference)
  })

  it('rejects invalid JSON and unsupported versions with distinct codes', () => {
    expectCadError(() => parseCadSourceBundleJson('{'), 'CAD_SOURCE_INVALID_JSON')
    expectCadError(
      () => parseCadSourceBundleJson(fixture('bundle-step-export-only.json').replace('"schemaVersion":1', '"schemaVersion":2')),
      'CAD_SOURCE_UNSUPPORTED_VERSION',
    )
  })

  it('rejects evidence levels that overstate the files actually supplied', () => {
    expectCadError(
      () => { assertCadSourceBundle({ ...AUTHORED, exportFiles: [] }) },
      'CAD_SOURCE_INVALID_EVIDENCE_LEVEL',
    )
    expectCadError(
      () => { assertCadSourceBundle({ ...EXPORT_ONLY, sourceFiles: AUTHORED.sourceFiles }) },
      'CAD_SOURCE_INVALID_EVIDENCE_LEVEL',
    )
    expectCadError(
      () => { assertCadSourceBundle({ ...EXPORT_ONLY, limitations: [] }) },
      'CAD_SOURCE_INVALID_EVIDENCE_LEVEL',
    )
    expectCadError(
      () => { assertCadSourceBundle({ ...EXPORT_ONLY, exportFiles: [] }) },
      'CAD_SOURCE_INVALID_EVIDENCE_LEVEL',
    )
  })

  it('rejects unknown fields, unpublished media types and malformed scope', () => {
    expectCadError(
      () => { assertCadSourceBundle({ ...EXPORT_ONLY, extra: true }) },
      'CAD_SOURCE_INVALID_FIELD',
    )
    expectCadError(
      () => parseCadSourceBundleJson(fixture('bundle-step-export-only.json').replace('"model/step"', '"model/x-unknown"')),
      'CAD_SOURCE_INVALID_REFERENCE',
    )
    expectCadError(
      () => parseCadSourceBundleJson(fixture('bundle-step-export-only.json').replace('"scopeType":"case"', '"scopeType":"project"')),
      'CAD_SOURCE_INVALID_FIELD',
    )
  })

  it('rejects prefixed or malformed digests and unsafe references', () => {
    const prefixed: CadSourceBundle = {
      ...EXPORT_ONLY,
      exportFiles: [{
        ...EXPORT_ONLY.exportFiles[0]!,
        content: {
          ...EXPORT_ONLY.exportFiles[0]!.content,
          sha256: `sha256:${EXPORT_ONLY.exportFiles[0]!.content.sha256}`,
        },
      }],
    }
    expectCadError(() => { assertCadSourceBundle(prefixed) }, 'CAD_SOURCE_INVALID_REFERENCE')

    for (const ref of ['/tmp/part.step', '../part.step', 'figure-sources/../part.step', 'C:\\temp\\part.step', 'figure-sources/a\u0000.step']) {
      const unsafe: CadSourceBundle = {
        ...EXPORT_ONLY,
        exportFiles: [{
          ...EXPORT_ONLY.exportFiles[0]!,
          content: { ...EXPORT_ONLY.exportFiles[0]!.content, ref },
        }],
      }
      expectCadError(() => { assertCadSourceBundle(unsafe) }, 'CAD_SOURCE_INVALID_REFERENCE')
    }
  })

  it('requires a safe display name and encoding that matches the source format', () => {
    const unsafeHint: CadSourceBundle = {
      ...AUTHORED,
      sourceFiles: [{
        ...AUTHORED.sourceFiles[0]!,
        nameHint: '../bracket.FCStd',
      }],
    }
    expectCadError(() => { assertCadSourceBundle(unsafeHint) }, 'CAD_SOURCE_INVALID_FIELD')

    const wrongEncoding: CadSourceBundle = {
      ...AUTHORED,
      sourceFiles: [{
        ...AUTHORED.sourceFiles[0]!,
        encoding: 'utf-8',
      }],
    }
    expectCadError(() => { assertCadSourceBundle(wrongEncoding) }, 'CAD_SOURCE_INVALID_FIELD')

    const scriptAsNativeDocument: CadSourceBundle = {
      ...AUTHORED,
      sourceFiles: [{
        ...AUTHORED.sourceFiles[0]!,
        role: 'script',
      }],
    }
    expectCadError(() => { assertCadSourceBundle(scriptAsNativeDocument) }, 'CAD_SOURCE_INVALID_FIELD')
  })

  it('requires export media types and millimetres to match the declared format', () => {
    const wrongMedia: CadSourceBundle = {
      ...EXPORT_ONLY,
      exportFiles: [{
        ...EXPORT_ONLY.exportFiles[0]!,
        content: { ...EXPORT_ONLY.exportFiles[0]!.content, mediaType: 'application/octet-stream' },
      }],
    }
    expectCadError(() => { assertCadSourceBundle(wrongMedia) }, 'CAD_SOURCE_INVALID_REFERENCE')

    const wrongUnit = {
      ...EXPORT_ONLY,
      exportFiles: [{ ...EXPORT_ONLY.exportFiles[0]!, unit: 'm' }],
    }
    expectCadError(() => { assertCadSourceBundle(wrongUnit) }, 'CAD_SOURCE_INVALID_FIELD')
  })
})
