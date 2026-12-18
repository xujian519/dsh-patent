/**
 * 测试用最小 DOCX：带正文分节、关系表、媒体条目与实际 `wp:extent` 尺寸，
 * 让读回逻辑按真实成品结构核对图序、摘要指定与落版尺寸。
 * @module @deepseek-ai/dsh-patent-filing/tests/docx-fixture
 */

import { createHash } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'

/** 一张待嵌入测试位图。 */
export type FixtureDocxFigure = {
  /** 图片字节。 */
  readonly bytes: Uint8Array | string
  /** 显示宽（毫米）；缺省按摘要/主图给默认值。 */
  readonly widthMm?: number
  /** 显示高（毫米）；缺省按摘要/主图给默认值。 */
  readonly heightMm?: number
}

/** 构造测试 DOCX 的选项。 */
export type FixtureDocxOptions = {
  /** 按图号 1..N 排列的位图。 */
  readonly figures: readonly FixtureDocxFigure[]
  /** 摘要附图图号（1 起）；缺省 1。 */
  readonly abstractFigureNumber?: number
  /** 摘要附图显示宽（毫米）；缺省沿用图自身的尺寸。 */
  readonly abstractWidthMm?: number
  /** 摘要附图显示高（毫米）；缺省沿用图自身的尺寸。 */
  readonly abstractHeightMm?: number
  /** 覆盖生成的 document.xml。 */
  readonly documentXml?: string
  /** 覆盖关系部件文本。 */
  readonly relationshipsXml?: string
  /** 额外写入的 ZIP 条目。 */
  readonly extraEntries?: Readonly<Record<string, Uint8Array | string>>
}

/** 把毫米换算为 EMU 字符串。 */
function emu(mm: number): string {
  return String(Math.round(mm * 36_000))
}

/** 生成一个带关系的绘图段落。 */
export function drawingParagraphXml(
  relationshipId: string,
  widthMm: number,
  heightMm: number,
  extra = '',
): string {
  return `<w:p><w:r><w:drawing><wp:inline>${extra}<wp:extent cx="${emu(widthMm)}" cy="${emu(heightMm)}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${relationshipId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

/** 生成一个分节边界段落。 */
function sectionBreakXml(): string {
  return '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>'
}

/** 生成正文 XML（5 节：摘要/摘要附图/权利要求书/说明书/说明书附图）。 */
function buildDocumentXml(
  abstractDrawing: string | undefined,
  mainDrawings: readonly string[],
): string {
  const body = [
    '<w:p><w:r><w:t>说明书摘要</w:t></w:r></w:p>',
    sectionBreakXml(),
    '<w:p><w:r><w:t>摘要附图</w:t></w:r></w:p>',
    ...(abstractDrawing === undefined ? [] : [abstractDrawing]),
    sectionBreakXml(),
    '<w:p><w:r><w:t>权利要求书</w:t></w:r></w:p>',
    sectionBreakXml(),
    '<w:p><w:r><w:t>说明书</w:t></w:r></w:p>',
    sectionBreakXml(),
    '<w:p><w:r><w:t>说明书附图</w:t></w:r></w:p>',
    ...mainDrawings,
    '<w:sectPr/>',
  ].join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}</w:body></w:document>`
}

/**
 * 生成一份带正文附图结构的测试 DOCX。
 * 媒体按正文首次出现顺序命名为 `word/media/imageN.png`，关系 ID 为 `rIdN`；
 * 摘要附图与主图共用同一媒体时复用同一关系。
 * @param options - 图、摘要指定与覆盖项。
 * @returns 可写入磁盘的 DOCX 字节。
 */
export function fixtureDocx(options: FixtureDocxOptions): Uint8Array {
  const figures = options.figures
  if (figures.length === 0 && options.documentXml === undefined) {
    const entries: Record<string, Uint8Array> = {
      '[Content_Types].xml': strToU8('<Types/>'),
      'word/document.xml': strToU8('<w:document><w:body><w:p/></w:body></w:document>'),
    }
    for (const [name, value] of Object.entries(options.extraEntries ?? {})) {
      entries[name] = typeof value === 'string' ? strToU8(value) : value
    }
    return zipSync(entries)
  }
  const mediaByDigest = new Map<string, string>()
  const mediaEntries: Record<string, Uint8Array> = {}
  const relationships: string[] = []
  let nextMedia = 1
  const drawingFor = (figure: FixtureDocxFigure, abstract: boolean): string => {
    const bytes = typeof figure.bytes === 'string' ? strToU8(figure.bytes) : figure.bytes
    const digest = createHash('sha256').update(bytes).digest('hex')
    let relationshipId = mediaByDigest.get(digest)
    if (relationshipId === undefined) {
      const index = nextMedia
      nextMedia += 1
      relationshipId = `rId${String(index)}`
      mediaEntries[`word/media/image${String(index)}.png`] = bytes
      relationships.push(`<Relationship Id="${relationshipId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${String(index)}.png"/>`)
      mediaByDigest.set(digest, relationshipId)
    }
    const widthMm = abstract
      ? options.abstractWidthMm ?? figure.widthMm ?? 40
      : figure.widthMm ?? 100
    const heightMm = abstract
      ? options.abstractHeightMm ?? figure.heightMm ?? 60
      : figure.heightMm ?? 100
    return drawingParagraphXml(relationshipId, widthMm, heightMm)
  }
  const abstractNumber = options.abstractFigureNumber ?? (figures.length > 0 ? 1 : undefined)
  const abstractFigure = abstractNumber === undefined ? undefined : figures[abstractNumber - 1]
  const abstractDrawing = abstractFigure === undefined ? undefined : drawingFor(abstractFigure, true)
  const mainDrawings = figures.map(figure => drawingFor(figure, false))
  const documentXml = options.documentXml ?? buildDocumentXml(abstractDrawing, mainDrawings)
  const defaultRels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships.join('')}</Relationships>`
  const entries: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(documentXml),
    'word/_rels/document.xml.rels': strToU8(options.relationshipsXml ?? defaultRels),
    ...mediaEntries,
  }
  for (const [name, value] of Object.entries(options.extraEntries ?? {})) {
    entries[name] = typeof value === 'string' ? strToU8(value) : value
  }
  return zipSync(entries)
}
