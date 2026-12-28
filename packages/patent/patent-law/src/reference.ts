/**
 * Law-reference parsing and formatting.
 *
 * Chinese patent citations arrive in mixed forms: decimal article numbers
 * (`专利法第22条第3款`), written numbers (`专利法第二十二条第三款`), the compact
 * examination form (`A22.3`), and guideline section paths
 * (`审查指南第二部分第四章3.2.1.1`). Everything downstream compares one
 * normalized reference, so the reference grammar lives here and nowhere else;
 * the numeral reader itself is shared with the patent-domain library.
 * @module @deepseek-ai/dsh-patent-law/reference
 */

import {
  ARTICLE_NUMBER_SOURCE,
  expandReferenceCandidates,
  formatArticleCitation,
  formatCnNumber,
  narrowed,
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
} from '@deepseek-ai/dsh-patent-core'
import type { LawReference, StatuteName } from './types.ts'

export { formatCnNumber, parseCnNumber }

const STATUTE_NAMES: ReadonlyMap<string, StatuteName> = new Map([
  ['中华人民共和国专利法实施细则', '专利法实施细则'],
  ['专利法实施细则', '专利法实施细则'],
  ['实施细则', '专利法实施细则'],
  ['中华人民共和国专利法', '专利法'],
  ['专利法', '专利法'],
  ['细则', '专利法实施细则'],
  ['最高人民法院关于审理专利授权确权行政案件适用法律若干问题的规定（一）', '最高人民法院关于审理专利授权确权行政案件适用法律若干问题的规定（一）'],
  ['最高人民法院关于审理专利纠纷案件适用法律问题的若干规定', '最高人民法院关于审理专利纠纷案件适用法律问题的若干规定'],
  ['最高人民法院关于审理侵犯专利权纠纷案件应用法律若干问题的解释', '最高人民法院关于审理侵犯专利权纠纷案件应用法律若干问题的解释'],
  ['最高人民法院关于审理侵犯专利权纠纷案件应用法律若干问题的解释（二）', '最高人民法院关于审理侵犯专利权纠纷案件应用法律若干问题的解释（二）'],
  ['最高人民法院关于审理涉专利权评价报告案件适用法律问题的批复', '最高人民法院关于审理涉专利权评价报告案件适用法律问题的批复'],
  ['最高人民法院关于审理申请注册的药品相关的专利权纠纷民事案件适用法律若干问题的规定', '最高人民法院关于审理申请注册的药品相关的专利权纠纷民事案件适用法律若干问题的规定'],
  ['最高人民法院关于审理侵害知识产权民事纠纷案件适用惩罚性赔偿的解释', '最高人民法院关于审理侵害知识产权民事纠纷案件适用惩罚性赔偿的解释'],
  ['专利代理管理办法', '专利代理管理办法'],
  ['专利实施强制许可办法', '专利实施强制许可办法'],
  ['专利权质押登记办法', '专利权质押登记办法'],
  ['专利标识标注办法', '专利标识标注办法'],
  ['专利行政执法办法', '专利行政执法办法'],
  ['关于规范专利申请行为的若干规定', '关于规范专利申请行为的若干规定'],
  ['用于专利程序的生物材料保藏办法', '用于专利程序的生物材料保藏办法'],
  ['专利申请号标准', '专利申请号标准'],
])

// Citations are NFKC-normalized before matching, so the table keys are too: the
// official titles write （二） in full width and the normalized text writes (二).
const STATUTE_ALIASES: ReadonlyMap<string, StatuteName> = new Map(
  [...STATUTE_NAMES].map(([name, law]) => [name.normalize('NFKC'), law]),
)

/**
 * The law names as one alternation. Longest first, so 解释（二） wins over 解释 and
 * 专利法实施细则 over 专利法 at the same position.
 */
const STATUTE_NAME_PATTERN = [...STATUTE_ALIASES.keys()]
  .sort((left, right) => right.length - left.length)
  .map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|')

