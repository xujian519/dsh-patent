/**
 * Deterministic document checks behind the `document_deliver` gate.
 *
 * The model declares which quality checks it ran; these functions read the
 * delivered bytes themselves, so the gate reports machine-derived findings
 * beside that declaration instead of taking it as evidence. Every check is a
 * pure function over one document's text, so a caller can run it on a rendered
 * Markdown or HTML file and on the text projected out of a DOCX package alike.
 *
 * Finding levels. `block` refuses the registration and is reserved for the two
 * findings the shipped quality gate calls P0 with no legitimate reading: a
 * residual placeholder outside quoted text (a code fence or an inline code
 * span), and a word the selected style forbids outright outside quoted text.
 * Everything else is `warn` — an empty section, a fragment no declared anchor
 * serves, a word the style only discourages, a forbidden word quoted as text
 * the document talks about or sample code the document shows, a format with no
 * text reader, and a declared character budget the document misses. A `warn`
 * finding is reported and the registration proceeds, because each of them has a
 * reading a reviewer may accept (a placeholder shown inside a code sample or
 * quoted in inline code while the document talks about that placeholder, an
 * anchor a renderer derives differently, an intentionally short summary). A
 * deployment that needs a forbidden word allowed overrides the style asset
 * instead of silencing the check.
 *
 * A declared character budget measures body text. Markdown and DOCX-projected
 * text are body text already; an HTML document's markup, comments, and the
 * contents of its `script` and `style` elements are not, so `format: 'html'`
 * measures the text a renderer shows.
 * @module @deepseek-ai/dsh-document-deliver/checks
 */

import { decodeHTMLStrict } from 'entities'
import { residualPlaceholderPatterns, type AntiPattern, type DocumentStyle } from '@deepseek-ai/dsh-doc-style'

/** Every check this module can report. */
export const DOCUMENT_CHECK_IDS = [
  'placeholder',
  'broken_anchor',
  'empty_section',
  'anti_pattern',
  'length_budget',
] as const

/** One check's identifier. */
export type DocumentCheckId = (typeof DOCUMENT_CHECK_IDS)[number]

/** Whether a finding refuses the registration (`block`) or only reports it (`warn`). */
export type DocumentCheckLevel = 'block' | 'warn'

/** One machine-derived finding about a delivered document. */
export interface DocumentCheckFinding {
  /** The check that produced the finding. */
  readonly check: DocumentCheckId
  /** `block` refuses the registration; `warn` reports it and registers anyway. */
  readonly level: DocumentCheckLevel
  /** One line naming what was found and where, phrased for the model to act on. */
  readonly detail: string
  /** 1-based line of the checked text; absent for a finding with no position. */
  readonly line?: number
}

/** One heading line the DOCX reader confirmed from Word paragraph styles. */
export interface DocxHeadingLine {
  /** Source offset of the heading line inside the projected text. */
  readonly start: number
  /** The full projected heading line, heading markers included. */
  readonly text: string
  /** Outline level reported by the reader, from 1 through 6. */
  readonly level: number
}

/** Input of {@link checkDocumentText}: what a style and a declared budget add. */
export interface DocumentTextCheckOptions {
  /** The style whose forbidden words are enforced; absent when no style applies. */
  readonly style?: DocumentStyle
  /** Declared character budget, in non-whitespace characters; absent when none was declared. */
  readonly charBudget?: number
  /**
   * The format of the checked bytes, when it changes how the text is measured.
   * `html` measures the body text a renderer shows, with markup stripped;
   * `docx` treats the projected text as plain body text without Markdown
   * quoting or link syntax; the default measures the delivered Markdown text.
   */
  readonly format?: 'markdown' | 'html' | 'docx'
  /**
   * Real DOCX heading lines reported by the DOCX reader. DOCX checks use only
   * these lines for the outline; a literal `#` line in Word body text is not a
   * heading. Absent when the format is not `docx` or no reader confirmed one.
   */
  readonly docxHeadings?: readonly DocxHeadingLine[]
  /**
   * Fraction of the declared budget the document may fall short of or exceed.
   * Defaults to {@link DEFAULT_LENGTH_TOLERANCE}; `document_deliver` always
   * supplies its configured value.
   */
  readonly lengthTolerance?: number
  /**
   * Findings kept per check before the rest are summarized into one line.
   * Defaults to {@link DEFAULT_MAX_FINDINGS_PER_CHECK}; `document_deliver`
   * always supplies its configured value.
   */
  readonly maxFindingsPerCheck?: number
}

/** One finding before {@link report} attributes it to a check. */
interface DraftFinding {
  /** One line naming what was found and where. */
  readonly detail: string
  /** The finding's own level, overriding the check's default. */
  readonly level?: DocumentCheckLevel
  /** 1-based line of the checked text, or 0 for a finding with no position. */
  readonly line: number
}

/**
 * One draft before the display cap decides whether it is rendered.
 *
 * The line and the detail stay unrendered until a collector keeps the draft, so
 * a document repeating one match hundreds of thousands of times pays a counter
 * per occurrence instead of a line lookup and a rendered line.
 */
interface DraftHead {
  /** The 1-based line of the checked text, or 0 for a finding with no position; called only for a kept draft. */
  readonly line: () => number
  /** The draft's own level, overriding the check's default. */
  readonly level?: DocumentCheckLevel
  /** The finding's one-line detail for a resolved line; called only for a kept draft. */
  readonly detail: (line: number) => string
}

/** The drafts one check keeps under its display cap, plus what the cap dropped. */
interface DraftBatch {
  /** The drafts to show, in the check's own order. */
  readonly drafts: readonly DraftFinding[]
  /** Drafts past the cap: counted and leveled, with no line or detail rendered. */
  readonly dropped: number
  /** Whether a dropped draft would block, which the summary line carries. */
  readonly droppedBlock: boolean
}

/** One check's drafts under a display cap. */
interface DraftCollector {
  /** Keep the draft when the cap allows it; otherwise count it and record its level. */
  add(head: DraftHead): void
  /** The kept drafts and what the cap dropped. */
  batch(): DraftBatch
}

