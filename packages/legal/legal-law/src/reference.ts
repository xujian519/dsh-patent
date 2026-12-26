/**
 * Legal-law reference parsing and formatting.
 *
 * Chinese legal citations arrive in mixed forms: `民法典第143条`, `民法典第一百四十三条`,
 * `民事诉讼法第66条第2款`. Everything downstream compares one normalized reference,
 * so the reference grammar lives here and nowhere else; the numeral reader
 * and the citation text helpers are shared through `@deepseek-ai/dsh-law-core`.
 * @module @deepseek-ai/dsh-legal-law/reference
 */

import { escapeRegExp } from '@deepseek-ai/dsh-value'

import {
  articleReferenceIdentity,
  expandReferenceCandidates,
  formatArticleCitation,
  formatCnNumber,
  normalizeCitationText,
  parseCnNumber,
  readArticleContinuations,
  readStatuteArticleCandidates,
  scanUnrecognizedReferenceCandidates,
  STATUTE_ARTICLE_SUFFIX,
  stripBookMarks,
  trimPunctuation,
  UNRECOGNIZED_ARTICLE_TOKEN_SOURCE,
  type UnrecognizedReferenceSummary,
} from '@deepseek-ai/dsh-law-core'
import type { LegalLawName, LegalLawReference } from './types.ts'

export { formatCnNumber, parseCnNumber }

// The house style separates Chinese text from digits with spaces (民法典第 143 条),
// and a source copied out of a PDF may use full-width digits. Both are
// normalized before matching.

/**
 * Built-in full-law-name → short-name pairs used by the statute regex.
 * Index aliases extend this table; using a Map keeps prototype keys such as
 * `constructor` from resolving as a law name.
 */
const STATUTE_NAMES: ReadonlyMap<string, LegalLawName> = new Map([
  ['民法典', '民法典'],
  ['中华人民共和国民法典', '民法典'],
  ['劳动合同法', '劳动合同法'],
  ['中华人民共和国劳动合同法', '劳动合同法'],
  ['公司法', '公司法'],
  ['中华人民共和国公司法', '公司法'],
  ['民事诉讼法', '民事诉讼法'],
  ['中华人民共和国民事诉讼法', '民事诉讼法'],
])

/**
 * Normalize a document title to the alias key the parser builds its pattern
 * from: width-fold, trim, drop a trailing parenthetical annotation, and lower
 * the Latin letters. An empty result means the title names no alias.
 * @param document - a manifest document title.
 * @returns the canonical alias key, or an empty string.
 */
export function legalLawAliasKey(document: string): string {
  return document.normalize('NFKC').trim().replace(/\([^()]*\)$/u, '').trim().toLowerCase()
}

/**
 * Name alternatives one pattern carries. A single pattern listing every known
 * law costs seconds on reuse: V8 compiles a pattern this wide to native code
 * when it runs a second time. Bounded chunks keep each compilation small.
 */
const NAMES_PER_PATTERN = 500

/**
 * Collect every name form the pattern accepts, longest first so a chunk
 * prefers the longer form of a name that is a suffix of another.
 * @param lawNames - short law names to include in the alternation.
 * @param aliases - document titles that resolve to a short law name.
 * @returns the name forms, longest first.
 */
function knownNameForms(
  lawNames: readonly string[],
  aliases: ReadonlyMap<string, LegalLawName>,
): string[] {
  const nameForms = new Set<string>()
  for (const key of STATUTE_NAMES.keys()) nameForms.add(key)
  for (const name of lawNames) nameForms.add(name)
  for (const alias of aliases.keys()) nameForms.add(alias)
  return [...nameForms].sort((a, b) => b.length - a.length)
}

/**
 * Build one statute-matching regex over a list of name forms.
 * @param names - the name forms the pattern accepts.
 * @returns a global RegExp that captures the law name, article, paragraph, item, and subitem.
 */
function buildStatutePattern(names: readonly string[]): RegExp {
  return new RegExp(`(?<law>${names.map(escapeRegExp).join('|')})${STATUTE_ARTICLE_SUFFIX}`, 'g')
}

/**
 * Build one pattern per name chunk.
 * @param lawNames - short law names to include in the alternation.
 * @param aliases - document titles that resolve to a short law name.
 * @returns the chunk patterns that together cover every known name.
 */
