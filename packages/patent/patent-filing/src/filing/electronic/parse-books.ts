/**
 * 官方转换件各书的语义解析：从已解析 XML 提取权利要求、说明书章节与块、
 * 说明书附图、摘要、请求书摘要附图指定，并在节点级记录标准违规。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/parse-books
 */

import { SPEC_PART_HEADINGS, type SpecPartId } from '@deepseek-ai/dsh-patent-core'
import type { ElectronicFilingIssue, ElectronicImageReference } from '../../types.ts'
import { ELECTRONIC_FILING_STANDARD } from './standard.ts'
import { childElements, elementText, firstChildElement, inlineText, type XmlElement } from './xml.ts'

/** 说明书中的一个块。 */
export type ParsedDescriptionBlock =
  | {
    readonly kind: 'paragraph'
    readonly text: string
    readonly num?: string
    readonly node: string
    readonly line: number
    /** 段落内出现的图片/公式/表格对象数；非零时文本核对之外还需记录未比较对象。 */
    readonly inlineObjects: number
  }
  | {
    readonly kind: 'table'
    readonly rows: readonly (readonly string[])[]
    readonly node: string
    readonly line: number
  }
  | {
    readonly kind: 'table-image'
    readonly node: string
    readonly line: number
  }

/** 说明书的一个五部分章节。 */
export interface ParsedDescriptionSection {
  readonly partId: SpecPartId
  readonly element: string
  readonly heading?: string
  readonly blocks: readonly ParsedDescriptionBlock[]
  readonly node: string
  readonly line: number
}

/** 解析后的权利要求项。 */
export interface ParsedClaim {
  readonly number: number
  readonly text: string
  readonly node: string
  readonly line: number
  readonly inlineObjects: number
}

/** 解析后的说明书。 */
export interface ParsedDescription {
  readonly title?: { readonly text: string; readonly node: string; readonly line: number }
  readonly sections: readonly ParsedDescriptionSection[]
}

/** 解析后的摘要。 */
export interface ParsedAbstract {
  readonly paragraphs: readonly { readonly text: string; readonly num?: string; readonly node: string; readonly line: number }[]
  readonly hasSeparateAbstractFigure: boolean
}

/** 解析后的说明书附图。 */
export interface ParsedDrawingFigure {
  readonly number: number
  readonly labels?: string
  readonly node: string
  readonly line: number
  readonly image?: ElectronicImageReference
}

/** 解析后的请求书摘要附图指定。 */
export type ParsedRequestBook =
  | {
    readonly code: string
    readonly file: string
    readonly abstractFigureNumber: number
    readonly node: string
    readonly line: number
  }
  | {
    readonly code: string
    readonly file: string
    readonly abstractFigureNumber?: undefined
    readonly node?: string
    readonly line?: number
  }

/** 解析后的案卷包。 */
export interface ParsedElectronicPackage {
  /** 包内全部文件（已剥离统一根目录，路径为 POSIX 相对路径）。 */
  readonly entries: ReadonlyMap<string, Uint8Array>
  /** 排序后的路径与文件摘要派生的规范包摘要。 */
  readonly packageDigest: string
  /** 是否含 List.xml。 */
  readonly hasListXml: boolean
  /** 确认的标准版本；无法确认时缺省。 */
  readonly standardVersion?: string
  /** 各书是否出现及其路径。 */
  readonly books: ReadonlyMap<string, string>
  readonly claims?: readonly ParsedClaim[]
  readonly description?: ParsedDescription
  readonly abstract?: ParsedAbstract
  readonly drawings?: readonly ParsedDrawingFigure[]
  readonly requests: readonly ParsedRequestBook[]
  /** 全部图片引用（含缺失资源的引用；缺失时 image 缺省）。 */
  readonly images: readonly ElectronicImageReference[]
  /** 回读阶段发现的问题。 */
  readonly issues: readonly ElectronicFilingIssue[]
}

