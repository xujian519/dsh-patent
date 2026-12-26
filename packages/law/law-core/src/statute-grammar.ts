/**
 * Shared statute-citation grammar fragments for the legal and patent domains.
 *
 * Both domains capture a law name and then use the same article suffix: lists,
 * ranges, correction-article suffixes, and the four statutory levels
 * 条 → 款 → 项 → 目. Keeping the suffix and its right-side lexical boundary here
 * prevents the two parsers from drifting when one accepts a prefix another
 * rejects.
 * @module @deepseek-ai/dsh-law-core/statute-grammar
 */

import { ARTICLE_NUMBER_SOURCE } from './cn-number.ts'

/** Number written in Chinese numerals or Arabic digits. */
const NUMBER = ARTICLE_NUMBER_SOURCE

/**
 * Right-side lexical boundary after a complete citation token.
 *
 * A citation may be followed by Chinese text, whitespace, or punctuation, but
 * not by an ASCII letter, digit, underscore, or a decimal digit chain. This
 * keeps `第143条A`, `第2款abc`, and `第143条.2` from being truncated into a
 * broader valid citation.
 */
export const ARTICLE_RIGHT_BOUNDARY = '(?![A-Za-z0-9_]|[.．][0-9])'

/** A malformed 之 suffix: dangling, interrupted by structure, or a stray list form. */
export const MALFORMED_AMENDMENT_TAIL = '(?:\\s*(?:之|[、，,]\\s*之)\\s*(?:$|[^\\u4e00-\\u9fff]|第|[〇零一二三四五六七八九十百千]))'

/** The suffix form the unrecognized scan reports when no valid reference covers it. */
export const UNRECOGNIZED_AMENDMENT_TAIL = `(?:\\s*(?:之|[、，,]\\s*之)\\s*(?:${NUMBER}|(?=$|[^\\u4e00-\\u9fff]|第|[〇零一二三四五六七八九十百千])))`

/** Connectors between the endpoints of an article range. */
export const ARTICLE_RANGE_CONNECTORS = '至|到|—|–|~'

/** Connectors between articles in a compressed enumeration. */
export const ARTICLE_LIST_CONNECTORS = '[、，,和及与]'

/** Largest number of articles one range may expand into. */
export const ARTICLE_RANGE_LIMIT = 200

/** A trailing ASCII word, decimal chain, or Chinese unit that invalidates a citation token. */
export const MALFORMED_ASCII_TAIL = '(?:[A-Za-z0-9_]+(?:[.．][0-9]+)?(?:[款项目])?|[.．][0-9]+)?'

/**
 * A range connector left without a complete endpoint, e.g. `第143条至` or
 * `第143条至第145`. It rejects the broader single-article match so the
 * malformed range falls through to the unrecognized scan.
 */
const MALFORMED_RANGE_TAIL = `^\\s*(?:${ARTICLE_RANGE_CONNECTORS})\\s*(?:$|第?\\s*(?:$|${NUMBER}|条))`

/** The unknown end of a range token: a partial endpoint, an empty one at end of input, or a full endpoint. */
const UNRECOGNIZED_RANGE_TAIL = `\\s*(?:第\\s*)?(?:${NUMBER}\\s*条?|条|$)\\s*${MALFORMED_ASCII_TAIL}`

/** A real narrowing token after an article, used to detect a backtracked prefix. */
const NARROWING_AFTER_ARTICLE = `\\s*第\\s*(?:[（(]\\s*)?${NUMBER}\\s*(?:[）)])?\\s*[条款项目]`

/**
 * The complete statute-article suffix appended after a law-name match.
 *
 * The named captures are the union of the single article, range, and list
 * branches. A range or list expands into one reference per article; the single
 * branch carries the correction-article suffix and the narrowing levels.
 */
export const STATUTE_ARTICLE_SUFFIX = '\\s*》?\\s*第?\\s*'
  + '(?:'
  + `(?<rangeStart>${NUMBER})\\s*(?:条\\s*)?(?:${ARTICLE_RANGE_CONNECTORS})\\s*第?\\s*(?<rangeEnd>${NUMBER})\\s*条`
  + `|(?<list>${NUMBER}(?:\\s*${ARTICLE_LIST_CONNECTORS}\\s*${NUMBER})+)\\s*条`
  + `|(?<article>${NUMBER})\\s*条`
  + `(?:\\s*之\\s*(?<amendment>${NUMBER}))?`
  + `(?!${MALFORMED_AMENDMENT_TAIL})`
  + `(?:\\s*第\\s*(?<paragraph>${NUMBER})\\s*款)?`
  + `(?:\\s*第\\s*(?:[（(]\\s*(?<itemParen>${NUMBER})\\s*[）)]|(?<item>${NUMBER}))\\s*项)?`
  + `(?:\\s*第\\s*(?:[（(]\\s*(?<subitemParen>${NUMBER})\\s*[）)]|(?<subitem>${NUMBER}))\\s*目)?`
  + ')'
  + ARTICLE_RIGHT_BOUNDARY

/**
 * Match a trailing narrowing token or ASCII suffix that would mean a regex
 * backtracked off a malformed continuation. Returns the offending text, or
 * null when the matched span ends at a clean boundary.
 * @param input - the normalized text that was scanned.
 * @param end - the end offset of the matched token.
 * @returns the offending suffix, or null.
 */
export function malformedCitationTail(input: string, end: number): string | null {
  const rest = input.slice(end)
  if (/^(?:[A-Za-z0-9_]|[.．][0-9])/.test(rest)) return rest
  if (new RegExp(MALFORMED_RANGE_TAIL).test(rest)) return rest
  if (new RegExp(`^${NARROWING_AFTER_ARTICLE}`).test(rest)) return rest
  return null
}

/**
 * The unrecognized-fragment token source shared by both domains. Each
 * alternative matches one citation-like fragment, including a malformed
 * range/list, a fourth-level 目, or a trailing ASCII suffix.
 */
export const UNRECOGNIZED_ARTICLE_TOKEN_SOURCE = [
  `第\\s*${NUMBER}\\s*(?:条\\s*)?(?:${ARTICLE_RANGE_CONNECTORS})${UNRECOGNIZED_RANGE_TAIL}`,
  `第?\\s*${NUMBER}(?:\\s*${ARTICLE_LIST_CONNECTORS}\\s*(?:${NUMBER})?)+\\s*条?(?:\\s*(?:${ARTICLE_RANGE_CONNECTORS})${UNRECOGNIZED_RANGE_TAIL})?${MALFORMED_ASCII_TAIL}`,
  `第\\s*${NUMBER}\\s*(?:条${UNRECOGNIZED_AMENDMENT_TAIL}*|[款项项目])${MALFORMED_ASCII_TAIL}`,
  `第\\s*[（(]\\s*${NUMBER}\\s*[）)]\\s*[项目]${MALFORMED_ASCII_TAIL}`,
].join('|')
