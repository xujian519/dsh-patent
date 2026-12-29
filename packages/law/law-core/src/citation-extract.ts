/**
 * 引用候选的构造与汇总（领域无关步骤）。
 *
 * 专利域与法律域各自提供法条正则，但「把一个正则匹配构造成候选」「按出现
 * 位置排序、展开续指、按条文身份去重」「报告未识别的引用片段」这三步相同，
 * 收拢在这里，让两个域的 `reference` 模块只保留各自的语法。
 * @module @deepseek-ai/dsh-law-core/citation-extract
 */

import { parseCnNumber } from './cn-number.ts'
import type { ArticleCandidate } from './continuation.ts'
import {
  compactCitation,
  narrowed,
  normalizeCitationText,
  stripBookMarks,
} from './citation-text.ts'
import { ARTICLE_RANGE_LIMIT, malformedCitationTail } from './statute-grammar.ts'

/** The statute-pattern groups one law-article match captures. */
export type StatuteArticleGroups = {
  article?: string
  amendment?: string
  paragraph?: string
  item?: string
  itemParen?: string
  subitem?: string
  subitemParen?: string
  rangeStart?: string
  rangeEnd?: string
  list?: string
}

/** Named groups captured by a statute citation pattern, including the law name. */
export type StatuteGroups = StatuteArticleGroups & {
  law: string
}

/** Split a compressed enumeration into its article-number tokens. */
function splitArticleList(raw: string): string[] {
  return raw.split(/[、，,和及与]/u).map(part => part.trim()).filter(part => part !== '')
}

/** Parse a numeral token as a positive article number. */
function readPositiveNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null
  const parsed = parseCnNumber(raw)
  return parsed === null || parsed < 1 ? null : parsed
}

/**
 * Build the candidates of one statute-pattern match.
 *
 * A single citation yields one candidate; a range or compressed enumeration
 * yields one per article in ascending written order. A malformed range or list
 * yields none, so an invalid endpoint cannot be partially recognized.
 * @param match - the pattern match, which supplies the span and the raw text.
 * @param groups - the match groups the statute pattern captures.
 * @param law - the statute the citation names.
 * @returns the candidates, in text order.
 */
export function readStatuteArticleCandidates<TLaw extends string>(
  match: RegExpExecArray,
  groups: StatuteArticleGroups,
  law: TLaw,
): Array<ArticleCandidate<TLaw>> {
  if (malformedCitationTail(match.input, match.index + match[0].length) !== null) return []
  if (groups.rangeStart !== undefined || groups.rangeEnd !== undefined) {
    const start = readPositiveNumber(groups.rangeStart)
    const end = readPositiveNumber(groups.rangeEnd)
    if (start === null || end === null || start > end || end - start + 1 > ARTICLE_RANGE_LIMIT) return []
    const raw = stripBookMarks(match[0])
    const candidates: Array<ArticleCandidate<TLaw>> = []
    for (let article = start; article <= end; article += 1) {
      candidates.push({
        start: match.index,
        end: match.index + match[0].length,
        reference: { kind: 'law-article', law, article, raw },
      })
    }
    return candidates
  }
  if (groups.list !== undefined) {
    const numbers: number[] = []
    for (const token of splitArticleList(groups.list)) {
      const article = readPositiveNumber(token)
      if (article === null) return []
      numbers.push(article)
    }
    if (numbers.length === 0 || numbers.length > ARTICLE_RANGE_LIMIT) return []
    const raw = stripBookMarks(match[0])
    return numbers.map(article => ({
      start: match.index,
      end: match.index + match[0].length,
      reference: { kind: 'law-article', law, article, raw },
    }))
  }
  const candidate = readStatuteArticleCandidate(match, groups, law)
  return candidate === null ? [] : [candidate]
}

/**
 * Build the candidate of one statute-pattern match.
 * @param match - the pattern match, which supplies the span and the raw text.
 * @param groups - the match groups the statute pattern captures.
 * @param law - the statute the citation names.
 * @returns the candidate, or null when the numeral parser rejects the article, amendment, paragraph, item, or subitem number.
 */
export function readStatuteArticleCandidate<TLaw extends string>(
  match: RegExpExecArray,
  groups: StatuteArticleGroups,
  law: TLaw,
): ArticleCandidate<TLaw> | null {
  if (malformedCitationTail(match.input, match.index + match[0].length) !== null) return null
  const article = parseCnNumber(groups.article ?? '')
  // A number the pattern allows but the numeral parser rejects, e.g. 第十十条
  // or 第十十款. A rejected 款, 项, or 目 rejects the whole citation.
  if (article === null || article < 1) return null
  let amendment: number | undefined
  if (groups.amendment !== undefined) {
    const parsed = parseCnNumber(groups.amendment)
    if (parsed === null || parsed < 1) return null
    amendment = parsed
  }
  const fields = narrowed(
    groups.paragraph,
    groups.itemParen ?? groups.item,
    groups.subitemParen ?? groups.subitem,
  )
  if (fields === null) return null
  return {
    start: match.index,
    end: match.index + match[0].length,
    reference: {
      kind: 'law-article',
      law,
      article,
      ...(amendment === undefined ? {} : { amendment }),
      ...fields,
      raw: stripBookMarks(match[0]),
    },
  }
}

