/**
 * 官方电子申请 XML 的受限解析器：只解析 DTD 允许的结构化 XML（元素、属性、文本、
 * CDATA、注释、处理指令与 DOCTYPE），不解析实体定义，不执行外部资源。
 *
 * 解析结果保留行号与元素路径所需字段，供回读问题定位到文件与节点。
 * @module @deepseek-ai/dsh-patent-filing/filing/electronic/xml
 */

import { errorMessage } from '@deepseek-ai/dsh-value'
import { PatentFilingError } from '../../types.ts'

/** XML 文本节点。 */
export interface XmlText {
  readonly type: 'text'
  readonly text: string
  readonly line: number
  readonly column: number
}

/** XML 元素节点。 */
export interface XmlElement {
  readonly type: 'element'
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: readonly XmlNode[]
  readonly line: number
  readonly column: number
}

/** XML 节点。 */
export type XmlNode = XmlElement | XmlText

/** 解析后的 XML 文档。 */
export interface XmlDocument {
  readonly root: XmlElement
  /** DOCTYPE 内部声明文本；无 DOCTYPE 时缺省。 */
  readonly doctype?: string
  /** 处理指令（含 xml 声明之外的样式表指令）。 */
  readonly processingInstructions: readonly string[]
}

/** 解析限制，避免异常大或深层嵌套的转换件耗尽资源。 */
export const XML_PARSE_LIMITS = {
  maxDepth: 256,
  maxNodes: 500_000,
} as const

/** 解析位置。 */
type Cursor = {
  readonly text: string
  index: number
  readonly lineStarts: readonly number[]
}

/** 由字符偏移计算 1 起行号与列号。 */
function positionAt(lineStarts: readonly number[], index: number): { line: number; column: number } {
  let low = 0
  let high = lineStarts.length - 1
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2)
    /* v8 ignore next -- middle 始终位于有效索引范围，空值回退只满足索引类型 */
    if ((lineStarts[middle] ?? 0) <= index) low = middle
    else high = middle - 1
  }
  /* v8 ignore next -- low 始终位于有效索引范围，空值回退只满足索引类型 */
  return { line: low + 1, column: index - (lineStarts[low] ?? 0) + 1 }
}

/** 构造带位置信息的解析错误。 */
function parseError(cursor: Cursor, index: number, message: string): PatentFilingError {
  const { line, column } = positionAt(cursor.lineStarts, index)
  return new PatentFilingError(`XML 第 ${String(line)} 行第 ${String(column)} 列：${message}`, 'filing_electronic_xml_invalid')
}

/** 计算行起始偏移表。 */
function lineStartsOf(text: string): number[] {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) starts.push(index + 1)
  }
  return starts
}

/** 是否 XML 空白字符。 */
function isXmlSpace(char: string): boolean {
  return char === ' ' || char === '\t' || char === '\r' || char === '\n'
}

/** 跳过连续空白。 */
function skipSpace(cursor: Cursor): void {
  /* v8 ignore next -- index 在长度范围内，字符访问有值 */
  while (cursor.index < cursor.text.length && isXmlSpace(cursor.text[cursor.index] ?? '')) {
    cursor.index += 1
  }
}

/** 解码 XML 文本与属性中的实体引用。 */
function decodeEntities(cursor: Cursor, raw: string, sourceIndex: number): string {
  if (!raw.includes('&')) return raw
  return raw.replace(/&([^;]+);/g, (entity, body: string) => {
    if (body === 'amp') return '&'
    if (body === 'lt') return '<'
    if (body === 'gt') return '>'
    if (body === 'quot') return '"'
    if (body === 'apos') return "'"
    if (/^#\d+$/u.test(body)) {
      const code = Number(body.slice(1))
      if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code)
    }
    if (/^#x[0-9a-fA-F]+$/u.test(body)) {
      const code = Number.parseInt(body.slice(2), 16)
      if (Number.isInteger(code) && code > 0 && code <= 0x10ffff) return String.fromCodePoint(code)
    }
    throw parseError(cursor, sourceIndex, `不支持的实体引用 ${entity}`)
  })
}