/** Findings kept per check before the rest are summarized into one line; the shipped quality gate's default cap. */
export const DEFAULT_MAX_FINDINGS_PER_CHECK = 5

/** Tolerance the shipped quality gate applies to a declared character budget. */
export const DEFAULT_LENGTH_TOLERANCE = 0.2

/**
 * Residual placeholder forms: the unfilled-variable braces plus the marker list
 * an unfinished draft carries. Both come from the style package the render side
 * reads, so a form cannot be rejected by the gate and fillable by no variable.
 */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = residualPlaceholderPatterns()

/**
 * Fragments a renderer answers without a heading or an explicit anchor. `top`
 * is the document top: browsers resolve it with no element declaring it, and
 * renderers conventionally emit `#top` back-links.
 */
const RENDERER_ANCHORS: readonly string[] = ['top']

/** A Markdown ATX heading line. */
const MARKDOWN_HEADING = /^#{1,6}[ \t]+(\S.*?)[ \t]*$/gmu

/** An HTML heading element. */
const HTML_HEADING = /<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/giu

/** A fenced code block's opening or closing line. */
const FENCE = /^[ \t]*(?:```|~~~).*$/gmu

/** A Markdown link or image whose target is a same-document fragment. */
const MARKDOWN_FRAGMENT = /\]\(#([^)\s]+)\)/gu

/** An HTML attribute whose value is a same-document fragment. */
const HTML_FRAGMENT = /(?:href|src)\s*=\s*"#([^"]*)"/giu

/** An explicit HTML anchor: an element id or a named anchor. */
const EXPLICIT_ANCHOR = /\s(?:id|name)\s*=\s*"([^"]+)"/giu

/** The letter or delimiter that may follow a Markdown `<name` for it to open a tag. */
const TAG_NAME_END = /^[ \t/>]/u

/** Characters allowed after the first letter of an HTML or Markdown tag name. */
const TAG_NAME_CHAR = /^[A-Za-z0-9-]$/u

/** ASCII punctuation that a Markdown backslash escapes. */
const ASCII_PUNCTUATION = /^[!-/:-@[-`{-~]$/u

/** Unicode default-ignorable characters, removed from the matching skeleton. */
const DEFAULT_IGNORABLE = /\p{Default_Ignorable_Code_Point}/u

/** A character reference at the start of a bounded text slice. Numeric references accept a missing semicolon, as HTML parses them. */
const ENTITY_AT_START = /^&(?:#(\d+);?|#[xX]([0-9a-fA-F]+);?|([A-Za-z][A-Za-z0-9]*);)/u

/** A Markdown link or image starting at a bracketed label. */
const LINK_AT_START = /^\[([^\]\n]*)\]\(([^)\n]*)\)/u

/** Elements whose content is code for the renderer rather than document body text. */
const NON_TEXT_ELEMENTS: readonly string[] = ['script', 'style']

/**
 * An HTML element whose content the document shows as code rather than asserts
 * as prose. Its content is quoted text: a placeholder named inside it is a
 * sample, not a residual placeholder.
 */
const QUOTED_ELEMENTS: readonly string[] = ['pre', 'code', 'kbd', 'samp']

/**
 * HTML elements that separate visible text the way browsers lay them out. A
 * separator between block elements keeps two adjacent blocks from forming a
 * word that neither block contains.
 */
const BLOCK_ELEMENTS: readonly string[] = [
  'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]

/** A character range of the checked text. */
interface TextRange {
  readonly start: number
  readonly end: number
}

/** One heading occurrence: where it sits, what it renders to, and its outline level. */
interface HeadingSpan extends TextRange {
  /** The heading text with its Markdown or HTML markup removed. */
  readonly text: string
  /** Outline level: the `#` count of an ATX heading or the digit of an `h` element. */
  readonly level: number
}

/** One occurrence of a global expression: where it starts, what it matched, and its first group. */
interface TextMatch {
  readonly index: number
  readonly text: string
  readonly group: string
}

/** One token of an HTML or mixed-Markdown document. */
interface HtmlToken extends TextRange {
  /** The token kind; only `tag` carries element attributes. */
  readonly kind: 'text' | 'comment' | 'declaration' | 'tag' | 'bogus'
  /** The lowercased element name for a `tag` token, empty otherwise. */
  readonly name: string
  /** Whether a `tag` token is a closing tag. */
  readonly closing: boolean
  /** Whether a `tag` token closes itself. */
  readonly selfClosing: boolean
}

/** The paired quoted, non-text, and markup ranges found in a tokenized document. */
interface HtmlRanges {
  readonly quoted: readonly TextRange[]
  readonly nonText: readonly TextRange[]
  readonly markup: readonly TextRange[]
}

/** One visible or markup projection with each code unit's source offset and quoting. */
interface VisibleProjection {
  readonly text: string
  readonly offsets: readonly number[]
  readonly quoted: readonly boolean[]
}

/** The visible and quoted-markup projections scanned by the text checks. */
interface GateProjection {
  readonly visible: VisibleProjection
  readonly markup: VisibleProjection
}

/** Mutable builder for one {@link VisibleProjection}. */
interface ProjectionBuilder {
  readonly chars: string[]
  readonly offsets: number[]
  readonly quoted: boolean[]
}

/** One match in a projection, with the source offset of its first character. */
interface ProjectedMatch {
  readonly text: string
  readonly offset: number
  readonly quoted: boolean
}

/**
 * Every occurrence of one global expression, in text order.
 *
 * `exec` is used instead of `matchAll` because its result types `index` as a
 * definite number, while `matchAll` types it optional and forces a fallback no
 * caller can reach. The expression's `lastIndex` is reset on entry, so a shared
 * constant expression stays safe to reuse after an interrupted scan.
 * @param text - the text to scan.
 * @param pattern - a global expression.
 * @returns one entry per occurrence.
 */
function matches(text: string, pattern: RegExp): TextMatch[] {
  pattern.lastIndex = 0
  const found: TextMatch[] = []
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    found.push({ index: match.index, text: match[0], group: match[1] ?? '' })
  }
  return found
}