/** 解析图片元素的回调：由案卷包读取层解析相对文件并读取图片身份。 */
export type ImageRegistrar = (input: {
  readonly book: string
  readonly file: string
  readonly declaredFormat: string
  readonly widthMm?: number
  readonly heightMm?: number
  readonly node: string
  readonly line: number
  readonly figureNumber?: number
}) => ElectronicImageReference

/** 单书解析上下文。 */
export interface BookParseContext {
  readonly book: string
  readonly file: string
  readonly issues: ElectronicFilingIssue[]
  readonly registerImage: ImageRegistrar
}

/** 说明书元素到草案章节 id 的映射。 */
const DESCRIPTION_SECTIONS: Readonly<Record<string, SpecPartId>> = {
  'technical-field': 'technicalField',
  'background-art': 'background',
  disclosure: 'summary',
  'description-of-drawings': 'drawingDescriptions',
  'mode-for-invention': 'embodiment',
}

/** 说明书中其他已定义但不属于草案五部分的章节。 */
const UNSUPPORTED_DESCRIPTION_SECTIONS = new Set([
  'best-mode',
  'industrial-applicability',
  'sequence-list-text',
])

/** 记录一条阻断问题。 */
function addIssue(
  issues: ElectronicFilingIssue[],
  code: string,
  message: string,
  file: string,
  node: string,
  line: number,
  blocking = true,
): void {
  issues.push({ code, message, blocking, file, node, line })
}

/**
 * 归一化比较文本：换行统一并压缩空白。
 * @param text - 原始文本。
 * @returns 归一化文本。
 */
export function normalizeText(text: string): string {
  return text.replace(/\r\n?/gu, '\n').replace(/\s+/gu, ' ').trim()
}

/** 取子元素并附 1 起同名序号路径。 */
function indexedChildren(parent: XmlElement, parentPath: string): { element: XmlElement; path: string }[] {
  const counts = new Map<string, number>()
  return parent.children.flatMap((child) => {
    if (child.type !== 'element') return []
    const next = (counts.get(child.name) ?? 0) + 1
    counts.set(child.name, next)
    return [{ element: child, path: `${parentPath}/${child.name}[${String(next)}]` }]
  })
}

/** 统计元素内部的不可直接比较对象（公式、图片、表格等）。 */
function countInlineObjects(element: XmlElement): number {
  let count = 0
  for (const child of element.children) {
    if (child.type !== 'element') continue
    if (['img', 'maths', 'chemistry', 'math', 'tables', 'table', 'table-external-doc'].includes(child.name)) {
      count += 1
      continue
    }
    count += countInlineObjects(child)
  }
  return count
}

/** 从 img 元素提取图片引用并登记；必填属性缺失或格式未知时记问题。 */
function imageReference(
  context: BookParseContext,
  element: XmlElement,
  node: string,
  figureNumber?: number,
): ElectronicImageReference | undefined {
  const file = element.attributes['file']
  if (file === undefined || file.trim() === '') {
    addIssue(context.issues, 'image-file-missing-attribute', 'img 缺少 file 属性', context.file, node, element.line)
    return undefined
  }
  const declaredFormat = (element.attributes['img-format'] ?? '').trim()
  if (!(ELECTRONIC_FILING_STANDARD.images.declaredFormats as readonly string[]).includes(declaredFormat)) {
    addIssue(
      context.issues,
      'image-format-unsupported',
      `img 的 img-format=${JSON.stringify(declaredFormat)} 不在官方允许格式 ${ELECTRONIC_FILING_STANDARD.images.declaredFormats.join('/')} 内`,
      context.file,
      node,
      element.line,
    )
    return undefined
  }
  const widthMm = numericAttribute(context, element, 'wi', node)
  const heightMm = numericAttribute(context, element, 'he', node)
  return context.registerImage({
    book: context.book,
    file,
    declaredFormat,
    ...(widthMm === undefined ? {} : { widthMm }),
    ...(heightMm === undefined ? {} : { heightMm }),
    node,
    line: element.line,
    ...(figureNumber === undefined ? {} : { figureNumber }),
  })
}

