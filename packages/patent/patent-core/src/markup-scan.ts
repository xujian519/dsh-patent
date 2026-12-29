/**
 * 标记文本的词法扫描与元素配对。
 *
 * 图号证据、交付复核、预览换算、文书篇幅与文献元数据都要从标记文本里读事实：注释里的示例标签
 * 不是元素，属性值里的 `>` 不结束标签，`温度<5℃且压力>20MPa` 里的尖括号不是标签。对原文直接跑
 * `<[^>]+>` 一类正则会把这些混在一起。本模块给出四件事：
 *
 * - {@link scanMarkup}：一次线性扫描，产出文本、CDATA、注释、处理指令、声明与标签单元及其范围；
 *   标签名与属性名只认 ASCII，属性值按引号状态读取，扫描中遇到 `<` 或到结尾仍未闭合的片段不是标签。
 * - {@link parseMarkupElements}：按深度配对开始与结束标签，给出元素范围、内容范围、父元素与是否闭合。
 * - {@link textWithoutMarkup}：去掉标记后的文本，标记单元按调用方给的替换串处理。
 * - {@link findUnquotedChar}：引号之外的首个目标字符，声明结束与只定位开标签的调用方共用。
 *
 * 注释、CDATA、处理指令与声明没有结束符时，开头的 `<` 按文本处理：畸形输入不吞掉其后的内容。
 *
 * 扫描工作量与文本长度成正比：找不到结束符的查找只做一次，同名结束标签按名字直接定位最近的开始标签，
 * 声明里出现 `<` 时按文本处理。
 * @module @deepseek-ai/dsh-patent-core/markup-scan
 */

/** 文本或 CDATA 段；内容范围不含 CDATA 定界符。 */
export type MarkupTextToken = {
  readonly kind: 'text' | 'cdata'
  readonly start: number
  readonly end: number
  readonly contentStart: number
  readonly contentEnd: number
}

/** 注释、处理指令或声明：整体既不是元素，也不产生文本。 */
export type MarkupSkippedToken = {
  readonly kind: 'comment' | 'pi' | 'declaration'
  readonly start: number
  readonly end: number
}

/** 开始、结束或自闭合标签；结束标签的 `attributes` 为空。 */
export type MarkupTagToken = {
  readonly kind: 'start' | 'end' | 'empty'
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  readonly start: number
  readonly end: number
}

/** 标记文本的一个词法单元。 */
export type MarkupToken = MarkupTextToken | MarkupSkippedToken | MarkupTagToken

/** 配对后的一个元素。 */
export type MarkupElement = {
  readonly name: string
  readonly attributes: Readonly<Record<string, string>>
  /** 元素整体范围：开始标签起点到结束标签终点；自闭合元素到开始标签终点。 */
  readonly start: number
  readonly end: number
  /** 内容范围；自闭合元素为空范围。 */
  readonly contentStart: number
  readonly contentEnd: number
  /** 配有结束标签或自闭合时为 true。 */
  readonly closed: boolean
  /** 自闭合写法。 */
  readonly empty: boolean
  /** 父元素；没有父元素时 undefined。 */
  readonly parent: MarkupElement | undefined
}

/** 配对过程中可写的元素记录。 */
type DraftElement = {
  name: string
  attributes: Readonly<Record<string, string>>
  start: number
  end: number
  contentStart: number
  contentEnd: number
  closed: boolean
  empty: boolean
  parent: DraftElement | undefined
  /** 同名元素里先于它打开的最近一个；它关闭后恢复为同名栈顶。 */
  previousSameName: DraftElement | undefined
}

/** 解析出的一个标签。 */
type ParsedTag = {
  readonly kind: 'start' | 'end' | 'empty'
  readonly name: string
  readonly attributes: Record<string, string>
  readonly end: number
}