/** A literal string as a case-insensitive global expression. */
function literal(pattern: string): RegExp {
  return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'giu')
}

/** Whether an index falls inside any of the given ranges. */
function within(ranges: readonly TextRange[], index: number): boolean {
  return ranges.some(range => index >= range.start && index < range.end)
}

/** Line-start offsets of one text, for naming a finding's line. */
function lineStarts(text: string): number[] {
  const starts = [0]
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') starts.push(index + 1)
  }
  return starts
}

/**
 * The 1-based line holding one text offset.
 * @param starts - the line-start offsets of the text.
 * @param offset - the offset to locate.
 * @returns the line number.
 */
function lineOf(starts: readonly number[], offset: number): number {
  let line = 1
  for (const [index, start] of starts.entries()) {
    if (start > offset) break
    line = index + 1
  }
  return line
}

/** Fenced code blocks of the text, paired by consecutive fence lines. */
function fenceRanges(text: string): TextRange[] {
  const ranges: TextRange[] = []
  let start: number | undefined
  for (const match of matches(text, FENCE)) {
    if (start === undefined) {
      start = match.index
      continue
    }
    ranges.push({ start, end: match.index + match.text.length })
    start = undefined
  }
  if (start !== undefined) ranges.push({ start, end: text.length })
  return ranges
}

/** Inline code spans: a backtick run closed by an equally long run on the same line. */
const INLINE_CODE = /(`+)([^`\n]*?)\1/gu

/** The source ranges of Markdown inline code spans. */
function inlineCodeRanges(text: string): TextRange[] {
  return matches(text, INLINE_CODE).map(match => ({ start: match.index, end: match.index + match.text.length }))
}

/** Whether a character is an ASCII letter. */
function isAsciiLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
}

/** A text token of the HTML tokenizer. */
function textToken(start: number, end: number): HtmlToken {
  return { kind: 'text', start, end, name: '', closing: false, selfClosing: false }
}

/** A non-tag token of the HTML tokenizer. */
function nonTagToken(kind: 'comment' | 'declaration' | 'bogus', start: number, end: number): HtmlToken {
  return { kind, start, end, name: '', closing: false, selfClosing: false }
}

/** A tag token of the HTML tokenizer. */
function tagToken(
  name: string, start: number, end: number, closing: boolean, selfClosing: boolean,
): HtmlToken {
  return { kind: 'tag', start, end, name, closing, selfClosing }
}

/**
 * The index just past an HTML comment starting at `start`.
 *
 * Handles the abrupt-closing forms `<!-->` and `<!--->`, the normal `-->` and
 * the `--!>` form; an unclosed comment runs to the document end.
 * @param text - the document text.
 * @param start - the index of the opening `<!--`.
 * @returns the index just past the comment.
 */
function scanCommentEnd(text: string, start: number): number {
  const after = start + 4
  if (text.startsWith('>', after)) return after + 1
  if (text.startsWith('->', after)) return after + 2
  const match = /--!?>/.exec(text.slice(after))
  return match === null ? text.length : after + match.index + match[0].length
}

/**
 * The index just past one tag's closing `>`, or -1 when no `>` appears.
 * A `>` inside a quoted attribute value does not end the tag.
 * @param text - the document text.
 * @param from - the index to start scanning at.
 * @param end - the exclusive end of the scanned segment.
 * @returns the index after `>`, or -1.
 */
function scanTagEnd(text: string, from: number, end: number): number {
  let quote = ''
  for (let index = from; index < end; index += 1) {
    const ch = text.charAt(index)
    if (quote !== '') {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return index + 1
    }
  }
  return -1
}

/**
 * The closing tag of one element inside a segment.
 * @param text - the document text.
 * @param name - the lowercased element name.
 * @param from - the index to start searching at.
 * @param end - the exclusive end of the segment.
 * @returns the closing tag's range, or undefined when none appears.
 */
function nextClosingTag(
  text: string, name: string, from: number, end: number,
): TextRange | undefined {
  const closing = new RegExp(`</${name}(?=[\\s/>])`, 'giu')
  const segment = text.slice(from, end)
  for (let match = closing.exec(segment); match !== null; match = closing.exec(segment)) {
    const start = from + match.index
    const afterName = start + match[0].length
    const tagEnd = scanTagEnd(text, afterName, end)
    if (tagEnd !== -1) return { start, end: tagEnd }
  }
  return undefined
}

/** The end of a tag name starting at `start`. */
function tagNameEnd(text: string, start: number, end: number): number {
  let index = start
  while (index < end && TAG_NAME_CHAR.test(text.charAt(index))) index += 1
  return index
}

/**
 * Read one tag's lowercased name and the index just past its closing `>`.
 * @param text - the document text.
 * @param nameStart - the index of the tag name's first character.
 * @param end - the exclusive end of the scanned segment.
 * @returns the lowercased name and the tag end, or -1 when no `>` appears.
 */
function scanTag(text: string, nameStart: number, end: number): { name: string; endOfTag: number } {
  const nameEnd = tagNameEnd(text, nameStart, end)
  return { name: text.slice(nameStart, nameEnd).toLowerCase(), endOfTag: scanTagEnd(text, nameEnd, end) }
}

/**
 * Tokenize one segment of HTML or Markdown-with-inline-HTML text.
 *
 * A `<` followed directly by an ASCII letter opens a start tag, and `</`
 * followed directly by an ASCII letter opens an end tag; whitespace or another
 * character after `<` or `</` makes literal text or a bogus comment, which is
 * how a browser treats `< code>` as visible text. Raw `script` and `style`
 * elements consume their content until the matching closing tag.
 * @param text - the document text.
 * @param start - the inclusive start of the segment.
 * @param end - the exclusive end of the segment.
 * @param markdown - whether a tag name must end at a delimiter, so autolinks stay text.
 * @returns the tokens in text order.
 */