/** 读取图片的毫米尺寸属性；非正数或缺失时记问题。 */
function numericAttribute(context: BookParseContext, element: XmlElement, name: string, node: string): number | undefined {
  const raw = element.attributes[name]
  if (raw === undefined || raw.trim() === '') {
    addIssue(context.issues, 'image-dimension-missing', `img 缺少 ${name} 尺寸属性`, context.file, node, element.line)
    return undefined
  }
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    addIssue(context.issues, 'image-dimension-invalid', `img 的 ${name}=${JSON.stringify(raw)} 不是正数`, context.file, node, element.line)
    return undefined
  }
  return value
}

/**
 * 解析 100001 权利要求书中的全部权利要求。
 * @param root - `cn-application-body` 根元素。
 * @param context - 解析上下文。
 * @returns 权利要求项列表；缺少 `cn-claims` 时缺省。
 */
export function parseClaimsBook(root: XmlElement, context: BookParseContext): ReturnType<typeof parseClaimsSection> | undefined {
  const sections = childElements(root, 'cn-claims')
  if (sections.length !== 1) {
    addIssue(context.issues, 'claims-section-missing', '100001 必须恰好包含一个 cn-claims', context.file, 'cn-application-body', root.line)
    return undefined
  }
  const section = sections[0]
  /* v8 ignore next -- 上一行已保证 length === 1，这里只做类型收窄 */
  if (section === undefined) return undefined
  return parseClaimsSection(section, 'cn-application-body/cn-claims[1]', context)
}

/** 解析一个权项集合。 */
function parseClaimsSection(section: XmlElement, sectionPath: string, context: BookParseContext) {
  const claims = indexedChildren(section, sectionPath).filter(entry => entry.element.name === 'claim')
  if (claims.length === 0) {
    addIssue(context.issues, 'claims-empty', 'cn-claims 至少需要一项权利要求', context.file, sectionPath, section.line)
  }
  const parsed: {
    readonly number: number
    readonly text: string
    readonly node: string
    readonly line: number
    readonly inlineObjects: number
  }[] = []
  for (const [index, entry] of claims.entries()) {
    const claim = entry.element
    const expectedNumber = index + 1
    const rawNumber = claim.attributes['num']
    const number = Number(rawNumber)
    if (rawNumber === undefined || !Number.isInteger(number) || number <= 0) {
      addIssue(context.issues, 'claim-number-invalid', `claim 的 num=${JSON.stringify(rawNumber)} 不是正整数`, context.file, entry.path, claim.line)
    } else if (number !== expectedNumber) {
      addIssue(context.issues, 'claim-number-sequence', `权利要求编号应为 ${String(expectedNumber)}，实际为 ${String(number)}`, context.file, entry.path, claim.line)
    }
    const texts = indexedChildren(claim, entry.path).filter(child => child.element.name === 'claim-text')
    if (texts.length === 0) {
      addIssue(context.issues, 'claim-text-missing', 'claim 至少需要一个 claim-text', context.file, entry.path, claim.line)
    }
    let text = ''
    let inlineObjects = 0
    for (const textEntry of texts) {
      text += (text === '' ? '' : '\n') + normalizeText(inlineText(textEntry.element))
      inlineObjects += countInlineObjects(textEntry.element) + (parseFormulaImages(textEntry.element, textEntry.path, context))
    }
    parsed.push({
      number: Number.isInteger(number) && number > 0 ? number : expectedNumber,
      text: normalizeText(text),
      node: entry.path,
      line: claim.line,
      inlineObjects,
    })
  }
  return parsed
}

/** 段落或权项内部的公式/化学式图像登记；返回登记的图像数。 */
function parseFormulaImages(element: XmlElement, parentPath: string, context: BookParseContext): number {
  let count = 0
  for (const { element: child, path } of indexedChildren(element, parentPath)) {
    if (child.name === 'img') {
      imageReference(context, child, path)
      count += 1
    } else if (child.name !== 'tables') {
      count += parseFormulaImages(child, path, context)
    }
  }
  return count
}

