/**
 * Shared types of the legal-law baseline: the reference forms the model and
 * the rule assets use, the indexed entries an asset file declares, and the
 * verdict a citation receives.
 * @module @deepseek-ai/dsh-legal-law/types
 */

import type { IndexedArticle } from '@deepseek-ai/dsh-index-asset'
import type { LegalLawReferenceParser } from './reference.ts'

/**
 * Law documents the index covers.
 *
 * Dynamically expanded: any statute name string is accepted.
 * {@link legalLawNames} in `baseline.ts` lists the names the parser currently
 * recognizes, including every name a loaded asset declares; new laws can be
 * added without a type change.
 */
export type LegalLawName = string

/**
 * A reference to one article of a statute, optionally narrowed to a paragraph
 * and an item.
 */
export type LegalLawArticleReference = {
  kind: 'law-article'
  law: LegalLawName
  /** Article number, as an integer. */
  article: number
  /** Correction-article ordinal (条之一/之二), when the reference names one. */
  amendment?: number
  /** Paragraph (款) number when the reference names one. */
  paragraph?: number
  /** Item (项) number when the reference names one. */
  item?: number
  /** Subitem (目) number when the reference names one. */
  subitem?: number
  /** The reference exactly as it appeared in the source text. */
  raw: string
}

/** Any reference the baseline can resolve. */
export type LegalLawReference = LegalLawArticleReference

/**
 * One indexed article: the shipped-index entry type from
 * `@deepseek-ai/dsh-index-asset`. The legal and patent indexes read the
 * same entry shape, so both domains share one definition of `text`,
 * `sourceDoc`, and `verifiedOn` rather than two same-shaped declarations.
 */
export type LegalArticleEntry = IndexedArticle

/**
 * One law document's index.
 */
export type LegalLawBaseline = {
  law: LegalLawName
  /** Document title. */
  document: string
  /** Revision the index targets, or null while it has not been stated. */
  revision: string | null
  /**
   * Highest article number the law has, or null while it has not been verified.
   * A reference beyond a verified ceiling is out of range; beyond an unverified
   * ceiling it is only unverified.
   */
  maxArticle: number | null
  /** Date `maxArticle` was checked against `maxSource`, or null. */
  maxVerifiedOn: string | null
  /** Where the ceiling came from. */
  maxSource: string | null
  /** Indexed articles, ascending by article number. */
  articles: LegalArticleEntry[]
}

/** One law's row in the index manifest: which file holds it and what it is called. */
export type LegalLawIndexEntry = {
  /** Law name the citation parser produces. */
  law: LegalLawName
  /** Document title; its form without a trailing parenthetical is a citation alias. */
  document: string
  /** Index file name inside the index directory. */
  file: string
}

/** Every law a deployed index carries, keyed by law name. */
export type LegalLawManifest = ReadonlyMap<LegalLawName, LegalLawIndexEntry>

/**
 * A legal-law index read through its manifest: the law names and file names
 * stay cheap to obtain, and a law's articles are parsed only when a citation
 * names it.
 */
export type LegalLawIndex = {
  /**
   * The reference parser bound to this index's manifest. Its name table and
   * compiled patterns belong to this instance and do not change when another
   * index loads. Hand-built test doubles may omit it; the tool then uses the
   * process-wide default parser.
   */
  readonly references?: LegalLawReferenceParser
  /**
   * Read the manifest and teach this index's reference parser every law name
   * and document title it declares. The first call reads the manifest; a failed
   * read leaves the next call free to retry.
   * @param signal - caller cancellation.
   * @returns the law names the index carries, frozen in manifest order.
   */
  loadNames(signal?: AbortSignal): Promise<readonly LegalLawName[]>
  /**
   * Load the article data for the named laws.
   * @param laws - law names to load; names the manifest does not list are absent from the result.
   * @param signal - caller cancellation; an abort ends this caller's wait while a read another caller shares continues.
   * @returns the baselines for the requested laws the index carries.
   */
  load(laws: Iterable<LegalLawName>, signal?: AbortSignal): Promise<Map<LegalLawName, LegalLawBaseline>>
}

/** Verdict for one citation. */
export type LegalCitationDecision =
  /** Indexed, text verified, and the proposition (when given) matches. */
  | 'valid'
  /** Indexed and verified, but the claimed proposition does not match the entry. */
  | 'mismatch'
  /** Indexed and verified, but neither the entry nor any other matches the proposition lexically. */
  | 'unmatched'
  /** Beyond the law's verified article ceiling. */
  | 'out-of-range'
  /** Not present in the index at all. */
  | 'not-indexed'
  /** Indexed, but its text, its recorded source, or its verification date is missing. */
  | 'unverified'

/** One citation's verdict, with the reason and the entry it was decided against. */
export type LegalCitationFinding = {
  /** The reference as written. */
  raw: string
  /** The parsed reference. */
  reference: LegalLawReference
  decision: LegalCitationDecision
  /** Why the decision was reached, in the model's language. */
  reason: string
  /** The indexed entry the decision used, when one was found. */
  entry?: LegalArticleEntry
}

/** How a decision is turned into a tool result. */
export type LegalCitationPolicy = 'block' | 'warn' | 'allow'

/** Per-decision policy, so a deployment chooses which gaps may pass. */
export type LegalCitationPolicySet = {
  /**
   * Policy for `mismatch`: the entry itself does not carry the proposition, and
   * either the cited paragraph does not exist or another entry of the same law
   * does carry it.
   */
  mismatch: LegalCitationPolicy
  /** Policy for `unmatched`: no entry of the law carries the proposition, so nothing here decides it. */
  unmatched: LegalCitationPolicy
  /** Policy for `out-of-range`. */
  outOfRange: LegalCitationPolicy
  /** Policy for `not-indexed`. */
  notIndexed: LegalCitationPolicy
  /** Policy for `unverified`. */
  unverified: LegalCitationPolicy
}
