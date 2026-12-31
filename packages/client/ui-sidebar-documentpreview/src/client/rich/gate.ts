/** Fail-closed eligibility gates for Rich Markdown editing: byte caps and unsupported syntax. */

/** Syntax families the MVP schema cannot round-trip losslessly. */
export type RichSyntaxReason = 'html-or-jsx' | 'footnotes' | 'reference-links'

/** Result of the size gates. */
export type RichSizeGate =
  | { readonly kind: 'ok' }
  | { readonly kind: 'soft-size'; readonly limit: number }
  | { readonly kind: 'hard-size'; readonly limit: number }

/** Result of the complete initial-or-save gate. */
export type RichGateResult =
  | { readonly kind: 'ok' }
  | { readonly kind: 'soft-size'; readonly limit: number }
  | { readonly kind: 'hard-size'; readonly limit: number }
  | { readonly kind: 'unsupported'; readonly reason: RichSyntaxReason }

/** Size gate thresholds; configured on the Host and synced to the Client. */
export interface RichSizeLimits {
  /** Soft cap above which opening requires an explicit override. */
  readonly maxBytes: number
  /** Hard cap that never opens in the rich editor. */
  readonly maxOverrideBytes: number
}

/** Raw HTML/JSX tag or comment shape. */
const HTML_TAG = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>/u

/** Footnote definition line. */
const FOOTNOTE_DEFINITION = /^\[\^[^\]]+\]:\s+/mu

/** Reference-style link definition line. */
const REFERENCE_DEFINITION = /^\[[^\]]+\]:\s+\S+/mu

/**
 * Evaluate the soft and hard byte caps for one document.
 * @param byteLength - exact UTF-8 byte length.
 * @param limits - configured caps.
 * @param sizeOverride - whether the user explicitly overrode the soft cap for this tab.
 * @returns ok, soft-size, or hard-size.
 */
export function checkRichSize(byteLength: number, limits: RichSizeLimits, sizeOverride: boolean): RichSizeGate {
  if (byteLength > limits.maxOverrideBytes) return { kind: 'hard-size', limit: limits.maxOverrideBytes }
  if (byteLength > limits.maxBytes && !sizeOverride) return { kind: 'soft-size', limit: limits.maxBytes }
  return { kind: 'ok' }
}

/**
 * Detect Markdown syntax that the minimal schema cannot preserve.
 * Fenced code (including fences inside blockquotes or list items), indented
 * code blocks, and inline code are ignored so examples never trigger the gate.
 * @param body - Markdown body text (BOM and frontmatter already removed).
 * @returns the first unsupported syntax family, or null when editable.
 */
export function checkRichSyntax(body: string): RichSyntaxReason | null {
  const content = stripMarkdownCode(body)
  if (FOOTNOTE_DEFINITION.test(content)) return 'footnotes'
  if (REFERENCE_DEFINITION.test(content)) return 'reference-links'
  if (hasRawHtml(content)) return 'html-or-jsx'
  return null
}

/**
 * Run the size and syntax gates together.
 * @param byteLength - exact document byte length.
 * @param body - Markdown body text.
 * @param limits - configured size caps.
 * @param sizeOverride - whether the soft cap is overridden for this tab.
 * @returns the gate verdict.
 */
export function checkRichGate(
  byteLength: number,
  body: string,
  limits: RichSizeLimits,
  sizeOverride: boolean,
): RichGateResult {
  const size = checkRichSize(byteLength, limits, sizeOverride)
  if (size.kind !== 'ok') return size
  const syntax = checkRichSyntax(body)
  return syntax === null ? { kind: 'ok' } : { kind: 'unsupported', reason: syntax }
}

/** Whether raw HTML, JSX fragments, MDX expressions, or comments remain outside code. */
function hasRawHtml(content: string): boolean {
  if (content.includes('<!--')) return true
  if (/<\/?>/u.test(content) || /\{[^{}\n]*\}/u.test(content)) return true
  return new RegExp(HTML_TAG.source, 'gu').test(content)
}

/** Strip blockquote and list-marker container prefixes so fences inside them are still found. */
function stripContainerPrefix(line: string): string {
  let rest = line
  for (;;) {
    const quote = /^ {0,3}> ?/u.exec(rest)
    if (quote !== null) {
      rest = rest.slice(quote[0].length)
      continue
    }
    const list = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+/u.exec(rest)
    if (list !== null) {
      rest = rest.slice(list[0].length)
      continue
    }
    return rest
  }
}

/** Width of leading indentation, counting a tab as four columns. */
function indentWidth(line: string): number {
  let width = 0
  for (const char of line) {
    if (char === ' ') width += 1
    else if (char === '\t') width += 4
    else break
  }
  return width
}

/** Blank fenced and indented code blocks plus inline code spans so their contents cannot trip syntax gates. */
function stripMarkdownCode(content: string): string {
  const lines = content.split('\n')
  let fence: { readonly char: string; readonly length: number } | undefined
  let indented = false
  let previousBlank = true
  const kept: string[] = []
  for (const line of lines) {
    const trimmed = line.replace(/\r$/u, '')
    const rest = stripContainerPrefix(trimmed)
    const blankLine = rest.trim() === ''
    const match = /^ {0,3}(`{3,}|~{3,})/u.exec(rest)
    if (fence !== undefined) {
      if (match !== null) {
        const marker = match[1] as string
        if (marker.charAt(0) === fence.char && marker.length >= fence.length && rest.slice(match[0].length).trim() === '') {
          fence = undefined
        }
      }
      kept.push('')
      previousBlank = true
      indented = false
      continue
    }
    if (match !== null) {
      const marker = match[1] as string
      fence = { char: marker.charAt(0), length: marker.length }
      kept.push('')
      previousBlank = true
      indented = false
      continue
    }
    if (blankLine) {
      kept.push('')
      previousBlank = true
      continue
    }
    if (indentWidth(rest) >= 4 && (indented || previousBlank)) {
      indented = true
      previousBlank = false
      kept.push('')
      continue
    }
    indented = false
    previousBlank = false
    kept.push(stripInlineCode(trimmed))
  }
  return kept.join('\n')
}

/** Blank inline code spans, matching simple single-backtick spans. */
function stripInlineCode(line: string): string {
  if (!line.includes('`')) return line
  return line.replace(/`+[^`]*`+/gu, '')
}
