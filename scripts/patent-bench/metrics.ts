/**
 * Scoring functions for the PatentBench datasets.
 *
 * Each function follows the definition published with its dataset so a report
 * is comparable with the PatentBench leaderboard:
 *
 * - Novelty: `top@K` (hit indicator) and `recall@K` for K = 1..100, with the
 *   ground truth being `pn_x ∪ pn_family_x`, or the family-expanded union when
 *   results are collapsed by patent family.
 * - FTO: `hit rate@K` and `PRES@N`, matching risk patents by application number.
 * - Invalidity: `Hit@K` and `Recall@K` over the core (`primary_reference`) and
 *   complete (`invalid_evidence_patent`) reference sets.
 *
 * Identifier matching canonicalizes case and surrounding whitespace and
 * de-duplicates the ranked list, so duplicates cannot push recall above 1.
 *
 * @module patent-bench/metrics
 */

import type { FtoRecord, InvalidityRecord, NoveltyRecord } from './types.ts'

/** One id as a retrieval system may emit it. */
export type RankedId = string | number

/** Per-sample novelty scores, keyed by the reported K cutoffs. */
export type NoveltySampleScore = {
  readonly topAtK: Readonly<Record<number, 0 | 1>>
  readonly recallAtK: Readonly<Record<number, number>>
}

/** Per-sample invalidity scores; `core` is null when the case has no core reference. */
export type InvaliditySampleScore = {
  readonly core: { readonly hit: 0 | 1; readonly recall: number } | null
  readonly complete: { readonly hit: 0 | 1; readonly recall: number }
}

/**
 * Canonicalize a patent or application number for matching.
 * @param value - Identifier emitted by a dataset or retrieval system.
 * @returns Trimmed upper-case text; empty for null or empty input.
 */
export function canonicalizeId(value: RankedId | null | undefined): string {
  if (value === null || value === undefined) return ''
  return String(value).trim().toUpperCase()
}

/**
 * Canonicalize and de-duplicate a sequence, preserving first-seen order.
 * @param values - Ranked identifiers or a ground-truth field.
 * @returns Canonical identifiers without empty strings or repeats.
 */
export function canonicalUnique(values: readonly RankedId[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of values) {
    const canonical = canonicalizeId(value)
    if (canonical === '' || seen.has(canonical)) continue
    seen.add(canonical)
    out.push(canonical)
  }
  return out
}

/**
 * Build the novelty ground truth for one record.
 * @param record - Novelty Search Bench record.
 * @param collapsed - Use the family-expanded fields, matching family-collapsed results.
 * @returns Canonical ground-truth identifiers.
 */
export function noveltyGroundTruth(record: NoveltyRecord, collapsed: boolean): Set<string> {
  const raw = collapsed
    ? [...(record.pn_x_family ?? []), ...(record.pn_family_x_family ?? [])]
    : [...(record.pn_x ?? []), ...(record.pn_family_x ?? [])]
  return new Set(canonicalUnique(raw))
}

/**
 * Score one novelty sample.
 * @param groundTruth - Ground truth from {@link noveltyGroundTruth}.
 * @param ranked - Ranked identifiers returned by the system under test.
 * @param kValues - K cutoffs to report.
 * @returns `top@K` and `recall@K` per cutoff.
 */
export function noveltyScores(
  groundTruth: ReadonlySet<string>,
  ranked: readonly RankedId[],
  kValues: readonly number[],
): NoveltySampleScore {
  const canonical = canonicalUnique(ranked)
  const topAtK: Record<number, 0 | 1> = {}
  const recallAtK: Record<number, number> = {}
  for (const k of kValues) {
    const hits = countHits(groundTruth, canonical.slice(0, k))
    topAtK[k] = hits > 0 ? 1 : 0
    recallAtK[k] = groundTruth.size === 0 ? 0 : hits / groundTruth.size
  }
  return { topAtK, recallAtK }
}