/** One candidate reference span used by the shared collection helpers. */
type ReferenceCandidate<TReference> = { start: number; end: number; reference: TReference }

/** Resolves the references that follow one base candidate. */
type ReferenceCandidateContinuation<TCandidate> = (candidate: TCandidate, limit: number) => TCandidate[]

/** Stable provision identity used to deduplicate and match candidates. */
type ReferenceIdentity<TReference> = (reference: TReference) => string

/**
 * Collect the references of one scanned text: order the base matches, resolve
 * the references that follow them in the same sentence, and keep one reference
 * per provision.
 *
 * Continuation tokens share their written form (`第4款` under two articles), so
 * the deduplication compares the provision a candidate resolves to, not its
 * text as written.
 * @param candidates - the base matches, in the order the patterns found them.
 * @param limit - the end of the scanned text.
 * @param continuation - resolves the references that follow one base match.
 * @param identity - stable identity of a resolved reference.
 * @returns the deduplicated references, in text order.
 */
export function collectReferences<TCandidate extends ReferenceCandidate<TReference>, TReference>(
  candidates: readonly TCandidate[], limit: number,
  continuation: ReferenceCandidateContinuation<TCandidate>, identity: ReferenceIdentity<TReference>,
): TReference[] {
  return collectReferenceCandidates(candidates, limit, continuation, identity)
    .map(candidate => candidate.reference)
}

/**
 * Collect the candidate spans of one scanned text, keeping the first span of
 * each provision identity. Unlike {@link collectReferences}, callers that scan
 * for unrecognized fragments retain the exact `[start, end)` of every
 * recognized occurrence, including repeats that the reference list deduplicated.
 * @param candidates - the base matches, in any order.
 * @param limit - the end of the scanned text.
 * @param continuation - resolves the references that follow one base match.
 * @param identity - stable identity of a resolved reference.
 * @returns the retained candidates, in text order.
 */
export function collectReferenceCandidates<TCandidate extends ReferenceCandidate<TReference>, TReference>(
  candidates: readonly TCandidate[], limit: number,
  continuation: ReferenceCandidateContinuation<TCandidate>, identity: ReferenceIdentity<TReference>,
): TCandidate[] {
  const retained: TCandidate[] = []
  const seen = new Set<string>()
  for (const candidate of expandReferenceCandidates(candidates, limit, continuation)) {
    const key = identity(candidate.reference)
    if (seen.has(key)) continue
    seen.add(key)
    retained.push(candidate)
  }
  return retained
}

/**
 * Expand every base match with its continuation candidates, keeping duplicate
 * provision occurrences so callers can cover each exact span.
 * @param candidates - the base matches, in any order.
 * @param limit - the end of the scanned text.
 * @param continuation - resolves the references that follow one base match.
 * @returns all candidates, in text order.
 */
export function expandReferenceCandidates<
  TCandidate extends { start: number; end: number },
>(
  candidates: readonly TCandidate[],
  limit: number,
  continuation: (candidate: TCandidate, limit: number) => TCandidate[],
): TCandidate[] {
  const ordered = [...candidates].sort((a, b) => a.start - b.start)
  const expanded = [...ordered]
  for (let index = 0; index < ordered.length; index += 1) {
    const candidate = ordered[index] as TCandidate
    expanded.push(...continuation(candidate, ordered[index + 1]?.start ?? limit))
  }
  expanded.sort((a, b) => a.start - b.start)
  return expanded
}

/**
 * Deduplicate expanded candidates by reference identity, preserving first-occurrence order.
 * @param expanded - Expanded candidates in text order.
 * @param identity - Stable identity for one reference.
 * @returns Unique references in first-occurrence order.
 */
export function dedupeReferenceCandidates<TReference>(
  expanded: readonly { readonly reference: TReference }[],
  identity: (reference: TReference) => string,
): TReference[] {
  const seen = new Set<string>()
  const references: TReference[] = []
  for (const candidate of expanded) {
    const key = identity(candidate.reference)
    if (seen.has(key)) continue
    seen.add(key)
    references.push(candidate.reference)
  }
  return references
}