/** 表格块解析：返回表格行或表格图片块。 */
type ParsedTableBlock =
  | { readonly kind: 'table'; readonly rows: readonly (readonly string[])[]; readonly node: string; readonly line: number }
  | { readonly kind: 'table-image'; readonly node: string; readonly line: number }

/**
 * 解析 100002 说明书：发明名称、五部分章节与段落/表格块。
 * @param root - `cn-application-body` 根元素。
 * @param context - 解析上下文。
 * @returns 解析后的说明书；缺少 description 时缺省。
 */
export function parseDescriptionBook(root: XmlElement, context: BookParseContext): ReturnType<typeof parseDescriptionElement> | undefined {
  const descriptions = childElements(root, 'description')
  if (descriptions.length !== 1) {
    addIssue(context.issues, 'description-missing', '100002 必须恰好包含一个 description', context.file, 'cn-application-body', root.line)
    return undefined
  }
  const description = descriptions[0]
  /* v8 ignore next -- 上一行已保证 length === 1，这里只做类型收窄 */
  if (description === undefined) return undefined
  return parseDescriptionElement(description, 'cn-application-body/description[1]', context)
}

/** 解析一个 description 元素。 */
function parseDescriptionElement(description: XmlElement, descriptionPath: string, context: BookParseContext) {
  const titleElement = firstChildElement(description, 'invention-title')
  const title = titleElement === undefined
    ? undefined
    : {
      text: normalizeText(elementText(titleElement)),
      node: `${descriptionPath}/invention-title[1]`,
      line: titleElement.line,
    }
  if (titleElement === undefined) {
    addIssue(context.issues, 'invention-title-missing', 'description 缺少 invention-title', context.file, descriptionPath, description.line)
  }
  const sections = []
  for (const entry of indexedChildren(description, descriptionPath)) {
    const element = entry.element
    if (element.name === 'invention-title') continue
    if (element.name === 'heading' || element.name === 'p') {
      addIssue(context.issues, 'description-node-outside-section', `description 下出现不属于五部分章节的 ${element.name}`, context.file, entry.path, element.line)
      continue
    }
    const partId = DESCRIPTION_SECTIONS[element.name]
    if (partId === undefined) {
      if (UNSUPPORTED_DESCRIPTION_SECTIONS.has(element.name)) {
        addIssue(context.issues, 'description-section-unsupported', `说明书出现草案五部分之外的章节 ${element.name}`, context.file, entry.path, element.line)
      } else {
        addIssue(context.issues, 'description-section-unknown', `description 出现未知子元素 ${element.name}`, context.file, entry.path, element.line)
      }
      continue
    }
    sections.push(parseDescriptionSection(element, entry.path, partId, context))
  }
  return { ...(title === undefined ? {} : { title }), sections }
}