function buildStatutePatterns(
  lawNames: readonly string[],
  aliases: ReadonlyMap<string, LegalLawName> = new Map(),
): RegExp[] {
  const sorted = knownNameForms(lawNames, aliases)
  const patterns: RegExp[] = []
  for (let index = 0; index < sorted.length; index += NAMES_PER_PATTERN) {
    patterns.push(buildStatutePattern(sorted.slice(index, index + NAMES_PER_PATTERN)))
  }
  return patterns
}

/** The initial set of law names used before baselines are loaded. */
export const INITIAL_LAW_NAMES: readonly LegalLawName[] = ['民法典', '民事诉讼法', '劳动合同法', '公司法']

/** One immutable parsing environment: its name table, aliases, and compiled patterns. */
type ParserState = {
  patterns: readonly RegExp[]
  aliases: ReadonlyMap<string, LegalLawName>
}

/** Build a parser state from the given names and aliases. */
function buildParserState(
  lawNames: readonly string[],
  aliases: ReadonlyMap<string, LegalLawName> = new Map(),
): ParserState {
  const canonicalAliases = new Map<string, LegalLawName>()
  for (const [title, law] of aliases) {
    const key = legalLawAliasKey(title)
    if (key === '' || key === law) continue
    canonicalAliases.set(key, law)
  }
  return {
    patterns: buildStatutePatterns(lawNames, canonicalAliases),
    aliases: canonicalAliases,
  }
}

/** An instance-scoped legal-law reference parser. */
export type LegalLawReferenceParser = {
  /** Rebuild the parser's name table and aliases. */
  rebuild(lawNames: readonly string[], aliases?: ReadonlyMap<string, LegalLawName>): void
  /** Extract every reference in text, in order of appearance. */
  extract(text: string): LegalLawReference[]
  /** Parse text that must contain exactly one reference. */
  parse(text: string): LegalLawReference | null
  /** List citation-like fragments not covered by the recognized references. */
  scanUnrecognized(text: string, recognized: readonly LegalLawReference[]): string[]
  /** Scan citation-like fragments with distinct and occurrence counts. */
  scanUnrecognizedSummary(text: string, recognized: readonly LegalLawReference[]): UnrecognizedReferenceSummary
}

