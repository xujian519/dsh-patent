/**
 * SVG 附图静态安全校验：在交给 headless Chrome 之前按 XML 词法与 CSS 语义检查脚本、
 * 事件处理、嵌入文档、外部资源与危险样式，不依赖整份文本的裸正则。
 * @module @deepseek-ai/dsh-patent-filing/filing/figure-svg-safety
 */

import { PatentFilingError } from '../types.ts'

/** XML 预定义命名实体。 */
const XML_NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

/** 匹配 XML 字符引用与命名实体。 */
const XML_ENTITY = /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([A-Za-z][A-Za-z0-9]*));/gu

/** CSS 转义序列。 */
const CSS_ESCAPE = /\\(?:([0-9a-fA-F]{1,6})(?:\r\n|[ \n\r\t\f])?|([^\n\r\f0-9a-fA-F]))/gu

/** CSS 注释。 */
const CSS_COMMENT = /\/\*[\s\S]*?\*\//gu

/** 匹配 CSS `url(...)` 函数开头。 */
const CSS_URL_OPEN = /(?<![\w-])url\s*\(/giu

/** SVG 内禁止出现的可执行或可交互元素（按 localName 小写匹配，忽略命名空间前缀）。 */
const SVG_FORBIDDEN_ELEMENTS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'frame',
  'frameset',
  'embed',
  'object',
  'applet',
  'handler',
  'listener',
  'link',
  'meta',
  'base',
  'animate',
  'set',
  'animatemotion',
  'animatetransform',
  'animatecolor',
  'discard',
])

/** 允许出现在 `href`/`src` 中的 data URL 位图前缀。 */
const SVG_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]*$/iu

/**
 * 把码点限制在 Unicode 区间并转成字符串，供字符引用解码。
 * @param code - 解析出的码点。
 * @returns Unicode 字符。
 */
function codePointText(code: number): string {
  return String.fromCodePoint(Math.min(Math.max(code, 0), 0x10ffff))
}

/**
 * 解码 XML 字符引用与预定义命名实体（单次解码；未知命名实体保持原样）。
 * @param value - XML 属性值或文本。
 * @returns 解码后的文本。
 */
function decodeXmlEntities(value: string): string {
  return value.replace(
    XML_ENTITY,
    (whole: string, hex: string | undefined, decimal: string | undefined, named: string | undefined): string => {
      if (hex !== undefined) return codePointText(Number.parseInt(hex, 16))
      if (decimal !== undefined) return codePointText(Number.parseInt(decimal, 10))
      return XML_NAMED_ENTITIES[named as string] ?? whole
    },
  )
}

/**
 * 去掉空白与 ASCII 控制字符并转小写，用于识别浏览器忽略空白后的协议。
 * @param value - 待规范化的文本。
 * @returns 小写且无空白/控制字符的文本。
 */
function normalizedSchemeText(value: string): string {
  return value.replace(/[\u0000- \u007f-\u009f]+/gu, '').toLowerCase()
}

/**
 * 判断文本是否包含脚本协议。
 * @param decoded - 已解码实体的文本。
 * @returns 含 javascript:/vbscript:/livescript: 或 data:text/html 时为 true。
 */
function hasScriptScheme(decoded: string): boolean {
  const normalized = normalizedSchemeText(decoded)
  return normalized.includes('javascript:')
    || normalized.includes('vbscript:')
    || normalized.includes('livescript:')
    || normalized.includes('data:text/html')
}

/**
 * 解码 CSS 转义序列。
 * @param value - CSS 文本。
 * @returns 解码后的文本。
 */
function decodeCssEscapes(value: string): string {
  return value.replace(
    CSS_ESCAPE,
    (_whole: string, hex: string | undefined, char: string | undefined): string => {
      if (char !== undefined) return char
      return codePointText(Number.parseInt(hex as string, 16))
    },
  )
}

/**
 * 去除 CSS 注释并解码转义序列。
 * @param value - CSS 文本。
 * @returns 规范化后的文本。
 */
function normalizedCssText(value: string): string {
  return decodeCssEscapes(value.replace(CSS_COMMENT, ''))
}

/**
 * 查找 CSS 中第一个外部（非 `#fragment`）`url(...)` 目标。
 * @param css - 已规范化 CSS 文本。
 * @returns 违规目标文本；全部为内部引用或未出现时 undefined。
 */