/** 解析一个五部分章节。 */
function parseDescriptionSection(element: XmlElement, sectionPath: string, partId: SpecPartId, context: BookParseContext) {
  const expectedHeading = SPEC_PART_HEADINGS[partId]
  let heading: string | undefined
  const blocks: ParsedDescriptionBlock[] = []
  for (const entry of indexedChildren(element, sectionPath)) {
    const child = entry.element
    if (child.name === 'heading') {
      const text = normalizeText(elementText(child))
      if (heading === undefined) {
        heading = text
        if (text !== expectedHeading) {
          addIssue(context.issues, 'section-heading-mismatch', `章节标题应为「${expectedHeading}」，实际为「${text}」`, context.file, entry.path, child.line)
        }
      } else {
        addIssue(context.issues, 'unexpected-heading', '章节内出现额外标题，草案无法表达', context.file, entry.path, child.line)
      }
    } else if (child.name === 'p') {
      parseParagraphElement(child, entry.path, blocks, context)
    } else if (child.name === 'tables') {
      blocks.push(...parseTablesElement(child, entry.path, context))
    } else if (child.name === 'table') {
      blocks.push(parseTableElement(child, entry.path, context))
    } else if (child.name === 'ul' || child.name === 'ol') {
      parseListElement(child, entry.path, blocks, context)
    } else if (child.name === 'maths' || child.name === 'chemistry' || child.name === 'math') {
      blocks.push({
        kind: 'paragraph',
        text: normalizeText(elementText(child)),
        node: entry.path,
        line: child.line,
        inlineObjects: 1,
      })
      parseFormulaImages(child, entry.path, context)
    } else {
      addIssue(context.issues, 'description-child-unknown', `章节内出现未支持的节点 ${child.name}`, context.file, entry.path, child.line)
    }
  }
  return {
    partId,
    element: element.name,
    ...(heading === undefined ? {} : { heading }),
    blocks,
    node: sectionPath,
    line: element.line,
  }
}

/** 解析 p 元素：校验段落属性，拆分嵌套表格并统计不可比较对象。 */
function parseParagraphElement(
  paragraph: XmlElement,
  paragraphPath: string,
  blocks: ParsedDescriptionBlock[],
  context: BookParseContext,
): void {
  checkParagraphAttributes(paragraph, paragraphPath, context)
  const nestedTables = indexedChildren(paragraph, paragraphPath).filter(entry =>
    entry.element.name === 'tables' || entry.element.name === 'table')
  const text = normalizeText(inlineTextWithoutTables(paragraph))
  const inlineObjects = countInlineObjectsWithoutTables(paragraph)
    + nestedTables.reduce((count, entry) => count + (entry.element.name === 'tables' ? countFormulaImages(entry.element) : 1), 0)
  if (text !== '' || nestedTables.length === 0) {
    blocks.push({
      kind: 'paragraph',
      ...(paragraph.attributes['num'] === undefined ? {} : { num: paragraph.attributes['num'] }),
      text,
      node: paragraphPath,
      line: paragraph.line,
      inlineObjects: Math.max(0, inlineObjects - nestedTables.length),
    })
  }
  for (const entry of nestedTables) {
    if (entry.element.name === 'tables') {
      blocks.push(...parseTablesElement(entry.element, entry.path, context))
    } else {
      blocks.push(parseTableElement(entry.element, entry.path, context))
    }
  }
  parseFormulaImages(paragraph, paragraphPath, context)
}

/** 校验 DTD 要求 p 带 num 与 Italic。 */
function checkParagraphAttributes(paragraph: XmlElement, path: string, context: BookParseContext): void {
  const num = paragraph.attributes['num']
  if (num === undefined || num.trim() === '') {
    addIssue(context.issues, 'paragraph-number-missing', 'p 缺少 num 属性', context.file, path, paragraph.line)
  }
  if (paragraph.attributes['Italic'] === undefined) {
    addIssue(context.issues, 'paragraph-italic-missing', 'p 缺少 Italic 属性', context.file, path, paragraph.line)
  }
}

/** 取段落文本但排除其中嵌套的 tables 子树。 */
function inlineTextWithoutTables(element: XmlElement): string {
  let text = ''
  for (const child of element.children) {
    if (child.type === 'text') {
      text += child.text
    } else if (child.name === 'tables' || child.name === 'table') {
      continue
    } else if (child.name === 'br') {
      text += '\n'
    } else {
      text += inlineTextWithoutTables(child)
    }
  }
  return text
}

/** 统计排除表格对象后的内联对象数。 */
function countInlineObjectsWithoutTables(element: XmlElement): number {
  let count = 0
  for (const child of element.children) {
    if (child.type !== 'element') continue
    if (child.name === 'tables' || child.name === 'table') continue
    if (['img', 'maths', 'chemistry', 'math', 'table-external-doc'].includes(child.name)) {
      count += 1
      continue
    }
    count += countInlineObjectsWithoutTables(child)
  }
  return count
}