/** One unrecognized-fragment scan result, keeping counts separate from display truncation. */
export type UnrecognizedReferenceSummary = {
  /** Distinct tokens to display, capped at ten in first-occurrence order. */
  items: string[]
  /** Total number of distinct token spellings in the text. */
  distinct: number
  /** Total number of uncovered token occurrences in the text. */
  occurrences: number
  /** True when more distinct tokens exist than {@link items} lists. */
  truncated: boolean
}

/** Maximum distinct unrecognized tokens the display list carries. */
export const UNRECOGNIZED_DISPLAY_LIMIT = 10

/** A half-open span in the normalized text. */
export type TextSpan = { start: number; end: number }

/**
 * Spans of `text` occupied by each recognized citation.
 *
 * Stored raw drops a closing book-title mark, so the search ignores `》` and
 * maps each hit back onto `text`. Every occurrence is covered, including a
 * repeated citation that the finding list kept only once.
 * @param text - the normalized text that was scanned.
 * @param raws - recognized citation text, book-title closers already removed.
 * @returns half-open ranges in `text`.
 */
function coveredCitationRanges(text: string, raws: readonly string[]): TextSpan[] {
  const stripped: string[] = []
  const toOriginal: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    if (text.charAt(index) === '》') continue
    stripped.push(text.charAt(index))
    toOriginal.push(index)
  }
  const haystack = stripped.join('')
  const ranges: TextSpan[] = []
  for (const raw of raws) {
    // indexOf('') stays at 0, so an empty raw would not advance the search.
    if (raw.length === 0) continue
    let from = 0
    while (from < haystack.length) {
      const at = haystack.indexOf(raw, from)
      if (at < 0) break
      // A found non-empty raw occupies that many code units of the stripped text.
      const start = toOriginal[at] as number
      const last = toOriginal[at + raw.length - 1] as number
      ranges.push({ start, end: last + 1 })
      from = at + raw.length
    }
  }
  return ranges
}

/**
 * Scan `text` for citation-like fragments and report counts alongside the
 * display list.
 *
 * When `spans` is given those exact recognized spans are excluded; each token
 * is covered only when it lies entirely inside one span. Without `spans` the
 * legacy raw-text search is used for callers that only hold raw strings.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @param pattern - the domain's fragment pattern.
 * @param spans - exact recognized spans in the normalized text, when known.
 * @returns the display list and the distinct and occurrence totals.
 */
export function scanUnrecognizedReferenceSummary(
  text: string,
  recognized: readonly { raw: string }[],
  pattern: RegExp,
  spans?: readonly TextSpan[],
): UnrecognizedReferenceSummary {
  const normalized = normalizeCitationText(text)
  const covered: readonly TextSpan[] = spans ?? coveredCitationRanges(
    normalized,
    recognized.map(reference => stripBookMarks(normalizeCitationText(reference.raw))),
  )
  const seen = new Set<string>()
  const items: string[] = []
  let distinct = 0
  let occurrences = 0
  for (const match of normalized.matchAll(pattern)) {
    const token = match[0]
    const key = compactCitation(token)
    if (key.length === 0) continue
    const start = match.index
    const end = start + token.length
    if (covered.some(range => start >= range.start && end <= range.end)) continue
    occurrences += 1
    if (seen.has(key)) continue
    seen.add(key)
    distinct += 1
    if (items.length < UNRECOGNIZED_DISPLAY_LIMIT) items.push(token)
  }
  return { items, distinct, occurrences, truncated: distinct > items.length }
}

/**
 * List the citation-like fragments in `text` that the parser did not resolve.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @param pattern - the domain's fragment pattern.
 * @param spans - exact recognized spans in the normalized text, when known.
 * @returns the unresolved fragments, deduplicated and capped at ten.
 */
export function scanUnrecognizedReferences(
  text: string,
  recognized: readonly { raw: string }[],
  pattern: RegExp,
  spans?: readonly TextSpan[],
): string[] {
  return scanUnrecognizedReferenceSummary(text, recognized, pattern, spans).items
}

/**
 * Scan unrecognized fragments using the exact spans of the retained candidates.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @param pattern - the domain's fragment pattern.
 * @param candidates - the expanded reference candidates with occurrence spans.
 * @param identity - stable provision identity shared with the reference list.
 * @returns the display list and the distinct and occurrence totals.
 */
export function scanUnrecognizedReferenceCandidates<TReference extends { raw: string }>(
  text: string,
  recognized: readonly TReference[],
  pattern: RegExp,
  candidates: readonly ReferenceCandidate<TReference>[],
  identity: ReferenceIdentity<TReference>,
): UnrecognizedReferenceSummary {
  const accepted = new Set(recognized.map(identity))
  const spans = candidates
    .filter(candidate => accepted.has(identity(candidate.reference)))
    .map(candidate => ({ start: candidate.start, end: candidate.end }))
  return scanUnrecognizedReferenceSummary(text, recognized, pattern, spans)
}
