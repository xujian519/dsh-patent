/**
 * 法条引用的判定：索引状态、款号窄化，以及命题是否被条目支撑。
 *
 * 专利表与法律表各自的索引结构不同，但一条法条引用能得到的判定是同一组：
 * 未索引、超出上限、未转录、款号不符、命题有支撑、命题在别处、无法判定。
 * 判定与理由文案收拢在这里，两个域只负责取出本域的条目和渲染自己的 finding。
 * @module @deepseek-ai/dsh-law-core/article-decision
 */

import { formatCitationNumber } from './citation-text.ts'
import { parseCnNumber } from './cn-number.ts'
import {
  createOverlapIndex,
  normalizeTopic,
  PROPOSITION_SUPPORT_DEFAULT,
  textOverlap,
  topicOverlap,
  type ComparableEntry,
  type OverlapIndex,
} from './text-overlap.ts'

/** One indexed article the citation decision reads. */
export type DecisionArticle = {
  /** Article number. */
  article: number
  /** Correction-article ordinal (条之一/之二), when the entry is an amendment of the base article. */
  amendment?: number
  /** Paragraph numbers the entry knows to exist; omitted when not yet verified. */
  paragraphs?: number[]
  /** Topic keywords a proposition can name. */
  topics: string[]
  /** Article text, or null while it has not been transcribed. */
  text: string | null
  /** Official source the text was taken from, or null while unverified. */
  sourceDoc: string | null
  /** Date the entry's text was checked against `sourceDoc`, or null. */
  verifiedOn: string | null
}

/** The law fields the article decision reads. */
export type ArticleBaseline = {
  /** Law name, as the reasons name it. */
  law: string
  /** Highest article number the index records, or null while unverified. */
  maxArticle: number | null
  /** Date the article ceiling was verified, or null while unverified. */
  maxVerifiedOn: string | null
}

/** What a citation is offered in support of. */
export type ArticleProposition = {
  /** The proposition the citation is offered in support of, when the caller has one. */
  proposition?: string
  /** Overlap a proposition must reach before an entry's text supports it. */
  supportThreshold?: number
}

/** Another entry that carries the proposition instead of the cited one. */
export type PropositionCarrier = {
  /** How the reason names the entry, e.g. `第 30 条`. */
  label: string
  /** True when the entry's transcribed text carries the proposition; false when only a topic keyword does. */
  textBacked: boolean
  /** The evidence that makes the entry the proposition's home, quoted in the reason. */
  evidence: string
}

/**
 * Share of a proposition a matching topic keyword must account for before that
 * topic can make its entry a competing home.
 *
 * A topic that appears inside a longer proposition is often just a shared
 * subject word: a claim about one article commonly contains 申请日, 申请人, or
 * 申请文件, each of which is a topic of several others. Requiring the topic to
 * name a substantial part of the proposition keeps those words from accusing a
 * correct citation while still letting a short claim that names an entry's
 * subject point at that entry. A short topic also counts when its entry's text
 * is at least twice as close to the proposition as the cited entry's own text:
 * the citation is then the weaker home even though the topic carries only a
 * small part.
 */
const COMPETING_TOPIC_SHARE = 0.25

/**
 * How much closer a competing entry's text must be than the cited entry's own
 * text before a short topic keyword can make that entry a competing home.
 *
 * The comparison is relative because the two overlaps share the same scale: at
 * twice the cited share, the other entry is the stronger home even for a short
 * proposition; a compound claim that merely leans a little towards another entry
 * stays undecided instead of being blocked.
 */
const COMPETING_OVERLAP_RATIO = 2

/** Decisions an article citation can reach. */
export type ArticleDecision =
  | 'valid'
  | 'mismatch'
  | 'unmatched'
  | 'out-of-range'
  | 'not-indexed'
  | 'unverified'

/** One article verdict, with the entry it used when one was found. */
export type ArticleVerdict<TEntry> = {
  /** What the citation resolves to. */
  decision: ArticleDecision
  /** Why the decision was reached, in the model's language. */
  reason: string
  /** The indexed entry the decision used, when one was found. */
  entry?: TEntry
}

/**
 * The text a proposition may be matched against. An entry whose source or
 * verification date is missing is not transcribed for matching, even when it
 * carries text, so a hand-built baseline cannot make it support a proposition.
 * @param entry - the article or section entry.
 * @returns its text when the transcription record is complete, otherwise null.
 */
export function transcribedText(entry: {
  text: string | null
  sourceDoc: string | null
  verifiedOn: string | null
}): string | null {
  return entry.text !== null && entry.sourceDoc !== null && entry.verifiedOn !== null ? entry.text : null
}

