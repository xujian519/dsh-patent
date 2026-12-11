/**
 * Local dataset access for the PatentBench evaluation scripts.
 *
 * Datasets are downloaded by the operator into an ignored directory; nothing
 * here reads the network. Files are UTF-8 JSONL with one record per line, as
 * released by PatSnap.
 *
 * @module patent-bench/dataset
 */

import { readFileSync } from 'node:fs'
import type {
  FtoRecord,
  InvalidityRecord,
  LoadedDataset,
  NoveltyRecord,
  PatentBenchDatasetId,
  RankedResults,
} from './types.ts'

/** Dataset file name inside the operator's local data directory. */
export const DATASET_FILE = 'test.jsonl'

/**
 * Sample key used to join a dataset record with a ranked-result entry.
 *
 * Releases differ: the 80-case novelty file has no id field, so the query
 * publication number is the fallback, then the record position.
 * @param dataset - Dataset the record belongs to.
 * @param record - Parsed record.
 * @param index - Zero-based record position in the file.
 * @returns Stable key for result lookup.
 */
export function sampleKey(dataset: PatentBenchDatasetId, record: unknown, index: number): string {
  if (dataset === 'fto') return (record as FtoRecord).case_id
  if (dataset === 'invalidity') return String((record as InvalidityRecord).data_id)
  const novelty = record as NoveltyRecord
  if (novelty.id !== undefined) return String(novelty.id)
  if (novelty.pn !== undefined && novelty.pn !== '') return novelty.pn
  return String(index)
}

/**
 * Read and validate one dataset file.
 * @param dataset - Dataset identifier selecting the record validator.
 * @param file - Path to the dataset JSONL file.
 * @returns Typed records for the dataset.
 */
export function loadDataset(dataset: PatentBenchDatasetId, file: string): LoadedDataset {
  const text = readFileSync(file, 'utf8')
  const records: unknown[] = []
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue
    try {
      records.push(JSON.parse(line))
    } catch (error) {
      throw new Error(`${file}:${index + 1}: not valid JSON (${String(error)})`)
    }
  }
  if (records.length === 0) throw new Error(`${file}: dataset is empty`)
  if (dataset === 'novelty') {
    return { id: 'novelty', records: records.map((record, i) => parseNovelty(record, file, i)) }
  }
  if (dataset === 'fto') {
    return { id: 'fto', records: records.map((record, i) => parseFto(record, file, i)) }
  }
  return { id: 'invalidity', records: records.map((record, i) => parseInvalidity(record, file, i)) }
}

/**
 * Read a ranked-results file.
 * @param file - Path to the JSON object mapping sample id to a ranked id list.
 * @returns Ranked identifiers per sample id.
 */
export function loadResults(file: string): RankedResults {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
  if (!isRecord(parsed)) {
    throw new Error(`${file}: top-level value must be an object { "<sample id>": ["<id>", ...] }`)
  }
  const out: Record<string, readonly string[]> = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (!Array.isArray(value)) {
      throw new Error(`${file}: value for id=${key} must be an array; a single string would be iterated character by character and silently score 0`)
    }
    const ranked: string[] = []
    for (const [index, item] of value.entries()) {
      if (typeof item !== 'string' && typeof item !== 'number') {
        throw new Error(`${file}: id=${key}[${index}] must be a string or number, got ${typeof item}`)
      }
      ranked.push(String(item))
    }
    out[key] = ranked
  }
  return out
}

