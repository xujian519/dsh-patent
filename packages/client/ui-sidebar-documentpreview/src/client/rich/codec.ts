/**
 * Byte-faithful Markdown document codec: fatal UTF-8 decoding, BOM and
 * frontmatter facts, and per-line EOL preservation outside edited lines.
 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/** UTF-8 BOM bytes stripped from the decoded text. */
const BOM_BYTES = [0xef, 0xbb, 0xbf] as const

/** Leading frontmatter block, matching `markdown/frontmatter.ts` syntax rules. */
const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/u

/** One source line with the exact line terminator that followed it. */
export interface MarkdownLine {
  readonly text: string
  readonly eol: '\r\n' | '\n' | ''
}

/** Decoded facts of one Markdown document's original bytes. */
export interface DecodedMarkdown {
  readonly bytes: Uint8Array<ArrayBuffer>
  readonly hasBom: boolean
  /** Raw frontmatter text including delimiters, or undefined when absent. */
  readonly frontmatter: string | undefined
  /** Markdown body after the BOM and frontmatter, with original EOLs. */
  readonly body: string
  /** Dominant line ending used for newly inserted lines. */
  readonly dominantEol: '\r\n' | '\n'
  /** Whether the original body ended with a line terminator. */
  readonly trailingNewline: boolean
  /** Original body lines with their individual terminators. */
  readonly lines: readonly MarkdownLine[]
}

/** Raised when bytes cannot be edited as Markdown text. */
export type MarkdownCodecFailure = 'invalid-utf8' | 'nul-byte'

/** Typed codec refusal that carries a stable reason code. */
export class MarkdownCodecError extends HarnessError {
  /** Stable refusal reason code. */
  declare readonly code: MarkdownCodecFailure

  /**
   * @param code - why the input bytes are not editable Markdown text.
   * @param message - diagnostic text.
   */
  constructor(code: MarkdownCodecFailure, message: string) {
    super(message, code)
  }
}

/**
 * Transfer one decoded byte array into a plain ArrayBuffer-backed view.
 * @param bytes - decoded bytes.
 * @returns a copy backed by a non-shared ArrayBuffer.
 */
export function ownBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

/**
 * Split text into lines while retaining each line's exact terminator.
 * @param text - source text; lone `\r` is content, not a terminator.
 * @returns lines with `\r\n`, `\n`, or an empty terminator for the final line.
 */
export function splitLines(text: string): MarkdownLine[] {
  const lines: MarkdownLine[] = []
  let start = 0
  while (start < text.length) {
    const newline = text.indexOf('\n', start)
    if (newline === -1) {
      lines.push({ text: text.slice(start), eol: '' })
      break
    }
    if (newline > start && text[newline - 1] === '\r') {
      lines.push({ text: text.slice(start, newline - 1), eol: '\r\n' })
    } else {
      lines.push({ text: text.slice(start, newline), eol: '\n' })
    }
    start = newline + 1
  }
  return lines
}

/**
 * Normalize CRLF to LF without touching lone carriage returns.
 * @param text - source text.
 * @returns text with `\r\n` replaced by `\n`.
 */
export function toLf(text: string): string {
  return text.includes('\r\n') ? text.replace(/\r\n/g, '\n') : text
}

/**
 * Decode original bytes into Markdown text facts using fatal UTF-8 decoding.
 * @param bytes - original file bytes.
 * @returns the decoded facts; BOM is stripped from body and frontmatter.
 * @throws MarkdownCodecError for invalid UTF-8 or NUL bytes.
 */
export function decodeMarkdown(bytes: Uint8Array): DecodedMarkdown {
  const hasBom = bytes.length >= 3
    && bytes[0] === BOM_BYTES[0] && bytes[1] === BOM_BYTES[1] && bytes[2] === BOM_BYTES[2]
  const payload = hasBom ? bytes.subarray(3) : bytes
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(payload)
  } catch {
    throw new MarkdownCodecError('invalid-utf8', 'invalid UTF-8 text')
  }
  if (text.includes('\0')) {
    throw new MarkdownCodecError('nul-byte', 'Markdown documents with NUL bytes cannot be edited')
  }
  const match = FRONTMATTER.exec(text)
  const frontmatter = match === null ? undefined : match[0]
  const body = match === null ? text : text.slice(match[0].length)
  const lines = splitLines(body)
  const crlf = body.split('\r\n').length - 1
  const lf = body.split('\n').length - 1 - crlf
  const dominantEol = crlf > lf ? '\r\n' : '\n'
  return {
    bytes: ownBytes(bytes),
    hasBom,
    frontmatter,
    body,
    dominantEol,
    trailingNewline: body.endsWith('\n'),
    lines,
  }
}

/**
 * Reassemble bytes from the preserved prefix (BOM and frontmatter) and an
 * edited body already carrying its final line endings.
 * @param document - original decoded document facts.
 * @param body - new body text, with final EOLs applied.
 * @returns exact bytes to write.
 */
export function composeMarkdownBytes(document: DecodedMarkdown, body: string): Uint8Array<ArrayBuffer> {
  const text = `${document.frontmatter ?? ''}${body}`
  const encoded = new TextEncoder().encode(text)
  if (!document.hasBom) return ownBytes(encoded)
  const out = new Uint8Array(encoded.byteLength + 3)
  out.set(BOM_BYTES)
  out.set(encoded, 3)
  return out
}

/**
 * Reapply original per-line terminators to unchanged lines and dominant EOLs
 * to new lines, preserving whether the body ended with a newline.
 * @param mergedLf - merged body in LF form.
 * @param document - original document facts.
 * @returns body with mixed original line endings preserved.
 */
export function restoreOriginalLineEndings(mergedLf: string, document: DecodedMarkdown): string {
  const endsWithNewline = mergedLf.endsWith('\n')
  let mergedLines: string[]
  if (mergedLf === '') mergedLines = []
  else {
    const body = endsWithNewline ? mergedLf.slice(0, -1) : mergedLf
    mergedLines = body.split('\n')
  }
  if (mergedLines.length === 0) return ''
  const originalCounts = new Map<string, number[]>()
  document.lines.forEach((line, index) => {
    const indices = originalCounts.get(line.text)
    if (indices === undefined) originalCounts.set(line.text, [index])
    else indices.push(index)
  })
  // Matching identical original lines from the top preserves their exact
  // terminators where the merge left them in order; repeated lines fall back
  // to dominant EOL once their occurrence is consumed.
  let out = ''
  for (let index = 0; index < mergedLines.length; index += 1) {
    const text = mergedLines[index] as string
    const originalIndex = originalCounts.get(text)?.shift()
    const original = originalIndex === undefined ? undefined : document.lines[originalIndex]
    const isLast = index === mergedLines.length - 1
    let eol: string
    if (isLast && !document.trailingNewline) eol = ''
    else if (original !== undefined && original.eol !== '') eol = original.eol
    else eol = document.dominantEol
    out += `${text}${eol}`
  }
  return out
}

/**
 * Convert CRLF body text to LF for line merging while keeping line count.
 * @param document - decoded original document.
 * @returns body in LF form.
 */
export function originalBodyLf(document: DecodedMarkdown): string {
  return document.lines.map(line => line.text).join('\n') + (document.trailingNewline ? '\n' : '')
}