/**
 * Render a 0–1 score as a whole percentage for a reason line.
 * @param value - the 0–1 score.
 * @returns the rounded percentage.
 */
export function formatPercent(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw /* plain-error: formatPercent rejects non-finite or out-of-range scores with RangeError by public contract */ new RangeError(`formatPercent expects a finite value in 0..1, received ${String(value)}`)
  }
  return `${String(Math.round(value * 100))}%`
}

/** Smallest support threshold accepted by the public verification APIs. */
export const SUPPORT_THRESHOLD_MIN = 0.0001

/** Largest support threshold accepted by the public verification APIs. */
export const SUPPORT_THRESHOLD_MAX = 1

/**
 * Validate and resolve the proposition support threshold.
 *
 * An absent value uses {@link PROPOSITION_SUPPORT_DEFAULT}. A provided value
 * must be a finite number in the same range the plugin Config declares, so a
 * miscomputed zero, negative, NaN, or infinite threshold cannot turn an
 * unrelated citation into `valid` or format an impossible percentage.
 * @param value - the caller-provided threshold, when present.
 * @returns the threshold to compare overlaps against.
 * @throws RangeError when a provided value is not a finite number in `(0.0001, 1]`.
 */
export function resolveSupportThreshold(value: number | undefined): number {
  if (value === undefined) return PROPOSITION_SUPPORT_DEFAULT
  if (typeof value !== 'number' || !Number.isFinite(value) || value < SUPPORT_THRESHOLD_MIN || value > SUPPORT_THRESHOLD_MAX) {
    throw /* plain-error: resolveSupportThreshold validates a caller-provided threshold with RangeError by public contract */ new RangeError(`supportThreshold 必须是 ${SUPPORT_THRESHOLD_MIN} 到 ${SUPPORT_THRESHOLD_MAX} 之间的有限数值，收到 ${String(value)}`)
  }
  return value
}

/** Grapheme segmenter used for report truncation, so surrogate pairs and combining marks stay whole. */
const GRAPHEME_SEGMENTS = new Intl.Segmenter('zh', { granularity: 'grapheme' })

/**
 * Truncate a proposition for a report line.
 * @param value - the proposition text.
 * @returns the text, truncated at 40 graphemes.
 */
export function truncateProposition(value: string): string {
  const graphemes = Array.from(GRAPHEME_SEGMENTS.segment(value), part => part.segment)
  return graphemes.length <= 40 ? value : `${graphemes.slice(0, 40).join('')}…`
}

/**
 * The reason a citation reports when another entry carries the proposition.
 * @param law - the cited law name.
 * @param proposition - the proposition the citation supports.
 * @param elsewhere - the entries that carry the proposition instead.
 * @returns the mismatch reason line, quoting each entry's carrying evidence.
 */
export function supportMismatchReason(
  law: string,
  proposition: string,
  elsewhere: readonly PropositionCarrier[],
): string {
  const named = elsewhere.map(entry => `${entry.label}（${entry.evidence}）`).join('、')
  return `所引条目未被该命题支撑：《${law}》${named}更贴近命题「${truncateProposition(proposition)}」`
}

/**
 * The topic keywords that can carry a proposition.
 *
 * A law's own name is a topic of every article the generator indexes, so it
 * names no particular one; a split index such as `民法典·继承编` carries the
 * short name before the `·`. Neither can support an article or make another one
 * a competing home.
 * @param topics - the entry's declared topics.
 * @param law - the baseline's law name.
 * @returns the topics other than the law's own name.
 */
function propositionTopics(topics: readonly string[], law: string): string[] {
  const name = law.replace(/·.*$/u, '')
  return topics.filter(topic => topic !== name)
}

/** Render an entry's article label, including a correction-article suffix. */
function articleLabel(article: { article: number; amendment?: number }): string {
  const amendment = article.amendment === undefined ? '' : `之${formatCitationNumber(article.amendment)}`
  return `第 ${article.article} 条${amendment}`
}

/**
 * List every article of a law as a proposition candidate.
 * @param articles - the law's indexed articles.
 * @returns the entries the support decision compares a proposition against.
 */
export function articleComparableEntries(articles: readonly DecisionArticle[]): ComparableEntry[] {
  return articles.map(article => ({
    label: articleLabel(article),
    topics: article.topics,
    text: transcribedText(article),
  }))
}

/**
 * List a law's articles as proposition candidates without the law's own name in
 * their topics, so the name can support no article and accuse no competing one.
 * @param articles - the law's indexed articles.
 * @param law - the baseline's law name.
 * @returns the entries the support decision compares a proposition against.
 */