/** 统计 tables 子树内的公式/图片对象。 */
function countFormulaImages(element: XmlElement): number {
  let count = 0
  for (const child of element.children) {
    if (child.type !== 'element') continue
    if (child.name === 'img') count += 1
    else count += countFormulaImages(child)
  }
  return count
}

/** 解析 tables 元素：图片表格或结构化表格。 */
function parseTablesElement(element: XmlElement, path: string, context: BookParseContext): ParsedTableBlock[] {
  const image = firstChildElement(element, 'img')
  if (image !== undefined) {
    imageReference(context, image, `${path}/img[1]`)
    return [{ kind: 'table-image', node: path, line: element.line }]
  }
  const table = firstChildElement(element, 'table')
  if (table !== undefined) return [parseTableElement(table, `${path}/table[1]`, context)]
  const external = firstChildElement(element, 'cn-tablef')
  if (external !== undefined) {
    addIssue(context.issues, 'external-table-unverified', '外部表格文件无法在包内比较', context.file, path, element.line)
    return [{ kind: 'table-image', node: path, line: element.line }]
  }
  addIssue(context.issues, 'tables-empty', 'tables 既无 img 也无 table', context.file, path, element.line)
  return []
}

/** 解析 OASIS 交换表格模型的行与单元格文本。 */
function parseTableElement(element: XmlElement, path: string, context: BookParseContext): ParsedTableBlock {
  const rows: string[][] = []
  const visit = (current: XmlElement, currentPath: string): void => {
    for (const entry of indexedChildren(current, currentPath)) {
      if (entry.element.name === 'row') {
        const cells = indexedChildren(entry.element, entry.path)
          .filter(cell => cell.element.name === 'entry')
          .map(cell => normalizeText(elementText(cell.element)))
        if (cells.length === 0) {
          addIssue(context.issues, 'table-row-empty', '表格行没有 entry', context.file, entry.path, entry.element.line)
        }
        rows.push(cells)
      } else if (['tgroup', 'thead', 'tbody', 'tfoot'].includes(entry.element.name)) {
        visit(entry.element, entry.path)
      }
    }
  }
  visit(element, path)
  if (rows.length === 0) {
    addIssue(context.issues, 'table-empty', '表格没有行', context.file, path, element.line)
  }
  return { kind: 'table', rows, node: path, line: element.line }
}

/** 把列表项摊平为独立段落块，与草案列表块的成文投影一致。 */
function parseListElement(
  element: XmlElement,
  path: string,
  blocks: ParsedDescriptionBlock[],
  context: BookParseContext,
): void {
  const items = indexedChildren(element, path).filter(entry => entry.element.name === 'li')
  if (items.length === 0) {
    addIssue(context.issues, 'list-empty', `${element.name} 没有列表项`, context.file, path, element.line)
  }
  for (const entry of items) {
    blocks.push({
      kind: 'paragraph',
      text: normalizeText(inlineText(entry.element)),
      node: entry.path,
      line: entry.element.line,
      inlineObjects: countInlineObjects(entry.element),
    })
    parseFormulaImages(entry.element, entry.path, context)
  }
}

/**
 * 解析 100003 说明书附图：逐图解析 figure 与 img，校验图号顺序与引用。
 * @param root - `cn-application-body` 根元素。
 * @param context - 解析上下文。
 * @returns 附图列表；缺少 cn-drawings 时缺省。
 */
export function parseDrawingsBook(root: XmlElement, context: BookParseContext): ReturnType<typeof parseDrawingsSection> | undefined {
  const sections = childElements(root, 'cn-drawings')
  if (sections.length !== 1) {
    addIssue(context.issues, 'drawings-section-missing', '100003 必须恰好包含一个 cn-drawings', context.file, 'cn-application-body', root.line)
    return undefined
  }
  const section = sections[0]
  /* v8 ignore next -- 上一行已保证 length === 1，这里只做类型收窄 */
  if (section === undefined) return undefined
  return parseDrawingsSection(section, 'cn-application-body/cn-drawings[1]', context)
}