/** Number written in Chinese numerals or Arabic digits. */
const NUMBER = ARTICLE_NUMBER_SOURCE

// The house style separates Chinese text from digits with spaces (专利法第 22 条第 3
// 款), and a source copied out of a PDF may use full-width digits. Both are
// normalized before matching, so the grammar below allows whitespace at every
// token joint and receives ASCII digits.
const STATUTE_PATTERN = new RegExp(
  `(?<law>${STATUTE_NAME_PATTERN})${STATUTE_ARTICLE_SUFFIX}`,
  'g',
)

const GUIDELINE_PREFIX_PATTERN = /(?:专利审查指南|审查指南)\s*》?\s*/g
const GUIDELINE_PART_PATTERN = new RegExp(`^第\\s*(${NUMBER})\\s*部分`)
const GUIDELINE_CHAPTER_PATTERN = new RegExp(`^\\s*第\\s*(${NUMBER})\\s*章`)
const GUIDELINE_TAIL_PATTERN = /^\s*第?\s*([0-9]+(?:\.[0-9]+)*)\s*节?/
const RIGHT_IDENTIFIER_CHAR = /^(?:[A-Za-z0-9_]|[.．][0-9]|[.．][.．])/
const CJK_OR_IDENTIFIER_AFTER = /^(?:[A-Za-z0-9_\u4e00-\u9fff]|[.．][0-9]|[.．][.．])/

/**
 * Compact examination token, e.g. `A22.3`. Capture the maximal digit/dot token
 * first and validate the complete shape afterwards, so an invalid suffix can
 * never backtrack into the bare article prefix.
 */
const COMPACT_TOKEN_PATTERN = /(?<![0-9A-Za-z])A[0-9]+(?:\.[0-9]+)*/g
const COMPACT_VALID_PATTERN = /^A([0-9]{1,3})(?:\.([0-9]{1,2}))?$/

/** The groups {@link STATUTE_PATTERN} always captures, typed for direct use. */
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

/** Parsed guideline section at a prefix match. */
type GuidelineCandidate = { start: number; end: number; path: string }

/** One parsed candidate with its span in the scanned text. */
type Candidate = { start: number; end: number; reference: LawReference }

/**
 * Parse one reference standing alone in `text`.
 *
 * The whole text must be the reference, ignoring surrounding punctuation, so a
 * citation embedded in a sentence is found through {@link extractLawReferences}
 * instead.
 * @param text - the candidate reference text.
 * @returns the parsed reference, or null when the text is not exactly one.
 */
export function parseLawReference(text: string): LawReference | null {
  const trimmed = trimPunctuation(normalizeCitationText(text))
  if (trimmed === '') return null
  // A written reference keeps its closing book-title mark (专利法》第二十二条), which
  // the extracted form drops, so compare against the mark-free text.
  const comparable = stripBookMarks(trimmed)
  const extracted = extractLawReferences(trimmed)
  const [only] = extracted
  return extracted.length === 1 && only !== undefined && only.raw === comparable ? only : null
}

/**
 * Record one pattern match and the reference it resolved to, so every arm of the
 * extractor reports its span the same way.
 * @param candidates - the candidate list being built.
 * @param match - the pattern match.
 * @param reference - the reference the match resolved to.
 */
function addCandidate(candidates: Candidate[], match: RegExpExecArray, reference: LawReference): void {
  candidates.push({
    start: match.index,
    end: match.index + match[0].length,
    reference,
  })
}

/**
 * Resolve the references that follow `base` in the same sentence and inherit
 * its law, article, paragraph, or item.
 * @param text - the normalized text.
 * @param base - the base match whose context is inherited.
 * @param limit - the end of the gap to scan.
 * @returns the continuation candidates.
 */
function readContinuations(text: string, base: Candidate, limit: number): Candidate[] {
  if (base.reference.kind !== 'law-article') return []
  const articleBase = { start: base.start, end: base.end, reference: base.reference }
  return readArticleContinuations(text, articleBase, limit)
}