function tokenizeHtmlRange(text: string, start: number, end: number, markdown: boolean): HtmlToken[] {
  const tokens: HtmlToken[] = []
  let cursor = start
  while (cursor < end) {
    const opening = text.indexOf('<', cursor)
    if (opening === -1 || opening >= end) {
      tokens.push(textToken(cursor, end))
      break
    }
    if (opening > cursor) tokens.push(textToken(cursor, opening))
    if (text.startsWith('<!--', opening)) {
      const close = Math.min(scanCommentEnd(text, opening), end)
      tokens.push(nonTagToken('comment', opening, close))
      cursor = close
      continue
    }
    if (text.startsWith('<!', opening) || text.startsWith('<?', opening)) {
      const close = text.indexOf('>', opening + 2)
      const closeEnd = close === -1 ? end : Math.min(close + 1, end)
      tokens.push(nonTagToken('declaration', opening, closeEnd))
      cursor = closeEnd
      continue
    }
    if (text.startsWith('</', opening)) {
      if (!isAsciiLetter(text.charAt(opening + 2))) {
        const close = text.indexOf('>', opening + 2)
        const closeEnd = close === -1 ? end : Math.min(close + 1, end)
        tokens.push(nonTagToken('bogus', opening, closeEnd))
        cursor = closeEnd
        continue
      }
      const tag = scanTag(text, opening + 2, end)
      if (tag.endOfTag === -1) {
        tokens.push(textToken(opening, end))
        break
      }
      tokens.push(tagToken(tag.name, opening, tag.endOfTag, true, false))
      cursor = tag.endOfTag
      continue
    }
    if (isAsciiLetter(text.charAt(opening + 1))) {
      const tag = scanTag(text, opening + 1, end)
      const nameEnd = opening + 1 + tag.name.length
      if (markdown && nameEnd < end && !TAG_NAME_END.test(text.charAt(nameEnd))) {
        tokens.push(textToken(opening, opening + 1))
        cursor = opening + 1
        continue
      }
      if (tag.endOfTag === -1) {
        tokens.push(textToken(opening, end))
        break
      }
      const selfClosing = /\/\s*>$/u.test(text.slice(opening, tag.endOfTag))
      tokens.push(tagToken(tag.name, opening, tag.endOfTag, false, selfClosing))
      cursor = tag.endOfTag
      if (selfClosing || !NON_TEXT_ELEMENTS.includes(tag.name)) continue
      const closing = nextClosingTag(text, tag.name, tag.endOfTag, end)
      if (closing === undefined) {
        tokens.push(textToken(tag.endOfTag, end))
        cursor = end
        continue
      }
      if (closing.start > tag.endOfTag) tokens.push(textToken(tag.endOfTag, closing.start))
      tokens.push(tagToken(tag.name, closing.start, closing.end, true, false))
      cursor = closing.end
      continue
    }
    tokens.push(textToken(opening, opening + 1))
    cursor = opening + 1
  }
  return tokens
}

/**
 * Tokenize a document while treating the given ranges as opaque code text.
 * @param text - the document text.
 * @param codeRanges - sorted ranges skipped as already-quoted code.
 * @param markdown - whether to apply the Markdown tag-name boundary.
 * @returns the tokens in text order.
 */
function tokenizeHtml(text: string, codeRanges: readonly TextRange[], markdown: boolean): HtmlToken[] {
  const tokens: HtmlToken[] = []
  let cursor = 0
  for (const range of codeRanges) {
    if (range.start > cursor) tokens.push(...tokenizeHtmlRange(text, cursor, range.start, markdown))
    const start = Math.max(cursor, range.start)
    const end = Math.max(cursor, range.end)
    tokens.push(textToken(start, end))
    cursor = end
  }
  if (cursor < text.length) tokens.push(...tokenizeHtmlRange(text, cursor, text.length, markdown))
  return tokens
}

/** Record an opened element's content start on a name stack. */
function pushOpen(map: Map<string, number[]>, name: string, contentStart: number): void {
  const stack = map.get(name) ?? []
  stack.push(contentStart)
  map.set(name, stack)
}

/**
 * Pair the tokens into quoted, non-text, and markup ranges.
 *
 * A quoted element records only its paired content; an unclosed one records
 * nothing so a truncated document cannot turn residual text into a sample. A
 * non-text element runs to the document end when unclosed.
 * @param tokens - the tokenized document.
 * @param textLength - the document length.
 * @returns the three range lists.
 */
function htmlRanges(tokens: readonly HtmlToken[], textLength: number): HtmlRanges {
  const quoted: TextRange[] = []
  const nonText: TextRange[] = []
  const markup: TextRange[] = []
  const quotedOpen = new Map<string, number[]>()
  const nonTextOpen = new Map<string, number[]>()
  for (const token of tokens) {
    if (token.kind === 'comment' || token.kind === 'declaration' || token.kind === 'bogus' || token.kind === 'tag') {
      markup.push({ start: token.start, end: token.end })
    }
    if (token.kind !== 'tag') continue
    if (!token.closing) {
      if (token.selfClosing) continue
      if (QUOTED_ELEMENTS.includes(token.name)) pushOpen(quotedOpen, token.name, token.end)
      if (NON_TEXT_ELEMENTS.includes(token.name)) pushOpen(nonTextOpen, token.name, token.end)
      continue
    }
    const quotedStart = quotedOpen.get(token.name)?.pop()
    if (quotedStart !== undefined) quoted.push({ start: quotedStart, end: token.start })
    const nonTextStart = nonTextOpen.get(token.name)?.pop()
    if (nonTextStart !== undefined) {
      const content = { start: nonTextStart, end: token.start }
      nonText.push(content)
      markup.push(content)
    }
  }
  for (const stack of nonTextOpen.values()) {
    for (const start of stack) {
      const content = { start, end: textLength }
      nonText.push(content)
      markup.push(content)
    }
  }
  return { quoted, nonText, markup }
}

/** Create an empty projection builder. */
function projectionBuilder(): ProjectionBuilder {
  return { chars: [], offsets: [], quoted: [] }
}

/** Append one code unit unless it is default-ignorable. */
function pushProjectedChar(builder: ProjectionBuilder, ch: string, offset: number, quoted: boolean): void {
  if (DEFAULT_IGNORABLE.test(ch)) return
  builder.chars.push(ch)
  builder.offsets.push(offset)
  builder.quoted.push(quoted)
}

