/**
 * Visible-text extraction for `w:altChunk` parts. HTML drops comments, script,
 * style, head, and template content, decodes entities, and keeps block
 * boundaries; RTF honors groups, ignorable destinations, escapes, and Unicode
 * control words; plain text splits lines. Nothing here executes or fetches
 * content.
 */

/** Named HTML entities resolved in addition to numeric character references. */
const HTML_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
])

/** HTML tags whose opening or closing separates visible lines. */
const BLOCK_TAGS = new Set([
  'p', 'div', 'br', 'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'table', 'section', 'article', 'header', 'footer', 'ul', 'ol', 'blockquote', 'pre',
])

/** HTML elements whose contents never count as visible body text. */
const SUPPRESSED_TAGS = new Set(['head', 'title', 'script', 'style', 'template'])

/** RTF control words that open a destination whose text is not visible. */
const RTF_DESTINATIONS = new Set([
  'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'footer', 'headerl',
  'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'fldinst', 'object', 'filetbl',
  'listtable', 'listoverridetable', 'revtbl', 'rsidtbl', 'generator', 'xmlnstbl',
])

/** One group's inherited RTF state. */
interface RtfGroupState {
  skip: boolean
  uc: number
}

/** Shared text decoder for CP1252 `\'hh` RTF escapes. */
const CP1252_DECODER = new TextDecoder('windows-1252')

/**
 * Normalize projected lines: trim each line, collapse inner whitespace, drop empty ones.
 * @param lines - raw lines.
 * @returns non-empty normalized lines.
 */
function normalizeLines(lines: readonly string[]): string[] {
  return lines
    .map(line => line.replace(/\s+/gu, ' ').trim())
    .filter(line => line !== '')
}

/**
 * Resolve HTML character references and the six common named entities.
 * @param text - raw text segment.
 * @returns decoded text.
 */
function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/gu, (entity, body: string) => {
    const named = HTML_ENTITIES.get(body)
    if (named !== undefined) return named
    if (body.startsWith('#')) {
      const code = body.startsWith('#x')
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10)
      if (Number.isFinite(code) && code <= 0x10ffff) return String.fromCodePoint(code)
    }
    return entity
  })
}

/**
 * Extract visible lines from one HTML fragment.
 * @param html - the HTML source.
 * @returns normalized visible lines in document order.
 */
export function htmlVisibleLines(html: string): string[] {
  const lines: string[] = []
  let current = ''
  let cursor = 0
  const flush = (): void => {
    lines.push(current)
    current = ''
  }
  while (cursor < html.length) {
    const tagStart = html.indexOf('<', cursor)
    if (tagStart < 0) {
      current += decodeHtmlEntities(html.slice(cursor))
      break
    }
    current += decodeHtmlEntities(html.slice(cursor, tagStart))
    if (html.startsWith('<!--', tagStart)) {
      const end = html.indexOf('-->', tagStart + 4)
      cursor = end < 0 ? html.length : end + 3
      continue
    }
    const next = html.charAt(tagStart + 1)
    if (!/[a-zA-Z/!?]/u.test(next)) {
      current += '<'
      cursor = tagStart + 1
      continue
    }
    const tagEnd = html.indexOf('>', tagStart + 1)
    if (tagEnd < 0) {
      cursor = html.length
      break
    }
    const body = html.slice(tagStart + 1, tagEnd).trim()
    const closing = body.startsWith('/')
    const name = (body.replace(/^\//u, '').split(/[\s/]/u)[0] as string).toLowerCase()
    if (!closing && SUPPRESSED_TAGS.has(name)) {
      const closePattern = new RegExp(`</${name}\\s*>`, 'iu')
      const match = closePattern.exec(html.slice(tagEnd + 1))
      if (match === null) {
        cursor = html.length
        break
      }
      cursor = tagEnd + 1 + match.index + match[0].length
      flush()
      continue
    }
    if (BLOCK_TAGS.has(name)) flush()
    cursor = tagEnd + 1
  }
  flush()
  return normalizeLines(lines)
}

/**
 * Extract visible lines from one RTF fragment.
 * @param rtf - the RTF source.
 * @returns normalized visible lines in document order.
 */
export function rtfVisibleLines(rtf: string): string[] {
  let output = ''
  const stack: RtfGroupState[] = [{ skip: false, uc: 1 }]
  let fallbackSkip = 0
  let cursor = 0
  const append = (value: string): void => {
    if (fallbackSkip > 0) {
      fallbackSkip -= 1
      return
    }
    if (!(stack[stack.length - 1] as RtfGroupState).skip) output += value
  }
  while (cursor < rtf.length) {
    const char = rtf.charAt(cursor)
    if (char === '{') {
      const state = stack[stack.length - 1] as RtfGroupState
      stack.push({ skip: state.skip, uc: state.uc })
      cursor += 1
      continue
    }
    if (char === '}') {
      if (stack.length > 1) stack.pop()
      cursor += 1
      continue
    }
    if (char === '\r' || char === '\n') {
      cursor += 1
      continue
    }
    if (char !== '\\') {
      append(char)
      cursor += 1
      continue
    }
    const next = rtf.charAt(cursor + 1)
    if (next === '*') {
      ;(stack[stack.length - 1] as RtfGroupState).skip = true
      cursor += 2
      continue
    }
    if (next === "'") {
      const hex = rtf.slice(cursor + 2, cursor + 4)
      if (/^[0-9a-fA-F]{2}$/u.test(hex)) {
        append(CP1252_DECODER.decode(Uint8Array.of(Number.parseInt(hex, 16))))
        cursor += 4
        continue
      }
      cursor += 2
      continue
    }
    if (!/[a-zA-Z]/u.test(next)) {
      if (next === '\\' || next === '{' || next === '}') append(next)
      else if (next === '~') append(' ')
      else if (next === '_') append('‑')
      cursor += 2
      continue
    }
    const match = /^\\([a-zA-Z]+)(-?\d+)? ?/u.exec(rtf.slice(cursor)) as RegExpExecArray
    const word = match[1] as string
    const parameter = match[2]
    cursor += match[0].length
    const state = stack[stack.length - 1] as RtfGroupState
    if (RTF_DESTINATIONS.has(word)) {
      state.skip = true
      continue
    }
    if (word === 'uc' && parameter !== undefined) {
      state.uc = Number(parameter)
      continue
    }
    if (word === 'par' || word === 'line' || word === 'sect' || word === 'page') {
      append('\n')
      continue
    }
    if (word === 'tab') {
      append(' ')
      continue
    }
    if (word === 'u' && parameter !== undefined) {
      const code = Number(parameter)
      append(String.fromCharCode(code < 0 ? code + 65536 : code))
      fallbackSkip = state.uc
    }
  }
  return normalizeLines(output.split('\n'))
}

/**
 * Extract visible lines from one plain-text fragment.
 * @param text - the text source.
 * @returns normalized lines in document order.
 */
export function plainTextLines(text: string): string[] {
  return normalizeLines(text.split(/\r\n?|\n/u))
}