function comparableEntriesForLaw(articles: readonly DecisionArticle[], law: string): ComparableEntry[] {
  return articleComparableEntries(articles).map(entry => ({
    ...entry,
    topics: propositionTopics(entry.topics, law),
  }))
}

/** Overlap indices of the baselines already decided, so each text list is indexed once. */
const articleIndices = new WeakMap<object, OverlapIndex>()

/**
 * Get the overlap index of one baseline's articles.
 * @param baseline - the loaded baseline, used as the cache key.
 * @param entries - its articles as proposition candidates.
 * @returns the index, built on first use.
 */
function articleIndex(baseline: object, entries: readonly ComparableEntry[]): OverlapIndex {
  const cached = articleIndices.get(baseline)
  if (cached !== undefined) return cached
  const built = createOverlapIndex(entries)
  articleIndices.set(baseline, built)
  return built
}

/**
 * Find the entries of the cited entry's law that carry the proposition instead.
 *
 * Transcribed text is the stronger evidence: the share of the proposition's
 * weighted character pairs an entry carries must reach the support threshold.
 * A topic keyword is the weaker evidence; it counts when it names a substantial
 * part of the proposition (see {@link COMPETING_TOPIC_SHARE}) or when its entry's
 * text is at least twice as close to the proposition as the cited entry's own
 * text. Together these keep a shared subject word from accusing a citation whose
 * wording merely restates the cited entry.
 * @param entries - the law's entries as proposition candidates.
 * @param index - the overlap index of those entries.
 * @param proposition - the claim the citation is offered in support of.
 * @param threshold - overlap at which transcribed text counts as support.
 * @param cited - the cited entry's label, which is excluded.
 * @param citedOverlap - the share of the proposition the cited entry's own text carries.
 * @param covered - labels the citation already covers, e.g. the subsections of a cited section.
 * @returns the strongest carrying entries, with their evidence, at most three; empty when none.
 */
export function findCompetingEntries(
  entries: readonly ComparableEntry[],
  index: OverlapIndex,
  proposition: string,
  threshold: number,
  cited: string,
  citedOverlap: number,
  covered?: (label: string) => boolean,
): PropositionCarrier[] {
  const needle = proposition.trim()
  if (needle === '') return []
  const textCarriers: Array<{ entry: ComparableEntry; text: string; overlap: number }> = []
  const topicCarriers: Array<{ entry: ComparableEntry; topic: string; text: string | null }> = []
  for (const entry of entries) {
    if (entry.label === cited) continue
    if (covered !== undefined && covered(entry.label)) continue
    const text = entry.text
    const overlap = text === null ? 0 : textOverlap(index, proposition, text)
    if (text !== null && overlap >= threshold) {
      textCarriers.push({ entry, text, overlap })
      continue
    }
    const topic = matchingTopic(entry.topics, needle)
    // A short topic is still evidence when this entry's text is clearly closer
    // to the proposition than the cited entry's text: the citation is then the
    // weaker home even though the topic alone would not carry a quarter of the claim.
    const namesEnough = topic !== null && topicShare(topic, needle) >= COMPETING_TOPIC_SHARE
    const clearlyCloser = topic !== null && overlap > citedOverlap * COMPETING_OVERLAP_RATIO
    if (namesEnough || clearlyCloser) {
      topicCarriers.push({ entry, topic, text })
    }
  }
  textCarriers.sort((left, right) => right.overlap - left.overlap)
  topicCarriers.sort((left, right) => topicShare(right.topic, needle) - topicShare(left.topic, needle))
  return [
    ...textCarriers.map(carrier => ({
      label: carrier.entry.label,
      textBacked: true,
      evidence: carrierTextEvidence(index, proposition, carrier.text, carrier.overlap),
    })),
    ...topicCarriers.map(carrier => ({
      label: carrier.entry.label,
      textBacked: false,
      evidence: carrierTopicEvidence(index, proposition, carrier.topic, carrier.text),
    })),
  ].slice(0, 3)
}

/**
 * The longest declared topic that names the proposition.
 * @param topics - the entry's declared topics.
 * @param proposition - the claim the citation is offered in support of.
 * @returns the matching topic, or null when none names the proposition.
 */
function matchingTopic(topics: readonly string[], proposition: string): string | null {
  const needle = normalizeTopic(proposition)
  if (needle === '') return null
  return topics
    .filter((topic) => {
      const haystack = normalizeTopic(topic)
      return haystack !== '' && (haystack.includes(needle) || needle.includes(haystack))
    })
    .sort((left, right) => normalizeTopic(right).length - normalizeTopic(left).length)
    .at(0) ?? null
}