/** Append a raw source segment, skipping default-ignorable characters. */
function appendRawChars(
  builder: ProjectionBuilder, text: string, start: number, end: number, quoted: boolean,
): void {
  for (let index = start; index < end; index += 1) {
    pushProjectedChar(builder, text.charAt(index), index, quoted)
  }
}

/** Finish one projection builder. */
function finishProjection(builder: ProjectionBuilder): VisibleProjection {
  return { text: builder.chars.join(''), offsets: builder.offsets, quoted: builder.quoted }
}

/** A character reference found at the start of a bounded slice, with its character length and decoding. */
interface EntityAt {
  readonly length: number
  readonly decoded: string
}

/**
 * Decode one character reference at `index` within `limit`.
 *
 * Named references use the HTML5 table; numeric references keep out-of-range
 * and zero code points as their source text, like an unknown named reference.
 * @param text - the document text.
 * @param index - the index of the `&`.
 * @param limit - the exclusive end of the current segment.
 * @returns the decoded reference, or undefined when no reference starts here.
 */
function entityAt(text: string, index: number, limit: number): EntityAt | undefined {
  const match = ENTITY_AT_START.exec(text.slice(index, limit))
  if (match === null) return undefined
  const raw = match[0]
  const named = match[3]
  if (named !== undefined) return { length: raw.length, decoded: decodeHTMLStrict(raw) }
  const codePoint = Number(match[1] ?? `0x${match[2]}`)
  return {
    length: raw.length,
    decoded: codePoint > 0 && codePoint <= 0x10_ffff ? String.fromCodePoint(codePoint) : raw,
  }
}

/** Append a decoded or raw character reference, mapping all output code units to its source offset. */
function appendDecodedReference(
  builder: ProjectionBuilder, raw: string, offset: number, decoded: string, quoted: boolean,
): void {
  const output = decoded === raw ? null : decoded
  if (output === null) {
    for (let index = 0; index < raw.length; index += 1) {
      pushProjectedChar(builder, raw.charAt(index), offset + index, quoted)
    }
    return
  }
  for (let index = 0; index < output.length; index += 1) {
    pushProjectedChar(builder, output.charAt(index), offset, quoted)
  }
}

/** Append the character reference at `index`, and return its source length (0 when none starts there). */
function appendEntity(
  builder: ProjectionBuilder, text: string, index: number, end: number, quoted: boolean,
): number {
  if (text.charAt(index) !== '&') return 0
  const entity = entityAt(text, index, end)
  if (entity === undefined) return 0
  appendDecodedReference(builder, text.slice(index, index + entity.length), index, entity.decoded, quoted)
  return entity.length
}

/**
 * Append the character reference or the single character at `index`, and return the next index.
 * @param builder - the visible builder.
 * @param text - the document text.
 * @param index - the source index to consume.
 * @param end - the exclusive segment end.
 * @param quoted - whether the segment is quoted code.
 * @returns the next source index.
 */
function appendReferenceOrChar(
  builder: ProjectionBuilder, text: string, index: number, end: number, quoted: boolean,
): number {
  const consumed = appendEntity(builder, text, index, end, quoted)
  if (consumed > 0) return index + consumed
  pushProjectedChar(builder, text.charAt(index), index, quoted)
  return index + 1
}

/** Append a text segment, decoding character references. */
function appendDecodedSegment(
  builder: ProjectionBuilder, text: string, start: number, end: number, quoted: boolean,
): void {
  let index = start
  while (index < end) index = appendReferenceOrChar(builder, text, index, end, quoted)
}

/** Decode character references across a whole string. */
function decodeReferencesToString(text: string): string {
  let body = ''
  let index = 0
  while (index < text.length) {
    const ch = text.charAt(index)
    if (ch === '&') {
      const entity = entityAt(text, index, text.length)
      if (entity !== undefined) {
        body += entity.decoded
        index += entity.length
        continue
      }
    }
    body += ch
    index += 1
  }
  return body
}

/** Whether an underscore sits between two word characters and stays literal. */
function underscoreIsWordInternal(text: string, index: number, start: number, end: number): boolean {
  const prev = index > start ? text.charAt(index - 1) : ''
  const next = index + 1 < end ? text.charAt(index + 1) : ''
  return /[\p{L}\p{N}]/u.test(prev) && /[\p{L}\p{N}]/u.test(next)
}

/**
 * Append Markdown prose to a visible projection: emphasis markers, links and
 * images are stripped to the visible label, entities decoded, and code spans
 * already handled by the caller.
 * @param builder - the visible builder.
 * @param text - the document text.
 * @param start - the inclusive segment start.
 * @param end - the exclusive segment end.
 * @param quoted - whether the segment is quoted code.
 */
function appendMarkdownText(
  builder: ProjectionBuilder, text: string, start: number, end: number, quoted: boolean,
): void {
  let index = start
  while (index < end) {
    const ch = text.charAt(index)
    if (ch === '\\') {
      const next = text.charAt(index + 1)
      if (ASCII_PUNCTUATION.test(next)) {
        pushProjectedChar(builder, next, index + 1, quoted)
        index += 2
        continue
      }
    }
    let bracket = -1
    if (ch === '[') bracket = index
    else if (ch === '!' && text.charAt(index + 1) === '[') bracket = index + 1
    if (bracket !== -1) {
      const link = LINK_AT_START.exec(text.slice(bracket, end))
      if (link !== null) {
        const label = link[1] as string
        appendMarkdownText(builder, text, bracket + 1, bracket + 1 + label.length, quoted)
        index = bracket + link[0].length
        continue
      }
    }
    if (ch === '*' || ch === '~') {
      index += 1
      continue
    }
    if (ch === '_' && !underscoreIsWordInternal(text, index, start, end)) {
      index += 1
      continue
    }
    index = appendReferenceOrChar(builder, text, index, end, quoted)
  }
}

/** Append a block separator to the visible projection without changing source line numbers. */
function pushSeparator(builder: ProjectionBuilder, offset: number): void {
  builder.chars.push('\n')
  builder.offsets.push(offset)
  builder.quoted.push(false)
}

