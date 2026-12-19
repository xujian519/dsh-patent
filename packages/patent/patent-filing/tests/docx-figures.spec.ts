import { describe, expect, it } from 'vitest'
import {
  docxFigurePreviews,
  inspectDocxFigures,
  parseDocxRelationships,
  validateDocxFigures,
} from '../src/filing/docx-figures.ts'
import type { DocxDrawing, DocxFigureObservation, DocxMediaLookup, DocxStructureIssue } from '../src/filing/docx-figures.ts'
import type { DocumentFigureExpectation, DocumentFigureExpectations } from '../src/types.ts'

const PNG_ONE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
const PNG_TWO = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1])

const media: DocxMediaLookup = {
  bytes: new Map([
    ['word/media/image1.png', PNG_ONE],
    ['word/media/image2.png', PNG_TWO],
  ]),
  digests: new Map([
    ['word/media/image1.png', '1'.repeat(64)],
    ['word/media/image2.png', '2'.repeat(64)],
  ]),
}

function relationshipXml(id: string, type: string, target: string, extra = ''): string {
  return `<Relationship Id="${id}" Type="${type}" Target="${target}" ${extra}/>`
}

function drawingXml(options: {
  readonly embed?: string
  readonly link?: string
  readonly cx?: number
  readonly cy?: number
  readonly crop?: string
  readonly noExtent?: boolean
}): string {
  const blip = options.embed === undefined && options.link === undefined
    ? ''
    : `<a:blip ${options.embed === undefined ? `r:link="${options.link ?? ''}"` : `r:embed="${options.embed}"`}/>`
  const extent = options.noExtent === true
    ? ''
    : `<wp:extent cx="${String(options.cx ?? 360_000)}" cy="${String(options.cy ?? 720_000)}"/>`
  const crop = options.crop === undefined ? '' : `<a:srcRect ${options.crop}/>`
  return `<w:p><w:r><w:drawing><wp:inline>${extent}<a:graphic><pic:pic><pic:blipFill>${blip}${crop}</pic:blipFill></pic:pic></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

describe('parseDocxRelationships', () => {
  it('parses ids, targets and external markers while skipping incomplete entries', () => {
    const xml = [
      '<Relationships>',
      relationshipXml('rId1', 'type/image', 'media/image1.png'),
      '<Relationship Id="rId2" Type="type/image"/>',
      '<Relationship Type="type/image" Target="media/image2.png"/>',
      relationshipXml('rId1', 'type/image', 'media/other.png'),
      relationshipXml('rId3', 'type/image', 'https://example.com/a.png', 'TargetMode="External"'),
      '<Relationship Id="rId4" Type="type/image" Target="media/amp&amp;.png" TargetMode="external"/>',
      "<Relationship Id='rId5' Type='type/image' Target='media/single.png'/>",
      '</Relationships>',
    ].join('')
    const parsed = parseDocxRelationships(xml)
    expect(parsed.relationships).toEqual([
      { id: 'rId1', type: 'type/image', target: 'media/image1.png', external: false },
      { id: 'rId3', type: 'type/image', target: 'https://example.com/a.png', external: true },
      { id: 'rId4', type: 'type/image', target: 'media/amp&.png', external: true },
      { id: 'rId5', type: 'type/image', target: 'media/single.png', external: false },
    ])
    expect(parsed.issues).toEqual([
      expect.objectContaining({ code: 'relationship-duplicate' }),
    ])
  })
})

describe('inspectDocxFigures', () => {
  it('resolves drawings in order with section membership, dimensions, crop and duplicate media', () => {
    const rels = [
      '<Relationships>',
      relationshipXml('rId1', 'type/image', 'media/image1.png'),
      relationshipXml('rId2', 'type/image', 'media/image2.png'),
      '</Relationships>',
    ].join('')
    const document = [
      '<w:document><w:body>',
      drawingXml({ embed: 'rId2', cx: 1_440_000, cy: 2_160_000 }),
      '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>',
      drawingXml({ embed: 'rId1' }),
      drawingXml({ embed: 'rId1', cx: 0, noExtent: false }),
      drawingXml({ embed: 'rId2', crop: 'l="0" t="0" r="0" b="0"' }),
      drawingXml({ embed: 'rId1', crop: 'l="10"' }),
      '</w:body></w:document>',
    ].join('')
    const result = inspectDocxFigures(document, rels, media)
    expect(result.relationships).toHaveLength(2)
    expect(result.drawings).toHaveLength(5)
    expect(result.drawings[0]).toMatchObject({
      order: 0,
      paragraphIndex: 0,
      sectionIndex: 0,
      relationshipId: 'rId2',
      mediaName: 'word/media/image2.png',
      mediaSha256: '2'.repeat(64),
      widthMm: 40,
      heightMm: 60,
      cropped: false,
    })
    expect(result.drawings[1]).toMatchObject({ order: 1, sectionIndex: 1, mediaName: 'word/media/image1.png' })
    expect(result.drawings[2]?.widthMm).toBeUndefined()
    expect(result.structureIssues.some(issue => issue.code === 'drawing-extent-missing')).toBe(true)
    expect(result.drawings[3]?.cropped).toBe(false)
    expect(result.drawings[4]?.cropped).toBe(true)
    expect(result.drawings[0]?.image).toMatchObject({ format: 'png', unmeasuredReason: 'missing-ihdr' })
  })

  it('reports relationship, media, extent and duplicate issues with drawing locations', () => {
    const rels = [
      '<Relationships>',
      relationshipXml('rId1', 'type/image', 'media/image1.png'),
      relationshipXml('rId2', 'type/hyperlink', 'https://example.com'),
      relationshipXml('rId3', 'type/image', 'https://example.com/a.png', 'TargetMode="External"'),
      relationshipXml('rId4', 'type/image', '../outside.png'),
      relationshipXml('rId5', 'type/image', '/word/media/image9.png'),
      relationshipXml('rId6', 'type/image', 'media/image2.png'),
      relationshipXml('rId6', 'type/image', 'media/image1.png'),
      '</Relationships>',
    ].join('')
    const document = [
      '<w:document><w:body>',
      '<w:p><w:r><w:drawing/></w:r></w:p>',
      drawingXml({ embed: 'rId999', noExtent: true }),
      drawingXml({ embed: 'rId2' }),
      drawingXml({ embed: 'rId3' }),
      drawingXml({ embed: 'rId4' }),
      drawingXml({ embed: 'rId5' }),
      drawingXml({ link: 'rId1' }),
      drawingXml({ embed: 'rId6' }),
      '</w:body></w:document>',
    ].join('')
    const result = inspectDocxFigures(document, rels, media)
    const codes = result.structureIssues.map(issue => issue.code)
    expect(codes).toContain('relationship-duplicate')
    expect(codes).toContain('drawing-relationship-missing')
    expect(codes).toContain('relationship-missing')
    expect(codes).toContain('relationship-type')
    expect(codes).toContain('relationship-external')
    expect(codes).toContain('relationship-target')
    expect(codes).toContain('media-missing')
    expect(codes).toContain('drawing-extent-missing')
    expect(result.structureIssues.find(issue => issue.code === 'relationship-missing')?.drawingOrder).toBe(1)
    // r:link 也按关系 ID 解析；重复 ID 的 rId6 保留首次定义。
    expect(result.drawings[6]).toMatchObject({
      relationshipId: 'rId1',
      mediaName: 'word/media/image1.png',
    })
    expect(result.drawings[7]?.relationshipId).toBe('rId6')
  })
})

describe('validateDocxFigures', () => {
  const abstractExpected: DocumentFigureExpectation = {
    order: 0,
    figureNumber: 1,
    section: 'abstract_figure',
    role: 'abstract-view',
    widthMm: 40,
    heightMm: 60,
    areaWidthMm: 40,
    areaHeightMm: 60,
    mediaSha256: '1'.repeat(64),
    image: { format: 'png', widthPx: 10, heightPx: 10, pixelSha256: 'a'.repeat(64) },
  }
  const mainExpected: DocumentFigureExpectation = {
    order: 1,
    figureNumber: 2,
    section: 'figures',
    role: 'main-page',
    mediaSha256: '2'.repeat(64),
    image: { format: 'png', widthPx: 20, heightPx: 20, pixelSha256: 'b'.repeat(64) },
  }
  const expected: DocumentFigureExpectations = {
    abstractFigureNumber: 1,
    drawings: [abstractExpected, mainExpected],
  }
  const firstDrawing: DocxDrawing = {
    order: 0,
    paragraphIndex: 0,
    sectionIndex: 0,
    relationshipId: 'rId1',
    mediaName: 'word/media/image1.png',
    mediaSha256: '1'.repeat(64),
    image: { format: 'png', widthPx: 10, heightPx: 10, pixelSha256: 'a'.repeat(64) },
    widthMm: 40,
    heightMm: 60,
    cropped: false,
  }
  const secondDrawing: DocxDrawing = {
    order: 1,
    paragraphIndex: 1,
    sectionIndex: 4,
    relationshipId: 'rId2',
    mediaName: 'word/media/image2.png',
    mediaSha256: '2'.repeat(64),
    image: { format: 'png', widthPx: 20, heightPx: 20, pixelSha256: 'b'.repeat(64) },
    widthMm: 100,
    heightMm: 100,
    cropped: false,
  }

  function observed(overrides: {
    readonly drawings?: readonly DocxDrawing[]
    readonly structureIssues?: readonly DocxStructureIssue[]
  } = {}): DocxFigureObservation {
    return {
      drawings: overrides.drawings ?? [firstDrawing, secondDrawing],
      ...(overrides.structureIssues === undefined ? {} : { structureIssues: overrides.structureIssues }),
    }
  }

  it('starts from parse-time structure issues', () => {
    expect(validateDocxFigures(observed({
      structureIssues: [{ code: 'relationship-missing', message: 'missing' }],
    }), expected)).toContainEqual({ code: 'relationship-missing', message: 'missing' })
  })

  it('reports missing, extra, swapped, replaced, resized and cropped drawings', () => {
    const missing = validateDocxFigures(observed({ drawings: [] }), expected)
    expect(missing).toContainEqual(expect.objectContaining({ code: 'figure-count-mismatch' }))
    expect(missing[0]?.message).toContain('缺图')

    const extra = validateDocxFigures(observed({
      drawings: [firstDrawing, secondDrawing, {
        order: 2,
        paragraphIndex: 2,
        sectionIndex: 0,
        mediaSha256: '3'.repeat(64),
        widthMm: 1,
        heightMm: 1,
        cropped: false,
      }],
    }), expected)
    expect(extra.find(issue => issue.code === 'figure-count-mismatch')?.message).toContain('重图/多图')

    const swapped = validateDocxFigures(observed({
      drawings: [
        firstDrawing,
        {
          ...secondDrawing,
          mediaSha256: '1'.repeat(64),
          image: { format: 'png', widthPx: 10, heightPx: 10, pixelSha256: 'a'.repeat(64) },
        },
      ],
    }), expected)
    const orderIssue = swapped.find(issue => issue.code === 'figure-order-mismatch')
    expect(orderIssue?.message).toContain('实际是图1')

    const replaced = validateDocxFigures(observed({
      drawings: [
        firstDrawing,
        {
          ...secondDrawing,
          mediaSha256: '9'.repeat(64),
          mediaName: 'word/media/x.png',
          image: { format: 'png', widthPx: 20, heightPx: 20, pixelSha256: '9'.repeat(64) },
        },
      ],
    }), expected)
    expect(replaced).toContainEqual(expect.objectContaining({ code: 'figure-content-mismatch' }))

    const transcoded = validateDocxFigures(observed({
      drawings: [
        firstDrawing,
        { ...secondDrawing, mediaSha256: 'f'.repeat(64) },
      ],
    }), expected)
    expect(transcoded).toEqual([])

    const badImage = validateDocxFigures(observed({
      drawings: [
        firstDrawing,
        {
          ...secondDrawing,
          image: { format: 'png', widthPx: 21, heightPx: 22, pixelSha256: 'c'.repeat(64) },
        },
      ],
    }), expected)
    expect(badImage.map(issue => issue.code)).toEqual([
      'figure-content-mismatch',
      'figure-image-mismatch',
      'figure-image-mismatch',
    ])

    const resized = validateDocxFigures(observed({
      drawings: [
        { ...firstDrawing, widthMm: 45, heightMm: 65, cropped: true },
        { ...secondDrawing, widthMm: 50, heightMm: 50 },
      ],
    }), expected)
    expect(resized.filter(issue => issue.code === 'figure-crop')).toHaveLength(2)
    expect(resized.filter(issue => issue.code === 'figure-size-mismatch')).toHaveLength(2)
    expect(resized.some(issue => issue.message.includes('超出可用区'))).toBe(true)

    const wrongSection = validateDocxFigures(observed({
      drawings: [
        { ...firstDrawing, sectionIndex: 2 },
        { ...secondDrawing, sectionIndex: 1 },
      ],
    }), expected)
    expect(wrongSection).toContainEqual(expect.objectContaining({ code: 'figure-section-mismatch' }))
    const multipleAbstractSections = validateDocxFigures(observed({
      drawings: [firstDrawing, { ...firstDrawing, order: 2, sectionIndex: 3 }],
    }), { ...expected, drawings: [abstractExpected, { ...abstractExpected, order: 2 }] })
    expect(multipleAbstractSections.some(issue => issue.code === 'figure-section-mismatch')).toBe(true)
    const abstractMismatch = validateDocxFigures(observed(), {
      ...expected,
      abstractFigureNumber: 2,
    })
    expect(abstractMismatch).toContainEqual(expect.objectContaining({ code: 'figure-abstract-mismatch' }))
  })

  it('handles missing observations, unnamed media and sparse inputs', () => {
    expect(validateDocxFigures({}, { drawings: [] })).toEqual([])
    const { mediaName: _mediaName, ...secondUnnamed } = secondDrawing
    const unnamed = validateDocxFigures(observed({
      drawings: [
        firstDrawing,
        {
          ...secondUnnamed,
          mediaSha256: '9'.repeat(64),
          image: { format: 'png', widthPx: 20, heightPx: 20, pixelSha256: '9'.repeat(64) },
        },
      ],
    }), expected)
    const unnamedIssue = unnamed.find(issue => issue.code === 'figure-content-mismatch')
    expect(unnamedIssue?.message).toContain('9'.repeat(64))
    const sparseActual: DocxDrawing[] = []
    sparseActual.length = 1
    expect(validateDocxFigures({ drawings: sparseActual }, {
      drawings: [abstractExpected],
    })).not.toContainEqual(expect.objectContaining({ code: 'figure-content-mismatch' }))
    const sparseExpected: DocumentFigureExpectation[] = []
    sparseExpected.length = 1
    expect(validateDocxFigures({
      drawings: [firstDrawing],
    }, { drawings: sparseExpected })).not.toContainEqual(expect.objectContaining({ code: 'figure-content-mismatch' }))
  })

  it('skips checks whose observed or expected values are unavailable', () => {
    const skip = validateDocxFigures({
      drawings: [
        { order: 0, paragraphIndex: 0, sectionIndex: 1, cropped: false },
        { order: 1, paragraphIndex: 1, sectionIndex: 4, widthMm: 10, heightMm: 10, mediaSha256: '2'.repeat(64), cropped: false },
      ],
    }, expected)
    expect(skip.every(issue => issue.code !== 'figure-size-mismatch')).toBe(true)
    expect(skip.every(issue => issue.code !== 'figure-content-mismatch')).toBe(true)

    const {
      widthMm: _width,
      heightMm: _height,
      areaWidthMm: _areaWidth,
      areaHeightMm: _areaHeight,
      ...abstractWithoutDimensions
    } = abstractExpected
    const { image: _image, ...mainWithoutImage } = mainExpected
    const noDimensions = validateDocxFigures(observed(), {
      drawings: [abstractWithoutDimensions, mainWithoutImage],
    })
    expect(noDimensions).toEqual([])
  })
})

describe('docxFigurePreviews', () => {
  it('builds previews only from fully resolved drawings and keeps media bytes', () => {
    const document = [
      '<w:document><w:body>',
      drawingXml({ embed: 'rId1' }),
      drawingXml({ embed: 'rId1', noExtent: true }),
      '</w:body></w:document>',
    ].join('')
    const rels = `<Relationships>${relationshipXml('rId1', 'type/image', 'media/image1.png')}</Relationships>`
    const inspection = inspectDocxFigures(document, rels, media)
    const previews = docxFigurePreviews(inspection.drawings, media)
    expect(previews).toHaveLength(1)
    expect(previews[0]).toMatchObject({
      order: 0,
      sectionIndex: 0,
      relationshipId: 'rId1',
      mediaName: 'word/media/image1.png',
      mediaSha256: '1'.repeat(64),
      widthMm: 10,
      heightMm: 20,
      cropped: false,
    })
    expect(Buffer.from(previews[0]?.mediaBytes ?? new Uint8Array())).toEqual(Buffer.from(PNG_ONE))

    const unresolved = docxFigurePreviews([{
      order: 0,
      paragraphIndex: 0,
      sectionIndex: 0,
      widthMm: 1,
      heightMm: 1,
      cropped: false,
    }], {
      bytes: new Map(),
      digests: new Map(),
    })
    expect(unresolved).toEqual([])
    const baseDrawing: DocxDrawing = {
      order: 0,
      paragraphIndex: 0,
      sectionIndex: 0,
      relationshipId: 'rId1',
      mediaName: 'word/media/image1.png',
      mediaSha256: '1'.repeat(64),
      image: { format: 'other' },
      widthMm: 1,
      heightMm: 1,
      cropped: false,
    }
    const { relationshipId: _r, mediaName: _m, mediaSha256: _s, image: _i, widthMm: _w, heightMm: _h, ...bare } = baseDrawing
    const missingParts: readonly DocxDrawing[] = [
      bare,
      { ...bare, relationshipId: 'rId1' },
      { ...bare, relationshipId: 'rId1', mediaName: 'word/media/image1.png' },
      { ...bare, relationshipId: 'rId1', mediaName: 'word/media/image1.png', mediaSha256: '1'.repeat(64) },
      { ...bare, relationshipId: 'rId1', mediaName: 'word/media/image1.png', mediaSha256: '1'.repeat(64), image: { format: 'other' } },
      { ...bare, relationshipId: 'rId1', mediaName: 'word/media/image1.png', mediaSha256: '1'.repeat(64), image: { format: 'other' }, widthMm: 1 },
      baseDrawing,
      { ...baseDrawing, mediaName: 'word/media/absent.png' },
    ]
    expect(docxFigurePreviews(missingParts.slice(0, 6), media)).toEqual([])
    expect(docxFigurePreviews(missingParts, media)).toHaveLength(1)
  })
})