/**
 * The share of a proposition a topic names.
 * @param topic - a declared topic that matches the proposition.
 * @param proposition - the claim the citation is offered in support of.
 * @returns the normalized topic length over the longer normalized text, so a topic containing the whole proposition counts as one.
 */
function topicShare(topic: string, proposition: string): number {
  const normalizedTopic = normalizeTopic(topic)
  const normalizedProposition = normalizeTopic(proposition)
  if (normalizedTopic === '' || normalizedProposition === '') return 0
  return normalizedTopic.length / Math.max(normalizedTopic.length, normalizedProposition.length)
}

/**
 * The evidence a text-backed carrier reports.
 * @param index - the overlap index of the entry's law.
 * @param proposition - the claim the citation is offered in support of.
 * @param text - the entry's transcribed text.
 * @param overlap - the share of the proposition the text carries.
 * @returns the carrying excerpt and overlap, for a reason line.
 */
function carrierTextEvidence(
  index: OverlapIndex,
  proposition: string,
  text: string,
  overlap: number,
): string {
  return `原文「${carrierExcerpt(index, proposition, text)}」；字面重合 ${formatPercent(overlap)}`
}

/**
 * The evidence a topic-backed carrier reports.
 * @param index - the overlap index of the entry's law.
 * @param proposition - the claim the citation is offered in support of.
 * @param topic - the declared topic that names the proposition.
 * @param text - the entry's transcribed text, when it has one.
 * @returns the topic keyword and, when transcribed, an excerpt, for a reason line.
 */
function carrierTopicEvidence(
  index: OverlapIndex,
  proposition: string,
  topic: string,
  text: string | null,
): string {
  return text === null
    ? `主题词「${topic}」`
    : `主题词「${topic}」；原文「${carrierExcerpt(index, proposition, text)}」`
}

/**
 * The sentence of an entry that carries the most of a proposition.
 * @param index - the overlap index of the entry's law.
 * @param proposition - the claim the citation is offered in support of.
 * @param text - the entry's transcribed text.
 * @returns the carrying sentence, or the single-line text itself, truncated for a reason line.
 */
function carrierExcerpt(index: OverlapIndex, proposition: string, text: string): string {
  const sentences = text.split(/(?<=[。；！？\n])/u).map(sentence => sentence.trim()).filter(sentence => sentence !== '')
  let best = text
  let bestScore = -1
  for (const sentence of sentences) {
    const score = textOverlap(index, proposition, sentence)
    if (score > bestScore) {
      best = sentence
      bestScore = score
    }
  }
  return truncateProposition(bestScore > 0 ? best : text.replace(/\s+/gu, ' '))
}

/** One item marker inside a paragraph, with the text from its marker to the next. */
type ParagraphItem = { item: number; text: string }

/** One paragraph of an article. */
type ParagraphSpan = {
  paragraph: number
  text: string
}

/** A proposition match limited to the cited paragraph or item. */
export type ArticleCitationFocus = {
  /** The text the proposition is matched against. */
  text: string
  /** True when that text is the named paragraph or item, not the whole article. */
  narrowed: boolean
  /** Other paragraphs or items of the same article the proposition might belong to. */
  siblings: { label: string; text: string }[]
  /** Set when the citation names an item the transcribed text does not contain. */
  missingItem: string | null
  /** Set when the named paragraph or item cannot be located from the transcribed text and metadata. */
  unverified: string | null
}

/** A parenthesized item marker at the start of a line: `（一）` or `(1)`. */
const ITEM_LINE = /^[（(]\s*([〇零一二三四五六七八九十百0-9]+)\s*[）)]/

/** A numbered item marker at the start of a line: `1.`, `1、`, or `1．`. */
const NUMBERED_ITEM_LINE = /^(\d+)\s*[.、．]/

/** A parenthesized item marker anywhere in a paragraph's text. */
const ITEM_MARKER = /[（(]\s*([〇零一二三四五六七八九十百0-9]+)\s*[）)]/gu

/** First character of a numeral that may follow `第` in a statute division heading. */
const DIVISION_NUMBER = /^[〇零一二三四五六七八九十百千0-9]/

/** A statute division heading leaked into a transcribed article text: `第二编`, `第一章`, `第三节`. */
const DIVISION_HEADING = /^第[〇零一二三四五六七八九十百千0-9]+(?:分?编|章|节|目)(?:[\s\u3000]|$)/

/** A closing or annex heading leaked into a transcribed article text. */
const ANNEX_HEADING = /^(?:附[\s\u3000]*则|附件[〇零一二三四五六七八九十0-9]+)$/