function parseNovelty(value: unknown, file: string, index: number): NoveltyRecord {
  const record = requireRecord(value, file, index)
  const id = record['id']
  if (id !== undefined && typeof id !== 'string' && typeof id !== 'number') {
    fail(file, index, 'id must be a string or number')
  }
  const pn = record['pn']
  if (pn !== undefined && typeof pn !== 'string') fail(file, index, 'pn must be a string')
  const parsed: NoveltyRecord = {}
  const pnX = optionalStringArray(record, 'pn_x', file, index)
  if (pnX !== undefined) parsed.pn_x = pnX
  const pnXFamily = optionalFamilyArray(record, 'pn_x_family', file, index)
  if (pnXFamily !== undefined) parsed.pn_x_family = pnXFamily
  const pnFamilyX = optionalStringArray(record, 'pn_family_x', file, index)
  if (pnFamilyX !== undefined) parsed.pn_family_x = pnFamilyX
  const pnFamilyXFamily = optionalFamilyArray(record, 'pn_family_x_family', file, index)
  if (pnFamilyXFamily !== undefined) parsed.pn_family_x_family = pnFamilyXFamily
  if (id !== undefined) parsed.id = id
  if (pn !== undefined) parsed.pn = pn
  return parsed
}

function parseFto(value: unknown, file: string, index: number): FtoRecord {
  const record = requireRecord(value, file, index)
  const caseId = record['case_id']
  if (typeof caseId !== 'string' || caseId === '') fail(file, index, 'case_id must be a non-empty string')
  const details = record['related_patent_detail']
  const entries: { apno?: string }[] = []
  if (details !== undefined) {
    if (!Array.isArray(details)) fail(file, index, 'related_patent_detail must be an array')
    for (const entry of details) {
      if (!isRecord(entry)) fail(file, index, 'each related_patent_detail entry must be an object')
      const apno = entry['apno']
      if (apno !== undefined && typeof apno !== 'string') {
        fail(file, index, 'related_patent_detail[].apno must be a string')
      }
      entries.push(apno === undefined ? {} : { apno })
    }
  }
  return { case_id: caseId, related_patent_detail: entries }
}

function parseInvalidity(value: unknown, file: string, index: number): InvalidityRecord {
  const record = requireRecord(value, file, index)
  const dataId = record['data_id']
  if (typeof dataId !== 'string' && typeof dataId !== 'number') {
    fail(file, index, 'data_id must be a string or number')
  }
  const role = record['invalid_evidence_patent_role']
  let primary: readonly string[] | undefined
  if (role !== undefined) {
    if (!isRecord(role)) fail(file, index, 'invalid_evidence_patent_role must be an object')
    primary = optionalStringArray(role, 'primary_reference', file, index)
  }
  const parsed: InvalidityRecord = { data_id: dataId }
  const evidence = optionalStringArray(record, 'invalid_evidence_patent', file, index)
  if (evidence !== undefined) parsed.invalid_evidence_patent = evidence
  if (primary !== undefined) parsed.invalid_evidence_patent_role = { primary_reference: primary }
  return parsed
}

function optionalStringArray(
  record: Record<string, unknown>,
  field: string,
  file: string,
  index: number,
): readonly string[] | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (!Array.isArray(value)) fail(file, index, `${field} must be an array`)
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') fail(file, index, `each ${field} entry must be a string`)
    out.push(item)
  }
  return out
}

/**
 * Read a family-expansion field.
 *
 * Releases differ: one publishes a flat list of publication numbers, the other
 * an object mapping family id to that family's publication numbers. Both are
 * flattened here so the scoring vocabulary sees one list.
 */
function optionalFamilyArray(
  record: Record<string, unknown>,
  field: string,
  file: string,
  index: number,
): readonly string[] | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (Array.isArray(value)) return optionalStringArray(record, field, file, index)
  if (!isRecord(value)) fail(file, index, `${field} must be an array or an object of arrays`)
  const out: string[] = []
  for (const [familyId, members] of Object.entries(value)) {
    if (!Array.isArray(members)) fail(file, index, `${field}.${familyId} must be an array`)
    for (const item of members) {
      if (typeof item !== 'string') fail(file, index, `${field}.${familyId} must hold strings`)
      out.push(item)
    }
  }
  return out
}

function requireRecord(value: unknown, file: string, index: number): Record<string, unknown> {
  if (!isRecord(value)) fail(file, index, 'record must be a JSON object')
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(file: string, index: number, message: string): never {
  throw new Error(`${file}:${index + 1}: ${message}`)
}