function findExternalCssUrl(css: string): string | undefined {
  const pattern = new RegExp(CSS_URL_OPEN.source, CSS_URL_OPEN.flags)
  for (;;) {
    const match = pattern.exec(css)
    if (match === null) return undefined
    let index = match.index + match[0].length
    let quote: string | undefined
    let value = ''
    let closed = false
    while (index < css.length) {
      const ch = css.charAt(index)
      if (quote !== undefined) {
        if (ch === quote) quote = undefined
        else value += ch
        index += 1
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        index += 1
        continue
      }
      if (ch === ')') {
        closed = true
        index += 1
        break
      }
      value += ch
      index += 1
    }
    if (!closed) return css.slice(match.index)
    const target = value.trim()
    if (!target.startsWith('#')) return target
    pattern.lastIndex = index
  }
}

/**
 * 构造 SVG 结构无法解析错误。
 * @param path - 附图路径。
 * @returns 领域错误。
 */
function svgStructureError(path: string): PatentFilingError {
  return new PatentFilingError(`SVG 附图不是合法的 XML 图形文档：${path}`, 'filing_figure_source_invalid')
}

/**
 * 构造 SVG 根元素非法错误。
 * @param path - 附图路径。
 * @returns 领域错误。
 */
function svgRootError(path: string): PatentFilingError {
  return new PatentFilingError(`附图内容与声明格式不符：SVG 根元素无效：${path}`, 'filing_figure_source_invalid')
}

/**
 * 构造 SVG 可执行内容错误。
 * @param path - 附图路径。
 * @param detail - 命中的具体内容。
 * @returns 领域错误。
 */
function svgExecutableError(path: string, detail: string): PatentFilingError {
  return new PatentFilingError(
    `SVG 附图包含可执行内容，拒绝作为静态资源嵌入：${path}（${detail}）`,
    'filing_figure_source_invalid',
  )
}

/**
 * 构造 SVG 外部资源错误。
 * @param path - 附图路径。
 * @param detail - 命中的具体内容。
 * @returns 领域错误。
 */
function svgExternalError(path: string, detail: string): PatentFilingError {
  return new PatentFilingError(
    `SVG 附图引用外部资源，拒绝嵌入：${path}（${detail}）`,
    'filing_figure_source_invalid',
  )
}

/**
 * 校验 CSS 文本不含脚本、表达式或外部资源引用；内部 `url(#id)` 可保留。
 * @param text - 已解码 XML 实体的 CSS 文本。
 * @param path - 附图路径。
 * @throws PatentFilingError 含脚本协议、@import、外部 URL 或表达式时。
 */
function assertSafeSvgCss(text: string, path: string): void {
  const css = normalizedCssText(text)
  const lowered = css.toLowerCase()
  if (hasScriptScheme(css) || /expression\s*\(/u.test(lowered) || /-moz-binding\s*:/u.test(lowered) || /\bbehavior\s*:/u.test(lowered)) {
    throw svgExecutableError(path, 'CSS 含可执行内容')
  }
  if (/@import\b/u.test(lowered) || /(?:https?|file|ftp):\/\//u.test(lowered) || /\/\//u.test(lowered)) {
    throw svgExternalError(path, 'CSS 引用外部资源')
  }
  const external = findExternalCssUrl(css)
  if (external !== undefined) throw svgExternalError(path, `CSS url(${external})`)
}

/**
 * 校验 `href`/`src` 只指向文档内片段或内嵌位图 data URL。
 * @param value - 已解码 XML 实体的属性值。
 * @param path - 附图路径。
 * @throws PatentFilingError 指向外部地址或脚本协议时。
 */
function assertSafeSvgUrl(value: string, path: string): void {
  const trimmed = value.trim()
  if (trimmed === '' || trimmed.startsWith('#')) return
  if (hasScriptScheme(trimmed)) throw svgExecutableError(path, 'URL 使用脚本协议')
  const compact = trimmed.replace(/\s+/gu, '')
  if (SVG_DATA_IMAGE.test(compact)) return
  throw svgExternalError(path, `href/src=${trimmed.slice(0, 80)}`)
}

/**
 * 校验单个 SVG 属性：拒绝事件处理属性、脚本协议、外部引用与危险 CSS。
 * @param rawName - XML 中的原始属性名（可能带命名空间前缀）。
 * @param localName - 去掉命名空间前缀并小写的属性名。
 * @param value - 属性值原文。
 * @param path - 附图路径。
 * @throws PatentFilingError 属性危险时。
 */
function assertSafeSvgAttribute(rawName: string, localName: string, value: string, path: string): void {
  const rawLower = rawName.toLowerCase()
  if (rawLower === 'xmlns' || rawLower.startsWith('xmlns:')) return
  if (localName.startsWith('on') && localName.length > 2) throw svgExecutableError(path, `事件属性 ${rawName}`)
  const decoded = decodeXmlEntities(value)
  if (rawLower === 'xml:base' || localName === 'base') throw svgExternalError(path, `属性 ${rawName}`)
  if (localName === 'href' || localName === 'src') {
    assertSafeSvgUrl(decoded, path)
    return
  }
  if (hasScriptScheme(decoded)) throw svgExecutableError(path, `属性 ${rawName}`)
  if (localName === 'style') {
    assertSafeSvgCss(decoded, path)
    return
  }
  const external = findExternalCssUrl(normalizedCssText(decoded))
  if (external !== undefined) throw svgExternalError(path, `属性 ${rawName} 引用 url(${external})`)
}

/** 解析出的 SVG 属性。 */
interface ParsedSvgAttribute {
  readonly name: string
  readonly localName: string
  readonly value: string
}

/** 解析出的 SVG 标签。 */
interface ParsedSvgTag {
  readonly name: string
  readonly localName: string
  readonly closing: boolean
  readonly selfClosing: boolean
  readonly attributes: readonly ParsedSvgAttribute[]
  readonly end: number
}

/**
 * 判断字符是否为 XML 空白。
 * @param ch - 字符。
 * @returns 为空白时为 true。
 */
function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/u.test(ch)
}