/** 读取 XML 名称（元素或属性名）。 */
function readName(cursor: Cursor): string {
  const start = cursor.index
  const first = cursor.text[cursor.index] ?? ''
  if (!/[\p{L}_:]/u.test(first)) throw parseError(cursor, cursor.index, '期待 XML 名称')
  cursor.index += 1
  /* v8 ignore next -- index 在长度范围内，字符访问有值 */
  while (cursor.index < cursor.text.length && /[\p{L}\p{N}_.:-]/u.test(cursor.text[cursor.index] ?? '')) {
    cursor.index += 1
  }
  return cursor.text.slice(start, cursor.index)
}

/** 解析标签属性；同名属性重复时拒绝。 */
function parseAttributes(cursor: Cursor): Record<string, string> {
  const attributes: Record<string, string> = {}
  for (;;) {
    skipSpace(cursor)
    const char = cursor.text[cursor.index] ?? ''
    if (char === '>' || char === '/') return attributes
    const nameStart = cursor.index
    const name = readName(cursor)
    skipSpace(cursor)
    if (cursor.text[cursor.index] !== '=') {
      throw parseError(cursor, cursor.index, `属性 ${name} 缺少等号`)
    }
    cursor.index += 1
    skipSpace(cursor)
    const quote = cursor.text[cursor.index]
    if (quote !== '"' && quote !== "'") {
      throw parseError(cursor, cursor.index, `属性 ${name} 缺少引号`)
    }
    cursor.index += 1
    const valueStart = cursor.index
    while (cursor.index < cursor.text.length && cursor.text[cursor.index] !== quote) {
      if (cursor.text[cursor.index] === '<') throw parseError(cursor, cursor.index, `属性 ${name} 含未转义的小于号`)
      cursor.index += 1
    }
    if (cursor.index >= cursor.text.length) throw parseError(cursor, nameStart, `属性 ${name} 引号未闭合`)
    const value = decodeEntities(cursor, cursor.text.slice(valueStart, cursor.index), valueStart)
    cursor.index += 1
    if (Object.hasOwn(attributes, name)) throw parseError(cursor, nameStart, `属性 ${name} 重复`)
    attributes[name] = value
  }
}

/** 解析注释，返回其文本；未闭合时抛错。 */
function parseComment(cursor: Cursor): string {
  const start = cursor.index
  const end = cursor.text.indexOf('-->', cursor.index + 4)
  if (end < 0) throw parseError(cursor, start, '注释未闭合')
  const text = cursor.text.slice(cursor.index + 4, end)
  cursor.index = end + 3
  return text
}

/** 解析处理指令，返回原始指令文本。 */
function parseProcessingInstruction(cursor: Cursor): string {
  const start = cursor.index
  const end = cursor.text.indexOf('?>', cursor.index + 2)
  if (end < 0) throw parseError(cursor, start, '处理指令未闭合')
  const text = cursor.text.slice(cursor.index + 2, end).trim()
  cursor.index = end + 2
  return text
}

/** 解析 DOCTYPE 声明，返回完整声明。 */
function parseDoctype(cursor: Cursor): string {
  const start = cursor.index
  let quote: string | undefined
  cursor.index += 9
  while (cursor.index < cursor.text.length) {
    /* v8 ignore next -- index 在长度范围内，字符访问有值 */
    const char = cursor.text[cursor.index] ?? ''
    if (quote !== undefined) {
      if (char === quote) quote = undefined
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '>') {
      cursor.index += 1
      return cursor.text.slice(start, cursor.index)
    } else if (char === '[') {
      throw parseError(cursor, cursor.index, '不支持带内部子集的 DOCTYPE')
    }
    cursor.index += 1
  }
  throw parseError(cursor, start, 'DOCTYPE 未闭合')
}