/**
 * Build the visible and quoted-markup projections for one document.
 * @param text - the document text.
 * @param format - the document format.
 * @param tokens - the tokenized document, empty for DOCX.
 * @param ranges - the HTML ranges of the tokens.
 * @param codeRanges - the Markdown code ranges.
 * @returns the two projections.
 */
function buildGateProjection(
  text: string, format: 'markdown' | 'html' | 'docx', tokens: readonly HtmlToken[],
  ranges: HtmlRanges, codeRanges: readonly TextRange[],
): GateProjection {
  const visible = projectionBuilder()
  const markup = projectionBuilder()
  if (format === 'docx') {
    appendRawChars(visible, text, 0, text.length, false)
    return { visible: finishProjection(visible), markup: finishProjection(markup) }
  }
  for (const token of tokens) {
    if (token.kind === 'text') {
      if (format === 'markdown' && within(codeRanges, token.start)) {
        appendRawChars(visible, text, token.start, token.end, true)
        continue
      }
      if (within(ranges.nonText, token.start)) {
        appendRawChars(markup, text, token.start, token.end, true)
        continue
      }
      const quoted = within(ranges.quoted, token.start)
      if (format === 'markdown' && !quoted) appendMarkdownText(visible, text, token.start, token.end, false)
      else appendDecodedSegment(visible, text, token.start, token.end, quoted)
      continue
    }
    appendRawChars(markup, text, token.start, token.end, true)
    if (token.kind === 'tag' && BLOCK_ELEMENTS.includes(token.name)) pushSeparator(visible, token.start)
  }
  return { visible: finishProjection(visible), markup: finishProjection(markup) }
}

/**
 * The body text of one document: comments, declarations, tags, and the contents
 * of `script` and `style` removed, character references decoded.
 *
 * @param text - the document text.
 * @param language - the document language, deciding whether Markdown tag boundaries apply.
 * @returns the text a reader sees.
 */
function visibleText(text: string, language: 'html' | 'markdown'): string {
  const tokens = tokenizeHtml(text, [], language === 'markdown')
  const ranges = htmlRanges(tokens, text.length)
  let body = ''
  for (const token of tokens) {
    if (token.kind !== 'text' || within(ranges.nonText, token.start)) continue
    body += decodeReferencesToString(text.slice(token.start, token.end))
  }
  return body
}