/** 解析 cn-drawings 下的 figure 与图片。 */
function parseDrawingsSection(section: XmlElement, sectionPath: string, context: BookParseContext) {
  const figures: {
    readonly number: number
    readonly labels?: string
    readonly node: string
    readonly line: number
    readonly image?: ElectronicImageReference
  }[] = []
  for (const entry of indexedChildren(section, sectionPath)) {
    const element = entry.element
    if (element.name !== 'figure') {
      addIssue(context.issues, 'drawings-node-unsupported', `cn-drawings 下出现未支持的节点 ${element.name}`, context.file, entry.path, element.line)
      continue
    }
    const expectedNumber = figures.length + 1
    const rawNumber = element.attributes['num']
    const number = Number(rawNumber)
    if (rawNumber === undefined || !Number.isInteger(number) || number <= 0) {
      addIssue(context.issues, 'figure-number-invalid', `figure 的 num=${JSON.stringify(rawNumber)} 不是正整数`, context.file, entry.path, element.line)
    } else if (number !== expectedNumber) {
      addIssue(context.issues, 'figure-number-sequence', `图号应为 ${String(expectedNumber)}，实际为 ${String(number)}`, context.file, entry.path, element.line)
    }
    const images = indexedChildren(element, entry.path).filter(child => child.element.name === 'img')
    let image: ElectronicImageReference | undefined
    if (images.length !== 1) {
      addIssue(context.issues, 'figure-image-count', `figure 必须恰好包含一个 img，实际 ${String(images.length)} 个`, context.file, entry.path, element.line)
    }
    const imageEntry = images[0]
    if (imageEntry !== undefined) {
      image = imageReference(context, imageEntry.element, imageEntry.path, Number.isInteger(number) && number > 0 ? number : expectedNumber)
    }
    const labels = element.attributes['figure-labels']
    if (labels === undefined || labels.trim() === '') {
      addIssue(context.issues, 'figure-label-missing', 'figure 缺少 figure-labels，官方预览图下不会显示图号', context.file, entry.path, element.line)
    }
    figures.push({
      number: Number.isInteger(number) && number > 0 ? number : expectedNumber,
      ...(labels === undefined ? {} : { labels }),
      node: entry.path,
      line: element.line,
      ...(image === undefined ? {} : { image }),
    })
  }
  if (figures.length === 0) {
    addIssue(context.issues, 'drawings-empty', 'cn-drawings 至少需要一幅 figure', context.file, sectionPath, section.line)
  }
  return figures
}

/**
 * 解析 100004 说明书摘要：按文档顺序收集段落，并登记单独的 cn-abst-figure。
 * @param root - `cn-application-body` 根元素。
 * @param context - 解析上下文。
 * @returns 摘要段落与是否含单独摘要附图。
 */
export function parseAbstractBook(root: XmlElement, context: BookParseContext): ReturnType<typeof parseAbstractSection> | undefined {
  const sections = childElements(root, 'cn-abstract')
  if (sections.length !== 1) {
    addIssue(context.issues, 'abstract-section-missing', '100004 必须恰好包含一个 cn-abstract', context.file, 'cn-application-body', root.line)
    return undefined
  }
  const section = sections[0]
  /* v8 ignore next -- 上一行已保证 length === 1，这里只做类型收窄 */
  if (section === undefined) return undefined
  return parseAbstractSection(section, 'cn-application-body/cn-abstract[1]', context)
}

