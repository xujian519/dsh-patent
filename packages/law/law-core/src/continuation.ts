/**
 * 法条引用续指的解析（条 → 款 → 项 → 目）。
 *
 * 一段文字里的后续引用会继承前面的上下文：`专利法第22条、第23条`、
 * `第22条第2款、第3款`、或者链式的 `、第26条第4款`。识别规则与领域无关，
 * 专利表与法律表共用；调用方只提供基准匹配与扫描边界。
 * @module @deepseek-ai/dsh-law-core/continuation
 */

import { ARTICLE_NUMBER_SOURCE, parseCnNumber } from './cn-number.ts'
import { ARTICLE_RIGHT_BOUNDARY, malformedCitationTail } from './statute-grammar.ts'

/** Number written in Chinese numerals or Arabic digits. */
const NUMBER = ARTICLE_NUMBER_SOURCE

/** Multi-character conjunctions, longest first, followed by the single-character forms. */
const CONTINUATION_COORDINATORS = '以及|或者|并且|还有|和/或|及/或|[、，,和及与或]'

/** A sentence boundary that ends a continuation run. */
const SENTENCE_BOUNDARY = /[。；;！？!?\n]/

/**
 * Text that may be skipped between accepted continuations: only whitespace or
 * malformed citation-like continuation fragments introduced by a coordinator.
 * Prose between citations stops the scan instead of letting a later comma bind
 * to an earlier article.
 */
const SKIPPED_CONTINUATION = new RegExp(
  `^(?:\\s*(?:${CONTINUATION_COORDINATORS})\\s*第[0-9A-Za-z〇零一二三四五六七八九十百千条款项目之（）().]*)+\\s*$`,
)

/**
 * One reference that follows another in the same sentence and inherits its
 * context. The leading coordinator is required, so a citation in the next
 * sentence is not folded into the previous one.
 */
export const ARTICLE_CONTINUATION_PATTERN = new RegExp(
  `\\s*(?:${CONTINUATION_COORDINATORS})\\s*第\\s*`
  + `(?:[（(]\\s*(?<n1p>${NUMBER})\\s*[）)]|(?<n1>${NUMBER}))\\s*(?<u1>条|款|项|目)(?:\\s*之\\s*(?<amend1>${NUMBER}))?`
  + `(?:\\s*第\\s*(?:[（(]\\s*(?<n2p>${NUMBER})\\s*[）)]|(?<n2>${NUMBER}))\\s*(?<u2>款|项|目))?`
  + `(?:\\s*第\\s*(?:[（(]\\s*(?<n3p>${NUMBER})\\s*[）)]|(?<n3>${NUMBER}))\\s*(?<u3>项|目))?`
  + `(?:\\s*第\\s*(?:[（(]\\s*(?<n4p>${NUMBER})\\s*[）)]|(?<n4>${NUMBER}))\\s*(?<u4>目))?`
  + ARTICLE_RIGHT_BOUNDARY,
  'y',
)

/** The groups {@link ARTICLE_CONTINUATION_PATTERN} captures, typed for direct use. */
type ContinuationGroups = {
  n1: string
  n1p?: string
  u1: string
  amend1?: string
  n2?: string
  n2p?: string
  u2?: string
  n3?: string
  n3p?: string
  u3?: string
  n4?: string
  n4p?: string
  u4?: string
}

/** A statute-article reference, structurally compatible with each domain's own type. */
export type ArticleReferenceLike<TLaw extends string = string> = {
  kind: 'law-article'
  law: TLaw
  article: number
  amendment?: number
  paragraph?: number
  item?: number
  subitem?: number
  raw: string
}

/** One parsed reference with its span in the scanned text. */
export type ArticleCandidate<TLaw extends string = string> = {
  start: number
  end: number
  reference: ArticleReferenceLike<TLaw>
}

/** One unit of a continuation reference: its kind and parsed number. */
type ContinuationUnit = { unit: '条' | '款' | '项' | '目'; value: number; amendment?: number }

/**
 * Parse one unit of a continuation reference.
 * @param value - the number text.
 * @param unit - 条, 款, 项, or 目.
 * @param parenthesized - whether the number was written as 第（二）项 or 第（二）目.
 * @param amendment - the 之 suffix numeral, when the unit is a correction article.
 * @returns the unit, or null when the number or the wrapping is invalid.
 */
function readContinuationUnit(
  value: string,
  unit: string,
  parenthesized: boolean,
  amendment?: string,
): ContinuationUnit | null {
  // A parenthesized number is an item or subitem (第（二）项/第（二）目), never a 条 or 款.
  if (parenthesized && unit !== '项' && unit !== '目') return null
  if (amendment !== undefined && unit !== '条') return null
  const parsed = parseCnNumber(value)
  if (parsed === null || parsed < 1) return null
  const unitKind = unit as ContinuationUnit['unit']
  if (amendment === undefined) return { unit: unitKind, value: parsed }
  const parsedAmendment = parseCnNumber(amendment)
  if (parsedAmendment === null || parsedAmendment < 1) return null
  return { unit: unitKind, value: parsed, amendment: parsedAmendment }
}

/**
 * Whether the units narrow in the only order a citation uses: 条, then 款,
 * then 项, then 目, each at most once.
 * @param units - the units of one continuation.
 * @returns true when the order is 条 → 款 → 项 → 目 without repeats.
 */