/** Parse one guideline section starting at a prefix match, enforcing its right boundary. */
function guidelineCandidates(normalized: string): GuidelineCandidate[] {
  const candidates: GuidelineCandidate[] = []
  for (const match of normalized.matchAll(GUIDELINE_PREFIX_PATTERN)) {
    const start = match.index
    let cursor = start + match[0].length
    const part = GUIDELINE_PART_PATTERN.exec(normalized.slice(cursor))
    if (part === null || part[1] === undefined) continue
    cursor += part[0].length
    let chapter: string | undefined
    const chapterMatch = GUIDELINE_CHAPTER_PATTERN.exec(normalized.slice(cursor))
    if (chapterMatch !== null && chapterMatch[1] !== undefined) {
      chapter = chapterMatch[1]
      cursor += chapterMatch[0].length
    }
    let tail: string | undefined
    const tailMatch = GUIDELINE_TAIL_PATTERN.exec(normalized.slice(cursor))
    if (tailMatch !== null && tailMatch[1] !== undefined) {
      tail = tailMatch[1]
      cursor += tailMatch[0].length
    }
    if (RIGHT_IDENTIFIER_CHAR.test(normalized.slice(cursor))) continue
    const path = guidelinePath(part[1], chapter, tail)
    if (path === null) continue
    candidates.push({ start, end: cursor, path })
  }
  return candidates
}

/** Parsed text with every recognized occurrence span and the deduplicated references. */
function parseReferences(text: string): {
  expanded: Candidate[]
  references: LawReference[]
} {
  const normalized = normalizeCitationText(text)
  const candidates: Candidate[] = []

  for (const match of normalized.matchAll(STATUTE_PATTERN)) {
    const groups = match.groups as StatuteGroups
    // A number the pattern allows but the numeral parser rejects, e.g. 第十十条.
    const law = STATUTE_ALIASES.get(groups.law)
    /* v8 ignore next -- the pattern is built from the alias map keys */
    if (law === undefined) continue
    candidates.push(...readStatuteArticleCandidates(match, groups, law))
  }

  for (const guideline of guidelineCandidates(normalized)) {
    const rawSpan = normalized.slice(guideline.start, guideline.end)
    candidates.push({
      start: guideline.start,
      end: guideline.end,
      reference: {
        kind: 'guideline-section',
        law: '专利审查指南',
        path: guideline.path,
        raw: stripBookMarks(rawSpan),
      },
    })
  }

  for (const match of normalized.matchAll(COMPACT_TOKEN_PATTERN)) {
    const raw = match[0]
    const end = match.index + raw.length
    const shape = COMPACT_VALID_PATTERN.exec(raw)
    if (shape === null || shape[1] === undefined) continue
    if (CJK_OR_IDENTIFIER_AFTER.test(normalized.slice(end))) continue
    const article = Number.parseInt(shape[1], 10)
    const fields = narrowed(shape[2], undefined)
    if (article < 1 || fields === null) continue
    addCandidate(candidates, match, {
      kind: 'law-article',
      law: '专利法',
      article,
      ...fields,
      raw,
    })
  }

  candidates.sort((a, b) => a.start - b.start)
  const expanded = expandReferenceCandidates(
    candidates,
    normalized.length,
    (candidate, limit) => readContinuations(normalized, candidate, limit),
  )
  const seen = new Set<string>()
  const references: LawReference[] = []
  for (const candidate of expanded) {
    const key = referenceIdentity(candidate.reference)
    if (seen.has(key)) continue
    seen.add(key)
    references.push(candidate.reference)
  }
  return { expanded, references }
}

/**
 * Extract every law reference in `text`, in order of appearance and deduplicated
 * by the provision it resolves to. The three base patterns match disjoint spans,
 * so they only need ordering; a pass over the gap between two base matches then
 * resolves the references that inherit their context (`、第23条`, `、第3款`).
 * @param text - the text to scan.
 * @returns the parsed references.
 */
export function extractLawReferences(text: string): LawReference[] {
  return parseReferences(text).references
}

