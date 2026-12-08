/**
 * Case-anchor index contract.
 *
 * The index ships as `assets/case-anchors.json`, generated offline from the
 * cnlaw decision sidecar by `scripts/generate-case-anchors.py`. Each anchor is
 * one decision summary the corpus already carries; selection is deterministic
 * keyword grouping, not human verification. A reexamination or invalidation
 * decision is persuasive material, not a source of law: an anchor is never a
 * rule's `legalBasis`, and a produced document cites the Guidelines, not this
 * index.
 * @module @deepseek-ai/dsh-patent-knowledge/case-anchors/types
 */

/** One selected decision summary. */
export type CaseAnchor = {
  /** Decision number, or the source file stem when the corpus recorded none. */
  id: string
  /** Normalized statute labels, e.g. `A22.3` or `R23.2`. */
  basis: readonly string[]
  /** Topic name, e.g. `创造性`. */
  topic: string
  /** Subtopic within the topic, e.g. `技术启示`; `其他` when no keyword matched. */
  subtopic: string
  /** The decision summary exactly as the corpus carries it. */
  proposition: string
  /** Administrative decision number. */
  decisionNumber: string
  /** Case number (the `4W…`/`5W…` series). */
  caseNumber: string
  /** `无效` or `复审`. */
  decisionType: string
  /** The decision's outcome, e.g. `维持专利权有效`. */
  result: string
  /** Title of the invention the decision concerns. */
  inventionName: string
  /** Corpus-relative source path, keeping the last two segments. */
  sourcePath: string
}

/**
 * A query over the shipped anchors. Both filters are optional; without one the
 * index returns its anchors in stored order, newest decision number first
 * within each topic.
 */
export type CaseAnchorQuery = {
  /** Topic name (`创造性`) or subtopic name (`技术启示`); exact after trimming. */
  topic?: string
  /** Normalized statute label (`A22.3`); exact after trimming. */
  basis?: string
  /** Result cap (default 8, at most 30). */
  limit?: number
}

/** The generated index file. */
export type CaseAnchorsDocument = {
  /** Format version; the loader accepts only 1. */
  version: number
  /** Where the anchors came from and how they were selected. */
  source: {
    corpus: string
    records: number
    selection: string
    note: string
  }
  /** Selection counters recorded by the generator. */
  stats: {
    scanned: number
    selected: number
    skipped: Record<string, number>
    perTopic: number
  }
  anchors: CaseAnchor[]
}