/** 解析 cn-abstract。 */
function parseAbstractSection(section: XmlElement, sectionPath: string, context: BookParseContext) {
  const paragraphs: { readonly text: string; readonly num?: string; readonly node: string; readonly line: number }[] = []
  let hasSeparateAbstractFigure = false
  const visitParagraph = (element: XmlElement, path: string): void => {
    checkParagraphAttributes(element, path, context)
    paragraphs.push({
      text: normalizeText(inlineText(element)),
      ...(element.attributes['num'] === undefined ? {} : { num: element.attributes['num'] }),
      node: path,
      line: element.line,
    })
    parseFormulaImages(element, path, context)
  }
  for (const entry of indexedChildren(section, sectionPath)) {
    const element = entry.element
    if (element.name === 'p') {
      visitParagraph(element, entry.path)
    } else if (element.name === 'abst-problem' || element.name === 'abst-solution') {
      for (const paragraph of indexedChildren(element, entry.path)) {
        if (paragraph.element.name === 'p') visitParagraph(paragraph.element, paragraph.path)
        else addIssue(context.issues, 'abstract-node-unknown', `摘要 ${element.name} 内出现未知节点 ${paragraph.element.name}`, context.file, paragraph.path, paragraph.element.line)
      }
    } else if (element.name === 'cn-abst-figure') {
      hasSeparateAbstractFigure = true
      addIssue(
        context.issues,
        'retired-abstract-figure',
        '摘要附图已改为在请求书指定图号，不再单独接收；请删除单独的摘要附图',
        context.file,
        entry.path,
        element.line,
      )
    } else {
      addIssue(context.issues, 'abstract-node-unknown', `cn-abstract 出现未知节点 ${element.name}`, context.file, entry.path, element.line)
    }
  }
  if (paragraphs.length === 0) {
    addIssue(context.issues, 'abstract-empty', 'cn-abstract 至少需要一段摘要', context.file, sectionPath, section.line)
  }
  return { paragraphs, hasSeparateAbstractFigure }
}

/**
 * 解析请求书 XML 中的摘要附图图号指定（110101/120101）。
 * @param code - 请求书文件编码。
 * @param file - 包内文件路径。
 * @param root - 请求书根元素。
 * @param context - 解析上下文。
 * @returns 摘要附图指定；未找到时缺省图号。
 */
export function parseRequestBook(code: string, file: string, root: XmlElement, context: BookParseContext): ParsedRequestBook {
  let expectedRoot: string | undefined
  if (code === '110101') expectedRoot = '发明专利请求书'
  else if (code === '120101') expectedRoot = '实用新型专利请求书'
  if (expectedRoot !== undefined && root.name !== expectedRoot) {
    addIssue(context.issues, 'request-root-unexpected', `请求书根元素应为 ${expectedRoot}，实际为 ${root.name}`, file, root.name, root.line)
  }
  const found = findFirstDescendant(root, '摘要附图', root.name)
  if (found === undefined) return { code, file }
  const figureNo = firstChildElement(found.element, '图号')
  if (figureNo === undefined) {
    addIssue(context.issues, 'abstract-figure-number-missing', '请求书摘要附图缺少 图号', file, found.path, found.element.line)
    return { code, file, node: found.path, line: found.element.line }
  }
  const raw = normalizeText(elementText(figureNo))
  const match = /^(?:图\s*)?([1-9]\d*)$/u.exec(raw)
  if (match === null) {
    addIssue(context.issues, 'abstract-figure-number-invalid', `请求书摘要附图图号 ${JSON.stringify(raw)} 不是正整数或「图N」`, file, `${found.path}/图号[1]`, figureNo.line)
    return { code, file, node: `${found.path}/图号[1]`, line: figureNo.line }
  }
  return {
    code,
    file,
    abstractFigureNumber: Number(match[1]),
    node: `${found.path}/图号[1]`,
    line: figureNo.line,
  }
}

/** 深度优先查找第一个指定名称的后代。 */
function findFirstDescendant(element: XmlElement, name: string, parentPath: string): { element: XmlElement; path: string } | undefined {
  for (const entry of indexedChildren(element, parentPath)) {
    if (entry.element.name === name) return entry
    const nested = findFirstDescendant(entry.element, name, entry.path)
    if (nested !== undefined) return nested
  }
  return undefined
}
