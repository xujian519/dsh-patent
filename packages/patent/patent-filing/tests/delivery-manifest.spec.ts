import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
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
      version: 3,
      caseId: 'case-1',
      deliveryProfile: 'review',
      figures: [{ figureNumber: 2, sourceFigureKind: 'raster' }],
      verification: { passed: true, errors: [] },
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
    expect(parsed.version === 3 ? parsed.figures.map(figure => figure.figureNumber) : []).toEqual([1, 2])
  })
  it('allows an empty binding list for a figureless filing', () => {
    const value = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [],
      delivery: { docxSha256: sha('f'), media: [] },
    })
    expect(value).toMatchObject({ version: 3, figures: [], deliveryProfile: 'review' })
  })
  it('rejects incomplete or invalid formal bindings', () => {
    const binding = {
      figureNumber: 1,
      acceptanceRef: `figure_acceptance@${sha('a')}`,
      artifactRef: `drawing_artifact@${sha('b')}`,
      artifactDigest: sha('c'),
      sourceFigureSha256: sha('d'),
      sourceFigureKind: 'svg' as const,
      preparedRasterSha256: sha('e'),
      evidenceGrade: 'basic' as const,
    }
    const delivery = { docxSha256: sha('f'), media: [] }
    const formal = {
      caseId: 'case-1',
      deliveryProfile: 'formal' as const,
      draftDigest: `sha256:${sha('1')}`,
      filingReviewRef: `filing_review@${sha('2')}`,
      signingReceiptRef: `figure_review@${sha('3')}`,
      figures: [binding],
      delivery,
    }
    const { draftDigest: _draftDigest, ...withoutDraftDigest } = formal
    const { filingReviewRef: _filingReviewRef, ...withoutFilingReview } = formal
    const { signingReceiptRef: _signingReceiptRef, ...withoutSigningReceipt } = formal
    const { evidenceGrade: _evidenceGrade, ...bindingWithoutGrade } = binding
    expect(() => buildFigureDeliveryManifest(withoutDraftDigest)).toThrow(/draftDigest/)
    expect(() => buildFigureDeliveryManifest({ ...formal, draftDigest: sha('1') })).toThrow(/draftDigest/)
    expect(() => buildFigureDeliveryManifest(withoutFilingReview)).toThrow(/filing_review@/)
    expect(() => buildFigureDeliveryManifest({ ...formal, filingReviewRef: `figure_review@${sha('2')}` })).toThrow(/filing_review@/)
    expect(() => buildFigureDeliveryManifest(withoutSigningReceipt)).toThrow(/figure_review@/)
    expect(() => buildFigureDeliveryManifest({ ...formal, signingReceiptRef: `filing_review@${sha('3')}` })).toThrow(/figure_review@/)
    expect(() => buildFigureDeliveryManifest({
      ...formal,
      figures: [bindingWithoutGrade],
    })).toThrow(/evidenceGrade/)
    expect(buildFigureDeliveryManifest(formal)).toMatchObject({
      version: 3,
      deliveryProfile: 'formal',
      draftDigest: `sha256:${sha('1')}`,
      filingReviewRef: `filing_review@${sha('2')}`,
      signingReceiptRef: `figure_review@${sha('3')}`,
      figures: [{ evidenceGrade: 'basic' }],
    })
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
  it('validates optional review fields, figure numbers and pending fields like the parser', () => {
    const binding = {
      figureNumber: 1,
      acceptanceRef: `figure_acceptance@${sha('a')}`,
      artifactRef: `drawing_artifact@${sha('b')}`,
      artifactDigest: sha('c'),
      sourceFigureSha256: sha('d'),
      sourceFigureKind: 'svg' as const,
      preparedRasterSha256: sha('e'),
    }
    const delivery = { docxSha256: sha('f'), media: [] }
    const review = { caseId: 'case-1', figures: [binding], delivery }
    expect(() => buildFigureDeliveryManifest({ ...review, draftDigest: 'sha256:bad' })).toThrow(/draftDigest/)
    expect(() => buildFigureDeliveryManifest({ ...review, filingReviewRef: 'filing_review@bad' })).toThrow(/filingReviewRef/)
    expect(() => buildFigureDeliveryManifest({ ...review, signingReceiptRef: 'figure_review@bad' })).toThrow(/signingReceiptRef/)
    expect(() => buildFigureDeliveryManifest({
      ...review,
      signingReceiptRef: `figure_review@${sha('3')}`,
    })).toThrow(/不得携带 signingReceiptRef/)
    expect(() => buildFigureDeliveryManifest({
      ...review,
      figures: [{ ...binding, figureNumber: 0 }],
    })).toThrow(/正整数/)
    expect(() => buildFigureDeliveryManifest({
      ...review,
      pendingBibliographic: [{ field: '', value: 'x' }],
    })).toThrow(/pendingBibliographic/)
    expect(() => buildFigureDeliveryManifest({
      ...review,
      pendingBibliographic: [{ field: 'applicant', value: '' }],
    })).toThrow(/pendingBibliographic/)
    const valid = buildFigureDeliveryManifest({
      ...review,
      draftDigest: `sha256:${sha('1')}`,
      filingReviewRef: `filing_review@${sha('2')}`,
      pendingBibliographic: [{ field: 'applicant', value: '待补录' }],
    })
    expect(valid).toMatchObject({
      deliveryProfile: 'review',
      draftDigest: `sha256:${sha('1')}`,
      filingReviewRef: `filing_review@${sha('2')}`,
      pendingBibliographic: [{ field: 'applicant', value: '待补录' }],
    })
    expect(parseFigureDeliveryManifest(`${JSON.stringify(valid)}\n`, 'x')).toEqual(valid)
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

  it('rejects a manifest above the bounded read cap with a stable code', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-manifest-'))
    const path = join(work, 'huge.figure-delivery.json')
    try {
      writeFileSync(path, '')
      truncateSync(path, 16 * 1024 * 1024 + 1)
      const error = await readFigureDeliveryManifest(path, new AbortController().signal).catch((caught: unknown) => caught)
      expect(error).toMatchObject({ code: 'filing_delivery_manifest_unreadable' })
      expect(String(error)).toContain('文件大小上限')
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  })

  it('propagates cancellation from the manifest read signal', async () => {
    const work = mkdtempSync(join(tmpdir(), 'dsh-delivery-manifest-'))
    const path = join(work, 'a.figure-delivery.json')
    try {
      await writeFigureDeliveryManifest(path, manifest())
      const controller = new AbortController()
      controller.abort()
      await expect(readFigureDeliveryManifest(path, controller.signal)).rejects.toThrow()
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
    ['an unknown version', { ...manifest(), version: 4 }],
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

  const binding = {
    figureNumber: 1,
    acceptanceRef: `figure_acceptance@${sha('a')}`,
    artifactRef: `drawing_artifact@${sha('b')}`,
    artifactDigest: sha('c'),
    sourceFigureSha256: sha('d'),
    sourceFigureKind: 'svg',
    preparedRasterSha256: sha('e'),
    evidenceGrade: 'basic',
  }
  const v3 = {
    version: 3,
    caseId: 'case-1',
    deliveryProfile: 'review',
    draftDigest: `sha256:${sha('1')}`,
    filingReviewRef: `filing_review@${sha('2')}`,
    figures: [binding],
    docxSha256: sha('f'),
    media: [],
    generatedBy: { tool: 'build_patent_filing', version: '3' },
    verification: { passed: true, errors: [] },
  }
  const formal = { ...v3, deliveryProfile: 'formal', signingReceiptRef: `figure_review@${sha('3')}` }
  const v3Cases: [string, unknown][] = [
    ['a version 3 record without a figures array', { ...v3, figures: {} }],
    ['an unknown delivery profile', { ...v3, deliveryProfile: 'draft' }],
    ['a formal record without draftDigest', { ...formal, draftDigest: undefined }],
    ['a formal record without filingReviewRef', { ...formal, filingReviewRef: undefined }],
    ['a formal record without signingReceiptRef', { ...formal, signingReceiptRef: undefined }],
    ['a review record with signingReceiptRef', { ...v3, signingReceiptRef: `figure_review@${sha('3')}` }],
    ['a malformed draftDigest', { ...v3, draftDigest: sha('1') }],
    ['a malformed filingReviewRef', { ...v3, filingReviewRef: 'filing_review@x' }],
    ['a malformed signingReceiptRef', { ...formal, signingReceiptRef: 'figure_review@x' }],
    ['an unknown evidenceGrade', { ...v3, figures: [{ ...binding, evidenceGrade: 'gold' }] }],
    ['a formal figure without evidenceGrade', { ...formal, figures: [{ ...binding, evidenceGrade: undefined }] }],
    ['a non-array pendingBibliographic', { ...v3, pendingBibliographic: 'x' }],
    ['a non-object pendingBibliographic item', { ...v3, pendingBibliographic: [1] }],
    ['a pendingBibliographic item without field', { ...v3, pendingBibliographic: [{ value: 'x' }] }],
    ['a non-object verification', { ...v3, verification: null }],
    ['a verification without boolean passed', { ...v3, verification: { passed: 'yes', errors: [] } }],
    ['a verification with non-string errors', { ...v3, verification: { passed: true, errors: [1] } }],
  ]
  it.each(v3Cases)('rejects %s', (_label, value) => {
    expect(() => parseFigureDeliveryManifest(JSON.stringify(value), 'x')).toThrow(/交付记录 x/)
  })

  it('accepts a version 2 record and its empty-figure rejection', () => {
    const v2 = {
      version: 2,
      caseId: 'case-1',
      figures: [binding],
      docxSha256: sha('f'),
      media: [],
      generatedBy: { tool: 'build_patent_filing', version: '2' },
    }
    expect(parseFigureDeliveryManifest(JSON.stringify(v2), 'x')).toEqual(v2)
    expect(() => parseFigureDeliveryManifest(JSON.stringify({ ...v2, figures: [] }), 'x')).toThrow(/交付记录 x/)
  })

  it.each(cases)('rejects %s', (_label, value) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value)
    expect(() => parseFigureDeliveryManifest(text, 'x')).toThrow(/交付记录 x/)
  })
})

describe('finished-document manifest fields', () => {
  const binding = {
    figureNumber: 1,
    acceptanceRef: `figure_acceptance@${sha('a')}`,
    artifactRef: `drawing_artifact@${sha('b')}`,
    artifactDigest: sha('c'),
    sourceFigureSha256: sha('d'),
    sourceFigureKind: 'svg' as const,
    preparedRasterSha256: sha('e'),
  }
  const delivery = { docxSha256: sha('f'), media: [] }
  const placement = {
    order: 0,
    figureNumber: 1,
    section: 'abstract_figure',
    role: 'abstract-view' as const,
    widthMm: 40,
    heightMm: 60,
    areaWidthMm: 40,
    areaHeightMm: 60,
    layoutDigest: `sha256:${'b'.repeat(64)}`,
  }

  it('round-trips prepared image identity, abstract designation, placements and engine version', () => {
    const value = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [{
        ...binding,
        preparedImage: { format: 'png', widthPx: 10, heightPx: 20, pixelSha256: '1'.repeat(64) },
      }],
      abstractFigureNumber: 1,
      placements: [
        placement,
        {
          order: 1,
          figureNumber: 1,
          section: 'figures',
          role: 'main-page',
          widthMm: 40,
          heightMm: 60,
          areaWidthMm: 40,
          areaHeightMm: 60,
        },
      ],
      engineVersion: '0.3.0',
      delivery,
    })
    const withoutAbstract = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding],
      placements: [{ ...placement, role: 'main-page', section: 'figures' }],
      delivery,
    })
    expect(withoutAbstract.abstractFigureNumber).toBeUndefined()
    expect(withoutAbstract.placements).toHaveLength(1)
    expect(value).toMatchObject({
      abstractFigureNumber: 1,
      engineVersion: '0.3.0',
      figures: [{ preparedImage: { format: 'png', widthPx: 10, heightPx: 20, pixelSha256: '1'.repeat(64) } }],
      placements: [{ order: 0 }, { order: 1, section: 'figures', role: 'main-page' }],
    })
    const parsed = parseFigureDeliveryManifest(`${JSON.stringify(value)}\n`, 'x')
    expect(parsed).toEqual(value)
    // 其它合法图片身份分支。
    const other = buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [
        { ...binding, figureNumber: 1, preparedImage: { format: 'jpeg', widthPx: 1, heightPx: 1 } },
        { ...binding, figureNumber: 2, preparedImage: { format: 'other', unmeasuredReason: 'unsupported' } },
      ],
      delivery,
    })
    expect(other.figures[0]?.preparedImage?.format).toBe('jpeg')
    expect(other.figures[1]?.preparedImage?.unmeasuredReason).toBe('unsupported')
  })

  it('rejects invalid prepared image identities', () => {
    const build = (preparedImage: Record<string, unknown>) => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [{ ...binding, preparedImage: preparedImage as never }],
      delivery,
    })
    expect(() => build({ format: 'gif' })).toThrow(/preparedImage\.format/)
    expect(() => build({ format: 'png', widthPx: 0 })).toThrow(/preparedImage\.widthPx/)
    expect(() => build({ format: 'png', heightPx: 1.5 })).toThrow(/preparedImage\.heightPx/)
    expect(() => build({ format: 'png', pixelSha256: 'abc' })).toThrow(/preparedImage\.pixelSha256/)
  })

  it('rejects invalid abstract designation and engine version', () => {
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding],
      abstractFigureNumber: 0,
      delivery,
    })).toThrow(/abstractFigureNumber/)
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding],
      abstractFigureNumber: 2,
      delivery,
    })).toThrow(/abstractFigureNumber/)
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding],
      engineVersion: '',
      delivery,
    })).toThrow(/engineVersion/)
  })

  it('validates placements against figures, order and area', () => {
    const build = (placements: readonly Record<string, unknown>[], figureNumbers: readonly number[] = [1]) =>
      buildFigureDeliveryManifest({
        caseId: 'case-1',
        figures: figureNumbers.map(figureNumber => ({ ...binding, figureNumber })),
        abstractFigureNumber: 1,
        placements: placements as never,
        delivery,
      })
    expect(() => build([])).toThrow(/不能为空数组/)
    expect(() => build([{ ...placement, order: -1 }])).toThrow(/order/)
    expect(() => build([placement, { ...placement, order: 0, role: 'main-page' }])).toThrow(/order 重复/)
    expect(() => build([placement, { ...placement, order: 1, section: 'figures', role: 'main-page', figureNumber: 2 }], [1]))
      .toThrow(/不存在的图号/)
    expect(() => build([{ ...placement, section: '' }])).toThrow(/section/)
    expect(() => build([{ ...placement, role: 'other' }])).toThrow(/role/)
    expect(() => build([{ ...placement, widthMm: 0 }])).toThrow(/widthMm/)
    expect(() => build([{ ...placement, heightMm: Number.NaN }])).toThrow(/heightMm/)
    expect(() => build([{ ...placement, widthMm: 41 }])).toThrow(/超出可用区/)
    expect(() => build([{ ...placement, heightMm: 61 }])).toThrow(/超出可用区/)
    expect(() => build([{ ...placement, layoutDigest: 'bad' }])).toThrow(/layoutDigest/)
    expect(() => build([{ ...placement, order: 2 }])).toThrow(/缺少 0|缺少 1/)
    expect(() => build([placement], [1, 2])).toThrow(/缺少图2/)
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding, { ...binding, figureNumber: 2 }],
      abstractFigureNumber: 1,
      placements: [
        { ...placement, order: 0, role: 'main-page', section: 'figures' },
        { ...placement, order: 1, figureNumber: 2, role: 'main-page', section: 'figures' },
      ],
      delivery,
    })).toThrow(/abstract-view/)
    expect(() => buildFigureDeliveryManifest({
      caseId: 'case-1',
      figures: [binding],
      abstractFigureNumber: 1,
      placements: [{ ...placement, order: 0, figureNumber: 1, role: 'main-page', section: 'figures' }],
      delivery,
    })).toThrow(/abstract-view/)
  })

  it('validates persisted manifest fields in the parser', () => {
    const v3 = {
      version: 3,
      caseId: 'case-1',
      deliveryProfile: 'review',
      figures: [{ ...binding, preparedImage: { format: 'png', widthPx: 1, heightPx: 2, pixelSha256: '1'.repeat(64) } }],
      abstractFigureNumber: 1,
      placements: [{ ...placement, order: 0 }],
      engineVersion: '1',
      docxSha256: sha('f'),
      media: [],
      generatedBy: { tool: 'build_patent_filing', version: '3' },
      verification: { passed: true, errors: [] },
    }
    expect(parseFigureDeliveryManifest(JSON.stringify(v3), 'x')).toMatchObject({
      version: 3,
      abstractFigureNumber: 1,
      engineVersion: '1',
      figures: [{ preparedImage: { format: 'png', widthPx: 1, heightPx: 2 } }],
      placements: [{ order: 0, role: 'abstract-view' }],
    })
    const parse = (patch: Record<string, unknown>) =>
      parseFigureDeliveryManifest(JSON.stringify({ ...v3, ...patch }), 'x')
    const rejects: [string, Record<string, unknown>][] = [
      ['abstract non-int', { abstractFigureNumber: 1.5 }],
      ['abstract unknown figure', { abstractFigureNumber: 9 }],
      ['engine version non-string', { engineVersion: 3 }],
      ['engine version empty', { engineVersion: '' }],
      ['placements non-array', { placements: {} }],
      ['placements item non-object', { placements: [1] }],
      ['placements invalid role', { placements: [{ ...placement, role: 'other' }] }],
      ['placements invalid order', { placements: [{ ...placement, order: -1 }] }],
      ['placements invalid figure', { placements: [{ ...placement, figureNumber: 9 }] }],
      ['placements invalid section', { placements: [{ ...placement, section: '' }] }],
      ['placements invalid width', { placements: [{ ...placement, widthMm: 0 }] }],
      ['placements invalid layout digest', { placements: [{ ...placement, layoutDigest: 'bad' }] }],
      ['placements incomplete coverage', { placements: [{ ...placement, role: 'main-page', section: 'figures' }] }],
      ['prepared image non-object', { figures: [{ ...binding, preparedImage: 'x' }] }],
      ['prepared image bad format', { figures: [{ ...binding, preparedImage: { format: 'gif' } }] }],
      ['prepared image bad width', { figures: [{ ...binding, preparedImage: { format: 'png', widthPx: 0 } }] }],
      ['prepared image bad height', { figures: [{ ...binding, preparedImage: { format: 'png', heightPx: 1.5 } }] }],
      ['prepared image bad pixel digest', { figures: [{ ...binding, preparedImage: { format: 'png', pixelSha256: 'abc' } }] }],
      ['prepared image empty reason', { figures: [{ ...binding, preparedImage: { format: 'other', unmeasuredReason: '' } }] }],
    ]
    for (const [label, patch] of rejects) {
      expect(() => parse(patch), label).toThrow(/交付记录 x/)
    }
  })
})