/** Strip the markup a heading may carry, so its slug matches what a renderer shows. */
function renderedHeading(text: string): string {
  return text
    .replace(/<[^>]*>/gu, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[`*~]/gu, '')
    .trim()
}

/**
 * The anchor a renderer assigns to a heading: GitHub's rule of lowercasing and
 * dropping everything but letters, numbers, underscores, spaces, and hyphens,
 * with spaces becoming hyphens.
 * @param heading - the rendered heading text.
 * @returns the heading's slug.
 */
function headingSlug(heading: string): string {
  return heading.toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replaceAll(' ', '-')
}

/**
 * The length of a Markdown heading line's `#` run.
 * @param line - a matched ATX heading line.
 * @returns the outline level.
 */
function markdownLevel(line: string): number {
  return line.length - line.replace(/^#+/u, '').length
}

/**
 * The digit of an HTML heading element.
 * @param element - a matched `<h1>`…`<h6>` element.
 * @returns the outline level.
 */
function htmlLevel(element: string): number {
  return Number(element.charAt(2))
}

/**
 * Every heading of the text, in order, as the document language spells one.
 *
 * A `#` line inside a fence, and any heading inside quoted text, is a sample
 * rather than an outline entry. An HTML document's outline is its `h` elements
 * only: Markdown syntax is not in play there, so a `#` line in prose or in a
 * `<pre>` sample must not become a heading with its own slug and section.
 * @param text - the document text.
 * @param fences - the fenced code ranges.
 * @param quoted - the quoted ranges, whose contents the document shows as samples.
 * @param format - the document's format; `html` reads `h` elements only.
 * @param docxHeadings - heading lines the DOCX reader confirmed, used only for `docx`.
 * @returns the headings, in text order.
 */
function headingSpans(
  text: string, fences: readonly TextRange[], quoted: readonly TextRange[],
  format: DocumentTextCheckOptions['format'], docxHeadings: readonly DocxHeadingLine[] | undefined,
): HeadingSpan[] {
  const spans: HeadingSpan[] = []
  const collect = (pattern: RegExp, levelOf: (line: string) => number): void => {
    for (const match of matches(text, pattern)) {
      if (within(fences, match.index) || within(quoted, match.index)) continue
      spans.push({
        start: match.index,
        end: match.index + match.text.length,
        text: renderedHeading(match.group),
        level: levelOf(match.text),
      })
    }
  }
  if (format === 'html') collect(HTML_HEADING, htmlLevel)
  else if (format === 'docx') {
    for (const heading of docxHeadings ?? []) {
      spans.push({
        start: heading.start,
        end: heading.start + heading.text.length,
        text: renderedHeading(heading.text.replace(/^#+[ \t]+/u, '')),
        level: heading.level,
      })
    }
  } else {
    collect(MARKDOWN_HEADING, markdownLevel)
    collect(HTML_HEADING, htmlLevel)
  }
  return spans.sort((left, right) => left.start - right.start)
}

/**
 * Every fragment the text declares: each heading's slug with GitHub's
 * collision suffixes, plus every explicit id or named anchor outside a fence.
 */
function declaredAnchors(text: string, fences: readonly TextRange[], headings: readonly HeadingSpan[]): Set<string> {
  const anchors = new Set<string>()
  const bumps = new Map<string, number>()
  for (const heading of headings) {
    const base = headingSlug(heading.text)
    let bump = bumps.get(base) ?? 0
    let candidate = bump === 0 ? base : `${base}-${bump}`
    while (anchors.has(candidate)) {
      bump += 1
      candidate = `${base}-${bump}`
    }
    // The next heading with this slug starts past the suffix just taken, so a
    // document repeating one heading does not re-probe every earlier suffix.
    bumps.set(base, bump + 1)
    anchors.add(candidate)
  }
  for (const match of matches(text, EXPLICIT_ANCHOR)) {
    if (within(fences, match.index)) continue
    anchors.add(match.group)
  }
  return anchors
}

/**
 * Append one check's findings, capped so a badly broken document does not flood
 * the result: the cap is reported as its own line rather than silently dropping
 * the remainder.
 *
 * The summary line carries the level of the worst dropped draft, not the check's
 * default: a blocking style word ranked after the cap must still block, and a run
 * of merely-reported drafts (a fenced placeholder) must not start blocking just
 * because it is long.
 * @param into - the finding list to append to.
 * @param check - the check the drafts belong to.
 * @param level - the level a draft without its own carries.
 * @param batch - the drafts the check kept and what its cap dropped.
 */
function report(
  into: DocumentCheckFinding[], check: DocumentCheckId, level: DocumentCheckLevel, batch: DraftBatch,
): void {
  for (const draft of batch.drafts) {
    into.push({
      check,
      level: draft.level ?? level,
      detail: draft.detail,
      ...draft.line === 0 ? {} : { line: draft.line },
    })
  }
  if (batch.dropped === 0) return
  into.push({
    check,
    level: batch.droppedBlock ? 'block' : 'warn',
    detail: `另有 ${String(batch.dropped)} 处同类问题未逐条列出`,
  })
}

/**
 * Collect one check's drafts under its display cap.
 *
 * A draft past the cap is counted without rendering its line or detail: a
 * delivered document can repeat one match hundreds of thousands of times, and
 * rendering findings the result never shows is what made the scan quadratic.
 * @param limit - drafts kept before the rest are summarized into one line.
 * @param defaultLevel - the level a draft without its own carries.
 * @returns the collector.
 */
function draftCollector(limit: number, defaultLevel: DocumentCheckLevel): DraftCollector {
  const drafts: DraftFinding[] = []
  let dropped = 0
  let droppedBlock = false
  return {
    add(head: DraftHead): void {
      if (drafts.length >= limit) {
        dropped += 1
        if ((head.level ?? defaultLevel) === 'block') droppedBlock = true
        return
      }
      const line = head.line()
      drafts.push({
        detail: head.detail(line),
        line,
        ...head.level === undefined ? {} : { level: head.level },
      })
    },
    batch: (): DraftBatch => ({ drafts, dropped, droppedBlock }),
  }
}

/** Every occurrence of one expression in one projection, with source offsets. */
function projectedMatches(projection: VisibleProjection, pattern: RegExp): ProjectedMatch[] {
  pattern.lastIndex = 0
  const found: ProjectedMatch[] = []
  for (let match = pattern.exec(projection.text); match !== null; match = pattern.exec(projection.text)) {
    found.push({
      text: match[0],
      offset: projection.offsets[match.index] as number,
      quoted: projection.quoted[match.index] as boolean,
    })
  }
  return found
}

/** Matches in the visible and quoted-markup projections, in source order. */
function gateMatches(gate: GateProjection, pattern: RegExp): ProjectedMatch[] {
  return [...projectedMatches(gate.visible, pattern), ...projectedMatches(gate.markup, pattern)]
    .sort((left, right) => left.offset - right.offset)
}

/**
 * Residual placeholders; one shown as quoted text (a code sample, inline code,
 * HTML comment, attribute, or script) is only reported, everything else blocks.
 */
function placeholderDrafts(gate: GateProjection, starts: readonly number[], limit: number): DraftBatch {
  const outside = draftCollector(limit, 'block')
  const inside = draftCollector(limit, 'warn')
  for (const pattern of PLACEHOLDER_PATTERNS) {
    for (const match of gateMatches(gate, pattern)) {
      const head: DraftHead = {
        line: () => lineOf(starts, match.offset),
        detail: line => `第 ${String(line)} 行仍有残余占位符 ${JSON.stringify(match.text)}`,
      }
      if (match.quoted) inside.add({ ...head, level: 'warn' })
      else outside.add(head)
    }
  }
  const unquoted = outside.batch()
  const fenced = inside.batch()
  const merged = [...unquoted.drafts, ...fenced.drafts]
  return {
    // Unquoted drafts come first and are already capped, so whatever this slice
    // drops is a quoted draft, which only ever warns.
    drafts: merged.slice(0, limit),
    dropped: unquoted.dropped + fenced.dropped + Math.max(0, merged.length - limit),
    droppedBlock: unquoted.droppedBlock || fenced.droppedBlock,
  }
}

/** Same-document fragments the text links to but does not declare. */
function anchorDrafts(
  text: string, starts: readonly number[], fences: readonly TextRange[], headings: readonly HeadingSpan[],
  limit: number,
): DraftBatch {
  const anchors = declaredAnchors(text, fences, headings)
  const collector = draftCollector(limit, 'warn')
  const seen = new Set<string>()
  for (const pattern of [MARKDOWN_FRAGMENT, HTML_FRAGMENT]) {
    for (const match of matches(text, pattern)) {
      if (within(fences, match.index)) continue
      let fragment = match.group
      try {
        fragment = decodeURIComponent(match.group)
      } catch {
        // A malformed escape names no anchor the document could declare, so the
        // raw text is what the lookup reports missing.
        fragment = match.group
      }
      if (fragment === '' || RENDERER_ANCHORS.includes(fragment) || anchors.has(fragment) || seen.has(fragment)) continue
      seen.add(fragment)
      collector.add({
        line: () => lineOf(starts, match.index),
        detail: line => `第 ${String(line)} 行链接到本文档未声明的锚点 "#${fragment}"`,
      })
    }
  }
  return lineOrderedBatch(collector)
}

/**
 * A collector's batch with its drafts in text order.
 *
 * The anchor and forbidden-word checks report matches in whatever order their
 * scans produce, which is not text order across several patterns; the
 * placeholder check keeps its own order so unfenced findings stay ahead of
 * fenced ones.
 * @param collector - the check's collector.
 * @returns the kept drafts sorted by line, and what the display cap dropped.
 */
function lineOrderedBatch(collector: DraftCollector): DraftBatch {
  const batch = collector.batch()
  return { ...batch, drafts: [...batch.drafts].sort((left, right) => left.line - right.line) }
}

/**
 * Headings whose section holds no content before the next heading.
 *
 * An H1 is the document title, and a document conventionally writes it directly
 * above its first section heading; the content under that deeper heading is the
 * H1's own section, so the pair is not an empty section. An H1 with no heading
 * after it, and one followed by another H1, still are empty sections, and a
 * deeper heading keeps the rule it always had.
 *
 * The body is read the way the document's language says: an HTML document
 * removes its markup, while a Markdown document keeps text that only looks like
 * markup, such as an autolink, so a link-only section is not reported empty.
 * @param text - the document text.
 * @param starts - the line-start indices of the text.
 * @param headings - the headings to test.
 * @param format - the document's format, which decides how much markup the body scan removes.
 * @param limit - drafts kept before the rest are summarized into one line.
 * @returns the drafts and what the display cap dropped.
 */
function emptySectionDrafts(
  text: string, starts: readonly number[], headings: readonly HeadingSpan[],
  format: DocumentTextCheckOptions['format'], limit: number,
): DraftBatch {
  const collector = draftCollector(limit, 'warn')
  for (const [index, heading] of headings.entries()) {
    const next = headings[index + 1]
    if (heading.level === 1 && next !== undefined && next.level > 1) continue
    const body = text.slice(heading.end, next?.start ?? text.length)
    let hasContent: boolean
    if (format === 'docx') hasContent = body.trim() !== ''
    else hasContent = visibleText(body, format === 'html' ? 'html' : 'markdown').trim() !== ''
    if (hasContent) continue
    collector.add({
      line: () => lineOf(starts, heading.start),
      detail: line => `第 ${String(line)} 行的标题 ${JSON.stringify(heading.text)} 下没有任何内容`,
    })
  }
  return collector.batch()
}

/**
 * Occurrences of the style's forbidden words in visible text and quoted markup,
 * at the severity the style declares.
 */
function antiPatternDrafts(
  gate: GateProjection, starts: readonly number[], patterns: readonly AntiPattern[], limit: number,
): DraftBatch {
  const collector = draftCollector(limit, 'warn')
  for (const pattern of patterns) {
    for (const match of gateMatches(gate, literal(pattern.word))) {
      const quotedHit = match.quoted
      collector.add({
        line: () => lineOf(starts, match.offset),
        level: pattern.severity === 'block' && !quotedHit ? 'block' : 'warn',
        detail: line => quotedHit
          ? `第 ${String(line)} 行引用文本中出现样式禁用词 ${JSON.stringify(pattern.word)}（不影响判定）`
          : `第 ${String(line)} 行出现样式禁用词 ${JSON.stringify(pattern.word)}，建议改用 ${JSON.stringify(pattern.replace)}`,
      })
    }
  }
  return lineOrderedBatch(collector)
}

/**
 * The declared character budget against the body text's non-whitespace
 * character count. An HTML document is measured after {@link visibleText}, so
 * its markup, stylesheet, and script never inflate the count.
 */
function budgetDrafts(
  text: string, charBudget: number, tolerance: number, format: DocumentTextCheckOptions['format'],
): DraftBatch {
  const actual = (format === 'html' ? visibleText(text, 'html') : text).replace(/\s/gu, '').length
  const minimum = Math.floor(charBudget * (1 - tolerance))
  const maximum = Math.ceil(charBudget * (1 + tolerance))
  if (actual >= minimum && actual <= maximum) return { drafts: [], dropped: 0, droppedBlock: false }
  return {
    drafts: [{
      detail: `全文 ${String(actual)} 字，${actual < minimum ? '低于' : '超出'}声明的 ${String(charBudget)} 字预算（允许 ${String(minimum)}–${String(maximum)} 字）`,
      line: 0,
    }],
    dropped: 0,
    droppedBlock: false,
  }
}

/**
 * Run every deterministic check over one document's text.
 * @param text - the document text: a rendered Markdown or HTML file, or the text projected out of a DOCX package.
 * @param options - the style whose forbidden words are enforced, the declared
 * character budget, and the format when it changes how the text is measured.
 * @returns the findings in check order, empty for a document that passes every check.
 */
export function checkDocumentText(text: string, options: DocumentTextCheckOptions = {}): DocumentCheckFinding[] {
  const starts = lineStarts(text)
  const format = options.format ?? 'markdown'
  const fences = format === 'docx' ? [] : fenceRanges(text)
  const codeRanges = format === 'markdown'
    ? [...fences, ...inlineCodeRanges(text)].sort((left, right) => left.start - right.start)
    : []
  const tokens = format === 'docx' ? [] : tokenizeHtml(text, codeRanges, format === 'markdown')
  const ranges: HtmlRanges = format === 'docx'
    ? { quoted: [], nonText: [], markup: [] }
    : htmlRanges(tokens, text.length)
  let quotedForHeadings: readonly TextRange[] = []
  if (format === 'html') quotedForHeadings = ranges.quoted
  else if (format === 'markdown') quotedForHeadings = codeRanges
  const gate = buildGateProjection(text, format, tokens, ranges, codeRanges)
  const headings = headingSpans(text, fences, quotedForHeadings, format, options.docxHeadings)
  const findings: DocumentCheckFinding[] = []
  const maxFindings = options.maxFindingsPerCheck ?? DEFAULT_MAX_FINDINGS_PER_CHECK
  report(findings, 'placeholder', 'block', placeholderDrafts(gate, starts, maxFindings))
  if (format !== 'docx') {
    report(findings, 'broken_anchor', 'warn', anchorDrafts(text, starts, fences, headings, maxFindings))
  }
  report(findings, 'empty_section', 'warn', emptySectionDrafts(text, starts, headings, format, maxFindings))
  report(
    findings, 'anti_pattern', 'warn',
    antiPatternDrafts(gate, starts, options.style?.sections.antiPatterns ?? [], maxFindings),
  )
  if (options.charBudget !== undefined) {
    report(
      findings, 'length_budget', 'warn',
      budgetDrafts(text, options.charBudget, options.lengthTolerance ?? DEFAULT_LENGTH_TOLERANCE, format),
    )
  }
  return findings
}