/**
 * 取标签名或属性名的 localName 并小写。
 * @param name - 原始名称。
 * @returns localName 小写。
 */
function localNameOf(name: string): string {
  const colon = name.lastIndexOf(':')
  return (colon >= 0 ? name.slice(colon + 1) : name).toLowerCase()
}

/**
 * 解析标签内一个属性并返回新的游标位置。
 * @param text - SVG 文本。
 * @param start - 属性名起始位置。
 * @param path - 附图路径。
 * @returns 属性与新游标。
 */
function parseSvgAttribute(text: string, start: number, path: string): { readonly attribute: ParsedSvgAttribute; readonly next: number } {
  const nameMatch = /^[A-Za-z_][\w:.-]*/u.exec(text.slice(start))
  if (nameMatch === null) throw svgStructureError(path)
  const name = nameMatch[0]
  let index = start + name.length
  while (isWhitespace(text[index])) index += 1
  if (text[index] !== '=') throw svgStructureError(path)
  index += 1
  while (isWhitespace(text[index])) index += 1
  const quote = text[index]
  if (quote !== '"' && quote !== "'") throw svgStructureError(path)
  const end = text.indexOf(quote, index + 1)
  if (end < 0) throw svgStructureError(path)
  return {
    attribute: { name, localName: localNameOf(name), value: text.slice(index + 1, end) },
    next: end + 1,
  }
}

/**
 * 解析一个开始或结束标签；结构非法时拒绝。
 * @param text - SVG 文本。
 * @param start - `<` 的位置。
 * @param path - 附图路径。
 * @returns 解析后的标签与游标位置。
 */
function parseSvgTag(text: string, start: number, path: string): ParsedSvgTag {
  const closing = text[start + 1] === '/'
  const nameStart = start + (closing ? 2 : 1)
  const nameMatch = /^[A-Za-z_][\w:.-]*/u.exec(text.slice(nameStart))
  if (nameMatch === null) throw svgStructureError(path)
  const name = nameMatch[0]
  let index = nameStart + name.length
  if (closing) {
    while (isWhitespace(text[index])) index += 1
    if (text[index] !== '>') throw svgStructureError(path)
    return {
      name,
      localName: localNameOf(name),
      closing: true,
      selfClosing: false,
      attributes: [],
      end: index + 1,
    }
  }
  const attributes: ParsedSvgAttribute[] = []
  for (;;) {
    while (isWhitespace(text[index])) index += 1
    const ch = text[index]
    if (ch === undefined) throw svgStructureError(path)
    if (ch === '>') {
      return { name, localName: localNameOf(name), closing: false, selfClosing: false, attributes, end: index + 1 }
    }
    if (ch === '/') {
      if (text[index + 1] !== '>') throw svgStructureError(path)
      return { name, localName: localNameOf(name), closing: false, selfClosing: true, attributes, end: index + 2 }
    }
    const parsed = parseSvgAttribute(text, index, path)
    attributes.push(parsed.attribute)
    index = parsed.next
  }
}

/**
 * 查找 DOCTYPE 结束位置，忽略引号内的 `>`。
 * @param text - SVG 文本。
 * @param start - `<!DOCTYPE` 起始位置。
 * @returns `>` 之后的位置；未闭合时 -1。
 */
function findDoctypeEnd(text: string, start: number): number {
  let index = start + 9
  let quote: string | undefined
  let brackets = 0
  while (index < text.length) {
    const ch = text.charAt(index)
    if (quote !== undefined) {
      if (ch === quote) quote = undefined
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '[') {
      brackets += 1
    } else if (ch === ']') {
      brackets -= 1
    } else if (ch === '>' && brackets <= 0) {
      return index + 1
    }
    index += 1
  }
  return -1
}