/** The groups each statute pattern always captures, typed for direct use. */
type StatuteGroups = {
  law: string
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

/** One parsed candidate with its span in the scanned text. */
type Candidate = { start: number; end: number; reference: LegalLawReference }

/** A parsed text with every recognized occurrence span and the deduplicated references. */
type ParsedText = {
  normalized: string
  expanded: Candidate[]
  references: LegalLawReference[]
}

/**
 * Stable identity of a resolved reference.
 * @param reference - the resolved reference.
 * @returns a string equal for two references to the same provision.
 */
function referenceIdentity(reference: LegalLawReference): string {
  return articleReferenceIdentity(
    reference.law,
    reference.article,
    reference.paragraph,
    reference.item,
    reference.amendment,
    reference.subitem,
  )
}

/** Resolve the matched law name through the prototype-safe built-in and alias maps. */
function resolveLawName(matched: string, state: ParserState): LegalLawName {
  const builtIn = STATUTE_NAMES.get(matched)
  if (builtIn !== undefined) return builtIn
  const alias = state.aliases.get(matched) ?? state.aliases.get(legalLawAliasKey(matched))
  if (alias !== undefined) return alias
  return matched
}

/** Parse text under one parser state. */
function parseText(text: string, state: ParserState): ParsedText {
  const normalized = normalizeCitationText(text)
  const matches: RegExpExecArray[] = []
  // Each chunk scans the whole text on its own, so one name nested inside
  // another matches twice; the merge below restores one left-to-right scan.
  for (const pattern of state.patterns) {
    pattern.lastIndex = 0
    for (let match = pattern.exec(normalized); match !== null; match = pattern.exec(normalized)) {
      matches.push(match)
    }
  }
  matches.sort((left, right) => left.index - right.index || right[0].length - left[0].length)

  const candidates: Candidate[] = []
  let scanned = 0
  for (const match of matches) {
    // A name inside the span already consumed would not have matched a single
    // pattern that continues after each match.
    if (match.index < scanned) continue
    scanned = match.index + match[0].length
    const groups = match.groups as StatuteGroups
    const lawName = resolveLawName(groups.law, state)
    candidates.push(...readStatuteArticleCandidates(match, groups, lawName))
  }

  const expanded = expandReferenceCandidates(
    candidates,
    normalized.length,
    (candidate, limit) => readArticleContinuations(normalized, candidate, limit),
  )
  const seen = new Set<string>()
  const references: LegalLawReference[] = []
  for (const candidate of expanded) {
    const key = referenceIdentity(candidate.reference)
    if (seen.has(key)) continue
    seen.add(key)
    references.push(candidate.reference)
  }
  return { normalized, expanded, references }
}

/** A fragment pattern that looks like a citation but was not resolved. */
const UNRECOGNIZED_PATTERN = new RegExp(UNRECOGNIZED_ARTICLE_TOKEN_SOURCE, 'g')

/**
 * Create an instance-scoped legal-law reference parser.
 * @param lawNames - short law names the parser initially recognizes.
 * @param aliases - document titles that resolve to short law names.
 * @returns a parser whose name table and compiled patterns are private to this instance.
 */
export function createLegalLawReferenceParser(
  lawNames: readonly LegalLawName[] = INITIAL_LAW_NAMES,
  aliases: ReadonlyMap<string, LegalLawName> = new Map(),
): LegalLawReferenceParser {
  let state = buildParserState(lawNames, aliases)
  const scanSummary = (
    text: string,
    recognized: readonly LegalLawReference[],
    current: ParserState,
  ): UnrecognizedReferenceSummary => scanUnrecognizedReferenceCandidates(
    text,
    recognized,
    UNRECOGNIZED_PATTERN,
    parseText(text, current).expanded,
    referenceIdentity,
  )
  return {
    rebuild(names, aliasMap = new Map()) {
      state = buildParserState(names, aliasMap)
    },
    extract(text) {
      return parseText(text, state).references
    },
    parse(text) {
      const trimmed = trimPunctuation(normalizeCitationText(text))
      if (trimmed === '') return null
      const comparable = stripBookMarks(trimmed)
      const extracted = parseText(trimmed, state).references
      const [only] = extracted
      return extracted.length === 1 && only !== undefined && only.raw === comparable ? only : null
    },
    scanUnrecognized(text, recognized) {
      return scanSummary(text, recognized, state).items
    },
    scanUnrecognizedSummary(text, recognized) {
      return scanSummary(text, recognized, state)
    },
  }
}

/** Default parser used by the module-level convenience functions. */
const defaultParser = createLegalLawReferenceParser()

/** The process-wide default parser, used for callers that hold baseline maps rather than an index. */
export const legalLawReferenceParser: LegalLawReferenceParser = defaultParser

/**
 * Rebuild the default statute-matching patterns after new baselines have been loaded.
 * @param lawNames - all known short law names.
 * @param aliases - document titles that resolve to a short law name.
 */
export function rebuildStatutePattern(
  lawNames: readonly string[],
  aliases: ReadonlyMap<string, LegalLawName> = new Map(),
): void {
  defaultParser.rebuild(lawNames, aliases)
}

/**
 * Parse one reference standing alone in `text`.
 * @param text - the candidate reference text.
 * @returns the parsed reference, or null when the text is not exactly one.
 */
export function parseLegalLawReference(text: string): LegalLawReference | null {
  return defaultParser.parse(text)
}

/**
 * Extract every legal-law reference in `text`, in order of appearance.
 * @param text - the text to scan.
 * @returns the parsed references.
 */
export function extractLegalLawReferences(text: string): LegalLawReference[] {
  return defaultParser.extract(text)
}

/**
 * List the citation-like fragments in `text` that the parser did not resolve.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @returns the unresolved fragments, deduplicated and capped at ten.
 */
export function scanUnrecognizedLegalCitations(text: string, recognized: readonly LegalLawReference[]): string[] {
  return defaultParser.scanUnrecognized(text, recognized)
}

/**
 * Scan unrecognized fragments with distinct and occurrence counts.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @returns the display list and totals.
 */
export function scanUnrecognizedLegalCitationsSummary(
  text: string,
  recognized: readonly LegalLawReference[],
): UnrecognizedReferenceSummary {
  return defaultParser.scanUnrecognizedSummary(text, recognized)
}

/**
 * Render a reference the way a formal Chinese document writes it.
 * @param reference - the reference to render.
 * @returns the rendered text.
 */
export function formatLegalLawReference(reference: LegalLawReference): string {
  return formatArticleCitation(reference)
}