/** 解析 CDATA 文本。 */
function parseCdata(cursor: Cursor): string {
  const start = cursor.index
  const end = cursor.text.indexOf(']]>', cursor.index + 9)
  if (end < 0) throw parseError(cursor, start, 'CDATA 未闭合')
  const text = cursor.text.slice(cursor.index + 9, end)
  cursor.index = end + 3
  return text
}

/** 解析一个元素（递归）。 */
function parseElement(cursor: Cursor, depth: number, counter: { count: number }): XmlElement {
  if (depth > XML_PARSE_LIMITS.maxDepth) throw parseError(cursor, cursor.index, '元素嵌套过深')
  const start = cursor.index
  cursor.index += 1
  const name = readName(cursor)
  const attributes = parseAttributes(cursor)
  const { line, column } = positionAt(cursor.lineStarts, start)
  counter.count += 1
  /* v8 ignore next -- 50 万节点资源保护，由上限常量约束 */
  if (counter.count > XML_PARSE_LIMITS.maxNodes) throw parseError(cursor, start, 'XML 节点数超过上限')
  skipSpace(cursor)
  if (cursor.text.startsWith('/>', cursor.index)) {
    cursor.index += 2
    return { type: 'element', name, attributes, children: [], line, column }
  }
  if (cursor.text[cursor.index] !== '>') throw parseError(cursor, cursor.index, `元素 ${name} 的开始标签未闭合`)
  cursor.index += 1
  const children: XmlNode[] = []
  for (;;) {
    if (cursor.index >= cursor.text.length) throw parseError(cursor, start, `元素 ${name} 未闭合`)
    if (cursor.text.startsWith('</', cursor.index)) {
      const closeStart = cursor.index
      cursor.index += 2
      const closeName = readName(cursor)
      skipSpace(cursor)
      if (cursor.text[cursor.index] !== '>') throw parseError(cursor, cursor.index, `元素 ${closeName} 的结束标签未闭合`)
      cursor.index += 1
      if (closeName !== name) throw parseError(cursor, closeStart, `元素 ${name} 被 </${closeName}> 关闭`)
      return { type: 'element', name, attributes, children, line, column }
    }
    if (cursor.text.startsWith('<!--', cursor.index)) {
      parseComment(cursor)
      continue
    }
    if (cursor.text.startsWith('<![CDATA[', cursor.index)) {
      const textStart = cursor.index
      const text = parseCdata(cursor)
      const pos = positionAt(cursor.lineStarts, textStart)
      children.push({ type: 'text', text, line: pos.line, column: pos.column })
      continue
    }
    if (cursor.text.startsWith('<?', cursor.index)) {
      parseProcessingInstruction(cursor)
      continue
    }
    if (cursor.text[cursor.index] === '<') {
      children.push(parseElement(cursor, depth + 1, counter))
      continue
    }
    const textStart = cursor.index
    while (cursor.index < cursor.text.length && cursor.text[cursor.index] !== '<') {
      cursor.index += 1
    }
    const raw = cursor.text.slice(textStart, cursor.index)
    if (raw.includes(']]>')) throw parseError(cursor, cursor.index, '文本中出现非法 ]]>')
    const pos = positionAt(cursor.lineStarts, textStart)
    children.push({
      type: 'text',
      text: decodeEntities(cursor, raw, textStart),
      line: pos.line,
      column: pos.column,
    })
  }
}

/**
 * 解析官方电子申请 XML 文档。
 * @param input - UTF-8 XML 文本。
 * @returns 解析后的文档树。
 * @throws PatentFilingError XML 非法、含未知实体或超过解析限制时。
 */
/**
 * 按 XML 声明的编码解码字节；支持 BOM、UTF-8、UTF-16 与 GB18030/GBK 族，
 * 未知编码或非法字节序列拒绝，不以替换字符继续比较。
 * @param bytes - XML 原始字节。
 * @returns 解码后的 XML 文本。
 * @throws PatentFilingError 编码不支持或字节不是该编码的合法序列时。
 */