/**
 * 校验 SVG 是静态安全的图形文档：根元素为 svg，按 XML 词法识别任意命名空间前缀的
 * 标签与属性，拒绝脚本/事件处理/foreignObject/嵌入文档，解码实体后检查脚本协议、
 * 外部 href 与危险 CSS（@import、外部 url、xml-stylesheet）。校验在把源件交给
 * headless Chrome 之前执行；注释不参与检查，校验通过后仍使用原字节。
 * @param bytes - SVG 字节。
 * @param path - 附图路径（用于错误消息）。
 * @throws PatentFilingError SVG 结构非法、根元素非 svg、含可执行内容或引用外部资源时。
 */
export function assertStaticSvgFigure(bytes: Uint8Array, path: string): void {
  const text = Buffer.from(bytes).toString('utf8')
  let index = text.charCodeAt(0) === 0xfeff ? 1 : 0
  let rootSeen = false
  let rootClosed = false
  let doctypeSeen = false
  let xmlDeclarationSeen = false
  const open: string[] = []
  let styleBuffer: string | undefined
  while (index < text.length) {
    if (text[index] !== '<') {
      const next = text.indexOf('<', index)
      const end = next < 0 ? text.length : next
      const raw = text.slice(index, end)
      if (open.length === 0) {
        if (raw.trim() !== '') {
          if (!rootSeen) throw svgRootError(path)
          throw svgStructureError(path)
        }
      } else if (styleBuffer !== undefined) {
        styleBuffer += decodeXmlEntities(raw)
      } else if (hasScriptScheme(decodeXmlEntities(raw))) {
        throw svgExecutableError(path, '文本含脚本协议')
      }
      index = end
      continue
    }
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      if (end < 0) throw svgStructureError(path)
      index = end + 3
      continue
    }
    if (text.startsWith('<![CDATA[', index)) {
      const end = text.indexOf(']]>', index + 9)
      if (end < 0) throw svgStructureError(path)
      if (open.length === 0) throw svgRootError(path)
      const content = text.slice(index + 9, end)
      if (styleBuffer !== undefined) styleBuffer += content
      else if (hasScriptScheme(content)) throw svgExecutableError(path, 'CDATA 含脚本协议')
      index = end + 3
      continue
    }
    if (text.slice(index, index + 9).toUpperCase() === '<!DOCTYPE') {
      if (rootSeen || doctypeSeen) throw svgStructureError(path)
      const end = findDoctypeEnd(text, index)
      if (end < 0) throw svgStructureError(path)
      const doctype = text.slice(index, end)
      if (doctype.includes('[') || /<!ENTITY\b/iu.test(doctype)) {
        throw svgExecutableError(path, 'DOCTYPE 内部实体声明')
      }
      doctypeSeen = true
      index = end
      continue
    }
    if (text.startsWith('<?', index)) {
      const end = text.indexOf('?>', index + 2)
      if (end < 0) throw svgStructureError(path)
      const targetMatch = /^\s*([^\s?]+)/u.exec(text.slice(index + 2, end))
      const target = (targetMatch?.[1] ?? '').toLowerCase()
      if (target === 'xml' && !rootSeen && !xmlDeclarationSeen) {
        xmlDeclarationSeen = true
        index = end + 2
        continue
      }
      if (target.startsWith('xml-stylesheet')) throw svgExternalError(path, 'xml-stylesheet 处理指令')
      throw svgExecutableError(path, `处理指令 ${target}`)
    }
    if (text.startsWith('<!', index)) throw svgStructureError(path)
    const tag = parseSvgTag(text, index, path)
    index = tag.end
    if (tag.closing) {
      if (open.length === 0 || open[open.length - 1] !== tag.name) throw svgStructureError(path)
      open.pop()
      if (tag.localName === 'style' && styleBuffer !== undefined) {
        assertSafeSvgCss(styleBuffer, path)
        styleBuffer = undefined
      }
      if (open.length === 0) rootClosed = true
      continue
    }
    if (rootClosed) throw svgStructureError(path)
    if (!rootSeen) {
      if (tag.localName !== 'svg') throw svgRootError(path)
      rootSeen = true
    }
    if (SVG_FORBIDDEN_ELEMENTS.has(tag.localName)) {
      throw svgExecutableError(path, `元素 ${tag.name}`)
    }
    if (styleBuffer !== undefined) throw svgStructureError(path)
    for (const attribute of tag.attributes) {
      assertSafeSvgAttribute(attribute.name, attribute.localName, attribute.value, path)
    }
    if (tag.selfClosing) {
      if (open.length === 0) rootClosed = true
    } else {
      if (tag.localName === 'style') styleBuffer = ''
      open.push(tag.name)
    }
  }
  if (!rootSeen || open.length > 0) throw svgStructureError(path)
}