/** Rank of each narrowing unit in the only allowed order: 条 → 款 → 项 → 目. */
const UNIT_RANK: Readonly<Record<ContinuationUnit['unit'], number>> = { '条': 0, '款': 1, '项': 2, '目': 3 }

function narrowingUnits(units: readonly ContinuationUnit[]): boolean {
  let previous = -1
  for (const { unit } of units) {
    const rank = UNIT_RANK[unit]
    if (rank <= previous) return false
    previous = rank
  }
  return true
}

/**
 * Resolve the references that follow `base` in the same sentence and inherit
 * its law, article, paragraph, item, or subitem.
 *
 * Only the gap before the next base match is scanned. A malformed token is
 * skipped rather than ending the scan, so a later valid continuation still
 * resolves, while a sentence boundary stops the run.
 * @param text - the normalized text.
 * @param base - the base match whose context is inherited.
 * @param limit - the end of the gap to scan.
 * @returns the continuation candidates.
 */
export function readArticleContinuations<TLaw extends string>(
  text: string,
  base: ArticleCandidate<TLaw>,
  limit: number,
): ArticleCandidate<TLaw>[] {
  const reference = base.reference
  // Scan only the gap before the next base match, so a continuation can never
  // absorb a citation that the base patterns already own.
  const gap = text.slice(base.end, limit)
  const out: ArticleCandidate<TLaw>[] = []
  const searchPattern = new RegExp(ARTICLE_CONTINUATION_PATTERN.source, 'g')
  let searchFrom = 0
  // Each continuation inherits from the previous one, not from the base: in
  // 专利法第22条、第23条第2款、第3款 the last 款 belongs to 第23条.
  let article = reference.article
  let amendment = reference.amendment
  let paragraph = reference.paragraph
  let item = reference.item
  let subitem = reference.subitem
  let acceptedEnd = 0
  while (searchFrom < gap.length) {
    searchPattern.lastIndex = searchFrom
    const match = searchPattern.exec(gap)
    if (match === null) break
    if (SENTENCE_BOUNDARY.test(gap.slice(acceptedEnd, match.index))) break
    const skipped = gap.slice(acceptedEnd, match.index)
    if (skipped.trim() !== '' && !SKIPPED_CONTINUATION.test(skipped)) break
    const matchEnd = match.index + match[0].length
    if (malformedCitationTail(gap, matchEnd) !== null) {
      searchFrom = match.index + 1
      continue
    }
    const groups = match.groups as ContinuationGroups
    const units: ContinuationUnit[] = []
    const rawUnits: Array<{ value: string; unit: string; parenthesized: boolean; amendment?: string }> = [
      {
        value: groups.n1p ?? groups.n1,
        unit: groups.u1,
        parenthesized: groups.n1p !== undefined,
        ...(groups.amend1 === undefined ? {} : { amendment: groups.amend1 }),
      },
    ]
    for (const candidates of [
      { value: groups.n2p ?? groups.n2, unit: groups.u2, parenthesized: groups.n2p !== undefined },
      { value: groups.n3p ?? groups.n3, unit: groups.u3, parenthesized: groups.n3p !== undefined },
      { value: groups.n4p ?? groups.n4, unit: groups.u4, parenthesized: groups.n4p !== undefined },
    ]) {
      if (candidates.unit === undefined || candidates.value === undefined) continue
      rawUnits.push({
        value: candidates.value,
        unit: candidates.unit,
        parenthesized: candidates.parenthesized,
      })
    }
    let invalid = false
    for (const raw of rawUnits) {
      const parsed = readContinuationUnit(raw.value, raw.unit, raw.parenthesized, raw.amendment)
      if (parsed === null) {
        invalid = true
        break
      }
      units.push(parsed)
    }
    // 条 → 款 → 项 → 目 is the only narrowing order; a 款 after an item, or a
    // repeated unit, is not a reference this parser can attribute.
    if (invalid || !narrowingUnits(units)) {
      searchFrom = match.index + 1
      continue
    }
    for (const { unit, value, amendment: amendmentValue } of units) {
      if (unit === '条') {
        article = value
        amendment = amendmentValue
        paragraph = undefined
        item = undefined
        subitem = undefined
      } else if (unit === '款') {
        paragraph = value
        item = undefined
        subitem = undefined
      } else if (unit === '项') {
        item = value
        subitem = undefined
      } else {
        subitem = value
      }
    }
    // The match always starts with the coordinator and then 第, so the raw
    // reference begins at that 第 and excludes the coordinator.
    const startInGap = match.index + match[0].indexOf('第')
    const endInGap = matchEnd
    out.push({
      start: base.end + startInGap,
      end: base.end + endInGap,
      reference: {
        kind: 'law-article',
        law: reference.law,
        article,
        ...(amendment === undefined ? {} : { amendment }),
        ...(paragraph === undefined ? {} : { paragraph }),
        ...(item === undefined ? {} : { item }),
        ...(subitem === undefined ? {} : { subitem }),
        raw: gap.slice(startInGap, endInGap),
      },
    })
    acceptedEnd = endInGap
    searchFrom = endInGap
  }
  return out
}