/**
 * Whether a line is a markdown or statute-structure heading rather than article text.
 * @param line - one trimmed line of an article.
 * @returns true when the line is a leaked heading.
 */
function isStructuralHeading(line: string): boolean {
  const first = line.charAt(0)
  if (first === '#') return /^#{1,6}\s/u.test(line)
  if (first === '第') return DIVISION_NUMBER.test(line.charAt(1)) && DIVISION_HEADING.test(line)
  if (first === '附') return ANNEX_HEADING.test(line)
  return false
}

/**
 * Read an item marker at the start of a line, or null when the line is not an item.
 * @param line - one trimmed line of an article.
 * @returns the item number, or null.
 */
function readItemLine(line: string): number | null {
  const parenthesized = ITEM_LINE.exec(line)
  if (parenthesized !== null) return parseCnNumber(parenthesized[1] as string)
  const numbered = NUMBERED_ITEM_LINE.exec(line)
  if (numbered !== null) return parseCnNumber(numbered[1] as string)
  return null
}

/**
 * Read every item marker a paragraph's text carries.
 *
 * Parenthesized markers count when they start a line or follow punctuation, so a
 * cross-reference such as `第（四）项` inside a sentence is not an item marker.
 * Numbered markers count only at the start of a line.
 * @param text - the paragraph text.
 * @returns the items in order, with the text from each marker to the next, and whether a marker could not be parsed.
 */
function parseItems(text: string): { items: ParagraphItem[]; hasUnparseableMarker: boolean } {
  const markers: { start: number; end: number; item: number | null }[] = []
  for (const match of text.matchAll(ITEM_MARKER)) {
    const start = match.index
    const before = start === 0 ? '' : text.charAt(start - 1)
    if (/[\u4e00-\u9fff0-9A-Za-z]/.test(before)) continue
    markers.push({ start, end: start + match[0].length, item: parseCnNumber(match[1] as string) })
  }
  let lineStart = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trimStart()
    const numbered = NUMBERED_ITEM_LINE.exec(trimmed)
    if (numbered !== null) {
      const start = lineStart + line.length - trimmed.length
      markers.push({ start, end: start + numbered[0].length, item: parseCnNumber(numbered[1] as string) })
    }
    lineStart += line.length + 1
  }
  markers.sort((left, right) => left.start - right.start)
  const items: ParagraphItem[] = []
  let hasUnparseableMarker = false
  for (const [index, marker] of markers.entries()) {
    if (marker.item === null) {
      hasUnparseableMarker = true
      continue
    }
    const nextStart = markers[index + 1]?.start ?? text.length
    items.push({ item: marker.item, text: text.slice(marker.start, nextStart).trim() })
  }
  return { items, hasUnparseableMarker }
}

/**
 * Split transcribed article text into paragraphs.
 *
 * A line that is neither an item marker nor a leaked structural heading starts
 * a paragraph. An item line belongs to the paragraph before it; an article that
 * opens with an item keeps that item on the first paragraph. Markdown headings
 * and chapter/section headers the source carried are not article paragraphs.
 * @param text - the article text.
 * @returns the paragraphs, in order.
 */
function paragraphSpans(text: string): ParagraphSpan[] {
  const spans: ParagraphSpan[] = []
  let current: ParagraphSpan | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '' || isStructuralHeading(line)) continue
    if (readItemLine(line) !== null) {
      if (current === null) {
        current = { paragraph: 1, text: line }
        spans.push(current)
      } else {
        current.text = `${current.text}\n${line}`
      }
      continue
    }
    current = { paragraph: spans.length + 1, text: line }
    spans.push(current)
  }
  return spans
}

/**
 * List the paragraph numbers an article's transcribed text breaks into.
 *
 * The generator records this list as an entry's `paragraphs`, and the runtime
 * narrowing reads the same paragraph breaks from the text.
 * @param text - the transcribed article text.
 * @returns the paragraph numbers in order (`[1, 2, ...]`), empty for an empty text.
 */
export function articleParagraphNumbers(text: string): number[] {
  return paragraphSpans(text).map(span => span.paragraph)
}

/** A paragraph span with its parsed items and marker status. */
type ParsedSpan = { span: ParagraphSpan; items: ParagraphItem[]; hasUnparseableMarker: boolean }

/** Paragraph spans of one article text, with its parsed items once an item is cited. */
type ArticleTextStructure = {
  spans: ParagraphSpan[]
  parsed: ParsedSpan[] | null
}

/** Text structures kept for repeated citations of the same article text. */
const articleTextStructures = new Map<string, ArticleTextStructure>()

/** How many article texts keep their parsed paragraph and item structure cached. */
const ARTICLE_TEXT_CACHE_LIMIT = 16

