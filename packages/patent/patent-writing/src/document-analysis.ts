/**
 * Deterministic plain-text document analysis for sections, claims, and numbering.
 * @module @deepseek-ai/dsh-patent-writing/document-analysis
 */

import type {
  DocumentAnalysis,
  DocumentClaim,
  DocumentNumberIssue,
  DocumentSection,
  DocumentSectionKind,
} from './types.ts'

interface LineRange {
  start: number
  end: number
  text: string
}

interface HeadingMatch {
  kind: DocumentSectionKind
  heading: string
  level: number
}

const HEADING_KINDS = new Map<string, { kind: DocumentSectionKind; level: number }>([
  ['权利要求书', { kind: 'claims', level: 1 }],
  ['说明书摘要', { kind: 'abstract', level: 1 }],
  ['摘要', { kind: 'abstract', level: 1 }],
  ['说明书附图', { kind: 'drawings', level: 1 }],
  ['说明书', { kind: 'description', level: 1 }],
  ['技术领域', { kind: 'description', level: 2 }],
  ['背景技术', { kind: 'description', level: 2 }],
  ['发明内容', { kind: 'description', level: 2 }],
  ['附图说明', { kind: 'description', level: 2 }],
  ['具体实施方式', { kind: 'description', level: 2 }],
  ['实施例', { kind: 'description', level: 2 }],
])

function linesOf(content: string): LineRange[] {
  const lines: LineRange[] = []
  let offset = 0
  while (offset < content.length) {
    const newline = content.indexOf('\n', offset)
    const rawEnd = newline < 0 ? content.length : newline
    const end = newline < 0 ? content.length : newline + 1
    lines.push({
      start: offset,
      end,
      text: content.slice(offset, rawEnd).replace(/\r$/u, ''),
    })
    offset = end
  }
  return lines
}

