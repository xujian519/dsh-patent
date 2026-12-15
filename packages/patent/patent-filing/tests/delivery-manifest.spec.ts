import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildFigureDeliveryManifest,
  figureDeliveryManifestPath,
  parseFigureDeliveryManifest,
  readFigureDeliveryManifest,
  writeFigureDeliveryManifest,
} from '../src/filing/delivery-manifest.ts'
import type { FigureDeliveryManifest } from '../src/filing/delivery-manifest.ts'

const sha = (value: string): string => value.repeat(64)

function manifest(): FigureDeliveryManifest {
  return {
    version: 1,
    caseId: 'case-1',
    figureNumber: 1,
    acceptanceRef: `figure_acceptance@${sha('a')}`,
    artifactRef: `drawing_artifact@${sha('b')}`,
    artifactDigest: sha('c'),
    sourceFigureSha256: sha('d'),
    sourceFigureKind: 'svg',
    preparedRasterSha256: sha('e'),
    docxSha256: sha('f'),
    media: [{ name: 'word/media/image1.png', sha256: sha('0') }],
    generatedBy: { tool: 'build_patent_filing', version: '1' },
  }
}

describe('figureDeliveryManifestPath', () => {
  it('keeps the stem and replaces the docx suffix', () => {
    expect(figureDeliveryManifestPath('/out/案卷_申请文件.docx')).toBe('/out/案卷_申请文件.figure-delivery.json')
    expect(figureDeliveryManifestPath('/out/NOEXT')).toBe('/out/NOEXT.figure-delivery.json')
  })
})

describe('buildFigureDeliveryManifest', () => {
  it('copies the delivery digest and media without paths', () => {
    const value = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [{
        figureNumber: 2,
        acceptanceRef: `figure_acceptance@${sha('a')}`,
        artifactRef: `drawing_artifact@${sha('b')}`,
        artifactDigest: sha('c'),
        sourceFigureSha256: sha('d'),
        sourceFigureKind: 'raster',
        preparedRasterSha256: sha('e'),
      }],
      delivery: {
        docxSha256: sha('f'),
        media: [{ name: 'word/media/image1.png', sha256: sha('0') }],
      },
    })
    expect(value).toMatchObject({
      version: 2,
      caseId: 'case-1',
      figures: [{ figureNumber: 2, sourceFigureKind: 'raster' }],
    })
  })
  it('keeps every figure binding in order and round-trips', () => {
    const value = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [1, 2].map(figureNumber => ({
        figureNumber,
        acceptanceRef: `figure_acceptance@${sha('a')}`,
        artifactRef: `drawing_artifact@${sha('b')}`,
        artifactDigest: sha('c'),
        sourceFigureSha256: sha('d'),
        sourceFigureKind: 'svg' as const,
        preparedRasterSha256: sha('e'),
      })),
      delivery: {
        docxSha256: sha('f'),
        media: [{ name: 'word/media/image1.png', sha256: sha('0') }],
      },
    })
    const parsed = parseFigureDeliveryManifest(`${JSON.stringify(value)}\n`, 'x')
    expect(parsed).toEqual(value)
    expect(parsed.version === 2 ? parsed.figures.map(figure => figure.figureNumber) : []).toEqual([1, 2])
  })
  it('rejects an empty binding list', () => {
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [],
      delivery: { docxSha256: sha('f'), media: [] },
    })).toThrow(/至少需要一张图/)
  })
  it('rejects duplicate figure numbers', () => {
    const binding = {
      figureNumber: 1,
      acceptanceRef: `figure_acceptance@${sha('a')}`,
      artifactRef: `drawing_artifact@${sha('b')}`,
      artifactDigest: sha('c'),
      sourceFigureSha256: sha('d'),
      sourceFigureKind: 'svg' as const,
      preparedRasterSha256: sha('e'),
    }
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding, binding],
      delivery: { docxSha256: sha('f'), media: [] },
    })).toThrow(/图号重复/)
  })
})

describe('write and read', () => {
  it('round-trips the manifest', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-manifest-'))
    const path = join(work, 'a.figure-delivery.json')
    try {
      await writeFigureDeliveryManifest(path, manifest())
      await expect(readFigureDeliveryManifest(path)).resolves.toEqual(manifest())
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('reports a missing manifest with a stable code', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-manifest-'))
    try {
      await expect(readFigureDeliveryManifest(join(work, 'missing.json')))
        .rejects.toMatchObject({ code: 'filing_delivery_manifest_unreadable' })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })
})

describe('parseFigureDeliveryManifest rejects', () => {
  const cases: [string, unknown][] = [
    ['invalid JSON', '{'],
    ['a non-object root', []],
    ['an unknown version', { ...manifest(), version: 3 }],
    ['a version 2 record without figures', { version: 2, caseId: 'case-1', docxSha256: sha('f'), media: [], generatedBy: { tool: 'build_patent_filing', version: '1' } }],
    ['a non-string caseId', { ...manifest(), caseId: 1 }],
    ['an empty caseId', { ...manifest(), caseId: '' }],
    ['a zero figure number', { ...manifest(), figureNumber: 0 }],
    ['a fractional figure number', { ...manifest(), figureNumber: 1.5 }],
    ['a non-numeric figure number', { ...manifest(), figureNumber: '1' }],
    ['an unknown source kind', { ...manifest(), sourceFigureKind: 'pdf' }],
    ['a non-array media', { ...manifest(), media: 'x' }],
    ['a non-object media item', { ...manifest(), media: [1] }],
    ['a media item without a name', { ...manifest(), media: [{ sha256: sha('0') }] }],
    ['a media item with a short hash', { ...manifest(), media: [{ name: 'x', sha256: 'abc' }] }],
    ['a short artifact digest', { ...manifest(), artifactDigest: 'abc' }],
    ['a non-object generatedBy', { ...manifest(), generatedBy: null }],
    ['generatedBy without a version', { ...manifest(), generatedBy: {} }],
    ['generatedBy without a tool', { ...manifest(), generatedBy: { version: '1' } }],
    ['generatedBy with an unknown tool', { ...manifest(), generatedBy: { tool: 'other_tool', version: '1' } }],
  ]

  it.each(cases)('rejects %s', (_label, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    expect(() => parseFigureDeliveryManifest(text, 'x')).toThrow(/交付记录 x/)
  })
})
