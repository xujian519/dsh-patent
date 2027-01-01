/**
 * Deterministic plain-text document analysis for sections, claims, and numbering.
 * @module @deepseek-ai/dsh-patent-writing/document-analysis
 */

import { matchClaimHeading, parseClaimHeadingNumber, parseClaimReferenceRange } from '@deepseek-ai/dsh-patent-core'
import type {
  DocumentAnalysis,
  DocumentClaim,
  DocumentNumberIssue,
  DocumentReferenceIssue,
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

const REFERENCE_EXPRESSION = /权利要求\s*([0-9０-９]+(?:\s*(?:至|到|-|－|—|–|~|～|或者|或|、|和|及)\s*[0-9０-９]+)*)/gu
const LIST_SEPARATOR = /\s*(?:或者|或|、|和|及)\s*/gu
const MAX_REFERENCE_RANGE_SPAN = 100
const DEPENDENT_LANGUAGE =
  /^\s*(?:(?:根据|依据|如|按照|依|同)\s*(?:(?:前述|上述|在前|前面|以上)(?:的)?\s*)?权利要求|权利要求\s*(?:[0-9０-９]|(?:中\s*)?(?:任(?:意|何)?一(?:项|权利要求)|之一)))/u

/** One parsed reference target with the source fragment that produced it. */
type ReferenceTarget = {
  offset: number
  raw: string
  number: number
}

type ReferenceScan = {
  references: number[]
  issues: Array<Omit<DocumentReferenceIssue, 'claimNumber'>>
  targets: ReferenceTarget[]
  dependent: boolean
}

/** 升序去重后的编号列表；传入 Set 时先去重。 */
function sortedNumbers(values: Iterable<number>): number[] {
  return [...values].sort((left, right) => left - right)
}

function scanClaimReferences(text: string, bodyStart: number): ReferenceScan {
  const references = new Set<number>()
  const issues: Array<Omit<DocumentReferenceIssue, 'claimNumber'>> = []
  const targets: ReferenceTarget[] = []
  const body = text.slice(bodyStart)
  for (const match of text.matchAll(REFERENCE_EXPRESSION)) {
    const expression = match[1] as string
    const expressionOffset = match.index + match[0].length - expression.length
    const tokens: Array<{ raw: string; offset: number }> = []
    let cursor = 0
    for (const separator of expression.matchAll(LIST_SEPARATOR)) {
      tokens.push({ raw: expression.slice(cursor, separator.index), offset: expressionOffset + cursor })
      cursor = separator.index + separator[0].length
    }
    tokens.push({ raw: expression.slice(cursor), offset: expressionOffset + cursor })
    for (const token of tokens) {
      const tokenValues = new Set<number>()
      const add = (value: number): void => {
        tokenValues.add(value)
        references.add(value)
        targets.push({ offset: token.offset, raw: token.raw, number: value })
      }
      const range = parseClaimReferenceRange(token.raw)
      if (range.kind !== 'not-range') {
        if (range.kind === 'invalid') {
          for (const value of range.numbers) add(value)
          issues.push({
            kind: 'unresolved-reference',
            offset: token.offset,
            raw: token.raw,
            references: sortedNumbers(tokenValues),
            message: `Unresolved claim reference range ${token.raw}`,
          })
          continue
        }
        if (range.descending) {
          add(range.from)
          add(range.to)
          issues.push({
            kind: 'reversed-range',
            offset: token.offset,
            raw: token.raw,
            references: sortedNumbers(tokenValues),
            message: `Claim reference range ${token.raw} is descending`,
          })
          continue
        }
        const span = range.to - range.from
        if (span >= MAX_REFERENCE_RANGE_SPAN) {
          add(range.from)
          add(range.to)
          issues.push({
            kind: 'range-too-wide',
            offset: token.offset,
            raw: token.raw,
            references: sortedNumbers(tokenValues),
            message: `Claim reference range ${token.raw} spans ${span + 1} claims (limit ${MAX_REFERENCE_RANGE_SPAN})`,
          })
          continue
        }
        for (let value = range.from; value <= range.to; value += 1) add(value)
        continue
      }
      const value = parseSafeClaimNumber(token.raw)
      if (value === undefined) {
        issues.push({
          kind: 'unresolved-reference',
          offset: token.offset,
          raw: token.raw,
          references: [],
          message: `Unresolved claim reference ${token.raw}`,
        })
        continue
      }
      add(value)
    }
  }
  const dependent = DEPENDENT_LANGUAGE.exec(body)
  if (dependent !== null && references.size === 0 && issues.length === 0) {
    issues.push({
      kind: 'unresolved-reference',
      offset: bodyStart + dependent.index,
      raw: dependent[0],
      references: [],
      message: `Dependent claim reference "${dependent[0]}" contains no resolvable claim numbers`,
    })
  }
  return {
    references: sortedNumbers(references),
    issues,
    targets,
    dependent: dependent !== null,
  }
}

function claimsOf(content: string, sections: readonly DocumentSection[], lines: readonly LineRange[]): {
  claims: DocumentClaim[]
  referenceIssues: DocumentReferenceIssue[]
} {
  const built: Array<{
    claim: DocumentClaim
    issues: DocumentReferenceIssue[]
    targets: ReferenceTarget[]
  }> = []
  let claimSections: readonly DocumentSection[] = []
  if (sections.some(section => section.kind === 'claims')) {
    claimSections = sections.filter(section => section.kind === 'claims')
  } else if (sections.every(section => section.kind === 'other')) {
    claimSections = sections
  }
  for (const section of claimSections) {
    const sectionLines = lines.filter(line => line.start >= section.start && line.start < section.end)
    let open: { number: number; start: number; bodyStart: number } | undefined
    const close = (end: number): void => {
      if (open === undefined) return
      const claimNumber = open.number
      const rawText = content.slice(open.start, end)
      const text = rawText.trim()
      const baseOffset = open.start + rawText.length - rawText.trimStart().length
      const scan = scanClaimReferences(text, open.bodyStart - baseOffset)
      built.push({
        claim: {
          number: claimNumber,
          start: open.start,
          end,
          text,
          type: scan.dependent ? 'dependent' : 'independent',
          references: scan.references,
        },
        issues: scan.issues.map(issue => ({
          ...issue,
          claimNumber,
          offset: baseOffset + issue.offset,
        })),
        targets: scan.targets.map(target => ({ ...target, offset: baseOffset + target.offset })),
      })
      open = undefined
    }
    for (const line of sectionLines) {
      const heading = matchClaimHeading(line.text)
      if (heading === undefined) continue
      close(line.start)
      const number = parseClaimHeadingNumber(heading.digits)
      if (number === undefined) continue
      open = { number, start: line.start, bodyStart: line.start + heading.bodyStart }
    }
    close(section.end)
  }
  const claimNumbers = new Set(built.map(entry => entry.claim.number))
  const referenceIssues: DocumentReferenceIssue[] = []
  for (const entry of built) {
    referenceIssues.push(...entry.issues)
    const groups = new Map<string, { offset: number; raw: string; numbers: number[] }>()
    for (const target of entry.targets) {
      const key = `${target.offset}|${target.raw}`
      const group = groups.get(key) ?? { offset: target.offset, raw: target.raw, numbers: [] }
      group.numbers.push(target.number)
      groups.set(key, group)
    }
    for (const group of groups.values()) {
      const numbers = [...new Set(group.numbers)].sort((left, right) => left - right)
      const self = numbers.filter(value => value === entry.claim.number)
      const missing = numbers.filter(value => value !== entry.claim.number && !claimNumbers.has(value))
      const later = numbers.filter(
        value => value !== entry.claim.number && claimNumbers.has(value) && value > entry.claim.number,
      )
      const pushGroup = (values: number[], message: string): void => {
        referenceIssues.push({
          kind: 'unresolved-reference',
          claimNumber: entry.claim.number,
          offset: group.offset,
          raw: group.raw,
          references: values,
          message,
        })
      }
      if (self.length > 0) pushGroup(self, `Claim ${entry.claim.number} references itself`)
      if (missing.length > 0) {
        pushGroup(
          missing,
          missing.length === 1
            ? `Claim ${entry.claim.number} references missing claim ${missing[0] as number}`
            : `Claim ${entry.claim.number} references missing claims ${missing.join('、')}`,
        )
      }
      if (later.length > 0) {
        pushGroup(
          later,
          later.length === 1
            ? `Claim ${entry.claim.number} references later claim ${later[0] as number}`
            : `Claim ${entry.claim.number} references later claims ${later.join('、')}`,
        )
      }
    }
  }
  referenceIssues.sort((left, right) => left.offset - right.offset)
  return { claims: built.map(entry => entry.claim), referenceIssues }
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
  const { claims, referenceIssues } = claimsOf(content, sections, lines)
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
  return { sections, claims, numberingIssues, referenceIssues }
}