/**
 * Top-K hit rate: whether any target appears in the top K of the ranked list.
 * @param targets - Ground-truth identifiers.
 * @param ranked - Ranked identifiers returned by the system under test.
 * @param k - Cutoff position.
 * @returns 1 on a hit, 0 otherwise, or null when the target list is empty.
 */
export function hitRateAtK(
  targets: readonly RankedId[],
  ranked: readonly RankedId[],
  k: number,
): 0 | 1 | null {
  const wanted = new Set(canonicalUnique(targets))
  if (wanted.size === 0) return null
  const cutoff = canonicalUnique(ranked).slice(0, k)
  return cutoff.some(id => wanted.has(id)) ? 1 : 0
}

/**
 * PRES score (Magdy & Jones 2010 with the miss-penalty correction).
 *
 * Missing targets receive the imputed rank `N + (n + R + 1) / 2`, where `n` is
 * the target count and `R` the number found within depth `N`.
 * @param targets - Ground-truth identifiers.
 * @param ranked - Ranked identifiers returned by the system under test.
 * @param depth - Retrieval depth `N`.
 * @returns Score in [0, 1], or null when the target list is empty.
 */
export function presScore(
  targets: readonly RankedId[],
  ranked: readonly RankedId[],
  depth: number,
): number | null {
  const wanted = canonicalUnique(targets)
  const total = wanted.length
  if (total === 0) return null
  const cutoff = canonicalUnique(ranked).slice(0, depth)
  const foundRanks: number[] = []
  for (const target of wanted) {
    const index = cutoff.indexOf(target)
    if (index >= 0) foundRanks.push(index + 1)
  }
  const missing = total - foundRanks.length
  const imputedRank = depth + (total + foundRanks.length + 1) / 2
  const rankSum = foundRanks.reduce((sum, rank) => sum + rank, 0) + missing * imputedRank
  const idealSum = (total * (total + 1)) / 2
  const score = 1 - (rankSum - idealSum) / (total * depth)
  return Math.max(0, score)
}

/**
 * Extract the FTO ground-truth application numbers for one case.
 * @param record - FTO Search Bench record.
 * @returns Canonical risk-patent application numbers.
 */
export function ftoGroundTruth(record: FtoRecord): string[] {
  const entries = record.related_patent_detail ?? []
  const numbers: string[] = []
  for (const entry of entries) {
    if (entry.apno !== undefined) numbers.push(entry.apno)
  }
  return canonicalUnique(numbers)
}

/**
 * Score one invalidity case against its core and complete reference sets.
 * @param record - Invalidity Search Bench record.
 * @param ranked - Ranked identifiers returned by the system under test.
 * @param k - Cutoff for Hit@K and Recall@K; omitted scores the full returned list.
 * @returns Core and complete scores; `core` is null when the case has no primary reference.
 */
export function invalidityScores(
  record: InvalidityRecord,
  ranked: readonly RankedId[],
  k?: number,
): InvaliditySampleScore {
  const complete = new Set(canonicalUnique(record.invalid_evidence_patent ?? []))
  const core = new Set(canonicalUnique(record.invalid_evidence_patent_role?.primary_reference ?? []))
  const canonical = canonicalUnique(ranked)
  return {
    core: core.size === 0 ? null : scoredSet(core, canonical, k),
    complete: scoredSet(complete, canonical, k),
  }
}

/**
 * Arithmetic mean over the supplied values.
 * @param values - Numbers to average.
 * @returns The mean, or 0 for an empty list.
 */
export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function countHits(groundTruth: ReadonlySet<string>, cutoff: readonly string[]): number {
  let hits = 0
  for (const id of cutoff) {
    if (groundTruth.has(id)) hits += 1
  }
  return hits
}

function scoredSet(
  groundTruth: ReadonlySet<string>,
  ranked: readonly string[],
  k: number | undefined,
): { readonly hit: 0 | 1; readonly recall: number } {
  const cutoff = k === undefined ? ranked : ranked.slice(0, k)
  const hits = countHits(groundTruth, cutoff)
  return { hit: hits > 0 ? 1 : 0, recall: groundTruth.size === 0 ? 0 : hits / groundTruth.size }
}