/**
 * Paragraph and item structure of an article text, parsed once and reused.
 *
 * The cache is keyed by the text and holds a bounded window, so one-off texts
 * do not stay retained.
 * @param text - the transcribed article text.
 * @returns the structure, built on first use.
 */
function articleTextStructure(text: string): ArticleTextStructure {
  const cached = articleTextStructures.get(text)
  if (cached !== undefined) return cached
  const structure: ArticleTextStructure = { spans: paragraphSpans(text), parsed: null }
  articleTextStructures.set(text, structure)
  if (articleTextStructures.size > ARTICLE_TEXT_CACHE_LIMIT) {
    articleTextStructures.delete(articleTextStructures.keys().next().value as string)
  }
  return structure
}

/**
 * Parse the item markers of every paragraph span, reusing the cached result.
 * @param structure - the article's cached paragraph structure.
 * @returns the spans with their parsed items and marker status.
 */
function parsedSpans(structure: ArticleTextStructure): ParsedSpan[] {
  if (structure.parsed !== null) return structure.parsed
  const parsed = structure.spans.map(span => ({ span, ...parseItems(span.text) }))
  structure.parsed = parsed
  return parsed
}

/**
 * The text a paragraph- or item-level citation is decided against.
 *
 * Paragraph existence comes from the entry's `paragraphs` list: a cited
 * paragraph is isolated only when the list is 1..N and the text has one
 * paragraph span per listed paragraph, in order. An item is isolated only when
 * its host paragraph's text carries a matching item marker. A citation that
 * names a paragraph or item the structure cannot locate fails closed with
 * `unverified` or `missingItem`; it never falls back to the whole article.
 * @param entry - the indexed article.
 * @param reference - the cited paragraph and item, when the citation names them.
 * @returns the match text, the sibling spans, and the missing or unverified reason.
 */
export function articleCitationFocus(
  entry: { article: number; amendment?: number; paragraphs?: number[]; text: string },
  reference: { amendment?: number; paragraph?: number; item?: number; subitem?: number },
): ArticleCitationFocus {
  const structure = articleTextStructure(entry.text)
  const spans = structure.spans
  const listed = entry.paragraphs
  const aligned = listed !== undefined
    && spans.length === listed.length
    && listed.every((number, index) => number === index + 1)
  const citedParagraph = reference.paragraph
  const citedItem = reference.item
  const citedSubitem = reference.subitem
  const label = articleLabel({ article: entry.article, ...(reference.amendment === undefined ? {} : { amendment: reference.amendment }) })
  const paragraphLabel = citedParagraph === undefined ? '' : `第 ${citedParagraph} 款`
  const whole = { text: entry.text, narrowed: false, siblings: [], missingItem: null, unverified: null }
  if (citedSubitem !== undefined) {
    return { ...whole, unverified: `${label}的索引未转录目（subitem）结构，无法核验第 ${citedSubitem} 目` }
  }
  if (citedParagraph !== undefined) {
    if (listed === undefined) {
      return { ...whole, unverified: `${label}未登记款数（paragraphs），尚未核验第 ${citedParagraph} 款` }
    }
    if (!aligned) {
      return { ...whole, unverified: `${label}的正文分段与索引登记的 ${listed.length} 款无法对齐，尚未核验第 ${citedParagraph} 款` }
    }
    if (!listed.includes(citedParagraph)) {
      return { ...whole, unverified: `${label}索引载明共 ${listed.length} 款，不含第 ${citedParagraph} 款` }
    }
  } else if (citedItem !== undefined && listed !== undefined && !aligned) {
    return { ...whole, unverified: `${label}的正文分段与索引登记的 ${listed.length} 款无法对齐，尚未核验所引项` }
  }

  const host = citedParagraph === undefined ? undefined : spans[citedParagraph - 1]
  if (citedItem === undefined) {
    if (host === undefined) return whole
    return {
      text: host.text,
      narrowed: true,
      siblings: spans
        .filter(candidate => candidate.paragraph !== host.paragraph)
        .map(candidate => ({
          label: `${label}第 ${candidate.paragraph} 款`,
          text: candidate.text,
        })),
      missingItem: null,
      unverified: null,
    }
  }

  const candidates = host === undefined
    ? parsedSpans(structure)
    : [{ span: host, ...parseItems(host.text) }]
  const scopeLabel = host === undefined ? label : `${label}${paragraphLabel}`
  const matches = candidates.flatMap(candidate => candidate.items
    .filter(item => item.item === citedItem)
    .map(item => ({ span: candidate.span, item })))
  const [match] = matches
  if (match !== undefined && matches.length === 1) {
    const siblings = candidates.flatMap(candidate => candidate.items
      .filter(item => !(candidate.span.paragraph === match.span.paragraph && item.item === match.item.item))
      .map(item => ({
        label: host === undefined
          ? `${label}第 ${candidate.span.paragraph} 款第 ${item.item} 项`
          : `${label}${paragraphLabel}第 ${item.item} 项`,
        text: item.text,
      })))
    return { text: match.item.text, narrowed: true, siblings, missingItem: null, unverified: null }
  }
  if (matches.length > 1) {
    const paragraphs = [...new Set(matches.map(match => match.span.paragraph))].join('、')
    return {
      ...whole,
      unverified: host === undefined
        ? `${label}第 ${citedItem} 项在第 ${paragraphs} 款重复出现，请写明款号`
        : `${scopeLabel}的第 ${citedItem} 项重复出现，无法确定对应文本`,
    }
  }
  if (candidates.some(candidate => candidate.hasUnparseableMarker)) {
    return { ...whole, unverified: `${scopeLabel}的项标记无法解析，无法核验第 ${citedItem} 项` }
  }
  if (candidates.every(candidate => candidate.items.length === 0)) {
    return { ...whole, unverified: `${scopeLabel}的转录文本未保留项结构，无法核验第 ${citedItem} 项` }
  }
  return {
    ...whole,
    missingItem: `${scopeLabel}的正文不含第 ${citedItem} 项`,
  }
}