const CDATA_OPEN = '<![CDATA['
const CDATA_CLOSE = ']]>'
const NAME_START = /[A-Za-z]/u
const ATTRIBUTE_NAME_START = /[A-Za-z_:]/u
const NAME_CHAR = /[A-Za-z0-9._:-]/u
const SPACE = /\s/u
const UNQUOTED_VALUE_END = /[\s"'<>=]/u

/** 各终止串最近一次确认「该起点之后不存在」的查找起点。 */
type AbsentTerminators = Map<string, number>

/**
 * 找终止串在 from 之后的下一次出现。
 *
 * 找不到时 `indexOf` 会把 from 之后的整段文本扫到底，而同一个终止串在更靠后的起点同样找不到：
 * 记下这次查找的起点，起点不小于它的后续查找直接返回 -1。
 * @param source - 标记文本。
 * @param absentFrom - 各终止串最近一次确认不存在的查找起点。
 * @param terminator - 终止串。
 * @param from - 查找起点。
 * @returns 出现位置；from 之后没有时 -1。
 */
function findTerminator(source: string, absentFrom: AbsentTerminators, terminator: string, from: number): number {
  const known = absentFrom.get(terminator)
  if (known !== undefined && from >= known) return -1
  const at = source.indexOf(terminator, from)
  if (at < 0) absentFrom.set(terminator, from)
  return at
}

/**
 * 找引号之外的首个目标字符。
 *
 * 引号状态从 `from` 起算：一枚引号到结尾都没有闭合时，其后的文本都不产生命中。
 * @param source - 标记文本。
 * @param from - 查找起点。
 * @param target - 目标字符。
 * @returns 目标字符的位置；引号之外没有时 -1。
 */
export function findUnquotedChar(source: string, from: number, target: string): number {
  let quote: string | undefined
  for (let cursor = from; cursor < source.length; cursor += 1) {
    const char = source.charAt(cursor)
    if (quote !== undefined) {
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === target) return cursor
  }
  return -1
}

/**
 * 读一个标签名或属性名。
 * @param source - 标记文本。
 * @param from - 名称起点。
 * @param start - 首字符判据：标签名用字母，属性名另许 `_` 与 `:`。
 * @returns 名称终点；首字符不成立时 -1。
 */
function readName(source: string, from: number, start: RegExp): number {
  if (!start.test(source.charAt(from))) return -1
  let cursor = from + 1
  while (cursor < source.length && NAME_CHAR.test(source.charAt(cursor))) cursor += 1
  return cursor
}

/**
 * 读一个属性并登记；同名属性以第一个为准。
 * @param source - 标记文本。
 * @param from - 属性名起点。
 * @param attributes - 已读属性表。
 * @param absentFrom - 各终止串最近一次确认不存在的查找起点。
 * @returns 属性之后的游标；不是合法属性语法时 undefined。
 */
function readAttribute(
  source: string,
  from: number,
  attributes: Record<string, string>,
  absentFrom: AbsentTerminators,
): number | undefined {
  const nameEnd = readName(source, from, ATTRIBUTE_NAME_START)
  if (nameEnd < 0) return undefined
  const name = source.slice(from, nameEnd)
  let cursor = nameEnd
  while (cursor < source.length && SPACE.test(source.charAt(cursor))) cursor += 1
  if (source.charAt(cursor) !== '=') {
    if (!Object.hasOwn(attributes, name)) attributes[name] = ''
    return nameEnd
  }
  cursor += 1
  while (cursor < source.length && SPACE.test(source.charAt(cursor))) cursor += 1
  const quote = source.charAt(cursor)
  if (quote === '"' || quote === "'") {
    const close = findTerminator(source, absentFrom, quote, cursor + 1)
    if (close < 0) return undefined
    if (!Object.hasOwn(attributes, name)) attributes[name] = source.slice(cursor + 1, close)
    return close + 1
  }
  const valueStart = cursor
  while (cursor < source.length && !UNQUOTED_VALUE_END.test(source.charAt(cursor))) cursor += 1
  if (cursor === valueStart) return undefined
  if (!Object.hasOwn(attributes, name)) attributes[name] = source.slice(valueStart, cursor)
  return cursor
}

/**
 * 读一个标签：标签名之后只允许属性、`>` 与自闭合的 `/>`。
 * @param source - 标记文本。
 * @param start - `<` 的位置。
 * @param absentFrom - 各终止串最近一次确认不存在的查找起点。
 * @returns 标签信息；不是语法成立的标签时 undefined。
 */
function parseTag(source: string, start: number, absentFrom: AbsentTerminators): ParsedTag | undefined {
  let cursor = start + 1
  const closing = source.charAt(cursor) === '/'
  if (closing) cursor += 1
  const nameEnd = readName(source, cursor, NAME_START)
  if (nameEnd < 0) return undefined
  const name = source.slice(cursor, nameEnd)
  const attributes: Record<string, string> = {}
  cursor = nameEnd
  while (cursor < source.length) {
    while (cursor < source.length && SPACE.test(source.charAt(cursor))) cursor += 1
    const char = source.charAt(cursor)
    if (char === '>') return { kind: closing ? 'end' : 'start', name, attributes, end: cursor + 1 }
    if (closing) return undefined
    if (char === '/') {
      return source.charAt(cursor + 1) === '>' ? { kind: 'empty', name, attributes, end: cursor + 2 } : undefined
    }
    const next = readAttribute(source, cursor, attributes, absentFrom)
    if (next === undefined) return undefined
    cursor = next
  }
  return undefined
}

/**
 * 找声明的结束 `>`，引号内的 `>` 不算结束；声明里出现 `<` 时不是声明。
 * @param source - 标记文本。
 * @param from - 声明名起点。
 * @returns 结束 `>` 之后的位置；没有时 -1。
 */
function declarationEnd(source: string, from: number): number {
  const end = findUnquotedChar(source, from, '>')
  if (end < 0) return -1
  const open = source.indexOf('<', from)
  return open >= 0 && open < end ? -1 : end + 1
}

/**
 * 读 `<` 处的词法单元。
 * @param source - 标记文本。
 * @param start - `<` 的位置。
 * @param absentFrom - 各终止串最近一次确认不存在的查找起点。
 * @returns 单元；该处不是标记时 undefined。
 */
function readToken(source: string, start: number, absentFrom: AbsentTerminators): MarkupToken | undefined {
  if (source.startsWith('<!--', start)) {
    const end = findTerminator(source, absentFrom, '-->', start + 4)
    return end < 0 ? undefined : { kind: 'comment', start, end: end + 3 }
  }
  if (source.startsWith(CDATA_OPEN, start)) {
    const end = findTerminator(source, absentFrom, CDATA_CLOSE, start + CDATA_OPEN.length)
    if (end < 0) return undefined
    return {
      kind: 'cdata',
      start,
      end: end + CDATA_CLOSE.length,
      contentStart: start + CDATA_OPEN.length,
      contentEnd: end,
    }
  }
  if (source.startsWith('<?', start)) {
    const end = findTerminator(source, absentFrom, '?>', start + 2)
    return end < 0 ? undefined : { kind: 'pi', start, end: end + 2 }
  }
  if (source.startsWith('<!', start) && NAME_START.test(source.charAt(start + 2))) {
    const end = declarationEnd(source, start + 2)
    return end < 0 ? undefined : { kind: 'declaration', start, end }
  }
  const tag = parseTag(source, start, absentFrom)
  if (tag === undefined) return undefined
  return { kind: tag.kind, name: tag.name, attributes: tag.attributes, start, end: tag.end }
}

/**
 * 扫描标记文本，产出文档顺序的词法单元。
 *
 * 文本单元是标记之间的最长连续片段：不是标签的 `<` 留在文本里，不切断片段。
 * @param source - 标记文本（XML、HTML 或 SVG）。
 * @returns 词法单元；空文本返回空数组。
 */
export function scanMarkup(source: string): MarkupToken[] {
  const tokens: MarkupToken[] = []
  const absentFrom: AbsentTerminators = new Map()
  let textStart = 0
  let cursor = 0
  while (cursor < source.length) {
    if (source.charAt(cursor) !== '<') {
      cursor += 1
      continue
    }
    const token = readToken(source, cursor, absentFrom)
    if (token === undefined) {
      cursor += 1
      continue
    }
    if (cursor > textStart) {
      tokens.push({ kind: 'text', start: textStart, end: cursor, contentStart: textStart, contentEnd: cursor })
    }
    tokens.push(token)
    cursor = token.end
    textStart = cursor
  }
  if (source.length > textStart) {
    tokens.push({ kind: 'text', start: textStart, end: source.length, contentStart: textStart, contentEnd: source.length })
  }
  return tokens
}

/**
 * 配对标记文本里的元素。
 *
 * 结束标签按深度找最近的同名开始标签（大小写不敏感）：途中弹出的元素与结尾仍未闭合的元素标为未闭合，
 * 它们的范围止于外层结束标签起点或文本结尾；没有对应开始标签的结束标签被忽略。
 * @param source - 标记文本。
 * @returns 文档顺序的元素。
 */
export function parseMarkupElements(source: string): MarkupElement[] {
  const elements: DraftElement[] = []
  const open: DraftElement[] = []
  // 每个名字最近的未闭合元素；没有未闭合元素的名字记为 undefined 而不是缺席。
  const innermostByName = new Map<string, DraftElement | undefined>()
  let current: DraftElement | undefined
  for (const token of scanMarkup(source)) {
    if (token.kind === 'start' || token.kind === 'empty') {
      const key = token.name.toLowerCase()
      const draft: DraftElement = {
        name: token.name,
        attributes: token.attributes,
        start: token.start,
        end: token.end,
        contentStart: token.end,
        contentEnd: token.end,
        closed: token.kind === 'empty',
        empty: token.kind === 'empty',
        parent: current,
        previousSameName: innermostByName.get(key),
      }
      elements.push(draft)
      if (token.kind === 'start') {
        open.push(draft)
        innermostByName.set(key, draft)
        current = draft
      }
      continue
    }
    if (token.kind !== 'end') continue
    const key = token.name.toLowerCase()
    const matched = innermostByName.get(key)
    if (matched === undefined) continue
    for (const entry of open.splice(open.lastIndexOf(matched)).reverse()) {
      entry.contentEnd = token.start
      entry.end = entry === matched ? token.end : token.start
      entry.closed = entry === matched
      innermostByName.set(entry.name.toLowerCase(), entry.previousSameName)
    }
    current = matched.parent
  }
  for (const entry of open) {
    entry.end = source.length
    entry.contentEnd = source.length
  }
  // 配对结束后同名链不再需要，清掉以免随元素一起流出。
  for (const element of elements) element.previousSameName = undefined
  return elements
}

/**
 * 去掉标记后的文本。
 *
 * 标签、注释、处理指令与声明各按 `replacement` 替换；CDATA 的两个定界符同样替换，内容原样保留；
 * 不是标签的尖括号留在文本里。
 * @param source - 标记文本。
 * @param replacement - 每个标记单元的替换串，缺省为空串。
 * @returns 去掉标记后的文本。
 */
export function textWithoutMarkup(source: string, replacement = ''): string {
  let text = ''
  for (const token of scanMarkup(source)) {
    if (token.kind === 'text') {
      text += source.slice(token.contentStart, token.contentEnd)
      continue
    }
    if (token.kind === 'cdata') {
      text += `${replacement}${source.slice(token.contentStart, token.contentEnd)}${replacement}`
      continue
    }
    text += replacement
  }
  return text
}