/**
 * Stable identity of a resolved reference: the law plus the narrowest cited
 * article/paragraph/item/subitem, or the guideline path.
 * @param reference - the resolved reference.
 * @returns a string equal for two references to the same provision.
 */
function referenceIdentity(reference: LawReference): string {
  if (reference.kind === 'guideline-section') return `guideline:${reference.path}`
  const article = reference.amendment === undefined ? String(reference.article) : `${reference.article}之${reference.amendment}`
  return `article:${reference.law}:${article}:${reference.paragraph ?? ''}:${reference.item ?? ''}:${reference.subitem ?? ''}`
}

/**
 * A fragment that looks like a citation but was not resolved: an article,
 * paragraph, item, or subitem number, a malformed range/list, or the compact
 * examination form.
 */
const COMPACT_UNRECOGNIZED_SOURCE = 'A[0-9]+(?:\\.[0-9]+)*(?:\\.[.0-9]+)?[A-Za-z0-9_]*'
const GUIDELINE_UNRECOGNIZED_SOURCE = '(?:专利审查指南|审查指南)\\s*》?\\s*'
  + `第\\s*${NUMBER}\\s*部分`
  + `(?:\\s*第\\s*${NUMBER}\\s*章)?`
  + '(?:\\s*第?\\s*[0-9]+(?:\\.[0-9]+)*(?:\\.[.0-9]+)?(?:[A-Za-z0-9_]+)?\\s*节?)?'
const UNRECOGNIZED_PATTERN = new RegExp(
  UNRECOGNIZED_ARTICLE_TOKEN_SOURCE
  + `|(?<![0-9A-Za-z])${COMPACT_UNRECOGNIZED_SOURCE}`
  + `|${GUIDELINE_UNRECOGNIZED_SOURCE}`,
  'g',
)

/** Scan unrecognized fragments with exact recognized spans and summary counts. */
function scanSummary(text: string, recognized: readonly LawReference[]): UnrecognizedReferenceSummary {
  return scanUnrecognizedReferenceCandidates(
    text,
    recognized,
    UNRECOGNIZED_PATTERN,
    parseReferences(text).expanded,
    referenceIdentity,
  )
}

/**
 * List the citation-like fragments in `text` that the parser did not resolve.
 *
 * The tool reports these instead of leaving them invisible: a text whose first
 * citation was recognized but whose later citation was not must not read as a
 * complete check. A fragment already carried by a recognized reference is not
 * reported.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @returns the unresolved fragments, deduplicated and capped at ten.
 */
export function scanUnrecognizedCitations(text: string, recognized: readonly LawReference[]): string[] {
  return scanSummary(text, recognized).items
}

/**
 * Scan unrecognized fragments with distinct and occurrence counts.
 * @param text - the text that was scanned.
 * @param recognized - the references the parser resolved.
 * @returns the display list and totals.
 */
export function scanUnrecognizedCitationsSummary(
  text: string,
  recognized: readonly LawReference[],
): UnrecognizedReferenceSummary {
  return scanSummary(text, recognized)
}

/**
 * Render a reference the way a formal Chinese document writes it, e.g.
 * `《专利法》第二十二条第三款`.
 * @param reference - the reference to render.
 * @returns the rendered text.
 */
export function formatLawReference(reference: LawReference): string {
  if (reference.kind === 'guideline-section') return `《专利审查指南》${reference.path}`
  return formatArticleCitation(reference)
}

/** Normalize a guideline match into a section path, or null when the part is unreadable. */
function guidelinePath(part: string, chapter: string | undefined, tail: string | undefined): string | null {
  const partValue = parseCnNumber(part)
  if (partValue === null || partValue < 1) return null
  const chapterValue = chapter === undefined ? null : parseCnNumber(chapter)
  if (chapter !== undefined && (chapterValue === null || chapterValue < 1)) return null
  const chapterText = chapterValue === null ? '' : `第${formatCnNumber(chapterValue)}章`
  return `第${formatCnNumber(partValue)}部分${chapterText}${tail ?? ''}`
}