/** Report a cited paragraph the entry knows to be absent, or null when it is consistent. */
function checkNarrowing(reference: { article: number; amendment?: number; paragraph?: number }, entry: DecisionArticle): string | null {
  if (reference.paragraph === undefined || entry.paragraphs === undefined) return null
  if (!entry.paragraphs.every((number, index) => number === index + 1)) return null
  if (entry.paragraphs.includes(reference.paragraph)) return null
  return `${articleLabel(reference)}索引载明共 ${entry.paragraphs.length} 款，不含第 ${reference.paragraph} 款`
}

/**
 * Decide an article whose entry is transcribed, against the proposition the
 * citation is offered in support of.
 *
 * The entry itself must carry the proposition first, by its topic keywords or by
 * its own transcribed wording. Only when it does not, and another entry carries
 * it by its transcribed text, or by a topic that names a substantial part of the
 * proposition or whose entry's text is closer, is the citation reported as a
 * mismatch — so a proposition
 * reworded around a synonym this index cannot see is reported as undecided
 * rather than as a contradiction, and a shared subject word alone never accuses
 * the citation of naming the wrong entry. A citation narrowed to a paragraph or
 * item is contradicted only by another entry's transcribed text: topic keywords
 * describe a whole article and cannot decide one paragraph.
 * @param reference - the parsed reference.
 * @param entry - the indexed entry the reference resolved to.
 * @param text - the entry's transcribed text, which the caller has established is present.
 * @param sourceDoc - the recorded source, which the caller has established is present.
 * @param baseline - the law's baseline, whose other entries are the competing homes.
 * @param options - the proposition and the support threshold.
 * @returns the verdict, with the reason and the entry it used.
 */
