/**
 * Record and prediction types shared by the PatentBench evaluation scripts.
 *
 * Only fields the scoring definitions read are typed; the released datasets
 * carry further annotations the official metrics do not consume.
 *
 * @module patent-bench/types
 */

/** Dataset identifiers accepted by `scripts/patent-bench/run.ts`. */
export type PatentBenchDatasetId = 'novelty' | 'fto' | 'invalidity'

/** Novelty Search Bench record. `pn_x*` fields hold examiner-cited X references. */
export type NoveltyRecord = {
  /** Stable sample id when the release provides one; the 80-case release omits it. */
  id?: string | number
  /** Query publication number, used as the sample key when `id` is absent. */
  pn?: string
  pn_x?: readonly string[]
  pn_x_family?: readonly string[]
  pn_family_x?: readonly string[]
  pn_family_x_family?: readonly string[]
}

/** FTO Search Bench record; risk patents are addressed by application number. */
export type FtoRecord = {
  case_id: string
  related_patent_detail?: readonly { apno?: string }[]
}

/** Patent Invalidity Search Bench record. */
export type InvalidityRecord = {
  data_id: number | string
  invalid_evidence_patent?: readonly string[]
  invalid_evidence_patent_role?: { primary_reference?: readonly string[] }
}

/** Ranked retrieval output keyed by sample id: `{ "<id>": ["PN1", "PN2", ...] }`. */
export type RankedResults = Readonly<Record<string, readonly string[]>>

/** Dataset records keyed by the dataset that produced them. */
export type LoadedDataset =
  | { readonly id: 'novelty'; readonly records: readonly NoveltyRecord[] }
  | { readonly id: 'fto'; readonly records: readonly FtoRecord[] }
  | { readonly id: 'invalidity'; readonly records: readonly InvalidityRecord[] }