function headingOf(line: string): HeadingMatch | undefined {
  let normalized = line.trim()
  normalized = normalized.replace(/^#{1,6}\s*/u, '')
  normalized = normalized.replace(/^[一二三四五六七八九十]+[、.．]\s*/u, '')
  normalized = normalized.replace(/[：:]\s*$/u, '')
  const match = HEADING_KINDS.get(normalized)
  return match === undefined ? undefined : { ...match, heading: normalized }
}

function sectionsOf(content: string, lines: readonly LineRange[]): DocumentSection[] {
  const sections: DocumentSection[] = []
  let start = 0
  let current: HeadingMatch | undefined
  const push = (end: number): void => {
    if (end <= start) return
    sections.push({
      kind: current?.kind ?? 'other',
      ...(current === undefined ? {} : { heading: current.heading, level: current.level }),
      start,
      end,
      text: content.slice(start, end),
    })
  }
  for (const line of lines) {
    const heading = headingOf(line.text)
    if (heading === undefined) continue
    push(line.start)
    start = line.start
    current = heading
  }
  push(content.length)
  return sections
}

// Callers pass digits captured by the reference/heading patterns; Number('')
// is zero, which the positive helper rejects and the heading helper only sees
// after the heading regex has matched digits. Full-width digits are normalized
// first so `１` and `1` parse to the same number.
function parseSafeClaimNumber(text: string): number | undefined {
  const value = Number(text.normalize('NFKC'))
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function parseClaimHeadingNumber(text: string): number | undefined {
  const value = Number(text.normalize('NFKC'))
  return Number.isSafeInteger(value) ? value : undefined
}

const REFERENCE_EXPRESSION = /权利要求\s*([0-9０-９]+(?:\s*(?:至|到|-|~|～|或者|或|、|和|及)\s*[0-9０-９]+)*)/gu
const LIST_SEPARATOR = /\s*(?:或者|或|、|和|及)\s*/u
const RANGE_VALUE = /^([0-9０-９]+)\s*(?:至|到|-|~|～)\s*([0-9０-９]+)$/u
const MAX_REFERENCE_RANGE_SPAN = 100

function claimReferences(text: string): number[] {
  const references = new Set<number>()
  for (const match of text.matchAll(REFERENCE_EXPRESSION)) {
    const expression = match[1] as string
    for (const part of expression.split(LIST_SEPARATOR)) {
      const range = RANGE_VALUE.exec(part)
      if (range === null) {
        const value = parseSafeClaimNumber(part)
        if (value !== undefined) references.add(value)
        continue
      }
      const from = parseSafeClaimNumber(range[1] as string)
      const to = parseSafeClaimNumber(range[2] as string)
      if (from !== undefined && to !== undefined && from <= to) {
        const span = to - from
        if (span < MAX_REFERENCE_RANGE_SPAN) {
          for (let offset = 0; offset <= span; offset += 1) references.add(from + offset)
        }
      }
    }
  }
  return [...references].sort((left, right) => left - right)
}

function claimsOf(content: string, sections: readonly DocumentSection[], lines: readonly LineRange[]): DocumentClaim[] {
  const claims: DocumentClaim[] = []
  const claimPattern = /^\s*([0-9０-９]+)\s*[.、．]\s*/u
  let claimSections: readonly DocumentSection[] = []
  if (sections.some(section => section.kind === 'claims')) {
    claimSections = sections.filter(section => section.kind === 'claims')
  } else if (sections.every(section => section.kind === 'other')) {
    claimSections = sections
  }
  for (const section of claimSections) {
    const sectionLines = lines.filter(line => line.start >= section.start && line.start < section.end)
    let open: { number: number; start: number } | undefined
    const close = (end: number): void => {
      if (open === undefined) return
      const text = content.slice(open.start, end).trim()
      const references = claimReferences(text)
      claims.push({
        number: open.number,
        start: open.start,
        end,
        text,
        type: references.length === 0 ? 'independent' : 'dependent',
        references,
      })
      open = undefined
    }
    for (const line of sectionLines) {
      const match = claimPattern.exec(line.text)
      if (match === null) continue
      close(line.start)
      const number = parseClaimHeadingNumber(match[1] as string)
      if (number === undefined) continue
      open = { number, start: line.start }
    }
    close(section.end)
  }
  return claims
}

function sequenceIssues(
  numbers: readonly { value: number; offset: number; raw: string }[],
  target: 'claim' | 'paragraph',
): DocumentNumberIssue[] {
  const issues: DocumentNumberIssue[] = []
  const seen = new Set<number>()
  let previous: number | undefined
  for (const item of numbers) {
    if (seen.has(item.value)) {
      issues.push({
        kind: 'duplicate',
        target,
        value: item.raw,
        offset: item.offset,
        message: `Duplicate ${target} number ${item.value}`,
      })
      previous = item.value
      continue
    }
    seen.add(item.value)
    if (item.value <= 0) {
      issues.push({
        kind: 'malformed',
        target,
        value: item.raw,
        offset: item.offset,
        message: `Invalid ${target} number ${item.value}`,
      })
    } else if (previous === undefined) {
      if (item.value !== 1) {
        issues.push({
          kind: 'gap',
          target,
          value: item.raw,
          offset: item.offset,
          message: `Missing ${target} number(s) 1-${item.value - 1}`,
        })
      }
    } else if (item.value === previous + 1) {
      // Sequential numbering.
    } else if (item.value < previous + 1) {
      issues.push({
        kind: 'out-of-order',
        target,
        value: item.raw,
        offset: item.offset,
        message: `${target} number ${item.value} is out of order after ${previous}`,
      })
    } else {
      issues.push({
        kind: 'gap',
        target,
        value: item.raw,
        offset: item.offset,
        message: `Missing ${target} number(s) ${previous + 1}-${item.value - 1}`,
      })
    }
    previous = item.value
  }
  return issues
}

/**
 * Analyze plain text without changing or dropping any source content.
 * Section spans partition the full input; unrecognized text stays in `other` sections.
 * @param content - UTF-8 document text.
 * @returns Sections, claims, and claim/paragraph numbering issues with source offsets.
 */
export function analyzeDocumentText(content: string): DocumentAnalysis {
  const lines = linesOf(content)
  const sections = sectionsOf(content, lines)
  const claims = claimsOf(content, sections, lines)
  const numberingIssues: DocumentNumberIssue[] = []
  numberingIssues.push(...sequenceIssues(
    claims.map(claim => ({ value: claim.number, offset: claim.start, raw: String(claim.number) })),
    'claim',
  ))
  const paragraphs: { value: number; offset: number; raw: string }[] = []
  const paragraphPattern = /^\s*[\[［]([0-9０-９]+)[\]］]/u
  for (const line of lines) {
    const match = paragraphPattern.exec(line.text)
    if (match === null) continue
    const digits = (match[1] as string).normalize('NFKC')
    const raw = `[${digits}]`
    const value = Number(digits)
    if (digits.length !== 4) {
      numberingIssues.push({
        kind: 'malformed',
        target: 'paragraph',
        value: raw,
        offset: line.start,
        message: `Paragraph marker ${raw} must use four digits`,
      })
    }
    paragraphs.push({ value, offset: line.start, raw })
  }
  numberingIssues.push(...sequenceIssues(paragraphs, 'paragraph'))
  numberingIssues.sort((left, right) => left.offset - right.offset)
  return { sections, claims, numberingIssues }
}