function decideTranscribed<TEntry extends DecisionArticle>(
  reference: { article: number; amendment?: number; paragraph?: number; item?: number; subitem?: number },
  entry: TEntry,
  text: string,
  sourceDoc: string,
  baseline: ArticleBaseline & { articles: readonly TEntry[] },
  options: ArticleProposition,
  focus: ArticleCitationFocus,
  threshold: number,
): ArticleVerdict<TEntry> {
  const paragraph = focus.narrowed && reference.paragraph !== undefined ? `第 ${reference.paragraph} 款` : ''
  const item = focus.narrowed && reference.item !== undefined ? `第 ${reference.item} 项` : ''
  const subitem = focus.narrowed && reference.subitem !== undefined ? `第 ${reference.subitem} 目` : ''
  const validReason = `与《${baseline.law}》${articleLabel(reference)}${paragraph}${item}${subitem}一致（来源：${sourceDoc}）`
  const proposition = options.proposition?.trim()
  if (proposition === undefined || proposition === '') return { decision: 'valid', reason: validReason, entry }
  const entries = comparableEntriesForLaw(baseline.articles, baseline.law)
  const index = articleIndex(baseline, entries)
  const overlap = textOverlap(index, proposition, text)
  // A citation narrowed to a paragraph or item is supported only by that text.
  // The article's topic keywords name the whole article, so they must not make
  // another paragraph's proposition pass.
  if ((!focus.narrowed && topicOverlap(propositionTopics(entry.topics, baseline.law), proposition))
    || overlap >= threshold) {
    return { decision: 'valid', reason: validReason, entry }
  }
  const sibling = focus.siblings
    .map(candidate => ({ candidate, overlap: textOverlap(index, proposition, candidate.text) }))
    .find(scored => scored.overlap >= threshold)
  if (sibling !== undefined) {
    return {
      decision: 'mismatch',
      reason: supportMismatchReason(baseline.law, proposition, [{
        label: sibling.candidate.label,
        textBacked: true,
        evidence: `原文「${truncateProposition(sibling.candidate.text)}」；字面重合 ${formatPercent(sibling.overlap)}`,
      }]),
      entry,
    }
  }
  const elsewhere = findCompetingEntries(entries, index, proposition, threshold, articleLabel(entry), overlap)
  // A paragraph- or item-level citation is decided by that text alone; an
  // entry's topic keywords describe its whole article, so they cannot prove
  // another paragraph or article is the intended home.
  const competing = focus.narrowed ? elsewhere.filter(carrier => carrier.textBacked) : elsewhere
  if (competing.length > 0) {
    return { decision: 'mismatch', reason: supportMismatchReason(baseline.law, proposition, competing), entry }
  }
  return {
    decision: 'unmatched',
    reason: `所引条目的文本与命题「${truncateProposition(proposition)}」的字面重合 ${formatPercent(overlap)}，低于支撑阈值 ${formatPercent(threshold)}，且本索引中没有其他条目承载该命题——释义式措辞或覆盖多条引用的复合命题会落在此判定：请核对条号，或按条文原文改写命题、一条引用只配一条命题`,
    entry,
  }
}

/**
 * Decide an article the index does not hold. Only a verified article ceiling
 * proves a number does not exist; beyond an unverified ceiling the answer is
 * that nothing here can say.
 * @param reference - the parsed reference.
 * @param baseline - the law's baseline.
 * @returns the verdict, without an entry.
 */
function articleGap(
  reference: { article: number; amendment?: number },
  baseline: ArticleBaseline,
): ArticleVerdict<never> {
  if (baseline.maxArticle !== null && baseline.maxVerifiedOn !== null && reference.article > baseline.maxArticle) {
    return {
      decision: 'out-of-range',
      reason: `《${baseline.law}》共 ${baseline.maxArticle} 条，${articleLabel(reference)}不存在`,
    }
  }
  if (baseline.maxArticle !== null && reference.article > baseline.maxArticle) {
    return {
      decision: 'unverified',
      reason: `${articleLabel(reference)}超出索引声明的上限 ${baseline.maxArticle} 条，但该上限本身尚未核验`,
    }
  }
  return { decision: 'not-indexed', reason: `《${baseline.law}》${articleLabel(reference)}不在索引中` }
}

/**
 * Decide one statute-article citation against its law's baseline.
 * @param reference - the parsed reference.
 * @param baseline - the law's baseline.
 * @param entry - the indexed entry the reference resolved to, or undefined.
 * @param options - the proposition and the support threshold.
 * @returns the verdict, with the entry it used when one was found.
 */
export function decideArticleCitation<TEntry extends DecisionArticle>(
  reference: { article: number; amendment?: number; paragraph?: number; item?: number; subitem?: number },
  baseline: ArticleBaseline & { articles: readonly TEntry[] },
  entry: TEntry | undefined,
  options: ArticleProposition,
): ArticleVerdict<TEntry> {
  const threshold = resolveSupportThreshold(options.supportThreshold)
  if (entry === undefined) return articleGap(reference, baseline)
  if (entry.verifiedOn === null || entry.text === null || entry.sourceDoc === null) {
    return {
      decision: 'unverified',
      reason: `《${baseline.law}》${articleLabel(reference)}已索引，但条文尚未转录核验（条目主题：${entry.topics.join('、')}）`,
      entry,
    }
  }
  const narrowing = checkNarrowing(reference, entry)
  if (narrowing !== null) return { decision: 'mismatch', reason: narrowing, entry }
  const text = entry.text
  const focus = articleCitationFocus({
    article: entry.article,
    ...(entry.amendment === undefined ? {} : { amendment: entry.amendment }),
    ...(entry.paragraphs === undefined ? {} : { paragraphs: entry.paragraphs }),
    text,
  }, reference)
  if (focus.unverified !== null) return { decision: 'unverified', reason: focus.unverified, entry }
  if (focus.missingItem !== null) return { decision: 'mismatch', reason: focus.missingItem, entry }
  return decideTranscribed(reference, entry, focus.text, entry.sourceDoc, baseline, options, focus, threshold)
}
