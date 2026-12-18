/**
 * 测试用最小 DOCX 生成器：与 patent-filing 的成品结构一致（5 节、关系表与绘图）。
 * @module @deepseek-ai/dsh-patent-filing/tests/docx-fixture
 */

import { createHash } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'

/** 构造只含一个摘要附图与主图的测试 DOCX。 */
export function fixtureDocx(figures: readonly (Uint8Array | string)[]): Uint8Array {
  const relations: string[] = []
  const media: Record<string, Uint8Array> = {}
  const relByDigest = new Map<string, string>()
  let next = 1
  const drawing = (index: number, abstract: boolean): string => {
    const figure = figures[index]
    if (figure === undefined) throw new Error(`missing figure ${String(index)}`)
    const bytes = typeof figure === 'string' ? strToU8(figure) : figure
    const digest = createHash('sha256').update(bytes).digest('hex')
    let rid = relByDigest.get(digest)
    if (rid === undefined) {
      rid = `rId${String(next)}`
      media[`word/media/image${String(next)}.png`] = bytes
      relations.push(`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${String(next)}.png"/>`)
      next += 1
      relByDigest.set(digest, rid)
    }
    const w = abstract ? 40 : 100
    const h = abstract ? 60 : 100
    return `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="${w * 36000}" cy="${h * 36000}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  }
  const parts: string[] = []
  if (figures.length > 0) {
    parts.push('<w:p><w:pPr><w:sectPr/></w:pPr></w:p>', drawing(0, true), '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>', '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>', '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>', ...figures.map((_, index) => drawing(index, false)))
  }
  const body = `<w:body>${parts.join('')}<w:sectPr/></w:body>`
  const document = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">${body}</w:document>`
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relations.join('')}</Relationships>`
  return zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'word/document.xml': strToU8(document),
    'word/_rels/document.xml.rels': strToU8(rels),
    ...media,
  })
}