export function decodeXmlBytes(bytes: Uint8Array): string {
  let encoding: string
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le'
  else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be'
  else {
    let head = ''
    for (const byte of bytes.subarray(0, 256)) {
      if (byte === 0) break
      head += String.fromCharCode(byte)
    }
    const match = /<\?xml[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(head)
    const declared = match?.[1]?.trim().toLowerCase()
    if (declared === undefined) encoding = 'utf-8'
    else if (declared === 'gb2312' || declared === 'gbk') encoding = 'gb18030'
    else encoding = declared
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch (error) {
    throw new PatentFilingError(
      `XML 编码无法解码（encoding=${encoding}）：${errorMessage(error)}`,
      'filing_electronic_xml_invalid',
    )
  }
}

/**
 * Parse one XML document into its element tree while rejecting malformed syntax.
 * @param input - Complete XML text, optionally prefixed by a byte-order mark.
 * @returns Parsed document with decoded elements and text nodes.
 */
export function parseXmlDocument(input: string): XmlDocument {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const cursor: Cursor = { text, index: 0, lineStarts: lineStartsOf(text) }
  const processingInstructions: string[] = []
  let doctype: string | undefined
  skipSpace(cursor)
  while (cursor.index < text.length && text[cursor.index] === '<') {
    if (text.startsWith('<?', cursor.index)) {
      processingInstructions.push(parseProcessingInstruction(cursor))
    } else if (text.startsWith('<!--', cursor.index)) {
      parseComment(cursor)
    } else if (text.startsWith('<!DOCTYPE', cursor.index)) {
      if (doctype !== undefined) throw parseError(cursor, cursor.index, 'DOCTYPE 重复')
      doctype = parseDoctype(cursor)
    } else {
      break
    }
    skipSpace(cursor)
  }
  if (cursor.index >= text.length || text[cursor.index] !== '<') {
    throw parseError(cursor, cursor.index, '缺少根元素')
  }
  const root = parseElement(cursor, 0, { count: 0 })
  skipSpace(cursor)
  while (cursor.index < text.length) {
    if (text.startsWith('<!--', cursor.index)) {
      parseComment(cursor)
    } else if (text.startsWith('<?', cursor.index)) {
      processingInstructions.push(parseProcessingInstruction(cursor))
    } else {
      throw parseError(cursor, cursor.index, '根元素之后存在多余内容')
    }
    skipSpace(cursor)
  }
  return {
    root,
    ...(doctype === undefined ? {} : { doctype }),
    processingInstructions,
  }
}

/**
 * 取元素的子元素。
 * @param element - 父元素。
 * @param name - 仅返回该名称的子元素；缺省返回全部子元素。
 * @returns 子元素数组。
 */
export function childElements(element: XmlElement, name?: string): XmlElement[] {
  const result: XmlElement[] = []
  for (const child of element.children) {
    if (child.type === 'element' && (name === undefined || child.name === name)) result.push(child)
  }
  return result
}

/**
 * 取第一个指定名称的子元素。
 * @param element - 父元素。
 * @param name - 子元素名称。
 * @returns 首个匹配子元素；缺失时 undefined。
 */
export function firstChildElement(element: XmlElement, name: string): XmlElement | undefined {
  return childElements(element, name)[0]
}

/**
 * 按文档顺序拼接元素内的全部文本。
 * @param element - 目标元素。
 * @returns 所有后代文本节点的拼接结果。
 */
export function elementText(element: XmlElement): string {
  let text = ''
  for (const child of element.children) {
    text += child.type === 'text' ? child.text : elementText(child)
  }
  return text
}

/**
 * 逐行内节点拼接文本，并在 `br` 处插入换行；用于比较段落文本而不比较样式。
 * @param element - 目标元素。
 * @returns 归一化前的文本。
 */
export function inlineText(element: XmlElement): string {
  let text = ''
  for (const child of element.children) {
    if (child.type === 'text') {
      text += child.text
    } else if (child.name === 'br') {
      text += '\n'
    } else {
      text += inlineText(child)
    }
  }
  return text
}
